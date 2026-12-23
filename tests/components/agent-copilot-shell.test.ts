// @vitest-environment jsdom
import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import AgentCopilotShell from "../../src/features/agent-copilot-shell/AgentCopilotShell.vue";
import { requestSelection } from "../../src/features/agent-copilot-shell";
import { runExperiment } from "../../src/features/run-experiment";
import type { ApiManifestResponse } from "../../src/lib/api";

const key = "temporary-credential";
const props = {
  modelValue: "open" as const,
  available: true,
  page: "运行概览",
  runId: "run-example",
  locked: false,
  context: { backendRevision: "test", manifest: { schema_set_revision: "test" } as ApiManifestResponse },
};
function render() {
  return mount(AgentCopilotShell, { props, global: { stubs: { RouterLink: RouterLinkStub } } });
}
function stream(events: [string, object][]) {
  return new Response(
    events.map(([type, data]) => "event: " + type + "\ndata: " + JSON.stringify(data) + "\n\n").join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}
async function configure(wrapper: ReturnType<typeof render>) {
  if (!wrapper.find(".connection").exists()) await wrapper.get('button[aria-label="连接设置"]').trigger("click");
  await wrapper.get(".protocol button:last-child").trigger("click");
  await wrapper.get("input[type=url]").setValue("https://api.anthropic.com");
  await wrapper.get("input[type=password]").setValue(key);
}
async function connect() {
  const wrapper = render();
  await configure(wrapper);
  await wrapper.get("#manual-model").setValue("test-model");
  await wrapper.get("form").trigger("submit");
  return wrapper;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TileSim assistant", () => {
  it("binds a unique request to its original row and omits unrecognized IDs", () => {
    const rows = [{ request_id: "first" }, { request_id: "second" }];
    expect(requestSelection("metrics", props.runId, rows, "second")?.sourcePath).toBe("metrics:/request_metrics/1");
    expect(requestSelection("metrics", props.runId, rows, "unknown")).toBeUndefined();
    expect(requestSelection("metrics", props.runId, [...rows, rows[1]], "second")).toBeUndefined();
  });

  it("sends the checked history pair in order to the model for comparison and follow-up", async () => {
    const reports = ["run-second", "run-first"].map((run_id) => ({ run_id, status: "completed", report: {} }));
    const fetch = vi.fn().mockImplementation(async () =>
      stream([
        ["tool", { command: "run.compare", state: "done", reports }],
        ["text", { text: "对比结果" }],
        ["terminal", {}],
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await connect();
    await wrapper.setProps({ page: "运行记录", runId: "run-first", against: "run-second" });
    await wrapper.get('[data-action="compare"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".identity small").map((row) => row.text())).toEqual(["run-first", "run-second"]);
    await wrapper.get("textarea").setValue("这两次差在哪？");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) {
      const body = JSON.parse(init.body);
      expect(body.run_id).toBe("run-first");
      expect(body.messages.at(-1).text).toContain('"against":"run-second"');
    }
    wrapper.unmount();
  });

  it("binds a model call and its source link to the selected replay record at send time", async () => {
    const source = {
      run_id: props.runId,
      artifact_id: "execution-replay",
      pointer: "/fabric/timeline/1",
      sha256: "a".repeat(64),
    };
    const readCursor = vi.fn().mockReturnValue("9007199254740993");
    const focus = {
      kind: "网络路径" as const,
      label: "网络路径",
      runId: props.runId,
      artifactId: source.artifact_id,
      pointer: source.pointer,
      sha256: source.sha256,
      readCursor,
    };
    const fetch = vi.fn().mockImplementation(async () =>
      stream([
        ["tool", { command: "artifact.get", state: "done", source }],
        ["text", { text: "已读" }],
        ["terminal", {}],
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await connect();
    await wrapper.setProps({ page: "执行回放", focus });
    expect(readCursor).not.toHaveBeenCalled();
    await wrapper.get('[data-action="focus"]').trigger("click");
    await wrapper.setProps({ focus: { ...focus, pointer: "/fabric/timeline/2" } });
    await flushPromises();
    const message = JSON.parse(fetch.mock.calls[0][1].body).messages.at(-1).text;
    expect(message).toContain("artifact.get");
    expect(message).toContain('"cursor_ps":"9007199254740993"');
    expect(message).toContain(source.pointer);
    expect(message).not.toContain(source.sha256);
    expect(wrapper.get(".source").text()).toContain(source.pointer);
    expect(wrapper.getComponent(RouterLinkStub).props("to")).toMatchObject({
      name: "raw_evidence",
      query: { run: props.runId, evidence_sha: source.sha256, evidence_pointer: source.pointer },
    });
    expect(wrapper.find(".notice").exists()).toBe(false);
    await wrapper.get("textarea").setValue("这一步呢？");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    const followup = JSON.parse(fetch.mock.calls[1][1].body).messages;
    expect(followup[0].text).toContain(source.pointer);
    expect(followup.at(-1).text).toContain("/fabric/timeline/2");
    expect(wrapper.findAll(".source")).toHaveLength(1);
    await wrapper.setProps({ focus: { ...focus, sha256: "b".repeat(64) } });
    await wrapper.get('[data-action="focus"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".source")).toHaveLength(1);
    expect(wrapper.get(".notice").text()).toContain("未核对");
    await wrapper.setProps({ runId: "run-next" });
    expect(wrapper.find('[data-action="focus"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each(["incomplete", "cancelled"])(
    "stops waiting on a %s event without submitting the experiment again",
    async (status) => {
      const fetch = vi.fn().mockResolvedValueOnce(stream([["run", { run_id: "run-test", status }]]));
      vi.stubGlobal("fetch", fetch);
      await expect(runExperiment.wait("run-test")).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["summary", "run.summary", "运行摘要"],
    ["tail", "run.summary", "尾延迟归因"],
    ["compare", "run.compare", "对比运行"],
    ["recent", "run.list", "最近 5 次"],
    ["prepare", "experiment.propose", "标准推理仿真"],
    ["doctor", "site.catalog", "检查工作区"],
  ])("sends %s to the selected model and flags missing tool evidence", async (id, command, text) => {
    const fetch = vi.fn().mockResolvedValue(
      stream([
        ["text", { text: "来自供应商的回答" }],
        ["terminal", {}],
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = await connect();
    await wrapper.get('[data-action="' + id + '"]').trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/agent/claude-code");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      mode: "chat",
      model: "test-model",
      protocol: "anthropic",
      run_id: props.runId,
      page: props.page,
    });
    expect(body.messages[0].text).toContain(command);
    expect(body.messages[0].text).toContain(text);
    expect(wrapper.get(".answer").text()).toBe("来自供应商的回答");
    expect(wrapper.get(".notice").text()).toMatch(/工具结果|没有通过校验/);
    expect(wrapper.find(".proposal").exists()).toBe(false);
    expect(wrapper.find(".results").exists()).toBe(false);
    wrapper.unmount();
  });

  it("resumes a selected task once on connect and renders only verified tool data", async () => {
    const report = { run_id: props.runId, status: "completed", report: { complete_events: 0 } };
    const fetch = vi.fn().mockResolvedValue(
      stream([
        ["tool", { command: "run.summary", state: "running" }],
        ["tool", { command: "run.summary", state: "done", reports: [report] }],
        ["text", { text: "模型解读" }],
        ["terminal", {}],
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = render();
    await wrapper.get('[data-action="summary"]').trigger("click");
    expect(wrapper.get("form").text()).toContain("运行摘要");
    expect(fetch).not.toHaveBeenCalled();
    await configure(wrapper);
    await wrapper.get("#manual-model").setValue("test-model");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll(".tool.done")).toHaveLength(1);
    expect(wrapper.get(".results").text()).toContain("0 次");
    expect(wrapper.get(".results").text()).toContain("未报告");
    expect(wrapper.find(".notice").exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps the selected pair bound to the question when the model reads another run", async () => {
    const recent = [props.runId, "run-b", "run-c"].map((run_id) => ({
      run_id,
      status: "completed",
      report: { complete_events: 3 },
    }));
    const reply = () =>
      stream([
        ["tool", { command: "run.list", state: "done", recent }],
        ["tool", { command: "run.compare", state: "done", reports: [recent[1], recent[0]] }],
        ["text", { text: "已查询" }],
        ["terminal", {}],
      ]);
    const fetch = vi.fn().mockImplementation(async () => reply());
    vi.stubGlobal("fetch", fetch);
    const wrapper = await connect();
    await wrapper.get('[data-action="compare"]').trigger("click");
    await flushPromises();
    expect(wrapper.get(".identity small").text()).toBe(props.runId);
    await wrapper.get('select[aria-label="运行 B"]').setValue("run-c");
    await wrapper.get("button.compare").trigger("click");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages.at(-1).text).toContain("run-example 和 run-c");
    expect(wrapper.findAll(".results")).toHaveLength(1);
    expect(wrapper.get(".notice").text()).toContain("工具结果");
    wrapper.unmount();
  });

  it("clears a pending question after cancel or context change and respects experiment locks", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const wrapper = render();
    await wrapper.get('[data-action="tail"]').trigger("click");
    await wrapper.get(".actions .link").trigger("click");
    await wrapper.get('button[aria-label="连接设置"]').trigger("click");
    expect(wrapper.get("button[type=submit]").text()).toBe("开始对话");
    await wrapper.get(".actions .link").trigger("click");
    await wrapper.get('[data-action="prepare"]').trigger("click");
    await wrapper.setProps({ runId: "run-changed", locked: true });
    expect(wrapper.get("button[type=submit]").text()).toBe("开始对话");
    await configure(wrapper);
    await wrapper.get("#manual-model").setValue("test-model");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get('[data-action="prepare"]').attributes("disabled")).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("clears saved credentials on disconnect and requires a new key for a different gateway", async () => {
    const fetch = vi.fn().mockResolvedValue(
      stream([
        ["health", { elapsed_ms: 25 }],
        ["terminal", {}],
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    const wrapper = render();
    await wrapper.get('button[aria-label="连接设置"]').trigger("click");
    expect(wrapper.find('.protocol [aria-pressed="true"]').exists()).toBe(false);
    for (const input of wrapper.findAll("form input:not([type=checkbox])")) expect((input.element as HTMLInputElement).value).toBe("");
    await configure(wrapper);
    await wrapper.get("#manual-model").setValue("test-model");
    await wrapper.get(".connection .actions button").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("模型连接成功");
    expect(fetch).toHaveBeenCalledWith(
      "/api/agent/claude-code",
      expect.objectContaining({ redirect: "error", mode: "same-origin" }),
    );
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      mode: "test",
      protocol: "anthropic",
      model: "test-model",
      base_url: "https://api.anthropic.com",
      api_key: key,
    });
    await wrapper.get("form").trigger("submit");
    await wrapper.get('button[aria-label="连接设置"]').trigger("click");
    await wrapper.get("input[type=url]").setValue("https://other.example");
    expect(wrapper.get("button[type=submit]").attributes("disabled")).toBeDefined();
    expect(wrapper.text()).not.toMatch(/claude[ -]?code/i);
    expect(wrapper.text()).not.toContain(key);
    await wrapper.get(".actions .link:last-child").trigger("click");
    await wrapper.get('button[aria-label="连接设置"]').trigger("click");
    expect((wrapper.get("input[type=url]").element as HTMLInputElement).value).toBe("");
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(key);
    wrapper.unmount();
  });

  it("discovers models without generation, resets stale health and permits manual IDs", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        stream([
          [
            "models",
            {
              models: [
                { id: "small", name: "Small" },
                { id: "large", name: "Large" },
              ],
              elapsed_ms: 32,
            },
          ],
          ["terminal", {}],
        ]),
      )
      .mockResolvedValueOnce(
        stream([
          ["health", { elapsed_ms: 68 }],
          ["terminal", {}],
        ]),
      );
    vi.stubGlobal("fetch", fetch);
    const wrapper = render();
    try {
      await configure(wrapper);
      await vi.advanceTimersByTimeAsync(850);
      await flushPromises();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
        mode: "models",
        protocol: "anthropic",
        base_url: "https://api.anthropic.com",
        api_key: key,
      });
      expect(wrapper.text()).toContain("目录可访问 · 2 个模型 · 32 ms");
      expect(wrapper.text()).not.toContain("模型连接成功");
      await wrapper.get("select").setValue("large");
      await wrapper.get(".actions button").trigger("click");
      await flushPromises();
      expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ mode: "test", model: "large" });
      expect(wrapper.text()).toContain("模型连接成功 · 68 ms");
      await wrapper.get("select").setValue("");
      await wrapper.get("#manual-model").setValue("other");
      expect(wrapper.text()).not.toContain("模型连接成功");
      await wrapper.get("input[type=url]").setValue("https://gateway.example");
      expect(wrapper.find("select").exists()).toBe(false);
      expect((wrapper.get("input[type=password]").element as HTMLInputElement).value).toBe("");
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it("submits only on confirmation, preserving the validated request and retry key", async () => {
    const raw = '{"scenario_id":"s1_des_example","bytes":9007199254740993}';
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        stream([
          ["tool", { command: "site.doctor", state: "done" }],
          ["text", { text: "S1 已就绪" }],
          ["proposal", { request_json: raw }],
          ["terminal", {}],
        ]),
      )
      .mockRejectedValueOnce(new Error("连接中断"))
      .mockResolvedValueOnce(Response.json({ run_id: "run-new" }));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(runExperiment, "wait").mockResolvedValue({ status: "completed" } as Awaited<
      ReturnType<typeof runExperiment.wait>
    >);
    const wrapper = await connect();
    await wrapper.get("textarea").setValue("帮我跑一次仿真");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      run_id: props.runId,
      page: props.page,
      messages: [{ role: "user", text: "帮我跑一次仿真" }],
    });
    expect(wrapper.text()).toContain("推理调度 已就绪");
    expect(wrapper.text()).not.toMatch(/s[1-6]/i);
    expect(wrapper.text()).toContain("9007199254740993");
    await wrapper.get(".proposal button").trigger("click");
    await flushPromises();
    await wrapper.get(".proposal button").trigger("click");
    await flushPromises();
    const [url, options] = fetch.mock.calls[1];
    expect(url).toBe("/api/runs");
    expect(options.body).toBe(raw);
    expect(JSON.stringify(options)).not.toContain(key);
    expect(fetch.mock.calls[2][1].headers["Idempotency-Key"]).toBe(options.headers["Idempotency-Key"]);
    expect(wrapper.text()).toContain("已完成 run-new");
    wrapper.unmount();
  });
  it("reports incomplete streams and renders output as text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream([["text", { text: "<b>回答</b>" }]])));
    const wrapper = await connect();
    await wrapper.get('[data-action="summary"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".answer b").exists()).toBe(false);
    expect(wrapper.text()).toContain("连接已中断");
    wrapper.unmount();
  });
  it("supports keyboard resizing, collapse and closing", async () => {
    const wrapper = render();
    await wrapper.get("[role=separator]").trigger("keydown", { key: "ArrowLeft" });
    expect(wrapper.emitted("resize")?.at(-1)).toEqual([436]);
    await wrapper.trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["collapsed"]);
    await wrapper.setProps({ modelValue: "collapsed" });
    await wrapper.trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["closed"]);
    wrapper.unmount();
  });
});
