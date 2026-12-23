<script setup lang="ts">
import { WorkloadEvidence } from "../features/run-evidence";
import { reportLabel } from "../lib/subsystem-labels";
import {
  ArrowRight,
  Braces,
  ChevronDown,
  Download,
  GitBranch,
  Layers3,
  ShieldCheck,
  Target,
  TimerReset,
} from "@lucide/vue";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { isRequestEvidenceHash, requestEvidenceSection } from "../entities/navigation/model";
import InlineEvidenceSection from "../components/InlineEvidenceSection.vue";
import ExecutionReportNote from "../components/ExecutionReportNote.vue";
import EmptyState from "../components/EmptyState.vue";
import InlineHelp from "../components/InlineHelp.vue";
import StatusPill from "../components/StatusPill.vue";
import {
  attributionSource,
  buildExecutionResult,
  executionLayerHeadline,
  executionLayerName,
  executionMetricLabel,
  executionMetricSemanticField,
  executionStageSource,
  fidelityResolutionSource,
  ExecutionVisualizationPanel,
  LayerRecordTable,
  RuntimeEvidencePanel,
  OperatorEvidencePanel,
  semanticFieldPresentation,
  validationCheckSource,
} from "../features/execution-inspector";
import { formatNumber, formatPercent } from "../lib/format";
import { useDashboard } from "../store/dashboard";
import type { ExecutionStage } from "../contracts/report-model";
import { isLosslessInteger, losslessIntegerToBigInt } from "../contracts/lossless-json";
import type { LayerId } from "../features/execution-inspector";
import { backendVersion } from "../lib/run-version";
import { useI18n } from "../i18n";
import ArtifactEvidenceLink from "../components/ArtifactEvidenceLink.vue";
import { useEvidenceSelectionStore } from "../stores/evidence-selection";
import { useAssistantSelection } from "../features/agent-copilot-shell";
import { useEvidenceAgentStore } from "../stores/evidence-agent";
import { ReportCoveragePanel } from "../features/report-coverage";
import { evidenceAgentBackendIdentity } from "../features/evidence-agent";

type ExecutionResult = ReturnType<typeof buildExecutionResult>;
type ExecutionLayer = ExecutionResult["layers"][number];

const { state, notify } = useDashboard();
const { t } = useI18n();
const evidenceSelection = useEvidenceSelectionStore();
const evidenceAgent = useEvidenceAgentStore();
const selectedEvidenceRequestId = computed(() => evidenceSelection.requestForRun(state.runId));
const selectedId = ref<LayerId>("S1");
const detailOpen = ref(true);
const RequestEvidenceSection = defineAsyncComponent(() => import("../components/RequestEvidenceSection.vue"));
const route = useRoute();
const router = useRouter();
const showRequestEvidence = computed(() => isRequestEvidenceHash(route?.hash));
const sectionQuery = computed(() => ({ ...route?.query, run: route?.query.run ?? state.runId ?? undefined }));
watch(
  () => route?.query.fragment,
  (fragment) => {
    if (typeof fragment === "string") {
      selectedId.value = "S2";
      detailOpen.value = true;
    }
  },
  { immediate: true },
);
const exportingReport = ref(false);
const exportingInterpretationReport = ref(false);
const result = computed(() => buildExecutionResult(state.bundle, state.inputs));
const layerById = computed(() => new Map(result.value.layers.map((layer) => [layer.id, layer])));
const selected = computed(() => layerById.value.get(selectedId.value) || result.value.layers[0]);
const resolutionSource = computed(() => {
  const validationEntries = state.bundle.validation?.resolution_entries;
  return fidelityResolutionSource(
    validationEntries ?? state.bundle.metrics?.resolution_entries ?? [],
    selected.value.id,
    validationEntries ? "validation" : "metrics",
  );
});
const hasResult = computed(() =>
  Boolean(
    state.bundle.run ||
    state.bundle.metrics ||
    state.bundle.validation ||
    state.bundle.tail ||
    state.bundle.execution_envelope ||
    state.artifactManifest?.artifacts?.some((entry) => entry.artifact_id === "request-attribution"),
  ),
);
useAssistantSelection(() => {
  if (!hasResult.value || !detailOpen.value || showRequestEvidence.value) return;
  const layer = selected.value;
  const stage = executionStageSource(state.bundle.execution_envelope?.stages || [], layer.stage?.stage_id);
  return {
    page: "execution",
    runId: state.runId,
    kind: "执行环节",
    label: executionLayerName(layer.id),
    sourcePath: stage || resolutionSource.value,
  };
});

