-- Optional one-time provisioning in a NEW dedicated cluster/schema, as the installation owner.
-- In psql use ON_ERROR_STOP, a single transaction and the same explicit search_path as init.
-- All three group names must be unused. Assign memberships to separate logins outside this file.
DO $check$
BEGIN
    IF current_schema() IS NULL OR current_schema() = 'public'
       OR NOT EXISTS (SELECT 1 FROM tilesim_installation WHERE revision = 8)
       OR 'tilesim_installation'::regclass <> format('%I.tilesim_installation', current_schema())::regclass THEN
        RAISE EXCEPTION 'Expected a dedicated personal schema at revision 8';
    END IF;
END
$check$;

CREATE ROLE tilesim_http NOLOGIN;
CREATE ROLE tilesim_account_ops NOLOGIN;
CREATE ROLE tilesim_backup_reader NOLOGIN;
DO $usage$
BEGIN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO tilesim_http, tilesim_account_ops, tilesim_backup_reader',
                   current_schema());
END
$usage$;

GRANT SELECT ON tilesim_installation TO tilesim_http, tilesim_account_ops, tilesim_backup_reader;
GRANT INSERT (actor, action, object_id, request_id) ON tilesim_audit TO tilesim_http, tilesim_account_ops;

GRANT SELECT, INSERT (username, username_key, password_hash), UPDATE (password_hash)
    ON tilesim_users TO tilesim_http;
GRANT SELECT, INSERT (personal_owner) ON tilesim_workspaces TO tilesim_http;
GRANT SELECT ON tilesim_run_admins TO tilesim_http;
GRANT SELECT, DELETE ON tilesim_password_resets TO tilesim_http;
GRANT SELECT, INSERT (digest, user_id, remembered), UPDATE (last_seen), DELETE ON tilesim_sessions TO tilesim_http;
GRANT SELECT, INSERT (session_digest, origin, challenge, scope), DELETE ON tilesim_cli_grants TO tilesim_http;
GRANT SELECT, INSERT (run_id, workspace_id, owner_id, request_key, metadata), UPDATE (metadata, deleted_at)
    ON tilesim_runs TO tilesim_http;
GRANT SELECT, INSERT ON tilesim_artifacts TO tilesim_http;

GRANT SELECT (user_id, username, username_key, enabled, requires_reset), UPDATE (enabled, password_hash)
    ON tilesim_users TO tilesim_account_ops;
GRANT SELECT (user_id), DELETE ON tilesim_sessions TO tilesim_account_ops;
GRANT SELECT, INSERT (user_id), DELETE ON tilesim_run_admins TO tilesim_account_ops;
GRANT SELECT, INSERT (user_id, challenge), DELETE ON tilesim_password_resets TO tilesim_account_ops;
GRANT SELECT ON tilesim_audit TO tilesim_account_ops;

-- A backup contains password hashes and private run metadata. Keep this login offline.
GRANT SELECT ON tilesim_users, tilesim_workspaces, tilesim_runs, tilesim_artifacts, tilesim_audit
    TO tilesim_backup_reader;

GRANT SELECT, INSERT (user_id, origin, ticket), UPDATE (ticket, public_key, agent, activated_at), DELETE
    ON tilesim_skill_devices TO tilesim_http;
GRANT SELECT, INSERT (device_id, nonce), DELETE ON tilesim_skill_requests TO tilesim_http;
GRANT SELECT (user_id), DELETE ON tilesim_skill_devices TO tilesim_account_ops;

GRANT SELECT, INSERT, UPDATE (status, finished_at) ON tilesim_direct_history TO tilesim_http;
GRANT SELECT ON tilesim_direct_history TO tilesim_backup_reader;
