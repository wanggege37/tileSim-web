import { readFile, readdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

export const toolkitPath = "downloads/tilesim-toolkit.zip";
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

export async function createToolkitZip() {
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
  await addDirectory(files, path.join(root, "skills/tilesim-cli"), "tilesim-cli");
  for (const name of ["tilesim.mjs", "login.mjs", "run-summary.mjs", "json-pointer.mjs", "commands.generated.json"]) {
    files[`tilesim-cli/tools/tilesim-cli/${name}`] = await readFile(path.join(root, "tools/tilesim-cli", name));
  }
  await addDirectory(
    files,
    path.join(root, "bridge/contracts/schemas"),
    "tilesim-cli/bridge/contracts/schemas",
    (name) => name.endsWith(".schema.json"),
  );
  for (const name of ["ajv", "lossless-json"]) await addDependency(name, requireFromRoot);
  return zipSync(files);
}

export function tilesimToolkit() {
  return {
    name: "tilesim-toolkit-download",
    configureServer(server) {
      server.middlewares.use(`/${toolkitPath}`, async (_request, response, next) => {
        try {
          const zip = await createToolkitZip();
          response.setHeader("Content-Type", "application/zip");
          response.setHeader("Content-Disposition", 'attachment; filename="tilesim-toolkit.zip"');
          response.end(zip);
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: toolkitPath, source: await createToolkitZip() });
    },
  };
}
