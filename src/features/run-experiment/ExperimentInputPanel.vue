<script setup>
import {
  Braces,
  Cpu,
  Database,
  Gauge,
  Network,
  PackageSearch,
  RotateCcw,
  SlidersHorizontal,
  Table2,
} from "@lucide/vue";
import { computed, ref, watch } from "vue";
import { useI18n } from "../../i18n";
import InlineHelp from "../../components/InlineHelp.vue";
import SelectMenu from "../../components/SelectMenu.vue";
import FabricControls from "./FabricControls.vue";
import DomainInventoryForm from "./DomainInventoryForm.vue";
import RequestTableForm from "./RequestTableForm.vue";
import RuntimeEngineForm from "./RuntimeEngineForm.vue";
import RuntimePolicyForm from "./RuntimePolicyForm.vue";
import TopologyGraphEditor from "./TopologyGraphEditor.vue";
import {
  clearParticipants,
  parseJsonDocument,
  patchJsonDocument,
  runtimeRequestsOf,
  rewriteParticipantsForExistingTp,
  rewriteRequestParallelism,
  readControlPointer,
  writeControlPointer,
} from "./structured-input";
import { engineModeOf } from "./runtime-engine";
import { isTopologyParticipant } from "./topology-node-types";

const form = defineModel("form", { type: Object, required: true });
const mode = defineModel("mode", { type: String, required: true });
const runtimeJson = defineModel("runtimeJson", { type: String, required: true });
const topologyJson = defineModel("topologyJson", { type: String, required: true });
const pairingPending = defineModel("pairingPending", { type: Boolean, default: false });
/** The structured editors are the primary input surface and stay open by default. */
const structuredInput = defineModel("structuredInput", { type: Boolean, default: true });
const props = defineProps({
  previewRequest: Object,
  previewRevision: String,
  routedContention: Boolean,
  previewEnabled: Boolean,
  surface: { type: Object, required: true },
  controlGroups: { type: Array, required: true },
  fieldPath: { type: String, default: "" },
  errorMessage: { type: String, default: "" },
  compact: { type: Boolean, default: false },
  modelIds: { type: Array, default: () => [] },
  draftStale: { type: Boolean, default: false },
  draftStaleRevision: { type: String, default: "" },
  readOnly: { type: Boolean, default: false },
  topologyNodeTypes: { type: Array, default: () => [] },
});
defineEmits(["reset-controls", "load-template", "load-bundle", "load-json-file", "input-mutation"]);
const { t } = useI18n();
const pairingPrompt = ref(null);
const structuredNotice = ref("");
const structuredNoticeTone = ref("info");
const controlFields = computed(() => (props.controlGroups || []).flatMap((group) => group.fields));
const moduleOrder = ["runtime", "topology", "fabric", "requests"];
const moduleSubsystem = {
  runtime: ["S0", "S1"],
  fabric: "S6",
};
const moduleCopy = {
  runtime: {
    label: "工作负载与运行策略",
    structured: true,
  },
  requests: {
    label: "请求",
    structured: true,
  },
  topology: {
    label: "拓扑",
    structured: true,
  },
  fabric: {
    label: "互联参数",
    // Communication domains are part of the structured topology contract even
    // when this backend exposes no scalar S6 controls. Keep the module
    // reachable so domain editing never falls back into the topology card.
    structured: true,
  },
};
const activeModule = ref("runtime");
const selectedModel = ref("");
const structuredInputAvailable = computed(
  () => props.surface.contractStatus !== "contract_error" && props.surface.inputModes.includes("json"),
);
const structuredInputVisible = computed(() => structuredInput.value && structuredInputAvailable.value);
const activeControlGroups = computed(() => {
  const subsystems = moduleSubsystem[activeModule.value];
  const normalized = Array.isArray(subsystems) ? subsystems : subsystems ? [subsystems] : [];
  const groups = props.controlGroups.filter((group) => normalized.includes(group.subsystem));
  if (activeModule.value !== "fabric") return groups;
  return groups.flatMap((group) => {
    const byKind = new Map();
    for (const field of group.fields) {
      const kind = field.requestJsonPointer.match(/^\/overrides\/fabric\/(scale_up|scale_out)_/)?.[1] || "other";
      if (!byKind.has(kind)) byKind.set(kind, []);
      const projection = structuredInputVisible.value
        ? readControlPointer({ runtimeJson: "", topologyJson: topologyJson.value, pointer: field.requestJsonPointer })
        : null;
      byKind.get(kind).push({
        ...field,
        mixed: projection?.mixed,
        missingModel: kind !== "other" && projection && !projection.supported,
      });
    }
    return [...byKind].map(([kind, fields]) => ({
      ...group,
      kind,
      fields,
      title:
        kind === "scale_up" ? t("机内互联 · Scale-up") : kind === "scale_out" ? t("跨机网络 · Scale-out") : group.title,
    }));
  });
});
const moduleCards = computed(() =>
  moduleOrder.map((id) => {
    const subsystems = Array.isArray(moduleSubsystem[id]) ? moduleSubsystem[id] : [moduleSubsystem[id]];
    const fieldCount = props.controlGroups
      .filter((item) => subsystems.includes(item.subsystem))
      .reduce((count, group) => count + group.fields.length, 0);
    const needsStructuredInput = moduleCopy[id].structured;
    return {
      id,
      ...moduleCopy[id],
      fieldCount,
      available: needsStructuredInput ? structuredInputAvailable.value || fieldCount > 0 : fieldCount > 0,
      hasError: fieldPathBelongsToModule(props.fieldPath, id),
    };
  }),
);

