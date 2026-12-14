import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { compile, compileFromFile } from "json-schema-to-typescript";
import Ajv2020 from "ajv/dist/2020.js";
import standaloneCode from "ajv/dist/standalone/index.js";
import { format, resolveConfig } from "prettier";

const root = process.cwd();
const openapiPath = resolve(root, "bridge/contracts/openapi.json");
const schemaPath = resolve(root, "bridge/contracts/schemas/bridge-api.schema.json");
const createRunSchemaPath = resolve(root, "bridge/contracts/schemas/create-run-request.schema.json");
const experimentDescriptorSchemaPath = resolve(root, "bridge/contracts/schemas/experiment-descriptor.schema.json");
const designSpaceCandidatesSchemaPath = resolve(root, "bridge/contracts/schemas/design-space-candidates.schema.json");
const designSpaceCandidatesV2SchemaPath = resolve(
  root,
  "bridge/contracts/schemas/design-space-candidates-v2.schema.json",
);
const schemaDirectory = dirname(schemaPath);
const typesOutputPath = resolve(root, "src/contracts/generated/bridge-contracts.ts");
const clientOutputPath = resolve(root, "src/contracts/generated/bridge-client.ts");
const createRunSchemaOutputPath = resolve(root, "src/contracts/generated/create-run-schema.ts");
const experimentValidatorsOutputPath = resolve(root, "src/contracts/generated/experiment-validators.js");
const agentOrchestrationCapabilityValidatorsOutputPath = resolve(
  root,
  "src/contracts/generated/agent-orchestration-capability-validators.js",
);
const evidenceAgentValidatorsOutputPath = resolve(root, "src/contracts/generated/evidence-agent-validators.js");
const agentOrchestrationPhase2ValidatorsOutputPath = resolve(
  root,
  "src/contracts/generated/agent-orchestration-phase2-validators.js",
);
const agentFlowValidatorsOutputPath = resolve(root, "src/contracts/generated/agent-flow-validators.js");
const agentIntentValidatorsOutputPath = resolve(root, "src/contracts/generated/agent-intent-validators.js");
const openapi = JSON.parse(await readFile(openapiPath, "utf8"));
const createRunSchema = JSON.parse(await readFile(createRunSchemaPath, "utf8"));
const experimentDescriptorSchema = JSON.parse(await readFile(experimentDescriptorSchemaPath, "utf8"));
const designSpaceCandidatesSchema = JSON.parse(await readFile(designSpaceCandidatesSchemaPath, "utf8"));
const designSpaceCandidatesV2Schema = JSON.parse(await readFile(designSpaceCandidatesV2SchemaPath, "utf8"));
const prettierConfig = (await resolveConfig(clientOutputPath)) ?? {};

/**
 * Ajv's standalone ESM output uses extensionless imports for its runtime
 * helpers (for example `ajv/dist/runtime/ucs2length`). Vite resolves those
 * package imports, but Node's native ESM loader does not. Normalize only Ajv
 * runtime helpers to their real `.js` files; leave other generated module
 * specifiers untouched.
 */
