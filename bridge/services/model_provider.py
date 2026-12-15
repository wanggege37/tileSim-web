"""Bounded model discovery and single-model probes for both provider protocols."""

from __future__ import annotations

import asyncio
import json
import re
import time
from urllib.parse import urlsplit

MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,127}")


def catalogue(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
        raise ValueError
    models = {}
    for item in payload["data"]:
        if not isinstance(item, dict):
            continue
        identifier = item.get("id")
        if not isinstance(identifier, str) or not MODEL_ID.fullmatch(identifier):
            continue
        name = item.get("display_name") or item.get("name")
        models[identifier] = name.strip()[:128] if isinstance(name, str) else ""
    return [{"id": key, "name": name or key} for key, name in models.items()]


def output_limit(model, tokens):
    # Newer OpenAI reasoning models reject max_tokens. Older compatible APIs still require it.
    modern = re.match(r"(?:openai/)?(?:o[1-9]|gpt-[5-9])(?:[-.]|$)", model, re.I)
    return {"max_completion_tokens" if modern else "max_tokens": tokens}


def provider_error(status):
    if status in (401, 403):
        return "认证或权限检查失败，请核对 API Key。"
    if status == 429:
        return "供应商已限流，请稍后重试。"
    return "模型请求失败，请核对协议、模型 ID 和供应商地址。"


async def request(client, document, *, after=None):
    listing = document["mode"] == "models"
    openai = document.get("protocol") == "openai"
    base = document["base_url"]
    key = document["api_key"]
    headers = {"Accept": "application/json"}
    if openai:
        headers["Authorization"] = "Bearer " + key
    else:
        base += "/v1"
        headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
        if listing and urlsplit(base).hostname != "api.anthropic.com":
            headers["Authorization"] = "Bearer " + key
    if listing:
        params = {} if openai else {"limit": 100}
        if after:
            params["after" if openai else "after_id"] = after
        stream = client.stream("GET", base + "/models", headers=headers, params=params)
    else:
        model = document["model"]
        body = {"model": model, "messages": [{"role": "user", "content": "OK?"}]}
        body.update(output_limit(model, 1) if openai else {"max_tokens": 1})
        endpoint = "/chat/completions" if openai else "/messages"
        stream = client.stream("POST", base + endpoint, headers=headers, json=body)
    async with stream as response:
        response.raise_for_status()
        data = bytearray()
        async for chunk in response.aiter_bytes():
            data.extend(chunk)
            if len(data) > 2_000_000:
                raise ValueError
        return json.loads(data)


async def probe(document):
    import httpx

    listing = document["mode"] == "models"
    started = time.monotonic()
    try:
        async with asyncio.timeout(7 if listing else 12), httpx.AsyncClient(follow_redirects=False, timeout=6 if listing else 11) as client:
            payload = await request(client, document)
            if listing:
                models = {item["id"]: item for item in catalogue(payload)}
                seen = set()
                while payload.get("has_more") is True and len(seen) < 4:
                    cursor = payload.get("last_id")
                    if not isinstance(cursor, str) or not MODEL_ID.fullmatch(cursor) or cursor in seen:
                        break
                    seen.add(cursor)
                    payload = await request(client, document, after=cursor)
                    models.update((item["id"], item) for item in catalogue(payload))
                if not models:
                    return "error", {"message": "供应商未返回可用模型，请手动输入模型 ID。"}
                return "models", {"models": list(models.values())[:500],
                                  "partial": bool(payload.get("has_more")) or len(models) > 500,
                                  "elapsed_ms": round((time.monotonic() - started) * 1000)}
            if not isinstance(payload, dict):
                raise ValueError
            if document.get("protocol") == "openai":
                choices = payload.get("choices")
                if (not isinstance(choices, list) or not choices or not isinstance(choices[0], dict)
                        or not isinstance(choices[0].get("message"), dict)):
                    raise ValueError
            elif payload.get("type") != "message" or not isinstance(payload.get("content"), list):
                raise ValueError
            return "health", {"elapsed_ms": round((time.monotonic() - started) * 1000)}
    except httpx.HTTPStatusError as error:
        code = error.response.status_code
        if not listing or code in (401, 403, 429):
            return "error", {"message": provider_error(code)}
    except (TimeoutError, httpx.TimeoutException):
        return "error", {"message": "模型目录请求超时，可手动输入模型 ID。" if listing else "模型响应超时，请稍后重试。"}
    except (httpx.HTTPError, ValueError, RecursionError):
        pass
    return "error", {"message": "无法读取模型目录，可手动输入模型 ID。" if listing else "模型测试失败，请检查供应商地址和协议。"}
