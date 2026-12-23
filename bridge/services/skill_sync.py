"""Device submissions use the normal personal run index. Imports are explicitly labelled."""
import base64
import hashlib
import re
import shutil
import tempfile
import time
from datetime import datetime
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from repositories import skill_devices
from services import direct_simulation
from services.accounts import AccountError

UUID = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"


def authenticate(store, origin, route, headers, body):
    fields = headers.get_all("X-TileSim-Device", [])
    if len(fields) != 1:
        return None
    parts = fields[0].split(".")
    if len(parts) != 4:
        return None
    device, timestamp, nonce, signature = parts
    if (not re.fullmatch(UUID, device) or not re.fullmatch(UUID, nonce)
            or not re.fullmatch("[a-f0-9]{128}", signature) or not re.fullmatch("[0-9]{10}", timestamp)
            or abs(time.time() - int(timestamp)) > 300):
        return None
    message = "\n".join((origin, route, device, timestamp, nonce, hashlib.sha256(body).hexdigest()))

    def verify(key):
        try:
            Ed25519PublicKey.from_public_bytes(key).verify(bytes.fromhex(signature), message.encode())
            return True
        except (InvalidSignature, ValueError):
            return False

    return skill_devices.authenticate(store, origin, device, nonce, verify)


def archive(bridge, store, identity, result, command=None):
    run = result["run"]
    run_id = run["run_id"]
    imported = command is None
    if (not re.fullmatch("run-direct-[0-9a-f]{32}", run_id) or run["scenario_id"] not in direct_simulation.SCENARIOS
            or run["fidelity_policy"] not in bridge.ALLOWED_FIDELITY_POLICIES
            or not isinstance(run["run_name"], str) or len(run["run_name"]) > 128
            or datetime.fromisoformat(run["created_at"]).tzinfo is None
            or (imported and (run["status"] != "completed" or result.get("ephemeral") is not True))):
        raise ValueError("Invalid direct run")
    metadata = {k: run[k] for k in ("run_id", "scenario_id", "fidelity_policy", "run_name", "status", "created_at")}
    metadata.update(principal=identity["user_id"], workspace_id=identity["workspace_id"],
                    idempotency_key="skill:" + run_id, input_mode="skill_import" if imported else "skill",
                    schema_set_revision=bridge.SCHEMA_SET_REVISION)
    if not imported:
        metadata.update(backend_identity=bridge.harness_backend_identity(), overrides=command.overrides)
        if run["status"] == "failed":
            for key in ("failure_code", *direct_simulation.SKILL_FAILURE_FIELDS):
                if key in run:
                    metadata[key] = run[key]
    target = bridge.RUNS_ROOT / run_id
    with tempfile.TemporaryDirectory(dir=bridge.RUNS_ROOT) as temp:
        directory = Path(temp)
        entries = []
        if not imported and run["status"] == "failed":
            inputs = result.pop("_failed_inputs", None)
            if inputs:
                for name in ("input-runtime-trace.json", "input-topology.json"):
                    if name in inputs:
                        (directory / name).write_bytes(inputs[name])
                entries = bridge.artifact_manifest_for(run_id, directory)["artifacts"]
        if run["status"] == "completed":
            supplied = result["manifest"]
            if supplied["run_id"] != run_id or supplied["api_version"] != bridge.API_VERSION:
                raise ValueError("Manifest identity mismatch")
            allowed = direct_simulation.REPORTS | {"execution-replay"}
            if not imported:
                allowed |= {"input-topology", "input-runtime-trace"}
            records = {item["artifact_id"]: item for item in supplied["artifacts"]}
            if (not records.keys() <= allowed or "run-result" not in records or len(records) != len(supplied["artifacts"])
                    or records.keys() != result["artifacts"].keys()):
                raise ValueError("Invalid artifact set")
            total = 0
            for key, record in records.items():
                data = base64.b64decode(result["artifacts"][key], validate=True)
                total += len(data)
                if (total > direct_simulation.MAX_BYTES or len(data) != record["bytes"]
                        or hashlib.sha256(data).hexdigest() != record["sha256"]):
                    raise ValueError("Invalid artifact")
                (directory / bridge.JSON_ARTIFACT_DEFINITIONS[key]["file_name"]).write_bytes(data)
            manifest = bridge.artifact_manifest_for(run_id, directory)
            # Legacy Skill results lack the input topology. A metrics file
            # referring to it cannot be published as independently verified.
            if imported and any(item["artifact_id"] == "metrics"
                                and item.get("json_pointer") == "/system_summary/fabric_domain_utilization"
                                for item in manifest["rejected_artifacts"]):
                (directory / bridge.JSON_ARTIFACT_DEFINITIONS["metrics"]["file_name"]).unlink()
                del records["metrics"]
                metadata["omitted_artifacts"] = ["metrics"]
                manifest = bridge.artifact_manifest_for(run_id, directory)
            entries = manifest["artifacts"]
            if ({item["artifact_id"]: item for item in entries} != records
                    or records["run-result"]["content_status"] != "ready"):
                raise ValueError("Inconsistent artifacts")
            metadata["digest"] = bridge.run_digest(bridge.report_paths_for(directory))
        try:
            target.mkdir(mode=0o700)
        except FileExistsError:
            raise AccountError(409, "skill_duplicate", "此记录已存在或无法导入，不会重复写入。") from None
        try:
            for item in directory.iterdir():
                item.rename(target / item.name)
            skill_devices.publish(store, identity, metadata, entries)
        except Exception:
            # A connection lost during COMMIT may already have published the index.
            if not store.load(run_id):
                shutil.rmtree(target)
            raise
    return {"run_id": run_id, "saved": True, "imported": imported,
            "omitted_artifacts": metadata.get("omitted_artifacts", [])}
