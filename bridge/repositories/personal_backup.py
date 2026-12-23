"""Offline COPY rehearsal for the current personal schema and indexed JSON only."""
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from repositories.personal import MARKER

# Fixed order follows FK dependencies. Sessions, password reset approvals, CLI grants and administrative grants are never exported.
LEGACY_TABLES = ("tilesim_users", "tilesim_workspaces", "tilesim_runs", "tilesim_artifacts", "tilesim_audit")
# The v6 change affects only ephemeral sessions. Existing v5 backups have the same table layout.
TABLES = LEGACY_TABLES + ("tilesim_direct_history",)
FORMAT = "tilesim.personal.offline.v8"


def separate_paths(*paths):
    for path in paths:
        if not path.is_absolute() or path.resolve() != path or path.is_symlink():
            raise ValueError("Use absolute, canonical paths only")
        if sum(path.is_relative_to(other) for other in paths) != 1:
            raise ValueError("Database archive, artifact archive, state and static paths must be separate")


def copy_objects(db, source: Path, dest: Path):
    for (run_id,) in db.execute("SELECT run_id FROM tilesim_runs WHERE deleted_at IS NULL"):
        if not re.fullmatch(r"run-[a-zA-Z0-9_-]+", run_id):
            raise ValueError("Unexpected run identifier")
        (dest / run_id).mkdir(mode=0o700)
    count = 0
    for run_id, key, size, digest in db.execute("""
        SELECT run_id,storage_key,byte_count,sha256 FROM tilesim_artifacts
        JOIN tilesim_runs USING(run_id) WHERE deleted_at IS NULL ORDER BY storage_key
    """):
        if not re.fullmatch(re.escape(run_id) + r"/[a-zA-Z0-9_.-]+\.json", key):
            raise ValueError("Unexpected artifact key")
        path = source / key
        if path.resolve() != path or not path.is_file():
            raise ValueError("Missing or redirected object")
        sha = hashlib.sha256()
        with path.open("rb") as reader, (dest / key).open("xb") as writer:
            while chunk := reader.read(1024 * 1024):
                sha.update(chunk)
                writer.write(chunk)
            writer.flush()
            os.fsync(writer.fileno())
            if writer.tell() != size or sha.hexdigest() != digest:
                raise ValueError("Artifact differs from the PostgreSQL index")
        count += 1
    return count


def offline_backup(store, root, static, archive, objects):
    separate_paths(root, static, archive, objects)
    store.verify(root, static)
    if archive.exists() or objects.exists():
        raise ValueError("Choose two new backup destinations")
    with store.exclusive_instance(), store.connect() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        if db.execute("""SELECT 1 FROM tilesim_runs
            WHERE metadata->>'status' IN ('preparing','running') UNION ALL SELECT 1 FROM tilesim_direct_history WHERE status='running' LIMIT 1""").fetchone():
            raise ValueError("Drain running work before an offline rehearsal")
        archive.mkdir(mode=0o700)
        objects.mkdir(mode=0o700)
        hashes = {}
        for table in TABLES:
            sha = hashlib.sha256()
            with (archive / (table + ".copy")).open("xb") as out, db.cursor() as cursor:
                with cursor.copy(f"COPY {table} TO STDOUT WITH (ENCODING 'UTF8')") as stream:
                    for data in stream:
                        sha.update(data)
                        out.write(data)
                out.flush()
                os.fsync(out.fileno())
            hashes[table] = sha.hexdigest()
        count = copy_objects(db, root / "runs", objects)
        manifest = json.dumps({
            "format": FORMAT, "installation": (root / MARKER).read_text(encoding="ascii"),
            "created_at": datetime.now(timezone.utc).isoformat(), "tables": hashes, "object_count": count,
        }, sort_keys=True).encode()
        # Publish last. Save its fingerprint independently from the two archives.
        with (archive / "manifest.json").open("xb") as handle:
            handle.write(manifest)
            handle.flush()
            os.fsync(handle.fileno())
        return hashlib.sha256(manifest).hexdigest()


def restore_rehearsal(store, root, static, archive, objects, expected_digest):
    separate_paths(root, static, archive, objects)
    manifest = (archive / "manifest.json").read_bytes()
    if hashlib.sha256(manifest).hexdigest() != expected_digest:
        raise ValueError("Backup manifest fingerprint mismatch")
    info = json.loads(manifest)
    tables = {FORMAT: TABLES, "tilesim.personal.offline.v5": LEGACY_TABLES}.get(info["format"])
    if not tables or set(info["tables"]) != set(tables) or not objects.is_dir():
        raise ValueError("Incomplete or incompatible personal backup")

    def restore(db):
        for table in tables:
            sha = hashlib.sha256()
            with (archive / (table + ".copy")).open("rb") as src, db.cursor() as cursor:
                with cursor.copy(f"COPY {table} FROM STDIN WITH (ENCODING 'UTF8')") as stream:
                    while data := src.read(1024 * 1024):
                        sha.update(data)
                        stream.write(data)
                    if sha.hexdigest() != info["tables"][table]:
                        raise ValueError("Backup table fingerprint mismatch")
        if copy_objects(db, objects, root / "runs") != info["object_count"]:
            raise ValueError("Artifact count mismatch")
        db.execute("""SELECT setval(pg_get_serial_sequence('tilesim_audit','event_id'),
            coalesce(max(event_id),0)+1, false) FROM tilesim_audit""")
        store.audit(db, None, "restore.rehearsal", info["installation"])

    # A failed restore rolls back DDL and never publishes the installation marker.
    store.initialize(root, restore=restore)
    store.verify(root, static)
