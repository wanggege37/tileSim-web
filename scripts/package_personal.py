"""Assemble a fresh personal Web + Bridge candidate. Never copies a live state tree."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
from contracts.schema_set import compute_schema_set_revision


def package(dist, output, backend_revision):
    if not re.fullmatch("[0-9a-f]{40}", backend_revision):
        raise ValueError("Specify the full tested backend Git revision")
    if 'name="tilesim-entry" content="personal"' not in (dist / "index.html").read_text(encoding="utf8"):
        raise ValueError("Build Vite in personal mode")
    revision = compute_schema_set_revision(ROOT / "bridge/contracts")
    with zipfile.ZipFile(dist / "downloads/tilesim-toolkit.zip") as kit:
        catalog = json.loads(kit.read("tilesim-cli/tools/tilesim-cli/commands.generated.json"))
        if catalog["schemaRevision"] != revision or "auth.login" not in catalog["commands"]:
            raise ValueError("Use a matching personal toolkit")
    with tempfile.TemporaryDirectory() as folder:
        staging = Path(folder)

        def add(source, relative):
            if source.is_symlink() or source.resolve() != source or not source.is_file():
                raise ValueError("Expected a regular release input: " + relative)
            target = staging / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())

        for name in ["index.html", "downloads/tilesim-toolkit.zip"]:
            add(dist / name, "dist/" + name)
        for path in (dist / "assets").iterdir():
            if path.suffix in (".css", ".js", ".woff2", ".png", ".svg", ".webp"):
                add(path, "dist/assets/" + path.name)
        for name in ["multiuser.py", "server.py", "requirements-multiuser.txt"]:
            add(ROOT / "bridge" / name, "bridge/" + name)
        for directory in ["api", "agent_harness", "contracts", "infra", "providers", "repositories", "services"]:
            for path in (ROOT / "bridge" / directory).rglob("*"):
                if path.suffix == ".py" or (directory == "contracts" and path.suffix == ".json") or (
                        directory == "repositories" and path.suffix == ".sql"):
                    add(path, path.relative_to(ROOT).as_posix())
        for name in ["bridge.env.example", "tilesim-personal.service", "nginx.conf.in", "check_release.py", "build_backend.py"]:
            add(ROOT / "deploy/personal" / name, "ops/" + name)
        info = {
            "kind": "tilesim.personal.candidate.v1", "db_revision": 6,
            "web_base_revision": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
            "web_source": "working_tree", "backend_revision": backend_revision, "schema_set_revision": revision,
        }
        (staging / "candidate.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf8")
        files = sorted(p for p in staging.rglob("*") if p.is_file())
        sums = "".join(hashlib.sha256(p.read_bytes()).hexdigest() + "  " +
                       p.relative_to(staging).as_posix() + "\n" for p in files)
        (staging / "SHA256SUMS").write_bytes(sums.encode())
        subprocess.run([sys.executable, "-B", str(staging / "ops/check_release.py"), "--files-only"], check=True)
        output.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(output, "x:gz") as tar:
            for path in files + [staging / "SHA256SUMS"]:
                entry = tar.gettarinfo(str(path), path.relative_to(staging).as_posix())
                entry.uid = entry.gid = entry.mtime = 0
                entry.uname = entry.gname = ""
                entry.mode = 0o644
                with path.open("rb") as stream:
                    tar.addfile(entry, stream)
    print(hashlib.sha256(output.read_bytes()).hexdigest(), output.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--backend-revision", required=True)
    args = parser.parse_args()
    package(args.dist.resolve(), args.output.resolve(), args.backend_revision)
