<script setup lang="ts">
import { computed } from "vue";
import type { WorkloadPreview } from "../../contracts/generated/bridge-contracts";
import { useI18n } from "../../i18n";
const props = defineProps<{ resource: WorkloadPreview["resource"]; locked: boolean }>();
const selection = defineModel<WorkloadPreview["hardware"]>();
const { t } = useI18n();
const specs = computed(() => props.resource.hardware_catalog ?? []);
function layout(value: string) {
  if (value === "default") {
    selection.value = undefined;
    return;
  }
  const first = selection.value?.devices[0] ?? specs.value[0].id;
  selection.value = {
    dtype: selection.value?.dtype ?? "bfloat16",
    reserve_gb: selection.value?.reserve_gb ?? 0,
    devices: value === "2" ? [first, selection.value?.devices[1] ?? first] : [first],
  };
}
function name(id: string) {
  return id.replace("nvidia-", "").replaceAll("-", " ").toUpperCase().replace("PCIE", "PCIe");
}
</script>
<template>
  <details>
    <summary>
      {{ t("设备与张量并行") }} ·
      {{ selection ? "TP " + selection.devices.length + " · " + selection.dtype : t("沿用示例配置") }}
    </summary>
    <fieldset class="dense-hardware" :disabled="locked" :aria-label="t('设备与张量并行')">
      <label
        >{{ t("参与设备") }}
        <select
          :value="selection?.devices.length ?? 'default'"
          @change="layout(($event.target as HTMLSelectElement).value)"
        >
          <option value="default">{{ t("沿用示例配置") }}</option>
          <option value="1">TP 1 · gpu0</option>
          <option value="2">TP 2 · gpu0 + gpu1</option>
        </select>
      </label>
      <template v-if="selection">
        <label
          >{{ t("计算精度") }}
          <select v-model="selection.dtype">
            <option value="float16">FP16</option>
            <option value="bfloat16">BF16</option>
          </select>
        </label>
        <label
          >{{ t("每卡预留显存（GB）") }}
          <select v-model="selection.reserve_gb">
            <option v-for="n in 17" :key="n" :value="n - 1">{{ n - 1 }}</option>
          </select>
        </label>
        <div class="endpoints">
          <label v-for="(id, i) in selection.devices" :key="i">
            gpu{{ i }} · Rank {{ i }}
            <select v-model="selection.devices[i]" :aria-label="'gpu' + i">
              <option v-for="spec in specs" :key="spec.id" :value="spec.id">{{ name(spec.id) }}</option>
            </select>
            <small v-for="spec in specs.filter((s) => s.id === id)" :key="spec.id">
              {{ spec[selection.dtype] }} TFLOPS · {{ spec.bandwidth_GBps }} GB/s
            </small>
          </label>
        </div>
        <p>
          {{
            t("峰值与带宽来自厂商规格。模拟复制带宽为 {copy} GB/s，启动开销为 {launch} ps，均为示例假设。", {
              copy: String(resource.copy_bandwidth_GBps),
              launch: String(resource.launch_overhead_ps),
            })
          }}
        </p>
      </template>
    </fieldset>
  </details>
</template>
<style scoped>
.dense-hardware {
  grid-column: 1/-1;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
  margin: 0;
  padding: 8px 0;
  border: 0;
}
summary {
  font-weight: 600;
  cursor: pointer;
}
label {
  display: grid;
  gap: 6px;
  flex: 1 1 160px;
}
select {
  width: 100%;
  padding: 8px;
  border-radius: 8px;
  background: var(--panel);
  color: inherit;
  border: 1px solid #94a3b866;
}
.endpoints {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  flex: 1 0 100%;
}
small,
p {
  color: var(--muted);
  margin: 0;
  line-height: 1.55;
}
</style>
