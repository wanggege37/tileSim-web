export { buildExecutionResult } from "./model/build";
export { attentionWindowPresentation, reportedCollectiveAlgorithmLabel } from "../../lib/dense-reporting";
export { default as OperatorEvidencePanel } from "./components/OperatorEvidencePanel.vue";
export { normalizeOperatorEvidence, evidenceValue, type OperatorEvidence } from "./model/operator-evidence";
export { buildLayerVisualizations, buildStageTimeline } from "./model/visualizations";
export {
  buildAttributionVisualization,
  buildDesignSpaceVisualization,
  buildDeviceActivityVisualization,
  buildFabricCompositionVisualizations,
  buildRequestLatencyVisualization,
} from "./model/analysis-visualizations";
export { analyzeNetworkIntervals } from "./model/network-intervals";
export {
  attributionSource,
  causeSource,
  executionStageSource,
  fabricDomainSource,
  fidelityResolutionSource,
  implementationEntrySource,
  phaseContributionSource,
  phaseRecordSource,
  requestFabricContributionSource,
  requestMetricSource,
  runtimeRequestSource,
  validationCheckSource,
} from "./model/evidence-pointers";
export { default as ExecutionVisualizationPanel } from "./components/ExecutionVisualizationPanel.vue";
export { default as LayerRecordTable } from "./components/LayerRecordTable.vue";
export { default as RuntimeEvidencePanel } from "./components/RuntimeEvidencePanel.vue";
export { default as RequestAttributionPanel } from "./components/RequestAttributionPanel.vue";
export {
  buildFabricRouteEvidence,
  executionEventCount,
  linkEndpointEntries,
  routePathText,
} from "./model/fabric-routes";
export type { FabricModuleStat, FabricRouteEvidence, FabricRouteRecord, FabricRouteState } from "./model/fabric-routes";
export {
  backendExplanationPresentation,
  executionLayerDetail,
  executionLayerHeadline,
  executionLayerName,
  executionMetricLabel,
  executionMetricSemanticField,
  semanticFieldPresentation,
  semanticValuePresentation,
} from "./presentation";
export type { BackendExplanationPresentation, SemanticField, SemanticPresentation } from "./presentation";
export type {
  ExecutionFact,
  ExecutionLayer,
  ExecutionRecord,
  ExecutionResult,
  ExecutionStat,
  LayerId,
  LayerVisualization,
  LayerVisualizationKind,
} from "./model/types";
