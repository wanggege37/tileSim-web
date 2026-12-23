<script setup lang="ts">
import { engineTimeline, deliveryIndex } from "../model/request-timeline";
import { reportLabel } from "../../../lib/subsystem-labels";
import { computed, ref, watch } from "vue";
import ArtifactEvidenceLink from "../../../components/ArtifactEvidenceLink.vue";
import InlineHelp from "../../../components/InlineHelp.vue";
import RecordPager from "../../../components/ui/RecordPager.vue";
import { useRecordPage } from "../../../components/ui/useRecordPage";
import { fetchVerifiedArtifact } from "../../run-evidence";
import type { ApiManifestResponse, ArtifactManifestResponse } from "../../../lib/api";
import { useI18n } from "../../../i18n";
import { losslessIntegerToBigInt } from "../../../contracts/lossless-json";

type EvidenceId = "runtime-events" | "runtime-summary" | "runtime-requests" | "runtime-analysis";
const definitions: { id: EvidenceId; label: string; description: string }[] = [
  { id: "runtime-events", label: "运行期事件", description: "后端事件流，保留事件时间、请求、批次与逻辑步。" },
  { id: "runtime-summary", label: "运行期汇总", description: "后端原始计数与顺序证据，不与指标报告重复累加。" },
  { id: "runtime-requests", label: "逐请求运行记录", description: "到达、准入、首次发批与完成时间均为后端已有值。" },
  {
    id: "runtime-analysis",
    label: "运行期分析原件",
    description: "包含汇总、逐请求与事件的完整后端工件；不重复计算。",
  },
];

const summaryLabels = {
  total_events: "事件总数",
  first_event_time_ps: "首个事件时间 (ps)",
  last_event_time_ps: "最后一个事件时间 (ps)",
  peak_active_requests: "活跃请求峰值",
  monotonic_time_order: "时间按顺序排列",
};

const props = defineProps<{
  runId: string | null;
  artifactManifest: ArtifactManifestResponse | null;
  backendRevision: string;
  bridgeManifest: ApiManifestResponse | null;
}>();
const { t } = useI18n();
const selected = ref<EvidenceId>("runtime-events");
const payload = ref<unknown>(null);
const clientEntry = computed(() =>
  props.artifactManifest?.run_id === props.runId
    ? props.artifactManifest?.artifacts.find((item) => item.artifact_id === "client-delivery")
    : undefined,
);
const clientRejected = computed(() =>
  props.artifactManifest?.rejected_artifacts.some((item) => item.artifact_id === "client-delivery"),
);
const delivery = ref<ReturnType<typeof deliveryIndex>>();
const deliveryFailed = ref(false);
watch(
  [() => props.runId, () => Boolean(clientEntry.value)],
  () => {
    selected.value = clientEntry.value ? "runtime-requests" : "runtime-events";
  },
  { immediate: true },
);
const loading = ref(false);
const error = ref("");
const entry = computed(() => props.artifactManifest?.artifacts.find((item) => item.artifact_id === selected.value));
const tooLarge = computed(() => entry.value && losslessIntegerToBigInt(entry.value.bytes) > 8_000_000n);
const rejected = computed(() =>
  props.artifactManifest?.rejected_artifacts.find((item) => item.artifact_id === selected.value),
);
const record = computed(() =>
  payload.value && typeof payload.value === "object" && !Array.isArray(payload.value)
    ? (payload.value as Record<string, unknown>)
    : null,
);
const events = computed(() => (Array.isArray(record.value?.events) ? record.value.events : []));
const requests = computed(() => (Array.isArray(record.value?.requests) ? record.value.requests : []));
const { page: eventPage, pages: eventPages, visibleRecords: visibleEvents } = useRecordPage(events);
const { page: requestPage, pages: requestPages, visibleRecords: visibleRequests } = useRecordPage(requests);
const expanded = ref<number | null>(null);
const rows = computed(() =>
  visibleRequests.value.map((item, index) => ({
    item: object(item),
    index: (requestPage.value - 1) * 25 + index,
    timeline: engineTimeline(object(item), delivery.value?.get(String(object(item).request_id))),
  })),
);
watch(requestPage, () => {
  expanded.value = null;
});
const activeDefinition = computed(() => definitions.find((item) => item.id === selected.value)!);

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function value(value: unknown): string {
  if (value === null || value === undefined) return t("未报告");
  if (typeof value === "boolean") return value ? t("是") : t("否");
  return String(value);
}