const evidenceLabels: Record<string, string> = {
  reported: "有报告记录",
  declaration_only: "仅解析声明",
  expected_absence: "预期缺省",
  not_covered: "未覆盖",
  missing: "没有明细",
};

function selectLayer(id: LayerId) {
  selectedId.value = id;
  detailOpen.value = true;
}

function semanticField(field: string, value: unknown) {
  return semanticFieldPresentation(field, value);
}

const implementationNotes = computed(() => {
  const { stage, resolution, implementation } = selected.value;
  return [
    { label: "报告说明", value: stage?.detail?.trim() ? stage.detail : resolution?.detail },
    { label: "当前实现证据", value: implementation?.evidence },
    { label: "仍有限制", value: implementation?.gap },
  ].filter((note) => note.value?.trim());
});

function stageKind(stage: ExecutionStage) {
  return stage.stage_kind || (typeof stage.title === "string" ? stage.title.replaceAll(" ", "_") : "unknown");
}

function displayHeadline(layer: ExecutionLayer | undefined) {
  if (!layer?.headline) return "—";
  return formatNumber(layer.headline.value, 0);
}

function friendlyHeadline(layer: ExecutionLayer | undefined) {
  return executionLayerHeadline(layer, displayHeadline(layer));
}

function durationUs(stage: ExecutionStage | undefined) {
  if (!stage || !isLosslessInteger(stage.start_time_ps) || !isLosslessInteger(stage.end_time_ps)) return "—";
  const delta = losslessIntegerToBigInt(stage.end_time_ps) - losslessIntegerToBigInt(stage.start_time_ps);
  if (delta < 0n) return "—";
  const hundredths = delta / 10_000n;
  const whole = hundredths / 100n;
  const fraction = String(hundredths % 100n).padStart(2, "0");
  return `${formatNumber(String(whole))}.${fraction}`;
}

function displayValue(value: unknown, unit = "") {
  if (value === null || value === undefined || value === "") return "—";
  if (unit === "%ratio") return formatPercent(value, 1);
  if (unit === "bytes" && typeof value === "number") return `${formatNumber(value / 1_048_576)} MiB`;
  if (typeof value === "number" || typeof value === "bigint" || (typeof value === "string" && /^-?\d+$/.test(value)))
    return `${formatNumber(value)}${unit ? ` ${unit}` : ""}`;
  return `${reportLabel(String(value))}${unit ? ` ${unit}` : ""}`;
}

function metricSemantic(metric: ExecutionLayer["stats"][number]) {
  const field = executionMetricSemanticField(metric.label);
  return field ? semanticField(field, metric.value) : null;
}

function metricValueTone(metric: ExecutionLayer["stats"][number]) {
  return metric.value === null || metric.value === undefined || metric.value === "" ? "muted" : "accent";
}

function checkLabel(status: string | undefined) {
  const labels: Record<string, string> = {
    pass: "通过",
    passed: "通过",
    warn: "提醒",
    warning: "提醒",
    fail: "失败",
  };
  return t((status && labels[status]) || status || "未知");
}

async function exportStructuredReport() {
  if (exportingReport.value) return;
  exportingReport.value = true;
  try {
    const { downloadStructuredPerformanceReport } = await import("../features/structured-report");
    const filename = await downloadStructuredPerformanceReport({
      bundle: state.bundle,
      inputs: state.inputs,
      runId: state.runId,
      runName: state.runName,
      backendRevision: backendVersion(state.history.runs.find((run) => run.run_id === state.runId)),
      artifactManifest: state.artifactManifest,
      selectedRequestId: selectedEvidenceRequestId.value,
    });
    notify(t("已导出 {filename}", { filename }), "positive");
  } catch (error) {
    notify(
      t("导出结构化报告失败：{message}", { message: error instanceof Error ? error.message : String(error) }),
      "danger",
    );
  } finally {
    exportingReport.value = false;
  }
}

function interpretationContext() {
  const identity = state.bridge.identity;
  return {
    bundle: state.bundle,
    inputs: state.inputs,
    runId: state.runId,
    runName: state.runName,
    artifactManifest: state.artifactManifest,
    schemaSetRevision: state.bridge.manifest?.schema_set_revision || null,
    backendIdentity: identity ? evidenceAgentBackendIdentity(identity) || null : null,
    validatedAgentResult: evidenceAgent.result,
    evidenceAgentBinding: { ...evidenceAgent.resultBinding },
    currentEvidenceAgentBinding: evidenceAgent.currentBindingSnapshot(),
  };
}

