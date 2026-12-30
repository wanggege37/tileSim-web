<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { AlertCircle, SlidersHorizontal } from "@lucide/vue";
import {
  BridgeApiError,
  RunFailureError,
  DesignSpaceInputPanel,
  ExperimentCapabilityPanel,
  ExperimentIdentityPanel,
  WorkloadInputPanel,
  ExperimentInputPanel,
  ExperimentRequestError,
  ExperimentSubmitCard,
  TracePackageInputPanel,
  buildExperimentRequestPreview,
  buildExperimentSurface,
  createExperimentForm,
  reconcileExperimentForm,
  resolveExperimentErrorPointer,
  resetExperimentControls,
  readExperimentInputDraft,
  saveExperimentInputDraft,
  runExperiment,
  shouldLoadDefaultTemplate,
  templateHydrationRequestIsCurrent,
  fetchTracePackageCatalog,
  inspectTracePackage,
  tracePackageBackendIdentity,
  topologyNodeTypesFromCapabilities,
  alignRuntimeForDenseExecution,
} from "../features/run-experiment";
import { useDashboard } from "../store/dashboard";
import { useI18n } from "../i18n";
import { StepReplacementPanel } from "../features/kernel-authoring";
import { fetchSharedConfig } from "../features/run-history";
import { runFailure } from "../lib/run-failure";
import { takeWorkloadOptions } from "../lib/workload-draft";
import { createRandomUUID } from "../lib/random-uuid";

const props = defineProps({
  copyRun: { type: String, default: "" },
  /** Automatic exploration owns the input context while its run is active. */
  explorationLocked: { type: Boolean, default: false },
});

