"""Preflight and publish registered, synthetic workload resources only."""
from __future__ import annotations

import json
import os
import secrets
import sys
import threading
import time

from services import hardware, pd_handoff, recovery
from services.client_delivery import project_delivery
from services.online_policy import apply_policy, audit_schedule, validate_policy
from services.workload_resources import RESOURCES, catalog, encode, resource, sha, write_snapshot

ROLES = ("request", "batch", "iteration", "tile_execution", "kv_cache", "network_flow")
PREVIEWS = {}
LOCK = threading.Lock()


class EvidenceMismatch(ValueError):
    """Only fixed, public receipt checks may be shown to the run owner."""


class StalePreview(ValueError):
    pass


def available(root, cli, backend):
    if os.name != "posix" or not backend.get("versions_match") or not os.access(cli, os.X_OK):
        return False
    try:
        script = (root / "scripts/run_workload.py").read_text()
        for module in ("client_stream", "cpu_process"):
            if ("import " + module in script or "from " + module in script) and not (
                    root / "scripts" / (module + ".py")).is_file():
                return False
        return ("--web-reports" in script and "execution_evidence(" in script
                and ((root / ".git").exists() or (root.parent / "verified-backend.json").is_file())
                and (root / "scripts/execution_evidence.py").is_file())
    except OSError:
        return False


def fingerprint(item, topology, backend, revision, policy, device, plan=None, pd=None, mode="full"):
    return sha(encode([item, sha(topology), backend, revision, policy, device, plan, pd, mode]))


def preview(root, owner, backend, revision, body, *, cli, package_root):
    if not isinstance(body, dict) or set(body) - {"online_policy", "hardware", "recovery", "pd_handoff", "report_mode"} != {"resource_id", "sha256"}:
        raise ValueError("Choose a registered workload.")
    item, _, topology = resource(root, body["resource_id"], package_root=package_root, inspect_cli=cli)
    if body["sha256"] != item["sha256"]:
        raise StalePreview("Resource changed.")
    if bool(item.get("online_scheduling")) != ("online_policy" in body):
        raise ValueError("Choose an online policy only for the online Dense resource.")
    policy = validate_policy(body["online_policy"]) if "online_policy" in body else None
    device = hardware.validate(item, body["hardware"]) if "hardware" in body else None
    plan = recovery.validate(item, body["recovery"]) if "recovery" in body else None
    pd = pd_handoff.validate(item, body)
    mode = body.get("report_mode", "full")
    if mode not in item.get("report_modes", ["full"]) or (mode != "full" and device):
        raise pd_handoff.InvalidOption("/report_mode")
    digest = fingerprint(item, topology, backend, revision, policy, device, plan, pd, mode)
    token = secrets.token_hex(16)
    now = int(time.time())
    expires = now + 600
    with LOCK:
        for old in [key for key, row in PREVIEWS.items() if row[0] <= now]:
            del PREVIEWS[old]
        if len(PREVIEWS) >= 2048:
            del PREVIEWS[next(iter(PREVIEWS))]
        PREVIEWS[token] = expires, owner, digest, item["resource_id"], policy, device, plan, pd, mode
    return dict(preview_id=token, input_sha256=digest, expires_at=expires,
                schema_set_revision=revision, resource=item,
                **({"pd_handoff": dict(pd)} if pd else {}),
                **({"report_mode": mode} if "report_modes" in item else {}),
                **({"recovery": dict(plan)} if plan else {}),
                **({"hardware": hardware.validate(item, device)} if device else {}),
                **({"online_policy": dict(policy)} if policy else {}))


