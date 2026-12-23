<script setup lang="ts">
import { useId } from "vue";
import RunFailureDetails from "./RunFailureDetails.vue";
import type { RunListItem } from "../entities/dashboard/types";
import { useI18n } from "../i18n";

defineProps<{ runId: string | null; failure?: RunListItem | null }>();
const emit = defineEmits<{ configure: [] }>();
const { t } = useI18n();
const headingId = useId();
</script>

<template>
  <section
    class="panel overview-run-state"
    :class="{ 'overview-run-state--failed': failure }"
    :aria-labelledby="headingId"
  >
    <h2 :id="headingId">{{ t(failure ? "运行失败" : runId ? "此运行尚无报告" : "尚未载入运行报告") }}</h2>
    <RunFailureDetails v-if="failure" :failure="failure" />
    <p v-else>{{ runId ? t("{runId} 没有可显示的报告。", { runId }) : t("打开已有运行或配置新实验以查看报告。") }}</p>
    <button type="button" class="button button--primary" @click="emit('configure')">
      {{ t(failure ? "返回实验配置并重试" : "配置新实验") }}
    </button>
  </section>
</template>

<style scoped>
.overview-run-state {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 20px;
  overflow-wrap: anywhere;
}
.overview-run-state--failed {
  border-inline-start: 3px solid var(--danger);
}
.overview-run-state h2,
.overview-run-state p {
  margin: 0;
}
.overview-run-state button {
  width: fit-content;
  cursor: pointer;
}
</style>
