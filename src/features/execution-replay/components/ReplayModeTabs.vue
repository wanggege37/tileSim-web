<script setup lang="ts">
import { replayModeDefinitions, type ReplayMode } from "../model/modes";

defineProps<{ modelValue: ReplayMode }>();
const emit = defineEmits<{ "update:modelValue": [mode: ReplayMode] }>();
function navigate(event: KeyboardEvent, index: number) {
  const count = replayModeDefinitions.length;
  const positions: Record<string, number> = {
    ArrowLeft: (index + count - 1) % count,
    ArrowRight: (index + 1) % count,
    Home: 0,
    End: count - 1,
  };
  const next = positions[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const button = event.currentTarget as HTMLButtonElement;
  button.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  emit("update:modelValue", replayModeDefinitions[next].key);
}
</script>

<template>
  <div
    role="tablist"
    class="replay-mode-tabs"
    :style="{ '--modes': replayModeDefinitions.length }"
    aria-label="回放视图模式"
    data-help-anchor="replay-modes"
  >
    <button
      v-for="(mode, index) in replayModeDefinitions"
      :key="mode.key"
      type="button"
      class="replay-mode-tabs__tab"
      :class="{ 'is-active': modelValue === mode.key }"
      :aria-selected="modelValue === mode.key"
      role="tab"
      :tabindex="modelValue === mode.key ? 0 : -1"
      :title="mode.description"
      @keydown="navigate($event, index)"
      @click="emit('update:modelValue', mode.key)"
    >
      <strong>{{ mode.label }}</strong>
    </button>
    <span
      aria-hidden="true"
      class="replay-mode-tabs__indicator"
      :style="{
        transform: 'translateX(' + replayModeDefinitions.findIndex((mode) => mode.key === modelValue) * 100 + '%)',
      }"
    ></span>
  </div>
</template>

<style scoped>
.replay-mode-tabs {
  display: grid;
  grid-template-columns: repeat(var(--modes), minmax(0, 1fr));
  position: relative;
  margin: 6px 20px 10px;
  max-width: 422px;
  background: var(--surface-muted);
  border: 1px solid var(--line);
  border-radius: 12px;
  isolation: isolate;
}
.replay-mode-tabs__indicator {
  position: absolute;
  inset: 0 auto 0 0;
  width: calc(100% / var(--modes));
  z-index: -1;
  transition: transform var(--motion-panel) cubic-bezier(0.16, 1, 0.3, 1);
}
.replay-mode-tabs__indicator::before {
  content: "";
  display: block;
  position: absolute;
  inset: 3px;
  border-radius: 9px;
  background: var(--surface);
  box-shadow: 0 1px 5px rgb(20 46 75 / 12%);
}
.replay-mode-tabs__tab {
  padding: 11px 2px;
  border: 0;
  border-radius: 10px;
  color: var(--ink-soft);
  font-size: clamp(11px, 2.8vw, 13px);
  background: transparent;
  cursor: pointer;
}
.replay-mode-tabs__tab:is(:hover, :focus-visible, .is-active) {
  color: var(--accent-hover);
}
</style>
