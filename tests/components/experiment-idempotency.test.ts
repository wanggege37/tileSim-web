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

  it.each(["sse", "poll"])("keeps the %s failure, pointer and remedy visible until retry", async (transport) => {
    const run = {
      run_id: "run-bad",
      status: "failed",
      failure_code: "cli_nonzero_exit",
      cli_error_code: "invalid_request",
      cli_field_path: "/requests/2/request_id",
      cli_cause: "Duplicate request ID",
      cli_next_action: "Use a unique ID.",
      error: "Generic exit code",
    };
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/runs")) {
          attempt++;
          return Response.json({ run_id: run.run_id, status: "running" });
        }
        if (url.endsWith("/events")) {
          const body =
            transport === "sse"
              ? `id: 2\nevent: run\ndata: ${JSON.stringify(run)}\n\n`
              : "event: timeout\ndata: {}\n\n";
          return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
        }
        return Response.json(run);
      }),
    );
    const wrapper = mount(ExperimentView);
    await wrapper.get("button.run-submit").trigger("click");
    await vi.waitFor(() => expect(wrapper.get(".submit-failed").text()).toContain("Duplicate request ID"));
    expect(wrapper.get(".submit-failed").text()).toContain("/requests/2/request_id");
    expect(wrapper.get(".submit-failed").text()).toContain("Use a unique ID.");
    expect(wrapper.get(".submit-failed").text()).not.toContain("可以提交");
    expect(dashboard.state.experimentSubmission.runId).toBe("");
    expect(wrapper.get("button.run-submit").attributes("disabled")).toBeUndefined();
    await wrapper.get("button.run-submit").trigger("click");
    await vi.waitFor(() => expect(attempt).toBe(2));
    await flushPromises();
    wrapper.unmount();
  });

  it("keeps the run available to resume when only the status request failed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/runs") ? Response.json({ run_id: "run-existing", status: "running" }) : errorResponse(503, true),
      ),
    );
    const wrapper = mount(ExperimentView);
    await wrapper.get("button.run-submit").trigger("click");
    await vi.waitFor(() => expect(wrapper.get(".submit-failed").text()).toContain("暂时无法获取运行状态"));
    expect(dashboard.state.experimentSubmission.runId).toBe("run-existing");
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
