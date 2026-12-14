"""Package the verified Linux application, without importing any installation state."""
import argparse
import gzip
import hashlib
import io
import json
import re
import subprocess
import tarfile
from pathlib import Path
from xml.etree import ElementTree

RESOURCES = (
    "docs/examples",
    "profiles/gpu_specs.v1.json",
    "scripts/kernel_bridge",
    "tests/fixtures/tilelang/example_gemm_persistent.py",
)
WHEELS = {
    "argon2_cffi", "argon2_cffi_bindings", "cffi", "pycparser",
    "psycopg", "psycopg_binary", "typing_extensions", "tzdata",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def regular(path):
    require(path.is_file() and path.resolve() == path, f"Expected regular file at {path}")
    return path.read_bytes()


def web_files(release):
    sums = regular(release / "SHA256SUMS")
    files = {"current/SHA256SUMS": sums}
    for line in sums.decode().splitlines():
        digest, name = line.split("  ", 1)
        path = release / name
        require(path.is_relative_to(release) and path.as_posix() == str(release) + "/" + name,
                "Invalid candidate path")
        require(name.startswith(("bridge/", "dist/", "ops/")) or name == "candidate.json",
                "Unexpected candidate component")
        data = regular(path)
        require(sha(data) == digest, f"Candidate checksum failed for {name}")
        files["current/" + name] = data
    require(b'name="tilesim-entry" content="personal"' in files["current/dist/index.html"],
            "Expected personal Web build")
    return files


def verified_backend(files, source, build):
    candidate = json.loads(files["current/candidate.json"])
    require(candidate["kind"] == "tilesim.personal.candidate.v1", "Invalid candidate type")
    metadata = regular(build / "verified-backend.json")
    identity = json.loads(metadata)
    cli = regular(build / "TileSimCLI")
    report = regular(build / "ctest.xml")
    revision = candidate["backend_revision"]
    require(re.fullmatch("[0-9a-f]{40}", revision) and identity["deployment_mode"] == "packaged" and
            revision == identity["backend_source_revision"] == identity["build_revision"] and
            identity["schema_set_revision"] == candidate["schema_set_revision"], "Build identity mismatch")
    require(sha(cli) == identity["tilesim_cli_digest"] and sha(report) == identity["ctest_sha256"],
            "Backend binary or CTest report changed")
    cases = ElementTree.fromstring(report).findall(".//testcase")
    require(len(cases) == identity["ctest_passed"] == 151 and
            all(t.get("status") == "run" and all(t.find(k) is None for k in ("error", "failure", "skipped"))
                for t in cases), "Expected 151 passing tests")
    files["backend-build/TileSimCLI"] = cli
    files["verified-backend.json"] = metadata

    def git(*args):
        return subprocess.check_output(["git", "-C", str(source), *args])

    require(git("rev-parse", "HEAD").decode().strip() == revision, "Wrong backend checkout")
    for entry in git("ls-tree", "-r", "-z", revision, "--", *RESOURCES).split(b"\0"):
        if not entry:
            continue
        info, name = entry.decode().split("\t", 1)
        mode, kind, oid = info.split()
        require(kind == "blob" and mode in ("100644", "100755"), "Unexpected Git entry")
        files["backend/" + name] = git("cat-file", "blob", oid)
    for name in ("docs/examples/s1_runtime_trace.json", "scripts/kernel_bridge/tilelang.py",
                 "tests/fixtures/tilelang/example_gemm_persistent.py", "profiles/gpu_specs.v1.json"):
        require("backend/" + name in files, f"Missing packaged runtime input {name}")


def add_wheels(files, directory, checksums):
    seen = set()
    locked = []
    for line in regular(checksums).decode().splitlines():
        digest, name = line.split("  ", 1)
        require(Path(name).name == name and name.endswith(".whl"), "Invalid wheel path")
        project, version, _ = name.split("-", 2)
        require(project in WHEELS and project not in seen, f"Unexpected wheel {name}")
        data = regular(directory / name)
        require(sha(data) == digest, f"Wheel checksum failed for {name}")
        seen.add(project)
        files["wheels/" + name] = data
        locked.append(f"{project}=={version} --hash=sha256:{digest}\n")
    require(seen == WHEELS, "Incomplete offline dependencies")
    files["requirements.lock"] = "".join(sorted(locked)).encode()


def bundle(release, source, build, wheels, checksums, output):
    files = web_files(release)
    verified_backend(files, source, build)
    add_wheels(files, wheels, checksums)
    files["SHA256SUMS"] = "".join(f"{sha(data)}  {name}\n" for name, data in sorted(files.items())).encode()
    with output.open("xb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w") as tar:
            for name, data in sorted(files.items()):
                entry = tarfile.TarInfo(name)
                entry.mode = 0o755 if name == "backend-build/TileSimCLI" else 0o644
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
    print(sha(output.read_bytes()), output.name, sep="  ")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for argument in ("release", "source", "build", "wheels", "checksums", "output"):
        parser.add_argument(argument, type=Path)
    args = parser.parse_args()
    bundle(*(value.absolute() for value in vars(args).values()))