const {
  state,
  applyBundle,
  setView,
  loadHistory,
  notify,
  fetchRunEvidence,
  refreshBridgeIfChanged,
  updateExperimentSubmission,
  clearExperimentSubmission,
} = useDashboard();
const { t } = useI18n();
const personal = Boolean(globalThis.window?.tilesimAccount);
const copyId = props.copyRun;
const copyState = ref(copyId ? "waiting" : "");
const copyError = ref("");
const mode = ref("controls");
const submitting = ref(false);
const runStatus = ref("");
const lastFailure = ref(null);
const runtimeJson = ref("");
const topologyJson = ref("");
const designSpaceJson = ref("");
const executionInput = ref(null);
const executionReady = ref(true);
function executionChanged(input, ready) {
  executionInput.value = input;
  executionReady.value = ready;
  if (input && form.fidelity_policy !== "des") form.fidelity_policy = "des";
}
function applyVerifiedWorkload(custom) {
  fenceTemplateForUserInput();
  runtimeJson.value = JSON.stringify(custom.runtime_trace, null, 2);
  topologyJson.value = JSON.stringify(custom.topology, null, 2);
  if (form.fidelity_policy !== "des") form.fidelity_policy = "des";
}
function alignExecutionRequests() {
  try {
    const runtime = JSON.parse(runtimeJson.value);
    const topology = topologyJson.value.trim() ? JSON.parse(topologyJson.value) : undefined;
    const modelId = runtime.requests?.find((row) => row && typeof row.model_id === "string")?.model_id;
    fenceTemplateForUserInput();
    alignRuntimeForDenseExecution(runtime, topology, modelId);
    runtimeJson.value = JSON.stringify(runtime, null, 2);
  } catch {
    // The structured input surface will expose the existing JSON error.
  }
}
/** The experiment page opens with the complete structured input surface. */
const structuredInput = ref(true);
const pairingPending = ref(false);
let inputDraftRestored = false;
const inputDraftRevision = ref("");
const inputDraftStale = ref(false);
const inputDraftStaleRevision = ref("");
watch(
  () => state.bridge.manifest?.schema_set_revision,
  (revision) => {
    if (!revision) return;
    if (inputDraftRevision.value && inputDraftRevision.value !== revision) {
      inputDraftStale.value = true;
      inputDraftStaleRevision.value = revision;
      invalidateTemplateRequest();
      return;
    }
    if (inputDraftRestored) return;
    inputDraftRestored = true;
    inputDraftRevision.value = revision;
    // Never overwrite input already typed while the manifest was loading.
    if (!copyId && !(runtimeJson.value || topologyJson.value || mode.value !== "controls")) {
      const saved = readExperimentInputDraft(revision);
      if (saved) {
        mode.value = saved.mode;
        runtimeJson.value = saved.runtimeJson;
        topologyJson.value = saved.topologyJson;
      }
    }
  },
  { immediate: true },
);
watch(
  [mode, runtimeJson, topologyJson, () => state.bridge.manifest?.schema_set_revision],
  ([currentMode, currentRuntime, currentTopology, revision]) => {
    if (
      revision &&
      !inputDraftStale.value &&
      inputDraftRevision.value === revision &&
      (currentMode === "controls" || currentMode === "json")
    )
      saveExperimentInputDraft(revision, {
        mode: currentMode,
        runtimeJson: currentRuntime,
        topologyJson: currentTopology,
      });
  },
);
const tracePackageCatalog = ref(null);
const tracePackageCatalogStatus = ref("idle");
const tracePackageError = ref("");
const tracePackageInspectError = ref("");
const selectedTracePackageId = ref("");
const inspectingTracePackage = ref(false);
const fieldPath = ref("");
const submissionContractError = ref("");
const intakeRejection = ref(null);
const pendingSubmission = state.experimentSubmission;
const backendRevision = computed(
  () =>
    [
      state.bridge.identity?.source_revision,
      state.bridge.identity?.build_revision,
      state.bridge.identity?.source_state_digest,
      state.bridge.identity?.build_state_digest,
      state.bridge.identity?.deployment_ref,
    ]
      .filter(Boolean)
      .join("|") || "backend-unavailable",
);
let waitController = null;
const surface = computed(() =>
  buildExperimentSurface(
    state.catalog,
    state.capabilities,
    state.experiment.descriptor,
    state.experiment.status,
    state.experiment.error,
  ),
);
const topologyNodeTypes = computed(() => topologyNodeTypesFromCapabilities(state.capabilities));
// Experiment panels use `defineModel`; an assignable binding avoids Vue's
// const-model compiler warning while retaining one reactive canonical form.
let form = reactive(createExperimentForm(surface.value));
const selectedTracePackage = computed(
  () => tracePackageCatalog.value?.packages.find((item) => item.package_id === selectedTracePackageId.value) || null,
);
const tracePackageQueryContext = computed(() => {
  const manifest = state.bridge.manifest;
  if (!manifest || manifest.legacy_unversioned) return null;
  return {
    backendIdentity: tracePackageBackendIdentity(state.bridge.identity || {}),
    manifest,
  };
});
const workloadDraft = copyId ? undefined : takeWorkloadOptions();
const workloadMode = ref(Boolean(workloadDraft));
const workloadPreview = ref(null);
const workloadAvailable = computed(
  () =>
    state.capabilities?.workload_intake === true && surface.value.scenarios.some((s) => s.value === "s1_des_example"),
);
watch(
  [
    workloadMode,
    backendRevision,
    () => state.bridge.manifest?.schema_set_revision,
    () => state.capabilities.workload_intake,
  ],
  () => {
    workloadPreview.value = null;
    if (!workloadAvailable.value) workloadMode.value = false;
  },
);
const requestPreview = computed(() =>
  workloadMode.value
    ? workloadRequest()
    : buildExperimentRequestPreview({
        form,
        mode: mode.value,
        surface: surface.value,
        runtimeJson: runtimeJson.value,
        topologyJson: topologyJson.value,
        designSpaceJson: mode.value === "trace_package" ? "" : designSpaceJson.value,
        tracePackageId: selectedTracePackageId.value,
        executionInput: executionInput.value,
        // A JSON-capable surface owns the structured channel from the first
        // render, so an empty or partial document is rejected by the request
        // builder instead of silently falling back to scalar overrides. On a
        // controls-only surface, stale structured text is still passed through so
        // the builder can fail closed rather than drop it.
        structuredInput:
          structuredInput.value &&
          (surface.value.inputModes.includes("json") || Boolean(runtimeJson.value.trim() || topologyJson.value.trim())),
      }),
);
function workloadRequest() {
  const preview = workloadPreview.value;
  if (!workloadAvailable.value || !preview) return { request: null, text: "", error: null };
  const request = {
    scenario_id: "s1_des_example",
    run_name: form.run_name.trim(),
    fidelity_policy: "des",
    gpu_participation_mode: "gpu_free",
    workload_intake: { preview_id: preview.preview_id, input_sha256: preview.input_sha256 },
  };
  return { request, text: JSON.stringify(request, null, 2), error: null };
}
const displayFieldPath = computed(() => {
  const path = fieldPath.value || requestPreview.value.error?.fieldPath || "";
  return path ? resolveExperimentErrorPointer(surface.value, path)?.controlPointer || "" : "";
});
// Keep the exact nested Pointer for the editors. The coarse control pointer
// above is only for panels without per-request controls.
const inputFieldPath = computed(() => {
  const path = fieldPath.value || requestPreview.value.error?.fieldPath || "";
  return path && resolveExperimentErrorPointer(surface.value, path) ? path : "";
});
const inputErrorMessage = computed(() =>
  fieldPath.value ? runStatus.value : requestPreview.value.error?.message || "",
);
// The first actionable blocker drives both the status text and the submit gate.
// Request validation returns one error at a time, so there is no total to display.
const submitBlocker = computed(() => {
  if (copyId && copyState.value !== "ready") return copyError.value || t("正在读取实验配置…");
  if (props.explorationLocked) return t("请先停止自动探索");
  if (!state.bridge.available) return t("本地执行服务未连接");
  if (submissionContractError.value || surface.value.contractError) return t("契约错误，提交已关闭");
  if (!surface.value.canSubmit) return t("请检查后端实验能力");
  if (inputDraftStale.value && !workloadMode.value) return t("请按当前版本重新载入输入");
  if (workloadMode.value) return requestPreview.value.request ? "" : t("请先检查工作负载输入");
  if (pairingPending.value) return t("请确认设备与请求的配对方式");
  if (mode.value === "trace_package" && selectedTracePackage.value?.submission_available !== true)
    return t("请选择可提交的 Trace package");
  if (!executionReady.value) return t("请检查执行配置");
  if (!requestPreview.value.request) return t("请修正请求中的输入错误");
  return "";
});
const canRun = computed(() => !submitBlocker.value && !submitting.value);

