<script setup lang="ts">
import { t } from "../../../i18n";
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { RouterLink, routeLocationKey, type LocationQuery } from "vue-router";
import type { ApiManifestResponse, ArtifactManifestResponse } from "../../../contracts/bridge-api";
import { fetchVerifiedArtifact } from "../../run-evidence";
import { queryClient } from "../../../lib/query-client";
import { artifactEvidenceRoute } from "../../inspect-artifact";
import { normalizeOperatorEvidence, evidenceValue, type OperatorEvidence } from "../model/operator-evidence";
import { fieldLabel, optionLabel, statusText, displayValue } from "../../../components/execution-field-labels";
import ArtifactEvidenceLink from "../../../components/ArtifactEvidenceLink.vue";
import SourceSemanticsPanel from "./SourceSemanticsPanel.vue";
function show(value: unknown) {
  return displayValue(value);
}
const props = defineProps<{
  runId: string | null;
  backendIdentity: string;
  schemaSetRevision: string;
  artifactManifest: ArtifactManifestResponse | null;
  bridgeManifest: ApiManifestResponse | null;
  cursorPs?: string;
  fragmentId?: string;
  concise?: boolean;
  compact?: boolean;
}>();
const emit = defineEmits<{ seek: [time: string] }>();
const route = inject(routeLocationKey, null) || { query: {} as LocationQuery },
  chosen = ref(""),
  filter = ref(props.concise || props.compact ? "aggregate" : "all"),
  page = ref(0);
