import Ajv2020 from "ajv/dist/2020";
import { expect, it } from "vitest";
import reset from "../../bridge/contracts/schemas/personal-reset-request.schema.json";
import login from "../../bridge/contracts/schemas/personal-auth-request.schema.json";
import { bridgePaths } from "../../src/contracts/generated/bridge-client";

it("keeps one-time password recovery separate from sign-in and role changes", () => {
  const ajv = new Ajv2020({ strict: false });
  const valid = ajv.compile(reset);
  const credentials = { username: "student", password: "test-only-value" };
  const request = { ...credentials, reset_proof: "ab".repeat(32) };
  expect(bridgePaths.resetPersonalPassword()).toBe("/auth/reset-password");
  expect(valid(request)).toBe(true);
  expect(valid({ ...request, remember_me: true })).toBe(true);
  expect(valid({ ...request, remember_me: "true" })).toBe(false);
  const validLogin = ajv.compile(login);
  expect(validLogin({ ...credentials, remember_me: false })).toBe(true);
  expect(validLogin({ ...credentials, remember_me: 1 })).toBe(false);
  expect(valid(credentials)).toBe(false);
  expect(valid({ ...request, password: "short" })).toBe(false);
  expect(valid({ ...request, reset_proof: "reset-" + request.reset_proof })).toBe(false);
  expect(valid({ ...request, can_review_runs: true })).toBe(false);
  expect(validLogin(request)).toBe(false);
});
