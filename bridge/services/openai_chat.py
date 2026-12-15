"""Local Chat Completions turns use the same Skill and allowlisted CLI as Messages."""

import json

from services.claude_tools import TOOL_DESCRIPTION, TOOL_SCHEMA, encode, invoke_cli
from services.model_provider import output_limit, provider_error

TOOL = {"type": "function", "function": {
    "name": "tilesim_cli", "description": TOOL_DESCRIPTION, "parameters": TOOL_SCHEMA,
}}


async def deltas(response):
    if "text/event-stream" not in response.headers.get("content-type", ""):
        payload = json.loads(await response.aread())
        yield payload["choices"][0]["message"]
        return
    finished = False
    async for line in response.aiter_lines():
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            return
        if not data:
            continue
        payload = json.loads(data)
        if "error" in payload:
            raise ValueError
        if payload.get("choices"):
            choice = payload["choices"][0]
            yield choice.get("delta") or {}
            finished = finished or bool(choice.get("finish_reason"))
    if not finished:
        raise ValueError


async def read_answer(response, emit):
    text = ""
    calls = {}
    size = 0
    async for delta in deltas(response):
        content = delta.get("content") or ""
        if not isinstance(content, str):
            raise ValueError
        size += len(content)
        if content:
            emit("text", {"text": content})
            text += content
        for position, part in enumerate(delta.get("tool_calls") or []):
            index = part.get("index", position)
            if not isinstance(index, int) or not 0 <= index < 8:
                raise ValueError
            call = calls.setdefault(index, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}})
            if part.get("id"):
                call["id"] = part["id"]
            for field in ("name", "arguments"):
                fragment = (part.get("function") or {}).get(field) or ""
                size += len(fragment)
                call["function"][field] += fragment
        if size > 160000:
            raise ValueError
    if not calls and not text.strip():
        raise ValueError
    return text, list(calls.values())


async def openai_turn(root, port, document, emit, system):
    import httpx

    messages = [{"role": "system", "content": system},
                {"role": "system", "content": encode({k: document.get(k) for k in ("page", "run_id")})}]
    messages.extend({"role": item["role"], "content": item["text"]} for item in document["messages"])
    model = document["model"]
    body = {"model": model, "messages": messages, "stream": True, "tools": [TOOL], **output_limit(model, 8192)}
    headers = {"Authorization": "Bearer " + document["api_key"], "Accept": "text/event-stream"}
    endpoint = document["base_url"] + "/chat/completions"
    async with httpx.AsyncClient(timeout=60, follow_redirects=False) as client:
        for _ in range(16):
            async with client.stream("POST", endpoint, json=body, headers=headers) as response:
                if not response.is_success:
                    emit("error", {"message": provider_error(response.status_code)})
                    return
                text, calls = await read_answer(response, emit)
            if not calls:
                emit("terminal", {})
                return
            messages.append({"role": "assistant", "content": text or None, "tool_calls": calls})
            for call in calls:
                if not call["id"] or call["function"]["name"] != "tilesim_cli":
                    raise ValueError
                args = json.loads(call["function"]["arguments"])
                if not isinstance(args, dict):
                    raise ValueError
                result = await invoke_cli(root, port, emit, args)
                messages.append({"role": "tool", "tool_call_id": call["id"], "content": result["content"][0]["text"]})
    emit("error", {"message": "本轮工具调用已达上限，请缩小查询范围。"})
