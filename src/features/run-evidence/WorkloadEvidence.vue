<script setup lang="ts">
import PdTransfers from "./PdTransfers.vue";
import RecoveryTimeline from "./RecoveryTimeline.vue";
import OnlineSchedule from "./OnlineSchedule.vue";
import WorkloadSource from "../../components/WorkloadSource.vue";
import type { WorkloadCatalog } from "../../contracts/generated/bridge-contracts";
import { computed, watch } from "vue";
import { queryClient } from "../../lib/query-client";
import { useQuery } from "@tanstack/vue-query";
import { bridgeApi } from "../../lib/api";
import type { ArtifactManifestResponse } from "../../lib/api";
import { useI18n } from "../../i18n";

const props = defineProps<{
  runId?: string | null;
  manifest?: ArtifactManifestResponse | null;
  backend?: string;
  compact?: boolean;
  replayOnly?: boolean;
  identity?: string;
}>();
const { t } = useI18n();
const roles = {
  request: "请求输入",
  batch: "批次输入",
  iteration: "迭代输入",
  tile_execution: "分片执行输入",
  kv_cache: "KV 输入",
  network_flow: "网络流输入",
};
const entry = computed(() =>
  props.manifest?.run_id === props.runId
    ? props.manifest?.artifacts.find((a) => a.artifact_id === "workload-evidence")
    : undefined,
);
interface Evidence {
  report_mode?: "request_metrics_only" | "full";
  pd_handoff?: InstanceType<typeof PdTransfers>["$props"]["pd"];
  hardware?: {
    dtype: string;
    reserve_gb: number;
    catalog_sha256: string;
    attribution_sha256: string;
    calibration_status: string;
    devices: Array<{
      endpoint: string;
      rank: number;
      model: string;
      device_memory_bytes: number;
      peak_tflops: number;
      memory_bandwidth_GBps: number;
      finished_last?: boolean;
      operation_index: number;
      call_id: string;
      start_time_ps: number | string;
      completion_time_ps: number | string;
    }>;
  };
  recovery?: InstanceType<typeof RecoveryTimeline>["$props"]["recovery"];
  schedule?: InstanceType<typeof OnlineSchedule>["$props"]["schedule"];
  resource: WorkloadCatalog["items"][number];
  run_id: string;
  schema_version: string;
  physical_run_id?: string;
  entry_sha256?: string;
  request_count?: number;
  sampling?: {
    dataset_id: string;
    selected_records: Array<{
      request_id: string;
      source_record_id: string;
      prompt_tokens: number;
      decode_tokens: number;
    }>;
  };
  execution: {
    path: string;
    engine: string | null;
    batch_source: string;
    semantic_profile_applied: boolean | null;
    issued_calls_by_phase: Record<string, number>;
    device_completions?: number;
  };
  roles: Record<keyof typeof roles, number>;
  resolution: Array<{ subsystem: string; requested_fidelity: string; actual_fidelity: string }>;
  input_sha256: string;
}
const query = useQuery(
  {
    enabled: computed(() => Boolean(props.runId && entry.value)),
    queryKey: computed(() => [
      "run-evidence",
      props.runId,
      props.backend,
      props.manifest?.schema_set_revision,
      "artifact",
      "workload-evidence",
      entry.value?.sha256,
    ]),
    queryFn: async () => {
      const value = (await bridgeApi.getVerifiedArtifact(props.runId!, entry.value!)) as Evidence;
      if (
        value.run_id !== props.runId ||
        value.schema_version !== "tilesim.bridge.workload_evidence.v1" ||
        !value.resource?.label ||
        (value.resource.pd_profile &&
          (!value.pd_handoff ||
            value.pd_handoff.requests?.length !== value.request_count ||
            !value.pd_handoff.requests.every((row) => Array.isArray(row.transfers) && row.transfers.length > 0))) ||
        (value.report_mode === "request_metrics_only" && value.resource.resource_id !== "dense_timing") ||
        (value.request_count != null && value.request_count !== value.resource.request_count) ||
        (value.resource.physical_run_id != null && value.resource.physical_run_id !== value.physical_run_id) ||
        (value.resource.kind === "empirical" && value.sampling?.selected_records?.length !== value.request_count) ||
        (value.resource.online_scheduling && (!value.schedule?.rows?.length || !value.schedule.policy)) ||
        !value.execution?.path ||
        !value.roles ||
        !Array.isArray(value.resolution) ||
        !Object.keys(roles).every((k) => Object.hasOwn(value.roles, k))
      )
        throw new Error("Invalid workload evidence");
      return value;
    },
    retry: false,
  },
  queryClient,
);
const evidence = query.data;
const emit = defineEmits<{ reportMode: [mode: Evidence["report_mode"]] }>();
watch(
  evidence,
  (value) => {
    if (value?.run_id === props.runId) emit("reportMode", value?.report_mode);
  },
  { immediate: true },
);
const hardwareValid = computed(() => {
  const hw = evidence.value?.hardware;
  return (
    hw?.calibration_status === "spec_only" &&
    Array.isArray(hw.devices) &&
    [1, 2].includes(hw.devices.length) &&
    hw.devices.every(
      (row, index) =>
        row?.rank === index &&
        row.endpoint === "gpu" + index &&
        Number.isSafeInteger(row.operation_index) &&
        row.operation_index >= 0 &&
        row.call_id &&
        row.call_id === hw.devices[0].call_id &&
        evidence.value?.resource.hardware_catalog?.some((spec) => spec.id === row.model),
    ) &&
    !!hw.catalog_sha256 &&
    hw.catalog_sha256 === evidence.value?.resource.catalog_sha256 &&
    props.manifest?.artifacts.some(
      (row) => row.artifact_id === "request-attribution" && row.sha256 === hw.attribution_sha256,
    )
  );
});
</script>

