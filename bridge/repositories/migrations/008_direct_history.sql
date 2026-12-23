-- Anonymous jobs have no owner, account permissions, persistent reports or device.
CREATE TABLE IF NOT EXISTS tilesim_direct_history (
    run_id text PRIMARY KEY CHECK (run_id ~ '^run-direct-[0-9a-f]{32}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status text NOT NULL CHECK (status IN ('running','completed','failed','incomplete')),
    scenario_id text NOT NULL,
    run_name text NOT NULL,
    fidelity_policy text NOT NULL,
    config jsonb
);
CREATE INDEX IF NOT EXISTS tilesim_direct_time ON tilesim_direct_history (created_at DESC, run_id DESC);
