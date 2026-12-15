<script setup lang="ts">
import { Info } from "@lucide/vue";
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { formatNumber, formatPercent } from "../../../lib/format";
import type { LayerVisualization } from "../model/types";
import { useI18n } from "../../../i18n";
import ArtifactEvidenceLink from "../../../components/ArtifactEvidenceLink.vue";
import InlineHelp from "../../../components/InlineHelp.vue";
import RecordPager from "../../../components/ui/RecordPager.vue";
import { useRecordPage } from "../../../components/ui/useRecordPage";
import { semanticFieldPresentation, semanticValuePresentation } from "../presentation";

const ExecutionChart = defineAsyncComponent(() => import("../charts/ExecutionChart.vue"));
const props = defineProps<{ visualization: LayerVisualization; compact?: boolean; showBoundary?: boolean }>();
const emit = defineEmits<{ rowSelected: [label: string] }>();
const { t } = useI18n();
const records = computed(() => props.visualization.rows);
const { page, pages, visibleRecords } = useRecordPage(records);
const { page: chartPage, pages: chartPages, visibleRecords: chartRows } = useRecordPage(records, 12);
const chartVisualization = computed(() => ({ ...props.visualization, rows: chartRows.value }));
const chartHeight = computed(() => {
  const { kind, series, rows } = chartVisualization.value;
  if (kind === "scatter") return undefined;
  // Stacked bars and timelines share one track per row. Grouped series need separate tracks.
  const tracks = kind === "bar" ? Math.max(1, series.length) : 1;
  const axisAndLegendHeight = kind !== "timeline" && series.length > 1 ? 80 : 64;
  return `${axisAndLegendHeight + rows.length * (12 + tracks * 16)}px`;
});
const tableView = ref(false);
const hasStatus = computed(() => records.value.some((row) => row.status));
const chartable = computed(
  () => ["bar", "stacked-bar", "scatter", "timeline"].includes(props.visualization.kind) && records.value.length > 0,
);
const showTable = computed(() =>
  chartable.value ? tableView.value : props.visualization.kind === "none" && records.value.length > 0,
);
const selectedRowIndex = ref<number | null>(null);
const selectedRow = computed(() => (selectedRowIndex.value === null ? null : chartRows.value[selectedRowIndex.value]));
function selectRow(index: number) {
  selectedRowIndex.value = index;
  if (selectedRow.value?.sourcePath) emit("rowSelected", selectedRow.value.label);
}
const matrixRows = computed(() =>
  props.visualization.kind === "matrix"
    ? visibleRecords.value.map((row) => ({ row, field: semanticFieldPresentation(row.label, row.values[0]) }))
    : [],
);
const hasMissing = computed(() => chartRows.value.some((row) => row.values.includes(null)));
const invalidValues = computed(() =>
  records.value.some((row) =>
    row.values.some((value, index) => {
      if (typeof value !== "number" || props.visualization.reportedColumnUnits) return false;
      return value < 0 || (isRatio(index) && value > 1);
    }),
  ),
);
watch([() => props.visualization.id, chartRows], () => {
  selectedRowIndex.value = null;
});
watch([() => props.visualization.id, () => props.visualization.kind], () => {
  chartPage.value = 1;
  tableView.value = false;
});

function isRatio(index: number) {
  return props.visualization.unit === "%" || props.visualization.columns[index]?.toLowerCase().includes("occupancy");
}
function display(value: string | number | null, index: number) {
  if (value === null || value === "") return t("缺失");
  const units = props.visualization.reportedColumnUnits;
  if (units) return units[index] === "%" ? `${value}%` : String(value);
  if (isRatio(index)) return formatPercent(value, 1);
  return typeof value === "number" ? formatNumber(value, 3) : value;
}
</script>

