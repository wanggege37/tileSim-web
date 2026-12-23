<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../../i18n";
import { generatedBridgeClient } from "../../lib/api/client";
import type { CreateRunRequest, ExperimentPreviewResponse } from "../../contracts/generated/bridge-contracts";
import { parseJsonDocument, patchJsonDocument, isJsonObject, type JsonObject } from "./structured-input";

const { t } = useI18n();
const text = defineModel<string>({ required: true });
const props = defineProps<{
  request?: CreateRunRequest | null;
  revision?: string;
  enabled: boolean;
  fieldPath?: string;
}>();
const emit = defineEmits<{ (event: "select-model", name: string): void }>();
const selected = ref("");
const rows = (value: unknown) => (Array.isArray(value) ? value.filter(isJsonObject) : []);
const graph = computed<JsonObject>(() => {
  const value = parseJsonDocument(text.value, "Fabric topology").value?.topology;
  return isJsonObject(value) ? value : {};
});
const domains = computed(() => rows(graph.value.domains));
const domain = computed(() => domains.value.find((d) => d.domain_id === selected.value) ?? domains.value[0]);
const bindings = computed(() => rows(graph.value.module_bindings));
const index = computed(() => bindings.value.findIndex((b) => b.module_name === domain.value?.module_binding));
const model = computed(() => bindings.value[index.value]);
watch(model, (value) => emit("select-model", String(value?.module_name ?? "")), { immediate: true });
const params = computed<JsonObject>(() => {
  const value = model.value?.override_params;
  return isJsonObject(value) ? value : {};
});
const owners = computed(() => domains.value.filter((d) => d.module_binding === model.value?.module_name));
const links = computed(() => rows(graph.value.links).filter((l) => l.domain_id === domain.value?.domain_id));
const targets = computed(() => links.value.filter((l) => l.link_id));
const supported = computed(
  () => props.enabled && model.value?.module_name === "generic_" + domain.value?.domain_type + "_des",
);
const scope = computed(() => String(params.value.contention_scope ?? "domain"));
const clocks = ["outage_begin_ps", "outage_end_ps", "outage_timeout_ps"];
const clockLabels = ["开始", "结束", "超时"];
const faults = ["disabled_link_id", "offline_endpoint", "outage_link_id"];
const fault = computed(() => faults.find((key) => key in params.value) || "");
const advanced = ref(false);
watch(
  () => props.fieldPath,
  (path) => {
    const match = path?.match(/module_bindings\/(\d+)\/override_params/);
    if (match) {
      selected.value = String(
        domains.value.find((d) => d.module_binding === bindings.value[Number(match[1])]?.module_name)?.domain_id ?? "",
      );
      advanced.value = true;
    }
  },
  { immediate: true },
);
function update(values: JsonObject) {
  text.value = patchJsonDocument(text.value, "Fabric topology", (draft) => {
    const binding = rows((draft.topology as JsonObject).module_bindings)[index.value];
    const next = { ...params.value, ...values };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    binding.override_params = next;
  });
}
function valueOf(event: Event) {
  return (event.target as HTMLInputElement).value;
}
function changeFault(key: string) {
  const values: JsonObject = Object.fromEntries([...faults, ...clocks].map((field) => [field, undefined]));
  if (key) values[key] = "";
  if (key === "outage_link_id") for (const field of clocks) values[field] = "";
  update(values);
}
const result = ref<ExperimentPreviewResponse>();
const busy = ref(false);
const problem = ref("");
let generation = 0;
watch(
  () => [text.value, props.request, props.revision],
  () => {
    generation++;
    result.value = undefined;
    problem.value = "";
    busy.value = false;
  },
  { flush: "sync" },
);
async function preview() {
  if (!props.request || busy.value) return;
  const ticket = ++generation;
  busy.value = true;
  problem.value = "";
  try {
    const response = await generatedBridgeClient.previewExperiment(props.request);
    if (ticket !== generation) return;
    if (response.schema_set_revision !== props.revision) throw new Error(t("契约已更新，请刷新后重试。"));
    result.value = response;
  } catch (error) {
    if (ticket === generation) problem.value = error instanceof Error ? error.message : t("预览失败");
  } finally {
    if (ticket === generation) busy.value = false;
  }
}
const previewDomain = computed(() => result.value?.domains.find((d) => d.domain_id === domain.value?.domain_id));
const limit = ref(10);
watch(domain, () => {
  limit.value = 10;
});
</script>

