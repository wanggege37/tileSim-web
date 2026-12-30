import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
const fixture = JSON.parse(readFileSync(new URL("../fixtures/operator-execution.json", import.meta.url), "utf8"));

const bridge = process.env.TILESIM_OPERATOR_TEST_BRIDGE;
test.skip(!bridge, "Requires isolated native operator test harness; no mocked run execution");
test.use({ channel: process.platform === "win32" && !process.env.CI ? "msedge" : undefined });
test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const response = await route.fetch({ url: bridge + url.pathname + url.search, timeout: 90000 });
    await route.fulfill({ response });
  });
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});
const executionScenarios = {
  kernel_strategy: "Kernel 策略",
  tilelang_source: "TileLang 源码",
  execution_partition: "执行划分",
};
async function openExecutionScenario(page, mode) {
  await page.goto("/experiment");
  const replacement = page.locator(".step-replacement");
  await expect(replacement).toBeVisible();
  if (mode === "execution_partition") {
    // The verified partition describes one request and one eight-token window.
    const template = page.waitForResponse((r) => r.url().endsWith("/api/templates/execution_partition_example"));
    await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
    await page.getByRole("option", { name: "执行划分运行", exact: true }).click();
    expect((await template).ok()).toBe(true);
  }
  await replacement.locator("summary").first().click();
  await replacement
    .locator(".step-flow__track")
    .filter({ has: page.getByRole("heading", { name: "Prefill", exact: true }) })
    .locator('[data-operation="norm_qkv"]')
    .click({ timeout: 45000 });
  await replacement.getByRole("radio", { name: executionScenarios[mode], exact: true }).check();
  await expect(replacement.getByText("等待中 · 正在读取并探测后端能力")).toHaveCount(0, { timeout: 45000 });
  // The small CPU preset keeps expanded kernel evidence within the 16 MB viewer budget.
  const example = mode === "kernel_strategy" ? "用分层访存示例替换请求与拓扑" : "插入已验证示例";
  await replacement.getByRole("button", { name: example, exact: true }).click();
  const panel = page.getByRole("region", { name: "算子与 Kernel", exact: true });
  await expect(panel).toBeVisible();
  return panel;
}
for (const mode of ["kernel_strategy", "tilelang_source", "execution_partition"]) {
  test(`native ${mode} create → evidence → shared replay`, async ({ page }) => {
    test.setTimeout(120000);
    const panel = await openExecutionScenario(page, mode);
    if (mode === "kernel_strategy") {
      await expect(
        panel.getByLabel("/kernel_execution/operations/prefill~1norm_qkv/view", { exact: true }),
      ).toBeVisible();
      await panel
        .getByLabel("/kernel_execution/operations/prefill~1norm_qkv/view", { exact: true })
        .selectOption("aggregate");
      await panel
        .getByLabel("/kernel_execution/operations/prefill~1norm_qkv/view", { exact: true })
        .selectOption("expanded");
    }
    if (mode === "tilelang_source")
      await expect(panel.getByRole("textbox", { name: "TileLang 源码", exact: true })).not.toHaveValue("");
    await expect(panel.getByRole("button", { name: "运行前校验", exact: true })).toBeEnabled();
    await panel.getByRole("button", { name: "运行前校验", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(panel.getByText("校验结果", { exact: true })).toBeVisible({ timeout: 45000 });
    const responsePromise = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/runs" && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "运行 TileSim 模拟", exact: true }).focus();
    await page.keyboard.press("Enter");
    const response = await responsePromise;
    expect(response.status()).toBe(202);
    const run = await response.json();
    expect(run.run_id).toBeTruthy();
    await expect
      .poll(
        async () => {
          const r = await page.request.get(`${bridge}/api/runs/${run.run_id}`);
          return (await r.json()).status;
        },
        { timeout: 45000 },
      )
      .toBe("completed");
    await page.goto(`/execution?run=${run.run_id}`);
    await page.getByRole("button", { name: /^执行语义建模模块/ }).click();
    await expect(page.locator(".execution-detail-disclosure")).toHaveAttribute("open", "");
    const evidence = page.getByRole("region", { name: "算子 Kernel 执行片段证据", exact: true });
    await expect(evidence.getByRole("link", { name: "回放片段" }).first()).toBeVisible({ timeout: 45000 });
    if (mode !== "execution_partition")
      await evidence.getByRole("combobox").selectOption(mode === "kernel_strategy" ? "expanded" : "tilelang_source");
    await evidence.locator("tbody button").first().click();
    await expect(evidence.getByRole("region", { name: "执行片段详情" })).toBeVisible();
    if (mode === "kernel_strategy")
      await expect(evidence.getByRole("region", { name: "执行片段详情" })).toContainText(
        "建模同步波次，不是实测线程块时序",
      );
    for (const [width, theme] of [
      [1440, "light"],
      [1180, "dark"],
    ]) {
      await page.setViewportSize({ width, height: 1100 });
      if ((await page.locator("html").getAttribute("data-appearance")) !== theme)
        await page
          .getByRole("button", { name: theme === "dark" ? "切换到深色模式" : "切换到浅色模式", exact: true })
          .click();
      await evidence.getByRole("region", { name: "执行片段详情" }).scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `tmp/operator-fragment-${mode}-${width}-${theme}.png` });
    }
    await evidence.getByRole("link", { name: "回放片段" }).first().click();
    await expect(page).toHaveURL(/fragment=/);
    const replayUrl = new URL(page.url());
    await expect(evidence.locator(".kernel-replay__cursor")).toHaveText(
      `${replayUrl.searchParams.get("cursor_ps")} ps`,
    );
    if (mode === "tilelang_source") {
      await evidence.getByText("TileLang CPU 语义结果", { exact: true }).click();
      const cpu = evidence.getByRole("region", { name: "TileLang CPU 语义结果" });
      await expect(cpu).toContainText("当前证据未覆盖");
      await expect(cpu).toContainText("Structure-only program has no CPU numerical payload");
    }
    await evidence.screenshot({ path: `tmp/operator-result-${mode}.png` });
    await page.goBack();
    if (!(await evidence.isVisible())) await page.getByRole("button", { name: /^执行语义建模模块/ }).click();
    await evidence.getByRole("link", { name: "原始证据", exact: true }).first().click();
    await expect(page).toHaveURL(/raw-evidence/);
  });
}
test("native rejection does not create a run", async ({ page }) => {
  let createCount = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/runs" && request.method() === "POST") createCount++;
  });
  const panel = await openExecutionScenario(page, "tilelang_source");
  const args = { ...fixture.examples.tilelang_source.tilelang_kernels[0].source.arguments, M: 16 };
  await panel.getByLabel("上传参数 JSON").setInputFiles({
    name: "invalid-arguments.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(args)),
  });
  await panel.getByRole("button", { name: "运行前校验", exact: true }).click();
  await expect(panel.getByRole("alert")).toBeVisible({ timeout: 45000 });
  await expect(page.getByRole("button", { name: "运行 TileSim 模拟", exact: true })).toBeDisabled();
  expect(createCount).toBe(0);
  await panel.screenshot({ path: "tmp/operator-validation-error.png" });
});

