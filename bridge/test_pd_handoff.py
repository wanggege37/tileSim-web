"""Admission, identity, byte conservation and cross-report timing regression."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from services import pd_handoff as pd, workloads


class PhysicalHandoff(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root / "docs/examples" / pd.NAME
        self.path.mkdir(parents=True)
        (self.root / "deploy").mkdir()
        (self.root / "deploy/web-contract.json").write_text(json.dumps({"capabilities": {pd.NAME: "v1"}}))
        devices = ["gpu0", "gpu1", "gpu2", "gpu3"]
        self.topology = self.path / "topology.json"
        self.topology.write_text(json.dumps(dict(topology=dict(devices=[
            dict(device_type="GPU", device_id=k) for k in devices]))))
        self.trace = dict(trace_provenance=dict(source_mode="synthetic_trace"), mode="replay",
            engine_type="vllm", engine_semantic_version="vllm.0.6.tilesim_pd.v1",
            requested_features=["disaggregated_serving"],
            runtime_config=dict(prefill_decode_separation=True, default_tp_degree=2, default_participants=devices[:2]),
            dense_execution=dict(model_id="dense", explicit_rank_execution=True, pd_decode_devices=devices[2:],
                pd_prefill_device="gpu0", pd_decode_device="gpu2",
                device_placements={x:dict(kv_capacity_bytes=17408) for x in devices}),
            requests=[dict(request_id=k, kv_handoff_id=k, disaggregation_group_id=k) for k in ("a","b")])
        (self.path / "workload.json").write_text(json.dumps(self.trace))
        self.item = workloads.catalog(self.root, None)[0]
        self.body = dict(resource_id=pd.NAME, sha256=self.item["sha256"], pd_handoff=dict(layout_id="tp2_to_tp2"))
        self.args = self.root, ("user","workspace"), dict(backend_revision="test"), "schema"

    def preview(self, **options):
        return workloads.preview(*self.args, {**self.body, **options}, cli=None, package_root=None)

    def test_bounded_and_exclusive(self):
        for size in (True, None, 0, -1, 1, 4096.0, "4096", 65537, 2**53):
            with self.assertRaises(ValueError):
                self.preview(pd_handoff=dict(layout_id="tp2_to_tp2", chunk_bytes=size))
        for options in (dict(pd_handoff=None), dict(pd_handoff=dict(layout_id="other")),
                        dict(report_mode="request_metrics_only"), dict(hardware={}), dict(recovery={})):
            with self.assertRaises(ValueError):
                self.preview(**options)
        with patch.dict("os.environ", {"TILESIM_DISABLE_DENSE_PD_HANDOFF":"1"}):
            self.assertEqual(workloads.catalog(self.root, None), [])

    def test_ticket_and_materialization(self):
        hashes = set()
        for layout in ("tp1_to_tp1", "tp2_to_tp2"):
            for size in (None,4096,6000):
                option = dict(layout_id=layout)
                if size:
                    option.update(chunk_bytes=size)
                result = self.preview(pd_handoff=option)
                key = {k:result[k] for k in ("preview_id", "input_sha256")}
                hashes.add(key["input_sha256"])
                request = dict(scenario_id="s1_des_example", workload_intake=key)
                snapshot = workloads.resolve(*self.args, request, package_root=None)
                actual = json.loads(snapshot["files"]["workload.json"])
                dense = actual["dense_execution"]
                self.assertEqual(dense.get("pd_handoff_chunk_bytes"), size)
                self.assertEqual("pd_handoff_chunk_bytes" in dense, bool(size))
                self.assertEqual(actual["runtime_config"]["default_tp_degree"], 1 if layout.startswith("tp1") else 2)
        self.assertEqual(len(hashes), 6)
        self.topology.write_text(self.topology.read_text()+" ")
        with self.assertRaises(workloads.StalePreview):
            workloads.resolve(*self.args,request,package_root=None)

    def test_evidence_rejects_corruption(self):
        trace = dict(runtime_config=dict(default_participants=["gpu0"]), dense_execution=dict(pd_decode_device="gpu2"),
                     requests=[dict(request_id="a")])
        flow = dict(phase_id="phase", request_id="a", release_time_ps=1,start_time_ps=2,finish_time_ps=5,
            resource_annotations=dict(source_module="kv_cache", transfer_kind="pd_kv_handoff",
                transfer_purpose="pd_handoff", not_s5_collective="true", source_device_id="gpu0",
                destination_device_id="gpu2",pd_handoff_id="op", bytes="16384"))
        reports = {"metrics.json":dict(request_metrics=[dict(request_id="a",kv_bytes_migrated=16384,
                    kv_pd_handoff_wait_ps=4)],system_summary=dict(pd_disaggregation=dict(handoff_record_count=1,
                    handoff_ready_event_count=1,dominant_handoff_phase_id="phase",dominant_handoff_request_id="a"),
                    phase_fabric_contributions=[dict(phase_id="phase",request_id="a",pd_handoff_id="op",
                        transfer_kind="pd_kv_handoff",not_s5_collective=True,record_count=1)])),
            "execution-replay.json":dict(fabric=dict(timeline=[flow])),
            "runtime.json":dict(events=[dict(request_id="a",kind="kv_handoff_ready",event_time_ps=5)]),
            "evidence.json":dict(evidence=dict(resource_operations=[dict(resource_kind="device",
                start_time_ps=5, attributes=dict(execution_phase="decode", data_request_id="a"))]))}
        def project(data):
            return pd.project(lambda name: json.dumps(dict(data[name],run_id="run")).encode(),trace,trace,
                              dict(layout_id="tp1_to_tp1"),"run")
        self.assertEqual(project(reports)["requests"][0]["ready_ps"],5)
        for mutate in (lambda d:d["runtime.json"]["events"].extend(d["runtime.json"]["events"][:]),
                       lambda d:d["execution-replay.json"]["fabric"]["timeline"].clear(),
                       lambda d:d["execution-replay.json"]["fabric"]["timeline"][0]["resource_annotations"].update(bytes="0"),
                       lambda d:d["evidence.json"]["evidence"]["resource_operations"][0].update(start_time_ps=4),
                       lambda d:d["metrics.json"]["system_summary"]["pd_disaggregation"].update(handoff_record_count=0)):
            corrupted=copy.deepcopy(reports)
            mutate(corrupted)
            with self.assertRaises((ValueError,KeyError)):
                project(corrupted)