let generation = 0;
function reset() {
  generation++;
  expanded.value = null;
  payload.value = null;
  delivery.value = undefined;
  deliveryFailed.value = false;
  error.value = "";
  loading.value = false;
}

watch(
  [
    selected,
    () => props.runId,
    () => props.backendRevision,
    () => entry.value?.sha256,
    () => clientEntry.value?.sha256,
  ],
  reset,
  { flush: "sync" },
);

async function load() {
  const runId = props.runId;
  const selectedEntry = entry.value;
  if (!runId || !selectedEntry || loading.value || tooLarge.value) return;
  const current = ++generation;
  loading.value = true;
  error.value = "";
  try {
    const result = await fetchVerifiedArtifact(runId, selectedEntry, {
      backendRevision: props.backendRevision,
      manifest: props.bridgeManifest,
    });
    if (current !== generation) return;
    payload.value = result;
    const client = clientEntry.value;
    if (
      client &&
      requests.value.length &&
      (selected.value === "runtime-requests" || selected.value === "runtime-analysis")
    ) {
      try {
        if (losslessIntegerToBigInt(client.bytes) > 8_000_000n) throw new Error("Oversize delivery artifact");
        const result = await fetchVerifiedArtifact(runId, client, {
          backendRevision: props.backendRevision,
          manifest: props.bridgeManifest,
        });
        if (current === generation)
          delivery.value = deliveryIndex(
            result,
            runId,
            selectedEntry.artifact_id,
            selectedEntry.sha256,
            requests.value,
          );
      } catch {
        if (current === generation) deliveryFailed.value = true;
      }
    }
  } catch (reason) {
    if (current === generation) error.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    if (current === generation) loading.value = false;
  }
}
</script>

