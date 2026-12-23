"""One bounded TP2 recovery plan, verified against committed runtime and resource events."""
from collections import Counter

from services.online_policy import device_calls

TAKEOVER = ("first", "retry")


def require(condition):
    if not condition:
        raise ValueError("Recovery plan or execution evidence is inconsistent.")


def profile(doc, topology):
    cfg = doc["runtime_config"]
    rows = doc["requests"]
    participants = cfg["default_participants"]
    devices = topology["topology"]["devices"]
    require(doc["mode"] == "replay" and not doc.get("runtime_interruptions") and not doc.get("runtime_replay")
            and doc["dense_execution"]["explicit_rank_execution"] is True
            and cfg["default_tp_degree"] == 2 and participants == ["gpu0", "gpu1"]
            and not cfg.get("prefill_decode_separation") and cfg["max_batch_size"] >= 2
            and len(rows) == 2 and all(row["arrival_time_ps"] == 0 and row["decode_tokens"] == 3
                                       and row["request_id"] == f"q{i}" and row["prompt_tokens"] == 64+i
                                       for i, row in enumerate(rows))
            and {d["device_id"] for d in devices} == {*participants, "gpu2"} and len(devices) == 3
            and all(d["device_type"] == "GPU" and d["gpu_model"] == "test-homogeneous" for d in devices))
    return dict(requests=[r["request_id"] for r in rows], participants=participants, standby_device="gpu2",
                checkpoints=[1, 2], detection_ps=2_000_000, attempt_ps=1_000_000,
                backoff_ps=500_000, timeout_ps=6_000_000, max_attempts=3, pause_ps=3_000_000)


def validate(item, plan):
    p = item.get("recovery_profile")
    require(p and item["resource_id"] == "rank_recovery" and isinstance(plan, dict)
            and plan.get("mode") in (*TAKEOVER, "retain", "recompute")
            and plan.get("request_id") in p["requests"]
            and type(plan.get("after_output_tokens")) is int and plan["after_output_tokens"] in p["checkpoints"])
    fields = {"request_id", "after_output_tokens", "mode"}
    if plan["mode"] in TAKEOVER:
        fields.add("failed_device")
        require(plan.get("failed_device") in p["participants"] and p["standby_device"] not in p["participants"])
    require(set(plan) == fields)
    return dict(plan)


def interruption(p, plan):
    mode = plan["mode"]
    spec = dict(request_id=plan["request_id"], after_output_tokens=plan["after_output_tokens"],
                cache_policy="retain" if mode == "retain" else "recompute", resume_delay_ps=p["pause_ps"])
    if mode in TAKEOVER:
        spec.update(resume_delay_ps=p["attempt_ps"], rank_failover=dict(
            failed_device=plan["failed_device"], standby_device=p["standby_device"], weights_preloaded=True,
            detection_ps=p["detection_ps"], ready_after_ps=0 if mode == "first" else p["timeout_ps"],
            retry_backoff_ps=p["backoff_ps"], timeout_ps=p["timeout_ps"], max_attempts=p["max_attempts"]))
    return spec


def check_placement(evidence, p, plan, loss, resume):
    """Confirm both physical endpoints and logical rank positions across the outage."""
    expected = list(p["participants"])
    if plan["mode"] in TAKEOVER:
        expected[expected.index(plan["failed_device"])] = p["standby_device"]
    placements = [set(), set()]
    paths = [set(), set()]
    for row in evidence["resource_operations"]:
        if row["resource_kind"] != "device":
            continue
        attrs = row["attributes"]
        after = row["start_time_ps"] >= resume
        group = expected if after else p["participants"]
        rank = attrs["tp_rank"]
        require(row["state"] == "completed" and rank in ("0", "1") and group[int(rank)] == attrs["placement_id"])
        if plan["mode"] in TAKEOVER:
            require(after or row["completion_time_ps"] <= loss)
        placements[after].add(attrs["placement_id"])
    for row in evidence["fabric"]["timeline"]:
        after = row["start_time_ps"] >= resume
        if plan["mode"] in TAKEOVER:
            require(after or row["finish_time_ps"] <= loss)
        paths[after].update(row["actual_path"])
    require(placements == paths == [set(p["participants"]), set(expected)])
    return expected


