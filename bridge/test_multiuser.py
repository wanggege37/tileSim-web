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

    def cli(self, token, scope="read"):
        secret = secrets.token_hex(32)
        challenge = hashlib.sha256(secret.encode("ascii")).hexdigest()
        headers = {"Authorization": "Bearer tscli_" + secret}
        path = "/api/auth/cli/session"
        self.assertEqual(self.request(path, headers=headers)[0], 401)
        body = {"challenge": challenge, "scope": scope}
        status, grant, _ = self.request("/api/auth/cli/approve", token=token, method="POST", body=body)
        self.assertEqual(status, 200)
        self.assertEqual(set(grant), {"grant_id", "expires_at", "scope"})
        status, identity, response = self.request(path, headers=headers)
        self.assertEqual(status, 200)
        self.assertEqual(identity["grant_id"], grant["grant_id"])
        self.assertEqual(identity["scope"], scope)
        self.assertNotIn("can_review_runs", identity)
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertEqual(self.request("/api/runs", headers=headers)[0], 401)
        headers["X-TileSim-Grant"] = grant["grant_id"]
        return headers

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
                       .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True))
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
        _, token = self.register("scientist")
        other, _ = self.register("other")
        self.reserve_sample(other, 11)
        run_id = self.new_run(token)
        run_dir = self.root / "runs" / run_id
        artifact = {"contract_version": "wind_tunnel.run.v1alpha1", "report_id": "run-ok",
                    "summary": {"run_id": run_id}}
        (run_dir / "run-result.json").write_bytes(json.dumps(artifact).encode())
        server.update_run_metadata(run_dir, status="completed")
        server.runs.clear()
        folder = Path(self.temp.name).resolve() / "extracted"
        with zipfile.ZipFile(Path(os.environ["TILESIM_TEST_PERSONAL_DIST"]) / "downloads/tilesim-toolkit.zip") as kit:
            kit.extractall(folder)
        cli = folder / "tilesim-cli/tools/tilesim-cli/tilesim.mjs"
        args = ["node", str(cli), "--base-url", self.origin, "auth", "login"]
        env = {k: v for k, v in os.environ.items() if not k.startswith(("PG", "TILESIM_", "NODE_"))}
        refused = subprocess.run(args, env=env, capture_output=True, timeout=12)
        self.assertEqual(refused.returncode, 2)
        self.assertIn(b"HTTPS certificate", refused.stderr)
        self.assertNotIn(b"Pairing code", refused.stderr)
        env["NODE_EXTRA_CA_CERTS"] = str(self.ca)
        with subprocess.Popen(args, env=env, cwd=folder, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as child:
            timer = threading.Timer(25, child.kill)
            timer.start()
            try:
                self.assertIn(b"/skill", child.stderr.readline())
                line = child.stderr.readline()
                self.assertTrue(line.startswith(b"Pairing code: "))
                challenge = line.split()[-1].decode("ascii")
                self.assertEqual(self.request("/api/auth/cli/approve", method="POST", token=token,
                    body={"challenge":challenge, "scope":"read"})[0], 200)
                commands = ("run list\nconfirm\nsite doctor\nrun list\n"
                            f"artifact get --run-id {run_id} --artifact-id run-result\nexit\n")
                stdout, stderr = child.communicate(commands.encode(), timeout=15)
                self.assertEqual(child.returncode, 0)
                self.assertNotIn(b"tscli_", stdout + stderr)
                self.assertIn(b"Signed in as scientist (read)", stderr)
                doctor, listing, downloaded = map(json.loads, stdout.splitlines())
                self.assertTrue(doctor["schema_current"] and doctor["api_compatible"])
                self.assertEqual([r["run_id"] for r in listing["runs"]], [run_id])
                self.assertEqual(downloaded, artifact)
            finally:
                timer.cancel()
                if child.poll() is None:
                    child.kill()
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM tilesim_cli_grants").fetchone()[0], 0)

    def test_cli_scope_and_ownership(self):
        admin, _ = self.register("reviewer")
        self.store.set_run_admin(admin["user_id"], grant=True)
        _, token = self.login("reviewer")
        student, _ = self.register("other")
        other_run = self.reserve_sample(student, 1)
        read, manage = self.cli(token), self.cli(token, "manage")
        for headers in (read, manage):
            for route in ("admin/runs", "agent/flows", "auth/session"):
                self.assertEqual(self.request("/api/" + route, headers=headers)[0], 403)
            self.assertEqual(self.request("/api/auth/cli/revoke", headers=headers, method="POST")[0], 403)
            for suffix in ("", "/reports", "/artifacts", "/events", "/files/run-result", "/files/execution-replay"):
                self.assertEqual(self.request("/api/runs/" + other_run + suffix, headers=headers)[0], 404)
        for method, suffix in (("POST", "/name"), ("POST", "/cancel"), ("DELETE", "")):
            self.assertEqual(self.request("/api/runs/" + other_run + suffix, headers=manage, method=method)[0], 404)
        self.assertEqual(self.request("/api/runs", method="POST", headers=read)[0], 403)
        status, run, _ = self.request("/api/runs", method="POST",
            headers={**manage, "Idempotency-Key": "stable-run-key"}, body={"scenario_id": "s1_des_example"})
        self.assertEqual(status, 202, run)
        key = run["run_id"]
        path = "/api/runs/" + key
        self.assertEqual([r["run_id"] for r in self.request("/api/runs", headers=read)[1]["runs"]], [key])
        self.assertEqual(self.request(path, method="DELETE", headers=read)[0], 403)
        self.assertEqual(self.request(path + "/name", method="POST", headers=manage, body={"run_name":"CLI"})[0], 200)
        run_dir = self.root / "runs" / key
        (run_dir / "run-result.json").write_text(json.dumps({"contract_version": "wind_tunnel.run.v1alpha1",
            "report_id": "run-ok", "summary": {"run_id": key}}), encoding="utf8")
        server.update_run_metadata(run_dir, status="completed")
        for suffix in ("/reports", "/artifacts", "/files/run-result"):
            self.assertEqual(self.request(path + suffix, headers=read)[0], 200, suffix)
        self.store.set_run_admin(admin["user_id"], grant=False)
        self.assertEqual(self.request(path, headers=manage)[0], 401)

    def test_cli_approval_binding_and_expiration(self):
        _, token = self.register("owner")
        endpoint = "/api/auth/cli/approve"
        body = {"challenge": secrets.token_hex(32), "scope": "read"}
        self.assertEqual(self.request("/api/auth/cli/session")[0], 401)
        self.assertEqual(self.request("/downloads/tilesim-toolkit.zip")[0], 401)
        self.assertEqual(self.request(endpoint, method="POST", body=body)[0], 401)
        self.assertEqual(self.request(endpoint, method="POST", token=token, body=body,
                                      headers={"Origin": "https://invalid.example"})[0], 403)
        for invalid in ({"scope": "admin"}, {"challenge": "bad"}, {"role": "admin"}):
            self.assertEqual(self.request(endpoint, method="POST", token=token, body={**body, **invalid})[0], 400)
        headers = self.cli(token)
        with self.store.connect() as db:
            challenge = db.execute("SELECT challenge FROM tilesim_cli_grants").fetchone()[0]
        self.assertEqual(self.request(endpoint, method="POST", token=token, body={**body, "challenge":challenge})[0], 409)
        self.assertIsNone(self.store.cli_session(challenge, "https://different.example"))
        self.assertEqual(self.request("/api/runs", headers=headers, token=token)[0], 401)
        self.assertEqual(self.request("/api/runs", headers={**headers, "X-TileSim-Grant":str(uuid.uuid4())})[0], 401)
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_cli_grants SET expires_at=now()-interval '1 second'")
        self.assertEqual(self.request("/api/runs", headers=headers)[0], 401)
        current = self.cli(token)
        self.request("/api/auth/logout", method="POST", token=token)
        self.assertEqual(self.request("/api/runs", headers=current)[0], 401)

    def test_cli_follows_browser_idle_limit_and_account_state(self):
        _, token = self.register("scientist")
        headers = self.cli(token)
        with self.store.connect() as db:
            before = db.execute("SELECT last_seen FROM tilesim_sessions").fetchone()
        self.assertEqual(self.request("/api/runs", headers=headers)[0], 200)
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT last_seen FROM tilesim_sessions").fetchone(), before)
            db.execute("UPDATE tilesim_sessions SET last_seen=now()-interval '31 minutes'")
        self.assertEqual(self.request("/api/runs", headers=headers)[0], 401)
        _, token = self.login("scientist")
        current = self.cli(token)
        with self.store.connect() as db:
            db.execute("UPDATE tilesim_users SET enabled=false")
        self.assertEqual(self.request("/api/runs", headers=current)[0], 401)

    def test_cli_revocation_closes_stream_for_one_owner(self):
        _, token = self.register("owner")
        _, other = self.register("other")
        run_id = self.new_run(token)
        session, second, unrelated = self.cli(token), self.cli(token), self.cli(other)
        self.assertEqual(self.request("/api/auth/cli/session", headers=second, method="DELETE")[1], {"revoked": 1})
        self.assertEqual(self.request("/api/runs", headers=second)[0], 401)
        request = urllib.request.Request(self.base + f"/api/runs/{run_id}/events", headers=session)
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertIn(b"id: 1", response.readline() + response.readline())
            self.assertEqual(self.request("/api/auth/cli/revoke", method="POST", token=token)[1], {"revoked": 1})
            server.update_run_metadata(self.root / "runs" / run_id, status="failed")
            self.assertNotIn(b"id: 2", response.read())
        self.assertEqual(self.request("/api/runs", headers=session)[0], 401)
        self.assertEqual(self.request("/api/runs", headers=unrelated)[0], 200)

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
        old_cli = self.cli(first, "manage")
        run = self.reserve_sample(account, 15)
        request, body = self.reset_pair("研究员")
        self.assertEqual(self.reset(body)[0], 401)
        self.assertEqual(self.reset(body, headers=old_cli)[0], 403)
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
        cli = self.cli(token)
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
                self.store.approve_cli(user, token, self.origin, secrets.token_hex(32), "read")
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
        self.assertEqual(self.request("/api/auth/cli/session", headers=headers)[0], 401)
        host = {"Host": headers["Host"]}
        self.assertEqual(self.request("/api/downloads/tilesim-toolkit.zip", headers=host)[0], 401)
        self.assertEqual(self.request("/api/downloads/tilesim-toolkit.zip",
            headers={**headers, "Origin": "http://10.1.2.4:5175"})[0], 403)
        key = secrets.token_hex(32)
        body = {"challenge": hashlib.sha256(key.encode()).hexdigest(), "scope": "read"}
        status, grant, _ = self.request("/api/auth/cli/approve", method="POST", body=body, headers=headers)
        self.assertEqual(status, 200)
        cli = {**host, "Authorization": "Bearer tscli_" + key}
        self.assertEqual(self.request("/api/auth/cli/session", headers=cli)[0], 200)
        cli["X-TileSim-Grant"] = grant["grant_id"]
        self.assertEqual(self.request("/api/runs", headers=cli)[0], 200)
        self.assertEqual(self.request("/api/runs", method="POST", headers=cli)[0], 403)
        self.assertEqual(self.request("/api/admin/runs", headers=cli)[0], 403)
        self.assertEqual(self.request("/api/agent/harness", headers=cli)[0], 403)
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
            with subprocess.Popen(["node", str(script), str(port)], env=browser_env,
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
        self.assertIsNotNone(self.store.approve_cli(account["user_id"], remembered, self.origin, secrets.token_hex(32), "read"))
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
            db.execute("ALTER TABLE tilesim_sessions DROP COLUMN remembered")
            db.execute("UPDATE tilesim_installation SET revision=5")
        self.assertTrue(self.store.upgrade_sessions(self.root, self.static))
        self.assertFalse(self.store.upgrade_sessions(self.root, self.static))
        self.store.verify(self.root, self.static)
        self.assertEqual(self.store.session(token), account)
        self.assertTrue(self.store.owns(account, run_id))
        with self.store.connect() as db:
            self.assertEqual(db.execute("SELECT remembered FROM tilesim_sessions").fetchone(), (False,))

    def test_anonymous_openapi_operations(self):
        # Contract-wide coverage against the in-process personal handler and a disposable installation.
        spec = json.loads((Path(__file__).parent / "contracts" / "openapi.json").read_text(encoding="utf8"))
        _, reset = self.reset_pair("test")
        exceptions = {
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
                    if expected == 200:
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
        self.cli(token)
        pending, _ = self.register("pending")
        request, _ = self.reset_pair("pending")
        self.store.approve_password_reset(pending["user_id"], request)
        disabled, _ = self.register("disabled")
        self.store.set_enabled(disabled["user_id"], False)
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