def resolve(root, owner, backend, revision, request, *, package_root):
    key = request["workload_intake"]
    if (not isinstance(key, dict) or set(key) != {"preview_id", "input_sha256"}
            or not isinstance(key["preview_id"], str)
            or request.get("scenario_id") != "s1_des_example"
            or request.get("fidelity_policy", "des") != "des"
            or request.get("gpu_participation_mode", "gpu_free") != "gpu_free"
            or set(request) - {"scenario_id", "run_name", "fidelity_policy", "gpu_participation_mode", "workload_intake"}):
        raise ValueError("Workload intake cannot be combined with other input modes.")
    with LOCK:
        row = PREVIEWS.get(key["preview_id"])
    if not row or row[0] <= time.time() or row[1] != owner or row[2] != key["input_sha256"]:
        raise StalePreview("Refresh the workload preview.")
    try:
        item, files, topology = resource(root, row[3], package_root=package_root)
    except (OSError, TypeError, ValueError, KeyError) as error:
        raise StalePreview("Refresh the workload preview.") from error
    policy, device, plan, pd, mode = row[4:]
    if row[2] != fingerprint(item, topology, backend, revision, policy, device, plan, pd, mode):
        raise StalePreview("Refresh the workload preview.")
    if pd:
        files["workload.json"] = encode(pd_handoff.apply(json.loads(files["workload.json"]), pd))
    if policy:
        files["workload.json"] = encode(apply_policy(files["workload.json"], policy))
    if device:
        files["workload.json"] = encode(hardware.layout(json.loads(files["workload.json"]), device))
    if plan:
        doc = json.loads(files["workload.json"])
        doc["runtime_interruptions"] = [recovery.interruption(item["recovery_profile"], plan)]
        files["workload.json"] = encode(doc)
    return dict(item=item, files=files, topology=topology, input_sha256=row[2], online_policy=policy, hardware=device,
                recovery=plan, pd_handoff=pd, report_mode=mode,
                source_head=backend["backend_revision"])


def prepare(directory, run_id, root, cli, snapshot):
    # Config and raw command receipts never enter the public artifact tree.
    source = directory / "source"
    write_snapshot(source, snapshot["files"])
    (source / "topology.json").write_bytes(snapshot["topology"])
    item = snapshot["item"]
    kind = item["kind"]
    path = {"canonical": "canonical", "package": "trace_package.json"}.get(kind, "workload.json")
    spec = dict(kind=kind, path="source/" + path, expected_source_mode="synthetic_trace")
    if "physical_run_id" in item:
        spec["expected_physical_run_id"] = item["physical_run_id"]
    document = dict(schema_version="tilesim.workload_input.v1", run_id=run_id,
                    source=spec, topology="source/topology.json", required_consumed_roles=["request"])
    if kind == "canonical":
        document["profile"] = "source/profile.json"
    if snapshot.get("hardware"):
        document["hardware"] = hardware.config(snapshot["hardware"])
    if "delivery_profile" in item:
        document["client_delivery_profile"] = json.loads(snapshot["files"]["delivery.json"])
    compact = snapshot.get("report_mode") == "request_metrics_only"
    if compact:
        document["request_metrics_only"] = True
    config = directory / "config.json"
    config.write_bytes(encode(document))
    return [sys.executable, "-B", str(root / "scripts/run_workload.py"), *([] if compact else ["--web-reports"]),
            "--cli", str(cli), "--config", str(config), "--out", str(directory / "result")]


