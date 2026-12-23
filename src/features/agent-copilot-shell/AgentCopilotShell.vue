<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  FlaskConical,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Settings2,
  Sparkles,
  X,
} from "@lucide/vue";
import { RouterLink } from "vue-router";
import { parseJsonLossless } from "../../contracts/lossless-json";
import {
  streamAssistant,
  submitAssistantProposal,
  type AssistantConnection,
  type AssistantEvent,
  type AssistantEvidence,
  type AssistantMessage,
} from "../../lib/api/assistant";
import { createRandomUUID } from "../../lib/random-uuid";
import { display } from "./display";
import { saveConnection, restoreConnection, forgetConnection, hasSavedConnection } from "./connection-storage";
import AssistantReply from "./AssistantReply.vue";
import AssistantVisual from "./AssistantVisual.vue";
import type { AssistantVisualSpec } from "../../lib/api/assistant-types";
import { runExperiment } from "../run-experiment";
import { artifactEvidenceRoute, type ArtifactEvidenceTarget } from "../inspect-artifact";
import type { AssistantFocus } from "./focus";
import type { EvidenceQueryContext } from "../run-evidence";
import AssistantActions from "./AssistantActions.vue";
import AgentComposer from "./AgentComposer.vue";
import AssistantConnectionForm from "./AssistantConnectionForm.vue";
import type { AgentCopilotPanelState, AssistantPreset } from "./types";
import AssistantEvidenceView from "./AssistantEvidence.vue";
import { evidenceNotice, presetPrompt, toolInstructions } from "./presets";

const props = defineProps<{
  modelValue: AgentCopilotPanelState;
  page: string;
  runId: string;
  against?: string;
  focus?: AssistantFocus;
  available: boolean;
  context: EvidenceQueryContext;
  locked: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [state: AgentCopilotPanelState]; resize: [width: number] }>();
const connection = shallowRef<AssistantConnection | null>(null);
const editing = ref(false);
const remembered = ref(true);
const storageNotice = ref("");
const restoring = ref(false);
let version = 0;
let writes = Promise.resolve();
function persist(next: AssistantConnection | null, remember: boolean) {
  const latest = ++version;
  remembered.value = remember;
  storageNotice.value = "";
  try {
    forgetConnection();
  } catch {
    storageNotice.value = "浏览器禁止清除设置，请检查站点存储权限。";
  }
  if (!next || !remember) return;
  storageNotice.value = "正在加密保存连接…";
  writes = writes.then(async () => {
    if (latest !== version) return;
    try {
      await saveConnection(next, () => latest === version);
      if (latest === version) storageNotice.value = "";
    } catch {
      if (latest === version) storageNotice.value = "无法保存连接，仅本次有效。请检查登录状态和站点存储权限。";
    }
  });
}
async function restore() {
  const current = version;
  try {
    if (!hasSavedConnection()) return;
  } catch {
    storageNotice.value = "浏览器禁止读取设置。";
    return;
  }
  restoring.value = true;
  try {
    const saved = await restoreConnection();
    if (current === version && saved && !editing.value) connection.value = saved;
  } catch {
    if (current === version) storageNotice.value = "无法恢复模型连接，请重新配置或清除已保存的设置。";
  } finally {
    restoring.value = false;
  }
}
const pendingPreset = ref<AssistantPreset>();
const focus = computed(() => (props.focus?.runId === props.runId ? props.focus : undefined));
const locationLabel = computed(() => {
  if (props.against) return props.runId + " 与 " + props.against;
  if (focus.value) return display(focus.value.label) + " · " + props.runId;
  return props.runId || "当前工作区";
});
watch(
  [
    () => props.runId,
    () => props.against,
    () => focus.value?.artifactId,
    () => focus.value?.sha256,
    () => focus.value?.pointer,
    () => props.page,
    () => props.context.backendRevision,
    () => props.context.manifest?.schema_set_revision,
  ],
  () => {
    pendingPreset.value = undefined;
  },
);
watch(
  () => props.locked,
  (locked) => {
    if (locked && pendingPreset.value?.id === "prepare") pendingPreset.value = undefined;
  },
);
const actions = ref<InstanceType<typeof AssistantActions>>();
const form = ref<InstanceType<typeof AssistantConnectionForm>>();
const composer = ref<InstanceType<typeof AgentComposer>>();
const timeline = ref<HTMLElement>();
const width = ref(420);
const maximum = ref(760);
const expanded = computed(() => props.modelValue === "expanded");
const panelWidth = computed(() =>
  props.modelValue === "collapsed"
    ? 58
    : Math.min(maximum.value, expanded.value ? Math.max(680, width.value) : width.value),
);
function resize(value: number) {
  width.value = Math.max(340, Math.min(maximum.value, Math.round(value)));
  emit("resize", width.value);
}
function viewport() {
  maximum.value = Math.min(760, window.innerWidth);
  resize(width.value);
}
function drag(event: PointerEvent) {
  if (event.buttons === 1 && (event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId))
    resize(window.innerWidth - event.clientX);
}
function toggleSettings() {
  if (editing.value) pendingPreset.value = undefined;
  editing.value = !editing.value;
  void focusComposer();
}
async function focusComposer() {
  await nextTick();
  if (editing.value) form.value?.focus();
  else if (connection.value) await composer.value?.focus();
  else actions.value?.focus();
}
defineExpose({ focusComposer });
function close() {
  emit("update:modelValue", "closed");
}
function escape() {
  if (editing.value) toggleSettings();
  else if (expanded.value) emit("update:modelValue", "open");
  else if (props.modelValue === "open") emit("update:modelValue", "collapsed");
  else close();
}