function standaloneEsmSource(ajv, validatorIds) {
  return standaloneCode(ajv, validatorIds).replace(
    /const (\w+) = require\(("ajv\/dist\/runtime\/[^"]+)(")\)\.default;/g,
    (_match, identifier, moduleSpecifier, quote) =>
      `import * as ${identifier}Module from ${moduleSpecifier}.js${quote};\n` +
      `const ${identifier} = ${identifier}Module.default?.default ?? ${identifier}Module.default ?? ${identifier}Module;`,
  );
}

function canonicalBridgeRevision() {
  for (const executable of ["python", "python3"]) {
    try {
      const value = execFileSync(
        executable,
        [
          "-c",
          "from pathlib import Path; from contracts.schema_set import compute_schema_set_revision; import sys; print(compute_schema_set_revision(Path(sys.argv[1])))",
          "contracts",
        ],
        {
          cwd: resolve(root, "bridge"),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      if (/^sha256:[0-9a-f]{64}$/u.test(value)) return value;
    } catch {
      // Try the platform's alternate Python executable below.
    }
  }
  throw new Error("Unable to compute canonical Bridge schema-set revision. Python is required.");
}
const bridgeSchemaSetRevision = canonicalBridgeRevision();
const compileOptions = {
  bannerComment: "",
  cwd: schemaDirectory,
  additionalProperties: true,
  style: { singleQuote: false, semi: true, tabWidth: 2, trailingComma: "all" },
};

const coreTypes = await compileFromFile(schemaPath, compileOptions);
const requestAttributionTypes = await compileFromFile(
  resolve(schemaDirectory, "request-attribution.schema.json"),
  compileOptions,
);
const agentIntentSchemaDirectory = resolve(schemaDirectory, "agent-intent");
const inlineTypeNames = [
  "CliApprovalRequest",
  "CliApprovalResponse",
  "CliSessionResponse",
  "CliRevocationResponse",
  "LogoutPersonalAccountResponse",
  "HealthResponse",
  "CatalogResponse",
  "CapabilitiesResponse",
  "TemplateResponse",
  "RenameRunRequest",
  "RenameRunResponse",
  "DeleteRunResponse",
  "CancelRunResponse",
  "Week7EvidenceMapResponse",
  "Week7CalibrationResponse",
  "Week7OrchestrationResponse",
  "AssistantModelChatRequest",
  "AssistantResultAnalysisRequest",
  "AssistantModelDescriptorResponse",
  "AssistantModelPlanRequest",
  "AssistantModelPlanResponse",
  "AssistantModelCatalogueResponse",
  "AssistantModelSelectionRequest",
  "AssistantModelSelectionResponse",
  "EvidenceAgentDescriptorResponse",
  "AgentOrchestrationCapabilitySnapshotResponse",
  "OptimizationSessionCreateRequest",
  "OptimizationApprovalRequest",
  "OptimizationActionRequest",
  "OptimizationSessionResponse",
  "OptimizationSessionListResponse",
  "OptimizationSessionEventsResponse",
  "OptimizationApprovalResponse",
  "OptimizationAuthorizationGetResponse",
  "OptimizationAuthorizationRequest",
  "OptimizationAuthorizationResponse",
  "BatchActionRequest",
  "BatchApprovalRequest",
  "BatchCreateRequest",
  "BatchEventsResponse",
  "BatchListResponse",
  "BatchResponse",
  "AgentFlowRevokeRequest",
  "AgentFlowRevokeResponse",
];
const inlineTypes = [
  await compileFromFile(resolve(schemaDirectory, "admin-run-page.schema.json"), {
    ...compileOptions,
    ignoreMinAndMaxItems: true,
  }),
  await compileFromFile(resolve(schemaDirectory, "personal-auth-request.schema.json"), compileOptions),
  await compileFromFile(resolve(schemaDirectory, "personal-reset-request.schema.json"), compileOptions),
  await compileFromFile(resolve(schemaDirectory, "personal-account.schema.json"), compileOptions),
];
function schemaForStandaloneCompile(value) {
  if (Array.isArray(value)) return value.map(schemaForStandaloneCompile);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === "$ref" && typeof child === "string"
        ? child
            .replace(/^\.\/schemas\//, "")
            .replace(/^\.\/agent_orchestration_capability\//, "../agent_orchestration_capability/")
        : schemaForStandaloneCompile(child),
    ]),
  );
}
for (const name of inlineTypeNames) {
  inlineTypes.push(
    await compile(
      { ...schemaForStandaloneCompile(openapi.components.schemas[name]), title: name },
      name,
      compileOptions,
    ),
  );
}
const typesBanner =
  "// Generated from bridge/contracts OpenAPI and JSON Schema. Do not edit by hand.\n\n" +
  `export const BRIDGE_SCHEMA_SET_REVISION = ${JSON.stringify(bridgeSchemaSetRevision)};\n\n`;
const createRunResponse = "export type CreateRunResponse = ApiRun & { idempotent_replay: boolean };\n";
const nextTypes = await format(
  `${typesBanner}${coreTypes}\n${requestAttributionTypes}\n${inlineTypes.join("\n")}\n${createRunResponse}`,
  {
    ...prettierConfig,
    filepath: typesOutputPath,
  },
);

function identifier(value) {
  const joined = value.replace(/[-_]+(.)/g, (_, character) => character.toUpperCase());
  return joined.charAt(0).toLowerCase() + joined.slice(1);
}

function resolveParameter(parameter) {
  if (!parameter.$ref) return parameter;
  const name = parameter.$ref.split("/").at(-1);
  return openapi.components.parameters[name];
}

const operations = [];
for (const [path, pathItem] of Object.entries(openapi.paths)) {
  if (pathItem["x-backend-only"] === true) continue;
  for (const method of ["get", "post", "delete"]) {
    const operation = pathItem[method];
    if (!operation) continue;
    const parameters = [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])].map(resolveParameter);
    operations.push({ path, method, operation, parameters });
  }
}

