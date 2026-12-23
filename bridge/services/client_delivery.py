"""Project the post-write FIFO simulation onto a run-bound, public request timeline."""
from __future__ import annotations

import hashlib
import json


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(condition):
    if not condition:
        raise ValueError("Invalid stream delivery evidence or profile.")


def unsigned(value):
    return type(value) is int and 0 <= value < 2**64


def by_request(rows):
    require(isinstance(rows, list) and 0 < len(rows) <= 128)
    result = {row["request_id"]: row for row in rows}
    require(len(result) == len(rows) and all(isinstance(key, str) and key for key in result))
    return result


def validate_profile(profile, requests):
    require(profile["schema_version"] == "tilesim.stream_delivery.v1"
            and profile["profile_id"] == "synthetic-stream-v1"
            and set(profile) == {"schema_version", "profile_id", "transport_ps", "client_service_ps", "chunks"}
            and unsigned(profile["transport_ps"]) and unsigned(profile["client_service_ps"]))
    inputs = by_request(requests)
    require(isinstance(profile["chunks"], dict) and profile["chunks"].keys() == inputs.keys())
    for rid, chunks in profile["chunks"].items():
        require(isinstance(chunks, list) and 0 < len(chunks) <= 128)
        for chunk in chunks:
            require(set(chunk) == {"tokens", "visible"} and type(chunk["visible"]) is bool
                    and unsigned(chunk["tokens"]) and 0 < chunk["tokens"] <= 4096)
        require(sum(chunk["tokens"] for chunk in chunks) == inputs[rid]["decode_tokens"])


def project_request(row, engine, expected):
    chunks = row["chunks"]
    require(isinstance(chunks, list) and len(chunks) == len(expected))
    require(engine["arrived"] is True and engine["has_first_token_time"] is True and engine["completed"] is True)
    previous = engine["first_token_time_ps"]
    require(unsigned(previous) and unsigned(engine["completion_time_ps"]))
    first_visible = None
    tokens = []
    for part, spec in zip(chunks, expected, strict=True):
        time = part["delivery_ps"]
        require(unsigned(time) and time >= previous and unsigned(part["flush_ps"])
                and engine["first_token_time_ps"] <= part["flush_ps"] <= time
                and part["visible"] is spec["visible"] and part["tokens"] == spec["tokens"])
        if spec["visible"] and first_visible is None:
            first_visible = time
        tokens.extend([time] * spec["tokens"])
        previous = time
    require(chunks[-1]["flush_ps"] == engine["completion_time_ps"]
            and tokens == row["token_delivery_ps"] and unsigned(row["first_chunk_ps"])
            and row["first_chunk_ps"] == tokens[0]
            and row["first_visible_ps"] == first_visible
            and (row["ttft_ps"] is None if first_visible is None else unsigned(row["ttft_ps"]))
            and row["has_tpot_sample"] is (first_visible is not None and len(tokens) > 1)
            and (unsigned(row["tpot_ps"]) if row["has_tpot_sample"] else row["tpot_ps"] is None)
            and unsigned(row["end_to_end_latency_ps"]))
    return dict(request_id=row["request_id"], first_chunk_ps=tokens[0], first_visible_ps=first_visible,
                last_delivery_ps=tokens[-1], ttft_ps=row["ttft_ps"], has_tpot_sample=row["has_tpot_sample"],
                tpot_ps=row["tpot_ps"], end_to_end_latency_ps=row["end_to_end_latency_ps"])


def project_delivery(run_id, requests, profile, receipt, read):
    validate_profile(profile, requests)
    raw = read("client_delivery.json")
    source = json.loads(raw)
    require(receipt["path"] == "client_delivery.json" and receipt["sha256"] == sha(raw)
            and source["schema_version"] == "tilesim.stream_delivery_result.v1"
            and receipt["profile"] == source["profile_id"] == profile["profile_id"]
            and receipt["scope"] == source["scope"])
    inputs = by_request(requests)
    rows = by_request(source["requests"])
    require(rows.keys() == inputs.keys())
    digests = {}
    engines = {}
    for name in ("runtime-requests", "runtime-analysis"):
        data = read(name + ".json")
        artifact = json.loads(data)
        require(artifact["run_id"] == run_id)
        current = by_request(artifact["requests"])
        require(current.keys() == inputs.keys() and (not engines or engines == current))
        engines = current
        digests[name] = sha(data)
    projected = []
    for rid, row in rows.items():
        require(engines[rid]["arrival_time_ps"] == inputs[rid]["arrival_time_ps"])
        projected.append(project_request(row, engines[rid], profile["chunks"][rid]))
    # Only stream_delivery_result.v1 uses the engine's unshifted simulated timestamps.
    public = dict(schema_version="tilesim.bridge.client_delivery.v1", run_id=run_id,
                  profile_id=profile["profile_id"], source_sha256=sha(raw), runtime_sha256=digests,
                  clock_origin="engine_simulation", source="synthetic_prediction", requests=projected)
    return json.dumps(public, allow_nan=False).encode()
