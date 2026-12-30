import type { WorkloadPreview } from "../contracts/generated/bridge-contracts";

type Draft = {
  resource_id: string;
  sha256: string;
  pd_handoff?: WorkloadPreview["pd_handoff"];
  report_mode?: WorkloadPreview["report_mode"];
};
// Memory only. Copy options, never an owner-bound ticket or raw input.
let draft: Draft | undefined;
export function copyWorkloadOptions(value: Draft) {
  draft = value;
}
export function takeWorkloadOptions() {
  const value = draft;
  draft = undefined;
  return value;
}
