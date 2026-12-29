// Launched by test_multiuser with a disposable installation. The browser's HTTPS
// origin is fulfilled locally by Playwright. This test exercises no TLS handshake.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chromium } from "@playwright/test";

const port = Number(process.argv[2]);
assert(Number.isInteger(port) && port > 1024 && port <= 65535 && ![5173, 5175].includes(port));
const origin = "https://test.tilesim";
const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Bound the disposable HTTP fixture's backlog during parallel module loads.
  const pending = [];
  let active = 0;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const headers = await request.allHeaders();
    if (active >= 4) await new Promise((resolve) => pending.push(resolve));
    else active++;
    try {
      const response = await route.fetch({
        url: "http://127.0.0.1:" + port + url.pathname + url.search,
        headers,
        maxRedirects: 0,
      });
      await route.fulfill({ response });
    } finally {
      if (pending.length) pending.shift()();
      else active--;
    }
  });
  const name = "qa-" + randomUUID();
  const password = randomUUID();
  const logout = page.getByRole("button", { name: "退出", exact: true });
  const signIn = async (register, username = name, secret = password) => {
    await page.locator("#account-name").fill(username);
    await page.locator("#account-password").fill(secret);
    await page.getByRole("button", { name: register ? "注册并登录" : "登录", exact: true }).click();
    await logout.waitFor();
    assert.equal(await page.evaluate(() => window.tilesimAccount.username), username);
    assert.equal(await page.evaluate(() => document.cookie.includes("__Host-tilesim")), false);
    assert.deepEqual(await page.evaluate(async () => (await fetch("/api/runs")).json()), { runs: [] });
  };
  await page.goto(origin + "/skill");
  await page.locator("#account-name").waitFor();
  assert.equal(await page.locator(".skill-guide__intro button, #cli-code").count(), 0);
  const download = await page.evaluate(async () => {
    const response = await fetch("/api/downloads/tilesim-toolkit.zip");
    const bytes = new Uint8Array(await response.arrayBuffer());
    return [response.status, response.headers.get("cache-control"), bytes[0], bytes[1]];
  });
  assert.deepEqual(download, [200, "no-store", 80, 75]);
  await page.goto(origin + "/overview");
  await page.getByRole("button", { name: "立即注册", exact: true }).click();
  await signIn(true);
  await page.goto(origin + "/skill");
  await page.locator(".skill-guide__intro button").waitFor();
  assert.equal(await page.locator("#account-name, #cli-code").count(), 0);
  await page.goto(origin + "/overview");
  await page.reload();
  await logout.waitFor();
  const session = (await page.context().cookies(origin)).find((cookie) => cookie.name === "__Host-tilesim");
  assert(session?.httpOnly && session.secure && session.expires > Date.now() / 1000 + 6 * 86400);
  assert.equal(await page.evaluate(() => window.tilesimAccount.username), name);
  await logout.click();
  await signIn(false);
  const admin = page.getByRole("button", { name: "管理后台", exact: true });
  assert.equal(await admin.count(), 0);
  await logout.click();
  await page.getByRole("button", { name: "忘记密码？" }).click();
  const request = page.locator("#reset-id");
  await request.waitFor();
  const id = await request.inputValue();
  assert.match(id, /^reset-[0-9a-f]{64}$/);
  // Only the public request ID passes to the test operator over the private child pipe.
  process.stdout.write(id + "\n");
  await once(process.stdin, "data");
  process.stdin.pause();
  const replacement = randomUUID();
  await page.locator("#account-name").fill("browser-recovery");
  await page.locator("#account-password").fill(replacement);
  await page.locator("#confirm-password").fill(randomUUID());
  const finish = page.getByRole("button", { name: "重置密码并登录" });
  await finish.click();
  await page.getByText("两次输入的新密码不一致。").waitFor();
  await page.locator("#confirm-password").fill(replacement);
  await finish.click();
  await logout.waitFor();
  assert.equal(await page.evaluate(() => window.tilesimAccount.username), "browser-recovery");
  await logout.click();
  await signIn(false, "browser-recovery", replacement);
  await logout.click();
  await signIn(false, "browser-reviewer", "correct horse battery");
  await admin.click();
  const dialog = page.getByRole("dialog", { name: "管理后台 · 全部运行" });
  await dialog.getByText("run-sample-42").waitFor();
  const filter = dialog.getByRole("textbox", { name: "按用户名筛选" });
  await filter.fill("browser-reviewer");
  await filter.press("Enter");
  await dialog.getByText("当前范围内没有运行记录。").waitFor();
  await filter.fill("仿真用户");
  await filter.press("Enter");
  await dialog.getByText("run-sample-42").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  if (process.argv.includes("--physical-pd")) {
    await logout.click();
    await signIn(false);
    for (const compact of [false, true]) {
      await page.goto(origin + "/experiment");
      await page.locator(".experiment-identity-panel .select-menu__trigger").first().click();
      await page.getByRole("option", { name: "已登记工作负载" }).click();
      const panel = page.locator(".workload-input");
      const run = page.locator("button.run-submit");
      await panel
        .locator("select")
        .first()
        .selectOption(compact ? "dense_timing" : "dense_pd_handoff");
      if (compact) {
        await panel.getByLabel("报告模式").selectOption({ label: "精简报告" });
      } else {
        await panel.getByLabel("交接方式").selectOption({ label: "分块传输" });
        await panel.getByRole("spinbutton").fill("4096");
      }
      assert(await run.isDisabled());
      await panel.getByText("检查运行输入").click();
      await panel.getByRole("status").waitFor();
      await run.click();
      await page.waitForURL(/\/overview\?run=run-/, { timeout: 30000 });
      const id = new URL(page.url()).searchParams.get("run");
      await page
        .locator(".workload-summary")
        .filter({ hasText: compact ? "精简报告" : "4096 B" })
        .waitFor();
      await page.goto(origin + "/replay?run=" + id);
      if (compact) {
        await page.locator(".workload-evidence").getByText("精简报告").waitFor();
        assert.equal(await page.locator(".execution-replay-panel").count(), 0);
      } else {
        const rows = page.locator(".pd-transfers tbody tr");
        await rows.first().waitFor();
        assert.equal(await rows.count(), 16);
        assert.equal(await rows.locator("strong").count(), 2);
        await rows.locator(".artifact-evidence-link").first().click();
        await page.waitForURL(/\/raw-evidence\?.*evidence_artifact=execution-replay/);
        assert.match(new URL(page.url()).searchParams.get("evidence_pointer"), /^\/fabric\/timeline\/\d+$/);
      }
      await page.goto(origin + "/history");
      const row = page.locator("tr").filter({ hasText: id });
      await row.getByText(compact ? "完整重跑" : "复制并预检").click();
      await panel.waitFor();
      if (compact) await panel.locator("option:checked").filter({ hasText: "完整报告" }).waitFor({ state: "attached" });
      else {
        await panel.getByRole("spinbutton").waitFor();
        assert.equal(await panel.getByRole("spinbutton").inputValue(), "4096");
      }
      assert(await run.isDisabled());
    }
    assert.equal((await page.evaluate(async () => (await fetch("/api/runs")).json())).runs.length, 2);
  }
  await page.goto("about:blank");
  await page.unrouteAll({ behavior: "wait" });
  assert.deepEqual(errors, []);
  console.log("Browser registration, recovery, login, logout and admin review passed.");
} finally {
  await browser.close();
}
