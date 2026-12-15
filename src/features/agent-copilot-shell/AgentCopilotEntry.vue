<script setup lang="ts">
import { Sparkles } from "@lucide/vue";
import { useI18n } from "../../i18n";
import { computed, markRaw, nextTick, onMounted, shallowRef, watch } from "vue";
import AgentCopilotErrorBoundary from "./AgentCopilotErrorBoundary.vue";
import type { AgentCopilotPanelState } from "./types";
import type { AssistantFocus } from "./focus";
import type { EvidenceQueryContext } from "../run-evidence";

const { t } = useI18n();
type LazyAgentCopilotModule = { default: object };
const props = defineProps<{
  modelValue: AgentCopilotPanelState;
  available: boolean;
  context: EvidenceQueryContext;
  page: string;
  runId: string;
  against?: string;
  focus?: AssistantFocus;
  locked: boolean;
}>();
const emit = defineEmits<{
  "update:modelValue": [state: AgentCopilotPanelState];
  resize: [width: number];
}>();
const state = shallowRef<AgentCopilotPanelState>(props.modelValue);
const component = shallowRef<object | null>(null);
const componentKey = shallowRef(0);
const loading = shallowRef(false);
const loadError = shallowRef(false);
const shell = shallowRef<{ focusComposer?: () => Promise<void> } | null>(null);
const trigger = shallowRef<HTMLButtonElement | null>(null);
let lastTrigger: HTMLElement | null = null;

const shouldMount = computed(() => Boolean(component.value));

watch(
  () => props.modelValue,
  (value) => {
    state.value = value;
    if (value !== "closed") void ensureLoaded();
  },
);

async function defaultLoader(): Promise<LazyAgentCopilotModule> {
  return import("./AgentCopilotShell.vue");
}

function setLoadedComponent(value: object): void {
  component.value = markRaw(value);
}

async function ensureLoaded(): Promise<void> {
  if (component.value || loading.value) return;
  loading.value = true;
  loadError.value = false;
  try {
    const module = await defaultLoader();
    setLoadedComponent(module.default);
    await nextTick();
    await shell.value?.focusComposer?.();
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

function setState(next: AgentCopilotPanelState): void {
  const previous = state.value;
  state.value = next;
  emit("update:modelValue", next);
  if (next !== "closed") {
    if (previous === "closed")
      lastTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    void ensureLoaded();
  } else {
    void restoreFocus();
  }
}

async function open(): Promise<void> {
  lastTrigger = trigger.value;
  setState("open");
  await ensureLoaded();
}

async function restoreFocus(): Promise<void> {
  await nextTick();
  (lastTrigger || trigger.value)?.focus();
}

function retryLoad(): void {
  component.value = null;
  loadError.value = false;
  componentKey.value += 1;
  void ensureLoaded();
}

function retryBoundary(): void {
  componentKey.value += 1;
}

defineExpose({ open, state, isLoaded: shouldMount });

onMounted(() => {
  if (state.value !== "closed") void ensureLoaded();
});
</script>

<template>
  <div class="agent-copilot-entry" :data-state="state">
    <button
      v-show="state === 'closed'"
      ref="trigger"
      class="agent-copilot-entry__trigger"
      type="button"
      :aria-label="t('打开 TileSim 助手')"
      :title="t('打开 TileSim 助手')"
      aria-controls="tilesim-agent-copilot"
      :aria-expanded="state !== 'closed'"
      @click="open"
    >
      <Sparkles :size="21" aria-hidden="true" />
    </button>

    <aside v-if="loading && !shouldMount" class="agent-copilot-entry__loading" aria-label="TileSim 助手" role="status">
      正在载入助手侧栏…
    </aside>

    <aside
      v-else-if="loadError && !shouldMount"
      class="agent-copilot-entry__error"
      aria-label="TileSim 助手"
      role="alert"
    >
      <strong>助手侧栏载入失败</strong>
      <span>主工作台未受影响。</span>
      <div>
        <button type="button" @click="retryLoad">重试</button>
        <button type="button" @click="setState('closed')">关闭</button>
      </div>
    </aside>

    <div v-if="shouldMount" v-show="state !== 'closed'" class="agent-copilot-entry__panel-host">
      <AgentCopilotErrorBoundary @retry="retryBoundary" @close="setState('closed')">
        <component
          :is="component"
          :key="componentKey"
          ref="shell"
          :model-value="state"
          :available="available"
          :context="context"
          :page="page"
          :run-id="runId"
          :against="against"
          :focus="focus"
          :locked="locked"
          @update:model-value="setState"
          @resize="emit('resize', $event)"
          ><slot
        /></component>
      </AgentCopilotErrorBoundary>
    </div>
  </div>
</template>

<style scoped>
.agent-copilot-entry {
  position: fixed;
  z-index: 34;
  inset: 0 0 auto auto;
  display: flex;
  justify-content: flex-end;
  max-width: 100vw;
  /* The fixed host can retain the panel's intrinsic width while the panel
     itself is collapsed to a narrow rail. Let clicks pass through that
     transparent host area so workspace controls underneath remain usable. */
  pointer-events: none;
  overflow-x: hidden;
}

.agent-copilot-entry > * {
  pointer-events: auto;
}

.agent-copilot-entry__trigger {
  position: fixed;
  right: 16px;
  bottom: 16px;
  margin: 0;
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  padding: 0;
  border: 1px solid #8f9aff;
  border-radius: 50%;
  color: white;
  background: linear-gradient(135deg, #6983ff, #4b43d4 75%);
  box-shadow:
    inset 0 1px 2px #ffffff50,
    0 4px 18px #3a42cd42;
  cursor: pointer;
  transition:
    transform var(--motion-base) var(--ease-emphasized),
    box-shadow var(--motion-base);
}
.agent-copilot-entry__trigger:hover {
  transform: translateY(-2px);
  box-shadow: 0 6px 22px #3a42cd66;
}

.agent-copilot-entry__panel-host {
  min-width: 0;
  max-width: 100%;
  height: 100dvh;
  overflow-x: hidden;
}

/* v-show keeps the shell mounted while it is collapsed. Constrain the flex
   host to the rail width as well; otherwise its old open width remains a
   pointer-event surface over the workspace controls beneath it. */
.agent-copilot-entry[data-state="collapsed"] .agent-copilot-entry__panel-host {
  flex: 0 0 58px;
  width: 58px;
}

.agent-copilot-entry__loading,
.agent-copilot-entry__error {
  width: min(420px, calc(100vw - 48px));
  min-height: 120px;
  padding: 18px;
  border-left: 1px solid var(--line-strong);
  color: var(--ink);
  background: var(--panel);
}

.agent-copilot-entry__error {
  display: grid;
  align-content: start;
  gap: 4px;
  border-left-color: var(--danger);
}

.agent-copilot-entry__error span {
  color: var(--muted);
}

.agent-copilot-entry__error div {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}

.agent-copilot-entry__error button {
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  color: var(--ink);
  background: var(--panel);
  cursor: pointer;
}
</style>
