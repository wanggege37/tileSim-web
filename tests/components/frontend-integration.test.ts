/** @vitest-environment jsdom */
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { GeneratedBridgeClient } from "../../src/contracts/generated/bridge-client";
import { comparableVersions } from "../../src/lib/run-version";
import FabricControls from "../../src/features/run-experiment/FabricControls.vue";
import MetricsView from "../../src/views/MetricsView.vue";
import { useDashboard } from "../../src/store/dashboard";

it("sends cancellation with the original binding and its own key", async () => {
  const request = vi.fn();
  const body = { run_id: "run-123", backend_identity: { source_revision: "abc" }, schema_set_revision: "sha256:test" };
  await new GeneratedBridgeClient({ request }).cancelRun(body.run_id, body, "cancel-0001");
  expect(request).toHaveBeenCalledWith("/runs/run-123/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "cancel-0001" },
    body: JSON.stringify(body),
  });
});

it("does not rank missing or mismatched versions", () => {
  const a = { backend_identity: { backend_revision: "12345678" } };
  expect(comparableVersions(a, {})).toBe("unknown");
  expect(comparableVersions(a, { backend_identity: { source_revision: "12345679" } })).toBe("different");
  expect(comparableVersions(a, a)).toBe("same");
});

it("updates only the selected binding and retains exact outage text", async () => {
  const topology = {
    domains: [
      { domain_id: "a", domain_type: "scale_up", module_binding: "generic_scale_up_des", member_devices: ["gpu0"] },
    ],
    module_bindings: [
      { module_name: "generic_scale_up_des", override_params: { latency_us: 3 } },
      { module_name: "other" },
    ],
    links: [{ link_id: "L0", domain_id: "a" }],
  };
  const wrapper = mount(FabricControls, {
    props: {
      enabled: true,
      modelValue: JSON.stringify({ topology }),
      "onUpdate:modelValue": (value: string) => wrapper.setProps({ modelValue: value }),
    },
  });
  await wrapper.findAll("select")[1].setValue("directed_link");
  await wrapper.findAll("select")[2].setValue("outage_link_id");
  await wrapper.findAll("select")[3].setValue("L0");
  await wrapper.findAll("input")[0].setValue("9007199254740993");
  const next = JSON.parse(wrapper.props("modelValue")).topology.module_bindings;
  expect(next[0].override_params).toMatchObject({
    latency_us: 3,
    contention_scope: "directed_link",
    outage_link_id: "L0",
    outage_begin_ps: "9007199254740993",
  });
  expect(next[1]).toEqual(topology.module_bindings[1]);
});

it("keeps zero, unknown alias and independent backpressure distinct", () => {
  const { applyBundle } = useDashboard();
  applyBundle({
    metrics: {
      summary: { request_count: 3 },
      request_metrics: [true, false, undefined].map((flag, i) => ({
        request_id: String(i),
        network_wait_ps: 8000000,
        collective_wait_ps: 6000000,
        noncollective_network_wait_ps: 4000000,
        network_wait_overlap_ps: 2000000,
        network_backpressure_ps: 0,
        network_backpressure_is_alias: flag,
      })),
    },
  });
  const rows = mount(MetricsView).findAll(".request-wait");
  expect(rows).toHaveLength(3);
  expect(rows[0].text()).toContain("同一指标");
  expect(rows[1].text()).toContain("通信反压等待");
  expect(rows[1].text()).not.toContain("关系未知");
  expect(rows[2].text()).toContain("关系未知");
});
