"""Trusted AST lowering, immutable run inputs and CLI-backed admission.

Uploaded Python is only data. The separately maintained backend parser is invoked
in an isolated Python process; the uploaded module is never imported or evaluated.
"""
from __future__ import annotations

import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from contracts.validation import RequestValidationError

MODES = ("kernel_strategy", "tilelang_source", "execution_partition")
ADMISSION_PENDING = "admission_pending"
AUTHORING_SCHEMA_VERSION = "tilesim.bridge.operator_execution.authoring.v1"
_cache = {}
_inflight = set()
_lock = threading.Lock()


def _dense_profile(model_id, model_revision, *, layers, hidden_size, intermediate_size, attention_heads, kv_heads,
                   vocab_size, head_dim=None, attention_qk_norm=None):
    dense = {
        "schema_version": "tilesim.dense_execution.v1",
        "model_id": model_id,
        "model_revision": model_revision,
        "layers": layers,
        "hidden_size": hidden_size,
        "intermediate_size": intermediate_size,
        "attention_heads": attention_heads,
        "kv_heads": kv_heads,
        "vocab_size": vocab_size,
        "element_bytes": 2,
        "device_profile_id": "declared-100TF-2000GBps-uncalibrated-v1",
        "peak_tflops": 100,
        "memory_bandwidth_GBps": 2000,
        "launch_overhead_ps": 2,
        "device_memory_bytes": 85899345920,
        "kv_capacity_bytes_per_rank": 34359738368,
    }
    if head_dim is not None:
        dense["head_dim"] = head_dim
    if attention_qk_norm is not None:
        dense["attention_qk_norm"] = attention_qk_norm
    return dense


MODEL_DENSE_PROFILES = {
    "hosted-model": {
        "schema_version": "tilesim.dense_execution.v1",
        "model_id": "hosted-model",
        "model_revision": "hosted-model-flow-v1",
    },
    "cpu-dense-2layer": _dense_profile(
        "cpu-dense-2layer", "cpu-dense-2layer-v1", layers=2, hidden_size=8, intermediate_size=16,
        attention_heads=2, kv_heads=2, vocab_size=32,
    ),
    "llama2-7b": _dense_profile(
        "llama2-7b", "llama2-7b-public-shapes-v1", layers=32, hidden_size=4096, intermediate_size=11008,
        attention_heads=32, kv_heads=32, vocab_size=32000, head_dim=128,
    ),
    "llama3-8b": _dense_profile(
        "llama3-8b", "llama3-8b-dense-shapes-v1", layers=32, hidden_size=4096, intermediate_size=14336,
        attention_heads=32, kv_heads=8, vocab_size=128256, head_dim=128,
    ),
    "qwen2.5-math-7b-instruct": _dense_profile(
        "qwen2.5-math-7b-instruct", "qwen2.5-math-7b-instruct-v1", layers=28, hidden_size=3584,
        intermediate_size=18944, attention_heads=28, kv_heads=4, vocab_size=152064, head_dim=128,
    ),
    "qwen3-0.6b": _dense_profile(
        "qwen3-0.6b", "qwen3-0.6b-v1", layers=28, hidden_size=1024, intermediate_size=3072,
        attention_heads=16, kv_heads=8, vocab_size=151936, head_dim=128,
        attention_qk_norm="rmsnorm_per_head_v1",
    ),
}

def reject_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise RequestValidationError("Duplicate JSON field: " + key, "/execution_input")
        result[key] = value
    return result


