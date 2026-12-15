<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import ArtifactEvidenceLink from "../../../components/ArtifactEvidenceLink.vue";
import { eventState, stageState, formatReportedPicoseconds } from "../model/playback";
import { relativePercent, eventTime } from "../model/normalize";
import type {
  ReplayCollectiveStep,
  ReplayDocument,
  ReplayEvent,
  ReplayFabricEvent,
  ReplayRoute,
  ReplayStage,
} from "../model/types";
import type { ReplayLayerVisibility } from "../model/layers";
import { replayEventLayer, replayStageLayer } from "../model/layers";
import type { ReplayMode } from "../model/modes";

const props = defineProps<{
  document: ReplayDocument;
  cursorPs: string | null;
  selectedEventId: string | null;
  selectedRouteId?: string | null;
  selectedFabricEventId?: string | null;
  selectedCollectiveStepId?: string | null;
  selectedStageId?: string | null;
  visibleLayers?: ReplayLayerVisibility;
  mode?: ReplayMode;
}>();
const emit = defineEmits<{
  selectEvent: [eventId: string];
  selectRoute: [routeId: string];
  selectFabricEvent: [eventId: string];
  selectCollectiveStep: [stepId: string];
  selectStage: [stageId: string];
  "update:cursor": [cursorPs: string];
}>();

// A timeline marker is an interactive DOM node. Rendering several thousand of
// them at once makes every cursor update expensive and can lock the browser
// while Vue patches the four tracks. Keep the compact marker view for normal
// runs and move large traces to the virtual evidence list below. No evidence
// is discarded: every row remains addressable through that list.
const LARGE_MARKER_THRESHOLD = 400;
const LARGE_LIST_ROW_HEIGHT = 40;
const LARGE_LIST_VIEWPORT_HEIGHT = 360;
const LARGE_LIST_OVERSCAN = 8;
const largeListScrollTop = ref(0);
const largeListViewport = ref<HTMLElement | null>(null);
const largeEvidenceExpanded = ref(false);
const showCollectiveTrack = computed(() => props.mode === undefined || props.mode === "collective");
const showRunTracks = computed(() => props.mode !== "collective");
const showFabricTrack = computed(() => props.mode !== "collective");
const layerVisible = (key: keyof ReplayLayerVisibility) => props.visibleLayers?.[key] ?? true;
const stageVisible = (stage: ReplayStage) => layerVisible(replayStageLayer(stage));
const eventVisible = (event: ReplayEvent) => {
  const layer = replayEventLayer(event);
  return layer ? layerVisible(layer) : layerVisible("scheduling") || layerVisible("kv");
};
let largeListFrame: number | null = null;
const hasTimelineRange = computed(() => {
  if (!props.document.startPs || !props.document.endPs) return false;
  return props.document.hasValidRange && BigInt(props.document.endPs) > BigInt(props.document.startPs);
});
const timedStages = computed(() =>
  hasTimelineRange.value
    ? props.document.stages.filter((stage) => stageVisible(stage) && stageCursor(stage) !== null)
    : [],
);
const untimedStages = computed(() =>
  hasTimelineRange.value
    ? props.document.stages.filter((stage) => stageVisible(stage) && stageCursor(stage) === null)
    : props.document.stages.filter(stageVisible),
);
const timedRoutes = computed(() =>
  hasTimelineRange.value && layerVisible("fabric")
    ? props.document.routes.filter((route) => Boolean(route.timing))
    : [],
);
const untimedRoutes = computed(() =>
  hasTimelineRange.value
    ? layerVisible("fabric")
      ? props.document.routes.filter((route) => !route.timing)
      : []
    : layerVisible("fabric")
      ? props.document.routes
      : [],
);
const timedEvents = computed(() => (hasTimelineRange.value ? props.document.events.filter(eventVisible) : []));
const untimedEvents = computed(() => (hasTimelineRange.value ? [] : props.document.events.filter(eventVisible)));
const timedFabricEvents = computed(() =>
  hasTimelineRange.value && layerVisible("fabric") ? props.document.fabricEvents : [],
);
const untimedFabricEvents = computed(() =>
  hasTimelineRange.value || !layerVisible("fabric") ? [] : props.document.fabricEvents,
);
const timedCollectiveSteps = computed(() =>
  hasTimelineRange.value && showCollectiveTrack.value && layerVisible("collective")
    ? props.document.collective.steps
    : [],
);
const untimedCollectiveSteps = computed(() =>
  hasTimelineRange.value || !showCollectiveTrack.value || !layerVisible("collective")
    ? []
    : props.document.collective.steps,
);
const isLarge = (length: number) => length > LARGE_MARKER_THRESHOLD;
const largeTrackState = computed(() => ({
  stages: isLarge(timedStages.value.length || untimedStages.value.length),
  // Point markers become indistinguishable sooner than interval bars.
  events: timedEvents.value.length > 96 || isLarge(untimedEvents.value.length),
  routes: isLarge(timedRoutes.value.length || untimedRoutes.value.length),
  fabricEvents: isLarge(timedFabricEvents.value.length || untimedFabricEvents.value.length),
  collective: isLarge(timedCollectiveSteps.value.length || untimedCollectiveSteps.value.length),
}));
const hasLargeEvidence = computed(() => Object.values(largeTrackState.value).some(Boolean));
const visibleStages = computed(() => (largeTrackState.value.stages ? [] : timedStages.value));
const visibleEvents = computed(() => (largeTrackState.value.events ? [] : timedEvents.value));
const isOperatorTimelineEvent = (event: ReplayEvent) =>
  event.kind === "operator_operator" || event.kind === "operator_kernel";
