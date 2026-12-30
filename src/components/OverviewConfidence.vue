<script setup lang="ts">
import { reportLabel } from "../lib/subsystem-labels";
import { computed, ref } from "vue";
import { AlertTriangle, Check, ChevronDown, CircleMinus, Layers3, ShieldCheck } from "@lucide/vue";
import StatusPill from "./StatusPill.vue";
import { formatNumber } from "../lib/format";
import { useDashboard } from "../store/dashboard";
import { useI18n } from "../i18n";
import ArtifactEvidenceLink from "./ArtifactEvidenceLink.vue";
import InlineHelp from "./InlineHelp.vue";
import {
  backendExplanationPresentation as backendExplanation,
  executionLayerName,
  semanticFieldPresentation as semanticField,
  validationCheckSource,
} from "../features/execution-inspector";
import { ReportCoveragePanel } from "../features/report-coverage";

const { state } = useDashboard();
const { t } = useI18n();
const expanded = ref(false);
const report = computed(() => state.bundle.validation);
const claim = computed(() => semanticField("allowed_claim_scope", report.value?.trace_provenance?.allowed_claim_scope));
const claimSummary = computed(() => reportLabel(report.value?.claim_scope_summary?.trim()));
function provenanceField(field: string, value: unknown, path: string) {
  return { ...semanticField(field, value), sourcePath: value == null ? null : `validation:/${path}` };
}
const calibration = computed(() =>
  provenanceField(
    "calibration_level",
    report.value?.trace_provenance?.calibration_level,
    "trace_provenance/calibration_level",
  ),
);
const provenance = computed(() => [
  provenanceField("source_mode", report.value?.trace_provenance?.source_mode, "trace_provenance/source_mode"),
  calibration.value,
  provenanceField("validation_lane", report.value?.validation_lane, "validation_lane"),
]);
function fieldHelp(field: ReturnType<typeof semanticField>) {
  return [field.fieldDescription, field.valueDescription].filter(Boolean).join(" · ");
}
</script>

<template>
  <details
    v-if="report"
    class="validation-evidence-disclosure"
    data-help-anchor="overview-confidence"
    @toggle="expanded = ($event.target as HTMLDetailsElement).open"
  >
    <summary>
      <span class="confidence-title"><ShieldCheck :size="17" />{{ t("结果可信度") }}</span>
      <span class="confidence-claim">{{
        report.trace_provenance?.allowed_claim_scope ? claim.reportedLabel : claimSummary || claim.reportedLabel
      }}</span>
      <span>{{ calibration.reportedLabel }}</span>
      <span class="confidence-gaps"
        >{{ t("未闭合的证据缺口") }}
        <b>{{ Array.isArray(report.open_gaps) ? formatNumber(report.open_gaps.length) : t("未报告") }}</b></span
      >
      <ChevronDown :size="17" />
    </summary>
    <div v-if="expanded" class="confidence-details">
      <div class="validation-claim">
        <strong>{{ claim.fieldLabel }}</strong>
        <InlineHelp :text="fieldHelp(claim)" :label="t('{field}说明', { field: claim.fieldLabel })" />
        <span v-if="claimSummary">{{ claimSummary }}</span>
        <ArtifactEvidenceLink
          v-if="report.trace_provenance?.allowed_claim_scope"
          source-path="validation:/trace_provenance/allowed_claim_scope"
        />
        <span>{{ t("生产适用性需单独验证。") }}</span>
        <span v-if="report.resolution_control?.not_covered_count != null"
          >{{ t("未覆盖环节数") }} {{ formatNumber(report.resolution_control.not_covered_count) }}</span
        >
      </div>
      <div class="provenance-grid">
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
      <details v-if="report.resolution_entries?.length" class="validation-disclosure">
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
    </div>
  </details>
</template>

<style scoped>
.validation-evidence-disclosure {
  margin-inline: var(--overview-pad);
  border-top: 1px solid var(--line);
}
.validation-evidence-disclosure > summary {
  grid-template-columns: auto minmax(0, 1fr) auto auto auto;
  /* The 17px chevron extends by up to 3.6px midway through its rotation. */
  padding-inline-end: 4px;
  gap: clamp(12px, 2.5cqi, 36px);
  font-size: var(--text-sm);
  color: var(--ink-soft);
  overflow-wrap: anywhere;
}
.confidence-title,
.confidence-gaps,
.validation-claim {
  display: flex;
  align-items: center;
  gap: 8px;
}
.confidence-title,
.confidence-gaps b {
  color: var(--ink);
  font-weight: 650;
}
.confidence-title svg {
  color: var(--accent-ink);
}
.confidence-details {
  padding-bottom: var(--overview-pad);
}
.validation-claim {
  padding-block: 14px;
  flex-wrap: wrap;
  color: var(--ink-soft);
  overflow-wrap: anywhere;
}
.provenance-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.gap-panel {
  margin: 14px 0;
  overflow-wrap: anywhere;
}
.validation-empty-records {
  margin: 0;
  padding: 12px 0;
  color: var(--muted);
  font-size: var(--text-sm);
}
</style>
