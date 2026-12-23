<script setup lang="ts">
import { computed } from "vue";
import { ArrowUpRight, BadgeCheck } from "@lucide/vue";
import { RouterLink } from "vue-router";
import type { AssistantSummary } from "../../lib/api/assistant-workspace";
import { vBarReveal } from "../../lib/bar-reveal";
import { formatNumber, formatPercent, formatPicoseconds, statusLabel } from "../../lib/format.js";
import { subsystemLabel } from "../../lib/subsystem-labels";
import { display } from "./display";

const props = defineProps<{ runs: AssistantSummary[]; tail: boolean; locked: boolean }>();
const first = computed(() => props.runs[0]);
const comparing = computed(() => props.runs.length === 2);
const metrics = [
  { label: "端到端延迟", key: "end_to_end_latency_us", unit: "µs", id: "run-result", source: "运行报告" },
  { label: "吞吐量", key: "throughput_requests_per_second", unit: "请求/s", id: "metrics", source: "性能指标" },
  { label: "完成请求", key: "complete_events", unit: "次", id: "runtime-summary", source: "运行时摘要" },
  { label: "网络记录", key: "fabric_record_count", unit: "条", id: "run-result", source: "运行报告" },
] as const;
const states: Record<string, string> = {
  rejected: "已拒绝",
  expected_absence: "预期缺省",
  missing: "缺失",
  unsupported_schema: "版本不支持",
  not_covered: "未覆盖",
  not_applicable: "不适用",
  preparing: "准备中",
  cancelled: "已取消",
};
function label(value?: string) {
  return value ? states[value] || display(statusLabel(value)) : "未报告";
}
function absent(run: AssistantSummary, artifact: string) {
  const item = run.evidence?.[artifact];
  if (!run.report) return label(run.status);
  return !item || item.state === "verified" ? "未报告" : label(item.state);
}
function metricValue(run: AssistantSummary, metric: (typeof metrics)[number]) {
  const value = run.report?.[metric.key];
  return value == null ? absent(run, metric.id) : formatNumber(value) + " " + metric.unit;
}
</script>

