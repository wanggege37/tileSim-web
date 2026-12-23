"""Serial release worker. A systemd restart always reconciles the cutover journal first."""
import contextlib
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback
from control import init, audit, current, db, enqueue, settings, ROOT, BASE, SHA
from stage import validate, PYTHON
from switch import Busy, publish, recover, PENDING, idle, GATE
from release_record import read, assess, persist_record, frontend_identity, verify_sample, allowed


class Superseded(Exception):
    pass


class ReviewRequired(Exception):
    pass


def eligible(config, sha, automatic):
    return (config["head"] == sha and not config["problem"] and time.time()-config["received"] < 240
            and (not automatic or config["automatic"]))


def claim():
    with db() as c:
        config = settings(c,True)
        sha = config["head"]
        job = c.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY id LIMIT 1").fetchone()
        if not job:
            if not eligible(config,sha,True) or current()==sha:
                return
            revision = c.execute("SELECT arrived FROM revisions WHERE sha=%s",(sha,)).fetchone()
            if time.time()-revision["arrived"] < config["delay"]:
                return
            last = c.execute("SELECT state FROM jobs WHERE sha=%s AND action='publish' ORDER BY id DESC LIMIT 1",
                             (sha,)).fetchone()
            if last and last["state"] in ("failed","interrupted","review_required"):
                return
            jid = enqueue(c,sha,"publish","auto")
        else:
            jid = job["id"]
        return c.execute("""UPDATE jobs SET state='running',started=coalesce(started,%s),note='准备验证'
                            WHERE id=%s RETURNING *""",(time.time(),jid)).fetchone(),config


def finish(job,state,note):
    with db() as c:
        c.execute("UPDATE jobs SET state=%s,note=%s,finished=%s WHERE id=%s",
                  (state,note,job.get("finished"),job["id"]))
        if state=="success" and job["action"]!="check":
            c.execute("UPDATE revisions SET deployed=%s WHERE sha=%s",(time.time(),job["sha"]))
        if state!="queued":
            audit(c,"worker",f"#{job['id']} {state} · {note}")


def prune():
    with db() as c:
        config = settings(c,True)
        keep = {config["baseline"],config["head"],current()}
        keep.update(r["sha"] for r in c.execute("SELECT sha FROM jobs WHERE state IN ('queued','running')"))
        keep.update(r["sha"] for r in c.execute(
            "SELECT sha FROM revisions WHERE deployed IS NOT NULL ORDER BY deployed DESC LIMIT %s",(config["retain"],)))
        for row in c.execute("SELECT sha FROM revisions WHERE checksum IS NOT NULL"):
            sha = row["sha"]
            if sha in keep or not re.fullmatch(SHA,sha):
                continue
            directory = ROOT/"artifacts"/sha
            if directory.is_dir() and not directory.is_symlink():
                for path,_,_ in os.walk(directory):
                    os.chmod(path,0o700)
                shutil.rmtree(directory)
            for ext in (".git.json",".tar.gz"):
                (ROOT/"queue"/(sha+ext)).unlink(missing_ok=True)