interface Proposal {
  json: string;
  preview: string;
  key: string;
  runId: string;
  status: string;
  error: string;
}
type Tool = Extract<AssistantEvent, { type: "tool" }>;
interface Turn {
  action?: AssistantPreset["id"];
  runId: string;
  against?: string;
  target?: ArtifactEvidenceTarget;
  selection: string;
  selectionLabel: string;
  evidence: AssistantEvidence;
  notice: string;
  question: string;
  answer: string;
  tools: Tool[];
  visuals: AssistantVisualSpec[];
  proposals: Proposal[];
  error: string;
}
const labels: Record<string, string> = {
  "display.table": "生成指标表格",
  "display.chart": "绘制指标图表",
  "site.doctor": "检查工作区",
  "site.catalog": "查询可用场景",
  "skill.reference": "查阅操作指南",
  "experiment.fields": "查询参数范围",
  "experiment.template": "读取实验模板",
  "experiment.validate": "校验实验参数",
  "experiment.propose": "校验实验方案",
  "run.list": "查询运行历史",
  "run.get": "读取运行状态",
  "run.summary": "核验运行摘要",
  "run.compare": "对比两次运行",
  "run.wait": "等待运行完成",
  "report.list": "读取报告",
  "artifact.list": "查询证据清单",
  "artifact.get": "校验并读取证据",
};
const turns = ref<Turn[]>([]);
const workspaceReady = computed(() => Boolean(props.context?.manifest));
const busy = ref(false);
const submitting = ref(false);
let stream: AbortController | undefined;
let monitor: AbortController | undefined;
function reset() {
  stream?.abort();
  actions.value?.expand();
  turns.value = [];
  if (composer.value) composer.value.value = "";
}
function connect(next: AssistantConnection | null, remember = true) {
  persist(next, remember);
  if (
    next?.protocol !== connection.value?.protocol ||
    next?.base_url !== connection.value?.base_url ||
    next?.api_key !== connection.value?.api_key
  )
    reset();
  const preset = pendingPreset.value;
  pendingPreset.value = undefined;
  connection.value = next;
  editing.value = false;
  if (next && preset) choose(preset);
  void focusComposer();
}
function history(): AssistantMessage[] {
  const messages: AssistantMessage[] = [];
  for (const turn of turns.value.slice(-5)) {
    if (turn.error) continue;
    messages.push({ role: "user", text: turn.question + turn.selection });
    const context = turn.proposals
      .map((proposal) => (proposal.runId ? proposal.runId + " " + proposal.status : proposal.json))
      .join("\n");
    const text = [turn.answer, context].filter(Boolean).join("\n");
    if (text) messages.push({ role: "assistant", text: text.slice(0, 8000) });
  }
  return messages;
}
function receive(turn: Turn, event: AssistantEvent) {
  if (event.type === "text") turn.answer += event.text;
  if (event.type === "tool") {
    if (event.state === "done" && event.visual && turn.visuals.length < 6) turn.visuals.push(event.visual);
    const running = turn.tools.find((tool) => tool.command === event.command && tool.state === "running");
    if (running && event.state !== "running") running.state = event.state;
    else turn.tools.push({ type: "tool", command: event.command, state: event.state });
    if (turn.action === "doctor" && event.checks) turn.evidence.checks = event.checks;
    const target = turn.target;
    const source = event.source;
    if (
      event.command === "artifact.get" &&
      event.state === "done" &&
      target &&
      source &&
      source.run_id === target.runId &&
      source.artifact_id === target.artifactId &&
      source.pointer === target.pointer &&
      source.sha256 === target.sha256
    )
      turn.evidence.source = source;
    if (event.recent && turn.action) turn.evidence.recent = event.recent;
    if (event.reports && event.state === "done") {
      const reports = event.reports;
      if (turn.action === "compare" && reports.length === 2) {
        const first = turn.runId ? reports.find((row) => row.run_id === turn.runId) : reports[0];
        const second = reports.find((row) => row.run_id !== first?.run_id);
        if (first && second && (!turn.against || second.run_id === turn.against))
          turn.evidence.reports = [first, second];
      } else if ((turn.action === "summary" || turn.action === "tail") && reports.length === 1) {
        if (!turn.runId || reports[0].run_id === turn.runId) turn.evidence.reports = reports;
      }
    }
  }
  if (
    event.type === "proposal" &&
    (!turn.action || turn.action === "prepare") &&
    !turn.proposals.some((item) => item.json === event.request_json)
  ) {
    const preview = JSON.stringify(parseJsonLossless(event.request_json), null, 2);
    turn.proposals.push({
      json: event.request_json,
      preview,
      key: "run-" + createRandomUUID(),
      runId: "",
      status: "",
      error: "",
    });
  }
}
function choose(preset: AssistantPreset) {
  if (busy.value || submitting.value || !props.available || (preset.id === "prepare" && props.locked)) return;
  if (preset.id === "focus" && !focus.value) return;
  if (!connection.value) {
    pendingPreset.value = { id: preset.id, label: preset.label };
    toggleSettings();
    return;
  }
  const against = preset.id === "compare" ? props.against : undefined;
  void ask(presetPrompt(preset.id, props.runId, against, focus.value?.kind), preset.id, props.runId, against);
}
async function ask(question: string, action?: AssistantPreset["id"], runId = props.runId, against?: string) {
  if (busy.value || submitting.value || !props.available || !connection.value || !question.trim()) return;
  // Snapshot the clicked record before streaming. The user can keep navigating during a turn.
  const selected = !action || action === "focus" ? focus.value : undefined;
  const cursor = selected?.readCursor?.();
  const target = selected && {
    runId,
    artifactId: selected.artifactId,
    pointer: selected.pointer,
    sha256: selected.sha256,
  };
  const data = selected
    ? {
        run_id: runId,
        kind: selected.kind,
        artifact_id: selected.artifactId,
        pointer: selected.pointer,
        request_id: selected.requestId,
        cursor_ps: cursor ?? undefined,
      }
    : against && { run_id: runId, against };
  const selection = data ? "\nTileSim selection " + JSON.stringify(data) : "";
  const selectionLabel = selected
    ? display(selected.label) + (cursor ? " · 游标 " + cursor + " ps" : "")
    : !action && against
      ? runId + " 与 " + against
      : "";
  const messages = action ? [] : history();
  const prompt = action ? question + "\n" + toolInstructions(action, against) : question;
  messages.push({ role: "user", text: prompt + selection });
  const turn = reactive<Turn>({
    question,
    action,
    runId,
    against,
    target,
    selection,
    selectionLabel,
    evidence: {},
    notice: "",
    answer: "",
    tools: [],
    visuals: [],
    proposals: [],
    error: "",
  });
  turns.value.push(turn);
  busy.value = true;
  const controller = new AbortController();
  stream = controller;
  void nextTick(() => {
    actions.value?.collapse();
    if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight;
  });
  try {
    await streamAssistant(
      { ...connection.value, mode: "chat", page: props.page, run_id: runId, messages },
      controller.signal,
      (event) => receive(turn, event),
    );
    if (action) turn.notice = evidenceNotice(action, turn.evidence, turn.proposals.length > 0);
  } catch (error) {
    turn.error = controller.signal.aborted
      ? "已停止回答"
      : error instanceof Error
        ? error.message
        : "连接失败，请重试。";
    for (const tool of turn.tools) if (tool.state === "running") tool.state = "failed";
  } finally {
    busy.value = false;
  }
}
function summarize(id: string) {
  void ask(presetPrompt("summary", id), "summary", id);
}
function compare(id: string, against: string) {
  void ask(presetPrompt("compare", id, against), "compare", id, against);
}
async function submit(proposal: Proposal) {
  if (props.locked || !workspaceReady.value || submitting.value || busy.value) return;
  submitting.value = true;
  monitor = new AbortController();
  proposal.error = "";
  try {
    if (!proposal.runId) {
      proposal.status = "正在提交";
      const created = await submitAssistantProposal(proposal.json, proposal.key);
      proposal.runId = created.run_id;
    }
    proposal.status = "运行中";
    await runExperiment.wait(proposal.runId, { signal: monitor.signal });
    proposal.status = "已完成";
  } catch (error) {
    proposal.status = "";
    proposal.error = error instanceof Error ? error.message : "操作失败，请重试。";
  } finally {
    submitting.value = false;
  }
}
watch(
  turns,
  () => {
    const el = timeline.value;
    if (el && el.scrollHeight - el.clientHeight - el.scrollTop < 110)
      void nextTick(() => {
        el.scrollTop = el.scrollHeight;
      });
  },
  { deep: true },
);
watch(
  () => props.modelValue,
  (state) => {
    if (state === "open" || state === "expanded") void focusComposer();
  },
);
onMounted(() => {
  void restore();
  viewport();
  window.addEventListener("resize", viewport);
});
onBeforeUnmount(() => {
  stream?.abort();
  monitor?.abort();
  window.removeEventListener("resize", viewport);
});
</script>

