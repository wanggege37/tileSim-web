"""Bounded synthetic physical PD. Only registered layouts can reach the runner."""
import hashlib
import json
import os

NAME = "dense_pd_handoff"


class InvalidOption(ValueError):
    pass


def enabled(root, key):
    path = root / "deploy/web-contract.json"
    if os.environ.get("TILESIM_DISABLE_" + key.upper()) == "1" or not path.is_file():
        return False
    try:
        return json.loads(path.read_bytes())["capabilities"][key] == "v1"
    except (ValueError, KeyError, TypeError, OSError):
        return False


def profile(trace, topology):
    cfg, dense = trace["runtime_config"], trace["dense_execution"]
    pre, dec = cfg["default_participants"], dense["pd_decode_devices"]
    devices = [x["device_id"] for x in topology["topology"]["devices"] if x["device_type"] == "GPU"]
    if not (trace["engine_semantic_version"] == "vllm.0.6.tilesim_pd.v1"
            and trace["engine_type"] == "vllm" and trace["mode"] == "replay"
            and "disaggregated_serving" in trace["requested_features"]
            and cfg["prefill_decode_separation"] is True and cfg["default_tp_degree"] == 2
            and dense["explicit_rank_execution"] is True and "pd_handoff_chunk_bytes" not in dense
            and pre == ["gpu0", "gpu1"] and dec == ["gpu2", "gpu3"]
            and dense["pd_prefill_device"] == pre[0] and dense["pd_decode_device"] == dec[0]
            and sorted(devices) == pre + dec and len(trace["requests"]) == 2
            and len({r["kv_handoff_id"] for r in trace["requests"] if r["kv_handoff_id"]}) == 2
            and all(dense["device_placements"][k]["kv_capacity_bytes"] >= 16384 for k in devices)):
        raise ValueError("Invalid physical PD template.")
    return dict(layouts=[dict(layout_id="tp2_to_tp2", prefill_devices=pre, decode_devices=dec),
                         dict(layout_id="tp1_to_tp1", prefill_devices=pre[:1], decode_devices=dec[:1])],
                default_layout_id="tp2_to_tp2", default_transfer="whole",
                allowed_chunk_bytes=[4096, 6000], min_chunk_bytes=1024, max_chunk_bytes=65536)


def validate(item, body):
    catalog = item.get("pd_profile")
    if not catalog and "pd_handoff" not in body:
        return None
    pd = body.get("pd_handoff")
    if (not catalog or not isinstance(pd, dict) or set(pd) - {"layout_id", "chunk_bytes"}
            or set(body) - {"resource_id", "sha256", "pd_handoff", "report_mode"}):
        raise InvalidOption("/pd_handoff")
    if pd.get("layout_id") not in [row["layout_id"] for row in catalog["layouts"]]:
        raise InvalidOption("/pd_handoff/layout_id")
    if "chunk_bytes" in pd:
        size = pd["chunk_bytes"]
        if type(size) is not int or not catalog["min_chunk_bytes"] <= size <= catalog["max_chunk_bytes"]:
            raise InvalidOption("/pd_handoff/chunk_bytes")
    return dict(pd)


def apply(trace, pd):
    dense = trace["dense_execution"]
    if "chunk_bytes" in pd:
        dense["pd_handoff_chunk_bytes"] = pd["chunk_bytes"]
    if pd["layout_id"] == "tp1_to_tp1":
        trace["runtime_config"].update(default_tp_degree=1, default_participants=["gpu0"])
        for request in trace["requests"]:
            del request["kv_handoff_id"], request["disaggregation_group_id"]
        del dense["pd_decode_devices"], dense["explicit_rank_execution"]
        dense["device_placements"] = {k: dense["device_placements"][k] for k in ("gpu0", "gpu2")}
    return trace


def verify(condition):
    if not condition:
        raise ValueError("Inconsistent physical handoff evidence.")


def integer(n):
    verify(type(n) is int and n >= 0)
    return n


