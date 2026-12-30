import { describe, expect, it } from "vitest";
import { collectiveRecords } from "../../src/features/execution-inspector/model/records";
import { copyWorkloadOptions, takeWorkloadOptions } from "../../src/lib/workload-draft";

describe("physical handoff", () => {
  it("excludes explicit, historical and legacy PD rows without changing evidence indices", () => {
    const records = collectiveRecords([
      { collective_id: "kv", not_s5_collective: true },
      { collective_id: "old", pd_handoff_id: "op" },
      { collective_id: "memory", memory_operation: "kv_handoff" },
      { collective_id: "pd", transfer_kind: "pd_kv_handoff" },
      { collective_id: "real", phase_id: "allgather" },
    ]);
    expect(records.map((row) => row.id)).toEqual(["real"]);
    expect(records[0].sourcePath).toContain("/4");
  });
  it("copies only the current draft once", () => {
    const draft = {
      resource_id: "dense_pd_handoff",
      sha256: "1".repeat(64),
      pd_handoff: { layout_id: "tp2_to_tp2", chunk_bytes: 4096 },
    };
    copyWorkloadOptions(draft);
    expect(takeWorkloadOptions()).toEqual(draft);
    expect(takeWorkloadOptions()).toBeUndefined();
  });
});