const entry = computed(() => props.artifactManifest?.artifacts.find((e) => e.artifact_id === "request-attribution"));
const exceedsBudget = computed(() => {
  const bytes = entry.value?.bytes;
  return bytes !== undefined && /^\d+$/.test(String(bytes)) && BigInt(bytes) > 16000000n;
});
const query = useQuery(
  {
    queryKey: computed(() => [
      "operator-evidence",
      props.runId,
      props.backendIdentity,
      props.schemaSetRevision,
      entry.value?.sha256,
    ]),
    enabled: computed(() => Boolean(props.runId && entry.value && props.artifactManifest?.run_id === props.runId)),
    queryFn: async () => {
      if (entry.value!.schema_identity !== "tilesim.request_attribution.v1") throw new Error("unsupported_schema");
      if (!/^\d+$/.test(String(entry.value!.bytes))) throw new Error("invalid_artifact_size");
      if (exceedsBudget.value) throw new Error("partial · 工件超出当前查看预算");
      return fetchVerifiedArtifact(props.runId!, entry.value!, {
        backendRevision: props.backendIdentity,
        manifest: props.bridgeManifest,
      });
    },
    retry: false,
  },
  queryClient,
);
const records = computed(() =>
  props.artifactManifest?.run_id === props.runId && !query.error.value
    ? normalizeOperatorEvidence(query.data.value)
    : [],
);
const dependencies = computed(() =>
  records.value
    .map((r) => ({
      id: r.fragmentId,
      dependency:
        r.attributes.dependency_fragment_ids ||
        r.attributes.execution_dependency_fragment_ids ||
        r.attributes.scheduling_dependency_fragment_ids,
    }))
    .filter((r) => r.dependency !== undefined),
);
function comparePs(left: string | null, right: string | null) {
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}
const filtered = computed(() => {
  const matched = records.value.filter(
    (r) =>
      filter.value === "all" ||
      r.attributes.kernel_view === filter.value ||
      r.attributes.kernel_strategy === filter.value ||
      (filter.value === "tilelang_source" && Boolean(r.attributes.source_kernel_sha256)),
  );
  const aggregateView = (props.concise || props.compact) && filter.value === "aggregate";
  const rows = aggregateView ? [] : [...matched];
  if (aggregateView) {
    const groups = new Map<string, OperatorEvidence[]>();
    for (const row of records.value) {
      const rawInstance = String(
        row.attributes.source_operator_instance || row.attributes.operation_kind || row.fragmentId || "",
      );
      const instance = rawInstance.replace(/^layer_\d+::/, "");
      if (!instance) continue;
      const group = groups.get(instance) || [];
      group.push(row);
      groups.set(instance, group);
    }
    for (const [instance, group] of groups) {
      const starts = group.map((row) => row.startPs).filter((value): value is string => Boolean(value));
      const ends = group.map((row) => row.endPs).filter((value): value is string => Boolean(value));
      starts.sort(comparePs);
      ends.sort(comparePs);
      const sample = group[0];
      rows.push({
        ...sample,
        id: `kernel-step:${instance}`,
        fragmentId: instance,
        startPs: starts[0] || null,
        endPs: ends.at(-1) || null,
        attributes: { ...sample.attributes, operation_kind: instance },
      });
    }
  }
  return rows.sort((left, right) => comparePs(left.startPs, right.startPs));
});
const rows = computed(() => filtered.value.slice(page.value * 30, (page.value + 1) * 30));
const windowStart = computed(() => filtered.value.find((row) => row.startPs)?.startPs || "0");
const windowEnd = computed(() => {
  const ends = filtered.value.map((row) => row.endPs).filter((value): value is string => Boolean(value));
  return ends.sort(comparePs).at(-1) || windowStart.value;
});
const windowSpan = computed(() => {
  const span = BigInt(windowEnd.value) - BigInt(windowStart.value);
  return span > 0n ? span : 1n;
});
function timeRatio(value: string) {
  const scaled = ((BigInt(value) - BigInt(windowStart.value)) * 10000n) / windowSpan.value;
  return Math.min(100, Math.max(0, Number(scaled) / 100));
}
const segments = computed(() =>
  filtered.value
    .filter((row) => row.startPs && row.endPs)
    .map((row) => {
      const left = timeRatio(row.startPs!);
      const right = timeRatio(row.endPs!);
      return {
        row,
        left,
        width: Math.max(right - left, 0.35),
        kernel: Boolean(row.attributes.source_selection_id),
      };
    }),
);
const motionPreference = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const reducedMotion = ref(motionPreference?.matches ?? false);
const playing = ref(false);
const localCursor = ref<bigint | null>(null);
const cursor = computed(() => localCursor.value ?? BigInt(props.cursorPs || windowStart.value));
watch(
  () => props.cursorPs,
  () => {
    stopPlay();
    localCursor.value = null;
  },
);
const playFraction = computed(() => timeRatio(String(cursor.value)) / 100);
let playFrame = 0;
let playStarted = 0;
let playOrigin = 0n;
function inProgress(row: OperatorEvidence) {
  return row.startPs && row.endPs && cursor.value >= BigInt(row.startPs) && cursor.value < BigInt(row.endPs);
}
const activeStep = computed(() => segments.value.find((segment) => inProgress(segment.row))?.row);
const cursorLabel = computed(() => String(cursor.value) + " ps");
function stopPlay() {
  playing.value = false;
  if (playFrame) cancelAnimationFrame(playFrame);
  playFrame = 0;
}
function playLoop(now: number) {
  if (!playing.value) return;
  const elapsed = BigInt(Math.max(0, Math.round((now - playStarted) * 1000)));
  const next = playOrigin + (windowSpan.value * elapsed) / 8_000_000n;
  const end = BigInt(windowEnd.value);
  localCursor.value = next < end ? next : end;
  if (next >= end) return stopPlay();
  playFrame = requestAnimationFrame(playLoop);
}
function togglePlay() {
  if (playing.value) return stopPlay();
  if (reducedMotion.value) {
    const next = segments.value.find((segment) => BigInt(segment.row.startPs!) > cursor.value);
    if (next) seekSegment(next.row);
    else
      localCursor.value = cursor.value >= BigInt(windowEnd.value) ? BigInt(windowStart.value) : BigInt(windowEnd.value);
    return;
  }
  if (cursor.value >= BigInt(windowEnd.value)) localCursor.value = BigInt(windowStart.value);
  playing.value = true;
  playStarted = performance.now();
  playOrigin = cursor.value;
  playFrame = requestAnimationFrame(playLoop);
}
function seekSegment(row: OperatorEvidence) {
  stopPlay();
  chosen.value = row.id;
  if (!row.startPs) return;
  localCursor.value = BigInt(row.startPs);
  emit("seek", row.startPs);
}
function syncMotion() {
  reducedMotion.value = motionPreference?.matches ?? false;
  if (reducedMotion.value || document.hidden) stopPlay();
}
onMounted(() => {
  motionPreference?.addEventListener?.("change", syncMotion);
  document.addEventListener("visibilitychange", syncMotion);
});
onBeforeUnmount(() => {
  motionPreference?.removeEventListener?.("change", syncMotion);
  document.removeEventListener("visibilitychange", syncMotion);
  stopPlay();
});
function stepLabel(row: OperatorEvidence) {
  const selection = row.attributes.source_selection_id;
  if (typeof selection === "string" && selection) return selection;
  const raw = String(row.attributes.source_operator_instance || row.attributes.operation_kind || row.kind);
  if (!props.concise || raw === row.kind) return raw === row.kind ? displayValue(row.kind) : raw;
  const parts = raw.split("::");
  const operation = parts.at(-1) || raw;
  const known = optionLabel(operation);
  const pretty = known === operation ? operation.replaceAll("_", " ") : known;
  const layer = parts.length > 1 && parts[0].startsWith("layer_") ? `L${parts[0].slice(6)} ` : "";
  return `${layer}${pretty}`;
}
function durationPs(row: OperatorEvidence) {
  if (!row.startPs || !row.endPs) return statusText("missing");
  const duration = BigInt(row.endPs) - BigInt(row.startPs);
  return duration < 0n ? statusText("missing") : `${duration.toString()} ps`;
}
const selected = computed(() => records.value.find((r) => r.id === chosen.value || r.fragmentId === chosen.value));
const bufferEvidence = computed(() =>
  Object.entries(selected.value?.attributes || {}).filter(
    ([key]) => key.startsWith("buffer_") || key.startsWith("output_buffer_") || key.startsWith("execution_buffer_"),
  ),
);
watch(
  () => props.fragmentId || route.query.fragment,
  (id) => {
    if (typeof id === "string") chosen.value = id;
  },
  { immediate: true },
);
watch(filter, () => {
  page.value = 0;
  stopPlay();
  localCursor.value = null;
});
watch(
  () => props.concise || props.compact,
  (value) => {
    if (value) filter.value = "aggregate";
  },
);
watch(
  () => props.runId,
  () => {
    stopPlay();
    localCursor.value = null;
    chosen.value = typeof route.query.fragment === "string" ? route.query.fragment : "";
    page.value = 0;
  },
);
function rawTarget(row: OperatorEvidence) {
  return artifactEvidenceRoute({
    runId: props.runId!,
    artifactId: "request-attribution",
    sha256: entry.value!.sha256,
    pointer: row.pointer,
  });
}
function replayTarget(row: OperatorEvidence) {
  return {
    path: "/replay",
    query: {
      run: props.runId,
      fragment: row.fragmentId,
      cursor_ps: row.startPs,
      artifact_sha256: entry.value?.sha256,
      backend_identity: props.backendIdentity,
      schema_revision: props.schemaSetRevision,
    },
  };
}
const deviceHostCommandKeys = [
  "device_command_source_id",
  "device_command_implementation",
  "device_command_logical_operation_id",
  "runtime_submission_profile_id",
  "host_logical_dispatch_ps",
  "host_command_submit_ps",
] as const;
const detailKeys = [
  "kernel_view",
  "kernel_block_count",
  "kernel_wave_count",
  "kernel_resident_blocks_per_unit",
  "kernel_launch_begin_ps",
  "kernel_launch_end_ps",
  "compute_service_ps",
  "memory_service_ps",
  "kernel_modeled_memory_bytes",
  "scalar_flops",
  "flop_count",
  "kernel_launch_id",
  "kernel_grid",
  "kernel_tile_shape",
  "kernel_dtype",
  "kernel_strategy_source",
  "dependency_fragment_ids",
  "scheduling_dependency_fragment_ids",
  "output_admission_policy",
  "output_admission_data_ready_ps",
  "output_admission_gate_ready_ps",
  "output_admission_wait_ps",
  "kernel_launch_queue_delay_ps",
  "kernel_internal_wait_ps",
  "kernel_configuration",
  "kernel_implementation_id",
  "descriptor_fingerprint",
  "kernel_timing_evidence",
  "source_selection_id",
  "source_operator_instance",
  "source_program_sha256",
  "source_kernel_sha256",
  "source_operation_id",
  "source_operation_kind",
  "tensor_offset",
  "tensor_extent",
  "declared_service_ps",
  "queue_wait_ps",
  "contention_delay_ps",
  "resource_lane",
  "placement_id",
  "execution_rank",
  "tp_rank",
  "partition_reference",
  "partition_program_id",
  "partition_source_mode",
  "partition_source_kind",
  "partition_calibration_level",
  "partition_allowed_claim_scope",
  "execution_buffer_wait_ps",
  "execution_buffer_output_bytes",
  "execution_buffer_pool_capacity_bytes",
  "source_cost_scope",
  "profile_source_mode",
  "profile_calibration_level",
  "profile_claim_scope",
].filter((key) => !deviceHostCommandKeys.includes(key as (typeof deviceHostCommandKeys)[number]));
const deviceHostEvidence = computed(() => {
  if (!selected.value) return [];
  return deviceHostCommandKeys
    .filter((key) => selected.value!.attributes[key] !== undefined)
    .map((key) => [key, selected.value!.attributes[key]] as const);
});
</script>
<template>
  <section class="operator-evidence" aria-label="算子 Kernel 执行片段证据">
    <header>
      <h3>算子 / Kernel / 执行片段</h3>
    </header>
    <SourceSemanticsPanel
      v-for="artifactId in ['input-execution', 'source-semantics'] as const"
      :key="artifactId"
      :artifact-id="artifactId"
      :run-id="runId"
      :backend-identity="backendIdentity"
      :schema-set-revision="schemaSetRevision"
      :artifact-manifest="artifactManifest"
      :bridge-manifest="bridgeManifest"
    />
    <p v-if="exceedsBudget" role="status">
      {{ t("请求归因工件超过 16 MB，当前页面无法展示执行片段。请下载原始工件查看。") }}
    </p>
    <template v-else-if="records.length">
      <details v-if="!concise">
        <summary>已报告依赖</summary>
        <ul>
          <li v-for="row in dependencies.slice(0, 100)" :key="row.id">
            <code>{{ show(row.dependency) }} → {{ row.id }}</code>
          </li>
        </ul>
        <p v-if="!dependencies.length" title="not_covered">
          当前证据未覆盖 · 资源工件没有独立报告依赖边；完整片段保留原始指针。
        </p>
        <p v-if="dependencies.length > 100" title="partial">
          部分满足 · 此预览显示前 100 条，完整记录可在原始证据检查。
        </p>
      </details>
      <label v-if="!concise" class="operator-evidence-filter"
        >观察粒度<select v-model="filter">
          <option value="all">全部</option>
          <option value="aggregate">整段</option>
          <option value="expanded">展开</option>
          <option value="tilelang_source">TileLang 源码</option>
        </select></label
      >
      <p v-if="cursorPs && !concise">
        共享回放游标：<code>{{ cursorPs }} ps</code>
      </p>
      <figure v-if="concise" class="kernel-replay" aria-label="Kernel 仿真回放">
        <div class="kernel-replay__now">
          <button
            type="button"
            class="button button--primary"
            :aria-pressed="playing"
            :disabled="!segments.length"
            @click="togglePlay"
          >
            {{ playing ? "暂停" : reducedMotion ? "下一步" : "播放" }}
          </button>
          <div>
            <p>{{ activeStep ? "正在执行" : cursor >= BigInt(windowEnd) ? "回放结束" : "当前无执行记录" }}</p>
            <strong>{{ activeStep ? stepLabel(activeStep) : "—" }}</strong>
            <span v-if="activeStep"
              >{{ activeStep.startPs }} → {{ activeStep.endPs }} ps · {{ durationPs(activeStep) }}</span
            >
          </div>
          <span class="kernel-replay__cursor">{{ cursorLabel }}</span>
        </div>
        <div class="kernel-replay__track">
          <span
            class="kernel-replay__progress"
            :style="{ transform: 'scaleX(' + playFraction + ')' }"
            aria-hidden="true"
          ></span>
          <button
            v-for="segment in segments"
            :key="segment.row.id"
            type="button"
            class="kernel-replay__segment"
            :class="{
              'is-kernel': segment.kernel,
              'is-active': inProgress(segment.row),
              'is-past': cursor >= BigInt(segment.row.endPs!),
            }"
            :style="{ left: `${segment.left}%`, width: `${segment.width}%` }"
            :aria-label="`${stepLabel(segment.row)} · ${durationPs(segment.row)}`"
            :title="`${stepLabel(segment.row)} · ${durationPs(segment.row)}`"
            @click="seekSegment(segment.row)"
          ></button>
          <span class="kernel-replay__playhead" :style="{ left: `${playFraction * 100}%` }"></span>
        </div>
        <div class="kernel-replay__axis">
          <span>{{ windowStart }} ps</span>
          <span>{{ windowEnd }} ps</span>
        </div>
        <ol class="kernel-replay__story">
          <li
            v-for="segment in segments"
            :key="segment.row.id"
            :class="{
              'is-current': inProgress(segment.row),
              'is-kernel': segment.kernel,
              'is-past': cursor >= BigInt(segment.row.endPs!),
            }"
          >
            <button type="button" @click="seekSegment(segment.row)">{{ stepLabel(segment.row) }}</button>
          </li>
        </ol>
      </figure>
      <div v-else class="operator-evidence-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ concise ? "步骤" : "片段 / 操作" }}</th>
              <th v-if="!concise">请求 / 实例</th>
              <th v-if="!concise">Rank / 通道</th>
              <th>开始 → 结束</th>
              <th>{{ concise ? "时长" : "状态 / 证据" }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in rows"
              :key="row.id"
              :data-active="
                cursorPs && row.startPs && row.endPs
                  ? BigInt(cursorPs) >= BigInt(row.startPs) && BigInt(cursorPs) <= BigInt(row.endPs)
                  : false
              "
            >
              <td>
                <button
                  type="button"
                  @click="
                    chosen = row.id;
                    if (row.startPs) emit('seek', row.startPs);
                  "
                >
                  {{ concise ? stepLabel(row) : displayValue(row.kind) }}</button
                ><code v-if="!concise" :title="row.fragmentId">{{ row.fragmentId }}</code>
              </td>
              <td v-if="!concise">
                {{ row.requestId || statusText("missing") }}<br />{{
                  row.attributes.source_operator_instance || displayValue(row.attributes.operation_kind || "missing")
                }}
              </td>
              <td v-if="!concise">
                {{ show(row.attributes.tp_rank ?? row.attributes.execution_rank) }} /
                {{ show(row.attributes.resource_lane ?? row.attributes.placement_id) }}
              </td>
              <td>{{ row.startPs || statusText("missing") }} → {{ row.endPs || statusText("missing") }}</td>
              <td v-if="concise">{{ durationPs(row) }}</td>
              <td v-else>
                {{ statusText(row.state) }}<br /><RouterLink :to="rawTarget(row)">原始证据</RouterLink> ·
                <RouterLink :to="replayTarget(row)">回放片段</RouterLink>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="!concise" class="operator-evidence-pager">
        <button type="button" :disabled="page === 0" @click="page--">上一页</button
        ><span>{{ page + 1 }} / {{ Math.max(1, Math.ceil(filtered.length / 30)) }}</span
        ><button type="button" :disabled="(page + 1) * 30 >= filtered.length" @click="page++">下一页</button>
      </div>
      <section v-if="selected && !concise" tabindex="0" aria-label="执行片段详情">
        <h4 :title="selected.fragmentId">{{ selected.fragmentId }}</h4>
        <p>
          操作：<code>{{ selected.id }}</code> · 完成状态：{{ statusText(selected.state) }} · 报告区间：{{
            selected.startPs ?? statusText("missing")
          }}
          → {{ selected.endPs ?? statusText("missing") }} ps · 时长：{{
            selected.startPs !== null && selected.endPs !== null
              ? String(BigInt(selected.endPs) - BigInt(selected.startPs)) + " ps"
              : statusText("missing")
          }}
        </p>
        <p>
          <RouterLink :to="rawTarget(selected)">查看片段原始证据</RouterLink> ·
          <RouterLink
            :to="{
              ...replayTarget(selected),
              path: '/execution',
              query: { ...replayTarget(selected).query, request_id: selected.requestId },
            }"
            >对应请求 / operator</RouterLink
          >
        </p>
        <dl>
          <template v-if="selected.attributes.kernel_memory_timing">
            <dt>{{ t("访存计时方式") }}</dt>
            <dd>{{ show(selected.attributes.kernel_memory_timing) }}</dd>
            <dt>{{ t("缓存状态") }}</dt>
            <dd>{{ show(selected.attributes.kernel_cache_state) }}</dd>
          </template>
          <template v-for="key in detailKeys" :key="key"
            ><dt>{{ fieldLabel(key) }}</dt>
            <dd :title="evidenceValue(selected.attributes[key])">
              {{ show(selected.attributes[key]) }}
            </dd></template
          >
        </dl>
        <details v-if="deviceHostEvidence.length" open>
          <summary>设备命令与宿主提交（后端报告）</summary>
          <p class="operator-evidence__cost-note">
            <span>声明模型成本</span> 指逻辑分派耗时；<span>设备实测时间</span>指命令提交耗时。
          </p>
          <dl>
            <template v-for="[key, value] in deviceHostEvidence" :key="key">
              <dt>
                {{ fieldLabel(key) }}
                <span v-if="key === 'host_logical_dispatch_ps'" class="operator-evidence__tag">声明模型成本</span>
                <span v-else-if="key === 'host_command_submit_ps'" class="operator-evidence__tag">设备实测时间</span>
              </dt>
              <dd>
                {{ show(value) }}
                <ArtifactEvidenceLink
                  v-if="selected.pointer"
                  :source-path="`request-attribution:${selected.pointer}/attributes/${key}`"
                  label="查看原始证据"
                />
              </dd>
            </template>
          </dl>
        </details>
        <details v-if="bufferEvidence.length" open>
          <summary>缓冲池与占用</summary>
          <dl>
            <template v-for="[key, value] in bufferEvidence" :key="key"
              ><dt>{{ fieldLabel(key) }}</dt>
              <dd>{{ show(value) }}</dd></template
            >
          </dl>
        </details>
        <details>
          <summary>完整记录</summary>
          <pre>{{ JSON.stringify(selected.raw, null, 2) }}</pre>
        </details>
      </section>
    </template>
  </section>
