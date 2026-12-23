// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { it, expect, vi, afterEach } from "vitest";
import AssistantReply from "../../src/features/agent-copilot-shell/AssistantReply.vue";
import AssistantVisual from "../../src/features/agent-copilot-shell/AssistantVisual.vue";
import {
  restoreConnection,
  saveConnection,
  forgetConnection,
} from "../../src/features/agent-copilot-shell/connection-storage";
import { invokeBrowserTool } from "../../src/lib/api/browser-assistant-tools";
import type { AssistantVisualSpec } from "../../src/lib/api/assistant-types";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("renders Markdown tables, typography and code as inert text", () => {
  const wrapper = mount(AssistantReply, {
    props: { text: "## 结论\n- **数据**\n|A|B|\n|---|---|\n|0|<img src=x>|\n```\n<data>\n```" },
  });
  expect(wrapper.get("th").text()).toBe("A");
  expect(wrapper.get("strong").text()).toBe("数据");
  expect(wrapper.find("img").exists()).toBe(false);
  expect(wrapper.get("pre").text()).toBe("<data>");
});
it("keeps verified zeroes distinct from missing values and gaps in charts", async () => {
  const runs = [0, 1, 2].map((i) => ({
    run_id: "run-" + i,
    status: "completed",
    evidence: { "run-result": { state: i === 1 ? "missing" : "verified" } },
    report: { end_to_end_latency_us: i },
  }));
  const spec = { kind: "table", metric: "end_to_end_latency_us", runs } as AssistantVisualSpec;
  const wrapper = mount(AssistantVisual, { props: { spec } });
  expect(
    wrapper
      .findAll("td")
      .slice(0, 3)
      .map((x) => x.text()),
  ).toEqual(["0", "未报告", "2"]);
  await wrapper.get('[aria-label="条形图"]').trigger("click");
  expect(wrapper.findAll(".track").length).toBe(2);
  await wrapper.get('[aria-label="折线图"]').trigger("click");
  expect(wrapper.findAll("svg[role=img] circle")).toHaveLength(2);
  expect(wrapper.findAll("svg[role=img] line")).toHaveLength(0);
});
it("rejects duplicate run IDs and unknown metrics before loading reports", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const args of [{ run_ids: ["x", "x"] }, { run_ids: ["x"], metric: "fake" }]) {
    const result = await invokeBrowserTool(
      { command: "display.chart", ...args },
      () => {},
      new AbortController().signal,
    );
    expect(result.failed).toBe(true);
  }
  expect(fetch).not.toHaveBeenCalled();
});
it("stores encrypted settings per account and rejects a changed decryption key", async () => {
  vi.stubEnv("MODE", "personal");
  const account = { user_id: "test-A", workspace_id: "workspace-A" };
  vi.stubGlobal("tilesimAccount", account);
  const request = vi
    .fn()
    .mockImplementation(() => new Response("{}", { headers: { "X-TileSim-Settings-Key": "01".repeat(32) } }));
  vi.stubGlobal("fetch", request);
  const connection = {
    protocol: "openai" as const,
    api_key: "test-only-value",
    base_url: "https://model.example",
    model: "sample",
  };
  await saveConnection(connection);
  expect(JSON.stringify(localStorage)).not.toContain(connection.api_key);
  expect(JSON.stringify(request.mock.calls)).not.toContain(connection.api_key);
  expect(await restoreConnection()).toEqual(connection);
  account.user_id = "test-B";
  expect(await restoreConnection()).toBeNull();
  account.user_id = "test-A";
  request.mockResolvedValueOnce(new Response("{}", { headers: { "X-TileSim-Settings-Key": "02".repeat(32) } }));
  await expect(restoreConnection()).rejects.toThrow();
  forgetConnection();
  expect(await restoreConnection()).toBeNull();
});
