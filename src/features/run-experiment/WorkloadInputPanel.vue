<script setup lang="ts">
import RecoveryPlanForm from "./RecoveryPlanForm.vue";
import DenseHardwareForm from "./DenseHardwareForm.vue";
import WorkloadSource from "../../components/WorkloadSource.vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { queryClient } from "../../lib/query-client";
import { useQuery } from "@tanstack/vue-query";
import { generatedBridgeClient } from "../../lib/api/client";
import { useI18n } from "../../i18n";
import type { WorkloadPreview } from "../../contracts/generated/bridge-contracts";

const props = defineProps<{
  backend: string;
  revision: string;
  locked: boolean;
  draft?: Pick<WorkloadPreview["resource"], "resource_id" | "sha256"> &
    Pick<WorkloadPreview, "pd_handoff" | "report_mode">;
}>();
const preview = defineModel<WorkloadPreview | null>({ required: true });
const { t } = useI18n();
const selected = ref(props.draft?.resource_id ?? "");
const layout = ref("");
const split = ref(false);
const chunk = ref<number | string>(4096);
const compact = ref(false);
type Policy = NonNullable<WorkloadPreview["online_policy"]>;
const policy = ref<Policy>({
  scheduler: "native",
  max_active_requests: 2,
  max_batch_size: 2,
  max_batch_tokens: 32,
  kv_capacity_tokens: 32,
  incremental_kv: true,
});
const recovery = ref<WorkloadPreview["recovery"]>();
const hardware = ref<WorkloadPreview["hardware"]>();
const pending = ref(false);
const problem = ref("");
const catalog = useQuery(
  {
    queryKey: computed(() => ["workload-resources", props.backend, props.revision]),
    queryFn: () => generatedBridgeClient.listWorkloads(),
    staleTime: 30000,
    retry: false,
  },
  queryClient,
);
const items = computed(() => catalog.data.value?.items ?? []);
const item = computed(
  () => items.value.find((x) => x.resource_id === selected.value) ?? (selected.value ? undefined : items.value[0]),
);
const profile = computed(() => item.value?.pd_profile);
const devices = computed(() => profile.value?.layouts.find((x) => x.layout_id === layout.value));
const invalidChunk = computed(
  () =>
    !!profile.value &&
    split.value &&
    (typeof chunk.value !== "number" ||
      !Number.isSafeInteger(chunk.value) ||
      chunk.value < profile.value.min_chunk_bytes ||
      chunk.value > profile.value.max_chunk_bytes),
);
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function reset() {
  generation++;
  clearTimeout(timer);
  preview.value = null;
  pending.value = false;
  problem.value = "";
}
watch(
  policy,
  () => {
    if (policy.value.max_batch_size > policy.value.max_active_requests)
      policy.value.max_batch_size = policy.value.max_active_requests;
    reset();
  },
  { deep: true, flush: "sync" },
);
watch(
  [layout, split, chunk, compact],
  () => {
    if (compact.value) hardware.value = undefined;
    reset();
  },
  { flush: "sync" },
);
watch(recovery, reset, { deep: true, flush: "sync" });
watch(hardware, reset, { deep: true, flush: "sync" });
watch(
  [() => item.value?.resource_id, () => item.value?.catalog_sha256, () => item.value?.sha256],
  () => {
    layout.value = profile.value?.default_layout_id ?? "";
    split.value = compact.value = false;
    chunk.value = profile.value?.allowed_chunk_bytes[0] ?? 4096;
    recovery.value = undefined;
    hardware.value = undefined;
    reset();
  },
  { flush: "sync", immediate: true },
);
let restored = false;
watch(
  items,
  (rows) => {
    if (!props.draft || restored || !rows.length) return;
    restored = true;
    const { sha256, pd_handoff: pd, report_mode: mode } = props.draft;
    if (
      !item.value ||
      item.value.sha256 !== sha256 ||
      (pd && !profile.value?.layouts.some((x) => x.layout_id === pd.layout_id)) ||
      (mode && !item.value.report_modes?.includes(mode))
    ) {
      problem.value = t("历史配置已变化，请重新选择资源并预检。");
      return;
    }
    if (pd) {
      layout.value = pd.layout_id;
      split.value = pd.chunk_bytes !== undefined;
      chunk.value = pd.chunk_bytes ?? 4096;
    }
    compact.value = mode === "request_metrics_only";
  },
  { immediate: true },
);
type RecoveryProfile = WorkloadPreview["resource"]["recovery_profile"];
function matchesProfile(expected: RecoveryProfile, received: RecoveryProfile) {
  if (!expected || !received) return expected === received;
  return (Object.keys(expected) as Array<keyof typeof expected>).every(
    (key) => JSON.stringify(expected[key]) === JSON.stringify(received[key]),
  );
}
async function check() {
  reset();
  const resource = item.value;
  if (!resource || invalidChunk.value || (resource.pd_profile && !devices.value)) return;
  const pd = resource.pd_profile
    ? { layout_id: layout.value, ...(split.value ? { chunk_bytes: Number(chunk.value) } : {}) }
    : undefined;
  const reportMode = resource.report_modes ? (compact.value ? "request_metrics_only" : "full") : undefined;
  const current = generation;
  pending.value = true;
  try {
    const submitted = resource.online_scheduling ? { ...policy.value } : undefined;
    const device = resource.hardware_catalog?.length ? hardware.value : undefined;
    const plan = resource.recovery_profile && recovery.value ? { ...recovery.value } : undefined;
    const result = await generatedBridgeClient.previewWorkload({
      ...(pd ? { pd_handoff: pd } : {}),
      ...(reportMode ? { report_mode: reportMode } : {}),
      ...(plan ? { recovery: plan } : {}),
      ...(device ? { hardware: device } : {}),
      ...(submitted ? { online_policy: submitted } : {}),
      resource_id: resource.resource_id,
      sha256: resource.sha256,
    });
    if (current !== generation) return;
    const ttl = Number(result.expires_at) * 1000 - Date.now();
    if (
      result.schema_set_revision !== props.revision ||
      result.resource.resource_id !== resource.resource_id ||
      result.resource.sha256 !== resource.sha256 ||
      result.resource.kind !== resource.kind ||
      result.report_mode !== reportMode ||
      (result.pd_handoff !== undefined) !== (pd !== undefined) ||
      result.pd_handoff?.layout_id !== pd?.layout_id ||
      result.pd_handoff?.chunk_bytes !== pd?.chunk_bytes ||
      JSON.stringify(resource.pd_profile) !== JSON.stringify(result.resource.pd_profile) ||
      JSON.stringify(resource.report_modes) !== JSON.stringify(result.resource.report_modes) ||
      result.resource.catalog_sha256 !== resource.catalog_sha256 ||
      result.recovery?.request_id !== plan?.request_id ||
      result.recovery?.mode !== plan?.mode ||
      result.recovery?.after_output_tokens !== plan?.after_output_tokens ||
      result.recovery?.failed_device !== plan?.failed_device ||
      !matchesProfile(resource.recovery_profile, result.resource.recovery_profile) ||
      result.hardware?.dtype !== device?.dtype ||
      result.hardware?.reserve_gb !== device?.reserve_gb ||
      JSON.stringify(result.hardware?.devices) !== JSON.stringify(device?.devices) ||
      result.resource.delivery_profile !== resource.delivery_profile ||
      result.resource.online_scheduling !== resource.online_scheduling ||
      (submitted
        ? (Object.keys(submitted) as (keyof Policy)[]).some((key) => submitted[key] !== result.online_policy?.[key])
        : result.online_policy !== undefined) ||
      result.resource.request_count !== resource.request_count ||
      result.resource.model_id !== resource.model_id ||
      !/^[0-9a-f]{32}$/.test(result.preview_id) ||
      !/^[a-f0-9]{64}$/.test(result.input_sha256) ||
      !Number.isFinite(ttl) ||
      ttl > 610000 ||
      ttl <= 0
    )
      throw new Error();
    preview.value = result;
    timer = setTimeout(
      () => {
        reset();
        problem.value = t("预检已过期，请重新检查。");
      },
      Math.min(ttl, 600000),
    );
  } catch {
    if (current === generation) problem.value = t("预检失败，请刷新资源列表后重试。");
  } finally {
    if (current === generation) pending.value = false;
  }
}
watch(
  [
    () => props.backend,
    () => props.revision,
    () => item.value?.resource_id,
    () => item.value?.sha256,
    () => item.value?.online_scheduling,
    () => item.value?.recovery_profile,
    () => item.value?.pd_profile,
    () => item.value?.report_modes,
  ],
  reset,
  {
    flush: "sync",
  },
);
onBeforeUnmount(reset);
</script>
<template>
  <section class="workload-input" :aria-label="t('已登记工作负载')">
    <label class="field"
      >{{ t("工作负载资源") }}
      <select
        v-if="items.length"
        :disabled="locked"
        :value="item?.resource_id"
        @change="selected = ($event.target as HTMLSelectElement).value"
      >
        <option v-for="row in items" :key="row.resource_id" :value="row.resource_id">
          {{
            row.pd_profile
              ? t("物理 PD 分离 · Dense")
              : row.recovery_profile
                ? t("中断与热备 · Dense TP2")
                : row.online_scheduling
                  ? t("在线调度 · Dense")
                  : row.delivery_profile
                    ? t("流式交付 · Dense")
                    : row.label
          }}
        </option>
      </select>
    </label>
    <span v-if="catalog.isPending.value">{{ t("正在读取资源…") }}</span>
    <span v-else-if="!item">{{ t("暂无可用的工作负载。") }}</span>
    <span v-else>{{ item.model_id }} · {{ item.request_count }} {{ t("个请求") }} · {{ item.bytes }} B</span>
    <fieldset v-if="profile" class="online-policy" :disabled="locked">
      <legend>{{ t("KV 交接") }}</legend>
      <label
        >{{ t("设备布局") }}
        <select v-model="layout">
          <option v-for="group in profile.layouts" :key="group.layout_id" :value="group.layout_id">
            TP {{ group.prefill_devices.length }} → TP {{ group.decode_devices.length }}
          </option>
        </select>
      </label>
      <label
        >{{ t("交接方式") }}
        <select v-model="split">
          <option :value="false">{{ t("整次传输") }}</option>
          <option :value="true">{{ t("分块传输") }}</option>
        </select>
      </label>
      <label v-if="split"
        >{{ t("每块上限（字节）") }}
        <input
          v-model.number="chunk"
          type="number"
          step="1"
          :min="profile.min_chunk_bytes"
          :max="profile.max_chunk_bytes"
          :aria-invalid="invalidChunk"
          list="pd-sizes"
        />
        <datalist id="pd-sizes">
          <option v-for="size in profile.allowed_chunk_bytes" :key="size" :value="size" />
        </datalist>
      </label>
      <p v-if="invalidChunk" role="alert">
        {{ t("请输入范围内的整数字节数") }} · {{ profile.min_chunk_bytes }} – {{ profile.max_chunk_bytes }}
      </p>
      <p v-if="devices">
        Prefill {{ devices.prefill_devices.join(", ") }} → Decode {{ devices.decode_devices.join(", ") }} ·
        {{ t("所有 Rank 的 KV 到齐后才继续解码。") }}
      </p>
    </fieldset>
    <label v-if="item?.report_modes?.includes('request_metrics_only')"
      >{{ t("报告模式") }}
      <select v-model="compact" :disabled="locked">
        <option :value="false">{{ t("完整报告") }}</option>
        <option :value="true">{{ t("精简报告") }}</option>
      </select>
    </label>
    <p v-if="compact">{{ t("仅保留请求指标、运行事件与验证结果。回放和逐请求归因需完整重跑。") }}</p>
    <RecoveryPlanForm
      v-if="item?.recovery_profile"
      v-model="recovery"
      :profile="item.recovery_profile"
      :locked="locked"
    />
    <DenseHardwareForm
      v-if="!compact && item?.hardware_catalog?.length"
      v-model="hardware"
      :resource="item"
      :locked="locked"
      class="hardware-input"
    />
    <fieldset v-if="item?.online_scheduling" class="online-policy" :disabled="locked">
      <legend>{{ t("在线调度与 KV 策略") }}</legend>
      <p>{{ t("两条请求同时到达，每条输入 16 个 Token，输出 5 个 Token。每个 KV 块容纳 16 个 Token。") }}</p>
      <label
        >{{ t("调度策略") }}
        <select v-model="policy.scheduler">
          <option value="native">{{ t("完整预填充优先") }}</option>
          <option value="fair">{{ t("公平调度") }}</option>
          <option value="mixed">{{ t("解码优先混批") }}</option>
        </select>
      </label>
      <label
        >{{ t("活跃请求上限") }}
        <select v-model="policy.max_active_requests">
          <option v-for="n in [1, 2]" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label
        >{{ t("每批请求上限") }}
        <select v-model="policy.max_batch_size">
          <option v-for="n in policy.max_active_requests" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label
        >{{ t("每轮 Token 预算") }}
        <select v-model="policy.max_batch_tokens">
          <option v-for="n in [16, 24, 32]" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label
        >{{ t("KV 容量（Token）") }}
        <select v-model="policy.kv_capacity_tokens">
          <option v-for="n in [32, 64]" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label class="incremental"
        ><input v-model="policy.incremental_kv" type="checkbox" />{{
          t("按需分配 KV，容量不足时允许回收并重算")
        }}</label
      >
      <p v-if="policy.scheduler === 'mixed'">
        {{ t("先为解码保留预算，再用剩余额度分块预填充。实际混批取决于请求进度和 KV 容量。") }}
      </p>
    </fieldset>
    <button
      type="button"
      class="button button--secondary"
      :disabled="locked || pending || !item || invalidChunk"
      @click="check"
    >
      {{ t("检查运行输入") }}
    </button>
    <p v-if="item"><WorkloadSource :resource="item" /> · {{ t("合成示例，仅供探索。运行使用 DES。") }}</p>
    <p v-if="preview" role="status">
      {{ t("预检通过") }}
      <template v-if="preview.pd_handoff">
        · {{ preview.pd_handoff.layout_id }} ·
        {{ preview.pd_handoff.chunk_bytes ? preview.pd_handoff.chunk_bytes + " B" : t("整次传输") }}</template
      >
      · SHA-256 <code :title="preview.input_sha256">{{ preview.input_sha256.slice(0, 16) }}</code>
    </p>
    <p v-if="problem" role="alert" class="field-error">{{ problem }}</p>
    <button
      v-if="problem || !item"
      type="button"
      class="button button--secondary"
      :disabled="locked || catalog.isFetching.value"
      @click="catalog.refetch()"
    >
      {{ t("刷新资源列表") }}
    </button>
  </section>
</template>
<style scoped>
.workload-input {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 16px;
  font-size: 13px;
  background: #64748b0a;
  border-radius: 12px;
}
.workload-input p {
  flex-basis: 100%;
  margin: 0;
  overflow-wrap: anywhere;
}
.workload-input input[type="number"],
.workload-input select {
  min-width: 180px;
  padding: 8px;
  border: 1px solid #94a3b866;
  border-radius: 8px;
  color: inherit;
  background: var(--surface, white);
}
.online-policy {
  flex: 1 0 100%;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 12px;
  padding: 10px 0 0;
  min-width: 0;
  margin: 0;
  border: 0;
}
.online-policy legend {
  font-weight: 600;
  padding: 0;
}
.online-policy label {
  display: grid;
  gap: 6px;
}
.online-policy p,
.online-policy .incremental {
  grid-column: 1 / -1;
}
.online-policy p {
  color: var(--muted);
  line-height: 1.5;
}
.online-policy .incremental {
  display: flex;
  align-items: center;
}
.online-policy select {
  min-width: 0;
  width: 100%;
}
.hardware-input {
  flex: 1 0 100%;
}
</style>
