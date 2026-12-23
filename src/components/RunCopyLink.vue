<script setup lang="ts">
import { SquareArrowOutUpRight } from "@lucide/vue";
import { useI18n } from "../i18n";

defineProps<{ runId: string }>();
const { t } = useI18n();
</script>

<template>
  <a
    class="button button--small button--primary run-copy-link"
    :href="'/experiment?copyRun=' + encodeURIComponent(runId)"
    target="_blank"
    rel="noopener"
  >
    <SquareArrowOutUpRight :size="14" />{{ t("新建副本") }}
  </a>
</template>

<style scoped>
.run-actions .run-copy-link.button {
  color: var(--on-accent);
  background: var(--accent);
  text-decoration: none;
  white-space: nowrap;
}
</style>
