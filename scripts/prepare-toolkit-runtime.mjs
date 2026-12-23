import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { unzipSync } from "fflate";

const version = "v24.19.0";
const name = "node-" + version + "-win-x64";
const base = "https://nodejs.org/dist/" + version + "/";
const cache = new URL("../runtime/toolkit/", import.meta.url);
const archive = new URL(name + ".zip", cache);
// Pinned from https://nodejs.org/dist/v24.19.0/SHASUMS256.txt
const archiveHash = "57f71ab3652e797d84acddc79c81cc9ff1c6ddb2a1974cdb83f00fee9bff4c73";
const exeHash = "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237";
const hash = (value) => createHash("sha256").update(value).digest("hex");

export function windowsArchive() {
  return process.env.TILESIM_WINDOWS_NODE_ZIP || (existsSync(archive) ? fileURLToPath(archive) : undefined);
}

export function runtimeFiles(bytes) {
  if (hash(bytes) !== archiveHash)
    throw new Error("Unexpected Node.js archive SHA-256. Verify " + base + "SHASUMS256.txt");
  const exe = name + "/node.exe";
  const license = name + "/LICENSE";
  const files = unzipSync(bytes, { filter: (entry) => [exe, license].includes(entry.name) });
  if (!files[license]?.length || hash(files[exe]) !== exeHash) throw new Error("Invalid Node.js distribution");
  return {
    "tilesim-cli/runtime/node.exe": files[exe],
    "tilesim-cli/runtime/LICENSE": files[license],
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const local = process.argv[2] || windowsArchive();
  const bytes = local
    ? await readFile(local)
    : await (async () => {
        const response = await fetch(base + name + ".zip", { redirect: "error", signal: AbortSignal.timeout(120000) });
        if (!response.ok) throw new Error("Could not obtain the official Node.js archive: " + response.status);
        return new Uint8Array(await response.arrayBuffer());
      })();
  runtimeFiles(bytes);
  await mkdir(cache, { recursive: true });
  if (!existsSync(archive)) await writeFile(archive, bytes, { flag: "wx" });
  else if (hash(await readFile(archive)) !== archiveHash)
    throw new Error("Invalid cached archive " + fileURLToPath(archive));
  console.log("Verified " + fileURLToPath(archive));
}
