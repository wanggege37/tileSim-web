import { readFile, readdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { runtimeFiles, windowsArchive } from "./prepare-toolkit-runtime.mjs";

export const toolkitPath = "downloads/tilesim-toolkit.zip";
const windowsPath = "downloads/tilesim-toolkit-win-x64.zip";
const root = fileURLToPath(new URL("../", import.meta.url));
const requireFromRoot = createRequire(new URL("../package.json", import.meta.url));

async function addDirectory(files, directory, prefix, include = (name) => name !== "node_modules") {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!include(entry.name)) continue;
    const source = path.join(directory, entry.name);
    const target = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await addDirectory(files, source, target, include);
    else if (entry.isFile()) files[target] = await readFile(source);
  }
}

async function packageManifest(name, requireFrom) {
  let directory = path.dirname(await realpath(requireFrom.resolve(name)));
  while (directory !== path.dirname(directory)) {
    const manifestPath = path.join(directory, "package.json");
    try {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      if (manifest.name === name) return { directory, manifestPath, manifest };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    directory = path.dirname(directory);
  }
  throw new Error(`Cannot locate the package manifest for ${name}`);
}

export async function createToolkitZip(windowsZip) {
  const files = Object.create(null);
  const runtimePackages = new Map();
  async function addDependency(name, requireFrom) {
    const { directory, manifestPath, manifest } = await packageManifest(name, requireFrom);
    const existing = runtimePackages.get(name);
    if (existing && existing !== directory) throw new Error(`Conflicting toolkit dependency versions for ${name}`);
    if (existing) return;
    runtimePackages.set(name, directory);
    await addDirectory(files, directory, `tilesim-cli/node_modules/${name}`);
    const requireFromPackage = createRequire(manifestPath);
    for (const dependency of Object.keys(manifest.dependencies || {})) {
      await addDependency(dependency, requireFromPackage);
    }
  }

  await addDirectory(files, path.join(root, "tools/tilesim-toolkit"), "");
  // cmd.exe can misread UTF-8 batch files with LF after a code page change.
  files["install.cmd"] = Buffer.from(files["install.cmd"].toString("utf8").replace(/\r?\n/g, "\r\n"));
  await addDirectory(files, path.join(root, "skills/tilesim-cli"), "tilesim-cli");
  for (const name of [
    "tilesim.mjs",
    "local-history.mjs",
    "site.mjs",
    "device.mjs",
    "run-summary.mjs",
    "json-pointer.mjs",
    "commands.generated.json",
  ]) {
    files[`tilesim-cli/tools/tilesim-cli/${name}`] = await readFile(path.join(root, "tools/tilesim-cli", name));
  }
  await addDirectory(
    files,
    path.join(root, "bridge/contracts/schemas"),
    "tilesim-cli/bridge/contracts/schemas",
    (name) => name.endsWith(".schema.json"),
  );
  for (const name of ["ajv", "lossless-json"]) await addDependency(name, requireFromRoot);
  if (windowsZip) Object.assign(files, runtimeFiles(await readFile(windowsZip)));
  return zipSync(files, { level: 3 });
}

export function tilesimToolkit() {
  const archive = windowsArchive();
  const packages = [[toolkitPath, undefined]];
  if (archive) packages.push([windowsPath, archive]);
  return {
    name: "tilesim-toolkit-download",
    transformIndexHtml() {
      return archive ? [{ tag: "meta", attrs: { name: "tilesim-toolkit", content: "win-x64" }, injectTo: "head" }] : [];
    },
    configureServer(server) {
      for (const [fileName, runtime] of packages) {
        server.middlewares.use("/" + fileName, async (_request, response, next) => {
          try {
            const zip = await createToolkitZip(runtime);
            response.setHeader("Content-Type", "application/zip");
            response.setHeader("Content-Disposition", 'attachment; filename="' + path.basename(fileName) + '"');
            response.end(zip);
          } catch (error) {
            next(error);
          }
        });
      }
    },
    async generateBundle() {
      for (const [fileName, runtime] of packages)
        this.emitFile({ type: "asset", fileName, source: await createToolkitZip(runtime) });
    },
  };
}
