<script setup lang="ts">
import { WorkloadEvidence } from "../features/run-evidence";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  FileJson,
  Play,
  Timer,
  Gauge,
  ListChecks,
  ShieldCheck,
  Workflow,
  ChartNoAxesCombined,
  History,
  Activity,
  Network,
  ScanLine,
  Info,
  TriangleAlert,
} from "@lucide/vue";
import SiliconArt from "../components/ui/SiliconArt.vue";
import OverviewConfidence from "../components/OverviewConfidence.vue";
import OverviewAttribution from "../components/OverviewAttribution.vue";
import StatCard from "../components/StatCard.vue";
import OverviewRunState from "../components/OverviewRunState.vue";
import EvidenceStrip from "../components/EvidenceStrip.vue";
import { reportLabel } from "../lib/subsystem-labels";
import { executionLayerName } from "../features/execution-inspector";
import { reportKinds } from "../lib/reports";
import StatusPill from "../components/StatusPill.vue";
import InlineHelp from "../components/InlineHelp.vue";
import UtilizationMeasure from "../components/ui/UtilizationMeasure.vue";
import ArtifactEvidenceLink from "../components/ArtifactEvidenceLink.vue";
import "../styles/workbench.css";
import { computed, ref } from "vue";
import { formatNumber, formatPercent } from "../lib/format";
import { rawArtifactUrl } from "../features/inspect-artifact";
import { useDashboard } from "../store/dashboard";
import { backendVersion } from "../lib/run-version";
import { useI18n } from "../i18n";
import type { LosslessInteger, SourcedValue } from "../contracts/report-model";
import {
  availabilityDescription,
  availabilityLabel,
  AvailabilityBadge,
  buildRunVerdict,
  ReportCoveragePanel,
} from "../features/report-coverage";
import { useResultPageAccess } from "../features/result-surface";

const { state, dashboardView, setView } = useDashboard();
const { access, operator, source, sources } = useResultPageAccess(state);
const { t } = useI18n();
const kernelShape = computed(() => {
  const parameters = source.value?.parameters;
  if (!parameters || parameters.M == null || parameters.N == null || parameters.K == null) return "";
  return `${parameters.M}×${parameters.N}×${parameters.K}`;
});
const replacementSummary = computed(() => {
  const rows = sources.value;
  if (!rows.length) return { value: t("未报告"), hint: t("这次运行没有替换来源摘要") };
  if (rows.length === 1) {
    return {
      value: rows[0]?.selection_id || t("未报告"),
      hint: kernelShape.value || rows[0]?.cost_scope || t("单步替换"),
    };
  }
  const ids = rows.map((row) => row.selection_id).filter(Boolean);
  return {
    value: t("{count} 处替换", { count: rows.length }),
    hint: ids.length ? ids.join(" · ") : t("多步替换"),
  };
});
const networkSummary = computed(() => state.bundle.metrics?.system_summary);
const previewDomains = computed(() => networkSummary.value?.fabric_domain_utilization?.slice(0, 6) || []);
const networkMetrics = [
  { field: "utilization_ratio", label: "利用率" },
  { field: "queue_delay_us", label: "队列延迟" },
  { field: "congestion_delay_us", label: "拥塞延迟" },
] as const;
const networkField = ref<(typeof networkMetrics)[number]["field"]>("utilization_ratio");
const showUtilization = computed(() => networkField.value === "utilization_ratio");
const domainScale = computed(() => {
  if (showUtilization.value) return 1;
  const delays = previewDomains.value
    .map((domain) => domain[networkField.value])
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return Math.max(0, ...delays);
});
function barLength(value?: number) {
  if (value == null || !Number.isFinite(value) || value < 0 || value > domainScale.value) return null;
  return value === 0 ? 0 : value / domainScale.value;
}
function domainValue(value?: number) {
  if (showUtilization.value) return formatPercent(value);
  const formatted = formatNumber(value);
  return formatted === "—" ? formatted : formatted + " µs";
}
const attribution = computed(() => (operator.value ? [] : (state.bundle.tail?.attribution_ranking?.slice(0, 5) ?? [])));
const runSummary = computed(() => state.bundle.run?.summary);
const runVerdict = computed(() => buildRunVerdict(state.bundle));
const selectedRun = computed(() => state.history.runs.find((run) => run.run_id === state.runId));
const hasReports = computed(() => reportKinds.some((kind) => state.bundle[kind] != null));
const experimentTitle = computed(() => {
  if (state.runId) return state.runName || state.runId;
  const trace = state.bundle.run?.summary?.trace_name;
  if (trace && state.isDemo) return t("推理服务仿真");
  if (trace) return reportLabel(trace);
  if (state.isDemo || !state.runName || ["内置示例", "导入报告"].includes(state.runName)) return t("运行摘要");
  return state.runName === "导入的报告组合" ? t("导入的报告组合") : state.runName;
});
const failedRun = computed(() => (selectedRun.value?.status === "failed" ? selectedRun.value : null));

