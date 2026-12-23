<script setup lang="ts">
import { computed } from "vue";
import type { WorkloadPreview } from "../../contracts/generated/bridge-contracts";
import type { ArtifactManifestResponse } from "../../lib/api";
import { useI18n } from "../../i18n";
const { t } = useI18n();
const labels = {
  checkpoint: "中断检查点",
  rank_loss_detected: "检测到 Rank 失联",
  rank_takeover_attempt: "接管尝试结束",
  runtime_resume: "允许恢复调度",
  release: "释放 KV",
  allocate: "重新分配 KV",
  recompute: "上下文重算",
  next_output: "恢复后首次输出",
};
const paths = {
  runtime: "runtime-events:/events/",
  des: "request-attribution:/evidence/des_events/",
  operation: "request-attribution:/evidence/resource_operations/",
};
interface Recovery {
  plan: NonNullable<WorkloadPreview["recovery"]>;
  events_sha256: string;
  attribution_sha256: string;
  before: string[];
  after: string[];
  affected: string[];
  outputs: Record<string, number>;
  rows: Array<{
    kind: keyof typeof labels;
    time_ps: string | number;
    index: number;
    source: keyof typeof paths;
    request_id?: string;
    context_tokens?: string;
  }>;
}
const props = defineProps<{
  recovery: Recovery;
  manifest?: ArtifactManifestResponse | null;
  identity?: string;
  replay?: boolean;
}>();
const verified = computed(() => {
  const r = props.recovery,
    entries = props.manifest?.artifacts ?? [];
  return (
    entries.some((e) => e.artifact_id === "runtime-events" && e.sha256 === r.events_sha256) &&
    entries.some((e) => e.artifact_id === "request-attribution" && e.sha256 === r.attribution_sha256) &&
    r.plan &&
    ["first", "retry", "retain", "recompute"].includes(r.plan.mode) &&
    [1, 2].includes(r.plan.after_output_tokens) &&
    Array.isArray(r.affected) &&
    Array.isArray(r.before) &&
    Array.isArray(r.after) &&
    r.outputs &&
    Array.isArray(r.rows) &&
    r.rows.length > 0 &&
    r.rows[0]?.kind === "checkpoint" &&
    r.rows.filter((row) => row?.kind === "runtime_resume").length === 1 &&
    r.rows.every(
      (row) =>
        row &&
        Object.hasOwn(labels, row.kind) &&
        Object.hasOwn(paths, row.source) &&
        Number.isSafeInteger(row.index) &&
        row.index >= 0 &&
        /^\d+$/.test(String(row.time_ps)),
    )
  );
});
function target(time: string | number) {
  return {
    path: "/replay",
    query: {
      run: props.manifest?.run_id,
      cursor_ps: String(time),
      artifact_sha256: props.recovery.attribution_sha256,
      backend_identity: props.identity,
      schema_revision: props.manifest?.schema_set_revision,
    },
  };
}
</script>
<template>
  <details class="recovery-timeline" :open="!replay || !verified">
    <summary>
      {{ t("中断与恢复记录")
      }}<template v-if="verified">
        · {{ recovery.plan.request_id }} ·
        {{ t("输出 {count} 个 Token 后", { count: String(recovery.plan.after_output_tokens) }) }} ·
        {{
          recovery.plan.failed_device
            ? recovery.plan.mode === "retry"
              ? t("热备接管 · 延迟就绪")
              : t("热备接管 · 立即就绪")
            : recovery.plan.mode === "retain"
              ? t("暂停并保留 KV")
              : t("释放 KV 并原地重算")
        }}</template
      >
    </summary>
    <p v-if="!verified" role="alert">{{ t("恢复记录与事件或设备工件不匹配。") }}</p>
    <template v-else>
      <p>
        {{ t("受影响请求") }} · {{ recovery.affected.join(", ") }}
        <span class="metric">{{ t("实际输出") }}</span>
        <span v-for="(count, id) in recovery.outputs" :key="id" class="metric">{{ id }} {{ count }} Token</span>
      </p>
      <p v-if="recovery.plan.failed_device">
        <strong>TP {{ recovery.before.length }}</strong> · {{ recovery.before.join(" + ") }} →
        {{ recovery.after.join(" + ") }}
      </p>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>{{ t("事件时间 (ps)") }}</th>
              <th>{{ t("恢复事件") }}</th>
              <th>{{ t("涉及请求") }}</th>
              <th>{{ t("证据") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in recovery.rows" :key="row.source + row.index">
              <td>
                <RouterLink v-if="identity" :to="target(row.time_ps)" :title="t('在回放中定位')">{{
                  row.time_ps
                }}</RouterLink
                ><template v-else>{{ row.time_ps }}</template>
              </td>
              <td>
                {{ t(labels[row.kind])
                }}<template v-if="row.context_tokens"> · {{ row.context_tokens }} Token</template>
              </td>
              <td>{{ row.request_id ?? recovery.affected.join(", ") }}</td>
              <td><slot name="evidence-link" :source="paths[row.source] + row.index" label="恢复事件原始记录" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <small>{{ t("点击时间定位回放。允许恢复调度后，请求可能仍需等待资源。") }}</small>
    </template>
  </details>
</template>
<style scoped>
.recovery-timeline {
  margin: 10px 0;
  min-width: 0;
}
summary {
  font-weight: 600;
  cursor: pointer;
  scroll-margin-block-start: 84px;
}
p {
  margin: 8px 0;
}
.metric {
  margin-left: 14px;
}
.scroll {
  overflow: auto;
  max-height: 320px;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
th,
td {
  padding: 7px 12px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
th {
  background: var(--panel);
  position: sticky;
  top: 0;
}
small {
  display: block;
  color: var(--muted);
  margin-top: 8px;
}
</style>