function pathExpression(path, parameters) {
  const pathParameters = parameters.filter((parameter) => parameter.in === "path");
  const query = parameters.filter((parameter) => parameter.in === "query");
  if (!pathParameters.length && !query.length) return JSON.stringify(path);
  let expression = `\`${path}`;
  for (const parameter of pathParameters) {
    expression = expression.replace(`{${parameter.name}}`, `\${encodeURIComponent(${identifier(parameter.name)})}`);
  }
  if (query.length) {
    const entries = query.map((parameter) => {
      const name = identifier(parameter.name);
      return `if (${name} !== undefined) query.set(${JSON.stringify(parameter.name)}, ${name});`;
    });
    return `{ const query = new URLSearchParams(); ${entries.join(" ")}
      return ${expression}\` + (query.size ? "?" + query.toString() : ""); }`;
  }
  return `${expression}\``;
}

function pathArguments(parameters) {
  return parameters
    .filter((p) => p.in === "path" || p.in === "query")
    .map((p) => `${identifier(p.name)}${p.in === "query" && !p.required ? "?" : ""}: string`);
}

const pathMembers = operations.map(({ path, operation, parameters }) => {
  const args = pathArguments(parameters).join(", ");
  return `  ${operation.operationId}: (${args}) => ${pathExpression(path, parameters)},`;
});

const clientMethods = operations
  .filter(({ operation }) => operation["x-client-response-type"])
  .map(({ method, operation, parameters }) => {
    const pathParameters = parameters.filter((parameter) => parameter.in === "path" || parameter.in === "query");
    const headerParameters = parameters
      .filter((parameter) => parameter.in === "header")
      .sort((left, right) => Number(right.required) - Number(left.required));
    const args = pathArguments(parameters);
    const requestType = operation["x-client-request-type"];
    if (requestType) args.push(`body: ${requestType}`);
    for (const parameter of headerParameters) {
      const optional = parameter.required ? "" : "?";
      args.push(`${identifier(parameter.name)}${optional}: string`);
    }
    const pathArgs = pathParameters.map((parameter) => identifier(parameter.name)).join(", ");
    const initParts = method === "get" ? [] : [`method: ${JSON.stringify(method.toUpperCase())}`];
    if (requestType || headerParameters.length) {
      const headers = requestType ? ['"Content-Type": "application/json"'] : [];
      for (const parameter of headerParameters) {
        const value = identifier(parameter.name);
        headers.push(
          parameter.required
            ? `${JSON.stringify(parameter.name)}: ${value}`
            : `...(${value} ? { ${JSON.stringify(parameter.name)}: ${value} } : {})`,
        );
      }
      initParts.push(`headers: { ${headers.join(", ")} }`);
    }
    if (requestType) {
      initParts.push("body: JSON.stringify(body)");
    }
    return `
  ${operation.operationId}(${args.join(", ")}): Promise<${operation["x-client-response-type"]}> {
    return this.transport.request<${operation["x-client-response-type"]}>(bridgePaths.${operation.operationId}(${pathArgs}), { ${initParts.join(", ")} });
  }`;
  });

