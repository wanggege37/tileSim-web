<script setup lang="ts">
import { ChevronDown, type LucideIcon } from "@lucide/vue";

defineProps<{ title: string; icon: LucideIcon }>();
</script>

<template>
  <summary class="disclosure-summary">
    <component :is="icon" class="disclosure-summary__icon" :size="19" aria-hidden="true" />
    <h2>{{ title }}<slot name="help" /></h2>
    <span v-if="$slots.default" class="disclosure-summary__state"><slot /></span>
    <ChevronDown class="disclosure-summary__chevron" :size="18" aria-hidden="true" />
  </summary>
</template>

<style scoped>
.disclosure-summary {
  display: grid;
  grid-template-columns: auto minmax(min-content, 1fr) auto auto;
  align-items: center;
  gap: 6px 14px;
  min-height: 68px;
  padding: 14px 22px;
  cursor: pointer;
  list-style: none;
  color: var(--ink);
}
.disclosure-summary::-webkit-details-marker {
  display: none;
}
.disclosure-summary:hover,
details[open] > .disclosure-summary {
  background: var(--surface-subtle);
}
.disclosure-summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -3px;
}
.disclosure-summary__icon {
  box-sizing: content-box;
  padding: 8px;
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: 10px;
}
h2 {
  display: flex;
  align-items: center;
  margin: 0;
  font-size: 15px;
  font-weight: 620;
  line-height: 1.5;
}
.disclosure-summary__state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 5px 14px;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.disclosure-summary__chevron {
  grid-column: -2;
  margin-left: 4px;
  color: var(--muted);
  transition: transform var(--motion-disclosure) var(--ease-emphasized);
}
details[open] > .disclosure-summary .disclosure-summary__chevron {
  transform: rotate(180deg);
  color: var(--accent-ink);
}
@container (max-width: 740px) {
  .disclosure-summary {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 4px 12px;
    padding-inline: 16px;
  }
  .disclosure-summary__state {
    grid-column: 2;
    justify-content: flex-start;
  }
  .disclosure-summary__icon,
  h2:has(+ .disclosure-summary__chevron),
  .disclosure-summary__chevron {
    grid-row: 1 / 3;
  }
}
</style>