test("native explicit TP2 source preserves ranks and finite admission evidence", async ({ page }) => {
  test.setTimeout(90000);
  const input = structuredClone(fixture.examples.tilelang_source);
  input.dense_execution.explicit_rank_execution = true;
  const selection = input.tilelang_kernels[0];
  selection.source.payload_mode = "materialized";
  Object.assign(selection.source.arguments, { K: 4, block_N: 4, use_persistent_primitive: true });
  Object.assign(selection, {
    rank_programs: { gpu0: structuredClone(selection.source), gpu1: structuredClone(selection.source) },
    output_policy: "tile_ready_allreduce",
    output_buffer_slots: 2,
    output_admission_policy: "safe_window_v1",
  });
  const custom = structuredClone(fixture.custom_inputs);
  Object.assign(custom.runtime_trace.requests[0], { tp_degree: 2, participants: ["gpu0", "gpu1"] });
  const response = await page.request.post(`${bridge}/api/runs`, {
    headers: { "Idempotency-Key": `operator-browser-tp2-${Date.now()}` },
    data: { scenario_id: "s1_des_example", fidelity_policy: "des", custom_inputs: custom, execution_input: input },
  });
  expect(response.status()).toBe(202);
  const run = await response.json();
  await expect
    .poll(async () => (await (await page.request.get(`${bridge}/api/runs/${run.run_id}`)).json()).status, {
      timeout: 45000,
    })
    .toBe("completed");
  await page.goto(`/execution?run=${run.run_id}`);
  await page.getByRole("button", { name: /^执行语义建模模块/ }).click();
  await expect(page.locator(".execution-detail-disclosure")).toHaveAttribute("open", "");
  const evidence = page.getByRole("region", { name: "算子 Kernel 执行片段证据", exact: true });
  await evidence.getByText("运行输入与 Kernel 来源", { exact: true }).click();
  const sourceSummary = evidence
    .locator("summary")
    .filter({ hasText: "prefill_attention_output · Prefill / Attention 输出" });
  await sourceSummary.click();
  await expect(evidence).toContainText('显式 Rank：["gpu0","gpu1"]');
  await expect(evidence).toContainText("安全窗口");
  await evidence.locator("tbody button").first().click();
  await expect(evidence.getByRole("region", { name: "执行片段详情" })).toContainText("张量并行 Rank");
  await evidence.getByText("TileLang CPU 语义结果", { exact: true }).click();
  const cpu = evidence.getByRole("region", { name: "TileLang CPU 语义结果" });
  await expect(cpu).toHaveCount(3);
  for (const rank of ["representative", "gpu0", "gpu1"]) {
    const result = cpu.filter({ has: page.getByRole("heading", { name: new RegExp("/ " + rank + " ·") }) });
    await expect(result).toContainText("已完成");
    await expect(result).toContainText("CPU 源码语义与合成一致性");
  }
  await evidence.screenshot({ path: "tmp/operator-explicit-tp2-result.png" });
});

