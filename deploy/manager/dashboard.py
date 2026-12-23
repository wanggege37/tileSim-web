"""Private TLS deployment console. Commands only enqueue predefined worker jobs."""
import collections
import hashlib
import hmac
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import ipaddress
import json
from pathlib import Path
import re
import secrets
import shutil
import ssl
import subprocess
import threading
import time
from urllib.parse import urlparse
from release_record import fingerprint, read, followup, optional_metadata
from functools import lru_cache
from control import db, settings, audit, command, ROOT, BASE, require

IP="10.26.65.251"
PORT=5176
ORIGIN=f"https://{IP}:{PORT}"
sessions={}
attempts=collections.defaultdict(list)
guard=threading.Lock()
accounts=json.loads((ROOT/"accounts.json").read_text())


def stats():
    mem={k:int(v.strip().split()[0]) for k,v in (line.split(":") for line in Path("/proc/meminfo").read_text().splitlines())}
    active=subprocess.run(["systemctl","--user","is-active","--quiet","tilesim-trial-bridge@live"],timeout=4).returncode==0
    worker=subprocess.run(["systemctl","--user","is-active","--quiet","tilesim-manager-worker"],timeout=4).returncode==0
    return dict(worker=worker,recovery=(ROOT/"pending").exists(),load=Path("/proc/loadavg").read_text().split()[0],memory=round(100*(1-mem["MemAvailable"]/mem["MemTotal"])),
                free=round(shutil.disk_usage(ROOT).free/1024**3),active=active,maintenance=(BASE/"live/maintenance").exists())


@lru_cache(maxsize=100)
def summary(path, modified):
    record = read(path)
    return {k:record[k] for k in ("backend_revision","compatibility","frontend_impact")}


def status(actor):
    candidate = read(BASE/"current/candidate.json")
    live = candidate["backend_revision"]
    with db() as c:
        config=settings(c)
        runs=c.execute("SELECT * FROM jobs ORDER BY id DESC LIMIT 100").fetchall()
        records = {}
        for job in runs:
            path = ROOT/"records"/f"{job['id']}.json"
            if path.is_file():
                try:
                    records[job["id"]] = summary(path,path.stat().st_mtime_ns)
                except (KeyError,ValueError,OSError):
                    continue
        bindings = [r["compatibility"].get("binding") for r in records.values()]
        latest = {r["binding"]:r for r in c.execute("""SELECT DISTINCT ON (binding) binding,decision,task
                  FROM release_reviews WHERE binding=ANY(%s) ORDER BY binding,id DESC""",(bindings,))}
        for job in runs:
            record = records.get(job["id"])
            if record:
                compat = record["compatibility"]
                job["compatibility"] = compat["state"]
                job["followup"] = followup(record, latest.get(compat.get("binding")), live,
                                           candidate.get("frontend_coverage",{}))
        revs=c.execute("""SELECT * FROM revisions WHERE sha IN
                   (SELECT sha FROM revisions ORDER BY arrived DESC LIMIT 100)
                   OR sha IN (SELECT sha FROM revisions WHERE deployed IS NOT NULL ORDER BY deployed DESC LIMIT 30)
                   OR sha=%s ORDER BY arrived DESC""",(config["baseline"],)).fetchall()
        audit_log=c.execute("SELECT * FROM audit ORDER BY id DESC LIMIT 60").fetchall()
    config["enforce_review"]=(ROOT/"enforce-review").exists()
    for r in revs:
        if r["verified"]:
            manifest=ROOT/"artifacts"/r["sha"]/"verified-backend.json"
            if manifest.exists():
                r["tests"]=optional_metadata(manifest).get("ctest_passed")
    return dict(role=actor,settings=config,jobs=runs,revisions=revs,audit=audit_log,live=live,now=time.time(),stats=stats())


class LoginThrottled(Exception):
    pass


def is_workstation(ip):
    # Only the SSH relay can write this private file. Never use a browser-supplied IP.
    try:
        return (ROOT/"workstation-ip").read_text(encoding="ascii").strip() == ip
    except (OSError, UnicodeError):
        return False


def login(ip,user,password):
    if not is_workstation(ip):
        with guard:
            now = time.time()
            attempts[ip]=[t for t in attempts[ip] if t>now-300]
            if len(attempts[ip])>=8:
                raise LoginThrottled(max(1, int(attempts[ip][0]+300-now)+1))
            attempts[ip].append(now)
    row=accounts.get(user,accounts["viewer"])
    hashed=hashlib.pbkdf2_hmac("sha256",password.encode(),bytes.fromhex(row["salt"]),600000)
    if not hmac.compare_digest(hashed.hex(),row["hash"]) or user not in accounts:
        return None
    with guard:
        attempts.pop(ip,None)
        for token in list(sessions):
            if sessions[token][1]<time.time():
                del sessions[token]
        token=secrets.token_urlsafe(32)
        sessions[token]=(user,time.time()+8*3600)
    with db() as c:
        audit(c,user,"登录管理后台")
    return token


