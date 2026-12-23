import { expect, it } from "vitest";
import openapi from "../../bridge/contracts/openapi.json";
import { bridgePaths } from "../../src/contracts/generated/bridge-client";

it("publishes download and synthetic simulation without CLI account endpoints", () => {
  expect(bridgePaths.downloadPersonalToolkit()).toBe("/downloads/tilesim-toolkit.zip");
  expect(bridgePaths.downloadPersonalToolkit("win-x64")).toBe("/downloads/tilesim-toolkit.zip?platform=win-x64");
  expect(openapi.paths["/downloads/tilesim-toolkit.zip"].get.security).toEqual([]);
  expect(openapi.paths["/public/simulate"].post.security).toEqual([]);
  expect(Object.keys(openapi.paths).filter((path) => path.startsWith("/auth/cli/"))).toEqual([]);
  expect(openapi.components.securitySchemes).not.toHaveProperty("CliBearer");
});
