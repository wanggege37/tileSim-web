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

const props = defineProps<{ backend: string; revision: string; locked: boolean }>();
const preview = defineModel<WorkloadPreview | null>({ required: true });
const { t } = useI18n();
const selected = ref("");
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
const item = computed(() => items.value.find((x) => x.resource_id === selected.value) ?? items.value[0]);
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
watch(recovery, reset, { deep: true, flush: "sync" });
watch(hardware, reset, { deep: true, flush: "sync" });
watch(
  [() => item.value?.resource_id, () => item.value?.catalog_sha256, () => item.value?.sha256],
  () => {
    recovery.value = undefined;
    hardware.value = undefined;
    reset();
  },
  { flush: "sync" },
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
  if (!resource) return;
  const current = generation;
  pending.value = true;
  try {
    const submitted = resource.online_scheduling ? { ...policy.value } : undefined;
    const device = resource.hardware_catalog?.length ? hardware.value : undefined;
    const plan = resource.recovery_profile && recovery.value ? { ...recovery.value } : undefined;
    const result = await generatedBridgeClient.previewWorkload({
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
            row.recovery_profile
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
    <RecoveryPlanForm
      v-if="item?.recovery_profile"
      v-model="recovery"
      :profile="item.recovery_profile"
      :locked="locked"
    />
    <DenseHardwareForm
      v-if="item?.hardware_catalog?.length"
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
    <button type="button" class="button button--secondary" :disabled="locked || pending || !item" @click="check">
      {{ t("检查运行输入") }}
    </button>
    <p v-if="item"><WorkloadSource :resource="item" /> · {{ t("合成示例，仅供探索。运行使用 DES。") }}</p>
    <p v-if="preview" role="status">
      {{ t("预检通过") }} · SHA-256 <code :title="preview.input_sha256">{{ preview.input_sha256.slice(0, 16) }}</code>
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
