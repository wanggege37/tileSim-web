<script setup lang="ts">
import { reportLabel } from "../lib/subsystem-labels";
import { computed } from "vue";
import { AlertTriangle, Check, ChevronDown, CircleMinus, Layers3, ShieldCheck } from "@lucide/vue";
import EmptyState from "../components/EmptyState.vue";
import StatusPill from "../components/StatusPill.vue";
import { formatNumber, formatPercent } from "../lib/format";
import { useDashboard } from "../store/dashboard";
import { useI18n } from "../i18n";
import ArtifactEvidenceLink from "../components/ArtifactEvidenceLink.vue";
import InlineHelp from "../components/InlineHelp.vue";
import {
  backendExplanationPresentation as backendExplanation,
  executionLayerName,
  semanticFieldPresentation as semanticField,
  validationCheckSource,
} from "../features/execution-inspector";
import { ReportCoveragePanel } from "../features/report-coverage";

const { state } = useDashboard();
const { t } = useI18n();
const report = computed(() => state.bundle.validation);
const claim = computed(() => semanticField("allowed_claim_scope", report.value?.trace_provenance?.allowed_claim_scope));
const claimSummary = computed(() => reportLabel(report.value?.claim_scope_summary?.trim()));
function provenanceField(field: string, value: unknown, path: string) {
  return { ...semanticField(field, value), sourcePath: value == null ? null : `validation:/${path}` };
}
const provenance = computed(() => [
  provenanceField("source_mode", report.value?.trace_provenance?.source_mode, "trace_provenance/source_mode"),
  provenanceField(
    "calibration_level",
    report.value?.trace_provenance?.calibration_level,
    "trace_provenance/calibration_level",
  ),
  provenanceField("validation_lane", report.value?.validation_lane, "validation_lane"),
]);
function fieldHelp(field: ReturnType<typeof semanticField>) {
  return [field.fieldDescription, field.valueDescription].filter(Boolean).join(" · ");
}
</script>

