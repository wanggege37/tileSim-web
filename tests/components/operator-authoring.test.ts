// @vitest-environment jsdom
import { mount, flushPromises } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixture from "../fixtures/operator-execution.json";
import { OperatorAuthoringPanel } from "../../src/features/kernel-authoring";
import { bridgeApi } from "../../src/lib/api";
import { queryClient } from "../../src/lib/query-client";
const clients: QueryClient[] = [];
afterEach(() => {
  clients.forEach((c) => c.clear());
  queryClient.clear();
  vi.restoreAllMocks();
});
async function panel(status = "available", extra: Record<string, unknown> = {}) {
  vi.spyOn(bridgeApi, "operatorExecution").mockResolvedValue({
    schema_version: "tilesim.bridge.operator_execution.v1",
    schema_set_revision: "test",
    backend_identity: { versions_match: true, source_revision: "native-fixture" },
    modes: Object.fromEntries(
      ["kernel_strategy", "tilelang_source", "execution_partition"].map((k) => [
        k,
        { status, reason: "test-native-admission" },
      ]),
    ),
    ...fixture,
    ...extra,
  } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = mount(OperatorAuthoringPanel, {
    props: {
      backendIdentity: "native-fixture",
      revision: "test",
      request: null,
      runtimeJson: JSON.stringify(fixture.custom_inputs.runtime_trace),
      topologyJson: JSON.stringify(fixture.custom_inputs.topology),
    },
    global: { plugins: [[VueQueryPlugin, { queryClient: client }]] },
  });
  await flushPromises();
  return wrapper;
}
async function chooseMode(wrapper: Awaited<ReturnType<typeof panel>>, source: string) {
  await wrapper.get(`input[value="${source}"]`).setValue();
  await flushPromises();
}
describe("operator authoring modes", () => {
  it("binds the preset to QKV only and resets it on incompatible inputs", async () => {
    const w = await panel("available", {
      modes: { kernel_strategy: { status: "available", reason: "test", layered_memory_preset: "cpu-prefill-qkv-v1" } },
    });
    await chooseMode(w, "kernel_strategy");
    const kernel = () => (w.emitted("change")!.at(-1)![0] as typeof fixture.examples.kernel_strategy).kernel_execution;
    expect(kernel()).not.toHaveProperty("layered_memory_timing_enabled");
    await w.get(".memory-options select").setValue("cold");
    expect(kernel()).toHaveProperty("layered_memory_timing_enabled", false);
    await w.get(".memory-options input").setValue(true);
    await w.get(".memory-options select").setValue("warm");
    expect(kernel()).toHaveProperty("layered_memory_timing_enabled", true);
    expect(kernel().operations["prefill/norm_qkv"].strategy).toHaveProperty("memory_preset", "warm");
    await w
      .findAll("button")
      .find((b) => b.text() === "复制策略")!
      .trigger("click");
    expect(Object.values(kernel().operations)[1].strategy).not.toHaveProperty("memory_preset");
    expect(w.find(".memory-options").exists()).toBe(false);
    await w.setProps({
      runtimeJson: JSON.stringify({
        ...fixture.custom_inputs.runtime_trace,
        requests: [{ ...fixture.custom_inputs.runtime_trace.requests[0], prompt_tokens: 16 }],
      }),
    });
    expect(kernel()).not.toHaveProperty("layered_memory_timing_enabled");
    expect(kernel().operations["prefill/norm_qkv"].strategy).not.toHaveProperty("memory_preset");
    w.unmount();
  });
  it("hides memory presets on older deployments", async () => {
    const w = await panel();
    await chooseMode(w, "kernel_strategy");
    expect(w.find(".memory-options").exists()).toBe(false);
    w.unmount();
  });
  it("rejects a descriptor for another backend deployment", async () => {
    const w = await panel("available", {
      backend_identity: { source_revision: "native-fixture", deployment_ref: "different" },
    });
    await chooseMode(w, "kernel_strategy");
    expect(w.text()).toContain("后端身份已变化");
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(false);
    w.unmount();
  });

  it("cannot validate a new identity with an in-flight old receipt", async () => {
    const w = await panel();
    await chooseMode(w, "kernel_strategy");
    await w.setProps({
      request: {
        scenario_id: "s1_des_example",
        fidelity_policy: "des",
        custom_inputs: fixture.custom_inputs,
        execution_input: fixture.examples.kernel_strategy,
      } as never,
    });
    let finish!: (value: never) => void;
    vi.spyOn(bridgeApi, "validateOperatorExecution").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const clicked = w
      .findAll("button")
      .find((b) => b.text().includes("运行前校验"))!
      .trigger("click");
    await clicked;
    await w.setProps({ backendIdentity: "changed-deployment" });
    finish({ status: "available", config_sha256: "stale", sources: [] } as never);
    await flushPromises();
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(false);
    expect(w.text()).not.toContain("当前请求已验证");
    w.unmount();
  });
  it("rejects unsupported descriptor revision and unavailable examples", async () => {
    const w = await panel("available", { schema_set_revision: "future" });
    await chooseMode(w, "tilelang_source");
    expect(w.text()).toContain("Schema 不受支持");
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(false);
    w.unmount();
  });
  it("keeps empty backend examples explicit", async () => {
    const w = await panel("unavailable", { examples: null });
    await chooseMode(w, "kernel_strategy");
    expect(w.text()).toContain("当前不可用");
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(true);
    w.unmount();
  });
  it("selects exact instances without duplicating collective admission", async () => {
    const w = await panel();
    await chooseMode(w, "tilelang_source");
    const exact = w.findAll("label").find((e) => e.text() === "层 1 · Attention 输出")!;
    await exact.get("input").setValue(true);
    expect(
      (w.emitted("change")?.at(-1)?.[0] as { tilelang_kernels: { instances: string[] }[] }).tilelang_kernels[0]
        .instances,
    ).toContain("layer_1::attention_output");
    expect(w.get('option[value="tile_ready_allreduce"]').attributes("disabled")).toBeUndefined();
    w.unmount();
  });
  it("starts with explicit default model mode", async () => {
    const w = await panel();
    expect(w.emitted("change")?.[0]).toEqual([null, true]);
    expect(w.find('input[value="default"]').exists()).toBe(false);
    expect(w.text()).not.toContain("默认模型执行");
    w.unmount();
  });
  it("does not treat an in-flight capability probe as an unavailable module", async () => {
    vi.spyOn(bridgeApi, "operatorExecution").mockReturnValue(new Promise(() => {}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    const wrapper = mount(OperatorAuthoringPanel, {
      props: { backendIdentity: "native-fixture", revision: "test", request: null, runtimeJson: "", topologyJson: "" },
      global: { plugins: [[VueQueryPlugin, { queryClient: client }]] },
    });
    await wrapper.get('input[value="kernel_strategy"]').setValue();
    await flushPromises();
    expect(wrapper.text()).toContain("等待中 · 正在读取并探测后端能力");
    expect(wrapper.text()).not.toContain("当前不可用");
    expect(wrapper.text()).not.toContain("当前 Bridge 未声明此能力");
    wrapper.unmount();
  });
  it("translates a failed capability probe after a source is chosen", async () => {
    vi.spyOn(bridgeApi, "operatorExecution").mockRejectedValue(new TypeError("Failed to fetch"));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    const wrapper = mount(OperatorAuthoringPanel, {
      props: { backendIdentity: "native-fixture", revision: "test", request: null, runtimeJson: "", topologyJson: "" },
      global: { plugins: [[VueQueryPlugin, { queryClient: client }]] },
    });
    await flushPromises();
    expect(wrapper.text()).not.toContain("Failed to fetch");
    await chooseMode(wrapper, "kernel_strategy");
    expect(wrapper.text()).toContain("无法连接本地执行服务，暂时不能读取所选来源的能力。");
    expect(wrapper.text()).not.toContain("Failed to fetch");
    expect(wrapper.text()).not.toContain("当前 Bridge 未声明此能力");
    wrapper.unmount();
  });
  it.each([
    ["kernel_strategy", "Kernel 策略表"],
    ["tilelang_source", "算子绑定与输出策略"],
    ["execution_partition", "拓扑排序预览"],
  ])("edits %s", async (mode, label) => {
    const w = await panel();
    await chooseMode(w, mode);
    expect(w.text()).toContain(label);
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(true);
    w.unmount();
  });
  it("unavailable backend disables CLI validation", async () => {
    const w = await panel("unavailable");
    await chooseMode(w, "kernel_strategy");
    const b = w.findAll("button").find((b) => b.text().includes("运行前校验"));
    expect(b?.attributes("disabled")).toBeDefined();
    w.unmount();
  });
  it("shows invalid advanced JSON and keeps submission closed", async () => {
    const w = await panel();
    await chooseMode(w, "kernel_strategy");
    await w.get('textarea[aria-label="执行输入 JSON"]').setValue("{");
    expect(w.text()).toContain("/execution_input");
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(false);
    w.unmount();
  });
  it("does not offer an empty default execution source", async () => {
    const w = await panel();
    await chooseMode(w, "tilelang_source");
    expect(w.find('input[value="default"]').exists()).toBe(false);
    expect(w.emitted("change")?.at(-1)?.[0]).toBeTruthy();
    w.unmount();
  });
  it("keeps an empty TileLang draft out of validation and submission", async () => {
    const w = await panel();
    await chooseMode(w, "tilelang_source");
    const request = {
      scenario_id: "s1_des_example",
      fidelity_policy: "des",
      custom_inputs: fixture.custom_inputs,
      execution_input: fixture.examples.tilelang_source,
    };
    await w.setProps({ request: request as never });
    const validate = vi.spyOn(bridgeApi, "validateOperatorExecution");
    const empty = structuredClone(fixture.examples.tilelang_source);
    empty.tilelang_kernels[0].source.source_text = "";
    await w.get('textarea[aria-label="执行输入 JSON"]').setValue(JSON.stringify(empty));
    expect(w.text()).toContain("至少填写一段 TileLang 源码后才能校验");
    expect(w.emitted("change")?.at(-1)?.[0]).toBeNull();
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(false);
    expect(w.get("button.is-primary").attributes("disabled")).toBeDefined();
    expect(validate).not.toHaveBeenCalled();
    w.unmount();
  });
  it("invalid arguments JSON closes submission while retaining the last good structured document", async () => {
    const w = await panel();
    await chooseMode(w, "tilelang_source");
    await w.setProps({
      request: {
        scenario_id: "s1_des_example",
        fidelity_policy: "des",
        execution_input: fixture.examples.tilelang_source,
        custom_inputs: fixture.custom_inputs,
      } as never,
    });
    vi.spyOn(bridgeApi, "validateOperatorExecution").mockResolvedValue({ status: "available", sources: [] } as never);
    await w
      .findAll("button")
      .find((b) => b.text().includes("运行前校验"))!
      .trigger("click");
    await flushPromises();
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(true);
    await w.get('textarea[aria-label="参数 JSON"]').setValue("{");
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(false);
    expect(w.text()).toContain("TileLang 源码 / 0 / 来源 / 参数");
    w.unmount();
  });
  it("displays source hash and invalidates validation when request changes", async () => {
    const w = await panel();
    await chooseMode(w, "tilelang_source");
    const request = {
      scenario_id: "s1_des_example",
      fidelity_policy: "des",
      custom_inputs: fixture.custom_inputs,
      execution_input: fixture.examples.tilelang_source,
    };
    await w.setProps({ request: request as never });
    vi.spyOn(bridgeApi, "validateOperatorExecution").mockResolvedValue({
      status: "available",
      sources: [{ source_sha256: "reported-source-hash" }],
      config_sha256: "sha256:test",
      evidence_records: 1,
      claim_scope: "synthetic_consistency",
      cost_scope: "declared",
    } as never);
    await w
      .findAll("button")
      .find((b) => b.text().includes("运行前校验"))!
      .trigger("click");
    await flushPromises();
    expect(w.text()).toContain("reported-source-hash");
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(true);
    await w.setProps({ request: { ...request, run_name: "changed" } as never });
    await flushPromises();
    expect(w.emitted("change")?.at(-1)?.[1]).toBe(true);
    expect(w.text()).not.toContain("当前请求已验证");
    w.unmount();
  });
});
