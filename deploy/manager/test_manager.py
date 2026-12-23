"""Isolated transaction and policy tests. No systemd, HTTP, SSH or DB side effects."""
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import switch as cut
from worker import eligible
from build import verify_tests, seal, relocate


class Cutover(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        tx = base / "transactions"
        (base/"current").mkdir()
        (base/"live").mkdir()
        (base/"backups/live").mkdir(parents=True)
        (base/"current/id").write_text("old")
        (base/cut.MANIFEST).write_text("old")
        (base/"current").chmod(0o500)
        self.addCleanup(lambda: (base/"current").chmod(0o700))
        patches = patch.multiple(cut,BASE=base,TX=tx,PENDING=base/"pending",GATE=base/"live/maintenance",
            ENV=base/"live/backend.env",service=lambda op:None,ready=lambda:None,run=lambda *a:b"",
            request=lambda *a,**k:None,idle=lambda:[1],counts=lambda:[1],backup=lambda:None,stage=self.stage)
        patches.start()
        self.addCleanup(patches.stop)
        delay=patch.object(cut.time,"sleep")
        delay.start()
        self.addCleanup(delay.stop)

    def stage(self,tx,sha):
        (tx/"next").mkdir()
        (tx/"next/id").write_text("new")
        (tx/"next").chmod(0o500)
        (tx/"new.json").write_text("new")
        (tx/"new.env").write_text("new")
        (tx/"old.json").write_text("old")
        if cut.ENV.exists():
            (tx/"old.env").write_bytes(cut.ENV.read_bytes())

    def assert_version(self,value):
        self.assertEqual((cut.BASE/"current/id").read_text(),value)
        self.assertEqual((cut.BASE/cut.MANIFEST).read_text(),value)
        self.assertEqual((cut.BASE/"current").stat().st_mode & 0o777, 0o500)
        self.assertFalse(cut.PENDING.exists())
        self.assertFalse(cut.GATE.exists())

    def test_ok(self):
        with patch.object(cut,"probe"):
            cut.publish("new",lambda:None)
        self.assert_version("new")
        self.assertEqual(cut.ENV.read_text(),"new")

    def test_failed_probe_reverts_first_deploy(self):
        with patch.object(cut,"probe",side_effect=RuntimeError), self.assertRaises(RuntimeError):
            cut.publish("new",lambda:None)
        self.assert_version("old")
        self.assertFalse(cut.ENV.exists())

    def test_crash_recovery(self):
        cut.ENV.write_text("old")
        tx = cut.TX/"release-crash"
        tx.mkdir(parents=True)
        self.stage(tx,"new")
        cut.GATE.touch()
        cut.PENDING.write_text(str(tx))
        cut.swap(tx)
        cut.recover()
        cut.recover()
        self.assert_version("old")
        self.assertEqual(cut.ENV.read_text(),"old")

    def test_busy(self):
        with patch.object(cut,"idle",side_effect=cut.Busy), self.assertRaises(cut.Busy):
            cut.publish("new",lambda:None)
        self.assert_version("old")

    def test_policy_changed_after_backup(self):
        with self.assertRaises(StopIteration):
            cut.publish("new",iter([1,2]).__next__)
        self.assert_version("old")

    def test_existing_maintenance(self):
        cut.GATE.touch()
        with self.assertRaises(cut.Busy):
            cut.publish("new",lambda:None)
        self.assertTrue(cut.GATE.exists())


class Validation(unittest.TestCase):
    def test_policy(self):
        cfg=dict(head="updated",problem="",received=time.time(),automatic=True)
        self.assertTrue(eligible(cfg,"updated",True))
        self.assertFalse(eligible(cfg,"earlier",True))
        self.assertFalse(eligible(dict(cfg,received=0),"updated",True))
        self.assertFalse(eligible(dict(cfg,problem="diverged"),"updated",False))
        self.assertFalse(eligible(dict(cfg,automatic=False),"updated",True))
        self.assertTrue(eligible(dict(cfg,automatic=False),"updated",False))

    def test_archive_sealed_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "builds/tmp/release"
            dst = root / "artifacts" / ("b" * 40)
            src.mkdir(parents=True)
            dst.parent.mkdir()
            (src / "TileSimCLI").touch(mode=0o700)
            (src / "ctest.xml").write_text("report")
            seal(src)
            relocate(src, dst)
            self.assertFalse(src.exists())
            self.assertEqual(dst.stat().st_mode & 0o777, 0o500)
            self.assertEqual((dst / "TileSimCLI").stat().st_mode & 0o777, 0o500)
            self.assertEqual((dst / "ctest.xml").stat().st_mode & 0o777, 0o400)

    def test_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            base,other=Path(tmp)/"base",Path(tmp)/"other"
            row='<testcase name="test" status="run"/>'
            base.write_text("<testsuite>"+row+"</testsuite>")
            for text in ["",row+row,row.replace("/>","><skipped/></testcase>"),row.replace("run","disabled")]:
                other.write_text("<testsuite>"+text+"</testsuite>")
                with self.assertRaises(ValueError):
                    verify_tests(other,base)


if __name__=="__main__":
    unittest.main()