<template>
  <EmptyState
    v-if="!report"
    title="还没有可信度信息"
    description="请先打开一次已完成的实验，页面会说明结果来源和限制。"
    action-label="新建实验"
    action-to="/experiment"
  />
  <div v-else :key="report.report_id" class="view-stack">
    <section class="panel validation-summary" data-help-anchor="validation-scope" aria-labelledby="validation-claim">
      <div class="validation-overview">
        <header class="validation-claim">
          <small>{{ claim.fieldLabel }}</small>
          <InlineHelp :text="fieldHelp(claim)" :label="t('{field}说明', { field: claim.fieldLabel })" />
          <h2 id="validation-claim">
            {{
              report.trace_provenance?.allowed_claim_scope ? claim.reportedLabel : claimSummary || claim.reportedLabel
            }}
          </h2>
          <p v-if="claimSummary && report.trace_provenance?.allowed_claim_scope">{{ claimSummary }}</p>
          <p class="validation-boundary">{{ t("生产适用性需单独验证。") }}</p>
        </header>
        <dl class="validation-coverage-summary">
          <div data-help-anchor="validation-gaps">
            <dt>{{ t("未闭合的证据缺口") }}</dt>
            <dd>{{ Array.isArray(report.open_gaps) ? formatNumber(report.open_gaps.length) : t("未报告") }}</dd>
          </div>
          <div>
            <dt>
              {{ t("报告字段覆盖") }}
              <small>{{ t("字段覆盖，非准确率") }}</small>
            </dt>
            <dd>{{ report.completeness == null ? t("未报告") : formatPercent(report.completeness) }}</dd>
          </div>
          <div v-if="report.resolution_control?.not_covered_count != null">
            <dt>{{ t("未覆盖环节数") }}</dt>
            <dd>{{ formatNumber(report.resolution_control.not_covered_count) }}</dd>
          </div>
        </dl>
      </div>
      <div class="provenance-grid" data-help-anchor="validation-provenance">
        <article v-for="(field, index) in provenance" :key="field.field" class="provenance-semantic">
          <small>{{ field.fieldLabel }}</small>
          <strong>{{ field.reportedLabel }}</strong>
          <InlineHelp
            class="provenance-help"
            :placement="index === 0 ? 'start' : index === provenance.length - 1 ? 'end' : 'center'"
            :text="fieldHelp(field)"
            :label="t('{field}说明', { field: field.fieldLabel })"
          />
          <ArtifactEvidenceLink v-if="field.sourcePath" :source-path="field.sourcePath" />
        </article>
      </div>
    </section>

    <details class="validation-evidence-disclosure" data-help-anchor="validation-details">
      <summary>
        <h2>{{ t("详细依据") }}</h2>
        <ChevronDown :size="17" />
      </summary>
      <section v-if="report.open_gaps?.length" class="gap-panel">
        <header>
          <AlertTriangle :size="19" /><strong>{{ t("未闭合的证据缺口") }}</strong>
        </header>
        <ul>
          <li v-for="(gap, index) in report.open_gaps" :key="index">
            <span>
              <small>{{ backendExplanation(gap).label }}</small>
              {{ backendExplanation(gap).text }}
            </span>
            <ArtifactEvidenceLink :source-path="'validation:/open_gaps/' + index" />
          </li>
        </ul>
      </section>
      <details
        v-if="report.resolution_entries?.length"
        class="validation-disclosure"
        data-help-anchor="validation-fidelity"
      >
        <summary>
          <div>
            <h2>{{ t("各环节实际使用的模拟精度") }}</h2>
          </div>
          <span>{{ t("{count} 个环节", { count: report.resolution_entries.length }) }}</span>
          <span class="validation-summary-icons"><Layers3 :size="21" /><ChevronDown :size="17" /></span>
        </summary>
        <div class="fidelity-matrix">
          <div v-for="(entry, index) in report.resolution_entries" :key="index" class="fidelity-row">
            <strong class="fidelity-module">
              <span>{{ executionLayerName(entry.subsystem) }}</span>
              <StatusPill v-if="entry.resolution" :value="entry.resolution" />
            </strong>
            <span class="fidelity-value">
              <small>{{ semanticField("requested_fidelity", entry.requested_fidelity).fieldLabel }}</small>
              <b>{{ semanticField("requested_fidelity", entry.requested_fidelity).reportedLabel }}</b>
            </span>
            <span class="fidelity-arrow">→</span>
            <span class="fidelity-value">
              <small>{{ semanticField("actual_fidelity", entry.actual_fidelity).fieldLabel }}</small>
              <b>{{ semanticField("actual_fidelity", entry.actual_fidelity).reportedLabel }}</b>
            </span>
            <p>
              <small>{{ backendExplanation(entry.detail).label }}</small>
              {{ backendExplanation(entry.detail).text }}
            </p>
            <ArtifactEvidenceLink :source-path="'validation:/resolution_entries/' + index" />
          </div>
        </div>
      </details>

      <details class="validation-disclosure">
        <summary>
          <div>
            <h2>{{ t("逐项验证记录") }}</h2>
          </div>
          <div class="panel-count">
            <ShieldCheck :size="16" />{{
              Array.isArray(report.checks) ? t("{count} 项检查", { count: report.checks.length }) : t("未报告")
            }}
          </div>
          <span class="validation-summary-icons"><ChevronDown :size="17" /></span>
        </summary>
        <div v-if="report.checks?.length" class="check-list">
          <div
            v-for="(check, index) in report.checks"
            :key="index"
            class="check-row"
            :class="`check-row--${check.status}`"
          >
            <div class="check-icon">
              <Check v-if="check.status === 'pass'" :size="16" /><CircleMinus v-else :size="16" />
            </div>
            <div>
              <small>{{ executionLayerName(check.subsystem) }}</small
              ><strong>{{ reportLabel(check.check_id) }}</strong>
              <p>
                <small>{{ backendExplanation(check.detail).label }}</small>
                {{ backendExplanation(check.detail).text }}
              </p>
            </div>
            <StatusPill :value="check.status" />
            <ArtifactEvidenceLink :source-path="validationCheckSource(report.checks, check.check_id)" />
          </div>
        </div>
        <p v-else class="validation-empty-records">
          {{ report.checks ? t("报告提供了该列表，但条目数为 0。") : t("后端未写出该字段") }}
        </p>
      </details>

      <ReportCoveragePanel section="validation" :bundle="state.bundle" />
    </details>
  </div>
</template>

<style scoped>
.validation-summary {
  padding: 0;
  overflow: visible;
}
.validation-overview {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 18px 32px;
  padding: 20px 22px;
}
.validation-claim {
  flex: 1 1 260px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.validation-claim h2 {
  margin: 6px 0;
  font-size: 1.5rem;
}
.validation-claim p {
  margin: 4px 0 0;
  color: var(--ink-soft);
}
.validation-claim .validation-boundary,
.validation-claim small,
.validation-coverage-summary dt,
.validation-coverage-summary small,
.validation-empty-records {
  color: var(--muted);
  font-size: var(--text-sm);
}
.validation-coverage-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 24px;
  margin: 0;
}
.validation-coverage-summary dt small {
  display: block;
  font-size: var(--text-xs);
}
.validation-coverage-summary dd {
  margin: 5px 0 2px;
  font: 650 var(--text-lg)/1.4 var(--font-mono);
}
.validation-summary .provenance-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 0;
  border-top: 1px solid var(--line);
  border-radius: 0;
  background: transparent;
}
.provenance-grid article {
  background: transparent;
}
.validation-evidence-disclosure > summary {
  grid-template-columns: minmax(0, 1fr) auto;
}
.gap-panel {
  margin: 14px 0;
  overflow-wrap: anywhere;
}
.validation-empty-records {
  margin: 0;
  padding: 12px 0;
}
</style>
