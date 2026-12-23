import { expect, it } from "vitest";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { configureToolkit } from "../../src/lib/configure-toolkit";
import agents from "../../tools/tilesim-toolkit/agents.json";

it("preserves the executable payload and binds only the site, leaving the target to the receiving agent", () => {
  const source = {
    "README.md": strToU8("setup"),
    "install.mjs": strToU8("install"),
    "tilesim-cli/SKILL.md": strToU8("skill"),
    "agents.json": strToU8(JSON.stringify(agents)),
  };
  const raw = zipSync({ ...source, "install-target.json": strToU8('{"agent":"cursor"}') });
  const files = unzipSync(configureToolkit(raw, "personal", "https://tilesim.example"));
  expect(files["install-target.json"]).toBeUndefined();
  expect(JSON.parse(strFromU8(files["tilesim-cli/tilesim-site.json"]))).toEqual({
    origin: "https://tilesim.example",
    edition: "personal",
  });
  const registration = { ticket: "b".repeat(64), device_id: "aa79f514-a188-4dec-b8a2-26aea00c4704" };
  const bound = unzipSync(configureToolkit(raw, "personal", "https://tilesim.example", false, registration));
  expect(JSON.parse(strFromU8(bound["tilesim-cli/tilesim-site.json"]))).toEqual({
    origin: "https://tilesim.example",
    edition: "personal",
    registration,
  });
  for (const [key, bytes] of Object.entries(source)) expect(files[key]).toEqual(bytes);
  expect(() => configureToolkit(raw, "personal", "https://tilesim.example", true)).toThrow(/Windows runtime/);
});