<template>
  <section
    class="visualization-panel"
    :class="{ 'visualization-panel--compact': compact }"
    :data-chart-kind="visualization.kind"
  >
    <header class="visualization-title-line">
      <h3>{{ t(visualization.title) }}</h3>
      <InlineHelp v-if="visualization.description" :text="t(visualization.description)" />
      <button v-if="chartable" class="visualization-view-toggle" type="button" @click="tableView = !tableView">
        {{ tableView ? t("显示图形") : t("显示表格") }}
      </button>
    </header>
    <template v-if="chartable">
      <ExecutionChart
        v-show="!tableView"
        :visualization="chartVisualization"
        :style="{ height: chartHeight }"
        @row-selected="selectRow"
      />
      <template v-if="!tableView">
        <RecordPager
          v-model:page="chartPage"
          :pages="chartPages"
          :label="`${t(visualization.title)} · ${t('数据分页')}`"
        />
        <p v-if="hasMissing" class="visualization-limit-note">{{ t("缺少样本的位置留空。") }}</p>
        <div v-if="selectedRow" class="visualization-selection" aria-live="polite">
          <strong>{{ selectedRow.label }}</strong>
          <span v-if="selectedRow.status">{{ semanticValuePresentation(selectedRow.status).valueLabel }}</span>
          <ArtifactEvidenceLink :source-path="selectedRow.sourcePath" />
        </div>
      </template>
    </template>
    <div v-if="matrixRows.length" class="visualization-matrix">
      <div v-for="{ row, field } in matrixRows" :key="row.label">
        <div class="semantic-field-heading">
          <span class="semantic-field-label">{{ field.fieldLabel }}</span>
        </div>
        <strong>{{ field.valueLabel }}</strong>
        <InlineHelp
          class="semantic-field-help"
          :text="[field.fieldDescription, field.valueDescription].filter(Boolean).join(' · ')"
          :label="`${field.fieldLabel}${t('说明')}`"
        />
        <ArtifactEvidenceLink :source-path="row.sourcePath" />
      </div>
    </div>
    <div v-if="!chartable && !matrixRows.length && visualization.emptyReason" class="visualization-empty">
      <Info :size="17" /><span>{{ visualization.emptyReason }}</span>
    </div>
    <div
      v-if="showTable"
      class="visualization-table-scroll"
      role="region"
      :aria-label="t(visualization.title)"
      tabindex="0"
    >
      <table>
        <thead>
          <tr>
            <th>{{ t("实体") }}</th>
            <th v-for="column in visualization.columns" :key="column">
              {{ t(column)
              }}<template v-if="visualization.unit && !visualization.reportedColumnUnits && visualization.unit !== '%'">
                ({{ visualization.unit }})</template
              >
            </th>
            <th v-if="hasStatus">{{ t("报告状态") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in visibleRecords" :key="index">
            <th scope="row">{{ row.label }} <ArtifactEvidenceLink :source-path="row.sourcePath" /></th>
            <td v-for="(value, col) in row.values" :key="col">
              <template v-if="value !== null || !row.valueStatuses?.[col]">{{ display(value, col) }}</template>
              <small v-if="row.rawValues?.[col]">{{ row.rawValues[col] }} {{ visualization.rawUnit }}</small>
              <small v-if="row.valueStatuses?.[col]">{{
                semanticValuePresentation(row.valueStatuses[col]).valueLabel
              }}</small>
              <ArtifactEvidenceLink v-if="row.valueSourcePaths?.[col]" :source-path="row.valueSourcePaths[col]" />
            </td>
            <td v-if="hasStatus">{{ row.status ? semanticValuePresentation(row.status).valueLabel : t("未报告") }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <RecordPager
      v-if="showTable || matrixRows.length"
      v-model:page="page"
      :pages="pages"
      :label="`${t(visualization.title)} · ${t('数据分页')}`"
    />
    <p v-if="invalidValues" class="visualization-issues" role="status">{{ t("部分数值超出有效范围。") }}</p>
    <p v-if="showBoundary && visualization.boundary" class="visualization-boundary">{{ t(visualization.boundary) }}</p>
  </section>
</template>

<style scoped>
.visualization-panel > .visualization-title-line {
  display: flex;
  align-items: center;
}
.visualization-view-toggle {
  margin-inline-start: auto;
  padding: 4px 8px;
  color: var(--accent-ink);
  background: transparent;
  border: 0;
  cursor: pointer;
  font: inherit;
  font-size: var(--text-xs);
}
.visualization-view-toggle:hover {
  text-decoration: underline;
}
.visualization-boundary {
  margin: 0;
  padding: 0 18px 14px;
  color: var(--muted);
  font-size: var(--text-xs);
  line-height: 1.6;
}
.visualization-table-scroll:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>
