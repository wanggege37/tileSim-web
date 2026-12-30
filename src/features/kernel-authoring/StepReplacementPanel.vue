<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Workflow } from "@lucide/vue";
import { useQuery } from "@tanstack/vue-query";
import DisclosureSummary from "../../components/ui/DisclosureSummary.vue";
import { t } from "../../i18n";
import { bridgeApi } from "../../lib/api";
import { queryClient } from "../../lib/query-client";
import type { CreateRunRequest } from "../../contracts/bridge-api";
import { optionLabel } from "../../components/execution-field-labels";
import OperatorAuthoringPanel from "./OperatorAuthoringPanel.vue";
import {
  denseStructureSummary,
  denseModelBinding,
  exampleStepId,
  authoringForRuntime,
  customInputsForRuntime,
  inferenceSteps,
  matchesMemoryRequest,
  examplesForRuntime,
  modelCatalogForRuntime,
  readDenseExecution,
  replacementIssues,
  runtimeModelIds,
  semanticTracks,
  type AuthoringCatalog,
  type DenseStructure,
  type FlowNode,
  type InferenceStep,
  type ReplacementMode,
} from "./steps";

const props = defineProps<{
  backendIdentity: string;
  revision: string;
  request: CreateRunRequest | null;
  runtimeJson: string;
  topologyJson: string;
  scenarioId: string;
  fidelity: string;
}>();
const emit = defineEmits<{
  change: [input: CreateRunRequest["execution_input"] | null, ready: boolean];
  applyExample: [custom: { runtime_trace: unknown; topology: unknown }];
  alignRequests: [];
}>();

const labels: Record<ReplacementMode, string> = {
  kernel_strategy: "Kernel 策略",
  tilelang_source: "TileLang 源码",
  execution_partition: "执行划分",
};
const mode = ref<ReplacementMode | "">("");
const open = ref(false);
const opened = ref(false);
watch(open, (value) => {
  if (value) opened.value = true;
});
const selectedIds = ref<string[]>([]);
const activeId = ref("");
const exampleIssues = ref<string[]>([]);
const armedStepId = ref("");
const execution = ref<CreateRunRequest["execution_input"] | null>(null);
const childReady = ref(true);

const query = useQuery(
  {
    queryKey: computed(() => ["operator-execution", props.backendIdentity, props.revision]),
    queryFn: async () => {
      const value = await bridgeApi.operatorExecution();
      if (
        value.schema_version !== "tilesim.bridge.operator_execution.v1" ||
        value.schema_set_revision !== props.revision
      )
        throw new Error("unsupported_schema · 描述身份或修订不匹配");
      const identity = [
        "source_revision",
        "build_revision",
        "source_state_digest",
        "build_state_digest",
        "deployment_ref",
      ]
        .map((key) => value.backend_identity[key])
        .filter((item) => typeof item === "string" && item.length)
        .join("|");
      if (identity !== props.backendIdentity) throw new Error("unavailable · 后端身份已变化，请刷新 Bridge 身份");
      return value;
    },
    enabled: computed(() => open.value && Boolean(props.revision)),
    retry: false,
    refetchInterval: (query) => {
      const modes = query.state.data?.modes;
      return modes && Object.values(modes).some((item) => item?.reason === "admission_pending") ? 2000 : false;
    },
  },
  queryClient,
);

