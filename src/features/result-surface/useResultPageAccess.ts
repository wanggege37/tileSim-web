import { computed } from "vue";
import { isOperatorResult, operatorSource, operatorSources, resultPageAccess } from "./model";
import type { ResultRunRecord, ResultSurfaceState } from "./model";

export function useResultPageAccess(state: ResultSurfaceState) {
  const currentRun = computed(() => {
    const run = state.history.runs.find((item) => item.run_id === state.runId);
    return (run as ResultRunRecord | undefined) || null;
  });
  const operator = computed(() => !state.isDemo && Boolean(state.runId) && isOperatorResult(currentRun.value));
  const source = computed(() => operatorSource(currentRun.value));
  const sources = computed(() => operatorSources(currentRun.value));
  const access = computed(() => {
    const design = state.bundle.design_space;
    const designCount = Number(design?.candidate_count ?? 0);
    const runtimeEvents = Number(state.bundle.run?.summary?.runtime_event_count ?? 0);
    const fabricRecords = Number(state.bundle.run?.summary?.fabric_record_count ?? 0);
    const envelopeStages = state.bundle.execution_envelope?.stages;
    const hasOperatorEvidence = Boolean(
      state.artifactManifest?.artifacts?.some(
        (entry) => entry.artifact_id === "request-attribution" || entry.artifact_id === "input-execution",
      ),
    );
    const hasAttribution = Boolean(
      state.bundle.tail &&
      (state.bundle.tail.attribution_ranking?.length ||
        state.bundle.tail.cause_chain?.length ||
        state.bundle.tail.attribution_audit),
    );
    return resultPageAccess({
      isDemo: state.isDemo,
      hasRun: Boolean(state.runId) && !state.isDemo,
      hasMetrics: Boolean(state.bundle.metrics),
      hasRawEvidence: Boolean(
        state.artifactManifest?.artifacts?.length ||
        state.bundle.run ||
        state.bundle.metrics ||
        state.bundle.validation ||
        state.bundle.execution_envelope,
      ),
      hasExecutionEvidence:
        runtimeEvents > 0 || Boolean(envelopeStages?.length) || hasOperatorEvidence || hasAttribution,
      hasReplayEvidence:
        runtimeEvents > 0 || fabricRecords > 0 || Boolean(envelopeStages?.length) || hasOperatorEvidence,
      hasDesignSpace: Boolean(
        design &&
        design.manifest_validation_status !== "not_applicable" &&
        Number.isFinite(designCount) &&
        designCount > 0,
      ),
      hasEvidenceLab: !operator.value,
    });
  });
  return { access, operator, source, sources };
}
