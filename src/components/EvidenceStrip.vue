<script setup lang="ts">
import { Beaker, ChevronDown, ChevronRight } from "@lucide/vue";
import StatusPill from "./StatusPill.vue";
import { reportLabel } from "../lib/subsystem-labels";
import { bundleIdentity } from "../lib/reports";
import { useDashboard } from "../store/dashboard";
import { useI18n } from "../i18n";

defineProps<{ compact?: boolean }>();
const { state, evidence, runSummary } = useDashboard();
const { t } = useI18n();
</script>

<template>
  <section class="evidence-strip" :class="{ 'evidence-strip--compact': compact }" :aria-label="t('当前报告上下文')">
    <div v-if="!compact" class="evidence-identity">
      <Beaker :size="18" />
      <div>
        <small>{{ t("当前实验") }}</small
        ><strong>{{ state.isDemo ? t("示例数据 · 未执行") : state.runName }}</strong>
      </div>
    </div>
    <component :is="compact ? 'div' : 'details'" :class="{ 'evidence-technical-disclosure': !compact }">
      <summary v-if="!compact">{{ t("技术边界") }}<ChevronDown :size="15" /></summary>
      <div class="evidence-technical-content">
        <code>{{ reportLabel(bundleIdentity(state.bundle)) }}</code>
        <div class="evidence-path">
          <span>{{ reportLabel(runSummary.range_label) || t("边界未知") }}</span
          ><ChevronRight :size="14" /><span>{{ reportLabel(runSummary.host_path) || t("宿主未知") }}</span>
        </div>
        <div class="evidence-tags">
          <StatusPill :value="evidence.sourceMode" />
          <StatusPill :value="evidence.calibration" />
          <StatusPill :value="evidence.claimScope" />
        </div>
      </div>
    </component>
  </section>
</template>