</template>
<style scoped>
.operator-evidence {
  margin-top: 20px;
  border-top: 1px solid var(--line);
  padding: 16px 23px 4px;
  min-width: 0;
}
.operator-evidence header {
  display: flex;
  align-items: center;
}
.operator-evidence h3 {
  margin: 0;
  font-size: 15px;
}
.operator-evidence p,
.operator-evidence span,
.operator-evidence label {
  font-size: 12px;
  line-height: 1.6;
}
.operator-evidence__cost-note {
  margin: 8px 0;
  color: var(--muted);
}
.operator-evidence__tag {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--surface-subtle);
  color: var(--muted);
  font-size: 10px;
}
.operator-evidence-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0;
}
.kernel-replay {
  margin: 8px 0 18px;
}
.kernel-replay__now {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 16px;
  align-items: center;
}
.kernel-replay__now {
  min-height: 84px;
}
.kernel-replay__now > div {
  min-width: 0;
  overflow-wrap: anywhere;
}
.kernel-replay__cursor {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 640px) {
  .kernel-replay__now {
    grid-template-columns: auto minmax(0, 1fr);
    gap: 8px;
  }
  .kernel-replay__cursor {
    grid-column: 1/-1;
  }
}
.kernel-replay__now p {
  margin: 0;
  color: var(--muted);
}
.kernel-replay__now strong {
  display: block;
  font-size: 22px;
  font-weight: 560;
  letter-spacing: 0;
}
.kernel-replay__now span,
.kernel-replay__cursor {
  color: var(--muted);
}
.kernel-replay__story {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 14px 0 0;
  padding: 0;
  list-style: none;
}
.kernel-replay__story button {
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
}
.kernel-replay__story .is-past button {
  color: var(--ink);
}
.kernel-replay__story .is-current button {
  border-color: var(--ink);
  color: var(--ink);
  font-weight: 600;
}
.kernel-replay__story .is-kernel button {
  border-color: var(--accent);
  color: var(--accent);
}
.kernel-replay__track {
  position: relative;
  height: 52px;
  margin-top: 28px;
  border-radius: 6px;
  background: var(--surface-subtle, var(--line));
}
.kernel-replay__progress {
  position: absolute;
  inset: 0;
  transform-origin: left;
  border-radius: inherit;
  background: var(--accent-soft);
}
.kernel-replay__axis {
  display: flex;
  justify-content: space-between;
  margin-top: 6px;
  color: var(--muted);
}

