"""Sandbox-only: exercise the installed Bridge with a candidate CLI and real inputs."""
import base64
import hashlib
import json
from pathlib import Path
import sys
import subprocess
import tempfile

sys.path.insert(0,"/web/bridge")
sys.argv=["server.py","--print-schema-set-revision"]
import server
from services import direct_simulation, workloads
from contracts.schema_set import compute_schema_set_revision

def exercise(item, identity, options=None):
    name = item["resource_id"]
    data = dict(resource_id=name, sha256=item["sha256"])
    if options is not None:
        data.update(options)
    elif name == "rank_recovery":
        data["recovery"] = dict(request_id="q1", mode="retry", failed_device="gpu1", after_output_tokens=2)
    elif name == "dense_timing":
        data["hardware"] = dict(devices=["nvidia-a100-pcie-80gb", "nvidia-h100-sxm-80gb"],
                                dtype="float16", reserve_gb=4)
    elif name == "online_dense":
        data["online_policy"] = dict(scheduler="mixed", max_active_requests=2, max_batch_size=2,
                                     max_batch_tokens=24, kv_capacity_tokens=64, incremental_kv=True)
    root, cli, packages = server.TILESIM_ROOT, server.TILESIM_CLI, server.TRACE_PACKAGE_ROOT
    args = (root, "smoke", identity, server.SCHEMA_SET_REVISION)
    preview = workloads.preview(*args, data, cli=cli, package_root=packages)
    request = dict(scenario_id="s1_des_example",
                   workload_intake={k: preview[k] for k in ("preview_id", "input_sha256")})
    snapshot = workloads.resolve(*args, request, package_root=packages)
    with tempfile.TemporaryDirectory() as folder:
        wd, run_id = Path(folder), "smoke-" + name.replace("_", "-")
        command = workloads.prepare(wd, run_id, root, cli, snapshot)
        subprocess.run(command, check=True, capture_output=True, timeout=45, start_new_session=True)
        reports = wd / "reports"
        reports.mkdir()
        workloads.publish(wd, run_id, reports, cli, snapshot, server.report_paths_for(reports))
        evidence = json.loads((reports / "workload-evidence.json").read_bytes())
        if "pd_handoff" in data:
            rows = evidence["pd_handoff"]["requests"]
            multi = data["pd_handoff"]["layout_id"] == "tp2_to_tp2"
            limit = data["pd_handoff"].get("chunk_bytes", 16384)
            expected = (2 if multi else 1) * ((16384 + limit - 1) // limit)
            assert len(rows) == 2 and all(len(x["transfers"]) == expected and
                x["bytes"] == (32768 if multi else 16384) for x in rows)
        if data.get("report_mode") == "request_metrics_only":
            assert evidence["report_mode"] == "request_metrics_only"
            assert not (reports / "execution-replay.json").exists()


def web_checks():
    from services.workload_resources import EXAMPLES, RESOURCES
    caps = server.runtime_capabilities()
    features = {k: caps.get(k) is True for k in ("experiment_preview", "routed_contention", "workload_intake")}
    items = {row["resource_id"]: row for row in workloads.catalog(server.TILESIM_ROOT, server.TRACE_PACKAGE_ROOT)}
    results = {}
    identity = server.backend_identity()
    path = server.TILESIM_ROOT / "deploy/web-contract.json"
    declared = json.loads(path.read_bytes()).get("capabilities", {}) if path.is_file() else {}
    names = set(RESOURCES) | set(EXAMPLES)
    if "dense_pd_handoff" not in declared:
        names.discard("dense_pd_handoff")
    for name in sorted(names):
        if name not in items:
            status = "missing_or_invalid"
        elif not features["workload_intake"]:
            status = "disabled"
        else:
            try:
                if name == "dense_pd_handoff":
                    for layout in ("tp2_to_tp2", "tp1_to_tp1"):
                        for size in (None, 4096, 6000, 65536, 1024):
                            pd = dict(layout_id=layout)
                            if size:
                                pd["chunk_bytes"] = size
                            exercise(items[name], identity, dict(pd_handoff=pd))
                else:
                    exercise(items[name], identity)
                if name == "dense_timing" and "request_metrics_only" in declared:
                    exercise(items[name], identity, dict(report_mode="request_metrics_only"))
                status = "passed"
            except Exception as exc:
                status = "failed"
                print("::workload-error", name, type(exc).__name__, flush=True)
        results[name] = status
        print("::workload", name, status, flush=True)
    return dict(features=features, workloads=results, declared=declared)


def test():
    revision = json.loads((server.TILESIM_ROOT.parent / "verified-backend.json").read_text())
    assert server.backend_identity()["versions_match"]
    assert server.backend_identity()["backend_revision"]==revision["build_revision"]
    assert revision["schema_set_revision"]==compute_schema_set_revision(Path("/web/bridge/contracts"))
    assert server.public_availability()["execution_ready"]
    caps = json.loads(subprocess.check_output([str(server.TILESIM_CLI),"capabilities"],timeout=15))
    assert caps.get("schema_version") == "tilesim.runtime_capabilities.v1"
    assert caps.get("default_gpu_participation_mode") == "gpu_free"
    if "runtime_capabilities" in revision:
        assert revision["runtime_capabilities"] == caps, "capability snapshot differs"
    declaration = server.TILESIM_ROOT / "deploy/web-contract.json"
    fields = json.loads(declaration.read_text())["fields"] if declaration.is_file() else {}
    evidence = {"sha": revision["build_revision"], "capabilities": caps, "cases": {}}
    for scenario in ("s1_des_example","pd_disaggregation_example"):
        command=direct_simulation.prepare(server,{"scenario_id":scenario})
        result=direct_simulation.simulate(server,command,True,include_inputs=True)
        assert result["run"]["status"]=="completed",result["run"]
        assert not result["manifest"]["rejected_artifacts"],result["manifest"]["rejected_artifacts"]
        assert set(result["artifacts"]) >= {"run-result","metrics","validation","execution-replay",
                                           "runtime-summary","input-topology","input-runtime-trace"}
        case = {"artifacts": sorted(result["artifacts"]), "fields": {}}
        evidence["cases"][scenario] = case
        for row in result["manifest"]["artifacts"]:
            body=base64.b64decode(result["artifacts"][row["artifact_id"]],validate=True)
            assert hashlib.sha256(body).hexdigest()==row["sha256"]
            payload=json.loads(body)
            if row["artifact_id"]=="metrics":
                assert isinstance(payload.get("request_metrics"),list), "missing request metrics"
                case["requests"] = len(payload["request_metrics"])
                for request in payload["request_metrics"]:
                    for path, field in fields.items():
                        prefix = "metrics.request_metrics[]."
                        if not path.startswith(prefix):
                            continue
                        name = path[len(prefix):]
                        if name not in request:
                            assert not field.get("required"), "missing declared metric: "+name
                            continue
                        value = request[name]
                        if "const" in field:
                            assert type(value) is type(field["const"]) and value == field["const"], name
                        if "alias_of" in field:
                            assert value == request[field["alias_of"]], name
                    for name,value in request.items():
                        types = case["fields"].setdefault(name, [])
                        if type(value).__name__ not in types:
                            types.append(type(value).__name__)
                            types.sort()
                    if "network_backpressure_is_alias" in request:
                        assert type(request["network_backpressure_is_alias"]) is bool
                    for field in ("network_wait_ps", "network_backpressure_ps", "network_wait_overlap_ps",
                                  "collective_wait_ps", "noncollective_network_wait_ps"):
                        if field in request:
                            assert type(request[field]) is int and 0 <= request[field] < 2**64, field
                    if request.get("network_backpressure_is_alias"):
                        assert request["network_wait_ps"] == request["network_backpressure_ps"], "alias mismatch"
                print("::compatibility",scenario,"metrics",len(payload["request_metrics"]),"verified",flush=True)
        print("::smoke",scenario,result["run"]["run_id"],len(result["artifacts"]),"verified",flush=True)

    evidence["web_checks"] = web_checks()
    print("::evidence", json.dumps(evidence,sort_keys=True,separators=(",",":")),flush=True)

if __name__=="__main__":
    test()
