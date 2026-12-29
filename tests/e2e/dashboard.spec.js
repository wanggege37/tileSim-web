import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fixtureCase } from "../helpers/fixtures";
import { executionReplayEnvelopeFixture } from "../fixtures/execution-replay";
import { createF8ExperimentDescriptor, f8Capabilities, f8SchemaRevision } from "../fixtures/experiment-descriptor";
import { createEvidenceAgentDescriptor, f9DescriptorRevision } from "../fixtures/evidence-agent-descriptor";

const runId = "run-fixture-f1";
function contrastRatio(foreground, background) {
  const parse = (value) => {
    const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!match) return null;
    return match.slice(1, 4).map((channel) => {
      const normalized = Number(channel) / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
  };
  const foregroundRgb = parse(foreground);
  const backgroundRgb = parse(background);
  if (!foregroundRgb || !backgroundRgb) return 0;
  const luminance = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const foregroundLuminance = luminance(foregroundRgb);
  const backgroundLuminance = luminance(backgroundRgb);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}
const agentOrchestrationCatalog = JSON.parse(
  readFileSync(
    new URL("../../bridge/contracts/agent_orchestration_capability/catalog-content.json", import.meta.url),
    "utf8",
  ),
);

function createAgentOrchestrationCapabilitySnapshot() {
  return {
    schema_identity: "tilesim.bridge.agent_orchestration_capability_snapshot.v1",
    publication_status: "published",
    snapshot_id: "tilesim.agent-orchestration.capability-snapshot",
    snapshot_revision: `sha256:${"2".repeat(64)}`,
    snapshot_digest: `sha256:${"2".repeat(64)}`,
    canonicalization_identity: "tilesim.bridge.canonical_json.v1",
    catalog: structuredClone(agentOrchestrationCatalog),
    release_binding: {
      web_source_identity: "tilesim.web.git",
      web_source_revision: "a".repeat(40),
      web_build_revision: "a".repeat(40),
      backend_identity: "tilesim.backend.git",
      backend_revision: "b".repeat(40),
      schema_set_revision: f8SchemaRevision,
      experiment_descriptor_identity: "tilesim.bridge.experiment_descriptor.v1",
      experiment_descriptor_revision: `sha256:${"3".repeat(64)}`,
      create_run_identity: "tilesim.bridge.create_run_request.v1",
      catalog_revision: agentOrchestrationCatalog.catalog_revision,
      contract_package_revision: agentOrchestrationCatalog.contract_package_revision,
      nested_design_space_identities: [
        "tilesim.design_space.s6_candidates.v1",
        "tilesim.design_space.s6_candidates.v2",
      ],
      default_nested_design_space_identity: "tilesim.design_space.s6_candidates.v1",
    },
    drift_policy: {
      release_binding_mismatch: "fail_closed",
      catalog_revision_mismatch: "fail_closed",
      unknown_identity_or_status: "fail_closed",
    },
  };
}

test("request evidence rows preserve parallel resources and exact binding details", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "execution#request-evidence");
  const panel = page.locator(".run-bound-evidence-panel");
  await expect(panel.locator(".run-bound-peer-group .run-bound-node header strong")).toHaveText([
    "KV Cache",
    "设备执行",
    "集合通信",
  ]);
  await expect(panel.locator(".run-bound-output-grid h3 .inline-help__trigger")).toBeVisible();
  const reference = panel.locator('.run-bound-node[data-module="S6"] a').first();
  const evidence = new URL(await reference.getAttribute("href"), "http://tilesim.local");
  expect(evidence.searchParams.get("run")).toBe(runId);
  expect(evidence.searchParams.get("evidence_sha")).toMatch(/^[a-f0-9]{64}$/);
  expect(evidence.searchParams.get("evidence_pointer")).toBe("/system_summary/phase_fabric_contributions/0");
  const rule = panel.locator('.run-bound-node[data-module="S6"] .run-bound-technical-details');
  await expect(rule).not.toHaveAttribute("open", "");
  await rule.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(rule).toHaveAttribute("open", "");
  await expect(rule).toContainText("phase_id");
  const output = test.info().outputDir;
  for (const width of [1440, 1100, 960, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoUnexpectedTextOverflow(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const positions = await panel
      .locator(".run-bound-peer-group .run-bound-node")
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top));
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(2);
  }
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.getByRole("button", { name: "切换到深色模式", exact: true }).click();
  await panel.locator(".week8-execution-panel > summary").click();
  await expect(panel.locator(".week8-execution-panel")).toContainText("partitioned_des");
  await expect(panel.locator(".week8-execution-panel")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.screenshot({ path: path.join(output, "evidence-fixture-1100-dark-expanded.png"), fullPage: true });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole("button", { name: "切换到英文", exact: true }).click();
  await expect(panel.locator('.run-bound-node[data-module="S6"] header strong')).toHaveText("Network request phase");
  await expectNoUnexpectedTextOverflow(page);
  expect(failures).toEqual([]);
});