<template>
  <div
    v-if="
      entry &&
      (!replayOnly ||
        evidence?.recovery ||
        evidence?.pd_handoff ||
        evidence?.report_mode === 'request_metrics_only' ||
        query.isError.value)
    "
    :class="compact ? 'workload-summary' : 'panel workload-evidence'"
  >
    <p v-if="query.isError.value" role="alert">{{ t("工作负载证据校验失败") }}</p>
    <template v-else-if="evidence">
      <p v-if="evidence.report_mode === 'request_metrics_only'">
        <strong>{{ t("精简报告") }}</strong> ·
        {{ t("仅保留请求指标、运行事件与验证结果。回放和逐请求归因需完整重跑。") }}
      </p>
      <span v-if="compact && evidence.pd_handoff"
        >{{ evidence.pd_handoff.layout_id }} ·
        {{ evidence.pd_handoff.chunk_bytes ? evidence.pd_handoff.chunk_bytes + " B" : t("整次传输") }} ·
      </span>
      <PdTransfers
        v-if="!compact && evidence.pd_handoff"
        :pd="evidence.pd_handoff"
        :manifest="manifest"
        :replay="replayOnly"
      >
        <template #evidence-link="link"><slot name="evidence-link" v-bind="link" /></template>
      </PdTransfers>
      <RecoveryTimeline
        v-if="!compact && evidence.recovery"
        :recovery="evidence.recovery"
        :manifest="manifest"
        :identity="identity"
        :replay="replayOnly"
      >
        <template #evidence-link="link"><slot name="evidence-link" v-bind="link" /></template>
      </RecoveryTimeline>
      <template v-if="!replayOnly">
        <strong>{{ t("实际执行") }} · {{ evidence.resource.label }}</strong>
        <span>
          <template v-if="evidence.execution.engine"> · {{ evidence.execution.engine }}</template> ·
          {{
            evidence.execution.batch_source === "engine_selected" ? t("引擎动态组批") : evidence.execution.batch_source
          }}
          · {{ evidence.execution.path }}</span
        >
        <template v-if="!compact">
          <p><WorkloadSource :resource="evidence.resource" /> · {{ t("合成示例，仅供探索。运行使用 DES。") }}</p>
          <p>
            {{ evidence.resource.model_id }} · {{ evidence.request_count ?? evidence.resource.request_count }}
            {{ t("个请求") }}
            <template v-if="evidence.execution.semantic_profile_applied != null">
              · {{ evidence.execution.semantic_profile_applied ? t("已应用引擎语义") : t("未应用引擎语义") }}
            </template>
          </p>
          <p v-for="(count, phase) in evidence.execution.issued_calls_by_phase" :key="phase">
            {{ phase }} · {{ count }}
          </p>
          <p v-if="evidence.execution.device_completions != null">
            {{ t("设备完成次数") }} · {{ evidence.execution.device_completions }}
          </p>
          <details v-if="evidence.hardware" class="device-placements">
            <summary>
              {{ t("设备命中与并行布局") }} · TP {{ evidence.hardware.devices?.length }} · {{ evidence.hardware.dtype }}
            </summary>
            <p v-if="!hardwareValid" role="alert">{{ t("设备记录与工件清单不匹配。") }}</p>
            <template v-else>
              <p>{{ t("厂商规格，未经实测校准。每卡预留 {gb} GB。", { gb: String(evidence.hardware.reserve_gb) }) }}</p>
              <p>{{ t("下表时间只对应首层预填充的 norm_qkv 操作。") }}</p>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>{{ t("设备型号") }}</th>
                      <th>{{ t("可用显存（字节）") }}</th>
                      <th>TFLOPS · GB/s</th>
                      <th>{{ t("开始 / 完成 (ps)") }}</th>
                      <th>{{ t("证据") }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="d in evidence.hardware.devices" :key="d.endpoint">
                      <td>
                        {{ d.rank }} · {{ d.endpoint }}
                        <strong v-if="d.finished_last"> · {{ t("此操作最后完成") }}</strong>
                      </td>
                      <td>{{ d.model }}</td>
                      <td>{{ d.device_memory_bytes }}</td>
                      <td>{{ d.peak_tflops }} · {{ d.memory_bandwidth_GBps }}</td>
                      <td>{{ d.start_time_ps }} / {{ d.completion_time_ps }}</td>
                      <td>
                        <slot
                          name="evidence-link"
                          :source="`request-attribution:/evidence/resource_operations/${d.operation_index}`"
                          label="设备操作记录"
                        />
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>
          </details>
          <OnlineSchedule
            v-if="evidence.schedule"
            :key="evidence.run_id"
            :schedule="evidence.schedule"
            :manifest="manifest"
          >
            <template #evidence-link="link"><slot name="evidence-link" v-bind="link" /></template>
          </OnlineSchedule>
          <details>
            <summary>{{ t("输入消费与求解粒度") }}</summary>
            <p v-if="evidence.physical_run_id">
              {{ t("物理运行 ID") }} · <code>{{ evidence.physical_run_id }}</code>
            </p>
            <p v-if="evidence.entry_sha256">
              {{ t("执行入口摘要") }} · <code>{{ evidence.entry_sha256 }}</code>
            </p>
            <template v-if="evidence.sampling">
              <p>{{ evidence.sampling.dataset_id }} · {{ t("按输入与输出长度成对抽样，允许重复。") }}</p>
              <p v-for="row in evidence.sampling.selected_records" :key="row.request_id">
                {{ row.request_id }} ← {{ row.source_record_id }} · {{ t("输入长度") }} {{ row.prompt_tokens }} ·
                {{ t("输出长度") }} {{ row.decode_tokens }}
              </p>
            </template>
            <p>{{ t("次数表示对输入记录的实际读取。零次读取仍可能由引擎生成对应事件。") }}</p>
            <dl>
              <div v-for="(label, key) in roles" :key="key">
                <dt>{{ t(label) }}</dt>
                <dd>{{ evidence.roles[key] }}</dd>
              </div>
            </dl>
            <p>{{ t("请求粒度 → 实际粒度") }}</p>
            <dl>
              <div v-for="row in evidence.resolution" :key="row.subsystem">
                <dt>{{ row.subsystem }}</dt>
                <dd>{{ row.requested_fidelity }} → {{ row.actual_fidelity }}</dd>
              </div>
            </dl>
            <p>
              {{ t("输入摘要") }} · <code>{{ evidence.input_sha256 }}</code>
            </p>
          </details>
        </template>
      </template>
    </template>
  </div>
</template>
<style scoped>
.workload-summary,
.workload-evidence {
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.65;
}
.workload-evidence {
  padding: 18px;
}
.workload-evidence summary {
  cursor: pointer;
  font-weight: 600;
}
.workload-evidence dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 8px;
}
.workload-evidence dl div {
  padding: 8px;
  background: #64748b0d;
  border-radius: 8px;
}
.workload-evidence dd {
  margin: 0;
  font-weight: 600;
}
.table-wrap {
  overflow-x: auto;
}
.device-placements table {
  width: 100%;
  border-collapse: collapse;
}
.device-placements th {
  background: #64748b0d;
}
.device-placements {
  margin: 12px 0;
}
.device-placements th,
.device-placements td {
  padding: 8px;
  text-align: left;
  white-space: nowrap;
}
</style>