def execute(job, config):
    sha, action, jid = job["sha"],job["action"],job["id"]
    def guard(*, verify_gate=True):
        if current() != job["base"] or frontend_identity(ROOT) != job["web"]:
            raise Superseded()
        if action in ("publish","check"):
            with db() as c:
                if verify_gate and action=="publish" and job.get("assessment"):
                    reason = allowed(c,job,ROOT)
                    if reason:
                        raise ReviewRequired(reason)
                if not eligible(settings(c),sha,job["actor"]=="auto"):
                    raise Superseded()
    def phase(text):
        job["phase"] = text
        print(time.strftime("%F %T"),text,flush=True)
        with db() as c:
            c.execute("UPDATE jobs SET note=%s WHERE id=%s",(text,jid))

    job["base"] = current()
    job["web"] = frontend_identity(ROOT)
    guard()
    if action!="check" and (ROOT/"artifacts"/sha).exists():
        if GATE.exists():
            raise Busy()
        idle()
    with db() as c:
        checksum = c.execute("SELECT checksum FROM revisions WHERE sha=%s",(sha,)).fetchone()["checksum"]
    if not (ROOT/"artifacts"/sha).exists():
        phase("编译并执行完整 CTest")
        subprocess.run([PYTHON,"-Bu",ROOT/"app/build.py",sha,checksum,str(config["jobs"])],
                       stdout=sys.stdout,stderr=subprocess.STDOUT,check=True)
    phase("核对提交、二进制和完整测试报告")
    count=validate(sha,checksum)
    print("CTest",count,"passed",flush=True)
    job["ctest"] = count
    phase("验证 Bridge、基础仿真与注册工作负载")
    sample = job["sample"] = verify_sample(ROOT,sha)
    baseline = None
    if job["base"] == sha:
        baseline = sample
    else:
        phase("对比在服版本与候选版本")
        try:
            baseline = verify_sample(ROOT,job["base"],log=False)
        except (OSError, ValueError, subprocess.SubprocessError):
            print("在服基线暂不可用，结果标为待审。")
    job["assessment"] = assess(ROOT,job["base"],sha,baseline,sample,job["web"])
    guard(verify_gate=False)
    blocked = job["assessment"]["state"] == "blocked"
    with db() as c:
        # Keep the last successful verification of a deployed rollback target.
        if blocked:
            c.execute("UPDATE revisions SET verified=NULL WHERE sha=%s AND deployed IS NULL",(sha,))
        else:
            c.execute("UPDATE revisions SET verified=%s WHERE sha=%s",(time.time(),sha))
    if blocked and action == "check":
        raise ReviewRequired("接口或前端依赖检查未通过，请查看任务详情")
    guard()
    if action!="check":
        phase("等待空闲并切换生产版本")
        publish(sha,guard)
    if blocked:
        return f"{count} 项测试通过，服务正常，目标版本存在兼容性差异"
    return f"{count} 项测试通过，仿真验证成功"+("，服务正常" if action!="check" else "")


def process(job,config):
    with (ROOT/"logs"/f"{job['id']}.log").open("a",buffering=1) as log, contextlib.redirect_stdout(log):
        print(job["action"],job["sha"])
        try:
            note=execute(job,config)
            state="success"
        except Superseded:
            state,note="skipped","提交已更新、同步超时或自动部署已暂停"
        except ReviewRequired as error:
            state,note="review_required",str(error)
        except Busy:
            state,note="queued","等待仿真、维护或备份结束"
        except Exception as error:
            traceback.print_exc(file=sys.stderr)
            state,note="failed",type(error).__name__+" · "+("恢复待重试" if PENDING.exists() else "发布流程已停止")
        print(note)
    if state != "queued":
        job["finished"] = time.time()
        try:
            persist_record(job,state,note,root=ROOT)
        except Exception:
            traceback.print_exc()
            note += " · 发布记录写入失败"
    finish(job,state,note)
    if state=="success":
        prune()
    elif state=="queued":
        time.sleep(45)


def track_frontend():
    # Record transitions once, including rollback. Coverage never authorizes a cutover.
    candidate = read(BASE/"current/candidate.json")
    live = candidate["backend_revision"]
    coverage = candidate.get("frontend_coverage",{})
    web = frontend_identity(ROOT)["release_identity"]
    with db() as c:
        previous = c.execute("SELECT live,web,coverage FROM frontend_coverage_events ORDER BY id DESC LIMIT 1").fetchone()
        if previous != dict(live=live,web=web,coverage=coverage):
            c.execute("INSERT INTO frontend_coverage_events(at,live,web,coverage) VALUES(%s,%s,%s,%s)",
                      (time.time(),live,web,json.dumps(coverage)))


def tick():
    recover()
    with db() as c:
        interrupted = c.execute("SELECT * FROM jobs WHERE state='running'").fetchall()
    for job in interrupted:
        # A crash can happen after the immutable record is linked but before the DB commit.
        record = read(ROOT/"records"/f"{job['id']}.json")
        if record:
            outcome = record["deployment"]
            state = outcome["state"]
            if state in ("verified","deployed","rolled_back","restarted"):
                state = "success"
            job["finished"] = outcome["finished"]
            finish(job,state,outcome["note"])
        else:
            job["finished"] = time.time()
            note = "进程中断，请核对当前版本"
            persist_record(job,"interrupted",note,root=ROOT)
            finish(job,"interrupted",note)
    work=claim()
    if work:
        process(*work)


if __name__ == "__main__":
    with (ROOT/"worker.lock").open("a") as handle:
        fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
        init()
        while True:
            try:
                tick()
                track_frontend()
            except Exception:
                traceback.print_exc()
            time.sleep(12)
