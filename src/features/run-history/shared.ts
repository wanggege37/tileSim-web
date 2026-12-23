import { apiRequest } from "../../lib/api/transport";
import { queryClient } from "../../lib/query-client";

export interface SharedRun {
  run_id: string;
  run_name: string;
  scenario_id: string;
  created_at: string;
  status: string;
  fidelity_policy: string;
  mine: boolean;
  member: string;
  source: "web" | "skill" | "direct" | "import";
  can_copy: boolean;
}
interface SharedPage {
  runs: SharedRun[];
  total: number;
  page: number;
  page_size: number;
}
interface SharedConfig {
  scenario_id: string;
  fidelity_policy: string;
  gpu_participation_mode: string;
  custom_inputs: { runtime_trace: object; topology: object };
}

export function fetchSharedPage(params: string, signal: AbortSignal) {
  return apiRequest<SharedPage>("/history/runs?" + params, { signal });
}

export function fetchSharedConfig(runId: string, revision: string, backend: string) {
  return queryClient.fetchQuery({
    queryKey: ["shared-config", window.tilesimAccount?.user_id, backend, revision, runId],
    queryFn: ({ signal }) =>
      apiRequest<SharedConfig>("/history/runs/" + encodeURIComponent(runId) + "/config", { signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

// Intranet HTTP does not expose the Clipboard API.
export async function copyConfigText(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* Try local selection. */
    }
  }
  const previous = document.activeElement;
  const area = document.createElement("textarea");
  area.readOnly = true;
  area.value = text;
  area.style.cssText = "position:fixed;left:-9999px;top:0";
  document.body.append(area);
  try {
    area.select();
    return Boolean(document.execCommand?.("copy"));
  } catch {
    return false;
  } finally {
    area.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}