/**
 * C0-7: the availability of a value is one of five distinct states, never
 * collapsed into a shared "—" or "not applicable" placeholder.
 */
function stateText(metric: SourcedValue<number | LosslessInteger>, format: (value: unknown) => string): string {
  return metric.availability === "available" ? format(metric.value) : availabilityLabel(metric.availability);
}

function stateHint(metric: SourcedValue<number | LosslessInteger>, fallback: string): string {
  return metric.availability === "available" ? fallback : availabilityDescription(metric.availability);
}

function metricTone(metric: SourcedValue<number | LosslessInteger>) {
  return metric.availability === "available" ? "accent" : "muted";
}

function countText(value: unknown) {
  return formatNumber(value, 0);
}

const artifactCopy: Record<string, [string, string]> = {
  "input-runtime-trace": ["Runtime trace", "输入"],
  "input-topology": ["Fabric topology", "输入"],
  "input-design-space-candidates": ["Design-space candidates", "输入"],
  "run-result": ["Run result", "结果"],
  metrics: ["Metrics", "结果"],
  validation: ["Validation", "证据"],
  "tail-cause-chain": ["Tail cause chain", "证据"],
  "execution-envelope": ["Execution envelope", "事件"],
  "design-space": ["Design space", "结果"],
};
const artifacts = computed(() =>
  (state.artifactManifest?.artifacts || []).map((entry) => ({
    id: entry.artifact_id,
    label: artifactCopy[entry.artifact_id]?.[0] || entry.file_name,
    kind: artifactCopy[entry.artifact_id]?.[1] || "工件",
    bytes: entry.bytes,
  })),
);
const primarySubsystemName = computed(() => {
  const subsystem = state.bundle.run?.bottleneck_report?.primary_subsystem;
  return subsystem ? executionLayerName(subsystem) : t("未报告");
});
const demoSummary = computed(() => {
  if (!state.isDemo) return "";
  const { runtime_event_count, fabric_record_count } = runSummary.value ?? {};
  return [
    runtime_event_count != null && t("{value} 条调度记录", { value: countText(runtime_event_count) }),
    fabric_record_count != null && t("{value} 条网络记录", { value: countText(fabric_record_count) }),
  ]
    .filter(Boolean)
    .join(" · ");
});
</script>

