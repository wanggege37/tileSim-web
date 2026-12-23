"""Run against temporary tables on a single connection. No live DML or real cutover."""
from contextlib import contextmanager
import tempfile
from pathlib import Path
from unittest.mock import patch
import time

import control
import worker


def test():
    with tempfile.TemporaryDirectory() as tmp, control.db() as db:
        db.execute("SET LOCAL search_path=pg_temp")
        for table in ("settings","revisions","jobs","audit","release_reviews","frontend_coverage_events"):
            db.execute("CREATE TEMP TABLE "+table+" (LIKE manager."+table+" INCLUDING DEFAULTS)")
        for table in ("jobs","audit","release_reviews","frontend_coverage_events"):
            db.execute("ALTER TABLE "+table+" ALTER COLUMN id DROP DEFAULT")
            db.execute("ALTER TABLE "+table+" ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY")
        base,latest="a"*40,"b"*40
        db.execute("INSERT INTO settings(baseline,head,automatic,received) VALUES(%s,%s,true,%s)",(base,latest,time.time()))
        db.execute("INSERT INTO revisions(sha,arrived) VALUES(%s,%s)",(latest,time.time()))
        root=Path(tmp)/"manager"
        root.mkdir()
        (root/"logs").mkdir()
        (root/"artifacts"/latest).mkdir(parents=True)
        live=[base]

        @contextmanager
        def connect():
            yield db

        def deploy(sha,guard):
            guard()
            live[0]=sha

        with patch.multiple(worker,ROOT=root,db=connect,current=lambda:live[0],validate=lambda *args:175,
                            idle=lambda:None,recover=lambda:None,GATE=root/"gate",publish=deploy), \
                patch.object(worker,"frontend_identity",return_value={"release_identity":"web"}), \
                patch.object(worker,"assess",return_value={"state":"compatible","binding":"test"}), \
                patch.object(worker,"verify_sample",return_value={"sha":latest,"cases":{"s1_des_example":{},"pd_disaggregation_example":{}},"capabilities":{}}) as smoke:
            worker.tick()
            assert db.execute("SELECT 1 FROM jobs").fetchone() is None
            db.execute("UPDATE revisions SET arrived=arrived-70")
            worker.tick()
            worker.tick()
            assert live[0]==latest and smoke.call_count==2
            assert db.execute("SELECT actor,state FROM jobs").fetchall()==[dict(actor="auto",state="success")]
            from release_record import read, fingerprint
            record = read(root/"records/1.json")
            assert record["deployment"]["state"]=="deployed"
            review=dict(action="review",job_id=1,digest=fingerprint(record),area="指标",task="01",reason="已复核",
                        decision="accepted")
            with patch.object(control,"ROOT",root):
                for actor, req in [("viewer",review), ("admin",dict(review,digest="stale"))]:
                    try:
                        control.command(db,req,actor)
                    except ValueError:
                        pass
                    else:
                        raise AssertionError("Invalid review accepted")
                control.command(db,review,"admin")
                assert db.execute("SELECT decision FROM release_reviews").fetchone()["decision"]=="accepted"
            (root.parent/"current").mkdir()
            (root.parent/"current/candidate.json").write_text('{"backend_revision":"'+latest+'"}')
            with patch.object(worker,"BASE",root.parent):
                worker.track_frontend()
                worker.track_frontend()
                assert db.execute("SELECT count(*) AS n FROM frontend_coverage_events").fetchone()["n"]==1
                with patch.object(control,"ROOT",root):
                    (root/"accounts.json").write_text("{}")
                    import dashboard
                with patch.multiple(dashboard,BASE=root.parent,ROOT=root,db=connect,stats=lambda:{}):
                    assert dashboard.status("viewer")["jobs"][0]["followup"]=="accepted"
                db.execute("UPDATE jobs SET state='running'")
                worker.tick()
                assert db.execute("SELECT state FROM jobs").fetchone()["state"]=="success"
            # A known conflict stays blocked on manual retry. An approved review can
            # release exactly the assessed combination, including after a restart.
            live[0]=base
            with patch.object(worker,"assess",return_value={"state":"blocked","binding":"conflict"}):
                control.enqueue(db,latest,"publish","admin")
                worker.tick()
                assert live[0]==base
                assert db.execute("SELECT state FROM jobs WHERE id=2").fetchone()["state"]=="review_required"
                record = read(root/"records/2.json")
                with patch.object(control,"ROOT",root):
                    try:
                        control.command(db,dict(review,job_id=2,digest=fingerprint(record)),"admin")
                    except ValueError:
                        pass
                    else:
                        raise AssertionError("Blocked release accepted")
            with patch.object(worker,"assess",return_value={"state":"review_required","binding":"pending"}):
                control.enqueue(db,latest,"publish","admin")
                worker.tick()
                assert live[0]==base
                record = read(root/"records/3.json")
                with patch.object(control,"ROOT",root):
                    control.command(db,dict(review,job_id=3,digest=fingerprint(record)),"admin")
                control.enqueue(db,latest,"publish","admin")
                worker.tick()
                assert live[0]==latest
            with patch.object(worker,"assess",return_value={"state":"blocked","binding":"resources"}):
                verified = db.execute("SELECT verified FROM revisions WHERE sha=%s",(latest,)).fetchone()["verified"]
                assert verified
                jid = control.enqueue(db,latest,"check","admin")
                worker.tick()
                assert db.execute("SELECT state FROM jobs WHERE id=%s",(jid,)).fetchone()["state"]=="review_required"
                assert db.execute("SELECT verified FROM revisions WHERE sha=%s",(latest,)).fetchone()["verified"] == verified
                db.execute("UPDATE revisions SET deployed=NULL WHERE sha=%s",(latest,))
                control.enqueue(db,latest,"publish","auto")
                worker.tick()
                assert db.execute("SELECT verified FROM revisions WHERE sha=%s",(latest,)).fetchone()["verified"] is None
            control.receive(db,"blocked",dict(sha=base,parent=latest,branch="main"))
            cfg=control.settings(db)
            assert cfg["problem"] and not cfg["automatic"] and cfg["head"]==latest
            db.rollback()
    print("main debounce, auto publish, duplicate suppression and divergence pause OK")


if __name__=="__main__":
    test()
