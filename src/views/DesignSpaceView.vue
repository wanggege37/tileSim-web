<script setup lang="ts">
import { reportLabel, subsystemLabel } from "../lib/subsystem-labels";
import { ArrowRight, ChevronDown, GitCompareArrows, Layers3, Route } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";
import ArtifactEvidenceLink from "../components/ArtifactEvidenceLink.vue";
import EmptyState from "../components/EmptyState.vue";
import InlineHelp from "../components/InlineHelp.vue";
import StatusPill from "../components/StatusPill.vue";
import { formatNumber, statusLabel } from "../lib/format";
import { useDashboard } from "../store/dashboard";
import {
  buildDesignSpaceAnalysis,
  buildF7Capabilities,
  createDesignSpacePresentation,
  unresolvedCandidateKnobs,
} from "../features/f7-analysis";
import { buildDesignSpaceVisualization, ExecutionVisualizationPanel } from "../features/execution-inspector";
import { useI18n } from "../i18n";

const { state } = useDashboard();
const { t } = useI18n();
const report = computed(() => state.bundle.design_space);
const candidates = computed(() => report.value?.candidates || report.value?.ranking || []);
const formalAnalysis = computed(() => buildDesignSpaceAnalysis(report.value, state.artifactManifest));
const f7Capabilities = computed(() =>
  buildF7Capabilities(report.value, state.artifactManifest, state.bundle.metrics, state.inputs.topology),
);
const unresolvedKnobs = computed(() => unresolvedCandidateKnobs(candidates.value));
const candidateVisualization = computed(() =>
  buildDesignSpaceVisualization(
    report.value,
    (candidateIndex, objectiveIndex) =>
      formalAnalysis.value.candidates[candidateIndex]?.objectiveReferences[objectiveIndex]?.sourcePath || null,
    (candidateIndex) => formalAnalysis.value.candidates[candidateIndex]?.evidence.sourcePath || null,
  ),
);
const { rankDelta, metricValue, boundRange, candidateKnobEntries, candidateLinks, capabilityTitle, capabilityDetail } =
  createDesignSpacePresentation(t);

const selection = ref<{ index: number; id: string } | null>(null);
const selectedIndex = computed(() => {
  const current = selection.value;
  return current && candidates.value[current.index]?.candidate_id === current.id ? current.index : null;
});
const candidate = computed(() => (selectedIndex.value === null ? null : candidates.value[selectedIndex.value]));
const detailPanel = ref<HTMLDetailsElement | null>(null);
watch([() => report.value?.report_id, () => state.runId], () => {
  selection.value = null;
});
async function inspectCandidate(index: number) {
  selection.value = { index, id: candidates.value[index].candidate_id };
  await nextTick();
  if (detailPanel.value) {
    detailPanel.value.open = true;
    detailPanel.value.querySelector("summary")?.focus();
  }
}
const verifiedCandidates = computed(() =>
  formalAnalysis.value.candidates.filter((row) => row.availability === "available" || row.availability === "partial"),
);
const memberCount = computed(() => {
  const rows = verifiedCandidates.value;
  if (
    !rows.length ||
    rows.length !== candidates.value.length ||
    rows.some(({ candidate }) => typeof candidate.pareto_member !== "boolean")
  )
    return null;
  return rows.filter(({ candidate }) => candidate.pareto_member).length;
});
const objectives = computed(() => [
  ...new Set(
    verifiedCandidates.value.flatMap(({ candidate }) =>
      (candidate.objectives || []).map((objective) => objective.objective_id),
    ),
  ),
]);

function candidateEvidence(index: number) {
  return formalAnalysis.value.candidates[index] || null;
}

function membershipLabel(index: number) {
  const row = candidateEvidence(index);
  if (!row || !["available", "partial"].includes(row.availability)) return t("不可用");
  if (row.candidate.pareto_member == null) return t("未评估");
  return row.candidate.pareto_member ? t("前沿成员") : t("非前沿成员");
}

function displayedKnobValue(value: unknown, availability: string) {
  if (availability !== "available") return t(availability === "not_applicable" ? "不适用" : "未执行");
  return formatNumber(value);
}
</script>

