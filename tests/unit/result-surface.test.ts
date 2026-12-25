import { describe, expect, it } from "vitest";
import { isOperatorResult, operatorSources, resultPageAccess } from "../../src/features/result-surface";

const kernel = {
  scenario_id: "tilelang_source_example",
  execution_input_summary: { mode: "tilelang_source", sources: [{ selection_id: "prefill_attention_output" }] },
};

describe("result page access", () => {
  it("recognizes an operator run by its execution source", () => {
    expect(isOperatorResult(kernel)).toBe(true);
    expect(isOperatorResult({ scenario_id: "s1_des_example" })).toBe(false);
  });

  it("lists every replacement source instead of only the first", () => {
    expect(
      operatorSources({
        execution_input_summary: {
          mode: "tilelang_source",
          sources: [{ selection_id: "a" }, { selection_id: "b" }],
        },
      }).map((row) => row.selection_id),
    ).toEqual(["a", "b"]);
  });

  it("keeps the shared result pages available for a normal run that has records", () => {
    const access = resultPageAccess({
      isDemo: false,
      hasRun: true,
      hasMetrics: true,
      hasRawEvidence: true,
      hasExecutionEvidence: true,
      hasReplayEvidence: true,
      hasDesignSpace: true,
      hasEvidenceLab: true,
    });
    expect(access.metrics.enabled).toBe(true);
    expect(access).not.toHaveProperty("validation");
    expect(access).not.toHaveProperty("fabric");
    expect(access).not.toHaveProperty("attribution");
    expect(access.design_space.enabled).toBe(true);
  });

  it("keeps reported shared results available for a replacement run", () => {
    const access = resultPageAccess({
      isDemo: false,
      hasRun: true,
      hasMetrics: true,
      hasRawEvidence: true,
      hasExecutionEvidence: true,
      hasReplayEvidence: true,
      hasDesignSpace: false,
      hasEvidenceLab: false,
    });
    expect(access.overview.enabled).toBe(true);
    expect(access.execution.enabled).toBe(true);
    expect(access.replay.enabled).toBe(true);
    expect(access.metrics.enabled).toBe(true);
    expect(access.design_space.enabled).toBe(false);
    expect(access.evidence_lab.enabled).toBe(false);
  });

  it("disables run pages whose reports contain no information", () => {
    const access = resultPageAccess({
      isDemo: false,
      hasRun: true,
      hasMetrics: false,
      hasRawEvidence: false,
      hasExecutionEvidence: false,
      hasReplayEvidence: false,
      hasDesignSpace: false,
      hasEvidenceLab: false,
    });
    expect(access.metrics.enabled).toBe(false);
    expect(access.raw_evidence.enabled).toBe(false);
    expect(access.execution.enabled).toBe(false);
    expect(access.replay.enabled).toBe(false);
    expect(access.design_space.enabled).toBe(false);
    expect(access.evidence_lab.enabled).toBe(false);
  });

  it("leaves navigation open while the built-in example is showing", () => {
    const access = resultPageAccess({
      isDemo: true,
      hasRun: false,
      hasMetrics: false,
      hasRawEvidence: false,
      hasExecutionEvidence: false,
      hasReplayEvidence: false,
      hasDesignSpace: false,
      hasEvidenceLab: false,
    });
    expect(Object.values(access).every((page) => page.enabled)).toBe(true);
  });
});
