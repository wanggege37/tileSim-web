import Ajv2020 from "ajv/dist/2020";
import { expect, it } from "vitest";
import openapi from "../../bridge/contracts/openapi.json";
import { bridgePaths } from "../../src/contracts/generated/bridge-client";

const ajv = new Ajv2020({ validateFormats: false, strict: false });
const schemas = openapi.components.schemas;
const grant = {
  grant_id: "71bbd997-fe0a-440e-ac61-dab03c684198",
  scope: "read",
  expires_at: "2026-12-13T12:10:00Z",
};

it("accepts only explicit personal CLI approval scopes and a fixed length challenge", () => {
  const valid = ajv.compile(schemas.CliApprovalRequest);
  const challenge = "ab".repeat(32);
  for (const scope of ["read", "manage"]) expect(valid({ challenge, scope })).toBe(true);
  expect(valid({ challenge, scope: "admin" })).toBe(false);
  expect(valid({ challenge: "xyz", scope: "read" })).toBe(false);
  expect(valid({ challenge, scope: "manage", user_id: "another" })).toBe(false);
  expect(bridgePaths.downloadPersonalToolkit()).toBe("/downloads/tilesim-toolkit.zip");
  expect(openapi.paths["/downloads/tilesim-toolkit.zip"].get.security).toEqual([
    { BrowserSession: [] },
    { HttpTrialSession: [] },
  ]);
  expect(bridgePaths.approveCli()).toBe("/auth/cli/approve");
  expect(bridgePaths.revokeAllCli()).toBe("/auth/cli/revoke");
});

it("keeps browser approval, terminal identity and revocation responses distinct", () => {
  const approval = ajv.compile(schemas.CliApprovalResponse);
  const session = ajv.compile(schemas.CliSessionResponse);
  const revoked = ajv.compile(schemas.CliRevocationResponse);
  const identity = {
    ...grant,
    username: "student",
    user_id: "60055d4a-b298-4f5e-aced-2cc03433c3d3",
    workspace_id: "32ebe441-30bf-4e75-af1c-a16742ffb08a",
  };
  expect(approval(grant)).toBe(true);
  expect(approval(identity)).toBe(false);
  expect(session(grant)).toBe(false);
  expect(session(identity)).toBe(true);
  expect(session({ ...identity, can_review_runs: true })).toBe(false);
  expect(revoked({ revoked: 0 })).toBe(true);
  expect(revoked({ revoked: -1 })).toBe(false);
});