def project(read, trace, original, pd, run_id):
    verify(all(trace[k] == original[k] for k in original if k != "trace_provenance"))
    hashes = {}

    def artifact(key, filename):
        raw = read(filename)
        obj = json.loads(raw)
        verify(obj["run_id"] == run_id)
        hashes[key] = hashlib.sha256(raw).hexdigest()
        return obj

    metrics = artifact("metrics", "metrics.json")
    events = artifact("runtime-events", "runtime.json")["events"]
    flows = artifact("execution-replay", "execution-replay.json")["fabric"]["timeline"]
    ops = artifact("request-attribution", "evidence.json")["evidence"]["resource_operations"]
    summary = metrics["system_summary"]["pd_disaggregation"]
    requests = {row["request_id"]: row for row in trace["requests"]}
    rows = {row["request_id"]: row for row in metrics["request_metrics"]}
    verify(rows.keys() == requests.keys() and len(rows) == len(metrics["request_metrics"]))
    pre = trace["runtime_config"]["default_participants"]
    dense = trace["dense_execution"]
    dec = dense.get("pd_decode_devices", [dense["pd_decode_device"]])
    pairs = dict(zip(pre, dec, strict=True))
    chunks, phases, ready, decode = {}, set(), {}, {}
    for i, event in enumerate(events):
        if event["kind"] == "kv_handoff_ready":
            rid = event["request_id"]
            verify(rid in requests and rid not in ready)
            ready[rid] = (i, integer(event["event_time_ps"]))
    for op in ops:
        a = op["attributes"]
        if op["resource_kind"] == "device" and a.get("execution_phase") == "decode":
            rid = a["data_request_id"]
            start = integer(op["start_time_ps"])
            verify(start >= ready[rid][1])
            decode[rid] = min(start, decode.get(rid, start))
    for i, flow in enumerate(flows):
        a = flow["resource_annotations"]
        if a.get("transfer_purpose") != "pd_handoff" and a.get("transfer_kind") != "pd_kv_handoff":
            continue
        rid, phase = flow["request_id"], flow["phase_id"]
        source, dest, hid = a["source_device_id"], a["destination_device_id"], a["pd_handoff_id"]
        verify(a["source_module"] == "kv_cache" and a["transfer_purpose"] == "pd_handoff"
               and a["transfer_kind"] == "pd_kv_handoff" and a["not_s5_collective"] == "true"
               and phase and phase not in phases and hid and pairs[source] == dest
               and hid == requests[rid].get("kv_handoff_id", hid))
        if len(pre) > 1:
            verify(a["source_rank_id"] == source and a["destination_rank_id"] == dest)
        phases.add(phase)
        size = a["bytes"]
        verify(isinstance(size, str) and size.isascii() and size.isdecimal() and 0 < int(size) <= 16384)
        release, start, finish = (integer(flow[k + "_time_ps"]) for k in ("release", "start", "finish"))
        verify(release <= start <= finish <= ready[rid][1])
        chunks.setdefault((rid, source), []).append(dict(index=i, phase_id=phase, handoff_id=hid,
            source=source, destination=dest, bytes=int(size), release_ps=release, start_ps=start, finish_ps=finish))
    contributions = [x for x in metrics["system_summary"]["phase_fabric_contributions"]
                     if x.get("transfer_kind") == "pd_kv_handoff" or x.get("pd_handoff_id")]
    by_phase = {x["phase_id"]: x for x in contributions}
    verify(len(contributions) == len(phases) and by_phase.keys() == phases)
    for (rid, _), group in chunks.items():
        for part in group:
            row = by_phase[part["phase_id"]]
            verify(row["request_id"] == rid and row["pd_handoff_id"] == part["handoff_id"]
                   and row["not_s5_collective"] is True and row["transfer_kind"] == "pd_kv_handoff"
                   and integer(row["record_count"]) == 1)
    check = []
    limit = pd.get("chunk_bytes", 16384)
    full, tail = divmod(16384, limit)
    expected = sorted([limit] * full + ([tail] if tail else []))
    for rid in requests:
        transfers = []
        for source in pre:
            group = chunks[rid, source]
            verify(sorted(x["bytes"] for x in group) == expected)
            transfers.extend(group)
        index, time = ready[rid]
        verify(len({x["handoff_id"] for x in transfers}) == 1
               and max(x["finish_ps"] for x in transfers) == time
               and sum(x["bytes"] for x in transfers) == integer(rows[rid]["kv_bytes_migrated"]))
        check.append(dict(request_id=rid, ready_index=index, ready_ps=time, decode_start_ps=decode[rid],
                          bytes=rows[rid]["kv_bytes_migrated"], wait_ps=integer(rows[rid]["kv_pd_handoff_wait_ps"]),
                          transfers=transfers))
    verify(integer(summary["handoff_record_count"]) == len(phases)
           and integer(summary["handoff_ready_event_count"]) == len(ready)
           and summary["dominant_handoff_phase_id"] in phases
           and summary["dominant_handoff_request_id"] == by_phase[summary["dominant_handoff_phase_id"]]["request_id"])
    return dict(**pd, requests=check, hashes=hashes)
