import { describe, expect, it } from "vitest";
import querySource from "../../src/features/agent-flow/queries.ts?raw";
import { agentFlowRefetchInterval } from "../../src/features/agent-flow/queries";
import { BridgeApiError } from "../../src/lib/api/errors";
describe("Agent Flow polling", () => {
  it("does not keep query polling a terminal or contract-invalid flow", () => {
    expect(querySource).toContain("function agentFlowRefetchInterval");
    expect(querySource).toContain("TERMINAL_FLOW_STATUSES.has(query.state.data.status)");
    expect(querySource).toContain("!shouldRetryAgentFlowQuery(query.state.error)");
    expect(querySource).toContain("refetchInterval: (query)");
  });

  it("classifies query polling failures without retrying stale identities", () => {
    expect(agentFlowRefetchInterval({ state: { data: { status: "completed" } as never } })).toBe(false);
    expect(
      agentFlowRefetchInterval({
        state: {
          error: new BridgeApiError("stale", { status: 409, code: "schema_revision_mismatch" }),
        },
      }),
    ).toBe(false);
    expect(
      agentFlowRefetchInterval({
        state: {
          error: new BridgeApiError("temporarily unavailable", { status: 503, code: "backend_unavailable" }),
        },
      }),
    ).toBe(2_000);
    expect(agentFlowRefetchInterval({ state: { error: new TypeError("Failed to fetch") } })).toBe(2_000);
  });
});