const visibleOperatorEvents = computed(() => visibleEvents.value.filter(isOperatorTimelineEvent));
const visibleRuntimeEvents = computed(() => visibleEvents.value.filter((event) => !isOperatorTimelineEvent(event)));
const visibleRoutes = computed(() => (largeTrackState.value.routes ? [] : timedRoutes.value));
const visibleFabricEvents = computed(() => (largeTrackState.value.fabricEvents ? [] : timedFabricEvents.value));
const visibleCollectiveSteps = computed(() => (largeTrackState.value.collective ? [] : timedCollectiveSteps.value));
const visibleUntimedStages = computed(() => (largeTrackState.value.stages ? [] : untimedStages.value));
const visibleUntimedEvents = computed(() => (largeTrackState.value.events ? [] : untimedEvents.value));
const visibleUntimedOperatorEvents = computed(() => visibleUntimedEvents.value.filter(isOperatorTimelineEvent));
const visibleUntimedRuntimeEvents = computed(() =>
  visibleUntimedEvents.value.filter((event) => !isOperatorTimelineEvent(event)),
);
const visibleUntimedRoutes = computed(() => (largeTrackState.value.routes ? [] : untimedRoutes.value));
const visibleUntimedFabricEvents = computed(() =>
  largeTrackState.value.fabricEvents ? [] : untimedFabricEvents.value,
);
const visibleUntimedCollectiveSteps = computed(() =>
  largeTrackState.value.collective ? [] : untimedCollectiveSteps.value,
);
const evidenceRows = computed<EvidenceRow[]>(() => {
  if (props.mode === "collective") {
    return layerVisible("collective")
      ? props.document.collective.steps.map((step, index) => collectiveRow(step, index))
      : [];
  }
  if (props.mode === "network") {
    return [
      ...(layerVisible("fabric") ? props.document.routes.map((route, index) => routeRow(route, index)) : []),
      ...(layerVisible("fabric")
        ? props.document.fabricEvents.map((event, index) => fabricEventRow(event, index))
        : []),
    ];
  }
  return [
    ...(layerVisible("execution") || layerVisible("device")
      ? props.document.stages.flatMap((stage, index) => (stageVisible(stage) ? [stageRow(stage, index)] : []))
      : []),
    ...props.document.events.flatMap((event, index) => (eventVisible(event) ? [eventRow(event, index)] : [])),
    ...(layerVisible("fabric") ? props.document.routes.map((route, index) => routeRow(route, index)) : []),
    ...(layerVisible("fabric") ? props.document.fabricEvents.map((event, index) => fabricEventRow(event, index)) : []),
    ...(showCollectiveTrack.value && layerVisible("collective")
      ? props.document.collective.steps.map((step, index) => collectiveRow(step, index))
      : []),
  ];
});
const largeListStart = computed(() =>
  Math.max(
    0,
    Math.min(
      Math.max(0, evidenceRows.value.length - 1),
      Math.floor(largeListScrollTop.value / LARGE_LIST_ROW_HEIGHT) - LARGE_LIST_OVERSCAN,
    ),
  ),
);
const largeListEnd = computed(() =>
  Math.min(
    evidenceRows.value.length,
    largeListStart.value + Math.ceil(LARGE_LIST_VIEWPORT_HEIGHT / LARGE_LIST_ROW_HEIGHT) + LARGE_LIST_OVERSCAN * 2,
  ),
);
const visibleEvidenceRows = computed(() => evidenceRows.value.slice(largeListStart.value, largeListEnd.value));
const largeListHeight = computed(() => evidenceRows.value.length * LARGE_LIST_ROW_HEIGHT);
const evidenceSummary = computed(() => {
  const rows: Array<[string, number]> = [];
  if (showRunTracks.value) {
    rows.push(["阶段", props.document.stages.length], ["运行期事件", props.document.events.length]);
  }
  if (showFabricTrack.value) {
    rows.push(
      [props.mode === "overview" ? "设备与通信摘要" : "Fabric 路径", props.document.routes.length],
      ["Fabric 事件", props.document.fabricEvents.length],
    );
  }
  if (showCollectiveTrack.value) rows.push(["集合步骤", props.document.collective.steps.length]);
  return rows
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} ${count}`)
    .join(" · ");
});
const selectedEvidenceKey = computed(() => {
  if (props.selectedStageId) return `stage-${props.selectedStageId}`;
  if (props.selectedEventId) return `event-${props.selectedEventId}`;
  if (props.selectedFabricEventId) return `fabric-${props.selectedFabricEventId}`;
  if (props.selectedRouteId) return `route-${props.selectedRouteId}`;
  if (props.selectedCollectiveStepId) return `collective-${props.selectedCollectiveStepId}`;
  return null;
});
const selectedEvidenceIndex = computed(() =>
  selectedEvidenceKey.value ? evidenceRows.value.findIndex((row) => row.key === selectedEvidenceKey.value) : -1,
);

type EvidenceRow = {
  key: string;
  kind: "stage" | "event" | "route" | "fabric" | "collective";
  index: number;
  label: string;
  detail: string;
  sourcePath: string;
  at: string;
};

function stageRow(stage: ReplayStage, index: number): EvidenceRow {
  return {
    key: `stage-${stage.stageId}`,
    kind: "stage",
    index,
    label: stage.label,
    detail: stage.timing ? `${stage.timing.startPs} – ${stage.timing.endPs} ps` : `${stage.pointPs || "未定时"} ps`,
    sourcePath: stage.sourcePath,
    at: stage.timing?.startPs || stage.pointPs || "0",
  };
}

function eventRow(event: ReplayEvent, index: number): EvidenceRow {
  return {
    key: `event-${event.eventId}`,
    kind: "event",
    index,
    label: event.label,
    detail: `${eventTime(event)} ps`,
    sourcePath: event.sourcePath,
    at: eventTime(event),
  };
}

function routeRow(route: ReplayRoute, index: number): EvidenceRow {
  return {
    key: `route-${route.routeId}`,
    kind: "route",
    index,
    label: route.routeId,
    detail: route.actualPath.join(" → ") || "后端未提供实际路径",
    sourcePath: route.sourcePath,
    at: route.timing?.startPs || "0",
  };
}

function fabricEventRow(event: ReplayFabricEvent, index: number): EvidenceRow {
  const at = event.timing.type === "instant" ? event.timing.atPs : event.timing.startPs;
  return {
    key: `fabric-${event.eventId}`,
    kind: "fabric",
    index,
    label: event.label,
    detail: `${event.routeId}${event.linkId ? ` · ${event.linkId}` : ""} · ${at} ps`,
    sourcePath: event.sourcePath,
    at,
  };
}

function collectiveRow(step: ReplayCollectiveStep, index: number): EvidenceRow {
  return {
    key: `collective-${step.stepId}`,
    kind: "collective",
    index,
    label: `${step.collectiveId} · ${step.phaseLabel || step.phaseId}`,
    detail: `round ${step.round} / chunk ${step.chunk} · ${step.timing.startPs} – ${step.timing.endPs} ps`,
    sourcePath: step.sourcePath,
    at: step.timing.startPs,
  };
}

function onLargeListScroll(event: Event) {
  const nextScrollTop = (event.currentTarget as HTMLElement).scrollTop;
  if (largeListFrame !== null) cancelAnimationFrame(largeListFrame);
  largeListFrame = requestAnimationFrame(() => {
    largeListFrame = null;
    largeListScrollTop.value = nextScrollTop;
  });
}

function onLargeListKeydown(event: KeyboardEvent) {
  const viewport = largeListViewport.value;
  if (!viewport) return;
  const page = Math.max(LARGE_LIST_ROW_HEIGHT, viewport.clientHeight - LARGE_LIST_ROW_HEIGHT);
  if (event.key === "Home") viewport.scrollTop = 0;
  else if (event.key === "End") viewport.scrollTop = Math.max(0, largeListHeight.value - viewport.clientHeight);
  else if (event.key === "PageUp") viewport.scrollTop -= page;
  else if (event.key === "PageDown") viewport.scrollTop += page;
  else return;
  event.preventDefault();
  largeListScrollTop.value = viewport.scrollTop;
}

function onLargeEvidenceToggle(event: Event) {
  largeEvidenceExpanded.value = (event.currentTarget as HTMLDetailsElement).open;
}

function activateEvidenceRow(row: EvidenceRow) {
  if (row.kind === "stage") emit("selectStage", props.document.stages[row.index].stageId);
  else if (row.kind === "event") emit("selectEvent", props.document.events[row.index].eventId);
  else if (row.kind === "route") emit("selectRoute", props.document.routes[row.index].routeId);
  else if (row.kind === "fabric") emit("selectFabricEvent", props.document.fabricEvents[row.index].eventId);
  else emit("selectCollectiveStep", props.document.collective.steps[row.index].stepId);
}

function evidenceKindLabel(kind: EvidenceRow["kind"]): string {
  return {
    stage: "阶段",
    event: "运行事件",
    route: "路径",
    fabric: "Fabric 事件",
    collective: "集合步骤",
  }[kind];
}
watch(
  () => props.document.runId,
  () => {
    largeEvidenceExpanded.value = false;
    largeListScrollTop.value = 0;
    void nextTick(() => {
      if (largeListViewport.value) largeListViewport.value.scrollTop = 0;
    });
  },
);
watch(
  selectedEvidenceIndex,
  (index) => {
    if (index < 0) return;
    largeEvidenceExpanded.value = true;
    void nextTick(() => {
      if (!largeListViewport.value) return;
      const top = index * LARGE_LIST_ROW_HEIGHT;
      largeListViewport.value.scrollTop = top;
      largeListScrollTop.value = top;
    });
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  if (largeListFrame !== null) cancelAnimationFrame(largeListFrame);
});
const fallbackEvidenceLabel = computed(() => (hasTimelineRange.value ? "未定时证据" : "无法映射到全局时间轴"));

function point(value: string | null, index = 0, count = 1): number {
  if (value !== null) {
    const percentage = relativePercent(value, props.document.startPs, props.document.endPs);
    if (percentage !== null) return percentage;
  }
  return count > 1 ? (index / (count - 1)) * 100 : 0;
}

function seek(event: Event) {
  if (!props.document.startPs || !props.document.endPs) return;
  const input = event.target as HTMLInputElement;
  const span = BigInt(props.document.endPs) - BigInt(props.document.startPs);
  const offset = (span * BigInt(Math.round(Number(input.value) * 100))) / 10000n;
  emit("update:cursor", String(BigInt(props.document.startPs) + offset));
}

const cursorPoint = computed(() => point(props.cursorPs));
const stageLayout = computed(() => {
  const ends: number[] = [];
  const entries = visibleStages.value.map((stage) => {
    const start = point(stageCursor(stage));
    const width = stage.timing ? Math.max(0, point(stage.timing.endPs) - start) : 0;
    const lane = ends.findIndex((end) => end <= start);
    const row = lane < 0 ? ends.length : lane;
    ends[row] = start + Math.max(width, 2);
    const position = { left: start + "%", top: 7 + row * 33 + "px" };
    return { stage, position, width: width ? width + "%" : "9px", instant: !width, atEnd: start > 75 };
  });
  return { entries, height: ends.length * 33 + 10 + "px" };
});

// Count recorded starts, keeping the first exact timestamp in each bin for seeks.
function density(label: string, times: string[]) {
  const bins = Array.from({ length: 64 }, () => ({ count: 0, first: "" }));
  const start = BigInt(props.document.startPs || "0");
  const span = BigInt(props.document.endPs || "0") - start;
  for (const time of times) {
    const offset = BigInt(time) - start;
    const binIndex = Number((offset * BigInt(bins.length)) / span);
    const bin = bins[Math.min(bins.length - 1, Math.max(0, binIndex))];
    bin.count++;
    if (!bin.first || BigInt(time) < BigInt(bin.first)) bin.first = time;
  }
  return { label, bins, max: Math.max(1, ...bins.map((bin) => bin.count)) };
}
const densityTracks = computed(() => {
  if (!hasTimelineRange.value) return [];
  const rows = [];
  const large = largeTrackState.value;
  if (showRunTracks.value && large.stages)
    rows.push(
      density(
        "阶段开始",
        timedStages.value.map((stage) => stageCursor(stage)!),
      ),
    );
  if (showRunTracks.value && large.events)
    rows.push(
      density(
        "运行期事件",
        timedEvents.value.map((event) => eventTime(event)),
      ),
    );
  if (showFabricTrack.value && large.routes)
    rows.push(
      density(
        "路径开始",
        timedRoutes.value.map((route) => route.timing!.startPs),
      ),
    );
  if (showFabricTrack.value && large.fabricEvents)
    rows.push(
      density(
        "链路事件",
        timedFabricEvents.value.map((event) =>
          event.timing.type === "instant" ? event.timing.atPs : event.timing.startPs,
        ),
      ),
    );
  if (showCollectiveTrack.value && large.collective)
    rows.push(
      density(
        "集合步骤",
        timedCollectiveSteps.value.map((step) => step.timing.startPs),
      ),
    );
  return rows.filter((row) => row.bins.some((bin) => bin.count));
});

function stageCursor(stage: ReplayDocument["stages"][number]): string | null {
  return stage.timing?.startPs || stage.pointPs || null;
}

function activateStage(stage: ReplayDocument["stages"][number]) {
  emit("selectStage", stage.stageId);
  const cursor = stageCursor(stage);
  if (cursor) emit("update:cursor", cursor);
}
</script>

<template>
  <div
    class="replay-timeline"
    :style="{ '--played': cursorPoint + '%' }"
    role="region"
    aria-label="执行回放时间轴"
    data-help-anchor="replay-timeline"
  >
    <h2 class="visually-hidden">执行回放时间轴</h2>
    <div v-if="document.hasValidRange && document.startPs && document.endPs" class="replay-timeline__seek">
      <span>仿真时间</span>
      <div class="replay-ruler">
        <input
          type="range"
          min="0"
          max="100"
          step="0.01"
          :value="cursorPoint"
          aria-label="时间游标"
          :aria-valuetext="`${cursorPs || document.startPs} ps`"
          @input="seek"
        />
        <div class="replay-ruler__labels">
          <span>{{ formatReportedPicoseconds(document.startPs) }}</span
          ><span>{{ formatReportedPicoseconds(document.endPs) }}</span>
        </div>
      </div>
    </div>
    <p v-else class="replay-timeline__empty">没有合法的全局时间区间；仅显示已报告的点事件和阶段摘要。</p>
    <p v-if="hasLargeEvidence" class="replay-timeline__limit" role="status">
      {{ evidenceSummary }} · 原始证据未被截断。<span v-if="densityTracks.length"
        >柱高表示各时段的记录数，点击可跳到首条记录。</span
      >
    </p>
    <div v-if="showRunTracks && visibleStages.length" class="replay-track replay-track--stages">
      <div class="replay-track__label">执行阶段</div>
      <div class="replay-track__canvas" :style="{ height: stageLayout.height }">
        <template v-for="{ stage, position, width, instant, atEnd } in stageLayout.entries" :key="stage.stageId">
          <button
            type="button"
            class="replay-marker replay-marker--stage"
            :class="[
              `replay-marker--${stageState(stage, cursorPs || document.startPs || '0')}`,
              { 'is-selected': selectedStageId === stage.stageId, 'is-instant': instant, 'at-end': atEnd },
            ]"
            :style="{ ...position, width }"
            :aria-pressed="selectedStageId === stage.stageId"
            :aria-label="stage.label"
            :aria-current="selectedStageId === stage.stageId ? 'step' : undefined"
            :title="stage.label"
            @click="activateStage(stage)"
          >
            <span>{{ stage.label }}</span>
          </button>
          <span
            class="replay-stage-evidence"
            :class="{ 'is-visible': selectedStageId === stage.stageId }"
            :style="{ ...position, left: 'clamp(0px, ' + position.left + ', 100% - 124px)' }"
          >
            <ArtifactEvidenceLink :source-path="stage.sourcePath" :label="`${stage.label} 证据`" />
          </span>
        </template>
        <span class="replay-cursor" aria-hidden="true"></span>
      </div>
    </div>
    <div
      v-if="showRunTracks && untimedStages.length"
      class="replay-untimed"
      role="group"
      :aria-label="`${fallbackEvidenceLabel} · 阶段`"
    >
      <span class="replay-untimed__label">{{ hasTimelineRange ? "未定时阶段" : fallbackEvidenceLabel }}</span>
      <div class="replay-untimed__items" role="list">
        <div v-for="stage in visibleUntimedStages" :key="stage.stageId" class="replay-untimed__item" role="listitem">
          <button
            type="button"
            :class="{ 'is-selected': selectedStageId === stage.stageId }"
            :aria-pressed="selectedStageId === stage.stageId"
            @click="activateStage(stage)"
          >
            {{ stage.label }}
          </button>
          <ArtifactEvidenceLink :source-path="stage.sourcePath" label="证据" />
        </div>
      </div>
    </div>
    <div v-if="showRunTracks && visibleOperatorEvents.length" class="replay-track replay-track--operators">
      <div class="replay-track__label">算子替换</div>
      <div class="replay-track__canvas">
        <button
          v-for="(event, eventIndex) in visibleOperatorEvents"
          :key="event.eventId"
          class="replay-marker replay-marker--operator"
          :class="[
            `replay-marker--${eventState(event, cursorPs || document.startPs || '0')}`,
            { 'is-selected': selectedEventId === event.eventId },
          ]"
          :style="{
            left: `${point(event.timing.type === 'interval' ? event.timing.startPs : event.timing.atPs, eventIndex, visibleOperatorEvents.length)}%`,
            width:
              event.timing.type === 'interval'
                ? `${Math.max(point(event.timing.endPs) - point(event.timing.startPs), 1)}%`
                : undefined,
          }"
          type="button"
          :aria-label="`${event.label} ${eventTime(event)} ps`"
          :aria-pressed="selectedEventId === event.eventId"
          @click="emit('selectEvent', event.eventId)"
        >
          <span>{{ event.label }}</span>
          <span class="replay-marker__tooltip">{{ event.detail || event.label }} · {{ eventTime(event) }} ps</span>
        </button>
        <span class="replay-cursor" aria-hidden="true"></span>
      </div>
    </div>
    <div v-if="showRunTracks && visibleRuntimeEvents.length" class="replay-track replay-track--events">
      <div class="replay-track__label">运行期事件</div>
      <div class="replay-track__canvas">
        <button
          v-for="(event, eventIndex) in visibleRuntimeEvents"
          :key="event.eventId"
          class="replay-marker replay-marker--event"
          :data-edge="point(eventTime(event)) > 75 ? 'end' : point(eventTime(event)) < 25 ? 'start' : undefined"
          :class="[
            `replay-marker--${eventState(event, cursorPs || document.startPs || '0')}`,
            { 'is-selected': selectedEventId === event.eventId },
          ]"
          :style="{ left: `${point(eventTime(event), eventIndex, visibleRuntimeEvents.length)}%` }"
          type="button"
          :aria-label="`${event.label} ${eventTime(event)} ps`"
          :aria-pressed="selectedEventId === event.eventId"
          @click="emit('selectEvent', event.eventId)"
        >
          <span class="replay-marker__dot"></span>
          <span class="replay-marker__tooltip">{{ event.label }} · {{ eventTime(event) }} ps</span>
        </button>
        <span class="replay-cursor" aria-hidden="true"></span>
      </div>
    </div>
    <div
      v-if="
        (showRunTracks && untimedEvents.length) ||
        (showFabricTrack && untimedFabricEvents.length) ||
        (showCollectiveTrack && untimedCollectiveSteps.length)
      "
      class="replay-untimed"
      role="group"
      :aria-label="`${fallbackEvidenceLabel} · 运行期`"
    >
      <span class="replay-untimed__label">{{ fallbackEvidenceLabel }}</span>
      <div class="replay-untimed__items" role="list">
        <div
          v-for="event in showRunTracks ? visibleUntimedRuntimeEvents : []"
          :key="`event-${event.eventId}`"
          class="replay-untimed__item"
          role="listitem"
        >
          <button
            type="button"
            :class="{ 'is-selected': selectedEventId === event.eventId }"
            :aria-pressed="selectedEventId === event.eventId"
            @click="emit('selectEvent', event.eventId)"
          >
            {{ event.label }} · {{ eventTime(event) }} ps
          </button>
          <ArtifactEvidenceLink :source-path="event.sourcePath" label="证据" />
        </div>
        <div
          v-for="event in showRunTracks ? visibleUntimedOperatorEvents : []"
          :key="`operator-${event.eventId}`"
          class="replay-untimed__item"
          role="listitem"
        >
          <button
            type="button"
            :class="{ 'is-selected': selectedEventId === event.eventId }"
            :aria-pressed="selectedEventId === event.eventId"
            @click="emit('selectEvent', event.eventId)"
          >
            {{ event.label }} · {{ eventTime(event) }} ps
          </button>
          <ArtifactEvidenceLink :source-path="event.sourcePath" label="证据" />
        </div>
        <div
          v-for="event in showFabricTrack ? visibleUntimedFabricEvents : []"
          :key="`fabric-${event.eventId}`"
          class="replay-untimed__item"
          role="listitem"
        >
          <button
            type="button"
            :class="{ 'is-selected': selectedFabricEventId === event.eventId }"
            :aria-pressed="selectedFabricEventId === event.eventId"
            @click="emit('selectFabricEvent', event.eventId)"
          >
            {{ event.label }} · {{ event.routeId }}
          </button>
          <ArtifactEvidenceLink :source-path="event.sourcePath" label="证据" />
        </div>
        <div
          v-for="step in showCollectiveTrack ? visibleUntimedCollectiveSteps : []"
          :key="`collective-${step.stepId}`"
          class="replay-untimed__item"
          role="listitem"
        >
          <button
            type="button"
            :class="{ 'is-selected': selectedCollectiveStepId === step.stepId }"
            :aria-pressed="selectedCollectiveStepId === step.stepId"
            @click="emit('selectCollectiveStep', step.stepId)"
          >
            {{ step.collectiveId }} · r{{ step.round }} / c{{ step.chunk }}
          </button>
          <ArtifactEvidenceLink :source-path="step.sourcePath" label="证据" />
        </div>
      </div>
    </div>
    <div
      v-if="showFabricTrack && (visibleRoutes.length || visibleFabricEvents.length)"
      class="replay-track replay-track--routes"
    >
      <div class="replay-track__label">{{ mode === "overview" ? "设备与通信" : "Fabric 路径" }}</div>
      <div class="replay-track__canvas">
        <button
          v-for="(route, routeIndex) in visibleRoutes"
          :key="route.routeId"
          type="button"
          class="replay-marker replay-marker--route"
          :class="[`replay-marker--${route.state}`, { 'is-selected': selectedRouteId === route.routeId }]"
          :style="{
            left: `${point(route.timing?.startPs || null, routeIndex, visibleRoutes.length)}%`,
            width: route.timing
              ? `${Math.max(point(route.timing.endPs) - point(route.timing.startPs), 0.8)}%`
              : undefined,
          }"
          :aria-label="`${route.routeId} ${route.state}`"
          :aria-pressed="selectedRouteId === route.routeId"
          @click="emit('selectRoute', route.routeId)"
        >
          <span class="replay-marker__dot"></span>
          <span class="replay-marker__tooltip">{{ route.actualPath.join(" → ") || "后端未提供实际路径" }}</span>
        </button>
        <button
          v-for="event in visibleFabricEvents"
          :key="event.eventId"
          type="button"
          class="replay-marker replay-marker--fabric-event"
          :class="{ 'is-selected': selectedFabricEventId === event.eventId }"
          :aria-label="`${event.label} ${event.routeId}`"
          :aria-pressed="selectedFabricEventId === event.eventId"
          :style="{ left: `${point(event.timing.type === 'instant' ? event.timing.atPs : event.timing.startPs)}%` }"
          @click="emit('selectFabricEvent', event.eventId)"
        >
          <span class="replay-marker__dot"></span>
        </button>
        <span class="replay-cursor" aria-hidden="true"></span>
      </div>
    </div>
    <div
      v-if="showFabricTrack && untimedRoutes.length"
      class="replay-untimed"
      role="group"
      :aria-label="`${fallbackEvidenceLabel} · 路径`"
    >
      <span class="replay-untimed__label">{{ hasTimelineRange ? "未定时路径" : fallbackEvidenceLabel }}</span>
      <div class="replay-untimed__items" role="list">
        <div v-for="route in visibleUntimedRoutes" :key="route.routeId" class="replay-untimed__item" role="listitem">
          <button
            type="button"
            :class="{ 'is-selected': selectedRouteId === route.routeId }"
            :aria-pressed="selectedRouteId === route.routeId"
            @click="emit('selectRoute', route.routeId)"
          >
            {{ route.routeId }} · {{ route.actualPath.join(" → ") || "路径未报告" }}
          </button>
          <ArtifactEvidenceLink :source-path="route.sourcePath" label="证据" />
        </div>
      </div>
    </div>
    <div v-if="showCollectiveTrack && visibleCollectiveSteps.length" class="replay-track replay-track--collective">
      <div class="replay-track__label">集合步骤</div>
      <div class="replay-track__canvas">
        <button
          v-for="step in visibleCollectiveSteps"
          :key="step.stepId"
          type="button"
          class="replay-marker replay-marker--collective"
          :class="{ 'is-selected': selectedCollectiveStepId === step.stepId }"
          :style="{
            left: `${point(step.timing.startPs)}%`,
            width: `${Math.max(point(step.timing.endPs) - point(step.timing.startPs), 0.8)}%`,
          }"
          :aria-label="`${step.collectiveId} ${step.phaseId} round ${step.round} chunk ${step.chunk}`"
          :aria-pressed="selectedCollectiveStepId === step.stepId"
          @click="emit('selectCollectiveStep', step.stepId)"
        >
          <span>{{ step.collectiveId }} · r{{ step.round }} / c{{ step.chunk }}</span>
        </button>
        <span class="replay-cursor" aria-hidden="true"></span>
      </div>
    </div>
    <div v-for="track in densityTracks" :key="track.label" v-memo="[track]" class="replay-track replay-track--density">
      <div class="replay-track__label">{{ track.label }}</div>
      <div class="replay-track__canvas">
        <div class="replay-density">
          <button
            v-for="(bin, index) in track.bins"
            :key="index"
            type="button"
            :disabled="!bin.count"
            :aria-label="track.label + ' · ' + bin.count + ' 条' + (bin.first ? ' · ' + bin.first + ' ps' : '')"
            :title="bin.count ? bin.count + ' 条 · ' + formatReportedPicoseconds(bin.first) : '无记录'"
            @click="emit('update:cursor', bin.first)"
          >
            <span v-if="bin.count" :style="{ height: (bin.count * 100) / track.max + '%' }"></span>
          </button>
        </div>
        <span class="replay-cursor" aria-hidden="true"></span>
      </div>
    </div>
    <details
      v-if="hasLargeEvidence"
      class="replay-large-evidence"
      aria-label="全部回放证据"
      :open="largeEvidenceExpanded"
      @toggle="onLargeEvidenceToggle"
    >
      <summary class="replay-large-evidence__summary">
        <header class="replay-large-evidence__header">
          <div>
            <span class="section-kicker">全部已报告证据</span>
            <h3>逐条查看</h3>
          </div>
          <span class="replay-large-evidence__summary-meta">
            <span class="replay-large-evidence__count">共 {{ evidenceRows.length }} 条</span>
            <span class="replay-large-evidence__summary-caret" aria-hidden="true">⌄</span>
          </span>
        </header>
      </summary>
      <div
        ref="largeListViewport"
        class="replay-large-evidence__viewport"
        role="list"
        :aria-label="`全部回放证据，共 ${evidenceRows.length} 条`"
        tabindex="0"
        @scroll="onLargeListScroll"
        @keydown="onLargeListKeydown"
      >
        <div class="replay-large-evidence__spacer" :style="{ height: `${largeListHeight}px` }">
          <div
            v-for="(row, rowOffset) in visibleEvidenceRows"
            :key="row.key"
            class="replay-large-evidence__row"
            role="listitem"
            :aria-setsize="evidenceRows.length"
            :aria-posinset="largeListStart + rowOffset + 1"
            :style="{ transform: `translateY(${(largeListStart + rowOffset) * LARGE_LIST_ROW_HEIGHT}px)` }"
          >
            <button
              type="button"
              class="replay-large-evidence__select"
              :title="`${row.label} · ${row.detail}`"
              @click="activateEvidenceRow(row)"
            >
              <span class="replay-large-evidence__kind">{{ evidenceKindLabel(row.kind) }}</span>
              <span class="replay-large-evidence__label">{{ row.label }}</span>
              <span class="replay-large-evidence__detail">{{ row.detail }}</span>
            </button>
            <ArtifactEvidenceLink :source-path="row.sourcePath" label="证据" />
          </div>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.replay-timeline {
  min-width: 0;
  padding: 18px 22px 22px;
}

.replay-timeline__seek {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
  margin-bottom: 16px;
}

.replay-timeline__seek input {
  width: 100%;
  margin: 0;
  cursor: ew-resize;
  accent-color: var(--accent);
}
.replay-ruler__labels {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.replay-density {
  display: grid;
  grid-template-columns: repeat(64, minmax(0, 1fr));
  height: 100%;
  gap: 1px;
}
.replay-density button {
  display: flex;
  align-items: end;
  min-width: 0;
  padding: 3px 0;
  border: none;
  background: transparent;
  cursor: pointer;
}
.replay-density button:disabled {
  cursor: default;
}
.replay-density button span {
  width: 100%;
  min-height: 2px;
  border-radius: 3px 3px 0 0;
  background: linear-gradient(var(--accent), color-mix(in srgb, var(--accent) 42%, var(--surface)));
  transform-origin: bottom;
  animation: density-rise 520ms var(--ease-emphasized) backwards;
}
@keyframes density-rise {
  from {
    transform: scaleY(0);
  }
}
.replay-density button:is(:hover, :focus-visible) span {
  background: var(--accent-hover);
}
.replay-track--stages .replay-track__canvas::before,
.replay-track--density .replay-track__canvas::before {
  display: none;
}
.replay-track__canvas::after {
  content: "";
  position: absolute;
  inset: 0;
  width: var(--played);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  border-radius: 6px 0 0 6px;
  pointer-events: none;
}
.replay-track--density .replay-cursor::before {
  content: "";
  position: absolute;
  left: -3px;
  top: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 0 2px var(--surface);
}
.replay-marker--stage.is-instant {
  border-radius: 5px;
  margin-left: -5px;
  background: var(--accent);
  overflow: visible;
}
.replay-marker--stage.is-instant span {
  position: absolute;
  top: 0;
  left: 10px;
  color: var(--ink-soft);
  line-height: 17px;
  background: var(--surface-subtle);
  border-radius: 4px;
  max-width: min(90px, 21vw);
  font-size: 11px;
}
.replay-marker--stage.at-end span {
  left: auto;
  right: 10px;
}
.replay-track--stages {
  max-height: 340px;
  overflow-y: auto;
  overflow-x: hidden;
  padding-inline: 7px;
  margin-inline: -7px;
}

.replay-timeline__seek span {
  color: var(--muted);
  font: 600 var(--text-xs) var(--font-mono);
}

.replay-timeline__empty {
  margin: 0 0 16px;
  color: var(--muted);
  font-size: var(--text-sm);
}

.replay-track {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 12px;
  align-items: center;
  min-height: 60px;
  padding: 7px 0;
}

.replay-track__label {
  color: var(--muted);
  font-size: var(--text-xs);
}

.replay-track__canvas {
  position: relative;
  min-width: 0;
  height: 42px;
  border-top: 1px solid var(--line-strong);
  border-bottom: 1px solid var(--line-strong);
  background: var(--surface-subtle);
}

.replay-track__canvas::before {
  position: absolute;
  inset: 20px 0 auto;
  border-top: 1px dashed var(--line);
  content: "";
}

.replay-marker {
  position: absolute;
  top: 7px;
  min-width: 4px;
  height: 27px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  color: var(--ink);
  background: var(--accent-soft);
  cursor: pointer;
  text-align: left;
}

.replay-marker:focus-visible {
  z-index: 2;
  outline: 2px solid var(--accent-hover);
  outline-offset: 2px;
}

.replay-marker--stage {
  overflow: hidden;
  border: 1px solid var(--accent);
  background: var(--accent-soft);
}

.replay-marker--stage span {
  display: block;
  overflow: hidden;
  padding: 4px 8px;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.replay-marker--stage .artifact-evidence-link {
  display: none;
}

.replay-marker--event {
  top: 13px;
  width: 10px;
  height: 16px;
  margin-left: -5px;
  border: 2px solid color-mix(in srgb, var(--warning) 72%, var(--panel-strong));
  border-radius: 50%;
  background: var(--warning);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--warning) 18%, transparent);
}

.replay-marker--operator {
  top: 7px;
  overflow: hidden;
  min-width: 7px;
  height: 27px;
  border: 1px solid color-mix(in srgb, var(--accent) 76%, var(--line-strong));
  background: color-mix(in srgb, var(--accent-soft) 82%, var(--surface));
  box-shadow: 0 2px 5px -4px var(--accent);
}

.replay-marker--operator > span:first-child {
  display: block;
  overflow: hidden;
  padding: 4px 6px;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
}

.replay-marker--completed {
  opacity: 1;
}

.replay-marker--pending {
  border-color: var(--line-strong);
  color: var(--muted);
  background: var(--surface-muted);
  opacity: 1;
}

.replay-marker--active {
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 3px color-mix(in srgb, var(--accent) 15%, transparent);
  opacity: 1;
}

.replay-marker.is-selected {
  box-shadow:
    0 0 0 2px var(--accent-hover),
    0 4px 10px -6px var(--accent);
  z-index: 2;
}

.replay-marker__dot {
  display: block;
  width: 100%;
  height: 100%;
}

.replay-marker__tooltip {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  overflow-wrap: anywhere;
  display: none;
  width: max-content;
  max-width: min(200px, 36vw);
  padding: 5px 7px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  color: var(--ink);
  background: var(--panel-strong);
  box-shadow: var(--shadow);
  font-size: 11px;
  transform: translateX(-50%);
  z-index: 3;
}

.replay-marker[data-edge="end"] .replay-marker__tooltip {
  transform: translateX(-100%);
}
.replay-marker[data-edge="start"] .replay-marker__tooltip {
  transform: none;
}
.replay-marker:hover .replay-marker__tooltip,
.replay-marker:focus-visible .replay-marker__tooltip {
  display: block;
}

.replay-cursor {
  position: absolute;
  left: var(--played);
  top: -5px;
  bottom: -5px;
  width: 2px;
  background: var(--danger);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--danger) 32%, transparent);
  pointer-events: none;
}

.replay-timeline__limit {
  margin: -8px 0 14px;
  color: var(--muted);
  font-size: var(--text-xs);
}

.replay-large-evidence {
  min-width: 0;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.replay-large-evidence__summary {
  display: block;
  cursor: pointer;
  list-style: none;
}
.replay-large-evidence__summary::-webkit-details-marker {
  display: none;
}
.replay-large-evidence__summary:focus-visible {
  outline: 2px solid var(--accent-hover);
  outline-offset: 4px;
  border-radius: var(--radius-control);
}
.replay-large-evidence__summary-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.replay-large-evidence__summary-caret {
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  transform: rotate(0deg);
  transition: transform 160ms var(--ease-standard);
}
.replay-large-evidence[open] .replay-large-evidence__summary-caret {
  transform: rotate(180deg);
}

.replay-large-evidence__header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.replay-large-evidence__header h3 {
  margin: 3px 0 0;
  font-size: 15px;
}

.replay-large-evidence__count {
  color: var(--muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.replay-large-evidence__viewport {
  position: relative;
  height: min(360px, 42vh);
  min-height: 180px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface-subtle);
  contain: strict;
}

.replay-large-evidence__spacer {
  position: relative;
  min-width: 0;
}

.replay-large-evidence__row {
  position: absolute;
  top: 0;
  inset-inline: 0;
  display: grid;
  grid-template-columns: max-content minmax(0, 0.8fr) minmax(0, 1.4fr) max-content;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 4px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 76%, transparent);
  background: var(--surface);
}

.replay-large-evidence__select {
  display: grid;
  grid-column: 1 / span 3;
  grid-template-columns: max-content minmax(0, 0.8fr) minmax(0, 1.4fr);
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 32px;
  padding: 0;
  border: 0;
  color: var(--ink);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.replay-large-evidence__select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.replay-large-evidence__kind {
  color: var(--muted);
  font-size: 10px;
  text-transform: uppercase;
}

.replay-large-evidence__label,
.replay-large-evidence__detail {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
}

.replay-large-evidence__detail {
  color: var(--muted);
  font-family: var(--font-mono);
}

@media (max-width: 700px) {
  .replay-large-evidence__row {
    grid-template-columns: max-content minmax(0, 1fr) max-content;
  }

  .replay-large-evidence__select {
    grid-template-columns: max-content minmax(0, 1fr);
  }

  .replay-large-evidence__detail {
    grid-column: 2 / -1;
  }
}
.replay-marker--route {
  top: 7px;
  height: 27px;
  border: 1px solid var(--accent);
  border-radius: 3px;
  background: var(--accent-soft);
}
.replay-marker--route.replay-marker--partial,
.replay-marker--route.replay-marker--no_path {
  border-style: dashed;
  border-color: var(--line-strong);
  background: var(--surface-muted);
}
.replay-marker--route.replay-marker--route_unavailable,
.replay-marker--route.replay-marker--topology_identity_mismatch {
  border-color: var(--danger-ink);
  background: var(--surface-muted);
}
.replay-marker--fabric-event {
  top: 13px;
  width: 8px;
  height: 16px;
  margin-left: -4px;
  border-radius: 50%;
  background: var(--warning);
}
.replay-marker--fabric-event.is-selected {
  box-shadow: 0 0 0 2px var(--accent-hover);
  z-index: 2;
}
.replay-marker--collective {
  top: 7px;
  height: 27px;
  overflow: hidden;
  border: 1px solid var(--positive-ink);
  color: var(--ink);
  background: color-mix(in srgb, var(--positive-ink) 16%, transparent);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.replay-marker--collective span {
  display: block;
  overflow: hidden;
  padding: 5px 6px;
  font-size: 10px;
  text-overflow: ellipsis;
}
.replay-stage-evidence {
  position: absolute;
  z-index: 3;
  max-width: 124px;
  margin-top: 1px;
  border-radius: 5px;
  visibility: hidden;
  background: var(--surface);
  white-space: nowrap;
}
.replay-marker--stage:is(:hover, :focus-visible) + .replay-stage-evidence,
.replay-stage-evidence:is(.is-visible, :hover, :focus-within) {
  visibility: visible;
}

.replay-untimed {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  margin-top: 4px;
  color: var(--muted);
  font-size: var(--text-xs);
}
.replay-untimed__label {
  padding-top: 6px;
}
.replay-untimed__items {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.replay-untimed__item {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  align-items: center;
  padding: 4px 0;
}
.replay-untimed__item button {
  min-width: 0;
  padding: 4px 7px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-control);
  color: var(--ink-soft);
  background: var(--surface-muted);
  text-align: left;
}
.replay-untimed__item button.is-selected,
.replay-untimed__item button:hover {
  border-color: var(--accent);
  color: var(--ink);
  background: var(--accent-soft);
}
</style>