<template>
  <div class="view-stack overview-view">
    <OverviewRunState
      v-if="failedRun || !hasReports"
      :run-id="state.runId"
      :failure="failedRun"
      @configure="setView('experiment')"
    />
    <template v-if="hasReports">
      <section class="overview-stage" data-help-anchor="overview-status">
        <div class="overview-lead">
          <div class="overview-banner">
            <SiliconArt :play-label="t('播放芯片动画')" :pause-label="t('暂停芯片动画')" />
            <div class="overview-lead__status">
              <span><Activity :size="15" />{{ t(state.isDemo ? "示例数据 · 未执行" : "当前实验") }}</span>
            </div>
            <h2>{{ experimentTitle }}</h2>
            <WorkloadEvidence
              v-if="
                state.runId && state.artifactManifest?.artifacts?.some((row) => row.artifact_id === 'workload-evidence')
              "
              compact
              :run-id="state.runId"
              :manifest="state.artifactManifest"
              :backend="backendVersion(selectedRun)"
            />
            <small v-if="state.runId"
              >{{ t("后端版本") }} · {{ backendVersion(selectedRun).slice(0, 10) || t("版本未知") }}</small
            >
            <article
              v-if="state.bundle.run?.bottleneck_report"
              class="finding-panel"
              data-help-anchor="overview-finding"
            >
              <p><TriangleAlert :size="15" />{{ t("主要瓶颈 · 后端报告") }}</p>
              <h3>{{ primarySubsystemName }}</h3>
            </article>
            <article v-else class="finding-panel" data-help-anchor="overview-finding">
              <h3 v-if="demoSummary"><ScanLine :size="16" />{{ demoSummary }}</h3>
              <h3 v-else><Info :size="15" />{{ t("未提供瓶颈报告") }}</h3>
            </article>
          </div>
          <div class="overview-actions" :class="{ 'with-config': !state.bundle.run?.bottleneck_report && !failedRun }">
            <button
              v-if="!state.bundle.run?.bottleneck_report && !failedRun"
              class="button button--primary"
              @click="setView('experiment')"
            >
              <Play :size="15" fill="currentColor" />{{ t("配置新实验") }}
            </button>
            <details class="overview-report-details">
              <summary
                class="button"
                :class="state.bundle.run?.bottleneck_report && !failedRun ? 'button--primary' : 'button--secondary'"
              >
                {{ t("报告详情") }}<ChevronDown :size="14" />
              </summary>
              <div class="overview-detail-body">
                <div class="overview-report-status">
                  <span>{{ t("报告状态") }}</span>
                  <StatusPill :value="failedRun ? 'failed' : dashboardView.overview.status.value || 'unknown'" />
                </div>
                <p v-if="state.isDemo && !state.bundle.run?.bottleneck_report" class="overview-report-details__section">
                  {{ t("未提供瓶颈报告") }}
                </p>
                <div v-if="state.bundle.run?.bottleneck_report" class="overview-report-details__section">
                  <strong>{{ reportLabel(state.bundle.run.bottleneck_report.title) }}</strong>
                  <p>{{ reportLabel(state.bundle.run.bottleneck_report.detail) }}</p>
                </div>
                <p v-if="dashboardView.overview.claimSummary.value" class="overview-report-details__scope">
                  {{ reportLabel(dashboardView.overview.claimSummary.value) }}
                </p>
                <div v-if="runVerdict" class="run-verdict" data-help-anchor="overview-verdict">
                  <h3>{{ t("后端结论") }}</h3>
                  <dl>
                    <div>
                      <dt>{{ t("报告原因") }}</dt>
                      <dd>
                        <span v-if="runVerdict.cause.text !== null" class="run-verdict__text">{{
                          reportLabel(runVerdict.cause.text)
                        }}</span>
                        <AvailabilityBadge v-else :availability="runVerdict.cause.availability" />
                        <ArtifactEvidenceLink :source-path="runVerdict.cause.sourcePaths[0]" />
                      </dd>
                    </div>
                    <div>
                      <dt>{{ t("建议下一步") }}</dt>
                      <dd>
                        <span v-if="runVerdict.nextAction.text !== null" class="run-verdict__text">{{
                          reportLabel(runVerdict.nextAction.text)
                        }}</span>
                        <AvailabilityBadge v-else :availability="runVerdict.nextAction.availability" />
                        <ArtifactEvidenceLink :source-path="runVerdict.nextAction.sourcePaths[0]" />
                      </dd>
                    </div>
                  </dl>
                </div>
                <EvidenceStrip compact />
              </div>
            </details>
          </div>
        </div>
        <div class="overview-stat-line" data-help-anchor="overview-metrics">
          <div class="hero-measure" :data-availability="dashboardView.overview.endToEndLatencyUs.availability">
            <span class="hero-measure__label"><Timer :size="17" />{{ t("报告模拟时长") }}</span>
            <div>
              <strong>{{ stateText(dashboardView.overview.endToEndLatencyUs, formatNumber) }}</strong>
              <small v-if="dashboardView.overview.endToEndLatencyUs.availability === 'available'">µs</small>
            </div>
          </div>
          <StatCard
            v-if="operator"
            :label="t('替换来源')"
            :value="replacementSummary.value"
            :hint="replacementSummary.hint"
            ><template #icon><Workflow :size="17" /></template
          ></StatCard>
          <StatCard
            v-else
            :label="t('吞吐')"
            :value="stateText(dashboardView.overview.throughputRequestsPerSecond, formatNumber)"
            :unit="dashboardView.overview.throughputRequestsPerSecond.availability === 'available' ? 'req/s' : ''"
            :hint="stateHint(dashboardView.overview.throughputRequestsPerSecond, '')"
            :tone="metricTone(dashboardView.overview.throughputRequestsPerSecond)"
            ><template #icon><Gauge :size="17" /></template
          ></StatCard>
          <StatCard
            :label="t('已完成请求 / 总请求')"
            :value="`${stateText(dashboardView.overview.completedRequestCount, countText)} / ${stateText(dashboardView.overview.requestCount, countText)}`"
            :tone="metricTone(dashboardView.overview.completedRequestCount)"
            ><template #icon><ListChecks :size="17" /></template
          ></StatCard>
          <StatCard
            :label="t('验证字段覆盖度')"
            :value="stateText(dashboardView.overview.validationCompleteness, (value) => formatPercent(value))"
            :hint="stateHint(dashboardView.overview.validationCompleteness, t('字段覆盖，非准确率'))"
            :tone="metricTone(dashboardView.overview.validationCompleteness)"
            ><template #icon><ShieldCheck :size="17" /></template
          ></StatCard>
        </div>
        <OverviewConfidence v-if="state.bundle.validation" :key="state.bundle.validation.report_id" />
      </section>

      <div v-if="!operator" class="overview-support" :class="{ 'overview-support--split': attribution.length }">
        <article class="overview-network-observation">
          <header class="overview-chart-heading">
            <h2>
              <Network :size="18" />{{ t("通信域观测") }}
              <InlineHelp
                :text="
                  t(
                    '按报告顺序显示前 {count} 个域。利用率按 0–100% 显示，延迟条以当前指标的预览最大值为上限。延迟沿用报告字段，不相加解释为请求耗时。',
                    {
                      count: previewDomains.length,
                    },
                  )
                "
              />
            </h2>
            <div v-if="previewDomains.length" class="domain-switch" role="group" :aria-label="t('通信域观测')">
              <button
                v-for="metric in networkMetrics"
                :key="metric.field"
                type="button"
                :aria-pressed="networkField === metric.field"
                @click="networkField = metric.field"
              >
                {{ t(metric.label) }}
              </button>
            </div>
          </header>
          <template v-if="previewDomains.length">
            <div
              class="overview-domain-summary"
              :class="{ 'is-delay': !showUtilization }"
              role="list"
              :aria-label="showUtilization ? t('通信域利用率摘要') : t('通信域延迟对比')"
            >
              <div
                v-for="(domain, index) in previewDomains"
                :key="`${domain.domain_id}-${index}`"
                class="overview-domain-summary__item"
                role="listitem"
              >
                <strong class="overview-domain-summary__name" :title="domain.domain_id">{{
                  domain.domain_id || t("未报告")
                }}</strong>
                <UtilizationMeasure
                  :key="networkField"
                  :value="barLength(domain[networkField])"
                  :text="domainValue(domain[networkField])"
                />
              </div>
            </div>
            <details class="overview-network-details">
              <summary>
                <span>{{
                  t("查看预览明细（{shown}/{total} 个域）", {
                    shown: previewDomains.length,
                    total: networkSummary?.fabric_domain_utilization?.length ?? 0,
                  })
                }}</span>
                <ChevronDown :size="15" aria-hidden="true" />
              </summary>
              <div class="table-wrap overview-network-scroll" role="region" :aria-label="t('通信域观测')" tabindex="0">
                <table class="overview-network-table">
                  <thead>
                    <tr>
                      <th scope="col">{{ t("域") }}</th>
                      <th scope="col">{{ t("利用率") }}<small>0–100%</small></th>
                      <th scope="col" class="numeric">{{ t("队列延迟") }}<small>µs</small></th>
                      <th scope="col" class="numeric">{{ t("拥塞延迟") }}<small>µs</small></th>
                    </tr>
                  </thead>
                  <tbody class="overview-domain-list">
                    <tr v-for="(domain, index) in previewDomains" :key="`${domain.domain_id}-${index}`">
                      <th scope="row">{{ domain.domain_id }}</th>
                      <td>
                        <UtilizationMeasure
                          :value="domain.utilization_ratio"
                          :text="formatPercent(domain.utilization_ratio)"
                        />
                      </td>
                      <td class="numeric">{{ formatNumber(domain.queue_delay_us) }}</td>
                      <td class="numeric">{{ formatNumber(domain.congestion_delay_us) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </details>
          </template>
          <div v-else class="overview-network-empty">
            <p>{{ t("尚无通信域占用记录") }}</p>
            <span>{{ t("当前报告未提供逐域占用，不以请求数或总时长推算。") }}</span>
          </div>
        </article>

        <OverviewAttribution
          v-if="attribution.length"
          :key="state.bundle.tail?.report_id"
          :entries="attribution"
          :subject="state.bundle.tail?.explained_entity?.id"
        />
      </div>
      <aside
        v-if="access.execution?.enabled || access.metrics?.enabled || state.isDemo"
        class="overview-analysis"
        :aria-label="t('分析路径')"
      >
        <h2>{{ t("分析路径") }}</h2>
        <nav class="overview-analysis-index" :aria-label="t('分析路径')" data-help-anchor="overview-actions">
          <button v-if="access.execution?.enabled !== false" class="button" @click="setView('execution')">
            <Workflow :size="17" />{{ t("查看执行与资源") }}<ArrowUpRight :size="15" />
          </button>
          <button v-if="access.metrics?.enabled !== false" class="button" @click="setView('metrics')">
            <ChartNoAxesCombined :size="17" />{{ t("查看性能与瓶颈") }}<ArrowUpRight :size="15" />
          </button>
          <button v-if="state.isDemo" class="button" @click="setView('history')">
            <History :size="17" />{{ t("打开已有运行") }}<ArrowUpRight :size="15" />
          </button>
        </nav>
      </aside>
    </template>

    <details v-if="state.runId && artifacts.length" class="artifact-disclosure">
      <summary>
        <span
          ><FileJson :size="18" /><span
            ><strong>{{ t("原始工件") }}</strong></span
          ></span
        >
        <span>{{ artifacts.length }} {{ t("个文件") }} <ChevronDown :size="16" /></span>
      </summary>
      <div class="artifact-grid artifact-grid--disclosed">
        <a
          v-for="artifact in artifacts"
          :key="artifact.id"
          :href="rawArtifactUrl(state.runId, artifact.id)"
          target="_blank"
          rel="noopener"
          class="artifact-link"
        >
          <FileJson :size="18" /><span
            ><strong>{{ artifact.label }}</strong
            ><small>{{ t(artifact.kind) }} · {{ formatNumber(artifact.bytes, 0) }} bytes</small></span
          ><ArrowRight :size="15" />
        </a>
      </div>
    </details>

    <ReportCoveragePanel v-if="state.bundle.run" section="run" :bundle="state.bundle" />
  </div>
</template>
