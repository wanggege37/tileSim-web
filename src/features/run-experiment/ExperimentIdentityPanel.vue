<script setup>
import { useI18n } from "../../i18n";
import InlineHelp from "../../components/InlineHelp.vue";
import SelectMenu from "../../components/SelectMenu.vue";
const form = defineModel("form", { type: Object, required: true });
const workloadMode = defineModel("workloadMode", { type: Boolean, default: false });
const props = defineProps({
  workloads: Boolean,
  surface: { type: Object, required: true },
  fieldPath: { type: String, default: "" },
  compact: { type: Boolean, default: false },
});
const { t } = useI18n();
</script>

<template>
  <article class="panel form-section experiment-identity-panel">
    <div class="form-grid form-grid--identity">
      <label class="field field--wide">
        <span
          >{{ t("实验名称") }} <small>{{ t("可选") }}</small></span
        >
        <input
          v-model="form.run_name"
          maxlength="80"
          :aria-invalid="fieldPath === '/run_name'"
          :placeholder="props.compact ? undefined : t('例如：FIFO · batch 1 · 同时到达')"
        />
      </label>
      <label class="field">
        <span
          >{{ t("受控场景")
          }}<InlineHelp
            v-if="form.scenario_id === 'dense_des_package'"
            :text="t('此拓扑仅用于经验证的 Trace package；逐请求归因还需要 dense DES、设备和网络证据。')"
        /></span>
        <SelectMenu
          :model-value="workloadMode ? 'registered-workload' : form.scenario_id"
          :aria-invalid="fieldPath === '/scenario_id'"
          :options="[
            ...surface.scenarios.map((scenario) => ({ value: scenario.value, label: t(scenario.label) })),
            ...(props.workloads ? [{ value: 'registered-workload', label: t('已登记工作负载') }] : []),
          ]"
          @update:model-value="
            (value) => {
              workloadMode = value === 'registered-workload';
              if (!workloadMode) form.scenario_id = value;
            }
          "
        />
      </label>
      <label v-if="!workloadMode" class="field">
        <span
          >{{ t("请求精度")
          }}<InlineHelp v-if="!props.compact" :text="t('以运行后的验证报告为准')" :label="t('查看请求精度说明')"
        /></span>
        <SelectMenu
          v-model="form.fidelity_policy"
          :aria-invalid="fieldPath === '/fidelity_policy'"
          :options="surface.fidelityPolicies.map((fidelity) => ({ value: fidelity, label: fidelity }))"
        />
      </label>
      <label v-if="!workloadMode" class="field">
        <span
          >{{ t("GPU 参与方式")
          }}<InlineHelp v-if="!props.compact" :text="t('真实网络观测仅作为证据')" :label="t('查看 GPU 参与说明')"
        /></span>
        <SelectMenu
          v-model="form.gpu_participation_mode"
          :aria-invalid="fieldPath === '/gpu_participation_mode'"
          :options="surface.gpuParticipationModes.map((gpuMode) => ({ value: gpuMode, label: gpuMode }))"
        />
      </label>
    </div>
  </article>
</template>
