"""Same-origin HTTP boundary for the opt-in personal-workspace deployment."""
import hashlib
import json
import os
from ipaddress import IPv4Address, IPv4Network
import re
import shutil
import uuid
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import unicodedata

import psycopg
from psycopg.errors import UniqueViolation

from repositories.personal import audit_request
from services.accounts import AccountError, authenticate

COOKIE = "__Host-tilesim"
GLOBAL_GET = {
    "health", "manifest", "catalog", "capabilities", "experiment-schema", "operator-execution",
    "trace-packages", "week7/evidence-map",
}
GLOBAL_POST = {"operator-execution/validate", "week7/calibration-example", "week7/orchestration-example"}


def validate_origin(origin):
    parsed = urlsplit(origin)
    if parsed.scheme == "http" and origin == os.environ.get("TILESIM_HTTP_TRIAL_ORIGIN"):
        address = IPv4Address(parsed.hostname)
        if (parsed.port and origin == f"http://{address}:{parsed.port}"
                and (parsed.hostname == "127.0.0.1" or any(address in IPv4Network(network)
                     for network in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))):
            return
    if (not parsed.netloc.isascii() or parsed.port == 0 or parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or origin != "https://" + parsed.netloc):
        raise ValueError("Set the exact public HTTPS origin without a trailing slash")


