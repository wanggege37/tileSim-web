import Ajv2020 from "ajv/dist/2020";
import { expect, it } from "vitest";
import account from "../../bridge/contracts/schemas/personal-account.schema.json";
import credentials from "../../bridge/contracts/schemas/personal-auth-request.schema.json";
import page from "../../bridge/contracts/schemas/admin-run-page.schema.json";
import { bridgePaths } from "../../src/contracts/generated/bridge-client";

const ajv = new Ajv2020({ validateFormats: false, strict: false });

it("allows the server alone to state whether the account can review runs", () => {
  const validateCredentials = ajv.compile(credentials);
  const request = { username: "student", password: "test-only-value" };
  expect(validateCredentials(request)).toBe(true);
  expect(validateCredentials({ ...request, can_review_runs: true })).toBe(false);
  const validateAccount = ajv.compile(account);
  const identity = {
    user_id: "60055d4a-b298-4f5e-aced-2cc03433c3d3",
    workspace_id: "32ebe441-30bf-4e75-af1c-a16742ffb08a",
    username: "student",
  };
  expect(validateAccount(identity)).toBe(false);
  expect(validateAccount({ ...identity, can_review_runs: false })).toBe(true);
});

it("accepts a bounded summary page and rejects extra run data", () => {
  const validate = ajv.compile(page);
  const row = {
    owner: "student",
    run_id: "run-001",
    run_name: null,
    scenario_id: "s1_des_example",
    status: "running",
    created_at: "2026-12-13T12:00:00Z",
    finished_at: null,
  };
  expect(validate({ runs: [row], next_before: null })).toBe(true);
  expect(validate({ runs: Array(21).fill(row), next_before: null })).toBe(false);
  expect(validate({ runs: [{ ...row, overrides: {} }], next_before: null })).toBe(false);
});

it("keeps the admin cursor and non-ASCII username in distinct query parameters", () => {
  expect(bridgePaths.reviewAllRuns()).toBe("/admin/runs");
  const url = new URL(bridgePaths.reviewAllRuns("run-001", "仿真用户"), "https://test.tilesim");
  expect([...url.searchParams]).toEqual([
    ["before", "run-001"],
    ["owner", "仿真用户"],
  ]);
});
