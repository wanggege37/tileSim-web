<script setup lang="ts">
import { computed, ref } from "vue";
import { ArrowUpRight, GitCompareArrows } from "@lucide/vue";
import type { AssistantEvidence } from "../../lib/api/assistant";
import { formatDate, statusLabel } from "../../lib/format.js";
import { display } from "./display";
import type { AssistantPreset } from "./types";
import AssistantReport from "./AssistantReport.vue";

const props = defineProps<{
  action: AssistantPreset["id"];
  evidence: AssistantEvidence;
  busy: boolean;
  locked: boolean;
}>();
const emit = defineEmits<{ summarize: [id: string]; compare: [id: string, against: string] }>();
const completed = computed(() => props.evidence.recent?.filter((row) => row.status === "completed") ?? []);
const selection = ref<string[]>([]);
const pair = computed(() =>
  [0, 1].map((index) => selection.value[index] || props.evidence.reports?.[index]?.run_id || ""),
);
const checks = computed(() => {
  const data = props.evidence.checks;
  return data
    ? [
        { name: "接口版本", ready: data.api_compatible, yes: "兼容", no: "不兼容" },
        { name: "参数与报告契约", ready: data.schema_current, yes: "一致", no: "版本不一致" },
        { name: "仿真服务", ready: data.execution_ready, yes: "已就绪", no: "暂不可用" },
      ]
    : [];
});
</script>

<template>
  <template v-if="action === 'doctor'">
    <div v-for="check in checks" :key="check.name" class="row">
      {{ check.name }}<strong :class="{ warn: !check.ready }">{{ check.ready ? check.yes : check.no }}</strong>
    </div>
  </template>
  <template v-else-if="action === 'recent'">
    <button
      v-for="run in evidence.recent?.slice(0, 5)"
      :key="run.run_id"
      class="row"
      :disabled="busy"
      :title="'让模型解读 ' + run.run_id"
      @click="emit('summarize', run.run_id)"
    >
      <span
        >{{ display(run.run_name || run.run_id)
        }}<small>{{ formatDate(run.created_at) }} · {{ statusLabel(run.status) }}</small></span
      >
      <ArrowUpRight :size="16" />
    </button>
  </template>
  <template v-else-if="evidence.reports?.length">
    <AssistantReport :runs="evidence.reports" :tail="action === 'tail'" :locked="locked" />
    <details v-if="action === 'compare' && completed.length > 2">
      <summary>选择其他运行对比</summary>
      <label v-for="(name, index) in ['A', 'B']" :key="name"
        >{{ name }}
        <select
          :value="pair[index]"
          :aria-label="'运行 ' + name"
          :disabled="busy"
          @change="selection[index] = ($event.target as HTMLSelectElement).value"
        >
          <option
            v-for="run in completed"
            :key="run.run_id"
            :value="run.run_id"
            :disabled="run.run_id === pair[1 - index]"
          >
            {{ display(run.run_name || run.scenario_id || "运行") }} · {{ run.run_id }}
          </option>
        </select>
      </label>
      <button
        class="compare"
        :disabled="
          busy ||
          !pair[0] ||
          !pair[1] ||
          pair[0] === pair[1] ||
          pair.every((id, i) => id === evidence.reports?.[i].run_id)
        "
        @click="emit('compare', pair[0], pair[1])"
      >
        <GitCompareArrows :size="15" />让模型对比所选运行
      </button>
    </details>
  </template>
</template>

<style scoped>
button,
select,
summary {
  cursor: pointer;
}
.row,
.compare,
label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 0;
  font-size: 13px;
}
.row,
.compare {
  text-align: left;
  background: none;
  border: 0;
  color: var(--ink);
}
.row {
  justify-content: space-between;
  border-bottom: 1px solid var(--line);
}
.row span {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
small {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: 12px;
}
strong,
.compare,
summary,
button:enabled:hover {
  color: var(--highlight);
}
.warn {
  color: var(--danger-ink);
}
summary {
  font-size: 13px;
}
select {
  flex: 1;
  min-width: 0;
  text-overflow: ellipsis;
  padding: 8px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--ink);
  font-size: 12px;
}
</style>
