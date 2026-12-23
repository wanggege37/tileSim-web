<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import AppHeader from "./components/AppHeader.vue";
import AppSidebar from "./components/AppSidebar.vue";
import EvidenceStrip from "./components/EvidenceStrip.vue";
import ToastStack from "./components/ToastStack.vue";
import UnsupportedSchemaView from "./views/UnsupportedSchemaView.vue";
import { useDashboard } from "./store/dashboard";
import { queryContext } from "./store/dashboard-state";
import { unsupportedSchemaReports } from "./lib/reports";
import { useI18n } from "./i18n";
import { createRandomUUID } from "./lib/random-uuid";
import { browserAssistant } from "./lib/api/assistant";

// Chromium disables Web Crypto UUID helpers on this HTTP-only intranet
// origin. Install the local standards-compatible fallback before stores and
// routed views create any idempotency keys.
if (typeof globalThis.crypto?.randomUUID !== "function" && globalThis.crypto) {
  Object.defineProperty(globalThis.crypto, "randomUUID", { value: createRandomUUID, configurable: true });
}
import { useEvidenceSelectionStore } from "./stores/evidence-selection";
import { guideFor, GuidedHelpHost, PagePrimer, type GuideId } from "./features/guided-help";
import { AgentCopilotEntry, provideAssistantFocus, type AgentCopilotPanelState } from "./features/agent-copilot-shell";
import { agentPageDirectory } from "./entities/navigation/model";
import { useExplorationLock, useAgentExplorationQuery, ActiveExploration } from "./features/agent-exploration";

const activeRoute = useRoute();
const router = useRouter();
const { state, initialize, synchronizeNavigation, refreshBridgeIfChanged, notify } = useDashboard();
const dashboardInitialized = ref(false);
const unsupported = computed(() => unsupportedSchemaReports(state.bundle));
const rejectedUnsupported = computed(
  () => state.artifactManifest?.rejected_artifacts.filter((item) => item.reason === "unsupported_schema") || [],
);
const showUnsupported = computed(
  () =>
    (unsupported.value.length > 0 || rejectedUnsupported.value.length > 0) &&
    !["experiment", "history", "evidence_lab", "replay", "skill_guide"].includes(state.view),
);
const { t } = useI18n();
const evidenceSelection = useEvidenceSelectionStore();
const currentGuideId = computed<GuideId>(() =>
  showUnsupported.value ? "unsupported_schema" : ((guideFor(state.view)?.id || "overview") as GuideId),
);
const currentGuide = computed(() => guideFor(currentGuideId.value));
const agentPanelState = ref<AgentCopilotPanelState>("closed");
const agentPanelWidth = ref(420);
const assistantAvailable = computed(() =>
  browserAssistant ? state.bridge.connected : Boolean(state.bridge.manifest?.endpoints?.streamClaudeCode),
);
const assistantContext = computed(queryContext);
const page = computed(() => agentPageDirectory.find((item) => item.route_name === activeRoute.name));
const historySelection = computed(() => {
  if (page.value?.page_id !== "history") return [];
  return [...new Set(state.history.selected.filter((id) => state.history.comparisons[id]))];
});
const assistantFocus = provideAssistantFocus(
  () => page.value?.page_id,
  () => state.runId,
  () => state.artifactManifest,
);
const explorationLock = useExplorationLock();
const explorationDetailQuery = useAgentExplorationQuery(explorationLock.activeExplorationId);
const removeGuard = router.beforeEach((to) => {
  if (!explorationLock.locked.value) return true;
  const target = agentPageDirectory.find((page) => page.route_name === to.name);
  const session = explorationDetailQuery.data.value?.session;
  const allowedPages: readonly string[] = session?.allowed_pages || [];
  if (!target || !allowedPages.includes(String(target.page_id))) return false;
  const boundRun = session?.run_id || null;
  const requestedRun = Array.isArray(to.query.run) ? to.query.run[0] : to.query.run;
  const currentRun = Array.isArray(activeRoute.query.run) ? activeRoute.query.run[0] : activeRoute.query.run;
  if (boundRun && requestedRun && requestedRun !== boundRun) return false;
  if (!boundRun && requestedRun !== currentRun) return false;
  return true;
});
onBeforeUnmount(removeGuard);
watch([explorationLock.binding, () => state.runId], ([binding, runId]) => {
  if (binding) explorationLock.checkContext(null, runId || null);
});
const agentDockStyle = computed(() => {
  const dockWidth =
    agentPanelState.value === "collapsed"
      ? 58
      : agentPanelState.value === "expanded"
        ? Math.min(760, Math.max(agentPanelWidth.value, 680))
        : agentPanelState.value === "open"
          ? agentPanelWidth.value
          : 0;
  return { "--agent-copilot-dock-width": `${dockWidth}px` };
});

