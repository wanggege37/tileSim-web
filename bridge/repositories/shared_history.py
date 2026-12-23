"""Read-only shared run projection and the separate, ownerless direct-run ledger."""
import hashlib
from psycopg.types.json import Jsonb

PAGE_SIZE = 25

# Both history lists use the same indexed-input check. The config endpoint verifies the files.
COPY_AVAILABLE_SQL = """CASE WHEN metadata->>'input_mode' IN ('controls','json','skill')
    AND metadata->>'scenario_id' IN ('s1_des_example','pd_disaggregation_example')
    AND coalesce(metadata->>'design_space_mode','built_in_synthetic')='built_in_synthetic'
    AND NOT (metadata ? 'execution_input_summary')
    AND (SELECT count(*) FROM tilesim_artifacts a WHERE a.run_id=r.run_id
         AND artifact_id IN ('input-topology','input-runtime-trace'))=2
    THEN true ELSE false END"""


def start(store, run, config):
    with store.connect() as db:
        db.execute("""
            INSERT INTO tilesim_direct_history (run_id,status,scenario_id,run_name,fidelity_policy,config)
            VALUES (%s,'running',%s,%s,%s,%s)
        """, (run["run_id"], run["scenario_id"], run.get("run_name") or "", run["fidelity_policy"],
              Jsonb(config) if config else None))


def finish(store, run):
    status = run["status"] if run["status"] in ("completed", "failed") else "incomplete"
    with store.connect() as db:
        db.execute("UPDATE tilesim_direct_history SET status=%s,finished_at=now() WHERE run_id=%s",
                   (status, run["run_id"]))


def page(store, viewer, query, source, status, page_number):
    # A later import of an anonymous result must not count as a second execution.
    with store.connect() as db:
        rows = db.execute(f"""
            WITH items AS (
              SELECT run_id,created_at,metadata->>'status' AS status,metadata->>'scenario_id' AS scenario,
                     coalesce(metadata->>'run_name','') AS title,owner_id,metadata->>'fidelity_policy' AS fidelity,
                     CASE metadata->>'input_mode' WHEN 'skill' THEN 'skill' WHEN 'skill_import' THEN 'import'
                         ELSE 'web' END AS source,
                     {COPY_AVAILABLE_SQL} AS available
              FROM tilesim_runs r WHERE deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM tilesim_direct_history d WHERE d.run_id=r.run_id)
              UNION ALL
              SELECT run_id,created_at,status,scenario_id,run_name,NULL::uuid,fidelity_policy,'direct',config IS NOT NULL
              FROM tilesim_direct_history
            )
            SELECT *,count(*) OVER() FROM items
            WHERE (%s='' OR source=%s) AND (%s='' OR status=%s)
              AND strpos(lower(concat_ws(' ',title,scenario,run_id)),lower(%s))>0
            ORDER BY created_at DESC,run_id DESC LIMIT %s OFFSET %s
        """, (source, source, status, status, query, PAGE_SIZE, (page_number-1)*PAGE_SIZE)).fetchall()
    runs = []
    for key, created, state, scene, title, owner, fidelity, kind, available, _ in rows:
        alias = hashlib.sha256(owner.bytes).hexdigest()[:8] if owner else ""
        runs.append(dict(run_id=key, created_at=created.isoformat(), status=state, scenario_id=scene,
                         run_name=title, source=kind, fidelity_policy=fidelity, can_copy=available,
                         mine=str(owner) == viewer, member=alias))
    return dict(runs=runs, total=rows[0][-1] if rows else 0, page=page_number, page_size=PAGE_SIZE)


def lookup(store, key):
    with store.connect() as db:
        row = db.execute("SELECT scenario_id,fidelity_policy,config FROM tilesim_direct_history WHERE run_id=%s",
                         (key,)).fetchone()
        if row:
            return dict(scenario_id=row[0], fidelity_policy=row[1], input_mode="direct"), row[2]
        row = db.execute("""SELECT metadata FROM tilesim_runs WHERE run_id=%s AND deleted_at IS NULL""",
                         (key,)).fetchone()
        return (row[0] if row else None), None