const declaredDense = computed(() => {
  const fromExecution = readDenseExecution(execution.value);
  if (fromExecution) return fromExecution;
  const modelDense = modelCatalogForRuntime(query.data.value, props.runtimeJson)?.dense_execution as
    DenseStructure | null | undefined;
  if (modelDense) return modelDense;
  try {
    const fromRuntime = readDenseExecution(JSON.parse(props.runtimeJson));
    if (fromRuntime) return fromRuntime;
  } catch {
    // The runtime editor may be temporarily invalid while the user is typing.
  }
  const examples = Object.values(examplesForRuntime(query.data.value, props.runtimeJson) ?? {})
    .map((example) => readDenseExecution(example))
    .filter((dense): dense is NonNullable<typeof dense> => Boolean(dense));
  if (!examples.length) return null;
  const runtimeIds = runtimeModelIds(props.runtimeJson);
  return (
    examples.find((dense) => typeof dense.model_id === "string" && runtimeIds.includes(dense.model_id)) ?? examples[0]
  );
});
const modelBinding = computed(() => denseModelBinding(declaredDense.value, props.runtimeJson));
const modelBindingMessage = computed(() => {
  const binding = modelBinding.value;
  if (binding.status === "mismatch") {
    return `当前请求选择的是 ${binding.runtimeModelIds[0]}，但流程声明属于 ${binding.denseModelId}；已停止展示不匹配的流程。`;
  }
  if (binding.status === "multiple_runtime_models") {
    return `当前请求包含多个模型（${binding.runtimeModelIds.join("、")}），无法绑定唯一的模型推理流程。`;
  }
  if (binding.status === "missing_dense_model") {
    return `当前模型（${binding.runtimeModelIds[0]}）没有 Bridge 发布的 dense_execution 结构，暂不展示推理流程。`;
  }
  return "请求没有声明可绑定的模型标识，暂不展示推理流程。";
});
const authoring = computed<AuthoringCatalog | null>(() => {
  return authoringForRuntime(query.data.value, props.runtimeJson);
});
const scenarioQualified = computed(() => {
  if (!authoring.value || !props.scenarioId) return false;
  return Object.values(authoring.value.scenario_qualification).some(
    (qualification) =>
      qualification.status === "available" &&
      qualification.scenarios.includes(props.scenarioId) &&
      qualification.fidelity_policies.includes(props.fidelity),
  );
});
const steps = computed(() =>
  mode.value && modelBinding.value.status === "matched"
    ? inferenceSteps(props.runtimeJson, mode.value === "execution_partition" ? "window" : "operation", authoring.value)
    : [],
);
const tracks = computed(() =>
  modelBinding.value.status === "matched" ? semanticTracks(props.runtimeJson, authoring.value) : [],
);
const replaceableSteps = computed(() =>
  tracks.value.flatMap((track) =>
    track.segments.flatMap((segment) => segment.nodes.filter((node) => node.role === "replaceable")),
  ),
);
const activeStep = computed(() => replaceableSteps.value.find((step) => step.id === activeId.value) || null);
const availableModes = computed<ReplacementMode[]>(() => {
  const operation = activeStep.value?.operation;
  const declared = authoring.value?.replaceable_operations.find((item) => item.operation === operation)?.modes;
  return (declared?.length ? declared : Object.keys(labels)) as ReplacementMode[];
});
const availableModeLabels = computed<[ReplacementMode, string][]>(
  () =>
    Object.entries(labels).filter(([name]) => availableModes.value.includes(name as ReplacementMode)) as [
      ReplacementMode,
      string,
    ][],
);
const fixedNote = ref("");
const structureText = computed(() => denseStructureSummary(declaredDense.value));
function filledTilelangIds(): string[] {
  const kernels = (
    execution.value as
      | { tilelang_kernels?: Array<{ phase?: string; operation?: string; source?: { source_text?: string } }> }
      | null
      | undefined
  )?.tilelang_kernels;
  if (!Array.isArray(kernels) || !kernels.length) return [];
  const filled = new Set(
    kernels
      .filter((kernel) => typeof kernel.source?.source_text === "string" && kernel.source.source_text.trim())
      .map((kernel) => `${kernel.phase}/${kernel.operation}`),
  );
  return steps.value.filter((step) => filled.has(`${step.phase}/${step.operation}`)).map((step) => step.id);
}
const selectedSteps = computed(() => {
  const selected = steps.value.filter((step) => selectedIds.value.includes(step.id));
  if (mode.value !== "tilelang_source") return selected;
  const keep = new Set([...filledTilelangIds(), activeId.value]);
  return selected.filter((step) => keep.has(step.id));
});
const currentStatus = computed(() => (mode.value ? query.data.value?.modes?.[mode.value] : undefined));
const capabilityBlocked = computed(
  () =>
    Boolean(mode.value) &&
    ((!scenarioQualified.value && Boolean(authoring.value)) ||
      (Boolean(currentStatus.value) &&
        currentStatus.value?.status !== "available" &&
        currentStatus.value?.reason !== "admission_pending")),
);
const hostIssues = computed(() =>
  replacementIssues({
    scenarioId: props.scenarioId,
    fidelity: props.fidelity,
    runtimeText: props.runtimeJson,
    execution: execution.value as never,
  }),
);