async function loadTracePackages(refresh = false) {
  const context = tracePackageQueryContext.value;
  if (!context) {
    tracePackageCatalog.value = null;
    tracePackageCatalogStatus.value = "error";
    tracePackageError.value = "trace_package_manifest_contract_unavailable";
    return;
  }
  tracePackageCatalogStatus.value = "loading";
  tracePackageError.value = "";
  try {
    const catalog = await fetchTracePackageCatalog(context, { refresh });
    tracePackageCatalog.value = catalog;
    tracePackageCatalogStatus.value = "success";
    if (!catalog.packages.some((item) => item.package_id === selectedTracePackageId.value)) {
      selectedTracePackageId.value =
        catalog.packages.find((item) => item.submission_available)?.package_id || catalog.packages[0]?.package_id || "";
    }
  } catch (error) {
    tracePackageCatalogStatus.value = "error";
    tracePackageError.value = error instanceof Error ? error.message : String(error);
  }
}

async function inspectSelectedTracePackage() {
  const item = selectedTracePackage.value;
  const context = tracePackageQueryContext.value;
  if (!item || !context) return;
  inspectingTracePackage.value = true;
  tracePackageInspectError.value = "";
  try {
    const result = await inspectTracePackage(item.package_id, item.manifest_sha256, context);
    tracePackageCatalog.value = {
      ...tracePackageCatalog.value,
      packages: tracePackageCatalog.value.packages.map((candidate) =>
        candidate.package_id === result.package.package_id ? result.package : candidate,
      ),
    };
  } catch (error) {
    tracePackageInspectError.value = error instanceof Error ? error.message : String(error);
  } finally {
    inspectingTracePackage.value = false;
  }
}

async function selectTracePackage(packageId) {
  selectedTracePackageId.value = packageId;
  await inspectSelectedTracePackage();
}

watch(
  surface,
  (nextSurface, previousSurface) => {
    if (inputDraftStale.value || nextSurface.contractError) return;
    if (
      previousSurface &&
      (runtimeJson.value || topologyJson.value) &&
      (!nextSurface.scenarios.some((scenario) => scenario.value === form.scenario_id) ||
        !nextSurface.inputModes.includes(mode.value))
    ) {
      inputDraftStale.value = true;
      inputDraftStaleRevision.value = state.bridge.manifest?.schema_set_revision || "";
      invalidateTemplateRequest();
      return;
    }
    reconcileExperimentForm(form, nextSurface);
    if (!nextSurface.inputModes.includes(mode.value)) mode.value = nextSurface.inputModes[0] || "controls";
  },
  { immediate: true },
);

watch(
  [mode, () => state.bridge.manifest?.schema_set_revision],
  ([nextMode]) => {
    if (nextMode === "trace_package") void loadTracePackages();
  },
  { immediate: true },
);

let templateLoadKey = "";
let templateLoadPromise = null;
let templateRequestToken = 0;
let activeTemplateController = null;
let inputMutationToken = 0;
let experimentMounted = true;
let applyingTemplate = false;

watch(
  [runtimeJson, topologyJson],
  () => {
    if (applyingTemplate) return;
    inputMutationToken += 1;
    if (activeTemplateController) {
      templateRequestToken += 1;
      activeTemplateController.abort();
      activeTemplateController = null;
      templateLoadPromise = null;
    }
  },
  { flush: "sync" },
);