const importedTypes = [
  ...new Set(
    operations
      .flatMap(({ operation }) => [operation["x-client-request-type"], operation["x-client-response-type"]])
      .filter(Boolean)
      .filter((name) => name !== "unknown"),
  ),
].sort();
const clientSource = `// Generated from bridge/contracts/openapi.json. Do not edit by hand.

import type { ${importedTypes.join(", ")} } from "./bridge-contracts";

export interface BridgeApiTransport {
  request<T>(path: string, options?: RequestInit): Promise<T>;
}

export const bridgePaths = {
${pathMembers.join("\n")}
} as const;

export class GeneratedBridgeClient {
  constructor(private readonly transport: BridgeApiTransport) {}
${clientMethods.join("\n")}
}
`;
const nextClient = await format(clientSource, { ...prettierConfig, filepath: clientOutputPath });
const createRunSchemaSource = `// Generated from the F8 Bridge JSON Schemas. Do not edit by hand.

export const createRunRequestSchema = ${JSON.stringify(createRunSchema, null, 2)} as const;
export const experimentDescriptorSchema = ${JSON.stringify(experimentDescriptorSchema, null, 2)} as const;
export const designSpaceCandidatesSchema = ${JSON.stringify(designSpaceCandidatesSchema, null, 2)} as const;
export const designSpaceCandidatesV2Schema = ${JSON.stringify(designSpaceCandidatesV2Schema, null, 2)} as const;
`;
const nextCreateRunSchema = await format(createRunSchemaSource, {
  ...prettierConfig,
  filepath: createRunSchemaOutputPath,
});

const f8SchemaNames = [
  "create-run-request.schema.json",
  "execution-input.schema.json",
  "run-overrides.schema.json",
  "custom-run-inputs.schema.json",
  "runtime-trace-input.schema.json",
  "topology-request-input.schema.json",
  "design-space-candidates.schema.json",
  "design-space-candidates-v2.schema.json",
  "experiment-descriptor.schema.json",
];
const f8Schemas = await Promise.all(
  f8SchemaNames.map(async (name) => JSON.parse(await readFile(resolve(schemaDirectory, name), "utf8"))),
);
const ajv = new Ajv2020({ allErrors: true, strict: false, code: { source: true, esm: true } });
for (const schema of f8Schemas) ajv.addSchema(schema);
const validatorIds = {
  createRunRequest: createRunSchema.$id,
  executionInput: "https://tilesim.local/contracts/execution-input.schema.json",
  experimentDescriptor: experimentDescriptorSchema.$id,
  designSpaceCandidates: designSpaceCandidatesSchema.$id,
  designSpaceCandidatesV2: designSpaceCandidatesV2Schema.$id,
};
for (const schemaId of Object.values(validatorIds)) {
  if (!ajv.getSchema(schemaId)) throw new Error(`Unable to compile F8 schema: ${schemaId}`);
}
const experimentValidatorBanner = "// Generated Ajv standalone F8 validators. Do not edit by hand.\n";
const experimentValidatorSource = standaloneEsmSource(ajv, validatorIds);
const nextExperimentValidators = await format(`${experimentValidatorBanner}${experimentValidatorSource}`, {
  ...prettierConfig,
  filepath: experimentValidatorsOutputPath,
});

const f9SchemaNames = [
  "f6b-common.schema.json",
  "evidence-agent-citation.schema.json",
  "evidence-agent-descriptor.schema.json",
  "evidence-agent-request.schema.json",
  "evidence-agent-response.schema.json",
  "error.schema.json",
];
const f9Schemas = await Promise.all(
  f9SchemaNames.map(async (name) => JSON.parse(await readFile(resolve(schemaDirectory, name), "utf8"))),
);
const evidenceAgentAjv = new Ajv2020({ allErrors: true, strict: false, code: { source: true, esm: true } });
for (const schema of f9Schemas) evidenceAgentAjv.addSchema(schema);
const evidenceAgentValidatorIds = {
  evidenceAgentDescriptor: f9Schemas[2].$id,
  evidenceAgentResponse: f9Schemas[4].$id,
  evidenceAgentCitation: f9Schemas[1].$id,
  evidenceAgentError: f9Schemas[5].$id,
};
for (const schemaId of Object.values(evidenceAgentValidatorIds)) {
  if (!evidenceAgentAjv.getSchema(schemaId)) throw new Error(`Unable to compile F9 schema: ${schemaId}`);
}
const evidenceAgentValidatorBanner = "// Generated Ajv standalone F9 validators. Do not edit by hand.\n";
const evidenceAgentValidatorSource = standaloneEsmSource(evidenceAgentAjv, evidenceAgentValidatorIds);
const nextEvidenceAgentValidators = await format(`${evidenceAgentValidatorBanner}${evidenceAgentValidatorSource}`, {
  ...prettierConfig,
  filepath: evidenceAgentValidatorsOutputPath,
});