def project(p, plan, trace, events, report, metrics):
    evidence = report["evidence"]
    operations = evidence["resource_operations"]
    calls = device_calls(operations)
    trigger = plan["request_id"]
    checkpoint = plan["after_output_tokens"]
    takeover = plan["mode"] in TAKEOVER
    affected = p["requests"] if takeover else [trigger]
    rebuild = set() if plan["mode"] == "retain" else set(affected)
    requests = {r["request_id"]: r for r in trace["requests"]}
    require(list(requests) == p["requests"] and trace["runtime_interruptions"] == [interruption(p, plan)])
    outputs = {rid: [] for rid in requests}
    completed = {}
    issued = {}
    for index, event in enumerate(events):
        rid = event["request_id"]
        if event["kind"] == "batch_issue":
            call = event["model_execution_call_id"]
            require(call in calls and call not in issued and calls[call][0][:2] == (event["batch_id"], event["iteration_id"]))
            issued[call] = event["batch_request_ids"]
        if event["kind"] == "decode_step":
            call = event["model_execution_call_id"]
            require(rid in requests and call in issued and rid in issued[call] and not calls[call][0][2]
                    and calls[call][0][:2] == (event["batch_id"], event["iteration_id"])
                    and call not in [v[0] for v in outputs[rid]] and rid not in completed)
            outputs[rid].append((call, event["event_time_ps"], index))
        if event["kind"] == "complete":
            require(rid in requests and rid not in completed and len(outputs[rid]) == requests[rid]["decode_tokens"])
            completed[rid] = index
    require(completed.keys() == requests.keys() and issued.keys() == calls.keys()
            and Counter(r["request_id"] for r in metrics) == Counter(requests.keys())
            and all(r["status"] == "completed" and r["decode_step_count"] == len(outputs[r["request_id"]]) for r in metrics))
    call, loss, boundary = outputs[trigger][checkpoint-1]
    require(all(outputs[rid][checkpoint-1][:2] == (call, loss) for rid in affected))
    controls = [(i, e) for i, e in enumerate(evidence["des_events"])
                if e["event_kind"] in ("rank_loss_detected", "rank_takeover_attempt", "runtime_resume")]
    expected = []
    if takeover:
        expected.append(("rank_loss_detected", loss + p["detection_ps"]))
        attempts = 1 if plan["mode"] == "first" else p["max_attempts"]
        for i in range(attempts):
            expected.append(("rank_takeover_attempt", loss + p["detection_ps"] + (i+1)*p["attempt_ps"] + i*p["backoff_ps"]))
        resume = expected[-1][1]
        require(resume <= loss + p["timeout_ps"])
    else:
        resume = loss + p["pause_ps"]
    expected.append(("runtime_resume", resume))
    require([(e["event_kind"], e["event_time_ps"]) for _, e in controls] == expected
            and all(e["subject_id"] == trigger for _, e in controls))
    waits = [(r["explained_entity"]["id"], c["start_time_ps"], c["end_time_ps"])
             for r in report["requests"] for c in r["cause_chain"] if c["cause_code"] == "runtime_preemption_wait"]
    require(sorted(waits) == sorted((rid, loss, resume) for rid in affected))
    after = check_placement(evidence, p, plan, loss, resume)
    rows = [dict(kind="checkpoint", time_ps=loss, index=boundary, source="runtime")]
    rows.extend(dict(kind=e["event_kind"], time_ps=e["event_time_ps"], index=i, source="des") for i, e in controls)
    releases = Counter()
    restored = set()
    rebuild_calls = {key for key, (identity, _) in calls.items() if identity[2]}
    require(len(rebuild_calls) == int(bool(rebuild)))
    for index, op in enumerate(operations):
        if op["resource_kind"] != "kv_cache":
            continue
        attrs = op["attributes"]
        rid = attrs["request_id"]
        if op["operation_kind"] == "release":
            releases[rid] += 1
            if op["completion_time_ps"] == loss:
                require(rid in rebuild and op["state"] == "completed")
                rows.append(dict(kind="release", request_id=rid, time_ps=loss, index=index, source="operation"))
        if op["operation_kind"] == "allocate" and attrs.get("recompute") == "true":
            require(rid in rebuild and rid not in restored and op["bytes"] > 0 and op["start_time_ps"] >= resume
                    and op["state"] == "completed"
                    and attrs["model_execution_call_id"] in rebuild_calls and attrs["data_begin_token"] == "0"
                    and int(attrs["data_end_token"]) == requests[rid]["prompt_tokens"] + checkpoint - 1)
            restored.add(rid)
            rows.append(dict(kind="allocate", request_id=rid, time_ps=op["start_time_ps"], index=index,
                             source="operation", context_tokens=attrs["data_end_token"]))
    require(restored == rebuild and releases == Counter({rid: 1 + int(rid in rebuild) for rid in requests})
            and Counter(row["request_id"] for row in rows if row["kind"] == "release") == Counter(rebuild))
    for key in rebuild_calls:
        require(set(issued[key]) == rebuild)
        index, first = min(((i, op) for i, op in enumerate(operations) if op["resource_kind"] == "device"
                           and op["attributes"]["model_execution_call_id"] == key), key=lambda pair: pair[1]["start_time_ps"])
        require(first["start_time_ps"] >= resume)
        rows.append(dict(kind="recompute", time_ps=first["start_time_ps"], index=index, source="operation"))
    for rid in affected:
        _, time, index = outputs[rid][checkpoint]
        require(time >= resume)
        rows.append(dict(kind="next_output", request_id=rid, time_ps=time, index=index, source="runtime"))
    require(all(type(r["time_ps"]) is int and 0 <= r["time_ps"] < 2**64 for r in rows))
    return dict(plan=plan, affected=affected, before=p["participants"], after=after,
                outputs={rid: len(steps) for rid, steps in outputs.items()}, rows=sorted(rows, key=lambda r: r["time_ps"]))
