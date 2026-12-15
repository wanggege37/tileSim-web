<script setup lang="ts">
import { reportLabel } from "../../../lib/subsystem-labels";
import { ChevronDown, Layers3 } from "@lucide/vue";
import { computed } from "vue";
import ArtifactEvidenceLink from "../../../components/ArtifactEvidenceLink.vue";
import { useI18n } from "../../../i18n";
import type { CoverageGroup } from "../types";
import { coverageAvailabilityImpact, coverageFieldLabel, coverageGroupLabel } from "../display";
import AvailabilityBadge from "./AvailabilityBadge.vue";
import CoverageListTable from "./CoverageListTable.vue";

const props = defineProps<{ title: string; description?: string; groups: CoverageGroup[] }>();
const { t } = useI18n();
const coverageStats = computed(() => {
  const items = props.groups.flatMap((group) => [
    ...group.fields.map((field) => field.availability),
    ...group.lists.flatMap((list) =>
      list.records.length
        ? list.records.flatMap((record) => record.cells.map((cell) => cell.availability))
        : [list.availability],
    ),
  ]);
  return {
    total: items.length,
    available: items.filter((availability) => availability === "available").length,
  };
});

function groupImpact(group: CoverageGroup) {
  return coverageAvailabilityImpact(group.availability);
}
</script>

<template>
  <details class="panel coverage-panel" data-help-anchor="report-coverage">
    <summary class="panel-header">
      <div>
        <p class="section-kicker">{{ t("数据完整度") }}</p>
        <h2>{{ t(props.title) }}</h2>
        <p v-if="props.description">{{ t(props.description) }}</p>
      </div>
      <span class="coverage-panel__count">
        <Layers3 :size="15" />{{
          t("{available}/{total} 项信息可用", {
            available: coverageStats.available,
            total: coverageStats.total,
          })
        }}
      </span>
      <ChevronDown :size="17" />
    </summary>

    <div class="coverage-panel__body">
      <section v-for="group in props.groups" :key="group.key" class="coverage-group" :data-coverage-group="group.key">
        <header class="coverage-group__header">
          <div>
            <h3>{{ coverageGroupLabel(group.title) }}</h3>
            <p v-if="group.availability !== 'available'">{{ groupImpact(group) }}</p>
          </div>
          <AvailabilityBadge v-if="group.availability !== 'available'" :availability="group.availability" compact />
        </header>

        <dl v-if="group.fields.length" class="coverage-fields">
          <div v-for="item in group.fields" :key="item.key" class="coverage-field">
            <dt>{{ coverageFieldLabel(item.label) }}</dt>
            <dd>
              <template v-if="item.text !== null">
                <code v-if="!item.fact" class="coverage-field__value">{{ reportLabel(item.text) }}</code>
                <output v-else class="coverage-field__fact">{{ reportLabel(item.text) }}</output>
              </template>
              <AvailabilityBadge v-else :availability="item.availability" compact />
            </dd>
          </div>
        </dl>

        <CoverageListTable v-for="list in group.lists" :key="list.key" :list="list" />

        <details class="coverage-diagnostics">
          <summary>{{ t("查看技术详情") }}</summary>
          <p v-if="group.description" class="coverage-diagnostics__note">{{ t(group.description) }}</p>
          <dl v-if="group.fields.length" class="coverage-diagnostics__fields">
            <div v-for="item in group.fields" :key="`${group.key}-${item.key}`">
              <dt>
                <code>{{ item.label }}</code>
              </dt>
              <dd>
                <code v-if="item.text !== null">{{ reportLabel(item.text) }}</code>
                <AvailabilityBadge v-else :availability="item.availability" compact />
                <ArtifactEvidenceLink v-for="path in item.sourcePaths" :key="path" :source-path="path" />
              </dd>
            </div>
          </dl>
          <div v-for="list in group.lists" :key="`${group.key}-${list.key}-source`" class="coverage-diagnostics__list">
            <code>{{ list.title }}</code>
            <code v-for="column in list.columns" :key="`${list.key}-${column.key}`">{{ column.label }}</code>
            <span v-if="list.emptyNote">{{ t(list.emptyNote) }}</span>
            <ArtifactEvidenceLink v-for="path in list.sourcePaths" :key="path" :source-path="path" />
          </div>
        </details>
      </section>
    </div>
  </details>
</template>

<style scoped>
.coverage-panel {
  min-width: 0;
}
.coverage-panel__count {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font: var(--text-xs) var(--font-mono);
}
.coverage-panel__body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 12px 16px 16px;
  min-width: 0;
}
.coverage-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.coverage-group__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.coverage-group__header h3 {
  margin: 0;
  font: 650 var(--text-sm) var(--font-sans);
}
.coverage-group__header p {
  margin: 4px 0 0;
  max-width: 72ch;
  color: var(--muted);
  font-size: var(--text-xs);
}
.coverage-fields {
  display: grid;
  grid-template-columns: minmax(180px, 320px) minmax(0, 1fr);
  gap: 4px 16px;
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-subtle);
}
.coverage-field {
  display: contents;
}
.coverage-field dt {
  min-width: 0;
}
.coverage-field dt {
  font: 600 var(--text-xs) var(--font-sans);
}
.coverage-field dd {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0;
  min-width: 0;
}
.coverage-field__value {
  font: var(--text-xs) var(--font-mono);
  overflow-wrap: anywhere;
}
.coverage-field__fact {
  font: 650 var(--text-xs) var(--font-sans);
}
.coverage-field__source {
  display: inline-flex;
}
.coverage-diagnostics {
  margin-top: 2px;
  border-top: 1px solid var(--line);
  padding-top: 8px;
}
.coverage-diagnostics summary {
  color: var(--muted);
  cursor: pointer;
  font-size: var(--text-xs);
}
.coverage-diagnostics__note {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: var(--text-xs);
}
.coverage-diagnostics__fields {
  display: grid;
  gap: 4px 12px;
  margin: 8px 0 0;
}
.coverage-diagnostics__fields > div {
  display: grid;
  grid-template-columns: minmax(180px, 0.45fr) minmax(0, 1fr);
  gap: 8px;
  align-items: start;
}
.coverage-diagnostics__fields dt,
.coverage-diagnostics__fields dd {
  min-width: 0;
  margin: 0;
}
.coverage-diagnostics__fields code,
.coverage-diagnostics__list code {
  overflow-wrap: anywhere;
  font: var(--text-xs) var(--font-mono);
}
.coverage-diagnostics__fields dd,
.coverage-diagnostics__list {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.coverage-diagnostics__list {
  margin-top: 8px;
}
</style>
