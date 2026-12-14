"""Build a pinned Linux backend in a new directory and record a tested manifest."""
import argparse
import hashlib
import json
import os
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

from check_release import check_files, require


def verify_source(source, expected):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(source), *args], text=True).strip()

    require(Path(git("rev-parse", "--show-toplevel")).resolve() == source, "Use a standalone backend checkout")
    require(git("rev-parse", "HEAD") == expected, "Wrong backend revision")
    require(not git("status", "--porcelain", "--untracked-files=all"), "Use a clean backend checkout")


def build(source, output, jobs):
    candidate = check_files()
    revision = candidate["backend_revision"]
    verify_source(source, revision)
    require(jobs > 0 and not output.is_relative_to(source), "Use a positive job count and a separate build directory")
    output.mkdir(exist_ok=False)
    subprocess.run(["cmake", "-S", source, "-B", output, "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_TESTING=ON"], check=True)
    subprocess.run(["cmake", "--build", output, "--parallel", str(jobs)], check=True)
    executable = output / "TileSimCLI"
    require(executable.is_file() and os.access(executable, os.X_OK), "Missing executable")
    digest = hashlib.sha256(executable.read_bytes()).hexdigest()
    report = output / "ctest.xml"
    subprocess.run(["ctest", "--test-dir", output, "--output-on-failure", "--no-tests=error",
                    "--output-junit", report, "-j", str(min(jobs, 4))], check=True)
    tests = ET.parse(report).findall(".//testcase")
    require(len(tests) == 151 and all(t.get("status") == "run" and not any(
        t.find(kind) is not None for kind in ("failure", "error", "skipped")) for t in tests),
        "Expected all 151 tests for the pinned backend")
    verify_source(source, revision)
    require(hashlib.sha256(executable.read_bytes()).hexdigest() == digest, "Executable changed during verification")
    manifest = {
        "deployment_mode": "packaged",
        "source_ref": revision,
        "backend_source_revision": revision,
        "build_revision": revision,
        "tilesim_cli_digest": digest,
        "schema_set_revision": candidate["schema_set_revision"],
        "ctest_passed": len(tests),
        "ctest_sha256": hashlib.sha256(report.read_bytes()).hexdigest(),
    }
    with (output / "verified-backend.json").open("x", encoding="utf8") as handle:
        json.dump(manifest, handle, indent=2)
        handle.write("\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--jobs", type=int, default=2)
    args = parser.parse_args()
    build(args.source.resolve(), args.output.resolve(), args.jobs)