function fieldPathBelongsToModule(path, module) {
  if (!path) return false;
  const subsystems = Array.isArray(moduleSubsystem[module]) ? moduleSubsystem[module] : [moduleSubsystem[module]];
  if (
    subsystems.length &&
    props.controlGroups.some(
      (group) =>
        subsystems.includes(group.subsystem) && group.fields.some((field) => field.requestJsonPointer === path),
    )
  ) {
    return true;
  }
  if (module === "runtime") return path.startsWith("/custom_inputs/runtime_trace/policy") || path.includes("/engine_");
  if (module === "requests") return path.startsWith("/custom_inputs/runtime_trace/requests");
  if (/^\/custom_inputs\/topology\/topology\/(domains|module_bindings)(\/|$)/.test(path)) return module === "fabric";
  if (module === "topology") return path.startsWith("/custom_inputs/topology");
  return false;
}

function selectModule(module) {
  if (!moduleCards.value.find((item) => item.id === module)?.available) return;
  activeModule.value = module;
}

watch(
  () => props.fieldPath,
  (path) => {
    const module = moduleOrder.find((item) => fieldPathBelongsToModule(path, item));
    if (module && moduleCards.value.find((item) => item.id === module)?.available) activeModule.value = module;
  },
  { immediate: true },
);
const NUMERIC_PRESETS = {
  "s0.workload.message_size_multiplier": [0.5, 1, 2, 4],
  "s1.runtime.max_batch_size": [1, 4, 8, 16, 32, 64],
  "s1.runtime.kv_capacity_tokens": [4096, 8192, 16384, 32768, 65536],
  "s1.runtime.max_active_requests": [1, 4, 8, 16, 32, 64],
  "s1.runtime.initial_kv_tokens": [0, 1024, 4096, 8192],
  "s1.runtime.kv_admission_watermark": [0.5, 0.75, 0.9, 0.95, 1],
  "s1.runtime.long_context_threshold_tokens": [2048, 4096, 8192, 16384, 32768],
  "s1.runtime.decode_penalty_per_threshold": [0, 0.1, 0.25, 0.5, 1],
  "s6.fabric.scale_up_bandwidth_gbps": [100, 400, 800, 1600],
  "s6.fabric.scale_up_latency_us": [0.5, 1, 2, 5],
  "s6.fabric.scale_out_bandwidth_gbps": [25, 100, 400, 800],
  "s6.fabric.scale_out_latency_us": [1, 5, 10, 25],
};
function numericPresetValues(field) {
  const values = NUMERIC_PRESETS[field.fieldId] || [];
  return values.filter(
    (value) => (field.minimum == null || value >= field.minimum) && (field.maximum == null || value <= field.maximum),
  );
}
function numericListId(field) {
  return numericPresetValues(field).length
    ? `control-${field.fieldId.replace(/[^a-z0-9]+/gi, "-")}-presets`
    : undefined;
}
const engineMode = computed(() => {
  const parsed = parseJsonDocument(runtimeJson.value, "Runtime trace");
  return parsed.ok ? engineModeOf(parsed.value) : "generic";
});

