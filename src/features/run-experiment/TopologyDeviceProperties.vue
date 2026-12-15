<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { useI18n } from "../../i18n";
import { topologyDeviceFields, type SchemaFieldMeta } from "./input-schema-meta";
import {
  patchJsonDocument,
  renameDevice,
  topologyDevicesOf,
  StructuredInputError,
  type JsonObject,
} from "./structured-input";
import type { TopologyDevice } from "./topology-graph";
import type { TopologyNodeType } from "./topology-node-types";

const props = defineProps<{
  modelValue: string;
  index: number;
  devices: readonly TopologyDevice[];
  fieldPath: string;
  nodeTypeChoices: readonly TopologyNodeType[];
}>();
const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
  (event: "select-device", id: string): void;
  (event: "notice", payload: { tone: "info"; message: string }): void;
}>();
const { t } = useI18n();
const localError = ref("");
const groupListId = useId();
const inspector = ref<HTMLElement | null>(null);
defineExpose({ focusId: () => inspector.value?.querySelector("input")?.focus() });
watch(
  () => props.devices[props.index]?.device_id,
  () => {
    localError.value = "";
  },
);
/**
 * Plain-language labels. The contract key stays available as a hover tooltip so
 * the field can still be matched against a backend diagnostic Pointer.
 */
const DEVICE_LABEL_SOURCE: Record<string, string> = {
  device_id: "设备编号",
  device_type: "设备类型",
  group_id: "计算组",
};

const editableFields: SchemaFieldMeta[] = topologyDeviceFields.filter((field) => field.kind === "string");
/** Non-string device fields (if the contract ever adds one) are reported, not silently dropped. */
const unrenderedFields = computed(() => topologyDeviceFields.filter((field) => field.kind !== "string"));

function deviceLabel(meta: SchemaFieldMeta): string {
  const source = DEVICE_LABEL_SOURCE[meta.key];
  return source ? t(source) : meta.key;
}

const groupSuggestions = computed(() => [
  ...new Set(props.devices.flatMap((device) => (device.group_id ? [device.group_id] : []))),
]);
function cellValue(index: number, key: string): string {
  const device: Record<string, string | undefined> = props.devices[index] || {};
  return device[key] ?? "";
}

function updateField(field: SchemaFieldMeta, index: number, event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  if (field.key === "device_id") {
    const next = raw.trim();
    const current = cellValue(index, "device_id");
    if (next === current) {
      localError.value = "";
      return;
    }
    if (!next) {
      (event.target as HTMLInputElement).value = current;
      localError.value = t("设备编号不能为空。");
      return;
    }
    try {
      const updated = patchJsonDocument(props.modelValue, "Fabric topology", (draft) =>
        renameDevice(draft, current, next),
      );
      emit("update:modelValue", updated);
      localError.value = "";
      emit("notice", {
        tone: "info",
        message: t("已把 {from} 改名为 {to}，并同步更新了 domains 与 links 中的引用。", { from: current, to: next }),
      });
      emit("select-device", next);
    } catch (error) {
      (event.target as HTMLInputElement).value = current;
      localError.value = error instanceof StructuredInputError ? error.message : String(error);
    }
    return;
  }
  const value = raw.trim();
  try {
    const updated = patchJsonDocument(props.modelValue, "Fabric topology", (draft) => {
      const target = topologyDevicesOf(draft)?.[index];
      if (!target || typeof target !== "object" || Array.isArray(target)) return;
      // Optional string fields with maxLength: an empty box means "omit the key".
      if (!value) delete (target as JsonObject)[field.key];
      else (target as JsonObject)[field.key] = value;
    });
    emit("update:modelValue", updated);
    localError.value = "";
  } catch (error) {
    localError.value = error instanceof StructuredInputError ? error.message : String(error);
  }
}

function cellPath(index: number, key: string): string {
  return `/custom_inputs/topology/topology/devices/${index}/${key}`;
}
</script>
<template>
  <aside ref="inspector" class="topology-device-inspector" :aria-label="t('选中对象详情')">
    <header>
      <strong>{{ t("选中对象") }}</strong
      ><code>{{ cellValue(index, "device_id") }}</code>
    </header>
    <label
      v-for="field in editableFields"
      :key="field.key"
      :data-input-path="cellPath(index, field.key)"
      :title="field.key"
    >
      <span>{{ deviceLabel(field) }}</span>
      <select
        v-if="field.key === 'device_type'"
        :value="cellValue(index, field.key)"
        :aria-label="`${deviceLabel(field)} ${index + 1}`"
        :aria-invalid="fieldPath === cellPath(index, field.key)"
        @change="updateField(field, index, $event)"
      >
        <option value="">{{ t("未指定") }}</option>
        <option v-for="choice in nodeTypeChoices" :key="`${index}-${choice.value}`" :value="choice.value">
          {{ t(choice.label) }}
        </option>
        <option
          v-if="
            cellValue(index, field.key) &&
            !nodeTypeChoices.some((choice) => choice.value === cellValue(index, field.key))
          "
          :value="cellValue(index, field.key)"
        >
          {{ cellValue(index, field.key) }}
        </option>
      </select>
      <input
        v-else
        type="text"
        spellcheck="false"
        :maxlength="field.maxLength ?? undefined"
        :value="cellValue(index, field.key)"
        :list="field.key === 'group_id' ? groupListId : undefined"
        :aria-label="`${deviceLabel(field)} ${index + 1}`"
        :aria-invalid="fieldPath === cellPath(index, field.key)"
        @change="updateField(field, index, $event)"
      />
    </label>
    <datalist :id="groupListId"><option v-for="value in groupSuggestions" :key="value" :value="value" /></datalist>
    <p v-if="localError" class="structured-note structured-note--error" role="alert">{{ localError }}</p>
    <p v-else-if="unrenderedFields.length" class="structured-note structured-note--warning">
      {{
        t("契约里还有 {count} 个非字符串设备字段没有控件，请直接在原始 JSON 里编辑：{fields}", {
          count: unrenderedFields.length,
          fields: unrenderedFields.map((field) => field.key).join("、"),
        })
      }}
    </p>
  </aside>
</template>