test("Agent result review keeps claim groups and exact evidence without nested cards", async ({ page }) => {
  const phase = process.env.TILESIM_AGENT_RESULT_REVIEW === "before" ? "before" : "after";
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "evidence_agent", {
    evidenceAgentConfigured: true,
    evidenceAgentHandler: async ({ request }) => {
      const response = createEvidenceAgentTerminal(request, "completed");
      const finding = response.claims[0];
      finding.text = "测试夹具：这一条陈述引用已校验的请求记录。";
      const limitation = structuredClone(finding);
      limitation.claim_id = "review-limitation";
      limitation.claim_kind = "validation_boundary";
      limitation.text = "测试夹具：合成证据不能替代真实留出验证。";
      const recommendation = structuredClone(finding);
      recommendation.claim_id = "review-next-step";
      recommendation.claim_kind = "conditional_recommendation";
      recommendation.scope.recommendation_semantics = "conditional_not_executed";
      recommendation.text = "测试夹具：建议仅供人工评估，未执行配置变更。";
      response.claims = [recommendation, finding, limitation];
      return { status: 200, body: response };
    },
  });
  await page.locator('[data-help-anchor="evidence_agent-request"] select').selectOption("req-0");
  await page.getByRole("button", { name: "生成解释", exact: true }).click();
  const result = page.locator(".evidence-agent-result");
  await expect(result.locator(".evidence-agent-claim-text")).toHaveCount(3);
  expect(
    await result
      .locator(".evidence-agent-claims > li")
      .evaluateAll((items) => items.map((item) => item.dataset.originalIndex)),
  ).toEqual(["1", "2", "0"]);
  const output = path.resolve("runtime/visual-review/batch10", phase);
  await mkdir(output, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await result.screenshot({ path: path.join(output, "result-fixture-light.png") });
  const disclosure = result.locator(".evidence-agent-claim-evidence > summary").first();
  await disclosure.focus();
  await page.keyboard.press("Enter");
  const citation = result.locator(".evidence-agent-citations a").first();
  const target = new URL(await citation.getAttribute("href"), "http://tilesim.local");
  expect(target.searchParams.get("run")).toBe(runId);
  expect(target.searchParams.get("evidence_sha")).toMatch(/^[a-f0-9]{64}$/);
  expect(target.searchParams.get("evidence_pointer")).toMatch(/^\//);
  await result.locator(".evidence-agent-citation-identity > summary").first().click();
  await expect(result.locator(".evidence-agent-citation-identity").first()).toContainText(
    target.searchParams.get("evidence_sha"),
  );
  for (const width of [1440, 1100, 960, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoUnexpectedTextOverflow(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.getByRole("button", { name: "切换到深色模式" }).click();
  await result.screenshot({ path: path.join(output, "result-fixture-dark-expanded.png") });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  if (phase === "after") {
    await expect(result.locator(".evidence-agent-claims > li").first()).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(result.locator(".evidence-agent-claims > li").first()).toHaveCSS("border-radius", "0px");
    await expect(result.locator(".section-kicker")).toHaveCount(0);
  }
  expect(failures).toEqual([]);
});

test("P99 table and shared brand stay legible without card styling or inferred navigation", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "execution#request-evidence");
  const panel = page.locator(".percentile-subjects");
  await expect(panel.locator("tbody .percentile-value")).toHaveText("9,007,199,254,740,993,123");
  await expect(panel.locator("article")).toHaveCount(0);
  await expect(panel.locator("tbody tr")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const request = panel.getByRole("button", { name: "req-0", exact: true });
  await request.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/evidence_request=req-0/);
  const reference = panel.getByRole("link", { name: "原始记录", exact: true });
  const target = new URL(await reference.getAttribute("href"), "http://tilesim.local");
  expect(target.searchParams.get("run")).toBe(runId);
  expect(target.searchParams.get("evidence_pointer")).toBe("/percentile_subjects/0");
  expect(target.searchParams.get("evidence_sha")).toBe(
    artifactManifestEntries(fixture).find((entry) => entry.artifact_id === "metrics").sha256,
  );
  const summary = panel.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(panel.locator("details code").filter({ hasText: "nearest_rank_backend_selected" })).toBeVisible();
  await page.keyboard.press("Enter");
  const output = test.info().outputDir;
  for (const width of [1440, 1100, 960, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.locator(".brand-mark")).not.toHaveCSS("mask-image", "none");
    await expect(page.locator(".brand-mark")).toHaveCSS("animation-name", "none");
    await page.screenshot({ path: path.join(output, `attribution-fixture-${width}-light.png`), fullPage: true });
  }
  const favicon = await page.locator('link[rel="icon"]').getAttribute("href");
  expect(favicon).toContain("svg");
  expect(
    await page.evaluate(async (href) => {
      const image = new Image();
      image.src = href;
      await image.decode();
      return image.naturalWidth > 0;
    }, favicon),
  ).toBe(true);
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.getByRole("button", { name: "切换到英文" }).click();
  await page.getByRole("button", { name: /Switch to dark/ }).click();
  await expect(panel.getByRole("heading", { name: "Backend-selected P99 subjects" })).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({ path: path.join(output, "attribution-fixture-1100-dark-en.png"), fullPage: true });
  expect(failures).toEqual([]);
});

test("Agent editor keeps task icons, evidence boundaries and submission visible without invoking a provider", async ({
  page,
}) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "evidence_agent", { evidenceAgentConfigured: true });
  const select = page.locator('[data-help-anchor="evidence_agent-request"] select');
  await select.selectOption("req-0");
  const submit = page.getByRole("button", { name: "生成解释", exact: true });
  await expect(submit).toBeEnabled();
  const output = path.resolve("runtime/visual-review/batch8/after");
  await mkdir(output, { recursive: true });
  for (const width of [1440, 1100, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = await submit.boundingBox();
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
    await expect(page.locator('.evidence-agent-task-cards svg[aria-hidden="true"]')).toHaveCount(4);
    await expect(page.locator(".evidence-agent-submission-preview")).toContainText("仅为合成证据");
    await expectNoUnexpectedTextOverflow(page);
    await page.screenshot({ path: path.join(output, `agent-fixture-${width}-light.png`), fullPage: true });
  }
  await page.getByRole("button", { name: "切换到英文" }).click();
  await page.setViewportSize({ width: 1100, height: 900 });
  const radios = page.locator(".evidence-agent-task-cards input");
  await radios.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(radios.nth(1)).toBeChecked();
  await page.getByRole("button", { name: /Switch to dark/ }).click();
  await expectNoUnexpectedTextOverflow(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.screenshot({ path: path.join(output, "agent-fixture-1100-dark-en.png"), fullPage: true });
  expect(failures).toEqual([]);
});

test("workbench keeps bounded real-value previews and accessible analysis paths", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const summary = fixture.reports.metrics.system_summary;
  const original = summary.fabric_domain_utilization[0];
  summary.fabric_domain_utilization = Array.from({ length: 40 }, (_, index) => ({
    ...original,
    domain_id: `domain-${index}-long-network-resource-identifier`,
    utilization_ratio: index === 0 ? 0 : 0.67,
  }));
  const chartRequests = [];
  page.on("request", (request) => {
    if (/ExecutionChart|chart-runtime|chart-renderer/.test(request.url())) chartRequests.push(request.url());
  });
  const failures = await openFixture(page, fixture, "overview");
  await page.setViewportSize({ width: 1100, height: 900 });
  const preview = page.getByRole("list", { name: "通信域利用率摘要" }).getByRole("listitem");
  await expect(preview).toHaveCount(6);
  await expect(preview.first()).toHaveText(/domain-0-.*0%$/);
  await expect(page.locator(".overview-network-table")).toBeHidden();
  const details = page.getByText("查看预览明细（6/40 个域）", { exact: true });
  await details.click();
  await expect(page.locator(".overview-network-table")).toBeVisible();
  await expect(page.locator(".overview-domain-list tr")).toHaveCount(6);
  await expect(page.locator(".overview-domain-list tr").first()).toContainText("0%");
  await expect(page.locator(".overview-domain-list tr").last()).toContainText("domain-5-");
  expect(chartRequests).toEqual([]);
  await page.getByRole("button", { name: "切换到英文" }).click();
  for (const appearance of ["light", "dark"]) {
    if (appearance === "dark") await page.getByRole("button", { name: /Switch to dark/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance);
    const panelColor = await page
      .locator(".overview-stage")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    await expect(page.locator(".app-header")).toHaveCSS("background-color", panelColor);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1100);
    await expect(
      page.locator(".overview-domain-list tr").first().locator(".utilization-measure__track > span"),
    ).toHaveCSS("width", "0px");
  }
  await expect(page.getByRole("button", { name: "Inspect the network", exact: true })).toHaveCount(0);
  const performance = page.getByRole("button", { name: "View performance and bottlenecks", exact: true });
  await performance.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/metrics?run=${runId}`);
  await expect(page.locator(".app-header h1")).toHaveText("Performance and bottlenecks");
  await expect(page.locator(".metrics-view [data-help-anchor='metrics-heading']")).toBeVisible();
  expect(failures).toEqual([]);
});

test("overview keeps a usable first-viewport comparison and keyboard route round trips", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "overview");
  const firstDomainRow = page.getByRole("list", { name: "通信域利用率摘要" }).getByRole("listitem").first();
  // Readiness: `openFixture` only waits for `domcontentloaded`, and the overview keeps mounting
  // sections for a few frames after that, so a single `boundingBox()` sample can land while the
  // list is detached mid re-render. Sample the geometry through a retrying read instead. The
  // measured thresholds below are unchanged.
  await expect(firstDomainRow).toBeVisible();
  for (const width of [1440, 1100, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    let bounds = null;
    await expect
      .poll(
        async () => {
          bounds = await firstDomainRow.boundingBox();
          return bounds;
        },
        { message: `first domain row geometry at ${width}px viewport` },
      )
      .not.toBeNull();
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.locator(".page-heading .page-run")).toHaveText(new RegExp(runId));
    await expect(page.locator(".overview-stage .button--primary")).toHaveCount(1);
    if (process.env.TILESIM_VISUAL_PHASE === "after" && width === 1440) {
      await page.screenshot({ path: "runtime/visual-review/after/overview-report-1440.png" });
    }
  }
  for (const [label, route] of [
    ["查看执行与资源", "execution"],
    ["查看性能与瓶颈", "metrics"],
  ]) {
    const button = page.locator(".overview-analysis-index").getByRole("button", { name: label, exact: true });
    await expect(button).toHaveCount(1);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/${route}\\?run=${runId}`));
    await page.locator(".app-sidebar").getByRole("button", { name: "运行概览", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/overview\\?run=${runId}`));
  }
  const summary = page.locator(".overview-report-details > summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".overview-report-details__scope")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator(".overview-report-details__scope")).not.toBeVisible();
  expect(failures).toEqual([]);
});

test("attribution pagination retains exact evidence and keyboard access in English", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const original = fixture.reports.tail.attribution_ranking[0];
  fixture.reports.tail.attribution_ranking = Array.from({ length: 60 }, (_, index) => ({
    ...original,
    attribution_id: `review-${index}`,
    component_code: `network-wait-${index}`,
    rank: 60 - index,
    share: index === 0 ? 0 : 0.25,
  }));
  const failures = await openFixture(page, fixture, "execution#request-evidence");
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "尾延迟归因", exact: true }).click();
  await expect(page.locator(".ranking-row")).toHaveCount(25);
  await expect(page.locator(".rank-bar span").first()).toHaveCSS("width", "0px");
  const next = page.getByRole("navigation", { name: "贡献项分页" }).getByRole("button", { name: "下一页" });
  await next.focus();
  await page.keyboard.press("Enter");
  const firstRow = page.locator(".ranking-row").first();
  await expect(firstRow).toContainText("network-wait-25");
  await expect(firstRow.locator(".rank-index")).toHaveText("35");
  const evidence = new URL(
    await firstRow.locator("a.artifact-evidence-link").getAttribute("href"),
    "http://tilesim.local",
  );
  expect(evidence.searchParams.get("evidence_pointer")).toBe("/attribution_ranking/25");
  expect(evidence.searchParams.get("evidence_artifact")).toBe("tail-cause-chain");
  expect(evidence.searchParams.get("evidence_sha")).toBe(
    artifactManifestEntries(fixture).find((entry) => entry.artifact_id === "tail-cause-chain").sha256,
  );
  const layout = await page.evaluate(() => ({
    summaryBottom: document.querySelector(".attribution-primary-summary").getBoundingClientRect().bottom,
    chartTop: document.querySelector("#request-evidence .visualization-panel").getBoundingClientRect().top,
  }));
  expect(layout.summaryBottom).toBeLessThanOrEqual(layout.chartTop);
  await page.locator(".attribution-cause-disclosure > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".cause-chain")).toHaveCSS("animation-name", "none");
  await expect(page.locator(".cause-chain li").first()).toHaveCSS("animation-name", "none");
  await page.getByRole("button", { name: "切换到英文" }).click();
  for (const appearance of ["light", "dark"]) {
    if (appearance === "dark") await page.getByRole("button", { name: /Switch to dark/ }).click();
    await expect(page.getByRole("navigation", { name: "Contribution pagination" })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1100);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".attribution-audit > summary").click();
  await expect(page.locator(".attribution-audit-grid")).toHaveCSS("animation-name", "none");
  expect(failures).toEqual([]);
});

test("attribution research review captures evidence hierarchy across desktop appearances", async ({ page }) => {
  test.setTimeout(180000);
  const phase = process.env.TILESIM_ATTRIBUTION_REVIEW;
  const output = path.resolve("runtime/visual-review/batch4", phase === "before" ? "before" : "after");
  if (phase) await mkdir(output, { recursive: true });
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "execution#request-evidence");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1100, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const appearance of ["light", "dark"]) {
      await page.evaluate((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.locator(".evidence-strip")).toContainText("synthetic-s1-s6-complete");
      await page.getByRole("button", { name: /尾延迟归因/ }).click();
      await expect(page.locator("#request-evidence .execution-chart svg")).toHaveCount(1);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      if (phase)
        await page.screenshot({ path: path.join(output, `attribution-${width}-${appearance}.png`), fullPage: true });
      if (phase !== "before") {
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      await page.locator(".attribution-audit > summary").click();
      await page.locator(".attribution-cause-disclosure > summary").click();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      if (phase)
        await page.screenshot({ path: path.join(output, `details-${width}-${appearance}.png`), fullPage: true });
      if (phase !== "before") expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    }
  }
  expect(failures).toEqual([]);
});

test("fabric pagination retains exact report pointers and keyboard access in English", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const summary = fixture.reports.metrics.system_summary;
  const sourceDomain = summary.fabric_domain_utilization[0];
  const sourceRequest = summary.request_fabric_contributions[0];
  summary.fabric_domain_utilization = Array.from({ length: 60 }, (_, index) => ({
    ...sourceDomain,
    domain_id: `domain-${index}`,
  }));
  summary.request_fabric_contributions = Array.from({ length: 60 }, (_, index) => ({
    ...sourceRequest,
    request_id: `request-${index}`,
    dominant_phase_id: undefined,
  }));
  delete summary.dominant_fabric_backpressure_domain_id;
  const failures = await openFixture(page, fixture, "metrics#communication");
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator(".fabric-hotspot-panel")).toContainText("主要通信瓶颈信息不完整");
  await expect(page.locator(".fabric-domain-table tbody tr")).toHaveCount(25);
  await expect(page.locator(".fabric-request-table tbody tr")).toHaveCount(25);
  await expect(page.locator(".domain-card")).toHaveCount(0);
  const selected = page.locator(".fabric-priority-row").nth(1);
  await selected.focus();
  await page.keyboard.press("Enter");
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".fabric-domain-inspector h2")).toHaveText("domain-1");
  const inspectorLink = await page
    .locator(".fabric-domain-inspector a.artifact-evidence-link")
    .first()
    .getAttribute("href");
  expect(new URL(inspectorLink, "http://tilesim.local").searchParams.get("evidence_pointer")).toBe(
    "/system_summary/fabric_domain_utilization/1",
  );
  await page.getByRole("link", { name: "查看全部通信域详情" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#fabric-all-domains")).toBeFocused();
  await expect(page.locator(".domain-card").first()).toBeVisible();
  await page.keyboard.press("Enter");
  const domainNext = page.getByRole("navigation", { name: "通信范围明细分页" }).getByRole("button", { name: "下一页" });
  await domainNext.focus();
  await page.keyboard.press("Enter");
  const domainRow = page.locator(".fabric-domain-table tbody tr").first();
  await expect(domainRow).toContainText("domain-25");
  const evidenceUrl = new URL(
    await domainRow.locator("a.artifact-evidence-link").getAttribute("href"),
    "http://127.0.0.1:4173",
  );
  expect(evidenceUrl.searchParams.get("evidence_pointer")).toBe("/system_summary/fabric_domain_utilization/25");
  expect(evidenceUrl.searchParams.get("evidence_sha")).toMatch(/^[a-f0-9]{64}$/);
  await page.locator(".fabric-visualization-disclosure > summary").click();
  const panel = page.locator("#communication .analysis-visualization-stack .visualization-panel").first();
  await panel.locator(".visualization-view-toggle").click();
  await expect(panel.locator("tbody tr")).toHaveCount(25);
  await expect(panel.locator(".visualization-table-scroll")).toHaveCSS("animation-name", "none");
  await panel.locator(".record-pager button").last().click();
  await expect(panel.locator("tbody tr").first()).toContainText("domain-25");
  const tableTarget = new URL(
    await panel.locator("tbody tr").first().getByRole("link").getAttribute("href"),
    page.url(),
  );
  expect(tableTarget.href).toBe(evidenceUrl.href);
  await panel.locator(".visualization-view-toggle").click();
  await expect(panel.locator("tbody tr")).toHaveCount(0);
  await expect(panel.locator(".execution-chart svg")).toHaveCount(1);
  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.locator(".fabric-hotspot-panel")).toContainText(
    "Communication bottleneck information is incomplete",
  );
  await expect(page.getByRole("navigation", { name: "Request communication contribution pagination" })).toBeVisible();
  for (const appearance of ["light", "dark"]) {
    if (appearance === "dark") await page.getByRole("button", { name: /Switch to dark/ }).click();
    expect(
      await page
        .locator("#communication .visualization-panel")
        .first()
        .evaluate((element) => getComputedStyle(element).transitionProperty),
    ).not.toContain("background-color");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1100);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".fabric-domain-disclosure > summary").click();
  await expect(page.locator(".domain-grid")).toHaveCSS("animation-name", "none");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(failures).toEqual([]);
});

test("fabric review preserves readable evidence across desktop widths and appearances", async ({ page }) => {
  test.setTimeout(180000);
  const phase = process.env.TILESIM_FABRIC_REVIEW;
  const output = path.resolve("runtime/visual-review/batch3", phase === "before" ? "before" : "after");
  if (phase) await mkdir(output, { recursive: true });
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const failures = await openFixture(page, fixture, "metrics#communication");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const width of [1100, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const appearance of ["light", "dark"]) {
      await page.evaluate((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.locator("#communication")).toBeInViewport();
      await expect(page.locator(".fabric-priority-row").first()).toBeVisible();
      await expect(page.locator("#communication .analysis-visualization-stack")).toHaveCount(0);
      if (phase === "after") await page.screenshot({ path: path.join(output, `priority-${width}-${appearance}.png`) });
      await page.locator(".fabric-visualization-disclosure > summary").click();
      await expectCommunicationCharts(page);
      if (phase)
        await page.screenshot({ path: path.join(output, `fabric-${width}-${appearance}.png`), fullPage: true });
      if (phase !== "before") {
        await expect(page.locator("#communication .visualization-table-scroll")).toHaveCount(0);
        await expect(page.locator("#communication .visualization-boundary")).toHaveCount(2);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      await page.locator(".fabric-domain-disclosure > summary").click();
      await expect(page.locator(".domain-card").first()).toBeVisible();
      if (phase !== "before") await expect(page.locator(".domain-grid")).toHaveCSS("animation-name", "none");
      if (phase === "after") await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      if (phase)
        await page.screenshot({ path: path.join(output, `domains-${width}-${appearance}.png`), fullPage: true });
      if (phase !== "before") {
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
  }
  expect(failures).toEqual([]);
});

test("workflow review captures history and trace evidence at desktop widths", async ({ page }) => {
  test.setTimeout(180000);
  const phase = process.env.TILESIM_WORKFLOW_REVIEW;
  const output = path.resolve("runtime/visual-review/batch2", phase === "before" ? "before" : "after");
  if (phase) await mkdir(output, { recursive: true });
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "history");
  await page.route("**/api/runs", (route) =>
    route.fulfill({
      json: {
        runs: ["completed", "running", "failed"].map((status, index) => ({
          run_id: `${runId}-${index}-long-identity-for-desktop-layout-verification`,
          run_name: index === 0 ? "网络等待对照实验 · synthetic consistency fixture" : `Fixture ${status}`,
          status,
          input_mode: "controls",
          created_at: "2026-09-01T08:00:00Z",
          digest: index === 0 ? { end_to_end_latency_us: 29229.1, throughput_requests_per_second: 102.64 } : {},
        })),
      },
    }),
  );
  for (const width of [1100, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const appearance of ["light", "dark"]) {
      await page.evaluate((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
      for (const view of ["history", "experiment"]) {
        await page.goto(`/${view}`, { waitUntil: "networkidle" });
        if (view === "history") await expect(page.locator(".run-row")).toHaveCount(3);
        else {
          await page.getByRole("button", { name: "Trace package", exact: true }).click();
          await expect(page.locator(".trace-package-detail")).toContainText("synthetic_trace");
        }
        if (phase)
          await page.screenshot({ path: path.join(output, `${view}-${width}-${appearance}.png`), fullPage: true });
        if (phase !== "before") {
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        }
      }
    }
  }
  expect(failures).toEqual([]);
});
const tracePackageManifestSha256 = `sha256:${"a".repeat(64)}`;

test("personal history opens an editable copy only for runs with reusable inputs", async ({ page }) => {
  await page.addInitScript(() => {
    window.tilesimAccount = { user_id: "owner" };
  });
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "history");
  const original = {
    run_id: "run-personal-sample",
    run_name: "Personal source",
    status: "completed",
    scenario_id: "s1_des_example",
    input_mode: "json",
    created_at: new Date().toISOString(),
    can_copy: true,
  };
  const config = {
    scenario_id: original.scenario_id,
    fidelity_policy: "des",
    gpu_participation_mode: "gpu_free",
    custom_inputs: structuredClone(fixtureTemplate),
  };
  config.custom_inputs.runtime_trace.policy.max_batch_size = 9;
  let submissions = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/runs")) submissions++;
  });
  await page.route("**/api/runs", (route) =>
    route.fulfill({
      json: {
        runs: [
          original,
          { ...original, run_id: "run-failed-sample", status: "failed" },
          { ...original, run_id: "run-missing", input_mode: "skill", status: "failed", can_copy: false },
        ],
      },
    }),
  );
  await page.route("**/api/history/runs/run-personal-sample/config", (route) => route.fulfill({ json: config }));
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  const rows = page.locator(".run-row");
  await expect(rows).toHaveCount(3);
  const source = rows.filter({ hasText: "run-personal-sample" });
  const link = source.getByRole("link", { name: "新建副本" });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener");
  await expect(source.getByRole("button", { name: "复制配置" })).toBeVisible();
  await expect(rows.filter({ hasText: "run-failed-sample" }).getByRole("link")).toHaveAttribute(
    "href",
    "/experiment?copyRun=run-failed-sample",
  );
  const missing = rows.filter({ hasText: "run-missing" });
  await expect(missing.getByRole("link")).toHaveCount(0);
  await expect(missing).toContainText("缺少可共享的完整配置");
  await expect(link).toBeVisible();
  const actions = source.locator(".run-actions");
  expect(await actions.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight < 56)).toBe(true);
  const target = await link.getAttribute("href");
  expect(target).toBe("/experiment?copyRun=run-personal-sample");
  await page.goto(target, { waitUntil: "commit" });
  await expect(page.locator(".copy-source")).toContainText("run-personal-sample");
  await page.locator(".experiment-request-preview summary").click();
  const preview = page.locator(".experiment-request-preview pre");
  await expect(preview).toContainText('"max_batch_size": 9');
  expect(JSON.parse(await preview.textContent()).custom_inputs).toEqual(config.custom_inputs);
  expect(submissions).toBe(0);
  expect(failures).toEqual([]);
});

test("all history filters member and anonymous runs and copies a draft without submission", async ({ page }) => {
  await page.addInitScript(() => {
    window.tilesimAccount = { user_id: "viewer" };
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    document.execCommand = (command) => {
      if (command !== "copy") return false;
      window.copiedConfig = document.activeElement.value;
      return true;
    };
  });
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "history");
  const direct = {
    run_id: "run-direct-sample",
    scenario_id: "s1_des_example",
    run_name: "Direct trial",
    source: "direct",
    status: "completed",
    fidelity_policy: "des",
    created_at: new Date().toISOString(),
    can_copy: true,
  };
  const config = {
    scenario_id: direct.scenario_id,
    fidelity_policy: "des",
    gpu_participation_mode: "gpu_free",
    custom_inputs: structuredClone(fixtureTemplate),
  };
  config.custom_inputs.runtime_trace.policy.max_batch_size = 7;
  let submissions = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/runs")) submissions++;
  });
  await page.route("**/api/history/runs?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const runs = [
      direct,
      { ...direct, run_id: "run-member", run_name: "Member trial", source: "web", member: "a45d", can_copy: false },
    ].filter((item) => !params.get("source") || item.source === params.get("source"));
    return route.fulfill({ json: { page: 1, page_size: 25, total: runs.length, runs } });
  });
  await page.route("**/api/history/runs/run-direct-sample/config", (route) => route.fulfill({ json: config }));
  await page.getByRole("link", { name: "全部记录" }).click();
  await expect(page.getByText("成员 a45d")).toBeVisible();
  await expect(page.getByText("缺少可共享的完整配置")).toBeVisible();
  await page.getByLabel("运行来源").selectOption("direct");
  await expect(page.locator(".shared-history .run-row")).toHaveCount(1);
  await page.getByRole("button", { name: "复制配置" }).click();
  await expect.poll(() => page.evaluate(() => window.copiedConfig)).toBe(JSON.stringify(config, null, 2));
  const link = page.getByRole("link", { name: "新建副本" });
  await expect(link).toHaveAttribute("target", "_blank");
  const target = await link.getAttribute("href");
  await page.goto(target, { waitUntil: "commit" });
  await expect(page.locator(".copy-source")).toContainText("run-direct-sample");
  await page.locator(".experiment-request-preview summary").click();
  const preview = page.locator(".experiment-request-preview pre");
  await expect(preview).toContainText('"max_batch_size": 7');
  expect(JSON.parse(await preview.textContent()).custom_inputs).toEqual(config.custom_inputs);
  expect(submissions).toBe(0);
  expect(failures).toEqual([]);
});

test("history refresh exposes pending and retryable error states without hiding previous records", async ({ page }) => {
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "history", {
    expectedHttpStatuses: [503],
  });
  await expect(page.locator(".run-row")).toHaveCount(1);
  let releaseRequest;
  const pendingRequest = new Promise((resolve) => {
    releaseRequest = resolve;
  });
  let failed = true;
  let requests = 0;
  await page.route("**/api/runs", async (route) => {
    requests += 1;
    await pendingRequest;
    await route.fulfill({
      status: failed ? 503 : 200,
      json: failed
        ? { error: { code: "history_review_unavailable", message: "History fixture unavailable", retryable: true } }
        : { runs: [] },
    });
  });
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.locator(".history-loading")).toBeVisible();
  await expect(page.locator(".history-panel")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator(".run-row")).toHaveCount(1);
  releaseRequest();
  await expect(page.locator(".history-notice[role=alert]")).toContainText("保留上次加载的记录");
  await expect(page.locator(".history-panel")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".run-row")).toHaveCount(1);
  failed = false;
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.locator(".empty-state")).toContainText("尚无运行记录");
  await expect(page.locator(".history-notice[role=alert]")).toHaveCount(0);
  expect(requests).toBe(2);
  expect(failures).toEqual([]);
});

test("workflow controls remain keyboard accessible in English and both appearances", async ({ page }) => {
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "history");
  await expect(page.locator(".run-row")).toHaveCount(1);
  await page.getByRole("button", { name: "切换到英文" }).click();
  await page.setViewportSize({ width: 1100, height: 900 });
  const search = page.getByRole("searchbox");
  await expect(search).toHaveAccessibleName(/Search/);
  await search.fill("no-matching-run");
  await expect(page.locator(".empty-state")).toContainText("No matching runs");
  const clearSearch = page.getByRole("button", { name: "Clear search" });
  await clearSearch.focus();
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("");
  for (const appearance of ["light", "dark"]) {
    await page.evaluate((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
    for (const view of ["history", "experiment"]) {
      await page.goto(`/${view}`, { waitUntil: "networkidle" });
      if (view === "experiment") {
        await page.getByRole("button", { name: "Trace package", exact: true }).click();
        const packageButton = page.locator(".trace-package-list").getByRole("button", { name: /real-package/ });
        await packageButton.focus();
        await page.keyboard.press("Enter");
        await expect(packageButton).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator(".trace-evidence-fields")).toContainText("real_trace");
        await expect(page.locator("button.run-submit")).toBeDisabled();
        await expect(page.locator("#submit-readiness")).toHaveText("Select a trace package available for submission");
        await expect(page.locator(".trace-integrity-scope")).toHaveText(
          "Integrity checks do not establish calibration or validation.",
        );
      }
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1100);
    }
  }
  expect(failures).toEqual([]);
});

function tracePackageItem(packageId, sourceMode, { boundary = "S1", traceKind = "s1_runtime" } = {}) {
  const submissionAvailable = sourceMode === "synthetic_trace";
  return {
    package_id: packageId,
    producer: { name: "tilesim-trace-fixture", version: "0.1.0" },
    experiment_id: "experiment-trace-fixture",
    physical_run_id: `physical-${packageId}`,
    entry_boundary: boundary,
    entry_trace_kind: traceKind,
    trace_provenance: {
      source_mode: sourceMode,
      calibration_level: "uncalibrated",
      allowed_claim_scope: "exploratory",
      source_id: `fixture:${packageId}`,
      generation_path: "temporary synthetic E2E fixture",
      capture_or_generation_time: "2026-09-03T00:00:00Z",
      upstream_tooling: "playwright fixture",
      trace_kind: "trace_package",
      notes: ["Contract and flow consistency only; not hardware or held-out fidelity evidence."],
    },
    manifest_sha256: tracePackageManifestSha256,
    inspect_status: "valid",
    inspect_errors: [],
    submission_available: submissionAvailable,
    unavailable_reason: submissionAvailable ? null : "source_mode_not_enabled_in_prototype",
    artifact_integrity: {
      complete: true,
      semantic_artifact_count: 6,
      semantic_roles: ["request", "batch", "iteration", "tile_execution", "kv_cache", "network_flow"],
      sha256_verified: true,
      entry_trace_verified: true,
    },
  };
}

const tracePackageCatalog = {
  schema_version: "tilesim.bridge.trace_package_catalog.v1",
  trace_package_schema_identity: "tilesim.trace_package.v1alpha1",
  schema_set_revision: f8SchemaRevision,
  backend_identity: {
    source_revision: "fixture-source",
    build_revision: "fixture-source",
    source_state_digest: "fixture-source-state",
    build_state_digest: "fixture-source-state",
    versions_match: true,
    state_digests_match: true,
    deployment_ref: "fixture:f1",
  },
  capability: { available: true, reason: null },
  packages: [
    tracePackageItem("synthetic-package", "synthetic_trace"),
    tracePackageItem("real-package", "real_trace", { boundary: "S2", traceKind: "s2_execution" }),
    tracePackageItem("compatibility-package", "compatibility_harness_trace", {
      boundary: "S5",
      traceKind: "s5_collective",
    }),
  ],
  discovery_errors: [],
};

const week7EvidenceMap = {
  schema_version: "tilesim.s9.report_field_evidence_map.v1alpha1",
  status: "pass",
  rules: [
    {
      report_kind: "tail_cause_chain_report",
      field_path: "attribution_ranking.share",
      source_object: "TailAttributionRankRecord[].score_ps",
      computation_rule: "Normalize every positive score by the same total score.",
      validation_check: "attribution_share_conservation",
      allowed_claim: "A relative ranking, not unexplained wall time.",
    },
  ],
};

const week7Calibration = {
  schema_version: "tilesim.calibration.workflow_report.v1alpha1",
  report_id: "fixture-calibration-workflow",
  manifest_id: "week7-offline-calibration-assets-v1",
  status: "passed",
  evidence_tier: "offline_fixture_consistency",
  allowed_claim_scope: "workflow_consistency_only",
  scopes: [
    {
      subsystem: "S6",
      fit_scope: "link",
      input_unit: "predicted_us",
      observed_unit: "observed_us",
      operating_region: { fabric: "offline_reference", topology: "two_endpoint" },
      calibration_sample_count: 4,
      held_out_sample_count: 2,
      selected_model: { model_kind: "affine", slope: 1.02, intercept: 0.1, selection_mae: 0 },
      held_out_mae: 0,
      held_out_p95_relative_error: 0,
      held_out_max_relative_error: 0,
      relative_error_budget: 0.02,
      error_budget_passed: true,
      calibration_asset_ids: ["link_calibration_fixture_v1"],
      calibration_asset_sha256: ["39f5aa9d5f449ec33ab8494bd9c5bc9d436ae36ed9c7044fb6bd501495737159"],
      held_out_asset_ids: ["link_held_out_fixture_v1"],
      held_out_asset_sha256: ["797a483707454b4719df29873d4825d47404748ebfc5748314b879096d3d997c"],
    },
  ],
  errors: [],
};

const week7Orchestration = {
  schema_version: "tilesim.agent.orchestration_report.v1alpha1",
  intent_id: "week7-synthetic-s1-s6-example",
  status: "completed",
  run_instance_id: "week7-synthetic-s1-s6-example::fnv1a64:test",
  frozen_configuration_digest: "fnv1a64:test",
  simulation_result_status: "partial",
  simulation_result_digest: "fnv1a64:result",
  tool_calls: ["parse_intent", "validate_constraints", "freeze_configuration", "execute_range", "query_artifacts"].map(
    (tool_name, index) => ({
      sequence: index + 1,
      tool_name,
      status: "passed",
      input_digest: `fnv1a64:input-${index + 1}`,
      output_reference: index === 4 ? "artifact_count=4" : `output-${index + 1}`,
    }),
  ),
  artifact_results: [
    { artifact_id: "execution_envelope", state: "ready", payload_digest: "fnv1a64:execution" },
    { artifact_id: "metrics_report", state: "ready", payload_digest: "fnv1a64:metrics" },
  ],
  errors: [],
};

function artifactFor(fixture, artifact) {
  return {
    "request-attribution": fixture.onlineAttribution,
    "client-delivery": fixture.clientDelivery,
    "workload-evidence": fixture.workloadEvidence,
    "input-runtime-trace": fixture.inputs.runtime_trace,
    "input-topology": fixture.inputs.topology,
    "run-result": fixture.reports.run
      ? { ...fixture.reports.run, summary: { ...fixture.reports.run.summary, run_id: runId } }
      : null,
    metrics: fixture.reports.metrics,
    validation: fixture.reports.validation,
    "tail-cause-chain": fixture.reports.tail,
    "execution-envelope": fixture.reports.execution_envelope,
    "design-space": fixture.reports.design_space,
    "week8-run-evidence": fixture.reports.run_bound_des_evidence,
    "runtime-events": fixture.runtimeEvidence?.events,
    "runtime-summary": fixture.runtimeEvidence?.summary,
    "runtime-requests": fixture.runtimeEvidence?.requests,
    "runtime-analysis": fixture.runtimeEvidence?.analysis,
  }[artifact];
}

function artifactManifestEntries(fixture) {
  const definitions = [
    ["request-attribution", null],
    ["client-delivery", null],
    ["workload-evidence", null],
    ["input-runtime-trace", null],
    ["input-topology", null],
    ["run-result", "run"],
    ["metrics", "metrics"],
    ["validation", "validation"],
    ["tail-cause-chain", "tail"],
    ["execution-envelope", "execution_envelope"],
    ["design-space", "design_space"],
    ["week8-run-evidence", "run_bound_des_evidence"],
    ["runtime-events", null],
    ["runtime-summary", null],
    ["runtime-requests", null],
    ["runtime-analysis", null],
  ];
  return definitions.flatMap(([artifactId, reportKind]) => {
    const value = artifactFor(fixture, artifactId);
    if (value === undefined || value === null) return [];
    const body = JSON.stringify(value);
    return [
      {
        artifact_id: artifactId,
        report_kind: reportKind,
        file_name: `${artifactId}.json`,
        media_type: "application/json",
        bytes: Buffer.byteLength(body),
        sha256: createHash("sha256").update(body).digest("hex"),
        schema_identity: value.contract_version || value.schema_version || "",
        contract_status: [
          "tilesim.request_attribution.v1",
          "tilesim.bridge.client_delivery.v1",
          "tilesim.bridge.workload_evidence.v1",
          "wind_tunnel.run.v1alpha1",
          "design_space.report.v1alpha1",
          "tilesim.design_space_report.v1",
          "tilesim.s6_topology_input.v1",
          "tilesim.metrics_report.v1",
          "tilesim.validation_report.v1",
          "tilesim.tail_cause_chain_report.v1",
          "tilesim.s7_execution_envelope.v1",
          "tilesim.s7_run_bound_des_evidence.v1",
          "tilesim.s1_runtime_event_trace.v1",
          "tilesim.s1_runtime_event_summary.v1",
          "tilesim.s1_runtime_request_summaries.v1",
          "tilesim.s1_runtime_analysis.v1",
        ].includes(value.contract_version || value.schema_version || "")
          ? "supported"
          : "legacy_compatibility",
      },
    ];
  });
}

function addWeek8Contracts(fixture, linkedRequestId) {
  const requestSubject = { kind: "request", id: linkedRequestId, request_id: linkedRequestId };
  const requestEvidence = {
    run_id: runId,
    artifact_id: "metrics",
    schema_identity: "tilesim.metrics_report.v1",
    json_pointer: "/request_metrics/0",
    availability: "available",
    subject: requestSubject,
  };
  Object.assign(fixture.reports.metrics, {
    schema_version: "tilesim.metrics_report.v1",
    run_id: runId,
    percentile_subjects: [
      {
        metric_kind: "end_to_end_latency_ps",
        percentile: 99,
        value_ps: "9007199254740993123",
        selection_rule: "nearest_rank_backend_selected",
        selection_semantics: "single_request",
        selected_request_id: linkedRequestId,
        member_request_ids: [linkedRequestId],
        subject_refs: [requestSubject],
      },
    ],
  });
  fixture.reports.metrics.system_summary.phase_fabric_contributions.forEach((phase) => {
    phase.not_s5_collective = !phase.collective_id;
  });
  Object.assign(fixture.reports.execution_envelope, {
    schema_version: "tilesim.s7_execution_envelope.v1",
    run_id: runId,
    evidence_refs: [],
  });
  Object.assign(fixture.reports.execution_envelope.stages[0], {
    subject_refs: [requestSubject],
    evidence_refs: [requestEvidence],
  });
  Object.assign(fixture.reports.validation, {
    schema_version: "tilesim.validation_report.v1",
    run_id: runId,
  });
  Object.assign(fixture.reports.validation.checks[0], {
    subject_refs: [requestSubject],
    evidence_refs: [requestEvidence],
  });
  Object.assign(fixture.reports.tail, {
    schema_version: "tilesim.tail_cause_chain_report.v1",
    run_id: runId,
  });
  Object.assign(fixture.reports.tail.cause_chain[0], {
    cause_id: "cause-week8-e2e",
    subject_refs: [requestSubject],
    evidence_refs: [requestEvidence],
  });
  Object.assign(fixture.reports.tail.attribution_ranking[0], {
    attribution_id: "attribution-week8-e2e",
    subject_refs: [requestSubject],
    evidence_refs: [requestEvidence],
  });
  const provenance = {
    source_mode: "synthetic_trace",
    calibration_level: "uncalibrated",
    allowed_claim_scope: "synthetic_consistency",
  };
  fixture.reports.run_bound_des_evidence = {
    schema_version: "tilesim.s7_run_bound_des_evidence.v1",
    run_id: runId,
    requested_fidelity: "des",
    resolved_fidelity: "des",
    execution_mode: "partitioned_des",
    fallback: { policy: "single_process_reference", used: false, reason: "" },
    provenance,
    state_summary: {
      schema_version: "tilesim.simulation.partitioned_des_state_summary.v1",
      logical_time_ps: "9007199254740993123",
      partition_count: 2,
      committed_event_count: 151,
      pending_event_count: 0,
      stream_record_count: 2,
      total_stream_record_count: 2,
      stream_records_truncated: false,
      provenance,
    },
    differential: {
      compared: true,
      matched: true,
      partitioned_digest: "fixture-partitioned-digest",
      reference_digest: "fixture-reference-digest",
      mismatch_code: "",
    },
    stream: { record_count: 2, total_record_count: 2, truncated: false, records: [] },
    checkpoint: {
      archive_schema_identity: "tilesim.simulation.partitioned_des_checkpoint_archive.v1",
      archive_digest: "fixture-archive-digest",
      partition_configuration_digest: "fixture-partition-config-digest",
      checkpoint_logical_time_ps: "9007199254740993123",
      committed_event_count: 151,
      pending_event_count: 0,
      completed_identity_count: 1,
      subject_version_count: 1,
      payload_availability: "not_exposed",
      provenance,
    },
  };
}

function createEvidenceAgentTerminal(request, mode = "completed") {
  const descriptor = { ...createEvidenceAgentDescriptor(true), schema_set_revision: f8SchemaRevision };
  const artifact = request.artifact_allow_list.find((entry) => entry.allowed_records.length > 0);
  const record = artifact?.allowed_records[0];
  const citation =
    artifact && record
      ? {
          schema_version: "tilesim.bridge.evidence_agent_citation.v1",
          run_id: request.run_id,
          artifact_id: artifact.artifact_id,
          schema_identity: artifact.schema_identity,
          sha256: artifact.sha256,
          json_pointer: record.json_pointer,
          subject: record.subject,
          citation_role: "direct_fact",
          availability: "available",
        }
      : null;
  const scope = request.snapshot_reference.evidence_scope;
  const claims = citation
    ? [
        {
          claim_id: `claim-${mode}`,
          claim_kind: "numeric_fact",
          text: "This atomic claim is bound to the exact verified fixture record.",
          citations: [citation],
          scope: {
            source_mode: scope.source_mode,
            requested_fidelity: scope.requested_fidelity,
            resolved_fidelity: scope.resolved_fidelity,
            execution_mode: scope.execution_mode,
            resource_semantics_relation: "S3_S4_S5_peer",
            causal_subsystems: ["S1", "S6"],
            attribution_semantics: "not_applicable",
            recommendation_semantics: "not_applicable",
          },
        },
      ]
    : [];
  const terminal = {
    schema_version: "tilesim.bridge.evidence_agent_response.v1",
    schema_set_revision: f8SchemaRevision,
    request_id: `agent-fixture-${mode}`,
    client_request_id: request.client_request_id,
    run_id: request.run_id,
    input_snapshot_digest: request.input_snapshot_digest,
    completion_state: mode,
    provider: descriptor.provider,
    revisions: descriptor.revisions,
    claims,
    refusal: null,
    partial: mode === "partial",
    truncated: mode === "truncated",
    degradation: { state: "none", reason_code: "none" },
    audit_summary: {
      operations: ["verified_snapshot_read", "citation_resolution"],
      tool_invocation_count: 2,
      hidden_reasoning_returned: false,
    },
    generated_at: "2026-08-31T00:00:00.000Z",
    persistence: {
      mode: "run_local_terminal_metadata_only",
      retained_until: null,
      snapshot_payload_retained: false,
      user_question_retained: false,
    },
    staleness: {
      state: mode === "stale" ? "stale" : "current_at_generation",
      binding_fields: ["run_id", "input_snapshot_digest", "schema_set_revision", "backend_identity"],
    },
  };
  if (mode === "stale") terminal.completion_state = "completed";
  const reasonByMode = {
    failed: "unsupported_schema",
    refused: "insufficient_evidence",
    provider_unavailable: "provider_unavailable",
    timeout: "timeout",
    cancelled: "cancelled",
  };
  if (reasonByMode[mode]) {
    terminal.completion_state = mode === "provider_unavailable" ? "refused" : mode;
    terminal.claims = [];
    terminal.refusal = {
      reason_code: reasonByMode[mode],
      detail: `fixture_${reasonByMode[mode]}`,
      retryable: ["provider_unavailable", "timeout"].includes(mode),
    };
    terminal.degradation = { state: reasonByMode[mode], reason_code: reasonByMode[mode] };
  }
  return terminal;
}

function addFormalF7Contracts(fixture) {
  const provenance = {
    source_mode: "synthetic_trace",
    calibration_level: "uncalibrated",
    allowed_claim_scope: "exploratory_s6_only",
  };
  const subject = (kind, id, identityKey) => ({ kind, id, [identityKey]: id });
  const reference = (pointer, kind, id, artifactId = "design-space") => ({
    run_id: runId,
    artifact_id: artifactId,
    schema_identity:
      artifactId === "input-topology" ? "tilesim.s6_topology_input.v1" : "tilesim.design_space_report.v1",
    json_pointer: pointer,
    availability: "available",
    subject: subject(
      kind,
      id,
      {
        candidate: "candidate_id",
        objective: "objective_id",
        executed_s6_knob: "knob_id",
        fabric_domain: "fabric_domain_id",
      }[kind],
    ),
  });
  const candidateId = "candidate-formal-f7";
  const candidateRef = reference("/candidates/0", "candidate", candidateId);
  fixture.reports.design_space = {
    schema_version: "tilesim.design_space_report.v1",
    contract_version: "tilesim.design_space_report.v1",
    run_id: runId,
    report_id: "design-space-formal-f7",
    execution_scope: "S6_only",
    candidate_source_mode: "synthetic_trace",
    candidate_calibration_level: "uncalibrated",
    candidate_allowed_claim_scope: "exploratory_s6_only",
    provenance,
    validation_lane: "synthetic_consistency",
    evidence_tier: "synthetic_consistency",
    claim_scope_summary: "Synthetic S6-only consistency; not held-out validation.",
    pareto_front_id: "pareto-formal-f7",
    objective_set_id: "objectives-formal-f7",
    candidate_count: 1,
    candidates: [
      {
        candidate_id: candidateId,
        requested_fidelity: "analytical",
        resolved_fidelity: "des",
        subject_refs: [subject("candidate", candidateId, "candidate_id")],
        evidence_refs: [candidateRef],
        navigation: {
          navigation_scope: "artifact_record",
          bridge_run_id: null,
          backend_run_instance_id: "backend-formal-f7",
          parent_run_id: runId,
          candidate_id: candidateId,
          record_ref: candidateRef,
        },
        pareto_front_id: "pareto-formal-f7",
        objective_set_id: "objectives-formal-f7",
        pareto_member: true,
        dominated_by_candidate_ids: [],
        dominates_candidate_ids: [],
        dominance_status: "non_dominated",
        dominance_reason_code: "no_candidate_strictly_dominates",
        objectives: [
          {
            objective_id: "p99_latency",
            metric_kind: "p99_latency",
            direction: "minimize",
            value: 12.5,
            unit: "us",
            availability: "available",
            evidence_ref: reference("/candidates/0/objectives/0", "objective", `${candidateId}::p99_latency`),
          },
          {
            objective_id: "throughput",
            metric_kind: "throughput",
            direction: "maximize",
            value: 128,
            unit: "requests_per_second",
            availability: "available",
            evidence_ref: reference("/candidates/0/objectives/1", "objective", `${candidateId}::throughput`),
          },
        ],
        executed_s6_knobs: [
          {
            knob_id: "release_interval",
            subsystem: "S6",
            value_type: "uint64",
            value: "9007199254740993",
            unit: "ps",
            availability: "available",
            requested_value: "9007199254740993",
            resolved_value: "9007199254740993",
            source_ref: reference(
              "/candidates/0/executed_s6_knobs/0/requested_value",
              "executed_s6_knob",
              `${candidateId}::release_interval`,
            ),
            evidence_ref: reference(
              "/candidates/0/executed_s6_knobs/0/resolved_value",
              "executed_s6_knob",
              `${candidateId}::release_interval`,
            ),
          },
        ],
      },
    ],
  };
  fixture.inputs.topology = {
    schema_version: "tilesim.s6_topology_input.v1",
    run_id: runId,
    provenance,
    topology: {
      topology_name: "formal-f7-topology",
      devices: [{ device_id: "gpu-0" }],
      module_bindings: [{ module_id: "fabric-0" }],
      domains: [
        {
          domain_id: "scale-up",
          domain_type: "scale_up",
          domain_kind: "scale_up",
          subject: subject("fabric_domain", "scale-up", "fabric_domain_id"),
          json_pointer: "/topology/domains/0",
          provenance,
          member_devices: ["gpu-0"],
          module_binding: "fabric-0",
        },
      ],
    },
  };
  fixture.reports.metrics.system_summary.fabric_domain_utilization[0].topology_domain_ref = reference(
    "/topology/domains/0",
    "fabric_domain",
    "scale-up",
    "input-topology",
  );
}

/**
 * Stands in for `GET /api/templates/<scenario_id>`, which returns the shipped
 * example trace and topology (`bridge/server.py:638-653`). The structured input
 * editors start from this document, so it has to be contract-valid on its own.
 */
const fixtureTemplate = {
  runtime_trace: {
    trace_name: "fixture-template-trace",
    policy: { batch_scheduler: "fifo", max_batch_size: 4 },
    requests: [
      {
        request_id: "req_decode_0",
        arrival_time_ps: 0,
        phase: "prefill",
        tp_degree: 2,
        participants: ["gpu0", "gpu1"],
      },
    ],
  },
  topology: {
    topology: {
      devices: [
        { device_id: "gpu0", device_type: "GPU" },
        { device_id: "gpu1", device_type: "GPU" },
        { device_id: "gpu2", device_type: "GPU" },
        { device_id: "gpu3", device_type: "GPU" },
      ],
      module_bindings: [
        { module_name: "su-module", module_kind: "scale_up", override_params: { bandwidth_gbps: 900 } },
      ],
      domains: [
        {
          domain_id: "su0",
          domain_type: "scale_up",
          member_devices: ["gpu0", "gpu1", "gpu2", "gpu3"],
          module_binding: "su-module",
        },
      ],
    },
  },
};

async function installFixtureApi(
  page,
  fixture,
  {
    evidenceAgentConfigured = false,
    evidenceAgentHandler = null,
    tracePackageRunHandler = null,
    capabilities = f8Capabilities,
    agentOrchestrationSnapshot = null,
  } = {},
) {
  let week7OperationActive = false;
  await page.route(/^https?:\/\/[^/]+\/api(?:\/|$)/, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let payload;
    const week7Payload = {
      "/api/week7/evidence-map": week7EvidenceMap,
      "/api/week7/calibration-example": week7Calibration,
      "/api/week7/orchestration-example": week7Orchestration,
    }[path];
    if (week7Payload) {
      if (week7OperationActive) {
        await route.fulfill({
          status: 429,
          contentType: "application/json",
          body: JSON.stringify({
            schema_version: "tilesim.bridge.error.v1",
            error: {
              code: "week7_capacity_reached",
              message: "Another Week 7 evidence operation is active.",
              field_path: null,
              retryable: true,
            },
            request_id: "fixture-week7-capacity",
          }),
        });
        return;
      }
      week7OperationActive = true;
      try {
        await new Promise((resolve) => setTimeout(resolve, 25));
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(week7Payload) });
      } finally {
        week7OperationActive = false;
      }
      return;
    }
    if (path === "/api/manifest") {
      payload = {
        schema_version: "tilesim.bridge.manifest.v1",
        api_version: "tilesim.bridge.api.v1",
        schema_set_revision: f8SchemaRevision,
        error_schema_version: "tilesim.bridge.error.v1",
        artifact_manifest_schema_version: "tilesim.bridge.artifact_manifest.v2",
        known_report_schema_identities: {},
        experiment_descriptor: {
          endpoint: "GET /api/experiment-schema",
          schema_identity: "tilesim.bridge.experiment_descriptor.v1",
          create_run_schema_identity: "tilesim.bridge.create_run_request.v1",
        },
        trace_packages: {
          catalog_endpoint: "GET /api/trace-packages",
          inspect_endpoint: "POST /api/trace-packages/{package_id}/inspect",
          package_schema_identity: "tilesim.trace_package.v1alpha1",
          catalog_schema_identity: "tilesim.bridge.trace_package_catalog.v1",
          inspect_schema_identity: "tilesim.bridge.trace_package_inspect.v1",
          submission_source_modes: ["synthetic_trace"],
        },
        evidence_agent: {
          capability_endpoint: "GET /api/agent/evidence-capabilities",
          analysis_endpoint: "POST /api/runs/{run_id}/agent/evidence-analyses",
          descriptor_schema_identity: "tilesim.bridge.evidence_agent_descriptor.v2",
          descriptor_revision: f9DescriptorRevision,
          request_schema_identity: "tilesim.bridge.evidence_agent_request.v1",
          response_schema_identity: "tilesim.bridge.evidence_agent_response.v1",
          citation_schema_identity: "tilesim.bridge.evidence_agent_citation.v1",
          snapshot_reference_schema_identity: "tilesim.bridge.evidence_snapshot_reference.v1",
          structured_report_schema_identity: "tilesim.web.structured-performance-report.v2",
          idempotency_header: "Idempotency-Key",
          execution_mode: "synchronous_terminal",
        },
        agent_orchestration_capability: {
          endpoint: "GET /api/agent/orchestration-capabilities",
          snapshot_schema_identity: "tilesim.bridge.agent_orchestration_capability_snapshot.v1",
          catalog_schema_identity: "tilesim.bridge.agent_orchestration_capability_catalog.v1",
          parameter_descriptor_schema_identity: "tilesim.bridge.agent_orchestration_parameter_descriptor.v1",
          catalog_revision: agentOrchestrationCatalog.catalog_revision,
          contract_package_revision: agentOrchestrationCatalog.contract_package_revision,
        },
        endpoints: {},
        run_creation: {
          idempotency_header: "Idempotency-Key",
          idempotency_required: true,
          payload_identity: "canonical_json_sha256",
        },
        run_events: {
          endpoint: "GET /api/runs/{run_id}/events",
          media_type: "text/event-stream",
          resume_header: "Last-Event-ID",
          event_ids: { active: "1", terminal: "2" },
        },
      };
    } else if (path === "/api/health") {
      payload = {
        cli_available: true,
        execution_ready: true,
        versions_match: true,
        state_digests_match: true,
        source_revision: "fixture-source",
        build_revision: "fixture-source",
        source_state_digest: "fixture-source-state",
        build_state_digest: "fixture-source-state",
        deployment_ref: "fixture:f1",
      };
    } else if (path === "/api/catalog") {
      payload = {
        scenarios: [{ scenario_id: "s1_des_example", label: "S1 → S6 synthetic runtime example" }],
        fidelity_policies: ["des", "default"],
        input_modes: ["controls", "json", "trace_package"],
        design_space_modes: ["built_in_synthetic", "strict_s6_manifest"],
        gpu_participation_modes: ["gpu_free"],
        model_ids: ["llama3-8b"],
      };
    } else if (path === "/api/operator-execution" && fixture.operatorDescriptor) {
      payload = fixture.operatorDescriptor;
    } else if (path === "/api/workload-resources" && fixture.workloadEvidence) {
      payload = {
        items: [
          fixture.workloadEvidence.resource,
          {
            ...fixture.workloadEvidence.resource,
            resource_id: "other",
            label: "Other",
            kind: "synthetic",
            seed: "18446744073709551615",
          },
          {
            ...fixture.workloadEvidence.resource,
            resource_id: "canonical",
            label: "Canonical",
            kind: "canonical",
            physical_run_id: "run",
          },
          {
            ...fixture.workloadEvidence.resource,
            resource_id: "package",
            label: "Package",
            kind: "package",
            physical_run_id: "sealed-demo",
          },
        ],
      };
    } else if (path === "/api/workload-intakes/preview" && fixture.workloadEvidence) {
      payload = {
        pd_handoff: route.request().postDataJSON().pd_handoff,
        report_mode: route.request().postDataJSON().report_mode,
        recovery: route.request().postDataJSON().recovery,
        hardware: route.request().postDataJSON().hardware,
        online_policy: route.request().postDataJSON().online_policy,
        resource: fixture.workloadEvidence.resource,
        preview_id: "b".repeat(32),
        input_sha256: "c".repeat(64),
        schema_set_revision: f8SchemaRevision,
        expires_at: Math.floor(Date.now() / 1000) + 600,
      };
    } else if (path === "/api/capabilities") {
      payload = capabilities;
    } else if (path === "/api/experiment-schema") {
      payload = createF8ExperimentDescriptor();
    } else if (path.startsWith("/api/templates/")) {
      payload = { ...(fixture.operatorTemplate ?? fixtureTemplate), scenario_id: path.slice("/api/templates/".length) };
      if (capabilities.routed_contention) {
        payload = structuredClone(payload);
        const graph = payload.topology.topology;
        graph.domains[0].module_binding = graph.module_bindings[0].module_name = "generic_scale_up_des";
        graph.links = [
          {
            link_id: "L0",
            domain_id: "su0",
            src_device: "gpu0",
            dst_device: "gpu1",
            bandwidth_gbps: 100,
            latency_us: 3,
          },
        ];
      }
    } else if (path === "/api/experiments/preview") {
      const graph = route.request().postDataJSON().custom_inputs.topology.topology;
      payload = {
        schema_set_revision: f8SchemaRevision,
        backend_identity: {},
        input_sha256: "a".repeat(64),
        domains: [
          { ...graph.domains[0], links: graph.links, override_params: graph.module_bindings[0].override_params },
        ],
      };
    } else if (path === "/api/trace-packages") {
      payload = tracePackageCatalog;
    } else if (path === "/api/trace-packages/synthetic-package/inspect" && route.request().method() === "POST") {
      payload = {
        schema_version: "tilesim.bridge.trace_package_inspect.v1",
        trace_package_schema_identity: "tilesim.trace_package.v1alpha1",
        schema_set_revision: f8SchemaRevision,
        backend_identity: tracePackageCatalog.backend_identity,
        package: tracePackageCatalog.packages[0],
      };
    } else if (path === "/api/agent/evidence-capabilities") {
      payload = { ...createEvidenceAgentDescriptor(evidenceAgentConfigured), schema_set_revision: f8SchemaRevision };
    } else if (path === "/api/agent/orchestration-capabilities") {
      payload = agentOrchestrationSnapshot || createAgentOrchestrationCapabilitySnapshot();
    } else if (
      path === `/api/runs/${runId}/agent/evidence-analyses` &&
      route.request().method() === "POST" &&
      evidenceAgentHandler
    ) {
      const result = await evidenceAgentHandler({
        request: route.request().postDataJSON(),
        idempotencyKey: route.request().headers()["idempotency-key"],
      });
      await route.fulfill({
        status: result.status,
        contentType: "application/json",
        headers: { "X-TileSim-Schema-Set-Revision": f8SchemaRevision },
        body: JSON.stringify(result.body),
      });
      return;
    } else if (path === "/api/runs" && route.request().method() === "POST" && tracePackageRunHandler) {
      await tracePackageRunHandler({
        request: route.request().postDataJSON(),
        idempotencyKey: route.request().headers()["idempotency-key"],
      });
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          run_id: runId,
          run_name: "Trace package E2E",
          status: "running",
          input_mode: "trace_package",
          created_at: "2026-09-03T00:00:00Z",
          idempotent_replay: false,
        }),
      });
      return;
    } else if (path === `/api/runs/${runId}/events` && tracePackageRunHandler) {
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          "id: 2",
          "event: run",
          `data: ${JSON.stringify({
            run_id: runId,
            run_name: "Trace package E2E",
            status: "completed",
            input_mode: "trace_package",
            created_at: "2026-09-03T00:00:00Z",
            finished_at: "2026-09-03T00:00:01Z",
          })}`,
          "",
          "",
        ].join("\n"),
      });
      return;
    } else if (path === "/api/runs") {
      payload = {
        runs: [
          {
            run_id: runId,
            run_name: fixture.id,
            status: "completed",
            input_mode: "fixture",
            created_at: "2026-08-27T00:00:00Z",
          },
        ],
      };
    } else if (path === `/api/runs/${runId}/reports`) {
      payload = { run_id: runId, reports: fixture.reports };
    } else if (path === `/api/runs/${runId}/artifacts`) {
      payload = {
        schema_version: "tilesim.bridge.artifact_manifest.v2",
        api_version: "tilesim.bridge.api.v1",
        schema_set_revision: f8SchemaRevision,
        run_id: runId,
        artifacts: artifactManifestEntries(fixture),
        rejected_artifacts: [],
      };
    } else if (path.startsWith(`/api/runs/${runId}/files/`)) {
      const artifact = decodeURIComponent(path.slice(`/api/runs/${runId}/files/`.length));
      payload = artifactFor(fixture, artifact);
      if (payload === undefined || payload === null) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: "missing" }),
        });
        return;
      }
    } else {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "unknown" }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: [
        "/api/experiment-schema",
        "/api/operator-execution",
        "/api/trace-packages",
        "/api/trace-packages/synthetic-package/inspect",
        "/api/agent/evidence-capabilities",
        "/api/agent/orchestration-capabilities",
      ].includes(path)
        ? { "X-TileSim-Schema-Set-Revision": f8SchemaRevision }
        : {},
      body: JSON.stringify(payload),
    });
  });
}

async function openFixture(page, fixture, destination = "execution", apiOptions = {}) {
  const [view, section] = destination.split("#");
  const browserFailures = [];
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) {
      browserFailures.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => browserFailures.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500 && !apiOptions.expectedHttpStatuses?.includes(response.status())) {
      browserFailures.push(`response: ${response.status()} ${response.url()}`);
    }
  });
  await installFixtureApi(page, fixture, apiOptions);
  await page.addInitScript(
    ({ id, initialView }) => {
      localStorage.setItem(
        "tilesim-web.dashboard-state.v2",
        JSON.stringify({ view: initialView, runId: id, comparisonIds: [] }),
      );
    },
    { id: runId, initialView: view },
  );
  const path =
    view === "design_space"
      ? "design-space"
      : view === "evidence_lab"
        ? "evidence-lab"
        : view === "evidence_agent"
          ? "evidence-agent"
          : view;
  await page.goto(`/${path}?run=${runId}${section ? `#${section}` : ""}`, { waitUntil: "commit" });
  await expect(page.locator('.app-shell[data-app-ready="true"]')).toBeVisible({ timeout: 30000 });
  if (view === "experiment") {
    await expect(page.locator("fieldset.experiment-page-lock")).toBeVisible({ timeout: 30000 });
  }
  return browserFailures;
}

async function expectNoUnexpectedTextOverflow(page) {
  const offenders = await page.locator("body *").evaluateAll((elements) =>
    elements
      .filter((element) => {
        if (!(element instanceof HTMLElement) || element.clientWidth === 0) return false;
        if (element.matches("pre, select, .artifact-line-pointer") || element.closest("pre")) return false;
        let scrollContainer = element.parentElement;
        while (scrollContainer && scrollContainer !== document.body) {
          if (["auto", "scroll"].includes(getComputedStyle(scrollContainer).overflowX)) return false;
          scrollContainer = scrollContainer.parentElement;
        }
        const style = getComputedStyle(element);
        if (style.clip !== "auto") return false;
        if (
          element.matches(".page-run") &&
          style.textOverflow === "ellipsis" &&
          element.title === element.textContent.trim()
        )
          return false;
        if (["auto", "scroll"].includes(style.overflowX)) return false;
        return element.scrollWidth > element.clientWidth + 1;
      })
      .slice(0, 20)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        className: element.className,
        text: element.textContent.trim().slice(0, 100),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      })),
  );
  expect(offenders).toEqual([]);
}

test("stream delivery compares verified engine and client timestamps on demand", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const requests = {
    schema_version: "tilesim.s1_runtime_request_summaries.v1",
    run_id: runId,
    requests: [
      {
        request_id: "delayed-text",
        arrived: true,
        arrival_time_ps: 0,
        admitted: true,
        admit_time_ps: 0,
        first_batch_issue_time_ps: 0,
        batch_issue_count: 4,
        has_first_token_time: true,
        first_token_time_ps: 45047049817,
        completed: true,
        completion_time_ps: 67193080005,
        final_kv_tokens: 0,
      },
    ],
  };
  fixture.runtimeEvidence = { requests };
  fixture.clientDelivery = {
    schema_version: "tilesim.bridge.client_delivery.v1",
    run_id: runId,
    source: "synthetic_prediction",
    clock_origin: "engine_simulation",
    runtime_sha256: { "runtime-requests": createHash("sha256").update(JSON.stringify(requests)).digest("hex") },
    requests: [
      {
        request_id: "delayed-text",
        first_chunk_ps: 45297049817,
        first_visible_ps: 60086604280,
        last_delivery_ps: 67443080005,
        has_tpot_sample: true,
        tpot_ps: 2452158575,
        ttft_ps: 60086604280,
        end_to_end_latency_ps: 67443080005,
      },
    ],
  };
  let reads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/files/client-delivery")) reads++;
  });
  const errors = await openFixture(page, fixture, "execution");
  const panel = page.getByRole("region", { name: "后端运行期证据" });
  await expect(panel.getByRole("combobox")).toHaveValue("runtime-requests");
  expect(reads).toBe(0);
  await panel.getByRole("button", { name: "按需读取" }).click();
  await panel.getByRole("button", { name: "引擎时间线 delayed-text" }).click();
  const client = panel.locator(".client-track");
  await expect(client).toContainText("首段可见文本");
  await expect(client).toContainText("60086604280");
  await expect(client).toContainText("45297049817");
  await expect(client.locator(".client-rail i")).toHaveCount(3);
  const link = client.getByRole("link", { name: "查看原始证据" });
  await expect(link).toHaveAttribute("href", /evidence_artifact=client-delivery/);
  await expect(link).toHaveAttribute("href", /requests%2F0|requests\/0/);
  expect(reads).toBe(1);
  await link.click();
  await expect(page).toHaveURL(/evidence_artifact=client-delivery/);
  await expect(page.getByText("Worker 已索引", { exact: false })).toBeVisible();
  expect(errors).toEqual([]);
});

test("runtime evidence fixture stays lazy, paged, run-bound, and deep-linkable", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const events = Array.from({ length: 27 }, (_, index) => ({
    kind: "arrival",
    request_id: `fixture-request-${index}`,
    batch_id: "",
    batch_request_ids: [],
    event_time_ps: index,
    logical_step: index,
    kv_tokens: 1,
    active_requests: 1,
  }));
  fixture.runtimeEvidence = {
    events: {
      schema_version: "tilesim.s1_runtime_event_trace.v1",
      run_id: runId,
      trace_name: "fixture-runtime",
      events,
    },
    summary: {
      schema_version: "tilesim.s1_runtime_event_summary.v1",
      run_id: runId,
      has_events: true,
      total_events: 27,
      first_event_time_ps: 0,
      last_event_time_ps: 26,
      peak_active_requests: 1,
      monotonic_time_order: true,
      contiguous_logical_steps: true,
    },
    requests: { schema_version: "tilesim.s1_runtime_request_summaries.v1", run_id: runId, requests: [] },
    analysis: {
      schema_version: "tilesim.s1_runtime_analysis.v1",
      run_id: runId,
      trace_name: "fixture-runtime",
      summary: {
        has_events: true,
        total_events: 27,
        first_event_time_ps: 0,
        last_event_time_ps: 26,
        peak_active_requests: 1,
        monotonic_time_order: true,
        contiguous_logical_steps: true,
      },
      requests: [
        {
          request_id: "fixture-request-0",
          arrived: true,
          arrival_time_ps: 0,
          admitted: true,
          admit_time_ps: 0,
          first_batch_issue_time_ps: 0,
          batch_issue_count: 1,
          has_first_token_time: true,
          first_token_time_ps: "9007199254740993",
          completed: true,
          completion_time_ps: "9007199254740993",
          final_kv_tokens: 1,
        },
      ],
      events,
    },
  };
  let evidenceReads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/files/runtime-events")) evidenceReads += 1;
  });
  const failures = await openFixture(page, fixture, "execution");
  const panel = page.getByRole("region", { name: "后端运行期证据" });
  await expect(panel.getByText("运行期事件 · v1")).toBeVisible();
  expect(evidenceReads).toBe(0);
  await panel.getByRole("button", { name: "按需读取" }).click();
  await expect(panel.locator("tbody tr")).toHaveCount(25);
  expect(evidenceReads).toBe(1);
  await panel.getByRole("button", { name: "下一页" }).click();
  await expect(panel.locator("tbody tr")).toHaveCount(2);
  await panel.getByRole("combobox", { name: "工件" }).selectOption("runtime-requests");
  await panel.getByRole("button", { name: "按需读取" }).click();
  await expect(panel).toContainText("逐请求集合为空（后端已提供空数组）");
  await panel.getByRole("combobox", { name: "工件" }).selectOption("runtime-analysis");
  await panel.getByRole("button", { name: "按需读取" }).click();
  const trigger = panel.getByRole("button", { name: "引擎时间线 fixture-request-0" });
  await trigger.click();
  await expect(panel.locator(".engine-timeline")).toContainText("9007199254740993");
  await expect(panel.locator(".engine-timeline")).toContainText("同刻事件");
  await expect(panel.locator(".engine-rail i")).toHaveCount(2);
  await trigger.click();
  await expect(panel.locator(".engine-timeline")).toHaveCount(0);
  await panel.getByRole("combobox", { name: "工件" }).selectOption("runtime-events");
  await panel.getByRole("link", { name: "查看原始证据" }).first().click();
  await expect(page).toHaveURL(/evidence_artifact=runtime-events/);
  await expect(page.getByText("Worker 已索引", { exact: false })).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Worker 已索引", { exact: false })).toBeVisible();
  expect(failures).toEqual([]);
});

test("synthetic evidence view is stable, accessible, and field-complete", async ({ page }, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture);
  await expect(page.getByRole("heading", { name: "执行与资源", level: 2 })).toBeVisible();
  await expect(page.locator(".flow-node")).toHaveCount(7);
  await expect(page.locator(".execution-current-selection")).toHaveCount(0);
  await expect(page.locator(".run-bound-evidence-panel")).toHaveCount(0);
  await expect(page.locator('.stage-panel, [data-help-anchor="execution-host"]')).toHaveCount(0);
  await expect(page.getByText("统一时间轴记录", { exact: true })).toHaveCount(0);
  const layerDetail = page.locator("#execution-layer-detail");
  await expect(layerDetail).toBeVisible();
  const detailWidth = await layerDetail.evaluate((panel) => panel.offsetWidth / panel.parentElement.clientWidth);
  expect(detailWidth).toBeGreaterThan(0.95);
  await expect(page.locator('.visualization-panel[data-chart-kind="bar"] .execution-chart svg')).toBeVisible();
  const collectiveNode = page.getByRole("button", { name: /集合通信语义模块/ });
  await collectiveNode.click();
  await expect(collectiveNode).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#execution-layer-detail h2")).toHaveText("集合通信语义模块");
  await expect(page.locator('.visualization-panel[data-chart-kind="stacked-bar"] .execution-chart svg')).toBeVisible();
  await expect(
    page.locator('.visualization-panel[data-chart-kind="stacked-bar"] .visualization-title-line .inline-help'),
  ).toBeVisible();
  await page.locator(".flow-node--fabric").click();
  await expect(page.locator(".layer-visualizations .visualization-panel")).toHaveCount(2);
  await expect(page.locator(".layer-visualizations .visualization-empty")).toHaveCount(0);
  const contribution = page
    .locator(".layer-visualizations .visualization-panel")
    .filter({ hasText: "请求级 Fabric 时间构成" });
  await contribution.getByRole("button", { name: "显示表格" }).click();
  const rowLink = contribution.getByRole("row").filter({ hasText: "req-0" }).getByRole("link");
  await expect(rowLink).toBeVisible();
  const target = new URL(await rowLink.getAttribute("href"), page.url());
  expect(target.searchParams.get("evidence_pointer")).toBe("/system_summary/request_fabric_contributions/0");
  await expect(page.getByText("证据范围受限", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );

  await page.getByRole("button", { name: "原始证据", exact: true }).click();
  await expect(page.locator("header[data-help-anchor='raw_evidence-open']")).toBeVisible();
  await page.locator(".json-artifact-panel select").selectOption("metrics");
  await expect(page.locator(".json-artifact-meta")).toContainText("Worker 已索引");
  await page.locator(".json-artifact-panel select").evaluate((select) => {
    select.value = "validation";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    select.value = "metrics";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator(".artifact-line-text").filter({ hasText: "device_latency_us" }).first()).toBeVisible();
  await page.locator(".json-search-field input").fill("device_latency_us");
  await expect(page.locator(".artifact-line-text").filter({ hasText: "device_latency_us" }).first()).toBeVisible();
  await expect(page.locator(".json-artifact-meta")).toContainText("个匹配行");

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);

  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  expect(browserFailures).toEqual([]);
  await page.getByRole("button", { name: "执行与资源", exact: true }).click();
  const chart = page.locator(".layer-visualizations .execution-chart").first();
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.locator("svg")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page).toHaveScreenshot(`synthetic-evidence-${testInfo.project.name}.png`, { fullPage: true });
});

test("validation scope leads to the reported gap in the same run", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  fixture.reports.validation.claim_scope_summary = "Only the reported synthetic workload is covered.";
  const failures = await openFixture(page, fixture, "validation");
  await expect(page).toHaveURL(`/overview?run=${runId}`);
  await expect(page.locator(".app-sidebar").getByText("结果可信度")).toHaveCount(0);
  const scope = page.locator('[data-help-anchor="overview-confidence"]');
  await expect(scope.locator(".confidence-gaps b")).toHaveText("1");
  await expect(scope).not.toHaveAttribute("open", "");
  for (const width of [1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(scope.locator("summary")).toBeInViewport();
    await expectNoUnexpectedTextOverflow(page);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
    if (width === 1180) await page.getByRole("button", { name: "切换到深色模式" }).click();
  }
  const gaps = page.locator(".gap-panel");
  await expect(gaps).toBeHidden();
  await page.locator(".validation-evidence-disclosure > summary").focus();
  await page.keyboard.press("Enter");
  await expect(gaps).toBeVisible();
  await expect(scope).toContainText(fixture.reports.validation.claim_scope_summary);
  await gaps.getByRole("link").click();
  await expect(page).toHaveURL(/raw-evidence\?run=run-fixture-f1&evidence_artifact=validation/);
  await expect(page.locator(".artifact-evidence-target")).toContainText("/open_gaps/0");
  expect(failures).toEqual([]);
});

test("glossary stays bilingual across execution, performance and validation", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  fixture.reports.validation.trace_provenance.trace_kind = "future_trace_kind";
  fixture.reports.metrics.trace_provenance.trace_kind = "future_trace_kind";
  const browserFailures = await openFixture(page, fixture, "execution");
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.getByRole("button", { name: "切换到深色模式" }).click();

  await page.getByRole("button", { name: /工作负载抽象与负载描述语言模块/ }).click();
  const provenance = page.locator('.visualization-panel[data-chart-kind="matrix"]');
  await expect(provenance).toContainText("输入来源模式");
  await expect(provenance).toContainText("人工生成 Trace");
  await expect(provenance).toContainText("由生成器产生，不是真实采集");
  await expect(provenance).not.toContainText("技术字段：source_mode = synthetic_trace");
  await expect(provenance).toContainText("未识别值");
  await expect(provenance).not.toContainText("trace_kind = future_trace_kind");

  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(provenance).toContainText("Input source mode");
  await expect(provenance).toContainText("Synthetic trace");
  await expect(provenance).not.toContainText("Technical field: source_mode = synthetic_trace");
  await expect(provenance).not.toContainText("source mode = synthetic trace");

  await page.goto(`/metrics?run=${runId}`, { waitUntil: "domcontentloaded" });
  const metricsDetails = page.locator(".visualization-panel").first();
  await metricsDetails.getByRole("button", { name: "Show table" }).click();
  await expect(metricsDetails.getByRole("table")).toBeVisible();
  await expect(metricsDetails).not.toContainText("Technical field: derivation = unit_conversion");

  await page.getByRole("button", { name: "View communication bottlenecks", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/metrics\\?run=${runId}#communication$`));
  await expect(page.getByRole("heading", { name: "Longest communication wait" })).toBeVisible();
  await page.locator(".fabric-visualization-disclosure > summary").click();
  const fabricDetails = page.locator("#communication .visualization-panel").first();
  await fabricDetails.getByRole("button", { name: "Show table" }).click();
  await expect(fabricDetails.getByRole("table")).toBeVisible();

  await expect(page.getByRole("button", { name: "View communication bottlenecks", exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.getByRole("button", { name: "View slow-request causes", exact: true }).click();
  await expect(page).toHaveURL(/\/execution\?.*#request-evidence$/);
  await page.getByRole("button", { name: "Tail-latency attribution" }).click();
  await expect(page.locator(".attribution-ranking-panel")).toContainText(
    "Queueing-wait contribution reported by the fixture.",
  );
  await page.locator(".attribution-cause-disclosure summary").click();
  await expect(page.locator(".cause-chain")).toContainText("Runtime batching wait");
  await expect(page.locator(".cause-chain")).not.toContainText("cause_code = runtime_batching_delay");
  await expect(page.locator(".cause-chain")).toContainText("waited before its first batch");

  await page.goto(`/?view=validation&run=${runId}&evidence_request=req-0`, { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(`/overview?run=${runId}&evidence_request=req-0`);
  await page.locator(".validation-evidence-disclosure > summary").click();
  await expect(page.locator(".provenance-grid")).toContainText("Input source mode");
  await expect(page.locator(".provenance-grid")).toContainText("Calibration level");
  await expect(page.locator(".validation-claim")).toContainText("Allowed claim scope");
  await expect(page.locator(".provenance-grid")).not.toContainText("Technical field: calibration_level = uncalibrated");
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await expectNoUnexpectedTextOverflow(page);
  const sourceHelp = page.locator(".provenance-grid article").first().locator(".inline-help__trigger");
  await sourceHelp.hover();
  await expect(sourceHelp).not.toHaveAttribute("title");
  const sourceTooltipGeometry = await page.locator(".provenance-grid").evaluate((grid) => {
    const bubble = grid.querySelector(".inline-help__bubble");
    if (!bubble) return null;
    const gridRect = grid.getBoundingClientRect();
    const bubbleRect = bubble.getBoundingClientRect();
    return {
      gridOverflow: getComputedStyle(grid).overflow,
      bubbleBottom: bubbleRect.bottom,
      gridBottom: gridRect.bottom,
    };
  });
  expect(sourceTooltipGeometry).toMatchObject({ gridOverflow: "visible" });
  expect(sourceTooltipGeometry?.bubbleBottom).toBeGreaterThan(sourceTooltipGeometry?.gridBottom || 0);
  expect(browserFailures).toEqual([]);
});

for (const [legacy, destination, section, evidence] of [
  ["fabric", "metrics", "communication", ".fabric-request-table"],
  ["attribution", "execution", "request-evidence", ".run-bound-evidence-panel"],
]) {
  test(`legacy /${legacy} deep link preserves the run and request in /${destination}`, async ({ page }) => {
    const fixture = fixtureCase("synthetic-s1-s6-complete");
    addWeek8Contracts(fixture, "req-0");
    await installFixtureApi(page, fixture);
    const query = `?run=${runId}&evidence_request=req-0`;
    await page.goto(`/${legacy}${query}`);
    await expect(page).toHaveURL(`/${destination}${query}#${section}`);
    await expect(page.locator(`#${section} ${evidence}`)).toContainText("req-0");
    await expect(page.getByRole("navigation", { name: "主导航" }).locator('[aria-current="page"]')).toHaveText(
      destination === "metrics" ? "性能与瓶颈" : "执行与资源",
    );
  });
}

test("desktop routes preserve run deep links and browser history", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "execution");
  await expect(page.locator(".evidence-strip")).toContainText("synthetic-s1-s6-complete");
  await expect(page).toHaveURL(new RegExp(`/execution\\?run=${runId}$`));
  await page.getByRole("button", { name: "性能与瓶颈", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/metrics\\?run=${runId}$`));
  await expect(page.getByRole("heading", { name: "请求表现" })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/execution\\?run=${runId}$`));
  await expect(page.getByRole("heading", { name: "执行与资源", level: 2 })).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(new RegExp(`/execution\\?run=${runId}$`));
  await expect(page.getByRole("heading", { name: "执行与资源", level: 2 })).toBeVisible();
  expect(browserFailures).toEqual([]);
});

test("F6B request evidence stays run-bound across peer resources and S7-S9 pages", async ({ page }, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const longRequestId = `req-${"长请求-LongRequest-".repeat(18)}`;
  fixture.inputs.runtime_trace.requests[0].request_id = longRequestId;
  fixture.reports.metrics.request_metrics[0].request_id = longRequestId;
  fixture.reports.metrics.system_summary.request_fabric_contributions[0].request_id = longRequestId;
  fixture.reports.metrics.system_summary.phase_fabric_contributions.forEach((phase) => {
    phase.request_id = longRequestId;
  });
  fixture.reports.tail.explained_entity.id = longRequestId;
  addWeek8Contracts(fixture, longRequestId);
  const browserFailures = await openFixture(page, fixture, "execution#request-evidence");

  const panel = page.locator(".run-bound-evidence-panel");
  await expect(panel.getByRole("heading", { name: "请求证据链" })).toBeVisible();
  await expect(panel.locator("select")).toHaveValue(longRequestId);
  await expect.poll(() => new URL(page.url()).searchParams.get("evidence_request")).toBe(longRequestId);
  await expect(panel.locator(".run-bound-peer-group .run-bound-node")).toHaveCount(3);
  await expect(panel.locator(".run-bound-peer-group .run-bound-node").nth(0)).toContainText("KV Cache");
  await expect(panel.locator(".run-bound-peer-group .run-bound-node").nth(1)).toContainText("设备执行");
  await expect(panel.locator(".run-bound-peer-group .run-bound-node").nth(2)).toContainText("集合通信");
  await expect(panel.locator(".run-bound-output-node").filter({ hasText: "统一仿真执行" })).toContainText("已绑定");
  await expect(panel.locator(".run-bound-output-node").filter({ hasText: "校准与验证" })).toContainText("已绑定");
  await expect(panel.locator(".run-bound-output-node").filter({ hasText: "指标与归因" })).toContainText("已绑定");
  await expect(panel.locator(".week8-execution-panel")).toContainText("执行详情");
  await panel.locator(".week8-execution-panel summary").click();
  await expect(panel.locator(".week8-execution-panel")).toContainText("partitioned_des");
  await expect(panel.locator(".week8-execution-panel")).toContainText("synthetic_trace");
  await panel.locator(".week8-execution-panel summary").click();
  const chart = page.locator(".layer-visualizations .execution-chart").first();
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.locator("svg")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page).toHaveScreenshot(`request-evidence-${testInfo.project.name}.png`, { fullPage: true });

  const toggle = page.getByRole("button", { name: "查看证据链", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page).toHaveURL(/\/execution\?/);
  expect(new URL(page.url()).searchParams.get("run")).toBe(runId);
  expect(new URL(page.url()).searchParams.get("evidence_request")).toBe(longRequestId);
  await expect(page.getByRole("heading", { name: "执行与资源", level: 2 })).toBeVisible();

  await page.getByRole("button", { name: "性能与瓶颈", exact: true }).click();
  await expect(page.locator(".run-bound-evidence-panel")).toHaveCount(0);
  await page.getByRole("button", { name: "运行概览", exact: true }).click();
  await expect(page.locator(".run-bound-evidence-panel")).toHaveCount(0);
  await page.getByRole("button", { name: "性能与瓶颈", exact: true }).click();
  await page.getByRole("button", { name: `联动请求 ${longRequestId}`, exact: true }).click();
  await expect(page).toHaveURL(/\/execution\?.*#request-evidence$/);
  await expect(page.locator(".run-bound-evidence-panel")).toHaveCount(1);
  await expect(page.locator(".run-bound-evidence-panel select")).toHaveValue(longRequestId);

  await page.locator(".run-bound-evidence-panel select").focus();
  await expect(page.locator(".run-bound-evidence-panel select")).toBeFocused();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);

  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.getByRole("heading", { name: "Request evidence chain" })).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(".run-bound-evidence-panel select")).toHaveValue(longRequestId);
  expect(
    await page
      .locator(".run-bound-page-links a")
      .first()
      .evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration)),
  ).toBeLessThanOrEqual(0.001);
  expect(browserFailures).toEqual([]);
});

