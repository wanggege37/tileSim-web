import { bridgeApi, type ApiRun, type CreateRunRequest } from "../../lib/api";

export { RunFailureError } from "../../lib/api/run-events";
export { BridgeApiError } from "../../lib/api";
export { default as DesignSpaceInputPanel } from "./DesignSpaceInputPanel.vue";
export { default as ExperimentCapabilityPanel } from "./ExperimentCapabilityPanel.vue";
export { default as ExperimentIdentityPanel } from "./ExperimentIdentityPanel.vue";
export { default as ExperimentInputPanel } from "./ExperimentInputPanel.vue";
export { default as TopologyGraphEditor } from "./TopologyGraphEditor.vue";
export { layoutTopology } from "./topology-layout";
export { parseTopologyDocument, topologyJson } from "./topology-graph";
export type { TopologyDevice, TopologyDomain, TopologyDocument, TopologyLink } from "./topology-graph";
export { default as WorkloadInputPanel } from "./WorkloadInputPanel.vue";
export { default as ExperimentSubmitCard } from "./ExperimentSubmitCard.vue";
export { default as TracePackageInputPanel } from "./TracePackageInputPanel.vue";
export { default as DeviceInventoryForm } from "./DeviceInventoryForm.vue";
export { topologyIllustration, topologyIllustrationBounds } from "./topology-illustration";
export { topologyNodeLabel, topologyNodeType, topologyNodeTypesFromCapabilities } from "./topology-node-types";
export type { TopologyNodeType, TopologyNodeCapability } from "./topology-node-types";
export { decideTopologyConnection, topologySuperNodes } from "./topology-supernodes";
export type { TopologyConnectionDecision, TopologySuperNode } from "./topology-supernodes";
export { default as RequestTableForm } from "./RequestTableForm.vue";
export { default as RuntimePolicyForm } from "./RuntimePolicyForm.vue";
export {
  advancedRuntimePolicyKeys,
  commonRuntimePolicyKeys,
  moduleBindingOverrideFields,
  policyField,
  runtimePolicyFields,
  runtimeRequestFields,
  runtimeRequestMaxItems,
  runtimeRequestMinItems,
} from "./input-schema-meta";
export type { SchemaFieldMeta } from "./input-schema-meta";
export {
  appendRequestRow,
  clearParticipants,
  duplicateRequestRow,
  parseJsonDocument,
  parseParticipantsText,
  patchJsonDocument,
  removeDevice,
  removeRequestRow,
  renameDevice,
  rewriteParticipants,
  rewriteParticipantsForExistingTp,
  rewriteRequestParallelism,
  runtimePolicyOf,
  runtimeRequestsOf,
  seedEntriesFromControls,
  seedStructuredInput,
  serializeJsonDocument,
  setDeviceCount,
  setRequestCount,
  StructuredInputError,
  topologyDevicesOf,
  validateRuntimeRequests,
  writeControlPointer,
  readControlPointer,
} from "./structured-input";
export type {
  ControlWriteResult,
  ControlReadResult,
  DeviceCountChange,
  DeviceReference,
  RequestIssue,
  SeedEntry,
  SeedNote,
  SeedResult,
} from "./structured-input";
export { enterStructuredInput } from "./structured-seed";
export type { StructuredSeedResult } from "./structured-seed";
export { fetchTracePackageCatalog, inspectTracePackage, tracePackageBackendIdentity } from "./trace-package-queries";
export type { TracePackageQueryContext } from "./trace-package-queries";
export { alignRuntimeForDenseExecution } from "./runtime-engine";
export { readExperimentInputDraft, saveExperimentInputDraft } from "./input-draft-session";
export { templateHydrationRequestIsCurrent, shouldLoadDefaultTemplate } from "./template-hydration";
export {
  ExperimentRequestError,
  buildExperimentRequest,
  buildExperimentRequestPreview,
  buildExperimentSurface,
  createExperimentForm,
  experimentControlGroups,
  reconcileExperimentForm,
  resolveExperimentErrorPointer,
  resetExperimentControls,
} from "./model";
export type {
  ExperimentControlDescriptor,
  ExperimentControlGroup,
  ExperimentCoverage,
  ExperimentErrorTarget,
  ExperimentFormState,
  ExperimentInputMode,
  ExperimentAvailabilityOption,
  ExperimentRequestPreview,
  ExperimentSurface,
} from "./model";

export const runExperiment = {
  getTemplate: (scenarioId: string) => bridgeApi.getTemplate(scenarioId),
  getStatus: (runId: string) => bridgeApi.getRun(runId),
  create: (payload: CreateRunRequest, idempotencyKey: string) => bridgeApi.createRun(payload, idempotencyKey),
  wait: (
    runId: string,
    options: { onStatus?: (run: ApiRun, transport: "sse" | "poll") => void; signal?: AbortSignal } = {},
  ) => bridgeApi.waitForRun(runId, options),
};
