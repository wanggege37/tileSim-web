"""One-shot private GitHub -> TileSim relay. Run once per minute via Windows Task Scheduler."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

HOST = "tilesim-intranet"
DIR = "tilesim-personal/http-trial/deploy-manager"
SSH = ["-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oConnectTimeout=8"]
REPO = "repos/lqf0624/tileSim"
ROOT = Path(__file__).resolve().parent
BRANCH = "main"


def run(*cmd, data=None, out=subprocess.PIPE, timeout=40):
    result = subprocess.run(cmd, input=data, stdout=out, stderr=subprocess.PIPE, timeout=timeout,
                            env=dict(os.environ, GH_PROMPT_DISABLED="1", GH_HOST="github.com"))
    if result.returncode:
        raise RuntimeError(f"{Path(cmd[0]).name} exit {result.returncode}")
    return result.stdout


def api(endpoint):
    return json.loads(run("gh.exe", "api", "--hostname", "github.com", REPO + endpoint))


def commits_between(base, head):
    # Compare walks the DAG. Stopping at base in a date-sorted log drops merged branches.
    rows, seen = [], set()
    for page in range(1, 101):
        result = api(f"/compare/{base}...{head}?per_page=100&page={page}")
        if result["status"] != "ahead":
            return None
        for row in result["commits"]:
            sha = row["sha"]
            if not re.fullmatch("[0-9a-f]{40}", sha) or sha in seen:
                raise ValueError("Invalid commit range")
            seen.add(sha)
            info = row["commit"]
            rows.append(dict(sha=sha, subject=info["message"].partition("\n")[0][:240],
                             author=info["author"]["name"][:80], committed=info["committer"]["date"]))
        if len(rows) == result["ahead_by"] and head in seen:
            return rows
        if not result["commits"]:
            break
    raise ValueError("Incomplete commit range")


def tree_changes(previous, current):
    def index(tree):
        if tree["truncated"]:
            raise ValueError("Incomplete tree diff")
        return {r["path"]: (r["sha"], r["mode"]) for r in tree["tree"] if r["type"] != "tree"}
    left, right = index(previous), index(current)
    return [dict(path=p, status="added" if p not in left else "removed" if p not in right else "modified")
            for p in sorted(left.keys() | right.keys()) if left.get(p) != right.get(p)]


def rpc(op, value=None):
    command = f"cd {DIR} && ../venv/bin/python -B app/control.py {op}"
    return json.loads(run("ssh.exe", *SSH, HOST, command, data=json.dumps(value).encode()))


def transfer():
    remote = rpc("head")
    state = api("/commits/" + BRANCH)
    sha = state["sha"]
    if not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("Invalid head")
    commit = state["commit"]
    event = dict(sha=sha, subject=commit["message"].partition("\n")[0][:240],
                 author=commit["author"]["name"][:80], committed=commit["committer"]["date"],
                 parent=remote["last"], branch=BRANCH)
    last, base = remote["last"], remote.get("live", remote["last"])
    if sha != last or not remote["cached"]:
        if sha != last and last != base and api(f"/compare/{last}...{sha}")["status"] != "ahead":
            return rpc("blocked", event)
        commits = commits_between(base, sha) if base != sha else []
        if commits is None:
            return rpc("blocked", event)
        tree = api(f"/git/trees/{sha}?recursive=1")
        paths = tree_changes(api(f"/git/trees/{base}?recursive=1") if base != sha else tree, tree)
        event.update(ahead=len(commits), files=len(paths))
        event["git"] = {"commit": api("/git/commits/" + sha),
                        "gitlinks": {r["path"]: r["sha"] for r in tree["tree"] if r["type"]=="commit"},
                        "changed_paths": paths, "commits": commits, "previous_revision": base}
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "download.tgz"
            with path.open("wb") as file:
                run("gh.exe", "api", "--hostname", "github.com", REPO + "/tarball/" + sha, out=file, timeout=180)
            if not 0 < path.stat().st_size <= 256 * 1024**2:
                raise ValueError("Unexpected archive size")
            event["checksum"] = hashlib.sha256(path.read_bytes()).hexdigest()
            run("scp.exe", *SSH, str(path), HOST + ":" + DIR + "/queue/" + sha + ".incoming", timeout=180)
    return rpc("receive", event)


if __name__ == "__main__":
    log = ROOT / "relay.log"
    if log.exists() and log.stat().st_size > 512000:
        log.replace(ROOT / "relay.previous.log")
    try:
        message = transfer()["status"]
        code = 0
    except Exception as exc:
        message = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
        code = 1
    with log.open("a", encoding="utf-8") as file:
        file.write(time.strftime("%Y-%m-%d %H:%M:%S ") + message + "\n")
    print(message)
    sys.exit(code)
