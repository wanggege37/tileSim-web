<script setup lang="ts">
import { reportLabel } from "../../../lib/subsystem-labels";
import { computed } from "vue";
import ArtifactEvidenceLink from "../../../components/ArtifactEvidenceLink.vue";
import { reportedCollectiveAlgorithmLabel } from "../../../lib/dense-reporting";
import { eventState } from "../model/playback";
import { eventTime, executionSubsystemLabel } from "../model/normalize";
import type { ReplayDocument } from "../model/types";
import { useAssistantSelection } from "../../agent-copilot-shell";

const props = defineProps<{
  document: ReplayDocument;
  cursorPs: string | null;
  selectedEventId: string | null;
  selectedRouteId?: string | null;
  selectedFabricEventId?: string | null;
  selectedCollectiveStepId?: string | null;
  selectedStageId?: string | null;
}>();
// Details re-renders on every playback cursor update. Build identity maps once
// per document so an 8k-event replay does not rescan every evidence array for
// each field in the selected-details template.
const eventById = computed(() => new Map(props.document.events.map((event) => [event.eventId, event])));
const routeById = computed(() => new Map(props.document.routes.map((route) => [route.routeId, route])));
const fabricEventById = computed(() => new Map(props.document.fabricEvents.map((event) => [event.eventId, event])));
const collectiveStepById = computed(() => new Map(props.document.collective.steps.map((step) => [step.stepId, step])));
const stageById = computed(() => new Map(props.document.stages.map((stage) => [stage.stageId, stage])));
const selectedEvent = computed(() => eventById.value.get(props.selectedEventId ?? ""));
const selectedRoute = computed(() => routeById.value.get(props.selectedRouteId ?? ""));
const selectedFabricEvent = computed(() => fabricEventById.value.get(props.selectedFabricEventId ?? ""));
const selectedCollectiveStep = computed(() => collectiveStepById.value.get(props.selectedCollectiveStepId ?? ""));
const selectedStage = computed(() => stageById.value.get(props.selectedStageId ?? ""));
useAssistantSelection(() => {
  // Read the moving cursor only on send. Selection changes follow the visible detail, including events within a route.
  const replay = { page: "replay" as const, runId: props.document.runId, readCursor: () => props.cursorPs };
  if (selectedFabricEvent.value)
    return {
      ...replay,
      kind: "网络事件",
      sourcePath: selectedFabricEvent.value.sourcePath,
      label: selectedFabricEvent.value.label,
    };
  if (selectedCollectiveStep.value)
    return {
      ...replay,
      kind: "集合步骤",
      sourcePath: selectedCollectiveStep.value.sourcePath,
      label: selectedCollectiveStep.value.sourceDevice + " → " + selectedCollectiveStep.value.destinationDevice,
    };
  if (selectedStage.value)
    return {
      ...replay,
      kind: "执行阶段",
      sourcePath: selectedStage.value.sourcePath,
      label: selectedStage.value.label,
    };
  if (selectedRoute.value)
    return {
      ...replay,
      kind: "网络路径",
      sourcePath: selectedRoute.value.sourcePath,
      label: selectedRoute.value.actualPath.join(" → ") || selectedRoute.value.routeId,
    };
  if (selectedEvent.value)
    return {
      ...replay,
      kind: "回放事件",
      sourcePath: selectedEvent.value.sourcePath,
      label: selectedEvent.value.label,
    };
});
const fabricEventTime = (event: ReplayDocument["fabricEvents"][number]) =>
  event.timing.type === "instant" ? event.timing.atPs : `${event.timing.startPs} – ${event.timing.endPs}`;
</script>