function deviceIdsFromTopology(text) {
  const parsed = parseJsonDocument(text, "Fabric topology");
  if (!parsed.ok) return null;
  const topology = parsed.value.topology;
  if (!topology || typeof topology !== "object" || Array.isArray(topology)) return null;
  const devices = topology.devices;
  if (!Array.isArray(devices)) return null;
  return devices
    .filter(
      (device) =>
        device &&
        typeof device === "object" &&
        !Array.isArray(device) &&
        isTopologyParticipant(device.device_type, props.topologyNodeTypes),
    )
    .map((device) => (device && typeof device === "object" && !Array.isArray(device) ? device.device_id : null))
    .filter((id) => typeof id === "string" && id.length > 0);
}

/**
 * A request row already agrees with a device inventory when every named
 * participant is in that inventory and its TP matches the participant count.
 * Scenario templates replace the request table and the topology together, so
 * that matched pair must not be treated as a manual card-count edit.
 */
function requestsMatchDeviceSet(runtimeText, deviceIds) {
  const parsed = parseJsonDocument(runtimeText, "Runtime trace");
  if (!parsed.ok || !Array.isArray(parsed.value.requests)) return false;
  const allowed = new Set(deviceIds);
  return parsed.value.requests.every((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return false;
    const participants = row.participants;
    if (participants == null) {
      const degree = Number(row.tp_degree);
      return !Number.isFinite(degree) || degree <= deviceIds.length;
    }
    if (!Array.isArray(participants) || participants.some((id) => typeof id !== "string" || !allowed.has(id)))
      return false;
    return typeof row.tp_degree !== "number" || row.tp_degree === participants.length;
  });
}

/**
 * Assistant plans can resize topology/devices without going through the
 * DeviceInventoryForm's native input event. Observe that same document change
 * so the coupled TP/participants decision is still required and visible.
 */
let previousDeviceIds = null;
let observedRuntime = "";

function setPairingPrompt(ids) {
  pairingPrompt.value = ids.length ? { ids } : null;
  pairingPending.value = Boolean(pairingPrompt.value);
}

watch(
  () => topologyJson.value,
  (next) => {
    const current = deviceIdsFromTopology(next);
    const previous = previousDeviceIds;
    const runtimeChanged = runtimeJson.value !== observedRuntime;
    previousDeviceIds = current;
    observedRuntime = runtimeJson.value;
    if (!structuredInputVisible.value || !current || !previous || current.length === previous.length) return;
    if (!runtimeJson.value.trim()) return;
    if (runtimeChanged && requestsMatchDeviceSet(runtimeJson.value, current)) {
      setPairingPrompt([]);
      return;
    }
    setPairingPrompt(current);
  },
  { immediate: true },
);

/**
 * R3: shrinking or growing the device inventory changes nothing on its own —
 * the shipped template pins `participants` to gpu0..gpu3, and only an omitted
 * participants list makes the engine derive members from the inventory by
 * tp_degree. So the change is surfaced with two explicit choices instead of
 * being applied silently.
 */
function onDeviceCountChange(payload) {
  if (!payload.ids.length) return;
  // DeviceInventoryForm emits this event for ordinary field edits too (for
  // example a device rename). Only a count change alters the TP/participants
  // coupling; a same-sized identity update already rewrites its references.
  if (previousDeviceIds && payload.ids.length === previousDeviceIds.length) return;
  if (!runtimeJson.value.trim()) {
    structuredNoticeTone.value = "warning";
    structuredNotice.value = t("设备清单已变化，但 runtime trace 还是空的：加载模板后再决定请求表里的参与设备怎么办。");
    return;
  }
  setPairingPrompt(payload.ids);
}

function onBlockNotice(payload) {
  structuredNoticeTone.value = payload.tone;
  structuredNotice.value = payload.message;
}

