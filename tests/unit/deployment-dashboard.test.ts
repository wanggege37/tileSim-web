/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import html from "../../deploy/manager/index.html?raw";
import script from "../../deploy/manager/app.js?raw";

const el = (id: string) => document.getElementById(id)!;
const head = "b".repeat(40);
async function openRecord(
  role = "admin",
  state = "review_required",
  webChecks?: { features: Record<string, boolean>; workloads: Record<string, string> },
) {
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  vi.stubGlobal("setInterval", vi.fn());
  Object.defineProperty(el("detail"), "scrollIntoView", { value: vi.fn() });
  const job = { id: 1, sha: head, state: "success", action: "publish", note: "done" };
  const status = {
    role,
    live: head,
    settings: { head, received: 1 },
    now: 2,
    stats: { worker: true },
    jobs: [job],
    revisions: [],
    audit: [],
  };
  const release = {
    available: true,
    digest: "hash",
    reviews: [],
    record: {
      previous_backend_revision: "a".repeat(40),
      backend_revision: head,
      compatibility: { state, binding: "bound" },
      deployment: { job_id: 1, state: "deployed", live: head, note: "ok" },
      frontend_impact: { areas: ["报告与指标"], reason: "<script>bad</script>", review_state: "pending" },
      validation: {
        web_checks: webChecks,
        ctest: { passed: 175 },
        simulation_smoke: { state: "passed", cases: ["one", "two"] },
      },
      artifacts: {},
      commit_range: { complete: true },
      commits: [{ sha: head, subject: "test" }],
      capability_changes: [],
      contract_changes: [{ path: "/metrics/wait", before: "int", after: "bool" }],
      changed_paths: Array.from({ length: 26 }, (_, i) => ({ path: "file-" + i, status: "modified", bytes: i })),
    },
  };
  const fetch = vi.fn(async (path: string, options: RequestInit) => ({
    ok: options.cache === "no-store",
    status: 200,
    json: async () => (path === "/status" ? status : path === "/log/1" ? { text: "log" } : release),
  }));
  vi.stubGlobal("fetch", fetch);
  new Function(script)();
  await flushPromises();
  el("jobs").querySelector("button")!.click();
  await flushPromises();
  return fetch;
}
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});
describe("deployment dashboard", () => {
  it("renders evidence as text, pages and filters paths, and binds review to the displayed record", async () => {
    const fetch = await openRecord();
    expect(el("releaseRecord").textContent).toContain("报告与指标");
    expect(el("reason").querySelector("script")).toBeNull();
    expect(el("checks").textContent).toContain("175");
    expect(el("checks").textContent).toContain("未检查");
    expect(el("differences").textContent).toContain("metrics/wait");
    expect(el("paths").querySelectorAll("tbody tr")).toHaveLength(25);
    el("nextPage").click();
    expect(el("paths").textContent).toContain("file-25");
    const search = el("searchPaths") as HTMLInputElement;
    search.value = "FILE-12";
    search.dispatchEvent(new Event("input"));
    expect(el("paths").textContent).toContain("file-12");
    const fields = el("review").querySelectorAll("input");
    fields.forEach((field) => (field.value = field.name));
    el("refresh").click();
    await flushPromises();
    expect(fields[0].value).toBe("area");
    el("accept").click();
    await flushPromises();
    const action = fetch.mock.calls.find(([path]) => path === "/action");
    expect(JSON.parse(String(action?.[1].body))).toMatchObject({
      action: "review",
      job_id: 1,
      digest: "hash",
      decision: "accepted",
      area: "area",
    });
  });

  it("shows the failed resource and the actual number of available features", async () => {
    await openRecord("admin", "blocked", {
      features: { experiment_preview: true, routed_contention: true, workload_intake: false },
      workloads: { dense_timing: "passed", sealed_short: "missing_or_invalid", rank_recovery: "disabled" },
    });
    const checks = el("checks").textContent;
    expect(checks).toContain("2/3 可用");
    expect(checks).toContain("1/3 通过");
    expect(checks).toContain("sealed_short · 缺失或无效");
    expect(checks).toContain("rank_recovery · 入口关闭");
    expect((el("accept") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps viewer read-only and prevents acceptance of incompatible changes", async () => {
    await openRecord("viewer", "blocked");
    expect(el("review").hidden).toBe(true);
    expect((el("accept") as HTMLButtonElement).disabled).toBe(true);
    expect(el("releaseRecord").textContent).toContain("不兼容");
  });
});
