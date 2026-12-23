import { parseJsonLossless } from "../contracts/lossless-json";
import type {
  ApiManifestResponse,
  CapabilitiesResponse,
  CatalogResponse,
  HealthResponse,
} from "../contracts/bridge-api";
import { bundleReports } from "../lib/reports";
import type { ApplyBundleOptions } from "../entities/dashboard/types";
import { t } from "../i18n";
import { isWorkspaceView, navItems } from "../entities/navigation/model";
import {
  buildBridgeStatusPresentation,
  fetchBridgeBootstrap,
  readBridgeVersion,
  bridgeVersionKey,
} from "../features/bridge-status";
import { BridgeApiError } from "../lib/api";
import { persistDashboardSelection as persist, restoreDashboardSelection } from "./dashboard-persistence";
import { createDashboardRunCoordinator } from "./dashboard-runs";
import {
  acquireNavigationBusy,
  currentTitle,
  dashboardView,
  errorMessage,
  evidence,
  filteredRuns,
  releaseBusy,
  runSummary,
  session,
  state,
  workspace,
} from "./dashboard-state";

export { navItems };

let routeSynchronizationRevision = 0;
let navigateDashboard: ((view: string, runId: string | null, replace?: boolean) => void) | null = null;
// Keep one in-flight bootstrap promise so concurrent shell consumers share the
// same manifest and schema context instead of taking the legacy API path.
let bridgeCheckPromise: Promise<boolean> | null = null;
type ProbeResult = "unchanged" | "changed" | "unavailable";
let nextProbe = 0;
let probeFailures = 0;
let refreshBlocked = false;
let bridgeIdentityProbePromise: Promise<ProbeResult> | null = null;

export function configureDashboardNavigation(
  navigate: (view: string, runId: string | null, replace?: boolean) => void,
) {
  navigateDashboard = navigate;
}

function setView(view: string) {
  if (!isWorkspaceView(view)) return;
  state.mobileNavOpen = false;
  navigateDashboard?.(view, state.runId);
}

function applyBundle(value: unknown, options: ApplyBundleOptions = {}) {
  workspace.applyBundle(value, options);
  persist();
}

const runs = createDashboardRunCoordinator({ applyBundle, setView });

function applyConnection(value: {
  manifest: ApiManifestResponse;
  health: HealthResponse;
  catalog: CatalogResponse;
  capabilities: CapabilitiesResponse;
}) {
  state.bridge.identity = value.health;
  state.bridge.manifest = value.manifest;
  state.bridge.connected = true;
  const legacyApi = value.manifest.legacy_unversioned === true;
  Object.assign(state.bridge, buildBridgeStatusPresentation(value.health, legacyApi));
  replaceSnapshot(state.catalog, { ...value.catalog, model_ids: value.catalog.model_ids ?? [] });
  replaceSnapshot(state.capabilities, value.capabilities);
}

function replaceSnapshot(target: Record<string, unknown>, snapshot: object) {
  for (const key of Object.keys(target)) if (!Object.hasOwn(snapshot, key)) delete target[key];
  Object.assign(target, snapshot);
}

function applyBootstrap(bundle: Awaited<ReturnType<typeof fetchBridgeBootstrap>>) {
  refreshBlocked = false;
  probeFailures = nextProbe = 0;
  applyConnection(bundle);
  state.bridge.orchestrationCapability = bundle.orchestrationCapability;
  state.bridge.orchestrationCapabilityError = bundle.orchestrationCapabilityError;
  state.experiment.descriptor = bundle.experimentDescriptor;
  state.experiment.status = bundle.experimentDescriptorStatus;
  state.experiment.error = bundle.experimentDescriptorError;
  state.evidenceAgent.descriptor = bundle.evidenceAgentDescriptor;
  state.evidenceAgent.status = bundle.evidenceAgentDescriptorStatus;
  state.evidenceAgent.error = bundle.evidenceAgentDescriptorError;
}