test("F9B read-only Agent exposes formal provider unavailability without mock claims", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const browserFailures = await openFixture(page, fixture, "evidence_agent");

  await expect(page.getByRole("heading", { name: "AI 解释" })).toBeVisible();
  await expect(page.locator(".evidence-agent-unavailable")).toContainText("provider_unavailable");
  await expect(page.getByRole("button", { name: "生成解释" })).toBeDisabled();
  await expect(page.locator(".evidence-agent-claims > li")).toHaveCount(0);
  await expect(page.locator(".evidence-agent-policy-disclosure")).not.toHaveAttribute("open", "");
  await page.locator(".evidence-agent-policy-disclosure > summary").click();
  await expect(page.locator(".evidence-agent-policy-disclosure")).toHaveAttribute("open", "");
  await expect(page.locator(".evidence-agent-identity-grid")).toContainText(
    "tilesim.bridge.evidence_agent_descriptor.v2",
  );
  await expect(page.locator(".evidence-agent-contract-grid")).toContainText("redacted_terminal_metadata_only");
  await expect(page.locator(".evidence-agent-contract-grid")).toContainText("terminal_result_not_retained");
  await expect(page.locator(".evidence-agent-contract-grid")).toContainText("forbidden");
  await expect(page.locator(".evidence-agent-contract-grid")).toContainText("verified_snapshot_read");
  await expect(page.locator(".evidence-agent-contract-grid")).toContainText("内存、设备与集合通信");
  await expect(page.locator(".evidence-agent-contract-grid")).toContainText("校准、验证与归因输出");
  await expect(page.locator(".evidence-agent-retention-list li")).toHaveCount(7);
  await expect(page.locator(".evidence-agent-retention-list li")).toHaveText([
    /用户问题.*禁止留存/,
    /snapshot payload.*禁止留存/,
    /artifact payload.*禁止留存/,
    /Provider raw response.*禁止留存/,
    /validated model claims.*禁止留存/,
    /credential.*禁止留存/,
    /hidden reasoning.*禁止留存/,
  ]);
  await expect(page.locator(".evidence-agent-terminal-list li")).toHaveCount(5);
  for (const status of ["HTTP 409", "HTTP 502", "HTTP 503", "HTTP 504"]) {
    await expect(page.locator(".evidence-agent-terminal-list")).toContainText(status);
  }
  await expect(page.locator(".evidence-agent-terminal-list")).toContainText("tilesim.bridge.error.v1");
  await expect(page.locator(".evidence-agent-terminal-list")).toContainText(
    "tilesim.bridge.evidence_agent_response.v1",
  );
  await expect(page.locator(".evidence-agent-terminal-list")).toContainText("field_path=/headers/Idempotency-Key");
  await expect(page.locator(".evidence-agent-terminal-list")).toContainText("retryable=false");
  await expect(page.locator(".evidence-agent-terminal-list")).toContainText(
    "completion_state=refused · reason_code=provider_unavailable",
  );
  const requestSelect = page.locator(".evidence-agent-compose select").first();
  await requestSelect.focus();
  await expect(requestSelect).toBeFocused();
  await requestSelect.selectOption("req-0");
  await expect(requestSelect).toHaveValue("req-0");
  await expect.poll(() => new URL(page.url()).searchParams.get("evidence_request")).toBe("req-0");

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );

  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.getByRole("heading", { name: "AI explanation" })).toBeVisible();
  await expect(page.locator(".evidence-agent-unavailable")).toContainText("provider_unavailable");
  await expect(page.getByText("Replay and terminal recovery", { exact: true })).toBeVisible();
  await expect(
    page.locator(".evidence-agent-contract-grid").getByText("Metadata-only retention", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Formal HTTP terminals", { exact: true })).toBeVisible();
  await expect(page.getByText("Provider unavailable", { exact: true })).toBeVisible();
  await expect(page.locator(".evidence-agent-retention-list li").first()).toContainText("Retention prohibited");
  await expectNoUnexpectedTextOverflow(page);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload({ waitUntil: "domcontentloaded" });
  expect(
    await page
      .locator(".evidence-agent-contract-card")
      .first()
      .evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration)),
  ).toBeLessThanOrEqual(0.001);
  expect(browserFailures).toEqual([]);
});

