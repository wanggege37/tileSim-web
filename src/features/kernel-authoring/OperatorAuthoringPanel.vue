<script setup lang="ts">
import { t } from "../../i18n";
import { computed, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { bridgeApi, BridgeApiError } from "../../lib/api";
import { queryClient } from "../../lib/query-client";
import type { CreateRunRequest } from "../../contracts/bridge-api";
import { ExecutionPartitionEditor, partitionPreview } from "../execution-partition-editor";
import StructuredFields from "../../components/ExecutionInputFields.vue";
import SelectMenu from "../../components/SelectMenu.vue";
import {
  fieldLabel,
  optionLabel,
  statusText,
  displayValue,
  hiddenAuthoringFields,
} from "../../components/execution-field-labels";
import {
  cloneDocument,
  escapePointer,
  parseExecution,
  patchExecution,
  validateExecution,
  type Document,
  type SourceMode,
} from "./model";
import {
  alignExecutionDense,
  bindExecutionDocument,
  denseStructureSummary,
  authoringForRuntime,
  alignTilelangSourceArguments,
  examplesForRuntime,
  readDenseExecution,
  matchesMemoryRequest,
  memorySelector,
  stripUnboundMemory,
  type AuthoringCatalog,
  type InferenceStep,
  type ReplacementMode,
} from "./steps";
const props = defineProps<{
  backendIdentity: string;
  revision: string;
  request: CreateRunRequest | null;
  runtimeJson: string;
  topologyJson: string;
  scenarioId?: string;
  embedded?: boolean;
  forcedMode?: ReplacementMode | "";
  boundSteps?: InferenceStep[];
  activeStepId?: string;
  concise?: boolean;
}>();
const emit = defineEmits<{
  change: [input: CreateRunRequest["execution_input"] | null, ready: boolean];
  alignRequests: [];
}>();
const mode = ref<SourceMode>("default");
const capabilityVisible = computed(() => mode.value !== "default");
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
        .filter((v) => typeof v === "string" && v.length)
        .join("|");
      if (identity !== props.backendIdentity) throw new Error("unavailable · 后端身份已变化，请刷新 Bridge 身份");
      return value;
    },
    enabled: computed(() => Boolean(props.revision)),
    retry: false,
    refetchInterval: (query) => {
      const modes = query.state.data?.modes;
      if (!modes) return false;
      const pending = Object.values(modes).some((item) => item?.reason === "admission_pending");
      return pending ? 2000 : false;
    },
  },
  queryClient,
);
const authoring = computed<AuthoringCatalog | null>(() => {
  return authoringForRuntime(query.data.value, props.runtimeJson);
});
const lockedMode = computed<ReplacementMode | "">(() => {
  const matches = Object.entries(authoring.value?.scenario_qualification || {})
    .filter(
      ([, qualification]) =>
        qualification.status === "available" && qualification.scenarios.includes(props.scenarioId || ""),
    )
    .map(([mode]) => mode as ReplacementMode);
  return matches.length === 1 ? matches[0] : "";
});
const replaceableOperations = computed(
  () => authoring.value?.replaceable_operations.map((item) => item.operation) || [],
);
const document = ref<Document | null>(null),
  selected = ref(""),
  json = ref(""),
  jsonError = ref(""),
  validation = ref<Document | null>(null),
  validationError = ref(""),
  validating = ref(false),
  validatedRequest = ref("");
