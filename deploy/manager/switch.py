"""Single-writer production cutover and crash recovery. Run only from worker.py."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError, URLError
from build import relocate
from stage import stage, BASE, ROOT, MANIFEST, require

TX = ROOT / "transactions"
PENDING = ROOT / "pending"
GATE = BASE / "live/maintenance"
ENV = BASE / "live/backend.env"
SVC = "tilesim-trial-bridge@live"
HOST = "10.26.65.251:5175"
UPSTREAM = "http://127.0.0.1:35177"
HTTP = build_opener(ProxyHandler({}))


class Busy(Exception):
    pass


def run(*args, timeout=90):
    # Never forward private database/service diagnostics into dashboard logs.
    return subprocess.run(args, cwd=BASE, timeout=timeout, check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL).stdout


def service(operation):
    run("systemctl","--user",operation,SVC)


def request(path, expected=200, body=None, site=UPSTREAM):
    headers = {"Host":HOST, "Content-Type":"application/json", "X-TileSim-Mode":"validate"}
    try:
        response = HTTP.open(Request(site+path, data=body, headers=headers), timeout=6)
    except HTTPError as error:
        response = error
    with response:
        require(response.code == expected, f"{path} HTTP {response.code}")
        return response.read(), response.headers


def ready():
    for _ in range(30):
        try:
            request("/api/runs",401)
            return
        except (ValueError, URLError, OSError):
            time.sleep(1)
    raise RuntimeError("Bridge readiness timeout")


def counts():
    body = run("/bin/bash","-ec", """set -a; source live/backup.env; set +a
export PGUSER=ts_backup
venv/bin/python -B - <<'PY'
import psycopg
with psycopg.connect('',connect_timeout=5) as db:
 print(*db.execute(\"\"\"SELECT
 (SELECT count(*) FROM tilesim_runs WHERE metadata->>'status' IN ('preparing','running','queued')),
 (SELECT count(*) FROM tilesim_users),(SELECT count(*) FROM tilesim_runs),(SELECT count(*) FROM tilesim_artifacts)\"\"\").fetchone())
PY""")
    active,*sizes = map(int,body.split())
    if active:
        raise Busy()
    return sizes


def idle():
    if run("ss","-Hnt","state","established","sport = :35177").strip():
        raise Busy()
    return counts()


def backup():
    run("/bin/bash","-ec", """set -o pipefail
dest=$(mktemp -d "$PWD/backups/live/$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
set -a; source live/backup.env; set +a
export PGUSER=ts_backup
venv/bin/python -B current/bridge/multiuser.py backup "$dest/database" "$dest/objects" >"$dest/digest"
cd "$dest"
echo "$(cat digest)  database/manifest.json" | sha256sum -c -
touch complete""", timeout=900)


def atomic(path, content):
    temp = path.with_name("." + path.name + ".manager")
    with temp.open("wb") as out:
        out.write(content)
        out.flush()
        os.fsync(out.fileno())
    temp.replace(path)


def restore(tx):
    require(tx.parent == TX and tx.is_dir() and not tx.is_symlink(), "Invalid journal")
    old = tx / "previous"
    if old.exists():
        GATE.touch()
        service("stop")
        if (BASE/"current").exists():
            relocate(BASE/"current",tx/"failed")
        atomic(BASE/MANIFEST, (tx/"old.json").read_bytes())
        if (tx/"old.env").exists():
            atomic(ENV,(tx/"old.env").read_bytes())
        else:
            ENV.unlink(missing_ok=True)
        relocate(old,BASE/"current")
    (BASE/"current").chmod(0o500)
    service("reset-failed")
    service("start")
    ready()
    GATE.unlink(missing_ok=True)
    run("./health.sh")
    PENDING.unlink()
    print("已恢复原版本，服务健康检查通过。",flush=True)


def lock():
    file = (BASE / "backups/live/lock").open("a")
    try:
        fcntl.flock(file,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        file.close()
        raise Busy()
    return file


def recover():
    if PENDING.exists():
        with lock():
            restore(Path(PENDING.read_text()))


def probe(sha):
    ready()
    body,headers = request("/api/public/availability")
    require(json.loads(body)==dict(product="tilesim",protocol=1,execution_ready=True),"Backend unavailable")
    manifest=json.loads((BASE/MANIFEST).read_text())
    require(manifest["schema_set_revision"].split(":")[-1] in str(headers),"Contract mismatch")
    require(manifest["build_revision"]==sha,"Wrong release")
    pid=int(run("systemctl","--user","show",SVC,"-p","MainPID","--value"))
    actual=Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
    require(all(line in actual for line in ENV.read_bytes().splitlines()),"Bridge environment mismatch")
    body,_=request("/api/public/simulate",body=b'{"scenario_id":"s1_des_example"}')
    require(json.loads(body)==dict(valid=True,submitted=False),"Validation failed")
    require(b'name="tilesim-http-trial"' in request("/overview")[0],"Missing Web app")


def swap(tx):
    relocate(BASE/"current",tx/"previous")
    relocate(tx/"next",BASE/"current")
    atomic(BASE/MANIFEST,(tx/"new.json").read_bytes())
    atomic(ENV,(tx/"new.env").read_bytes())


def publish(sha, guard):
    TX.mkdir(exist_ok=True)
    with lock():
        if GATE.exists():
            raise Busy()
        require(not PENDING.exists(), "Pending recovery")
        idle()
        tx=Path(tempfile.mkdtemp(prefix="release-",dir=TX))
        try:
            stage(tx,sha)
            guard()
            idle()
            atomic(PENDING,str(tx).encode())
            try:
                GATE.touch(exist_ok=False)
                request("/",503,site="http://"+HOST)
                time.sleep(2)
                before=idle()
                guard()
                print("暂停接收请求，正在备份和校验。",flush=True)
                service("stop")
                require(counts()==before,"Concurrent update")
                backup()
                guard()
                print("备份校验通过，切换后端。",flush=True)
                swap(tx)
                service("start")
                probe(sha)
                require(counts()==before,"Production data counts changed")
                GATE.unlink()
                run("./health.sh")
                PENDING.unlink()
                print("后端、页面、匿名访问限制、参数校验、数据计数和健康检查均通过。",flush=True)
            except BaseException:
                restore(tx)
                raise
        finally:
            if not PENDING.exists():
                cleanup(tx)


def cleanup(tx):
    require(tx.parent == TX and tx.name.startswith("release-") and not tx.is_symlink(), "Invalid transaction")
    for path,_,_ in os.walk(tx):
        Path(path).chmod(0o700)
    shutil.rmtree(tx)