test("Evidence Agent validates citations, terminal states, stale isolation, and recovery boundaries", async ({
  page,
}) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const submissions = [];
  const browserFailures = await openFixture(page, fixture, "evidence_agent", {
    evidenceAgentConfigured: true,
    expectedHttpStatuses: [409, 502, 503, 504],
    evidenceAgentHandler: async ({ request, idempotencyKey }) => {
      const mode = request.user_question.content;
      submissions.push({ mode, idempotencyKey, taskKind: request.task_kind });
      if (mode === "recovery") {
        return {
          status: 409,
          body: {
            schema_version: "tilesim.bridge.error.v1",
            error: {
              code: "terminal_result_not_retained",
              message: "The prior claims terminal was intentionally not retained.",
              field_path: "/headers/Idempotency-Key",
              retryable: false,
            },
            request_id: "fixture-terminal-result-not-retained",
          },
        };
      }
      if (mode === "server-mismatch") {
        return {
          status: 409,
          body: {
            schema_version: "tilesim.bridge.error.v1",
            error: {
              code: "idempotency_payload_mismatch",
              message: "The key is already bound to a different canonical payload.",
              field_path: "/headers/Idempotency-Key",
              retryable: false,
            },
            request_id: "fixture-idempotency-payload-mismatch",
          },
        };
      }
      const status = { failed: 502, provider_unavailable: 503, timeout: 504 }[mode] || 200;
      return { status, body: createEvidenceAgentTerminal(request, mode) };
    },
  });

  await page.locator(".evidence-agent-compose select").first().selectOption("req-0");
  const taskRadios = page.locator('.evidence-agent-task-cards input[type="radio"]');
  await expect(taskRadios).toHaveCount(4);
  await expect(taskRadios.first()).toBeChecked();
  await taskRadios.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(taskRadios.nth(1)).toBeChecked();
  const preview = page.locator(".evidence-agent-submission-preview");
  await expect(preview).toContainText("req-0");
  await expect(preview).toContainText(/\d+ 个精确引用位置，来自 \d+ 份工件/);
  await expect(preview).toContainText("仅为合成证据");
  await expect(preview).toContainText("服务上限 30 秒");
  await preview.locator(":scope > details > summary").click();
  await expect(preview).toContainText("synthetic_trace");
  await expect(preview).toContainText("requested_fidelity");
  await expect(preview).toContainText("resolved_fidelity");
  const question = page.locator(".evidence-agent-question textarea");
  const submit = page.getByRole("button", { name: "生成解释" });

  await question.fill("completed");
  await submit.click();
  await expect(page.locator(".evidence-agent-state").last()).toHaveText("解释已生成，待确认");
  await expect(page.locator(".evidence-agent-claims > li")).toHaveCount(1);
  const claimEvidence = page.locator(".evidence-agent-claim-evidence");
  await expect(claimEvidence).not.toHaveAttribute("open", "");
  await claimEvidence.locator(":scope > summary").click();
  await expect(page.locator(".evidence-agent-citations a")).toHaveAttribute("href", /evidence_pointer=(%2F|\/)/);
  const citationIdentity = page.locator(".evidence-agent-citation-identity");
  await expect(citationIdentity).not.toHaveAttribute("open", "");
  await citationIdentity.locator(":scope > summary").click();
  await expect(citationIdentity).toContainText("json_pointer");
  await expect(citationIdentity).toContainText("subject");
  await expect(citationIdentity).toContainText("sha256");
  const completedSubmission = submissions.at(-1);
  expect(completedSubmission.taskKind).toBe("explain_tail");
  await submit.click();
  await expect.poll(() => submissions.filter((entry) => entry.mode === "completed").length).toBe(2);
  expect(submissions.at(-1).idempotencyKey).toBe(completedSubmission.idempotencyKey);
  const completedReplayCount = submissions.length;
  await question.fill("different canonical payload");
  await expect(submit).toBeDisabled();
  await expect(page.getByText(/前端已阻止冲突提交/)).toBeVisible();
  expect(submissions).toHaveLength(completedReplayCount);
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem("tilesim-web.evidence-agent-submission.v1") || "null")),
    )
    .toMatchObject({ idempotencyKey: completedSubmission.idempotencyKey });
  await page.getByRole("button", { name: "放弃旧分析并开始新问题" }).click();
  await expect(question).toBeFocused();

  await question.fill("stale");
  await submit.click();
  await expect(page.getByText("结果与当前证据绑定不再匹配")).toBeVisible();
  await expect(page.locator(".evidence-agent-claims > li")).toHaveCount(0);
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "明确放弃当前分析并开始新分析" }).click();

  for (const [mode, label, boundary] of [
    ["partial", "部分结果", "未完成部分不会由前端补写"],
    ["refused", "已拒答", "服务已正式拒答"],
    ["truncated", "输出已截断", "不能视为完整回答"],
    ["failed", "生成失败", "正式 HTTP 502 EvidenceAgentResponse"],
    ["provider_unavailable", "AI 服务暂不可用", "正式 HTTP 503 EvidenceAgentResponse"],
    ["timeout", "请求超时", "正式 HTTP 504 EvidenceAgentResponse"],
  ]) {
    await question.fill(mode);
    await submit.click();
    await expect(page.locator(".evidence-agent-state").last()).toHaveText(label);
    await expect(page.locator(`.evidence-agent-result-boundary[data-state="${mode}"]`)).toContainText(boundary);
    await page.getByRole("button", { name: "明确放弃当前分析并开始新分析" }).click();
  }

  await question.fill("recovery");
  await submit.click();
  await expect(page.getByText("无法恢复先前的 claims 终态")).toBeVisible();
  await expect(page.locator(".evidence-agent-unavailable code")).toHaveText("terminal_result_not_retained");
  await expect(submit).toBeDisabled();
  const recoverySubmission = submissions.at(-1);
  expect(recoverySubmission.mode).toBe("recovery");
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem("tilesim-web.evidence-agent-submission.v1") || "null")),
    )
    .toMatchObject({ idempotencyKey: recoverySubmission.idempotencyKey });
  await page.waitForTimeout(150);
  expect(submissions.filter((entry) => entry.mode === "recovery")).toHaveLength(1);

  const discardUnretained = page.getByRole("button", { name: "明确放弃该终态并开始新分析" });
  await discardUnretained.focus();
  await expect(discardUnretained).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toBeFocused();
  await expect(submit).toBeEnabled();
  await expect(page.getByText("无法恢复先前的 claims 终态")).toHaveCount(0);

  await question.fill("server-mismatch");
  await submit.click();
  await expect(page.getByText("幂等键已绑定到不同载荷")).toBeVisible();
  await expect(page.locator(".evidence-agent-unavailable code")).toHaveText("idempotency_payload_mismatch");
  await expect(submit).toBeDisabled();
  const serverMismatchSubmission = submissions.at(-1);
  expect(serverMismatchSubmission.mode).toBe("server-mismatch");
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem("tilesim-web.evidence-agent-submission.v1") || "null")),
    )
    .toMatchObject({ idempotencyKey: serverMismatchSubmission.idempotencyKey });
  await page.waitForTimeout(150);
  expect(submissions.filter((entry) => entry.mode === "server-mismatch")).toHaveLength(1);
  const discardMismatch = page.getByRole("button", { name: "明确放弃旧分析并开始新分析" });
  await discardMismatch.focus();
  await expect(discardMismatch).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toBeFocused();
  await expect(submit).toBeEnabled();
  await expect(page.getByText("幂等键已绑定到不同载荷")).toHaveCount(0);
  expect(browserFailures).toEqual([]);
});