<template>
  <section v-if="domain && model" class="fabric-routing">
    <div class="routing-top">
      <label
        >{{ t("选择通信域") }}
        <select :value="domain.domain_id" @change="selected = valueOf($event)">
          <option v-for="d in domains" :key="String(d.domain_id)" :value="d.domain_id">{{ d.domain_id }}</option>
        </select>
      </label>
      <span>{{ model.module_name }} · {{ t("{count} 条链路", { count: links.length }) }}</span>
      <button type="button" class="button button--secondary" :disabled="busy || !request" @click="preview">
        {{ t("查看生效预览") }}
      </button>
    </div>
    <p v-if="owners.length > 1" class="structured-note structured-note--warning">
      {{ t("此模型的改动同时影响") }} {{ owners.map((d) => d.domain_id).join("、") }}
    </p>
    <template v-if="supported">
      <label
        >{{ t("竞争范围") }}
        <select :value="scope" @change="update({ contention_scope: valueOf($event) })">
          <option value="domain" :disabled="!!fault">{{ t("全域共享") }}</option>
          <option value="directed_link">{{ t("按链路方向") }}</option>
          <option value="endpoint_port">{{ t("按端点收发端口") }}</option>
        </select>
      </label>
      <details v-if="scope !== 'domain'" :open="advanced || !!fault">
        <summary>{{ t("故障与恢复") }}</summary>
        <p class="structured-note">{{ t("仅适用于已展开的点对点通信。排队系数仍会额外计时。") }}</p>
        <div class="routing-top">
          <label
            >{{ t("故障类型") }}
            <select :value="fault" @change="changeFault(valueOf($event))">
              <option value="">{{ t("无故障") }}</option>
              <option value="disabled_link_id" :disabled="!targets.length">{{ t("静态断链") }}</option>
              <option value="offline_endpoint">{{ t("端点离线") }}</option>
              <option value="outage_link_id" :disabled="!targets.length">{{ t("临时中断") }}</option>
            </select>
          </label>
          <label v-if="fault"
            >{{ t("故障目标") }}
            <select :value="params[fault]" @change="update({ [fault]: valueOf($event) })">
              <option value="" disabled>{{ t("请选择") }}</option>
              <template v-if="fault === 'offline_endpoint'">
                <option v-for="id in domain.member_devices as string[]" :key="id" :value="id">{{ id }}</option>
              </template>
              <template v-else>
                <option v-for="link in targets" :key="String(link.link_id)" :value="link.link_id">
                  {{ link.link_id }} · {{ link.src_device }} ↔ {{ link.dst_device }}
                </option>
              </template>
            </select>
          </label>
          <template v-if="fault === 'outage_link_id'">
            <label v-for="(key, i) in clocks" :key="key"
              >{{ t(clockLabels[i]) }} (ps)
              <input
                inputmode="numeric"
                maxlength="20"
                :value="params[key]"
                @input="update({ [key]: valueOf($event) })"
              />
            </label>
          </template>
        </div>
        <p v-if="!targets.length" class="structured-note">{{ t("请先在拓扑中为链路设置唯一 ID。") }}</p>
      </details>
    </template>
    <p v-else-if="scope !== 'domain' || fault" role="alert">{{ t("当前模型不支持已配置的竞争或故障。") }}</p>
    <p v-if="problem" role="alert" class="field-error">{{ problem }}</p>
    <div v-if="previewDomain" class="preview">
      <strong>{{ t("预计生效") }} · {{ previewDomain.domain_id }}</strong>
      <div>
        {{ t("模型默认值") }} · {{ previewDomain.override_params.bandwidth_gbps ?? "—" }} Gb/s ·
        {{ previewDomain.override_params.latency_us ?? "—" }} μs
      </div>
      <div v-for="(link, i) in previewDomain.links.slice(0, limit)" :key="i">
        {{ link.link_id || i + 1 }} · {{ link.src_device }} ↔ {{ link.dst_device }} ·
        {{ link.bandwidth_gbps ?? "—" }} Gb/s · {{ link.latency_us ?? "—" }} μs
      </div>
      <button
        v-if="limit < previewDomain.links.length"
        type="button"
        class="button button--secondary"
        @click="limit += 50"
      >
        {{ t("显示更多") }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.fabric-routing {
  display: grid;
  gap: 12px;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--line, #94a3b84d);
  border-radius: 12px;
  overflow-wrap: anywhere;
}
.routing-top {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}
.routing-top button {
  margin-inline-start: auto;
}
.fabric-routing label {
  display: grid;
  gap: 5px;
  font-size: 13px;
  min-width: 0;
  max-width: 100%;
}
.fabric-routing input,
.fabric-routing select {
  padding: 7px 10px;
  min-width: 0;
  max-width: 100%;
  border-radius: 7px;
  border: 1px solid var(--line, #94a3b880);
  color: inherit;
  background: var(--surface, white);
}
.fabric-routing summary {
  cursor: pointer;
}
.preview {
  display: grid;
  gap: 6px;
  padding: 12px;
  background: #64748b10;
  font-variant-numeric: tabular-nums;
  border-radius: 8px;
}
</style>
