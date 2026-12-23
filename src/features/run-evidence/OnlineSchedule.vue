<script setup lang="ts">
import { computed, ref } from "vue";
import type { WorkloadPreview } from "../../contracts/generated/bridge-contracts";
import type { ArtifactManifestResponse } from "../../lib/api";
import { useI18n } from "../../i18n";

interface Schedule {
  policy: NonNullable<WorkloadPreview["online_policy"]>;
  engine_version: string;
  events_sha256: string;
  attribution_sha256: string;
  rows: Array<{
    event_index: number;
    time_ps: number | string;
    phase: "discard" | "mixed" | "prefill" | "decode";
    batch_id?: string;
    iteration_id?: string;
    call_id?: string;
    members: string[];
    prefill_tokens?: number;
    decode_tokens?: number;
    recompute?: boolean;
    operation_index?: number;
  }>;
}
const props = defineProps<{ schedule: Schedule; manifest?: ArtifactManifestResponse | null }>();
const { t } = useI18n();
const filter = ref("");
const members = computed(() => [...new Set(props.schedule.rows.flatMap((row) => row.members))]);
const rows = computed(() => props.schedule.rows.filter((row) => !filter.value || row.members.includes(filter.value)));
const strategies = { native: "完整预填充优先", fair: "公平调度", mixed: "解码优先混批" };
const phases = { discard: "回收 KV", mixed: "混批", prefill: "Prefill", decode: "Decode" };
const verified = computed(() => {
  const entries = props.manifest?.artifacts ?? [];
  return (
    entries.some((e) => e.artifact_id === "runtime-events" && e.sha256 === props.schedule.events_sha256) &&
    entries.some((e) => e.artifact_id === "request-attribution" && e.sha256 === props.schedule.attribution_sha256)
  );
});
</script>
<template>
  <details class="online-schedule">
    <summary>{{ t("调度记录与 KV 回收") }} · {{ t(strategies[schedule.policy.scheduler]) }}</summary>
    <p>
      {{ t("已提交策略") }} · {{ schedule.engine_version }} · {{ t("活跃请求上限") }}
      {{ schedule.policy.max_active_requests }} · {{ t("每批请求上限") }} {{ schedule.policy.max_batch_size }} ·
      {{ t("每轮 Token 预算") }} {{ schedule.policy.max_batch_tokens }} · KV
      {{ schedule.policy.kv_capacity_tokens }} Token ·
      {{ schedule.policy.incremental_kv ? t("按需分配 KV") : t("预留完整序列容量") }}
    </p>
    <p v-if="!verified" role="alert">{{ t("运行事件或设备操作与调度记录不匹配。") }}</p>
    <template v-else>
      <div class="schedule-controls">
        <label
          >{{ t("按请求筛选") }}
          <select v-model="filter">
            <option value="">{{ t("所有请求") }}</option>
            <option v-for="id in members" :key="id" :value="id">{{ id }}</option>
          </select></label
        >
        <span>{{ t("显示完整批次成员。重算恢复上下文，不额外生成 Token。") }}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{{ t("事件时间 (ps)") }}</th>
              <th>{{ t("批次与迭代") }}</th>
              <th>{{ t("执行阶段") }}</th>
              <th>{{ t("涉及请求") }}</th>
              <th>Prefill / Decode (Token)</th>
              <th>{{ t("证据") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.event_index">
              <td>{{ row.time_ps }}</td>
              <td>
                {{ row.batch_id ?? "—" }}<small>{{ row.iteration_id }}</small>
              </td>
              <td>
                {{ row.phase === "discard" || row.phase === "mixed" ? t(phases[row.phase]) : phases[row.phase] }}
                <strong v-if="row.recompute">{{ t("上下文重算") }}</strong>
              </td>
              <td>{{ row.members.join(", ") }}</td>
              <td>{{ row.phase === "discard" ? "—" : row.prefill_tokens + " / " + row.decode_tokens }}</td>
              <td>
                <slot
                  name="evidence-link"
                  :source="`runtime-events:/events/${row.event_index}`"
                  label="发批或回收事件"
                />
                <slot
                  v-if="row.operation_index != null"
                  name="evidence-link"
                  :source="`request-attribution:/evidence/resource_operations/${row.operation_index}`"
                  label="设备操作记录"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </details>
</template>
<style scoped>
.online-schedule {
  margin: 12px 0;
  min-width: 0;
}
.online-schedule summary {
  cursor: pointer;
  font-weight: 600;
}
.schedule-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  margin: 10px 0;
}
.schedule-controls span,
small {
  color: var(--muted);
}
.schedule-controls select {
  padding: 5px 8px;
  border: 1px solid #64748b66;
  border-radius: 6px;
  color: inherit;
  background: var(--surface, white);
}
.table-wrap {
  overflow-x: auto;
}
td,
th {
  text-align: left;
  white-space: nowrap;
  padding: 8px 10px;
}
small,
strong {
  display: block;
}
strong {
  color: var(--accent, #2563eb);
}
td a + a {
  margin-left: 8px;
}
</style>
