<script setup lang="ts">
import { computed, ref } from "vue";
import type { ReplayDocument } from "../model/types";
import type { ReplayLayerVisibility } from "../model/layers";
import type { ReplayMode } from "../model/modes";
import { collectiveParticipants, replayModeDefinitions } from "../model/modes";
import ReplayCollectivePanel from "./ReplayCollectivePanel.vue";
import ReplayModeTabs from "./ReplayModeTabs.vue";
import ReplayDetailsPanel from "./ReplayDetailsPanel.vue";
import ReplayTimeline from "./ReplayTimeline.vue";
import ReplayTopologyCanvas from "./ReplayTopologyCanvas.vue";

const props = defineProps<{
  document: ReplayDocument;
  cursorPs: string | null;
  selectedEventId: string | null;
  selectedRouteId: string | null;
  selectedFabricEventId: string | null;
  selectedCollectiveStepId: string | null;
  selectedStageId: string | null;
  visibleLayers: ReplayLayerVisibility;
}>();
const emit = defineEmits<{
  "update:cursor": [cursorPs: string];
  selectEvent: [eventId: string];
  selectRoute: [routeId: string];
  selectFabricEvent: [eventId: string];
  selectCollectiveStep: [stepId: string];
  selectStage: [stageId: string];
}>();

const mode = ref<ReplayMode>("overview");
const participants = computed(() => collectiveParticipants(props.document));
const physicalRoutes = computed(() =>
  props.document.routes.filter((route) => route.actualPath.length >= 2 && route.state === "available"),
);
const selectedStep = computed(() => (mode.value === "network" ? null : props.selectedCollectiveStepId));
</script>

<template>
  <div class="replay-workspace" data-replay-workspace :data-mode="mode">
    <ReplayModeTabs v-model="mode" />

    <div
      :key="mode"
      role="tabpanel"
      :aria-label="replayModeDefinitions.find((item) => item.key === mode)?.label"
      :class="mode === 'overview' ? 'replay-workspace__overview' : 'replay-workspace__mode'"
    >
      <ReplayTimeline
        :document="document"
        :cursor-ps="cursorPs"
        :selected-event-id="selectedEventId"
        :selected-route-id="selectedRouteId"
        :selected-fabric-event-id="selectedFabricEventId"
        :selected-collective-step-id="selectedStep"
        :selected-stage-id="selectedStageId"
        :visible-layers="visibleLayers"
        :mode="mode"
        @select-event="emit('selectEvent', $event)"
        @select-route="emit('selectRoute', $event)"
        @select-fabric-event="emit('selectFabricEvent', $event)"
        @select-collective-step="emit('selectCollectiveStep', $event)"
        @select-stage="emit('selectStage', $event)"
        @update:cursor="emit('update:cursor', $event)"
      />
      <ReplayDetailsPanel
        v-if="selectedEventId || selectedStageId || selectedRouteId || selectedFabricEventId || selectedStep"
        :document="document"
        :cursor-ps="cursorPs"
        :selected-event-id="selectedEventId"
        :selected-route-id="selectedRouteId"
        :selected-fabric-event-id="selectedFabricEventId"
        :selected-collective-step-id="selectedStep"
        :selected-stage-id="selectedStageId"
      />
      <ReplayTopologyCanvas
        :document="document"
        :selected-route-id="selectedRouteId"
        :selected-fabric-event-id="selectedFabricEventId"
        :selected-collective-step-id="selectedStep"
        :cursor-ps="cursorPs"
        :visible-layers="visibleLayers"
        :mode="mode"
        @select-route="emit('selectRoute', $event)"
      />
      <p v-if="mode === 'collective' && !physicalRoutes.length" class="replay-mode-empty replay-mode-empty--inset">
        真实路径未报告；集合参与者不会被当作物理链路。
      </p>
      <details v-if="mode === 'collective'" class="replay-workspace__more">
        <summary>逻辑参与者 · {{ participants.length }} 个集合，与物理路径分开查看</summary>
        <section class="replay-mode-card replay-mode-card--collective">
          <div v-if="participants.length" class="replay-participant-grid">
            <article v-for="participant in participants" :key="participant.id" class="replay-participant-card">
              <header>
                <strong>{{ participant.id }}</strong
                ><span>{{ participant.stepCount }} 步</span>
              </header>
              <dl>
                <div>
                  <dt>发送方</dt>
                  <dd>
                    <code>{{ participant.sourceDevices.join("、") }}</code>
                  </dd>
                </div>
                <div>
                  <dt>接收方</dt>
                  <dd>
                    <code>{{ participant.destinationDevices.join("、") }}</code>
                  </dd>
                </div>
                <div>
                  <dt>bytes</dt>
                  <dd>
                    <code>{{ participant.bytes.join("、") }}</code>
                  </dd>
                </div>
              </dl>
            </article>
          </div>
          <p v-else class="replay-mode-empty">集合参与者未报告；不会从拓扑或阶段顺序推断参与者。</p>
        </section>
        <ReplayCollectivePanel
          :collective="document.collective"
          :selected-step-id="selectedCollectiveStepId"
          :visible="visibleLayers.collective"
          @select-step="emit('selectCollectiveStep', $event)"
        />
      </details>
    </div>
  </div>
</template>
<style scoped>
.replay-workspace {
  min-width: 0;
  container-type: inline-size;
}
.replay-workspace > [role="tabpanel"] {
  animation: replay-switch var(--motion-panel) var(--ease-emphasized) backwards;
}
@keyframes replay-switch {
  from {
    transform: translateY(8px);
  }
}
@container (min-width: 880px) {
  .replay-workspace > [role="tabpanel"]:has(.replay-topology__canvas) {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
    grid-template-rows: auto 1fr;
    align-items: start;
  }
  .replay-workspace > [role="tabpanel"]:has(.replay-topology__canvas) > .replay-topology {
    grid-column: 2;
    grid-row: 1 / 3;
    border-left: 1px solid var(--line);
    border-top: 0;
  }
  .replay-workspace__more,
  .replay-mode-empty--inset {
    grid-column: 1/-1;
  }
}
.replay-workspace__overview,
.replay-workspace__mode {
  min-width: 0;
}
.replay-workspace__more {
  border-top: 1px solid var(--line);
}
.replay-workspace__more summary {
  padding: 12px 22px;
  color: var(--ink-soft);
  cursor: pointer;
}
.replay-mode-card {
  min-width: 0;
  padding: 18px 22px 22px;
  border-top: 1px solid var(--line);
  background: var(--surface-subtle);
}
.replay-participant-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  gap: 8px;
}
.replay-participant-card {
  overflow-wrap: anywhere;
  min-width: 0;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface);
}
.replay-participant-card header {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--ink);
}
.replay-participant-card header strong {
  min-width: 0;
}
.replay-participant-card header span {
  flex-shrink: 0;
}
.replay-participant-card header span,
.replay-participant-card dt {
  color: var(--muted);
  font-size: 10px;
}
.replay-participant-card dl {
  display: grid;
  gap: 6px;
  margin: 11px 0 0;
}
.replay-participant-card dl div {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  gap: 6px;
}
.replay-participant-card dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}
.replay-mode-empty {
  margin: 0;
  padding: 10px 12px;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-control);
  color: var(--muted);
  background: var(--surface);
  font-size: var(--text-sm);
}
.replay-mode-empty--inset {
  margin: 0 22px 12px;
}
</style>
