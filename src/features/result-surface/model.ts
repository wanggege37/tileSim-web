export const operatorExecutionModes = ["kernel_strategy", "tilelang_source", "execution_partition"] as const;

export interface OperatorSourceSummary {
  selection_id?: string;
  cost_scope?: string;
  claim_scope?: string;
  parameters?: { M?: number; N?: number; K?: number };
}

export interface ResultRunRecord {
  scenario_id?: string;
  execution_input_summary?: {
    mode?: string;
    sources?: OperatorSourceSummary[];
  };
}

export interface ResultSurfaceState {
  isDemo: boolean;
  runId: string | null;
  history: { runs: Array<ResultRunRecord & { run_id: string }> };
  bundle: {
    design_space?: { candidate_count?: unknown; manifest_validation_status?: string } | null;
    run?: { summary?: { runtime_event_count?: unknown; fabric_record_count?: unknown } } | null;
    execution_envelope?: { stages?: unknown[] } | null;
    tail?: { attribution_ranking?: unknown[]; cause_chain?: unknown[]; attribution_audit?: unknown } | null;
    metrics?: unknown;
    validation?: unknown;
  };
  artifactManifest?: { artifacts?: Array<{ artifact_id?: string }> } | null;
}

export interface ResultPageAccess {
  enabled: boolean;
  reason: string;
}

export function isOperatorResult(run: ResultRunRecord | null | undefined): boolean {
  const mode = run?.execution_input_summary?.mode;
  return Boolean(mode && (operatorExecutionModes as readonly string[]).includes(mode));
}

export function operatorSource(run: ResultRunRecord | null | undefined): OperatorSourceSummary | null {
  return operatorSources(run)[0] || null;
}

export function operatorSources(run: ResultRunRecord | null | undefined): OperatorSourceSummary[] {
  const sources = run?.execution_input_summary?.sources;
  return Array.isArray(sources) ? sources.filter((item) => item && typeof item === "object") : [];
}

export function resultPageAccess(options: {
  isDemo: boolean;
  hasRun: boolean;
  hasMetrics: boolean;
  hasRawEvidence: boolean;
  hasExecutionEvidence: boolean;
  hasReplayEvidence: boolean;
  hasDesignSpace: boolean;
  hasEvidenceLab: boolean;
}): Record<string, ResultPageAccess> {
  const open = { enabled: true, reason: "" };
  if (options.isDemo || !options.hasRun) {
    return {
      overview: open,
      execution: open,
      replay: open,
      history: open,
      metrics: open,
      design_space: open,
      raw_evidence: open,
      evidence_lab: open,
    };
  }
  const closed = (reason: string): ResultPageAccess => ({ enabled: false, reason });
  return {
    overview: open,
    history: open,
    execution: options.hasExecutionEvidence ? open : closed("这次运行没有可展示的执行过程"),
    replay: options.hasReplayEvidence ? open : closed("这次运行没有可回放的调度事件"),
    metrics: options.hasMetrics ? open : closed("这次运行没有性能指标"),
    raw_evidence: options.hasRawEvidence ? open : closed("这次运行没有可检索的原始证据"),
    design_space: options.hasDesignSpace ? open : closed("这次运行没有可展示的方案对比"),
    evidence_lab: options.hasEvidenceLab ? open : closed("这次运行没有校准与追踪信息"),
  };
}
