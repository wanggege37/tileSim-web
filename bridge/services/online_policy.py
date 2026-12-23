"""Bounded scheduling controls for the registered two-request online Dense example."""
from __future__ import annotations

from collections import Counter
import json

VERSIONS = {
    "native": "vllm.0.5.prefill_budget.v1",
    "fair": "vllm.0.6.tilesim_fair.v1",
    "mixed": "vllm.v1.mixed_batch.v1",
}
LIMITS = {"max_active_requests": (1, 2), "max_batch_size": (1, 2),
          "max_batch_tokens": (16, 24, 32), "kv_capacity_tokens": (32, 64)}
BASE_FEATURES = ["continuous_batching", "iteration_token_budget"]


def require(test):
    if not test:
        raise ValueError("Invalid online scheduling input or evidence.")


def validate_template(doc):
    config = doc["runtime_config"]
    dense = doc["dense_execution"]
    require(doc["engine_type"] == "vllm" and doc["engine_semantic_version"] == VERSIONS["native"]
            and doc["requested_features"] == BASE_FEATURES and doc["mode"] == "dev"
            and not doc.get("runtime_replay") and not doc.get("runtime_interruptions")
            and not config.get("prefill_decode_separation") and not config.get("chunked_prefill_tokens")
            and config.get("pressure_policy", "disabled") == "disabled"
            and config["kv_page_size_tokens"] == 16 and config["initial_kv_tokens"] == 0
            and config["default_tp_degree"] == 1 and not dense.get("attention_window_tokens")
            and not dense.get("moe_des") and not dense.get("parallel_plan")
            and not dense.get("pd_decode_devices") and not dense.get("tilelang_kernels") and not config.get("prefix_cache"))
    require(len(doc["requests"]) == 2 and all(
        row["prompt_tokens"] == 16 and row["decode_tokens"] == 5 and row["arrival_time_ps"] == 0
        and not row.get("automatic_prefix_cache") and not row.get("prefix_reuse_tokens") and not row.get("prefix_source_request_id")
        and row.get("phase", "request") == "request" for row in doc["requests"]))


def validate_policy(value):
    require(isinstance(value, dict) and set(value) == {*LIMITS, "scheduler", "incremental_kv"}
            and isinstance(value["scheduler"], str) and value["scheduler"] in VERSIONS
            and type(value["incremental_kv"]) is bool
            and all(type(value[k]) is int and value[k] in options for k, options in LIMITS.items())
            and value["max_batch_size"] <= value["max_active_requests"])
    return dict(value)


def apply_policy(raw, policy):
    doc = json.loads(raw)
    validate_template(doc)
    validate_policy(policy)
    doc["engine_semantic_version"] = VERSIONS[policy["scheduler"]]
    if policy["scheduler"] == "mixed":
        doc["requested_features"].extend(["chunked_prefill", "mixed_batching"])
    config = doc["runtime_config"]
    config.update({key: policy[key] for key in LIMITS})
    config["pressure_policy"] = "tilesim.incremental_recompute.v1" if policy["incremental_kv"] else "disabled"
    return doc


def device_calls(operations):
    calls = {}
    for index, op in enumerate(operations):
        if op["resource_kind"] != "device" or op["state"] != "completed":
            continue
        attrs = op["attributes"]
        call = attrs.get("model_execution_call_id")
        if not call or "recompute" not in attrs:
            continue
        require(attrs["recompute"] in ("true", "false"))
        identity = (attrs["batch_id"], attrs["iteration_id"], attrs["recompute"] == "true")
        require(calls.setdefault(call, (identity, index))[0] == identity)
    return calls


def audit_schedule(policy, trace, execution, events, operations):
    """Only explicit BatchIssue members and completed device operations attest to a call."""
    require(execution["engine"] == "vllm" and execution["version"] == trace["engine_semantic_version"] == VERSIONS[policy["scheduler"]]
            and execution["semantic_profile_applied"] is True and execution["batch_source"] == "engine_selected")
    expected = {row["request_id"]: row["decode_tokens"] for row in trace["requests"]}
    calls = device_calls(operations)
    issued = {}
    outputs = set()
    rows = []
    for index, event in enumerate(events):
        kind = event["kind"]
        if kind not in ("batch_issue", "decode_step", "memory_backpressure"):
            continue
        call = event["model_execution_call_id"]
        rid = event["request_id"]
        if kind == "decode_step":
            require(call in issued and rid in issued[call]["members"] and not issued[call]["recompute"]
                    and event["batch_id"] == issued[call]["batch_id"]
                    and event["iteration_id"] == issued[call]["iteration_id"]
                    and (call, rid) not in outputs)
            outputs.add((call, rid))
            continue
        fields = dict(part.split("=", 1) for part in event["detail"].split(";") if "=" in part)
        if kind == "memory_backpressure":
            if fields.get("action") == "discard_for_recompute":
                require(policy["incremental_kv"] and rid in expected)
                rows.append(dict(event_index=index, time_ps=event["event_time_ps"], phase="discard", members=[rid]))
            continue
        members = event["batch_request_ids"]
        require(call and call not in issued and call in calls and isinstance(members, list)
                and 0 < len(members) <= policy["max_batch_size"] and len(set(members)) == len(members)
                and set(members) <= expected.keys())
        (batch, iteration, recompute), operation_index = calls[call]
        require(batch == event["batch_id"] and iteration == event["iteration_id"]
                and (not recompute or policy["incremental_kv"]))
        prefill, decode, budget = (int(fields[k]) for k in ("prefill_tokens", "decode_tokens", "max_batch_tokens"))
        phase = event["model_phase"]
        require(budget == policy["max_batch_tokens"] and min(prefill, decode) >= 0
                and 0 < prefill + decode <= budget
                and phase == ("mixed" if prefill and decode else "prefill" if prefill else "decode")
                and (phase != "mixed" or policy["scheduler"] == "mixed"))
        row = dict(event_index=index, operation_index=operation_index, time_ps=event["event_time_ps"],
                   batch_id=batch, call_id=call, iteration_id=iteration, phase=phase, members=members,
                   prefill_tokens=prefill, decode_tokens=decode, recompute=recompute)
        issued[call] = row
        rows.append(row)
    require(issued.keys() == calls.keys() and Counter(rid for _, rid in outputs) == expected)
    return dict(policy=policy, engine_version=execution["version"], rows=rows)
