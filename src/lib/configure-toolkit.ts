import { strToU8, unzipSync, zipSync } from "fflate";

export type Registration = { ticket: string; device_id: string };

export function configureToolkit(
  bytes: Uint8Array,
  edition: "desktop" | "personal",
  origin: string,
  windows = false,
  registration?: Registration,
) {
  const files = unzipSync(bytes);
  if (!files["install.mjs"] || !files["tilesim-cli/SKILL.md"] || !files["agents.json"] || !files["README.md"]) {
    throw new Error("Incomplete toolkit");
  }
  if (windows && (!files["tilesim-cli/runtime/node.exe"]?.length || !files["tilesim-cli/runtime/LICENSE"]?.length))
    throw new Error("Missing Windows runtime");
  delete files["install-target.json"];
  files["tilesim-cli/tilesim-site.json"] = strToU8(JSON.stringify({ edition, origin, registration }));
  return zipSync(files, { level: 3 });
}
