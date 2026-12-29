<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../i18n";
import type { LosslessInteger } from "../../contracts/report-model";
import type { ArtifactManifestResponse } from "../../lib/api";
interface Transfer {
  index: number;
  phase_id: string;
  handoff_id: string;
  source: string;
  destination: string;
  bytes: number;
  release_ps: LosslessInteger;
  start_ps: LosslessInteger;
  finish_ps: LosslessInteger;
}
interface Pd {
  layout_id: string;
  chunk_bytes?: number;
  hashes: Record<string, string>;
  requests: Array<{
    request_id: string;
    ready_index: number;
    ready_ps: LosslessInteger;
    decode_start_ps: LosslessInteger;
    wait_ps: LosslessInteger;
    bytes: number;
    transfers: Transfer[];
  }>;
}
const props = defineProps<{ pd: Pd; manifest?: ArtifactManifestResponse | null; replay?: boolean }>();
const { t } = useI18n();
const verified = computed(() =>
  ["metrics", "runtime-events", "request-attribution", "execution-replay"].every((id) =>
    props.manifest?.artifacts.some(
      (row) => row.artifact_id === id && !!row.sha256 && row.sha256 === props.pd.hashes?.[id],
    ),
  ),
);
</script>
<template>
  <section class="pd-transfers">
    <h3>{{ t("物理 KV 交接") }} · {{ pd.layout_id }} · {{ pd.chunk_bytes ? pd.chunk_bytes + " B" : t("整次传输") }}</h3>
    <p v-if="!verified" role="alert">{{ t("交接证据与工件清单不匹配。") }}</p>
    <template v-else>
      <p>{{ t("首个 Token 由 Prefill 产生。后续 Decode 等待所有 Rank 到齐。") }}</p>
      <details v-for="row in pd.requests" :key="row.request_id" :open="replay">
        <summary>
          {{ row.request_id }} · {{ row.bytes }} B · {{ t("交接传输记录数") }} {{ row.transfers.length }} ·
          {{ t("请求交接等待") }} {{ row.wait_ps }} ps
        </summary>
        <p>
          {{ row.transfers[0]?.handoff_id }} · {{ t("交接就绪") }} {{ row.ready_ps }} ps → {{ t("后续解码开始") }}
          {{ row.decode_start_ps }} ps
          <slot name="evidence-link" :source="'runtime-events:/events/' + row.ready_index" label="就绪事件" />
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Rank / GPU</th>
                <th>{{ t("字节") }}</th>
                <th>{{ t("释放") }} (ps)</th>
                <th>{{ t("开始") }} (ps)</th>
                <th>{{ t("完成") }} (ps)</th>
                <th>{{ t("证据") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="part in row.transfers" :key="part.index" :title="part.phase_id">
                <td>{{ part.source }} → {{ part.destination }}</td>
                <td>{{ part.bytes }}</td>
                <td>{{ part.release_ps }}</td>
                <td>{{ part.start_ps }}</td>
                <td>
                  {{ part.finish_ps }}
                  <strong v-if="String(part.finish_ps) === String(row.ready_ps)">{{ t("最后到达") }}</strong>
                </td>
                <td>
                  <slot
                    name="evidence-link"
                    :source="'execution-replay:/fabric/timeline/' + part.index"
                    :label="'#' + part.index"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </template>
  </section>
</template>
<style scoped>
.pd-transfers {
  font-variant-numeric: tabular-nums;
  min-width: 0;
}
details {
  padding: 12px 0;
  border-top: 1px solid #94a3b84d;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.table-wrap {
  max-height: 360px;
  overflow: auto;
}
table {
  width: 100%;
  text-align: left;
  white-space: nowrap;
}
td,
th {
  padding: 6px 10px;
}
strong {
  margin-left: 8px;
  color: var(--accent);
}
</style>