async function exportInterpretationReport() {
  if (exportingInterpretationReport.value || !state.runId) return;
  exportingInterpretationReport.value = true;
  try {
    const {
      createUserRunInterpretationExport,
      downloadUserRunInterpretationExport,
      userRunInterpretationBindingMatches,
    } = await import("../features/user-run-interpretation");
    const context = interpretationContext();
    const exported = createUserRunInterpretationExport(context);
    if (!userRunInterpretationBindingMatches(exported.report.binding, interpretationContext())) {
      throw new Error("结果解读报告上下文已变化，请重新生成。");
    }
    // Use the same captured context for the download; the binding check above fences run,
    // backend identity, schema revision and artifact identities before any browser write.
    downloadUserRunInterpretationExport(exported);
    notify(t("已导出 {filename}", { filename: exported.filename }), "positive");
  } catch (error) {
    notify(
      t("导出结果解读报告失败：{message}", { message: error instanceof Error ? error.message : String(error) }),
      "danger",
    );
  } finally {
    exportingInterpretationReport.value = false;
  }
}
</script>

<template>
  <EmptyState
    v-if="!hasResult && !showRequestEvidence"
    title="还没有执行结果可看"
    description="请先打开一次已完成的实验，或运行一个新实验。"
    action-label="新建实验"
    action-to="/experiment"
  />
  <div v-else class="view-stack execution-view">
    <WorkloadEvidence
      v-if="state.runId && state.artifactManifest?.artifacts?.some((row) => row.artifact_id === 'workload-evidence')"
      :run-id="state.runId"
      :manifest="state.artifactManifest"
      :backend="backendVersion(state.history.runs.find((row) => row.run_id === state.runId))"
      :identity="(state.bridge.identity && evidenceAgentBackendIdentity(state.bridge.identity)) || 'unknown'"
    >
      <template #evidence-link="{ source, label }">
        <ArtifactEvidenceLink :source-path="source" :label="label" />
      </template>
    </WorkloadEvidence>
    <section class="panel execution-map-panel">
      <header class="panel-header panel-header--row">
        <div>
          <h2>{{ t("执行与资源") }}</h2>
        </div>
        <div class="execution-map-actions">
          <div class="panel-count">
            <GitBranch :size="16" />{{ reportLabel(state.bundle.run?.summary?.range_label) || t("边界未知") }}
          </div>
          <button
            id="show-request-evidence"
            type="button"
            class="text-button"
            aria-controls="request-evidence"
            :aria-expanded="showRequestEvidence"
            data-help-anchor="execution-request-evidence"
            @click="
              router.push({
                ...requestEvidenceSection,
                query: sectionQuery,
                hash: showRequestEvidence ? '' : requestEvidenceSection.hash,
              })
            "
          >
            <Target :size="15" />{{ t("查看证据链") }}
          </button>
          <button class="button button--secondary" :disabled="exportingReport" @click="exportStructuredReport">
            <Download :size="16" />{{ exportingReport ? t("生成中…") : t("导出完整技术报告") }}
          </button>
          <button
            class="button button--secondary"
            :disabled="exportingInterpretationReport || !state.runId"
            @click="exportInterpretationReport"
          >
            <Download :size="16" />{{ exportingInterpretationReport ? t("生成中…") : t("导出结果解读报告") }}
          </button>
        </div>
      </header>

      <details
        v-if="
          state.bundle.execution_envelope?.has_runtime_event_trace &&
          state.bundle.execution_envelope.runtime_engine_type
        "
        class="run-bound-technical-details execution-runtime-note"
      >
        <summary>{{ t("运行时信息") }}</summary>
        <p class="structured-note">
          {{ t("运行时引擎") }}：<code>{{ state.bundle.execution_envelope.runtime_engine_type }}</code> ·
          <code>{{ state.bundle.execution_envelope.runtime_engine_semantic_version }}</code> ·
          {{
            state.bundle.execution_envelope.runtime_input_mode === "observed_replay"
              ? t("已观测阶段回放（保留原顺序，未重排调度）")
              : state.bundle.execution_envelope.runtime_input_mode === "dynamic_request"
                ? t("版本化动态请求画像调度")
                : t("通用运行时")
          }}
          · {{ state.bundle.execution_envelope.semantic_profile_applied ? t("画像已应用") : t("画像未应用") }}
        </p>
      </details>

      <div class="execution-flow" :aria-label="t('TileSim 分层执行链路')" data-help-anchor="execution-flow">
        <button
          v-for="id in ['S0', 'S1', 'S2']"
          :key="id"
          class="flow-node"
          :class="{ active: selectedId === id, muted: layerById.get(id)?.evidenceState === 'expected_absence' }"
          :aria-pressed="selectedId === id"
          aria-controls="execution-layer-detail"
          @click="selectLayer(id)"
        >
          <strong>{{ executionLayerName(id) }}</strong>
          <small>{{ friendlyHeadline(layerById.get(id)) }}</small>
        </button>
        <ArrowRight class="flow-arrow flow-arrow--one" :size="18" />
        <ArrowRight class="flow-arrow flow-arrow--two" :size="18" />
        <ArrowRight class="flow-arrow flow-arrow--three" :size="18" />

        <div class="resource-peer-group">
          <small>{{ t("三个并列资源环节") }}</small>
          <button
            v-for="id in ['S3', 'S4', 'S5']"
            :key="id"
            class="flow-node flow-node--peer"
            :class="{ active: selectedId === id }"
            :aria-pressed="selectedId === id"
            aria-controls="execution-layer-detail"
            @click="selectLayer(id)"
          >
            <strong>{{ executionLayerName(id) }}</strong>
            <small>{{ friendlyHeadline(layerById.get(id)) }}</small>
          </button>
        </div>

        <button
          class="flow-node flow-node--fabric"
          :class="{ active: selectedId === 'S6' }"
          :aria-pressed="selectedId === 'S6'"
          aria-controls="execution-layer-detail"
          @click="selectLayer('S6')"
        >
          <strong>{{ executionLayerName("S6") }}</strong>
          <small>{{ friendlyHeadline(layerById.get("S6")) }}</small>
        </button>
      </div>
    </section>

    <InlineEvidenceSection
      v-if="showRequestEvidence"
      id="request-evidence"
      trigger-id="show-request-evidence"
      :label="t('请求证据视图')"
    >
      <RequestEvidenceSection />
    </InlineEvidenceSection>
    <details
      class="panel execution-detail-disclosure"
      :open="detailOpen"
      @toggle="detailOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary class="panel-header">
        <h2>{{ t("当前环节详情") }}</h2>
        <span>{{ executionLayerName(selected.id) }}</span>
        <ChevronDown :size="17" />
      </summary>
      <section class="execution-detail-layout">
        <article id="execution-layer-detail" class="panel layer-detail-panel" data-help-anchor="execution-detail">
          <header class="layer-detail-header">
            <div>
              <h2>{{ executionLayerName(selected.id) }}</h2>
              <p>{{ selected.role }}</p>
            </div>
            <div class="layer-detail-status">
              <StatusPill :value="selected.resolution?.actual_fidelity || 'unknown'" />
              <StatusPill :value="selected.evidenceState" />
            </div>
          </header>

          <div class="layer-status-summary">
            <div>
              <small>{{ semanticField("actual_fidelity", selected.resolution?.actual_fidelity).fieldLabel }}</small>
              <strong>{{
                semanticField("actual_fidelity", selected.resolution?.actual_fidelity).reportedLabel
              }}</strong>
              <p v-if="semanticField('actual_fidelity', selected.resolution?.actual_fidelity).valueDescription">
                {{ semanticField("actual_fidelity", selected.resolution?.actual_fidelity).valueDescription }}
              </p>
              <ArtifactEvidenceLink v-if="resolutionSource" :source-path="resolutionSource" />
            </div>
            <div>
              <small>{{ semanticField("evidenceState", selected.evidenceState).fieldLabel }}</small>
              <strong>{{ semanticField("evidenceState", selected.evidenceState).reportedLabel }}</strong>
              <p v-if="semanticField('evidenceState', selected.evidenceState).valueDescription">
                {{ semanticField("evidenceState", selected.evidenceState).valueDescription }}
              </p>
            </div>
          </div>

          <div class="layer-metric-grid" :aria-label="t('本层关键指标')">
            <div
              v-for="metric in selected.stats"
              :key="metric.label"
              class="layer-metric"
              :class="`layer-metric--${metricValueTone(metric)}`"
            >
              <small>{{
                selected.id === "S1" &&
                metric.label === t("调度器") &&
                state.bundle.execution_envelope?.runtime_input_mode === "dynamic_request"
                  ? t("输入批调度策略（由引擎画像决定实际调度）")
                  : selected.id === "S1" &&
                      metric.label === t("调度器") &&
                      state.bundle.execution_envelope?.runtime_input_mode === "observed_replay"
                    ? t("输入批调度策略（回放保留原顺序）")
                    : executionMetricLabel(metric.label)
              }}</small>
              <strong>{{ metricSemantic(metric)?.reportedLabel || displayValue(metric.value, metric.unit) }}</strong>
              <span v-if="metricSemantic(metric)?.valueDescription">{{
                metricSemantic(metric)?.valueDescription
              }}</span>
              <span v-else-if="metric.hint">{{ metric.hint }}</span>
              <ArtifactEvidenceLink v-if="metric.sourcePath" :source-path="metric.sourcePath" />
            </div>
          </div>

          <div class="layer-visualizations" :aria-label="t('本层数据可视化')">
            <ExecutionVisualizationPanel
              v-for="visualization in selected.visualizations"
              :key="visualization.id"
              :visualization="visualization"
              :class="{ 'layer-empty-visualization': visualization.kind === 'none' && !visualization.rows.length }"
            />
          </div>
          <OperatorEvidencePanel
            v-if="selected.id === 'S2' || selected.id === 'S4'"
            :run-id="state.runId"
            :backend-identity="
              (state.bridge.identity && evidenceAgentBackendIdentity(state.bridge.identity)) || 'unknown'
            "
            :schema-set-revision="state.bridge.manifest?.schema_set_revision || 'unknown'"
            :artifact-manifest="state.artifactManifest"
            :bridge-manifest="state.bridge.manifest"
          />

          <details class="layer-evidence-disclosure layer-context-disclosure">
            <summary>
              <span><ShieldCheck :size="16" />{{ t("实现证据与字段边界") }}</span>
              <small>{{ t(evidenceLabels[selected.evidenceState] || selected.evidenceState) }}</small>
              <ChevronDown :size="17" />
            </summary>
            <dl class="layer-evidence-fields">
              <div v-for="note in implementationNotes" :key="note.label">
                <dt>{{ t(note.label) }}</dt>
                <dd><ExecutionReportNote :value="note.value" /></dd>
              </div>
              <div v-if="!implementationNotes.length">
                <dt>{{ t("报告说明") }}</dt>
                <dd>{{ t("本次报告没有提供说明。") }}</dd>
              </div>
              <div>
                <dt>{{ t("独立 canonical trace") }}</dt>
                <dd>{{ t("当前网页报告包未提供") }}</dd>
              </div>
            </dl>
          </details>

          <details v-if="selected.checks.length" class="layer-evidence-disclosure">
            <summary>
              <span><ShieldCheck :size="16" />{{ t("本层验证检查") }}</span>
              <small>{{ t("{count} 项", { count: selected.checks.length }) }}</small>
              <ChevronDown :size="17" />
            </summary>
            <ul class="layer-check-list">
              <li v-for="check in selected.checks" :key="check.check_id">
                <StatusPill :value="check.status" />
                <div>
                  <strong>{{ reportLabel(check.check_id) }}</strong>
                  <ExecutionReportNote :value="check.detail" />
                  <ArtifactEvidenceLink
                    :source-path="validationCheckSource(state.bundle.validation?.checks || [], check.check_id)"
                  />
                </div>
                <small>{{ checkLabel(check.status) }}</small>
              </li>
            </ul>
          </details>

          <details v-if="selected.attribution.length" class="layer-evidence-disclosure">
            <summary>
              <span><Target :size="16" />{{ t("本层尾延迟归因") }}</span>
              <small>{{ t("{count} 项", { count: selected.attribution.length }) }}</small>
              <ChevronDown :size="17" />
            </summary>
            <ol class="layer-attribution-list">
              <li v-for="item in selected.attribution" :key="`${item.rank}-${item.component_code}`">
                <span>{{ item.rank }}</span>
                <div>
                  <strong>{{ item.component_code }}</strong>
                  <ExecutionReportNote :value="item.detail" />
                  <ArtifactEvidenceLink
                    :source-path="attributionSource(state.bundle.tail?.attribution_ranking || [], item.attribution_id)"
                  />
                </div>
                <b>{{ displayValue(item.share, "%ratio") }}</b>
              </li>
            </ol>
          </details>

          <details class="record-disclosure" :disabled="!selected.records.length">
            <summary>
              <span><Braces :size="16" />{{ t("查看结构化记录") }}</span>
              <small>{{
                selected.records.length
                  ? t("{count} 条 · 全部字段分批显示", { count: selected.records.length })
                  : t("本层没有可展开记录")
              }}</small>
              <ChevronDown :size="17" />
            </summary>
            <LayerRecordTable v-if="selected.records.length" :records="selected.records" />
          </details>
        </article>

        <details class="panel stage-panel execution-secondary-disclosure" data-help-anchor="execution-host">
          <summary class="panel-header">
            <div>
              <p class="section-kicker">{{ t("仿真执行与控制平面") }}</p>
              <span class="panel-title-with-help">
                <h2>{{ t("统一时间轴记录") }}</h2>
                <InlineHelp
                  :text="`${t('这里记录各环节在同一模拟时间线上的开始和结束。')} ${t(
                    '本页只重组当前后端报告。计数去重仅用于避免同一并列资源证据随多个网络阶段重复展示，不改变模拟结果，也不把关联证据升级为独立 trace。',
                  )}`"
                  :interactive="false"
                />
              </span>
            </div>
            <span>{{ t("{count} 个阶段", { count: result.stages.length }) }}</span>
            <TimerReset :size="20" />
            <ChevronDown :size="17" />
          </summary>
          <div class="stage-panel-body">
            <ExecutionVisualizationPanel :visualization="result.timeline" compact />
            <ol v-if="result.stages.length" class="stage-list">
              <li v-for="stage in result.stages" :key="stage.stage_id">
                <span>{{ executionLayerName(stage.subsystem) }}</span>
                <div>
                  <strong>{{ semanticField("stage_kind", stageKind(stage)).reportedLabel }}</strong>
                  <small v-if="semanticField('stage_kind', stageKind(stage)).valueDescription">
                    {{ semanticField("stage_kind", stageKind(stage)).valueDescription }}
                  </small>
                  <ExecutionReportNote :value="stage.detail" />
                </div>
                <small>{{ durationUs(stage) }} µs</small>
                <ArtifactEvidenceLink
                  :source-path="executionStageSource(state.bundle.execution_envelope?.stages || [], stage.stage_id)"
                />
              </li>
            </ol>
            <p v-else class="panel-empty-copy">{{ t("当前报告包没有 execution envelope 阶段记录。") }}</p>
          </div>
        </details>
      </section>
    </details>

    <section class="execution-support-grid">
      <details class="panel support-card execution-secondary-disclosure">
        <summary>
          <Layers3 :size="18" />
          <div>
            <strong>{{ t("资源语义汇合") }}</strong>
          </div>
          <span>{{ result.resourceConvergence ? t("已报告") : t("未报告") }}</span>
          <ChevronDown :size="17" />
        </summary>
        <div class="support-card-body">
          <template v-if="result.resourceConvergence">
            <ExecutionReportNote :value="result.resourceConvergence.summary" />
            <dl>
              <div>
                <dt>{{ t("集合通信阶段") }}</dt>
                <dd>{{ formatNumber(result.resourceConvergence.collective_phase_count, 0) }}</dd>
              </div>
              <div>
                <dt>{{ t("已汇合请求") }}</dt>
                <dd>{{ formatNumber(result.resourceConvergence.converged_request_count, 0) }}</dd>
              </div>
              <div>
                <dt>{{ t("缺失内存事件") }}</dt>
                <dd>{{ formatNumber(result.resourceConvergence.missing_memory_event_count, 0) }}</dd>
              </div>
              <div>
                <dt>{{ t("缺失设备任务") }}</dt>
                <dd>{{ formatNumber(result.resourceConvergence.missing_device_task_count, 0) }}</dd>
              </div>
            </dl>
          </template>
          <p v-else>{{ t("当前报告没有资源语义汇合摘要。") }}</p>
        </div>
      </details>
    </section>

    <details class="panel execution-runtime-disclosure" open>
      <summary class="panel-header">
        <h2>{{ t("后端运行期证据") }}</h2>
        <span>{{ t("按需读取") }}</span>
        <ChevronDown :size="17" />
      </summary>
      <RuntimeEvidencePanel
        :run-id="state.runId"
        :artifact-manifest="state.artifactManifest"
        :backend-revision="state.bridge.identity?.source_revision || state.bridge.identity?.build_revision || 'unknown'"
        :bridge-manifest="state.bridge.manifest"
      />
    </details>
    <ReportCoveragePanel section="execution_envelope" :bundle="state.bundle" />
  </div>
</template>
