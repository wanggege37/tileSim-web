"""Bounded synchronous simulation. Anonymous results are ephemeral. A separate ledger retains shared parameters."""
import base64
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path

from contracts.run_request import validate_run_request
from contracts.validation import RequestValidationError
from repositories import runs as repository, shared_history
from services.shared_history import snapshot
from services import execution


SCENARIOS = {"s1_des_example", "pd_disaggregation_example"}
REPORTS = {"run-result", "runtime-summary", "metrics", "validation", "tail-cause-chain"}
MAX_BYTES = 16 * 1024 * 1024
slot = threading.BoundedSemaphore(1)
# Only a device-bound submission includes private run inputs and diagnostics.
# Never forward raw stderr, exception text, command lines or temporary paths.
SKILL_FAILURE_FIELDS = ("cli_error_code", "cli_cause", "cli_field_path", "cli_next_action", "exit_code", "finished_at")


def prepare(bridge, request):
    if not isinstance(request, dict):
        raise RequestValidationError("Expected a simulation request.")
    for key in ("execution_input", "design_space_candidates", "trace_package_id"):
        if key in request:
            raise RequestValidationError("Direct simulation accepts synthetic inputs only.", "/" + key)
    command = validate_run_request(
        request, scenario_ids=SCENARIOS & bridge.SCENARIOS.keys(),
        fidelity_policies=bridge.ALLOWED_FIDELITY_POLICIES,
        gpu_participation_modes={"gpu_free"}, capabilities=bridge.runtime_capabilities(),
    )
    runtime = command.overrides.get("runtime", {})
    if runtime.keys() & {
        "kv_capacity_tokens", "initial_kv_tokens", "kv_admission_watermark",
    }:
        trace = bridge.read_json_file(bridge.SCENARIOS[command.scenario_id]["trace"])
        execution.validate_template_kv_admission(trace, runtime)
    if command.custom_inputs is not None:
        rows = command.custom_inputs["runtime_trace"]["requests"]
        graph = command.custom_inputs["topology"]["topology"]
        if len(rows) > 128 or sum(r.get("prompt_tokens", 0) + r.get("decode_tokens", 0) for r in rows) > 65536:
            raise RequestValidationError("Limit of 128 requests and 65536 total tokens.",
                                         "/custom_inputs/runtime_trace/requests")
        if len(graph["devices"]) > 64 or len(graph.get("links", [])) > 512:
            raise RequestValidationError("Limit of 64 devices and 512 links.", "/custom_inputs/topology/topology")
    return command


def _run_cli(args, **options):
    options["timeout"] = 60
    # Bound memory and file size on Linux without a preexec_fn in the threaded server.
    if Path("/usr/bin/prlimit").is_file():
        args = ["/usr/bin/prlimit", "--as=1073741824", "--fsize=33554432", "--", *args]
    return subprocess.run(args, **options)


def simulate(bridge, command, replay, *, include_inputs=False, history_store=None):
    run_id = "run-direct-" + uuid.uuid4().hex
    scenario = bridge.SCENARIOS[command.scenario_id]
    run = dict(run_id=run_id, scenario_id=command.scenario_id, run_name=command.run_name,
               fidelity_policy=command.fidelity_policy, created_at=bridge.now(), status="running")
    with tempfile.TemporaryDirectory(prefix="tilesim-direct-") as temp:
        directory = Path(temp) / run_id
        directory.mkdir()
        inputs = (bridge.materialize_custom_inputs(directory, scenario, command.custom_inputs)
                  if command.custom_inputs is not None else
                  bridge.materialize_inputs(directory, scenario, command.overrides))
        if history_store:
            shared_history.start(history_store, run, snapshot(directory))
        try:
            execution.execute_run(
                run_id, inputs, command.fidelity_policy, runs_root=Path(temp),
                tilesim_cli=bridge.TILESIM_CLI, tilesim_root=bridge.TILESIM_ROOT,
                runs={run_id: run}, runs_lock=threading.Lock(),
                report_paths_for=bridge.report_paths_for, is_valid_json_file=bridge.is_valid_json_file,
                validate_execution_replay=bridge.validate_execution_replay,
                update_run_metadata=lambda *args, **kwargs: None, now=bridge.now, process_runner=_run_cli,
            )
        finally:
            if history_store:
                shared_history.finish(history_store, run)
        fields = ("run_id", "scenario_id", "run_name", "fidelity_policy", "created_at", "status", "failure_code")
        if include_inputs and run["status"] == "failed":
            fields += tuple(key for key in SKILL_FAILURE_FIELDS if run.get(key) is not None)
        result = {"ephemeral": True, "run": {key: run[key] for key in fields if key in run}}
        if run["status"] != "completed":
            if include_inputs:
                # Local handoff only. Keep the original run-bound topology for artifact verification.
                result["_failed_inputs"] = {
                    name: (directory / name).read_bytes()
                    for name in ("input-runtime-trace.json", "input-topology.json")
                    if (directory / name).is_file() and not (directory / name).is_symlink()
                }
            return result
        selected = REPORTS | ({"execution-replay"} if replay else set())
        if include_inputs:
            selected |= {"input-topology", "input-runtime-trace"}
        definitions = {key: bridge.JSON_ARTIFACT_DEFINITIONS[key] for key in selected}
        files = [directory / item["file_name"] for item in definitions.values()]
        if sum(path.stat().st_size for path in files if path.is_file()) > MAX_BYTES:
            raise OverflowError("Simulation response too large")
        manifest = repository.artifact_manifest_for(
            run_id, directory, artifact_definitions=definitions,
            artifact_manifest_schema=bridge.ARTIFACT_MANIFEST_SCHEMA,
            api_version=bridge.API_VERSION, schema_set_revision=bridge.SCHEMA_SET_REVISION,
        )
        result["manifest"] = manifest
        result["artifacts"] = {
            record["artifact_id"]: base64.b64encode((directory / record["file_name"]).read_bytes()).decode("ascii")
            for record in manifest["artifacts"]
        }
        return result