test("Week 7 evidence chain exposes calibration, lineage, and deterministic orchestration", async ({ page }) => {
  test.slow();
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "execution");

  await page.getByRole("button", { name: /校准与追踪/ }).click();
  await expect(page).toHaveURL(/\/evidence-lab$/);
  await expect(page.getByRole("heading", { name: "离线校准工作流" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "报告字段证据血缘" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "固定工具调用编排" })).toBeVisible();
  await expect(page.locator(".week7-section").first()).not.toHaveAttribute("open", "");
  await page.locator(".week7-section").first().locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".week7-timeline li")).toHaveCount(5);
  await expect(page.getByText("offline_fixture_consistency")).toBeVisible();
  await expect(page.getByText("workflow_consistency_only")).toBeVisible();
  // Evidence Lab owns its own query loading state. The shared dashboard
  // restore can still finish in parallel when two fixture workers start at
  // once, so allow that unrelated overlay to settle before inspecting the
  // expanded evidence sections.
  await expect(page.locator(".global-busy")).toHaveCount(0, { timeout: 15_000 });
  await page.locator(".week7-section").nth(2).locator(":scope > summary").click();
  await expect(page.getByText("partial", { exact: true })).toBeVisible();
  await expect(page.getByText("H100")).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);

  await page.getByRole("button", { name: "性能与瓶颈", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/metrics\\?run=${runId}$`));
  await expect(page.getByRole("heading", { name: "请求表现" })).toBeVisible();
  await page.getByRole("button", { name: /校准与追踪/ }).click();
  await expect(page).toHaveURL(/\/evidence-lab$/);
  await expect(page.getByRole("heading", { name: "离线校准工作流" })).toBeVisible();

  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.getByRole("heading", { name: "Offline calibration workflow" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Report-field evidence lineage" })).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/evidence-lab$/);
  await expect(page.getByRole("heading", { name: "Fixed tool-call orchestration" })).toBeVisible();
  expect(browserFailures).toEqual([]);
});

test("disconnected deep links never claim that an unavailable run is loaded", async ({ page }) => {
  await page.route(/^https?:\/\/[^/]+\/api(?:\/|$)/, (route) => route.abort("connectionrefused"));
  await page.goto("/execution?run=run-unavailable", { waitUntil: "domcontentloaded" });

  await expect(page.getByRole("alert")).toContainText("run-unavailable");
  await expect(page.getByRole("alert")).toContainText("没有展示");
  await expect(page.locator(".evidence-identity strong")).not.toContainText("run-unavailable");
});

test("overview exposes only artifacts present in the trusted manifest", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const expected = artifactManifestEntries(fixture);
  await openFixture(page, fixture, "overview");
  await page.locator(".artifact-disclosure summary").click();

  await expect(page.locator(".artifact-disclosure .artifact-link")).toHaveCount(expected.length);
  await expect(page.locator('.artifact-link[href*="/files/metadata"]')).toHaveCount(0);
  await expect(page.locator('.artifact-link[href*="/files/design-space"]')).toHaveCount(1);
});

test("hash-bound evidence links locate JSON Pointers and survive reload", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "metrics");
  const evidenceLink = page.getByRole("link", { name: "吞吐证据" });
  await expect(evidenceLink).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  await evidenceLink.click();

  await expect(page).toHaveURL(/\/raw-evidence\?run=run-fixture-f1&evidence_artifact=metrics/);
  await expect(page.getByRole("heading", { name: "原始证据", exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "原始证据", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".execution-view")).toHaveCount(0);
  await expect(page.locator("header[data-help-anchor='raw_evidence-open']")).toBeVisible();
  await expect(page.locator(".json-artifact-meta")).toContainText("SHA-256");
  await expect(page.locator(".artifact-evidence-target")).toContainText("/summary/throughput_requests_per_second");
  await expect(page.locator(".artifact-virtual-line--active")).toContainText("throughput_requests_per_second");

  await page.goBack();
  await expect(page).toHaveURL(/\/metrics\?run=run-fixture-f1$/);
  await page.goForward();
  await expect(page.locator(".artifact-evidence-target")).toContainText("/summary/throughput_requests_per_second");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(".artifact-evidence-target")).toContainText("/summary/throughput_requests_per_second");
  await expect(page.locator(".artifact-virtual-line--active")).toContainText("throughput_requests_per_second");

  await page.getByRole("button", { name: "运行概览", exact: true }).click();
  const details = page.locator(".validation-evidence-disclosure");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".validation-disclosure").first()).not.toHaveAttribute("open", "");
  await page.locator(".validation-disclosure").filter({ hasText: "逐项验证记录" }).locator("summary").click();
  await expect(page.locator(".check-row .artifact-evidence-link").first()).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  await page.getByRole("button", { name: "性能与瓶颈", exact: true }).click();
  await page.getByRole("button", { name: "查看慢请求原因", exact: true }).click();
  await page.getByRole("button", { name: "尾延迟归因", exact: true }).click();
  await expect(page.locator(".ranking-row .artifact-evidence-link")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "归因守恒与传播审计" })).toBeVisible();
  await expect(page.locator(".attribution-audit-grid")).toHaveCount(0);
  await page.locator(".attribution-audit > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".attribution-audit-grid")).toContainText("部分归因证据");
  await expect(page.locator(".attribution-audit")).toContainText("required_propagation_node_missing_or_unresolved");
  await expectNoUnexpectedTextOverflow(page);

  expect(browserFailures).toEqual([]);
});

test("hash-bound evidence links reject a mismatched SHA-256 before displaying content", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "metrics");
  await page.goto(
    "/execution?run=run-fixture-f1&evidence_artifact=metrics&evidence_sha=" +
      "b".repeat(64) +
      "&evidence_pointer=%2Fsummary%2Fthroughput_requests_per_second",
    { waitUntil: "commit" },
  );
  await expect(page.locator('.app-shell[data-app-ready="true"]')).toBeVisible({ timeout: 30000 });
  await expect(page).toHaveURL(/\/raw-evidence\?run=run-fixture-f1&evidence_artifact=metrics/);
  await expect(page.locator(".json-artifact-empty--error")).toContainText("SHA-256");
  await expect(page.locator(".artifact-virtual-viewer")).toHaveCount(0);
  expect(browserFailures).toEqual([]);
});

test("execution shows a single reported note alongside its trace boundary", async ({ page }, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const stage = fixture.reports.execution_envelope.stages.find((item) => item.subsystem === "S1");
  stage.detail = "Scheduler note from the imported report.";
  const failures = await openFixture(page, fixture);
  const detail = page.locator(".execution-detail-disclosure");
  if (!(await detail.evaluate((element) => element.open))) await detail.locator(":scope > summary").click();
  const section = page.locator(".layer-context-disclosure");
  await section.locator("summary").first().focus();
  await page.keyboard.press("Enter");
  await expect(section).toContainText(stage.detail);
  await expect(section).not.toContainText("本次报告没有提供说明。");
  await expect(section).toContainText("独立 canonical trace");
  await expect(page.locator(".layer-status-summary a").first()).toHaveAttribute("href", /raw-evidence/);
  for (const appearance of ["light", "dark"]) {
    if (appearance === "dark") await page.getByRole("button", { name: "切换到深色模式" }).click();
    await section.scrollIntoViewIfNeeded();
    await section.screenshot({ path: testInfo.outputPath(`execution-notes-${appearance}.png`) });
  }
  expect(failures).toEqual([]);
});

test("raw evidence is a standalone workspace tool, while execution remains focused", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "execution");
  await expect(page.locator(".evidence-identity strong")).toHaveText(fixture.id);
  await expect(page.locator(".json-artifact-panel")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "AI 解释", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "原始证据", exact: true }).click();
  await expect(page).toHaveURL(/\/raw-evidence\?run=run-fixture-f1$/);
  await expect(page.locator("header[data-help-anchor='raw_evidence-open']")).toBeVisible();
  await expect(page.locator(".json-artifact-panel > summary")).toHaveCount(0);
  await expect(page.locator(".artifact-virtual-viewer")).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.getByRole("button", { name: "切换到深色模式" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("demo metrics remains inspectable after lossless integer normalization", async ({ page }) => {
  await page.goto("/raw-evidence", { waitUntil: "domcontentloaded" });
  const panel = page.locator(".json-artifact-panel");
  await expect(panel.locator("header[data-help-anchor='raw_evidence-open']")).toBeVisible();
  await panel.locator("select").selectOption("metrics");
  await expect(panel.locator(".artifact-virtual-viewer")).toBeVisible();
  await expect(panel.locator(".json-artifact-meta")).toContainText("Worker 已索引");
  await expect(panel.locator(".json-artifact-empty--error")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "复制完整 JSON" })).toBeEnabled();
  await panel.getByRole("searchbox", { name: "搜索字段或值" }).fill("record_count");
  await expect(panel.locator(".artifact-virtual-line--active")).toContainText('"record_count": 49');
});

test("replay puts stage selection and its run-bound evidence on the timeline", async ({ page }, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  Object.assign(fixture.reports.execution_envelope, executionReplayEnvelopeFixture, {
    run_id: runId,
    evidence_refs: [],
  });
  const failures = await openFixture(page, fixture, "replay");
  const player = page.locator(".execution-replay-panel");
  await expect(player.locator(".replay-summary")).not.toHaveAttribute("open", "");
  const stage = player.locator(".replay-marker--stage").first();
  await stage.focus();
  await stage.press("Enter");
  const details = player.locator(".replay-details");
  await expect(details.getByRole("heading")).toHaveText(await stage.getAttribute("aria-label"));
  const evidence = details.getByRole("link", { name: "查看阶段证据" });
  await expect(evidence).toBeVisible();
  const target = new URL(await evidence.getAttribute("href"), page.url());
  const envelope = artifactManifestEntries(fixture).find((entry) => entry.artifact_id === "execution-envelope");
  expect(target.searchParams.get("run")).toBe(runId);
  expect(target.searchParams.get("evidence_artifact")).toBe("execution-envelope");
  expect(target.searchParams.get("evidence_sha")).toBe(envelope.sha256);
  expect(target.searchParams.get("evidence_pointer")).toBe("/stages/0");
  const overview = player.getByRole("tab", { name: "执行概览" });
  await overview.press("ArrowRight");
  await expect(player.getByRole("tab", { name: "集合通信" })).toBeFocused();
  await player.getByRole("tab", { name: "集合通信" }).press("Home");
  await expect(overview).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("replay-overview.png") });
  expect(failures).toEqual([]);
});

test("analysis charts keep complete tables and bind selected points to the current run artifact identity", async ({
  page,
}, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "metrics");
  const panel = page.locator(".visualization-panel").filter({ hasText: "请求延迟比较" }).first();
  await expect(panel.locator(".visualization-reading-protocol")).toHaveCount(0);
  await expect(panel.locator(".visualization-title-line .inline-help__bubble")).toContainText("首次响应");
  await expect(panel.locator(".execution-chart svg")).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath("latency-chart.png") });
  await panel.getByRole("button", { name: "显示表格" }).click();
  await expect(panel.locator(".visualization-table-scroll tbody tr")).toHaveCount(
    fixture.reports.metrics.request_metrics.length,
  );
  await expect(panel).not.toContainText(/查看数据与证据|字段范围|metrics:\/|技术字段|unit_conversion|status =/);
  // The fixture does not report a TTFT sample. The UI must preserve that
  // unavailable state instead of rendering a fabricated zero.
  await expect(panel.locator(".visualization-table-scroll")).toContainText("不可用");

  // Missing samples are intentionally not clickable chart marks. Use the
  // authoritative row evidence link to verify run/artifact identity instead.
  const selectedLink = panel.locator(".visualization-table-scroll a.artifact-evidence-link").first();
  await expect(selectedLink).toBeVisible();
  const target = new URL(await selectedLink.getAttribute("href"), "http://tilesim.local");
  const metricsArtifact = artifactManifestEntries(fixture).find((entry) => entry.artifact_id === "metrics");
  expect(target.searchParams.get("run")).toBe(runId);
  expect(target.searchParams.get("evidence_artifact")).toBe("metrics");
  expect(target.searchParams.get("evidence_sha")).toBe(metricsArtifact.sha256);
  expect(target.searchParams.get("evidence_pointer")).toBe("/request_metrics/0");
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("reported latency and activity labels are legible in both appearances", async ({ page }, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const metrics = fixture.reports.metrics;
  const request = metrics.request_metrics[0];
  metrics.request_metrics = [
    {
      ...request,
      request_id: "request-A",
      has_ttft_sample: true,
      ttft_ps: 34000000,
      has_tpot_sample: true,
      tpot_ps: 6000000,
      has_end_to_end_latency_sample: true,
      end_to_end_latency_ps: 92000000,
    },
    {
      ...request,
      request_id: "request-B",
      has_ttft_sample: false,
      has_tpot_sample: true,
      tpot_ps: 8000000,
      has_end_to_end_latency_sample: true,
      end_to_end_latency_ps: 120000000,
    },
  ];
  metrics.system_summary.device_metrics = [
    { device_id: "GPU-A", active_time_ratio: 0.625 },
    { device_id: "GPU-B", active_time_ratio: 0 },
    { device_id: "GPU-C" },
  ];
  const failures = await openFixture(page, fixture, "metrics");
  const latency = page
    .locator(".visualization-panel")
    .filter({ has: page.getByRole("heading", { name: "请求延迟比较" }) });
  const activity = page
    .locator(".visualization-panel")
    .filter({ has: page.getByRole("heading", { name: "设备活动占比" }) });
  await page.locator(".metrics-device-summary > summary").click();
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "切换到深色模式" }).click();
    await expect(latency.locator("svg text", { hasText: /^34 µs$/ })).toBeVisible();
    await activity.scrollIntoViewIfNeeded();
    await expect(activity.locator("svg text", { hasText: /^62\.5%$/ })).toBeVisible();
    const selected = await page
      .locator(".nav-link.active")
      .evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
    expect(contrastRatio(...selected)).toBeGreaterThanOrEqual(7);
    for (const [name, panel] of [
      ["latency", latency],
      ["activity", activity],
    ]) {
      await panel.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      await panel.screenshot({ path: testInfo.outputPath(`${name}-${theme}.png`) });
    }
  }
  expect(failures).toEqual([]);
});

test("S0-S6 attribution chart and S7-S9 output records remain visibly partitioned", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  fixture.reports.tail.attribution_ranking.push(
    { attribution_id: "host-s7", rank: 2, subsystem: "S7", component_code: "host", score_ps: 3, share: 0.2 },
    {
      attribution_id: "validation-s8",
      rank: 3,
      subsystem: "S8",
      component_code: "validation",
      score_ps: 2,
      share: 0.1,
    },
    { attribution_id: "output-s9", rank: 4, subsystem: "S9", component_code: "output", score_ps: 1, share: 0.1 },
  );
  const browserFailures = await openFixture(page, fixture, "execution#request-evidence");
  await page.getByRole("button", { name: "尾延迟归因", exact: true }).click();
  const causalPanel = page.locator("#request-evidence .visualization-panel").filter({ hasText: "各环节延迟贡献" });
  await causalPanel.locator(".visualization-view-toggle").click();
  await expect(causalPanel.locator(".visualization-table-scroll tbody tr")).toHaveCount(1);
  await expect(causalPanel.locator(".visualization-table-scroll tbody tr")).toContainText("网络与硬件资源模块");
  await expect(page.locator(".attribution-output-plane")).toBeHidden();
  await page.locator(".attribution-output-disclosure > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".attribution-output-plane")).toBeVisible();
  await expect(page.locator(".attribution-output-plane tbody tr")).toHaveCount(3);
  await expect(page.locator(".attribution-output-plane tbody")).toContainText("统一仿真内核模块");
  await expect(page.locator(".attribution-output-plane tbody")).toContainText("校准验证与指标归因模块");
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("a missing evidence Pointer remains visible as a persistent error", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const metrics = artifactManifestEntries(fixture).find((entry) => entry.artifact_id === "metrics");
  await installFixtureApi(page, fixture);
  await page.goto(
    `/execution?run=${runId}&evidence_artifact=metrics&evidence_sha=${metrics.sha256}&evidence_pointer=%2Fnot-present`,
  );

  await expect(page).toHaveURL(/\/raw-evidence\?/);
  await expect(page.locator(".json-artifact-alert")).toContainText("/not-present");
  await expect(page.locator(".artifact-virtual-viewer")).toBeVisible();
});

test("Week 6 design space exposes complete candidate evidence without desktop overflow", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "design_space");
  await expect(page.getByRole("heading", { name: "方案排名" })).toBeVisible();
  await expect(page.locator(".design-comparison-summary h2")).toHaveText("前沿成员数不可用");
  await page.getByRole("button", { name: "切换到深色模式" }).click();
  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.locator(".design-comparison-summary h2")).toHaveText("Frontier count unavailable");
  const darkReview = await new AxeBuilder({ page }).analyze();
  expect(darkReview.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await page.getByRole("button", { name: "Switch to Chinese" }).click();
  await expect(page.locator(".candidate-detail")).toHaveCount(0);
  await page.locator(".candidate-select").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".candidate-detail > summary")).toBeFocused();
  await expect(page.locator(".candidate-detail").first()).toContainText("fixture-manifest#candidate-0");
  await expect(page.locator(".candidate-detail").first()).toContainText("single_deterministic_run");
  await expect(page.locator(".candidate-attribution")).toContainText("本方案仅执行网络参数。");
  await expect(page.getByRole("heading", { name: "Fabric 与设计空间契约状态" })).toBeVisible();
  await expect(page.locator(".f7-capability-grid")).toContainText("Pareto membership");
  await expect(page.locator(".f7-capability-grid")).toContainText("contract gap");
  await expect(page.locator(".candidate-opaque-warning")).toContainText("不是可导航 EvidenceRef");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
  expect(browserFailures).toEqual([]);
});

test("two comparable design candidates expose both objectives and the selected original record", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addFormalF7Contracts(fixture);
  const report = fixture.reports.design_space;
  const first = report.candidates[0];
  const second = JSON.parse(
    JSON.stringify(first)
      .replaceAll(first.candidate_id, "candidate-second")
      .replaceAll("/candidates/0", "/candidates/1"),
  );
  second.objectives[0].value = 18;
  second.objectives[1].value = 176;
  report.candidates.push(second);
  report.candidate_count = 2;
  const failures = await openFixture(page, fixture, "design_space");
  await expect(page.locator(".design-comparison-summary h2")).toHaveText("2 个前沿成员");
  const chart = page.locator('.visualization-panel[data-chart-kind="scatter"]');
  await expect(chart.locator("svg").first()).toBeVisible();
  if (process.env.TILESIM_DESIGN_REVIEW) {
    await mkdir("runtime/visual-review/after", { recursive: true });
    await page.screenshot({ path: "runtime/visual-review/after/design-space-formal.png" });
  }
  await page.locator(".candidate-select").first().click();
  await page.locator(".candidate-select").nth(1).click();
  const detail = page.locator(".candidate-detail");
  await expect(detail.locator("summary")).toBeFocused();
  await expect(detail.locator("summary")).toContainText("candidate-second");
  const objective = detail.locator(".candidate-formal-evidence").first().locator("tbody tr").nth(1);
  await expect(objective).toContainText("176 requests_per_second");
  await objective.getByRole("link").click();
  await expect(page.locator(".artifact-evidence-target")).toContainText("/candidates/1/objectives/1");
  expect(failures).toEqual([]);
});

test("F7 formal contract exposes Pareto, artifact-record, knob, and topology evidence", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addFormalF7Contracts(fixture);
  const browserFailures = await openFixture(page, fixture, "design_space");
  await expect(page.getByRole("heading", { name: "候选关系与证据记录" })).toBeVisible();
  await expect(page.locator(".f7-formal-summary")).toContainText("pareto-formal-f7");
  await page.setViewportSize({ width: 1180, height: 900 });
  await expect(page.locator(".design-comparison-summary h2")).toBeInViewport();
  await expect(page.locator(".design-comparison-summary h2")).toHaveText("1 个前沿成员");
  await page.locator(".candidate-select").first().click();
  await expect(page.locator(".candidate-detail").first()).toContainText("backend-formal-f7");
  await expect(page.locator(".candidate-detail").first()).toContainText("9,007,199,254,740,993 ps");
  const objectiveChart = page.locator(".visualization-panel").filter({ hasText: "正式 Objective 候选图" });
  await expect(objectiveChart).toHaveAttribute("data-chart-kind", "bar");
  await expect(objectiveChart.locator(".visualization-reading-protocol")).toHaveCount(0);
  await expect(objectiveChart.locator(".visualization-title-line .inline-help__bubble")).toContainText(
    "可配对的正式 objective 不足",
  );
  await objectiveChart.locator(".visualization-view-toggle").click();
  await expect(objectiveChart.locator(".visualization-table-scroll tbody")).toContainText("Pareto 成员");
  await expect(objectiveChart).not.toContainText("derivation");
  const candidateTargets = await page
    .locator(".candidate-detail a.artifact-evidence-link")
    .evaluateAll((links) => links.map((link) => new URL(link.href).searchParams.get("evidence_pointer")));
  expect(candidateTargets).toContain("/candidates/0");
  expect(candidateTargets).toContain("/candidates/0/objectives/0");
  expect(candidateTargets).toContain("/candidates/0/executed_s6_knobs/0/requested_value");
  expect(candidateTargets).toContain("/candidates/0/executed_s6_knobs/0/resolved_value");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
  const designAxe = await new AxeBuilder({ page }).analyze();
  expect(designAxe.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);

  await page.goto(`/metrics?run=${runId}#communication`);
  await expect(page.locator(".fabric-topology-gap")).toContainText("正式契约已验证");
  await expect(page.locator(".domain-card")).toHaveCount(0);
  await page.locator(".fabric-domain-disclosure > summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".domain-topology-contract")).toContainText("gpu-0");
  const topologyTarget = await page
    .locator(".domain-topology-contract a.artifact-evidence-link")
    .first()
    .getAttribute("href");
  expect(new URL(topologyTarget, "http://tilesim.local").searchParams.get("evidence_pointer")).toBe(
    "/topology/domains/0",
  );
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

async function expectCommunicationCharts(page) {
  const charts = page.locator("#communication .analysis-visualization-stack .execution-chart");
  await expect(charts).toHaveCount(2);
  // Each chart starts its entrance animation when it first enters the viewport.
  for (const chart of await charts.all()) {
    await chart.scrollIntoViewIfNeeded();
    await expect(chart.locator("svg")).toBeVisible();
  }
}

test("F7 communication section preserves backend order and exact metrics evidence", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  addWeek8Contracts(fixture, "req-0");
  const browserFailures = await openFixture(page, fixture, "metrics#communication");
  await expect(page.getByRole("heading", { name: "最长通信等待" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "请求级通信贡献" })).toBeVisible();
  await page.locator(".fabric-visualization-disclosure > summary").focus();
  await page.keyboard.press("Enter");
  const charts = page.locator("#communication .analysis-visualization-stack");
  await expect(charts.locator(".visualization-panel")).toHaveCount(2);
  await expectCommunicationCharts(page);
  await expect(charts.locator(".visualization-reading-protocol")).toHaveCount(0);
  await expect(charts.locator(".visualization-title-line .inline-help")).toHaveCount(2);
  await expect(page.locator(".fabric-contract-strip")).not.toHaveAttribute("open", "");
  await expect(page.locator(".fabric-domain-disclosure")).not.toHaveAttribute("open", "");
  await page.locator(".fabric-domain-disclosure summary").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".fabric-domain-disclosure")).toHaveAttribute("open", "");
  await page.keyboard.press("Enter");
  const requestRow = page.locator(".fabric-request-table tbody tr").first();
  await expect(requestRow).toContainText("req-0");
  await expect(requestRow).toContainText("phase-0");
  await expect(requestRow).toContainText("collective-0");
  const targets = await requestRow.locator("a.artifact-evidence-link").evaluateAll((links) =>
    links.map((link) => {
      const url = new URL(link.href);
      return {
        artifact: url.searchParams.get("evidence_artifact"),
        pointer: url.searchParams.get("evidence_pointer"),
        sha: url.searchParams.get("evidence_sha"),
      };
    }),
  );
  expect(targets.map(({ artifact, pointer }) => ({ artifact, pointer }))).toEqual([
    { artifact: "metrics", pointer: "/system_summary/request_fabric_contributions/0" },
    { artifact: "metrics", pointer: "/system_summary/phase_fabric_contributions/0" },
  ]);
  expect(targets.every(({ sha }) => /^[a-f0-9]{64}$/.test(sha || ""))).toBe(true);
  expect(new Set(targets.map(({ sha }) => sha)).size).toBe(1);
  await expect(page.locator(".fabric-topology-gap")).toContainText("产物身份信息缺失");
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("language switch updates the desktop workspace and survives reload", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "execution");
  await expect(page.getByRole("heading", { name: "执行与资源", level: 2 })).toBeVisible();

  await expect(page.locator(".execution-view > :first-child")).toHaveClass(/execution-map-panel/);
  await page.locator(".execution-detail-disclosure > summary").click();
  await expect(page.locator(".execution-detail-disclosure")).not.toHaveAttribute("open", "");
  const fabricStage = page.locator(".flow-node--fabric");
  await fabricStage.focus();
  await page.keyboard.press("Enter");
  await expect(fabricStage).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#execution-layer-detail")).toBeVisible();
  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.getByRole("heading", { name: "Execution and resources", level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch to Chinese" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "Performance and bottlenecks", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Request performance" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Request latency comparison" })).toBeVisible();
  await expect(page.locator(".visualization-reading-protocol")).toHaveCount(0);
  await expect(page.locator(".visualization-title-line .inline-help__bubble").first()).toContainText("first response");
  await page.getByRole("button", { name: "Run overview", exact: true }).click();
  const confidence = page.locator(".validation-evidence-disclosure");
  await expect(confidence.locator(".confidence-title")).toHaveText("Result confidence");
  await confidence.locator(":scope > summary").click();
  await expect(confidence.locator(".validation-claim")).toContainText("Allowed claim scope");
  await page.locator(".new-run-button").click();
  await expect(page.getByRole("heading", { name: "Review and run" })).toBeVisible();
  await page.getByRole("button", { name: "Execution and resources", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Execution and resources", level: 2 })).toBeVisible();

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Execution and resources", level: 2 })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expectNoUnexpectedTextOverflow(page);

  await page.getByRole("button", { name: "Switch to Chinese" }).click();
  await expect(page.getByRole("heading", { name: "执行与资源", level: 2 })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  expect(browserFailures).toEqual([]);
});

test("desktop workspace gives the report more room and remembers its appearance", async ({ page }, testInfo) => {
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "overview");
  const root = page.locator("html");
  const main = page.locator(".app-main");
  await expect(root).toHaveAttribute("data-appearance", "light");
  await expect(page.getByRole("button", { name: "设置主题颜色" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "查看性能与瓶颈" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("workspace-light.png") });
  const expanded = (await main.boundingBox()).width;
  await page.getByRole("button", { name: "收起侧栏" }).press("Enter");
  expect((await main.boundingBox()).width).toBeGreaterThan(expanded + 100);
  const navigation = page.getByRole("navigation", { name: "主导航" });
  await navigation.getByRole("button", { name: "性能与瓶颈" }).press("Enter");
  await expect(page).toHaveURL(/metrics\?run=/);
  await navigation.getByRole("button", { name: "运行概览" }).press("Enter");
  await page.getByRole("button", { name: "展开侧栏" }).press("Enter");
  await page.getByRole("button", { name: "切换到深色模式" }).press("Enter");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(root).toHaveAttribute("data-appearance", "dark");
  await expect(page.getByRole("button", { name: "查看性能与瓶颈" })).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("workspace-dark.png") });
  expect(failures).toEqual([]);
});

test("F8 experiment builder binds schema options, request preview, and exact error Pointers", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "experiment");

  await expect(page.locator(".capability-disclosure")).not.toHaveAttribute("open", "");
  await page.locator(".capability-disclosure > summary").click();
  await expect(page.locator(".capability-disclosure")).toHaveAttribute("open", "");
  await expect(page.locator(".experiment-schema-panel")).toBeVisible();
  await expect(page.locator(".experiment-schema-panel")).toContainText("实验编排契约");
  await expect(page.locator(".experiment-schema-panel")).toContainText("supported");
  await expect(page.locator(".experiment-schema-panel")).toContainText("内存资源 · 暂未开放参数");
  await expect(page.locator("[data-field-path]")).toHaveCount(9);
  await expect(page.locator(".schema-control-group .field-help code")).toHaveCount(0);

  await page.locator("[role='tab'][data-module='fabric']").click();
  await expect(page.locator('[data-field-path="/overrides/fabric/scale_out_latency_us"] input')).toBeDisabled();
  const latency = page.locator('[data-field-path="/overrides/fabric/scale_up_latency_us"] input');
  await latency.fill("1000");
  await expect(latency).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#submit-readiness")).toHaveText("请修正请求中的输入错误");
  const disclosure = page.locator(".experiment-request-preview summary");
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".request-preview-error code")).toBeVisible();
  await expect(page.locator(".schema-control-group .field-help code")).toHaveCount(0);
  await expect(page.locator("button.run-submit")).toBeDisabled();
  await expect(page.locator(".request-preview-error code")).toHaveText("/overrides/fabric/scale_up_latency_us");

  await latency.fill("4");
  await page.locator("[role='tab'][data-module='runtime']").click();
  await page.locator('[data-field-path="/overrides/runtime/batch_scheduler"] select').selectOption("decode_priority");
  const request = JSON.parse((await page.locator(".experiment-request-preview pre").textContent()) || "{}");
  expect(request.overrides).toBeUndefined();
  expect(request.custom_inputs.runtime_trace.policy.batch_scheduler).toBe("decode_priority");
  expect(request.custom_inputs.topology).toBeDefined();
  expect(request.fidelity_policy).toBe("des");
  await expect(page.locator("button.run-submit")).toBeEnabled();

  await page.getByRole("button", { name: "JSON 输入" }).click();
  await expect(page.locator(".request-preview-error")).toHaveCount(0);
  await expect(page.locator("button.run-submit")).toBeEnabled();

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("quick-control tab hosts the structured editors and swaps the submission channel", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "experiment");

  await expect(page.locator(".run-submit-card")).toHaveCount(0);
  await expect(page.locator(".run-submit-actions")).toBeVisible();
  await expect(page.locator(".run-submit-actions button.run-submit")).toBeVisible();
  await expect(page.locator(".experiment-request-preview summary")).toBeVisible();
  await expect(page.locator(".experiment-request-preview pre")).toBeHidden();
  await expect(page.locator("#submit-readiness")).toHaveText("可以提交");

  // Quick control opens on the complete structured editors; the JSON tab
  // remains an explicit alternate representation (two textareas, runtime first).
  await expect(page.locator("[role='tab'][data-module]")).toHaveCount(4);
  await expect(page.locator("[role='tab'][data-module='runtime']")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[role='tab'][data-module='runtime']")).toContainText("工作负载与运行策略");
  await expect(page.locator(".structured-entry-button")).toHaveCount(0);
  await expect(page.locator(".structured-stack")).toHaveCount(1);

  const previewRequest = async () =>
    JSON.parse((await page.locator(".experiment-request-preview pre").textContent()) || "{}");
  const overridesRequest = await previewRequest();
  expect(overridesRequest.scenario_id).toBe("s1_des_example");
  expect(overridesRequest.custom_inputs).toBeDefined();

  await page.getByRole("button", { name: "JSON 输入" }).click();
  await expect(page.locator(".json-grid textarea")).toHaveCount(2);
  await expect(page.locator(".structured-stack")).toHaveCount(0);
  await expect(page.locator(".structured-entry-button")).toHaveCount(0);

  // Returning to quick control keeps the complete structured editor mounted.
  await page.getByRole("button", { name: "快捷控制" }).click();
  await expect(page.locator(".structured-stack")).toHaveCount(1);
  await expect(page.locator(".json-grid")).toHaveCount(0);
  await page.locator("[role='tab'][data-module='requests']").click();
  const requestRow = page.locator(".request-table tbody tr").first();
  await expect(requestRow.locator("[data-input-path$='/tp_degree'] input[type='number']")).toHaveCount(1);
  const participantPicker = requestRow.locator(".request-participants-picker");
  const rowBeforePicker = await requestRow.boundingBox();
  await participantPicker.locator("summary").click();
  await expect(participantPicker.locator(".request-participants-picker__menu")).toBeVisible();
  expect(
    await participantPicker.locator(".request-participants-picker__menu").evaluate((element) => {
      return getComputedStyle(element).position;
    }),
  ).toBe("absolute");
  expect((await requestRow.boundingBox()).height).toBe(rowBeforePicker.height);
  await page.locator("[role='tab'][data-module='topology']").click();
  await expect(page.locator(".device-inventory")).toBeVisible();
  await expect(page.locator(".domain-inventory")).toHaveCount(0);

  // The run-policy block carries only the keys the knobs cannot reach, so the
  // same parameters are never painted twice on one screen.
  await page.locator("[role='tab'][data-module='runtime']").click();
  await expect(page.locator(".structured-block--policy")).toContainText("进阶运行策略");
  await expect(page.locator("[data-input-path='/custom_inputs/runtime_trace/policy/max_batch_size']")).toHaveCount(0);
  const omittedDelay = page.locator("[data-input-path='/custom_inputs/runtime_trace/policy/pd_handoff_delay_ps']");
  await expect(omittedDelay).toContainText("后端默认 0 ps（未写入）");
  await expect(omittedDelay.locator("input")).toHaveAttribute("placeholder", "0");

  const structuredRequest = await previewRequest();
  expect(structuredRequest.overrides).toBeUndefined();
  expect(structuredRequest.custom_inputs.runtime_trace.policy).toBeDefined();
  expect(structuredRequest.custom_inputs.runtime_trace.policy.pd_handoff_delay_ps).toBeUndefined();
  expect(structuredRequest.custom_inputs.runtime_trace.requests).toHaveLength(1);
  expect(structuredRequest.custom_inputs.topology.topology.devices).toHaveLength(4);

  // Communication domains live in the Interconnect tab. A new domain lands in
  // the submitted document with an empty endpoint list, and deleting it takes
  // its links away.
  await page.locator("[role='tab'][data-module='fabric']").click();
  await expect(page.locator(".domain-inventory")).toBeVisible();
  await expect(page.locator(".domain-inventory-row")).toHaveCount(1);
  await expect(page.locator(".topology-editor__json")).toHaveCount(0);
  await expect(page.locator(".fabric-models")).not.toHaveAttribute("open", "");
  await expect(page.locator(".schema-control-group")).toHaveCount(2);
  const bandwidth = page.locator('[data-field-path="/overrides/fabric/scale_up_bandwidth_gbps"] input');
  await bandwidth.fill("700");
  await expect(page.locator(".experiment-request-preview pre")).toContainText('"bandwidth_gbps": 700');
  await page.locator(".fabric-models > summary").click();
  await expect(page.locator('[data-input-path$="/override_params/bandwidth_gbps"] input').first()).toHaveValue("700");
  await page.locator(".fabric-models > summary").click();
  await page.locator(".domain-inventory .structured-block__header .button").click();
  await expect(page.locator(".domain-inventory-row")).toHaveCount(2);
  await expect(page.locator(".experiment-request-preview pre")).toContainText("su1");
  const withDomain = await previewRequest();
  expect(withDomain.custom_inputs.topology.topology.domains).toHaveLength(2);
  expect(withDomain.custom_inputs.topology.topology.domains[1]).toMatchObject({
    domain_id: "su1",
    domain_type: "scale_up",
    member_devices: [],
    module_binding: "su-module",
  });

  await page.locator(".domain-inventory-row").nth(1).locator(".domain-member-option input").first().check();
  await expect(page.locator(".experiment-request-preview pre")).toContainText('"gpu0"');
  const withMember = await previewRequest();
  expect(withMember.custom_inputs.topology.topology.domains[1].member_devices).toEqual(["gpu0"]);

  await page.locator(".domain-inventory-row").nth(1).locator(".icon-button").click();
  await expect(page.locator(".domain-inventory-row")).toHaveCount(1);
  const afterDomainDelete = await previewRequest();
  expect(afterDomainDelete.custom_inputs.topology.topology.domains).toHaveLength(1);

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);

  // The complete input surface remains the canonical quick-control channel.
  await expect(page.locator(".structured-stack")).toHaveCount(1);
  const restoredRequest = await previewRequest();
  expect(restoredRequest.custom_inputs).toBeDefined();

  expect(browserFailures).toEqual([]);
});

