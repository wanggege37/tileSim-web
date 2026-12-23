import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { unzipSync } from "fflate";

// This executes real simulations. Only use the isolated test instance.
import { siteOrigin } from "../tools/tilesim-cli/site.mjs";
const base = siteOrigin(process.argv[2], true);
assert.equal(new URL(base).port, "35175", "Only use the isolated HTTP QA port");

const dir = await mkdtemp(path.join(tmpdir(), "tilesim-agent-qa-"));
const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
const errors = [];
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/skill");
  await page.getByRole("button", { name: "立即注册", exact: true }).click();
  await page.locator("#account-name").fill("qa-" + randomUUID());
  await page.locator("#account-password").fill(randomUUID());
  await page.getByRole("button", { name: "注册并登录" }).click();
  await page.locator(".skill-guide__intro button").waitFor();
  assert.equal(await page.locator(".skill-guide__intro select, .skill-guide__setup").count(), 0);
  assert.equal(await page.locator(".skill-guide__topic").count(), 9);
  assert.equal(await page.locator("#cli-code").count(), 0);
  await page.getByRole("button", { name: /先看看连不连得上/ }).click();
  assert((await page.locator("[role=dialog] blockquote").innerText()).includes(base));
  await page.keyboard.press("Escape");
  await page.locator("[role=dialog]").waitFor({ state: "hidden" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".skill-guide__intro button").click(),
  ]);
  const zip = await readFile(await download.path());
  assert.equal(download.suggestedFilename(), "tilesim-skill.zip");
  const { ["tilesim-cli/tilesim-site.json"]: site, ...original } = unzipSync(zip);
  assert(!original["install-target.json"]);
  const expected = await readFile(
    path.join(
      process.argv[3],
      "downloads",
      original["tilesim-cli/runtime/node.exe"] ? "tilesim-toolkit-win-x64.zip" : "tilesim-toolkit.zip",
    ),
  );
  const { registration, ...profile } = JSON.parse(Buffer.from(site).toString());
  assert(registration.ticket.length === 64);
  assert.deepEqual(profile, { origin: base, edition: "personal" });
  assert.deepEqual(original, unzipSync(expected));
  for (const [name, data] of Object.entries(unzipSync(zip))) {
    const file = path.resolve(dir, name);
    assert(file.startsWith(dir + path.sep));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  const env = { ...process.env, HOME: dir, USERPROFILE: dir };
  const install = () =>
    promisify(execFile)(process.execPath, ["install.mjs", "--agent", "workbuddy"], { cwd: dir, env });
  await install();
  await assert.rejects(install);
  const runs = async () => (await (await page.request.get(base + "/api/runs")).json()).runs;
  assert(!original["tilesim-cli/tools/tilesim-cli/login.mjs"]);
  const cli = async (...args) => {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [".workbuddy/skills/tilesim-cli/tools/tilesim-cli/tilesim.mjs", ...args],
      { cwd: dir, timeout: 85000, env: { ...process.env, HOME: dir, USERPROFILE: dir } },
    );
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  };
  assert.deepEqual(await cli("run", "simulate", "--validate-only"), { valid: true, submitted: false });
  assert.deepEqual((await cli("run", "list")).runs, []);
  assert.deepEqual(await runs(), []);
  await page.goto(base + "/history");
  await page.locator(".history-toolbar").waitFor();
  const first = await cli("run", "simulate");
  assert.equal(first.synced, true);
  assert.equal((await runs())[0].run_id, first.run_id);
  await page.getByText("Skill 同步", { exact: true }).waitFor();
  await page.locator(".run-main").first().click();
  await page.waitForURL(/overview/);
  assert.equal(first.report.complete_events, 3);
  assert.equal(first.report.fabric_record_count, 1164);
  assert.equal(first.evidence.metrics.state, "verified");
  assert(first.local_history.startsWith(dir));
  await writeFile(
    path.join(dir, "request.json"),
    JSON.stringify({
      scenario_id: "s1_des_example",
      overrides: { runtime: { max_batch_size: 1 } },
    }),
  );
  const second = await cli("run", "simulate", "--input", "request.json");
  assert.equal((await cli("run", "list", "--limit", "1")).runs[0].run_id, second.run_id);
  const comparison = await cli("run", "compare", "--run-id", first.run_id, "--against", second.run_id);
  assert.deepEqual(
    comparison.runs.map((r) => r.run_id),
    [first.run_id, second.run_id],
  );
  await cli("replay", "read", "--run-id", first.run_id, "--output", "later.json");
  const replay = await readFile(path.join(dir, "later.json"));
  assert.equal(createHash("sha256").update(replay).digest("hex"), first.replay.sha256);
  assert.equal(JSON.parse(replay).run_id, first.run_id);
  assert.deepEqual(errors, []);
  await page.goto(base + "/skill");
  await page.locator(".skill-devices summary").click();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByText("暂无设备或待安装的包。").waitFor();
  await assert.rejects(cli("run", "simulate"));
  assert.equal((await runs()).length, 2);
  console.log("Install, sync, comparison, replay and revocation OK", replay.length);
} finally {
  await browser.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