def handler_for(bridge, store, origin):
    validate_origin(origin)
    trial = origin.startswith("http://")
    cookie = "tilesim_http_trial" if trial else COOKIE
    if trial and urlsplit(origin).hostname == "127.0.0.1":
        cookie = f"tilesim_local_{urlsplit(origin).port}"
    attributes = "HttpOnly; SameSite=Strict; Path=/api" if trial else "Secure; HttpOnly; SameSite=Lax; Path=/"

    class PersonalHandler(bridge.BridgeHandler):
        session_cookie = None
        response_started = False
        account = None
        stream_run_id = None
        cli_challenge = None

        def send_response(self, code, message=None):
            # Only fixed action names and validated object IDs enter the audit log.
            if self.account and self.stream_run_id and code < 500:
                route = urlsplit(self.path).path.split("/")
                operation = route[4] if len(route) > 4 else self.command.lower()
                if code in (403, 404):
                    operation = "denied"
                if operation in {"denied", "events", "reports", "artifacts", "files", "cancel", "name"}:
                    with store.connect() as db:
                        store.audit(db, self.account["user_id"], f"access.{operation}.{code}", self.stream_run_id)
            super().send_response(code, message)

        def end_headers(self):
            self.response_started = True
            if self.session_cookie is not None:
                self.send_header("Set-Cookie", self.session_cookie)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            super().end_headers()

        def log_message(self, fmt, *args):
            # Never record arbitrary URLs, cookies, inputs or login details.
            return

        def deny(self, status, code, message):
            bridge.write_error(self, status, code, message, retryable=status >= 500)

        def personal_session_check(self):
            try:
                if self.cli_challenge:
                    return bool(store.cli_session(self.cli_challenge, origin, self.account["grant_id"], self.stream_run_id))
                return store.stream_allowed(self.session_token, self.stream_run_id)
            except psycopg.Error:
                return False

        def account_api(self, action):
            if action in ("login", "register", "reset-password") and self.command == "POST":
                size = self.headers.get("Content-Length", "")
                if (not re.fullmatch("[0-9]{1,4}", size) or not 0 < int(size) <= 2048
                        or self.headers.get_content_type() != "application/json"):
                    return self.deny(400, "invalid_credentials_format", "请提供用户名和密码。")
                self.session_token, max_age = authenticate(store, action, self.rfile.read(int(size)), self.session_token)
                self.session_cookie = f"{cookie}={self.session_token}; {attributes}"
                if max_age is not None:
                    self.session_cookie += f"; Max-Age={max_age}"
                self.account = store.session(self.session_token)
                if not self.account:
                    self.session_cookie = None
                    return self.deny(401, "login_required", "请重新登录。")
                return bridge.write_json(self, HTTPStatus.OK, self.account)
            elif action == "logout" and self.command == "POST":
                store.logout(self.session_token)
                self.session_cookie = f"{cookie}=; {attributes}; Max-Age=0"
                return bridge.write_json(self, 200, {"logged_out": True})
            elif action != "session" or self.command != "GET":
                return self.deny(404, "unknown_endpoint", "Unknown API endpoint.")
            account = store.session(self.session_token)
            if not account:
                return self.deny(401, "login_required", "请先登录。")
            return bridge.write_json(self, 200, account)

        def cli_approval(self, route):
            if self.command != "POST":
                return self.deny(403, "operation_disabled", "请从个人账号页面操作。")
            user = self.account["user_id"]
            if route == "auth/cli/revoke":
                return bridge.write_json(self, 200, store.revoke_cli(user))
            try:
                length = self.headers.get("Content-Length", "")
                if (not re.fullmatch("[0-9]{1,3}", length) or not 0 < int(length) <= 512
                        or self.headers.get_content_type() != "application/json"):
                    raise ValueError
                data = json.loads(self.rfile.read(int(length)).decode("utf-8"))
                if (not isinstance(data, dict) or data.keys() != {"challenge", "scope"}
                        or not isinstance(data["challenge"], str)
                        or not re.fullmatch("[0-9a-f]{64}", data["challenge"])
                        or data["scope"] not in ("read", "manage")):
                    raise ValueError
            except (ValueError, RecursionError):
                return self.deny(400, "invalid_cli_approval", "请核对终端配对码和授权范围。")
            grant = store.approve_cli(user, self.session_token, origin, data["challenge"], data["scope"])
            if not grant:
                return self.deny(409, "cli_approval_conflict", "配对已失效或已使用，请在终端重新发起。")
            return bridge.write_json(self, 200, grant)

        def dispatch_cli(self, route):
            auth = self.headers.get_all("Authorization") or []
            match = re.fullmatch(r"Bearer tscli_([a-f0-9]{64})", auth[0]) if len(auth) == 1 else None
            if not match or "Cookie" in self.headers:
                return self.deny(401, "cli_login_required", "请重新授权 CLI。")
            self.cli_challenge = hashlib.sha256(match[1].encode("ascii")).hexdigest()
            pairing = route == "auth/cli/session" and self.command == "GET"
            grants = self.headers.get_all("X-TileSim-Grant") or []
            if not pairing and (len(grants) != 1 or not re.fullmatch(
                    r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", grants[0])):
                return self.deny(401, "cli_login_required", "请重新授权 CLI。")
            self.account = store.cli_session(self.cli_challenge, origin, None if pairing else grants[0])
            if not self.account:
                return self.deny(401, "cli_login_required", "CLI 未授权或授权已失效。")
            if pairing:
                return bridge.write_json(self, 200, self.account)
            if route == "auth/cli/session" and self.command == "DELETE":
                result = store.revoke_cli(self.account["user_id"], self.account["grant_id"])
                return bridge.write_json(self, 200, result)
            if route.startswith(("admin/", "auth/", "agent/")):
                return self.deny(403, "cli_scope_denied", "CLI 不可使用此功能。")
            if self.command != "GET" and self.account["scope"] != "manage":
                return self.deny(403, "cli_scope_denied", "当前 CLI 授权仅允许读取。")
            return self.business_api(route)

        def admin_runs(self):
            try:
                query = urlsplit(self.path).query
                params = parse_qs(query, keep_blank_values=True, strict_parsing=True,
                                  errors="strict", max_num_fields=2) if query else {}
                if params.keys() - {"before", "owner"} or any(len(v) != 1 for v in params.values()):
                    raise ValueError
                before = params.get("before", [""])[0]
                owner = unicodedata.normalize("NFKC", params.get("owner", [""])[0]).strip()
                if ((before and not re.fullmatch(r"run-[a-zA-Z0-9_-]{1,128}", before))
                        or (owner and not re.fullmatch(r"[\w.-]{1,40}", owner))):
                    raise ValueError
            except ValueError:
                return self.deny(400, "invalid_admin_query", "请检查用户名或分页位置。")
            result = store.review_runs(self.session_token, self.account["user_id"], before, owner.casefold())
            if result is None:
                return self.deny(403, "admin_access_denied", "仅运行管理员可查看全部运行。")
            return bridge.write_json(self, 200, result)

        def dispatch(self):
            path = urlsplit(self.path).path
            if trial:
                if self.headers.get_all("Host") != [urlsplit(origin).netloc]:
                    return self.deny(421, "host_denied", "请使用指定的内网地址。")
            if path in ("/api/downloads/tilesim-toolkit.zip", "/downloads/tilesim-toolkit.zip") and self.command == "GET":
                if self.headers.get("Origin") and self.headers.get_all("Origin") != [origin]:
                    return self.deny(403, "origin_denied", "请求来源不匹配。")
                cookies = SimpleCookie(self.headers.get("Cookie", ""))
                account = store.session(cookies[cookie].value if cookie in cookies else "")
                if not account or "Authorization" in self.headers:
                    return self.deny(401, "login_required", "请先登录。")
                target = bridge.STATIC_ROOT / "downloads" / "tilesim-toolkit.zip"
                if not target.is_file() or target.resolve() != target:
                    return self.send_error(404)
                with target.open("rb") as stream:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Disposition", 'attachment; filename="tilesim-toolkit.zip"')
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", str(target.stat().st_size))
                    self.end_headers()
                    return shutil.copyfileobj(stream, self.wfile)
            if not path.startswith("/api/"):
                if self.command != "GET" or path == "/api":
                    return self.send_error(404)
                if path.startswith("/assets/"):
                    target = (bridge.STATIC_ROOT / path[1:]).resolve()
                    if (not re.fullmatch(r"/assets/[\w.-]+", path)
                            or not target.is_relative_to(bridge.STATIC_ROOT.resolve())
                            or target.suffix not in {".css", ".js", ".woff2", ".png", ".svg", ".webp"}
                            or not target.is_file()):
                        return self.send_error(404)
                    return super().do_GET()
                if Path(path).suffix and path != "/index.html":
                    return self.send_error(404)
                # The multi-user build must gate even direct SPA deep links.
                html = (bridge.STATIC_ROOT / "index.html").read_bytes()
                if trial:
                    marker = f'<meta name="tilesim-http-trial" content="{origin}">'.encode()
                    html = html.replace(b"</head>", marker + b"</head>", 1)
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(html)))
                self.end_headers()
                return self.wfile.write(html)

            if self.headers.get("Origin") and self.headers.get_all("Origin") != [origin]:
                return self.deny(403, "origin_denied", "请求来源不匹配。")
            route = path[5:]
            if "Authorization" in self.headers or route == "auth/cli/session":
                return self.dispatch_cli(route)
            if self.command != "GET" and not self.headers.get("Origin"):
                return self.deny(403, "origin_denied", "请求来源不匹配。")
            cookies = SimpleCookie(self.headers.get("Cookie", ""))
            self.session_token = cookies[cookie].value if cookie in cookies else ""
            approval_route = route in ("auth/cli/approve", "auth/cli/revoke")
            if route.startswith("auth/") and not approval_route:
                return self.account_api(route[5:])
            self.account = store.session(self.session_token)
            if not self.account:
                return self.deny(401, "login_required", "请先登录。")
            if approval_route:
                return self.cli_approval(route)
            if self.command == "GET" and route == "admin/runs":
                return self.admin_runs()
            return self.business_api(route)

        def business_api(self, route):
            # Only forward server-established identity to legacy wrappers.
            for header in ("X-TileSim-Principal", "X-TileSim-Workspace", "X-TileSim-Scopes"):
                del self.headers[header]
            self.headers["X-TileSim-Principal"] = self.account["user_id"]
            self.headers["X-TileSim-Workspace"] = self.account["workspace_id"]
            self.headers["X-TileSim-Scopes"] = "agent:cancel_experiment"
            if route.startswith("runs/"):
                run_id = route.split("/")[1]
                if not re.fullmatch(r"run-[a-zA-Z0-9_-]{1,128}", run_id):
                    return self.deny(404, "run_not_found", "Run was not found.")
                self.stream_run_id = run_id
                if not store.owns(self.account, run_id):
                    return self.deny(404, "run_not_found", "Run was not found.")
                if not re.fullmatch(r"runs/run-[\w-]+(?:/(?:cancel|name|reports|events|artifacts|files/[\w.-]+))?", route):
                    return self.deny(403, "operation_disabled", "该功能尚未开放。")
            elif route != "runs":
                allowed = (
                    self.command == "GET" and (route in GLOBAL_GET or re.fullmatch(r"templates/[\w-]+", route))
                    or self.command == "POST" and (route in GLOBAL_POST or re.fullmatch(r"trace-packages/[\w-]+/inspect", route))
                )
                if not allowed:
                    return self.deny(403, "operation_disabled", "该功能尚未开放。")
            token = bridge._personal_identity.set(self.account)
            try:
                return getattr(super(), "do_" + self.command)()
            except UniqueViolation:
                return self.deny(409, "idempotency_payload_mismatch", "该幂等键已对应另一项请求。")
            finally:
                bridge._personal_identity.reset(token)

        def handle_personal(self):
            self.account = self.session_cookie = self.stream_run_id = self.cli_challenge = None
            self.response_started = False
            # Use a server-generated ID for both the response and the audit record.
            request_id = uuid.uuid4()
            self._tilesim_request_id = str(request_id)
            context = audit_request.set(request_id)
            try:
                self.dispatch()
            except CookieError:
                self.deny(401, "login_required", "请先登录。")
            except ConnectionError:
                return
            except AccountError as error:
                self.deny(error.status, error.code, str(error))
            except psycopg.Error:
                if self.response_started:
                    self.close_connection = True
                else:
                    self.deny(503, "storage_unavailable", "数据库暂不可用。")
            finally:
                audit_request.reset(context)

        do_GET = do_POST = do_DELETE = handle_personal

        def do_HEAD(self):
            self.send_error(405)

        def do_OPTIONS(self):
            self.send_error(405)

    return PersonalHandler
