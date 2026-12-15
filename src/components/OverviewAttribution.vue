<script setup lang="ts">
import { computed, ref } from "vue";
import { ChartPie } from "@lucide/vue";
import { useI18n } from "../i18n";
import { reportLabel, subsystemLabel } from "../lib/subsystem-labels";
import { formatPercent } from "../lib/format";
import type { AttributionItem } from "../contracts/report-model";
import InlineHelp from "./InlineHelp.vue";

const props = defineProps<{ entries: AttributionItem[]; subject?: string }>();
const { t } = useI18n();
const selected = ref(0);
const selectedIndex = computed(() => (props.entries[selected.value] ? selected.value : 0));
const current = computed(() => props.entries[selectedIndex.value]);
function label(entry: AttributionItem) {
  return reportLabel(entry.component_code) || subsystemLabel(entry.subsystem);
}
function shareText(value?: number) {
  if (value != null && value > 0 && value < 0.0001) return "<0.01%";
  if (value != null && value < 1 && value > 0.9999) return ">99.99%";
  return formatPercent(value, 2);
}
// Each arc uses the report's absolute share. Missing or overlapping shares
// get a single-item gauge so no contribution is trimmed or redistributed.
const arcs = computed(() => {
  const segments = [];
  let start = 0;
  for (const [index, entry] of props.entries.entries()) {
    const share = entry.share;
    if (share == null || !Number.isFinite(share) || share < 0 || start + share > 1.000001) {
      const active = current.value?.share;
      return active != null && active > 0 && active <= 1 ? [{ index: selectedIndex.value, start: 0, end: active }] : [];
    }
    if (share > 0) segments.push({ index, start, end: start + share });
    start += share;
  }
  return segments;
});
const ring = computed(() => {
  const stops = arcs.value.map(({ index, start, end }) => {
    const gap = Math.min((end - start) * 0.04, 0.005);
    const series = `var(--series-${index + 1})`;
    const color =
      index === selectedIndex.value ? series : `color-mix(in srgb, ${series} var(--arc-strength, 100%), var(--panel))`;
    return `transparent ${start}turn, ${color} ${start + gap}turn ${end - gap}turn, transparent ${end}turn`;
  });
  return stops.length ? `conic-gradient(${stops.join(", ")})` : "none";
});
</script>

<template>
  <article class="attribution-preview">
    <header class="overview-chart-heading">
      <h2>
        <ChartPie :size="18" />{{ t("尾延迟归因")
        }}<InlineHelp
          placement="center"
          :text="
            t('按报告顺序展示前 {count} 个贡献项，保留原始份额。选择贡献项可查看对应模块。', { count: entries.length })
          "
        />
      </h2>
      <code v-if="subject" :title="subject">{{ subject }}</code>
    </header>
    <div v-if="current" class="attribution-content">
      <div class="attribution-ring" :style="{ '--arcs': ring }" aria-live="polite">
        <div :key="selectedIndex">
          <strong>{{ shareText(current.share) }}</strong>
          <span>{{ current.subsystem ? subsystemLabel(current.subsystem) : label(current) }}</span>
        </div>
      </div>
      <div class="attribution-key" role="group" :aria-label="t('报告贡献项')">
        <button
          v-for="(entry, index) in entries"
          :key="index"
          type="button"
          :aria-pressed="selectedIndex === index"
          :title="
            [subsystemLabel(entry.subsystem), label(entry), reportLabel(entry.detail)].filter(Boolean).join(' · ')
          "
          @click="selected = index"
        >
          <i :style="{ background: 'var(--series-' + (index + 1) + ')' }" aria-hidden="true"></i>
          <span>{{ label(entry) }}</span
          ><strong>{{ shareText(entry.share) }}</strong>
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
.attribution-preview {
  --series-1: #5265f6;
  --series-2: #21bba6;
  --series-3: #ffad52;
  --series-4: #a88af8;
  --series-5: #58b4ef;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}
.attribution-content {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(118px, 40%) minmax(0, 1fr);
  align-items: center;
  gap: clamp(12px, 5cqi, 42px);
  margin-top: 16px;
}
.attribution-content:has(.attribution-key:is(:hover, :focus-within)) {
  --arc-strength: 45%;
}
.attribution-ring {
  position: relative;
  width: min(100%, 168px);
  aspect-ratio: 1;
  justify-self: center;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--surface-muted);
  font-variant-numeric: tabular-nums;
}
.attribution-ring::before,
.attribution-ring::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--arcs);
}
.attribution-ring::before {
  animation: reveal-arcs var(--motion-enter) var(--ease-emphasized) backwards;
}
.attribution-ring::after {
  inset: 12%;
  background: var(--panel);
}
.attribution-ring div {
  z-index: 1;
  display: grid;
  text-align: center;
  max-width: 70%;
  animation: reading-in var(--motion-slow) var(--ease-emphasized);
}
.attribution-ring strong {
  font: 650 clamp(18px, 5cqi, 27px)/1.25 var(--font-sans);
  letter-spacing: -0.04em;
}
.attribution-ring span {
  color: var(--muted);
  margin-top: 3px;
  font: 500 12px/1.3 var(--font-sans);
  text-wrap: balance;
}
.attribution-key {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.attribution-key button {
  display: grid;
  grid-template-columns: 9px 1fr auto;
  align-items: center;
  gap: 10px;
  background: none;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  font: 500 13px/1.4 var(--font-sans);
  cursor: pointer;
  text-align: left;
  color: var(--ink-soft);
  transition: background var(--motion-fast) ease;
}
.attribution-key button[aria-pressed="true"],
.attribution-key button:hover {
  background: var(--surface-muted);
}
.attribution-key button i {
  width: 9px;
  height: 9px;
  border-radius: 3px;
}
.attribution-key button span {
  overflow-wrap: anywhere;
}
.attribution-key button strong {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
@keyframes reveal-arcs {
  from {
    opacity: 0;
    transform: scale(0.88);
  }
}
@keyframes reading-in {
  from {
    opacity: 0;
    transform: translateY(5px);
  }
}
@container (max-width: 365px) {
  .attribution-content {
    grid-template-columns: 112px 1fr;
    gap: 8px;
  }
  .attribution-key button {
    gap: 6px;
    padding: 7px 4px;
  }
  .attribution-ring strong {
    font-size: 16px;
  }
}
@container (max-width: 285px) {
  .attribution-content {
    grid-template-columns: 1fr;
  }
  .attribution-ring {
    max-width: 125px;
  }
}
</style>
