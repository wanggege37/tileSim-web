<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Server, Plus, Trash2 } from "@lucide/vue";
import { useI18n } from "../../i18n";
import InlineHelp from "../../components/InlineHelp.vue";
import { topologyDeviceMaxItems } from "./input-schema-meta";
import {
  participantDeviceIdsOf,
  deviceReferences,
  addTopologyDevice,
  parseJsonDocument,
  patchJsonDocument,
  removeDevice,
  setGpuCount,
  topologyDevicesOf,
  StructuredInputError,
  type DeviceCountChange,
  type JsonObject,
} from "./structured-input";
import { topologyIllustration } from "./topology-illustration";
import { topologyNodeLabel, type TopologyNodeType } from "./topology-node-types";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    topologyNodeTypes?: readonly TopologyNodeType[];
    selectedId?: string | null;
  }>(),
  { topologyNodeTypes: () => [], selectedId: null },
);
const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
  (event: "notice", payload: { tone: "info" | "warning"; message: string }): void;
  (event: "select-device", id: string): void;
  (event: "device-count-change", payload: { ids: string[] }): void;
}>();
const { t } = useI18n();

const localError = ref("");
const parsed = computed(() => parseJsonDocument(props.modelValue, "Fabric topology"));
const documentValue = computed<JsonObject | null>(() => (parsed.value.ok ? parsed.value.value : null));
const devices = computed<unknown[] | null>(() => (documentValue.value ? topologyDevicesOf(documentValue.value) : null));
const rowIndexes = computed(() => (devices.value || []).map((_, index) => index));
const deviceCount = computed(
  () =>
    devices.value?.filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        gpuCapability.value &&
        String((entry as JsonObject).device_type || "").toLowerCase() === gpuCapability.value.value.toLowerCase(),
    ).length ?? 0,
);
const selectedNewDeviceType = ref("");
const nodeTypeChoices = computed(() => props.topologyNodeTypes || []);
const gpuCapability = computed(() =>
  nodeTypeChoices.value.find((choice) => choice.value.toLowerCase() === "gpu" && choice.participant),
);
watch(
  nodeTypeChoices,
  (choices) => {
    if (!choices.some((choice) => choice.value === selectedNewDeviceType.value)) {
      selectedNewDeviceType.value = choices[0]?.value || "";
    }
  },
  { immediate: true },
);
function rowAt(index: number): JsonObject | null {
  const value = devices.value?.[index];
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : null;
}

function cellValue(index: number, key: string): string {
  const value = rowAt(index)?.[key];
  return value === undefined || value === null ? "" : String(value);
}

function deviceId(index: number): string {
  return cellValue(index, "device_id");
}

