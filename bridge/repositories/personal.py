"""PostgreSQL storage for one installation. No legacy directory discovery."""
from __future__ import annotations

import hashlib
import os
import re
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

REVISION = 6
REMEMBER_SECONDS = 7 * 24 * 60 * 60
SHORT_SESSION_SECONDS = 8 * 60 * 60
# One rule for browser reads, live streams, admin checks, CLI delegation and cleanup.
SESSION_VALID = f"""(
    CASE WHEN s.remembered THEN s.issued_at > now() - interval '{REMEMBER_SECONDS} seconds'
         ELSE s.issued_at > now() - interval '{SHORT_SESSION_SECONDS} seconds'
              AND s.last_seen > now() - interval '30 minutes'
    END
)"""
audit_request = ContextVar("audit_request", default=None)
MARKER = ".tilesim-installation"


def fingerprint(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


class PersonalStore:
    def __init__(self, dsn: str):
        if not dsn.strip():
            raise ValueError("A dedicated PostgreSQL connection is required")
        self.dsn = dsn

    def connect(self):
        return psycopg.connect(self.dsn, connect_timeout=5, application_name="tilesim-personal")

    def initialize(self, root: Path, *, restore=None):
        # Explicit one-shot migration. Never adopt an existing state tree.
        if not root.is_absolute() or root.resolve() != root or root.exists() or root.is_symlink():
            raise ValueError("State root must be a new absolute directory")
        installation = uuid.uuid4()
        migration = Path(__file__).with_name("migrations") / "001_personal.sql"
        with self.connect() as db:
            if db.execute("SELECT 1 FROM pg_tables WHERE schemaname = current_schema() LIMIT 1").fetchone():
                raise ValueError("Supply a new empty database schema")
            db.execute(migration.read_text(encoding="utf-8"))
            db.execute("INSERT INTO tilesim_installation (installation,revision) VALUES (%s,%s)", (installation, REVISION))
            root.mkdir(mode=0o700)
            (root / "runs").mkdir(mode=0o700)
            if restore is not None:
                restore(db)
            fd = os.open(root / MARKER, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, "w", encoding="ascii") as handle:
                handle.write(str(installation))

    @staticmethod
    def installation_id(root: Path, static: Path):
        marker = root / MARKER
        if (not root.is_absolute() or root.resolve() != root or marker.is_symlink()
                or not static.is_absolute() or not marker.is_file()
                or not (root / "runs").is_dir() or (root / "runs").is_symlink()
                or root.resolve().is_relative_to(static.resolve())
                or static.resolve().is_relative_to(root.resolve())):
            raise ValueError("Separate initialized state and static directories are required")
        return uuid.UUID(marker.read_text(encoding="ascii"))

    def verify(self, root: Path, static: Path):
        installation = self.installation_id(root, static)
        with self.connect() as db:
            row = db.execute("SELECT installation, revision FROM tilesim_installation").fetchone()
            if row != (installation, REVISION):
                raise ValueError("State and database installation or revision mismatch")

    def upgrade_sessions(self, root: Path, static: Path):
        """Run as the installation owner while the personal service is offline."""
        installation = self.installation_id(root, static)
        with self.exclusive_instance(), self.connect() as db:
            row = db.execute("SELECT installation, revision FROM tilesim_installation FOR UPDATE").fetchone()
            if row == (installation, REVISION):
                return False
            if row != (installation, 5):
                raise ValueError("Expected the matching personal installation at revision 5")
            db.execute("ALTER TABLE tilesim_sessions ADD COLUMN remembered boolean NOT NULL DEFAULT false")
            role = db.execute("""
                SELECT 1 FROM pg_roles WHERE rolname='tilesim_http'
                  AND has_column_privilege(oid, 'tilesim_sessions', 'digest', 'INSERT')
            """).fetchone()
            if role:
                db.execute("GRANT INSERT (remembered) ON tilesim_sessions TO tilesim_http")
            db.execute("UPDATE tilesim_installation SET revision=%s", (REVISION,))
            return True

    @contextmanager
    def exclusive_instance(self):
        # A second worker must never recover work still owned by a live instance.
        with self.connect() as db:
            db.autocommit = True
            if not db.execute("SELECT pg_try_advisory_lock('tilesim_installation'::regclass::oid::bigint)").fetchone()[0]:
                raise RuntimeError("Personal Bridge already active")
            yield

    def recover(self, instance):
        with self.connect() as db:
            rows = db.execute("""
                UPDATE tilesim_runs SET metadata=metadata || jsonb_build_object(
                    'status','failed','failure_code','bridge_execution_interrupted',
                    'error','Bridge stopped before publishing the final result.', 'finished_at',now())
                 WHERE deleted_at IS NULL AND metadata->>'status' IN ('preparing','running')
                   AND metadata->>'bridge_instance_id' IS DISTINCT FROM %s
                RETURNING owner_id,run_id
            """, (instance,)).fetchall()
            for owner, run_id in rows:
                self.audit(db, owner, "run.interrupted", run_id)
            return len(rows)

    @staticmethod
    def audit(db, actor, action, target=None):
        db.execute("INSERT INTO tilesim_audit(actor,action,object_id,request_id) VALUES (%s,%s,%s,%s)",
                   (actor, action, target, audit_request.get()))

    @staticmethod
    def issue(db, user, token, previous, remembered):
        db.execute(f"DELETE FROM tilesim_sessions s WHERE s.digest=%s OR NOT {SESSION_VALID}",
                   (fingerprint(previous),))
        db.execute("INSERT INTO tilesim_sessions(digest,user_id,remembered) VALUES (%s,%s,%s)",
                   (fingerprint(token), user, remembered))

    def register(self, name, password_hash, token, previous, *, remembered=False):
        with self.connect() as db:
            user = db.execute(
                "INSERT INTO tilesim_users(username, username_key, password_hash) VALUES (%s,%s,%s) RETURNING user_id",
                (name, name.casefold(), password_hash),
            ).fetchone()[0]
            db.execute("INSERT INTO tilesim_workspaces(personal_owner) VALUES (%s)", (user,))
            self.issue(db, user, token, previous, remembered)
            self.audit(db, user, "register")

    def lookup_account(self, name):
        with self.connect() as db:
            row = db.execute("SELECT user_id,username FROM tilesim_users WHERE username_key=%s",
                             (name.casefold(),)).fetchone()
            if not row:
                raise ValueError("Unknown username")
            self.audit(db, None, "account.lookup", str(row[0]))
            return {"user_id": str(row[0]), "username": row[1]}

    def denied_auth(self, name, action):
        # The request has no verified actor. For a known username record only its UUID as target.
        with self.connect() as db:
            row = db.execute("SELECT user_id FROM tilesim_users WHERE username_key=%s", (name.casefold(),)).fetchone()
            if row:
                self.audit(db, None, action, str(row[0]))

    def credentials(self, name):
        with self.connect() as db:
            return db.execute("SELECT user_id,password_hash FROM tilesim_users WHERE username_key=%s AND enabled AND password_hash IS NOT NULL",
                              (name.casefold(),)).fetchone()

    def login(self, user, password_hash, token, previous, *, remembered=False):
        with self.connect() as db:
            if not db.execute("SELECT 1 FROM tilesim_users WHERE user_id=%s AND enabled AND password_hash=%s FOR UPDATE",
                              (user, password_hash)).fetchone():
                return False
            self.issue(db, user, token, previous, remembered)
            self.audit(db, user, "login")
            return True

    def session(self, token):
        if not token:
            return None
        with self.connect() as db:
            row = db.execute(f"""
                UPDATE tilesim_sessions s SET last_seen=now()
                  FROM tilesim_users u JOIN tilesim_workspaces w ON w.personal_owner=u.user_id
                 WHERE s.digest=%s AND s.user_id=u.user_id AND u.enabled
                   AND {SESSION_VALID}
             RETURNING u.user_id,u.username,w.workspace_id,
                       EXISTS(SELECT 1 FROM tilesim_run_admins a WHERE a.user_id=u.user_id)
            """, (fingerprint(token),)).fetchone()
            if row:
                return {"user_id": str(row[0]), "username": row[1], "workspace_id": str(row[2]),
                        "can_review_runs": row[3]}

    def logout(self, token):
        with self.connect() as db:
            row = db.execute("DELETE FROM tilesim_sessions WHERE digest=%s RETURNING user_id",
                             (fingerprint(token),)).fetchone()
            if row:
                self.audit(db, row[0], "logout")

    def approve_cli(self, user, session, origin, challenge, scope):
        with self.connect() as db:
            db.execute("DELETE FROM tilesim_cli_grants WHERE expires_at <= now()")
            row = db.execute(f"""
                INSERT INTO tilesim_cli_grants(session_digest,origin,challenge,scope)
                SELECT s.digest,%s,%s,%s FROM tilesim_sessions s JOIN tilesim_users u USING(user_id)
                 WHERE s.digest=%s AND u.user_id=%s AND u.enabled
                   AND {SESSION_VALID}
                ON CONFLICT (challenge) DO NOTHING RETURNING grant_id,expires_at
            """, (origin, challenge, scope, fingerprint(session), user)).fetchone()
            if row:
                self.audit(db, user, "cli.approve." + scope, str(row[0]))
                return {"grant_id": str(row[0]), "scope": scope, "expires_at": row[1].isoformat()}

    def cli_session(self, challenge, origin, grant_id=None, run_id=None):
        # The browser session is checked, never refreshed, by CLI and stream reads.
        with self.connect() as db:
            row = db.execute(f"""
                SELECT u.user_id,u.username,w.workspace_id,g.grant_id,g.scope,g.expires_at
                FROM tilesim_cli_grants g JOIN tilesim_sessions s ON s.digest=g.session_digest
                JOIN tilesim_users u USING(user_id)
                JOIN tilesim_workspaces w ON w.personal_owner=u.user_id
                WHERE g.challenge=%s AND g.origin=%s AND u.enabled AND g.expires_at>now()
                  AND (%s::uuid IS NULL OR g.grant_id=%s)
                  AND {SESSION_VALID}
                  AND (%s::text IS NULL OR EXISTS (
                      SELECT 1 FROM tilesim_runs r WHERE r.owner_id=u.user_id AND r.workspace_id=w.workspace_id
                        AND r.run_id=%s AND r.deleted_at IS NULL))
            """, (challenge, origin, grant_id, grant_id, run_id, run_id)).fetchone()
            if row:
                return {"user_id": str(row[0]), "username": row[1], "workspace_id": str(row[2]),
                        "grant_id": str(row[3]), "scope": row[4], "expires_at": row[5].isoformat()}

    def revoke_cli(self, user, grant_id=None):
        with self.connect() as db:
            count = db.execute("""
                DELETE FROM tilesim_cli_grants g USING tilesim_sessions s
                WHERE g.session_digest=s.digest AND s.user_id=%s
                  AND (%s::uuid IS NULL OR g.grant_id=%s)
            """, (user, grant_id, grant_id)).rowcount
            self.audit(db, user, "cli.logout" if grant_id else "cli.revoke_all", grant_id)
            return {"revoked": count}

    @staticmethod
    def _revoke_account_access(db, user):
        db.execute("DELETE FROM tilesim_sessions WHERE user_id=%s", (user,))
        db.execute("DELETE FROM tilesim_password_resets WHERE user_id=%s", (user,))
        if db.execute("DELETE FROM tilesim_run_admins WHERE user_id=%s", (user,)).rowcount:
            PersonalStore.audit(db, None, "admin.revoke", str(user))

    def set_enabled(self, user_id, enabled):
        user = uuid.UUID(user_id)
        with self.connect() as db:
            row = db.execute("SELECT enabled FROM tilesim_users WHERE user_id=%s FOR UPDATE", (user,)).fetchone()
            if not row:
                raise ValueError("Unknown account UUID")
            if row[0] == enabled:
                return False
            self._revoke_account_access(db, user)
            db.execute("UPDATE tilesim_users SET enabled=%s WHERE user_id=%s", (enabled, user))
            self.audit(db, None, "account.enable" if enabled else "account.disable", str(user))
            return True

    def approve_password_reset(self, user_id, request):
        """Local operator only. Lock the same user row as login and role changes."""
        user = uuid.UUID(user_id)
        if not re.fullmatch(r"reset-[0-9a-f]{64}", request):
            raise ValueError("Expected the reset request ID from the user's login page")
        with self.connect() as db:
            if not db.execute("SELECT 1 FROM tilesim_users WHERE user_id=%s AND enabled FOR UPDATE",
                              (user,)).fetchone():
                raise ValueError("Select an existing enabled account")
            self._revoke_account_access(db, user)
            db.execute("UPDATE tilesim_users SET password_hash=NULL WHERE user_id=%s", (user,))
            if not db.execute("""
                INSERT INTO tilesim_password_resets(user_id,challenge) VALUES (%s,%s)
                ON CONFLICT (challenge) DO NOTHING
            """, (user, bytes.fromhex(request[6:]))).rowcount:
                raise ValueError("Request already assigned. Generate a fresh request ID.")
            self.audit(db, None, "account.reset.approve", str(user))

    def reset_candidate(self, name, challenge):
        # Avoid applying Argon2 to unapproved requests. Recheck after hashing under the user lock.
        with self.connect() as db:
            row = db.execute("""
                SELECT user_id FROM tilesim_users JOIN tilesim_password_resets USING(user_id)
                WHERE username_key=%s AND enabled AND password_hash IS NULL
                  AND challenge=%s AND expires_at>clock_timestamp()
            """, (name.casefold(), challenge)).fetchone()
            return row[0] if row else None

    def complete_reset(self, user, challenge, password_hash, token, previous, *, remembered=False):
        with self.connect() as db:
            if not db.execute("""
                SELECT 1 FROM tilesim_users WHERE user_id=%s AND enabled AND password_hash IS NULL FOR UPDATE
            """, (user,)).fetchone():
                return False
            if not db.execute("""
                DELETE FROM tilesim_password_resets WHERE user_id=%s AND challenge=%s AND expires_at>clock_timestamp()
            """, (user, challenge)).rowcount:
                return False
            db.execute("UPDATE tilesim_users SET password_hash=%s WHERE user_id=%s", (password_hash, user))
            self.issue(db, user, token, previous, remembered)
            self.audit(db, user, "account.reset.complete")
            return True

    def account_audit(self, user_id, before=None):
        """Operator's bounded security timeline. Never expose an HTTP listing or request bodies."""
        user = uuid.UUID(user_id)
        if before is not None and not 0 < before < 2**63:
            raise ValueError("Expected a positive event ID")
        with self.connect() as db:
            account = db.execute("""
                SELECT username,enabled,requires_reset,
                       EXISTS(SELECT 1 FROM tilesim_run_admins WHERE user_id=%s)
                FROM tilesim_users WHERE user_id=%s
            """, (user, user)).fetchone()
            if not account:
                raise ValueError("Unknown account UUID")
            rows = db.execute("""
                SELECT event_id,recorded_at,action,db_actor,request_id
                FROM tilesim_audit
                WHERE (actor=%s OR (actor IS NULL AND object_id=%s))
                  AND (action LIKE 'account.%%' OR action LIKE 'admin.%%' OR action LIKE 'cli.%%'
                       OR action IN ('login','logout','register'))
                  AND (%s::bigint IS NULL OR event_id<%s)
                ORDER BY event_id DESC LIMIT 51
            """, (user, str(user), before, before)).fetchall()
            self.audit(db, None, "account.audit.read", str(user))
            return {"user_id": str(user), "username": account[0], "enabled": account[1],
                    "requires_reset": account[2], "run_admin": account[3],
                    "events": [{"event_id": event, "time": when.isoformat(), "action": action,
                                "db_actor": actor, "request_id": str(request) if request else None}
                               for event, when, action, actor, request in rows[:50]],
                    "next_before": rows[49][0] if len(rows) > 50 else None}

    def set_run_admin(self, user_id, *, grant):
        """Operator-only command. Never called by HTTP routes or registration."""
        user = uuid.UUID(user_id)
        with self.connect() as db:
            row = db.execute("SELECT enabled AND NOT requires_reset FROM tilesim_users WHERE user_id=%s FOR UPDATE",
                             (user,)).fetchone()
            if not row or (grant and not row[0]):
                raise ValueError("Select an existing eligible account by its UUID")
            if grant:
                result = db.execute("INSERT INTO tilesim_run_admins(user_id) VALUES (%s) ON CONFLICT DO NOTHING",
                                    (user,))
            else:
                result = db.execute("DELETE FROM tilesim_run_admins WHERE user_id=%s", (user,))
            if not result.rowcount:
                return False
            db.execute("DELETE FROM tilesim_sessions WHERE user_id=%s", (user,))
            self.audit(db, None, "admin.grant" if grant else "admin.revoke", str(user))
            return True

    def review_runs(self, token, user, before, owner_key):
        """Return only the admin projection. Normal run and artifact APIs stay owner-only."""
        with self.connect() as db:
            allowed = db.execute(f"""
                SELECT 1 FROM tilesim_run_admins a JOIN tilesim_sessions s USING(user_id)
                JOIN tilesim_users u USING(user_id)
                WHERE a.user_id=%s AND s.digest=%s AND u.enabled
                  AND {SESSION_VALID}
                FOR SHARE OF s
            """, (user, fingerprint(token))).fetchone()
            if not allowed:
                self.audit(db, user, "admin.runs.denied")
                return None
            # Keep deleted anchors usable for pagination, without returning the deleted row.
            rows = db.execute("""
                SELECT r.run_id,u.username,r.created_at,r.metadata->>'status',r.metadata->>'run_name',
                       r.metadata->>'scenario_id',r.metadata->>'finished_at'
                FROM tilesim_runs r JOIN tilesim_users u ON u.user_id=r.owner_id
                WHERE r.deleted_at IS NULL AND (%s='' OR u.username_key=%s)
                  AND (%s='' OR (r.created_at,r.run_id) <
                      (SELECT created_at,run_id FROM tilesim_runs WHERE run_id=%s))
                ORDER BY r.created_at DESC,r.run_id DESC LIMIT 21
            """, (owner_key, owner_key, before, before)).fetchall()
            self.audit(db, user, "admin.runs.read", before or None)
            return {
                "runs": [{"run_id": key, "owner": name, "created_at": created.isoformat(),
                          "status": status, "run_name": title, "scenario_id": scenario, "finished_at": finished}
                         for key, name, created, status, title, scenario, finished in rows[:20]],
                "next_before": rows[19][0] if len(rows) > 20 else None,
            }

    def reserve(self, metadata):
        with self.connect() as db:
            db.execute(
                "INSERT INTO tilesim_runs(run_id,workspace_id,owner_id,request_key,metadata) VALUES (%s,%s,%s,%s,%s)",
                (metadata["run_id"], metadata["workspace_id"], metadata["principal"],
                 metadata["idempotency_key"], Jsonb(metadata)),
            )
            self.audit(db, metadata["principal"], "run.preparing", metadata["run_id"])

    def save(self, metadata, artifacts=None):
        run_id = metadata["run_id"]
        with self.connect() as db:
            previous = db.execute("""
                SELECT metadata->>'status' FROM tilesim_runs WHERE run_id=%s AND deleted_at IS NULL
                    AND owner_id=%s AND workspace_id=%s AND request_key=%s FOR UPDATE
            """, (run_id, metadata["principal"], metadata["workspace_id"], metadata["idempotency_key"])).fetchone()
            active = ("preparing", "running")
            if not previous or previous[0] not in (*active, metadata["status"]):
                raise OSError("Run is closed or ownership changed")
            if previous[0] in active and metadata["status"] not in active:
                if artifacts is None:
                    raise OSError("Missing terminal artifact index")
                for entry in artifacts:
                    db.execute("""
                        INSERT INTO tilesim_artifacts(run_id,artifact_id,storage_key,schema_identity,byte_count,sha256)
                        VALUES (%s,%s,%s,%s,%s,%s)
                    """, (run_id, entry["artifact_id"], run_id + "/" + entry["file_name"],
                          entry["schema_identity"], entry["bytes"], entry["sha256"]))
            db.execute("UPDATE tilesim_runs SET metadata=%s WHERE run_id=%s", (Jsonb(metadata), run_id))
            self.audit(db, metadata["principal"], "run." + metadata["status"], run_id)

    def index(self, run_id):
        with self.connect() as db:
            rows = db.execute("""
                SELECT artifact_id,storage_key,schema_identity,byte_count,sha256 FROM tilesim_artifacts
                JOIN tilesim_runs USING(run_id) WHERE run_id=%s AND deleted_at IS NULL
            """, (run_id,))
            return {key: (name, schema, size, digest) for key, name, schema, size, digest in rows}

    def stream_allowed(self, token, run_id):
        with self.connect() as db:
            return bool(db.execute(f"""
                SELECT 1 FROM tilesim_sessions s JOIN tilesim_users u USING(user_id)
                JOIN tilesim_runs r ON r.owner_id=u.user_id
                WHERE s.digest=%s AND u.enabled AND r.run_id=%s AND r.deleted_at IS NULL
                  AND {SESSION_VALID}
            """, (fingerprint(token), run_id)).fetchone())

    def load(self, run_id):
        with self.connect() as db:
            row = db.execute("SELECT metadata FROM tilesim_runs WHERE run_id=%s AND deleted_at IS NULL",
                             (run_id,)).fetchone()
            return row[0] if row else {}

    def owns(self, identity, run_id):
        with self.connect() as db:
            return bool(db.execute("""
                SELECT 1 FROM tilesim_runs WHERE run_id=%s AND owner_id=%s
                AND workspace_id=%s AND deleted_at IS NULL
            """, (run_id, identity["user_id"], identity["workspace_id"])).fetchone())

    def history(self, identity):
        with self.connect() as db:
            return [row[0] for row in db.execute("""
                SELECT metadata FROM tilesim_runs WHERE owner_id=%s AND workspace_id=%s AND deleted_at IS NULL
                ORDER BY created_at DESC,run_id DESC LIMIT 20
            """, (identity["user_id"], identity["workspace_id"]))]

    def reservation(self, identity, key):
        with self.connect() as db:
            return db.execute("""
                SELECT run_id,deleted_at FROM tilesim_runs WHERE owner_id=%s AND workspace_id=%s AND request_key=%s
            """, (identity["user_id"], identity["workspace_id"], key)).fetchone()

    def delete(self, identity, run_id):
        with self.connect() as db:
            result = db.execute("""
                UPDATE tilesim_runs SET deleted_at=now() WHERE run_id=%s AND owner_id=%s AND workspace_id=%s
                AND deleted_at IS NULL AND metadata->>'status' IN ('failed','completed','cancelled','incomplete')
            """, (run_id, identity["user_id"], identity["workspace_id"]))
            if result.rowcount:
                self.audit(db, identity["user_id"], "run.delete", run_id)
            return bool(result.rowcount)
