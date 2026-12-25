import type { GuideDefinition, GuideId, RoutedGuideId } from "./schema";
import { designSpaceGuide } from "./guides/design-space";
import { evidenceAgentGuide } from "./guides/evidence-agent";
import { evidenceLabGuide } from "./guides/evidence-lab";
import { executionGuide } from "./guides/execution";
import { experimentGuide } from "./guides/experiment";
import { historyGuide } from "./guides/history";
import { metricsGuide } from "./guides/metrics";
import { overviewGuide } from "./guides/overview";
import { rawEvidenceGuide } from "./guides/raw-evidence";
import { replayGuide } from "./guides/replay";
import { unsupportedSchemaGuide } from "./guides/unsupported-schema";

export const guideRegistry = Object.freeze({
  overview: overviewGuide,
  experiment: experimentGuide,
  execution: executionGuide,
  replay: replayGuide,
  metrics: metricsGuide,
  design_space: designSpaceGuide,
  history: historyGuide,
  raw_evidence: rawEvidenceGuide,
  evidence_agent: evidenceAgentGuide,
  evidence_lab: evidenceLabGuide,
  unsupported_schema: unsupportedSchemaGuide,
}) satisfies Readonly<Record<GuideId, GuideDefinition>>;

export const viewGuides = Object.freeze({
  overview: overviewGuide,
  experiment: experimentGuide,
  execution: executionGuide,
  replay: replayGuide,
  metrics: metricsGuide,
  design_space: designSpaceGuide,
  history: historyGuide,
  raw_evidence: rawEvidenceGuide,
  evidence_agent: evidenceAgentGuide,
  evidence_lab: evidenceLabGuide,
}) satisfies Readonly<Record<RoutedGuideId, GuideDefinition>>;

export function guideFor(id: string | null | undefined): GuideDefinition | null {
  return id && Object.prototype.hasOwnProperty.call(guideRegistry, id)
    ? guideRegistry[id as keyof typeof guideRegistry]
    : null;
}