<template>
  <aside class="replay-details" aria-label="回放事件详情">
    <template v-if="selectedFabricEvent">
      <div class="replay-details__heading">
        <span class="section-kicker">当前 Fabric 事件</span>
        <h3>{{ selectedFabricEvent.label }}</h3>
      </div>
      <dl class="replay-details__facts">
        <div>
          <dt>路径</dt>
          <dd>
            <code>{{ selectedFabricEvent.routeId }}</code>
          </dd>
        </div>
        <div v-if="selectedRoute">
          <dt>实际路径</dt>
          <dd>
            <code>{{ selectedRoute.actualPath.join(" → ") || "后端未提供实际路径" }}</code>
          </dd>
        </div>
        <div>
          <dt>时间</dt>
          <dd>
            <code>{{ fabricEventTime(selectedFabricEvent) }} ps</code>
          </dd>
        </div>
        <div>
          <dt>链路</dt>
          <dd>
            <code>{{ selectedFabricEvent.linkId || "未报告" }}</code>
          </dd>
        </div>
      </dl>
      <ArtifactEvidenceLink
        class="replay-details__source"
        :source-path="selectedFabricEvent.sourcePath"
        label="查看事件证据"
      />
    </template>
    <template v-else-if="selectedCollectiveStep">
      <div class="replay-details__heading">
        <span class="section-kicker">当前集合步骤</span>
        <h3>{{ selectedCollectiveStep.collectiveId }}</h3>
      </div>
      <dl class="replay-details__facts">
        <div>
          <dt>阶段</dt>
          <dd>
            <span>{{ selectedCollectiveStep.phaseLabel || selectedCollectiveStep.phaseId }}</span>
          </dd>
        </div>
        <div v-if="selectedCollectiveStep.collectiveAlgorithm || selectedCollectiveStep.requestedCollectiveAlgorithm">
          <dt>集合算法</dt>
          <dd>
            <template
              v-if="selectedCollectiveStep.requestedCollectiveAlgorithm && selectedCollectiveStep.collectiveAlgorithm"
            >
              请求 {{ reportedCollectiveAlgorithmLabel(selectedCollectiveStep.requestedCollectiveAlgorithm) }} ·
              后端报告
              {{ reportedCollectiveAlgorithmLabel(selectedCollectiveStep.collectiveAlgorithm) }}
            </template>
            <template v-else-if="selectedCollectiveStep.collectiveAlgorithm">
              后端报告 / 实际算法 {{ reportedCollectiveAlgorithmLabel(selectedCollectiveStep.collectiveAlgorithm) }}
            </template>
          </dd>
        </div>
        <div>
          <dt>round / chunk</dt>
          <dd>
            <code>{{ selectedCollectiveStep.round }} / {{ selectedCollectiveStep.chunk }}</code>
          </dd>
        </div>
        <div>
          <dt>时间</dt>
          <dd>
            <code>{{ selectedCollectiveStep.timing.startPs }} – {{ selectedCollectiveStep.timing.endPs }} ps</code>
          </dd>
        </div>
        <div>
          <dt>路径</dt>
          <dd>
            <code>{{ selectedCollectiveStep.sourceDevice }} → {{ selectedCollectiveStep.destinationDevice }}</code>
          </dd>
        </div>
        <div>
          <dt>bytes</dt>
          <dd>
            <code>{{ selectedCollectiveStep.bytes }}</code>
          </dd>
        </div>
        <div>
          <dt>依赖</dt>
          <dd>
            <code>
              {{
                selectedCollectiveStep.dependencies === null
                  ? "未报告"
                  : selectedCollectiveStep.dependencies!.length
                    ? selectedCollectiveStep.dependencies!.join(", ")
                    : "无依赖"
              }}
            </code>
          </dd>
        </div>
      </dl>
      <ArtifactEvidenceLink
        class="replay-details__source"
        :source-path="selectedCollectiveStep.sourcePath"
        label="查看步骤证据"
      />
    </template>
    <template v-else-if="selectedStage">
      <div class="replay-details__heading">
        <span class="section-kicker">当前执行阶段</span>
        <h3>{{ selectedStage.label }}</h3>
      </div>
      <dl class="replay-details__facts">
        <div>
          <dt>子系统</dt>
          <dd>
            {{ executionSubsystemLabel(selectedStage.subsystem) }}
          </dd>
        </div>
        <div v-if="selectedStage.timing">
          <dt>时间</dt>
          <dd>
            <code>{{ selectedStage.timing!.startPs }} – {{ selectedStage.timing!.endPs }} ps</code>
          </dd>
        </div>
      </dl>
      <ArtifactEvidenceLink
        class="replay-details__source"
        :source-path="selectedStage.sourcePath"
        label="查看阶段证据"
      />
    </template>
    <template v-else-if="selectedRoute">
      <div class="replay-details__heading">
        <span class="section-kicker">当前路径</span>
        <h3>{{ selectedRoute.state === "available" ? "已报告物理路径" : "路径详情" }}</h3>
      </div>
      <dl class="replay-details__facts">
        <div v-if="selectedRoute.collectiveAlgorithm || selectedRoute.requestedCollectiveAlgorithm">
          <dt>集合算法</dt>
          <dd>
            <template v-if="selectedRoute.requestedCollectiveAlgorithm && selectedRoute.collectiveAlgorithm">
              请求 {{ reportedCollectiveAlgorithmLabel(selectedRoute.requestedCollectiveAlgorithm) }} · 后端报告
              {{ reportedCollectiveAlgorithmLabel(selectedRoute.collectiveAlgorithm) }}
            </template>
            <template v-else-if="selectedRoute.collectiveAlgorithm">
              后端报告 / 实际算法 {{ reportedCollectiveAlgorithmLabel(selectedRoute.collectiveAlgorithm) }}
            </template>
          </dd>
        </div>
        <div>
          <dt>状态</dt>
          <dd>
            {{
              selectedRoute.state === "available"
                ? "路径已报告"
                : selectedRoute.state === "partial"
                  ? "路径部分报告"
                  : selectedRoute.state === "route_unavailable"
                    ? "路径不可用"
                    : selectedRoute.state === "topology_identity_mismatch"
                      ? "拓扑身份不一致"
                      : selectedRoute.hasInterval
                        ? "路径细节未报告"
                        : "后端未提供实际路径"
            }}
          </dd>
        </div>
        <div>
          <dt>实际路径</dt>
          <dd>
            <code>{{ selectedRoute.actualPath.join(" → ") || "后端未提供实际路径" }}</code>
          </dd>
        </div>
        <div>
          <dt>链路</dt>
          <dd>
            <code>{{ selectedRoute.linkIds.join(", ") || "未报告" }}</code>
          </dd>
        </div>
        <div v-if="selectedRoute.timing">
          <dt>开始 / 完成</dt>
          <dd>
            <code>{{ selectedRoute.timing!.startPs }} – {{ selectedRoute.timing!.endPs }} ps</code>
          </dd>
        </div>
        <div>
          <dt>Fabric 事件</dt>
          <dd>{{ selectedRoute.events.length ? `${selectedRoute.events.length} 个已报告事件` : "未报告" }}</dd>
        </div>
      </dl>
      <ul v-if="selectedRoute.events.length" class="replay-details__fabric-events">
        <li v-for="event in selectedRoute.events" :key="event.eventId">
          <span>{{ event.label }}</span>
          <code>{{ event.linkId || "link 未报告" }}</code>
          <code>{{ fabricEventTime(event) }} ps</code>
          <ArtifactEvidenceLink :source-path="event.sourcePath" label="查看事件证据" />
        </li>
      </ul>
      <ArtifactEvidenceLink
        class="replay-details__source"
        :source-path="selectedRoute.sourcePath"
        label="查看路径证据"
      />
    </template>
    <template v-else-if="selectedEvent">
      <div class="replay-details__heading">
        <span class="section-kicker">当前事件</span>
        <h3>{{ selectedEvent.label }}</h3>
      </div>
      <dl class="replay-details__facts">
        <div>
          <dt>状态</dt>
          <dd>
            {{
              eventState(selectedEvent, cursorPs || document.startPs || "0") === "active"
                ? "进行中"
                : eventState(selectedEvent, cursorPs || document.startPs || "0") === "completed"
                  ? "已发生"
                  : "待发生"
            }}
          </dd>
        </div>
        <div>
          <dt>模拟时间</dt>
          <dd>
            <code>{{ eventTime(selectedEvent) }} ps</code>
          </dd>
        </div>
        <div>
          <dt>请求 / 批次</dt>
          <dd>
            <code>{{ selectedEvent.requestId || "未报告" }}</code> /
            <code>{{ selectedEvent.batchId || "未报告" }}</code>
          </dd>
        </div>
        <div v-if="selectedEvent.state">
          <dt>报告状态</dt>
          <dd>{{ selectedEvent.state }}</dd>
        </div>
      </dl>
      <p v-if="selectedEvent.detail" class="replay-details__detail">{{ reportLabel(selectedEvent.detail) }}</p>
      <ArtifactEvidenceLink
        class="replay-details__source"
        :source-path="selectedEvent.sourcePath"
        label="查看事件证据"
      />
    </template>
    <p v-else class="panel-empty-copy">选择一个事件查看详情。阶段证据保留在时间轴中。</p>
  </aside>