class UI(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def reply(self,status_code,value,kind="application/json",cookie=None):
        data=value if isinstance(value,bytes) else json.dumps(value,ensure_ascii=False).encode()
        self.send_response(status_code)
        self.send_header("Content-Type",kind+"; charset=utf-8")
        self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Security-Policy","default-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        if cookie is not None:
            self.send_header("Set-Cookie",f"__Host-tsmanager={cookie}; HttpOnly; Secure; SameSite=Strict; Path=/")
        self.end_headers()
        self.wfile.write(data)

    def serve(self):
        if self.headers.get("Host")!=f"{IP}:{PORT}" or not ipaddress.ip_address(self.client_address[0]).is_private:
            return self.reply(403,{})
        path=urlparse(self.path).path
        if self.command=="GET" and path in ("/","/app.js","/style.css"):
            name,mime={"/":("index.html","text/html"),"/app.js":("app.js","application/javascript"),
                       "/style.css":("style.css","text/css")}[path]
            return self.reply(200,(ROOT/"app"/name).read_bytes(),mime)
        if self.command=="POST":
            if self.headers.get("Origin")!=ORIGIN or self.headers.get_content_type()!="application/json":
                return self.reply(403,{})
            length=int(self.headers.get("Content-Length","0"))
            require(0<length<=4096,"Invalid body")
            data=json.loads(self.rfile.read(length))
            if path=="/login":
                try:
                    token=login(self.client_address[0],data["user"].strip(),data["password"].strip())
                except LoginThrottled as error:
                    return self.reply(429,{"error":f"登录尝试过多，请在 {error.args[0]} 秒后重试。"})
                return self.reply(200,{},cookie=token) if token else self.reply(401,{"error":"管理账号或密码错误，请使用部署管理专用账号。"})
        cookies=SimpleCookie(self.headers.get("Cookie",""))
        token=cookies["__Host-tsmanager"].value if "__Host-tsmanager" in cookies else ""
        actor,expires=sessions.get(token,("",0))
        if not actor or expires<=time.time():
            return self.reply(401,{})
        if self.command=="POST":
            if path=="/logout":
                sessions.pop(token,None)
                return self.reply(200,{},cookie="")
            if path!="/action" or actor!="admin":
                return self.reply(403,{})
            with db() as c:
                command(c,data,actor)
            return self.reply(200,{"ok":True})
        if path=="/status":
            return self.reply(200,status(actor))
        if re.fullmatch(r"/log/[0-9]{1,14}",path):
            file=ROOT/"logs"/(path[5:]+".log")
            if not file.is_file():
                return self.reply(200,{"text":"等待执行…"})
            with file.open("rb") as f:
                f.seek(max(0,file.stat().st_size-250000))
                log=f.read().decode(errors="replace").replace(str(BASE),"$TRIAL")
            log=re.sub(r"(?i)(password|authorization|token|secret|api[_-]?key)\s*[:=]\s*[^\n]+",r"\1=[redacted]",log)
            return self.reply(200,{"text":log})
        if re.fullmatch(r"/release-record/[0-9]{1,14}",path):
            record=ROOT/"records"/(path.rsplit("/",1)[1]+".json")
            if not record.is_file():
                return self.reply(200,{"available":False})
            value = read(record)
            with db() as c:
                reviews = c.execute("SELECT * FROM release_reviews WHERE binding=%s ORDER BY id DESC",
                                    (value["compatibility"]["binding"],)).fetchall()
                events = c.execute("""SELECT * FROM frontend_coverage_events WHERE live=%s
                                    ORDER BY id DESC LIMIT 20""",(value["backend_revision"],)).fetchall()
            candidate = read(BASE/"current/candidate.json")
            follow = followup(value,reviews[0] if reviews else None,candidate["backend_revision"],
                              candidate.get("frontend_coverage",{}))
            return self.reply(200,dict(available=True,record=value,digest=fingerprint(value),reviews=reviews,
                                       coverage_events=events,followup=follow))
        return self.reply(404,{})

    def do_GET(self):
        try:
            self.serve()
        except (ValueError,TypeError,KeyError,AttributeError) as error:
            self.reply(400,{"error":str(error)[:120] if type(error) is ValueError else "请检查参数"})
        except ConnectionError:
            pass
        except Exception:
            self.reply(503,{"error":"暂时无法访问管理服务"})

    do_POST=do_GET


if __name__=="__main__":
    server=ThreadingHTTPServer((IP,PORT),UI)
    context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version=ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(ROOT/"tls.crt",ROOT/"tls.key")
    class Handler(UI):
        def setup(self):
            self.request.settimeout(12)
            self.request=context.wrap_socket(self.request,server_side=True)
            super().setup()
    server.RequestHandlerClass=Handler
    server.serve_forever()
