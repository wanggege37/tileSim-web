CREATE TABLE tilesim_installation (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    installation uuid NOT NULL,
    revision integer NOT NULL
);

CREATE TABLE tilesim_users (
    user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL,
    username_key text NOT NULL UNIQUE,
    password_hash text, -- NULL while awaiting an operator-approved password reset
    requires_reset boolean GENERATED ALWAYS AS (password_hash IS NULL) STORED,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tilesim_workspaces (
    workspace_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    personal_owner uuid NOT NULL UNIQUE REFERENCES tilesim_users,
    UNIQUE (workspace_id, personal_owner)
);

-- Managed by the operator role. The HTTP service needs SELECT only on this table.
CREATE TABLE tilesim_run_admins (
    user_id uuid PRIMARY KEY REFERENCES tilesim_users,
    granted_at timestamptz NOT NULL DEFAULT now()
);

-- Only the operator may issue approvals. Never include them in an offline archive.
CREATE TABLE tilesim_password_resets (
    user_id uuid PRIMARY KEY REFERENCES tilesim_users,
    challenge bytea NOT NULL UNIQUE CHECK (octet_length(challenge) = 32),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '15 minutes'
);

CREATE TABLE tilesim_sessions (
    digest bytea PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES tilesim_users,
    issued_at timestamptz NOT NULL DEFAULT now(),
    last_seen timestamptz NOT NULL DEFAULT now(),
    remembered boolean NOT NULL DEFAULT false
);

-- Ephemeral. Never copied to an offline backup. The secret stays in the client process.
CREATE TABLE tilesim_cli_grants (
    grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    challenge text NOT NULL UNIQUE CHECK (challenge ~ '^[a-f0-9]{64}$'),
    session_digest bytea NOT NULL REFERENCES tilesim_sessions(digest) ON DELETE CASCADE,
    origin text NOT NULL,
    scope text NOT NULL CHECK (scope IN ('read','manage')),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE INDEX tilesim_cli_parent ON tilesim_cli_grants(session_digest);

CREATE TABLE tilesim_runs (
    run_id text PRIMARY KEY,
    workspace_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    request_key text NOT NULL,
    metadata jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    FOREIGN KEY (workspace_id, owner_id) REFERENCES tilesim_workspaces (workspace_id, personal_owner),
    UNIQUE (owner_id, workspace_id, request_key),
    CHECK (run_id ~ '^run-[a-zA-Z0-9_-]{1,128}$' AND request_key <> ''),
    CHECK (metadata->>'status' IN ('preparing','running','completed','failed','cancelled','incomplete')
        AND metadata->>'status' IS NOT NULL),
    CHECK ((metadata->>'run_id' = run_id AND metadata->>'principal' = owner_id::text
        AND metadata->>'workspace_id' = workspace_id::text AND metadata->>'idempotency_key' = request_key) IS TRUE)
);
CREATE INDEX tilesim_runs_history ON tilesim_runs (workspace_id, created_at DESC) WHERE deleted_at IS NULL;

CREATE INDEX tilesim_admin_history ON tilesim_runs (created_at DESC,run_id DESC) WHERE deleted_at IS NULL;

CREATE TABLE tilesim_audit (
    event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor uuid REFERENCES tilesim_users,
    db_actor text NOT NULL DEFAULT session_user,
    request_id uuid,
    action text NOT NULL,
    object_id text,
    recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tilesim_audit_actor ON tilesim_audit(actor,event_id DESC);
CREATE INDEX tilesim_audit_target ON tilesim_audit(object_id,event_id DESC) WHERE actor IS NULL;

CREATE TABLE tilesim_artifacts (
    run_id text NOT NULL REFERENCES tilesim_runs,
    artifact_id text NOT NULL,
    storage_key text NOT NULL UNIQUE,
    schema_identity text NOT NULL,
    byte_count bigint NOT NULL CHECK (byte_count >= 0),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    PRIMARY KEY (run_id, artifact_id)
);
