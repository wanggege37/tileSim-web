<script setup lang="ts">
import { ref } from "vue";
import { Copy, LoaderCircle } from "@lucide/vue";
import { useI18n } from "../i18n";
import ModalDialog from "./ModalDialog.vue";
import { copyConfigText, fetchSharedConfig } from "../features/run-history";
import { useDashboard } from "../store/dashboard";
const props = defineProps<{ runId: string; compact?: boolean }>();
const { t } = useI18n();
const { state, notify } = useDashboard();
const pending = ref(false);
const manual = ref("");
async function copy() {
  if (pending.value) return;
  pending.value = true;
  try {
    const request = await fetchSharedConfig(
      props.runId,
      state.bridge.manifest?.schema_set_revision || "",
      JSON.stringify(state.bridge.identity || {}),
    );
    const text = JSON.stringify(request, null, 2);
    if (await copyConfigText(text)) notify(t("已复制实验配置"), "positive");
    else manual.value = text;
  } catch (error) {
    notify(error instanceof Error ? error.message : t("无法读取实验配置"), "danger");
  } finally {
    pending.value = false;
  }
}
</script>
<template>
  <button
    type="button"
    :class="compact ? 'icon-button' : 'button button--secondary button--small'"
    :disabled="pending"
    :title="t('复制配置')"
    :aria-label="t('复制配置')"
    @click="copy"
  >
    <LoaderCircle v-if="pending" class="spin" :size="15" /><Copy v-else :size="15" /><span v-if="!compact">{{
      t("复制配置")
    }}</span>
  </button>
  <ModalDialog v-if="manual" :open="true" :title="t('复制配置')" @close="manual = ''">
    <div class="manual-copy">
      <p>{{ t("浏览器未允许自动复制，请选中下方配置后按 Ctrl+C。") }}</p>
      <textarea
        readonly
        :aria-label="t('实验配置')"
        :value="manual"
        @focus="($event.target as HTMLTextAreaElement).select()"
      ></textarea>
    </div>
  </ModalDialog>
</template>
<style scoped>
.manual-copy {
  padding: 16px;
  text-align: left;
}
textarea {
  width: 100%;
  height: 46vh;
  font: var(--text-sm) var(--font-mono);
}
</style>
