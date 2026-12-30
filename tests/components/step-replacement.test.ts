// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "../fixtures/operator-execution.json";
import { StepReplacementPanel } from "../../src/features/kernel-authoring";
import { bridgeApi } from "../../src/lib/api";
import { queryClient } from "../../src/lib/query-client";

const clients: QueryClient[] = [];
afterEach(() => {
  clients.forEach((client) => client.clear());
  queryClient.clear();
  vi.restoreAllMocks();
});

const standardRuntime = {
  policy: { initial_kv_tokens: 256 },
  requests: [
    {
      request_id: "req_prefill_0",
      phase: "prefill",
      model_id: "cpu-dense-2layer",
      prompt_tokens: 16,
      decode_tokens: 0,
      message_size_bytes: 128,
      participants: ["gpu0"],
    },
  ],
};
type RuntimeInput = typeof standardRuntime & {
  dense_execution?: Record<string, unknown>;
};

async function panel(runtime: RuntimeInput = standardRuntime, withModelCatalog = false) {
  const descriptor = {
    schema_version: "tilesim.bridge.operator_execution.v1",
    schema_set_revision: "test",
    backend_identity: { versions_match: true, source_revision: "native-fixture" },
    modes: Object.fromEntries(
      ["kernel_strategy", "tilelang_source", "execution_partition"].map((key) => [
        key,
        {
          status: "available",
          reason: "test-native-admission",
          ...(key === "kernel_strategy" ? { layered_memory_preset: "cpu-prefill-qkv-v1" } : {}),
        },
      ]),
    ),
    ...fixture,
  } as Record<string, unknown>;
  if (withModelCatalog) {
    const qwenDense = { ...fixture.examples.kernel_strategy.dense_execution, model_id: "qwen2.5-math-7b-instruct" };
    const qwenExamples = Object.fromEntries(
      Object.entries(fixture.examples).map(([mode, example]) => [mode, { ...example, dense_execution: qwenDense }]),
    );
    const qwenCustom = structuredClone(fixture.custom_inputs) as typeof fixture.custom_inputs & {
      runtime_trace: typeof fixture.custom_inputs.runtime_trace & { dense_execution?: typeof qwenDense };
    };
    qwenCustom.runtime_trace.requests[0].model_id = "qwen2.5-math-7b-instruct";
    qwenCustom.runtime_trace.dense_execution = qwenDense;
    descriptor.model_catalog = {
      "qwen2.5-math-7b-instruct": {
        status: "available",
        reason: "test",
        dense_execution: qwenDense,
        examples: qwenExamples,
        custom_inputs: qwenCustom,
        authoring: fixture.authoring,
      },
    };
  }
  vi.spyOn(bridgeApi, "operatorExecution").mockResolvedValue(descriptor as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = mount(StepReplacementPanel, {
    props: {
      backendIdentity: "native-fixture",
      revision: "test",
      request: null,
      runtimeJson: JSON.stringify(runtime),
      topologyJson: JSON.stringify(fixture.custom_inputs.topology),
      scenarioId: "s1_des_example",
      fidelity: "des",
    },
    global: { plugins: [[VueQueryPlugin, { queryClient: client }]] },
  });
  const details = wrapper.get("details").element as HTMLDetailsElement;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  await flushPromises();
  return wrapper;
}

describe("step replacement window", () => {
  it("loads the memory example only on request and preserves edits across collapse", async () => {
    const w = await panel();
    await w.get('[data-operation="norm_qkv"]').trigger("click");
    await w.get('input[value="kernel_strategy"]').setValue();
    expect(w.find(".memory-options").exists()).toBe(false);
    expect(w.emitted("applyExample")).toBeUndefined();
    await w
      .findAll("button")
      .find((b) => b.text().includes("用分层访存示例"))!
      .trigger("click");
    const custom = w.emitted("applyExample")![0][0] as typeof fixture.custom_inputs;
    await w.setProps({ runtimeJson: JSON.stringify(custom.runtime_trace) });
    await w.get('[data-operation="norm_qkv"]').trigger("click");
    await w.get('input[value="kernel_strategy"]').setValue();
    await w.get(".memory-options select").setValue("warm");
    const details = w.get("details").element as HTMLDetailsElement;
    for (const open of [false, true]) {
      details.open = open;
      details.dispatchEvent(new Event("toggle"));
      await flushPromises();
    }
    expect((w.get(".memory-options select").element as HTMLSelectElement).value).toBe("warm");
    w.unmount();
  });

  it("publishes an idle execution source until a replacement is selected", async () => {
    const wrapper = await panel();
    const last = wrapper.emitted("change")?.at(-1);
    expect(last?.[0]).toBeNull();
    expect(last?.[1]).toBe(true);
    wrapper.unmount();
  });

  it("does not show the cpu fixture flow for another selected model", async () => {
    const wrapper = await panel({
      ...standardRuntime,
      requests: standardRuntime.requests.map((request) => ({ ...request, model_id: "qwen3-0.6b" })),
    });
    expect(wrapper.find("[data-model-binding-warning]").text()).toContain("qwen3-0.6b");
    expect(wrapper.findAll(".step-flow__node")).toHaveLength(0);
    wrapper.unmount();
  });

  it("shows the model-specific Bridge flow when it is published", async () => {
    const wrapper = await panel(
      {
        ...standardRuntime,
        dense_execution: fixture.examples.kernel_strategy.dense_execution,
        requests: standardRuntime.requests.map((request) => ({ ...request, model_id: "qwen2.5-math-7b-instruct" })),
      },
      true,
    );
    expect(wrapper.find("[data-model-binding-warning]").exists()).toBe(false);
    expect(wrapper.find(".step-flow__structure").text()).toContain("qwen2.5-math-7b-instruct");
    expect(wrapper.findAll(".step-flow__node").length).toBeGreaterThan(0);
    wrapper.unmount();
  });

  it("lets Bridge validate request-specific admission", async () => {
    const wrapper = await panel();
    expect(wrapper.emitted("applyExample")).toBeUndefined();
    const step = wrapper.findAll("button").find((button) => button.text().includes("Attention 输出"))!;
    await step.trigger("click");
    await wrapper.get('input[value="kernel_strategy"]').setValue();
    await flushPromises();
    expect(wrapper.emitted("alignRequests")).toHaveLength(1);
    const last = wrapper.emitted("change")?.at(-1);
    expect(
      (last?.[0] as { kernel_execution: { operations: Record<string, unknown> } }).kernel_execution.operations,
    ).toHaveProperty("prefill/attention_output");
    expect(last?.[1]).toBe(true);
    expect(wrapper.text()).not.toContain("阶段还不是 request");
    expect(wrapper.emitted("applyExample")).toBeUndefined();
    wrapper.unmount();
  });

  it("does not duplicate Bridge admission rules in the example flow", async () => {
    const wrapper = await panel();
    const step = wrapper.findAll("button").find((button) => button.text().includes("Norm QKV"))!;
    await step.trigger("click");
    await wrapper.get('input[value="kernel_strategy"]').setValue();
    const insert = wrapper.findAll("button").find((button) => button.text() === "插入已验证示例")!;
    await insert.trigger("click");
    expect(wrapper.emitted("applyExample")).toBeUndefined();
    expect(wrapper.findAll("button").some((button) => button.text() === "改用这份可运行请求")).toBe(false);
    wrapper.unmount();
  });

  it("keeps the chosen Prefill operation when the first decode row becomes dynamic", async () => {
    const prefill = standardRuntime.requests[0];
    const requests = [{ ...prefill, request_id: "decode-first", phase: "decode", decode_tokens: 1 }, prefill];
    const wrapper = await panel({ ...standardRuntime, requests });
    await wrapper.findAll('[data-operation="norm_qkv"]').at(-1)!.trigger("click");
    await wrapper.get('input[value="kernel_strategy"]').setValue();
    await wrapper.setProps({
      runtimeJson: JSON.stringify({
        ...standardRuntime,
        requests: requests.map((row) => ({ ...row, phase: "request" })),
      }),
    });
    await flushPromises();
    expect(wrapper.get('[aria-current="step"]').attributes("data-operation")).toBe("norm_qkv");
    expect(wrapper.get(".step-flow__editor header").text()).toContain("Prefill");
    expect(wrapper.get('input[value="kernel_strategy"]').element).toHaveProperty("checked", true);
    expect(wrapper.find(".operator-authoring").exists()).toBe(true);
    wrapper.unmount();
  });

  it("opens the execution partition editor on the already selected node", async () => {
    const wrapper = await panel();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Attention 输出")!
      .trigger("click");
    await wrapper.get('input[value="execution_partition"]').setValue();
    await flushPromises();
    expect(wrapper.text()).toContain("拓扑排序预览");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "插入已验证示例")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("拓扑排序预览");
    expect(wrapper.text()).not.toContain("点选流程中的一步。");
    wrapper.unmount();
  });
});
