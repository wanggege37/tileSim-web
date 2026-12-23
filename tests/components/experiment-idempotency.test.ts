/** @vitest-environment jsdom */

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExperimentView from "../../src/views/ExperimentView.vue";
import { useDashboard } from "../../src/store/dashboard";

const dashboard = useDashboard();

function errorResponse(status: number, retryable: boolean, code = `http_${status}`, fieldPath: string | null = null) {
  return {
    ok: false,
    status,
    headers: { get: () => "application/json" },
    text: async () =>
      JSON.stringify({
        error: { code, message: "submission failed", field_path: fieldPath, retryable },
      }),
  };
}

beforeEach(() => {
  dashboard.clearExperimentSubmission();
  dashboard.state.bridge.available = true;
  vi.stubGlobal("crypto", { randomUUID: () => "component-retry-key" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("experiment idempotency state", () => {
  it("explains why submission is blocked and restores readiness when the gate clears", async () => {
    const wrapper = mount(ExperimentView, { props: { explorationLocked: true } });
    const button = wrapper.get("button.run-submit");
    const readiness = wrapper.get("#submit-readiness");
    expect(button.attributes("disabled")).toBeDefined();
    expect(readiness.text()).toBe("请先停止自动探索");
    dashboard.state.bridge.available = false;
    await wrapper.setProps({ explorationLocked: false });
    expect(readiness.text()).toBe("本地执行服务未连接");
    expect(button.attributes("disabled")).toBeDefined();
    dashboard.state.bridge.available = true;
    await flushPromises();
    expect(readiness.text()).toBe("可以提交");
    expect(button.attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("keeps the key after a retryable or ambiguous server response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(errorResponse(503, true)));
    const wrapper = mount(ExperimentView);

    await wrapper.find("button.run-submit").trigger("click");
    await flushPromises();

    expect(dashboard.state.experimentSubmission.idempotencyKey).toBe("run-component-retry-key");
    wrapper.unmount();
  });

  it("clears the key after a definitive validation response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(errorResponse(400, false)));
    const wrapper = mount(ExperimentView);

    await wrapper.find("button.run-submit").trigger("click");
    await flushPromises();

    expect(dashboard.state.experimentSubmission).toEqual({ payloadText: "", idempotencyKey: "", runId: "" });
    wrapper.unmount();
  });

  it("labels Trace-package inspect rejection as intake rejection without a run", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(errorResponse(422, false, "trace_package_inspect_nonzero_exit", "/trace_package_id")),
    );
    const wrapper = mount(ExperimentView);

    await wrapper.find("button.run-submit").trigger("click");
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain("输入在 intake 阶段被拒绝，尚未创建 run");
    expect(wrapper.get('[role="alert"]').text()).toContain("trace_package_inspect_nonzero_exit");
    expect(wrapper.get('[role="alert"]').text()).toContain("/trace_package_id");
    expect(wrapper.get('[role="alert"]').text()).toContain("没有运行状态或归因工件");
    wrapper.unmount();
  });
});

describe("experiment revision safety", () => {
  afterEach(() => {
    dashboard.state.bridge.connected = false;
    dashboard.state.bridge.checking = true;
    dashboard.state.bridge.manifest = null;
    sessionStorage.clear();
  });

  it("preserves edited documents when the schema changes and blocks stale submission", async () => {
    dashboard.state.bridge.manifest = { schema_set_revision: "sha256:v1" } as never;
    const wrapper = mount(ExperimentView);
    const editor = wrapper.findComponent({ name: "ExperimentInputPanel" });
    editor.vm.$emit("update:runtimeJson", '{"edited": true}');
    await flushPromises();
    dashboard.state.bridge.manifest = { schema_set_revision: "sha256:v2" } as never;
    await flushPromises();
    expect(editor.props("runtimeJson")).toBe('{"edited": true}');
    expect(editor.props("draftStale")).toBe(true);
    expect(wrapper.get("button.run-submit").attributes("disabled")).toBeDefined();
    wrapper.unmount();
  });

  it("never replaces an edited draft when a scenario disappears under the same schema", async () => {
    const catalog = dashboard.state.catalog;
    const original = catalog.scenarios;
    catalog.scenarios = [{ scenario_id: "s1_des_example" }];
    dashboard.state.bridge.manifest = { schema_set_revision: "sha256:v1" } as never;
    const wrapper = mount(ExperimentView);
    try {
      const editor = wrapper.findComponent({ name: "ExperimentInputPanel" });
      editor.vm.$emit("update:runtimeJson", '{"draft":true}');
      await flushPromises();
      catalog.scenarios = [{ scenario_id: "pd_disaggregation_example" }];
      await flushPromises();
      expect(editor.props("runtimeJson")).toBe('{"draft":true}');
      expect(editor.props("draftStale")).toBe(true);
      expect(wrapper.get("button.run-submit").attributes("disabled")).toBeDefined();
    } finally {
      wrapper.unmount();
      catalog.scenarios = original;
    }
  });

  it("does not create or allocate a retry key if the pre-submit probe fails", async () => {
    const fetch = vi.fn().mockResolvedValue(errorResponse(503, true));
    vi.stubGlobal("fetch", fetch);
    dashboard.state.bridge.manifest = { schema_set_revision: "sha256:v1" } as never;
    dashboard.state.bridge.connected = true;
    dashboard.state.bridge.checking = false;
    const wrapper = mount(ExperimentView);
    await wrapper.get(".experiment-identity-panel input").setValue("working copy");
    await wrapper.get("button.run-submit").trigger("click");
    await flushPromises();
    expect(fetch.mock.calls.some(([path]) => path.endsWith("/health"))).toBe(true);
    expect(fetch.mock.calls.some(([path]) => path.endsWith("/runs"))).toBe(false);
    expect(dashboard.state.experimentSubmission.idempotencyKey).toBe("");
    expect((wrapper.get(".experiment-identity-panel input").element as HTMLInputElement).value).toBe("working copy");
    wrapper.unmount();
  });
});
