"""Isolated PostgreSQL and HTTP tests for personal-account deployments."""
import hashlib
import http.server
import importlib.util
import json
import os
import re
import secrets
import socket
import ssl
import subprocess
import sys
import time
from contextlib import contextmanager
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

if os.getenv("TILESIM_TEST_DSN"):
    import psycopg
    from psycopg.conninfo import make_conninfo
    from api.personal import handler_for
    from repositories.personal import PersonalStore
    from repositories.personal_backup import offline_backup, restore_rehearsal
    from services.accounts import AccountError, authenticate

    # Isolate globals from test_server and skip all legacy SQLite initialization.
    spec = importlib.util.spec_from_file_location("personal_test_bridge", Path(__file__).with_name("server.py"))
    server = importlib.util.module_from_spec(spec)
    with mock.patch.object(sys, "argv", ["server.py", "--print-schema-set-revision"]):
        spec.loader.exec_module(server)


@unittest.skipUnless(os.getenv("TILESIM_TEST_DSN"), "Requires isolated PostgreSQL TILESIM_TEST_DSN")
class PersonalAccountHttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.admin_dsn = os.environ["TILESIM_TEST_DSN"]

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        for target, value in [
            ("TILESIM_CLI", Path(sys.executable)),
            ("backend_identity", mock.Mock(return_value={"versions_match": True})),
            ("runtime_capabilities", mock.Mock(return_value={
                "schema_version": "tilesim.runtime_capabilities.v1",
                "run_surface": server.identity.controlled_run_surface(),
            })),
            ("materialize_inputs", mock.Mock(side_effect=lambda *_: {"from": "S1", "to": "S6"})),
            ("start_run_execution", mock.Mock()),
        ]:
            patcher = mock.patch.object(server, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.schema = "tilesim_test_" + uuid.uuid4().hex
        with psycopg.connect(self.admin_dsn, autocommit=True) as db:
            db.execute(f'CREATE SCHEMA "{self.schema}"')
        self.dsn = make_conninfo(self.admin_dsn, options=f"-c search_path={self.schema}")
        self.root = Path(self.temp.name).resolve() / "new-state"
        self.static = Path(self.temp.name).resolve() / "static"
        self.static.mkdir()
        (self.static / "index.html").write_text("<title>TileSim</title>", encoding="utf8")
        self.store = PersonalStore(self.dsn)
        self.process_env = {
            **os.environ,
            "TILESIM_MULTIUSER_DSN": self.dsn,
            "TILESIM_WEB_STATE_ROOT": str(self.root),
            "TILESIM_STATIC_ROOT": str(self.static),
            "TILESIM_PUBLIC_ORIGIN": "https://test.tilesim",
        }
        self.process_env.pop("TILESIM_TEST_DSN", None)
        self.launch = [sys.executable, "-B", str(Path(__file__).with_name("multiuser.py"))]
        if self._testMethodName.startswith("test_process_"):
            subprocess.run([*self.launch, "init"], check=True, env=self.process_env, timeout=15)
        else:
            self.store.initialize(self.root)
        self.old_store = server.PERSONAL_STORE
        self.old_static, self.old_root, self.old_runs = server.STATIC_ROOT, server.STATE_ROOT, server.RUNS_ROOT
        server.PERSONAL_STORE, server.STATIC_ROOT = self.store, self.static
        server.STATE_ROOT, server.RUNS_ROOT = self.root, self.root / "runs"
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_for(server, self.store, "https://test.tilesim"))
        self.base = f"http://127.0.0.1:{self.httpd.server_port}"
        self.origin = "https://test.tilesim"
        self.tls = None
        if self._testMethodName == "test_cli_https":
            self.origin = self.base = f"https://127.0.0.1:{self.httpd.server_port}"
            self.httpd.RequestHandlerClass = handler_for(server, self.store, self.origin)
            self.configure_loopback_tls()
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.temp.cleanup()
        with psycopg.connect(self.admin_dsn, autocommit=True) as db:
            db.execute(f'DROP SCHEMA "{self.schema}" CASCADE')
        server.PERSONAL_STORE = self.old_store
        server.STATIC_ROOT, server.STATE_ROOT, server.RUNS_ROOT = self.old_static, self.old_root, self.old_runs
        server.runs.clear()

    def request(self, path, *, token="", method="GET", body=None, headers=None):
        request_headers = {}
        if method != "GET" and "Authorization" not in (headers or {}):
            request_headers["Origin"] = self.origin
        request_headers.update(headers or {})
        if token:
            request_headers["Cookie"] = "__Host-tilesim=" + token
        data = json.dumps(body).encode() if body is not None else None
        if data is not None:
            request_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=request_headers)
        try:
            with urllib.request.urlopen(request, timeout=5, context=self.tls) as response:
                return response.status, json.loads(response.read()), response.headers
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read()), error.headers

    def register(self, username):
        status, account, headers = self.request("/api/auth/register", method="POST",
            body={"username": username, "password": "correct horse battery"})
        self.assertEqual(status, 200)
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        self.assertIn("Secure", headers["Set-Cookie"])
        token = headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        return account, token

    def login(self, username):
        status, account, headers = self.request("/api/auth/login", method="POST",
            body={"username": username, "password": "correct horse battery"})
        self.assertEqual(status, 200)
        return account, headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]

    def reserve_sample(self, account, number):
        key = f"run-sample-{number}"
        self.store.reserve({"run_id": key, "status": "completed", "principal": account["user_id"],
            "workspace_id": account["workspace_id"], "idempotency_key": "private-" + key,
            "scenario_id": "s1_des_example", "run_name": "实验 " + str(number),
            "overrides": {"private": True}, "stderr_summary": "private"})
        return key

    def configure_loopback_tls(self):
        # Ephemeral test issuer. No change to machine or browser trust stores.
        import datetime
        import ipaddress
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec

        now = datetime.datetime.now(datetime.timezone.utc)
        ca_key = ec.generate_private_key(ec.SECP256R1())
        key = ec.generate_private_key(ec.SECP256R1())
        issuer = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "TileSim temporary test CA")])
        leaf = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "loopback")])

        def certificate(name, public_key, ca):
            builder = (x509.CertificateBuilder().subject_name(name).issuer_name(issuer)
                       .serial_number(x509.random_serial_number()).public_key(public_key)
                       .not_valid_before(now - datetime.timedelta(minutes=1))
                       .not_valid_after(now + datetime.timedelta(hours=1))
                       .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
                       .add_extension(x509.SubjectKeyIdentifier.from_public_key(public_key), critical=False)
                       .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
                                      critical=False)
                       .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False,
                                                    key_encipherment=False, data_encipherment=False,
                                                    key_agreement=False, key_cert_sign=ca, crl_sign=ca,
                                                    encipher_only=None, decipher_only=None), critical=True))
            if not ca:
                san = x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))])
                builder = builder.add_extension(san, critical=False)
            return builder.sign(ca_key, hashes.SHA256()).public_bytes(serialization.Encoding.PEM)

        folder = Path(self.temp.name).resolve()
        self.ca = folder / "test-ca.pem"
        self.ca.write_bytes(certificate(issuer, ca_key.public_key(), True))
        chain = folder / "loopback.pem"
        chain.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                            serialization.NoEncryption()) + certificate(leaf, key.public_key(), False))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(chain)
        self.httpd.socket = context.wrap_socket(self.httpd.socket, server_side=True)
        self.tls = ssl.create_default_context(cafile=str(self.ca))

    @unittest.skipUnless(importlib.util.find_spec("cryptography") and os.getenv("TILESIM_TEST_PERSONAL_DIST"),
                         "Requires cryptography and the built personal toolkit")
    def test_cli_https(self):
        dist = Path(os.environ["TILESIM_TEST_PERSONAL_DIST"])
        server.STATIC_ROOT = dist
        with urllib.request.urlopen(self.base + "/api/downloads/tilesim-toolkit.zip", context=self.tls) as response:
            self.assertEqual(response.status, 200)
            self.assertNotIn("Set-Cookie", response.headers)
            self.assertEqual(response.read(), (dist / "downloads/tilesim-toolkit.zip").read_bytes())
        self.assertEqual(self.request("/api/runs")[0], 401)

    @unittest.skipUnless(os.name == "nt" and os.getenv("TILESIM_TEST_PERSONAL_DIST"),
                         "Requires Windows, Edge and a built personal toolkit")
    def test_windows_skill_download(self):
        dist = Path(os.environ["TILESIM_TEST_PERSONAL_DIST"]).resolve()
        if not (dist / "downloads/tilesim-toolkit-win-x64.zip").is_file():
            self.skipTest("Prepare the Windows toolkit before building")
        server.STATIC_ROOT = dist
        self.origin = self.base
        with mock.patch.dict(os.environ, {"TILESIM_HTTP_TRIAL_ORIGIN": self.origin}):
            self.httpd.RequestHandlerClass = handler_for(server, self.store, self.origin)
        path = "/api/downloads/tilesim-toolkit.zip?platform=win-x64"
        with urllib.request.urlopen(self.base + path) as response:
            self.assertEqual(response.status, 200)
            self.assertNotIn("Set-Cookie", response.headers)
        script = Path(__file__).resolve().parents[1] / "scripts/test-windows-skill.mjs"
        env = {k: v for k, v in os.environ.items() if not k.startswith(("PG", "TILESIM_", "NODE_"))}
        subprocess.run(["node", str(script), self.base], env=env, check=True, timeout=120)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_cli_grants").fetchone()[0], 0)

    def test_retired_cli(self):
        _, token = self.register("owner")
        for action, method in (("approve", "POST"), ("session", "GET"), ("session", "DELETE"), ("revoke", "POST")):
            status, _, response = self.request("/api/auth/cli/" + action, method=method, token=token)
            self.assertEqual(status, 410)
            self.assertNotIn("Set-Cookie", response)
        self.assertEqual(self.request("/api/runs", token=token, headers={"Authorization": "unsupported"})[0], 401)
        self.assertEqual(self.request("/api/runs", token=token)[0], 200)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_cli_grants").fetchone()[0], 0)

    def operator(self, *args, input_text=None):
        result = subprocess.run([*self.launch, *args], input=input_text, capture_output=True,
                                text=True, encoding="utf-8", env=self.process_env, timeout=15, check=True)
        return result.stdout

    @staticmethod
    def reset_pair(name):
        proof = secrets.token_hex(32)
        digest = hashlib.sha256(("tilesim-reset-v1:" + proof).encode()).hexdigest()
        return "reset-" + digest, {"username": name, "password": secrets.token_hex(16), "reset_proof": proof}

    def reset(self, body, **kwargs):
        return self.request("/api/auth/reset-password", method="POST", body=body, **kwargs)

    def test_recovery_operator_and_single_use(self):
        account, _ = self.register("研究员")
        user = account["user_id"]
        other, other_token = self.register("other")
        self.store.set_run_admin(user, grant=True)
        _, first = self.login("研究员")
        _, second = self.login("研究员")
        old_cli = {"Authorization": "unsupported"}
        run = self.reserve_sample(account, 15)
        request, body = self.reset_pair("研究员")
        self.assertEqual(self.reset(body)[0], 401)
        self.assertEqual(self.reset(body, headers=old_cli)[0], 401)
        self.assertEqual(json.loads(self.operator("lookup-account", "研究员"))["user_id"], user)
        self.assertEqual(self.request("/api/admin/account-audit", token=first)[0], 403)
        self.assertEqual(self.request("/api/admin/disable-account", token=first, method="POST")[0], 403)
        self.operator("approve-reset", user, input_text=request)
        for previous in (first, second):
            self.assertEqual(self.request("/api/runs", token=previous)[0], 401)
        self.assertEqual(self.request("/api/runs", headers=old_cli)[0], 401)
        self.assertEqual(self.request("/api/runs", token=other_token)[0], 200)
        old = {"username": "研究员", "password": "correct horse battery"}
        self.assertEqual(self.request("/api/auth/login", method="POST", body=old)[0], 401)
        self.assertEqual(self.reset({**body, "username": "other"})[0], 401)
        self.assertEqual(self.reset({**body, "reset_proof": request[6:]})[0], 401)
        self.assertEqual(self.reset({**body, "password": "short"})[0], 400)
        self.assertEqual(self.reset({**body, "enabled": True})[0], 400)
        self.assertEqual(self.reset(body, headers={"Origin": "https://wrong.example"})[0], 403)
        with self.assertRaises(ValueError):
            self.store.set_run_admin(user, grant=True)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(self.reset, [body, body]))
        self.assertEqual(sorted(r[0] for r in results), [200, 401])
        _, updated, headers = next(r for r in results if r[0] == 200)
        self.assertEqual(updated, account)
        self.assertIn("HttpOnly", headers["Set-Cookie"])
        new_token = headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        self.assertEqual(self.request("/api/admin/runs", token=new_token)[0], 403)
        self.assertEqual(self.request("/api/runs", token=new_token)[1]["runs"][0]["run_id"], run)
        self.assertEqual(self.reset(body)[0], 401)
        self.assertEqual(self.request("/api/auth/login", method="POST", body=old)[0], 401)
        self.assertEqual(self.request("/api/auth/login", method="POST",
                         body={**old, "password":body["password"]})[0], 200)
        timeline = self.operator("account-audit", user)
        for value in [body["password"], body["reset_proof"], request, first, new_token, other["user_id"]]:
            self.assertNotIn(value, timeline)
        events = json.loads(timeline)["events"]
        actions = {e["action"] for e in events}
        self.assertTrue({"admin.grant", "admin.revoke", "account.reset.approve", "account.reset.denied",
                         "account.login.denied", "account.reset.complete", "admin.runs.denied"} <= actions)
        finished = [e for e in events if e["action"] == "account.reset.complete"]
        self.assertEqual(len(finished), 1)
        self.assertEqual(finished[0]["request_id"], headers["X-Request-ID"])
        self.assertTrue(all(e["db_actor"] for e in events))

    def test_recovery_expiry_reissue_and_disable(self):
        account, original = self.register("owner")
        user = account["user_id"]
        first, body = self.reset_pair("owner")
        with self.assertRaises(ValueError):
            self.store.approve_password_reset(user, "invalid")
        self.assertEqual(self.request("/api/runs", token=original)[0], 200)
        self.store.approve_password_reset(user, first)
        other, other_token = self.register("other")
        with self.assertRaises(ValueError):
            self.store.approve_password_reset(other["user_id"], first)
        self.assertEqual(self.request("/api/runs", token=other_token)[0], 200)
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_password_resets SET expires_at=now()-interval '1 second'")
        self.assertEqual(self.reset(body)[0], 401)
        second, replacement = self.reset_pair("owner")
        self.store.approve_password_reset(user, second)
        third, latest = self.reset_pair("owner")
        self.store.approve_password_reset(user, third)
        self.assertEqual(self.reset(replacement)[0], 401)
        self.store.set_enabled(user, False)
        with self.assertRaises(ValueError):
            self.store.approve_password_reset(user, first)
        self.assertEqual(self.reset(latest)[0], 401)
        self.store.set_enabled(user, True)
        self.assertEqual(self.reset(latest)[0], 401)
        self.assertTrue(self.store.account_audit(user)["requires_reset"])
        fresh, valid = self.reset_pair("owner")
        self.store.approve_password_reset(user, fresh)
        self.assertEqual(self.reset(valid)[0], 200)

    def test_recovery_disable_revokes_streams_and_admin(self):
        account, _ = self.register("reviewer")
        user = account["user_id"]
        self.store.set_run_admin(user, grant=True)
        _, token = self.login("reviewer")
        cli = {"Authorization": "unsupported"}
        run_id = self.new_run(token)
        with self.events(token, run_id) as response:
            self.assertIn(b"id: 1", response.readline() + response.readline())
            self.operator("disable-account", user)
            server.update_run_metadata(self.root / "runs" / run_id, status="failed")
            self.assertNotIn(b"id: 2", response.read())
        self.assertFalse(self.store.set_enabled(user, False))
        self.assertEqual(self.request("/api/runs", token=token)[0], 401)
        self.assertEqual(self.request("/api/runs", headers=cli)[0], 401)
        self.assertEqual(self.request("/api/auth/login", method="POST",
            body={"username":"reviewer","password":"correct horse battery"})[0], 401)
        self.operator("enable-account", user)
        self.assertEqual(self.request("/api/runs", token=token)[0], 401)
        self.assertEqual(self.request("/api/runs", headers=cli)[0], 401)
        updated, current = self.login("reviewer")
        self.assertEqual(account, updated)
        self.assertEqual(self.request("/api/admin/runs", token=current)[0], 403)
        self.assertEqual(self.request("/api/runs/" + run_id, token=current)[0], 200)
        actions = [e["action"] for e in self.store.account_audit(user)["events"]]
        self.assertEqual(actions.count("account.disable"), 1)
        self.assertEqual(actions.count("account.enable"), 1)

    @unittest.skipUnless(os.getenv("TILESIM_TEST_ROLES") == "1", "Requires a disposable cluster with CREATEROLE")
    def test_recovery_database_roles(self):
        # No group survives the transaction. Use the actual provisioning SQL and repository methods.
        from psycopg import sql
        grants = Path(__file__).parent / "repositories" / "personal_roles.sql"
        with self.store.connect() as db, db.transaction(force_rollback=True):
            db.execute(grants.read_text(encoding="utf8"))

            @contextmanager
            def connection():
                with db.transaction():
                    yield db

            def role(name):
                db.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(name)))
                self.assertEqual(db.execute("SELECT current_user").fetchone()[0], name)

            def denied(statement):
                with self.assertRaises(psycopg.errors.InsufficientPrivilege), db.transaction():
                    db.execute(statement)

            with mock.patch.object(self.store, "connect", connection):
                role("tilesim_http")
                self.store.verify(self.root, self.static)
                credentials = b'{"username":"scientist","password":"test password"}'
                token, _ = authenticate(self.store, "register", credentials, "")
                owner = self.store.session(token)
                user = owner["user_id"]
                key = self.reserve_sample(owner, 1)
                self.assertTrue(self.store.owns(owner, key))
                self.assertEqual(len(self.store.history(owner)), 1)
                denied("SELECT * FROM tilesim_audit")
                denied("UPDATE tilesim_users SET enabled=false")
                denied("INSERT INTO tilesim_run_admins(user_id) SELECT user_id FROM tilesim_users")
                denied("INSERT INTO tilesim_password_resets DEFAULT VALUES")
                role("tilesim_account_ops")
                self.store.verify(self.root, self.static)
                self.assertEqual(self.store.lookup_account("scientist")["user_id"], user)
                self.store.set_run_admin(user, grant=True)
                denied("SELECT password_hash FROM tilesim_users")
                denied("SELECT metadata FROM tilesim_runs")
                denied("SELECT digest FROM tilesim_sessions")
                denied("SELECT * FROM tilesim_cli_grants")
                role("tilesim_http")
                token, _ = authenticate(self.store, "login", credentials, "")
                self.assertEqual(self.store.review_runs(token, user, "", "")["runs"][0]["run_id"], key)
                role("tilesim_account_ops")
                request, reset = self.reset_pair("scientist")
                self.store.approve_password_reset(user, request)
                self.assertTrue(self.store.account_audit(user)["requires_reset"])
                role("tilesim_http")
                current, _ = authenticate(self.store, "reset-password", json.dumps(reset).encode(), "")
                self.assertFalse(self.store.session(current)["can_review_runs"])
                role("tilesim_account_ops")
                self.store.set_enabled(user, False)
                self.store.set_enabled(user, True)
                role("tilesim_backup_reader")
                self.store.verify(self.root, self.static)
                from repositories.personal_backup import TABLES
                for table in TABLES:
                    db.execute(sql.SQL("SELECT * FROM {} LIMIT 0").format(sql.Identifier(table)))
                denied("SELECT * FROM tilesim_sessions")
                denied("SELECT * FROM tilesim_password_resets")
                denied("SELECT * FROM tilesim_run_admins")
                denied("SELECT * FROM tilesim_cli_grants")
                denied("UPDATE tilesim_users SET enabled=true")

    def test_recovery_audit_pagination(self):
        account, _ = self.register("student")
        user = account["user_id"]
        with self.store.connect() as db:
            for _ in range(51):
                self.store.audit(db, user, "admin.runs.denied")
        first = self.store.account_audit(user)
        self.assertEqual(len(first["events"]), 50)
        second = self.store.account_audit(user, first["next_before"])
        self.assertEqual([e["action"] for e in second["events"]], ["admin.runs.denied", "register"])
        self.assertIsNone(second["next_before"])

    def test_admin_directory_does_not_expand_personal_access(self):
        path = "/api/admin/runs"
        admin, first_token = self.register("reviewer")
        self.assertFalse(admin["can_review_runs"])
        other, other_token = self.register("student")
        other_run = self.reserve_sample(other, 1)
        own_run = self.reserve_sample(admin, 2)
        self.assertEqual(self.request(path)[0], 401)
        self.assertEqual(self.request(path, token=first_token)[0], 403)
        self.assertEqual(self.request("/api/workspaces", token=other_token)[0], 403)
        self.assertEqual(self.request("/api/auth/register", method="POST", body={
            "username": "third", "password": "correct horse battery", "can_review_runs": True})[0], 400)
        def change(action):
            subprocess.run([*self.launch, action + "-run-admin", admin["user_id"]], env=self.process_env,
                           check=True, timeout=15)

        change("grant")
        self.assertEqual(self.request(path, token=first_token)[0], 401)
        account, token = self.login("reviewer")
        self.assertTrue(account["can_review_runs"])
        self.assertEqual(self.request(path, token=other_token)[0], 403)
        status, page, headers = self.request(path, token=token)
        self.assertEqual(status, 200, page)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual([r["run_id"] for r in page["runs"]], [own_run, other_run])
        self.assertEqual(set(page["runs"][0]), {"run_id", "owner", "created_at", "status",
                                             "run_name", "scenario_id", "finished_at"})
        self.assertNotIn("private", json.dumps(page))
        self.assertEqual(self.request(path, token=token, method="POST", body={})[0], 403)
        for identity, own in ((token, own_run), (other_token, other_run)):
            self.assertEqual([r["run_id"] for r in self.request("/api/runs", token=identity)[1]["runs"]], [own])
        for suffix in ("", "/reports", "/events", "/artifacts", "/files/run-result", "/files/execution-replay"):
            self.assertEqual(self.request("/api/runs/" + other_run + suffix, token=token)[0], 404)
        for method, suffix in (("POST", "/name"), ("POST", "/cancel"), ("DELETE", "")):
            self.assertEqual(self.request("/api/runs/" + other_run + suffix, method=method, token=token)[0], 404)
        change("revoke")
        self.assertEqual(self.request(path, token=token)[0], 401)
        account, current = self.login("reviewer")
        self.assertFalse(account["can_review_runs"])
        self.assertEqual(self.request(path, token=current)[0], 403)
        with self.store.connect() as db:
            actions = {row[0] for row in db.execute("SELECT action FROM tilesim_audit")}
            self.assertTrue({"admin.grant", "admin.runs.read", "admin.runs.denied", "admin.revoke"} <= actions)

    def test_admin_cursor_and_username_filter(self):
        reviewer, _ = self.register("reader")
        owner, _ = self.register("Owner")
        self.store.set_run_admin(reviewer["user_id"], grant=True)
        _, token = self.login("reader")
        keys = [self.reserve_sample(owner, i) for i in range(22)]
        self.reserve_sample(reviewer, 99)
        path = "/api/admin/runs?owner=OWNER"
        first = self.request(path, token=token)[1]
        self.assertEqual(len(first["runs"]), 20)
        self.assertTrue(self.store.delete(owner, first["next_before"]))
        second = self.request(path + "&before=" + first["next_before"], token=token)[1]
        self.assertIsNone(second["next_before"])
        self.assertEqual({row["run_id"] for row in first["runs"] + second["runs"]}, set(keys))
        self.assertNotIn(first["next_before"], [row["run_id"] for row in self.request(path, token=token)[1]["runs"]])
        self.assertEqual(self.request(path + "&owner=other", token=token)[0], 400)
        self.assertEqual(self.request(path + "&before=wrong", token=token)[0], 400)

    def test_free_registration_creates_personal_workspace_and_http_only_session(self):
        account, token = self.register("student")
        self.assertTrue(account["user_id"])
        self.assertTrue(account["workspace_id"])
        self.assertTrue(token)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_users").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_workspaces").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_audit WHERE action='register'").fetchone()[0], 1)
        self.assertEqual(self.request("/api/auth/session", token=token)[1], account)

    def test_duplicate_username_and_wrong_password_fail_closed(self):
        self.register("student")
        status, payload, _ = self.request("/api/auth/register", method="POST",
            body={"username": "STUDENT", "password": "correct horse battery"})
        self.assertEqual(status, 409)
        self.assertEqual(payload["error"]["code"], "username_taken")
        status, _, _ = self.request("/api/auth/login", method="POST",
            body={"username": "student", "password": "wrong password"})
        self.assertEqual(status, 401)

    def test_cross_user_run_and_legacy_identity_headers_are_ignored(self):
        owner, owner_token = self.register("owner")
        other, other_token = self.register("other")
        run_id = "run-" + uuid.uuid4().hex
        metadata = {"run_id": run_id, "status": "completed", "principal": owner["user_id"],
            "workspace_id": owner["workspace_id"], "idempotency_key": "stable-run-key"}
        self.store.reserve(metadata)
        run_dir = self.root / "runs" / run_id
        run_dir.mkdir()
        server.atomic_write_json(run_dir / "run-metadata.json", metadata)
        self.assertEqual(self.request("/api/runs", token=owner_token)[1]["runs"][0]["run_id"], run_id)
        self.assertEqual(self.request("/api/runs", token=other_token,
            headers={"X-TileSim-Principal": owner["user_id"], "X-TileSim-Workspace": owner["workspace_id"]})[1]["runs"], [])
        status, _, _ = self.request(f"/api/runs/{run_id}/artifacts", token=other_token)
        self.assertEqual(status, 404)
        status, _, _ = self.request(f"/api/runs/{run_id}/artifacts")
        self.assertEqual(status, 401)

    def test_http_trial_requires_explicit_private_origin(self):
        self.origin = "http://10.1.2.3:5175"
        with mock.patch.dict(os.environ, {"TILESIM_HTTP_TRIAL_ORIGIN": ""}):
            with self.assertRaises(ValueError):
                handler_for(server, self.store, self.origin)
        for invalid in ["http://8.8.8.8:5175", self.origin + "/", "http://example.test:5175"]:
            with mock.patch.dict(os.environ, {"TILESIM_HTTP_TRIAL_ORIGIN": invalid}):
                with self.assertRaises(ValueError):
                    handler_for(server, self.store, invalid)
        with mock.patch.dict(os.environ, {"TILESIM_HTTP_TRIAL_ORIGIN": self.origin}):
            self.httpd.RequestHandlerClass = handler_for(server, self.store, self.origin)
        headers = {"Host": "10.1.2.3:5175"}
        self.assertEqual(self.request("/api/runs")[0], 421)
        status, _, response = self.request("/api/auth/register", method="POST", headers=headers,
            body={"username": "trial", "password": "test account only"})
        self.assertEqual(status, 200)
        cookie = response["Set-Cookie"]
        self.assertIn("HttpOnly; SameSite=Strict; Path=/api", cookie)
        self.assertNotIn("Secure", cookie)
        headers["Cookie"] = cookie.split(";")[0]
        self.assertTrue(headers["Cookie"].startswith("tilesim_http_trial="))
        self.assertEqual(self.request("/api/runs", headers=headers)[0], 200)
        self.assertEqual(self.request("/api/auth/cli/session", headers=headers)[0], 410)
        host = {"Host": headers["Host"]}
        status, readiness, _ = self.request("/api/public/availability", headers=host)
        self.assertEqual(status, 200)
        self.assertEqual(readiness, {"product": "tilesim", "protocol": 1, "execution_ready": True})
        self.assertEqual(self.request("/api/health", headers=host)[0], 401)
        self.assertEqual(self.request("/api/downloads/tilesim-toolkit.zip", headers=host)[0], 404)
        self.assertEqual(self.request("/api/downloads/tilesim-toolkit.zip",
            headers={**headers, "Origin": "http://10.1.2.4:5175"})[0], 403)
        cli = {**host, "Authorization": "unsupported"}
        self.assertEqual(self.request("/api/auth/cli/approve", method="POST", headers=headers)[0], 410)
        self.assertEqual(self.request("/api/runs", headers=cli)[0], 401)
        self.assertEqual(self.request("/api/auth/logout", method="POST",
                                      headers={**headers, "Origin": "http://10.1.2.4:5175"})[0], 403)
        self.assertIn("Max-Age=0", self.request("/api/auth/logout", method="POST", headers=headers)[2]["Set-Cookie"])
        self.assertEqual(self.request("/api/runs", headers=headers)[0], 401)
        self.assertEqual(self.request("/api/runs", headers=cli)[0], 401)

    def test_unsafe_cookie_mutations_require_exact_https_origin(self):
        _, token = self.register("owner")
        status, _, _ = self.request("/api/runs", token=token, method="POST", body={"scenario_id":"s1_des_example"},
                                    headers={"Idempotency-Key":"stable-run-key", "Origin":"http://test.tilesim"})
        self.assertEqual(status, 403)

    def test_account_errors_and_state_roots_fail_closed(self):
        with self.assertRaises(AccountError):
            authenticate(self.store, "register", b'{"username":"x","password":"short"}', "")
        nested_static = self.root / "assets"
        nested_static.mkdir()
        with self.assertRaises(ValueError):
            self.store.verify(self.root, nested_static)
        self.assertFalse((self.root / "runs").resolve().is_relative_to(self.static.resolve()))


    @contextmanager
    def running_bridge(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        self.process_env["TILESIM_WEB_PORT"] = str(port)
        process = subprocess.Popen(self.launch, env=self.process_env)
        old_base = self.base
        self.base = f"http://127.0.0.1:{port}"
        try:
            for _ in range(150):
                self.assertIsNone(process.poll(), "Personal Bridge failed to start")
                try:
                    if self.request("/api/auth/session")[0] == 401:
                        break
                except urllib.error.URLError:
                    time.sleep(0.1)
            else:
                self.fail("Bridge did not become ready")
            yield port
        finally:
            self.base = old_base
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=10)

    @unittest.skipUnless(os.getenv("TILESIM_TEST_CLI") and os.getenv("TILESIM_DEPLOYMENT_MANIFEST"), "Requires a verified native CLI")
    def test_process_direct_history_survives_restart_and_copies(self):
        (self.static / "index.html").write_text('<meta name="tilesim-entry" content="personal">', encoding="utf8")
        self.process_env["TILESIM_DIRECT_SIMULATION"] = "1"
        url = "/api/public/simulate"
        keys = []
        with self.running_bridge():
            _, token = self.register("observer")
            for scene in ("s1_des_example", "pd_disaggregation_example"):
                status, payload, _ = self.request(url, method="POST", body={"scenario_id": scene})
                self.assertEqual(status, 200, payload.get("error"))
                self.assertEqual(payload["run"]["status"], "completed")
                keys.append(payload["run"]["run_id"])
        with self.running_bridge():
            for key in keys:
                path = "/api/history/runs/" + key + "/config"
                status, request, _ = self.request(path, token=token)
                self.assertEqual(status, 200, request)
                self.assertNotIn("run_id", json.dumps(request))
                status, result, _ = self.request(url, method="POST", body=request)
                self.assertEqual(status, 200, result.get("error"))
                self.assertEqual(result["run"]["status"], "completed")
                self.assertNotEqual(result["run"]["run_id"], key)
            self.assertEqual(self.request("/api/history/runs?source=direct", token=token)[1]["total"], 4)
            self.assertEqual(self.request("/api/runs", token=token)[1]["runs"], [])

    @unittest.skipUnless(os.getenv("TILESIM_TEST_PD_HANDOFF") == "1", "Requires the physical PD candidate CLI")
    def test_process_physical_handoff_and_compact_reports_survive_restart(self):
        """Exercise the real process, DB, CLI and artifact index, including two distinct sessions."""
        (self.static / "index.html").write_text('<meta name="tilesim-entry" content="personal">', encoding="utf8")
        saved = []
        cases = [
            ("dense_pd_handoff", {"pd_handoff": {"layout_id": "tp2_to_tp2"}}, 4),
            ("dense_pd_handoff", {"pd_handoff": {"layout_id": "tp2_to_tp2", "chunk_bytes": 4096}}, 16),
            ("dense_pd_handoff", {"pd_handoff": {"layout_id": "tp1_to_tp1", "chunk_bytes": 6000}}, 6),
            ("dense_timing", {"report_mode": "request_metrics_only"}, None),
        ]
        with self.running_bridge():
            _, owner = self.register("pd-owner")
            _, other = self.register("pd-observer")
            self.assertEqual(self.request("/api/workload-resources")[0], 401)
            status, catalog, _ = self.request("/api/workload-resources", token=owner)
            self.assertEqual(status, 200, catalog)
            items = {item["resource_id"]: item for item in catalog["items"]}
            for name, options, count in cases:
                data = dict(resource_id=name, sha256=items[name]["sha256"], **options)
                status, preview, _ = self.request("/api/workload-intakes/preview", token=owner, method="POST", body=data)
                self.assertEqual(status, 200, preview)
                body = dict(scenario_id="s1_des_example", fidelity_policy="des", gpu_participation_mode="gpu_free",
                            workload_intake={k: preview[k] for k in ("preview_id", "input_sha256")})
                headers = {"Idempotency-Key": uuid.uuid4().hex}
                status, error, _ = self.request("/api/runs", method="POST", token=other, body=body, headers=headers)
                self.assertEqual((status, error["error"]["code"]), (409, "workload_preview_expired"))
                status, created, _ = self.request("/api/runs", method="POST", token=owner, body=body, headers=headers)
                self.assertEqual(status, 202, created)
                key = created["run_id"]
                saved.append((key, body, headers, options, count))
                path = "/api/runs/" + key
                for _ in range(200):
                    status, info, _ = self.request(path, token=owner)
                    self.assertEqual(status, 200)
                    if info["status"] not in ("running", "preparing"):
                        break
                    time.sleep(0.1)
                self.assertEqual(info["status"], "completed", info.get("error"))
                self.assertEqual(self.request(path, token=other)[0], 404)
                self.assertEqual(self.request("/api/runs", token=other)[1]["runs"], [])
        with self.running_bridge():
            self.assertEqual(len(self.request("/api/runs", token=owner)[1]["runs"]), len(saved))
            for key, body, headers, options, count in saved:
                status, replay, _ = self.request("/api/runs", method="POST", token=owner, body=body, headers=headers)
                self.assertEqual((status, replay["run_id"], replay["idempotent_replay"]), (200, key, True))
                path = "/api/runs/" + key
                self.assertEqual(self.request("/api/history/runs/" + key + "/config", token=other)[0], 409)
                for suffix in ("/artifacts", "/files/workload-evidence", "/files/input-runtime-trace"):
                    self.assertEqual(self.request(path + suffix, token=other)[0], 404)
                status, manifest, _ = self.request(path + "/artifacts", token=owner)
                self.assertEqual(status, 200, manifest)
                self.assertFalse(manifest["rejected_artifacts"])
                hashes = {r["artifact_id"]: r["sha256"] for r in manifest["artifacts"]}
                proof = self.request(path + "/files/workload-evidence", token=owner)[1]
                self.assertEqual(proof["input_sha256"], body["workload_intake"]["input_sha256"])
                self.assertEqual(proof["report_mode"], options.get("report_mode", "full"))
                self.assertNotIn("preview_id", proof)
                if count is None:
                    self.assertEqual(set(hashes), {"workload-evidence", "input-runtime-trace", "input-topology",
                                                   "run-result", "metrics", "validation", "runtime-events"})
                    continue
                handoff = proof["pd_handoff"]
                for name, digest in handoff["hashes"].items():
                    self.assertEqual(hashes[name], digest)
                metrics = self.request(path + "/files/metrics", token=owner)[1]
                summary = metrics["system_summary"]["pd_disaggregation"]
                self.assertEqual((summary["handoff_record_count"], summary["handoff_ready_event_count"]), (count, 2))
                self.assertEqual(sum(len(row["transfers"]) for row in handoff["requests"]), count)
                for row in handoff["requests"]:
                    self.assertLessEqual(row["ready_ps"], row["decode_start_ps"])
                    self.assertEqual(row["ready_ps"], max(part["finish_ps"] for part in row["transfers"]))
                    self.assertEqual(row["bytes"], sum(part["bytes"] for part in row["transfers"]))

    def test_process_restart_recovers_only_its_own_database(self):
        (self.static / "index.html").write_text('<meta name="tilesim-entry" content="personal">', encoding="utf8")
        with self.running_bridge():
            account, token = self.register("scientist")
            self.assertEqual(self.request("/api/manifest", token=token)[0], 200)
            run_id = "run-restart"
            self.store.reserve({"run_id": run_id, "status": "running", "principal": account["user_id"],
                                "workspace_id": account["workspace_id"], "idempotency_key": "restart-key"})
        with self.running_bridge():
            self.assertEqual(self.request("/api/auth/session", token=token)[1], account)
            self.assertEqual(self.request("/api/runs/" + run_id, token=token)[1]["failure_code"],
                             "bridge_execution_interrupted")
        self.assertFalse(list(self.root.rglob("*.sqlite3")))

    @unittest.skipUnless(os.getenv("TILESIM_TEST_PERSONAL_DIST"), "Requires a personal Vite build and Playwright")
    def test_process_browser_login(self):
        self.process_env["TILESIM_STATIC_ROOT"] = os.environ["TILESIM_TEST_PERSONAL_DIST"]
        with self.running_bridge() as port:
            reviewer, _ = self.register("browser-reviewer")
            student, _ = self.register("仿真用户")
            self.reserve_sample(student, 42)
            self.store.set_run_admin(reviewer["user_id"], grant=True)
            script = Path(__file__).resolve().parents[1] / "scripts" / "test-personal-browser.mjs"
            browser_env = {k: v for k, v in os.environ.items() if not k.startswith(("PG", "TILESIM_"))}
            recovery, _ = self.register("browser-recovery")
            command = ["node", str(script), str(port)]
            if os.getenv("TILESIM_TEST_PD_HANDOFF") == "1":
                command.append("--physical-pd")
            with subprocess.Popen(command, env=browser_env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
                timer = threading.Timer(85, child.kill)
                timer.start()
                try:
                    request = child.stdout.readline().decode("ascii").strip()
                    self.assertRegex(request, r"^reset-[a-f0-9]{64}$")
                    self.store.approve_password_reset(recovery["user_id"], request)
                    child.communicate(b"approved\n", timeout=60)
                    self.assertEqual(child.returncode, 0)
                finally:
                    timer.cancel()
                    if child.poll() is None:
                        child.kill()

    def create(self, token, name="Example"):
        return self.request("/api/runs", token=token, method="POST", headers={"Idempotency-Key": "stable-run-key"},
                            body={"scenario_id": "s1_des_example", "run_name": name})

    def new_run(self, token):
        status, result, _ = self.create(token)
        self.assertEqual(status, 202, result)
        return result["run_id"]

    def events(self, token, run_id, cursor="0"):
        request = urllib.request.Request(self.base + f"/api/runs/{run_id}/events",
            headers={"Cookie": "__Host-tilesim=" + token, "Last-Event-ID": cursor})
        return urllib.request.urlopen(request, timeout=5)

    def test_concurrent_registration_commits_one_workspace(self):
        with ThreadPoolExecutor(2) as pool:
            statuses = list(pool.map(lambda name: self.request("/api/auth/register", method="POST",
                body={"username": name, "password": "correct horse battery"})[0], ["student", "STUDENT"]))
        self.assertEqual(sorted(statuses), [200, 409])
        with self.store.connect() as db:
            for table in ("tilesim_users", "tilesim_workspaces", "tilesim_sessions"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 1)

    def test_version_probes_do_not_keep_an_idle_session_alive(self):
        _, token = self.register("idle-probe")
        headers = {"X-TileSim-Probe": "1"}
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_sessions SET last_seen=now()-interval '25 minutes'")
        for route in ("health", "manifest", "capabilities"):
            self.assertEqual(self.request("/api/"+route, token=token, headers=headers)[0], 200)
        with self.store.connect() as db:
            self.assertTrue(db.execute("SELECT last_seen < now()-interval '24 minutes' FROM tilesim_sessions").fetchone()[0])
            db.execute("UPDATE tilesim_sessions SET last_seen=now()-interval '31 minutes'")
        self.assertEqual(self.request("/api/health", token=token, headers=headers)[0], 401)
        self.assertEqual(self.request("/api/runs", token=token)[0], 401)

    def test_logout_login_and_expiry(self):
        account, token = self.register("student")
        status, _, headers = self.request("/api/auth/logout", method="POST", token=token)
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", headers["Set-Cookie"])
        self.assertEqual(self.request("/api/auth/session", token=token)[0], 401)
        for column, age in (("issued_at", "9 hours"), ("last_seen", "31 minutes")):
            status, result, headers = self.request("/api/auth/login", method="POST",
                body={"username": "STUDENT", "password": "correct horse battery"})
            self.assertEqual((status, result), (200, account))
            current = headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
            self.assertNotEqual(current, token)
            self.assertEqual(self.request("/api/runs", token=current)[0], 200)
            with self.store.connect() as db:
                db.execute(f"UPDATE tilesim_sessions SET {column}=now()-interval '{age}'")
            self.assertEqual(self.request("/api/runs", token=current)[0], 401)

    def test_remembered_login_and_short_session_are_independent(self):
        credentials = {"username": "returning", "password": "correct horse battery"}
        status, account, response = self.request("/api/auth/register", method="POST",
            body={**credentials, "remember_me": True})
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=604800", response["Set-Cookie"])
        remembered = response["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_sessions SET issued_at=now()-interval '2 days', last_seen=now()-interval '1 day'")
        status, _, response = self.request("/api/auth/login", method="POST", body={**credentials, "remember_me": False})
        self.assertEqual(status, 200)
        self.assertNotIn("Max-Age", response["Set-Cookie"])
        temporary = response["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_sessions SET last_seen=now()-interval '31 minutes' WHERE NOT remembered")
        self.assertEqual(self.request("/api/auth/session", token=temporary)[0], 401)
        self.assertEqual(self.request("/api/auth/session", token=remembered)[1], account)
        run_id = self.reserve_sample(account, 9)
        self.assertTrue(self.store.stream_allowed(remembered, run_id))
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_sessions SET issued_at=now()-interval '7 days' WHERE remembered")
        self.assertFalse(self.store.stream_allowed(remembered, run_id))
        self.assertEqual(self.request("/api/auth/session", token=remembered)[0], 401)
        for bad in ("true", 1, None):
            self.assertEqual(self.request("/api/auth/login", method="POST", body={**credentials, "remember_me": bad})[0], 400)

    def test_session_upgrade_keeps_existing_short_sessions_and_runs(self):
        account, token = self.register("existing")
        run_id = self.reserve_sample(account, 8)
        with self.store.connect() as db:
            db.execute("DROP TABLE tilesim_skill_requests, tilesim_skill_devices")
            db.execute("ALTER TABLE tilesim_sessions DROP COLUMN remembered")
            db.execute("UPDATE tilesim_installation SET revision=5")
        self.assertTrue(self.store.upgrade_sessions(self.root, self.static))
        self.assertFalse(self.store.upgrade_sessions(self.root, self.static))
        self.store.verify(self.root, self.static)
        self.assertEqual(self.store.session(token), account)
        self.assertTrue(self.store.owns(account, run_id))
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT remembered FROM tilesim_sessions").fetchone(), (False,))

    @mock.patch.dict(os.environ, TILESIM_DIRECT_SIMULATION="1")
    def test_direct_simulation(self):
        from services import direct_simulation

        url = "/api/public/simulate"
        request = {"scenario_id": "s1_des_example", "overrides": {"runtime": {"max_batch_size": 4}}}

        def submit(body=request, **headers):
            return self.request(url, method="POST", headers=headers, body=body)

        self.assertEqual(self.request(url)[0], 200)
        self.assertEqual(submit(Origin="https://other.example")[0], 403)
        self.assertEqual(submit(Cookie="unused=1")[0], 400)
        self.assertEqual(submit(Authorization="unused")[0], 400)
        for field in ("execution_input", "trace_package_id", "design_space_candidates", "user_id"):
            self.assertEqual(submit({**request, field: "unsupported"})[0], 400)
        self.assertEqual(submit({"scenario_id": "tilelang_source_example"})[0], 400)
        self.assertEqual(submit({"scenario_id": []})[0], 400)
        with direct_simulation.slot:
            self.assertEqual(submit()[0], 429)
        folders = []

        def execute(run_id, *args, **kwargs):
            folders.append(kwargs["runs_root"])
            kwargs["runs"][run_id].update(status="failed", failure_code="cli_timeout", stderr="private stderr",
                                          cli_cause="device-only detail", error="private exception")

        with mock.patch.object(direct_simulation.execution, "execute_run", side_effect=execute) as runner:
            self.assertEqual(submit(**{"X-TileSim-Mode": "validate"})[1], {"valid": True, "submitted": False})
            runner.assert_not_called()
            status, output, headers = submit()
            runner.assert_called_once()
        self.assertEqual(status, 200)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertTrue(output["ephemeral"])
        self.assertEqual(output["run"]["failure_code"], "cli_timeout")
        self.assertNotIn("private stderr", json.dumps(output))
        self.assertNotIn("device-only detail", json.dumps(output))
        self.assertNotIn("private exception", json.dumps(output))
        self.assertFalse(folders[0].exists())
        self.assertNotIn(output["run"]["run_id"], server.runs)
        _, token = self.register("observer")
        data = self.request("/api/history/runs?source=direct&status=failed", token=token)[1]
        self.assertEqual(data["total"], 1)
        self.assertEqual(data["runs"][0]["run_id"], output["run"]["run_id"])
        self.assertFalse(data["runs"][0]["member"])
        self.assertNotIn("private", json.dumps(data))
        self.assertEqual(self.request("/api/runs", token=token)[1]["runs"], [])
        self.assertEqual(self.request("/api/runs")[0], 401)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_runs").fetchone(), (0,))

    @mock.patch.dict(os.environ, TILESIM_DIRECT_SIMULATION="0")
    def test_assistant_storage_is_bound_to_login(self):
        owner, token = self.register("assistant-a")
        other, second = self.register("assistant-b")
        headers = {"X-TileSim-Account": owner["user_id"], "X-TileSim-Settings-Salt": "a" * 32}
        def session(value):
            return self.request("/api/auth/session", token=value, headers=headers)
        self.assertEqual(session("")[0], 401)
        self.assertEqual(session(second)[0], 409)
        status, payload, response = session(token)
        self.assertEqual((status, payload), (200, owner))
        name = "X-TileSim-Settings-Key"
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertRegex(response[name], r"^[a-f0-9]{64}$")
        self.assertEqual(response[name], session(token)[2][name])
        self.assertNotIn(name, self.request("/api/auth/session", token=token)[2])
        headers["X-TileSim-Account"] = other["user_id"]
        self.assertNotEqual(response[name], session(second)[2][name])

    def test_skill_ownership_and_revocation(self):
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from services import direct_simulation
        account, owner = self.register("skill-owner")
        _, other = self.register("skill-other")
        issue = "/api/skill/tickets"
        headers = {"X-TileSim-Account": account["user_id"]}
        self.assertEqual(self.request(issue, method="POST", headers=headers, token=other)[0], 409)
        status, ticket, _ = self.request(issue, method="POST", headers=headers, token=owner)
        self.assertEqual(status, 200)
        device = ticket["device_id"]
        key = Ed25519PrivateKey.generate()
        install = dict(ticket, agent="workbuddy", public_key=key.public_key().public_bytes_raw().hex())
        for expected in (200, 401):
            self.assertEqual(self.request("/api/skill/install", method="POST", body=install)[0], expected)
        self.assertEqual(self.request("/api/skill/devices", token=other)[1]["devices"], [])
        path = "/api/skill/devices/" + device
        self.assertEqual(self.request(path, method="DELETE", token=other)[0], 404)
        body = {"scenario_id": "s1_des_example"}

        def signed():
            stamp, nonce = str(int(time.time())), str(uuid.uuid4())
            digest = hashlib.sha256(json.dumps(body).encode()).hexdigest()
            data = "\n".join([self.origin, "skill/simulate", device, stamp, nonce, digest])
            return {"X-TileSim-Device": ".".join([device, stamp, nonce, key.sign(data.encode()).hex()])}

        def submit(headers, payload=body):
            return self.request("/api/skill/simulate", method="POST", body=payload, headers=headers)

        signature = signed()
        self.assertEqual(submit(signature, {})[0], 401)
        self.assertEqual(self.request("/api/runs", headers=signature)[0], 401)
        diagnostics = dict(failure_code="cli_nonzero_exit", cli_error_code="range_execution_failed",
                           cli_cause="S1 runtime lowering produced no execution nodes",
                           cli_next_action="Check request inputs.", cli_field_path="/requests", exit_code=1,
                           finished_at=server.now())

        def fail(run_id, *args, **kwargs):
            kwargs["runs"][run_id].update(status="failed", error="private exception", stderr_summary="private stderr",
                                          **diagnostics)

        server.materialize_inputs.side_effect = server.execution.materialize_inputs
        with mock.patch.object(direct_simulation.execution, "execute_run", side_effect=fail) as simulate:
            status, result, _ = submit(signature)
            self.assertEqual(status, 200)
            self.assertEqual(submit(signature)[0], 401)
            saved = self.request("/api/runs", token=owner)[1]["runs"][0]
            self.assertEqual(saved["run_id"], result["run"]["run_id"])
            self.assertTrue(saved["can_copy"])
            self.assertNotIn("_failed_inputs", result)
            status, config, _ = self.request("/api/history/runs/" + saved["run_id"] + "/config", token=other)
            self.assertEqual(status, 200, config)
            self.assertNotIn("cli_cause", json.dumps(config))
            for record in (saved, result["run"]):
                self.assertEqual({k: record[k] for k in diagnostics}, diagnostics)
                self.assertNotIn("private", json.dumps(record))
            self.assertEqual(self.request("/api/runs", token=other)[1]["runs"], [])
            self.assertEqual(self.request(path, method="DELETE", token=owner)[0], 200)
            self.assertEqual(submit(signed())[0], 401)
            simulate.assert_called_once()

    def test_anonymous_openapi_operations(self):
        # Contract-wide coverage against the in-process personal handler and a disposable installation.
        spec = json.loads((Path(__file__).parent / "contracts" / "openapi.json").read_text(encoding="utf8"))
        _, reset = self.reset_pair("test")
        exceptions = {
            ("GET", "/public/availability"): (200, None),
            ("GET", "/downloads/tilesim-toolkit.zip"): (404, None),
            ("GET", "/public/simulate"): (404, None),
            ("POST", "/public/simulate"): (404, {}),
            ("POST", "/skill/install"): (400, {}),
            ("POST", "/skill/simulate"): (401, {}),
            ("POST", "/skill/import"): (401, {}),
            ("POST", "/auth/login"): (400, {}),
            ("POST", "/auth/register"): (400, {}),
            ("POST", "/auth/reset-password"): (401, reset),
            ("POST", "/auth/logout"): (200, None),
        }
        for path, methods in spec["paths"].items():
            for key in methods:
                if key == "parameters" or key.startswith("x-"):
                    continue
                method = key.upper()
                with self.subTest(path=path, method=method):
                    self.assertIn(method, ("GET", "POST", "DELETE"))
                    expected, body = exceptions.get((method, path), (401, None))
                    resource = re.sub(r"\{[^}]+\}", "run-fixture", path)
                    status, payload, response = self.request("/api" + resource, method=method, body=body)
                    self.assertEqual(status, expected)
                    self.assertEqual(response["Cache-Control"], "no-store")
                    if path == "/public/availability":
                        self.assertEqual(payload, {"product": "tilesim", "protocol": 1, "execution_ready": True})
                        self.assertNotIn("Set-Cookie", response)
                    elif expected == 200:
                        self.assertEqual(payload, {"logged_out": True})
                        self.assertIn("Max-Age=0", response["Set-Cookie"])
                    else:
                        self.assertIn("error", payload)
                        self.assertNotIn("Set-Cookie", response)

    def test_anonymous_and_personal_access_matrix(self):
        _, token = self.register("owner")
        _, other = self.register("other")
        run_id = self.new_run(token)
        path = "/api/runs/" + run_id
        for method, suffix in (("GET", ""), ("GET", "/events"), ("GET", "/reports"),
                               ("GET", "/files/run-result"), ("GET", "/files/execution-replay"),
                               ("GET", "/artifacts"), ("POST", "/name"), ("POST", "/cancel"), ("DELETE", "")):
            with self.subTest(method=method, suffix=suffix):
                self.assertEqual(self.request(path + suffix, method=method)[0], 401)
                self.assertEqual(self.request(path + suffix, method=method, token=other)[0], 404)
        for resource in ("health", "manifest", "runs", "catalog", "experiment-schema", "agent/flows"):
            self.assertEqual(self.request("/api/" + resource)[0], 401)
        self.assertEqual(self.request("/api/agent/flows", token=token)[0], 403)
        self.assertEqual(self.request(path, token=token)[1]["status"], "running")
        self.assertEqual(self.request(path + "/name", method="POST", token=token, body={"run_name": "Renamed"})[0], 200)
        self.assertEqual(self.store.load(run_id)["run_name"], "Renamed")

    def test_failed_database_reservation_never_starts_a_process(self):
        _, token = self.register("owner")
        with mock.patch.object(self.store, "reserve", side_effect=psycopg.OperationalError("storage error")):
            status, result, _ = self.create(token)
        self.assertEqual(status, 503)
        self.assertEqual(result["error"]["code"], "storage_unavailable")
        server.start_run_execution.assert_not_called()
        self.assertEqual(self.request("/api/runs", token=token)[1]["runs"], [])

    def test_owner_cancel_is_durable_and_audited(self):
        account, token = self.register("owner")
        run_id = self.new_run(token)
        path = "/api/runs/" + run_id
        body = {"run_id": run_id, "backend_identity": server.harness_backend_identity(),
                "schema_set_revision": server.SCHEMA_SET_REVISION}
        with mock.patch.object(server.execution, "cancel_run", return_value="confirmed_cancelled") as cancel:
            for replay in (False, True):
                status, result, _ = self.request(path + "/cancel", method="POST", body=body,
                    headers={"Idempotency-Key": "cancel-once"}, token=token)
                self.assertEqual(status, 200, result)
                self.assertEqual(result["idempotent_replay"], replay)
            cancel.assert_called_once_with(run_id)
        self.assertEqual(self.store.load(run_id)["status"], "cancelled")
        with self.store.connect() as db:
            events = db.execute("SELECT action FROM tilesim_audit WHERE actor=%s AND object_id=%s",
                                (account["user_id"], run_id)).fetchall()
            self.assertIn(("access.cancel.200",), events)
        self.assertEqual(self.request(path, method="DELETE", token=token)[0], 200)

    def test_idempotency_restart_and_tombstone(self):
        account, token = self.register("owner")
        _, other = self.register("other")
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(self.create, [token, token]))
        self.assertEqual(sorted(r[0] for r in results), [200, 202], results)
        run_id = results[0][1]["run_id"]
        self.assertEqual(results[1][1]["run_id"], run_id)
        self.assertEqual(server.start_run_execution.call_count, 1)
        self.assertEqual(self.create(token, "Changed")[0], 409)
        run_dir = self.root / "runs" / run_id
        self.assertFalse((run_dir / "run-metadata.json").exists())
        self.assertEqual(self.store.load(run_id)["principal"], account["user_id"])
        server.runs.clear()
        reopened = PersonalStore(self.dsn)
        reopened.verify(self.root, self.static)
        with reopened.exclusive_instance():
            with self.assertRaises(RuntimeError), self.store.exclusive_instance():
                self.fail("Second active instance")
            self.assertEqual(reopened.recover("different-instance"), 1)
            self.assertEqual(reopened.recover("different-instance"), 0)
        self.assertEqual(reopened.load(run_id)["failure_code"], "bridge_execution_interrupted")
        self.assertEqual(self.create(token)[0], 200)
        self.assertEqual(server.start_run_execution.call_count, 1)
        with self.events(token, run_id, "1") as response:
            self.assertIn(b"id: 2", response.read())
        with self.events(token, run_id, "2") as response:
            self.assertEqual(response.read(), b"")
        self.assertNotEqual(self.new_run(other), run_id)
        self.assertEqual(self.request("/api/runs/" + run_id, token=token, method="DELETE")[0], 200)
        self.assertEqual(self.create(token)[0], 409)
        self.assertEqual(self.request("/api/runs", token=token)[1]["runs"], [])
        self.assertTrue(run_dir.is_dir())

    def test_logout_stops_live_events(self):
        _, token = self.register("owner")
        run_id = self.new_run(token)
        with self.events(token, run_id) as response:
            self.assertIn(b"id: 1", response.readline() + response.readline())
            self.assertEqual(self.request("/api/auth/logout", method="POST", token=token)[0], 200)
            server.update_run_metadata(self.root / "runs" / run_id, status="failed")
            self.assertNotIn(b"id: 2", response.read())

    def test_all_history_separate_from_personal_runs(self):
        owner, token = self.register("owner")
        _, other = self.register("other")
        url = "/api/history/runs"
        self.assertEqual(self.request(url)[0], 401)
        for number in range(26):
            self.reserve_sample(owner, number)
        self.assertEqual(self.request(url + "?page=0", token=other)[0], 400)
        data = self.request(url, token=other)[1]
        self.assertIn("total", data)
        self.assertEqual((data["total"], len(data["runs"])), (26, 25))
        self.assertFalse(data["runs"][0]["mine"])
        for text in ("private", "owner", "principal", "workspace_id", owner["user_id"], "stderr"):
            self.assertNotIn(text, json.dumps(data))
        self.assertEqual(len(self.request(url + "?page=2", token=other)[1]["runs"]), 1)
        self.assertEqual(self.request(url + "?source=skill", token=other)[1]["total"], 0)
        self.assertTrue(self.request(url + "?q=sample-25", token=token)[1]["runs"][0]["mine"])
        self.assertFalse(self.request("/api/runs", token=token)[1]["runs"][0]["can_copy"])
        self.assertEqual(self.request(url + "/run-sample-25/config", token=other)[0], 409)
        self.store.delete(owner, "run-sample-25")
        self.assertEqual(self.request(url + "?q=sample-25", token=other)[1]["total"], 0)
        self.assertEqual(self.request(url + "/run-sample-25/config", token=other)[0], 404)

    def test_all_history_reuses_only_verified_synthetic_inputs(self):
        _, token = self.register("owner")
        _, other = self.register("other")
        key = self.new_run(token)
        folder = self.root / "runs" / key
        scenario = server.SCENARIOS["pd_disaggregation_example"]
        server.execution.materialize_inputs(folder, scenario, {})
        trace = folder / "input-runtime-trace.json"
        doc = json.loads(trace.read_bytes())
        doc.setdefault("trace_provenance", dict(source_mode="synthetic_trace", calibration_level="uncalibrated",
                        allowed_claim_scope="exploratory"))["notes"] = "sensitive-notes"
        trace.write_text(json.dumps(doc))
        server.update_run_metadata(folder, status="completed", input_mode="json", stderr_summary="sensitive-output")
        url = "/api/history/runs/" + key + "/config"
        self.assertEqual(self.request(url)[0], 401)
        status, config, _ = self.request(url, token=other)
        self.assertEqual(status, 200, config)
        self.assertTrue(self.request("/api/runs", token=token)[1]["runs"][0]["can_copy"])
        self.assertNotIn("can_copy", self.store.load(key))
        self.assertNotIn("sensitive", json.dumps(config))
        self.assertNotIn(key, json.dumps(config))
        self.assertIn("requests", config["custom_inputs"]["runtime_trace"])
        self.assertEqual(self.request("/api/runs/" + key + "/reports", token=other)[0], 404)
        trace.write_bytes(trace.read_bytes() + b" ")
        self.assertEqual(self.request(url, token=other)[0], 409)

    def test_upgrade_direct_history(self):
        account, token = self.register("owner")
        key = self.reserve_sample(account, 1)
        with self.store.connect() as db:
            db.execute("DROP TABLE tilesim_direct_history")
            db.execute("UPDATE tilesim_installation SET revision=7")
        self.assertTrue(self.store.upgrade_sessions(self.root, self.static))
        self.assertEqual(self.request("/api/history/runs", token=token)[1]["runs"][0]["run_id"], key)

    def test_historical_failure_diagnosis_requires_an_intact_owned_trace(self):
        _, token = self.register("owner")
        _, other = self.register("other")
        run_id = self.new_run(token)
        folder = self.root / "runs" / run_id
        trace = folder / "input-runtime-trace.json"
        trace.write_text(json.dumps(dict(policy=dict(kv_capacity_tokens=512, initial_kv_tokens=256,
                          kv_admission_watermark=0.95), requests=[dict(kv_tokens=256)])), encoding="utf8")
        cause = "S1 runtime lowering produced no execution nodes"
        server.update_run_metadata(folder, status="failed", input_mode="json", error="original", cli_cause=cause)
        server.runs.clear()
        path = "/api/runs/" + run_id
        self.assertEqual(self.request(path, token=other)[0], 404)
        self.assertEqual(self.request("/api/runs", token=other)[1]["runs"], [])
        record = self.request("/api/runs", token=token)[1]["runs"][0]
        self.assertIn("minimum 256, available 230", record["error"])
        self.assertEqual(record["cli_cause"], cause)
        self.assertEqual(self.request(path, token=token)[1]["error"], record["error"])
        self.assertEqual(self.store.load(run_id)["error"], "original")
        trace.write_bytes(trace.read_bytes().replace(b"512", b"511"))
        self.assertEqual(self.request(path, token=token)[1]["error"], "original")

    def test_artifact_index_and_report_integrity(self):
        _, token = self.register("owner")
        run_id = self.new_run(token)
        run_dir = self.root / "runs" / run_id
        primary = run_dir / "run-result.json"
        primary.write_bytes(json.dumps({"contract_version": "wind_tunnel.run.v1alpha1", "report_id": "run-ok",
            "summary": {"run_id": run_id}}).encode())
        server.update_run_metadata(run_dir, status="completed")
        server.runs.clear()
        path = "/api/runs/" + run_id
        self.assertIn("run-result", self.store.index(run_id))
        for suffix in ("/reports", "/artifacts", "/files/run-result"):
            self.assertEqual(self.request(path + suffix, token=token)[0], 200, suffix)
        primary.write_bytes(primary.read_bytes() + b" ")
        for suffix in ("/reports", "/artifacts", "/files/run-result"):
            self.assertEqual(self.request(path + suffix, token=token)[0], 409, suffix)

    def test_offline_backup_restore_and_corruption(self):
        account, token = self.register("scientist")
        other, _ = self.register("other")
        run_id = self.new_run(token)
        run_dir = self.root / "runs" / run_id
        body = json.dumps({"contract_version": "wind_tunnel.run.v1alpha1", "report_id": "restored",
                           "summary": {"run_id": run_id}}).encode()
        primary = run_dir / "run-result.json"
        primary.write_bytes(body)
        (run_dir / "unindexed.json").write_text("{}", encoding="ascii")
        base = Path(self.temp.name).resolve()
        backup = (self.store, self.root, self.static, base / "db-backup", base / "file-backup")
        with self.assertRaises(ValueError):
            offline_backup(*backup)
        server.update_run_metadata(run_dir, status="completed")
        self.store.reserve({"run_id": "run-deleted", "status": "failed", "principal": account["user_id"],
                            "workspace_id": account["workspace_id"], "idempotency_key": "deleted-key"})
        self.assertTrue(self.store.delete(account, "run-deleted"))
        self.store.set_run_admin(other["user_id"], grant=True)
        pending, _ = self.register("pending")
        request, _ = self.reset_pair("pending")
        self.store.approve_password_reset(pending["user_id"], request)
        disabled, _ = self.register("disabled")
        self.store.set_enabled(disabled["user_id"], False)
        from repositories import shared_history
        direct = dict(run_id="run-direct-" + "a"*32, scenario_id="s1_des_example", fidelity_policy="des", status="completed")
        shared_history.start(self.store, direct, None)
        shared_history.finish(self.store, direct)
        digest = offline_backup(*backup)
        other_schema = "tilesim_test_" + uuid.uuid4().hex
        with psycopg.connect(self.admin_dsn, autocommit=True) as db:
            db.execute(f'CREATE SCHEMA "{other_schema}"')
            try:
                restored = PersonalStore(make_conninfo(self.admin_dsn, options=f"-c search_path={other_schema}"))
                root = base / "restored"
                args = (self.static, backup[3], backup[4], digest)
                obj = backup[4] / run_id / primary.name
                obj.write_bytes(body + b" ")
                with self.assertRaises(ValueError):
                    restore_rehearsal(restored, base / "broken", *args)
                self.assertFalse((base / "broken" / ".tilesim-installation").exists())
                obj.write_bytes(body)
                restore_rehearsal(restored, root, *args)
                self.assertIsNone(restored.session(token))
                self.assertEqual(shared_history.page(restored, account["user_id"], "", "direct", "", 1)["total"], 1)
                self.assertTrue(restored.account_audit(pending["user_id"])["requires_reset"])
                self.assertFalse(restored.account_audit(disabled["user_id"])["enabled"])
                self.assertIsNone(restored.credentials("pending"))
                self.assertIsNone(restored.credentials("disabled"))
                with restored.connect() as conn:
                    self.assertEqual(conn.execute("SELECT count(*) FROM tilesim_password_resets").fetchone()[0], 0)
                    self.assertEqual(conn.execute("SELECT count(*) FROM tilesim_cli_grants").fetchone()[0], 0)
                    self.assertEqual(conn.execute("SELECT count(*) FROM tilesim_run_admins").fetchone()[0], 0)
                self.assertTrue(restored.owns(account, run_id))
                self.assertFalse(restored.owns(other, run_id))
                self.assertEqual(restored.index(run_id), self.store.index(run_id))
                self.assertIsNotNone(restored.reservation(account, "deleted-key")[1])
                self.assertFalse(restored.load("run-deleted"))
                self.assertEqual(restored.reservation(account, "stable-run-key")[0], run_id)
                self.assertEqual((root / "runs" / run_id / primary.name).read_bytes(), body)
                self.assertFalse((root / "runs" / run_id / "unindexed.json").exists())
                new_token, _ = authenticate(restored, "login",
                    b'{"username":"scientist","password":"correct horse battery"}', "")
                self.assertEqual(restored.session(new_token), account)
                with restored.connect() as conn:
                    self.assertEqual(conn.execute(
                        "SELECT count(*) FROM tilesim_audit WHERE action='restore.rehearsal'").fetchone()[0], 1)
            finally:
                db.execute(f'DROP SCHEMA "{other_schema}" CASCADE')

    def test_reject_wrong_installation_and_ignore_unregistered_directory(self):
        _, token = self.register("owner")
        legacy = self.root / "runs" / "run-unregistered"
        legacy.mkdir()
        (legacy / "run-metadata.json").write_text('{"run_id":"run-unregistered"}', encoding="utf8")
        self.assertEqual(self.request("/api/runs", token=token)[1]["runs"], [])
        self.assertEqual(self.request("/api/runs/run-unregistered", token=token)[0], 404)
        with self.assertRaises(ValueError):
            self.store.initialize(self.root)
        (self.root / ".tilesim-installation").write_text(str(uuid.uuid4()), encoding="ascii")
        with self.assertRaises(ValueError):
            self.store.verify(self.root, self.static)


if __name__ == "__main__":
    unittest.main()