function applyPairing(kind) {
  const ids = pairingPrompt.value?.ids || [];
  const outcome = { count: 0, missing: 0 };
  let applied = false;
  try {
    if (kind === "parallelism") {
      runtimeJson.value = patchJsonDocument(runtimeJson.value, "Runtime trace", (draft) => {
        outcome.count = rewriteRequestParallelism(draft, ids);
      });
      structuredNoticeTone.value = "info";
      structuredNotice.value = t("已把 {count} 条请求的 TP 与参与设备同步到 {devices}。请继续核对 domains 和 links。", {
        count: outcome.count,
        devices: ids.join("、"),
      });
    } else if (kind === "participants") {
      runtimeJson.value = patchJsonDocument(runtimeJson.value, "Runtime trace", (draft) => {
        outcome.count = rewriteParticipantsForExistingTp(draft, ids);
      });
      structuredNoticeTone.value = "info";
      structuredNotice.value = t(
        "已按原 TP 为 {count} 条请求选择参与设备。请确认每条请求的 TP/participants 与拓扑一致。",
        {
          count: outcome.count,
        },
      );
    } else {
      runtimeJson.value = patchJsonDocument(runtimeJson.value, "Runtime trace", (draft) => {
        const result = clearParticipants(draft);
        outcome.count = result.cleared;
        outcome.missing = result.missingTpDegree;
      });
      structuredNoticeTone.value = "info";
      structuredNotice.value = t("已清空 {count} 条请求的参与设备；其中 {missing} 条没填并行卡数，需要补上。", {
        count: outcome.count,
        missing: outcome.missing,
      });
    }
    applied = true;
  } catch (error) {
    structuredNoticeTone.value = "warning";
    structuredNotice.value = error instanceof Error ? error.message : String(error);
  }
  // A failed coupling edit must keep the run blocked. Clearing the prompt here
  // would make the page look settled while the old TP/participants relation
  // still cannot satisfy the resized topology.
  if (applied) setPairingPrompt([]);
}

/**
 * The knobs and the policy form both claim the same keys once the structured
 * editor is open, so an edited knob is mirrored into the document immediately.
 * Only the changed knob is written, which leaves values typed directly into the
 * form alone. `lastKnobs` is a local snapshot because a deep watcher reports the
 * same (already mutated) object for both the new and the old value.
 */
let lastKnobs = { ...(form.value.parameterValues || {}) };
watch(
  () => form.value.parameterValues,
  () => {
    const current = { ...(form.value.parameterValues || {}) };
    const changed = new Set(Object.keys(current).filter((fieldId) => current[fieldId] !== lastKnobs[fieldId]));
    Object.keys(lastKnobs).forEach((fieldId) => {
      if (!(fieldId in current)) changed.add(fieldId);
    });
    lastKnobs = current;
    if (!structuredInputVisible.value || !changed.size) return;
    const notes = [];
    for (const field of controlFields.value) {
      if (!changed.has(field.fieldId)) continue;
      const raw = current[field.fieldId];
      const value = raw === undefined || raw === null || raw === "" ? undefined : raw;
      const result = writeControlPointer({
        runtimeJson: runtimeJson.value,
        topologyJson: topologyJson.value,
        pointer: field.requestJsonPointer,
        value,
      });
      runtimeJson.value = result.runtimeJson;
      topologyJson.value = result.topologyJson;
      if (result.note) notes.push(result.note);
    }
    if (notes.length) {
      structuredNoticeTone.value = "warning";
      structuredNotice.value = notes.map((note) => note.message).join(" ");
    }
  },
  { deep: true },
);

/**
 * Keep the quick-control view following edits made in the structured JSON
 * editors (including an assistant-approved JSON plan).  The document remains
 * canonical while the structured channel is open; this watcher only projects
 * scalar values back into controls whose pointers have an exact document
 * owner.  Unsupported projections, such as the workload multiplier, are left
 * untouched rather than guessed.
 */
watch(
  [runtimeJson, topologyJson, structuredInput, controlFields],
  () => {
    if (!structuredInputVisible.value) return;
    // An empty pair is not a document yet. Projecting "not found" onto the
    // knobs would look like a user edit and block the default template.
    if (!runtimeJson.value.trim() && !topologyJson.value.trim()) return;
    const next = { ...(form.value.parameterValues || {}) };
    let changed = false;
    for (const field of controlFields.value) {
      const result = readControlPointer({
        runtimeJson: runtimeJson.value,
        topologyJson: topologyJson.value,
        pointer: field.requestJsonPointer,
      });
      if (!result.supported && !field.requestJsonPointer.startsWith("/overrides/fabric/")) continue;
      const value = result.found ? result.value : undefined;
      if (next[field.fieldId] !== value) changed = true;
      next[field.fieldId] = value;
    }
    if (changed) form.value.parameterValues = next;
    lastKnobs = { ...next };
  },
  { deep: true, immediate: true },
);

