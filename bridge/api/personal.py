"""Same-origin HTTP boundary for the opt-in personal-workspace deployment."""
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
from services import assistant_settings, direct_simulation, skill_sync
from repositories import skill_devices, shared_history
from services import shared_history as shared_config

COOKIE = "__Host-tilesim"
GLOBAL_GET = {
    "workload-resources",
    "health", "manifest", "catalog", "capabilities", "experiment-schema", "operator-execution",
    "trace-packages", "week7/evidence-map",
}
GLOBAL_POST = {"workload-intakes/preview", "experiments/preview", "operator-execution/validate", "week7/calibration-example", "week7/orchestration-example"}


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
        settings_key = None
        session_cookie = None
        response_started = False
        account = None
        stream_run_id = None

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
            if self.settings_key is not None:
                self.send_header("X-TileSim-Settings-Key", self.settings_key)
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
            # Optional response header for this signed-in browser. The session
            # payload, portable CLI and simulation contract remain unchanged.
            salt = self.headers.get("X-TileSim-Settings-Salt")
            if salt is not None:
                if (not re.fullmatch("[0-9a-f]{32}", salt)
                        or self.headers.get("X-TileSim-Account") != account["user_id"]):
                    return self.deny(409, "account_changed", "请刷新后重试。")
                self.settings_key = assistant_settings.connection_key(bridge.STATE_ROOT, origin, account, salt)
            return bridge.write_json(self, 200, account)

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

        def skill_device(self, route):
            if self.command != "POST" or any(h in self.headers for h in ("Cookie", "Authorization", "X-TileSim-Grant")):
                return self.deny(401, "device_required", "仅支持 Skill 设备请求。")
            limit = {"skill/install": 2048, "skill/import": 16*1024*1024, "skill/simulate": 262144}[route]
            size = self.headers.get("Content-Length", "")
            if (not re.fullmatch("[0-9]{1,8}", size) or not 0 < int(size) <= limit
                    or self.headers.get_content_type() != "application/json"):
                return self.deny(400, "invalid_device_request", "请检查请求大小和格式。")
            raw = self.rfile.read(int(size))
            if route != "skill/install":
                identity = skill_sync.authenticate(store, origin, route, self.headers, raw)
                if not identity:
                    return self.deny(401, "device_invalid", "设备签名无效，请检查时间或重新下载并安装 Skill。")
                if route == "skill/simulate":
                    return self.direct_simulation(identity, raw)
            try:
                data = json.loads(raw.decode("utf-8"), parse_constant=bridge.reject_nonfinite_json,
                                  object_pairs_hook=bridge.operator_execution.reject_duplicate_keys)
                if route == "skill/install":
                    if (re.fullmatch(skill_sync.UUID, data["device_id"])
                            and re.fullmatch("[a-f0-9]{64}", data["ticket"])
                            and re.fullmatch("[a-f0-9]{64}", data["public_key"])
                            and re.fullmatch("[a-zA-Z0-9_-]{1,48}", data["agent"])
                            and skill_devices.bind(store, origin, data["device_id"], data["ticket"],
                                                   bytes.fromhex(data["public_key"]), data["agent"])):
                        return bridge.write_json(self, 200, {"bound": True})
                    return self.deny(401, "ticket_invalid", "安装包已使用、过期或撤销，请重新下载。")
                if not direct_simulation.slot.acquire(blocking=False):
                    return self.deny(429, "skill_busy", "请稍后再导入。")
                try:
                    result = skill_sync.archive(bridge, store, identity, data)
                finally:
                    direct_simulation.slot.release()
                return bridge.write_json(self, 200, result)
            except UniqueViolation:
                return self.deny(409, "skill_duplicate", "重复的设备或运行记录。")
            except (TypeError, AttributeError, ValueError, KeyError, OverflowError, RecursionError):
                return self.deny(400, "invalid_skill_request", "安装信息或运行证据不完整。")

        def direct_simulation(self, identity=None, raw=None):
            if not identity and not trial and os.environ.get("TILESIM_DIRECT_SIMULATION") != "1":
                return self.deny(404, "direct_unavailable", "本站未启用直接仿真。")
            if any(key in self.headers for key in ("Cookie", "Authorization", "X-TileSim-Grant", "Idempotency-Key")):
                return self.deny(400, "unexpected_credentials", "直接仿真无需账号信息或幂等键。")
            if self.command == "GET":
                scenario = self.headers.get("X-TileSim-Scenario", "s1_des_example")
                if scenario not in direct_simulation.SCENARIOS:
                    return self.deny(400, "unsupported_scenario", "请选择内置推理或 PD 分离示例。")
                inputs = bridge.SCENARIOS[scenario]
                return bridge.write_json(self, 200, {
                    "scenario_id": scenario,
                    "runtime_trace": bridge.read_json_file(inputs["trace"]),
                    "topology": bridge.read_json_file(inputs["topology"]),
                })
            length = self.headers.get("Content-Length", "")
            mode = "replay" if identity else self.headers.get("X-TileSim-Mode", "run")
            if (not re.fullmatch("[0-9]{1,6}", length) or not 0 < int(length) <= 262144
                    or self.headers.get_content_type() != "application/json"
                    or mode not in ("run", "replay", "validate")):
                return self.deny(400, "invalid_run_request", "需要有效的仿真模式和不超过 256 KiB 的 JSON 请求。")
            if raw is None:
                raw = self.rfile.read(int(length))
            if not direct_simulation.slot.acquire(blocking=False):
                return bridge.write_error(self, 429, "run_capacity_reached", "直接仿真正在运行。", retryable=True)
            try:
                try:
                    request = json.loads(raw.decode("utf-8-sig"), parse_constant=bridge.reject_nonfinite_json,
                                         object_pairs_hook=bridge.operator_execution.reject_duplicate_keys)
                    command = direct_simulation.prepare(bridge, request)
                except bridge.RequestValidationError as error:
                    return bridge.write_error(self, 400, "invalid_run_request", str(error),
                                              field_path=error.field_path, retryable=False)
                except (RecursionError, TypeError, ValueError, OverflowError):
                    return self.deny(400, "invalid_run_request", "请检查仿真请求的格式和参数。")
                if mode == "validate":
                    return bridge.write_json(self, 200, {"valid": True, "submitted": False})
                if not bridge.public_availability()["execution_ready"]:
                    return self.deny(503, "backend_unavailable", "仿真引擎未就绪。")
                try:
                    response = (direct_simulation.simulate(bridge, command, True, include_inputs=True) if identity
                                else direct_simulation.simulate(bridge, command, mode == "replay", history_store=store))
                    if identity:
                        skill_sync.archive(bridge, store, identity, response, command)
                        response["ephemeral"] = False
                except OverflowError:
                    return self.deny(422, "result_too_large", "仿真结果超过 16 MiB，请缩小规模。")
                return bridge.write_json(self, 200, response)
            except ConnectionError:
                raise
            except (OSError, ValueError, KeyError, TypeError, RecursionError):
                return self.deny(500, "simulation_failed", "无法生成仿真结果。")
            finally:
                direct_simulation.slot.release()

        def dispatch(self):
            path = urlsplit(self.path).path
            if trial:
                if self.headers.get_all("Host") != [urlsplit(origin).netloc]:
                    return self.deny(421, "host_denied", "请使用指定的内网地址。")
            if path == "/api/public/availability" and self.command == "GET":
                return bridge.write_json(self, HTTPStatus.OK, bridge.public_availability())
            if path in ("/api/downloads/tilesim-toolkit.zip", "/downloads/tilesim-toolkit.zip") and self.command == "GET":
                if self.headers.get("Origin") and self.headers.get_all("Origin") != [origin]:
                    return self.deny(403, "origin_denied", "请求来源不匹配。")
                query = urlsplit(self.path).query
                if query not in ("", "platform=win-x64"):
                    return self.send_error(404)
                filename = "tilesim-toolkit-win-x64.zip" if query else "tilesim-toolkit.zip"
                target = bridge.STATIC_ROOT / "downloads" / filename
                if not target.is_file() or target.resolve() != target:
                    return self.deny(404, "archive_unavailable", "Toolkit unavailable.")
                with target.open("rb") as stream:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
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
            if route in ("skill/install", "skill/simulate", "skill/import"):
                return self.skill_device(route)
            if route == "public/simulate" and self.command in ("GET", "POST"):
                return self.direct_simulation()
            if route.startswith("auth/cli/"):
                return self.deny(410, "cli_retired", "请从 /skill 下载新版 TileSim Skill。")
            if "Authorization" in self.headers or "X-TileSim-Grant" in self.headers:
                return self.deny(401, "invalid_session", "Unsupported session.")
            if self.command != "GET" and not self.headers.get("Origin"):
                return self.deny(403, "origin_denied", "请求来源不匹配。")
            cookies = SimpleCookie(self.headers.get("Cookie", ""))
            self.session_token = cookies[cookie].value if cookie in cookies else ""
            if route.startswith("auth/"):
                return self.account_api(route[5:])
            probe = (self.command == "GET" and route in ("manifest", "health", "capabilities")
                     and self.headers.get("X-TileSim-Probe") == "1")
            self.account = store.session(self.session_token, touch=not probe)
            if not self.account:
                return self.deny(401, "login_required", "请先登录。")
            if route == "skill/tickets" and self.command == "POST":
                if self.headers.get("X-TileSim-Account") != self.account["user_id"]:
                    return self.deny(409, "account_changed", "请刷新页面，确认当前账号。")
                issued = skill_devices.issue(store, self.account, origin)
                if not issued:
                    return self.deny(403, "account_disabled", "请重新登录。")
                return bridge.write_json(self, 200, issued)
            if route == "skill/devices" and self.command == "GET":
                return bridge.write_json(self, 200, {"devices": skill_devices.devices(store, self.account["user_id"], origin)})
            if self.command == "DELETE" and re.fullmatch("skill/devices/" + skill_sync.UUID, route):
                if not skill_devices.revoke(store, self.account["user_id"], route.split("/")[-1]):
                    return self.deny(404, "device_unknown", "设备不存在。")
                return bridge.write_json(self, 200, {"revoked": True})
            if self.command == "GET" and route == "history/runs":
                try:
                    raw_query = urlsplit(self.path).query
                    params = parse_qs(raw_query, max_num_fields=4, strict_parsing=True) if raw_query else {}
                    if set(params) - {"q", "source", "status", "page"} or any(len(v) != 1 for v in params.values()):
                        raise ValueError()
                    q = params.get("q", [""])[0].strip()
                    source = params.get("source", [""])[0]
                    status = params.get("status", [""])[0]
                    page = int(params.get("page", ["1"])[0])
                    if (len(q) > 128 or "\x00" in q or not 1 <= page <= 1000000
                            or source not in ("", "web", "direct", "skill", "import")
                            or status not in ("", "preparing", "running", "completed", "failed", "incomplete", "cancelled")):
                        raise ValueError()
                except ValueError:
                    return self.deny(400, "invalid_history_filter", "请检查筛选条件。")
                data = shared_history.page(store, self.account["user_id"], q, source, status, page)
                return bridge.write_json(self, 200, data)
            if self.command == "GET" and re.fullmatch(r"history/runs/run-[a-zA-Z0-9_-]{1,128}/config", route):
                try:
                    config = shared_config.config(bridge, store, route.split("/")[2], self.account["user_id"])
                except LookupError:
                    return self.deny(404, "run_not_found", "找不到该运行记录。")
                if not config:
                    return self.deny(409, "config_unavailable", "原始配置缺失、校验未通过或含不可共享的输入。")
                return bridge.write_json(self, 200, config)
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
            self.settings_key = None
            self.account = self.session_cookie = self.stream_run_id = None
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
            except (OSError, psycopg.Error):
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
