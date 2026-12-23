<script setup lang="ts">
import { computed, ref } from "vue";
import { ChartBar, ChartLine, Table2 } from "@lucide/vue";
import type { AssistantVisualSpec, VisualMetric } from "../../lib/api/assistant-types";
import type { AssistantSummary } from "../../lib/api/assistant-workspace";
import { visualMetrics } from "../../lib/api/assistant-types";
import { formatNumber } from "../../lib/format";
const props = defineProps<{ spec: AssistantVisualSpec }>();
const kind = ref(props.spec.kind);
const metric = ref(props.spec.metric);
const modes = [
  ["table", "表格", Table2],
  ["bar", "条形图", ChartBar],
  ["line", "折线图", ChartLine],
] as const;
const metrics: Record<VisualMetric, [string, string, string]> = {
  end_to_end_latency_us: ["端到端延迟", "µs", "run-result"],
  throughput_requests_per_second: ["吞吐量", "请求/s", "metrics"],
  complete_events: ["完成请求", "次", "runtime-summary"],
  fabric_record_count: ["网络记录", "条", "run-result"],
};
function value(run: AssistantSummary, key: VisualMetric) {
  const raw = run.report?.[key];
  const source = run.evidence?.[metrics[key][2]];
  if (source?.state !== "verified" || raw == null || !Number.isFinite(Number(raw)) || Number(raw) < 0) return null;
  return raw;
}
function label(run: AssistantSummary, key: VisualMetric) {
  const raw = value(run, key);
  if (raw != null) return typeof raw === "number" ? formatNumber(raw) : String(raw);
  const reason = run.evidence?.[metrics[key][2]]?.state;
  if (reason === "expected_absence") return "预期缺省";
  if (reason === "rejected") return "已拒绝";
  if (reason === "unsupported_schema") return "版本不支持";
  return "未报告";
}
const rows = computed(() =>
  props.spec.runs.map((run, i) => ({
    run,
    tag: String.fromCharCode(65 + i),
    number: value(run, metric.value),
    text: label(run, metric.value),
  })),
);
const ceiling = computed(() => Math.max(...rows.value.map((r) => Number(r.number))) || 1);
const coordinates = computed(() =>
  rows.value.map(({ number }, i) => ({
    x: rows.value.length === 1 ? 160 : 28 + (i * 264) / (rows.value.length - 1),
    y: 112 - (90 * Number(number)) / ceiling.value,
  })),
);
</script>
<template>
  <section class="visual" aria-label="仿真指标图表">
    <div class="top">
      <strong v-if="kind === 'table'">运行指标</strong>
      <select v-else v-model="metric" aria-label="图表指标">
        <option v-for="key in visualMetrics" :key="key" :value="key">
          {{ metrics[key][0] }} · {{ metrics[key][1] }}
        </option>
      </select>
      <div class="modes">
        <button
          v-for="[id, title, icon] in modes"
          :key="id"
          type="button"
          :title="title"
          :aria-label="title"
          :aria-pressed="kind === id"
          @click="kind = id"
        >
          <component :is="icon" :size="15" />
        </button>
      </div>
    </div>
    <div v-if="kind === 'table'" class="twrap" tabindex="0">
      <table>
        <thead>
          <tr>
            <th scope="col">指标</th>
            <th v-for="row in rows" :key="row.tag" scope="col">{{ row.tag }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="key in visualMetrics" :key="key">
            <th scope="row" :title="key">
              {{ metrics[key][0] }} <small>{{ metrics[key][1] }}</small>
            </th>
            <td v-for="row in rows" :key="row.tag" :title="String(value(row.run, key) ?? label(row.run, key))">
              {{ label(row.run, key) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <svg
      v-else-if="kind === 'line'"
      viewBox="0 0 320 142"
      role="img"
      :aria-label="metrics[metric][0] + '，按下方运行顺序绘制'"
    >
      <path d="M12 22H308M12 67H308M12 112H308" stroke="var(--line-strong)" stroke-dasharray="3 4" />
      <g v-for="(pt, i) in coordinates" :key="i">
        <line
          v-if="i > 0 && rows[i - 1].number != null && rows[i].number != null"
          :x1="coordinates[i - 1].x"
          :y1="coordinates[i - 1].y"
          :x2="pt.x"
          :y2="pt.y"
          stroke="var(--violet)"
          stroke-width="2.5"
        />
        <circle
          v-if="rows[i].number != null"
          :cx="pt.x"
          :cy="pt.y"
          r="4.5"
          fill="var(--panel)"
          stroke="var(--violet)"
          stroke-width="2.5"
        >
          <title>{{ rows[i].text }}</title>
        </circle>
        <text :x="pt.x" y="134" font-size="11" text-anchor="middle" fill="var(--muted)">{{ rows[i].tag }}</text>
      </g>
    </svg>
    <div class="legend">
      <div v-for="row in rows" :key="row.tag" class="item" :title="row.run.run_id">
        <b>{{ row.tag }}</b
        ><span
          >{{ row.run.run_name || row.run.scenario_id }} · {{ row.run.run_id.slice(-8) }} ·
          {{ row.run.backend_revision?.slice(0, 10) || "—" }}</span
        >
        <strong v-if="kind !== 'table'">{{ row.text }}</strong>
        <div v-if="kind === 'bar' && row.number != null" class="track">
          <i :style="{ width: (Number(row.number) / ceiling) * 100 + '%' }" />
        </div>
      </div>
    </div>
    <details>
      <summary>查看数据来源</summary>
      <div v-for="row in rows" :key="row.tag">
        {{ row.tag }} · {{ row.run.run_id }} · {{ row.run.backend_revision?.slice(0, 10) || "—" }}
      </div>
      <div v-for="key in kind === 'table' ? visualMetrics : [metric]" :key="key">
        {{ metrics[key][0] }} · {{ metrics[key][2] }} / {{ key }}
      </div>
    </details>
  </section>
</template>
<style scoped>
.visual {
  border: 1px solid var(--line);
  background: var(--panel);
  border-radius: 14px;
  overflow: hidden;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 3px 12px #20245b06;
}
.top,
.modes,
.modes button {
  display: flex;
  align-items: center;
}
.top {
  justify-content: space-between;
  gap: 6px;
  padding: 11px 13px;
  background: linear-gradient(110deg, var(--tint), var(--panel));
}
select {
  min-width: 0;
  max-width: 70%;
  border: none;
  background: transparent;
  color: var(--ink);
  font-weight: 650;
  font-size: 13px;
}
select option {
  background: var(--panel);
}
.modes {
  padding: 3px;
  gap: 2px;
  border-radius: 9px;
  background: var(--panel);
  border: 1px solid var(--line);
}
.modes button {
  border: none;
  border-radius: 6px;
  padding: 6px;
  color: var(--muted);
  background: transparent;
  cursor: pointer;
}
.modes button:hover {
  color: var(--highlight);
  background: var(--tint);
}
.twrap {
  overflow: auto;
}
table {
  font-size: 12px;
  border-spacing: 0;
  width: 100%;
}
td,
th {
  padding: 9px 12px;
  white-space: nowrap;
  text-align: right;
  border-bottom: 1px solid var(--line);
}
th:first-child {
  position: sticky;
  left: 0;
  text-align: left;
  background: var(--panel);
  font-weight: 540;
}
thead,
small,
details {
  color: var(--muted);
}
svg[role="img"] {
  width: 100%;
  display: block;
  max-height: 212px;
}
.legend {
  display: grid;
  gap: 12px;
  padding: 14px;
}
.item {
  display: grid;
  align-items: center;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 6px 9px;
  font-size: 12px;
}
.item b {
  background: var(--tint);
  color: var(--highlight);
  text-align: center;
  border-radius: 6px;
  width: 21px;
  line-height: 21px;
}
.item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.track {
  grid-column: 2/-1;
  background: var(--surface-muted);
  height: 8px;
  border-radius: 6px;
}
.track i {
  display: block;
  height: 100%;
  border-radius: 6px;
  background: linear-gradient(90deg, #6754d7, #9385f7);
}
details {
  font-size: 11px;
  padding: 10px 14px;
  border-top: 1px solid var(--line);
  line-height: 1.65;
}
summary {
  cursor: pointer;
}
</style>