def publish(directory, run_id, run_dir, cli, snapshot, paths):
    output = directory / "result"

    def read(name):
        path = output / name
        if path.is_symlink() or path.stat().st_size > 64 * 1024 * 1024:
            raise EvidenceMismatch("Invalid workload artifact.")
        return path.read_bytes()

    report = json.loads(read("intake_report.json"))
    ledger = json.loads(read("multilevel_consumption.json"))
    item, inputs = snapshot["item"], snapshot["files"]
    kind = item["kind"]
    entry = read("package/entry_trace.json")
    trace = json.loads(entry)
    manifest_bytes = read("package/trace_package.json")
    manifest = json.loads(manifest_bytes)
    if (report["status"] != "completed" or report["source_kind"] != kind
            or report["source_mode"] != "synthetic_trace" or report["source_head"] != snapshot["source_head"]
            or trace["trace_provenance"]["source_mode"] != "synthetic_trace"
            or report["config_sha256"] != sha((directory / "config.json").read_bytes())
            or report["cli_sha256"] != sha(cli.read_bytes())
            or report["topology_sha256"] != sha(snapshot["topology"])
            or report["entry_sha256"] != sha(entry)
            or report["source_manifest_sha256"] != sha(manifest_bytes)
            or report["physical_run_id"] != manifest["identity"]["physical_run_id"]
            or ("physical_run_id" in item and report["physical_run_id"] != item["physical_run_id"])
            or ledger != report["multilevel_consumption"]
            or report["request_count"] != item["request_count"]
            or len(trace["requests"]) != item["request_count"]
            or any(row["model_id"] != item["model_id"] for row in trace["requests"])):
        raise EvidenceMismatch("Workload receipt does not match the submitted inputs.")
    if kind == "canonical":
        for name, raw in inputs.items():
            if name == "profile.json":
                if read("package/bridge_profile.json") != encode(json.loads(raw)):
                    raise EvidenceMismatch("Mismatched Canonical profile.")
            elif read("package/source/" + name.removeprefix("canonical/")) != raw:
                raise EvidenceMismatch("Mismatched Canonical source.")
    elif kind == "package":
        if any(read("package/" + name) != raw for name, raw in inputs.items()):
            raise EvidenceMismatch("Mismatched sealed package.")
    elif read("source_workload.json") != inputs["workload.json"] or read("entry_trace.json") != entry:
        raise EvidenceMismatch("Mismatched workload source.")
    roles = {key: ledger["roles"][key]["actual_hits"] for key in ROLES}
    if not roles["request"] or not all(type(n) is int and n >= 0 for n in roles.values()):
        raise EvidenceMismatch("Missing required workload evidence.")
    execution = report["execution"]
    evidence = dict(schema_version="tilesim.bridge.workload_evidence.v1", run_id=run_id,
                    resource=snapshot["item"], input_sha256=snapshot["input_sha256"],
                    source_head=report["source_head"], roles=roles, physical_run_id=report["physical_run_id"],
                    entry_sha256=sha(entry), source_manifest_sha256=sha(manifest_bytes),
                    request_count=report["request_count"],
                    execution={k: execution[k] for k in ("path", "engine", "batch_source",
                                                         "semantic_profile_applied", "issued_calls_by_phase", "fabric_records")},
                    resolution=[{k: row[k] for k in ("subsystem", "requested_fidelity", "actual_fidelity")}
                                for row in execution["resolution"]])
    evidence["execution"]["device_completions"] = execution.get("cost_coverage", {}).get("device_completions")
    if snapshot.get("report_mode"):
        evidence["report_mode"] = snapshot["report_mode"]
    if snapshot.get("pd_handoff"):
        try:
            evidence["pd_handoff"] = pd_handoff.project(read, trace, json.loads(inputs["workload.json"]),
                                                         snapshot["pd_handoff"], run_id)
        except (KeyError, TypeError, ValueError, OSError, AttributeError) as error:
            raise EvidenceMismatch("Physical PD transfer, ready or decode evidence mismatch.") from error
    if kind == "empirical":
        sampling = json.loads(read("empirical_sampling.json"))
        doc = json.loads(inputs["workload.json"])
        if (sampling != report["empirical_sampling"] or sampling["dataset"] != doc["dataset"]
                or sampling["input_sha256"] != sha(encode(doc))
                or sampling["records_sha256"] != doc["records_sha256"]
                or sampling["seed"] != doc["seed"] or sampling["scenario"] != item["scenario"]
                or sampling["eligible_records"] != item["eligible_records"]
                or sampling["generated_requests"] != item["request_count"]):
            raise EvidenceMismatch("Mismatched empirical sampling receipt.")
        pool = {row["record_id"]: row for row in doc["records"] if row["scenario"] == sampling["scenario"]}
        selected = []
        for request, row in zip(trace["requests"], sampling["selected_records"], strict=True):
            original = pool[row["source_record_id"]]
            if (row["request_id"] != request["request_id"]
                    or any(not (original[key] == row[key] == request[key]) for key in ("prompt_tokens", "decode_tokens"))):
                raise EvidenceMismatch("Sampling receipt differs from executed requests.")
            selected.append({k: row[k] for k in ("request_id", "source_record_id", "prompt_tokens", "decode_tokens")})
        evidence["sampling"] = dict(dataset_id=sampling["dataset"]["id"], records_sha256=sampling["records_sha256"],
                                    selected_records=selected)
    if snapshot.get("recovery"):
        original = json.loads(inputs["workload.json"])
        if any(trace[k] != original[k] for k in ("runtime_config", "dense_execution", "requests", "runtime_interruptions")):
            raise EvidenceMismatch("Recovery plan changed before execution.")
        runtime = read("runtime.json")
        attribution = read("evidence.json")
        evidence["recovery"] = recovery.project(item["recovery_profile"], snapshot["recovery"], trace,
            json.loads(runtime)["events"], json.loads(attribution), json.loads(read("metrics.json"))["request_metrics"])
        evidence["recovery"].update(events_sha256=sha(runtime), attribution_sha256=sha(attribution))
    if snapshot.get("hardware"):
        resolution = json.loads(read("hardware_resolution.json"))
        if (report["hardware_resolution"] != resolution
                or json.loads((directory / "config.json").read_bytes())["hardware"] != hardware.config(snapshot["hardware"])):
            raise EvidenceMismatch("Hardware resolution changed.")
        attribution = read("evidence.json")
        evidence["hardware"] = hardware.project(item, snapshot["hardware"], trace, resolution,
            json.loads(attribution)["evidence"]["resource_operations"])
        evidence["hardware"]["attribution_sha256"] = sha(attribution)
    if snapshot.get("online_policy"):
        original = json.loads(inputs["workload.json"])
        if any(trace[k] != original[k] for k in ("runtime_config", "requests", "engine_semantic_version", "requested_features")):
            raise EvidenceMismatch("Online policy changed during execution.")
        runtime = read("runtime.json")
        attribution = read("evidence.json")
        evidence["schedule"] = audit_schedule(snapshot["online_policy"], trace, execution,
            json.loads(runtime)["events"], json.loads(attribution)["evidence"]["resource_operations"])
        evidence["schedule"].update(events_sha256=sha(runtime), attribution_sha256=sha(attribution))
    delivery = None
    if "delivery_profile" in item:
        profile = json.loads(inputs["delivery.json"])
        if json.loads((directory / "config.json").read_bytes())["client_delivery_profile"] != profile:
            raise EvidenceMismatch("Client delivery profile changed.")
        delivery = project_delivery(run_id, trace["requests"], profile, execution["client_delivery"], read)
        evidence["client_delivery_sha256"] = sha(delivery)
    elif "client_delivery" in execution:
        raise EvidenceMismatch("Unrequested client projection.")
    primary = read("run.stdout")
    if json.loads(primary)["summary"]["run_id"] != run_id:
        raise EvidenceMismatch("Wrong primary run identity.")
    files = {"metrics": "metrics.json", "validation": "validation.json", "runtime_events": "runtime.json",
             "execution_replay": "execution-replay.json",
             "runtime_summary": "runtime-summary.json", "runtime_requests": "runtime-requests.json",
             "runtime_analysis": "runtime-analysis.json", "tail": "tail-cause-chain.json",
             "execution_envelope": "execution-envelope.json"}
    if snapshot.get("report_mode") == "request_metrics_only":
        if (item["resource_id"] != "dense_timing" or report["resource_evidence"] != "request_metrics_only"
                or not json.loads((directory / "config.json").read_bytes()).get("request_metrics_only")):
            raise EvidenceMismatch("Unexpected compact report receipt.")
        files = {k: files[k] for k in ("metrics", "validation", "runtime_events")}
    elif "dense_execution" in trace:
        if report["resource_evidence"] != "evidence.json":
            raise EvidenceMismatch("Missing Dense resource evidence.")
        files["request_attribution"] = "evidence.json"
    elif report["resource_evidence"] != "not_available_for_legacy_aggregate_or_phase_replay":
        raise EvidenceMismatch("Unexpected attribution receipt.")
    (run_dir / "input-runtime-trace.json").write_bytes(entry)
    for kind, name in files.items():
        data = read(name)
        if json.loads(data).get("run_id") != run_id:
            raise EvidenceMismatch("Wrong workload artifact identity.")
        paths[kind].write_bytes(data)
    if delivery is not None:
        (run_dir / "client-delivery.json").write_bytes(delivery)
    (run_dir / "workload-evidence.json").write_text(json.dumps(evidence), encoding="utf-8")
    return primary
