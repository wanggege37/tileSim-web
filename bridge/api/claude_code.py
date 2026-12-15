"""Same-origin desktop assistant endpoint. Credentials live for one request."""

import asyncio
import shutil
from http import HTTPStatus
from urllib.parse import urlsplit

from api.responses import write_sse_event
from services import claude_code


def local_request(handler):
    host = handler.headers.get("Host", "")
    origin = handler.headers.get("Origin", "")
    try:
        parsed = urlsplit(origin)
        return (handler.client_address[0] in claude_code.LOOPBACK and parsed.hostname in claude_code.LOOPBACK
                and parsed.username is None and parsed.port != 0 and parsed.scheme in ("http", "https")
                and origin == f"{parsed.scheme}://{host}" and parsed.netloc == host
                and handler.headers.get_content_type() == "application/json")
    except ValueError:
        return False


def handle(handler, root, read_json, write_error, add_headers):
    if not local_request(handler):
        return write_error(handler, HTTPStatus.FORBIDDEN, "local_only", "请从本机 TileSim 页面连接。", retryable=False)
    try:
        document = claude_code.validate(read_json(handler, max_bytes=400000, reject_duplicates=True))
    except (ValueError, RecursionError):
        return write_error(handler, HTTPStatus.BAD_REQUEST, "invalid_claude_request",
                           "请检查 API Key、模型名称和 Base URL。网关需使用 HTTPS 或本机地址。", retryable=False)
    try:
        sdk = None
        if document["mode"] == "chat":
            if document["protocol"] == "anthropic":
                import claude_agent_sdk as sdk
            if (not shutil.which("node") or not (root / "tools/tilesim-cli/tilesim.mjs").is_file()
                    or not (root / "skills/tilesim-cli/SKILL.md").is_file()):
                raise ImportError
        if sdk is None:
            import httpx  # Optional dependency for discovery, tests and OpenAI chat.
    except ImportError:
        return write_error(handler, HTTPStatus.SERVICE_UNAVAILABLE, "claude_unavailable",
                           "本机助手依赖尚未安装，请检查 Bridge 环境和 TileSim CLI。", retryable=False)

    handler.send_response(HTTPStatus.OK)
    handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Accel-Buffering", "no")
    handler.send_header("Connection", "close")
    add_headers(handler)
    handler.end_headers()
    handler.close_connection = True

    def emit(event, data):
        write_sse_event(handler, event=event, data=data)

    try:
        asyncio.run(claude_code.stream(sdk, root, handler.server.server_port, document, emit))
    except (BrokenPipeError, ConnectionResetError):
        return
    except TimeoutError:
        emit("error", {"message": "模型响应超时，请稍后重试。"})
    except Exception:
        # SDK exceptions can include upstream response bodies and headers.
        emit("error", {"message": claude_code.GENERIC_ERROR})