const agentOrchestrationCapabilitySchemaNames = [
  "common.schema.json",
  "parameter-descriptor.schema.json",
  "model-profile.schema.json",
  "engine-profile.schema.json",
  "device-profile.schema.json",
  "topology-profile.schema.json",
  "workload-profile.schema.json",
  "capability-catalog.schema.json",
  "capability-snapshot.schema.json",
];
const agentOrchestrationCapabilitySchemaDirectory = resolve(
  root,
  "bridge/contracts/agent_orchestration_capability/schemas",
);
const agentOrchestrationCapabilitySchemas = await Promise.all(
  agentOrchestrationCapabilitySchemaNames.map(async (name) =>
    JSON.parse(await readFile(resolve(agentOrchestrationCapabilitySchemaDirectory, name), "utf8")),
  ),
);
const agentOrchestrationCapabilityAjv = new Ajv2020({
  allErrors: true,
  strict: false,
  code: { source: true, esm: true },
});
for (const schema of agentOrchestrationCapabilitySchemas) {
  agentOrchestrationCapabilityAjv.addSchema(schema);
}
const agentOrchestrationCapabilityValidatorIds = {
  agentOrchestrationCapabilityCatalog: agentOrchestrationCapabilitySchemas[7].$id,
  agentOrchestrationCapabilitySnapshot: agentOrchestrationCapabilitySchemas[8].$id,
};
const agentOrchestrationCapabilityValidatorBanner =
  "// Generated Ajv standalone Agent orchestration capability validators. Do not edit by hand.\n" +
  "/* eslint-disable @typescript-eslint/no-unused-vars */\n";
const agentOrchestrationCapabilityValidatorSource = standaloneEsmSource(
  agentOrchestrationCapabilityAjv,
  agentOrchestrationCapabilityValidatorIds,
);
const nextAgentOrchestrationCapabilityValidators = await format(
  `${agentOrchestrationCapabilityValidatorBanner}${agentOrchestrationCapabilityValidatorSource}`,
  {
    ...prettierConfig,
    filepath: agentOrchestrationCapabilityValidatorsOutputPath,
  },
);

const phase2SchemaDirectory = resolve(root, "bridge/contracts/agent_orchestration_phase2/schemas");
const phase2SchemaNames = [
  "common.schema.json",
  "model-profile.schema.json",
  "engine-profile.schema.json",
  "device-profile.schema.json",
  "topology-profile.schema.json",
  "workload-profile.schema.json",
  "profile-binding.schema.json",
  "run-intake.schema.json",
  "validation-report.schema.json",
  "calculator-receipt.schema.json",
  "idempotency-retention-policy.schema.json",
];
const phase2Schemas = await Promise.all(
  phase2SchemaNames.map(async (name) => JSON.parse(await readFile(resolve(phase2SchemaDirectory, name), "utf8"))),
);
const phase2Ajv = new Ajv2020({ allErrors: true, strict: false, code: { source: true, esm: true } });
for (const schema of phase2Schemas) phase2Ajv.addSchema(schema);
const phase2ValidatorIds = {
  modelProfileV2: "https://tilesim.local/contracts/agent-orchestration-phase2/model-profile.schema.json",
  engineProfileV2: "https://tilesim.local/contracts/agent-orchestration-phase2/engine-profile.schema.json",
  deviceProfileV2: "https://tilesim.local/contracts/agent-orchestration-phase2/device-profile.schema.json",
  topologyProfileV2: "https://tilesim.local/contracts/agent-orchestration-phase2/topology-profile.schema.json",
  workloadProfileV2: "https://tilesim.local/contracts/agent-orchestration-phase2/workload-profile.schema.json",
  profileBindingV1: "https://tilesim.local/contracts/agent-orchestration-phase2/profile-binding.schema.json",
  runIntakeV2: "https://tilesim.local/contracts/agent-orchestration-phase2/run-intake.schema.json",
  validationReportV1: "https://tilesim.local/contracts/agent-orchestration-phase2/validation-report.schema.json",
  calculatorReceiptV1: "https://tilesim.local/contracts/agent-orchestration-phase2/calculator-receipt.schema.json",
  idempotencyRetentionPolicyV1:
    "https://tilesim.local/contracts/agent-orchestration-phase2/idempotency-retention-policy.schema.json",
};
const nextPhase2Validators = await format(
  "// Generated Ajv standalone Phase 2B validators. Do not edit by hand.\n/* eslint-disable */\n" +
    standaloneEsmSource(phase2Ajv, phase2ValidatorIds),
  { ...prettierConfig, filepath: agentOrchestrationPhase2ValidatorsOutputPath },
);

