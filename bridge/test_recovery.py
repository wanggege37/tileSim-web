"""Admission and evidence checks for the registered recovery workload."""
import json
from pathlib import Path
import tempfile
import unittest

from services import recovery, workloads


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root / "docs/examples/rank_recovery"
        self.path.mkdir(parents=True)
        self.doc = dict(mode="replay", trace_provenance=dict(source_mode="synthetic_trace"),
                        dense_execution=dict(model_id="dense", explicit_rank_execution=True),
                        runtime_config=dict(default_participants=["gpu0", "gpu1"], default_tp_degree=2, max_batch_size=2),
                        requests=[dict(request_id=f"q{i}", arrival_time_ps=0, prompt_tokens=64+i, decode_tokens=3)
                                  for i in range(2)])
        self.top = dict(topology=dict(devices=[
            dict(device_id=f"gpu{i}", device_type="GPU", gpu_model="test-homogeneous") for i in range(3)]))
        (self.path / "workload.json").write_text(json.dumps(self.doc))
        self.topology = self.path / "topology.json"
        self.topology.write_text(json.dumps(self.top))
        self.item = workloads.resource(self.root, "rank_recovery")[0]
        self.profile = self.item["recovery_profile"]
        self.plan = dict(request_id="q1", mode="retry", failed_device="gpu1", after_output_tokens=2)
        self.backend = dict(backend_revision="sample")

    def preview(self, **kwargs):
        body = dict(resource_id="rank_recovery", sha256=self.item["sha256"], **kwargs)
        return workloads.preview(self.root, "user", self.backend, "rev", body, cli=None, package_root=None)

    def resolve(self, result, owner="user"):
        token = {key: result[key] for key in ("preview_id", "input_sha256")}
        return workloads.resolve(self.root, owner, self.backend, "rev",
                                 dict(scenario_id="s1_des_example", workload_intake=token), package_root=None)

    def test_optional_plan_is_frozen_and_account_bound(self):
        baseline = self.preview()
        self.assertNotIn("runtime_interruptions", json.loads(self.resolve(baseline)["files"]["workload.json"]))
        ticket = self.preview(recovery=self.plan)
        self.assertNotEqual(ticket["input_sha256"], baseline["input_sha256"])
        self.plan["request_id"] = "q0"
        ticket["recovery"]["mode"] = "retain"
        entry = json.loads(self.resolve(ticket)["files"]["workload.json"])["runtime_interruptions"][0]
        self.assertEqual(entry["request_id"], "q1")
        self.assertTrue(entry["rank_failover"]["weights_preloaded"])
        self.assertEqual(entry["rank_failover"]["standby_device"], "gpu2")
        self.assertEqual(entry["rank_failover"]["ready_after_ps"], 6000000)
        with self.assertRaises(workloads.StalePreview):
            self.resolve(ticket, "other")
        self.topology.write_bytes(self.topology.read_bytes() + b" ")
        with self.assertRaises(workloads.StalePreview):
            self.resolve(ticket)

    def test_invalid_selection_and_mismatched_spare(self):
        for change in (dict(request_id="x"), dict(mode="other"), dict(mode="retain"),
                       dict(failed_device="gpu2"), dict(standby_device="gpu0"), dict(weights_preloaded=False),
                       dict(after_output_tokens=True), dict(after_output_tokens=0), dict(after_output_tokens=3)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.preview(recovery=dict(self.plan, **change))
        with self.assertRaises(ValueError):
            recovery.validate(dict(self.item, resource_id="dense_timing"), self.plan)
        self.top["topology"]["devices"][2]["gpu_model"] = "another"
        self.topology.write_text(json.dumps(self.top))
        self.assertFalse(workloads.catalog(self.root, None))

    def test_only_takeover_injects_rank_failure(self):
        for mode in ("retain", "recompute"):
            plan = dict(mode=mode, request_id="q0", after_output_tokens=1)
            snap = self.resolve(self.preview(recovery=plan))
            entry = json.loads(snap["files"]["workload.json"])["runtime_interruptions"][0]
            self.assertNotIn("rank_failover", entry)
            self.assertEqual(entry["cache_policy"], mode)
        fast = recovery.interruption(self.profile, dict(self.plan, mode="first"))
        self.assertEqual(fast["rank_failover"]["ready_after_ps"], 0)

    def test_retired_rank_cannot_compute_or_forward_after_commit(self):
        def op(rank, device, start):
            return dict(resource_kind="device", state="completed", start_time_ps=start, completion_time_ps=start+1,
                        attributes=dict(tp_rank=str(rank), placement_id=device))
        ops = [op(0, "gpu0", 0), op(1, "gpu1", 0), op(0, "gpu0", 5), op(1, "gpu2", 5)]
        timeline = [dict(start_time_ps=0, finish_time_ps=1, actual_path=["gpu0", "gpu1"]),
                    dict(start_time_ps=5, finish_time_ps=6, actual_path=["gpu0", "gpu2"])]
        def check():
            return recovery.check_placement(dict(resource_operations=ops, fabric=dict(timeline=timeline)),
                                            self.profile, self.plan, 1, 5)
        self.assertEqual(check(), ["gpu0", "gpu2"])
        timeline[-1]["actual_path"].append("gpu1")
        with self.assertRaises(ValueError):
            check()
        timeline[-1]["actual_path"].pop()
        ops[-1] = op(1, "gpu1", 5)
        with self.assertRaises(ValueError):
            check()
        ops[-1] = op(1, "gpu2", 3)
        with self.assertRaises(ValueError):
            check()

    def test_projection_checks_each_output_and_committed_wait(self):
        plan = dict(request_id="q1", mode="retain", after_output_tokens=1)
        trace = dict(self.doc, runtime_interruptions=[recovery.interruption(self.profile, plan)])
        loss = 2**54 + 1
        resume = loss + self.profile["pause_ps"]
        events, ops, paths = [], [], []
        for i, when in enumerate([loss, resume+10, resume+20]):
            call = dict(batch_id=f"b{i}", iteration_id=f"i{i}", model_execution_call_id=f"c{i}")
            events.append(dict(call, kind="batch_issue", request_id="", batch_request_ids=["q0", "q1"]))
            paths.append(dict(start_time_ps=when-1, finish_time_ps=when, actual_path=["gpu0", "gpu1"]))
            for rank, rid in enumerate(["q0", "q1"]):
                events.append(dict(call, kind="decode_step", event_time_ps=when, request_id=rid))
                attrs = dict(call, tp_rank=str(rank), placement_id=f"gpu{rank}", recompute="false")
                ops.append(dict(resource_kind="device", state="completed", start_time_ps=when-1,
                                completion_time_ps=when, attributes=attrs))
        metrics = []
        for rid in ["q0", "q1"]:
            ops.append(dict(resource_kind="kv_cache", operation_kind="release", completion_time_ps=resume+20,
                            attributes=dict(request_id=rid)))
            events.append(dict(kind="complete", request_id=rid))
            metrics.append(dict(request_id=rid, status="completed", decode_step_count=3))
        control = dict(event_kind="runtime_resume", subject_id="q1", event_time_ps=resume)
        evidence = dict(des_events=[control], resource_operations=ops, fabric=dict(timeline=paths))
        wait = dict(cause_code="runtime_preemption_wait", start_time_ps=loss, end_time_ps=resume)
        report = dict(requests=[dict(explained_entity=dict(id="q1"), cause_chain=[wait])], evidence=evidence)

        def project():
            return recovery.project(self.profile, plan, trace, events, report, metrics)

        result = project()
        self.assertEqual(result["affected"], ["q1"])
        self.assertEqual([row["time_ps"] for row in result["rows"]], [loss, resume, resume+10])
        self.assertEqual(result["outputs"], {"q0": 3, "q1": 3})
        events.insert(2, events[1])
        with self.assertRaises(ValueError):
            project()
        events.pop(2)
        control["event_time_ps"] += 1
        with self.assertRaises(ValueError):
            project()
        control["event_time_ps"] = resume
        wait["start_time_ps"] -= 1
        with self.assertRaises(ValueError):
            project()
