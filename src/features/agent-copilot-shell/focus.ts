import { computed, inject, provide, shallowRef, watchEffect, type InjectionKey, type ShallowRef } from "vue";
import type { ArtifactManifestResponse } from "../../contracts/bridge-api";
import type { RequestMetric } from "../../contracts/report-model";
import { requestMetricSource } from "../execution-inspector/model-api";
import { parseArtifactPointerSource, type ArtifactEvidenceTarget } from "../inspect-artifact";

interface Selection {
  page: "metrics" | "execution" | "replay" | "raw_evidence";
  runId: string | null;
  kind: "请求" | "网络域" | "执行环节" | "网络事件" | "集合步骤" | "执行阶段" | "网络路径" | "回放事件" | "原始字段";
  sourcePath: string | null;
  requestId?: string;
  label?: string;
  readCursor?: () => string | null;
}

export interface AssistantFocus extends ArtifactEvidenceTarget {
  kind: Selection["kind"];
  label: string;
  requestId?: string;
  readCursor?: Selection["readCursor"];
}

const activeSelection: InjectionKey<ShallowRef<Selection | undefined>> = Symbol("visible evidence");

// A mounted detail panel owns its selection. Never keep a replay or search hit after leaving that panel.
export function useAssistantSelection(read: () => Selection | undefined) {
  const active = inject(activeSelection, null);
  if (!active) return;
  watchEffect((onCleanup) => {
    const selection = read();
    if (!selection?.sourcePath) return;
    active.value = selection;
    onCleanup(() => {
      if (active.value === selection) active.value = undefined;
    });
  });
}

export function provideAssistantFocus(
  page: () => string | undefined,
  run: () => string | null,
  manifest: () => ArtifactManifestResponse | null,
) {
  const active = shallowRef<Selection>();
  provide(activeSelection, active);
  return computed<AssistantFocus | undefined>(() => {
    const selected = active.value;
    const runId = run();
    if (!selected?.sourcePath || selected.page !== page() || !runId || selected.runId !== runId) return;
    const files = manifest();
    if (files?.run_id !== runId) return;
    const source = parseArtifactPointerSource(selected.sourcePath);
    if (!source || !source.pointer || source.pointer.length > 512 || !/^\/[\w./~-]+$/.test(source.pointer)) return;
    const entry = files.artifacts.find((item) => item.artifact_id === source.artifactId);
    if (!entry || entry.content_status === "expected_absence" || entry.contract_status !== "supported") return;
    return {
      ...source,
      runId,
      sha256: entry.sha256,
      kind: selected.kind,
      label: selected.label || selected.kind,
      requestId: selected.requestId,
      readCursor: selected.readCursor,
    };
  });
}

export function requestSelection(
  page: "execution" | "metrics",
  runId: string | null,
  records: RequestMetric[] | undefined,
  requestId: string | null,
): Selection | undefined {
  if (!requestId || !records) return;
  const sourcePath = requestMetricSource(records, requestId);
  if (!sourcePath) return;
  // A trace can use arbitrary user text as an ID. A pointer alone is sufficient to retrieve it.
  const id = /^[\w.:-]{1,160}$/.test(requestId) ? requestId : undefined;
  return { page, runId, sourcePath, kind: "请求", requestId: id, label: id && "请求 " + id };
}