function describeReferences(references: { domains: string[]; links: number[] }): string {
  const parts: string[] = [];
  if (references.domains.length) parts.push(`domains: ${references.domains.join("、")}`);
  if (references.links.length) parts.push(`links: ${references.links.map((index) => `#${index + 1}`).join("、")}`);
  return parts.join("；");
}

/**
 * Reads the device list out of the patched text. `props.modelValue` still holds
 * the previous value until the parent re-renders, so the emitted payload must be
 * derived from the new text rather than from `devices`.
 */
function announceDeviceIds(next: string) {
  const nextDocument = parseJsonDocument(next, "Fabric topology");
  emit("device-count-change", {
    ids: nextDocument.ok ? participantDeviceIdsOf(nextDocument.value, props.topologyNodeTypes) : [],
  });
}

function applyDeviceCount(event: Event) {
  if (!gpuCapability.value) {
    localError.value = t("当前后端没有发布 GPU 拓扑能力，不能调整 GPU 卡数。");
    return;
  }
  const raw = (event.target as HTMLInputElement).value;
  const count = Number(raw);
  if (!Number.isInteger(count)) {
    localError.value = t("卡数必须是整数。");
    return;
  }
  try {
    // The mutator runs inside the patch helper, so the result is collected in a
    // box: a plain `let` would stay narrowed to `null` at the use site.
    const outcome: { change: DeviceCountChange | null } = { change: null };
    const next = patchJsonDocument(props.modelValue, "Fabric topology", (draft) => {
      outcome.change = setGpuCount(draft, count, gpuCapability.value!);
    });
    emit("update:modelValue", next);
    localError.value = "";
    const change = outcome.change;
    if (change && (change.removed.length || change.cleaned.length)) {
      const cleanedText = change.cleaned.length
        ? change.cleaned.map((references) => describeReferences(references)).join(" / ")
        : t("无");
      emit("notice", {
        tone: "warning",
        message: t("卡数减少，已删除 {removed}，并清理了引用：{cleaned}", {
          removed: change.removed.join("、"),
          cleaned: cleanedText,
        }),
      });
    }
    announceDeviceIds(next);
  } catch (error) {
    localError.value = error instanceof StructuredInputError ? error.message : String(error);
  }
}

/** GPU count is a convenience control; other node roles are added explicitly. */
function addDeviceOfType(deviceType: string) {
  const choice = nodeTypeChoices.value.find((entry) => entry.value === deviceType);
  if (!choice) {
    localError.value = t("当前后端没有发布可新增的拓扑节点类型。");
    return;
  }
  try {
    let addedId = "";
    const next = patchJsonDocument(props.modelValue, "Fabric topology", (draft) => {
      addedId =
        choice.value.toLowerCase() === "gpu" && choice.participant
          ? setGpuCount(draft, deviceCount.value + 1, choice).added[0]
          : addTopologyDevice(draft, choice.value, choice.prefix);
    });
    emit("update:modelValue", next);
    localError.value = "";
    if (addedId) emit("select-device", addedId);
    emit("notice", {
      tone: "info",
      message:
        choice.value.toLowerCase() === "gpu" && choice.participant
          ? t("已新增 GPU。")
          : t("已新增 {type} 节点；它不会自动成为请求参与设备。", { type: choice.label }),
    });
    announceDeviceIds(next);
  } catch (error) {
    localError.value = error instanceof StructuredInputError ? error.message : String(error);
  }
}

function addOneDevice() {
  addDeviceOfType(selectedNewDeviceType.value);
}

function dropDevice(index: number) {
  const target = deviceId(index);
  if (!target) return;
  const references = documentValue.value ? deviceReferences(documentValue.value, target) : { domains: [], links: [] };
  try {
    const updated = patchJsonDocument(props.modelValue, "Fabric topology", (draft) => {
      removeDevice(draft, target);
    });
    emit("update:modelValue", updated);
    localError.value = "";
    if (references.domains.length || references.links.length) {
      emit("notice", {
        tone: "warning",
        message: t("删除 {device} 时它仍被引用（{refs}），已一并从 domains 与 links 中移除。", {
          device: target,
          refs: describeReferences(references),
        }),
      });
    } else {
      emit("notice", { tone: "info", message: t("已删除 {device}。", { device: target }) });
    }
    announceDeviceIds(updated);
  } catch (error) {
    localError.value = error instanceof StructuredInputError ? error.message : String(error);
  }
}
</script>

<template>
  <section class="device-inventory" :aria-label="t('设备清单')">
    <header class="structured-block__header device-inventory__header">
      <Server :size="16" />
      <div>
        <span
          ><strong>{{ t("设备清单") }}</strong
          ><InlineHelp :text="t('GPU 会参与请求；交换机等拓扑节点不会自动加入请求。')"
        /></span>
      </div>
      <label class="device-inventory__count"
        ><span>{{ t("GPU 卡数") }}</span
        ><input
          type="number"
          min="0"
          :max="topologyDeviceMaxItems"
          step="1"
          :value="deviceCount"
          :disabled="!gpuCapability"
          :aria-label="t('GPU 卡数')"
          @change="applyDeviceCount"
      /></label>
      <div class="device-inventory__add">
        <select
          v-model="selectedNewDeviceType"
          :aria-label="t('新增节点类型')"
          :disabled="!nodeTypeChoices.length"
          :aria-describedby="!nodeTypeChoices.length ? 'device-inventory-capability-warning' : undefined"
        >
          <option v-for="choice in nodeTypeChoices" :key="choice.value" :value="choice.value">
            {{ t(choice.label) }}
          </option>
        </select>
        <button
          type="button"
          class="button button--secondary"
          :disabled="!nodeTypeChoices.length"
          :aria-describedby="!nodeTypeChoices.length ? 'device-inventory-capability-warning' : undefined"
          @click="addOneDevice"
        >
          <Plus :size="15" />{{ t("新增节点") }}
        </button>
      </div>
    </header>

    <p
      v-if="!nodeTypeChoices.length"
      id="device-inventory-capability-warning"
      class="structured-note structured-note--warning"
      role="status"
    >
      {{ t("当前后端能力目录没有发布可新增的拓扑节点类型；为避免提交后端不支持的设备，新增节点已禁用。") }}
    </p>

    <p v-if="!parsed.ok" class="structured-note structured-note--warning" role="alert">{{ parsed.error }}</p>
    <p v-else-if="!devices" class="structured-note structured-note--warning" role="alert">
      {{ t("topology JSON 缺少 devices 数组，设备清单暂不可编辑。") }}
    </p>
    <p v-else-if="!devices.length" class="structured-note">
      {{ t("当前没有节点。可先设置 GPU 卡数，或从新增节点菜单选择交换机。") }}
    </p>
    <template v-else>
      <ul class="device-inventory__rows">
        <li v-for="index in rowIndexes" :key="`device-row-${index}`" class="device-inventory-row">
          <button
            type="button"
            class="device-choice"
            :aria-pressed="selectedId === deviceId(index)"
            :title="deviceId(index)"
            @click="emit('select-device', deviceId(index))"
          >
            <img :src="topologyIllustration(cellValue(index, 'device_type'))" alt="" width="44" height="22" />
            <strong>{{ deviceId(index) }}</strong>
            <small>
              {{ t(topologyNodeLabel(cellValue(index, "device_type"))) }} ·
              {{ cellValue(index, "group_id") || t("未分配") }}
            </small>
          </button>
          <button
            type="button"
            class="icon-button"
            :aria-label="t('删除设备 {device}', { device: deviceId(index) })"
            @click="dropDevice(index)"
          >
            <Trash2 :size="14" />
          </button>
        </li>
      </ul>
    </template>

    <p v-if="localError" class="structured-note structured-note--error" role="alert">{{ localError }}</p>
  </section>
</template>