const agentFlowSchemaDirectory = resolve(root, "bridge/contracts/schemas/agent-flow");
const agentFlowSchemaNames = [
  "artifact-binding.schema.json",
  "identity-binding.schema.json",
  "navigation-observation.schema.json",
  "start-request.schema.json",
  "resume-request.schema.json",
  "state.schema.json",
  "event.schema.json",
  "start-response.schema.json",
  "status-response.schema.json",
  "events-response.schema.json",
  "resume-response.schema.json",
  "revoke-request.schema.json",
  "revoke-response.schema.json",
];
const agentFlowSchemas = await Promise.all(
  agentFlowSchemaNames.map(async (name) => JSON.parse(await readFile(resolve(agentFlowSchemaDirectory, name), "utf8"))),
);
const agentFlowAjv = new Ajv2020({ allErrors: true, strict: false, code: { source: true, esm: true } });
for (const [index, schema] of agentFlowSchemas.entries()) {
  agentFlowAjv.addSchema(schema);
  agentFlowAjv.addSchema(schema, agentFlowSchemaNames[index]);
}
const agentFlowValidatorIds = {
  agentFlowStartRequest: "tilesim.agent_flow.start_request.v1",
  agentFlowResumeRequest: "tilesim.agent_flow.resume_request.v1",
  agentFlowState: "tilesim.agent_flow.state.v1",
  agentFlowEvent: "tilesim.agent_flow.event.v1",
  agentFlowStartResponse: "tilesim.agent_flow.start_response.v1",
  agentFlowStatusResponse: "tilesim.agent_flow.status_response.v1",
  agentFlowEventsResponse: "tilesim.agent_flow.events_response.v1",
  agentFlowResumeResponse: "tilesim.agent_flow.resume_response.v1",
  agentFlowRevokeRequest: "tilesim.agent_flow.revoke_request.v1",
  agentFlowRevokeResponse: "tilesim.agent_flow.revoke_response.v1",
};
const nextAgentFlowValidators = await format(
  "// Generated standalone Agent Flow validators. Do not edit by hand.\n/* eslint-disable */\n" +
    standaloneEsmSource(agentFlowAjv, agentFlowValidatorIds),
  { ...prettierConfig, filepath: agentFlowValidatorsOutputPath },
);

const agentIntentSchemas = await Promise.all(
  ["page-entry.schema.json", "request.schema.json", "response.schema.json"].map(async (name) =>
    JSON.parse(await readFile(resolve(agentIntentSchemaDirectory, name), "utf8")),
  ),
);
const agentIntentAjv = new Ajv2020({ allErrors: true, strict: false, code: { source: true, esm: true } });
for (const schema of agentIntentSchemas) agentIntentAjv.addSchema(schema);
const agentIntentValidatorIds = {
  agentIntentPageEntry: "tilesim.agent_intent.page_entry.v1",
  agentIntentRequest: "tilesim.agent_intent.request.v1",
  agentIntentResponse: "tilesim.agent_intent.response.v1",
};
const nextAgentIntentValidators = await format(
  "// Generated standalone Agent intent validators. Do not edit by hand.\n/* eslint-disable */\n" +
    standaloneEsmSource(agentIntentAjv, agentIntentValidatorIds),
  { ...prettierConfig, filepath: agentIntentValidatorsOutputPath },
);

