<script setup lang="ts">
import { WorkloadEvidence } from "../features/run-evidence";
import ArtifactEvidenceLink from "../components/ArtifactEvidenceLink.vue";
import { backendVersion, evidenceAgentBackendIdentity } from "../lib/run-version";
import EmptyState from "../components/EmptyState.vue";
import { ExecutionReplayPanel } from "../features/execution-replay";
import { useResultPageAccess } from "../features/result-surface";
import { useDashboard } from "../store/dashboard";
import { computed, ref } from "vue";

const { state } = useDashboard();
const compactRun = ref<string | null>(null);
const { operator } = useResultPageAccess(state);
const identity = computed(
  () => (state.bridge.identity && evidenceAgentBackendIdentity(state.bridge.identity)) || "unknown",
);
const hasResult = computed(() =>
  Boolean(
    state.runId ||
    state.artifactManifest ||
    state.bundle.run ||
    state.bundle.metrics ||
    state.bundle.validation ||
    state.bundle.execution_envelope,
  ),
);
</script>

<template>
  <EmptyState
    v-if="!hasResult"
    title="还没有可回放的执行记录"
    description="请先打开一次已完成的实验，或运行一个新实验。"
    action-label="新建实验"
    action-to="/experiment"
  />
  <template v-else>
    <WorkloadEvidence
      v-if="state.runId && state.artifactManifest?.artifacts?.some((row) => row.artifact_id === 'workload-evidence')"
      replay-only
      :run-id="state.runId"
      :manifest="state.artifactManifest"
      :identity="identity"
      :backend="backendVersion(state.history.runs.find((row) => row.run_id === state.runId))"
      @report-mode="(mode) => (compactRun = mode === 'request_metrics_only' ? state.runId : null)"
    >
      <template #evidence-link="{ source, label }"
        ><ArtifactEvidenceLink :source-path="source" :label="label"
      /></template>
    </WorkloadEvidence>
    <ExecutionReplayPanel
      v-if="
        (!compactRun || compactRun !== state.runId) &&
        state.history.runs.find((row) => row.run_id === state.runId)?.report_mode !== 'request_metrics_only'
      "
      :run-name="state.runName || undefined"
      :run-id="state.runId"
      :bundle="state.bundle"
      :inputs="state.inputs"
      :artifact-manifest="state.artifactManifest"
      :backend-identity="identity"
      :schema-set-revision="state.bridge.manifest?.schema_set_revision || 'unknown'"
      :bridge-manifest="state.bridge.manifest"
      :concise="operator"
    />
  </template>
</template>