// Scalar controls are user input too.  The automatic template request can be
// in flight before the first control is touched; without fencing this object,
// its response could hydrate the JSON documents afterwards and project the
// template's value back over the user's edit. Reconciling the form back onto
// the descriptor defaults is not an edit, and must not cancel that load.
watch(
  () => form.parameterValues,
  () => {
    if (applyingTemplate || scalarsMatchDefaults()) return;
    inputMutationToken += 1;
    if (activeTemplateController) {
      templateRequestToken += 1;
      activeTemplateController.abort();
      activeTemplateController = null;
      templateLoadPromise = null;
    }
  },
  { deep: true, flush: "sync" },
);

function currentTemplateContext() {
  const manifest = state.bridge.manifest;
  return {
    scenarioId: form.scenario_id,
    schemaRevision: manifest?.schema_set_revision || "",
    mode: mode.value,
    inputToken: inputMutationToken,
  };
}

function clearTemplateRequest(controller, token) {
  if (activeTemplateController !== controller || templateRequestToken !== token) return;
  activeTemplateController = null;
  templateLoadPromise = null;
}

function invalidateTemplateRequest() {
  templateRequestToken += 1;
  activeTemplateController?.abort();
  activeTemplateController = null;
  templateLoadPromise = null;
}

function fenceTemplateForUserInput() {
  if (applyingTemplate) return;
  inputMutationToken += 1;
  invalidateTemplateRequest();
}

async function requestExperimentTemplate(explicit) {
  const context = currentTemplateContext();
  const key = `${context.scenarioId}:${context.schemaRevision}`;
  if (!explicit && templateLoadKey === key) return { stale: false, loaded: false };
  if (templateLoadPromise && !explicit) return templateLoadPromise;
  if (explicit && activeTemplateController) {
    invalidateTemplateRequest();
  }
  const token = ++templateRequestToken;
  const controller = new AbortController();
  activeTemplateController = controller;
  const promise = (async () => {
    let loaded = false;
    try {
      const template = await runExperiment.getTemplate(context.scenarioId);
      if (
        !templateHydrationRequestIsCurrent(
          { token, controller, ...context },
          {
            mounted: experimentMounted,
            token: templateRequestToken,
            controller: activeTemplateController,
            scenarioId: form.scenario_id,
            schemaRevision: state.bridge.manifest?.schema_set_revision || "",
            mode: mode.value,
            inputToken: inputMutationToken,
          },
        )
      )
        return { stale: true, loaded: false };
      if (!template || template.runtime_trace === undefined || template.topology === undefined) {
        throw new Error(t("模板没有返回完整 runtime_trace 和 topology。"));
      }
      applyingTemplate = true;
      try {
        runtimeJson.value = JSON.stringify(template.runtime_trace, null, 2);
        topologyJson.value = JSON.stringify(template.topology, null, 2);
        if (template.execution_input) {
          executionInput.value = template.execution_input;
          executionReady.value = true;
        } else {
          // Standard scenarios do not carry an operator execution source.
          // Clear a source selected in a previous scenario before building the
          // next request, otherwise a stale TileLang selection can reach the CLI.
          executionInput.value = null;
          executionReady.value = true;
        }
      } finally {
        applyingTemplate = false;
      }
      loaded = true;
      templateLoadKey = key;
      inputDraftStale.value = false;
      inputDraftStaleRevision.value = "";
      inputDraftRevision.value = context.schemaRevision;
      return { stale: false, loaded: true };
    } catch (error) {
      if (controller.signal.aborted || !experimentMounted) return { stale: true, loaded: false };
      if (!explicit) return { stale: false, loaded: false };
      throw error;
    } finally {
      if (!loaded && templateLoadKey === key) templateLoadKey = "";
      clearTemplateRequest(controller, token);
    }
  })();
  templateLoadPromise = promise;
  return promise;
}

function scalarsMatchDefaults() {
  const fields = surface.value.controlGroups.flatMap((group) => group.fields);
  return fields.every((field) => {
    const initial = field.explicitDefaultAvailable ? field.defaultValue : undefined;
    return form.parameterValues[field.fieldId] === initial;
  });
}

/**
 * A new experiment with no runtime or topology document loads the current
 * scenario template into the JSON documents. A restored or typed document
 * wins. Descriptor defaults and an empty document are not a draft. This does
 * not create a run.
 */
async function ensureDefaultTemplate() {
  if (copyId && copyState.value !== "ready") return;
  if (inputDraftStale.value) return;
  if (
    !shouldLoadDefaultTemplate({
      draftRestored: inputDraftRestored,
      connected: state.bridge.connected,
      available: state.bridge.available,
      checking: state.bridge.checking,
      hasManifest: Boolean(state.bridge.manifest),
      contractError: surface.value.contractStatus === "contract_error",
      jsonModeAvailable: surface.value.inputModes.includes("json"),
      mode: mode.value,
      runtimeJson: runtimeJson.value,
      topologyJson: topologyJson.value,
    })
  ) {
    return;
  }
  return requestExperimentTemplate(false);
}