function stepText(step: InferenceStep) {
  return `${optionLabel(step.phase)} · ${nodeText(step.operation)}`;
}
function nodeText(operation: string) {
  return optionLabel(operation);
}
function focusNode(node: FlowNode) {
  activeId.value = node.id;
  if (node.role === "fixed") {
    fixedNote.value = "这一步由模型执行，当前不能替换。";
    return;
  }
  fixedNote.value = "";
  focusStep(node);
}
function publishIdle() {
  execution.value = null;
  const ready = !mode.value || !capabilityBlocked.value;
  childReady.value = ready;
  emit("change", null, ready);
}
function covers(step: InferenceStep) {
  const id = mode.value === "execution_partition" ? `${step.requestId}/${step.phase}` : step.id;
  return selectedIds.value.includes(id);
}
function selectMode(next: ReplacementMode) {
  if (mode.value === next) return;
  const previous = steps.value.filter((step) => selectedIds.value.includes(step.id));
  const current = activeId.value;
  mode.value = next;
  exampleIssues.value = [];
  const nextSteps = inferenceSteps(
    props.runtimeJson,
    next === "execution_partition" ? "window" : "operation",
    authoring.value,
  );
  const mapped = previous.flatMap((step) => {
    const match = nextSteps.find((item) => {
      if (item.requestId !== step.requestId || item.phase !== step.phase) return false;
      if (next === "execution_partition" || !step.operation) return true;
      return item.operation === step.operation;
    });
    return match ? [match] : [];
  });
  const preferred = nextSteps.find((item) =>
    next === "execution_partition" ? current === item.id || current.startsWith(`${item.id}/`) : item.id === current,
  );
  const unique = [...new Map([...(preferred ? [preferred] : []), ...mapped].map((step) => [step.id, step])).values()];
  selectedIds.value = unique.map((step) => step.id);
}
function focusStep(step: InferenceStep) {
  activeId.value = step.id;
  if (!mode.value) return;
  const id = mode.value === "execution_partition" ? `${step.requestId}/${step.phase}` : step.id;
  if (mode.value === "tilelang_source") {
    selectedIds.value = [...new Set([...filledTilelangIds(), id])];
    return;
  }
  if (!selectedIds.value.includes(id)) selectedIds.value = [...selectedIds.value, id];
}
function applyMode(next: ReplacementMode) {
  const step = activeStep.value;
  fixedNote.value = "";
  if (mode.value !== next) selectMode(next);
  emit("alignRequests");
  if (!step) return;
  activeId.value = step.id;
  const id = next === "execution_partition" ? `${step.requestId}/${step.phase}` : step.id;
  if (next === "tilelang_source") {
    selectedIds.value = [...new Set([...filledTilelangIds(), id])];
    return;
  }
  if (!selectedIds.value.includes(id)) selectedIds.value = [...selectedIds.value, id];
}
function arm(stepId: string) {
  const step = steps.value.find((item) => item.id === stepId);
  if (!step) {
    armedStepId.value = stepId;
    return;
  }
  selectedIds.value = [step.id];
  // A partition window selects a phase, but the editor is anchored to a graph node.
  const anchors = replaceableSteps.value.filter(
    (node) => node.phase === step.phase && node.requestId === step.requestId,
  );
  activeId.value = step.operation
    ? step.id
    : ((anchors.find((node) => node.id === activeId.value) ?? anchors[0])?.id ?? "");
  armedStepId.value = "";
}
function previewExample() {
  if (!mode.value) return;
  const example = examplesForRuntime(query.data.value, props.runtimeJson)?.[mode.value];
  const issues = replacementIssues({
    scenarioId: props.scenarioId,
    fidelity: props.fidelity,
    runtimeText: props.runtimeJson,
    execution: example as never,
  });
  exampleIssues.value = issues;
  if (issues.length || !example) return;
  try {
    arm(exampleStepId(mode.value, example as never, JSON.parse(props.runtimeJson)));
  } catch {
    exampleIssues.value = ["请求表还不能读取。"];
  }
}
async function loadMemoryExample() {
  const custom = query.data.value?.custom_inputs;
  const example = query.data.value?.examples?.kernel_strategy;
  if (!custom || !example) return;
  mode.value = "";
  selectedIds.value = [];
  publishIdle();
  emit("applyExample", custom);
  await nextTick();
  if (!matchesMemoryRequest(props.runtimeJson)) return;
  selectMode("kernel_strategy");
  arm(exampleStepId("kernel_strategy", example, custom.runtime_trace));
}
function confirmExample() {
  const custom = customInputsForRuntime(query.data.value, props.runtimeJson);
  const example = mode.value ? examplesForRuntime(query.data.value, props.runtimeJson)?.[mode.value] : null;
  if (!custom || !mode.value || !example) return;
  emit("applyExample", custom);
  exampleIssues.value = [];
  armedStepId.value = exampleStepId(mode.value, example as never, custom.runtime_trace);
}
function onChildChange(input: CreateRunRequest["execution_input"] | null, ready: boolean) {
  execution.value = input;
  childReady.value = ready;
  const issues = replacementIssues({
    scenarioId: props.scenarioId,
    fidelity: props.fidelity,
    runtimeText: props.runtimeJson,
    execution: input as never,
  });
  emit("change", input, ready && issues.length === 0 && !capabilityBlocked.value);
}

