<script setup lang="ts">
import type { WorkloadPreview } from "../../contracts/generated/bridge-contracts";
import { useI18n } from "../../i18n";
type Plan = NonNullable<WorkloadPreview["recovery"]>;
const props = defineProps<{ profile: NonNullable<WorkloadPreview["resource"]["recovery_profile"]>; locked: boolean }>();
const plan = defineModel<Plan>();
const { t } = useI18n();
const options = {
  retain: "暂停并保留 KV",
  recompute: "释放 KV 并原地重算",
  first: "热备接管 · 立即就绪",
  retry: "热备接管 · 延迟就绪",
};
function choose(mode: Plan["mode"] | "") {
  if (!mode) {
    plan.value = undefined;
    return;
  }
  plan.value = {
    mode,
    request_id: plan.value?.request_id ?? props.profile.requests[0],
    after_output_tokens: plan.value?.after_output_tokens ?? 1,
    ...(["first", "retry"].includes(mode)
      ? { failed_device: plan.value?.failed_device ?? props.profile.participants[1] }
      : {}),
  };
}
</script>
<template>
  <details class="recovery-plan">
    <summary>{{ t("请求恢复计划") }} · {{ plan ? t(options[plan.mode]) : t("不中断") }}</summary>
    <fieldset :disabled="locked" :aria-label="t('请求恢复计划')">
      <label
        >{{ t("恢复方式") }}
        <select :value="plan?.mode ?? ''" @change="choose(($event.target as HTMLSelectElement).value as Plan['mode'])">
          <option value="">{{ t("不中断") }}</option>
          <option v-for="(label, key) in options" :key="key" :value="key">{{ t(label) }}</option>
        </select>
      </label>
      <template v-if="plan">
        <label
          >{{ t("触发请求")
          }}<select v-model="plan.request_id">
            <option v-for="id in profile.requests" :key="id">{{ id }}</option>
          </select></label
        >
        <label
          >{{ t("中断前已输出 Token 数")
          }}<select v-model="plan.after_output_tokens">
            <option v-for="n in profile.checkpoints" :key="n" :value="n">{{ n }}</option>
          </select></label
        >
        <label v-if="plan.failed_device"
          >{{ t("失联设备")
          }}<select v-model="plan.failed_device">
            <option v-for="id in profile.participants" :key="id">{{ id }}</option>
          </select></label
        >
      </template>
    </fieldset>
    <p v-if="plan?.failed_device">
      {{
        t("同批请求 {ids} 一起暂停。{spare} 已预装同型号设备的权重分片，接管后整组重算 KV。", {
          ids: profile.requests.join(", "),
          spare: profile.standby_device,
        })
      }}
    </p>
    <p v-else-if="plan">
      {{ t("仅暂停 {id}，{delay} ps 后允许重新调度。", { id: plan.request_id, delay: String(profile.pause_ps) }) }}
    </p>
    <p v-else>{{ t("两个请求各输出 3 个 Token，可先运行无中断对照。") }}</p>
    <p v-if="plan?.failed_device">
      {{
        t(
          "检测 {detect} ps，每次尝试 {attempt} ps，重试间隔 {backoff} ps，最多 {count} 次。备用卡在 {ready} ps 就绪，截止时间为 {timeout} ps。",
          {
            detect: String(profile.detection_ps),
            attempt: String(profile.attempt_ps),
            backoff: String(profile.backoff_ps),
            count: String(profile.max_attempts),
            ready: String(plan.mode === "first" ? 0 : profile.timeout_ps),
            timeout: String(profile.timeout_ps),
          },
        )
      }}
    </p>
  </details>
</template>
<style scoped>
.recovery-plan {
  flex: 1 0 100%;
  min-width: 0;
}
summary {
  cursor: pointer;
  font-weight: 600;
  scroll-margin-block-start: 84px;
}
fieldset {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
  border: 0;
  margin: 0;
  padding: 12px 0 4px;
}
label {
  display: grid;
  gap: 6px;
  flex: 1 1 155px;
  min-width: 0;
}
label:first-child {
  flex-basis: 230px;
}
select {
  width: 100%;
  padding: 8px;
  border: 1px solid #94a3b866;
  border-radius: 8px;
  background: var(--panel);
  color: inherit;
}
p {
  color: var(--muted);
  line-height: 1.55;
  margin: 6px 0 0;
}
</style>
