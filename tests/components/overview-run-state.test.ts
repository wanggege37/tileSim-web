import { renderToString } from "vue/server-renderer";
import { h } from "vue";
import { afterEach, describe, expect, it } from "vitest";
import OverviewRunState from "../../src/components/OverviewRunState.vue";
import OverviewView from "../../src/views/OverviewView.vue";
import { useDashboard } from "../../src/store/dashboard";
import { demoBundle } from "../../src/data/demo";
import { setLocale } from "../../src/i18n";
import type { RunListItem } from "../../src/entities/dashboard/types";

const render = (runId: string | null, failure?: RunListItem) => renderToString(h(OverviewRunState, { runId, failure }));
afterEach(() => setLocale("zh-CN"));

describe("Overview report selection during server rendering", () => {
  const { applyBundle } = useDashboard();
  afterEach(() => applyBundle(demoBundle, { isDemo: true }));

  it("shows an invitation for an empty selection", async () => {
    applyBundle({});
    const html = await renderToString(h(OverviewView));
    expect(html).toContain("尚未载入运行报告");
    expect(html).not.toContain("hero-measure");
  });

  it("retains metric-only imports and the populated built-in demo with no run ID", async () => {
    applyBundle({ metrics: demoBundle.metrics });
    const imported = await renderToString(h(OverviewView));
    expect(imported).toContain("查看性能与瓶颈");
    expect(imported).not.toContain("尚未载入运行报告");
    applyBundle(demoBundle, { isDemo: true });
    const demo = await renderToString(h(OverviewView));
    expect(demo).toContain("打开已有运行");
    expect(imported).not.toContain("打开已有运行");
    expect(demo).not.toContain("尚未载入运行报告");
  });
});

describe("Overview run state without a browser", () => {
  it("distinguishes an empty workspace from a selected run without reports", async () => {
    const empty = await render(null);
    expect(empty).toContain("尚未载入运行报告");
    expect(empty).toContain("配置新实验");
    expect(empty).not.toContain("运行失败");
    setLocale("en-US");
    expect(await render("run-42")).toContain("No reports are available for run-42.");
  });

  it("puts multiline output in closed diagnostics and preserves an explicit zero exit code", async () => {
    const stderr = "first frame\n<private-trace>";
    const html = await render("run-42", {
      run_id: "run-42",
      status: "failed",
      failure_code: "cli_nonzero_exit",
      error: `CLI stopped. ${stderr}`,
      stderr_summary: stderr,
      exit_code: 0,
      finished_at: "2026-11-29T10:00:00Z",
    });
    const [summary, details] = html.split("<details");
    expect(summary).toContain("cli_nonzero_exit");
    expect(summary).toContain("CLI stopped.");
    expect(summary).not.toContain("first frame");
    expect(details).not.toMatch(/^[^>]*\bopen\b/);
    expect(details).toContain("first frame\n&lt;private-trace&gt;");
    expect(details).toMatch(/exit_code<\/dt><dd[^>]*>0<\/dd>/);
    expect(details).toContain("2026-11-29T10:00:00Z");
  });

  it("retains raw CLI diagnostics while displaying verified KV admission numbers", async () => {
    const html = await render("run-kv", {
      run_id: "run-kv",
      failure_code: "cli_nonzero_exit",
      cli_cause: "S1 runtime lowering produced no execution nodes",
      error: "KV admission blocked: minimum 256, available 230, limit 486, initial 256, capacity 512.",
    });
    expect(html.split("<details")[0]).toContain("最小请求需要 256 个 Token，当前仅可用 230 个");
    expect(html).toContain("总容量 512，准入上限 486，初始占用 256");
    expect(html.split("<details")[1]).toContain("S1 runtime lowering produced no execution nodes");
  });

  it("discloses the full cause even when the summary has been shortened", async () => {
    const cause = `line one\n${"very long raw cause".repeat(28)}`;
    const html = await render("run-f", { run_id: "run-f", cli_cause: cause });
    expect(html.split("<details")[0]).toContain("line one…");
    expect(html.split("<details")[1]).toContain(cause);
  });

  it("shows translated fallbacks and promotes the first stderr line when it is the only detail", async () => {
    setLocale("en-US");
    const html = await render("run-f", { run_id: "run-f" });
    expect(html).toContain("Run failed");
    expect(html).toContain("Error code not provided");
    expect(html).toContain("The execution service did not provide error details.");
    expect(html).toContain("Return to experiment setup to retry");
    expect(html).not.toContain("exit_code");
    const stderrOnly = await render("run-f", { run_id: "run-f", stderr_summary: "verbatim stderr" });
    expect(stderrOnly.split("<details")[0]).toContain("verbatim stderr");
    expect(stderrOnly.split("<details")[1]).toContain("verbatim stderr");
  });
});