</template>

<style scoped>
.replay-details {
  min-width: 0;
  padding: 18px 20px;
  background: var(--surface-subtle);
}

.replay-details__heading h3 {
  margin: 4px 0 14px;
  font-size: 17px;
}

.replay-details dl {
  display: grid;
  gap: 9px;
  margin: 0;
}

.replay-details dl > div {
  display: grid;
  grid-template-columns: minmax(72px, 0.4fr) minmax(0, 1fr);
  gap: 10px;
}

.replay-details dt {
  color: var(--muted);
  font-size: var(--text-xs);
}

.replay-details dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: var(--text-sm);
}

.replay-details__detail {
  color: var(--ink-soft);
  font-size: var(--text-sm);
}

.replay-details__source {
  margin-top: 12px;
}

.replay-details__fabric-events {
  display: grid;
  gap: 6px;
  margin: 14px 0 0;
  padding: 0;
  list-style: none;
}
.replay-details__fabric-events li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) max-content;
  gap: 4px 8px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface);
  font-size: var(--text-xs);
  transition:
    border-color var(--motion-interaction) var(--ease-standard),
    background-color var(--motion-interaction) var(--ease-standard),
    transform var(--motion-interaction) var(--ease-emphasized);
}
.replay-details__fabric-events li:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
  transform: translateX(2px);
}
.replay-details__fabric-events li span {
  font-weight: 600;
}
.replay-details__fabric-events li code {
  overflow-wrap: anywhere;
}

@media (max-width: 900px) {
  .replay-details {
    border-top: 1px solid var(--line);
    border-left: 0;
  }
}
</style>
