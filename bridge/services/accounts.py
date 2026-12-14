"""Local, self-service personal accounts for the isolated multi-user Bridge."""
import json
import re
import secrets
import threading
import unicodedata

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from psycopg.errors import UniqueViolation

from repositories.personal import fingerprint

hasher = PasswordHasher()
slots = threading.BoundedSemaphore(2)


class AccountError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def credentials(body, *, resetting=False):
    try:
        data = json.loads(body.decode("utf-8"))
        fields = {"username", "password", "reset_proof"} if resetting else {"username", "password"}
        if isinstance(data, dict) and set(data) == fields:
            proof = data.get("reset_proof")
            if resetting and (not isinstance(proof, str) or not re.fullmatch("[a-f0-9]{64}", proof)):
                raise ValueError
            if isinstance(data["username"], str) and isinstance(data["password"], str):
                name = unicodedata.normalize("NFKC", data["username"].strip())
                password = data["password"]
                if (re.fullmatch(r"[\w.-]{1,40}", name) and 8 <= len(password) <= 128
                        and len(password.encode("utf-8")) <= 512):
                    return name, password, proof
    except (ValueError, RecursionError):
        pass
    raise AccountError(400, "invalid_credentials_format", "用户名限 1–40 个文字、数字、点、下划线或连字符，密码需 8–128 个字符。")


def authenticate(store, action, body, previous):
    name, password, proof = credentials(body, resetting=action == "reset-password")
    if not slots.acquire(blocking=False):
        raise AccountError(429, "account_busy", "当前登录人数较多，请稍后再试。")
    token = secrets.token_urlsafe(32)
    try:
        if action == "register":
            try:
                store.register(name, hasher.hash(password), token, previous)
            except UniqueViolation:
                raise AccountError(409, "username_taken", "用户名已被使用，请换一个。") from None
        elif action == "reset-password":
            challenge = fingerprint("tilesim-reset-v1:" + proof)
            user = store.reset_candidate(name, challenge)
            if not user or not store.complete_reset(user, challenge, hasher.hash(password), token, previous):
                store.denied_auth(name, "account.reset.denied")
                raise AccountError(401, "reset_unavailable", "申请尚未批准、已失效或用户名不匹配，请联系运维。")
        else:
            row = store.credentials(name)
            try:
                if row and hasher.verify(row[1], password) and store.login(*row, token, previous):
                    return token
            except VerificationError:
                pass
            store.denied_auth(name, "account.login.denied")
            raise AccountError(401, "invalid_credentials", "用户名或密码有误。")
        return token
    finally:
        slots.release()
