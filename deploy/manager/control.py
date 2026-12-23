"""State and narrow receiver for the fixed lqf0624/tileSim main deployment."""
from pathlib import Path
import json
import ipaddress
import os
import re
import sys
import time
import psycopg
from psycopg.rows import dict_row
from build import ROOT, BASE, SHA, digest, require
from release_record import read, fingerprint

os.umask(0o077)
def db():
    return psycopg.connect(host=str(ROOT/"socket"),dbname="postgres",connect_timeout=4,row_factory=dict_row,
                           options="-c search_path=manager")


def current():
    return json.loads((BASE/"current/candidate.json").read_text())["backend_revision"]


def init():
    with db() as c:
        c.execute("""
            CREATE SCHEMA IF NOT EXISTS manager;
            CREATE TABLE IF NOT EXISTS settings(
              singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), automatic boolean NOT NULL DEFAULT false,
              head text NOT NULL, received double precision DEFAULT 0, problem text DEFAULT '',
              jobs int DEFAULT 8, delay int DEFAULT 60, retain int DEFAULT 10, baseline text NOT NULL);
            CREATE TABLE IF NOT EXISTS revisions(
              sha text PRIMARY KEY, subject text, author text, committed text, ahead int, files int,
              checksum text, arrived double precision, verified double precision, deployed double precision);
            CREATE TABLE IF NOT EXISTS jobs(
              id bigserial PRIMARY KEY, sha text REFERENCES revisions, action text, actor text, state text,
              created double precision, started double precision, finished double precision, note text DEFAULT '');
            CREATE TABLE IF NOT EXISTS release_reviews(
              id bigserial PRIMARY KEY, job_id bigint NOT NULL REFERENCES jobs(id), binding text NOT NULL,
              actor text NOT NULL, at double precision NOT NULL, decision text NOT NULL,
              area text NOT NULL, task text NOT NULL, reason text NOT NULL);
            CREATE INDEX IF NOT EXISTS release_review_binding ON release_reviews(binding,id DESC);
            CREATE TABLE IF NOT EXISTS frontend_coverage_events(
              id bigserial PRIMARY KEY, at double precision NOT NULL, live text NOT NULL, web text NOT NULL,
              coverage jsonb NOT NULL);
            CREATE TABLE IF NOT EXISTS audit(id bigserial PRIMARY KEY, at double precision, actor text, event text);
        """)
        sha = current()
        c.execute("INSERT INTO settings(head,baseline) VALUES(%s,%s) ON CONFLICT DO NOTHING",(sha,sha))
        c.execute("""INSERT INTO revisions(sha,subject,author,arrived,verified,deployed)
                     VALUES (%s,'初始生产版本','TileSim',%s,%s,%s) ON CONFLICT DO NOTHING""",(sha,*[time.time()]*3))


def audit(c,actor,text):
    c.execute("INSERT INTO audit(at,actor,event) VALUES(%s,%s,%s)",(time.time(),actor,text))


def settings(c,lock=False):
    return c.execute("SELECT * FROM settings"+(" FOR UPDATE" if lock else "")).fetchone()


def enqueue(c,sha,action,actor):
    require(action in ("check","publish","rollback","restart"),"Unsupported action")
    require(re.fullmatch(SHA,sha),"Invalid commit")
    require(not c.execute("SELECT 1 FROM jobs WHERE state IN ('queued','running')").fetchone(),"当前已有部署任务")
    row=c.execute("""INSERT INTO jobs(sha,action,actor,state,created)
                     VALUES(%s,%s,%s,'queued',%s) RETURNING id""",(sha,action,actor,time.time())).fetchone()
    audit(c,actor,f"{action} {sha[:12]} #{row['id']}")
    return row["id"]