def digest(value):
    return "sha256:" + hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def lower_source(source, root: Path, path: str):
    parser = root / "scripts/kernel_bridge/tilelang.py"
    if not parser.is_file():
        raise RequestValidationError("Trusted backend AST parser unavailable", path)
    with tempfile.TemporaryDirectory(prefix="tilesim-source-") as tmp:
        folder = Path(tmp)
        (folder / "source.py").write_text(source["source_text"], encoding="utf-8", newline="\n")
        (folder / "arguments.json").write_text(json.dumps(source["arguments"]), encoding="utf-8")
        script = (
            "import importlib.util,json,sys;from pathlib import Path;"
            "s=importlib.util.spec_from_file_location('trusted_tilelang_parser',sys.argv[1]);"
            "m=importlib.util.module_from_spec(s);s.loader.exec_module(m);"
            "p=m.parse_program(Path(sys.argv[2]),json.loads(Path(sys.argv[3]).read_text()),"
            "materialize_payload=sys.argv[4]=='materialized');"
            "p['source']['path']='uploaded-source.py';print(json.dumps(p))"
        )
        try:
            result = subprocess.run([sys.executable, "-I", "-B", "-c", script, str(parser), str(folder / "source.py"), str(folder / "arguments.json"), source["payload_mode"]], capture_output=True, timeout=30, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise RequestValidationError("AST lowering unavailable: " + str(error), path) from error
        if result.returncode:
            raise RequestValidationError(result.stderr.decode("utf-8", errors="replace")[-3000:], path)
        return json.loads(result.stdout)


MEMORY_PRESET = "cpu-prefill-qkv-v1"
MEMORY_SELECTOR = "prefill/norm_qkv"
MEMORY_DIGEST = "sha256:ad2bdb6f8a99af7bc842a9430e3250964a7536c2d8b712df9762a7c3e288ab38"


def materialize_kernel(kernel):
    """Only expand reviewed native tables. Retain the compact selection in the input snapshot."""
    result = copy.deepcopy(kernel)
    for selector, operation in result["operations"].items():
        strategy = operation["strategy"]
        state = strategy.pop("memory_preset", None)
        if state is None:
            continue
        path = "/execution_input/kernel_execution/operations/prefill~1norm_qkv/strategy/memory_preset"
        folder = Path(__file__).resolve().parents[1] / "contracts/presets"
        try:
            basis = json.loads((folder / "scenario.json").read_bytes())
            tables = json.loads((folder / "prefill-norm-qkv.json").read_bytes())
            if (selector != MEMORY_SELECTOR or strategy != basis["strategy"]
                    or kernel["hardware"] != basis["hardware"] or digest(tables) != MEMORY_DIGEST):
                raise ValueError()
            strategy["layered_memory"] = tables[state]
        except (KeyError, ValueError, OSError, TypeError) as error:
            raise RequestValidationError("Memory preset unavailable or incompatible with strategy and hardware.", path) from error
    return result


def prepare(value, root: Path):
    frozen = copy.deepcopy(value)
    dense = copy.deepcopy(frozen["dense_execution"])
    mode = frozen["mode"]
    summaries = []
    if mode == "kernel_strategy":
        dense["kernel_execution"] = materialize_kernel(frozen["kernel_execution"])
    elif mode == "tilelang_source":
        dense["tilelang_model_dtype"] = frozen["tilelang_model_dtype"]
        dense["tilelang_kernels"] = []
        for i, selection in enumerate(frozen["tilelang_kernels"]):
            path = f"/execution_input/tilelang_kernels/{i}"
            lowered = {k: v for k, v in selection.items() if k not in {"source", "rank_programs", "rank_cost_profiles_json"}}
            lowered["program"] = lower_source(selection["source"], root, path + "/source")
            if "rank_programs" in selection:
                lowered["rank_programs"] = {rank: lower_source(source, root, path + "/rank_programs/" + rank) for rank, source in selection["rank_programs"].items()}
            if "rank_cost_profiles_json" in selection:
                # No path or unchecked text is passed to the CLI: parse the asset,
                # then let the backend validate exact source/device/cost bindings.
                try:
                    lowered["rank_cost_profiles"] = json.loads(selection["rank_cost_profiles_json"], object_pairs_hook=reject_duplicate_keys)
                except ValueError as error:
                    raise RequestValidationError("Invalid rank cost JSON", path + "/rank_cost_profiles_json") from error
            program = lowered["program"]
            summaries.append({"selection_id": selection["selection_id"], "source_sha256": program["source"]["sha256"], "source_selected": program["source"]["selected"], "parameters": program["parameters"], "lowering": program.get("lowering"), "input_values": program.get("input_values"), "cost_scope": program["cost_scope"], "claim_scope": program["claim_scope"], "program_sha256": digest(program), "payload_mode": selection["source"]["payload_mode"]})
            dense["tilelang_kernels"].append(lowered)
    return {"input": frozen, "dense_execution": dense, "config_sha256": digest(value), "sources": summaries}


def materialize(run_dir: Path, scenario: dict, prepared: dict):
    trace = json.loads(scenario["trace"].read_bytes())
    trace["dense_execution"] = prepared["dense_execution"]
    scenario["trace"].write_text(json.dumps(trace, ensure_ascii=False, indent=2), encoding="utf-8")
    snapshot = {"schema_version": "tilesim.bridge.execution_input_snapshot.v1", "run_id": run_dir.name, **prepared}
    (run_dir / "input-execution.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    mode = prepared["input"]["mode"]
    if mode == "execution_partition":
        path = run_dir / "input-execution-partitions.json"
        path.write_text(json.dumps(prepared["input"]["execution_partition_program"], ensure_ascii=False, indent=2), encoding="utf-8")
        scenario["execution_partitions"] = path
    scenario["operator_execution_mode"] = mode
    scenario["runtime_evidence_applicable"] = True
    scenario["request_attribution_applicable"] = True
    return scenario


def source_semantics(run_dir: Path, cli: Path, root: Path):
    """Independent CPU numerical oracle; never substituted for Dense DES timing."""
    snapshot = json.loads((run_dir / "input-execution.json").read_bytes())
    rows = []
    for i, selection in enumerate(snapshot["dense_execution"].get("tilelang_kernels", [])):
        programs = {"representative": selection["program"], **selection.get("rank_programs", {})}
        for j, (rank, program) in enumerate(programs.items()):
            row = dict(selection_id=selection["selection_id"], rank=rank, program_sha256=digest(program))
            if program.get("input_values") == "not_materialized_execution_structure_v1":
                row.update(status="not_covered", reason="Structure-only program has no CPU numerical payload; Dense execution remains valid.", result=None)
            else:
                with tempfile.TemporaryDirectory(prefix="tilesim-cpu-semantics-") as tmp:
                    path, output = Path(tmp) / "program.json", Path(tmp) / "result.json"
                    path.write_text(json.dumps(program), encoding="utf-8")
                    command = [str(cli), "run-kernel-program", "--trace", str(path), "--out", str(output)]
                    try:
                        completed = subprocess.run(command, cwd=root, capture_output=True, timeout=60, check=False)
                        result = json.loads(output.read_bytes()) if output.is_file() else None
                        if result and result.get("schema_version") != "tilesim.tilelang_kernel_result.v1":
                            raise ValueError("Unsupported CPU result schema")
                        row.update(status="completed" if completed.returncode == 0 and result and result.get("completed") else "failed", reason=completed.stderr.decode("utf-8", errors="replace")[-2000:], result=result)
                    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                        row.update(status="error", reason=str(error), result=None)
            rows.append(row)
    if rows:
        (run_dir / "source-semantics.json").write_text(json.dumps(dict(schema_version="tilesim.bridge.source_semantics.v1", run_id=run_dir.name, time_domain="independent_cpu_semantics_not_dense_timeline", config_sha256=snapshot["config_sha256"], results=rows), ensure_ascii=False, indent=2), encoding="utf-8")


def evidence_records(envelope):
    records = []
    def visit(value):
        if isinstance(value, dict):
            if isinstance(value.get("attributes"), dict):
                records.append(value)
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)
    visit(envelope)
    return records


def consumption_error(envelope, mode, expected=None):
    records = evidence_records(envelope)
    if mode == "execution_partition":
        return None if envelope.get("partition_operations") else "Backend did not report imported partition operations; refusing fallback."
    key = "kernel_strategy" if mode == "kernel_strategy" else "source_kernel_sha256"
    hit = any((r["attributes"].get(key) == "explicit" if mode == "kernel_strategy" else bool(r["attributes"].get(key))) for r in records)
    if not hit:
        return f"Backend did not report {key}; refusing fallback."
    if expected and mode == "kernel_strategy":
        consumed = {a.get("execution_phase", "") + "/" + a.get("operation_kind", "").rsplit("::", 1)[-1]
                    for row in records if (a := row["attributes"]).get("kernel_strategy") == "explicit"}
        missing = set(expected["kernel_execution"]["operations"]) - consumed
        if missing:
            return "Configured selectors were not consumed: " + ", ".join(sorted(missing)) + "; refusing fallback."
        kernel = expected["kernel_execution"]
        for row in records:
            attrs = row["attributes"]
            if attrs.get("kernel_strategy") != "explicit":
                continue
            selector = attrs.get("execution_phase", "") + "/" + attrs.get("operation_kind", "").rsplit("::", 1)[-1]
            strategy = kernel["operations"].get(selector, {}).get("strategy", {})
            state = strategy.get("memory_preset") if kernel.get("layered_memory_timing_enabled") else None
            timing = "layered_bandwidth" if state else None
            if attrs.get("kernel_cache_state") != state or attrs.get("kernel_memory_timing") != timing:
                return f"Unexpected memory timing or cache state for {selector}; refusing fallback."
    if expected and mode == "tilelang_source":
        consumed = {row["attributes"].get("source_selection_id") for row in records if row["attributes"].get("source_kernel_sha256")}
        missing = {selection["selection_id"] for selection in expected["tilelang_kernels"]} - consumed
        if missing:
            return "Configured source selections were not consumed: " + ", ".join(sorted(missing)) + "; refusing fallback."
    return None


def preflight(prepared, custom_inputs, *, cli: Path, root: Path):
    """Actually execute the selected input on isolated files before creating a run."""
    with tempfile.TemporaryDirectory(prefix="tilesim-admission-") as tmp:
        folder = Path(tmp)
        trace, topology, envelope = (folder / name for name in ("trace.json", "topology.json", "envelope.json"))
        trace.write_text(json.dumps(custom_inputs["runtime_trace"]), encoding="utf-8")
        topology.write_text(json.dumps(custom_inputs["topology"]), encoding="utf-8")
        scenario = materialize(folder, {"trace": trace, "topology": topology}, prepared)
        attribution = folder / "attribution.json"
        command = [str(cli), "run", "--mode", "dev", "--from", "S1", "--to", "S6", "--trace", str(trace), "--topology", str(topology), "--fidelity-policy", "des", "--execution-envelope-out", str(envelope), "--request-attribution-out", str(attribution)]
        if scenario.get("execution_partitions"):
            command.extend(["--execution-partitions", str(scenario["execution_partitions"])])
        try:
            result = subprocess.run(command, cwd=root, capture_output=True, timeout=60, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise RequestValidationError("Backend admission unavailable: " + str(error), "/execution_input") from error
        if result.returncode:
            message = result.stdout.decode("utf-8", errors="replace") + result.stderr.decode("utf-8", errors="replace")
            raise RequestValidationError(message[-5000:] or f"CLI exited {result.returncode} without diagnostics", "/execution_input")
        try:
            report = json.loads(envelope.read_bytes())
            if attribution.is_file():
                report["attribution"] = json.loads(attribution.read_bytes())
        except (OSError, ValueError) as error:
            raise RequestValidationError("Backend produced no execution evidence", "/execution_input") from error
        if error := consumption_error(report, prepared["input"]["mode"], prepared["input"]):
            raise RequestValidationError(error, "/execution_input")
        return {"status": "available", "config_sha256": prepared["config_sha256"], "sources": prepared["sources"], "evidence_records": len(evidence_records(report)), "claim_scope": "cpu_source_semantics_and_synthetic_consistency" if prepared["sources"] else "synthetic_consistency", "cost_scope": "declared_uncalibrated_not_compiled_gpu_timing"}


def example_inputs(root: Path, dense_override=None):
    workload = json.loads((root / "docs/examples/tilelang_model/workload.json").read_bytes())
    request = workload["requests"][0]
    request = {k: v for k, v in request.items() if k != "burst_id"}
    dense = copy.deepcopy(dense_override if isinstance(dense_override, dict) else workload["dense_execution"])
    request.update(model_id=dense["model_id"], phase="request", decode_tokens=1, kv_tokens=9, tp_degree=1, participants=["gpu0"], message_size_bytes=0)
    policy = {k: v for k, v in workload["runtime_config"].items() if k in {"kv_capacity_tokens", "initial_kv_tokens", "max_active_requests", "max_batch_size", "batch_scheduler", "kv_page_size_tokens", "kv_fragmentation_overhead", "kv_admission_watermark", "long_context_threshold_tokens", "decode_penalty_per_threshold"}}
    trace = {k: workload[k] for k in ("trace_name", "engine_type", "engine_semantic_version", "requested_features", "trace_provenance")}
    trace.update(policy=policy, requests=[request])
    custom = {"runtime_trace": trace, "topology": json.loads((root / "docs/examples/dense_timing/topology.json").read_bytes())}
    efficiency = dict(schema_version="tilesim.kernel_efficiency.v1", compute_units=4, scalar_tflops=10, compute_efficiency=0.75, memory_efficiency=0.8, tile_m=2, tile_n=2, tile_k=2, attention_tile_q=2)
    hw = dict(target_profile_id=dense.get("device_profile_id", workload["dense_execution"]["device_profile_id"]), matrix_dtype="fp16", compute_units=4, threads_per_unit=1024, blocks_per_unit=4, shared_bytes_per_unit=65536, registers_per_unit=65536, threads_per_block=1024)
    tile_m, tile_n, tile_k = (8, 64, 32) if dense.get("hidden_size", 8) >= 128 else (2, 2, 2)
    strategy = dict(implementation_id="declared-example-v1", source="declared", dtype="fp16", accumulator_dtype="fp32", memory_policy="reload_operands", mapping="output_tile_per_block", tile_m=tile_m, tile_n=tile_n, tile_k=tile_k, threads=128, pipeline_stages=2, shared_bytes=16384, registers_per_thread=32)
    kernel = dict(mode="kernel_strategy", dense_execution={**dense, "kernel_efficiency": efficiency}, kernel_execution=dict(schema_version="tilesim.kernel_execution.v1", hardware=hw, operations={"prefill/norm_qkv": dict(view="expanded", strategy=strategy)}))
    source_arguments = json.loads((root / "docs/examples/tilelang_model/arguments_tile2.json").read_bytes())
    # The source example targets the attention-output GEMM. Its M/N/K must
    # match the selected model's declared dense work or the CLI correctly
    # rejects it as a shape/work mismatch. Keep the tiny CPU fixture for the
    # 2-layer model and scale only the structural dimensions for larger
    # published model profiles.
    hidden = int(dense.get("hidden_size", source_arguments["N"]))
    attention_width = dense["attention_heads"] * dense["head_dim"] if "head_dim" in dense else hidden
    source_arguments.update(
        M=8,
        N=hidden,
        K=attention_width,
        block_M=8 if hidden >= 128 else 2,
        # The trusted parser's non-persistent mapping requires eight N
        # groups. Choose divisors that keep that mapping and stay within the
        # source event budget for large model shapes.
        block_N=hidden // 8 if hidden >= 128 else 1,
        block_K=attention_width // 4 if attention_width >= 64 else 2,
    )
    source = dict(source_text=(root / "tests/fixtures/tilelang/example_gemm_persistent.py").read_text(encoding="utf-8"), arguments=source_arguments, payload_mode="structure_only")
    tilelang = dict(mode="tilelang_source", dense_execution=copy.deepcopy(dense), tilelang_model_dtype="float16", tilelang_kernels=[dict(selection_id="prefill_attention_output", phase="prefill", operation="attention_output", instances=["layer_0::attention_output"], source=source, output_policy="operator_barrier", output_buffer_slots=0, output_admission_policy="direct_v1")])
    evidence = dict(source_mode="synthetic_trace", source_id="author-example", generation_method="explicit-functional-dag", calibration_level="uncalibrated", allowed_claim_scope="synthetic_consistency", observed_fields=[], inferred_fields=["slices", "resources"])
    partition = dict(schema_version="tilesim.execution_partition_program.v1", program_id="explicit-example", model_id=dense["model_id"], model_revision=dense["model_revision"], windows=[dict(request_id=request["request_id"], phase="prefill", token_begin=0, token_end=8, partition=dict(schema_version="tilesim.execution_partition.v1", partition_reference="synthetic://author-example", source_kind="generated", evidence=evidence, slices=[dict(local_partition_id="compute", operation_kind="declared_device", dependency_partition_ids=[], completion_condition="device_task_completed", token_offsets=[0,8], tensor_shape=[8,8], tensor_offset=[0,0], tensor_extent=[8,8])]), resources={"compute":dict(kind="device", placement="gpu0", stream="default", flops=1024, memory_bytes=256)})])
    return custom, {"kernel_strategy": kernel, "tilelang_source": tilelang, "execution_partition": dict(mode="execution_partition", dense_execution=copy.deepcopy(dense), execution_partition_program=partition)}


def _catalog_node(operation, role="fixed"):
    return {
        "operation": operation,
        "role": role,
        "label_key": operation,
    }


def _layer_body(dense):
    split = dense.get("prefill_kernel_layout") == "vllm06_eager_bf16_v1"
    qk_norm = bool(dense.get("attention_qk_norm") and dense.get("attention_qk_norm") != "none")
    moe = bool((dense.get("moe_des") or {}).get("enabled"))
    nodes = []
    if split:
        nodes.append(_catalog_node("qkv_rms_norm"))
    nodes.append(_catalog_node("norm_qkv", "replaceable"))
    if qk_norm:
        nodes.extend((_catalog_node("attention_q_rms_norm"), _catalog_node("attention_k_rms_norm")))
    if split:
        nodes.extend((_catalog_node("rotary_embedding"), _catalog_node("kv_cache_write")))
    nodes.extend((_catalog_node("attention"), _catalog_node("attention_output", "replaceable")))
    if moe:
        nodes.extend((_catalog_node("moe_router"), _catalog_node("moe_combine")))
        return nodes
    if split:
        nodes.append(_catalog_node("mlp_rms_norm"))
    nodes.append(_catalog_node("norm_gate_up", "replaceable"))
    if split:
        nodes.append(_catalog_node("act_and_mul"))
    nodes.append(_catalog_node("activation_down", "replaceable"))
    return nodes


def _flow_track(phase, layer_body, parallel, layer_count):
    head = [_catalog_node("embedding")]
    tail = [_catalog_node("final_norm_lm_head", "replaceable")]
    if parallel:
        head.append(_catalog_node("embedding_reduce"))
    layer = list(layer_body)
    if parallel:
        layer.insert(next((i for i, node in enumerate(layer) if node["operation"] == "attention_output"), len(layer)), _catalog_node("attention_reduce"))
        activation = next((i for i, node in enumerate(layer) if node["operation"] == "activation_down"), None)
        if activation is not None:
            layer.insert(activation + 1, _catalog_node("mlp_reduce"))
    if parallel:
        tail.append(_catalog_node("logits_gather"))
    tail.append(_catalog_node("sampling"))
    return {
        "phase": phase,
        "parallel": parallel,
        "segments": [
            {"kind": "step", "nodes": head},
            {"kind": "layer", "nodes": layer, "layer_count": layer_count},
            {"kind": "step", "nodes": tail},
        ],
    }


def build_authoring_catalog(custom, examples):
    dense = (examples.get("kernel_strategy") or {}).get("dense_execution")
    if not isinstance(dense, dict):
        return {
            "schema_version": AUTHORING_SCHEMA_VERSION,
            "status": "not_covered",
            "reason": "Backend did not publish a Dense execution declaration.",
            "flow": None,
            "replaceable_operations": [],
            "instance_catalog": [],
            "admission_rules": [],
            "scenario_qualification": {},
            "rank_catalog": {"status": "not_covered", "reason": "Topology declaration unavailable.", "devices": [], "participants": []},
        }
    layer_body = _layer_body(dense)
    layer_count = dense.get("layers") if isinstance(dense.get("layers"), int) and dense.get("layers") > 0 else None
    replaceable = [node for node in layer_body if node["role"] == "replaceable"] + [_catalog_node("final_norm_lm_head", "replaceable")]
    layers = dense.get("layers")
    instances = []
    if isinstance(layers, int) and 1 <= layers <= 4096:
        for node in replaceable:
            if node["operation"] == "final_norm_lm_head":
                instances.append({"instance_id": node["operation"], "operation": node["operation"], "phase": "all", "label_key": node["label_key"]})
            else:
                for index in range(layers):
                    instances.append({"instance_id": f"layer_{index}::{node['operation']}", "operation": node["operation"], "phase": "all", "layer_index": index, "label_key": node["label_key"]})
    topology = ((custom.get("topology") or {}).get("topology") or {})
    devices = topology.get("devices") if isinstance(topology.get("devices"), list) else []
    device_ids = [item.get("device_id") for item in devices if isinstance(item, dict) and isinstance(item.get("device_id"), str)]
    return {
        "schema_version": AUTHORING_SCHEMA_VERSION,
        "status": "available",
        "reason": "Backend Dense declaration and topology catalog are available.",
        "flow": {
            "status": "available",
            "tracks": [
                _flow_track("prefill", layer_body, False, layer_count),
                _flow_track("prefill", layer_body, True, layer_count),
                _flow_track("decode", layer_body, False, layer_count),
                _flow_track("decode", layer_body, True, layer_count),
            ],
        },
        "replaceable_operations": [
            {**node, "modes": list(MODES)} for node in replaceable
        ],
        "instance_catalog": instances,
        "admission_rules": [
            {"rule_id": "dynamic_request_rows", "path": "/custom_inputs/runtime_trace/requests", "message_key": "operator.rule.dynamic_request_rows"},
            {"rule_id": "dense_model_match", "path": "/execution_input/dense_execution/model_id", "message_key": "operator.rule.dense_model_match"},
            {"rule_id": "collective_topology", "path": "/execution_input", "message_key": "operator.rule.collective_topology"},
            {"rule_id": "initial_kv_empty", "path": "/custom_inputs/runtime_trace/policy/initial_kv_tokens", "message_key": "operator.rule.initial_kv_empty"},
        ],
        "scenario_qualification": {
            mode: {
                "status": "available",
                "scenarios": [f"{mode}_example", "s1_des_example"],
                "fidelity_policies": ["des"],
                "input_modes": ["controls", "json"],
            }
            for mode in MODES
        },
        "rank_catalog": {
            "status": "available" if device_ids else "not_covered",
            "reason": "Topology devices are the only valid rank placements." if device_ids else "Topology declaration has no devices.",
            "devices": device_ids,
            "participants": device_ids,
        },
    }


def build_model_catalog(root: Path):
    catalog = {}
    for model_id in sorted(MODEL_DENSE_PROFILES):
        dense = MODEL_DENSE_PROFILES.get(model_id)
        custom, examples = example_inputs(root, dense)
        catalog[model_id] = {
            "status": "available",
            "reason": "Bridge publishes the model execution flow; architecture fields remain absent when the hosted trace does not declare them.",
            "dense_execution": copy.deepcopy(dense),
            "examples": examples,
            "custom_inputs": custom,
            "authoring": build_authoring_catalog(custom, examples),
        }
    return catalog


def _remember(key, statuses):
    with _lock:
        _cache[key] = dict(statuses)


def _admit(key, examples, custom, cli, root, admission_lock):
    statuses = {}
    try:
        for mode in MODES:
            acquired = admission_lock.acquire(timeout=120) if admission_lock is not None else True
            try:
                if not acquired:
                    statuses[mode] = dict(status="unavailable", reason="Bridge CLI slot is busy")
                else:
                    try:
                        preflight(prepare(examples[mode], root), custom, cli=cli, root=root)
                        statuses[mode] = dict(status="available", reason="Isolated CLI admission and evidence consumption passed")
                        if mode == "kernel_strategy":
                            probe = copy.deepcopy(examples[mode])
                            kernel = probe["kernel_execution"]
                            kernel["layered_memory_timing_enabled"] = True
                            try:
                                for state in ("cold", "warm"):
                                    kernel["operations"][MEMORY_SELECTOR]["strategy"]["memory_preset"] = state
                                    preflight(prepare(probe, root), custom, cli=cli, root=root)
                            except (ValueError, OSError, KeyError):
                                pass  # The base Kernel mode remains usable without this optional feature.
                            else:
                                statuses[mode]["layered_memory_preset"] = MEMORY_PRESET
                    except (ValueError, OSError) as error:
                        statuses[mode] = dict(status="unavailable", reason=str(error))
            finally:
                if acquired and admission_lock is not None:
                    admission_lock.release()
            _remember(key, statuses)
    finally:
        with _lock:
            _inflight.discard(key)


def descriptor(*, cli, root, identity, revision, admission_lock=None):
    response = dict(
        schema_version="tilesim.bridge.operator_execution.v1",
        schema_set_revision=revision,
        backend_identity=identity,
        modes={},
        examples=None,
        custom_inputs=None,
        authoring=None,
        model_catalog={},
    )
    try:
        custom, examples = example_inputs(root)
        response.update(
            examples=examples,
            custom_inputs=custom,
            authoring=build_authoring_catalog(custom, examples),
            model_catalog=build_model_catalog(root),
        )
    except (OSError, ValueError) as error:
        response["modes"] = {mode: dict(status="unavailable", reason=str(error)) for mode in MODES}
        return response
    if not identity.get("versions_match"):
        response["modes"] = {mode: dict(status="unavailable", reason="Backend source/build identity mismatch") for mode in MODES}
        return response
    try:
        key = (str(cli), cli.stat().st_mtime_ns, revision)
    except OSError as error:
        response["modes"] = {mode: dict(status="unavailable", reason=str(error)) for mode in MODES}
        return response
    with _lock:
        cached = dict(_cache.get(key) or {})
        if len(cached) < len(MODES) and key not in _inflight:
            _inflight.add(key)
            threading.Thread(
                target=_admit,
                args=(key, examples, custom, cli, root, admission_lock),
                daemon=True,
            ).start()
    pending = {mode: dict(status="unavailable", reason=ADMISSION_PENDING) for mode in MODES}
    pending.update(cached)
    response.update(modes=pending, examples=examples, custom_inputs=custom)
    return response