const fieldErrors = ref<Record<string, string>>({});
function fieldInvalid(path: string, message: string) {
  if (message) fieldErrors.value[path] = message;
  else delete fieldErrors.value[path];
  validatedRequest.value = "";
  validation.value = null;
}
const labels: Record<Exclude<SourceMode, "default">, string> = {
  kernel_strategy: "Kernel 策略配置",
  tilelang_source: "TileLang 源码 Kernel",
  execution_partition: "执行划分程序",
};
const currentStatus = computed(() =>
  mode.value === "default"
    ? { status: "available", reason: "使用原模型执行，不附加执行来源" }
    : query.data.value?.modes[mode.value],
);
const authoringReady = computed(
  () => mode.value === "default" || (authoring.value?.status === "available" && Boolean(authoring.value.flow)),
);
const deviceIds = computed(() => {
  try {
    return parseExecution(props.topologyJson).topology.devices.map((d: Document) => d.device_id);
  } catch {
    return [];
  }
});
function readableIssuePath(path: string) {
  const structural = new Set([
    "execution_input",
    "kernel_execution",
    "operations",
    "strategy",
    "execution_partition_program",
    "partition",
  ]);
  return path
    .replaceAll("~1", "/")
    .replaceAll("~0", "~")
    .split("/")
    .filter((part) => part && !structural.has(part))
    .map((part) => {
      const option = optionLabel(part);
      return option === part ? fieldLabel(part) : option;
    })
    .join(" / ");
}
const issues = computed(() => {
  if (!document.value) return [];
  try {
    const validationDocument = tilelangDocumentForSubmission(document.value);
    if (!validationDocument) {
      return mode.value === "tilelang_source"
        ? [{ path: "/tilelang_kernels", message: "至少填写一段 TileLang 源码后才能校验。" }]
        : [];
    }
    const issues = [
      ...validateExecution(validationDocument),
      ...Object.entries(fieldErrors.value).map(([path, message]) => ({ path: "/execution_input" + path, message })),
    ];
    return issues.length || mode.value !== "execution_partition"
      ? issues
      : [...issues, ...partitionPreview(document.value.execution_partition_program, deviceIds.value).issues];
  } catch (error) {
    return [{ path: "/execution_input", message: String(error) }];
  }
});
function rowStatus(key: string) {
  const encoded = escapePointer(key);
  if (issues.value.some((issue) => String(issue.path).includes(`/operations/${encoded}`))) return "有错误";
  return selected.value === key ? "正在编辑" : "";
}
const requestText = computed(() => JSON.stringify(props.request));
const ready = computed(() => {
  if (mode.value === "default") return true;
  if (mode.value === "tilelang_source" && !tilelangDocumentForSubmission(document.value)) return false;
  if (!authoringReady.value) return false;
  const status = currentStatus.value;
  if (
    (lockedMode.value || props.embedded) &&
    status &&
    status.status !== "available" &&
    status.reason !== "admission_pending"
  )
    return false;
  return !query.error.value && !jsonError.value && !issues.value.length && !validationError.value;
});
function tilelangSubmissionPayload(): CreateRunRequest["execution_input"] | null {
  return tilelangDocumentForSubmission(document.value) as CreateRunRequest["execution_input"] | null;
}
function tilelangDocumentForSubmission(value: Document | null): Document | null {
  if (!value) return null;
  if (value.mode !== "tilelang_source") return value;
  const kernels = (value.tilelang_kernels || []).filter((kernel: Document) => {
    const text = kernel?.source?.source_text;
    return typeof text === "string" && text.trim().length > 0;
  });
  return kernels.length ? { ...value, tilelang_kernels: kernels } : null;
}
watch(
  [document, ready, mode],
  () => {
    if (lockedMode.value && !document.value && ready.value) return;
    if (mode.value === "default") {
      emit("change", null, ready.value);
      return;
    }
    if (mode.value === "tilelang_source") {
      const payload = tilelangSubmissionPayload();
      emit("change", payload, Boolean(payload) && ready.value);
      return;
    }
    emit("change", document.value as CreateRunRequest["execution_input"], ready.value);
  },
  { deep: true, immediate: true },
);
watch([requestText, () => props.backendIdentity, () => props.revision], () => {
  validatedRequest.value = "";
  validation.value = null;
  validationError.value = "";
});
let editingJson = false;
watch(
  document,
  () => {
    if (!editingJson) {
      json.value = JSON.stringify(document.value, null, 2);
      jsonError.value = "";
    }
  },
  { deep: true, flush: "sync" },
);
watch(
  () => query.data.value,
  () => {
    if (mode.value !== "default" && !document.value) choose(mode.value);
  },
);
watch(
  lockedMode,
  (next) => {
    if (next && mode.value !== next) choose(next);
  },
  { immediate: true },
);
watch(
  () => props.runtimeJson,
  () => {
    if (!document.value || lockedMode.value || props.embedded) return;
    const next = withExperimentModel(document.value);
    if (next !== document.value) document.value = next;
  },
);
function capabilityErrorText(message: string) {
  if (/failed to fetch|networkerror when attempting to fetch resource|load failed/i.test(message)) {
    return mode.value === "default"
      ? "无法连接本地执行服务。默认模型执行不依赖这次探测。"
      : "无法连接本地执行服务，暂时不能读取所选来源的能力。";
  }
  return statusText(message);
}
function withExperimentModel(next: Document) {
  const aligned = alignExecutionDense(next, props.runtimeJson);
  return mode.value === "tilelang_source" ? alignTilelangSourceArguments(aligned, props.runtimeJson) : aligned;
}
const denseSummary = computed(() =>
  denseStructureSummary(
    (document.value?.dense_execution as ReturnType<typeof readDenseExecution>) ||
      readDenseExecution(safeParseRuntime()),
  ),
);
function safeParseRuntime(): unknown {
  try {
    return JSON.parse(props.runtimeJson);
  } catch {
    return null;
  }
}
const selectionNames: Record<string, string> = {};
function choose(next: SourceMode) {
  mode.value = next;
  sourceIndex.value = 0;
  selected.value = "";
  validation.value = null;
  validatedRequest.value = "";
  jsonError.value = "";
  fieldErrors.value = {};
  if (next === "default") {
    document.value = null;
    return;
  }
  const example = examplesForRuntime(query.data.value, props.runtimeJson)?.[next];
  document.value = example
    ? props.embedded || lockedMode.value
      ? cloneDocument(example)
      : withExperimentModel(cloneDocument(example))
    : null;
  if (document.value && next === "tilelang_source") {
    document.value = alignTilelangSourceArguments(document.value, props.runtimeJson);
  }
  json.value = JSON.stringify(document.value, null, 2);
  applyBoundSteps();
}
function patch(path: string, value: unknown) {
  delete fieldErrors.value[path];
  if (document.value) document.value = patchExecution(document.value, path, value);
}
function clearDenseField(key: string) {
  if (!document.value?.dense_execution) return;
  const dense = { ...document.value.dense_execution };
  delete dense[key];
  document.value = { ...document.value, dense_execution: dense };
}
function jsonChange(text: string) {
  json.value = text;
  try {
    const next = parseExecution(text);
    if (next.mode !== mode.value) throw new Error("配置 JSON 的来源必须与当前选择一致");
    const invalidDocument = tilelangDocumentForSubmission(next);
    const invalid = invalidDocument ? validateExecution(invalidDocument) : [];
    if (invalid.length) throw new Error(invalid.map((i) => `${i.path} · ${i.message}`).join("\n"));
    editingJson = true;
    document.value = next;
    editingJson = false;
    fieldErrors.value = {};
    jsonError.value = "";
  } catch (error) {
    jsonError.value = String(error);
    emit("change", document.value as CreateRunRequest["execution_input"], false);
  }
}
const strategyRows = computed(
  () => Object.entries(document.value?.kernel_execution?.operations || {}) as [string, Document][],
);
const selectedStrategy = computed(() => document.value?.kernel_execution?.operations[selected.value]);
const memorySupported = computed(
  () =>
    query.data.value?.modes.kernel_strategy?.layered_memory_preset === "cpu-prefill-qkv-v1" &&
    matchesMemoryRequest(props.runtimeJson),
);
const memoryPreset = computed(
  () => document.value?.kernel_execution?.operations?.[memorySelector]?.strategy?.memory_preset,
);
const memoryCompatible = computed(() => {
  const kernel = document.value?.kernel_execution;
  const example = query.data.value?.examples?.kernel_strategy?.kernel_execution;
  if (!memorySupported.value || !kernel || !example || !kernel.operations[memorySelector]) return false;
  const strategy = { ...kernel.operations[memorySelector].strategy };
  delete strategy.memory_preset;
  const sameFields = (a: Document, b: Document) =>
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
  return (
    sameFields(strategy, example.operations[memorySelector].strategy) && sameFields(kernel.hardware, example.hardware)
  );
});
function setMemoryPreset(value: string) {
  if (!document.value) return;
  const next = cloneDocument(document.value);
  const kernel = next.kernel_execution;
  const strategy = kernel.operations[memorySelector].strategy;
  if (value) {
    strategy.memory_preset = value;
    kernel.layered_memory_timing_enabled ??= false;
  } else {
    delete strategy.memory_preset;
    delete kernel.layered_memory_timing_enabled;
  }
  document.value = next;
}
watch(memoryCompatible, (ok) => {
  if (!ok && memoryPreset.value) setMemoryPreset("");
});
function removeStrategy() {
  if (!document.value) return;
  const next = cloneDocument(document.value);
  delete next.kernel_execution.operations[selected.value];
  stripUnboundMemory(next.kernel_execution);
  document.value = next;
  selected.value = "";
}
watch(strategyRows, (rows) => {
  if (!rows.some(([key]) => key === selected.value)) selected.value = rows[0]?.[0] || "";
});
function renameSelector(phase: string, operation: string) {
  const next = phase + "/" + operation;
  if (!document.value || next === selected.value) return;
  if (document.value.kernel_execution.operations[next]) {
    validationError.value = `/execution_input/kernel_execution/operations/${escapePointer(next)} · 阶段与算子的组合重复`;
    return;
  }
  const copy = cloneDocument(document.value);
  copy.kernel_execution.operations[next] = copy.kernel_execution.operations[selected.value];
  delete copy.kernel_execution.operations[selected.value];
  stripUnboundMemory(copy.kernel_execution);
  selected.value = next;
  document.value = copy;
}
function addStrategy() {
  if (!document.value) return;
  const source = selectedStrategy.value || strategyRows.value[0]?.[1];
  const selector = ["prefill", "decode"]
    .flatMap((p) => replaceableOperations.value.map((o) => p + "/" + o))
    .find((k) => !document.value!.kernel_execution.operations[k]);
  if (!selector || !source) return;
  const next = cloneDocument(document.value);
  next.kernel_execution.operations[selector] = cloneDocument(source);
  stripUnboundMemory(next.kernel_execution);
  document.value = next;
  selected.value = selector;
}
async function file(event: Event, path: string, jsonFile = false) {
  const input = event.target as HTMLInputElement;
  const source = input.files?.[0];
  if (!source) return;
  if (source.size > 1000000) {
    validationError.value = "文件超过 1 MB";
    return;
  }
  try {
    const text = await source.text();
    patch(path, jsonFile ? parseExecution(text) : text);
  } catch (error) {
    fieldInvalid(path, String(error));
    validationError.value = String(error);
  }
  input.value = "";
}
const validationMessages: Record<string, string> = {
  "Dense execution requires dynamic request rows (phase=request).":
    "算子执行需要阶段为 request 的动态请求。当前请求是按 Prefill 或 Decode 分行的。",
  "Request model_id must match the dense model.": "请求中的模型与算子配置的模型不一致。",
  "execution_input is required": "缺少执行输入。",
  "Backend source/build identity mismatch": "后端身份已变化，请刷新页面后再校验。",
  "Bridge CLI slot is busy": "命令行通道正忙，请稍后再试。",
  "Hardware identity/compute units must match dense kernel_efficiency.": "硬件配置与算子效率声明不一致。",
  "dtype differs from hardware.matrix_dtype": "策略数据类型与硬件矩阵类型不一致。",
  "Strategy exceeds hardware resource limits": "策略超出硬件资源限制。",
  "Non-declared strategy requires source_reference": "非声明策略需要填写来源引用。",
  "Launch observation requires launch_grid": "启动观测需要填写启动网格。",
};
function validationFailureText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const text = validationMessages[message] || message.replace(/^BridgeApiError:\s*/, "");
  const fieldPath = error instanceof BridgeApiError ? error.fieldPath : "";
  return fieldPath ? `${fieldPath} · ${text}` : text;
}
async function validate() {
  const executionInput = mode.value === "tilelang_source" ? tilelangSubmissionPayload() : document.value;
  if (!props.request || !executionInput || issues.value.length || jsonError.value) return;
  const requestForValidation = {
    ...props.request,
    execution_input: executionInput as CreateRunRequest["execution_input"],
  };
  const text = JSON.stringify(requestForValidation);
  const identity = props.backendIdentity,
    revision = props.revision;
  validating.value = true;
  validationError.value = "";
  try {
    const result = await bridgeApi.validateOperatorExecution(requestForValidation);
    const latestExecutionInput = mode.value === "tilelang_source" ? tilelangSubmissionPayload() : document.value;
    const latestRequestText = latestExecutionInput
      ? JSON.stringify({ ...props.request, execution_input: latestExecutionInput })
      : "";
    if (text === latestRequestText && identity === props.backendIdentity && revision === props.revision) {
      validation.value = result;
      validatedRequest.value = text;
    }
  } catch (error) {
    validationError.value = validationFailureText(error);
  } finally {
    validating.value = false;
  }
}
const sourceIndex = ref(0);
function applyBoundSteps() {
  if (!props.embedded || !props.forcedMode || !props.boundSteps?.length || !document.value) return;
  const example = examplesForRuntime(query.data.value, props.runtimeJson)?.[props.forcedMode] as Document | undefined;
  const bound = bindExecutionDocument(
    document.value,
    props.forcedMode,
    props.boundSteps,
    example,
    props.activeStepId || "",
  );
  if (JSON.stringify(bound) !== JSON.stringify(document.value)) document.value = bound;
  const active = props.boundSteps.find((step) => step.id === props.activeStepId) || props.boundSteps[0];
  if (!active) return;
  if (props.forcedMode === "kernel_strategy") selected.value = `${active.phase}/${active.operation}`;
  if (props.forcedMode === "tilelang_source") {
    const index = (document.value.tilelang_kernels || []).findIndex(
      (kernel: Document) => kernel.phase === active.phase && kernel.operation === active.operation,
    );
    if (index >= 0) sourceIndex.value = index;
  }
}
watch(
  () => props.forcedMode,
  (next) => {
    if (!props.embedded || !next) return;
    if (mode.value !== next || !document.value) choose(next);
    else applyBoundSteps();
  },
  { immediate: true },
);
watch(
  () => [props.activeStepId || "", (props.boundSteps || []).map((step) => step.id).join("|")].join("::"),
  () => {
    if (!props.embedded || !document.value) return;
    applyBoundSteps();
  },
);
const sourceSelection = computed(() => document.value?.tilelang_kernels?.[sourceIndex.value]);
const sourcePath = computed(() => `/tilelang_kernels/${sourceIndex.value}`);
const instanceCatalog = computed<string[]>(() => {
  const operation = sourceSelection.value?.operation;
  return (authoring.value?.instance_catalog || [])
    .filter((item) => !operation || item.operation === operation)
    .map((item) => item.instance_id);
});
function toggleInstance(id: string, checked: boolean) {
  const instances = sourceSelection.value.instances as string[];
  patch(
    `${sourcePath.value}/instances`,
    checked ? [...new Set([...instances, id])] : instances.filter((x) => x !== id),
  );
}
function saveDraft() {
  if (!document.value) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(document.value, null, 2)], { type: "application/json" }));
  const link = globalThis.document.createElement("a");
  link.href = url;
  link.download = `tilesim-${mode.value}-draft.json`;
  link.click();
  URL.revokeObjectURL(url);
}
function selectorText(key: string) {
  const [phase, operation] = key.split("/");
  return `${optionLabel(phase)} / ${optionLabel(operation)}`;
}
function instanceText(id: string) {
  const match = /^layer_(\d+)::(.+)$/.exec(id);
  return match ? `层 ${match[1]} · ${optionLabel(match[2])}` : optionLabel(id);
}
</script>
<template>
  <section class="operator-authoring" aria-label="算子与 Kernel">
    <header v-if="!embedded">
      <h2>算子与 Kernel</h2>
    </header>
    <div class="operator-layout">
      <div class="operator-main">
        <fieldset v-if="!lockedMode && !embedded" class="operator-source">
          <legend>执行来源</legend>
          <label v-for="(label, key) in labels" :key="key"
            ><input type="radio" name="execution-source" :value="key" :checked="mode === key" @change="choose(key)" />{{
              label
            }}</label
          >
        </fieldset>
        <p v-if="capabilityVisible && query.isPending.value" role="status" title="pending">
          等待中 · 正在读取并探测后端能力
        </p>
        <p v-else-if="capabilityVisible && query.data.value && !authoringReady" class="operator-warning" role="alert">
          当前 Bridge 未发布可用的流程、角色和实例目录，已停止前端推断。
        </p>
        <p
          v-else-if="capabilityVisible && query.error.value"
          class="operator-warning"
          role="alert"
          :title="query.error.value.message"
        >
          {{ capabilityErrorText(query.error.value.message) }}
        </p>
        <div
          v-else-if="
            mode !== 'default' &&
            currentStatus &&
            currentStatus.status !== 'available' &&
            currentStatus.reason !== 'admission_pending'
          "
          class="operator-capability"
        >
          <strong :title="currentStatus.status">{{ statusText(currentStatus.status) }}</strong>
          <span>{{ currentStatus.reason || "当前 Bridge 未声明此能力" }}</span>
        </div>
        <p v-if="mode !== 'default' && currentStatus?.reason === 'admission_pending'" role="status" title="pending">
          等待中 · 正在确认此来源是否可用。配置可以先编辑。
        </p>
        <template v-if="mode !== 'default' && document">
          <p class="operator-dense-summary" title="结构来自 dense_execution 声明，不按模型名推断">
            {{ denseSummary }}
          </p>
          <details v-if="!concise" open>
            <summary>Dense 运行选项</summary>
            <p class="structured-note">
              TP AllReduce 与 Attention 窗口写入
              <code>execution_input.dense_execution</code>，不会进入 runtime_trace。
            </p>
            <div class="operator-toolbar operator-dense-runtime">
              <label>
                TP AllReduce 算法
                <SelectMenu
                  :model-value="String(document.dense_execution?.tp_allreduce_algorithm || 'ring')"
                  :options="[
                    { value: 'ring', label: 'Ring（环）' },
                    { value: 'tree', label: 'Tree（树）' },
                  ]"
                  @change="patch('/dense_execution/tp_allreduce_algorithm', ($event.target as HTMLSelectElement).value)"
                />
              </label>
              <label>
                Attention 窗口 token
                <input
                  type="number"
                  min="0"
                  :value="
                    document.dense_execution?.attention_window_tokens === undefined
                      ? ''
                      : document.dense_execution.attention_window_tokens
                  "
                  placeholder="省略=完整历史"
                  @change="
                    (($event) => {
                      const raw = ($event.target as HTMLInputElement).value.trim();
                      if (raw === '') {
                        clearDenseField('attention_window_tokens');
                        return;
                      }
                      const value = Number(raw);
                      if (!Number.isInteger(value) || value < 0) return;
                      patch('/dense_execution/attention_window_tokens', value);
                    })($event)
                  "
                />
              </label>
            </div>
            <p class="structured-note">
              设备命令程序与主机提交成本只服务受限本地 Dense 回放（vLLM + recorded replay + TP=1）。 当前 Kernel /
              TileLang / 执行划分来源会在 Bridge
              准入时拒绝它们；草稿仅用于核对契约结构。它们是声明模型成本，不是设备实测时间。
            </p>
            <details>
              <summary>受限高级输入 · device_command_program / logical_host_work</summary>
              <StructuredFields
                v-if="document.dense_execution?.device_command_program || document.dense_execution?.logical_host_work"
                :value="{
                  ...(document.dense_execution.device_command_program
                    ? { device_command_program: document.dense_execution.device_command_program }
                    : {}),
                  ...(document.dense_execution.logical_host_work
                    ? { logical_host_work: document.dense_execution.logical_host_work }
                    : {}),
                }"
                path="/dense_execution"
                :omit-keys="hiddenAuthoringFields"
                @change="patch"
                @invalid="fieldInvalid"
              />
              <div class="operator-toolbar">
                <button
                  type="button"
                  :disabled="!!document.dense_execution?.device_command_program"
                  @click="
                    patch('/dense_execution/device_command_program', {
                      schema_version: 'tilesim.device_command_program.v1',
                      source_id: 'synthetic://device-command-draft',
                      source_mode: 'synthetic_trace',
                      cost_boundary: 'matrix_kernel_only',
                      rules: [
                        {
                          phase: 'prefill',
                          operation: 'attention_output',
                          m: 16,
                          n: 64,
                          k: 64,
                          setup_bytes: [4096],
                          kernel_commands: 1,
                          split_k_parts: 1,
                          implementation: 'draft',
                        },
                      ],
                    })
                  "
                >
                  启用设备命令程序草稿
                </button>
                <button
                  type="button"
                  :disabled="!!document.dense_execution?.logical_host_work"
                  @click="
                    patch('/dense_execution/logical_host_work', {
                      schema_version: 'tilesim.logical_host_work.v1',
                      source_id: 'synthetic://host-submission-draft',
                      scope: 'restricted local dense replay',
                      phases: {
                        prefill: {
                          logical_dispatch_ps: 0,
                          command_submit_ps: 0,
                          prepare_base_ps: 0,
                          prepare_per_member_ps: 0,
                          return_base_ps: 0,
                          return_per_member_ps: 0,
                        },
                      },
                    })
                  "
                >
                  启用主机提交成本草稿
                </button>
                <button
                  v-if="document.dense_execution?.device_command_program"
                  type="button"
                  @click="clearDenseField('device_command_program')"
                >
                  移除设备命令程序
                </button>
                <button
                  v-if="document.dense_execution?.logical_host_work"
                  type="button"
                  @click="clearDenseField('logical_host_work')"
                >
                  移除主机提交成本
                </button>
              </div>
            </details>
          </details>
          <details v-if="!concise">
            <summary>模型、设备与效率</summary>
            <StructuredFields
              :value="document.dense_execution"
              path="/dense_execution"
              :omit-keys="[
                ...hiddenAuthoringFields,
                'tp_allreduce_algorithm',
                'attention_window_tokens',
                'device_command_program',
                'logical_host_work',
              ]"
              @change="patch"
              @invalid="fieldInvalid"
            />
          </details>
          <template v-if="mode === 'kernel_strategy'">
            <div v-if="!concise" class="operator-toolbar">
              <strong>Kernel 策略表</strong>
              <template v-if="!embedded">
                <button type="button" @click="addStrategy()">新增策略</button
                ><button type="button" @click="addStrategy()">复制策略</button
                ><button type="button" :disabled="!selected || strategyRows.length <= 1" @click="removeStrategy">
                  删除策略
                </button>
              </template>
            </div>
            <div v-if="!concise" class="operator-scroll">
              <table class="operator-strategies">
                <thead>
                  <tr>
                    <th>阶段 / 算子</th>
                    <th>实例</th>
                    <th>视图</th>
                    <th>数据类型</th>
                    <th>Tile / 线程</th>
                    <th>流水线 / 访存</th>
                    <th>来源 / 状态</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="[key, s] in strategyRows"
                    :key="key"
                    :data-selected="selected === key"
                    @click="selected = key"
                  >
                    <td>
                      <button
                        type="button"
                        :aria-current="selected === key ? 'true' : undefined"
                        @click="selected = key"
                      >
                        {{ selectorText(key) }}
                      </button>
                    </td>
                    <td>全部</td>
                    <td>{{ optionLabel(s.view) }}</td>
                    <td>{{ s.strategy.dtype }}</td>
                    <td>
                      {{ s.strategy.tile_m }}×{{ s.strategy.tile_n }}×{{ s.strategy.tile_k }} / {{ s.strategy.threads }}
                    </td>
                    <td>{{ s.strategy.pipeline_stages }} / {{ optionLabel(s.strategy.memory_policy) }}</td>
                    <td>
                      {{ optionLabel(s.strategy.source)
                      }}<template v-if="rowStatus(key)"> / {{ rowStatus(key) }}</template>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <details v-if="!concise">
              <summary>硬件资源限制</summary>
              <StructuredFields
                :value="document.kernel_execution.hardware"
                path="/kernel_execution/hardware"
                :omit-keys="hiddenAuthoringFields"
                @change="patch"
                @invalid="fieldInvalid"
              />
            </details>
            <section v-if="selectedStrategy" aria-label="Kernel 策略详情">
              <h3 v-if="!concise" :title="selected">{{ selectorText(selected) }}</h3>
              <div v-if="!concise" class="operator-fields">
                <label
                  >阶段<SelectMenu
                    aria-label="阶段"
                    :model-value="selected.split('/')[0]"
                    :options="[
                      { value: 'prefill', label: optionLabel('prefill') },
                      { value: 'decode', label: optionLabel('decode') },
                    ]"
                    @change="renameSelector(($event.target as HTMLSelectElement).value, selected.split('/')[1])"
                /></label>
                <label
                  >算子<SelectMenu
                    aria-label="算子"
                    :model-value="selected.split('/')[1]"
                    :options="replaceableOperations.map((op) => ({ value: op, label: optionLabel(op) }))"
                    @change="renameSelector(selected.split('/')[0], ($event.target as HTMLSelectElement).value)"
                /></label>
              </div>
              <details
                v-if="selected === memorySelector && memorySupported"
                class="memory-options"
                :open="!!memoryPreset"
              >
                <summary>
                  {{ t("分层访存") }} ·
                  {{ document.kernel_execution.layered_memory_timing_enabled ? t("已启用") : t("沿用原计时") }}
                </summary>
                <template v-if="memoryCompatible">
                  <label
                    >{{ t("缓存状态与访存表") }}
                    <select
                      :value="memoryPreset || ''"
                      @change="setMemoryPreset(($event.target as HTMLSelectElement).value)"
                    >
                      <option value="">{{ t("不使用预制表") }}</option>
                      <option value="cold">{{ t("冷缓存") }}</option>
                      <option value="warm">{{ t("热缓存") }}</option>
                    </select>
                  </label>
                  <label v-if="memoryPreset"
                    ><input
                      type="checkbox"
                      :checked="document.kernel_execution.layered_memory_timing_enabled"
                      @change="
                        patch(
                          '/kernel_execution/layered_memory_timing_enabled',
                          ($event.target as HTMLInputElement).checked,
                        )
                      "
                    />
                    {{ t("本次实验启用分层带宽计时") }}</label
                  >
                  <p>{{ t("8×24×8 合成访存表，未经实测校准。仅已配表的算子受开关影响。") }}</p>
                </template>
                <p v-else>{{ t("访存表仅适用于示例的硬件和策略参数。") }}</p>
              </details>
              <StructuredFields
                :value="selectedStrategy"
                :path="`/kernel_execution/operations/${escapePointer(selected)}`"
                :omit-keys="hiddenAuthoringFields"
                expanded
                @change="patch"
                @invalid="fieldInvalid"
              />
              <div v-if="!concise" class="operator-fields">
                <label
                  >来源引用<input
                    :value="selectedStrategy.strategy.source_reference || ''"
                    @change="
                      patch(
                        `/kernel_execution/operations/${escapePointer(selected)}/strategy/source_reference`,
                        ($event.target as HTMLInputElement).value,
                      )
                    " /></label
                ><label
                  >启动网格<input
                    :value="JSON.stringify(selectedStrategy.strategy.launch_grid || [])"
                    @change="
                      (event) => {
                        try {
                          patch(
                            `/kernel_execution/operations/${escapePointer(selected)}/strategy/launch_grid`,
                            JSON.parse((event.target as HTMLInputElement).value),
                          );
                        } catch {
                          fieldInvalid(
                            `/kernel_execution/operations/${escapePointer(selected)}/strategy/launch_grid`,
                            '启动网格必须是 JSON 数组',
                          );
                        }
                      }
                    "
                /></label>
              </div>
            </section>
          </template>
          <template v-if="mode === 'tilelang_source' && sourceSelection">
            <StructuredFields
              v-if="!concise"
              :value="{ tilelang_model_dtype: document.tilelang_model_dtype }"
              @change="patch"
              @invalid="fieldInvalid"
            />
            <div v-if="!concise" class="operator-toolbar">
              <label
                >源码选择<select v-model="sourceIndex" aria-label="源码选择">
                  <option v-for="(selection, i) in document.tilelang_kernels" :key="i" :value="i">
                    {{ selectionNames[selection.selection_id] || selection.selection_id }}
                  </option>
                </select></label
              ><button
                type="button"
                @click="
                  patch('/tilelang_kernels', [
                    ...document.tilelang_kernels,
                    {
                      ...cloneDocument(sourceSelection),
                      selection_id: '',
                    },
                  ]);
                  sourceIndex = document.tilelang_kernels.length - 1;
                "
              >
                新增源码选择</button
              ><button
                type="button"
                :disabled="document.tilelang_kernels.length <= 1"
                @click="
                  patch(
                    '/tilelang_kernels',
                    document.tilelang_kernels.filter((_: unknown, i: number) => i !== sourceIndex),
                  );
                  sourceIndex = 0;
                "
              >
                删除源码选择
              </button>
            </div>
            <h3 v-if="!concise">
              正在编辑 · {{ selectionNames[sourceSelection.selection_id] || sourceSelection.selection_id }}
            </h3>

            <div class="operator-uploads">
              <label class="operator-file">
                <span>TileLang 源码</span>
                <input
                  type="file"
                  accept=".py,.txt"
                  aria-label="上传 TileLang 源码"
                  @change="file($event, `${sourcePath}/source/source_text`)"
                />
              </label>
              <label class="operator-field wide">
                <span>源码</span>
                <textarea
                  aria-label="TileLang 源码"
                  spellcheck="false"
                  :value="sourceSelection.source.source_text"
                  @input="patch(`${sourcePath}/source/source_text`, ($event.target as HTMLTextAreaElement).value)"
                />
              </label>
              <label class="operator-file">
                <span>参数 JSON</span>
                <input
                  type="file"
                  accept=".json"
                  aria-label="上传参数 JSON"
                  @change="file($event, `${sourcePath}/source/arguments`, true)"
                />
              </label>
            </div>
            <details v-if="!concise">
              <summary>参数</summary>
              <StructuredFields
                :value="sourceSelection.source.arguments"
                :path="`${sourcePath}/source/arguments`"
                :omit-keys="hiddenAuthoringFields"
                @change="patch"
                @invalid="fieldInvalid"
              />
              <label class="operator-field wide"
                ><span>参数 JSON</span
                ><textarea
                  aria-label="参数 JSON"
                  :value="JSON.stringify(sourceSelection.source.arguments, null, 2)"
                  @change="
                    (event) => {
                      try {
                        patch(
                          `${sourcePath}/source/arguments`,
                          parseExecution((event.target as HTMLTextAreaElement).value),
                        );
                      } catch (error) {
                        fieldInvalid(`${sourcePath}/source/arguments`, String(error));
                        validationError = String(error);
                      }
                    }
                  "
                />
              </label>
            </details>
            <h3 v-if="!concise">算子绑定与输出策略</h3>
            <fieldset class="operator-instances" :data-concise="concise ? 'true' : undefined">
              <legend>算子实例 · 按声明层数展开</legend>
              <label
                ><input
                  type="checkbox"
                  :checked="sourceSelection.instances.length === 0"
                  @change="
                    patch(
                      `${sourcePath}/instances`,
                      ($event.target as HTMLInputElement).checked ? [] : instanceCatalog.slice(0, 1),
                    )
                  "
                />全部 {{ instanceCatalog.length }} 个已声明实例</label
              >
              <label v-for="id in instanceCatalog" :key="id"
                ><input
                  type="checkbox"
                  :checked="sourceSelection.instances.includes(id)"
                  @change="toggleInstance(id, ($event.target as HTMLInputElement).checked)"
                /><span :title="id">{{ instanceText(id) }}</span></label
              >
              <p v-if="!instanceCatalog.length">声明模型没有列出实例。</p>
              <p v-if="sourceSelection.instances.some((id: string) => !instanceCatalog.includes(id))" role="alert">
                有实例不在声明模型中。
              </p>
            </fieldset>
            <StructuredFields
              v-if="!concise"
              :value="
                Object.fromEntries(
                  Object.entries(sourceSelection).filter(
                    ([key]) => !['source', 'rank_programs', 'rank_cost_profiles_json', 'instances'].includes(key),
                  ),
                )
              "
              :path="sourcePath"
              :omit-keys="hiddenAuthoringFields"
              :readonly-fields="{}"
              @change="patch"
              @invalid="fieldInvalid"
            />
            <label v-if="!concise" class="operator-field"
              ><span>载荷模式</span
              ><SelectMenu
                :aria-label="`${sourcePath}/source/payload_mode`"
                :model-value="sourceSelection.source.payload_mode"
                :options="[
                  { value: 'structure_only', label: optionLabel('structure_only') },
                  { value: 'materialized', label: optionLabel('materialized') },
                ]"
                @change="patch(`${sourcePath}/source/payload_mode`, ($event.target as HTMLSelectElement).value)"
            /></label>
            <details v-if="!concise">
              <summary>Rank、代价与输出准入</summary>
              <StructuredFields
                :value="document.dense_execution"
                path="/dense_execution"
                :omit-keys="hiddenAuthoringFields"
                @change="patch"
                @invalid="fieldInvalid"
              /><button
                type="button"
                :disabled="(authoring?.rank_catalog.devices || []).length < 2"
                @click="
                  patch(
                    `${sourcePath}/rank_programs`,
                    Object.fromEntries(
                      (authoring?.rank_catalog.devices || [])
                        .slice(0, 2)
                        .map((device) => [device, cloneDocument(sourceSelection.source)]),
                    ),
                  )
                "
              >
                添加显式 Rank 程序</button
              ><StructuredFields
                v-if="sourceSelection.rank_programs"
                :value="sourceSelection.rank_programs"
                :path="`${sourcePath}/rank_programs`"
                :omit-keys="hiddenAuthoringFields"
                @change="patch"
                @invalid="fieldInvalid"
              /><label class="operator-field wide"
                ><span>Rank 代价 JSON</span
                ><textarea
                  :value="sourceSelection.rank_cost_profiles_json || ''"
                  @change="patch(`${sourcePath}/rank_cost_profiles_json`, ($event.target as HTMLTextAreaElement).value)"
                />
              </label>
            </details>
          </template>
          <ExecutionPartitionEditor
            v-if="mode === 'execution_partition'"
            :program="document.execution_partition_program"
            :device-ids="deviceIds"
            @change="patch('/execution_partition_program', $event)"
            @invalid="(path, message) => fieldInvalid('/execution_partition_program' + path, message)"
          />
          <details v-if="!concise">
            <summary>配置 JSON</summary>
            <textarea
              aria-label="执行输入 JSON"
              :value="json"
              @input="jsonChange(($event.target as HTMLTextAreaElement).value)"
            />
          </details>
          <p v-if="jsonError" role="alert">/execution_input · {{ jsonError }}</p>
          <ul v-if="issues.length" class="operator-errors">
            <li v-for="(issue, i) in issues" :key="i">
              <code :title="issue.path">{{ readableIssuePath(issue.path) }}</code> {{ issue.message }}
            </li>
          </ul>
          <div class="operator-toolbar">
            <button v-if="!concise" type="button" @click="saveDraft">保存配置草案 JSON</button>
            <button
              type="button"
              class="is-primary"
              :disabled="
                validating || !!issues.length || !!jsonError || !request || currentStatus?.status !== 'available'
              "
              @click="validate"
            >
              {{ validating ? "等待中 · 命令行校验中" : "运行前校验" }}</button
            ><template v-if="!concise"
              ><span>{{
                validating
                  ? "等待中 · 命令行校验中"
                  : validationError
                    ? "校验未通过"
                    : ready && validation
                      ? "当前可用 · 当前请求已验证"
                      : "可以执行模拟。运行前校验会再检查这条执行来源。"
              }}</span></template
            >
          </div>
          <pre v-if="validationError" role="alert">{{ validationError }}</pre>
          <button v-if="String(validationError).includes('动态请求')" type="button" @click="emit('alignRequests')">
            把请求改为动态请求
          </button>
          <details v-if="validation" open>
            <summary>校验结果</summary>
            <section
              v-for="source in validation.sources || []"
              :key="source.selection_id"
              aria-label="已验证源码程序摘要"
            >
              <h4>{{ source.selection_id }} · {{ source.source_selected }}</h4>
              <dl class="operator-source-checks">
                <template
                  v-for="key in ['M', 'N', 'K', 'block_M', 'block_N', 'block_K', 'stages', 'workers', 'threads']"
                  :key="key"
                >
                  <dt>{{ fieldLabel(key) }}</dt>
                  <dd>
                    {{
                      source.parameters?.[key === "stages" ? "num_stages" : key === "workers" ? "sm_num" : key] ??
                      statusText("missing")
                    }}
                  </dd>
                </template>
                <dt>源码摘要</dt>
                <dd :title="source.source_sha256">
                  <code>{{ source.source_sha256 }}</code>
                </dd>
                <dt>程序摘要</dt>
                <dd :title="source.program_sha256">
                  <code>{{ source.program_sha256 }}</code>
                </dd>
                <dt>选中函数</dt>
                <dd>{{ source.source_selected }}</dd>
                <dt>降级版本</dt>
                <dd>{{ source.lowering?.version ?? source.lowering ?? statusText("missing") }}</dd>
                <dt>输入值</dt>
                <dd>{{ displayValue(source.input_values) }}</dd>
                <dt>代价范围</dt>
                <dd>{{ displayValue(source.cost_scope) }}</dd>
                <dt>可声明范围</dt>
                <dd>{{ displayValue(source.claim_scope) }}</dd>
              </dl>
            </section>
            <details>
              <summary>完整校验记录</summary>
              <pre>{{ JSON.stringify(validation, null, 2) }}</pre>
            </details>
          </details>
        </template>
      </div>
    </div>
  </section>
</template>
<style src="./operator-authoring.css"></style>