def command(c,request,actor):
    config=settings(c,True)
    action=request["action"]
    if action=="review":
        jid = request.get("job_id")
        require(actor=="admin" and type(jid) is int and 0<jid<10**14,"请选择有效任务")
        record = read(ROOT/"records"/f"{jid}.json")
        binding = record.get("compatibility",{}).get("binding")
        require(binding and request.get("digest")==fingerprint(record) and
                record["deployment"]["job_id"]==jid and record["validation"]["simulation_smoke"]["state"]=="passed"
                and record["validation"]["ctest"]["passed"] and
                c.execute("SELECT 1 FROM jobs WHERE id=%s AND sha=%s AND state IN ('success','review_required')",
                          (jid,record["backend_revision"])).fetchone(),"任务未完成或记录已更新，请刷新")
        decision = request["decision"]
        require(decision in ("accepted","changes_required"),"请选择审阅结论")
        require(decision!="accepted" or record["compatibility"]["state"]!="blocked","不兼容项需修复后重新验证")
        fields = [request.get(k,"") for k in ("area","task","reason")]
        require(all(isinstance(v,str) and 0<len(v.strip())<=limit for v,limit in zip(fields,(80,160,240))),
                "请填写功能区、任务和审阅依据")
        c.execute("""INSERT INTO release_reviews(job_id,binding,actor,at,decision,area,task,reason)
                     VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",(jid,binding,actor,time.time(),decision,*fields))
        audit(c,actor,f"#{jid} 前端审阅 {decision}")
        return
    if action=="settings":
        jobs,delay,keep=(int(request[k]) for k in ("jobs","delay","retain"))
        require(1<=jobs<=16 and 0<=delay<=900 and 2<=keep<=30 and type(request["automatic"]) is bool,"设置值超出范围")
        c.execute("UPDATE settings SET automatic=%s,jobs=%s,delay=%s,retain=%s",
                  (request["automatic"],jobs,delay,keep))
        audit(c,actor,f"自动部署 {request['automatic']} · 编译 {jobs} · 等待 {delay}s · 保留 {keep}")
        return
    sha=request.get("sha")
    if action=="rollback":
        require(isinstance(sha,str) and re.fullmatch(SHA,sha) and (ROOT/"artifacts"/sha/"verified-backend.json").is_file()
                and sha!=current() and c.execute("SELECT 1 FROM revisions WHERE sha=%s AND deployed IS NOT NULL",(sha,)).fetchone(),
                "请选择可回滚的版本")
        c.execute("UPDATE settings SET automatic=false")
        audit(c,actor,"回滚后暂停自动发布")
    elif action=="restart":
        sha=current()
    else:
        require(sha==config["head"] and not config["problem"] and time.time()-config["received"]<240,
                "请等待最新同步结果")
    enqueue(c,sha,action,actor)


def receive(c,op,data):
    config=settings(c,True)
    old=config["head"]
    if op=="head":
        return {"last":old,"live":current(),"cached":all((ROOT/"queue"/(old+ext)).is_file() for ext in (".tar.gz",".git.json"))}
    sha=data["sha"]
    require(data["branch"]=="main" and re.fullmatch(SHA,sha) and data["parent"]==old,"Invalid source")
    if op=="blocked":
        note="检测到分支回退或分叉，已暂停自动部署 "+sha[:12]
        if config["problem"]!=note:
            audit(c,"relay",note)
        c.execute("UPDATE settings SET problem=%s,automatic=false,received=%s",(note,time.time()))
        return {"status":"blocked"}
    require(op=="receive","Invalid operation")
    if sha!=old or "checksum" in data:
        if sha!=old:
            require(data.get("ahead",0)>0,"Invalid history")
        archive=ROOT/"queue"/(sha+".incoming")
        require(archive.is_file() and not archive.is_symlink() and digest(archive)==data["checksum"],"Checksum mismatch")
        require(data["git"]["commit"]["sha"]==sha,"Wrong commit")
        (ROOT/"queue"/(sha+".git.json")).write_text(json.dumps(data["git"]))
        archive.replace(ROOT/"queue"/(sha+".tar.gz"))
        c.execute("""INSERT INTO revisions(sha,subject,author,committed,ahead,files,checksum,arrived)
                 VALUES(%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (sha) DO UPDATE SET checksum=excluded.checksum""",
                 (sha,data["subject"],data["author"],data["committed"],data.get("ahead"),data.get("files"),
                  data["checksum"],time.time()))
        audit(c,"relay","main "+sha[:12])
    c.execute("UPDATE settings SET head=%s,received=%s,problem=''",(sha,time.time()))
    return {"status":"main "+sha[:12]}


def remember_workstation():
    # Opt-in on this installation only. Follow the relay host across DHCP changes.
    path = ROOT/"workstation-ip"
    if not path.is_file() or "SSH_CONNECTION" not in os.environ:
        return
    peer = ipaddress.ip_address(os.environ["SSH_CONNECTION"].split()[0])
    if peer.version!=4 or not peer.is_private or peer.is_loopback or peer.is_unspecified:
        return
    if path.read_text().strip()!=str(peer):
        tmp=path.with_name(f".workstation-{os.getpid()}")
        tmp.write_text(str(peer)+"\n",encoding="ascii")
        tmp.replace(path)


if __name__=="__main__":
    if sys.argv[1]=="init":
        init()
    else:
        with db() as c:
            result=receive(c,sys.argv[1],json.load(sys.stdin))
        if sys.argv[1]=="receive":
            remember_workstation()
        print(json.dumps(result))