watch(backendRevision, () => {
  invalidateTemplateRequest();
  templateLoadKey = "";
});
watch(mode, () => invalidateTemplateRequest());
watch(
  () => form.scenario_id,
  (next, previous) => {
    if (next === previous || inputDraftStale.value || copyState.value === "loading") return;
    executionInput.value = null;
    executionReady.value = true;
    templateLoadKey = "";
    invalidateTemplateRequest();
    void requestExperimentTemplate(true).catch((error) => {
      notify(t("加载模板失败：{message}", { message: error.message }), "danger");
    });
  },
);
watch(
  () => [
    state.bridge.connected,
    state.bridge.available,
    state.bridge.checking,
    state.bridge.manifest?.schema_set_revision,
    surface.value.contractStatus,
    mode.value,
  ],
  () => {
    void ensureDefaultTemplate();
  },
  { immediate: true },
);

// A copy opens in a separate tab. Never substitute a default template if the source is unavailable.
watch(
  [surface, backendRevision, () => state.bridge.manifest?.schema_set_revision, () => state.bridge.checking],
  async ([current, backend, revision, checking]) => {
    if (copyState.value !== "waiting" || checking || !revision || !current.canSubmit) return;
    copyState.value = "loading";
    invalidateTemplateRequest();
    try {
      if (!/^run-[a-zA-Z0-9_-]{1,128}$/.test(copyId)) throw new Error(t("无法读取实验配置"));
      const config = await fetchSharedConfig(copyId, revision, backend);
      if (!experimentMounted) return;
      if (
        revision !== state.bridge.manifest?.schema_set_revision ||
        backend !== backendRevision.value ||
        !surface.value.scenarios.some((row) => row.value === config.scenario_id) ||
        !surface.value.inputModes.includes("json") ||
        !surface.value.fidelityPolicies.includes(config.fidelity_policy) ||
        !surface.value.gpuParticipationModes.includes(config.gpu_participation_mode)
      ) {
        throw new Error(t("当前后端不支持这份配置。"));
      }
      form.scenario_id = config.scenario_id;
      form.fidelity_policy = config.fidelity_policy;
      form.gpu_participation_mode = config.gpu_participation_mode;
      form.run_name = t("实验副本 {id}", { id: copyId.slice(-8) });
      runtimeJson.value = JSON.stringify(config.custom_inputs.runtime_trace, null, 2);
      topologyJson.value = JSON.stringify(config.custom_inputs.topology, null, 2);
      await nextTick();
      copyState.value = "ready";
    } catch (error) {
      copyError.value = error.message || t("无法读取实验配置");
      copyState.value = "error";
    }
  },
  { immediate: true },
);
function resetControls() {
  resetExperimentControls(form, surface.value);
}

async function loadTemplate() {
  try {
    if (inputDraftStale.value) {
      reconcileExperimentForm(form, surface.value);
      if (!surface.value.inputModes.includes(mode.value)) {
        mode.value = surface.value.inputModes[0] || "controls";
        await nextTick();
      }
    }
    const result = await requestExperimentTemplate(true);
    if (result.stale || !result.loaded) return;
    notify(t("已加载当前场景模板。"), "positive");
  } catch (error) {
    notify(t("加载模板失败：{message}", { message: error.message }), "danger");
  }
}

function clearPendingSubmission() {
  clearExperimentSubmission();
}

function canSubmitCurrentPayload(payloadText) {
  return !submitBlocker.value && JSON.stringify(requestPreview.value.request) === payloadText;
}

