<script setup lang="ts">
import { computed } from "vue";
import type { ApiRun } from "../contracts/bridge-api";
import { useI18n } from "../i18n";
import { runFailure } from "../lib/run-failure";

const props = defineProps<{ failure: Partial<ApiRun>; requestId?: string }>();
const { t } = useI18n();
const info = computed(() => runFailure(props.failure));
const diagnostics = computed(() => {
  const run = props.failure;
  const values = {
    run_id: run.run_id,
    request_id: props.requestId,
    failure_code: run.failure_code,
    cli_error_code: run.cli_error_code,
    exit_code: run.exit_code,
    finished_at: run.finished_at,
    cli_field_path: run.cli_field_path,
    cli_cause: run.cli_cause,
    cli_next_action: run.cli_next_action,
    error: run.error !== run.stderr_summary ? run.error : undefined,
    stderr_summary: run.stderr_summary,
  };
  return Object.entries(values).filter(([, value]) => value != null && value !== "");
});
</script>
<template>
  <div class="failure-details">
    <strong>{{ info.reason }}</strong>
    <p v-if="info.path">
      {{ t("字段路径") }} <code>{{ info.path }}</code>
    </p>
    <p v-if="info.action">{{ t("建议下一步") }} · {{ info.action }}</p>
    <code>{{ info.code || t("错误码未提供") }}</code>
    <details v-if="diagnostics.length">
      <summary>{{ t("运行诊断") }}</summary>
      <dl>
        <template v-for="[key, value] in diagnostics" :key="key">
          <dt>{{ key }}</dt>
          <dd>{{ value }}</dd>
        </template>
      </dl>
    </details>
  </div>
</template>
<style scoped>
.failure-details {
  display: grid;
  gap: 10px;
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.failure-details > code {
  color: var(--muted);
}
.failure-details p,
dd {
  margin: 0;
}
summary {
  width: fit-content;
  color: var(--accent-ink);
  cursor: pointer;
}
dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 14px;
  font: var(--text-sm)/1.5 var(--font-mono);
}
dt {
  color: var(--muted);
}
dd {
  white-space: pre-wrap;
}
.modal-card .failure-details {
  padding: 18px;
  max-height: 70vh;
  overflow: auto;
}
</style>
