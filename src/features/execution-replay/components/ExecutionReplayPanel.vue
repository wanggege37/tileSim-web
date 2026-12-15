<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { routeLocationKey, type LocationQuery } from "vue-router";
import { OperatorEvidencePanel } from "../../execution-inspector";
import type { ApiManifestResponse, ArtifactManifestResponse } from "../../../contracts/bridge-api";
import type { ReportBundle, RunInputs } from "../../../contracts/report-model";
import { useExecutionReplayQuery } from "../queries/useExecutionReplayQuery";
import { routeStateLabel } from "../model/coverage";
import { t } from "../../../i18n";
import { normalizeReplayDocument } from "../model/normalize";
import { nextPlaybackTime, nextStageTime } from "../model/playback";
import { clampReplaySpeed, DEFAULT_REPLAY_SPEED } from "../model/speed";
import ReplayControls from "./ReplayControls.vue";
import ReplayWorkspace from "./ReplayWorkspace.vue";
import ReplayCoverageState from "./ReplayCoverageState.vue";
import ReplayLayerSelector from "./ReplayLayerSelector.vue";
import {
  defaultReplayLayerVisibility,
  replayEventLayer,
  replayStageLayer,
  type ReplayLayerVisibility,
} from "../model/layers";

const props = defineProps<{
  runId: string | null;
  bundle: ReportBundle;
  inputs: RunInputs;
  artifactManifest: ArtifactManifestResponse | null;
  backendIdentity: string;
  schemaSetRevision: string;
  bridgeManifest: ApiManifestResponse | null;
  concise?: boolean;
  runName?: string;
}>();
const route = inject(routeLocationKey, null) || { query: {} as LocationQuery };
function applyRouteSeek() {
  const value = route.query.cursor_ps;
  if (
    typeof value === "string" &&
    /^\d+$/.test(value) &&
    route.query.run === props.runId &&
    route.query.backend_identity === props.backendIdentity &&
    route.query.schema_revision === props.schemaSetRevision &&
    props.artifactManifest?.artifacts.some(
      (e) => e.artifact_id === "request-attribution" && e.sha256 === route.query.artifact_sha256,
    )
  ) {
    stopPlayback();
    writeCursor(value);
    selectedEventId.value =
      document.value.events.find((event) => event.fragmentId === route.query.fragment)?.eventId || null;
  }
}
watch(
  () => [
    route.query.cursor_ps,
    props.runId,
    route.query.run,
    props.backendIdentity,
    props.schemaSetRevision,
    props.artifactManifest,
  ],
  applyRouteSeek,
  { flush: "post" },
);

const query = useExecutionReplayQuery({
  runId: computed(() => props.runId),
  backendRevision: computed(() => props.backendIdentity),
  schemaSetRevision: computed(() => props.schemaSetRevision),
  artifactManifest: computed(() => props.artifactManifest),
  bridgeManifest: computed(() => props.bridgeManifest),
  runtimeTrace: computed(() => props.inputs.runtime_trace),
});
const isPlaying = ref(false);
const preview = ref(true);
const speed = ref(DEFAULT_REPLAY_SPEED);
const cursorPs = ref<string | null>(null);
const selectedEventId = ref<string | null>(null);
const selectedRouteId = ref<string | null>(null);
const selectedFabricEventId = ref<string | null>(null);
const selectedCollectiveStepId = ref<string | null>(null);
const selectedStageId = ref<string | null>(null);
const layersCustomized = ref(false);
const layerVisibility = ref<ReplayLayerVisibility>({
  operator: false,
  kernel: true,
  wave: false,
  fragment: true,
  buffer: true,
  execution: true,
  request: false,
  scheduling: false,
  kv: false,
  device: true,
  collective: true,
  fabric: true,
  topology: true,
  output: false,
});
const motionPreference = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const reducedMotion = ref(motionPreference?.matches ?? false);
let frame: number | null = null;
let lastFrame: number | null = null;
let remainder = 0n;

