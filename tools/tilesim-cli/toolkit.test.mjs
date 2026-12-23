import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readdir, mkdir, symlink, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { unzipSync } from "fflate";
import { createToolkitZip } from "../../scripts/tilesim-toolkit.mjs";

const execute = promisify(execFile);

test("the ZIP installs both skills with a standalone CLI and reporting templates", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tilesim-toolkit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const extract = path.join(root, "extracted toolkit");
  const files = unzipSync(await createToolkitZip());
  assert.doesNotMatch(Buffer.from(files["install.cmd"]).toString(), /(?<!\r)\n/);
  assert(!files["tilesim-cli/runtime/node.exe"]);
  for (const [name, bytes] of Object.entries(files)) {
    const destination = path.join(extract, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  const codex = path.join(root, "codex");
  const claude = path.join(root, "claude");
  const installer = path.join(extract, "install.mjs");
  const custom = path.join(root, "other agent skills");
  await assert.rejects(
    execute(process.execPath, [installer, "--agent", "codex", "--skills-dir", custom]),
    /Specify a nonempty --skills-dir/,
  );
  await assert.rejects(access(custom), { code: "ENOENT" });
  await execute(process.execPath, [installer, "--skills-dir", custom], { cwd: root });
  const env = { ...process.env, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude };
  await assert.rejects(execute(process.execPath, [installer], { cwd: root, env }), /指定 --agent/);
  for (const path of [codex, claude]) await assert.rejects(access(path), { code: "ENOENT" });
  await execute(process.execPath, [installer, "--agent", "both"], {
    cwd: root,
    env,
  });
  for (const target of [path.join(codex, "skills"), path.join(claude, "skills"), custom]) {
    const skill = path.join(target, "tilesim-cli");
    const { stdout } = await execute(
      process.execPath,
      [path.join(skill, "tools", "tilesim-cli", "tilesim.mjs"), "--help"],
      {
        cwd: root,
      },
    );
    assert.match(stdout, /run create/);
    assert.match(stdout, /run summary/);
    assert.match(stdout, /run compare/);
    assert.doesNotMatch(stdout, /auth login/);
    assert.match(stdout, /run simulate/);
    await access(path.join(skill, "tools", "tilesim-cli", "local-history.mjs"));
    assert.match(await readFile(path.join(skill, "SKILL.md"), "utf8"), /references\/reporting\.md/);
    assert.match(await readFile(path.join(skill, "SKILL.md"), "utf8"), /references\/recovery\.md/);
    assert.match(await readFile(path.join(skill, "references", "recovery.md"), "utf8"), /Idempotency key/);
    assert.match(await readFile(path.join(skill, "references", "reporting.md"), "utf8"), /## Adaptive exploration/);
    assert.match(
      await readFile(path.join(skill, "references", "request-examples.md"), "utf8"),
      /## Exploration contract/,
    );
  }
});

test("site-specific ZIP installs all advertised targets independently and keeps upgrades recoverable", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tilesim agents-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, USERPROFILE: root };
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "TILESIM_BASE_URL"]) delete env[key];
  const invoke = (args) => execute(process.execPath, args, { env, cwd: root, timeout: 30000 });
  assert.equal((await invoke(["-p", "require('node:os').homedir()"])).stdout.trim(), root);
  const extract = path.join(root, "解压 目录");
  const files = unzipSync(await createToolkitZip());
  const json = (name) => JSON.parse(Buffer.from(files[name]).toString());
  const targets = json("agents.json");
  assert(!files["install-target.json"]);
  assert.match(Buffer.from(files["README.md"]).toString(), /install.mjs --agent/);
  const catalog = json("tilesim-cli/tools/tilesim-cli/commands.generated.json");
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    res.writeHead(200, {
      "X-TileSim-API-Version": catalog.apiVersion,
      "X-TileSim-Schema-Set-Revision": catalog.schemaRevision,
    });
    res.end(JSON.stringify({ product: "tilesim", protocol: 1, execution_ready: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  for (const [name, bytes] of Object.entries(files)) {
    const destination = path.join(extract, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  const siteFile = path.join(extract, "tilesim-cli", "tilesim-site.json");
  const profile = { origin: "http://127.0.0.1:" + server.address().port, edition: "personal" };
  await writeFile(siteFile, JSON.stringify(profile));
  const install = path.join(extract, "install.mjs");
  for (const { id, dir } of targets) {
    const folder = path.join(root, dir, "tilesim-cli");
    assert(path.relative(root, folder).startsWith(".") && !path.relative(root, folder).startsWith(".."));
    await assert.rejects(access(folder), { code: "ENOENT" });
    const args = [install, "--agent", id];
    const result = await invoke(args);
    assert.match(result.stdout, /仿真服务已就绪/);
    assert.deepEqual(JSON.parse(await readFile(path.join(folder, "tilesim-site.json"), "utf8")), profile);
    await access(path.join(folder, "SKILL.md"));
    if (id === "workbuddy") {
      assert.match((await invoke(args)).stdout, /已安装相同版本/);
      const checked = await invoke([
        path.join(folder, "tools/tilesim-cli/tilesim.mjs"),
        "--base-url",
        profile.origin,
        "site",
        "check",
      ]);
      assert.equal(JSON.parse(checked.stdout).edition, "personal");
      await writeFile(path.join(folder, "custom.txt"), "keep");
      await invoke(args);
      const backups = path.join(root, ".workbuddy", ".tilesim-backups");
      const [backup] = await readdir(backups);
      assert.equal(await readFile(path.join(backups, backup, "tilesim-cli", "custom.txt"), "utf8"), "keep");
      await writeFile(siteFile, JSON.stringify({ ...profile, origin: "https://other.example" }));
      await assert.rejects(invoke(args), /--change-site/);
      await writeFile(siteFile, JSON.stringify(profile));
    }
    assert.match((await invoke([...args, "--uninstall"])).stdout, /卸载完成/);
    await assert.rejects(access(folder), { code: "ENOENT" });
  }
  assert.equal(calls.length, targets.length + 3);
  assert(calls.every((url) => url === "/api/public/availability"));
});

test("upgrading removes duplicated legacy copies only in the selected directory and rolls back on failure", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tilesim upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, "kit");
  const parent = path.join(root, "agent", "skills");
  const active = path.join(parent, "tilesim-cli");
  const duplicate = path.join(parent, "tilesim-cli (1)");
  const other = path.join(root, "other", "skills", "tilesim-cli");
  const unrelated = path.join(parent, "tilesim-examples");
  const installer = path.join(project, "install.mjs");
  const run = (...args) => execute(process.execPath, [installer, "--skills-dir", parent, ...args], { cwd: root });
  const files = unzipSync(await createToolkitZip());
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(project, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  const legacy = "---\r\nname: tilesim-cli\r\ndescription: legacy\r\n---\r\n# TileSim CLI\r\n";
  for (const folder of [active, duplicate, other, unrelated]) {
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "SKILL.md"),
      folder === unrelated ? legacy.replace("tilesim-cli", "other") : legacy,
    );
    await writeFile(path.join(folder, "legacy.txt"), folder);
  }
  const source = path.join(project, "tilesim-cli");
  const input = path.join(source, "SKILL.md");
  await writeFile(input, legacy.replace("tilesim-cli", "mismatch"));
  await assert.rejects(run(), /缺少必要内容/);
  for (const dir of [active, duplicate]) await access(path.join(dir, "legacy.txt"));
  await writeFile(input, files["tilesim-cli/SKILL.md"]);
  const cli = path.join(source, "tools/tilesim-cli/tilesim.mjs");
  // Inject a final-location startup failure after both previous copies have been moved.
  await writeFile(cli, "if (import.meta.url.includes('.tilesim-')) console.log('site check'); else process.exit(2);");
  await assert.rejects(run());
  for (const dir of [active, duplicate]) await access(path.join(dir, "legacy.txt"));
  await writeFile(cli, files["tilesim-cli/tools/tilesim-cli/tilesim.mjs"]);
  assert.match((await run()).stdout, /已卸载 2 份/);
  await assert.rejects(access(duplicate), { code: "ENOENT" });
  await assert.rejects(access(path.join(active, "legacy.txt")), { code: "ENOENT" });
  const backups = path.join(root, "agent", ".tilesim-backups");
  const [saved] = await readdir(backups);
  for (const dir of [active, duplicate])
    assert.equal(await readFile(path.join(backups, saved, path.basename(dir), "legacy.txt"), "utf8"), dir);
  await mkdir(duplicate);
  await writeFile(path.join(duplicate, "SKILL.md"), legacy);
  assert.match((await run()).stdout, /已安装相同版本/);
  await assert.rejects(access(duplicate), { code: "ENOENT" });
  await assert.rejects(
    execute(process.execPath, [path.join(source, "scripts/uninstall.mjs"), "--uninstall"]),
    /已安装/,
  );
  await rm(project, { recursive: true, force: true });
  const self = path.join(active, "scripts/uninstall.mjs");
  await assert.rejects(execute(process.execPath, [self], { cwd: root }), /已安装/);
  assert.match((await execute(process.execPath, [self, "--uninstall"], { cwd: root })).stdout, /卸载完成/);
  await assert.rejects(access(active), { code: "ENOENT" });
  for (const dir of [other, unrelated]) await access(path.join(dir, "legacy.txt"));
});

