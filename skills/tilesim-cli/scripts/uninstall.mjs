import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rmdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function stat(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// The Windows executable can briefly remain locked after its startup check exits.
export async function moveFolder(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (process.platform !== "win32" || attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error.code))
        throw error;
      await delay(100 * (attempt + 1));
      if (await stat(to)) throw error;
    }
  }
}

export async function isTileSim(folder) {
  const file = path.join(folder, "SKILL.md");
  if (!(await stat(file))?.isFile()) return false;
  const text = (await readFile(file, "utf8")).replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1];
  if (!header || !/^name:[ \t]*(?:tilesim-cli|"tilesim-cli"|'tilesim-cli')[ \t]*$/m.test(header)) return false;
  return (
    /^# TileSim CLI[ \t]*$/m.test(text) || !!(await stat(path.join(folder, "tools/tilesim-cli/tilesim.mjs")))?.isFile()
  );
}

// Look only at direct children of the selected skill directory. Never follow a linked installation.
export async function installations(target) {
  const parent = path.dirname(target);
  const root = await stat(parent);
  if (!root) return [];
  if (!root.isDirectory()) throw new Error("请使用实际的 Skill 目录，不能使用链接。");
  const found = [];
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    const folder = path.join(parent, entry.name);
    const canonical = path.relative(target, folder) === "";
    if (entry.isDirectory() && (await isTileSim(folder))) found.push(folder);
    else if (canonical) throw new Error("目标目录无法确认为 TileSim Skill，已保留原文件 " + folder);
  }
  return found;
}

// Removed copies stay outside skill discovery. On failure put every moved copy back.
export async function replaceCopies(parent, copies, activate) {
  const moved = [];
  let backup;
  try {
    if (copies.length) {
      const base = path.join(path.dirname(parent), ".tilesim-backups");
      if (path.dirname(parent) === parent || !path.relative(parent, base)) throw new Error("请选择独立的 Skill 目录。");
      await mkdir(base, { recursive: true });
      if (!(await lstat(base)).isDirectory()) throw new Error("备份目录不能是链接。");
      backup = await mkdtemp(path.join(base, "tilesim-cli-"));
      for (const folder of copies) {
        if (path.dirname(folder) !== parent || !(await lstat(folder)).isDirectory() || !(await isTileSim(folder)))
          throw new Error("安装目录已变化，请重新核对 " + folder);
        const saved = path.join(backup, path.basename(folder));
        await moveFolder(folder, saved);
        moved.push({ folder, saved });
      }
    }
    await activate?.();
  } catch (error) {
    const unresolved = [];
    for (const { folder, saved } of moved.reverse()) {
      try {
        if (await stat(folder)) {
          unresolved.push(saved);
          continue;
        }
        await moveFolder(saved, folder);
      } catch {
        unresolved.push(saved);
      }
    }
    if (unresolved.length) throw new Error("未能自动恢复，请保留并核对备份 " + unresolved.join(", "), { cause: error });
    if (backup) await rmdir(backup).catch(() => {});
    throw error;
  }
  if (backup) console.log("已卸载 " + copies.length + " 份 TileSim Skill，原版本备份 " + backup);
}

export async function uninstall(target, selected) {
  const copies = selected ?? (await installations(target));
  if (!copies.length) return console.log("未找到已安装的 TileSim Skill，无需卸载。");
  await replaceCopies(path.dirname(target), copies);
  console.log("卸载完成。请新建对话或刷新 Skill 列表。站点上的实验数据保持不变。");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const target = fileURLToPath(new URL("../", import.meta.url));
    const marker = path.join(target, "tilesim-install.json");
    if (
      process.argv.length !== 3 ||
      process.argv[2] !== "--uninstall" ||
      path.basename(target) !== "tilesim-cli" ||
      !(await stat(marker))?.isFile() ||
      JSON.parse(await readFile(marker, "utf8")).directory !== path.resolve(target)
    )
      throw new Error("请从已安装的 TileSim Skill 运行卸载，或使用新包中的 install.mjs --uninstall。");
    await uninstall(path.resolve(target));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