const document = computed(() =>
  normalizeReplayDocument({
    runId: props.runId,
    backendIdentity: props.backendIdentity,
    schemaSetRevision: props.schemaSetRevision,
    artifactSha256: query.artifactSha.value,
    envelope: props.bundle.execution_envelope,
    requestAttribution: query.result.value.requestAttribution,
    runtimeEvents: query.result.value.runtimeEvents,
    runtimeRequests: query.result.value.runtimeRequests,
    fabricRoutes: query.result.value.fabricRoutes,
    collectiveSteps: query.result.value.collectiveSteps,
    metrics: props.bundle.metrics,
    // Topology is bound to the verified artifact manifest and fetched through
    // the same evidence path as Fabric/collective data. Never fall back to
    // the editable input snapshot here: it is not sufficient evidence for
    // replay path highlighting.
    topology: query.result.value.topology,
  }),
);
const evidenceCount = computed(
  () =>
    [
      ...document.value.events,
      ...document.value.stages,
      ...document.value.routes,
      ...document.value.fabricEvents,
      ...document.value.collective.steps,
    ].filter((item) => item.availability !== "unsupported_schema").length,
);
const activeCursor = computed(() => cursorPs.value || document.value.startPs || "0");
const selectedFragmentId = computed(() =>
  selectedEventId.value
    ? document.value.events.find((event) => event.eventId === selectedEventId.value)?.fragmentId
    : undefined,
);
const canStepStage = computed(() =>
  document.value.stages.some(
    (stage) => layerVisibility.value[replayStageLayer(stage)] && (stage.timing || stage.pointPs),
  ),
);

function writeCursor(value: string | null) {
  remainder = 0n;
  cursorPs.value = value || "0";
}
const routeHeadline = computed(() => {
  if (document.value.fabricRouteState !== "no_path") return routeStateLabel(document.value.fabricRouteState);
  return document.value.routes.some((route) => route.hasInterval) ? "路径细节未报告" : "后端未提供实际路径";
});
const hasSuccessfulEvidence = computed(
  () =>
    document.value.stages.some((stage) => stage.availability !== "unsupported_schema") ||
    [
      query.result.value.runtimeEvents,
      query.result.value.runtimeRequests,
      query.result.value.fabricRoutes,
      query.result.value.collectiveSteps,
      query.result.value.topology,
    ].some((payload) => payload?.availability === "available"),
);
const playbackTimes = computed<string[]>(() =>
  [
    ...new Set(
      [
        ...document.value.events
          .filter((event) => {
            const layer = replayEventLayer(event);
            return layer ? layerVisibility.value[layer] : layerVisibility.value.scheduling || layerVisibility.value.kv;
          })
          .flatMap((event) =>
            event.timing.type === "interval" ? [event.timing.startPs, event.timing.endPs] : [event.timing.atPs],
          ),
        ...document.value.stages
          .filter((stage) => layerVisibility.value[replayStageLayer(stage)])
          .flatMap((stage) => [stage.timing?.startPs, stage.timing?.endPs, stage.pointPs])
          .filter((value): value is string => Boolean(value)),
        ...document.value.routes
          .filter(() => layerVisibility.value.fabric)
          .flatMap((route) => [route.timing?.startPs, route.timing?.endPs])
          .filter((value): value is string => Boolean(value)),
        ...document.value.fabricEvents.flatMap((event) =>
          layerVisibility.value.fabric
            ? event.timing.type === "interval"
              ? [event.timing.startPs, event.timing.endPs]
              : [event.timing.atPs]
            : [],
        ),
        ...document.value.collective.steps.flatMap((step) =>
          layerVisibility.value.collective ? [step.timing.startPs, step.timing.endPs] : [],
        ),
      ].filter((value): value is string => Boolean(value)),
    ),
  ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)),
);
const documentSignature = computed(() =>
  [
    props.runId || "none",
    query.queryKey.value.join("|"),
    document.value.startPs || "",
    document.value.endPs || "",
    document.value.stages
      .map((stage) => `${stage.stageId}:${stage.timing?.startPs || stage.pointPs || ""}:${stage.timing?.endPs || ""}`)
      .join(","),
    document.value.events
      .map((event) => {
        const timing =
          event.timing.type === "instant" ? event.timing.atPs : `${event.timing.startPs}-${event.timing.endPs}`;
        return `${event.eventId}:${event.kind}:${timing}:${event.state || ""}`;
      })
      .join(","),
    document.value.routes
      .map(
        (route) =>
          `${route.routeId}:${route.state}:${route.actualPath.join(">")}:${route.linkIds.join(">")}:${
            route.timing ? `${route.timing.startPs}-${route.timing.endPs}` : ""
          }`,
      )
      .join(","),
    document.value.fabricEvents
      .map((event) => {
        const timing =
          event.timing.type === "instant" ? event.timing.atPs : `${event.timing.startPs}-${event.timing.endPs}`;
        return `${event.eventId}:${event.routeId}:${event.linkId || ""}:${timing}`;
      })
      .join(","),
    document.value.collective.steps
      .map(
        (step) =>
          `${step.stepId}:${step.collectiveId}:${step.phaseId}:${step.round}:${step.chunk}:${step.timing.startPs}-${step.timing.endPs}:${step.sourceDevice}->${step.destinationDevice}:${step.bytes}`,
      )
      .join(","),
    document.value.topology.nodes.map((node) => `${node.id}:${node.label}:${node.deviceType || ""}`).join(","),
    document.value.topology.links.map((link) => `${link.id}:${link.source}->${link.destination}`).join(","),
  ].join(";"),
);