test("resource selection focuses one editable device and keeps its identity through a rename", async ({ page }) => {
  const failures = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "experiment", {
    capabilities: {
      ...f8Capabilities,
      topology_node_types: [{ device_type: "Switch", role: "network", id_prefix: "sw", participant: false }],
    },
  });
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.locator("[role='tab'][data-module='topology']").click();
  const resource = page.locator(".topology-resource-list");
  const choice = resource.locator(".device-choice").first();
  await choice.focus();
  await page.keyboard.press("Enter");
  const inspector = page.locator(".topology-device-inspector");
  const id = inspector.getByRole("textbox", { name: "设备编号 1" });
  await expect(id).toBeFocused();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await id.fill("gpu1");
  await id.press("Tab");
  await expect(inspector.getByRole("alert")).toBeVisible();
  await expect(id).toHaveValue("gpu0");
  const preview = page.locator(".experiment-request-preview pre");
  await expect(preview).toContainText('"device_id": "gpu0"');
  await resource.getByRole("button", { name: "新增节点", exact: true }).click();
  const added = inspector.getByRole("textbox", { name: "设备编号 5" });
  await expect(added).toBeFocused();
  const longId = "new-device-" + "abcdef".repeat(18);
  await added.fill(longId);
  await added.press("Tab");
  const group = inspector.getByRole("combobox", { name: "计算组 5" });
  await group.fill("compute-west");
  await group.press("Tab");
  await expect(resource.locator('[aria-pressed="true"]')).toHaveAttribute("title", longId);
  await expect(inspector.locator("header code")).toHaveText(longId);
  const request = JSON.parse(await preview.textContent());
  expect(request.custom_inputs.topology.topology.devices[4]).toMatchObject({
    device_id: longId,
    group_id: "compute-west",
  });
  await expect(page.locator(".topology-device")).toHaveCount(5);
  await expect(page.locator(".topology-link-panel")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1180);
  const results = await new AxeBuilder({ page }).include(".topology-workspace").analyze();
  expect(results.violations).toEqual([]);
  expect(failures).toEqual([]);
});

test("quick-control tab connects, edits and deletes topology links without a JSON box", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "experiment");

  // The editor starts from the shipped template: all GPU cards are visible on
  // the primary canvas, while links remain explicit topology input.
  await page.locator("[role='tab'][data-module='topology']").click();
  const editor = page.locator(".structured-stack .topology-editor");
  await expect(editor).toBeVisible();
  await expect(editor.locator(".topology-device")).toHaveCount(4);
  await expect(editor.locator(".topology-view-more")).toHaveCount(0);
  await expect(editor.locator(".topology-domain-node")).toHaveCount(0);
  // Mouse-only tab: no raw JSON box exists anywhere in it.
  await expect(page.locator(".structured-stack textarea")).toHaveCount(0);
  await expect(editor.locator(".topology-editor__json")).toHaveCount(0);

  const previewRequest = async () =>
    JSON.parse((await page.locator(".experiment-request-preview pre").textContent()) || "{}");

  // One click groups cards that share a domain, while leaving the submitted
  // topology document untouched.
  const beforeArrange = JSON.stringify(await previewRequest());
  await editor.getByRole("button", { name: "按域一键排布", exact: true }).click();
  await expect(editor.locator(".topology-direct-canvas")).toHaveAttribute("data-arrangement-applied", "true");
  expect(JSON.stringify(await previewRequest())).toBe(beforeArrange);
  const arrangedCoordinates = await editor.locator(".topology-device").evaluateAll((nodes) =>
    nodes.map((node) => {
      const match = (node.getAttribute("transform") || "").match(/translate\(([^,]+),([^)]+)\)/);
      return { x: match?.[1], y: match?.[2] };
    }),
  );
  expect(new Set(arrangedCoordinates.map(({ x }) => x)).size).toBe(2);
  expect(new Set(arrangedCoordinates.map(({ y }) => y)).size).toBe(2);

  const nodeBy = (id) => editor.locator(".topology-device").filter({ hasText: id });
  /** Geometry reads are retried: a re-render can detach a node mid-read. */
  const centerOf = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    let box = null;
    await expect.poll(async () => (box = await locator.boundingBox())).not.toBeNull();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  // Layout stays local: moving a node must not change the submitted document.
  const beforeDrag = JSON.stringify(await previewRequest());
  const dragged = nodeBy("gpu0");
  const beforePosition = await dragged.getAttribute("transform");
  const start = await centerOf(dragged);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 80, start.y + 30, { steps: 5 });
  await page.mouse.up();
  expect(JSON.stringify(await previewRequest())).toBe(beforeDrag);
  await expect.poll(() => dragged.getAttribute("transform")).not.toBe(beforePosition);

  // Drag-connect gpu0 -> gpu1. The shared simulation domain is selected by
  // the editor and written into the link without a separate form.
  const source = await centerOf(nodeBy("gpu0"));
  const target = await centerOf(nodeBy("gpu1"));
  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await page.mouse.up();
  await expect(editor.locator(".topology-link")).toHaveCount(1);
  let request = await previewRequest();
  expect(request.custom_inputs.topology.topology.links).toEqual([
    { src_device: "gpu0", dst_device: "gpu1", domain_id: "su0" },
  ]);

  // The link properties write the override keys into the same document.
  const bandwidth = editor.locator('.topology-link-panel input[type="number"]').first();
  await bandwidth.fill("400");
  await expect(page.locator(".experiment-request-preview pre")).toContainText("bandwidth_gbps");
  request = await previewRequest();
  expect(request.custom_inputs.topology.topology.links[0]).toMatchObject({ bandwidth_gbps: 400 });

  // Deleting the link takes it out of the submission again.
  await editor.getByRole("button", { name: "删除连接", exact: true }).click();
  await expect(editor.locator(".topology-link")).toHaveCount(0);
  request = await previewRequest();
  expect(request.custom_inputs.topology.topology.links).toEqual([]);

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("Trace package mode exposes inspected provenance without promoting synthetic evidence", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const submittedRequests = [];
  const browserFailures = await openFixture(page, fixture, "experiment", {
    tracePackageRunHandler: ({ request, idempotencyKey }) => {
      submittedRequests.push({ request, idempotencyKey });
    },
  });

  const traceMode = page.getByRole("button", { name: "Trace package" });
  await traceMode.focus();
  await expect(traceMode).toBeFocused();
  await page.keyboard.press("Enter");

  const panel = page.locator(".trace-package-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("synthetic-package", { exact: true }).first()).toBeVisible();
  await expect(panel).toContainText("tilesim-trace-fixture");
  await expect(panel).toContainText("experiment-trace-fixture");
  await expect(panel).toContainText("physical-synthetic-package");
  await expect(panel).toContainText("推理调度");
  await expect(panel).not.toContainText(/\bs\d(?:\b|_)/i);
  await expect(panel).toContainText("synthetic_trace");
  await expect(panel).toContainText("uncalibrated");
  await expect(panel).toContainText("exploratory");
  await expect(panel).toContainText("6/6");
  await expect(panel.locator(".trace-package-list .available")).toHaveCount(1);
  await expect(panel.locator(".trace-package-list .unavailable")).toHaveCount(2);
  await expect(page.locator("button.run-submit")).toBeEnabled();

  await panel.locator(".trace-package-list button").filter({ hasText: "real-package" }).click();
  await expect(panel).toContainText("real_trace");
  await expect(panel).toContainText("首版仅开放 synthetic_trace，不构成校准或留出验证证据。");
  await expect(page.locator("button.run-submit")).toBeDisabled();

  await panel.locator(".trace-package-list button").filter({ hasText: "synthetic-package" }).click();
  await panel.getByRole("button", { name: "重新检查" }).click();
  await expect(page.locator("button.run-submit")).toBeEnabled();
  const request = JSON.parse((await page.locator(".experiment-request-preview pre").textContent()) || "{}");
  expect(request.trace_package_id).toBe("synthetic-package");
  expect(request).not.toHaveProperty("overrides");
  expect(request).not.toHaveProperty("custom_inputs");
  expect(request).not.toHaveProperty("design_space_candidates");

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);

  await page.locator("button.run-submit").click();
  await expect(page).toHaveURL("/overview?run=" + runId);
  await expect(page.locator(".overview-lead h2")).toHaveText("Trace package E2E");
  expect(submittedRequests).toHaveLength(1);
  expect(submittedRequests[0].request.trace_package_id).toBe("synthetic-package");
  expect(submittedRequests[0].request).not.toHaveProperty("overrides");
  expect(submittedRequests[0].request).not.toHaveProperty("custom_inputs");
  expect(submittedRequests[0].request).not.toHaveProperty("design_space_candidates");
  expect(submittedRequests[0].idempotencyKey).toMatch(/^run-/);
  expect(browserFailures).toEqual([]);
});

