<script setup lang="ts">
import { ref } from "vue";
import { useAgentExplorationActionMutation } from "../queries";
import { useExplorationLock } from "../exploration-lock";
import { cancelExplorationLifecycle } from "../lifecycle";
import type { ExplorationDetail } from "../types";
import AgentExplorationProgress from "./AgentExplorationProgress.vue";

const props = defineProps<{ detail: ExplorationDetail }>();
const lock = useExplorationLock();
const pause = useAgentExplorationActionMutation("pause");
const resume = useAgentExplorationActionMutation("resume");
const cancel = useAgentExplorationActionMutation("cancel");
const status = ref("");
async function stop() {
  if (cancel.isPending.value) return;
  const result = await cancelExplorationLifecycle({
    sessionId: props.detail.session.session_id,
    cancel: (id) => cancel.mutateAsync(id),
    unlock: lock.unlock,
    setStatus: (message) => (status.value = message),
  });
  if (!result) status.value = "停止失败，请重试。";
}
</script>

<template>
  <section class="active-exploration">
    <AgentExplorationProgress
      :detail="detail"
      @pause="pause.mutate(detail.session.session_id)"
      @resume="resume.mutate(detail.session.session_id)"
      @cancel="stop"
    />
    <p v-if="status || lock.expired.value" role="status">{{ status || "页面上下文已过期，页面仍保持锁定" }}</p>
  </section>
</template>

<style scoped>
.active-exploration {
  padding: 14px 18px;
  font-size: 13px;
  border-bottom: 1px solid var(--line);
}
</style>
