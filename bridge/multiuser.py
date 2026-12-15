"""Run the separately initialized, HTTPS-proxied, personal-workspace Bridge."""
import json
import os
import sys
import unicodedata
from pathlib import Path

from psycopg.conninfo import conninfo_to_dict, make_conninfo

from api.personal import validate_origin
from repositories.personal import PersonalStore


def configuration():
    required = ("TILESIM_MULTIUSER_DSN", "TILESIM_WEB_STATE_ROOT", "TILESIM_STATIC_ROOT", "TILESIM_PUBLIC_ORIGIN")
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        raise SystemExit("Missing multi-user settings: " + ", ".join(missing))
    validate_origin(os.environ["TILESIM_PUBLIC_ORIGIN"])
    root, static = Path(os.environ["TILESIM_WEB_STATE_ROOT"]), Path(os.environ["TILESIM_STATIC_ROOT"])
    if (not static.is_absolute() or not root.is_absolute() or root.resolve() != root
            or root.resolve().is_relative_to(static.resolve()) or static.resolve().is_relative_to(root.resolve())):
        raise SystemExit("Use separate absolute paths for state and static files")
    dsn = os.environ["TILESIM_MULTIUSER_DSN"]
    # Keep the connection details in this process, out of TileSimCLI's environment.
    params = conninfo_to_dict(dsn)
    for name, key in (("PGPASSWORD", "password"), ("PGPASSFILE", "passfile")):
        if name in os.environ:
            params.setdefault(key, os.environ.pop(name))
    store = PersonalStore(make_conninfo(**params))
    return root, static, store


def main():
    root, static, store = configuration()
    if sys.argv[1:] == ["init"]:
        store.initialize(root)
        print("New personal-workspace database and state root initialized.")
        return
    if sys.argv[1:] == ["upgrade-sessions"]:
        changed = store.upgrade_sessions(root, static)
        print("Updated personal sessions to revision 6." if changed else "Personal sessions already current.")
        return
    if len(sys.argv) == 3 and sys.argv[1] == "lookup-account":
        store.verify(root, static)
        print(json.dumps(store.lookup_account(unicodedata.normalize("NFKC", sys.argv[2].strip())), ensure_ascii=False))
        return
    if len(sys.argv) in (3, 4) and sys.argv[1] == "account-audit":
        store.verify(root, static)
        before = int(sys.argv[3]) if len(sys.argv) == 4 else None
        print(json.dumps(store.account_audit(sys.argv[2], before), ensure_ascii=False, indent=2))
        return
    if len(sys.argv) == 3 and sys.argv[1] == "approve-reset":
        store.verify(root, static)
        account = store.account_audit(sys.argv[2])
        print("Check the verified owner before revoking access:", account["username"], account["user_id"])
        request = input("Verified user's reset request ID (never enter a password): ").strip()
        store.approve_password_reset(sys.argv[2], request)
        print("Approved for 15 minutes. Old password, sessions and administrator access revoked.")
        return
    if len(sys.argv) == 3 and sys.argv[1] in {"disable-account", "enable-account"}:
        store.verify(root, static)
        changed = store.set_enabled(sys.argv[2], sys.argv[1] == "enable-account")
        print("Account state changed." if changed else "Account state unchanged.")
        return
    if len(sys.argv) == 3 and sys.argv[1] in {"grant-run-admin", "revoke-run-admin"}:
        store.verify(root, static)
        changed = store.set_run_admin(sys.argv[2], grant=sys.argv[1] == "grant-run-admin")
        print("Role changed. Sign in again." if changed else "Role unchanged.")
        return
    if len(sys.argv) == 4 and sys.argv[1] == "backup":
        from repositories.personal_backup import offline_backup

        print(offline_backup(store, root, static, Path(sys.argv[2]), Path(sys.argv[3])))
        return
    if len(sys.argv) == 5 and sys.argv[1] == "restore-rehearsal":
        from repositories.personal_backup import restore_rehearsal

        restore_rehearsal(store, root, static, Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4])
        print("Restored into a new isolated installation. No sessions were restored.")
        return
    if sys.argv[1:]:
        raise SystemExit("Usage: multiuser.py [init | upgrade-sessions | lookup-account NAME | approve-reset UUID | disable-account UUID | enable-account UUID | account-audit UUID [BEFORE] | grant-run-admin UUID | revoke-run-admin UUID | backup DB_DIR FILE_DIR | restore-rehearsal DB_DIR FILE_DIR SHA256]")
    if not static.is_absolute() or 'name="tilesim-entry" content="personal"' not in (static / "index.html").read_text(encoding="utf-8"):
        raise SystemExit("Build the personal Web entry with pnpm build:personal first")
    port = os.environ.get("TILESIM_WEB_PORT", "")
    if not (port.isascii() and port.isdigit() and 0 < int(port) <= 65535) or int(port) in (5173, 5175):
        raise SystemExit("Choose a dedicated loopback port for the isolated instance")
    os.environ["TILESIM_MULTIUSER_MODE"] = "personal"
    os.environ["TILESIM_WEB_HOST"] = "127.0.0.1"
    os.environ["TILESIM_WEB_ROOT"] = str(static.parent)
    os.environ["TILESIM_WEB_STATE_ROOT"] = str(root)
    os.environ["TILESIM_STATIC_ROOT"] = str(static)
    os.environ["TILESIM_MULTIUSER_DSN"] = store.dsn
    import server

    with store.exclusive_instance():
        store.recover(server.BRIDGE_INSTANCE_ID)
        server.main()


if __name__ == "__main__":
    try:
        main()
    except (ValueError, EOFError) as error:
        raise SystemExit(str(error) or "Missing command input") from None
