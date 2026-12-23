import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { parse, stringify } from "lossless-json";

const validId = /^run-direct-[a-zA-Z0-9_-]{1,128}$/;

// Keep the evidence outside the installation so upgrades preserve it. Each
// completed write publishes metadata and evidence together by directory rename.
export function localHistory(origin) {
  const root = join(homedir(), ".tilesim", "history", createHash("sha256").update(origin).digest("hex"));
  function directory(id) {
    if (!validId.test(id)) throw new Error("请使用本站的本机仿真 ID。");
    return join(root, id);
  }
  function metadata(id) {
    const file = join(directory(id), "run.json");
    if (!existsSync(file)) throw new Error("本机没有这条仿真记录。");
    const entry = parse(readFileSync(file, "utf8"));
    if (entry.site !== origin || entry.run.run_id !== id) throw new Error("Local history identity mismatch");
    return entry.run;
  }
  return {
    list() {
      if (!existsSync(root)) return [];
      return readdirSync(root, { withFileTypes: true })
        .filter(item => item.isDirectory() && validId.test(item.name))
        .map(item => metadata(item.name))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    load(id) {
      const run = metadata(id);
      const data = gunzipSync(readFileSync(join(directory(id), "evidence.gz")), { maxOutputLength: 32 * 1024 * 1024 });
      const result = parse(data.toString("utf8"));
      if (result.run.run_id !== run.run_id || typeof result.ephemeral !== "boolean") throw new Error("Local run mismatch");
      return result;
    },
    save(result) {
      const target = directory(result.run.run_id);
      const stage = join(root, "." + randomUUID());
      mkdirSync(root, { recursive: true, mode: 0o700 });
      mkdirSync(stage, { mode: 0o700 });
      try {
        writeFileSync(join(stage, "run.json"), stringify({ site: origin, run: result.run }), { mode: 0o600 });
        writeFileSync(join(stage, "evidence.gz"), gzipSync(stringify(result)), { mode: 0o600 });
        renameSync(stage, target);
      } catch (error) {
        rmSync(stage, { recursive: true, force: true });
        throw error;
      }
      return target;
    },
  };
}