async function submit() {
  waitController?.abort();
  const controller = new AbortController();
  waitController = controller;
  submitting.value = true;
  lastFailure.value = null;
  fieldPath.value = "";
  submissionContractError.value = "";
  intakeRejection.value = null;
  runStatus.value = t("正在校验输入");
  let terminalStatus = "";
  let createdRunId = "";
  try {
    const preview = requestPreview.value;
    if (!preview.request) throw preview.error || new ExperimentRequestError(t("请求不可提交。"), "");
    const payload = preview.request;
    const compactReport = !!payload.workload_intake && workloadPreview.value?.report_mode === "request_metrics_only";
    const payloadText = JSON.stringify(payload);
    let created;
    if (pendingSubmission.payloadText === payloadText && pendingSubmission.runId) {
      created = { run_id: pendingSubmission.runId, run_name: form.run_name.trim() };
      runStatus.value = `${t("正在恢复任务")} · ${created.run_id}`;
    } else {
      if (state.bridge.connected && state.bridge.manifest) {
        const version = await refreshBridgeIfChanged();
        if (controller.signal.aborted || !experimentMounted) return;
        if (version === "unavailable") {
          runStatus.value = t("暂时无法核对后端版本，未提交实验，请稍后重试");
          return;
        }
        if (version === "changed" || !canSubmitCurrentPayload(payloadText)) {
          runStatus.value = t("后端或输入已变化，请确认后重新提交");
          return;
        }
      }
      if (pendingSubmission.payloadText !== payloadText || !pendingSubmission.idempotencyKey) {
        updateExperimentSubmission({
          payloadText,
          idempotencyKey: `run-${createRandomUUID()}`,
          runId: "",
        });
      }
      runStatus.value = t("正在提交受控模拟任务");
      try {
        created = await runExperiment.create(payload, pendingSubmission.idempotencyKey);
      } catch (error) {
        if (error instanceof BridgeApiError && error.status >= 400 && error.status < 500 && !error.retryable) {
          clearPendingSubmission();
          if (error.code === "workload_preview_expired") workloadPreview.value = null;
        }
        throw error;
      }
      updateExperimentSubmission({ idempotencyKey: "", runId: created.run_id });
      runStatus.value = `${created.idempotent_replay ? t("已恢复") : t("任务已创建")} · ${created.run_id}`;
    }
    createdRunId = created.run_id;
    await runExperiment.wait(created.run_id, {
      signal: controller.signal,
      onStatus(run, transport) {
        terminalStatus = ["completed", "failed", "cancelled", "incomplete"].includes(run.status) ? run.status : "";
        if (!terminalStatus) {
          const label = run.status === "preparing" ? t("准备输入") : t("运行中");
          // The Agent event endpoint is a bounded replay of durable events. It
          // closes after the available cursor is drained; the query layer then
          // continues with durable polling. Calling this "live status" would
          // overstate the transport semantics (and imply an open monitor).
          runStatus.value = `${label} · ${transport === "sse" ? t("事件回放") : t("轮询恢复")}`;
        }
      },
    });
    const { payload: reports, inputs, artifactManifest } = await fetchRunEvidence(created.run_id);
    applyBundle(reports.reports, {
      runId: created.run_id,
      runName: created.run_name || form.run_name || created.run_id,
      inputs,
      artifactManifest,
    });
    clearPendingSubmission();
    await loadHistory({ quiet: true, refresh: true });
    notify(t(compactReport ? "模拟已完成，精简报告已载入。" : "模拟已完成，完整报告已载入。"), "positive");
    setView("overview");
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (
      error instanceof BridgeApiError &&
      error.status === 422 &&
      error.code === "trace_package_inspect_nonzero_exit"
    ) {
      intakeRejection.value = {
        code: error.code,
        fieldPath: error.fieldPath || "/trace_package_id",
        message: error.message,
      };
    }
    if (error instanceof RunFailureError || ["failed", "cancelled", "incomplete"].includes(terminalStatus)) {
      clearPendingSubmission();
      void loadHistory({ quiet: true, refresh: true });
    }
    if (error instanceof RunFailureError) {
      lastFailure.value = error.run;
      // CLI pointers can refer to a lowered trace, outside the editable request.
      const pointer = error.run.cli_field_path;
      if (pointer) fieldPath.value = resolveExperimentErrorPointer(surface.value, pointer)?.fieldPath || "";
      runStatus.value = t("运行失败：{message}{fieldPath}", { message: error.message, fieldPath: "" });
      notify(runStatus.value, "danger");
      return;
    }
    const errorFieldPath =
      error instanceof BridgeApiError || error instanceof ExperimentRequestError ? error.fieldPath || "" : "";
    const errorTarget = errorFieldPath ? resolveExperimentErrorPointer(surface.value, errorFieldPath) : null;
    if (errorFieldPath && !errorTarget) {
      submissionContractError.value = `unknown_or_ambiguous_error_pointer: ${errorFieldPath}`;
      fieldPath.value = "";
    } else {
      fieldPath.value = errorTarget?.fieldPath || "";
    }
    const fieldPathLabel = errorFieldPath ? `（${errorFieldPath}）` : "";
    if (createdRunId && !["failed", "cancelled", "incomplete"].includes(terminalStatus)) {
      const label = terminalStatus === "completed" ? t("运行已完成，报告加载失败") : t("暂时无法获取运行状态");
      lastFailure.value = {
        label,
        run_id: createdRunId,
        error: error.message,
        failure_code: error.code,
        requestId: error.requestId,
      };
      runStatus.value = `${label} · ${error.message}`;
      void loadHistory({ quiet: true, refresh: true });
      notify(runStatus.value, "danger");
      return;
    }
    if (!intakeRejection.value && (error instanceof BridgeApiError || error instanceof ExperimentRequestError)) {
      lastFailure.value = {
        failure_code: error.code,
        error: error.message,
        cli_field_path: errorFieldPath,
        requestId: error.requestId,
      };
    }
    const message = lastFailure.value ? runFailure(lastFailure.value).reason : error.message;
    runStatus.value = intakeRejection.value
      ? t("输入在 intake 阶段被拒绝，尚未创建 run")
      : t("运行失败：{message}{fieldPath}", { message, fieldPath: fieldPathLabel });
    notify(runStatus.value, "danger");
  } finally {
    if (waitController === controller) {
      submitting.value = false;
      waitController = null;
    }
  }
}