<template>
  <aside
    id="tilesim-agent-copilot"
    aria-label="TileSim 助手"
    class="copilot"
    :style="{ width: panelWidth + 'px' }"
    @keydown.esc.stop="escape"
  >
    <div v-if="modelValue === 'collapsed'" class="rail">
      <button aria-label="展开 TileSim 助手" @click="emit('update:modelValue', 'open')">
        <PanelRightOpen :size="18" />
      </button>
      <button aria-label="关闭 TileSim 助手" @click="close"><X :size="16" /></button>
    </div>
    <div v-show="modelValue !== 'collapsed'" class="body">
      <div
        class="resize"
        role="separator"
        aria-label="调整助手侧栏宽度"
        aria-orientation="vertical"
        :aria-valuenow="panelWidth"
        :aria-valuemin="Math.min(340, maximum)"
        :aria-valuemax="maximum"
        tabindex="0"
        @pointerdown="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)"
        @pointermove="drag"
        @keydown.left.prevent="resize(width + 16)"
        @keydown.right.prevent="resize(width - 16)"
        @keydown.home.prevent="resize(340)"
        @keydown.end.prevent="resize(maximum)"
      />
      <header>
        <span class="mark"><Sparkles :size="18" /></span>
        <strong class="brand">TileSim 助手</strong>
        <button
          v-if="turns.length && !editing"
          aria-label="新对话"
          title="新对话"
          :disabled="busy || submitting"
          @click="reset"
        >
          <Plus :size="17" />
        </button>
        <button
          aria-label="连接设置"
          title="连接设置"
          :aria-pressed="editing"
          :disabled="busy || submitting || restoring"
          @click="toggleSettings"
        >
          <Settings2 :size="17" />
        </button>
        <button aria-label="收起助手侧栏" title="收起" @click="emit('update:modelValue', 'collapsed')">
          <PanelRightClose :size="17" />
        </button>
        <button
          :aria-label="expanded ? '恢复标准宽度' : '展开助手侧栏'"
          :title="expanded ? '恢复' : '展开'"
          @click="emit('update:modelValue', expanded ? 'open' : 'expanded')"
        >
          <component :is="expanded ? Minimize2 : Maximize2" :size="16" />
        </button>
        <button aria-label="关闭助手侧栏" title="关闭" @click="close"><X :size="18" /></button>
      </header>
      <div ref="timeline" class="scroll">
        <slot />
        <div v-if="storageNotice" class="storage-notice" role="status">
          {{ storageNotice }}
          <button v-if="!connection" class="link" @click="connect(null)">清除设置</button>
        </div>
        <div v-if="restoring" class="storage-notice" role="status">正在恢复模型连接…</div>
        <AssistantConnectionForm
          v-else-if="editing"
          :key="connection ? 'connected' : 'initial'"
          ref="form"
          :remembered="remembered"
          :connection="connection"
          :task="pendingPreset?.label"
          :available="available"
          @connect="connect"
          @disconnect="connect(null)"
          @cancel="toggleSettings"
        />
        <div v-else class="chat">
          <AssistantActions
            ref="actions"
            :page="page"
            :run-id="runId"
            :against="against"
            :focus="focus"
            :locked="locked"
            :busy="busy || submitting"
            :available="available"
            :model="connection?.model"
            @choose="choose"
          />
          <div role="log" aria-label="助手对话记录" aria-live="off">
            <article v-for="(turn, index) in turns" :key="index">
              <p class="question">
                <small v-if="turn.selectionLabel">{{ turn.selectionLabel }}</small
                >{{ turn.question }}
              </p>
              <strong class="author"><Sparkles :size="15" />TileSim 助手</strong>
              <div v-for="(tool, n) in turn.tools" :key="n" class="tool" :class="tool.state">
                <LoaderCircle v-if="tool.state === 'running'" class="spin" :size="14" /><Check
                  v-else-if="tool.state === 'done'"
                  :size="14"
                /><CircleAlert v-else :size="14" /> {{ labels[tool.command] || tool.command
                }}{{ tool.state === "failed" ? " · 失败" : "" }}
              </div>
              <AssistantReply v-if="turn.answer" class="answer" :text="display(turn.answer)" />
              <AssistantVisual v-for="(item, i) in turn.visuals" :key="i" :spec="item" />
              <p v-if="busy && index === turns.length - 1" role="status" class="tool">
                <LoaderCircle class="spin" :size="14" />正在处理…
              </p>
              <p v-if="turn.error" role="alert">{{ display(turn.error) }}</p>
              <p v-if="turn.notice" class="notice" role="status">{{ turn.notice }}</p>
              <RouterLink
                v-if="turn.target && turn.evidence.source && !locked"
                class="source"
                :to="artifactEvidenceRoute(turn.target)"
              >
                查看原始证据 · {{ display(turn.target.artifactId + turn.target.pointer) }} <ArrowUpRight :size="14" />
              </RouterLink>
              <AssistantEvidenceView
                v-if="turn.action && (!busy || index !== turns.length - 1)"
                :action="turn.action"
                :evidence="turn.evidence"
                :busy="busy || submitting || !available"
                :locked="locked"
                @summarize="summarize"
                @compare="compare"
              />
              <section v-for="proposal in turn.proposals" :key="proposal.key" class="proposal">
                <strong><FlaskConical :size="15" />实验方案</strong>
                <details>
                  <summary>查看已校验的参数</summary>
                  <pre>{{ display(proposal.preview) }}</pre>
                </details>
                <p v-if="proposal.error" role="alert">{{ display(proposal.error) }}</p>
                <p v-if="proposal.status" role="status">{{ proposal.status }} {{ proposal.runId }}</p>
                <button
                  v-if="!proposal.status"
                  class="primary"
                  :disabled="busy || submitting || locked || !workspaceReady"
                  @click="submit(proposal)"
                >
                  {{ proposal.runId ? "重新查询状态" : "确认运行" }}
                </button>
                <template v-if="proposal.status === '已完成'">
                  <RouterLink :to="{ name: 'overview', query: { run: proposal.runId } }"
                    >打开报告 <ArrowUpRight :size="14"
                  /></RouterLink>
                  <button :disabled="busy || submitting || !available" @click="summarize(proposal.runId)">
                    分析结果
                  </button>
                </template>
              </section>
            </article>
          </div>
        </div>
      </div>
      <button
        v-if="!editing && !connection && !restoring"
        class="connect"
        :disabled="submitting"
        @click="toggleSettings"
      >
        <Settings2 :size="16" />连接模型<ChevronRight :size="15" />
      </button>
      <template v-if="connection && !editing">
        <div v-if="turns.length" class="context">
          <span>{{ page }}</span>
          <span :title="locationLabel">{{ locationLabel }}</span>
        </div>
        <AgentComposer
          ref="composer"
          :busy="busy"
          :disabled="!available || submitting"
          :disabled-reason="submitting ? '正在等待仿真结果' : '工作区暂不可用'"
          @submit="ask($event.instruction, undefined, runId, against)"
          @cancel="stream?.abort()"
        />
      </template>
    </div>
  </aside>
