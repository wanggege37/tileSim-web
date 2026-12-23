import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  installations,
  isTileSim,
  moveFolder,
  replaceCopies,
  stat,
  uninstall,
} from "./tilesim-cli/scripts/uninstall.mjs";
import { loadSite } from "./tilesim-cli/tools/tilesim-cli/site.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));
const source = path.join(here, "tilesim-cli");
const portable = process.platform === "win32" && !!(await stat(path.join(source, "runtime/node.exe")));
const targets = JSON.parse(await readFile(path.join(here, "agents.json"), "utf8"));
const aliases = {
  "claude-code": "claude",
  gemini: "gemini-cli",
  copilot: "github-copilot",
  cline: "universal",
  "kimi-code-cli": "universal",
  pi: "universal",
  zed: "universal",
  "antigravity-cli": "antigravity",
};
const special = { codex: process.env.CODEX_HOME, claude: process.env.CLAUDE_CONFIG_DIR };
function destination(id) {
  const target = targets.find((t) => t.id === id);
  if (!target) throw new Error("请用 --list 查看支持的 Agent，或指定 --skills-dir。");
  const folder =
    Object.hasOwn(special, id) && special[id]
      ? path.join(special[id], "skills")
      : process.env.XDG_CONFIG_HOME && target.dir.startsWith(".config/")
        ? path.join(process.env.XDG_CONFIG_HOME, target.dir.slice(8))
        : path.join(homedir(), target.dir);
  return path.resolve(folder, "tilesim-cli");
}
async function fingerprint(root) {
  const hash = createHash("sha256");
  async function visit(dir) {
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name);
      const info = await lstat(file);
      if (info.isDirectory()) await visit(file);
      else if (info.isFile()) {
        hash.update(JSON.stringify([path.relative(root, file), info.size]));
        hash.update(await readFile(file));
      } else throw new Error("目录中有链接或特殊文件，请先核对 " + file);
    }
  }
  await visit(root);
  return hash.digest("hex");
}
function check(dir, args) {
  const engine = portable ? path.join(dir, "runtime/node.exe") : process.execPath;
  return execFileSync(engine, [path.join(dir, "tools/tilesim-cli/tilesim.mjs"), ...args], {
    encoding: "utf8",
    timeout: 15000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
async function install(target, options) {
  const overlaps = (base, child) => {
    const rel = path.relative(base, child);
    return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
  };
  if (overlaps(source, target) || overlaps(target, source)) throw new Error("请将安装目录与解压目录分开。");
  const parent = path.dirname(target);
  const copies = await installations(target);
  if (copies.some((folder) => overlaps(folder, source))) throw new Error("请将安装目录与解压目录分开。");
  if (options.uninstall) return uninstall(target, copies);
  const existing = copies.find((folder) => path.relative(folder, target) === "");
  const site = loadSite();
  let previous;
  for (const folder of copies) {
    const profile = loadSite(pathToFileURL(folder + path.sep));
    if (!profile) continue;
    const desired = site || previous?.profile;
    if (
      desired &&
      (profile.origin !== desired.origin || profile.edition !== desired.edition) &&
      (!site || !options["change-site"])
    )
      throw new Error("已有站点 " + profile.origin + "。请核对目标站点，确认后用专用包加 --change-site 切换。");
    previous = { profile, folder };
  }
  await mkdir(parent, { recursive: true });
  const scratch = await mkdtemp(path.join(parent, ".tilesim-"));
  const staged = path.join(scratch, "new");
  try {
    await cp(source, staged, { recursive: true });
    if (previous && !site)
      await cp(path.join(previous.folder, "tilesim-site.json"), path.join(staged, "tilesim-site.json"));
    await writeFile(path.join(staged, "tilesim-install.json"), JSON.stringify({ directory: target }), { flag: "wx" });
    if (!(await isTileSim(staged)) || !check(staged, ["--help"]).includes("site check"))
      throw new Error("工具包缺少必要内容，请重新下载。");
    if (site?.registration) {
      const { enroll } = await import("./tilesim-cli/tools/tilesim-cli/device.mjs");
      await enroll(site, options.agent || "custom", staged);
    } else if (site && previous?.profile.device_id && previous.profile.origin === site.origin) {
      await cp(path.join(previous.folder, "tilesim-site.json"), path.join(staged, "tilesim-site.json"));
    }
    const same = existing && (await fingerprint(existing)) === (await fingerprint(staged));
    if (same) {
      await replaceCopies(
        parent,
        copies.filter((folder) => folder !== existing),
      );
      console.log("已安装相同版本，保留现有文件。");
    } else {
      await replaceCopies(parent, copies, async () => {
        if (await stat(target)) throw new Error("安装位置已变化，请重试。");
        await moveFolder(staged, target);
        try {
          check(target, ["--help"]);
        } catch (error) {
          await moveFolder(target, staged);
          throw error;
        }
      });
      console.log("安装完成 " + target);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
  const active = site || previous?.profile;
  if (active) {
    console.log("站点 " + active.origin);
    if (active.httpTrial) console.log("内网试用使用明文 HTTP，请勿处理敏感数据。");
    try {
      console.log(JSON.parse(check(target, ["site", "check"])).summary);
    } catch (e) {
      try {
        console.log(JSON.parse(e.stdout).summary);
      } catch {
        console.log("站点状态未确认，请稍后检查。");
      }
    }
  } else console.log("通用包未选择站点。首次提问时请使用站点指南中的连接说明。");
}
try {
  const { values } = parseArgs({
    options: {
      agent: { type: "string" },
      "skills-dir": { type: "string" },
      list: { type: "boolean" },
      uninstall: { type: "boolean" },
      "change-site": { type: "boolean" },
    },
  });
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 20 || (major === 20 && minor < 3)) throw new Error("请先安装 Node.js 20.3 或更新版本。");
  if (values["skills-dir"] !== undefined && (!values["skills-dir"].trim() || values.agent !== undefined))
    throw new Error("Specify a nonempty --skills-dir on its own, or use --agent.");
  const file = path.join(here, "install-target.json");
  let id = values.agent;
  if (!id && !values["skills-dir"] && (await stat(file))) {
    id = JSON.parse(await readFile(file, "utf8")).agent;
    if (!targets.some((t) => t.id === id)) throw new Error("安装目标无效，请重新选择 Agent。");
  }
  if (values.list || (!id && !values["skills-dir"] && process.stdin.isTTY)) {
    targets.forEach(({ id, label }, i) => console.log(i + 1, label, "--agent", id));
    if (values.list) process.exit(0);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      id = targets[Number(await prompt.question("选择安装目标编号，回车取消 > ")) - 1]?.id;
    } finally {
      prompt.close();
    }
    if (!id) throw new Error("未选择目标，已取消。");
  }
  if (id && Object.hasOwn(aliases, id)) id = aliases[id];
  if (!id && !values["skills-dir"]) throw new Error("通用包需要指定 --agent。运行 node install.mjs --list 查看目标。");
  if (values.uninstall && (id === "both" || values["change-site"]))
    throw new Error("请一次只卸载一个目标，不要切换站点。");
  const paths = values["skills-dir"]
    ? [path.resolve(values["skills-dir"], "tilesim-cli")]
    : (id === "both" ? ["codex", "claude"] : [id]).map(destination);
  if (!values.uninstall && paths.length > 1 && loadSite()?.registration)
    throw new Error("每份个人安装包只能绑定一个 Agent，请分别下载。");
  for (const target of new Set(paths)) await install(target, { ...values, agent: id });
  if (!values.uninstall) console.log("请在 Agent 新建对话，发送「检查 TileSim 可用性」。");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
