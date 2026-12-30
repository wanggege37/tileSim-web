<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { GitCompareArrows, Pencil, RefreshCw, Search, Trash2, X } from "@lucide/vue";
import { cancelHistoryRun } from "../features/run-history";
import RunCopyLink from "../components/RunCopyLink.vue";
import CopyRunConfig from "../components/CopyRunConfig.vue";
import SharedRunHistory from "../components/SharedRunHistory.vue";
import ComparisonPanel from "../components/ComparisonPanel.vue";
import EmptyState from "../components/EmptyState.vue";
import RunFailureDetails from "../components/RunFailureDetails.vue";
import { runFailure } from "../lib/run-failure";
import ModalDialog from "../components/ModalDialog.vue";
import StatusPill from "../components/StatusPill.vue";
import { formatDate, formatNumber, statusLabel } from "../lib/format";
import { useDashboard } from "../store/dashboard";
import { copyWorkloadOptions } from "../lib/workload-draft";
import { backendVersion } from "../lib/run-version";
import { useI18n } from "../i18n";

const props = defineProps({ allRuns: Boolean });
const personal = Boolean(globalThis.window?.tilesimAccount);
const shared = computed(() => personal && props.allRuns);
const {
  state,
  setView,
  filteredRuns,
  loadHistory,
  openRun,
  toggleComparison,
  clearComparisons,
  renameRun,
  deleteRun,
  notify,
} = useDashboard();
const { t } = useI18n();
function canRepeat(run) {
  return (
    !shared.value &&
    state.capabilities?.workload_intake === true &&
    run.input_mode === "workload" &&
    ((run.workload_resource?.resource_id === "dense_pd_handoff" && run.pd_handoff) ||
      (run.workload_resource?.resource_id === "dense_timing" && run.report_mode === "request_metrics_only"))
  );
}
function repeat(run, full = false) {
  const { resource_id, sha256 } = run.workload_resource;
  copyWorkloadOptions({
    resource_id,
    sha256,
    pd_handoff: run.pd_handoff,
    report_mode: full ? "full" : run.report_mode,
  });
  setView("experiment");
}
const cancelling = ref("");
const cancelKeys = new Map();
async function cancelActiveRun(id) {
  if (cancelling.value || !window.confirm(t("确认取消这次运行？"))) return;
  cancelling.value = id;
  try {
    const identity = state.bridge.identity?.cancel_backend_identity;
    const revision = state.bridge.manifest?.schema_set_revision;
    if (!identity || !revision) return;
    const binding = JSON.stringify([id, identity, revision]);
    const key =
      cancelKeys.get(binding) ??
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
    cancelKeys.set(binding, key);
    const status = await cancelHistoryRun(id, identity, revision, key);
    cancelKeys.delete(binding);
    if (status === "confirmed_cancelled") notify(t("已确认取消运行"), "positive");
    else if (status === "already_terminal") notify(t("该运行已结束。"), "info");
    else if (status === "cancel_unknown") notify(t("取消尚未确认，请查看运行状态。"), "info");
    else notify(t("取消请求未被接受。"), "danger");
  } catch (error) {
    notify(error.message, "danger");
  } finally {
    cancelling.value = "";
    await loadHistory({ refresh: true, quiet: true });
  }
}
const failureId = ref("");
const failedRun = computed(() =>
  state.history.runs.find((run) => run.run_id === failureId.value && run.status === "failed"),
);
const renameTarget = ref(null);
const renameValue = ref("");
const deleteTarget = ref(null);
const pageSize = 25;
const requestedPage = ref(1);
const selectedStatus = ref("");
const statusCounts = computed(() => {
  const counts = new Map();
  for (const run of filteredRuns.value) {
    const status = run.status || "unknown";
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return counts;
});
const matchingRuns = computed(() =>
  selectedStatus.value
    ? filteredRuns.value.filter((run) => (run.status || "unknown") === selectedStatus.value)
    : filteredRuns.value,
);
watch(statusCounts, (counts) => {
  if (counts.size < 2 || !counts.has(selectedStatus.value)) selectedStatus.value = "";
});
const pageCount = computed(() => Math.max(1, Math.ceil(matchingRuns.value.length / pageSize)));
const currentPage = computed(() => Math.min(requestedPage.value, pageCount.value));
const visibleRuns = computed(() =>
  matchingRuns.value.slice((currentPage.value - 1) * pageSize, currentPage.value * pageSize),
);
const historyPending = computed(() => state.history.loading || (state.bridge.checking && !state.bridge.connected));
watch([() => state.history.query, selectedStatus], () => {
  requestedPage.value = 1;
});
let refreshTimer;
function refreshSkillHistory() {
  if (!shared.value && !document.hidden && !historyPending.value) void loadHistory({ quiet: true, refresh: true });
}
onMounted(() => {
  if (import.meta.env.MODE !== "personal") return;
  refreshTimer = setInterval(refreshSkillHistory, 10000);
  document.addEventListener("visibilitychange", refreshSkillHistory);
});
onUnmounted(() => {
  clearInterval(refreshTimer);
  document.removeEventListener("visibilitychange", refreshSkillHistory);
});
const inputModeLabels = {
  workload: "已登记工作负载",
  skill: "Skill 同步",
  skill_import: "本机导入（未验证来源）",
  json: "JSON 输入",
  controls: "表单配置",
  legacy: "旧版输入",
};

function inputModeLabel(value) {
  return t(inputModeLabels[value] || value || "旧版输入");
}

function canDelete(run) {
  return ["completed", "failed", "incomplete"].includes(run.status);
}

function beginRename(run) {
  renameTarget.value = run;
  renameValue.value = run.run_name || t("未命名实验");
}
async function submitRename() {
  const value = renameValue.value.trim();
  if (!value) return notify(t("实验名称不能为空。"), "danger");
  try {
    await renameRun(renameTarget.value.run_id, value);
    renameTarget.value = null;
  } catch (error) {
    notify(t("重命名失败：{message}", { message: error.message }), "danger");
  }
}
async function submitDelete() {
  if (!deleteTarget.value) return;
  const runId = deleteTarget.value.run_id;
  try {
    await deleteRun(runId);
    deleteTarget.value = null;
  } catch (error) {
    notify(t("删除失败：{message}", { message: error.message }), "danger");
  }
}
</script>

<template>
  <div class="view-stack history-view">
    <nav v-if="personal" class="history-scopes" :aria-label="t('记录范围')">
      <RouterLink
        :to="{ name: 'history', query: { ...$route.query, scope: undefined } }"
        :class="{ active: !shared }"
        >{{ t("我的记录") }}</RouterLink
      >
      <RouterLink :to="{ name: 'history', query: { ...$route.query, scope: 'all' } }" :class="{ active: shared }">{{
        t("全部记录")
      }}</RouterLink>
    </nav>
    <SharedRunHistory v-if="shared" />
    <template v-else>
      <section class="history-toolbar" data-help-anchor="history-runs">
        <div v-if="statusCounts.size > 1" class="history-status-filter" role="group" :aria-label="t('按运行状态筛选')">
          <button type="button" :aria-pressed="!selectedStatus" @click="selectedStatus = ''">
            {{ t("全部") }} <span>{{ filteredRuns.length }}</span>
          </button>
          <button
            v-for="[status, count] in statusCounts"
            :key="status"
            type="button"
            :aria-pressed="selectedStatus === status"
            @click="selectedStatus = status"
          >
            {{ statusLabel(status) }} <span>{{ count }}</span>
          </button>
        </div>
        <div class="search-field">
          <Search :size="17" aria-hidden="true" /><input
            v-model="state.history.query"
            type="search"
            :aria-label="t('搜索实验名称、运行 ID 或输入模式')"
            :placeholder="t('搜索实验名称、运行 ID 或输入模式')"
          />
        </div>
        <button
          class="button button--secondary"
          :disabled="historyPending || !state.bridge.connected"
          @click="loadHistory({ refresh: true })"
        >
          <RefreshCw :size="16" aria-hidden="true" :class="{ spin: state.history.loading }" />{{ t("刷新") }}
        </button>
      </section>

      <div v-if="state.history.error" class="history-notice history-notice--error" role="alert">
        <strong>{{ t("运行记录加载失败") }}</strong>
        <span>{{ state.history.error }}</span>
        <small v-if="state.history.runs.length">{{ t("保留上次加载的记录；请刷新重试。") }}</small>
      </div>
      <div v-else-if="!state.bridge.connected && !historyPending" class="history-notice" role="status">
        <strong>{{ t("本地执行服务未连接") }}</strong>
        <span>{{ t("连接恢复后可刷新运行记录；已有记录暂不更新。") }}</span>
      </div>
      <p v-if="historyPending" class="history-loading" role="status">{{ t("正在加载运行记录…") }}</p>

      <article class="panel history-panel" data-help-anchor="history-open" :aria-busy="historyPending">
        <EmptyState
          v-if="!filteredRuns.length && !historyPending && state.bridge.connected && !state.history.error"
          :title="state.history.query.trim() ? '没有匹配的运行' : '尚无运行记录'"
          description=""
          :action-label="state.history.query.trim() ? '' : '新建实验'"
          :action-to="state.history.query.trim() ? '' : '/experiment'"
        />
        <button
          v-if="!filteredRuns.length && state.history.query.trim()"
          class="text-button history-clear"
          @click="state.history.query = ''"
        >
          {{ t("清除搜索") }}
        </button>
        <div
          v-if="filteredRuns.length"
          class="history-table-scroll"
          role="region"
          :aria-label="t('运行记录')"
          tabindex="0"
        >
          <table class="history-table">
            <caption class="visually-hidden">
              {{
                t("运行记录")
              }}
            </caption>
            <thead>
              <tr>
                <th scope="col">{{ t("实验与运行标识") }}</th>
                <th scope="col">{{ t("状态与输入") }}</th>
                <th scope="col">{{ t("端到端") }} <span>µs</span></th>
                <th scope="col">{{ t("吞吐") }} <span>req/s</span></th>
                <th scope="col">{{ t("操作") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="run in visibleRuns"
                :key="run.run_id"
                class="run-row"
                :class="{ selected: state.history.selected.includes(run.run_id) }"
              >
                <td>
                  <button
                    class="run-main"
                    :disabled="!['completed', 'failed'].includes(run.status)"
                    @click="run.status === 'failed' ? (failureId = run.run_id) : openRun(run.run_id)"
                  >
                    <strong>{{ run.run_name || t("未命名实验") }}</strong
                    ><small
                      ><template v-if="run.report_mode === 'request_metrics_only'">{{ t("精简报告") }} · </template>
                      <template v-if="run.pd_handoff"
                        >{{ run.pd_handoff.layout_id }} ·
                        {{ run.pd_handoff.chunk_bytes ? run.pd_handoff.chunk_bytes + " B" : t("整次传输") }}
                        · </template
                      >{{ run.run_id }} · {{ backendVersion(run).slice(0, 10) || t("版本未知") }}</small
                    ></button
                  ><time class="run-created" :datetime="run.created_at">{{ formatDate(run.created_at) }}</time>
                </td>
                <td>
                  <div class="run-kind">
                    <StatusPill :value="run.status || 'unknown'" /><small>{{ inputModeLabel(run.input_mode) }}</small>
                  </div>
                  <button
                    v-if="run.status === 'failed'"
                    type="button"
                    class="text-button failure-link"
                    :title="runFailure(run).reason"
                    @click="failureId = run.run_id"
                  >
                    {{ t("失败原因") }}
                  </button>
                </td>
                <td class="run-metric">
                  <strong>{{ formatNumber(run.digest?.end_to_end_latency_us) }}</strong>
                </td>
                <td class="run-metric">
                  <strong>{{ formatNumber(run.digest?.throughput_requests_per_second) }}</strong>
                </td>
                <td>
                  <div class="run-actions" data-help-anchor="history-compare">
                    <button
                      v-if="
                        run.status === 'running' &&
                        state.bridge.identity?.cancel_backend_identity &&
                        state.bridge.manifest?.schema_set_revision
                      "
                      type="button"
                      class="button button--secondary button--small"
                      :disabled="!!cancelling"
                      @click="cancelActiveRun(run.run_id)"
                    >
                      {{ t("取消本次运行") }}
                    </button>
                    <template v-if="canRepeat(run)">
                      <button class="button button--secondary button--small" @click="repeat(run)">
                        {{ t("复制并预检") }}
                      </button>
                      <button
                        v-if="run.report_mode === 'request_metrics_only'"
                        class="button button--secondary button--small"
                        @click="repeat(run, true)"
                      >
                        {{ t("完整重跑") }}
                      </button>
                    </template>
                    <CopyRunConfig v-if="personal && run.can_copy" :run-id="run.run_id" compact />
                    <button class="icon-button" :title="t('重命名')" @click="beginRename(run)">
                      <Pencil :size="16" /></button
                    ><button
                      class="icon-button"
                      :title="t('删除本地运行记录')"
                      :aria-label="t('删除本地运行记录')"
                      :disabled="!canDelete(run)"
                      @click="deleteTarget = run"
                    >
                      <Trash2 :size="16" /></button
                    ><button
                      class="button button--secondary button--small"
                      :disabled="run.status !== 'completed'"
                      :aria-pressed="state.history.selected.includes(run.run_id)"
                      @click="toggleComparison(run.run_id)"
                    >
                      <GitCompareArrows :size="15" />{{
                        state.history.selected.includes(run.run_id) ? t("已选择") : t("对比")
                      }}
                    </button>
                    <RunCopyLink v-if="personal && run.can_copy" :run-id="run.run_id" />
                  </div>
                  <small
                    v-if="
                      personal &&
                      !canRepeat(run) &&
                      run.can_copy === false &&
                      ['completed', 'failed'].includes(run.status)
                    "
                    class="copy-unavailable"
                  >
                    {{ t("缺少可共享的完整配置") }}
                  </small>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <nav v-if="pageCount > 1" class="history-pagination" :aria-label="t('运行记录分页')">
          <span>{{
            t("第 {page} / {pages} 页 · {count} 条匹配", {
              page: currentPage,
              pages: pageCount,
              count: matchingRuns.length,
            })
          }}</span>
          <button
            class="button button--secondary button--small"
            :disabled="currentPage === 1"
            @click="requestedPage = currentPage - 1"
          >
            {{ t("上一页") }}
          </button>
          <button
            class="button button--secondary button--small"
            :disabled="currentPage === pageCount"
            @click="requestedPage = currentPage + 1"
          >
            {{ t("下一页") }}
          </button>
        </nav>
      </article>

      <details v-if="state.history.selected.length" class="panel compare-shell" data-help-anchor="history-results">
        <summary class="panel-header panel-header--row">
          <div>
            <h2>{{ t("两次运行对比") }}</h2>
            <small>{{ t("已选择 {count} 个运行 · 按需展开", { count: state.history.selected.length }) }}</small>
          </div>
        </summary>
        <div class="compare-shell__actions">
          <button v-if="state.history.selected.length" class="text-button" @click="clearComparisons">
            <X :size="15" />{{ t("清除选择") }}
          </button>
        </div>
        <ComparisonPanel />
      </details>

      <ModalDialog :open="Boolean(failedRun)" :title="t('失败原因')" @close="failureId = ''">
        <RunFailureDetails v-if="failedRun" :failure="failedRun" />
      </ModalDialog>
      <ModalDialog :open="Boolean(renameTarget)" :title="t('重命名实验')" @close="renameTarget = null">
        <form class="modal-form" @submit.prevent="submitRename">
          <label>{{ t("实验名称") }}<input v-model="renameValue" maxlength="80" autofocus /></label>
          <div>
            <button type="button" class="button button--ghost" @click="renameTarget = null">{{ t("取消") }}</button
            ><button type="submit" class="button button--primary">{{ t("保存") }}</button>
          </div>
        </form>
      </ModalDialog>
      <ModalDialog :open="Boolean(deleteTarget)" :title="t('删除本地运行记录？')" @close="deleteTarget = null">
        <form class="modal-form" @submit.prevent="submitDelete">
          <p>{{ t("运行结果和工件会从本地记录目录永久删除。") }}</p>
          <div>
            <button type="button" class="button button--ghost" @click="deleteTarget = null">{{ t("取消") }}</button
            ><button type="submit" class="button button--danger">{{ t("删除") }}</button>
          </div>
        </form>
      </ModalDialog>
    </template>
  </div>
</template>

<style scoped>
.history-scopes ~ .history-panel .history-table {
  min-width: 940px;
}
.history-scopes ~ .history-panel .history-table th:last-child {
  width: 354px;
}
.copy-unavailable {
  display: block;
  margin-top: 4px;
  color: var(--muted);
  font-size: var(--text-xs);
}
.history-scopes {
  display: flex;
  gap: 24px;
  border-bottom: 1px solid var(--line);
}
.history-scopes a {
  font-weight: 600;
  text-decoration: none;
  color: var(--muted);
  padding: 8px 2px 12px;
  border-bottom: 2px solid transparent;
}
.history-scopes a.active {
  color: var(--accent-ink);
  border-color: var(--accent);
}
.failure-link {
  margin-top: 6px;
  color: var(--danger);
  font-size: var(--text-sm);
}
</style>
