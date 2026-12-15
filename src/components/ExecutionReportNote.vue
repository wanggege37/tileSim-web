<script setup lang="ts">
import { reportLabel } from "../lib/subsystem-labels";
import { computed } from "vue";
import { useI18n } from "../i18n";
import { backendExplanationPresentation } from "../features/execution-inspector";

const props = defineProps<{ value?: string | null }>();
const { t } = useI18n();
const note = computed(() => (props.value?.trim() ? backendExplanationPresentation(props.value) : null));
</script>

<template>
  <div v-if="note" class="execution-report-note">
    <p>{{ note.text }}</p>
    <details
      v-if="note.mapped && note.raw && note.raw !== note.text && reportLabel(note.raw) === note.raw"
      :key="note.raw"
      class="execution-note-original"
    >
      <summary>{{ t("后端原文") }}</summary>
      <p>{{ note.raw }}</p>
    </details>
  </div>
</template>
