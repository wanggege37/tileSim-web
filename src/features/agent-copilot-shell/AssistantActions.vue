<script setup lang="ts">
import { ref } from "vue";
import {
  Activity,
  ArrowUpRight,
  ChartColumn,
  ChevronDown,
  FlaskConical,
  GitCompareArrows,
  History,
  ScanSearch,
  Timer,
} from "@lucide/vue";
import type { AssistantPreset } from "./types";
import type { AssistantFocus } from "./focus";
import { display } from "./display";

defineProps<{
  busy: boolean;
  locked: boolean;
  available: boolean;
  model?: string;
  runId: string;
  page: string;
  against?: string;
  focus?: AssistantFocus;
}>();
const emit = defineEmits<{ choose: [preset: AssistantPreset] }>();
const actions = [
  { id: "summary", label: "运行摘要", icon: ChartColumn, detail: "提炼指标与关键发现" },
  { id: "tail", label: "尾延迟归因", icon: Timer, detail: "解释长尾请求为何慢" },
  { id: "compare", label: "对比运行", icon: GitCompareArrows, detail: "判断可比性与差异" },
  { id: "recent", label: "最近运行", icon: History, detail: "梳理进度与异常" },
  { id: "prepare", label: "标准推理仿真", icon: FlaskConical, detail: "设计并校验实验方案" },
  { id: "doctor", label: "工作区检查", icon: Activity, detail: "诊断环境与可用场景" },
] as const;
const opened = ref(true);
const heading = ref<HTMLButtonElement>();
function toggle() {
  opened.value = !opened.value;
  if (opened.value) heading.value?.closest(".scroll")?.scrollTo?.({ top: 0 });
}
defineExpose({
  focus: () => heading.value?.focus({ preventScroll: true }),
  collapse: () => {
    opened.value = false;
  },
  expand: () => {
    opened.value = true;
  },
});
</script>

<template>
  <section class="shortcuts" aria-label="快捷提问">
    <button ref="heading" type="button" class="heading" :aria-expanded="opened" @click="toggle">
      快捷提问 <span :title="model">{{ model || "待连接模型" }}</span
      ><ChevronDown :size="16" />
    </button>
    <div v-show="opened">
      <p class="location">
        {{ page }} · {{ runId || "当前工作区" }}<span v-if="against"> 与 {{ against }}</span>
      </p>
      <button
        v-if="focus"
        class="selection"
        data-action="focus"
        type="button"
        :disabled="busy || !available"
        @click="emit('choose', { id: 'focus', label: '解读所选' + focus.kind })"
      >
        <ScanSearch :size="19" />
        <span
          ><strong>解读所选{{ focus.kind }}</strong
          ><small>{{ display(focus.label === focus.kind ? focus.pointer : focus.label) }}</small></span
        >
        <ArrowUpRight :size="15" />
      </button>
      <div class="choices">
        <button
          v-for="item in actions"
          :key="item.id"
          type="button"
          :data-action="item.id"
          :aria-label="item.label"
          :disabled="busy || !available || (locked && item.id === 'prepare')"
          @click="emit('choose', item)"
        >
          <span><component :is="item.icon" :size="18" /><ArrowUpRight :size="14" /></span>
          <strong>{{ item.label }}</strong
          ><small>{{ item.id === "compare" && against ? "按勾选顺序对比两次运行" : item.detail }}</small>
        </button>
      </div>
      <p v-if="!available" role="status">工作区暂不可用，请检查服务连接。</p>
      <p v-else-if="locked">探索任务进行中，暂时无法准备新实验。</p>
      <p v-else-if="!model">选择任务并连接模型，助手将调用工作区工具分析。</p>
    </div>
  </section>
</template>

<style scoped>
.shortcuts {
  padding-block: 12px;
  margin-top: -12px;
  margin-bottom: 6px;
  background: var(--panel);
  container-type: inline-size;
}
.shortcuts:has(.heading[aria-expanded="false"]) {
  position: sticky;
  top: 0;
  z-index: 1;
}
button {
  color: var(--ink);
  border: 0;
  background: none;
  text-align: left;
  padding: 0;
  cursor: pointer;
}
.heading,
.choices span {
  display: flex;
  align-items: center;
  gap: 8px;
}
.heading {
  width: 100%;
  font-size: 16px;
  font-weight: 650;
}
.heading span {
  margin-left: auto;
  color: var(--highlight);
  max-width: 55%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  font-weight: 500;
}
.heading[aria-expanded="false"] svg {
  transform: rotate(-90deg);
}
.selection {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 11px;
  width: 100%;
  padding: 12px 14px;
  margin-bottom: 10px;
  border-radius: 13px;
  color: var(--highlight);
  background: var(--tint);
  font-size: 14px;
}
.selection:enabled:hover {
  box-shadow: inset 0 0 0 1px var(--violet);
}
.selection small {
  display: block;
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.choices {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@container (min-width: 510px) {
  .choices {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.choices button {
  display: grid;
  gap: 5px;
  align-content: start;
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 14px 12px;
  background: linear-gradient(135deg, color-mix(in srgb, var(--tint) 40%, transparent), var(--panel));
  transition:
    background-color var(--motion-base),
    border-color var(--motion-base),
    transform var(--motion-base);
}
.choices span {
  color: var(--highlight);
  justify-content: space-between;
  margin-bottom: 7px;
}
.choices span svg:first-child {
  border-radius: 9px;
  padding: 6px;
  box-sizing: content-box;
  background: var(--tint);
}
.choices span svg:last-child {
  opacity: 0.5;
}
.choices strong {
  font-weight: 630;
  font-size: 14px;
}
.choices button:enabled:hover {
  color: var(--highlight);
  border-color: color-mix(in srgb, var(--violet) 52%, var(--line));
  background-color: var(--tint);
}
@media (prefers-reduced-motion: no-preference) {
  .choices button:enabled:hover {
    transform: translateY(-2px);
  }
}
p,
small {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
p {
  margin: 12px 0 0;
}
.location {
  margin: 6px 0 16px;
}
</style>
