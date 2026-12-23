"""Copy only validated synthetic experiment parameters, never an artifact or a submitted command."""
import hashlib
import json
import re
from contracts.validation import validate_custom_inputs
from repositories import shared_history

SCENARIOS = {"s1_des_example", "pd_disaggregation_example"}
UNSAFE_FIELD = re.compile(r"password|secret|credential|api[_-]?key|access[_-]?token|authorization|private[_-]?key|^__|^constructor$|^prototype$", re.I)


def safe_values(value):
    if isinstance(value, dict):
        return all(not UNSAFE_FIELD.search(k) and safe_values(v) for k, v in value.items())
    if isinstance(value, list):
        return all(safe_values(v) for v in value)
    if isinstance(value, str):
        return len(value) <= 160 and not re.search(r"[/\\@\x00-\x1f]|bearer |sk-[a-zA-Z0-9]{12}", value, re.I)
    return value is None or isinstance(value, (int, float, bool))


def projection(trace, topology):
    # Undo only the run-specific fields added by execution.bind_topology_contract.
    for key in ("schema_version", "run_id"):
        topology.pop(key, None)
    for domain in topology["topology"]["domains"]:
        for key in ("domain_kind", "subject", "json_pointer", "provenance"):
            domain.pop(key, None)
    if trace.get("trace_kind") == "s1_runtime":
        if trace.get("source_mode") != "synthetic_trace":
            return None
        trace.pop("trace_kind")
        trace["trace_provenance"] = {key: trace.pop(key) for key in
                                     ("source_mode", "calibration_level", "allowed_claim_scope")}
    provenance = trace.get("trace_provenance", {})
    for key in list(provenance):
        if key not in {"source_mode", "calibration_level", "allowed_claim_scope"}:
            del provenance[key]
    # Omit descriptive free text. Keep simulation identifiers and numeric parameters.
    trace.pop("trace_name", None)
    topology.pop("scenario_name", None)
    topology["topology"].pop("topology_name", None)
    pair = dict(runtime_trace=trace, topology=topology)
    if not safe_values(pair):
        return None
    # A historical failure can be copied for editing. Submission still runs full validation.
    return validate_custom_inputs(pair, check_admission=False)


def snapshot(directory, index=None):
    inputs = []
    try:
        for key in ("input-runtime-trace", "input-topology"):
            path = directory / (key + ".json")
            if path.resolve() != path or not path.is_file() or path.stat().st_size > 4_000_000:
                return None
            raw = path.read_bytes()
            if index is not None:
                name, _, size, digest = index[key]
                if (name != f"{directory.name}/{path.name}" or len(raw) != size
                        or hashlib.sha256(raw).hexdigest() != digest):
                    return None
            inputs.append(json.loads(raw))
        return projection(*inputs)
    except (KeyError, TypeError, ValueError, OSError, AttributeError, OverflowError, RecursionError):
        return None


def config(bridge, store, key, viewer):
    meta, inputs = shared_history.lookup(store, key)
    if not meta:
        raise LookupError()
    if (meta.get("scenario_id") not in SCENARIOS or meta.get("input_mode") not in {"controls","json","skill","direct"}
            or meta.get("design_space_mode", "built_in_synthetic") != "built_in_synthetic"
            or "execution_input_summary" in meta or "execution" in meta.get("input_files", {})
            or meta.get("fidelity_policy") not in bridge.ALLOWED_FIDELITY_POLICIES):
        return None
    if meta["input_mode"] != "direct":
        folder = bridge.safe_run_directory(key)
        if not folder or (folder / "input-execution.json").exists():
            return None
        inputs = snapshot(folder, store.index(key))
    if not inputs:
        return None
    with store.connect() as db:
        store.audit(db, viewer, "history.copy", key)
    return dict(scenario_id=meta["scenario_id"], fidelity_policy=meta["fidelity_policy"],
                gpu_participation_mode="gpu_free", custom_inputs=inputs)
