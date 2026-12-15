import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "@playwright/test";
import { unzipSync } from "fflate";

// This creates disposable accounts and a real run. Only use the isolated test instance.
import { siteOrigin } from "../tools/tilesim-cli/login.mjs";
const base = siteOrigin(process.argv[2], true);
assert.equal(new URL(base).port, "35175", "Only use the isolated HTTP QA port");
const expected = await readFile(path.join(process.argv[3], "downloads/tilesim-toolkit.zip"));
const dir = await mkdtemp(path.join(tmpdir(), "tilesim-agent-qa-"));
const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
let child;
const errors = [];
async function readLine(lines) {
  const { done, value } = await lines.next();
  if (done) throw new Error("Unexpected CLI exit");
  assert(!value.includes("tscli_"));
  return value;
}
async function waitForLine(lines, phrase) {
  for (let i = 0; i < 8; i++) {
    const line = await readLine(lines);
    if (line.includes(phrase)) return line;
  }
  throw new Error("Missing CLI response");
}
async function createPage() {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/skill");
  await page.getByRole("button", { name: "立即注册", exact: true }).click();
  await page.locator("#account-name").fill("qa-" + randomUUID());
  await page.locator("#account-password").fill(randomUUID());
  await page.getByRole("button", { name: "注册并登录" }).click();
  await page.locator(".skill-guide__intro a[download]").waitFor();
  assert.equal(await page.locator(".skill-guide__quickstart li").count(), 3);
  assert.equal(await page.locator(".skill-guide__topic").count(), 10);
  assert.equal(await page.locator("#cli-code").count(), 0);
  await page.getByRole("button", { name: /先看看连不连得上/ }).click();
  assert((await page.locator("[role=dialog] blockquote").innerText()).includes(base));
  await page.keyboard.press("Escape");
  await page.locator("[role=dialog]").waitFor({ state: "hidden" });
  return page;
}
async function pair(page, manage = false, manual = false) {
  child = spawn(
    process.execPath,
    [
      "tilesim-cli/tools/tilesim-cli/tilesim.mjs",
      "--base-url",
      base,
      "--http-trial",
      ...(manual ? [] : ["--agent"]),
      "auth",
      "login",
    ],
    { cwd: dir, timeout: 90000, stdio: "pipe" },
  );
  const closed = once(child, "close");
  const stderr = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  const stdout = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.match(await readLine(stderr), /unencrypted/);
  if (manual) {
    if (!(await page.locator("#cli-code").isVisible()))
      await page.getByRole("button", { name: /CLI 配对与授权/ }).click();
    await waitForLine(stderr, "Open ");
    const line = await waitForLine(stderr, "Pairing code: ");
    await page.locator("#cli-code").fill(line.slice(14));
  } else {
    const link = (await waitForLine(stderr, "Agent approval link")).split(" ").at(-1);
    assert(link.startsWith(base + "/skill#agent="));
    await page.goto(link);
    await page.getByText("确认 Agent 访问", { exact: true }).waitFor();
    assert.equal(await page.locator("#cli-code").isEditable(), false);
  }
  assert.equal(await page.locator(".manage input").isChecked(), false);
  if (manage) await page.locator(".manage input").check();
  await page.locator(".cli-access [type=submit]").click();
  await page.getByText(/已授权(管理|只读)/).waitFor();
  const identity = await waitForLine(stderr, "Signed in as");
  assert(identity.includes(manage ? "(manage)" : "(read)"));
  if (manual) child.stdin.write("confirm\n");
  else await waitForLine(stderr, "Agent CLI ready");
  function send(cmd) {
    child.stdin.write(cmd + "\n");
  }
  async function command(cmd) {
    send(cmd);
    return JSON.parse(await readLine(stdout));
  }
  async function denied(cmd, status) {
    send(cmd);
    const line = await waitForLine(stderr, "http_status");
    assert.equal(JSON.parse(line).http_status, status);
  }
  async function close(revoked = false) {
    if (!revoked) send("exit");
    assert.deepEqual(await closed, [0, null]);
  }
  const doctor = await command("site doctor");
  assert(doctor.api_compatible && doctor.schema_current && doctor.health.execution_ready);
  return { command, denied, close };
}
try {
  const page = await createPage();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".skill-guide__intro a[download]").click(),
  ]);
  const zip = await readFile(await download.path());
  assert.equal(createHash("sha256").update(zip).digest("hex"), createHash("sha256").update(expected).digest("hex"));
  for (const [name, data] of Object.entries(unzipSync(zip))) {
    const file = path.resolve(dir, name);
    assert(file.startsWith(dir + path.sep));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  console.log("Edge login and authenticated ZIP digest OK");
  await writeFile(path.join(dir, "request.json"), JSON.stringify({ scenario_id: "s1_des_example" }));
  const create = "run create --input request.json --idempotency-key qa-" + randomUUID();
  let cli = await pair(page);
  assert.deepEqual((await cli.command("run list")).runs, []);
  await cli.denied(create, 403);
  await cli.close();
  console.log("Agent read-only scope and denial OK");
  cli = await pair(page, true);
  const run = (await cli.command(create)).run_id;
  assert(run);
  assert.equal((await cli.command("run wait --run-id " + run + " --timeout 45")).status, "completed");
  const recent = await cli.command("run list --status completed --limit 1");
  assert.deepEqual(
    recent.runs.map((item) => item.run_id),
    [run],
  );
  const summary = await cli.command("run summary --run-id " + run);
  assert.equal(summary.run_id, run);
  assert.equal(summary.report.complete_events, 3);
  assert.equal(summary.report.fabric_record_count, 1164);
  assert.equal(summary.evidence["runtime-summary"].state, "verified");
  await cli.command("report list --run-id " + run);
  await cli.command("replay read --run-id " + run + " --output replay.json");
  console.log("Agent simulation, report and replay OK", (await readFile(path.join(dir, "replay.json"))).length);
  await page.getByRole("button", { name: "撤销全部 CLI 授权" }).click();
  await page.getByText(/已撤销本账号/).waitFor();
  await cli.denied("run list", 401);
  await cli.close(true);
  const other = await createPage();
  cli = await pair(other);
  assert.deepEqual((await cli.command("run list")).runs, []);
  await cli.denied("report list --run-id " + run, 404);
  await cli.close();
  console.log("Revocation and second account isolation OK");
  cli = await pair(page, false, true);
  assert.equal((await cli.command("run list")).runs.length, 1);
  await cli.close();
  assert.deepEqual(errors, []);
  console.log("Manual CLI OK");
} finally {
  if (child && child.exitCode === null) child.kill();
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}
