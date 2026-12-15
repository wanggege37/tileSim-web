import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  await execute(process.execPath, [installer], {
    cwd: root,
    env: { ...process.env, CODEX_HOME: codex, CLAUDE_CONFIG_DIR: claude },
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
    assert.match(stdout, /auth login/);
    await access(path.join(skill, "tools", "tilesim-cli", "login.mjs"));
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