for (const appearance of ["light", "dark"]) {
  test(`desktop route contrast audit in ${appearance} appearance`, async ({ page }, testInfo) => {
    test.setTimeout(180000);
    const fixture = fixtureCase("synthetic-s1-s6-complete");
    addWeek8Contracts(fixture, "req-0");
    addFormalF7Contracts(fixture);
    await installFixtureApi(page, fixture);
    await page.addInitScript((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
    const cases = [
      ["overview", ".overview-lead", ".overview-report-details"],
      ["experiment", ".experiment-setup"],
      ["history", ".history-toolbar"],
      ["execution", ".execution-flow", ".execution-detail-disclosure"],
      ["metrics", ".visualization-panel"],
      ["design-space", ".design-comparison-summary"],
      ["replay", ".execution-replay-panel"],
      ["raw-evidence", ".raw-evidence-view"],
      ["evidence-agent", '[data-help-anchor="evidence_agent-request"]'],
      ["evidence-lab", ".week7-section", ".week7-section"],
    ];
    const issues = [];
    for (const [route, ready, disclosure] of cases) {
      await page.goto(`/${route}?run=${runId}`, { waitUntil: "commit" });
      await expect(page.locator('.app-shell[data-app-ready="true"]')).toBeVisible({ timeout: 30000 });
      await expect(page.locator(ready).first()).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance);
      if (disclosure) {
        const sections = page.locator(disclosure);
        for (let index = 0; index < (await sections.count()); index += 1) {
          const section = sections.nth(index);
          if (!(await section.evaluate((element) => element.open))) await section.locator(":scope > summary").click();
        }
      }
      const result = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
      for (const violation of result.violations) {
        for (const node of violation.nodes) issues.push({ route, target: node.target, message: node.any[0]?.message });
      }
    }
    await testInfo.attach("contrast-audit", { body: JSON.stringify(issues, null, 2), contentType: "application/json" });
    expect(issues).toEqual([]);
  });
}

for (const appearance of ["light", "dark"]) {
  test(`form control boundaries and focus indicators in ${appearance} appearance`, async ({ page }, testInfo) => {
    test.setTimeout(180000);
    const fixture = fixtureCase("synthetic-s1-s6-complete");
    addWeek8Contracts(fixture, "req-0");
    addFormalF7Contracts(fixture);
    await installFixtureApi(page, fixture);
    await page.addInitScript((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
    const routes = [
      ["experiment", "fieldset.experiment-page-lock"],
      ["history", ".history-toolbar"],
      ["replay", ".execution-replay-panel"],
      ["evidence-agent", '[data-help-anchor="evidence_agent-request"]'],
      ["raw-evidence", ".raw-evidence-view"],
    ];
    const readings = [];
    for (const [route, ready] of routes) {
      await page.goto(`/${route}?run=${runId}`, { waitUntil: "commit" });
      await expect(page.locator('.app-shell[data-app-ready="true"]')).toBeVisible({ timeout: 30000 });
      await expect(page.locator(ready).first()).toBeVisible();
      const controls = page.locator(
        'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([disabled]), select:not([disabled]), textarea:not([disabled])',
      );
      const total = await controls.count();
      for (let index = 0; index < Math.min(total, 6); index += 1) {
        const control = controls.nth(index);
        if (!(await control.isVisible())) continue;
        const read = () =>
          control.evaluate((element) => {
            const parse = (value) => {
              const match = value.match(/rgba?\(([^)]+)\)/);
              if (!match) return null;
              const [r, g, b, a = 1] = match[1]
                .split(/[ ,/]+/)
                .filter(Boolean)
                .map(Number);
              return { r, g, b, a };
            };
            const backgroundOf = (node) => {
              while (node) {
                const color = parse(getComputedStyle(node).backgroundColor);
                if (color && color.a >= 0.99) return color;
                node = node.parentElement;
              }
              return { r: 255, g: 255, b: 255, a: 1 };
            };
            const borderOf = (node) => {
              for (let depth = 0; depth < 4 && node; depth += 1, node = node.parentElement) {
                const style = getComputedStyle(node);
                const color = parse(style.borderTopColor);
                if (parseFloat(style.borderTopWidth) >= 1 && color && color.a > 0.5) return color;
              }
              return null;
            };
            const ringOf = (node) => {
              for (let depth = 0; depth < 4 && node; depth += 1, node = node.parentElement) {
                const style = getComputedStyle(node);
                if (parseFloat(style.outlineWidth) >= 2 && style.outlineStyle !== "none") {
                  return { color: parse(style.outlineColor), width: parseFloat(style.outlineWidth) };
                }
              }
              return null;
            };
            const style = getComputedStyle(element);
            const label =
              element.getAttribute("aria-label") ||
              element.getAttribute("name") ||
              element.getAttribute("placeholder") ||
              element.id ||
              element.tagName.toLowerCase();
            return {
              label,
              border: borderOf(element),
              background: backgroundOf(element.parentElement || element),
              ring: ringOf(element),
              outline: {
                color: parse(style.outlineColor),
                width: parseFloat(style.outlineWidth),
                style: style.outlineStyle,
              },
            };
          });
        const resting = await read();
        await control.focus();
        await page.waitForTimeout(320);
        const focused = await read();
        const rgb = ({ r, g, b }) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
        const indicator =
          focused.ring?.color ||
          (focused.outline.width >= 2 && focused.outline.style !== "none" ? focused.outline.color : focused.border);
        readings.push({
          route,
          label: resting.label,
          restBorder: resting.border
            ? Number(contrastRatio(rgb(resting.border), rgb(resting.background)).toFixed(2))
            : null,
          focusBorder: focused.border
            ? Number(contrastRatio(rgb(focused.border), rgb(focused.background)).toFixed(2))
            : null,
          focusRing: indicator ? Number(contrastRatio(rgb(indicator), rgb(focused.background)).toFixed(2)) : null,
        });
      }
    }
    await testInfo.attach("control-contrast", {
      body: JSON.stringify(readings, null, 2),
      contentType: "application/json",
    });
    if (process.env.TILESIM_CONTRAST_REPORT) console.log(JSON.stringify(readings, null, 2));
    const failures = readings.filter(
      (reading) =>
        (reading.restBorder !== null && reading.restBorder < 3) ||
        (reading.focusRing !== null && reading.focusRing < 3),
    );
    expect(failures).toEqual([]);
  });
}

for (const appearance of ["light", "dark"]) {
  test(`offline route contrast audit in ${appearance} appearance`, async ({ page }, testInfo) => {
    test.setTimeout(180000);
    await page.addInitScript((mode) => localStorage.setItem("tilesim-web.appearance.v1", mode), appearance);
    await page.route(/^https?:\/\/[^/]+\/api(?:\/|$)/, (route) => route.abort("connectionrefused"));
    const routes = [
      "overview",
      "experiment",
      "history",
      "execution",
      "metrics",
      "design-space",
      "replay",
      "raw-evidence",
      "evidence-agent",
      "evidence-lab",
    ];
    const issues = [];
    for (const route of routes) {
      await page.goto(`/${route}`, { waitUntil: "commit" });
      await expect(page.locator('.app-shell[data-app-ready="true"]')).toBeVisible({ timeout: 30000 });
      await expect(page.locator(".app-header h1")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-appearance", appearance);
      const result = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
      for (const violation of result.violations) {
        for (const node of violation.nodes) issues.push({ route, target: node.target, message: node.any[0]?.message });
      }
    }
    await testInfo.attach("offline-contrast-audit", {
      body: JSON.stringify(issues, null, 2),
      contentType: "application/json",
    });
    expect(issues).toEqual([]);
  });
}

test("dark appearance preserves palette, chart readability, accessibility, and desktop layout", async ({
  page,
}, testInfo) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "execution");
  await page.getByRole("button", { name: "切换到深色模式" }).click();

  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await expect(page.getByRole("button", { name: "切换到浅色模式" })).toBeVisible();
  const colors = await page.locator("html").evaluate((element) => {
    const css = getComputedStyle(element);
    return { series: css.getPropertyValue("--chart-series-1").trim(), text: css.getPropertyValue("--muted").trim() };
  });
  await expect(page.locator(`.execution-chart svg path[fill="${colors.series}"]`).first()).toBeVisible();
  await expect
    .poll(() =>
      page.locator(".execution-chart svg text").evaluateAll((items) => items.map((item) => item.getAttribute("fill"))),
    )
    .toContain(colors.text);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");

  await page.getByRole("button", { name: "切换到英文" }).click();
  await expect(page.getByRole("heading", { name: "Execution and resources", level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
  expect(browserFailures).toEqual([]);
  const coverageContrast = await page.locator(".coverage-panel").evaluate((panel) => {
    const panelBackground = getComputedStyle(panel).backgroundColor;
    return [
      panel.querySelector(".coverage-panel__count"),
      panel.querySelector(".coverage-group__header p"),
      panel.querySelector(".coverage-list__header p"),
      panel.querySelector(".availability-badge"),
    ]
      .filter(Boolean)
      .map((element) => {
        const style = getComputedStyle(element);
        return {
          selector: element.className,
          color: style.color,
          background: element.classList.contains("availability-badge") ? style.backgroundColor : panelBackground,
          opacity: Number(style.opacity),
        };
      });
  });
  expect(coverageContrast).not.toEqual([]);
  for (const sample of coverageContrast) {
    expect(sample.opacity, `${sample.selector} should not fade evidence text`).toBe(1);
    expect(contrastRatio(sample.color, sample.background), `${sample.selector} contrast`).toBeGreaterThanOrEqual(4.5);
  }
  const chart = page.locator(".layer-visualizations .execution-chart").first();
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.locator("svg")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page).toHaveScreenshot(`dark-evidence-${testInfo.project.name}.png`, { fullPage: true });

  await page.locator(".new-run-button").click();
  await expect(page.getByRole("heading", { name: "Review and run" })).toBeVisible();
  await expect(page.locator(".field input").first()).toBeVisible();
  expect(
    await page
      .locator(".field input")
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor),
  ).not.toBe("rgb(255, 255, 255)");
  const experimentResults = await new AxeBuilder({ page }).analyze();
  expect(experimentResults.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
});

test("desktop motion is restrained and reduced-motion removes decorative transitions", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "execution");
  await expect(page.getByRole("heading", { name: "执行与资源", level: 1 })).toBeVisible();

  const flowNode = page.locator(".execution-flow > .flow-node").first();
  const defaultMotion = await flowNode.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      animationName: style.animationName,
      animationDuration: style.animationDuration,
      animationIterationCount: style.animationIterationCount,
    };
  });
  expect(defaultMotion.animationName).toBe("none");
  expect(parseFloat(defaultMotion.animationDuration)).toBeLessThanOrEqual(0.4);
  expect(defaultMotion.animationIterationCount).toBe("1");
  await flowNode.hover();
  await expect.poll(() => flowNode.evaluate((element) => getComputedStyle(element).transform)).toBe("none");

  await page.getByRole("button", { name: "收起侧栏" }).click();
  await expect(page.getByRole("button", { name: "展开侧栏" })).toBeVisible();

  await expectNoUnexpectedTextOverflow(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
  expect(browserFailures).toEqual([]);
});

test("rename modal traps focus, closes with Escape, and restores its trigger", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  await openFixture(page, fixture, "history");
  await expect(page.locator(".compare-shell")).toHaveCount(0);
  const compareTrigger = page.getByRole("button", { name: "对比", exact: true }).first();
  await expect(compareTrigger).toBeVisible();
  await compareTrigger.click();
  await expect(page.locator(".compare-shell")).toBeVisible();
  const trigger = page.locator('button[title="重命名"]').first();
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "重命名实验" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("structured performance report exports a readable and machine-readable S0-S9 document", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出完整技术报告" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("synthetic-s1-s6-complete-structured-performance-report.html");
  const stream = await download.createReadStream();
  let html = "";
  for await (const chunk of stream) html += chunk.toString();
  expect(html).toContain("TILESIM STRUCTURED PERFORMANCE REPORT");
  expect(html).toContain('id="s0"');
  expect(html).toContain('id="s9"');
  expect(html).toContain('id="appendix"');
  expect(html).toContain('id="tilesim-structured-report"');
  expect(html).toContain("not_generated");
  expect(html).toContain("required_propagation_node_missing_or_unresolved");
  await expect(page.locator(".toast--positive")).toContainText("已导出");
  await page.setContent(html, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: fixture.id })).toBeVisible();
  await expect(page.getByRole("heading", { name: "完整性能证据明细" })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((item) => ["serious", "critical"].includes(item.impact))).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("run interpretation report stays bounded and preserves evidence identity", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出结果解读报告" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("synthetic-s1-s6-complete-run-interpretation-report.html");
  const stream = await download.createReadStream();
  let html = "";
  for await (const chunk of stream) html += chunk.toString();
  expect(html).toContain("TILESIM USER RUN INTERPRETATION");
  expect(html).toContain('id="tilesim-user-run-interpretation"');
  expect(html).toContain("完整 artifact 正文未嵌入");
  expect(html).toContain("sha256:");
  expect(html).toContain("synthetic_trace");
  await expect(page.locator(".toast--positive")).toContainText("已导出");
  expect(browserFailures).toEqual([]);
});

test("unknown schema fails closed to the complete raw report", async ({ page }, testInfo) => {
  const fixture = fixtureCase("unknown-run-schema");
  const browserFailures = await openFixture(page, fixture);
  await expect(page.getByRole("alert")).toContainText("结构化视图尚未适配该报告版本");
  await expect(page.getByRole("alert")).toContainText("wind_tunnel.run.v999");
  await expect(page.locator(".app-header h1")).toHaveText("运行概览");
  const rawPanel = page.locator('[data-help-anchor="unsupported_schema-raw"] .json-artifact-panel');
  await rawPanel.locator(":scope > summary").click();
  await expect(rawPanel).toHaveAttribute("open", "");
  await expect(page.locator(".artifact-line-text").filter({ hasText: "must-remain-visible" })).toBeVisible();
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page).toHaveScreenshot(`unknown-schema-${testInfo.project.name}.png`, { fullPage: true });
});

test("held-out provenance is retained without a synthetic warning", async ({ page }) => {
  const fixture = fixtureCase("held-out-s1-s6");
  const browserFailures = await openFixture(page, fixture);
  await expect(page.locator(".evidence-tags")).toContainText("真实采集数据");
  await expect(page.locator(".evidence-tags")).toContainText("held out validated");
  await expect(page.locator(".evidence-tags")).toContainText("held out validation");
  await expect(page.locator(".evidence-warning")).toHaveCount(0);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

test("boundary metrics remain unavailable rather than becoming zero", async ({ page }) => {
  const boundary = fixtureCase("boundary-expected-absence");
  const boundaryFailures = await openFixture(page, boundary, "metrics");
  const unavailableMetrics = page.locator('[data-help-anchor="metrics-summary"] .stat-card strong');
  // C0-7: `expected_absence` is its own state (预期缺省), distinct from missing /
  // not_covered / unsupported_schema — never downgraded to a fabricated 0.
  await expect(unavailableMetrics).toHaveText(["预期缺省", "预期缺省", "预期缺省", "预期缺省"]);
  for (const metric of await unavailableMetrics.all()) await expect(metric).toBeVisible();
  await expect(page.getByText("0/0 请求完成")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
  await expectNoUnexpectedTextOverflow(page);
  expect(boundaryFailures).toEqual([]);
});

test("legacy bundles remain readable without invented optional artifacts", async ({ page }) => {
  const legacy = fixtureCase("legacy-missing-optional");
  const legacyFailures = await openFixture(page, legacy, "overview");
  await page.locator(".overview-report-details > summary").click();
  await expect(page.locator(".evidence-technical-content code")).toContainText("fixture-legacy::events");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expectNoUnexpectedTextOverflow(page);
  expect(legacyFailures).toEqual([]);
});

test("help documentation is keyboard-complete, bilingual, accessible, and reduced-motion safe", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const browserFailures = await openFixture(page, fixture, "overview");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    window.__guidedHelpScrollBehaviors = [];
    Element.prototype.scrollIntoView = function (options) {
      window.__guidedHelpScrollBehaviors.push(options?.behavior || "auto");
    };
  });
  const start = page.getByRole("button", { name: "页面帮助", exact: true });
  await start.focus();
  await page.keyboard.press("Enter");
  const panel = page.locator("dialog.help-documentation");
  await expect(panel).toBeVisible();
  await expect(
    panel.locator('[data-guide-id="fabric"], [data-guide-id="attribution"], [data-guide-id="validation"]'),
  ).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "关闭帮助" })).toBeFocused();
  expect(await page.evaluate(() => window.__guidedHelpScrollBehaviors)).toEqual([]);
  await expect(page.locator("[data-help-active]")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  expect(await panel.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  const originalUrl = page.url();
  for (const id of [
    "overview",
    "experiment",
    "history",
    "execution",
    "metrics",
    "replay",
    "design_space",
    "evidence_lab",
    "raw_evidence",
    "unsupported_schema",
  ]) {
    await panel.locator('[data-guide-id="' + id + '"]').click();
    await expect(panel.locator('[aria-current="page"]')).toHaveAttribute("data-guide-id", id);
    await expect(panel.getByRole("heading", { name: "适用范围与证据边界", exact: true })).toBeAttached();
    expect(page.url()).toBe(originalUrl);
    if (id !== "overview") await expect(panel.locator(".help-documentation-locate")).toHaveCount(0);
  }
  const search = panel.getByRole("searchbox");
  await search.fill("no-such-topic");
  await expect(panel.getByRole("status")).toContainText("没有匹配");
  await search.fill("TTFT");
  await expect(panel.locator('[data-guide-id="metrics"]')).toBeVisible();
  await search.fill("");
  await panel.locator('[data-guide-id="overview"]').click();
  await panel.getByRole("button", { name: "术语与定义", exact: true }).click();
  expect(await page.evaluate(() => window.__guidedHelpScrollBehaviors)).toEqual(["auto"]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await expectNoUnexpectedTextOverflow(page);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(start).toBeFocused();
  await start.click();
  await panel.locator(".help-documentation-locate").first().click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('[data-help-anchor="overview-status"]')).toBeFocused();
  await page.getByRole("button", { name: "切换到英文" }).click();
  await page.getByRole("button", { name: "Page help", exact: true }).click();
  await expect(panel).toHaveAttribute("lang", "en");
  await expect(panel.getByRole("heading", { name: "Terms and definitions", exact: true })).toBeAttached();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(browserFailures).toEqual([]);
});

test("raw and unsupported evidence guides remain available at fail-closed boundaries", async ({ page }) => {
  const fixture = fixtureCase("unknown-run-schema");
  const browserFailures = await openFixture(page, fixture);
  await expect(page.getByRole("alert")).toContainText("结构化视图尚未适配该报告版本");
  await expect(page.locator(".app-header h1")).toHaveText("运行概览");
  await page.getByRole("button", { name: "页面帮助", exact: true }).click();
  const panel = page.locator("dialog.help-documentation");
  await expect(panel.getByRole("heading", { name: "报告兼容性", exact: true })).toBeVisible();
  await expect(panel).toContainText("Schema");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.locator(".json-artifact-panel > summary").click();
  await page.getByRole("button", { name: "原始证据帮助", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "原始证据", exact: true })).toBeVisible();
  await expect(panel).toContainText("uint64");
  await expect(
    panel.locator('[data-guide-id="fabric"], [data-guide-id="attribution"], [data-guide-id="validation"]'),
  ).toHaveCount(0);
  await expect(page.locator("[data-help-active]")).toHaveCount(0);
  await expectNoUnexpectedTextOverflow(page);
  expect(browserFailures).toEqual([]);
});

function browserExplorationSession(state, authorizationId = "explore-authz-browser") {
  return {
    session_id: "exploration-browser",
    state,
    authorization_id: authorizationId,
    context_revision: "browser-context",
    run_id: null,
    current_page_id: "experiment",
    allowed_pages: ["experiment", "execution", "metrics"],
    budget: {
      max_rounds: 10,
      max_runs: 10,
      max_concurrency: 1,
      max_no_improvement: 3,
      max_failures: 2,
      max_execution_time_ms: 900000,
      max_model_calls: 24,
      max_tool_calls_per_round: 4,
    },
    objective: { metric_path: "/metrics/latency_us", direction: "minimize" },
    parameter_grants: [{ pointer: "/x", min: 1, max: 4, step: 1, kind: "number" }],
    stop_reason: null,
    current_round: 1,
    run_count: 1,
    best_candidate_id: null,
  };
}

async function installBrowserExplorationApi(page, state, cancelState = state) {
  await page.route("**/api/agent/explorations**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const response = (session) => ({
      session,
      detail: { session, candidate: null, evaluation: null, summary: null, events: [] },
      provenance: {
        deployment_mode: "local_dev",
        source_mode: "synthetic_trace",
        claim_scope: "exploratory",
        production_status: "not_for_production",
      },
    });
    if (request.method() === "GET" && url.pathname.endsWith("/events"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ events: [], terminal: false }),
      });
    if (request.method() === "GET" && url.pathname.endsWith("/explorations"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ sessions: [state] }),
      });
    if (request.method() === "GET")
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response(state)) });
    if (request.method() === "POST" && url.pathname.endsWith("/cancel"))
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(response(cancelState)),
      });
    return route.continue();
  });
}

test("automatic exploration browser lifecycle locks, restores, and unlocks only after confirmed cancellation", async ({
  page,
}) => {
  test.setTimeout(90000);
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  await openFixture(page, fixture, "experiment");
  await installBrowserExplorationApi(page, browserExplorationSession("exploring"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "打开 TileSim 助手", exact: true }).click();
  await expect(page.locator("[data-agent-exploration-progress]")).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-locked", "true");
  await expect(page.locator("fieldset.experiment-page-lock")).toHaveAttribute("disabled", "");
  await installBrowserExplorationApi(
    page,
    browserExplorationSession("exploring"),
    browserExplorationSession("cancelled"),
  );
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-locked", "false");
  await expect(page.locator("fieldset.experiment-page-lock")).not.toHaveAttribute("disabled");
});

test("waiting authorization and terminal exploration do not restore browser page locks", async ({ page }) => {
  test.setTimeout(90000);
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  await openFixture(page, fixture, "experiment");
  await installBrowserExplorationApi(page, browserExplorationSession("waiting_authorization", null));
  for (const state of [
    "waiting_authorization",
    "completed",
    "cancelled",
    "run_failed",
    "context_expired",
    "recovery_required",
    "manual_intervention_required",
  ]) {
    await installBrowserExplorationApi(
      page,
      browserExplorationSession(state, state === "waiting_authorization" ? null : "explore-authz-browser"),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-locked", "false");
    const editableFieldset = page.locator("fieldset.experiment-page-lock");
    if (await editableFieldset.count()) await expect(editableFieldset).not.toHaveAttribute("disabled");
  }
});

test("exploration recovery states keep the browser locked and explain the synthetic boundary", async ({ page }) => {
  test.setTimeout(90000);
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  await openFixture(page, fixture, "experiment");
  for (const [state, message] of [
    ["recovery_required", "实验结果仍无法确认，需要恢复处理"],
    ["manual_intervention_required", "自动探索需要人工处理，页面仍保持锁定"],
    ["run_failed", "实验失败，页面仍保持锁定"],
  ]) {
    await installBrowserExplorationApi(page, browserExplorationSession("exploring"), browserExplorationSession(state));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "打开 TileSim 助手", exact: true }).click();
    await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-locked", "true");
    await expect(page.locator("fieldset.experiment-page-lock")).toHaveAttribute("disabled", "");
    await page.getByRole("button", { name: "停止", exact: true }).click();
    await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-locked", "true");
    await expect(page.locator("#tilesim-agent-copilot")).toContainText(message);
  }
});

test("an exploration bound to an old context revision stays read-only", async ({ page }) => {
  test.setTimeout(90000);
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  await openFixture(page, fixture, "experiment");
  await installBrowserExplorationApi(page, {
    ...browserExplorationSession("exploring"),
    context_revision: "old-context",
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "打开 TileSim 助手", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-locked", "true");
  await expect(page.locator(".app-shell")).toHaveAttribute("data-exploration-context-expired", "true");
  await expect(page.locator("fieldset.experiment-page-lock")).toHaveAttribute("disabled", "");
  await expect(page.locator("#tilesim-agent-copilot")).toContainText("页面上下文已过期，页面仍保持锁定");
});

test("routed contention preview keeps exact outage times and never submits", async ({ page }) => {
  const requests = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/runs") requests.push(r);
  });
  const errors = await openFixture(page, fixtureCase("synthetic-s1-s6-complete"), "experiment", {
    capabilities: { ...f8Capabilities, routed_contention: true, experiment_preview: true },
  });
  await page.locator("[role='tab'][data-module='fabric']").click();
  const panel = page.locator(".fabric-routing");
  await expect(panel).toBeVisible();
  await panel.getByLabel("竞争范围").selectOption("endpoint_port");
  await panel.locator("summary").click();
  await panel.getByLabel("故障类型").selectOption("outage_link_id");
  await panel.getByLabel("故障目标").selectOption("L0");
  for (const [i, value] of ["9007199254740993", "9007199254740994", "1"].entries())
    await panel.locator("input").nth(i).fill(value);
  const request = page.waitForRequest("**/api/experiments/preview");
  await panel.getByRole("button", { name: "查看生效预览" }).click();
  expect(
    (await request).postDataJSON().custom_inputs.topology.topology.module_bindings[0].override_params.outage_begin_ps,
  ).toBe("9007199254740993");
  await expect(panel.locator(".preview")).toContainText("100 Gb/s");
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  }
  await panel.locator("input").last().fill("50");
  await expect(panel.locator(".preview")).toHaveCount(0);
  expect(requests).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("layered memory keeps the selected table on collapse and submits only a preset", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const example = JSON.parse(readFileSync(new URL("../fixtures/operator-execution.json", import.meta.url), "utf8"));
  example.examples.kernel_strategy.kernel_execution.operations["prefill/norm_qkv"].strategy.shared_bytes = 16384;
  fixture.operatorTemplate = structuredClone(example.custom_inputs);
  fixture.operatorTemplate.runtime_trace.requests[0].model_id = "llama3-8b";
  fixture.operatorTemplate.runtime_trace.requests[0].prompt_tokens = 16;
  fixture.operatorTemplate.runtime_trace.requests[0].kv_tokens = 17;
  fixture.operatorDescriptor = {
    ...example,
    schema_version: "tilesim.bridge.operator_execution.v1",
    schema_set_revision: f8SchemaRevision,
    backend_identity: {
      source_revision: "fixture-source",
      build_revision: "fixture-source",
      source_state_digest: "fixture-source-state",
      build_state_digest: "fixture-source-state",
      deployment_ref: "fixture:f1",
    },
    model_catalog: {
      "llama3-8b": {
        status: "available",
        reason: "fixture",
        dense_execution: { ...example.examples.kernel_strategy.dense_execution, model_id: "llama3-8b" },
        authoring: example.authoring,
        custom_inputs: fixture.operatorTemplate,
        examples: {
          ...example.examples,
          kernel_strategy: {
            ...example.examples.kernel_strategy,
            dense_execution: { ...example.examples.kernel_strategy.dense_execution, model_id: "llama3-8b" },
          },
        },
      },
    },
    modes: {
      kernel_strategy: { status: "available", reason: "fixture", layered_memory_preset: "cpu-prefill-qkv-v1" },
      tilelang_source: { status: "available", reason: "fixture" },
      execution_partition: { status: "available", reason: "fixture" },
    },
  };
  const submitted = [];
  const errors = await openFixture(page, fixture, "experiment", {
    tracePackageRunHandler: ({ request }) => submitted.push(request),
  });
  const steps = page.locator(".step-replacement");
  await steps.locator("summary").first().click();
  await steps.locator('[data-operation="norm_qkv"]').first().click();
  await steps.locator('input[value="kernel_strategy"]').check();
  await steps.getByRole("button", { name: "用分层访存示例替换请求与拓扑" }).click();
  const memory = steps.locator(".memory-options");
  await memory.locator("summary").click();
  await memory.locator("select").selectOption("cold");
  await expect(memory.getByRole("checkbox")).not.toBeChecked();
  await memory.getByRole("checkbox").check();
  await memory.locator("select").selectOption("warm");
  const summary = steps.locator("summary").first();
  await summary.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
  await summary.click();
  await expect(memory).not.toBeVisible();
  await summary.click();
  await expect(memory.getByRole("checkbox")).toBeChecked();
  await expect(memory.locator("select")).toHaveValue("warm");
  await page.locator("button.run-submit").click();
  await expect(page).toHaveURL("/overview?run=" + runId);
  const kernel = submitted[0].execution_input.kernel_execution;
  expect(kernel.layered_memory_timing_enabled).toBe(true);
  const strategy = kernel.operations["prefill/norm_qkv"].strategy;
  expect(strategy.memory_preset).toBe("warm");
  expect(strategy).not.toHaveProperty("layered_memory");
  expect(submitted[0].custom_inputs.runtime_trace.requests[0].prompt_tokens).toBe(8);
  expect(errors).toEqual([]);
});

