"""Typed TileSim CLI tools for the local assistant."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from pathlib import Path


COMMANDS = {
    "site.doctor": (),
    "site.catalog": (),
    "experiment.fields": (),
    "experiment.template": ("scenario_id",),
    "experiment.validate": (),
    "run.list": (),
    "run.get": ("run_id",),
    "run.summary": ("run_id",),
    "run.compare": ("run_id", "against"),
    "run.wait": ("run_id",),
    "report.list": ("run_id",),
    "artifact.list": ("run_id",),
    "artifact.get": ("run_id", "artifact_id"),
}
VISUAL_METRICS = ("end_to_end_latency_us", "throughput_requests_per_second", "complete_events", "fabric_record_count")
REFERENCES = ("reporting", "recovery", "request-examples")
TOOL_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["command"],
    "properties": {
        "command": {"type": "string", "enum": [*COMMANDS, "skill.reference", "experiment.propose", "display.table", "display.chart"]},
        "run_ids": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 6},
        "metric": {"type": "string", "enum": list(VISUAL_METRICS)},
        "chart": {"type": "string", "enum": ["bar", "line"]},
        "reference": {"type": "string", "enum": list(REFERENCES)},
        "scenario_id": {"type": "string"}, "run_id": {"type": "string"}, "artifact_id": {"type": "string"},
        "against": {"type": "string", "description": "Second distinct run ID for run.compare"},
        "status": {"type": "string", "enum": ["preparing", "running", "completed", "failed", "cancelled", "incomplete"]},
        "limit": {"type": "integer", "minimum": 1, "description": "Maximum matching rows from run.list"},
        "request_json": {"type": "string", "description": "Complete CreateRunRequest as a JSON string for validate or propose. Preserve exact integers."},
        "pointer": {"type": "string", "description": "Optional JSON Pointer into the CLI output, e.g. /runs/0"},
        "offset": {"type": "integer", "minimum": 0, "description": "Start character for the next page of a large result"},
    },
}


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def page(value, pointer, offset):
    if not isinstance(pointer, str) or type(offset) is not int or offset < 0:
        raise ValueError
    if pointer:
        if not pointer.startswith("/") or re.search(r"~(?![01])", pointer):
            raise ValueError
        for part in pointer.split("/")[1:]:
            key = part.replace("~1", "/").replace("~0", "~")
            if isinstance(value, list) and not re.fullmatch(r"0|[1-9][0-9]*", key):
                raise ValueError
            value = value[int(key)] if isinstance(value, list) else value[key]
    text = encode(value)
    if len(text) <= 12000:
        return text
    end = offset + 12000
    return encode({"excerpt": text[offset:end], "next_offset": end if end < len(text) else None,
                   "keys": list(value)[:80] if isinstance(value, dict) else None})


async def cli(root: Path, port: int, command: str, args: dict, body: str | None):
    node = shutil.which("node")
    if not node:
        raise OSError("Node.js unavailable")
    flags = []
    for key in COMMANDS[command]:
        value = args.get(key)
        if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,159}", value):
            raise ValueError
        flags.extend(["--" + key.replace("_", "-"), value])
    if body is not None:
        flags.extend(["--input", "-"])
    if command == "artifact.get":
        pointer = args.get("pointer", "")
        if not isinstance(pointer, str) or (pointer and not pointer.startswith("/")):
            raise ValueError
        flags.extend(["--with-source", "--pointer", pointer])
    if command == "run.list":
        if "status" in args:
            if args["status"] not in TOOL_SCHEMA["properties"]["status"]["enum"]:
                raise ValueError
            flags.extend(["--status", args["status"]])
        if "limit" in args:
            if type(args["limit"]) is not int or args["limit"] < 1:
                raise ValueError
            flags.extend(["--limit", str(args["limit"])])
    process = await asyncio.create_subprocess_exec(
        node, str(root / "tools/tilesim-cli/tilesim.mjs"), *command.split("."), *flags,
        "--base-url", f"http://127.0.0.1:{port}", "--timeout", "18",
        env={"PATH": os.defpath}, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(body.encode() if body else b""), timeout=24)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
    if not stdout or process.returncode not in (0, 2, 3, 4):
        raise OSError("TileSim CLI failed")
    output = json.loads(stdout)
    if command == "site.doctor":
        return {"api_compatible": output["api_compatible"], "schema_current": output["schema_current"],
                "execution_ready": output["health"]["execution_ready"]}
    if command == "experiment.validate":
        output.pop("descriptor", None)
    if command == "run.list":
        return {"runs": [{k: run.get(k) for k in ("run_id", "run_name", "status", "scenario_id", "created_at")}
                         for run in output["runs"]]}
    return output


TOOL_DESCRIPTION = (
    "Use run.summary with run_id for compact verified results. run.compare requires run_id and against. "
    "Use skill.reference for examples. experiment.propose validates a request "
    "and presents it to the user for submission. Never starts a run."
)


async def invoke_cli(root, port, emit, args):
    command = args.get("command")
    if not isinstance(command, str) or command not in TOOL_SCHEMA["properties"]["command"]["enum"]:
        return {"content": [{"type": "text", "text": "Unsupported command"}], "isError": True}
    emit("tool", {"command": command, "state": "running"})
    failed = False
    evidence = {}
    try:
        if command in ("display.table", "display.chart"):
            ids = args.get("run_ids", [args.get("run_id")])
            kind = "table" if command == "display.table" else args.get("chart", "bar")
            metric = args.get("metric", VISUAL_METRICS[0])
            if (not isinstance(ids, list) or not 1 <= len(ids) <= 6 or len(set(ids)) != len(ids)
                    or kind not in ("table", "bar", "line") or metric not in VISUAL_METRICS):
                raise ValueError
            runs = [await cli(root, port, "run.summary", {"run_id": run_id}, None) for run_id in ids]
            evidence["visual"] = {"kind": kind, "metric": metric, "runs": runs}
            evidence["reports"] = runs
            result = {"displayed": kind, "metric": metric, "runs": [
                {"run_id": row["run_id"], "status": row["status"],
                 "values": {key: (row.get("report") or {}).get(key) for key in VISUAL_METRICS}} for row in runs]}
        elif command == "skill.reference":
            reference = args.get("reference")
            if reference not in REFERENCES:
                raise ValueError
            result = (root / "skills/tilesim-cli/references" / f"{reference}.md").read_text(encoding="utf-8")
        else:
            body = None
            action = command
            if command in ("experiment.validate", "experiment.propose"):
                action = "experiment.validate"
                body = args.get("request_json")
                if not isinstance(body, str) or len(body) > 64000 or not isinstance(json.loads(body), dict):
                    raise ValueError
            result = await cli(root, port, action, args, body)
            if command == "site.doctor":
                failed = not all(result.values())
            if action == "experiment.validate":
                failed = result.get("valid") is not True
                if command == "experiment.propose" and not failed:
                    emit("proposal", {"request_json": body})
                    result["awaiting_user_submission"] = True
        pointer = args.get("pointer", "")
        if command == "artifact.get":
            # The CLI verified the bytes and resolved the pointer before writing to stdout.
            # Only the source identity travels to the evidence link in the dashboard.
            source = result["source"]
            result = result["value"]
            if (source["run_id"] != args["run_id"] or source["artifact_id"] != args["artifact_id"]
                    or source["pointer"] != pointer or not re.fullmatch(r"[a-f0-9]{64}", source["sha256"])):
                raise ValueError
            pointer = ""
        text = page(result, pointer, args.get("offset", 0))
        # Attach only compact workspace results, never model text or arbitrary artifact contents.
        if command == "artifact.get":
            evidence["source"] = {key: source[key] for key in ("run_id", "artifact_id", "sha256", "pointer")}
        elif command == "run.summary":
            evidence["reports"] = [result]
        elif command == "run.compare":
            evidence["reports"] = result["runs"]
        elif command == "run.list":
            evidence["recent"] = result["runs"]
        elif command == "site.doctor":
            evidence["checks"] = result
    except (KeyError, ValueError, TypeError, IndexError, RecursionError):
        failed = True
        text = "Invalid arguments, request JSON or JSON Pointer. Check the command schema."
    except (OSError, TimeoutError):
        failed = True
        text = "TileSim CLI unavailable, timed out or returned an error. Check the IDs and site.doctor."
    emit("tool", {"command": command, "state": "failed" if failed else "done", **evidence})
    return {"content": [{"type": "text", "text": text}], "isError": failed}


def tool_server(sdk, root, port, emit):
    @sdk.tool("cli", TOOL_DESCRIPTION, TOOL_SCHEMA)
    async def invoke(args):
        return await invoke_cli(root, port, emit, args)

    return sdk.create_sdk_mcp_server(name="tilesim", tools=[invoke])
