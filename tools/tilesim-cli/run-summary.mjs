// Shared by the portable CLI and browser. The caller verifies bytes against one manifest per run.
const schemas = {
  "run-result": "wind_tunnel.run.v1alpha1",
  "runtime-summary": "tilesim.s1_runtime_event_summary.v1",
  metrics: "tilesim.metrics_report.v1",
  validation: "tilesim.validation_report.v1",
  "tail-cause-chain": "tilesim.tail_cause_chain_report.v1",
};

export const runStatuses = ["preparing", "running", "completed", "failed", "cancelled", "incomplete"];

export function recentRuns(runs, status, limit) {
  if (status !== undefined && !runStatuses.includes(status))
    throw new Error("Invalid status. Use " + runStatuses.join(", "));
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
    throw new Error("Use a positive integer limit");
  const selected = status ? runs.filter((run) => run.status === status) : runs;
  return selected.slice(0, limit);
}

async function readEvidence(runId, manifest, read) {
  if (manifest.run_id !== runId) throw new Error("Artifact manifest run ID mismatch");
  /** @type {Record<string, {state: string, sha256?: string, reason?: string}>} */
  const evidence = {};
  const data = {};
  await Promise.all(
    Object.entries(schemas).map(async ([id, schema]) => {
      const matches = manifest.artifacts.filter((entry) => entry.artifact_id === id);
      const rejected = manifest.rejected_artifacts?.find((entry) => entry.artifact_id === id);
      if (matches.length > 1 || (matches.length && rejected)) throw new Error("Ambiguous manifest entry for " + id);
      const entry = matches[0];
      if (!entry) {
        evidence[id] = rejected ? { state: "rejected", reason: rejected.reason } : { state: "missing" };
        return;
      }
      if (entry.content_status === "expected_absence") {
        evidence[id] = { state: "expected_absence" };
        return;
      }
      if (entry.contract_status !== "supported" || entry.schema_identity !== schema) {
        evidence[id] = { state: "unsupported_schema" };
        return;
      }
      const value = await read(entry);
      const boundRun = id === "run-result" ? value.summary?.run_id : value.run_id;
      if (boundRun !== runId || (value.run_id !== undefined && value.run_id !== runId)) {
        throw new Error("Artifact run ID mismatch for " + id);
      }
      evidence[id] = { state: "verified", sha256: entry.sha256 };
      data[id] = value;
    }),
  );
  return { data, evidence };
}

export async function runSummary(runId, { getRun, getManifest, readArtifact }) {
  if (!runId) throw new Error("Missing run ID");
  const run = await getRun(runId);
  if (run.run_id !== runId) throw new Error("Run ID mismatch");
  const metadata = {
    run_id: runId,
    run_name: run.run_name,
    scenario_id: run.scenario_id,
    backend_revision: run.backend_identity?.backend_revision ?? run.backend_identity?.source_revision ?? null,
    status: run.status,
    failure_code: run.failure_code,
    fidelity_policy: run.fidelity_policy,
    ...(run.report_mode ? { report_mode: run.report_mode } : {}),
    created_at: run.created_at,
  };
  if (run.status !== "completed") return { ...metadata, report: null };

  const manifest = await getManifest(runId);
  const { data, evidence } = await readEvidence(runId, manifest, (entry) => readArtifact(runId, entry));
  if (run.report_mode === "request_metrics_only") {
    for (const id of ["runtime-summary", "tail-cause-chain"]) {
      if (evidence[id]?.state === "missing")
        evidence[id] = { state: "expected_absence", reason: "request_metrics_only" };
    }
  }
  const pd = data.metrics?.system_summary?.pd_disaggregation;
  const result = data["run-result"];
  const tail = data["tail-cause-chain"];
  const profile = result?.resolved_fidelity_profile;
  const provenance = data.validation?.trace_provenance;
  return {
    ...metadata,
    evidence,
    report: {
      status: result?.status,
      completeness: result?.completeness,
      des_completion_state: result?.multi_granularity_profile?.des_completion_state,
      resolved_fidelity: profile?.entries?.map(({ subsystem, actual_fidelity, state, downgraded, fallback }) => ({
        subsystem,
        actual_fidelity,
        state,
        downgraded,
        fallback,
      })),
      validation_lane: data.validation?.validation_lane,
      source_mode: provenance?.source_mode,
      allowed_claim_scope: provenance?.allowed_claim_scope,
      end_to_end_latency_us: result?.summary?.end_to_end_latency_us,
      fabric_record_count: result?.summary?.fabric_record_count,
      ...(pd?.has_handoff_evidence
        ? {
            pd_disaggregation: {
              source: "metrics:/system_summary/pd_disaggregation",
              handoff_record_count: pd.handoff_record_count,
              handoff_ready_event_count: pd.handoff_ready_event_count,
              decode_wait_for_handoff_ps: pd.decode_wait_for_handoff_ps,
              dominant_handoff_request_id: pd.dominant_handoff_request_id,
              dominant_runtime_handoff_request_id: pd.dominant_runtime_handoff_request_id,
            },
          }
        : {}),
      complete_events: data["runtime-summary"]?.complete_events,
      throughput_requests_per_second: data.metrics?.summary?.throughput_requests_per_second,
      tail_request: tail?.explained_entity,
      attribution_ranking: tail?.attribution_ranking?.map(({ rank, subsystem, component_code, share, score_ps }) => ({
        rank,
        subsystem,
        component_code,
        share,
        score_ps,
      })),
    },
  };
}

export async function compareRuns(runId, against, load) {
  if (!runId || !against || runId === against) throw new Error("Choose two distinct run IDs");
  return { runs: await Promise.all([load(runId), load(against)]) };
}
