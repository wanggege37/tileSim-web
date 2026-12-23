"""Catalog selections, immutable previews and per-rank operation evidence."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from services import hardware, workloads


class HardwareTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        path = self.root / "docs/examples/dense_timing"
        path.mkdir(parents=True)
        self.devices = ["nvidia-a100-pcie-80gb", "nvidia-h100-sxm-80gb"]
        self.value = dict(devices=self.devices, dtype="float16", reserve_gb=4)
        self.template = dict(trace_provenance=dict(source_mode="synthetic_trace"),
                             requests=[dict(request_id="r")], runtime_config={},
                             dense_execution=dict(model_id="dense", element_bytes=2))
        topology = dict(topology=dict(devices=[dict(device_type="GPU", device_id=f"gpu{i}") for i in range(2)]))
        (path / "workload.json").write_text(json.dumps(self.template))
        (path / "topology.json").write_text(json.dumps(topology))
        self.catalog = self.root / "profiles/gpu_specs.v1.json"
        self.catalog.parent.mkdir()
        self.catalog.write_text(json.dumps(dict(schema_version="tilesim.gpu_specs.v1", entries=[
            dict(id=name, memory_budget_bytes=80_000_000_000, memory_bandwidth_GBps=1000,
                 dense_tensor_tflops=dict(float16=100, bfloat16=100), calibration_status="spec_only")
            for name in self.devices])))
        self.item = workloads.resource(self.root, "dense_timing")[0]

    def test_closed_options(self):
        for update in (dict(devices=[]), dict(devices=self.devices * 2), dict(devices=["unknown"]),
                       dict(reserve_gb=True), dict(reserve_gb=17), dict(reserve_gb=-1),
                       dict(dtype="float32"), dict(placements={})):
            with self.subTest(update=update), self.assertRaises(ValueError):
                hardware.validate(self.item, dict(self.value, **update))
        with self.assertRaises(ValueError):
            hardware.validate(dict(self.item, resource_id="online_dense"), self.value)
        solo = hardware.validate(self.item, dict(self.value, devices=self.devices[:1], reserve_gb=16))
        self.assertEqual(hardware.config(solo)["placements"], {})
        self.assertEqual(hardware.layout(self.template, solo)["runtime_config"]["default_participants"], ["gpu0"])

    def test_preview_binds_catalog_and_detaches_selection(self):
        backend = dict(backend_revision="test")
        body = dict(resource_id="dense_timing", sha256=self.item["sha256"], hardware=self.value)
        preview = workloads.preview(self.root, "owner", backend, "v", body, cli=None, package_root=None)
        key = {k: preview[k] for k in ("preview_id", "input_sha256")}
        request = dict(scenario_id="s1_des_example", workload_intake=key)
        preview["hardware"]["devices"].reverse()
        snap = workloads.resolve(self.root, "owner", backend, "v", request, package_root=None)
        self.assertEqual(snap["hardware"], self.value)
        self.catalog.write_bytes(self.catalog.read_bytes() + b" ")
        with self.assertRaises(workloads.StalePreview):
            workloads.resolve(self.root, "owner", backend, "v", request, package_root=None)
        self.catalog.unlink()
        self.assertNotIn("hardware_catalog", workloads.resource(self.root, "dense_timing")[0])

    def test_requires_matching_profiles_ranks_and_same_call(self):
        trace = hardware.layout(self.template, self.value)
        placements = {}
        receipts = []
        ops = []
        for i, model in enumerate(self.devices):
            endpoint = f"gpu{i}"
            profile = model + "::float16::spec::example"
            params = dict(profile_id=profile, copy_bandwidth_GBps=100, launch_overhead_ps=2000000,
                          peak_tflops=100, memory_bandwidth_GBps=1000, device_memory_bytes=76_000_000_000)
            placements[endpoint] = params
            receipts.append(dict(parameters=params, catalog_sha256=self.item["catalog_sha256"], spec=dict(id=model),
                                 runtime=hardware.RUNTIME, calibration_status="spec_only", reserved_memory_bytes=4_000_000_000))
            attrs = dict(profile_id=profile, placement_id=endpoint, tp_rank=str(i), operation_kind="layer_0::norm_qkv",
                         execution_phase="prefill", model_execution_call_id="one")
            ops.append(dict(attributes=attrs, resource_kind="device", state="completed",
                            start_time_ps=0, completion_time_ps=2**54 + i))
        trace["dense_execution"]["device_placements"] = placements
        resolution = dict(effective_placements=placements, default=receipts[0], placements=dict(gpu1=receipts[1]))
        result = hardware.project(self.item, self.value, trace, resolution, ops)
        self.assertEqual(result["devices"][1]["completion_time_ps"], 2**54 + 1)
        self.assertTrue(result["devices"][1]["finished_last"])
        with self.assertRaises(ValueError):
            hardware.project(self.item, dict(self.value, dtype="bfloat16"), trace, resolution, ops)
        for change in (dict(tp_rank="0"), dict(model_execution_call_id="two"), dict(profile_id="other")):
            corrupted = copy.deepcopy(ops)
            corrupted[1]["attributes"].update(change)
            with self.assertRaises(ValueError):
                hardware.project(self.item, self.value, trace, resolution, corrupted)