// Aligning phase-specific rows to dynamic requests can change which row
// represents Prefill in the graph. Keep the chosen operation only when the
// original request still exists and the same phase is still available.
watch(replaceableSteps, (visible, previous) => {
  if (!mode.value || activeStep.value) return;
  const step = previous.find((item) => item.id === activeId.value);
  if (!step) return;
  const replacement = visible.find((item) => item.phase === step.phase && item.operation === step.operation);
  if (!replacement) return;
  const windowMode = mode.value === "execution_partition";
  const oldId = windowMode ? `${step.requestId}/${step.phase}` : step.id;
  if (!steps.value.some((item) => item.id === oldId)) return;
  const newId = windowMode ? `${replacement.requestId}/${replacement.phase}` : replacement.id;
  activeId.value = replacement.id;
  selectedIds.value = [...new Set(selectedIds.value.map((id) => (id === oldId ? newId : id)))];
});

watch(steps, (next) => {
  if (!armedStepId.value) return;
  if (next.some((step) => step.id === armedStepId.value)) arm(armedStepId.value);
});
watch(
  [selectedIds, mode, () => query.data.value],
  () => {
    if (selectedIds.value.length && mode.value) return;
    publishIdle();
  },
  { immediate: true },
);
watch([() => props.runtimeJson, () => props.fidelity, () => props.scenarioId], () => {
  if (!execution.value || !selectedIds.value.length) return;
  onChildChange(execution.value, childReady.value);
});
watch(modelBinding, (binding) => {
  if (binding.status === "matched") return;
  mode.value = "";
  selectedIds.value = [];
  activeId.value = "";
  fixedNote.value = "";
  exampleIssues.value = [];
  publishIdle();
});
</script>
<template>
  <details class="step-replacement" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <DisclosureSummary :title="t('替换执行步骤')" :icon="Workflow" />
    <div v-if="opened" class="step-replacement__body">
      <p v-if="query.data.value?.authoring && !scenarioQualified" class="operator-warning" role="alert">
        当前场景与精度不在 Bridge 声明的执行替换资格内。
      </p>
      <p v-if="query.isPending.value" role="status">等待中 · 正在读取并探测后端能力</p>
      <p v-else-if="query.error.value" class="operator-warning" role="alert">
        无法连接本地执行服务，暂时不能读取替换能力。
      </p>
      <p v-else-if="modelBinding.status !== 'matched'" class="operator-warning" role="alert" data-model-binding-warning>
        {{ modelBindingMessage }}
      </p>
      <div v-else-if="tracks.length" class="step-flow">
        <div class="step-flow__graph" role="group" aria-label="推理执行流程">
          <p class="step-flow__structure" title="结构来自 dense_execution 声明，不按模型名推断">{{ structureText }}</p>
          <div class="step-flow__tracks">
            <section v-for="track in tracks" :key="track.phase" class="step-flow__track">
              <h3>{{ optionLabel(track.phase) }}</h3>
              <template
                v-for="(segment, segmentIndex) in track.segments"
                :key="`${track.phase}-${segment.kind}-${segmentIndex}`"
              >
                <span v-if="segmentIndex > 0" class="step-flow__arrow" aria-hidden="true"></span>
                <div :class="segment.kind === 'layer' ? 'step-flow__loop' : 'step-flow__stack'">
                  <span v-if="segment.kind === 'layer'">
                    {{
                      segment.layerCount && segment.layerCount > 0
                        ? `每一层 · 共 ${segment.layerCount} 层 · ${segment.nodes.length} 个算子`
                        : `每一层 · ${segment.nodes.length} 个算子`
                    }}
                  </span>
                  <template v-for="(node, nodeIndex) in segment.nodes" :key="node.id">
                    <span v-if="nodeIndex > 0" class="step-flow__arrow" aria-hidden="true"></span>
                    <button
                      type="button"
                      class="step-flow__node"
                      :data-role="node.role"
                      :data-operation="node.operation"
                      :aria-current="activeId === node.id ? 'step' : undefined"
                      :data-replaced="node.role === 'replaceable' && selectedIds.includes(node.id) ? 'true' : undefined"
                      @click="focusNode(node)"
                    >
                      {{ nodeText(node.operation) }}
                    </button>
                  </template>
                </div>
              </template>
            </section>
          </div>
        </div>
        <aside class="step-flow__editor" :aria-label="activeStep ? stepText(activeStep) : '替换'">
          <p v-if="fixedNote && !activeStep">{{ fixedNote }}</p>
          <template v-else-if="activeStep">
            <header>
              <strong>{{ optionLabel(activeStep.phase) }} · {{ optionLabel(activeStep.operation) }}</strong>
            </header>
            <fieldset class="step-replacement__modes">
              <legend class="visually-hidden">替换方式</legend>
              <label v-for="[key, label] in availableModeLabels" :key="key">
                <input
                  type="radio"
                  name="replacement-mode"
                  :value="key"
                  :checked="mode === key && covers(activeStep)"
                  @change="applyMode(key)"
                />{{ label }}
              </label>
            </fieldset>
            <p v-if="capabilityBlocked" class="operator-warning" role="alert">
              {{ currentStatus?.reason || "当前 Bridge 未声明此能力" }}
            </p>
            <p v-for="issue in hostIssues" :key="issue" class="operator-warning" role="alert">{{ issue }}</p>
            <OperatorAuthoringPanel
              v-if="mode && covers(activeStep)"
              embedded
              concise
              :forced-mode="mode"
              :bound-steps="selectedSteps"
              :active-step-id="activeId"
              :backend-identity="backendIdentity"
              :revision="revision"
              :request="request"
              :runtime-json="runtimeJson"
              :topology-json="topologyJson"
              @change="onChildChange"
              @align-requests="emit('alignRequests')"
            />
          </template>
          <p v-else>点选流程中的一步。</p>
          <div class="step-replacement__example">
            <button
              type="button"
              class="button button--secondary button--small"
              :disabled="!mode || query.isPending.value || !query.data.value?.examples"
              @click="previewExample"
            >
              插入已验证示例
            </button>
            <p
              v-for="issue in exampleIssues.filter((item) => !hostIssues.includes(item))"
              :key="issue"
              class="operator-warning"
              role="alert"
            >
              {{ issue }}
            </p>
            <button
              v-if="
                mode === 'kernel_strategy' &&
                activeStep?.phase === 'prefill' &&
                activeStep.operation === 'norm_qkv' &&
                query.data.value?.modes.kernel_strategy.layered_memory_preset &&
                !matchesMemoryRequest(runtimeJson)
              "
              type="button"
              class="button button--secondary button--small"
              @click="loadMemoryExample"
            >
              {{ t("用分层访存示例替换请求与拓扑") }}
            </button>
            <button
              v-if="exampleIssues.length"
              type="button"
              class="button button--primary button--small"
              @click="confirmExample"
            >
              改用这份可运行请求
            </button>
          </div>
        </aside>
      </div>
      <p v-else role="status">请求表里还没有可替换的步骤。</p>
    </div>
  </details>
</template>
<style src="./operator-authoring.css"></style>