onBeforeUnmount(() => {
  experimentMounted = false;
  waitController?.abort();
  templateRequestToken += 1;
  activeTemplateController?.abort();
  activeTemplateController = null;
  templateLoadPromise = null;
});

async function loadJsonFile(event, target) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const value = JSON.parse(await file.text());
    if (target === "runtime") runtimeJson.value = JSON.stringify(value, null, 2);
    else if (target === "topology") topologyJson.value = JSON.stringify(value, null, 2);
    else designSpaceJson.value = JSON.stringify(value, null, 2);
    if (target === "runtime" || target === "topology") {
      inputDraftRevision.value = state.bridge.manifest?.schema_set_revision || inputDraftRevision.value;
      inputDraftStale.value = false;
      inputDraftStaleRevision.value = "";
    }
  } catch (error) {
    notify(t("导入失败：{message}", { message: error.message }), "danger");
  } finally {
    event.target.value = "";
  }
}

async function loadBundle(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const value = JSON.parse(await file.text());
    if (!value.runtime_trace || !value.topology) throw new Error(t("输入包必须包含 runtime_trace 和 topology。"));
    runtimeJson.value = JSON.stringify(value.runtime_trace, null, 2);
    topologyJson.value = JSON.stringify(value.topology, null, 2);
    if (value.design_space_candidates) designSpaceJson.value = JSON.stringify(value.design_space_candidates, null, 2);
    inputDraftRevision.value = state.bridge.manifest?.schema_set_revision || inputDraftRevision.value;
    inputDraftStale.value = false;
    inputDraftStaleRevision.value = "";
  } catch (error) {
    notify(t("导入输入包失败：{message}", { message: error.message }), "danger");
  } finally {
    event.target.value = "";
  }
}
</script>

