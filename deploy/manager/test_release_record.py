import copy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import relay
import release_record as rr


BASE, HEAD = "a"*40, "b"*40
CASE = "s1_des_example"


def sample(sha):
    return dict(sha=sha, capabilities={"gpu": True},
                web_checks=dict(features=dict.fromkeys(rr.REQUIRED_FEATURES, True),
                                workloads=dict.fromkeys(rr.REQUIRED_WORKLOADS, "passed")),
                cases={name: dict(fields={"wait": ["int"]}, requests=3, artifacts=["metrics"])
                       for name in rr.SCENARIOS})


class ReleaseRecordTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)/"manager"
        self.web = self.root.parent/"current"
        self.web.mkdir()
        self.web.joinpath("candidate.json").write_text(json.dumps(dict(
            backend_revision=BASE, web_source="working_tree", schema_set_revision="v1")))
        self.sums = self.web/"SHA256SUMS"
        self.sums.write_text("a  dist/app.js\nb  bridge/server.py\nc  candidate.json\n")
        for folder in ("queue","logs"):
            (self.root/folder).mkdir(parents=True)
        self.old, self.new = (self.root/"artifacts"/sha/"backend" for sha in (BASE,HEAD))
        for src in (self.old,self.new):
            (src/"src/apps").mkdir(parents=True)
            (src/"src/apps/TileSimCLI.cpp").write_text('if(command == "run") get_arg(argc, argv, "--old");')
        self.meta = self.root/"queue"/(HEAD+".git.json")
        self.meta.write_text(json.dumps(dict(previous_revision=BASE, commits=[{"sha":"c"*40},{"sha":HEAD}])))
        self.before, self.after = sample(BASE), sample(HEAD)
        self.job = dict(id=1,sha=HEAD,base=BASE,actor="auto",action="publish")

    def assess(self):
        return rr.assess(self.root,BASE,HEAD,self.before,self.after,rr.frontend_identity(self.root))

    def test_real_paths_override_relay_and_web_identity_ignores_wrapper(self):
        (self.new/"README.md").write_text("updated")
        result = self.assess()
        self.assertEqual(result["state"],"compatible")
        self.assertEqual(len(result["commits"]),2)
        self.assertEqual(result["changed_paths"][0]["path"],"README.md")
        self.sums.write_text("b  bridge/server.py\na  dist/app.js\nx  candidate.json\n")
        self.assertEqual(result["binding"],self.assess()["binding"])
        self.sums.write_text("b  bridge/server.py\nx  dist/app.js\n")
        self.assertNotEqual(result["binding"],self.assess()["binding"])

    def test_physical_pd_requires_real_probe_and_review(self):
        path = self.new / "deploy/web-contract.json"
        path.parent.mkdir()
        caps = {"dense_pd_handoff":"v1"}
        path.write_text(json.dumps(dict(schema_version="tilesim.web-contract.v1", fields={}, capabilities=caps)))
        self.assertEqual(self.assess()["state"],"blocked")
        self.after["web_checks"].update(declared=caps)
        self.after["web_checks"]["workloads"]["dense_pd_handoff"]="passed"
        self.assertEqual(self.assess()["state"],"review_required")
        (self.old/"deploy").mkdir()
        (self.old/"deploy/web-contract.json").write_bytes(path.read_bytes())
        path.unlink()
        self.assertEqual(self.assess()["state"],"blocked")

    def test_web_checks_are_required_even_without_a_backend_diff(self):
        for key in ("features", "workloads"):
            for value in (None, False, "failed", "disabled", "missing_or_invalid"):
                after = copy.deepcopy(self.after)
                rows = after["web_checks"][key]
                name = next(iter(rows))
                if value is None:
                    del rows[name]
                else:
                    rows[name] = value
                result = rr.assess(self.root, HEAD, HEAD, after, after, rr.frontend_identity(self.root))
                self.assertEqual(result["state"], "blocked")
                self.assertIn(name, result["reason"])
                self.assertTrue(rr.allowed(None, dict(self.job, assessment=result), self.root))
        del self.after["web_checks"]
        self.assertEqual(self.assess()["state"], "blocked")

    def test_web_checks_upgrade_and_history(self):
        self.before["web_checks"]["features"]["workload_intake"] = False
        self.before["web_checks"]["workloads"]["online_dense"] = "missing_or_invalid"
        result = self.assess()
        self.assertEqual(result["state"], "review_required")
        self.assertIn("/web_checks/workloads/online_dense", [x["path"] for x in result["capability_changes"]])
        record = rr.build_record(dict(self.job, sample=self.after, assessment=result), "success", "ok", self.root)
        self.assertEqual(record["validation"]["web_checks"], self.after["web_checks"])

    def test_rename_binary_removal(self):
        (self.old/"network.dat").write_bytes(b"\0")
        (self.new/"new.dat").write_bytes(b"\0")
        (self.old/"file").write_text("gone")
        result = self.assess()
        self.assertEqual(result["state"],"review_required")
        self.assertIn("拓扑与互联",result["areas"])
        removed, renamed = result["changed_paths"]
        self.assertEqual(removed["status"],"removed")
        self.assertTrue(renamed["binary"])
        self.assertEqual(renamed["previous_path"],"network.dat")

    def test_cli_optional_and_changed(self):
        cli = self.new/"src/apps/TileSimCLI.cpp"
        cli.write_text(cli.read_text()+' get_arg(argc, argv, "--new");')
        self.assertEqual(self.assess()["state"],"compatible_with_new_optional_capability")
        cli.write_text('if(command == "run") {}')
        self.assertEqual(self.assess()["state"],"review_required")

    def test_fields_and_capabilities(self):
        fields = self.after["cases"][CASE]["fields"]
        fields["extra"] = ["str"]
        self.assertEqual(self.assess()["state"],"compatible_with_new_optional_capability")
        fields["wait"] = ["bool"]
        self.assertEqual(self.assess()["state"],"blocked")
        del fields["wait"]
        self.assertEqual(self.assess()["state"],"blocked")
        self.assertTrue(rr.capability_diff(True,1))
        self.assertEqual(rr.capability_diff({"a/b":1},{})[0]["path"],"/a~1b")

    def test_semantics(self):
        field = dict(type="uint64",unit="ps",required=True,default=0,enum=[0,1])
        def declare(folder, value):
            (folder/"deploy").mkdir(exist_ok=True)
            (folder/"deploy/web-contract.json").write_text(json.dumps(
                dict(schema_version="tilesim.web-contract.v1",fields={"wait":value})))
        declare(self.new,field)
        self.assertEqual(self.assess()["state"],"review_required")
        declare(self.old,field)
        for key,value in (("unit","ms"),("enum",[0,2]),("default",1),("type","string")):
            declare(self.new,dict(field,**{key:value}))
            self.assertEqual(self.assess()["state"],"blocked")

    def test_incomplete_history_and_missing_baseline(self):
        self.meta.write_text(json.dumps(dict(previous_revision="c"*40,commits=[{"sha":HEAD}])))
        self.assertFalse(self.assess()["complete"])
        self.old.rename(self.old.parent/"missing")
        self.before = None
        result = self.assess()
        self.assertEqual(result["state"],"review_required")
        self.assertIsNone(result["changed_paths"])
        self.assertEqual(result["comparison"],"baseline_unavailable")

    @patch("release_record.subprocess.run")
    def test_sample_must_match_both_scenarios(self, run):
        wrong = copy.deepcopy(self.after)
        del wrong["cases"][CASE]
        for evidence in ([], [wrong], [self.before], [self.after,self.after], [self.after]):
            text = "\n".join("::evidence "+json.dumps(x) for x in evidence)
            run.return_value = subprocess.CompletedProcess([],0,text)
            if evidence==[self.after]:
                self.assertEqual(rr.verify_sample(self.root,HEAD),self.after)
            else:
                with self.assertRaises(ValueError):
                    rr.verify_sample(self.root,HEAD)

    def test_declaration_must_match_sample(self):
        (self.new/"deploy").mkdir()
        (self.new/"deploy/web-contract.json").write_text(json.dumps(dict(
            schema_version="tilesim.web-contract.v1",fields={"metrics.request_metrics[].wait":
            dict(type="boolean",required=True)})))
        self.assertEqual(self.assess()["state"],"blocked")

    def test_followup_is_derived_from_live_coverage_and_reopens_on_rollback(self):
        record = rr.build_record(dict(self.job,assessment=self.assess()),"success","ok",self.root)
        review = dict(decision="changes_required",task="task-1")
        coverage = dict(backend_revision=HEAD,capability_revision=record["compatibility"]["capability_revision"],
                        tasks=["task-1"],tests=["test-1"])
        self.assertEqual(rr.followup(record,review,HEAD,coverage),"covered")
        for live, value in ((BASE,coverage),(HEAD,dict(coverage,tests=[])),(HEAD,dict(coverage,tasks=["task-2"])),
                            (HEAD,dict(coverage,capability_revision="wrong"))):
            self.assertEqual(rr.followup(record,review,live,value),"changes_required")

    def test_gate(self):
        conn = Mock()
        decision = conn.execute.return_value.fetchone
        decision.return_value = None
        self.job["assessment"] = {"binding":"exact","state":"review_required"}
        gate = lambda: rr.allowed(conn,self.job,self.root)
        self.assertFalse(gate())
        (self.root/"enforce-review").touch()
        self.assertTrue(gate())
        self.job["actor"]="admin"
        self.assertTrue(gate())
        decision.return_value={"decision":"accepted"}
        self.assertFalse(gate())
        conn.execute.assert_called_with(unittest.mock.ANY,("exact",))
        self.job["assessment"]["state"]="blocked"
        self.assertTrue(gate())
        self.job["assessment"]["state"]="compatible"
        decision.return_value={"decision":"changes_required"}
        self.assertTrue(gate())

    def test_failure_retry_and_action_records(self):
        (self.root/"logs/1.log").write_text("CTest 175 passed\n::smoke one\n::smoke two\n")
        (self.new.parent/"verified-backend.json").write_text("{")
        failed = rr.persist_record(self.job,"failed","stopped",self.root)
        self.assertIsNone(failed["validation"]["ctest"]["passed"])
        self.assertEqual(failed["validation"]["simulation_smoke"]["state"],"incomplete")
        self.assertEqual(failed["deployment"]["live"],BASE)
        with self.assertRaises(FileExistsError):
            rr.persist_record(self.job,"success","duplicate",self.root)
        for jid,(action,state) in enumerate(rr.SUCCESS.items(),2):
            record = rr.persist_record(dict(self.job,id=jid,action=action,sample=self.after,ctest=175),
                                       "success","ok",self.root)
            self.assertEqual(record["deployment"]["state"],state)
            self.assertEqual(record["validation"]["simulation_smoke"]["state"],"passed")
        self.assertEqual(rr.read(self.root/"records/1.json"),failed)

    @patch("relay.api")
    def test_paginated_compare_and_trees(self, api):
        def page(sha):
            return dict(status="ahead",ahead_by=2,commits=[dict(sha=sha,commit=dict(
                message="summary\nbody",author=dict(name="name"),committer=dict(date="time")))])
        api.side_effect=[page("c"*40),page(HEAD)]
        self.assertEqual(len(relay.commits_between(BASE,HEAD)),2)
        self.assertIn("page=2",api.call_args.args[0])
        empty = dict(tree=[],truncated=False)
        tree = dict(tree=[dict(type="tree"),dict(type="commit",path="lib",sha=HEAD,mode="160000")],truncated=False)
        self.assertEqual(relay.tree_changes(empty,tree),[dict(path="lib",status="added")])
        with self.assertRaises(ValueError):
            relay.tree_changes(empty,dict(tree,truncated=True))


if __name__=="__main__":
    unittest.main()