test("uninstall leaves foreign folders and linked skills alone, and is repeatable", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "tilesim guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const kit = path.join(root, "kit");
  for (const [name, bytes] of Object.entries(unzipSync(await createToolkitZip()))) {
    if (
      ![
        "install.mjs",
        "agents.json",
        "tilesim-cli/scripts/uninstall.mjs",
        "tilesim-cli/tools/tilesim-cli/site.mjs",
        "tilesim-cli/tools/tilesim-cli/local-history.mjs",
      ].includes(name)
    )
      continue;
    const file = path.join(kit, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  const parent = path.join(root, "a", "skills");
  const target = path.join(parent, "tilesim-cli");
  const outside = path.join(root, "outside");
  const call = (...flags) =>
    execute(process.execPath, [path.join(kit, "install.mjs"), "--skills-dir", parent, ...flags], { cwd: root });
  assert.match((await call("--uninstall")).stdout, /无需卸载/);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "SKILL.md"), "---\nname: other\n---\n# TileSim CLI\n");
  await assert.rejects(call("--uninstall"), /无法确认/);
  await assert.rejects(call(), /无法确认/);
  await access(path.join(target, "SKILL.md"));
  await mkdir(outside);
  await writeFile(path.join(outside, "SKILL.md"), "---\nname: tilesim-cli\n---\n# TileSim CLI\n");
  await rm(target, { recursive: true, force: true });
  await symlink(outside, target, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(call("--uninstall"), /无法确认/);
  await access(path.join(outside, "SKILL.md"));
});