<template>
  <div class="experiment-layout">
    <section class="experiment-main">
      <div v-if="!state.bridge.available" class="service-warning">
        <AlertCircle :size="19" />
        <div>
          <strong>{{ t("本地执行服务未连接") }}</strong>
          <p>{{ t(state.bridge.title) }}。{{ t("仍可编辑输入，版本同步后即可提交。") }}</p>
        </div>
      </div>
      <div v-if="state.bridge.available && (surface.contractError || submissionContractError)" class="service-warning">
        <AlertCircle :size="19" />
        <div>
          <strong>{{ t("契约错误，提交已关闭") }}</strong>
          <p>
            <code>{{ surface.contractError || submissionContractError }}</code>
          </p>
        </div>
      </div>
      <div v-if="intakeRejection" class="service-warning" role="alert">
        <AlertCircle :size="19" />
        <div>
          <strong>{{ t("输入在 intake 阶段被拒绝，尚未创建 run") }}</strong>
          <p>
            <code>{{ intakeRejection.code }}</code>
            · {{ t("字段路径") }} <code>{{ intakeRejection.fieldPath }}</code>
          </p>
          <p>{{ intakeRejection.message }}</p>
          <p>{{ t("请修正 Trace package 后重试；本次没有运行状态或归因工件可读取。") }}</p>
        </div>
      </div>

      <p v-if="props.explorationLocked" class="service-warning" role="status">
        自动探索正在运行，实验配置已锁定；点击助手面板中的“停止”后恢复编辑。
      </p>
      <p v-if="copyId && copyState !== 'ready'" class="service-warning" role="status">
        {{
          copyError ||
          (state.bridge.checking || copyState === "loading" ? t("正在读取实验配置…") : t("请检查后端实验能力"))
        }}
        <a href="/history?scope=all">{{ t("全部记录") }}</a>
      </p>
      <p v-if="copyState === 'ready'" class="copy-source">
        {{ t("已载入运行 {id} 的配置，可编辑后提交。", { id: copyId }) }}
      </p>
      <fieldset
        v-if="!copyId || copyState === 'ready'"
        :disabled="props.explorationLocked"
        class="experiment-page-lock"
      >
        <section class="experiment-setup" :aria-label="t('实验配置')">
          <h2 class="experiment-setup-title"><SlidersHorizontal :size="18" />{{ t("实验设置") }}</h2>
          <ExperimentIdentityPanel
            v-model:workload-mode="workloadMode"
            :workloads="workloadAvailable"
            :form="form"
            :surface="surface"
            :field-path="displayFieldPath"
            data-help-anchor="experiment-identity"
          />
          <small v-if="personal" class="history-sharing-note">{{
            t("本站成员可查看实验名称并复制合成参数，请勿填写敏感信息。")
          }}</small>
          <WorkloadInputPanel
            v-if="workloadMode && workloadAvailable"
            v-model="workloadPreview"
            :draft="workloadDraft"
            :backend="backendRevision"
            :revision="state.bridge.manifest?.schema_set_revision || ''"
            :locked="submitting"
          />
          <ExperimentInputPanel
            v-show="!workloadMode"
            v-model:mode="mode"
            v-model:runtime-json="runtimeJson"
            v-model:topology-json="topologyJson"
            v-model:structured-input="structuredInput"
            v-model:pairing-pending="pairingPending"
            data-help-anchor="experiment-inputs"
            :preview-request="requestPreview.request"
            :preview-revision="state.bridge.manifest?.schema_set_revision"
            :preview-enabled="state.capabilities?.experiment_preview === true"
            :routed-contention="state.capabilities?.routed_contention === true"
            :form="form"
            :surface="surface"
            :control-groups="surface.controlGroups"
            :model-ids="state.catalog?.model_ids || []"
            :field-path="inputFieldPath"
            :error-message="inputErrorMessage"
            :draft-stale="inputDraftStale"
            :draft-stale-revision="inputDraftStaleRevision"
            :read-only="props.explorationLocked"
            :topology-node-types="topologyNodeTypes"
            @reset-controls="resetControls"
            @load-template="loadTemplate"
            @load-bundle="loadBundle"
            @load-json-file="loadJsonFile"
            @input-mutation="fenceTemplateForUserInput"
          />
        </section>
        <TracePackageInputPanel
          v-if="!workloadMode && mode === 'trace_package'"
          :catalog="tracePackageCatalog"
          :status="tracePackageCatalogStatus"
          :error="tracePackageError"
          :inspect-error="tracePackageInspectError"
          :selected-package-id="selectedTracePackageId"
          :inspecting="inspectingTracePackage"
          :field-path="displayFieldPath"
          @select="selectTracePackage"
          @inspect="inspectSelectedTracePackage"
          @refresh="loadTracePackages(true)"
        />
        <div v-show="!workloadMode" class="experiment-options">
          <template v-if="mode !== 'trace_package'">
            <StepReplacementPanel
              :backend-identity="backendRevision"
              :revision="state.bridge.manifest?.schema_set_revision || ''"
              :request="requestPreview.request"
              :runtime-json="runtimeJson"
              :topology-json="topologyJson"
              :scenario-id="form.scenario_id"
              :fidelity="form.fidelity_policy"
              @change="executionChanged"
              @apply-example="applyVerifiedWorkload"
              @align-requests="alignExecutionRequests"
            />
            <DesignSpaceInputPanel
              v-model="designSpaceJson"
              :field-path="displayFieldPath"
              @load-json-file="loadJsonFile"
            />
          </template>
          <ExperimentCapabilityPanel
            data-help-anchor="experiment-capabilities"
            :capabilities="state.capabilities"
            :bridge="state.bridge"
            :surface="surface"
            :manifest="state.bridge.manifest"
            :orchestration-capability="state.bridge.orchestrationCapability"
          />
        </div>
        <ExperimentSubmitCard
          data-help-anchor="experiment-submit"
          :can-run="canRun"
          :submitting="submitting"
          :blocker="submitBlocker"
          :run-status="runStatus"
          :failure="lastFailure"
          @submit="submit"
        >
          <details class="experiment-request-preview">
            <summary>{{ t("查看等价 JSON request") }}</summary>
            <pre v-if="requestPreview.text" tabindex="0" role="region" :aria-label="t('等价 JSON request')">{{
              requestPreview.text
            }}</pre>
            <p v-else class="request-preview-error">
              <code>{{ requestPreview.error?.fieldPath || "contract_gap" }}</code>
              {{ requestPreview.error?.message || t("请求不可提交。") }}
            </p>
          </details>
        </ExperimentSubmitCard>
      </fieldset>
    </section>
  </div>
</template>

<style scoped>
.history-sharing-note {
  color: var(--muted);
  font-size: var(--text-xs);
}
.copy-source {
  padding: 10px 14px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  overflow-wrap: anywhere;
  border-radius: 8px;
}
.experiment-page-lock {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
</style>
