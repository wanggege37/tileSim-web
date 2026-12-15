<script setup lang="ts">
import { reportLabel } from "../lib/subsystem-labels";
import { computed, ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { RefreshCw } from "@lucide/vue";
import { accountApi } from "../stores/auth";
import StatusPill from "./StatusPill.vue";

const props = defineProps<{ userId: string }>();
const search = ref("");
const owner = ref("");
const pages = ref<string[]>([]);
const before = computed(() => pages.value.at(-1));
const { data, error, isFetching, refetch } = useQuery({
  queryKey: computed(() => ["admin-runs", props.userId, owner.value, before.value]),
  queryFn: () => accountApi.reviewAllRuns(before.value, owner.value || undefined),
  gcTime: 0,
  staleTime: 0,
  refetchInterval: 30000,
  refetchOnWindowFocus: true,
  retry: false,
});

function filter(value: string) {
  search.value = owner.value = value.trim();
  pages.value = [];
}
function timestamp(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}
</script>

<template>
  <div class="admin-runs">
    <form @submit.prevent="filter(search)">
      <input v-model="search" placeholder="输入完整用户名" aria-label="按用户名筛选" maxlength="40" />
      <button class="button button--primary">筛选</button>
      <button v-if="owner" type="button" class="button button--ghost" @click="filter('')">全部用户</button>
      <button type="button" class="button button--ghost refresh" :disabled="isFetching" @click="refetch()">
        <RefreshCw :size="15" /> 刷新
      </button>
    </form>
    <p v-if="error" role="alert">{{ error.message }}</p>
    <p v-else-if="!data" role="status">正在读取运行记录…</p>
    <p v-else-if="!data.runs.length">当前范围内没有运行记录。</p>
    <div v-else :key="before" class="run-table">
      <table aria-label="所有用户的运行记录">
        <thead>
          <tr>
            <th>创建者</th>
            <th>运行名称与 ID</th>
            <th>场景</th>
            <th>状态</th>
            <th>创建与结束时间</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="run in data.runs" :key="run.run_id">
            <td>{{ run.owner }}</td>
            <td>
              {{ run.run_name || "未命名运行" }}<code>{{ run.run_id }}</code>
            </td>
            <td>{{ reportLabel(run.scenario_id) || "—" }}</td>
            <td><StatusPill :value="run.status" /></td>
            <td>
              {{ timestamp(run.created_at) }}<small>{{ run.finished_at ? timestamp(run.finished_at) : "—" }}</small>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer>
      <span>只读 · 报告与工件仅创建者可见</span>
      <button class="button button--ghost" :disabled="!pages.length || isFetching" @click="pages.pop()">上一页</button>
      <span>第 {{ pages.length + 1 }} 页</span>
      <button
        class="button button--ghost"
        :disabled="!!error || !data?.next_before || isFetching"
        @click="data?.next_before && pages.push(data.next_before)"
      >
        下一页
      </button>
    </footer>
  </div>
</template>

<style scoped>
.admin-runs {
  padding: 16px 20px;
  display: grid;
  gap: 14px;
  font-size: 13px;
  color: var(--ink);
}
form,
footer {
  display: flex;
  align-items: center;
  gap: 10px;
}
input {
  border: 1px solid var(--line);
  background: var(--control-bg);
  color: inherit;
  padding: 9px 12px;
  border-radius: 7px;
}
.refresh {
  margin-left: auto;
}
footer span:first-child {
  margin-right: auto;
}
.run-table {
  max-height: 57vh;
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
th,
td {
  padding: 10px;
  max-width: 260px;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--line);
}
th {
  position: sticky;
  top: 0;
  background: var(--canvas);
}
code,
small {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  opacity: 0.75;
}
</style>