function checkBridge({ refresh = true } = {}): Promise<boolean> {
  if (bridgeCheckPromise) return bridgeCheckPromise;

  const operation = (async () => {
    state.bridge.checking = true;
    let connectionPublished = false;
    try {
      const bundle = await fetchBridgeBootstrap({
        refresh,
        onConnection(connection) {
          applyConnection(connection);
          connectionPublished = true;
          state.bridge.checking = false;
        },
      });
      applyBootstrap(bundle);
    } catch {
      if (connectionPublished) return state.bridge.connected;
      // Keep the public state intentionally terse; callers only need the
      // disconnected boundary. The original error is not exposed because it
      // may contain transport details or credentials.
      Object.assign(state.bridge, {
        connected: false,
        available: false,
        synchronized: false,
        identity: null,
        manifest: null,
        orchestrationCapability: null,
        orchestrationCapabilityError: "bridge_bootstrap_failed",
        title: "未连接本地服务",
        detail: "未连接本地执行服务",
      });
      state.experiment.descriptor = null;
      state.experiment.status = "contract_error";
      state.experiment.error = "bridge_bootstrap_failed";
      state.evidenceAgent.descriptor = null;
      state.evidenceAgent.status = "contract_error";
      state.evidenceAgent.error = "bridge_bootstrap_failed";
    } finally {
      state.bridge.checking = false;
    }
    return state.bridge.connected;
  })();

  bridgeCheckPromise = operation;
  void operation.then(
    () => {
      if (bridgeCheckPromise === operation) bridgeCheckPromise = null;
    },
    () => {
      if (bridgeCheckPromise === operation) bridgeCheckPromise = null;
    },
  );
  return operation;
}

/**
 * Resolve the shared Bridge bootstrap before a run-bound page reads status or
 * evidence. A connected flag without a manifest is not sufficient: that is
 * the transient state in which the evidence adapter would otherwise fall
 * back to its unversioned/legacy endpoint. The returned boolean is about a
 * completed bootstrap, not capability availability.
 */
async function ensureBridgeReady(): Promise<boolean> {
  if (state.bridge.checking || bridgeCheckPromise) return checkBridge({ refresh: false });
  if (state.bridge.connected && state.bridge.manifest) return true;
  return checkBridge({ refresh: false });
}

function refreshBridgeIfChanged({ background = false } = {}): Promise<ProbeResult> {
  if (bridgeIdentityProbePromise) return bridgeIdentityProbePromise;
  if (!state.bridge.connected || state.bridge.checking || bridgeCheckPromise || !state.bridge.manifest)
    return Promise.resolve("unavailable");
  if (background && Date.now() < nextProbe) return Promise.resolve("unavailable");

  const { identity, manifest } = state.bridge;
  const stale = () =>
    !state.bridge.connected ||
    !!bridgeCheckPromise ||
    state.bridge.identity !== identity ||
    state.bridge.manifest !== manifest;
  const previous = bridgeVersionKey(identity, manifest.schema_set_revision, state.capabilities);
  const operation = (async (): Promise<ProbeResult> => {
    let changed = false;
    try {
      const version = await readBridgeVersion();
      if (stale()) return "unavailable";
      const candidate = bridgeVersionKey(version.health, version.manifest.schema_set_revision, version.capabilities);
      changed = previous !== candidate;
      if (!changed && !refreshBlocked) {
        probeFailures = nextProbe = 0;
        return "unchanged";
      }
      // Do not publish a partial connection while descriptor checks are pending.
      const bundle = await fetchBridgeBootstrap({ refresh: true });
      if (stale()) return "unavailable";
      if (
        candidate !== bridgeVersionKey(bundle.health, bundle.manifest.schema_set_revision, bundle.capabilities) ||
        bundle.experimentDescriptorStatus === "contract_error"
      )
        throw new Error("inconsistent_bootstrap");
      applyBootstrap(bundle);
      session.notify(t("后端或接口版本已更新，能力信息已重新读取"), "positive");
      return "changed";
    } catch (error) {
      if (stale()) return "unavailable";
      nextProbe = Date.now() + Math.min(300_000, 15_000 * 2 ** Math.min(5, probeFailures++));
      const unsupported = error instanceof BridgeApiError && error.code === "unsupported_api_contract";
      if (changed || unsupported) {
        const warning = unsupported
          ? "Bridge 契约已更新，当前前端可能需要更新"
          : "检测到接口版本变化，但能力信息刷新失败";
        if (!refreshBlocked) session.notify(t(warning), "danger");
        refreshBlocked = true;
        Object.assign(state.bridge, { available: false, synchronized: false, title: warning });
      }
      return "unavailable";
    }
  })();
  bridgeIdentityProbePromise = operation;
  const clear = () => {
    if (bridgeIdentityProbePromise === operation) bridgeIdentityProbePromise = null;
  };
  void operation.then(clear, clear);
  return operation;
}