<template>
  <section class="panel runtime-evidence-panel" aria-label="后端运行期证据">
    <header class="panel-header">
      <div>
        <h2>
          {{ t("后端运行期证据") }}
          <InlineHelp :text="t('按需读取当前运行已登记的后端证据工件。')" />
        </h2>
      </div>
    </header>
    <div class="runtime-evidence-controls">
      <label>
        <span>{{ t("工件") }}<InlineHelp :text="t(activeDefinition.description)" /></span>
        <select v-model="selected" :aria-label="t('工件')">
          <option v-for="definition in definitions" :key="definition.id" :value="definition.id">
            {{ t(definition.label) }}
          </option>
        </select>
      </label>
      <button class="button button--secondary" type="button" :disabled="!entry || loading || tooLarge" @click="load">
        {{ loading ? t("正在校验并读取…") : t("按需读取") }}
      </button>
    </div>
    <p v-if="clientEntry && selected === 'runtime-requests' && !deliveryFailed" class="runtime-evidence-identity">
      {{ t("读取后展开请求 ID，可对照引擎与客户端交付预测。") }}
    </p>
    <p v-if="!artifactManifest" role="status">{{ t("当前运行没有可信工件清单，不能读取运行期证据。") }}</p>
    <p v-else-if="rejected" role="alert">
      {{ t("工件被校验拒绝") }}：{{ rejected.reason }} · {{ rejected.json_pointer }}
    </p>
    <p v-else-if="!entry" role="status">
      {{ t("未请求此工件；Trace package 或非运行时入口没有被推断为可用事件流。") }}
    </p>
    <template v-else>
      <p class="runtime-evidence-identity">
        {{ entry.content_status === "expected_absence" ? t("期望缺席描述符（没有事件数据）") : t("已就绪") }}
        · {{ entry.contract_status }} · <code>{{ reportLabel(entry.schema_identity) || t("无数据 Schema") }}</code> ·
        {{ entry.bytes }} bytes · SHA-256 <code>{{ entry.sha256 }}</code>
        <ArtifactEvidenceLink :source-path="`${selected}:/`" />
      </p>
      <p v-if="error" role="alert">{{ t("读取或校验失败") }}：{{ error }}</p>
      <p v-if="tooLarge" role="status">{{ t("大工件不在此页解析；请到原始证据查看器按需索引和分页查看。") }}</p>
      <p v-if="entry.content_status === 'expected_absence' && record" role="status">
        {{ value(record.absence_reason) }} · {{ value(record.detail) }}
      </p>
      <template v-else-if="record">
        <div v-if="selected === 'runtime-summary' || selected === 'runtime-analysis'" class="runtime-evidence-facts">
          <span v-for="(fieldLabel, field) in summaryLabels" :key="field">
            {{ t(fieldLabel) }} · {{ value(object(selected === "runtime-analysis" ? record.summary : record)[field]) }}
            <ArtifactEvidenceLink
              :source-path="`${selected}:${selected === 'runtime-analysis' ? '/summary' : ''}/${field}`"
            />
          </span>
        </div>
        <div
          v-if="selected === 'runtime-events' || selected === 'runtime-analysis'"
          class="table-wrap runtime-evidence-table"
          role="region"
          :aria-label="t('运行期事件')"
          tabindex="0"
        >
          <p v-if="!events.length">{{ t("事件集合为空（后端已提供空数组），不是工件缺失。") }}</p>
          <table v-else>
            <thead>
              <tr>
                <th>{{ t("事件时间 (ps)") }}</th>
                <th>{{ t("类型 / 逻辑步") }}</th>
                <th>{{ t("请求 / 批次") }}</th>
                <th>{{ t("证据") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(item, index) in visibleEvents" :key="(eventPage - 1) * 25 + index">
                <td>
                  <code>{{ value(object(item).event_time_ps) }}</code>
                </td>
                <td>{{ value(object(item).kind) }} · {{ value(object(item).logical_step) }}</td>
                <td>
                  <code>{{ value(object(item).request_id) }}</code> / <code>{{ value(object(item).batch_id) }}</code
                  ><small>{{ value(object(item).batch_request_ids) }}</small>
                </td>
                <td><ArtifactEvidenceLink :source-path="`${selected}:/events/${(eventPage - 1) * 25 + index}`" /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <RecordPager
          v-if="events.length && (selected === 'runtime-events' || selected === 'runtime-analysis')"
          v-model:page="eventPage"
          :pages="eventPages"
          :label="t('运行期事件分页')"
        />
        <div
          v-if="selected === 'runtime-requests' || selected === 'runtime-analysis'"
          class="table-wrap runtime-evidence-table"
          role="region"
          :aria-label="t('逐请求运行记录')"
          tabindex="0"
        >
          <p v-if="!requests.length">{{ t("逐请求集合为空（后端已提供空数组），不是工件缺失。") }}</p>
          <table v-else>
            <thead>
              <tr>
                <th>{{ t("请求") }}</th>
                <th>{{ t("到达 / 准入 (ps)") }}</th>
                <th>{{ t("首批 / 完成 (ps)") }}</th>
                <th>{{ t("KV tokens") }}</th>
                <th>{{ t("证据") }}</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="{ item, index, timeline } in rows" :key="index">
                <tr>
                  <th scope="row">
                    <button
                      type="button"
                      class="request-toggle"
                      :aria-expanded="expanded === index"
                      :aria-label="t('引擎时间线') + ' ' + value(item.request_id)"
                      @click="expanded = expanded === index ? null : index"
                    >
                      <span aria-hidden="true">{{ expanded === index ? "▾" : "▸" }}</span>
                      <code>{{ value(item.request_id) }}</code>
                    </button>
                  </th>
                  <td>{{ value(timeline.steps[0].at) }} / {{ value(timeline.steps[1].at) }}</td>
                  <td>{{ value(timeline.steps[2].at) }} / {{ value(timeline.steps[4].at) }}</td>
                  <td>{{ value(item.final_kv_tokens) }}</td>
                  <td><ArtifactEvidenceLink :source-path="`${selected}:/requests/${index}`" /></td>
                </tr>
                <tr v-if="expanded === index">
                  <td colspan="5" class="engine-timeline">
                    <strong>{{ t("引擎时间线") }} · ps</strong>
                    <span v-if="item.rejected === true"> · {{ t("请求已拒绝") }} {{ item.reject_reason }}</span>
                    <div v-if="timeline.markers.length" class="engine-rail" aria-hidden="true">
                      <i
                        v-for="point in timeline.markers"
                        :key="point.at"
                        :style="{ left: point.percent + '%' }"
                        :title="point.labels.map((label) => t(label)).join(' · ') + ' · ' + point.at + ' ps'"
                      />
                    </div>
                    <dl>
                      <div v-for="step in timeline.steps" :key="step.label">
                        <dt>{{ t(step.label) }}</dt>
                        <dd>{{ value(step.at) }}</dd>
                      </div>
                    </dl>
                    <small v-if="timeline.inconsistent">{{ t("时间顺序不一致，仅展示原值。") }}</small>
                    <small v-if="timeline.tied">{{ t("同刻事件无法仅凭时间戳确定先后。") }}</small>
                    <section v-if="timeline.client" class="client-track" :aria-label="t('客户端交付预测')">
                      <strong>{{ t("客户端交付预测") }} · ps</strong>
                      <ArtifactEvidenceLink :source-path="`client-delivery:/requests/${timeline.client.index}`" />
                      <small v-if="!timeline.aligned">{{ t("无法对齐时钟，仅展示各自的原始时间。") }}</small>
                      <div v-if="timeline.clientMarkers.length" class="engine-rail client-rail" aria-hidden="true">
                        <i
                          v-for="point in timeline.clientMarkers"
                          :key="point.at"
                          :style="{ left: point.percent + '%' }"
                          :title="point.labels.map((label) => t(label)).join(' · ') + ' · ' + point.at + ' ps'"
                        />
                      </div>
                      <dl>
                        <div v-for="step in timeline.client.steps" :key="step.label">
                          <dt>{{ t(step.label) }}</dt>
                          <dd>{{ step.at === null ? t("无可见文本") : value(step.at) }}</dd>
                        </div>
                      </dl>
                      <small class="client-metrics">
                        <span v-if="timeline.client.ttft != null"
                          >{{ t("首文本延迟") }} {{ timeline.client.ttft }} ps</span
                        >
                        <span v-if="timeline.client.tpot != null">TPOT {{ timeline.client.tpot }} ps</span>
                        <span>{{ t("端到端延迟") }} {{ timeline.client.endToEnd }} ps</span>
                      </small>
                      <small>{{ t("按模拟输出流预测，首块可能没有可见文本。") }}</small>
                    </section>
                    <small v-else-if="deliveryFailed || clientRejected" role="alert">{{
                      t("客户端交付证据校验失败，仅显示引擎记录。")
                    }}</small>
                    <small v-else-if="loading && clientEntry">{{ t("正在校验并读取…") }}</small>
                    <small v-else>{{ t("当前仅有引擎记录，无法确定客户端收到首段文本的时间。") }}</small>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <RecordPager
          v-if="requests.length && (selected === 'runtime-requests' || selected === 'runtime-analysis')"
          v-model:page="requestPage"
          :pages="requestPages"
          :label="t('逐请求记录分页')"
        />
      </template>
    </template>
  </section>
</template>

<style scoped>
.runtime-evidence-panel {
  padding-bottom: 16px;
}
.runtime-evidence-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 12px;
  padding: 0 20px 12px;
}
.runtime-evidence-controls label {
  display: grid;
  gap: 5px;
  min-width: min(100%, 260px);
}
.runtime-evidence-controls select {
  width: min(100%, 300px);
}
.runtime-evidence-panel > p,
.runtime-evidence-facts {
  margin: 8px 20px;
}
.runtime-evidence-identity {
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 0.85rem;
}
.runtime-evidence-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
}
.runtime-evidence-facts > span {
  display: inline-flex;
  gap: 5px;
  align-items: center;
}
.runtime-evidence-table {
  margin: 12px 20px 0;
  max-width: calc(100% - 40px);
}
.runtime-evidence-table td,
.runtime-evidence-table th {
  vertical-align: top;
}
.runtime-evidence-table small {
  display: block;
  color: var(--muted);
}
.request-toggle {
  padding: 3px;
  background: transparent;
  border: 0;
  cursor: pointer;
  color: var(--accent, #2563eb);
}
.engine-timeline {
  white-space: normal;
  background: #64748b0a;
}
.engine-timeline dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
  gap: 8px;
  margin: 12px 0;
}
.engine-timeline dt {
  color: var(--muted);
}
.engine-timeline dd {
  margin: 4px 0;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.engine-rail {
  position: relative;
  height: 3px;
  margin: 18px 6px;
  background: #64748b55;
}
.engine-rail i {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent, #2563eb);
}
.client-track {
  margin-top: 15px;
  padding-top: 12px;
  border-top: 1px solid #64748b44;
}
.client-track strong {
  margin-right: 8px;
}
.client-rail i {
  background: #0d9488;
}
.client-track .client-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin: 6px 0;
}
</style>
