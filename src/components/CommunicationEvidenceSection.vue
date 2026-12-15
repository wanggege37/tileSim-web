<script setup lang="ts">
import { vBarReveal } from "../lib/bar-reveal";
import { reportLabel } from "../lib/subsystem-labels";
import { Activity, ChevronDown, Network, ShieldCheck, Target, Waves } from "@lucide/vue";
import { computed, ref, watch } from "vue";
import ArtifactEvidenceLink from "./ArtifactEvidenceLink.vue";
import EmptyState from "./EmptyState.vue";
import InlineHelp from "./InlineHelp.vue";
import UtilizationMeasure from "./ui/UtilizationMeasure.vue";
import "../styles/workbench.css";
import RecordPager from "./ui/RecordPager.vue";
import { useRecordPage } from "./ui/useRecordPage";
import { buildFabricAnalysis } from "../features/f7-analysis";
import { useAssistantSelection } from "../features/agent-copilot-shell";
import {
  buildFabricCompositionVisualizations,
  executionLayerName,
  ExecutionVisualizationPanel,
  semanticFieldPresentation,
} from "../features/execution-inspector";
import { formatNumber, formatPercent, statusLabel } from "../lib/format";
import { useDashboard } from "../store/dashboard";
import { useI18n } from "../i18n";

const { state } = useDashboard();
const { t } = useI18n();
const analysis = computed(() =>
  buildFabricAnalysis(state.bundle.metrics, state.artifactManifest, state.inputs.topology),
);
const systemSummary = computed(() => analysis.value.summary);
const domains = computed(() => analysis.value.domains);
const requests = computed(() => analysis.value.requests);
const { page: requestPage, pages: requestPages, visibleRecords: visibleRequests } = useRecordPage(requests);
const { page: domainPage, pages: domainPages, visibleRecords: visibleDomains } = useRecordPage(domains);
const domainsOpen = ref(false);
const compositionOpen = ref(false);
const selectedDomainIndex = ref<number | null>(null);
const hasReportedHotspot = computed(() =>
  Boolean(
    systemSummary.value?.dominant_fabric_backpressure_domain_id?.trim() &&
    systemSummary.value?.dominant_fabric_backpressure_kind?.trim(),
  ),
);
const rankedDomains = computed(() =>
  domains.value
    .map((domain, index) => ({ domain, index }))
    .sort((left, right) => {
      const leftValue = left.domain.utilization_ratio;
      const rightValue = right.domain.utilization_ratio;
      const leftAvailable = typeof leftValue === "number" && Number.isFinite(leftValue);
      const rightAvailable = typeof rightValue === "number" && Number.isFinite(rightValue);
      if (leftAvailable !== rightAvailable) return leftAvailable ? -1 : 1;
      if (leftAvailable && rightAvailable && leftValue !== rightValue) return rightValue - leftValue;
      return left.index - right.index;
    }),
);
const priorityDomains = computed(() => rankedDomains.value.slice(0, 8));
const activeDomainIndex = computed(() => selectedDomainIndex.value ?? priorityDomains.value[0]?.index ?? null);
const selectedDomain = computed(() =>
  activeDomainIndex.value == null ? null : domains.value[activeDomainIndex.value] || null,
);
useAssistantSelection(() => ({
  page: "metrics",
  runId: state.runId,
  kind: "网络域",
  label: selectedDomain.value?.domain_id,
  sourcePath: selectedDomain.value?.evidence.sourcePath ?? null,
}));
watch(
  () => state.bundle.metrics,
  () => {
    domainsOpen.value = false;
    compositionOpen.value = false;
    selectedDomainIndex.value = null;
  },
);
const compositionVisualizations = computed(() => buildFabricCompositionVisualizations(state.bundle.metrics));

const domainSummary = ref<HTMLElement | null>(null);
function openAllDomains() {
  domainsOpen.value = true;
  domainSummary.value?.focus();
}

function selectDomain(index: number) {
  selectedDomainIndex.value = index;
}

function utilizationWidth(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? `${Math.max(0, Math.min(value * 100, 100))}%` : null;
}

function semanticField(field: string, value: unknown) {
  return semanticFieldPresentation(field, value);
}

function moduleBinding(value: string | undefined) {
  return value && /^S[0-9]$/.test(value) ? executionLayerName(value) : reportLabel(value) || t("不适用");
}
</script>