async function importFiles(files: File[]) {
  const reports: unknown[] = [];
  for (const file of files) reports.push(parseJsonLossless(await file.text()));
  const bundle = bundleReports(reports);
  applyBundle(bundle, { runName: files.length > 1 ? t("导入的报告组合") : files[0].name });
  setView("overview");
  session.notify(t("已导入 {count} 份报告。", { count: files.length }), "positive");
}

async function synchronizeNavigation(view: string, requestedRunId: string | null) {
  const synchronizationRevision = ++routeSynchronizationRevision;
  session.setCurrentView(view);
  persist();
  // Acquiring the shared busy flag here is what makes this navigation the newest owner: the previous
  // synchronization's claim is revoked, so an early return below releases the orphan flag it left
  // behind (`DEF-BUSY-RACE-001`), while a superseded request can no longer write `state.busy` at all.
  const busyClaim = acquireNavigationBusy(synchronizationRevision);
  try {
    if (view === "evidence_lab" || view === "skill_guide") return;
    if (view === "history") void runs.loadHistory();
    if (requestedRunId === state.runId) return;
    if (!requestedRunId) {
      workspace.resetDemo();
      persist();
      return;
    }
    if (!state.bridge.connected) return;

    try {
      const { payload, inputs, artifactManifest } = await runs.fetchRunEvidence(requestedRunId);
      if (synchronizationRevision !== routeSynchronizationRevision) return;
      const run = state.history.runs.find((item) => item.run_id === requestedRunId);
      applyBundle(payload.reports, {
        runId: requestedRunId,
        runName: run?.run_name || requestedRunId,
        inputs,
        artifactManifest,
      });
    } catch (error) {
      if (synchronizationRevision !== routeSynchronizationRevision) return;
      workspace.resetDemo();
      persist();
      navigateDashboard?.(view, null, true);
      session.notify(t("无法恢复链接中的运行：{message}", { message: errorMessage(error) }), "danger");
    }
  } finally {
    releaseBusy(busyClaim);
  }
}

async function initialize(
  initialNavigation: { view: string; runId: string | null } = { view: "overview", runId: null },
) {
  restoreDashboardSelection();
  session.setCurrentView(initialNavigation.view);
  await checkBridge({ refresh: false });
  if (!state.bridge.connected) return;
  await runs.restoreRemoteState();
  await synchronizeNavigation(initialNavigation.view, initialNavigation.runId);
}

export function useDashboard() {
  return {
    state,
    evidence,
    runSummary,
    dashboardView,
    currentTitle,
    filteredRuns,
    setView,
    notify: session.notify,
    dismissToast: session.dismissToast,
    pauseToast: session.pauseToast,
    resumeToast: session.resumeToast,
    applyBundle,
    checkBridge,
    refreshBridgeIfChanged,
    ensureBridgeReady,
    loadHistory: runs.loadHistory,
    openRun: runs.openRun,
    toggleComparison: runs.toggleComparison,
    clearComparisons: runs.clearComparisons,
    renameRun: runs.renameRun,
    deleteRun: runs.deleteRun,
    importFiles,
    fetchRunEvidence: runs.fetchRunEvidence,
    initialize,
    synchronizeNavigation,
    persist,
    updateExperimentSubmission: session.updateExperimentSubmission,
    clearExperimentSubmission: session.clearExperimentSubmission,
  };
}