<template>
  <EmptyState
    v-if="!report"
    title="还没有可比较的方案"
    description="请打开包含方案比较结果的实验，或运行一次新的方案比较。"
    action-label="新建实验"
    action-to="/experiment"
  />
  <div v-else class="view-stack design-space-view">
    <section class="panel design-comparison-summary" data-help-anchor="design_space-summary">
      <div>
        <small>{{ t("正式 Pareto 结果") }}</small>
        <h2>{{ memberCount == null ? t("前沿成员数不可用") : t("{count} 个前沿成员", { count: memberCount }) }}</h2>
        <p data-help-anchor="design_space-scope">
          {{ t("实际比较范围") }} ·
          {{ report.execution_scope === "S6_only" ? t("仅网络与通信") : report.execution_scope || t("未报告") }}
        </p>
      </div>
      <dl>
        <div>
          <dt>{{ t("候选方案") }}</dt>
          <dd>{{ report.candidate_count == null ? t("未报告") : formatNumber(report.candidate_count, 0) }}</dd>
        </div>
        <div>
          <dt>{{ t("正式比较目标") }}</dt>
          <dd>{{ objectives.length ? objectives.join(" · ") : t("未报告") }}</dd>
        </div>
      </dl>
    </section>

    <ExecutionVisualizationPanel :visualization="candidateVisualization" />

    <article class="panel" data-help-anchor="design_space-ranking">
      <header class="panel-header panel-header--row">
        <div>
          <h2>{{ t("方案排名") }}</h2>
          <InlineHelp :text="t('排名直接来自后端报告；先比较 P95、P99，再按需查看进一步模拟和专业证据。')" />
        </div>
        <div class="panel-count"><Layers3 :size="16" />{{ t("{count} 个方案", { count: candidates.length }) }}</div>
      </header>
      <div class="table-wrap">
        <table class="design-space-table">
          <thead>
            <tr>
              <th>{{ t("排名 / 候选") }}</th>
              <th>{{ t("执行层级") }}</th>
              <th class="numeric">{{ t("延迟 P95") }}</th>
              <th class="numeric">{{ t("延迟 P99") }}</th>
              <th>{{ t("前沿成员") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!candidates.length">
              <td colspan="5">{{ t("没有可展示的候选记录") }}</td>
            </tr>
            <tr v-for="(row, candidateIndex) in candidates" :key="candidateIndex">
              <td>
                <div class="candidate-identity">
                  <span>#{{ row.final_rank ?? "—" }}</span>
                  <div>
                    <button
                      type="button"
                      class="candidate-select"
                      :aria-label="t('查看方案详情：{id}', { id: row.candidate_id })"
                      @click="inspectCandidate(candidateIndex)"
                    >
                      {{ reportLabel(row.name) || row.candidate_id }}
                    </button>
                    <small v-if="row.name && row.name !== row.candidate_id">{{ row.candidate_id }}</small>
                  </div>
                </div>
              </td>
              <td>
                <StatusPill :value="row.resolved_fidelity" />
              </td>
              <td class="numeric">{{ metricValue(row.projected_p95_latency_us, "µs") }}</td>
              <td class="numeric">{{ metricValue(row.projected_p99_latency_us, "µs") }}</td>
              <td>{{ membershipLabel(candidateIndex) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>

    <section v-if="candidate && selectedIndex != null" class="candidate-detail-list" :aria-label="t('候选完整证据')">
      <details ref="detailPanel" open class="panel candidate-detail">
        <summary>
          <span class="candidate-detail-rank">#{{ candidate.final_rank ?? "—" }}</span>
          <span>
            <strong>{{ reportLabel(candidate.name) || candidate.candidate_id }}</strong>
            <small>{{ candidate.candidate_id }} · {{ t("分析排名") }} #{{ candidate.analytical_rank ?? "—" }}</small>
          </span>
          <StatusPill :value="candidate.resolved_fidelity" />
          <span class="candidate-detail-tail"
            >{{ t("延迟 P99") }} {{ metricValue(candidate.projected_p99_latency_us, "µs") }}</span
          >
        </summary>

        <div class="candidate-detail-body">
          <section>
            <h3>{{ t("完整性能指标") }}</h3>
            <dl class="candidate-fact-grid">
              <div>
                <dt>{{ t("筛选分数") }}</dt>
                <dd>{{ metricValue(candidate.screening_score) }}</dd>
              </div>
              <div>
                <dt>TTFT</dt>
                <dd>
                  {{ metricValue(candidate.projected_ttft_us, "µs", candidate.metric_availability?.ttft !== false) }}
                </dd>
              </div>
              <div>
                <dt>TPOT</dt>
                <dd>
                  {{ metricValue(candidate.projected_tpot_us, "µs", candidate.metric_availability?.tpot !== false) }}
                </dd>
              </div>
              <div>
                <dt>P95</dt>
                <dd>{{ metricValue(candidate.projected_p95_latency_us, "µs") }}</dd>
              </div>
              <div>
                <dt>P99</dt>
                <dd>{{ metricValue(candidate.projected_p99_latency_us, "µs") }}</dd>
              </div>
              <div>
                <dt>{{ t("吞吐") }}</dt>
                <dd>{{ metricValue(candidate.projected_throughput_requests_per_second, "req/s") }}</dd>
              </div>
              <div>
                <dt>{{ t("P95 确定性区间") }}</dt>
                <dd>{{ boundRange(candidate, "p95") }}</dd>
              </div>
              <div>
                <dt>{{ t("P99 确定性区间") }}</dt>
                <dd>{{ boundRange(candidate, "p99") }}</dd>
              </div>
            </dl>
            <p class="candidate-detail-note">
              {{ t("指标来源") }}：{{ candidate.metric_source || t("未知") }} ·
              {{ candidate.deterministic_bounds_us?.method || t("未报告区间方法") }}
            </p>
          </section>

          <section>
            <h3>{{ t("晋级与共同状态") }}</h3>
            <dl class="candidate-fact-grid">
              <div>
                <dt>{{ t("请求 fidelity") }}</dt>
                <dd>{{ candidate.requested_fidelity || "—" }}</dd>
              </div>
              <div>
                <dt>{{ t("实际 fidelity") }}</dt>
                <dd>{{ candidate.resolved_fidelity || "—" }}</dd>
              </div>
              <div>
                <dt>{{ t("晋升依据") }}</dt>
                <dd>{{ reportLabel(candidate.promotion_reason) || t("未报告") }}</dd>
              </div>
              <div>
                <dt>{{ t("排名变化") }}</dt>
                <dd>{{ rankDelta(candidate) }}</dd>
              </div>
              <div>
                <dt>{{ t("支配状态") }}</dt>
                <dd>{{ candidate.dominance_status || t("未报告") }}</dd>
              </div>
              <div v-if="candidate.dominance_reason_code">
                <dt>{{ t("报告说明") }}</dt>
                <dd>{{ candidate.dominance_reason_code }}</dd>
              </div>
              <div v-if="candidate.dominated_by_candidate_ids?.length">
                <dt>{{ t("支配本方案的候选") }}</dt>
                <dd>{{ candidate.dominated_by_candidate_ids.join(", ") }}</dd>
              </div>
              <div v-if="candidate.dominates_candidate_ids?.length">
                <dt>{{ t("本方案支配的候选") }}</dt>
                <dd>{{ candidate.dominates_candidate_ids.join(", ") }}</dd>
              </div>
              <div>
                <dt>promotion hint</dt>
                <dd>{{ candidate.promotion_hint || "—" }}</dd>
              </div>
              <div>
                <dt>{{ t("首个状态分歧") }}</dt>
                <dd>
                  {{
                    candidate.first_state_divergence?.present
                      ? `index ${candidate.first_state_divergence.index}`
                      : candidate.first_state_divergence?.present === false
                        ? t("无分歧")
                        : t("未报告")
                  }}
                </dd>
              </div>
              <div>
                <dt>{{ t("停止原因") }}</dt>
                <dd>{{ candidate.stop_reason || "—" }}</dd>
              </div>
            </dl>
            <p v-if="candidate.first_state_divergence?.state_schema" class="candidate-detail-note">
              state schema: <code>{{ reportLabel(candidate.first_state_divergence.state_schema) }}</code>
            </p>
            <dl class="candidate-run-links">
              <div v-if="candidate.navigation">
                <dt>{{ t("后端运行实例") }}</dt>
                <dd>{{ candidate.navigation.backend_run_instance_id }}</dd>
              </div>
              <div v-if="candidate.navigation" class="candidate-bridge-boundary">
                <dt>Bridge run</dt>
                <dd>{{ t("不适用；仅 artifact_record 导航") }}</dd>
              </div>
              <div>
                <dt>Analytical run</dt>
                <dd>{{ candidate.analytical_run_instance_id || t("未生成") }}</dd>
              </div>
              <div>
                <dt>DES run</dt>
                <dd>{{ candidate.des_run_instance_id || t("未生成") }}</dd>
              </div>
            </dl>
            <ArtifactEvidenceLink
              v-if="candidateEvidence(selectedIndex)?.evidence.sourcePath"
              :source-path="candidateEvidence(selectedIndex)?.evidence.sourcePath"
              label="候选证据"
            />
          </section>

          <section v-if="candidate.objectives?.length" class="candidate-formal-evidence">
            <h3>{{ t("Pareto objectives") }}</h3>
            <p class="candidate-detail-note">
              {{ t("方向、数值、单位与 availability 均来自后端；前端不重算 Pareto。") }}
            </p>
            <div class="candidate-contract-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>objective_id</th>
                    <th>{{ t("方向") }}</th>
                    <th class="numeric">{{ t("数值") }}</th>
                    <th>availability</th>
                    <th>{{ t("证据") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(objective, objectiveIndex) in candidate.objectives" :key="objective.objective_id">
                    <td>
                      <code>{{ objective.objective_id }}</code>
                    </td>
                    <td>{{ objective.direction }}</td>
                    <td class="numeric">
                      {{
                        objective.availability === "available"
                          ? metricValue(objective.value ?? undefined, objective.unit)
                          : statusLabel(objective.availability)
                      }}
                    </td>
                    <td>{{ objective.availability }}</td>
                    <td>
                      <ArtifactEvidenceLink
                        v-if="candidateEvidence(selectedIndex)?.objectiveReferences[objectiveIndex]?.sourcePath"
                        :source-path="candidateEvidence(selectedIndex)?.objectiveReferences[objectiveIndex]?.sourcePath"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section v-if="candidate.executed_s6_knobs?.length" class="candidate-formal-evidence">
            <h3>{{ t("实际执行的参数") }}</h3>
            <p class="candidate-detail-note">
              {{ t("requested 与 resolved 分开显示；not_applicable 不会被替换为零或默认值。") }}
            </p>
            <div class="candidate-contract-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>knob_id</th>
                    <th>{{ t("请求值") }}</th>
                    <th>{{ t("解析值") }}</th>
                    <th>availability</th>
                    <th>{{ t("证据") }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(knob, knobIndex) in candidate.executed_s6_knobs" :key="knob.knob_id">
                    <td>
                      <code>{{ knob.knob_id }}</code>
                    </td>
                    <td>{{ displayedKnobValue(knob.requested_value, knob.availability) }} {{ knob.unit }}</td>
                    <td>{{ displayedKnobValue(knob.resolved_value, knob.availability) }} {{ knob.unit }}</td>
                    <td>{{ knob.availability }}</td>
                    <td>
                      <span class="fabric-evidence-actions">
                        <ArtifactEvidenceLink
                          v-if="candidateEvidence(selectedIndex)?.knobRequestedReferences[knobIndex]?.sourcePath"
                          :source-path="
                            candidateEvidence(selectedIndex)?.knobRequestedReferences[knobIndex]?.sourcePath
                          "
                          label="请求值证据"
                        />
                        <ArtifactEvidenceLink
                          v-if="candidateEvidence(selectedIndex)?.knobResolvedReferences[knobIndex]?.sourcePath"
                          :source-path="candidateEvidence(selectedIndex)?.knobResolvedReferences[knobIndex]?.sourcePath"
                          label="解析值证据"
                        />
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h3>{{ t("候选来源与证据边界") }}</h3>
            <dl class="candidate-run-links">
              <div>
                <dt>provenance</dt>
                <dd>{{ candidate.candidate_provenance || t("未报告") }}</dd>
              </div>
              <div>
                <dt>validation lane</dt>
                <dd>{{ candidate.validation_lane || report.validation_lane || t("未知") }}</dd>
              </div>
              <div>
                <dt>evidence tier</dt>
                <dd>{{ candidate.evidence_tier || report.evidence_tier || t("未知") }}</dd>
              </div>
              <div>
                <dt>claim scope</dt>
                <dd>{{ reportLabel(candidate.claim_scope_summary || report.claim_scope_summary) || t("未报告") }}</dd>
              </div>
            </dl>
            <dl v-if="candidateLinks(candidate).length" class="candidate-run-links candidate-run-links--evidence">
              <div class="candidate-opaque-warning">
                <dt>contract status</dt>
                <dd>{{ t("以下是后端 opaque link 字符串，不是可导航 EvidenceRef。") }}</dd>
              </div>
              <div v-for="[label, value] in candidateLinks(candidate)" :key="label">
                <dt>{{ label }}</dt>
                <dd>{{ value }}</dd>
              </div>
            </dl>
          </section>

          <section>
            <h3>{{ t("候选参数执行状态") }}</h3>
            <dl class="candidate-knob-grid">
              <div v-for="[key, value] in candidateKnobEntries(candidate)" :key="key">
                <dt>{{ key }}</dt>
                <dd>{{ value }}</dd>
              </div>
            </dl>
            <p class="candidate-detail-note">
              {{ t("只有网络与通信参数参与当前候选执行；unresolved_not_executed 不是默认值，也不参与排名。") }}
            </p>
          </section>

          <section v-if="candidate.subsystem_attribution?.length" class="candidate-attribution">
            <h3>{{ t("子系统归因证据") }}</h3>
            <div
              v-for="(item, itemIndex) in candidate.subsystem_attribution"
              :key="`${item.subsystem}-${item.reason}-${itemIndex}`"
            >
              <strong>{{ subsystemLabel(item.subsystem) }} · {{ item.reason || "reported" }}</strong>
              <span v-if="item.score_ps !== undefined && item.score_ps !== null"
                >{{ formatNumber(item.score_ps) }} ps</span
              >
              <p>{{ reportLabel(item.detail) }}</p>
            </div>
          </section>
        </div>
      </details>
    </section>

    <details v-if="formalAnalysis.navigationScope" class="panel f7-formal-summary">
      <summary class="panel-header">
        <div>
          <h2>{{ t("候选关系与证据记录") }}</h2>
          <small>{{ t("当前运行的导航边界") }}</small>
        </div>
        <StatusPill :value="formalAnalysis.availability" />
        <ChevronDown :size="17" />
      </summary>
      <dl>
        <div>
          <dt>pareto_front_id</dt>
          <dd>{{ formalAnalysis.paretoFrontId }}</dd>
        </div>
        <div>
          <dt>objective_set_id</dt>
          <dd>{{ formalAnalysis.objectiveSetId }}</dd>
        </div>
        <div>
          <dt>navigation_scope</dt>
          <dd>{{ formalAnalysis.navigationScope }}</dd>
        </div>
      </dl>
    </details>

    <details class="panel f7-capability-panel design-contract-disclosure">
      <summary class="panel-header">
        <div>
          <h2>{{ t("Fabric 与设计空间契约状态") }}</h2>
          <InlineHelp
            :text="t('按需查看后端能力与契约缺口；前端不会排序、计算或文本解析补齐。')"
            :interactive="false"
          />
        </div>
      </summary>
      <div class="f7-capability-grid">
        <article v-for="capability in f7Capabilities" :key="capability.key">
          <header>
            <strong>{{ capabilityTitle(capability) }}</strong>
            <StatusPill :value="capability.availability" />
          </header>
          <p>{{ reportLabel(capabilityDetail(capability)) }}</p>
          <ArtifactEvidenceLink v-if="capability.sourcePath" :source-path="capability.sourcePath" />
          <small v-if="capability.opaqueValues.length">
            {{ t("检测到 {count} 个 opaque link；仅原样显示，不解析。", { count: capability.opaqueValues.length }) }}
          </small>
        </article>
      </div>
    </details>

    <details class="panel design-evidence-disclosure" data-help-anchor="design_space-evidence">
      <summary>
        <span>
          <Route :size="18" />
          <span>
            <strong>{{ t("候选来源与分析分歧") }}</strong>
            <small>{{ t("查看来源、清单、精度解析与排名变化") }}</small>
          </span>
        </span>
      </summary>
      <section class="design-evidence-grid">
        <article class="panel">
          <header>
            <Route :size="18" /><strong>{{ t("候选来源") }}</strong>
          </header>
          <dl>
            <div>
              <dt>{{ t("进一步精细模拟") }}</dt>
              <dd>
                {{
                  report.promoted_candidate_count == null
                    ? t("未报告")
                    : formatNumber(report.promoted_candidate_count, 0)
                }}
              </dd>
            </div>
            <div v-if="unresolvedKnobs.length">
              <dt>{{ t("未执行变量") }}</dt>
              <dd>{{ unresolvedKnobs.join(", ") }}</dd>
            </div>
            <div>
              <dt>{{ t("来源方式") }}</dt>
              <dd>{{ report.candidate_source }}</dd>
            </div>
            <div>
              <dt>source mode</dt>
              <dd>{{ report.candidate_source_mode || t("未报告") }}</dd>
            </div>
            <div>
              <dt>calibration</dt>
              <dd>{{ report.candidate_calibration_level || t("未报告") }}</dd>
            </div>
            <div>
              <dt>claim scope</dt>
              <dd>{{ reportLabel(report.candidate_allowed_claim_scope) || t("未报告") }}</dd>
            </div>
            <div>
              <dt>design-space lane</dt>
              <dd>{{ report.design_space_lane || "unknown" }}</dd>
            </div>
            <div>
              <dt>screening tier</dt>
              <dd>{{ report.screening_tier || t("未报告") }}</dd>
            </div>
            <div>
              <dt>manifest</dt>
              <dd>{{ report.manifest_id || t("未报告") }}</dd>
            </div>
            <div>
              <dt>manifest validation</dt>
              <dd>{{ report.manifest_validation_status || t("未报告") }}</dd>
            </div>
            <div v-if="report.manifest_validation_detail">
              <dt>{{ t("校验说明") }}</dt>
              <dd>{{ reportLabel(report.manifest_validation_detail) }}</dd>
            </div>
            <div>
              <dt>{{ t("Fidelity 解析") }}</dt>
              <dd>
                {{ report.resolved_fidelity_scope_status || "unknown" }} ·
                {{ subsystemLabel(report.resolved_fidelity_dominant_subsystem) }} ·
                {{ report.resolved_fidelity_dominant_resolution || "unknown" }}
              </dd>
            </div>
          </dl>
        </article>
        <article class="panel">
          <header>
            <GitCompareArrows :size="18" /><strong>{{ t("Analytical / DES 分歧") }}</strong>
          </header>
          <div v-if="report.analytical_vs_des_disagreements?.length" class="disagreement-list">
            <p v-for="item in report.analytical_vs_des_disagreements" :key="item.candidate_id">
              <strong>{{ item.candidate_id }}</strong>
              <span>#{{ item.analytical_rank }} <ArrowRight :size="13" /> #{{ item.des_rank }}</span>
              <small>{{ reportLabel(item.detail) }}</small>
            </p>
          </div>
          <p v-else class="design-empty-note">{{ t("本次候选没有报告 Analytical/DES 排名变化。") }}</p>
        </article>
      </section>
    </details>
  </div>
</template>