<template>
  <section class="results" :class="{ comparing }" aria-label="运行结果">
    <div v-for="(run, index) in runs" :key="run.run_id" class="identity">
      <b v-if="comparing">{{ index ? "B" : "A" }}</b>
      <div>
        <strong
          >{{ display(run.run_name || run.scenario_id || "仿真运行")
          }}<small v-if="run.backend_revision"> · {{ run.backend_revision.slice(0, 10) }}</small></strong
        >
        <small>{{ run.run_id }}</small>
      </div>
      <span>{{ label(run.status) }}</span>
    </div>
    <p v-if="first.failure_code">{{ display(first.failure_code) }}</p>
    <template v-if="runs.some((run) => run.report)">
      <template v-if="tail">
        <strong
          >尾延迟归因<span v-if="first.report?.tail_request?.id">
            · {{ display(first.report.tail_request.id) }}</span
          ></strong
        >
        <div v-for="(row, i) in first.report?.attribution_ranking" :key="i" class="factor">
          <div>
            <b>{{ display(row.component_code || row.subsystem || "未报告") }}</b>
            <span :title="row.score_ps == null ? undefined : row.score_ps + ' ps'">{{
              row.score_ps == null ? "未报告" : formatPicoseconds(row.score_ps)
            }}</span>
            <strong>{{ row.share == null ? "未报告" : formatPercent(row.share, 3) }}</strong>
          </div>
          <div v-if="row.share != null && row.share >= 0 && row.share <= 1" class="track">
            <i v-bar-reveal :style="{ width: row.share * 100 + '%' }" />
          </div>
        </div>
        <p v-if="!first.report?.attribution_ranking?.length">
          尾延迟归因记录 · {{ first.report?.attribution_ranking ? "0 条" : absent(first, "tail-cause-chain") }}
        </p>
        <small v-else>占比来自该对象的尾延迟归因报告</small>
      </template>
      <template v-else>
        <table>
          <thead v-if="comparing">
            <tr>
              <th>指标</th>
              <th>A</th>
              <th>B</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="metric in metrics" :key="metric.key">
              <th :title="metric.source + ' · ' + metric.key">{{ metric.label }}</th>
              <td v-for="run in runs" :key="run.run_id">{{ metricValue(run, metric) }}</td>
            </tr>
            <tr>
              <th>报告完整度</th>
              <td v-for="run in runs" :key="run.run_id">
                {{
                  run.report?.completeness == null
                    ? absent(run, "run-result")
                    : formatPercent(run.report.completeness, 2)
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </template>
      <div v-for="(run, index) in runs" :key="run.run_id" class="scope">
        <p>
          <b v-if="comparing">{{ index ? "B" : "A" }} · </b>{{ display(run.scenario_id || "场景未报告") }} ·
          {{ label(run.report?.source_mode) }} · {{ label(run.report?.validation_lane) }}
        </p>
        <p>
          报告{{ run.report?.status ? label(run.report.status) : absent(run, "run-result") }} · 请求精度
          {{ label(run.fidelity_policy) }}
        </p>
        <details>
          <summary><BadgeCheck :size="14" />实际精度与指标来源</summary>
          <p v-if="run.report?.des_completion_state">DES 执行 · {{ label(run.report.des_completion_state) }}</p>
          <p v-if="!run.report?.resolved_fidelity?.length">实际精度 · {{ absent(run, "run-result") }}</p>
          <p v-for="entry in run.report?.resolved_fidelity" :key="entry.subsystem">
            {{ subsystemLabel(entry.subsystem) }} · {{ label(entry.actual_fidelity || entry.state)
            }}{{ entry.downgraded ? " · 降级" : "" }}{{ entry.fallback ? " · 回退" : "" }}
          </p>
          <p v-if="run.report?.allowed_claim_scope">结论范围 · {{ label(run.report.allowed_claim_scope) }}</p>
          <template v-if="!tail"
            ><p v-for="metric in metrics" :key="metric.key">{{ metric.source }} · {{ metric.key }}</p></template
          >
          <p v-else>尾延迟归因 · attribution_ranking</p>
          <p v-for="(item, id) in run.evidence" :key="id" :title="item.sha256">
            {{ id }} · {{ item.state === "verified" ? "SHA-256 已核验" : label(item.state) }}
            {{ item.reason ? display(item.reason) : "" }}
          </p>
        </details>
        <div v-if="!locked && run.report" class="links">
          <RouterLink :to="{ name: 'overview', query: { run: run.run_id } }"
            >打开报告<ArrowUpRight :size="13"
          /></RouterLink>
          <RouterLink :to="{ name: 'metrics', query: { run: run.run_id } }"
            >性能与瓶颈<ArrowUpRight :size="13"
          /></RouterLink>
          <RouterLink :to="{ name: 'replay', query: { run: run.run_id } }"
            >执行回放<ArrowUpRight :size="13"
          /></RouterLink>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.results {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.identity {
  display: flex;
  align-items: center;
  gap: 8px;
  border-radius: 12px;
  background: var(--tint);
  padding: 12px;
}
.identity > div {
  min-width: 0;
  flex: 1;
}
.identity span,
.identity b {
  color: var(--highlight);
  font-weight: 600;
  white-space: nowrap;
}
small,
p,
th {
  font-size: 12px;
  color: var(--muted);
  font-weight: 450;
  margin: 0;
}
small {
  display: block;
  overflow-wrap: anywhere;
}
table {
  border-collapse: collapse;
  table-layout: fixed;
  width: 100%;
}
td,
th {
  padding: 9px 2px;
  border-bottom: 1px solid var(--line);
  text-align: right;
}
th:first-child {
  text-align: left;
  width: 30%;
}
td {
  font-weight: 620;
}
.comparing td {
  font-size: 12px;
}
.factor div,
.links,
.links a,
summary {
  display: flex;
  gap: 6px;
  align-items: center;
}
.factor b {
  font-weight: 550;
  flex: 1;
}
.factor span {
  font-size: 12px;
  color: var(--muted);
}
.factor strong {
  min-width: 68px;
  text-align: right;
}
.track {
  margin-top: 6px;
  border-radius: 4px;
  height: 6px;
  background: var(--surface-muted);
  overflow: hidden;
}
.track i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #6863e9, #8295ff);
  border-radius: inherit;
}
.scope {
  display: grid;
  gap: 6px;
}
summary {
  cursor: pointer;
  color: var(--highlight);
  padding: 6px 0;
  font-weight: 550;
}
summary::after {
  content: "+";
  margin-left: auto;
}
details[open] summary::after {
  content: "−";
}
details p {
  padding: 3px 0;
  overflow-wrap: anywhere;
}
.links {
  gap: 12px;
  flex-wrap: wrap;
}
.links a {
  gap: 2px;
  color: var(--highlight);
  font-size: 12px;
  text-decoration: none;
}
.links a:hover {
  text-decoration: underline;
}
</style>
