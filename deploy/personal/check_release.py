"""Offline candidate and runtime checks for the separate personal systemd service."""
import hashlib
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def check_files():
    require(not any(p.is_symlink() for p in ROOT.rglob("*")), "Release must not contain symlinks")
    expected = set()
    for entry in (ROOT / "SHA256SUMS").read_text(encoding="utf8").splitlines():
        digest, relative = entry.split("  ", 1)
        path = ROOT / relative
        require(path.resolve() == path and path.is_relative_to(ROOT) and path.is_file(), "Missing or redirected file")
        require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, "Checksum mismatch: " + relative)
        expected.add(relative)
    actual = {p.relative_to(ROOT).as_posix() for p in ROOT.rglob("*") if p.is_file()}
    require(actual == expected | {"SHA256SUMS"}, "Unexpected or missing release files")
    require('name="tilesim-entry" content="personal"' in (ROOT / "dist/index.html").read_text(encoding="utf8"),
            "Expected personal Web build")
    candidate = json.loads((ROOT / "candidate.json").read_text(encoding="utf8"))
    require(candidate["kind"] == "tilesim.personal.candidate.v1", "Unexpected package type")
    return candidate


def check_runtime(candidate):
    sys.path.insert(0, str(ROOT / "bridge"))
    from api.personal import validate_origin
    from multiuser import configuration
    from repositories.personal import REVISION
    from contracts.schema_set import compute_schema_set_revision

    state, static, store = configuration()
    store.verify(state, static)
    require(REVISION == candidate["db_revision"], "Database revision mismatch")
    require(static.resolve() == ROOT / "dist" and not state.is_relative_to(ROOT), "Use the bundled UI and a separate state volume")
    origin = os.environ["TILESIM_PUBLIC_ORIGIN"]
    validate_origin(origin)
    require(not urlsplit(origin).hostname.endswith(".invalid"), "Configure the approved HTTPS origin")
    require(not any(os.environ.get(k) for k in ("TILESIM_CONTRACT_ROOT", "TILESIM_PACKAGE_ROOT", "TILESIM_BUILD_REVISION",
            "TILESIM_BUILD_STATE_DIGEST", "TILESIM_TRACE_PACKAGE_ROOT")), "Remove legacy environment overrides")
    for name in ("TILESIM_ROOT", "TILESIM_CLI", "TILESIM_DEPLOYMENT_MANIFEST"):
        require(Path(os.environ[name]).is_absolute(), "Use an absolute path for " + name)
    cli = Path(os.environ["TILESIM_CLI"])
    require(cli.is_file() and os.access(cli, os.X_OK), "Executable backend required")
    require((Path(os.environ["TILESIM_ROOT"]) / "docs/examples/s1_runtime_trace.json").is_file(), "Missing backend inputs")
    release = json.loads(Path(os.environ["TILESIM_DEPLOYMENT_MANIFEST"]).read_text(encoding="utf8"))
    require(release.get("deployment_mode") == "packaged" and release.get("ctest_passed") == 151 and
            release.get("backend_source_revision") == release.get("build_revision") == candidate["backend_revision"],
            "Unexpected backend source or build")
    require(release.get("tilesim_cli_digest") == hashlib.sha256(cli.read_bytes()).hexdigest(), "Backend digest mismatch")
    require(release.get("schema_set_revision") == candidate["schema_set_revision"] ==
            compute_schema_set_revision(ROOT / "bridge/contracts"), "Schema mismatch")
    with store.connect() as db:
        row = db.execute("""
            SELECT pg_has_role(current_user,'tilesim_http','USAGE'),
                   has_table_privilege('tilesim_run_admins','DELETE'),
                   has_any_column_privilege('tilesim_password_resets','INSERT'),
                   has_column_privilege('tilesim_users','enabled','UPDATE'),
                   has_any_column_privilege('tilesim_audit','SELECT'),
                   has_schema_privilege(current_schema(),'CREATE'),
                   pg_has_role(current_user,'tilesim_account_ops','MEMBER'),
                   pg_has_role(current_user,'tilesim_backup_reader','MEMBER')
        """).fetchone()
        require(row == (True, False, False, False, False, False, False, False), "Use a dedicated non-owner HTTP database login")


if __name__ == "__main__":
    require(sys.argv[1:] in ([], ["--files-only"]), "Usage: check_release.py [--files-only]")
    metadata = check_files()
    if not sys.argv[1:]:
        check_runtime(metadata)
    print("TileSim candidate files verified." if sys.argv[1:] else "TileSim runtime prerequisites verified.")
