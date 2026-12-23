import type { CreateRunRequest } from "../../contracts/bridge-api";
import { createRunRequestSchema } from "../../contracts/generated/create-run-schema";
import {
  createRunRequest as validateCreateRunRequest,
  designSpaceCandidates as validateDesignSpaceCandidates,
  designSpaceCandidatesV2 as validateDesignSpaceCandidatesV2,
} from "../../contracts/generated/experiment-validators.js";
import { expectedParameterPointers } from "./parameter-contract";
import { dynamicEngineIssue, engineModeOf } from "./runtime-engine";
import { requestParticipantCountIssue, runtimeRequestsOf } from "./structured-input";
import {
  ExperimentRequestError,
  type BuildExperimentRequestOptions,
  type ExperimentControlDescriptor,
  type ExperimentErrorTarget,
  type ExperimentFormState,
  type ExperimentRequestPreview,
  type ExperimentSurface,
  type ParameterValue,
  type UnknownRecord,
} from "./types";

const schemaProperties = createRunRequestSchema.properties;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : {};
}

function requireSupported(value: string, supported: readonly string[], fieldPath: string): void {
  if (!supported.includes(value)) {
    throw new ExperimentRequestError(`Unsupported value: ${value || "missing"}.`, fieldPath);
  }
}

function parseJsonObject(text: string, fieldPath: string, label: string): UnknownRecord {
  if (!text.trim()) throw new ExperimentRequestError(`${label} is required.`, fieldPath);
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new ExperimentRequestError(`${label} must have an object root.`, fieldPath);
    }
    return value as UnknownRecord;
  } catch (error) {
    if (error instanceof ExperimentRequestError) throw error;
    throw new ExperimentRequestError(
      `${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      fieldPath,
    );
  }
}

function controlValue(form: ExperimentFormState, field: ExperimentControlDescriptor): ParameterValue {
  const value = form.parameterValues[field.fieldId];
  if (value === undefined || value === null || value === "") {
    if (field.required) throw new ExperimentRequestError(`${field.fieldId} is required.`, field.requestJsonPointer);
    return undefined;
  }
  if (!field.available) throw new ExperimentRequestError(`${field.fieldId} is unavailable.`, field.requestJsonPointer);
  if (field.kind === "select") {
    if (typeof value !== "string" || !field.options.includes(value)) {
      throw new ExperimentRequestError(`Unsupported value: ${String(value)}.`, field.requestJsonPointer);
    }
    return value;
  }
  const numberValue = Number(value);
  const belowMinimum =
    field.minimum !== undefined &&
    (field.minimumInclusive ? numberValue < field.minimum : numberValue <= field.minimum);
  const aboveMaximum =
    field.maximum !== undefined &&
    (field.maximumInclusive ? numberValue > field.maximum : numberValue >= field.maximum);
  if (
    !Number.isFinite(numberValue) ||
    (field.integer && !Number.isInteger(numberValue)) ||
    belowMinimum ||
    aboveMaximum
  ) {
    throw new ExperimentRequestError(`${field.fieldId} is outside the descriptor range.`, field.requestJsonPointer);
  }
  return numberValue;
}

function setRequestValueByPointer(target: UnknownRecord, pointer: string, value: string | number | boolean): void {
  if (!expectedParameterPointers.has(pointer))
    throw new ExperimentRequestError("Unsupported request Pointer.", pointer);
  const tokens = pointer
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cursor = target;
  for (const token of tokens.slice(0, -1)) {
    cursor[token] = asRecord(cursor[token]);
    cursor = cursor[token] as UnknownRecord;
  }
  cursor[tokens.at(-1) as string] = value;
}

function validationPointer(validator: unknown, root = ""): string {
  const errors = (
    validator as {
      errors?: {
        instancePath?: string;
        params?: { missingProperty?: string; additionalProperty?: string };
      }[];
    }
  ).errors;
  const first = errors?.[0];
  const property = first?.params?.missingProperty || first?.params?.additionalProperty;
  return `${root}${first?.instancePath || ""}${property ? `/${property}` : ""}` || root;
}

const maxDesignSpaceTransfers = 100_000;
const desPromotionUncertaintyThreshold = 0.7;

function validateDesignSpaceCandidateSemantics(
  designSpace: UnknownRecord,
  desPromotionEnabled: boolean,
  strictV2: boolean,
): void {
  const candidates = designSpace.candidates as UnknownRecord[];
  const candidateIds = new Set<string>();
  const executionInputs = new Set<string>();
  let totalTransfers = 0;
  let promotedTransfers = 0;
  let topKTransferReserve = 0;

  for (const [index, candidate] of candidates.entries()) {
    const pointer = `/design_space_candidates/candidates/${index}`;
    const candidateId = candidate.candidate_id as string;
    if (candidateIds.has(candidateId)) {
      throw new ExperimentRequestError("Design-space candidate IDs must be unique.", `${pointer}/candidate_id`);
    }
    candidateIds.add(candidateId);

    const canonicalExecutionInput = JSON.stringify([
      candidate.bandwidth_gbps,
      candidate.latency_us,
      candidate.oversubscription_factor,
      candidate.request_count,
      candidate.message_bytes,
      candidate.release_interval_ps,
      ...(strictV2 ? [] : [candidate.uncertainty_score, candidate.tail_risk]),
    ]);
    if (executionInputs.has(canonicalExecutionInput)) {
      throw new ExperimentRequestError(
        "Design-space execution inputs must be unique; risk metadata alone does not create a new candidate.",
        pointer,
      );
    }
    executionInputs.add(canonicalExecutionInput);

    const requestCount = candidate.request_count as number;
    totalTransfers += requestCount;
    if ((candidate.uncertainty_score as number) >= desPromotionUncertaintyThreshold || candidate.tail_risk === true) {
      promotedTransfers += requestCount;
    } else {
      topKTransferReserve = Math.max(topKTransferReserve, requestCount);
    }
  }

  if (totalTransfers > maxDesignSpaceTransfers) {
    throw new ExperimentRequestError(
      `Design-space candidates exceed the ${maxDesignSpaceTransfers.toLocaleString()} transfer screening budget.`,
      "/design_space_candidates/candidates",
    );
  }
  if (
    strictV2 &&
    desPromotionEnabled &&
    totalTransfers + promotedTransfers + topKTransferReserve > maxDesignSpaceTransfers
  ) {
    throw new ExperimentRequestError(
      `Design-space candidates exceed the ${maxDesignSpaceTransfers.toLocaleString()} aggregate Analytical and promoted DES transfer budget.`,
      "/design_space_candidates/candidates",
    );
  }
}

export function buildExperimentRequest(options: BuildExperimentRequestOptions): CreateRunRequest {
  const { form, mode, surface } = options;
  if (!surface.canSubmit || surface.contractStatus === "contract_error") {
    throw new ExperimentRequestError(surface.contractError || "Experiment contract is unavailable.", "contract_error");
  }
  requireSupported(
    form.scenario_id,
    surface.scenarios.map((scenario) => scenario.value),
    "/scenario_id",
  );
  requireSupported(form.fidelity_policy, surface.fidelityPolicies, "/fidelity_policy");
  requireSupported(form.gpu_participation_mode, surface.gpuParticipationModes, "/gpu_participation_mode");
  requireSupported(mode, surface.inputModes, "/input_mode");
  if (form.scenario_id === "dense_des_package" && mode !== "trace_package") {
    throw new ExperimentRequestError("The dense DES topology is for Trace packages only.", "/trace_package_id");
  }
  if (form.scenario_id === "dense_des_package" && form.fidelity_policy !== "des") {
    throw new ExperimentRequestError(
      "Dense DES package attribution requires requested DES fidelity.",
      "/fidelity_policy",
    );
  }
  if (form.scenario_id === "pd_disaggregation_example" && form.fidelity_policy !== "des") {
    throw new ExperimentRequestError("PD disaggregation requires requested DES fidelity.", "/fidelity_policy");
  }
  if (
    ["kernel_strategy_example", "tilelang_source_example", "execution_partition_example"].includes(form.scenario_id) &&
    form.fidelity_policy !== "des"
  ) {
    throw new ExperimentRequestError("这个执行场景需要请求精度为 DES。", "/fidelity_policy");
  }
  if (form.run_name.length > schemaProperties.run_name.maxLength) {
    throw new ExperimentRequestError(
      `Run name exceeds ${schemaProperties.run_name.maxLength} characters.`,
      "/run_name",
    );
  }

  const request: UnknownRecord = {
    scenario_id: form.scenario_id,
    fidelity_policy: form.fidelity_policy,
    gpu_participation_mode: form.gpu_participation_mode,
  };
  if (form.run_name.trim()) request.run_name = form.run_name.trim();
  const hasRuntimeDocument = options.runtimeJson.trim().length > 0;
  const hasTopologyDocument = options.topologyJson.trim().length > 0;
  const hasAnyStructuredDocument = hasRuntimeDocument || hasTopologyDocument;
  if (mode === "controls" && options.structuredInput && hasAnyStructuredDocument) {
    // Quick controls mirror scalar leaves into the structured documents. Keep
    // their descriptor validation active even when custom_inputs is the
    // submission channel, otherwise an out-of-range knob would look valid
    // until the backend rejects the assembled document.
    for (const field of surface.controlGroups.flatMap((group) => group.fields)) {
      if (!field.applicableInputModes.includes(mode) || !field.applicableScenarios.includes(form.scenario_id)) continue;
      controlValue(form, field);
    }
  }
  if (
    mode === "controls" &&
    options.structuredInput &&
    hasAnyStructuredDocument &&
    !surface.inputModes.includes("json")
  ) {
    throw new ExperimentRequestError("当前契约不支持结构化 custom_inputs；已输入的 JSON 未提交。", "/input_mode");
  }
  if (mode === "controls" && options.structuredInput && hasAnyStructuredDocument) {
    // The structured editors sit behind the quick-control tab because that is
    // where the knobs are, but request rows and device lists only travel on
    // `custom_inputs`: `overrides` is scalar-only and the backend's overrides
    // channel never reads them. The two channels are mutually exclusive in the
    // contract (`create-run-request.schema.json:24-30`), so once either JSON
    // document has user content, both documents are required and the request
    // cannot silently fall back to scalar overrides.
    const runtimeTrace = parseJsonObject(options.runtimeJson, "/custom_inputs/runtime_trace", "Runtime trace");
    delete runtimeTrace.dense_execution;
    request.custom_inputs = {
      runtime_trace: runtimeTrace,
      topology: parseJsonObject(options.topologyJson, "/custom_inputs/topology", "Fabric topology"),
    };
  } else if (mode === "controls" && hasAnyStructuredDocument) {
    throw new ExperimentRequestError(
      "结构化 JSON 尚未纳入提交；请同时启用两个结构化文档或清空它们后再提交。",
      hasRuntimeDocument ? "/custom_inputs/topology" : "/custom_inputs/runtime_trace",
    );
  } else if (mode === "controls") {
    for (const field of surface.controlGroups.flatMap((group) => group.fields)) {
      if (!field.applicableInputModes.includes(mode) || !field.applicableScenarios.includes(form.scenario_id)) continue;
      const value = controlValue(form, field);
      if (value !== undefined && value !== null) setRequestValueByPointer(request, field.requestJsonPointer, value);
    }
  } else if (mode === "json") {
    const runtimeTrace = parseJsonObject(options.runtimeJson, "/custom_inputs/runtime_trace", "Runtime trace");
    delete runtimeTrace.dense_execution;
    request.custom_inputs = {
      runtime_trace: runtimeTrace,
      topology: parseJsonObject(options.topologyJson, "/custom_inputs/topology", "Fabric topology"),
    };
  } else {
    if (!options.tracePackageId) {
      throw new ExperimentRequestError("A valid Trace package is required.", "/trace_package_id");
    }
    request.trace_package_id = options.tracePackageId;
  }
  if (options.designSpaceJson.trim()) {
    if (mode === "trace_package") {
      throw new ExperimentRequestError(
        "Trace-package mode cannot be combined with design-space candidates.",
        "/design_space_candidates",
      );
    }
    const designSpace = parseJsonObject(
      options.designSpaceJson,
      "/design_space_candidates",
      "Design-space candidate manifest",
    );
    const nestedIdentity =
      typeof designSpace.schema_version === "string"
        ? designSpace.schema_version
        : "tilesim.design_space.s6_candidates.v1";
    const nestedValidator =
      nestedIdentity === "tilesim.design_space.s6_candidates.v1"
        ? validateDesignSpaceCandidates
        : nestedIdentity === "tilesim.design_space.s6_candidates.v2"
          ? validateDesignSpaceCandidatesV2
          : null;
    if (!nestedValidator) {
      throw new ExperimentRequestError(
        "Unsupported design-space candidate schema identity.",
        "/design_space_candidates/schema_version",
      );
    }
    if (!nestedValidator(designSpace)) {
      throw new ExperimentRequestError(
        `Design-space candidate manifest does not match ${nestedIdentity}.`,
        validationPointer(nestedValidator, "/design_space_candidates"),
      );
    }
    validateDesignSpaceCandidateSemantics(
      designSpace,
      form.fidelity_policy === "des",
      nestedIdentity === "tilesim.design_space.s6_candidates.v2",
    );
    request.design_space_candidates = designSpace;
  }
  if (options.executionInput) request.execution_input = options.executionInput;
  const runtimeTrace = asRecord(asRecord(request.custom_inputs).runtime_trace);
  const runtimeRequests = runtimeRequestsOf(runtimeTrace);
  if (runtimeRequests) {
    const countIssue = runtimeRequests
      .map((row, index) =>
        row && typeof row === "object" && !Array.isArray(row)
          ? requestParticipantCountIssue(index, row as UnknownRecord)
          : null,
      )
      .find((issue) => issue !== null);
    if (countIssue) {
      throw new ExperimentRequestError(
        countIssue.message,
        `/custom_inputs/runtime_trace/requests/${countIssue.index}/${countIssue.field}`,
      );
    }
  }
  if (request.custom_inputs && engineModeOf(runtimeTrace) === "dynamic") {
    const issue = dynamicEngineIssue(runtimeTrace, asRecord(asRecord(request.custom_inputs).topology));
    if (issue) throw new ExperimentRequestError(issue.message, issue.path);
  }
  if (!validateCreateRunRequest(request)) {
    throw new ExperimentRequestError(
      "Request does not match tilesim.bridge.create_run_request.v1.",
      validationPointer(validateCreateRunRequest),
    );
  }
  return request as CreateRunRequest;
}

export function resolveExperimentErrorPointer(
  surface: ExperimentSurface,
  fieldPath: string,
): ExperimentErrorTarget | null {
  const matches = surface.controlGroups
    .flatMap((group) => group.fields)
    .filter((field) => field.requestJsonPointer === fieldPath);
  if (matches.length === 1) return { fieldPath, controlPointer: fieldPath, fieldId: matches[0].fieldId };
  if (matches.length > 1) return null;
  const exactPointers = new Set([
    "/scenario_id",
    "/fidelity_policy",
    "/gpu_participation_mode",
    "/run_name",
    "/input_mode",
    "/workload_intake",
    "/trace_package_id",
  ]);
  if (exactPointers.has(fieldPath)) return { fieldPath, controlPointer: fieldPath, fieldId: null };
  for (const root of [
    "/custom_inputs/runtime_trace",
    "/custom_inputs/topology",
    "/design_space_candidates",
    "/execution_input",
  ]) {
    if (fieldPath === root || fieldPath.startsWith(`${root}/`)) {
      return { fieldPath, controlPointer: root, fieldId: null };
    }
  }
  return null;
}

export function buildExperimentRequestPreview(options: BuildExperimentRequestOptions): ExperimentRequestPreview {
  try {
    const request = buildExperimentRequest(options);
    return { request, text: JSON.stringify(request, null, 2), error: null };
  } catch (error) {
    const requestError =
      error instanceof ExperimentRequestError
        ? error
        : new ExperimentRequestError(error instanceof Error ? error.message : String(error), "");
    return { request: null, text: "", error: requestError };
  }
}
