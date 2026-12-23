"""Hardware controls for the registered two-endpoint Dense example."""
from __future__ import annotations

import hashlib
import json

DTYPES = ("float16", "bfloat16")
RUNTIME = dict(copy_bandwidth_GBps=100, launch_overhead_ps=2_000_000,
               basis="Declared synthetic copy and launch parameters, not measured")
ENDPOINTS = ("gpu0", "gpu1")
MODELS = {f"nvidia-{model}-{bus}-80gb" for model in ("a100", "h100") for bus in ("pcie", "sxm")}


def require(ok):
    if not ok:
        raise ValueError("Invalid hardware selection or execution evidence.")


def inventory(root, topology, template):
    """An unavailable catalog only disables the optional controls."""
    try:
        path = root / "profiles/gpu_specs.v1.json"
        require(path.resolve().is_relative_to(root.resolve()) and path.stat().st_size <= 1024**2)
        raw = path.read_bytes()
        catalog = json.loads(raw)
        require(catalog["schema_version"] == "tilesim.gpu_specs.v1")
        devices = json.loads(topology)["topology"]["devices"]
        require([d["device_id"] for d in devices if d["device_type"] == "GPU"] == list(ENDPOINTS))
        dense = template["dense_execution"]
        require(dense["element_bytes"] == 2 and not set(dense).intersection({
            "kernel_efficiency", "kernel_execution", "device_performance_profile", "device_placements",
            "parallel_plan", "tilelang_kernels", "moe_des"}) and not template.get("runtime_replay"))
        specs = []
        for spec in catalog["entries"]:
            if spec["id"] not in MODELS:
                continue
            require(spec["calibration_status"] == "spec_only" and spec["memory_budget_bytes"] == 80_000_000_000)
            rates = [spec["dense_tensor_tflops"][dtype] for dtype in DTYPES]
            bandwidth = spec["memory_bandwidth_GBps"]
            require(all(type(rate) in (int, float) and 0 < rate <= 1e6 for rate in rates)
                    and type(bandwidth) in (int, float) and 0 < bandwidth <= 1e7)
            specs.append(dict(id=spec["id"], memory_bytes=spec["memory_budget_bytes"],
                              bandwidth_GBps=spec["memory_bandwidth_GBps"],
                              float16=spec["dense_tensor_tflops"]["float16"],
                              bfloat16=spec["dense_tensor_tflops"]["bfloat16"]))
        require(len(specs) == len({s["id"] for s in specs}) and specs)
        return dict(hardware_catalog=specs, catalog_sha256=hashlib.sha256(raw).hexdigest(),
                    **{k: RUNTIME[k] for k in ("copy_bandwidth_GBps", "launch_overhead_ps")})
    except (OSError, KeyError, TypeError, ValueError):
        return {}


def validate(item, value):
    require(item["resource_id"] == "dense_timing" and item.get("hardware_catalog")
            and isinstance(value, dict) and set(value) == {"dtype", "devices", "reserve_gb"}
            and value["dtype"] in DTYPES and type(value["reserve_gb"]) is int and 0 <= value["reserve_gb"] <= 16)
    devices = value["devices"]
    require(isinstance(devices, list) and len(devices) in (1, 2))
    for name in devices:
        require(any(spec["id"] == name and spec[value["dtype"]] > 0 for spec in item["hardware_catalog"]))
    return dict(value, devices=list(devices))


def config(value):
    selections = [dict(mode="catalog", id=name, runtime=RUNTIME,
                       reserved_memory_bytes=value["reserve_gb"] * 10**9) for name in value["devices"]]
    return dict(dtype=value["dtype"], default=selections[0],
                placements={"gpu1": selections[1]} if len(selections) == 2 else {})


def layout(doc, value):
    count = len(value["devices"])
    doc["runtime_config"].update(default_tp_degree=count, default_participants=list(ENDPOINTS[:count]))
    doc["dense_execution"]["explicit_rank_execution"] = count == 2
    return doc


def project(item, value, trace, resolution, operations):
    """Show the same first-layer projection on all participating ranks, with raw operation links."""
    count = len(value["devices"])
    runtime = trace["runtime_config"]
    dense = trace["dense_execution"]
    require(runtime["default_tp_degree"] == count and runtime["default_participants"] == list(ENDPOINTS[:count])
            and dense["explicit_rank_execution"] is (count == 2)
            and resolution["effective_placements"] == dense["device_placements"])
    by_device = {}
    for rank, model in enumerate(value["devices"]):
        endpoint = ENDPOINTS[rank]
        receipt = resolution["default"] if rank == 0 else resolution["placements"][endpoint]
        params = receipt["parameters"]
        spec = next(s for s in item["hardware_catalog"] if s["id"] == model)
        require(receipt["catalog_sha256"] == item["catalog_sha256"] and receipt["spec"]["id"] == model
                and receipt["runtime"] == RUNTIME and receipt["calibration_status"] == "spec_only"
                and receipt["reserved_memory_bytes"] == value["reserve_gb"] * 10**9
                and params["device_memory_bytes"] == spec["memory_bytes"] - receipt["reserved_memory_bytes"]
                and params["profile_id"].startswith(f"{model}::{value['dtype']}::spec::")
                and params["copy_bandwidth_GBps"] == RUNTIME["copy_bandwidth_GBps"]
                and params["launch_overhead_ps"] == RUNTIME["launch_overhead_ps"]
                and params["peak_tflops"] == spec[value["dtype"]]
                and params["memory_bandwidth_GBps"] == spec["bandwidth_GBps"]
                and params == dense["device_placements"][endpoint])
        by_device[endpoint] = dict(endpoint=endpoint, rank=rank, model=model, **params)
    for index, operation in enumerate(operations):
        if operation["resource_kind"] != "device" or operation["state"] != "completed":
            continue
        attrs = operation["attributes"]
        device = by_device.get(attrs["placement_id"])
        require(device and attrs["profile_id"] == device["profile_id"]
                and (count == 1 or attrs.get("tp_rank") == str(device["rank"])))
        if attrs["operation_kind"] == "layer_0::norm_qkv" and attrs["execution_phase"] == "prefill":
            require("operation_index" not in device and attrs["model_execution_call_id"]
                    and type(operation["start_time_ps"]) is int and type(operation["completion_time_ps"]) is int
                    and 0 <= operation["start_time_ps"] <= operation["completion_time_ps"] < 2**64)
            device.update(operation_index=index, call_id=attrs["model_execution_call_id"],
                          start_time_ps=operation["start_time_ps"], completion_time_ps=operation["completion_time_ps"])
    require(all("operation_index" in row for row in by_device.values())
            and len({row["call_id"] for row in by_device.values()}) == 1)
    if count == 2:
        first, second = by_device.values()
        if first["completion_time_ps"] != second["completion_time_ps"]:
            max(by_device.values(), key=lambda row: row["completion_time_ps"])["finished_last"] = True
    return dict(dtype=value["dtype"], reserve_gb=value["reserve_gb"], devices=list(by_device.values()),
                catalog_sha256=item["catalog_sha256"], calibration_status="spec_only")
