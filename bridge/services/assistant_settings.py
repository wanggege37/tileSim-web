"""Derive a storage key for one account and browser record. No provider secrets arrive here."""
import hashlib
import hmac
import os
import secrets
import tempfile
from pathlib import Path


def connection_key(root: Path, origin: str, account: dict, salt: str) -> str:
    path = root / ".assistant-storage-key"
    if not path.exists():
        # Atomic publication even if two tabs configure a provider concurrently.
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as handle:
            handle.write(secrets.token_bytes(32))
        try:
            os.link(handle.name, path)
        except FileExistsError:
            pass
        finally:
            os.unlink(handle.name)
    if path.is_symlink() or not path.is_file():
        raise OSError("Invalid assistant key file")
    secret = path.read_bytes()
    if len(secret) != 32:
        raise OSError("Invalid assistant key length")
    context = "\n".join(["assistant-settings-v1", origin, account["user_id"], account["workspace_id"], salt])
    return hmac.new(secret, context.encode(), hashlib.sha256).hexdigest()