test("descriptor loading unavailable and unsupported states stay closed", async ({ page }) => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/operator-execution", async (route) => {
    await pending;
    const descriptor = await (await page.request.get(`${bridge}/api/operator-execution`)).json();
    await route.fulfill({
      json: {
        ...descriptor,
        modes: Object.fromEntries(
          ["kernel_strategy", "tilelang_source", "execution_partition"].map((mode) => [
            mode,
            { status: "unavailable", reason: "视觉测试：当前后端不支持所选执行来源" },
          ]),
        ),
      },
    });
  });
  await page.goto("/experiment");
  const replacement = page.locator(".step-replacement");
  await replacement.locator("summary").first().click();
  await expect(replacement.getByText("等待中 · 正在读取并探测后端能力")).toBeVisible();
  await replacement.screenshot({ path: "tmp/operator-pending.png" });
  release();
  await replacement.locator('[data-operation="norm_qkv"]').last().click();
  await replacement.getByRole("radio", { name: "Kernel 策略", exact: true }).check();
  await expect(replacement).toContainText("视觉测试：当前后端不支持所选执行来源");
  await expect(page.getByRole("button", { name: "运行 TileSim 模拟", exact: true })).toBeDisabled();
  await replacement.screenshot({ path: "tmp/operator-unavailable.png" });
});
test("desktop light dark and keyboard fit", async ({ page }) => {
  const panel = await openExecutionScenario(page, "kernel_strategy");
  for (const width of [1440, 1180])
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 1100 });
      const actual = await page.locator("html").getAttribute("data-appearance");
      if (actual !== theme)
        await page
          .getByRole("button", { name: theme === "dark" ? "切换到深色模式" : "切换到浅色模式", exact: true })
          .click();
      await expect(page.locator("html")).toHaveAttribute("data-appearance", theme);
      await panel.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(page.locator(".step-replacement summary").first()).toHaveText("替换执行步骤");
      await panel.screenshot({ path: `tmp/operator-${width}-${theme}.png` });
    }
  for (const [label, modeName] of [
    ["TileLang 源码", "source"],
    ["执行划分", "partition"],
  ]) {
    await page.locator(".step-replacement").getByRole("radio", { name: label, exact: true }).check();
    await expect(panel).toBeVisible();
    if (label === "TileLang 源码") {
      const source = panel.getByRole("textbox", { name: "TileLang 源码", exact: true });
      await source.focus();
      await page.keyboard.press("Tab");
    } else {
      await panel.getByRole("textbox", { name: "新节点 ID", exact: true }).fill("长中文执行划分名称".repeat(12));
      await panel.getByRole("textbox", { name: "新节点 ID", exact: true }).press("Tab");
    }
    for (const width of [1440, 1180])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height: 1100 });
        if ((await page.locator("html").getAttribute("data-appearance")) !== theme)
          await page
            .getByRole("button", { name: theme === "dark" ? "切换到深色模式" : "切换到浅色模式", exact: true })
            .click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await panel.screenshot({
          path: `tmp/operator-${modeName}-${width}-${theme}.png`,
        });
      }
  }
});
