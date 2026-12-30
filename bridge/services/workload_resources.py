"""Read immutable input bytes from a fixed registry. Never resolve client or manifest paths."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile

from services import hardware, pd_handoff, recovery, trace_packages
from services.client_delivery import validate_profile
from services.online_policy import validate_template

RESOURCES = {"tilelang_model": "TileLang · CPU Dense", "dense_timing": "Dense · Llama 3 8B"}
EXAMPLES = {
    pd_handoff.NAME: ("workload", "Dense · Physical PD handoff"),
    "rank_recovery": ("workload", "Recovery · Dense TP2"),
    "s0_synthetic": ("synthetic", "Synthetic · Llama 3 8B"),
    "sealed_short": ("package", "Trace · Short prompt"),
    "canonical_business_groups": ("canonical", "Canonical · 2 groups"),
    "online_dense": ("workload", "Dense · Online scheduling"),
    "stream_delivery": ("workload", "Dense · Streaming delivery"),
    "empirical_short": ("empirical", "Sampling · Short prompts"),
}
CANONICAL = ("entities.jsonl", "timeline.jsonl", "links.jsonl", "static_graphs.jsonl",
             "dynamic_dag.jsonl", "resources.jsonl", "clock_calibration.jsonl", "quality_report.json")
PACKAGE = ("entry_trace.json", "upstream_manifest.json", "trace_package.json",
           *(f"semantic/{role}.json" for role in sorted(trace_packages.REQUIRED_SEMANTIC_ROLES)))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode()


def require(condition):
    if not condition:
        raise ValueError("Invalid registered workload.")


def request_count(rows, key):
    ids = {row[key] for row in rows}
    require(0 < len(rows) <= 128 and len(ids) == len(rows) and all(isinstance(x, str) and x for x in ids))
    return len(rows)


def check_package(root, cli, files, manifest):
    with tempfile.TemporaryDirectory() as directory:
        write_snapshot(Path(directory), files)
        candidate = trace_packages.TracePackageCandidate(
            manifest["package_id"], Path(directory) / "trace_package.json", "sha256:" + sha(files["trace_package.json"]))
        result = trace_packages.inspect_candidate(candidate, tilesim_cli=cli, tilesim_root=root)
        require(result["inspect_status"] == "valid" and result["submission_available"] is True
                and result["physical_run_id"] == manifest["identity"]["physical_run_id"]
                and (result["entry_boundary"], result["entry_trace_kind"]) == ("S0", "s0_workload"))


def write_snapshot(directory, files):
    for name, content in files.items():
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)


def resource(root, name, *, package_root=None, inspect_cli=None):
    require(isinstance(name, str) and (name in RESOURCES or name in EXAMPLES))
    kind, label = EXAMPLES.get(name, ("workload", RESOURCES.get(name)))
    examples = (root / "docs/examples").resolve()
    require(examples.is_relative_to(root.resolve()))

    def read(relative):
        path = examples / relative
        require(path.resolve() == path and path.is_file() and path.stat().st_size <= 1024**2)
        return path.read_bytes()

    topology = read(name + "/topology.json" if name in ("rank_recovery", pd_handoff.NAME) else
                    "modular_fabric_scenario.json" if kind == "synthetic" else "dense_timing/topology.json")
    require(isinstance(json.loads(topology)["topology"], dict))
    extra = {}
    if kind == "canonical":
        files = {"canonical/" + path: read(name + "/canonical/" + path)
                 for path in (*CANONICAL, "trace_manifest.json")}
        files["profile.json"] = read("canonical_trace_bridge/profile.json")
        manifest = json.loads(files["canonical/trace_manifest.json"])
        require(manifest["trace_provenance"]["source_mode"] == "synthetic_trace"
                and manifest["physical_run_ids"] == [manifest["primary_physical_run_id"]])
        extra["physical_run_id"] = manifest["primary_physical_run_id"]
        require(len(manifest["outputs"]) == len(CANONICAL)
                and {row["path"] for row in manifest["outputs"]} == set(CANONICAL))
        for row in manifest["outputs"]:
            content = files["canonical/" + row["path"]]
            require(row["size_bytes"] == len(content) and row["sha256"] == "sha256:" + sha(content))
        entities = [json.loads(line) for line in files["canonical/entities.jsonl"].splitlines()]
        rows = [row for row in entities if row["entity_kind"] == "request"]
        require(all(row["physical_run_id"] == extra["physical_run_id"] for row in rows))
        count = request_count(rows, "native_id")
        model = json.loads(files["profile.json"])["target"]["dense_execution"]["model_id"]
    elif kind == "synthetic":
        files = {"workload.json": read("s0_synthetic_workload.json")}
        data = json.loads(files["workload.json"])
        require(data["mode"] == "synthetic")
        profile = data["synthetic_profile"]
        count, model = profile["request_count"], profile["model_id"]
        require(type(profile["seed"]) is int and 0 <= profile["seed"] < 2**64)
        extra["seed"] = str(profile["seed"])
    else:
        if kind == "package":
            files = {path: read(name + "/" + path) for path in PACKAGE}
            manifest = json.loads(files["trace_package.json"])
            require(manifest["trace_provenance"]["source_mode"] == "synthetic_trace")
            if package_root:
                existing, _, _ = trace_packages.discover_candidates(package_root)
                require(manifest["package_id"] not in existing)
            refs = [manifest["entry_trace"], manifest["upstream_manifest"], *manifest["artifacts"]]
            require({ref["path"] for ref in refs} == set(PACKAGE) - {"trace_package.json"})
            require(all(sha(files[ref["path"]]) == ref["sha256"] for ref in refs))
            if inspect_cli is not None:
                check_package(root, inspect_cli, files, manifest)
            extra["physical_run_id"] = manifest["identity"]["physical_run_id"]
            data = json.loads(files["entry_trace.json"])
        elif kind == "empirical":
            files = {"workload.json": read(name + ".json")}
            doc = json.loads(files["workload.json"])
            require(doc["schema_version"] == "tilesim.empirical_workload.v1"
                    and type(doc["seed"]) is int and 0 <= doc["seed"] < 2**64
                    and doc["dataset"]["evidence_kind"] == "synthetic_fixture"
                    and doc["records_sha256"] == sha(encode(doc["records"])))
            request_count(doc["records"], "record_id")
            require(all(type(row[key]) is int and 0 < row[key] <= 1048576
                        for row in doc["records"] for key in ("prompt_tokens", "decode_tokens")))
            pool = [row for row in doc["records"] if row["scenario"] == doc["scenario"]]
            extra.update(seed=str(doc["seed"]), scenario=doc["scenario"],
                         eligible_records=request_count(pool, "record_id"))
            data = doc["workload_template"]
            require(data["mode"] == "replay" and not data.get("runtime_replay")
                    and "tilelang_kernels" not in data["dense_execution"])
        else:
            files = {"workload.json": read(name + "/workload.json")}
            data = json.loads(files["workload.json"])
        require(data["trace_provenance"]["source_mode"] == "synthetic_trace")
        count = request_count(data["requests"], "request_id")
        model = data["dense_execution"]["model_id"]
        if name == pd_handoff.NAME:
            require(pd_handoff.enabled(root, name))
            extra.update(pd_profile=pd_handoff.profile(data, json.loads(topology)), report_modes=["full"])
        if name == "rank_recovery":
            extra["recovery_profile"] = recovery.profile(data, json.loads(topology))
        if name == "dense_timing":
            extra.update(hardware.inventory(root, topology, data))
            if pd_handoff.enabled(root, "request_metrics_only"):
                extra["report_modes"] = ["full", "request_metrics_only"]
        if name == "online_dense":
            validate_template(data)
            extra["online_scheduling"] = True
        if name == "stream_delivery":
            require((root / "scripts/client_stream.py").is_file()
                    or (root / "tools/validation/stream_delivery.py").is_file())
            files["delivery.json"] = read(name + "/profile.json")
            profile = json.loads(files["delivery.json"])
            validate_profile(profile, data["requests"])
            extra["delivery_profile"] = profile["profile_id"]
    require(type(count) is int and 0 < count <= 128 and isinstance(model, str) and model)
    if "physical_run_id" in extra:
        require(isinstance(extra["physical_run_id"], str) and extra["physical_run_id"])
    size = sum(map(len, files.values()))
    require(size <= 4 * 1024**2)
    digest = sha(files["workload.json"]) if len(files) == 1 else sha(encode({k: sha(v) for k, v in files.items()}))
    return dict(resource_id=name, kind=kind, label=label, bytes=size, sha256=digest,
                request_count=count, model_id=model, **extra), files, topology


def catalog(root, package_root):
    items = []
    for name in (*RESOURCES, *EXAMPLES):
        try:
            items.append(resource(root, name, package_root=package_root)[0])
        except (ValueError, KeyError, TypeError, OSError):
            # A partial deployment or damaged resource must not disable other sources.
            continue
    return items