.kernel-replay__segment {
  position: absolute;
  top: 12px;
  height: 28px;
  padding: 0;
  cursor: pointer;
  border: 0;
  border-radius: 3px;
  background: var(--ink);
  opacity: 0.28;
  box-shadow: inset -1px 0 0 var(--surface);
}
.kernel-replay__segment.is-past {
  opacity: 0.62;
}
.kernel-replay__segment.is-kernel {
  background: var(--accent);
  opacity: 0.9;
}
.kernel-replay__segment.is-active {
  opacity: 1;
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  box-shadow: 0 0 0 5px color-mix(in srgb, var(--accent) 18%, transparent);
}
.kernel-replay__playhead {
  z-index: 1;
  position: absolute;
  top: 0;
  width: 2px;
  height: 100%;
  background: var(--accent);
  transform: translateX(-1px);
  pointer-events: none;
}
.operator-evidence-filter select {
  min-width: 140px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control, 6px);
  background: var(--control-bg);
  color: inherit;
  padding: 6px 8px;
}
.operator-evidence-scroll {
  overflow-x: auto;
}
.operator-evidence th {
  font-weight: 600;
  color: var(--muted);
  background: var(--table-header, var(--surface-muted));
  font-size: 11px;
}
.operator-evidence table {
  width: 100%;
  min-width: 760px;
  border-collapse: collapse;
  font-size: 12px;
}
.operator-evidence td,
.operator-evidence th {
  padding: 9px;
  text-align: left;
  border-bottom: 1px solid var(--line);
}
.operator-evidence td code {
  display: block;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.operator-evidence tr[data-active="true"] {
  background: var(--accent-soft);
}
.operator-evidence-pager {
  display: flex;
  gap: 12px;
  margin: 10px 0;
}
.operator-evidence dl {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) 2fr;
  gap: 6px;
  font-size: 12px;
}
.operator-evidence dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: Consolas, monospace;
}
.operator-evidence dt {
  overflow-wrap: anywhere;
  color: var(--muted);
}
.operator-evidence pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 400px;
  overflow: auto;
  font-size: 11px;
}
.operator-evidence h4 {
  overflow-wrap: anywhere;
}
.operator-evidence :focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
