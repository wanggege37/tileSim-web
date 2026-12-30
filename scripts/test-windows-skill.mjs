// Run only with test_multiuser's empty, disposable local installation.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

const base = process.argv[2];
assert.equal(process.platform, "win32");
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
assert(Number(new URL(base).port) >= 1024 && !["5173", "5175"].includes(new URL(base).port));
const root = await mkdtemp(path.join(tmpdir(), "tilesim-skill-"));
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(base + "/skill");
  await page.getByRole("button", { name: "立即注册", exact: true }).click();
  await page.locator("#account-name").fill("qa-" + randomUUID());
  await page.locator("#account-password").fill(randomUUID());
  await page.getByRole("button", { name: "注册并登录", exact: true }).click();
  await page.locator(".skill-guide__intro button").waitFor();
  assert.equal(await page.locator(".skill-guide__intro select, .skill-guide__setup").count(), 0);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(".skill-guide__intro button").click(),
  ]);
  assert.equal(download.suggestedFilename(), "tilesim-skill.zip");
  const kit = unzipSync(await readFile(await download.path()));
  assert(!kit["install-target.json"]);
  assert.match(strFromU8(kit["README.md"]), /install.mjs --agent/);
  const host = JSON.parse(strFromU8(kit["agents.json"])).find((item) => item.label === "Cursor");
  const { registration, ...profile } = JSON.parse(strFromU8(kit["tilesim-cli/tilesim-site.json"]));
  assert.deepEqual(profile, { edition: "personal", origin: base });
  assert(/^[0-9a-f]{64}$/.test(registration.ticket));
  assert.match(registration.device_id, /^[0-9a-f-]{36}$/);
  assert.equal(
    createHash("sha256").update(kit["tilesim-cli/runtime/node.exe"]).digest("hex"),
    "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237",
  );
  const extracted = path.join(root, "安装 文件");
  for (const [name, bytes] of Object.entries(kit)) {
    const file = path.resolve(extracted, name);
    assert(file.startsWith(extracted + path.sep));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  const env = {
    SystemRoot: process.env.SystemRoot,
    PATH: path.join(process.env.SystemRoot, "System32"),
    USERPROFILE: root,
    HOME: root,
    TEMP: root,
    TMP: root,
  };
  const run = promisify(execFile);
  const engine = path.join(extracted, "tilesim-cli/runtime/node.exe");
  const home = await run(engine, ["-p", "require('node:os').homedir()"], { env });
  assert.equal(home.stdout.trim(), root);
  const install = () =>
    run(process.env.ComSpec, ["/d", "/c", "install.cmd", "--agent", host.id], { cwd: extracted, env, timeout: 25000 });
  const skill = path.join(root, ".cursor/skills/tilesim-cli");
  await mkdir(skill, { recursive: true });
  await writeFile(path.join(skill, "SKILL.md"), "---\nname: tilesim-cli\n---\n# TileSim CLI\n");
  await writeFile(path.join(skill, "obsolete.txt"), "legacy");
  const first = install();

  const result = await first;
  assert.match(result.stdout, /仿真服务已就绪/);
  assert.match(result.stdout, /已卸载 1 份/);
  await assert.rejects(access(path.join(skill, "obsolete.txt")), { code: "ENOENT" });
  const installed = path.join(skill, "tilesim-site.json");
  const bound = { ...profile, device_id: registration.device_id };
  assert.deepEqual(JSON.parse(await readFile(installed, "utf8")), bound);
  // A downloaded account ticket is single use. Replaying the installer must
  // leave the working device configuration intact.
  await assert.rejects(install(), (error) => error.code === 1 && /安装包已使用/.test(error.stderr));
  assert.deepEqual(JSON.parse(await readFile(installed, "utf8")), bound);
  const devices = await page.evaluate(async () => (await (await fetch("/api/skill/devices")).json()).devices);
  assert.equal(devices.length, 1);
  assert.equal(devices[0].device_id, bound.device_id);
  assert.equal(devices[0].agent, host.id);
  await rm(extracted, { recursive: true, force: true });
  const node = path.join(skill, "runtime/node.exe");
  const cli = path.join(skill, "tools/tilesim-cli/tilesim.mjs");
  const checked = await run(node, [cli, "site", "check"], { cwd: root, env });
  assert.equal(JSON.parse(checked.stdout).state, "ready");
  const list = await run(node, [cli, "run", "list"], { cwd: root, env });
  assert.equal(list.stderr, "");
  assert.deepEqual(JSON.parse(list.stdout).runs, []);
  await page.goto(base + "/overview");
  await page.getByRole("button", { name: "退出", exact: true }).click();
  await page.locator("#account-name").waitFor();
  assert.equal((await page.context().cookies()).length, 0);
  const removed = await run(node, [path.join(skill, "scripts/uninstall.mjs"), "--uninstall"], { env, cwd: root });
  assert.match(removed.stdout, /卸载完成/);
  await assert.rejects(access(skill), { code: "ENOENT" });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