<template>
  <EmptyState
    v-if="!systemSummary"
    title="还没有网络与通信数据"
    description="请先打开一次包含网络指标的实验，或运行一个新实验。"
    action-label="新建实验"
    action-to="/experiment"
  />
  <div v-else class="view-stack fabric-view">
    <section class="analysis-stage fabric-stage">
      <div class="analysis-stage__primary fabric-summary" data-help-anchor="fabric-summary">
        <p class="section-kicker">{{ t("网络观测") }}</p>
        <h2>{{ t("最长通信等待") }}</h2>
        <div class="hero-measure">
          <div>
            <strong>{{ formatNumber(systemSummary.max_fabric_backpressure_delay_us) }}</strong
            ><small v-if="systemSummary.max_fabric_backpressure_delay_us != null">µs</small>
          </div>
          <span>{{ t("当前观测窗口") }}</span>
        </div>
        <dl class="fabric-stage__support">
          <div>
            <dt>
              <span>{{ t("通信资源占用") }}</span>
              <InlineHelp :text="t('所有活跃通信范围的总体占用')" />
            </dt>
            <dd>
              <UtilizationMeasure
                :value="systemSummary.fabric_utilization_ratio"
                :text="formatPercent(systemSummary.fabric_utilization_ratio)"
              />
            </dd>
          </div>
          <div>
            <dt>
              <span>{{ t("通信范围数量") }}</span>
              <InlineHelp :text="t('本次实验涉及的通信范围')" />
            </dt>
            <dd>
              {{ systemSummary.fabric_domain_utilization == null ? t("未报告") : formatNumber(domains.length, 0) }}
            </dd>
          </div>
        </dl>
      </div>
      <article class="analysis-stage__secondary fabric-hotspot-panel" data-help-anchor="fabric-hotspot">
        <header class="panel-header panel-header--row">
          <div>
            <h2>
              {{ t(hasReportedHotspot ? "当前主要通信瓶颈" : "主要通信瓶颈信息不完整") }}
              <InlineHelp
                v-if="!hasReportedHotspot"
                :text="t('主导域或延迟类型未报告；请查看逐域指标，不按利用率猜测瓶颈。')"
              />
            </h2>
          </div>
          <ArtifactEvidenceLink source-path="metrics:/system_summary" />
        </header>
        <dl class="fabric-hotspot-grid">
          <div>
            <dt><Target :size="14" />{{ t("主导域") }}</dt>
            <dd>{{ systemSummary?.dominant_fabric_backpressure_domain_id || t("缺失") }}</dd>
          </div>
          <div>
            <dt>{{ t("主导延迟") }}</dt>
            <dd>{{ statusLabel(systemSummary?.dominant_fabric_backpressure_kind) }}</dd>
          </div>
          <div>
            <dt>{{ t("背压事件") }}</dt>
            <dd>{{ formatNumber(systemSummary?.fabric_backpressure_event_count, 0) }}</dd>
          </div>
        </dl>
      </article>
    </section>

    <section v-if="priorityDomains.length" class="fabric-priority-layout" data-help-anchor="fabric-priority">
      <article class="panel fabric-priority-panel">
        <header class="panel-header">
          <div>
            <h2>{{ t("通信域利用率排序") }}</h2>
            <p>{{ t("按利用率降序排列。瓶颈由后端报告标记。") }}</p>
          </div>
          <span class="panel-count">{{
            t("{shown}/{total} 个域", { shown: priorityDomains.length, total: domains.length })
          }}</span>
        </header>
        <div class="fabric-priority-list" role="group" :aria-label="t('通信域利用率排序')">
          <button
            v-for="({ domain, index }, rank) in priorityDomains"
            :key="`${domain.domain_id}-${index}`"
            type="button"
            class="fabric-priority-row"
            :class="{ 'fabric-priority-row--selected': activeDomainIndex === index }"
            aria-controls="fabric-selected-domain"
            :aria-pressed="activeDomainIndex === index"
            @click="selectDomain(index)"
          >
            <span class="fabric-priority-row__rank">{{ rank + 1 }}</span>
            <span class="fabric-priority-row__name">
              <strong :title="domain.domain_id">{{ domain.domain_id }}</strong>
            </span>
            <UtilizationMeasure
              class="fabric-priority-row__measure"
              :value="domain.utilization_ratio"
              :text="formatPercent(domain.utilization_ratio)"
            />
          </button>
        </div>
        <a
          class="text-button fabric-priority-panel__details"
          href="#fabric-all-domains"
          @click.prevent="openAllDomains"
          >{{ t("查看全部通信域详情") }}</a
        >
      </article>

      <article
        v-if="selectedDomain"
        id="fabric-selected-domain"
        class="panel fabric-domain-inspector"
        data-help-anchor="fabric-domain-inspector"
      >
        <header class="panel-header panel-header--row">
          <div>
            <p class="section-kicker">{{ t("当前选择") }}</p>
            <h2>{{ selectedDomain.domain_id }}</h2>
          </div>
          <ArtifactEvidenceLink
            v-if="selectedDomain.evidence.sourcePath"
            :source-path="selectedDomain.evidence.sourcePath"
          />
        </header>
        <div class="fabric-domain-inspector__headline">
          <span>{{ t("利用率") }}</span>
          <strong>{{ formatPercent(selectedDomain.utilization_ratio) }}</strong>
        </div>
        <dl class="fabric-domain-inspector__metrics">
          <div>
            <dt>{{ t("队列延迟") }}</dt>
            <dd>
              {{
                selectedDomain.queue_delay_us == null
                  ? t("未报告")
                  : `${formatNumber(selectedDomain.queue_delay_us)} µs`
              }}
            </dd>
          </div>
          <div>
            <dt>{{ t("拥塞延迟") }}</dt>
            <dd>
              {{
                selectedDomain.congestion_delay_us == null
                  ? t("未报告")
                  : `${formatNumber(selectedDomain.congestion_delay_us)} µs`
              }}
            </dd>
          </div>
          <div>
            <dt>{{ t("运行时间") }}</dt>
            <dd>
              {{ selectedDomain.runtime_us == null ? t("未报告") : `${formatNumber(selectedDomain.runtime_us)} µs` }}
            </dd>
          </div>
          <div>
            <dt>{{ t("执行记录") }}</dt>
            <dd>{{ formatNumber(selectedDomain.record_count, 0) }}</dd>
          </div>
        </dl>
        <div v-if="selectedDomain.topologyDomain" class="fabric-domain-inspector__topology">
          <span>{{ t("拓扑域") }}</span>
          <strong
            >{{ selectedDomain.topologyDomain.domain_type }} / {{ selectedDomain.topologyDomain.domain_kind }}</strong
          >
          <ArtifactEvidenceLink
            v-if="selectedDomain.topologyEvidence.sourcePath"
            :source-path="selectedDomain.topologyEvidence.sourcePath"
            label="Topology 证据"
          />
        </div>
        <small v-else class="domain-topology-status">
          {{ semanticField("availability", selectedDomain.topologyAvailability).valueLabel }}
        </small>
      </article>
    </section>

    <details
      class="panel fabric-visualization-disclosure"
      :open="compositionOpen"
      @toggle="compositionOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary class="panel-header">
        <div>
          <h2>{{ t("通信时间构成") }}</h2>
        </div>
        <ChevronDown :size="17" />
      </summary>
      <section v-if="compositionOpen" class="analysis-visualization-stack" :aria-label="t('通信时间构成图')">
        <ExecutionVisualizationPanel
          v-for="visualization in compositionVisualizations"
          :key="visualization.id"
          :visualization="visualization"
          show-boundary
        />
      </section>
    </details>

    <details class="panel fabric-contract-strip">
      <summary>
        <ShieldCheck :size="18" />
        <div>
          <strong>{{ t("专业证据与契约信息") }}</strong>
          <InlineHelp :text="t('需要审计或排查问题时，再查看 Schema、SHA-256 和精确证据链接。')" :interactive="false" />
        </div>
        <span>{{ t("按需查看") }}</span>
        <ChevronDown :size="17" />
      </summary>
      <dl>
        <div>
          <dt>{{ t("观测窗口") }}</dt>
          <dd>
            {{
              systemSummary.fabric_observation_window_ps == null
                ? t("未报告")
                : `${formatNumber(systemSummary.fabric_observation_window_ps)} ps`
            }}
          </dd>
        </div>
        <div>
          <dt>contract</dt>
          <dd>
            <strong>{{ semanticField("availability", analysis.artifactAvailability).valueLabel }}</strong>
            <small v-if="semanticField('availability', analysis.artifactAvailability).valueDescription">
              {{ semanticField("availability", analysis.artifactAvailability).valueDescription }}
            </small>
          </dd>
        </div>
        <div>
          <dt>schema</dt>
          <dd>{{ analysis.artifactEvidence.schemaIdentity || t("缺失") }}</dd>
        </div>
        <div>
          <dt>SHA-256</dt>
          <dd>{{ analysis.artifactEvidence.sha256 || t("缺失") }}</dd>
        </div>
      </dl>
    </details>

    <details
      v-if="domains.length"
      class="panel fabric-domain-disclosure"
      data-help-anchor="fabric-domains"
      :open="domainsOpen"
      @toggle="domainsOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary id="fabric-all-domains" ref="domainSummary">
        <div>
          <small>{{ t("专业详情") }}</small>
          <strong>{{ t("通信范围与证据详情") }}</strong>
        </div>
        <span>{{ t("{count} 个范围", { count: domains.length }) }}</span>
        <ChevronDown :size="17" />
      </summary>
      <section v-if="domainsOpen" class="domain-grid">
        <article
          v-for="(domain, domainIndex) in visibleDomains"
          :key="`${domain.domain_id}-${domainIndex}`"
          class="domain-card"
        >
          <header>
            <div class="domain-icon"><Network :size="19" /></div>
            <div>
              <small>{{ t("通信域") }}</small>
              <h2>{{ domain.domain_id }}</h2>
            </div>
            <strong>{{ formatPercent(domain.utilization_ratio) }}</strong>
          </header>
          <div class="utilization-track">
            <span
              v-if="utilizationWidth(domain.utilization_ratio)"
              v-bar-reveal
              :style="{ width: utilizationWidth(domain.utilization_ratio)! }"
            ></span>
          </div>
          <dl>
            <div>
              <dt><Activity :size="14" />{{ t("执行记录") }}</dt>
              <dd>{{ formatNumber(domain.record_count, 0) }}</dd>
            </div>
            <div>
              <dt><Waves :size="14" />{{ t("队列延迟") }}</dt>
              <dd>{{ formatNumber(domain.queue_delay_us) }} µs</dd>
            </div>
            <div>
              <dt>{{ t("拥塞延迟") }}</dt>
              <dd>{{ formatNumber(domain.congestion_delay_us) }} µs</dd>
            </div>
            <div>
              <dt>{{ t("运行时间") }}</dt>
              <dd>{{ formatNumber(domain.runtime_us) }} µs</dd>
            </div>
          </dl>
          <div class="domain-evidence-row">
            <ArtifactEvidenceLink v-if="domain.evidence.sourcePath" :source-path="domain.evidence.sourcePath" />
            <small v-else>
              {{ semanticField("availability", domain.availability).valueLabel }}
            </small>
          </div>
          <section v-if="domain.topologyDomain" class="domain-topology-contract">
            <header>
              <strong>{{ t("拓扑域") }}</strong>
              <span>{{ domain.topologyDomain.domain_type }} / {{ domain.topologyDomain.domain_kind }}</span>
            </header>
            <dl>
              <div>
                <dt>{{ t("模块绑定") }}</dt>
                <dd>
                  {{ moduleBinding(domain.topologyDomain.module_binding) }}
                  <code v-if="domain.topologyDomain.module_binding">{{ domain.topologyDomain.module_binding }}</code>
                </dd>
              </div>
              <div>
                <dt>{{ t("成员设备") }}</dt>
                <dd>{{ domain.topologyDomain.member_devices?.join(", ") || t("未报告") }}</dd>
              </div>
            </dl>
            <ArtifactEvidenceLink
              v-if="domain.topologyEvidence.sourcePath"
              :source-path="domain.topologyEvidence.sourcePath"
              label="Topology 证据"
            />
          </section>
          <small v-else class="domain-topology-status">
            {{ semanticField("availability", domain.topologyAvailability).valueLabel }}
          </small>
        </article>
      </section>
      <RecordPager v-if="domainsOpen" v-model:page="domainPage" :pages="domainPages" :label="t('通信范围详情分页')" />
    </details>

    <article class="panel fabric-domain-table-disclosure">
      <header class="panel-header">
        <div>
          <h2>{{ t("通信范围明细") }}</h2>
          <small>{{ t("记录数、利用率、延迟与证据") }}</small>
        </div>
      </header>
      <div class="table-wrap fabric-table-scroll" role="region" :aria-label="t('通信范围明细')" tabindex="0">
        <table class="fabric-domain-table">
          <thead>
            <tr>
              <th>{{ t("域") }}</th>
              <th class="numeric">{{ t("记录数") }}</th>
              <th class="numeric">{{ t("利用率") }}</th>
              <th class="numeric">{{ t("队列延迟") }}</th>
              <th class="numeric">{{ t("拥塞延迟") }}</th>
              <th class="numeric">{{ t("运行时间") }}</th>
              <th>{{ t("证据") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(domain, domainIndex) in visibleDomains" :key="`${domain.domain_id}-${domainIndex}`">
              <td>
                <strong>{{ domain.domain_id }}</strong>
              </td>
              <td class="numeric">{{ formatNumber(domain.record_count, 0) }}</td>
              <td class="numeric">{{ formatPercent(domain.utilization_ratio) }}</td>
              <td class="numeric">{{ formatNumber(domain.queue_delay_us) }} µs</td>
              <td class="numeric">{{ formatNumber(domain.congestion_delay_us) }} µs</td>
              <td class="numeric">{{ formatNumber(domain.runtime_us) }} µs</td>
              <td>
                <ArtifactEvidenceLink
                  v-if="domain.evidence.sourcePath"
                  :source-path="domain.evidence.sourcePath"
                /><small v-else>
                  {{ semanticField("availability", domain.availability).valueLabel }}
                </small>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <RecordPager v-model:page="domainPage" :pages="domainPages" :label="t('通信范围明细分页')" />
    </article>

    <details class="panel fabric-request-disclosure" data-help-anchor="fabric-requests" open>
      <summary class="panel-header panel-header--row">
        <div>
          <h2>{{ t("请求级通信贡献") }}</h2>
          <small>{{ t("按请求查看主导域与阶段") }}</small>
        </div>
        <div class="panel-count">{{ t("{count} 个请求", { count: requests.length }) }}</div>
        <ChevronDown :size="17" />
      </summary>
      <div
        v-if="requests.length"
        class="table-wrap fabric-table-scroll"
        role="region"
        :aria-label="t('请求级 Fabric contribution')"
        tabindex="0"
      >
        <table class="fabric-request-table">
          <thead>
            <tr>
              <th>request_id</th>
              <th class="numeric">{{ t("记录数") }}</th>
              <th class="numeric">{{ t("队列延迟") }}</th>
              <th class="numeric">{{ t("拥塞延迟") }}</th>
              <th class="numeric">{{ t("运行时间") }}</th>
              <th>{{ t("主导域 / 类型") }}</th>
              <th>{{ t("主导 phase / collective") }}</th>
              <th>{{ t("证据") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(request, requestIndex) in visibleRequests" :key="`${request.request_id}-${requestIndex}`">
              <td>
                <code>{{ request.request_id || t("缺失") }}</code>
              </td>
              <td class="numeric">{{ formatNumber(request.record_count, 0) }}</td>
              <td class="numeric">{{ formatNumber(request.queue_delay_us) }} µs</td>
              <td class="numeric">{{ formatNumber(request.congestion_delay_us) }} µs</td>
              <td class="numeric">{{ formatNumber(request.runtime_us) }} µs</td>
              <td>
                <strong>{{ request.dominant_domain_id || t("缺失") }}</strong>
                <small>{{ statusLabel(request.dominant_delay_kind) }}</small>
              </td>
              <td>
                <strong>{{ request.dominant_phase_id || t("缺失") }}</strong>
                <small>{{ request.dominant_collective_id || t("不适用") }}</small>
              </td>
              <td>
                <span class="fabric-evidence-actions">
                  <ArtifactEvidenceLink
                    v-if="request.evidence.sourcePath"
                    :source-path="request.evidence.sourcePath"
                    label="request 证据"
                  />
                  <ArtifactEvidenceLink
                    v-if="request.dominantPhaseEvidence.sourcePath"
                    :source-path="request.dominantPhaseEvidence.sourcePath"
                    label="phase 证据"
                  />
                  <small v-if="!request.evidence.sourcePath">
                    {{ semanticField("availability", request.availability).valueLabel }}
                  </small>
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="panel-empty-copy">{{ t("没有 request_fabric_contributions") }}</p>
      <RecordPager v-model:page="requestPage" :pages="requestPages" :label="t('请求通信贡献分页')" />
    </details>

    <section
      class="design-scope-banner fabric-topology-gap"
      :class="{ 'fabric-topology-gap--available': analysis.topologyJoinAvailability === 'available' }"
    >
      <Network :size="19" />
      <div>
        <strong v-if="analysis.topologyJoinAvailability === 'available'">
          {{ t("Topology → metrics domain：正式契约已验证") }}
        </strong>
        <strong v-else>{{ t("Topology → metrics domain：不可用") }}</strong>
        <p v-if="analysis.topologyJoinAvailability === 'available'">
          {{
            t(
              "metrics 的 topology_domain_ref 已按 run、schema、subject ID 与精确 JSON Pointer 连接到 topology artifact。",
            )
          }}
        </p>
        <p v-else>
          {{
            t("没有通过正式 topology EvidenceRef 校验；页面不会按同名 domain_id、数组位置或文本建立跨 artifact 导航。")
          }}
        </p>
      </div>
      <span>
        {{ semanticField("availability", analysis.topologyJoinAvailability).valueLabel }}
      </span>
    </section>
  </div>
</template>