test("rank recovery binds the selected request and opens verified takeover events in replay", async ({ page }) => {
  const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const events = {
    schema_version: "tilesim.s1_runtime_event_trace.v1",
    run_id: runId,
    events: [{ kind: "decode_step", request_id: "q1", event_time_ps: 51290729 }],
  };
  const des_events = [
    { event_kind: "rank_loss_detected", event_time_ps: 53290729 },
    { event_kind: "rank_takeover_attempt", event_time_ps: 54290729 },
    { event_kind: "runtime_resume", event_time_ps: 54290729 },
  ];
  const onlineAttribution = {
    schema_version: "tilesim.request_attribution.v1",
    run_id: runId,
    evidence: { resource_operations: [], des_events },
  };
  const plan = { mode: "first", request_id: "q1", after_output_tokens: 2, failed_device: "gpu0" };
  const recovery_profile = {
    requests: ["q0", "q1"],
    participants: ["gpu0", "gpu1"],
    standby_device: "gpu2",
    checkpoints: [1, 2],
    detection_ps: 2000000,
    attempt_ps: 1000000,
    backoff_ps: 500000,
    timeout_ps: 6000000,
    max_attempts: 3,
    pause_ps: 3000000,
  };
  const fixture = {
    ...fixtureCase("synthetic-s1-s6-complete"),
    runtimeEvidence: { events },
    onlineAttribution,
    workloadEvidence: {
      run_id: runId,
      schema_version: "tilesim.bridge.workload_evidence.v1",
      resource: {
        resource_id: "rank_recovery",
        label: "Recovery",
        kind: "workload",
        request_count: 2,
        bytes: 2008,
        model_id: "dense-recovery",
        sha256: "a".repeat(64),
        recovery_profile,
      },
      execution: {
        path: "model_calls",
        engine: "vllm",
        batch_source: "engine_selected",
        issued_calls_by_phase: { prefill: 2 },
      },
      roles: { request: 2, batch: 0, iteration: 0, tile_execution: 0, kv_cache: 0, network_flow: 0 },
      resolution: [],
      input_sha256: "c".repeat(64),
      recovery: {
        plan,
        events_sha256: digest(events),
        attribution_sha256: digest(onlineAttribution),
        before: ["gpu0", "gpu1"],
        after: ["gpu2", "gpu1"],
        affected: ["q0", "q1"],
        outputs: { q0: 3, q1: 3 },
        rows: [
          { kind: "checkpoint", source: "runtime", index: 0, time_ps: 51290729 },
          ...des_events.map((e, index) => ({ kind: e.event_kind, source: "des", index, time_ps: e.event_time_ps })),
        ],
      },
    },
  };
  const submitted = [];
  const errors = await openFixture(page, fixture, "experiment", {
    capabilities: { ...f8Capabilities, workload_intake: true },
    tracePackageRunHandler: ({ request }) => submitted.push(request),
  });
  await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
  await page.getByRole("option", { name: "已登记工作负载" }).click();
  const panel = page.locator(".workload-input"),
    form = panel.locator(".recovery-plan"),
    run = page.locator("button.run-submit");
  async function check() {
    const req = page.waitForRequest((r) => r.url().endsWith("/workload-intakes/preview"));
    await panel.getByText("检查运行输入").click();
    await expect(run).toBeEnabled();
    return (await req).postDataJSON();
  }
  expect(await check()).not.toHaveProperty("recovery");
  await form.locator("summary").click();
  await form.getByLabel("恢复方式").selectOption("retry");
  await expect(run).toBeDisabled();
  await expect(form).toContainText("gpu2");
  await form.getByLabel("触发请求").selectOption("q1");
  await form.getByLabel("中断前已输出").selectOption("2");
  await form.getByLabel("恢复方式").selectOption("retain");
  await expect(form.getByLabel("失联设备")).toHaveCount(0);
  expect((await check()).recovery).toEqual({ mode: "retain", request_id: "q1", after_output_tokens: 2 });
  await form.getByLabel("恢复方式").selectOption("first");
  await check();
  await form.getByLabel("失联设备").selectOption("gpu0");
  await expect(run).toBeDisabled();
  expect((await check()).recovery).toEqual(plan);
  await run.click();
  await expect(page).toHaveURL("/overview?run=" + runId);
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).not.toHaveProperty("recovery");
  await page.goto("/execution?run=" + runId);
  const timeline = page.locator(".recovery-timeline");
  await expect(timeline).toContainText("gpu0 + gpu1 → gpu2 + gpu1");
  await expect(timeline.getByRole("link", { name: "恢复事件原始记录" }).last()).toHaveAttribute(
    "href",
    /des_events.*2/,
  );
  await timeline.getByRole("link", { name: "53290729" }).click();
  await expect(page).toHaveURL(/replay.*cursor_ps=53290729/);
  await expect(page.locator(".replay-cursor-readout")).toContainText("53290729");
  await timeline.locator("summary").click();
  await expect(timeline.locator("tbody tr")).toHaveCount(4);
  fixture.workloadEvidence.recovery.events_sha256 = "0".repeat(64);
  await page.reload();
  await expect(timeline.getByRole("alert")).toContainText("不匹配");
  await expect(timeline.locator("table")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("dense hardware binds ranks to the preview and links raw device evidence", async ({ page }) => {
  const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

  const onlineAttribution = {
    schema_version: "tilesim.request_attribution.v1",
    run_id: runId,
    evidence: { resource_operations: [] },
  };

  const models = ["nvidia-a100-pcie-80gb", "nvidia-h100-sxm-80gb"];
  const hardware_catalog = models.map((id, i) => ({
    id,
    memory_bytes: 80000000000,
    bandwidth_GBps: i ? 3350 : 1935,
    float16: i ? 989 : 312,
    bfloat16: i ? 989 : 312,
  }));
  const catalog_sha256 = "b".repeat(64);
  const devices = models.map((model, rank) => ({
    model,
    rank,
    endpoint: "gpu" + rank,
    call_id: "call",
    device_memory_bytes: 76000000000,
    peak_tflops: hardware_catalog[rank].float16,
    memory_bandwidth_GBps: hardware_catalog[rank].bandwidth_GBps,
    operation_index: rank,
    start_time_ps: 12,
    finished_last: rank === 0,
    completion_time_ps: rank ? "9007199254740993" : "9007199254740994",
  }));
  onlineAttribution.evidence.resource_operations = devices.map((d) => ({ attributes: { placement_id: d.endpoint } }));
  const fixture = {
    ...fixtureCase("synthetic-s1-s6-complete"),

    onlineAttribution,
    workloadEvidence: {
      run_id: runId,
      schema_version: "tilesim.bridge.workload_evidence.v1",
      resource: {
        resource_id: "dense_timing",
        label: "Dense",
        kind: "workload",
        hardware_catalog,
        catalog_sha256,
        copy_bandwidth_GBps: 100,
        launch_overhead_ps: 2000000,
        request_count: 2,
        bytes: 512,
        model_id: "llama3-8b",
        sha256: "a".repeat(64),
      },
      execution: {
        path: "model_calls",
        engine: "vllm",
        batch_source: "engine_selected",
        semantic_profile_applied: true,
        issued_calls_by_phase: { prefill: 2 },
      },
      roles: { request: 2, batch: 0, iteration: 0, tile_execution: 0, kv_cache: 0, network_flow: 0 },
      resolution: [],
      input_sha256: "c".repeat(64),

      hardware: {
        devices,
        dtype: "float16",
        reserve_gb: 4,
        catalog_sha256,
        calibration_status: "spec_only",
        attribution_sha256: digest(onlineAttribution),
      },
    },
  };
  const submitted = [];
  const errors = await openFixture(page, fixture, "experiment", {
    capabilities: { ...f8Capabilities, workload_intake: true },
    tracePackageRunHandler: ({ request }) => submitted.push(request),
  });
  await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
  await page.getByRole("option", { name: "已登记工作负载" }).click();
  const panel = page.locator(".workload-input");
  const check = panel.getByText("检查运行输入");
  const run = page.locator("button.run-submit");

  async function preview() {
    const req = page.waitForRequest((r) => r.url().endsWith("/workload-intakes/preview"));
    await check.click();
    await expect(run).toBeEnabled();
    return (await req).postDataJSON();
  }
  expect(await preview()).not.toHaveProperty("hardware");
  await panel.locator(".hardware-input summary").click();
  const tp = panel.getByLabel("参与设备");
  await tp.selectOption("1");
  await expect(run).toBeDisabled();
  await expect(panel.getByLabel("gpu1", { exact: true })).toHaveCount(0);
  expect((await preview()).hardware.devices).toEqual(models.slice(0, 1));
  await tp.selectOption("default");
  expect(await preview()).not.toHaveProperty("hardware");
  await tp.selectOption("2");
  await preview();
  await panel.getByLabel("gpu1", { exact: true }).selectOption(models[1]);
  await expect(run).toBeDisabled();
  await panel.getByLabel("计算精度").selectOption("float16");
  await panel.getByLabel("每卡预留显存").selectOption("4");
  expect((await preview()).hardware).toEqual({ devices: models, dtype: "float16", reserve_gb: 4 });
  await run.click();
  await expect(page).toHaveURL("/overview?run=" + runId);
  expect(submitted[0]).not.toHaveProperty("hardware");
  await page.goto("/execution?run=" + runId);
  const report = page.locator(".device-placements");
  await report.locator("summary").click();
  await expect(report.locator("tbody tr")).toHaveCount(2);
  await expect(report).toContainText("9007199254740993");
  await expect(report.locator("tbody tr").first()).toContainText("此操作最后完成");
  await expect(report.getByRole("link", { name: "设备操作记录" }).last()).toHaveAttribute(
    "href",
    /resource_operations.*1/,
  );
  expect(errors).toEqual([]);
});

test("online scheduling preflight binds controls and filters verified batch membership", async ({ page }) => {
  const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const events = { schema_version: "tilesim.s1_runtime_event_trace.v1", run_id: runId, events: [] };
  const onlineAttribution = {
    schema_version: "tilesim.request_attribution.v1",
    run_id: runId,
    evidence: { resource_operations: [] },
  };
  const policy = {
    scheduler: "native",
    max_active_requests: 2,
    max_batch_size: 2,
    max_batch_tokens: 32,
    kv_capacity_tokens: 32,
    incremental_kv: true,
  };
  const rows = [
    {
      event_index: 0,
      operation_index: 0,
      time_ps: 0,
      phase: "prefill",
      members: ["r0", "r1"],
      batch_id: "batch_0",
      iteration_id: "iteration_0",
      prefill_tokens: 32,
      decode_tokens: 0,
      recompute: false,
    },
    { event_index: 1, time_ps: "9007199254740993", phase: "discard", members: ["r1"] },
    {
      event_index: 2,
      operation_index: 1,
      time_ps: "9007199254740994",
      phase: "prefill",
      members: ["r1"],
      batch_id: "batch_5",
      iteration_id: "iteration_5",
      prefill_tokens: 16,
      decode_tokens: 0,
      recompute: true,
    },
  ];
  events.events = rows.map((row) => ({
    kind: row.phase === "discard" ? "memory_backpressure" : "batch_issue",
    batch_id: row.batch_id,
    batch_request_ids: row.members,
    event_time_ps: row.time_ps,
  }));
  onlineAttribution.evidence.resource_operations = [
    { attributes: { recompute: "false" } },
    { attributes: { recompute: "true" } },
  ];
  const fixture = {
    ...fixtureCase("synthetic-s1-s6-complete"),
    runtimeEvidence: { events },
    onlineAttribution,
    workloadEvidence: {
      run_id: runId,
      schema_version: "tilesim.bridge.workload_evidence.v1",
      resource: {
        resource_id: "online_dense",
        label: "Online",
        kind: "workload",
        online_scheduling: true,
        request_count: 2,
        bytes: 512,
        model_id: "llama3-8b",
        sha256: "a".repeat(64),
      },
      execution: {
        path: "model_calls",
        engine: "vllm",
        batch_source: "engine_selected",
        semantic_profile_applied: true,
        issued_calls_by_phase: { prefill: 2 },
      },
      roles: { request: 2, batch: 0, iteration: 0, tile_execution: 0, kv_cache: 0, network_flow: 0 },
      resolution: [],
      input_sha256: "c".repeat(64),
      schedule: {
        engine_version: "vllm.0.5.prefill_budget.v1",
        policy,
        rows,
        events_sha256: digest(events),
        attribution_sha256: digest(onlineAttribution),
      },
    },
  };
  const submitted = [];
  const errors = await openFixture(page, fixture, "experiment", {
    capabilities: { ...f8Capabilities, workload_intake: true },
    tracePackageRunHandler: ({ request }) => submitted.push(request),
  });
  await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
  await page.getByRole("option", { name: "已登记工作负载" }).click();
  const panel = page.locator(".workload-input");
  const check = panel.getByText("检查运行输入");
  const run = page.locator("button.run-submit");
  await check.click();
  await expect(run).toBeEnabled();
  await panel.getByLabel("活跃请求上限").selectOption("1");
  await expect(run).toBeDisabled();
  await expect(panel.getByLabel("每批请求上限")).toHaveValue("1");
  await panel.getByLabel("活跃请求上限").selectOption("2");
  await panel.getByLabel("每批请求上限").selectOption("2");
  await panel.getByLabel("调度策略").selectOption("mixed");
  await expect(panel).toContainText("先为解码保留预算");
  await panel.getByLabel("每轮 Token 预算").selectOption("24");
  const req = page.waitForRequest((r) => r.url().endsWith("/workload-intakes/preview"));
  await check.click();
  expect((await req).postDataJSON().online_policy).toEqual({ ...policy, scheduler: "mixed", max_batch_tokens: 24 });
  await expect(run).toBeEnabled();
  await panel.getByRole("checkbox").uncheck();
  await expect(run).toBeDisabled();
  await panel.getByRole("checkbox").check();
  await panel.getByLabel("调度策略").selectOption("native");
  await panel.getByLabel("每轮 Token 预算").selectOption("32");
  await check.click();
  await run.click();
  await expect(page).toHaveURL("/overview?run=" + runId);
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).not.toHaveProperty("online_policy");
  await page.goto("/execution?run=" + runId);
  const schedule = page.locator(".online-schedule");
  await schedule.locator("summary").click();
  await expect(schedule.locator("tbody tr")).toHaveCount(3);
  await expect(schedule).toContainText("9007199254740993");
  await expect(schedule).toContainText("上下文重算");
  await expect(schedule.getByRole("link", { name: "设备操作记录" }).last()).toHaveAttribute(
    "href",
    /resource_operations.*1/,
  );
  await schedule.getByLabel("按请求筛选").selectOption("r0");
  await expect(schedule.locator("tbody tr")).toHaveCount(1);
  await expect(schedule.locator("tbody")).toContainText("r0, r1");
  expect(errors).toEqual([]);
});

test("KV admission rejection shows the required and available tokens before a run is created", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const failures = await openFixture(page, fixture, "experiment", { tracePackageRunHandler: () => {} });
  await page.route("**/api/runs", (route) =>
    route.request().method() !== "POST"
      ? route.fallback()
      : route.fulfill({
          status: 400,
          json: {
            request_id: "req-kv",
            error: {
              code: "invalid_request",
              field_path: "/overrides/runtime/kv_capacity_tokens",
              message: "KV admission blocked: minimum 256, available 230, limit 486, initial 256, capacity 512.",
            },
          },
        }),
  );
  await page.locator("button.run-submit").click();
  const warning = page.locator(".submit-failed");
  await expect(warning).toContainText("最小请求需要 256 个 Token，当前仅可用 230 个");
  await expect(warning).toContainText("/overrides/runtime/kv_capacity_tokens");
  await expect(warning).toContainText("请增大 KV 容量或减少初始占用");
  await warning.getByRole("button", { name: "运行诊断" }).click();
  const dialog = page.getByRole("dialog", { name: "失败原因" });
  await dialog.locator("summary").click();
  await expect(dialog.getByText("req-kv", { exact: true })).toBeVisible();
  expect(failures).toEqual([]);
});

test("failed simulation keeps the cause available at submission and in history after reload", async ({ page }) => {
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const failures = await openFixture(page, fixture, "experiment", { tracePackageRunHandler: () => {} });
  const failed = {
    run_id: runId,
    run_name: "Rejected request",
    status: "failed",
    failure_code: "cli_nonzero_exit",
    cli_error_code: "range_execution_failed",
    cli_cause: "S1 runtime lowering produced no execution nodes",
    cli_field_path: "/requests/2/kv_tokens",
    cli_next_action: "Check the input trace.",
    exit_code: 1,
  };
  await page.route("**/api/runs", (route) =>
    route.request().method() === "POST" ? route.fallback() : route.fulfill({ json: { runs: [failed] } }),
  );
  await page.route("**/api/runs/*/events", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: `id: 2\nevent: run\ndata: ${JSON.stringify(failed)}\n\n` }),
  );
  await page.locator("button.run-submit").click();
  const warning = page.locator(".submit-failed");
  await expect(warning).toContainText("S1 调度阶段没有生成可执行节点");
  await expect(warning).toContainText("/requests/2/kv_tokens");
  await expect(page.locator("button.run-submit")).toBeEnabled();
  await warning.getByRole("button", { name: "运行诊断" }).click();
  const dialog = page.getByRole("dialog", { name: "失败原因" });
  await expect(dialog).toContainText("range_execution_failed");
  await dialog.locator("summary").click();
  await expect(dialog.getByText(failed.cli_cause, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "运行记录", exact: true }).click();
  await expect(page.locator(".failure-link")).toBeVisible();
  await page.reload({ waitUntil: "commit" });
  await page.locator(".failure-link").click();
  await expect(dialog).toContainText("S1 调度阶段没有生成可执行节点");
  await dialog.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(failed.cli_next_action, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".failure-link")).toBeFocused();
  await expect(page.locator(".run-actions .button")).toBeDisabled();
  expect(failures).toEqual([]);
});

test("physical PD preflight binds layout, whole transfers and chunk bytes", async ({ page }) => {
  const fixture = {
    ...fixtureCase("synthetic-s1-s6-complete"),
    workloadEvidence: {
      resource: {
        resource_id: "dense_pd_handoff",
        kind: "workload",
        sha256: "a".repeat(64),
        bytes: 4000,
        request_count: 2,
        label: "Physical PD",
        model_id: "dense-pd",
        report_modes: ["full"],
        pd_profile: {
          default_layout_id: "tp2_to_tp2",
          default_transfer: "whole",
          allowed_chunk_bytes: [4096, 6000],
          min_chunk_bytes: 1024,
          max_chunk_bytes: 65536,
          layouts: [
            { layout_id: "tp2_to_tp2", prefill_devices: ["gpu0", "gpu1"], decode_devices: ["gpu2", "gpu3"] },
            { layout_id: "tp1_to_tp1", prefill_devices: ["gpu0"], decode_devices: ["gpu2"] },
          ],
        },
      },
    },
  };
  const errors = await openFixture(page, fixture, "experiment", {
    capabilities: { ...f8Capabilities, workload_intake: true },
  });
  await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
  await page.getByRole("option", { name: "已登记工作负载" }).click();
  const panel = page.locator(".workload-input"),
    run = page.locator("button.run-submit");
  async function preflight() {
    const req = page.waitForRequest((r) => r.url().endsWith("/workload-intakes/preview"));
    await panel.getByText("检查运行输入").click();
    await expect(run).toBeEnabled();
    return (await req).postDataJSON();
  }
  await expect(panel).toContainText("gpu2, gpu3");
  expect((await preflight()).pd_handoff).toEqual({ layout_id: "tp2_to_tp2" });
  await panel.getByLabel("交接方式").selectOption({ index: 1 });
  await expect(run).toBeDisabled();
  expect((await preflight()).pd_handoff.chunk_bytes).toBe(4096);
  await panel.getByRole("spinbutton").fill("0");
  await expect(run).toBeDisabled();
  await expect(panel.getByText("检查运行输入")).toBeDisabled();
  await panel.getByLabel("设备布局").selectOption("tp1_to_tp1");
  await panel.getByRole("spinbutton").fill("6000");
  expect((await preflight()).pd_handoff).toEqual({ layout_id: "tp1_to_tp1", chunk_bytes: 6000 });
  await panel.getByLabel("交接方式").selectOption({ index: 0 });
  await expect(run).toBeDisabled();
  expect(errors).toEqual([]);
});

test("compact report preflight is explicit and cannot silently keep an old ticket", async ({ page }) => {
  const fixture = {
    ...fixtureCase("synthetic-s1-s6-complete"),
    workloadEvidence: {
      resource: {
        resource_id: "dense_timing",
        kind: "workload",
        sha256: "a".repeat(64),
        bytes: 4000,
        request_count: 1,
        label: "Dense",
        model_id: "dense",
        report_modes: ["full", "request_metrics_only"],
      },
    },
  };
  const errors = await openFixture(page, fixture, "experiment", {
    capabilities: { ...f8Capabilities, workload_intake: true },
  });
  await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
  await page.getByRole("option", { name: "已登记工作负载" }).click();
  const panel = page.locator(".workload-input"),
    run = page.locator("button.run-submit");
  await panel.getByLabel("报告模式").selectOption({ index: 1 });
  const req = page.waitForRequest((r) => r.url().endsWith("/workload-intakes/preview"));
  await panel.getByText("检查运行输入").click();
  expect((await req).postDataJSON().report_mode).toBe("request_metrics_only");
  await expect(run).toBeEnabled();
  await panel.getByLabel("报告模式").selectOption({ index: 0 });
  await expect(run).toBeDisabled();
  expect(errors).toEqual([]);
});

test("registered workload checks inputs once and reopens verified execution evidence", async ({ page }) => {
  const fixture = {
    ...fixtureCase("synthetic-s1-s6-complete"),
    workloadEvidence: {
      run_id: runId,
      schema_version: "tilesim.bridge.workload_evidence.v1",
      request_count: 1,
      physical_run_id: "workload-demo",
      entry_sha256: "e".repeat(64),
      sampling: {
        dataset_id: "short-synthetic-pairs",
        selected_records: [{ request_id: "req000", source_record_id: "pair-2", prompt_tokens: 128, decode_tokens: 6 }],
      },
      resource: {
        resource_id: "empirical_short",
        kind: "empirical",
        eligible_records: 3,
        scenario: "short",
        seed: "7",
        label: "Synthetic pairs",
        model_id: "llama3-8b",
        request_count: 1,
        bytes: 1400,
        sha256: "a".repeat(64),
      },
      input_sha256: "c".repeat(64),
      execution: {
        path: "model_calls",
        engine: "vllm",
        batch_source: "engine_selected",
        semantic_profile_applied: true,
        issued_calls_by_phase: { prefill: 1 },
        device_completions: 1304,
      },
      roles: { request: 1, batch: 0, iteration: 0, tile_execution: 0, kv_cache: 0, network_flow: 0 },
      resolution: [{ subsystem: "S1", requested_fidelity: "des", actual_fidelity: "analytical" }],
    },
  };
  const submitted = [];
  const errors = await openFixture(page, fixture, "experiment", {
    capabilities: { ...f8Capabilities, workload_intake: true },
    tracePackageRunHandler: ({ request }) => submitted.push(request),
  });
  await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
  await page.getByRole("option", { name: "已登记工作负载" }).click();
  const panel = page.locator(".workload-input");
  const run = page.locator("button.run-submit");
  await expect(panel).toContainText("llama3-8b");
  await expect(run).toBeDisabled();
  await expect(page.locator(".experiment-module-navigation")).not.toBeVisible();
  await panel.getByText("检查运行输入").click();
  await expect(run).toBeEnabled();
  await panel.locator("select").selectOption("other");
  await expect(run).toBeDisabled();
  await expect(panel).toContainText("18446744073709551615");
  await panel.locator("select").selectOption("canonical");
  await expect(panel).toContainText("标准化记录转换");
  await expect(panel).toContainText("物理运行 ID run");
  await panel.locator("select").selectOption("package");
  await expect(panel).toContainText("sealed-demo");
  await panel.locator("select").selectOption("empirical_short");
  await expect(panel).toContainText("可选样本数 3");
  await expect(panel).toContainText("合成示例，仅供探索");
  await expect(run).toBeDisabled();
  await panel.getByText("检查运行输入").click();
  await expect(run).toBeEnabled();
  expect(submitted).toHaveLength(0);
  await run.click();
  await expect(page).toHaveURL("/overview?run=" + runId);
  await expect(page.locator(".workload-summary")).toContainText("引擎动态组批");
  expect(submitted).toHaveLength(1);
  expect(submitted[0].workload_intake).toEqual({ preview_id: "b".repeat(32), input_sha256: "c".repeat(64) });
  expect(submitted[0]).not.toHaveProperty("custom_inputs");
  await page.goto("/execution?run=" + runId);
  await expect(page.locator(".workload-evidence")).toContainText("1304");
  await page.locator(".workload-evidence summary").click();
  await expect(page.locator(".workload-evidence")).toContainText("analytical");
  await expect(page.locator(".workload-evidence")).toContainText("req000 ← pair-2");
  await expect(page.locator(".workload-evidence")).toContainText("workload-demo");
  expect(errors).toEqual([]);
});

test("two tabs refresh a changed backend without losing drafts or submitting stale inputs", async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  const other = await context.newPage();
  const fixture = fixtureCase("synthetic-s1-s6-complete");
  const errors = [];
  const submitted = [];
  for (const [index, tab] of [page, other].entries()) {
    errors.push(await openFixture(tab, fixture, "experiment"));
    await expect(tab.locator("button.run-submit")).toBeEnabled();
    await tab.locator(".experiment-identity-panel input").fill("draft-" + index);
    tab.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/runs")) submitted.push(request.url());
    });
  }
  for (const tab of [page, other]) {
    await tab.route("**/api/health", (route) =>
      route.fulfill({
        json: {
          execution_ready: true,
          cli_available: true,
          versions_match: true,
          state_digests_match: true,
          source_revision: "fixture-next",
          build_revision: "fixture-next",
          deployment_ref: "fixture:f2",
          source_state_digest: "next",
          build_state_digest: "next",
        },
      }),
    );
  }
  await other.locator("button.run-submit").click();
  await expect(other.locator(".run-progress")).toContainText("请确认后重新提交");
  await expect(other.locator(".experiment-identity-panel input")).toHaveValue("draft-1");
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("后端或接口版本已更新，能力信息已重新读取").first()).toBeVisible();
  await expect(page.locator(".experiment-identity-panel input")).toHaveValue("draft-0");
  await expect(page.locator("button.run-submit")).toBeEnabled();
  expect(submitted).toEqual([]);
  expect(errors).toEqual([[], []]);
  await other.close();
});