function resetCursor() {
  // Reset is a playback command as well as a seek. Leaving RAF alive here
  // makes the cursor jump back and immediately run forward again, which is
  // especially confusing when the reset button is used while paused.
  stopPlayback();
  writeCursor(document.value.startPs || playbackTimes.value[0] || null);
  selectedEventId.value = null;
  selectedRouteId.value = null;
  selectedFabricEventId.value = null;
  selectedCollectiveStepId.value = null;
  selectedStageId.value = null;
}

function stopPlayback() {
  isPlaying.value = false;
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
  lastFrame = null;
}

function tick(now: number) {
  if (!isPlaying.value) return;
  const { startPs, endPs, hasValidRange } = document.value;
  if (!startPs || !endPs || !hasValidRange) return stopPlayback();
  const elapsed = Math.min(250, Math.max(0, now - (lastFrame ?? now)));
  lastFrame = now;
  // Scale the elapsed time only. The trace and its fractional carry stay exact,
  // even on a 1 ps trace or when the absolute timestamp exceeds 2^53.
  const span = BigInt(endPs) - BigInt(startPs);
  const rate = preview.value ? 1 / 30 : speed.value;
  const numerator = span * BigInt(Math.round(elapsed * rate * 1e9)) + remainder;
  const next = BigInt(activeCursor.value) + numerator / 1_000_000_000_000n;
  remainder = numerator % 1_000_000_000_000n;
  if (next >= BigInt(endPs)) {
    writeCursor(endPs);
    stopPlayback();
    return;
  }
  cursorPs.value = String(next);
  frame = requestAnimationFrame(tick);
}

function togglePlayback() {
  if (!document.value.startPs || !document.value.endPs || !document.value.hasValidRange || !playbackTimes.value.length)
    return;
  if (reducedMotion.value) return step(1);
  if (isPlaying.value) stopPlayback();
  else {
    // Reaching the end is a normal playback state. Starting playback again
    // must replay the trace from its beginning instead of scheduling a frame
    // that immediately stops at the already-reached end boundary.
    if (BigInt(activeCursor.value) >= BigInt(document.value.endPs)) {
      writeCursor(document.value.startPs);
    }
    isPlaying.value = true;
    lastFrame = 0;
    frame = requestAnimationFrame(tick);
  }
}

function step(direction: 1 | -1) {
  stopPlayback();
  writeCursor(nextPlaybackTime(activeCursor.value, playbackTimes.value, direction));
}

function stepStage(direction: 1 | -1) {
  stopPlayback();
  writeCursor(
    nextStageTime(
      activeCursor.value,
      document.value.stages.filter((stage) => layerVisibility.value[replayStageLayer(stage)]),
      direction,
    ),
  );
}

const collectiveTimes = computed(() =>
  [
    ...new Set(
      document.value.collective.steps.flatMap((step) =>
        layerVisibility.value.collective ? [step.timing.startPs, step.timing.endPs] : [],
      ),
    ),
  ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)),
);

function stepCollective(direction: 1 | -1) {
  stopPlayback();
  if (!collectiveTimes.value.length) return;
  writeCursor(nextPlaybackTime(activeCursor.value, collectiveTimes.value, direction));
}

function seekCursor(value: string) {
  stopPlayback();
  writeCursor(value);
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A", "SUMMARY"].includes(target.tagName) ||
      target.getAttribute("role") === "button")
  )
    return;
  if (event.key === " ") {
    event.preventDefault();
    togglePlayback();
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    if (event.shiftKey) stepStage(1);
    else step(1);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (event.shiftKey) stepStage(-1);
    else step(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    resetCursor();
  } else if (event.key === "End") {
    event.preventDefault();
    stopPlayback();
    writeCursor(document.value.endPs || playbackTimes.value.at(-1) || null);
  }
}