function hasGeneratedDrift(current, generated) {
  return current.replaceAll("\r\n", "\n") !== generated.replaceAll("\r\n", "\n");
}

if (process.argv.includes("--check")) {
  let currentTypes = "";
  let currentClient = "";
  let currentCreateRunSchema = "";
  let currentExperimentValidators = "";
  let currentEvidenceAgentValidators = "";
  let currentAgentOrchestrationCapabilityValidators = "";
  let currentPhase2Validators = "";
  let currentAgentFlowValidators = "";
  let currentAgentIntentValidators = "";
  try {
    currentTypes = await readFile(typesOutputPath, "utf8");
    currentClient = await readFile(clientOutputPath, "utf8");
    currentCreateRunSchema = await readFile(createRunSchemaOutputPath, "utf8");
    currentExperimentValidators = await readFile(experimentValidatorsOutputPath, "utf8");
    currentEvidenceAgentValidators = await readFile(evidenceAgentValidatorsOutputPath, "utf8");
    currentAgentOrchestrationCapabilityValidators = await readFile(
      agentOrchestrationCapabilityValidatorsOutputPath,
      "utf8",
    );
    currentPhase2Validators = await readFile(agentOrchestrationPhase2ValidatorsOutputPath, "utf8");
    currentAgentFlowValidators = await readFile(agentFlowValidatorsOutputPath, "utf8");
    currentAgentIntentValidators = await readFile(agentIntentValidatorsOutputPath, "utf8");
  } catch {
    // Missing output is reported as drift below.
  }
  if (
    hasGeneratedDrift(currentTypes, nextTypes) ||
    hasGeneratedDrift(currentClient, nextClient) ||
    hasGeneratedDrift(currentCreateRunSchema, nextCreateRunSchema) ||
    hasGeneratedDrift(currentExperimentValidators, nextExperimentValidators) ||
    hasGeneratedDrift(currentEvidenceAgentValidators, nextEvidenceAgentValidators) ||
    hasGeneratedDrift(currentAgentOrchestrationCapabilityValidators, nextAgentOrchestrationCapabilityValidators) ||
    hasGeneratedDrift(currentPhase2Validators, nextPhase2Validators) ||
    hasGeneratedDrift(currentAgentFlowValidators, nextAgentFlowValidators) ||
    hasGeneratedDrift(currentAgentIntentValidators, nextAgentIntentValidators)
  ) {
    process.stderr.write("Generated Bridge client is stale. Run pnpm contracts:generate.\n");
    process.exitCode = 1;
  }
} else {
  await mkdir(dirname(typesOutputPath), { recursive: true });
  await writeFile(typesOutputPath, nextTypes, "utf8");
  await writeFile(clientOutputPath, nextClient, "utf8");
  await writeFile(createRunSchemaOutputPath, nextCreateRunSchema, "utf8");
  await writeFile(experimentValidatorsOutputPath, nextExperimentValidators, "utf8");
  await writeFile(evidenceAgentValidatorsOutputPath, nextEvidenceAgentValidators, "utf8");
  await writeFile(agentOrchestrationCapabilityValidatorsOutputPath, nextAgentOrchestrationCapabilityValidators, "utf8");
  await writeFile(agentOrchestrationPhase2ValidatorsOutputPath, nextPhase2Validators, "utf8");
  await writeFile(agentFlowValidatorsOutputPath, nextAgentFlowValidators, "utf8");
  await writeFile(agentIntentValidatorsOutputPath, nextAgentIntentValidators, "utf8");
  process.stdout.write(`Generated ${typesOutputPath}\n`);
  process.stdout.write(`Generated ${clientOutputPath}\n`);
  process.stdout.write(`Generated ${createRunSchemaOutputPath}\n`);
  process.stdout.write(`Generated ${experimentValidatorsOutputPath}\n`);
  process.stdout.write(`Generated ${evidenceAgentValidatorsOutputPath}\n`);
  process.stdout.write(`Generated ${agentOrchestrationCapabilityValidatorsOutputPath}\n`);
  process.stdout.write(`Generated ${agentOrchestrationPhase2ValidatorsOutputPath}\n`);
  process.stdout.write(`Generated ${agentFlowValidatorsOutputPath}\n`);
}
