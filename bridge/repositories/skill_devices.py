"""Account-bound install tickets and submission-only device keys."""
import secrets
from repositories.personal import fingerprint


def issue(store, identity, origin):
    ticket = secrets.token_hex(32)
    user = identity["user_id"]
    with store.connect() as db:
        db.execute("DELETE FROM tilesim_skill_devices WHERE ticket IS NOT NULL AND issued_at < now()-interval '30 minutes'")
        device = db.execute("""
            INSERT INTO tilesim_skill_devices (user_id, origin, ticket)
            SELECT user_id,%s,%s FROM tilesim_users WHERE user_id=%s AND enabled RETURNING device_id
        """, (origin, fingerprint(ticket), user)).fetchone()
        if device:
            store.audit(db, user, "skill.issue", str(device[0]))
            return {"ticket": ticket, "device_id": str(device[0])}


def bind(store, origin, device, ticket, public_key, agent):
    with store.connect() as db:
        row = db.execute("""
            UPDATE tilesim_skill_devices d SET ticket=NULL,public_key=%s,agent=%s,activated_at=now()
            FROM tilesim_users u WHERE d.user_id=u.user_id AND u.enabled AND d.device_id=%s
              AND d.origin=%s AND d.ticket=%s AND d.issued_at > now()-interval '30 minutes'
            RETURNING d.user_id
        """, (public_key, agent, device, origin, fingerprint(ticket))).fetchone()
        if row:
            store.audit(db, row[0], "skill.bind", device)
            return True
    return False


def devices(store, user, origin):
    with store.connect() as db:
        rows = db.execute("""
            SELECT device_id,agent,coalesce(activated_at,issued_at) FROM tilesim_skill_devices
            WHERE user_id=%s AND origin=%s AND (public_key IS NOT NULL OR issued_at>now()-interval '30 minutes')
            ORDER BY issued_at DESC
        """, (user, origin))
        return [{"device_id": str(device), "agent": agent, "created_at": at.isoformat()}
                for device, agent, at in rows]


def revoke(store, user, device):
    with store.connect() as db:
        if db.execute("DELETE FROM tilesim_skill_devices WHERE user_id=%s AND device_id=%s", (user, device)).rowcount:
            store.audit(db, user, "skill.revoke", device)
            return True
    return False


def authenticate(store, origin, device, nonce, verify):
    with store.connect() as db:
        row = db.execute("""
            SELECT d.public_key,u.user_id,w.workspace_id FROM tilesim_skill_devices d
            JOIN tilesim_users u ON u.user_id=d.user_id JOIN tilesim_workspaces w ON w.personal_owner=u.user_id
            WHERE d.device_id=%s AND d.origin=%s AND d.public_key IS NOT NULL AND u.enabled
        """, (device, origin)).fetchone()
        if not row or not verify(row[0]):
            return None
        db.execute("DELETE FROM tilesim_skill_requests WHERE at_time < now()-interval '15 minutes'")
        if not db.execute("""
            INSERT INTO tilesim_skill_requests(device_id,nonce)
            SELECT device_id,%s FROM tilesim_skill_devices WHERE device_id=%s ON CONFLICT DO NOTHING
        """, (nonce, device)).rowcount:
            return None
        return {"user_id": str(row[1]), "workspace_id": str(row[2]), "device_id": device}


def publish(store, identity, metadata, artifacts):
    """Publish the complete run and its verified artifact index together."""
    from psycopg.types.json import Jsonb
    with store.connect() as db:
        if not db.execute("""
            SELECT 1 FROM tilesim_skill_devices WHERE device_id=%s AND user_id=%s
        """, (identity["device_id"], identity["user_id"])).fetchone():
            raise ValueError("Device revoked")
        run_id = metadata["run_id"]
        db.execute("""INSERT INTO tilesim_runs(run_id,workspace_id,owner_id,request_key,metadata)
                      VALUES (%s,%s,%s,%s,%s)""",
                   (run_id, identity["workspace_id"], identity["user_id"], metadata["idempotency_key"], Jsonb(metadata)))
        for entry in artifacts:
            db.execute("""
                INSERT INTO tilesim_artifacts(run_id,artifact_id,storage_key,schema_identity,byte_count,sha256)
                VALUES (%s,%s,%s,%s,%s,%s)
            """, (run_id, entry["artifact_id"], run_id + "/" + entry["file_name"],
                  entry["schema_identity"], entry["bytes"], entry["sha256"]))
        store.audit(db, identity["user_id"], "skill." + metadata["input_mode"], run_id)