function selectEvent(id: string) {
  stopPlayback();
  selectedEventId.value = id;
  selectedRouteId.value = null;
  selectedFabricEventId.value = null;
  selectedCollectiveStepId.value = null;
  selectedStageId.value = null;
  const event = document.value.events.find((item) => item.eventId === id);
  if (event) writeCursor(event.timing.type === "instant" ? event.timing.atPs : event.timing.startPs);
}

function selectRoute(id: string) {
  stopPlayback();
  selectedRouteId.value = id;
  selectedEventId.value = null;
  selectedFabricEventId.value = null;
  selectedCollectiveStepId.value = null;
  selectedStageId.value = null;
  const route = document.value.routes.find((item) => item.routeId === id);
  if (route?.timing) writeCursor(route.timing.startPs);
  else if (route?.events[0]) {
    writeCursor(
      route.events[0].timing.type === "instant" ? route.events[0].timing.atPs : route.events[0].timing.startPs,
    );
  }
}

function selectFabricEvent(id: string) {
  const event = document.value.fabricEvents.find((item) => item.eventId === id);
  if (!event) return;
  stopPlayback();
  selectedFabricEventId.value = id;
  selectedCollectiveStepId.value = null;
  selectedEventId.value = null;
  selectedStageId.value = null;
  selectedRouteId.value = event.routeId;
  writeCursor(event.timing.type === "instant" ? event.timing.atPs : event.timing.startPs);
}

function selectCollectiveStep(id: string) {
  const step = document.value.collective.steps.find((item) => item.stepId === id);
  if (!step) return;
  stopPlayback();
  selectedCollectiveStepId.value = id;
  selectedFabricEventId.value = null;
  selectedEventId.value = null;
  selectedStageId.value = null;
  selectedRouteId.value = null;
  writeCursor(step.timing.startPs);
}

function selectStage(id: string) {
  const stage = document.value.stages.find((item) => item.stageId === id);
  if (!stage) return;
  stopPlayback();
  selectedStageId.value = id;
  selectedEventId.value = null;
  selectedRouteId.value = null;
  selectedFabricEventId.value = null;
  selectedCollectiveStepId.value = null;
  writeCursor(stage.timing?.startPs || stage.pointPs || cursorPs.value);
}

watch(
  [documentSignature, query.queryKey, () => query.result.value.loading],
  ([, key, loading], [, previousKey, wasLoading]) => {
    // The envelope is visible before the larger replay artifacts arrive. Keep an explicit
    // stage selection through that single load, never across run, manifest or backend changes.
    if (
      wasLoading &&
      !loading &&
      key === previousKey &&
      selectedStageId.value &&
      document.value.stages.some((stage) => stage.stageId === selectedStageId.value)
    )
      return;
    resetCursor();
    applyRouteSeek();
  },
  { immediate: true },
);
let appliedLayerIdentity = "";
watch(
  () =>
    [
      document.value.runId || "none",
      document.value.artifactSha256 || "none",
      document.value.stages.length,
      document.value.events.length,
      document.value.routes.length,
      document.value.fabricEvents.length,
      document.value.collective.steps.length,
      document.value.topology.nodes.length,
      document.value.topology.links.length,
    ].join(":"),
  () => {
    const identity = `${document.value.runId || "none"}:${document.value.artifactSha256 || "none"}`;
    if (identity !== appliedLayerIdentity) {
      appliedLayerIdentity = identity;
      layersCustomized.value = false;
    }
    if (!layersCustomized.value) layerVisibility.value = defaultReplayLayerVisibility(document.value);
  },
  { immediate: true },
);

function onLayerVisibility(next: ReplayLayerVisibility) {
  layersCustomized.value = true;
  layerVisibility.value = next;
  if (!playbackTimes.value.length) stopPlayback();
}
function updateSpeed(value: number | null) {
  preview.value = value === null;
  if (value !== null) speed.value = clampReplaySpeed(value);
  lastFrame = null;
}