const canRecoverTopology = computed(() => structuredInputVisible.value && !props.readOnly && !pairingPending.value);
let focusTopologyOnMount = false;
function openTopologyJson() {
  if (!canRecoverTopology.value) return;
  focusTopologyOnMount = true;
  mode.value = "json";
}

// The out-in transition mounts the JSON fields after the controls have left.
function focusTopologyJson({ el }) {
  if (!focusTopologyOnMount) return;
  focusTopologyOnMount = false;
  if (canRecoverTopology.value) el.querySelector("textarea")?.focus();
}

watch(mode, (next) => {
  if (next !== "json") focusTopologyOnMount = false;
  if (next !== "controls") setPairingPrompt([]);
});

const experimentModelId = computed(() => {
  const parsed = parseJsonDocument(runtimeJson.value, "Runtime trace");
  if (!parsed.ok) return "";
  const ids = new Set();
  for (const row of runtimeRequestsOf(parsed.value) || []) {
    if (
      row &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      typeof row.model_id === "string" &&
      row.model_id.trim()
    )
      ids.add(row.model_id.trim());
  }
  return ids.size === 1 ? [...ids][0] : "";
});
const experimentModelOptions = computed(() => {
  const catalog = props.modelIds.filter((value) => typeof value === "string" && value.trim());
  return experimentModelId.value && !catalog.includes(experimentModelId.value)
    ? [experimentModelId.value, ...catalog]
    : catalog;
});
function setExperimentModel(event) {
  const modelId = event.target.value;
  if (!modelId || !runtimeJson.value.trim()) return;
  try {
    runtimeJson.value = patchJsonDocument(runtimeJson.value, "Runtime trace", (draft) => {
      for (const row of runtimeRequestsOf(draft) || []) {
        if (row && typeof row === "object" && !Array.isArray(row)) row.model_id = modelId;
      }
    });
  } catch {
    /* An unreadable runtime document keeps its current text. */
  }
}
</script>

