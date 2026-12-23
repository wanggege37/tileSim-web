<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { RefreshCw, Search, SquareArrowOutUpRight } from "@lucide/vue";
import { useI18n } from "../i18n";
import { useDashboard } from "../store/dashboard";
import { formatDate, statusLabel } from "../lib/format";
import { reportLabel } from "../lib/subsystem-labels";
import StatusPill from "./StatusPill.vue";
import CopyRunConfig from "./CopyRunConfig.vue";
import { fetchSharedPage } from "../features/run-history";

const { t } = useI18n();
const { state } = useDashboard();
const term = ref("");
const q = ref("");
const page = ref(1);
const source = ref("");
const status = ref("");
const sources = { web: "网页", skill: "Skill 同步", direct: "匿名直跑", import: "本机导入（未验证来源）" };
const statuses = ["preparing", "running", "completed", "failed", "incomplete", "cancelled"];
watch(term, (value, _, cleanup) => {
  const timer = setTimeout(() => {
    q.value = value.trim();
  }, 300);
  cleanup(() => clearTimeout(timer));
});
watch(
  [source, status, q],
  () => {
    page.value = 1;
  },
  { flush: "sync" },
);
const params = computed(() =>
  new URLSearchParams({ q: q.value, source: source.value, status: status.value, page: String(page.value) }).toString(),
);
const { data, error, isFetching, refetch } = useQuery({
  queryKey: computed(
    () =>
      [
        "shared-runs",
        window.tilesimAccount?.user_id,
        state.bridge.identity,
        state.bridge.manifest?.schema_set_revision,
        params.value,
      ] as const,
  ),
  queryFn: ({ signal, queryKey }) => fetchSharedPage(queryKey[4], signal),
  retry: false,
  staleTime: 0,
  gcTime: 0,
  refetchInterval: 15000,
  refetchOnWindowFocus: true,
});
const pages = computed(() => (data.value ? Math.max(1, Math.ceil(data.value.total / data.value.page_size)) : 1));
watch(data, (value) => {
  if (value && value.page > 1 && !value.runs.length) page.value = 1;
});
</script>
<template>
  <section class="shared-history" :aria-label="t('全部记录')">
    <div class="history-toolbar">
      <div class="search-field">
        <Search :size="17" /><input
          v-model="term"
          type="search"
          maxlength="128"
          :placeholder="t('搜索实验名称、场景或运行 ID')"
          :aria-label="t('搜索实验名称、场景或运行 ID')"
          @keydown.enter="q = term.trim()"
        />
      </div>
      <select v-model="source" :aria-label="t('运行来源')">
        <option value="">{{ t("全部来源") }}</option>
        <option v-for="(name, id) in sources" :key="id" :value="id">{{ t(name) }}</option>
      </select>
      <select v-model="status" :aria-label="t('按运行状态筛选')">
        <option value="">{{ t("全部状态") }}</option>
        <option v-for="id in statuses" :key="id" :value="id">{{ statusLabel(id) }}</option>
      </select>
      <button class="button button--secondary" :disabled="isFetching" @click="refetch()">
        <RefreshCw :size="16" :class="{ spin: isFetching }" />{{ t("刷新") }}
      </button>
    </div>
    <p class="scope-note">{{ t("本站成员可查阅运行摘要并复用合成参数。报告、日志和文件仅本人可见。") }}</p>
    <p v-if="error" class="history-notice history-notice--error" role="alert">{{ error.message }}</p>
    <p v-if="!data && isFetching" class="history-loading" role="status">{{ t("正在加载运行记录…") }}</p>
    <article v-if="data" class="panel history-panel">
      <p v-if="!data.runs.length" class="empty">{{ t("没有匹配的运行") }}</p>
      <div v-else class="history-table-scroll">
        <table class="history-table" :aria-label="t('全部记录')">
          <thead>
            <tr>
              <th>{{ t("实验与运行标识") }}</th>
              <th>{{ t("运行来源") }}</th>
              <th>{{ t("场景与精度") }}</th>
              <th>{{ t("状态") }}</th>
              <th>{{ t("实验配置") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="run in data.runs" :key="run.run_id" class="run-row">
              <td>
                <strong>{{ run.run_name || t("未命名实验") }}</strong
                ><code>{{ run.run_id }}</code
                ><small>{{ formatDate(run.created_at) }}</small>
              </td>
              <td>
                {{ t(sources[run.source])
                }}<small v-if="run.member">{{ run.mine ? t("我") : t("成员 {id}", { id: run.member }) }}</small>
              </td>
              <td>
                {{ run.scenario_id === "pd_disaggregation_example" ? t("PD 分离示例") : reportLabel(run.scenario_id)
                }}<small>{{ run.fidelity_policy?.toUpperCase() }}</small>
              </td>
              <td><StatusPill :value="run.status" /></td>
              <td>
                <div v-if="run.can_copy" class="run-actions">
                  <CopyRunConfig :run-id="run.run_id" />
                  <a
                    class="button button--small button--primary"
                    :href="'/experiment?copyRun=' + encodeURIComponent(run.run_id)"
                    target="_blank"
                    rel="noopener"
                    ><SquareArrowOutUpRight :size="14" />{{ t("新建副本") }}</a
                  >
                </div>
                <small v-else>{{
                  t(["running", "preparing"].includes(run.status) ? "等待运行结束" : "缺少可共享的完整配置")
                }}</small>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <nav v-if="data.total" class="history-pagination" :aria-label="t('运行记录分页')">
        <span>{{ t("第 {page} / {pages} 页 · {count} 条匹配", { page, pages, count: data.total }) }}</span>
        <button class="button button--secondary button--small" :disabled="page === 1 || isFetching" @click="page--">
          {{ t("上一页") }}
        </button>
        <button class="button button--secondary button--small" :disabled="page >= pages || isFetching" @click="page++">
          {{ t("下一页") }}
        </button>
      </nav>
    </article>
  </section>
</template>
<style scoped>
.shared-history {
  display: grid;
  gap: 14px;
  min-width: 0;
}
select {
  font: inherit;
  font-size: var(--text-sm);
  background: var(--panel);
  border: 1px solid var(--line);
  color: var(--ink);
  padding: 8px 12px;
  border-radius: 8px;
}
.search-field {
  flex: 1;
  max-width: 480px;
  margin-right: auto;
}
.scope-note,
.empty {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--ink-soft);
}
.empty {
  padding: 32px;
}
.history-table {
  min-width: 930px;
}
.history-table th:nth-child(3) {
  width: 155px;
}
.history-table th:nth-child(3),
.history-table td:nth-child(3),
.history-table th:nth-child(4) {
  text-align: left;
}
.history-table th:last-child {
  width: 252px;
}
td {
  overflow-wrap: anywhere;
}
code,
small {
  display: block;
  margin-top: 5px;
  color: var(--muted);
  font-size: var(--text-xs);
}
.run-actions {
  justify-content: flex-end;
  gap: 8px;
}
.run-actions a.button {
  color: var(--on-accent);
  background: var(--accent);
  text-decoration: none;
}
</style>
