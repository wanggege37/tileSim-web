"""Online previews bind all edits and only publish observed batches."""
import json
from pathlib import Path
import tempfile
import unittest

from services import online_policy, workloads


class OnlinePolicyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        examples = self.root / "docs/examples"
        (examples / "dense_timing").mkdir(parents=True)
        (examples / "dense_timing/topology.json").write_text('{"topology":{}}')
        (examples / "online_dense").mkdir()
        self.path = examples / "online_dense/workload.json"
        self.template = dict(
            engine_type="vllm", mode="dev", engine_semantic_version=online_policy.VERSIONS["native"],
            requested_features=online_policy.BASE_FEATURES, trace_provenance=dict(source_mode="synthetic_trace"),
            dense_execution=dict(model_id="test"), runtime_config=dict(kv_page_size_tokens=16,
                default_tp_degree=1, initial_kv_tokens=0),
            requests=[dict(request_id=rid, arrival_time_ps=0, prompt_tokens=16, decode_tokens=5) for rid in ("a", "b")])
        self.path.write_text(json.dumps(self.template))
        self.policy = dict(scheduler="mixed", max_active_requests=2, max_batch_size=2,
                           max_batch_tokens=24, kv_capacity_tokens=64, incremental_kv=True)
        self.backend = dict(backend_revision="test")
        self.resource = dict(resource_id="online_dense", sha256=workloads.sha(self.path.read_bytes()))

    def check(self, policy):
        return workloads.preview(self.root, "owner", self.backend, "v", dict(self.resource, online_policy=policy),
                                 cli=None, package_root=None)

    def resolve(self, receipt):
        key = {k: receipt[k] for k in ("input_sha256", "preview_id")}
        return workloads.resolve(self.root, "owner", self.backend, "v",
                                 dict(scenario_id="s1_des_example", workload_intake=key), package_root=None)

    def test_policy_is_bound_to_snapshot(self):
        first = self.check(self.policy)
        other = self.check(dict(self.policy, scheduler="fair"))
        self.assertNotEqual(first["input_sha256"], other["input_sha256"])
        with self.assertRaises(workloads.StalePreview):
            self.resolve(dict(first, input_sha256=other["input_sha256"]))
        first["online_policy"]["scheduler"] = "native"
        doc = json.loads(self.resolve(first)["files"]["workload.json"])
        self.assertEqual(doc["engine_semantic_version"], "vllm.v1.mixed_batch.v1")
        self.assertIn("mixed_batching", doc["requested_features"])
        self.assertEqual(doc["runtime_config"]["pressure_policy"], "tilesim.incremental_recompute.v1")
        self.assertEqual(doc["runtime_config"]["max_batch_tokens"], 24)
        self.assertNotIn("mixed_batching", json.loads(self.path.read_bytes())["requested_features"])

    def test_reject_unsupported_and_cross_mode_inputs(self):
        for override in (dict(scheduler="other"), dict(max_active_requests=1), dict(max_batch_tokens=True),
                         dict(kv_capacity_tokens=31), dict(incremental_kv=1), dict(runtime_replay={})):
            with self.subTest(override=override), self.assertRaises(ValueError):
                self.check(dict(self.policy, **override))
        for target, change in (("runtime_config", dict(prefill_decode_separation=True)),
                               ("dense_execution", dict(attention_window_tokens=8)),
                               ("request", dict(automatic_prefix_cache=True)),
                               ("request", dict(prefix_reuse_tokens=3)),
                               ("root", dict(runtime_replay={"batches": [1]}))):
            template = json.loads(self.path.read_bytes())
            obj = template if target == "root" else template["requests"][0] if target == "request" else template[target]
            obj.update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                online_policy.apply_policy(json.dumps(template), self.policy)

    def test_recompute_cannot_emit_extra_tokens_or_infer_members(self):
        version = online_policy.VERSIONS["mixed"]
        trace = dict(engine_semantic_version=version, requests=[dict(request_id="a", decode_tokens=1)])
        execution = dict(engine="vllm", version=version, semantic_profile_applied=True, batch_source="engine_selected")
        issue = dict(kind="batch_issue", request_id="", model_execution_call_id="call", batch_id="batch",
                     iteration_id="step", batch_request_ids=["a"], model_phase="prefill", event_time_ps=0,
                     detail="prefill_tokens=16;decode_tokens=0;max_batch_tokens=24")
        step = dict(kind="decode_step", request_id="a", model_execution_call_id="call", batch_id="batch",
                    iteration_id="step")
        attrs = dict(model_execution_call_id="call", batch_id="batch", iteration_id="step", recompute="false")
        operation = dict(resource_kind="device", state="completed", attributes=attrs)

        def audit(events):
            return online_policy.audit_schedule(self.policy, trace, execution, events, [operation])

        self.assertEqual(audit([issue, step])["rows"][0]["members"], ["a"])
        for events in ([issue], [issue, step, step], [dict(issue, batch_request_ids=[], request_id="a"), step],
                       [dict(issue, batch_request_ids=["a", "a"]), step], [issue, dict(step, request_id="b")],
                       [dict(issue, iteration_id="wrong"), step]):
            with self.assertRaises(ValueError):
                audit(events)
        attrs["recompute"] = "true"
        with self.assertRaises(ValueError):
            audit([issue, step])
