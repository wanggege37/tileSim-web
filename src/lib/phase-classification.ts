import type { PhaseFabricContribution } from "../contracts/report-model";
export function nonCollectivePhase(row: PhaseFabricContribution) {
  return (
    row.not_s5_collective === true ||
    !!row.pd_handoff_id ||
    row.transfer_kind === "pd_kv_handoff" ||
    row.transfer_kind === "kv_handoff" ||
    row.memory_operation === "kv_handoff"
  );
}