</template>

<style scoped>
.copilot {
  --violet: #6159df;
  --tint: color-mix(in srgb, var(--violet) 9%, var(--panel));
  --highlight: color-mix(in srgb, var(--violet) 75%, var(--ink));
  color: var(--ink);
  position: relative;
  height: 100dvh;
  max-width: 100vw;
  background: var(--panel);
  border-left: 1px solid var(--line);
  box-shadow: -8px 0 48px #14143c17;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.body,
.rail {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.rail {
  align-items: center;
  gap: 10px;
  padding-top: 14px;
}
.resize {
  position: absolute;
  z-index: 1;
  top: 0;
  bottom: 0;
  left: 0;
  width: 6px;
  cursor: ew-resize;
  touch-action: none;
}
.resize:is(:hover, :focus-visible) {
  background: var(--violet);
  opacity: 0.45;
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
header {
  display: flex;
  align-items: center;
  padding: 16px 14px 16px 20px;
  gap: 3px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(115deg, var(--tint), var(--panel));
}
.mark {
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, #858aff, #4936c8);
  color: white;
  box-shadow:
    inset 0 1px 2px #ffffff4d,
    0 5px 12px #4c44bc25;
  width: 34px;
  height: 34px;
  border-radius: 11px;
  margin-right: 7px;
}
.brand {
  flex: 1;
  font-size: 16px;
  letter-spacing: -0.03em;
}
.copilot :deep(:where(header, .rail, .connection, .proposal) button) {
  display: inline-flex;
  gap: 7px;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  border-radius: 9px;
  font-weight: 540;
  font-size: 13px;
}
.copilot :deep(button:disabled) {
  cursor: default;
  opacity: 0.5;
}
.copilot :deep(:where(.actions, .proposal) button:not(.link)) {
  min-height: 34px;
  padding: 7px;
  color: var(--ink);
  border: 1px solid var(--line);
  background: var(--panel);
}
header button,
.rail button {
  padding: 7px;
  border: 0;
  background: transparent;
  color: var(--muted);
}
.copilot :deep(:where(header, .rail, .connection, .proposal) button:not(:disabled):hover),
.copilot :deep(button[aria-pressed="true"]) {
  color: var(--highlight);
  background: var(--tint);
}
.copilot :deep(button.primary:not(.link)) {
  background: var(--violet);
  color: white;
  border-color: transparent;
}
.copilot :deep(button.primary:not(:disabled):hover) {
  background: #4c43c4;
  color: white;
}
.chat {
  padding: 18px 18px 4px;
}
.connect {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: center;
  margin: 12px 18px 18px;
  padding: 13px;
  border: 1px solid var(--line);
  border-radius: 12px;
  color: var(--highlight);
  background: var(--tint);
  font-weight: 600;
  cursor: pointer;
}
.connect:hover {
  border-color: var(--violet);
}
p {
  margin: 0;
  line-height: 1.78;
}
.storage-notice,
.notice {
  font-size: 13px;
  color: var(--muted);
  background: var(--surface-muted);
  padding: 10px 12px;
  border-radius: 10px;
}
.answer {
  font-size: 14px;
  line-height: 1.88;
}
.author svg,
.proposal strong svg {
  color: var(--highlight);
}
article {
  display: grid;
  gap: 10px;
  margin-bottom: 28px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.question {
  justify-self: end;
  max-width: 92%;
  border-radius: 16px 16px 3px 16px;
  padding: 10px 14px;
  margin-bottom: 10px;
  background: var(--tint);
}
.question,
.answer,
pre {
  white-space: pre-wrap;
}
.question small {
  display: block;
  font-size: 12px;
  color: var(--highlight);
  margin-bottom: 3px;
}
.source {
  justify-self: start;
  color: var(--highlight);
  font-size: 12px;
  line-height: 1.6;
  text-underline-offset: 3px;
}
.source svg {
  vertical-align: middle;
}
.author,
.tool,
.proposal strong,
.context,
.proposal a {
  display: flex;
  align-items: center;
  gap: 7px;
}
.author,
.proposal strong {
  font-size: 13px;
}
.context,
.tool {
  font-size: 12px;
  color: var(--muted);
}
.context {
  justify-content: space-between;
  padding: 10px 18px;
}
.context span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tool.done svg {
  color: var(--positive-ink, var(--highlight));
}
[role="alert"],
.tool.failed {
  color: var(--danger-ink);
  font-size: 13px;
}
.proposal {
  padding: 14px;
  border-radius: 14px;
  background: var(--surface-muted);
  border: 1px solid var(--line);
  display: grid;
  gap: 12px;
  font-size: 13px;
}
.proposal summary {
  color: var(--muted);
  cursor: pointer;
}
.proposal a {
  color: var(--highlight);
}
pre {
  max-height: 280px;
  overflow: auto;
  font-size: 12px;
  line-height: 1.65;
}
.copilot :deep(.spin) {
  animation: spin 1.4s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 380px) {
  header {
    padding-inline: 10px;
  }
  .mark {
    display: none;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .chat,
  .proposal,
  .copilot :deep(.connection) {
    animation: enter 240ms ease-out;
  }
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(5px);
  }
}
</style>