<template>
  <article class="panel form-section experiment-input-panel" @input="$emit('input-mutation')">
    <fieldset :disabled="props.readOnly" class="experiment-input-panel__fieldset">
      <div class="experiment-input-settings">
        <label class="field experiment-model-field">
          <span>{{ t("模型") }}</span>
          <SelectMenu
            aria-label="模型"
            data-input-path="/experiment/model_id"
            :model-value="experimentModelId"
            :disabled="!experimentModelOptions.length"
            :options="[
              ...(!experimentModelId ? [{ value: '', label: t('选择模型') }] : []),
              ...experimentModelOptions.map((modelId) => ({ value: modelId, label: modelId })),
            ]"
            @change="setExperimentModel"
          />
        </label>
        <div class="experiment-input-toolbar">
          <div class="segmented-control">
            <button
              :class="{ active: mode === 'controls' }"
              :disabled="!surface.inputModes.includes('controls')"
              @click="mode = 'controls'"
            >
              <SlidersHorizontal :size="16" />{{ t("快捷控制") }}
            </button>
            <button
              :class="{ active: mode === 'json' }"
              :disabled="!surface.inputModes.includes('json')"
              @click="mode = 'json'"
            >
              <Braces :size="16" />{{ t("JSON 输入") }}
            </button>
            <button
              :class="{ active: mode === 'trace_package' }"
              :disabled="!surface.inputModes.includes('trace_package')"
              @click="mode = 'trace_package'"
            >
              <PackageSearch :size="16" />{{ t("Trace package") }}
            </button>
          </div>
        </div>
      </div>
      <p v-if="props.draftStale" class="structured-note structured-note--warning" role="alert">
        {{ t("后端输入要求已变化，已保留草稿。请先保存需要的内容，再加载当前模板或导入匹配的输入包。") }}
        <code v-if="props.draftStaleRevision">{{ props.draftStaleRevision }}</code>
        <button type="button" class="button button--secondary" @click="$emit('load-template')">
          {{ t("加载场景模板") }}
        </button>
      </p>

      <Transition name="input-mode" @leave="(_, done) => done()">
        <section
          v-if="mode === 'controls'"
          key="controls"
          class="structured-area experiment-module-layout"
          :aria-label="t('输入模块')"
        >
          <p
            v-if="structuredNotice"
            class="structured-note"
            :class="`structured-note--${structuredNoticeTone}`"
            role="status"
          >
            {{ structuredNotice }}
          </p>
          <div v-if="pairingPrompt" class="structured-note structured-note--warning" role="alert">
            <p>
              {{
                t("设备清单现在是 {count} 张卡。只加卡而不改请求不会改变结果，请选择如何处理请求表：", {
                  count: pairingPrompt.ids.length,
                })
              }}
            </p>
            <div class="structured-actions">
              <button type="button" class="button button--secondary" @click="applyPairing('parallelism')">
                {{ t("① 同步 TP 与参与设备到新集合") }}
              </button>
              <button type="button" class="button button--secondary" @click="applyPairing('participants')">
                {{ t("② 保留原 TP，按新集合选择参与设备") }}
              </button>
              <button type="button" class="button button--secondary" @click="applyPairing('clear')">
                {{ t("③ 清空参与设备，保留并行卡数") }}
              </button>
              <button type="button" class="text-button" @click="setPairingPrompt([])">{{ t("稍后再说") }}</button>
            </div>
          </div>

          <div class="experiment-module-navigation" role="tablist" :aria-label="t('输入模块')">
            <button
              v-for="card in moduleCards"
              :key="card.id"
              type="button"
              role="tab"
              class="experiment-module-card"
              :class="{
                'is-active': activeModule === card.id,
                'has-error': card.hasError,
                'is-disabled': !card.available,
              }"
              :disabled="!card.available"
              :aria-disabled="!card.available"
              :aria-selected="activeModule === card.id"
              :aria-controls="`experiment-module-panel-${card.id}`"
              :data-module="card.id"
              @click="card.available && selectModule(card.id)"
            >
              <span class="experiment-module-card__icon" aria-hidden="true">
                <Cpu v-if="card.id === 'runtime'" :size="18" />
                <Table2 v-else-if="card.id === 'requests'" :size="18" />
                <Network v-else-if="card.id === 'topology'" :size="18" />
                <Gauge v-else :size="18" />
              </span>
              <span class="experiment-module-card__body">
                <strong>{{ t(card.label) }}</strong>
              </span>
              <span v-if="card.hasError" class="experiment-module-card__meta is-error">{{ t("需要检查") }}</span>
            </button>
          </div>

          <Transition name="module-panel" @leave="(_, done) => done()">
            <div
              :id="`experiment-module-panel-${activeModule}`"
              :key="activeModule"
              class="experiment-module-stage"
              :data-module="activeModule"
              role="tabpanel"
              :aria-label="t(moduleCopy[activeModule].label)"
            >
              <p
                v-if="
                  activeModule === 'fabric' && activeControlGroups.length && structuredInputVisible && !previewEnabled
                "
                class="fabric-scope"
              >
                {{ t("修改下方数值会统一更新同类模型和链路。单条链路可在「拓扑」中调整。") }}
              </p>
              <div
                v-if="
                  activeControlGroups.length && !(activeModule === 'fabric' && structuredInputVisible && previewEnabled)
                "
                class="control-sections"
              >
                <section
                  v-for="group in activeControlGroups"
                  :key="group.kind || group.subsystem"
                  class="schema-control-group"
                >
                  <header>
                    <Cpu v-if="group.subsystem === 'S1'" :size="17" />
                    <Database v-else-if="group.subsystem === 'S0'" :size="17" />
                    <Network v-else :size="17" />
                    <div>
                      <strong>{{ group.title }}</strong>
                      <InlineHelp v-if="!props.compact && !group.kind" :text="t(group.detail)" />
                    </div>
                    <button v-if="group.subsystem === 'S1'" class="text-button" @click="$emit('reset-controls')">
                      <RotateCcw :size="14" />{{ t("清除可选参数") }}
                    </button>
                  </header>
                  <div class="form-grid">
                    <label
                      v-for="field in group.fields"
                      :key="field.fieldId"
                      class="field"
                      :class="{ 'field--invalid': fieldPath === field.requestJsonPointer }"
                      :data-field-id="field.fieldId"
                      :data-field-path="field.requestJsonPointer"
                    >
                      <span
                        >{{
                          group.kind && field.requestJsonPointer.endsWith("_bandwidth_gbps")
                            ? t("带宽")
                            : group.kind && field.requestJsonPointer.endsWith("_latency_us")
                              ? t("延迟")
                              : t(field.label)
                        }}<small v-if="field.unit && field.unit !== 'dimensionless'">{{
                          group.kind && field.unit === "us" ? "µs" : field.unit
                        }}</small></span
                      >
                      <select
                        v-if="field.kind === 'select'"
                        v-model="form.parameterValues[field.fieldId]"
                        :disabled="
                          !field.available ||
                          field.missingModel ||
                          (structuredInput &&
                            engineMode !== 'generic' &&
                            field.fieldId === 's1.runtime.batch_scheduler')
                        "
                        :aria-invalid="fieldPath === field.requestJsonPointer"
                      >
                        <option v-if="!field.explicitDefaultAvailable" :value="undefined">
                          {{ t("未设置（省略字段）") }}
                        </option>
                        <option v-for="option in field.options" :key="option" :value="option">{{ option }}</option>
                      </select>
                      <input
                        v-else
                        v-model.number="form.parameterValues[field.fieldId]"
                        type="number"
                        :aria-label="group.kind ? t(field.label) : undefined"
                        :list="numericListId(field)"
                        :disabled="
                          !field.available ||
                          field.missingModel ||
                          (structuredInput &&
                            engineMode !== 'generic' &&
                            field.fieldId === 's1.runtime.batch_scheduler')
                        "
                        :min="field.minimum"
                        :max="field.maximum"
                        :step="field.step"
                        :placeholder="
                          field.missingModel
                            ? t('暂无匹配模型')
                            : field.mixed
                              ? t('多种取值')
                              : field.explicitDefaultAvailable
                                ? undefined
                                : t('未设置（省略字段）')
                        "
                        :aria-invalid="fieldPath === field.requestJsonPointer"
                      />
                      <datalist v-if="field.kind !== 'select' && numericListId(field)" :id="numericListId(field)">
                        <option v-for="value in numericPresetValues(field)" :key="value" :value="value" />
                      </datalist>
                      <small v-if="!field.available" class="field-error">{{ field.unavailableReason }}</small>
                      <small v-if="fieldPath === field.requestJsonPointer" class="field-error">{{
                        field.requestJsonPointer
                      }}</small>
                    </label>
                  </div>
                </section>
              </div>

              <div v-if="structuredInputVisible" class="structured-stack">
                <template v-if="activeModule === 'runtime'">
                  <template v-if="runtimeJson.trim()">
                    <RuntimeEngineForm v-model="runtimeJson" :field-path="fieldPath" />
                    <RuntimePolicyForm v-model="runtimeJson" :field-path="fieldPath" />
                  </template>
                  <p v-else class="structured-note structured-note--warning" role="alert">
                    {{ t("runtime trace 还是空的。请先加载场景模板，或到 JSON 输入页签粘贴内容。") }}
                  </p>
                </template>

                <RequestTableForm
                  v-else-if="activeModule === 'requests' && runtimeJson.trim()"
                  v-model="runtimeJson"
                  :topology-json="topologyJson"
                  :field-path="fieldPath"
                  :error-message="errorMessage"
                />
                <p
                  v-else-if="activeModule === 'requests'"
                  class="structured-note structured-note--warning"
                  role="alert"
                >
                  {{ t("runtime trace 还是空的。请先加载场景模板，或到 JSON 输入页签粘贴内容。") }}
                </p>

                <template v-else-if="activeModule === 'topology'">
                  <TopologyGraphEditor
                    v-model="topologyJson"
                    :field-path="fieldPath"
                    :show-json="false"
                    :show-module-settings="false"
                    :topology-node-types="props.topologyNodeTypes"
                    @device-count-change="onDeviceCountChange"
                    @notice="onBlockNotice"
                  >
                    <template #invalid-document-action>
                      <button
                        type="button"
                        class="button button--secondary button--small topology-json-recovery"
                        :disabled="!canRecoverTopology"
                        @click="openTopologyJson"
                      >
                        {{ t("编辑拓扑 JSON") }}
                      </button>
                    </template>
                  </TopologyGraphEditor>
                </template>
                <template v-else-if="activeModule === 'fabric'">
                  <DomainInventoryForm v-model="topologyJson" :field-path="fieldPath" @notice="onBlockNotice" />
                  <FabricControls
                    v-if="previewEnabled"
                    v-model="topologyJson"
                    :request="previewRequest"
                    :revision="previewRevision"
                    :enabled="routedContention"
                    :field-path="fieldPath"
                    @select-model="selectedModel = $event"
                  />
                  <details
                    class="fabric-models"
                    :open="fieldPath.startsWith('/custom_inputs/topology/topology/module_bindings')"
                  >
                    <summary>{{ t("高级设置 · 网络模型") }}</summary>
                    <p class="structured-note">{{ t("此处单独设置模型，保留链路上的独立参数。") }}</p>
                    <TopologyGraphEditor
                      v-model="topologyJson"
                      :field-path="fieldPath"
                      :show-graph="false"
                      :show-json="false"
                      :show-module-settings="true"
                      :selected-model="previewEnabled ? selectedModel : undefined"
                      :topology-node-types="props.topologyNodeTypes"
                      @notice="onBlockNotice"
                    >
                      <template #invalid-document-action>
                        <button
                          type="button"
                          class="button button--secondary"
                          :disabled="!canRecoverTopology"
                          @click="openTopologyJson"
                        >
                          {{ t("编辑拓扑 JSON") }}
                        </button>
                      </template>
                    </TopologyGraphEditor>
                  </details>
                </template>
              </div>
              <p v-else class="structured-note structured-note--warning" role="alert">
                {{
                  surface.contractStatus === "contract_error"
                    ? t("当前实验契约不可用，结构化 custom_inputs 编辑已禁用。")
                    : !structuredInputAvailable
                      ? t("当前能力未发布 JSON 输入，结构化 custom_inputs 编辑已禁用。")
                      : t("结构化输入已关闭；当前只提交快捷参数。")
                }}
              </p>
            </div>
          </Transition>
        </section>

        <div v-else-if="mode === 'json'" key="json" class="json-editor-section">
          <div class="json-toolbar">
            <button class="button button--secondary" @click="$emit('load-template')">
              <Database :size="15" />{{ t("加载场景模板") }}
            </button>
            <label class="button button--ghost"
              >{{ t("导入完整输入包")
              }}<input type="file" accept="application/json,.json" @change="$emit('load-bundle', $event)"
            /></label>
          </div>
          <div class="json-grid">
            <label
              ><span
                >{{ t("运行数据") }}
                <label class="inline-file"
                  >{{ t("导入")
                  }}<input
                    type="file"
                    accept="application/json,.json"
                    @change="$emit('load-json-file', $event, 'runtime')" /></label></span
              ><textarea
                v-model="runtimeJson"
                spellcheck="false"
                :aria-invalid="
                  fieldPath === '/custom_inputs/runtime_trace' || fieldPath.startsWith('/custom_inputs/runtime_trace/')
                "
                :aria-describedby="
                  fieldPath.startsWith('/custom_inputs/runtime_trace') ? 'runtime-json-error' : undefined
                "
                :placeholder="t('加载模板或粘贴运行时 Trace')"
              ></textarea>
              <small
                v-if="fieldPath.startsWith('/custom_inputs/runtime_trace')"
                id="runtime-json-error"
                class="field-error"
                role="alert"
                ><code>{{ fieldPath }}</code> · {{ errorMessage }}</small
              >
            </label>
            <div class="topology-input-column" @vue:mounted="focusTopologyJson">
              <!--
            The JSON tab owns typing: the graph is a read-only preview that
            follows the textarea, so topology input happens in exactly one way —
            editing this JSON. The import button stays because it is the file
            equivalent of the "导入" control the runtime textarea already has.
          -->
              <TopologyGraphEditor
                v-model="topologyJson"
                :field-path="fieldPath"
                :topology-node-types="props.topologyNodeTypes"
                read-only
              />
              <label class="inline-file topology-import"
                >{{ t("导入拓扑 JSON")
                }}<input
                  type="file"
                  accept="application/json,.json"
                  @change="$emit('load-json-file', $event, 'topology')"
              /></label>
            </div>
          </div>
        </div>
        <div v-else key="trace_package" class="trace-package-state">
          {{ t("从下方受控目录选择 package；浏览器不会发送或显示服务器文件路径。") }}
        </div>
      </Transition>
    </fieldset>
  </article>
</template>

<style scoped>
.experiment-input-panel__fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.topology-json-recovery {
  justify-self: start;
}

.form-section[aria-readonly="true"] {
  opacity: 0.82;
}
</style>