const requestedRunId = computed(() => navigationSnapshot().runId);
const navigationUnavailable = computed(
  () =>
    Boolean(requestedRunId.value) &&
    requestedRunId.value !== state.runId &&
    !state.busy &&
    !state.bridge.checking &&
    !state.bridge.connected,
);

function navigationSnapshot() {
  const value = Array.isArray(activeRoute.query.run) ? activeRoute.query.run[0] : activeRoute.query.run;
  return {
    view: typeof activeRoute.name === "string" ? activeRoute.name : "overview",
    runId: typeof value === "string" && /^run-[\w-]+$/.test(value) ? value : null,
  };
}

async function syncPage() {
  const navigation = navigationSnapshot();
  try {
    if (dashboardInitialized.value) {
      await synchronizeNavigation(navigation.view, navigation.runId);
    } else {
      dashboardInitialized.value = true;
      await initialize({ ...navigation, runId: navigation.runId || state.runId });
    }
  } catch {
    notify(t("工作台数据同步未完成，请重试"), "danger");
  }
}
watch(() => activeRoute.fullPath, syncPage);
watch(
  () => [state.runId, activeRoute.query.evidence_request] as const,
  ([runId, requestId]) => evidenceSelection.synchronizeRoute(runId, requestId),
  { immediate: true },
);
let backendProbeTimer: ReturnType<typeof setInterval> | null = null;
function probeBackendWhenVisible() {
  if (document.visibilityState === "visible") void refreshBridgeIfChanged({ background: true });
}
onMounted(() => {
  void syncPage();
  if (!browserAssistant) void explorationLock.restore();
  backendProbeTimer = setInterval(probeBackendWhenVisible, 60_000);
  window.addEventListener("focus", probeBackendWhenVisible);
  document.addEventListener("visibilitychange", probeBackendWhenVisible);
});
onBeforeUnmount(() => {
  if (backendProbeTimer !== null) clearInterval(backendProbeTimer);
  window.removeEventListener("focus", probeBackendWhenVisible);
  document.removeEventListener("visibilitychange", probeBackendWhenVisible);
});
</script>

<template>
  <RouterView v-slot="{ Component, route }">
    <div
      class="app-shell"
      :style="agentDockStyle"
      :data-agent-copilot-state="agentPanelState"
      :data-app-ready="dashboardInitialized"
      :data-exploration-locked="explorationLock.locked.value"
      :data-exploration-context-expired="explorationLock.expired.value"
    >
      <AppSidebar />
      <main class="app-main">
        <AppHeader>
          <PagePrimer v-if="currentGuide && route.name !== 'skill_guide'" :guide="currentGuide" />
        </AppHeader>
        <div class="workspace">
          <section v-if="navigationUnavailable" class="navigation-error" role="alert">
            <strong>{{ t("无法载入链接中的运行") }}</strong>
            <span>{{
              t("本地 Bridge 当前未连接，因此没有展示 {runId} 的证据；下方仍是先前已验证的内容。", {
                runId: requestedRunId || "—",
              })
            }}</span>
          </section>
          <EvidenceStrip
            v-if="!['overview', 'experiment', 'evidence_lab', 'history', 'replay', 'skill_guide'].includes(state.view)"
          />
          <Transition name="route-view" appear @leave="(_, done) => done()">
            <KeepAlive include="ExperimentView">
              <component
                :is="showUnsupported ? UnsupportedSchemaView : Component"
                :key="String(route.name)"
                v-bind="
                  route.name === 'experiment'
                    ? {
                        explorationLocked: explorationLock.locked.value,
                      }
                    : {}
                "
              />
            </KeepAlive>
          </Transition>
        </div>
      </main>
      <GuidedHelpHost :default-guide-id="currentGuideId" scope="professional" />
      <ToastStack />
      <div v-if="state.busy" class="global-busy" role="status" :aria-label="t('正在载入')"><span></span></div>
    </div>
  </RouterView>
  <AgentCopilotEntry
    v-model="agentPanelState"
    :available="assistantAvailable"
    :context="assistantContext"
    :page="t(page?.display_label || String(activeRoute.name || 'TileSim'))"
    :run-id="(page?.supports_run ? state.runId : historySelection[0]) || ''"
    :against="historySelection[1]"
    :focus="assistantFocus"
    :locked="explorationLock.locked.value"
    @resize="agentPanelWidth = $event"
  >
    <ActiveExploration v-if="explorationDetailQuery.data.value" :detail="explorationDetailQuery.data.value.detail" />
  </AgentCopilotEntry>
</template>
