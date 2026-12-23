<script setup lang="ts">
import type { WorkloadCatalog } from "../contracts/generated/bridge-contracts";
import { useI18n } from "../i18n";

defineProps<{ resource: WorkloadCatalog["items"][number] }>();
const { t } = useI18n();
const sources = {
  workload: "工作负载文件",
  synthetic: "按配置生成请求",
  package: "已封装的合成 Trace",
  canonical: "标准化记录转换",
  empirical: "合成长度对采样",
};
</script>
<template>
  <span class="workload-source">
    {{ t(sources[resource.kind ?? "workload"]) }}
    <template v-if="resource.delivery_profile"> · {{ t("含客户端流式交付预测") }}</template>
    <template v-if="resource.scenario"> · {{ resource.scenario }}</template>
    <template v-if="resource.eligible_records"> · {{ t("可选样本数") }} {{ resource.eligible_records }}</template>
    <template v-if="resource.seed != null"> · {{ t("生成种子") }} {{ resource.seed }}</template>
    <template v-if="resource.physical_run_id">
      · {{ t("物理运行 ID") }} <code :title="resource.physical_run_id">{{ resource.physical_run_id }}</code>
    </template>
  </span>
</template>
<style scoped>
.workload-source code {
  display: inline-block;
  max-width: 21ch;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: bottom;
  white-space: nowrap;
}
</style>
