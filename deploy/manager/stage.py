"""Assemble an immutable candidate, preserving every installed UI and Bridge byte."""
import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from build import BASE, ROOT, SHA, digest, require, verify_tests

PYTHON = BASE / "venv/bin/python"
MANIFEST = "verified-backend.json"
OPS = ("check_release.py", "build_backend.py", "ctest-baseline.json")


def validate(sha, checksum=None):
    require(re.fullmatch(SHA, sha), "Invalid revision")
    folder = ROOT / "artifacts" / sha
    meta = json.loads((folder / MANIFEST).read_text())
    require(meta["build_revision"] == meta["backend_source_revision"] == sha, "Wrong backend revision")
    require(not checksum or meta["source_archive_sha256"] == checksum, "Archive mismatch")
    require(meta["tilesim_cli_digest"] == digest(folder / "TileSimCLI"), "CLI mismatch")
    report = folder / "ctest.xml"
    require(meta["ctest_sha256"] == digest(report), "Report mismatch")
    require(meta["ctest_passed"] == verify_tests(report, BASE / "ctest.xml"), "Test count mismatch")
    if "runtime_capabilities" in meta:
        capability_digest = hashlib.sha256(json.dumps(meta["runtime_capabilities"], sort_keys=True,
                                                       separators=(",", ":")).encode()).hexdigest()
        require(capability_digest == meta.get("runtime_capabilities_sha256"), "Capability snapshot mismatch")
    require(meta["schema_set_revision"] == json.loads((BASE / "current/candidate.json").read_text())["schema_set_revision"],
            "Incompatible schema")
    return meta["ctest_passed"]


def check(path):
    subprocess.run([PYTHON, "-B", path / "ops/check_release.py", "--files-only"], check=True, timeout=60)


def stage(tx, sha):
    validate(sha)
    current = BASE / "current"
    check(current)
    release = ROOT / "artifacts" / sha
    target = tx / "next"
    shutil.copytree(current, target)
    target.chmod(0o700)
    (target / "ops").chmod(0o700)
    files = {path: h for h, path in (line.split("  ", 1) for line in (target / "SHA256SUMS").read_text().splitlines())}
    candidate = json.loads((target / "candidate.json").read_text())
    candidate["backend_revision"] = sha
    changes = {"candidate.json": (json.dumps(candidate, indent=2) + "\n").encode()}
    changes.update({"ops/" + name: (ROOT / "app" / name).read_bytes() for name in OPS})
    for name, content in changes.items():
        path = target / name
        path.unlink(missing_ok=True)
        path.write_bytes(content)
        path.chmod(0o400)
        files[name] = digest(path)
    sums = target / "SHA256SUMS"
    sums.unlink()
    sums.write_text("".join(f"{h}  {name}\n" for name,h in sorted(files.items())))
    sums.chmod(0o400)
    (target / "ops").chmod(0o500)
    target.chmod(0o500)
    check(target)
    shutil.copyfile(release / MANIFEST, tx / "new.json")
    (tx / "new.env").write_text(f"TILESIM_ROOT={release}/backend\nTILESIM_CLI={release}/TileSimCLI\n")
    shutil.copyfile(BASE / MANIFEST, tx / "old.json")
    if (BASE / "live/backend.env").exists():
        shutil.copyfile(BASE / "live/backend.env", tx / "old.env")


if __name__ == "__main__":
    stage(Path(sys.argv[1]), sys.argv[2])