function syncMotion() {
  reducedMotion.value = motionPreference?.matches ?? false;
  if (reducedMotion.value) stopPlayback();
}
function pauseWhenHidden() {
  if (globalThis.document.hidden) stopPlayback();
}
onMounted(() => {
  motionPreference?.addEventListener?.("change", syncMotion);
  globalThis.document.addEventListener("visibilitychange", pauseWhenHidden);
});
onBeforeUnmount(() => {
  motionPreference?.removeEventListener?.("change", syncMotion);
  globalThis.document.removeEventListener("visibilitychange", pauseWhenHidden);
  stopPlayback();
});
</script>

<template>
  <section
    class="panel execution-replay-panel"
    tabindex="0"
    aria-label="执行回放"
    data-help-anchor="replay-controls"
    aria-keyshortcuts="Space ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End"
    @keydown="onKeydown"
  >
    <ReplayCoverageState
      :document="document"
      :run-name="runName"
      :evidence-count="evidenceCount"
      :route-headline="routeHeadline"
      :error="query.result.value.error"
      :concise="concise"
    />
    <p v-if="query.result.value.loading" class="panel-empty-copy">正在校验并读取运行期事件…</p>
    <p v-else-if="query.result.value.error && !hasSuccessfulEvidence" class="panel-empty-copy" role="alert">
      {{ t("回放记录读取失败") }}
    </p>
    <p v-else-if="query.result.value.error" class="panel-empty-copy" role="status">
      {{ t("部分记录读取失败，仍可查看其余记录。") }}
    </p>
    <ReplayControls
      v-if="!concise"
      :is-playing="isPlaying"
      :speed="speed"
      :preview="preview"
      :can-play="Boolean(document.hasValidRange && document.startPs && document.endPs && playbackTimes.length > 0)"
      :can-step="playbackTimes.length > 0"
      :can-step-stage="canStepStage"
      :reduced-motion="reducedMotion"
      :cursor-ps="cursorPs"
      :can-step-collective="collectiveTimes.length > 0"
      @toggle="togglePlayback"
      @reset="resetCursor"
      @previous="step(-1)"
      @next="step(1)"
      @previous-stage="stepStage(-1)"
      @next-stage="stepStage(1)"
      @previous-collective="stepCollective(-1)"
      @next-collective="stepCollective(1)"
      @update:speed="updateSpeed"
    />

    <details v-if="!concise" class="replay-display-options">
      <summary>显示</summary>
      <ReplayLayerSelector :document="document" :visibility="layerVisibility" @update:visibility="onLayerVisibility" />
    </details>
    <ReplayWorkspace
      v-if="!concise"
      :key="`${document.runId || 'none'}:${document.artifactSha256 || 'none'}`"
      :document="document"
      :cursor-ps="cursorPs"
      :selected-event-id="selectedEventId"
      :selected-route-id="selectedRouteId"
      :selected-fabric-event-id="selectedFabricEventId"
      :selected-collective-step-id="selectedCollectiveStepId"
      :selected-stage-id="selectedStageId"
      :visible-layers="layerVisibility"
      @select-event="selectEvent"
      @select-route="selectRoute"
      @select-fabric-event="selectFabricEvent"
      @select-collective-step="selectCollectiveStep"
      @select-stage="selectStage"
      @update:cursor="seekCursor"
    />
    <component
      :is="concise ? 'div' : 'details'"
      class="replay-operator"
      :open="!concise && Boolean(route.query.fragment)"
    >
      <summary v-if="!concise">{{ t("算子执行详情") }}</summary>
      <OperatorEvidencePanel
        :concise="true"
        :fragment-id="selectedFragmentId"
        :run-id="runId"
        :backend-identity="backendIdentity"
        :schema-set-revision="schemaSetRevision"
        :artifact-manifest="artifactManifest"
        :bridge-manifest="bridgeManifest"
        :cursor-ps="activeCursor"
        @seek="
          stopPlayback();
          writeCursor($event);
        "
      />
    </component>
  </section>
</template>

<style scoped>
.execution-replay-panel {
  overflow: visible;
}
.execution-replay-panel:focus-visible {
  outline: 2px solid var(--accent-hover);
  outline-offset: 3px;
}
.replay-operator > summary,
.replay-display-options summary {
  padding: 10px 22px;
  color: var(--ink-soft);
  cursor: pointer;
}
.replay-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 14px 22px;
}
@media (min-width: 881px) and (min-height: 680px) {
  .replay-controls {
    position: sticky;
    top: 66px;
    z-index: 6;
    box-shadow: 0 7px 14px -13px color-mix(in srgb, var(--ink) 45%, transparent);
  }
}
</style>
