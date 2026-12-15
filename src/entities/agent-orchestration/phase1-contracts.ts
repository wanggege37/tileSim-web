export const PHASE1_LOCAL_CONTRACT_REVISION = "tilesim.web.agent_orchestration.phase1.local.v1" as const;
export const PHASE1_AGENT_EXPOSED_FIELD_IDS = [
  "s0.workload.message_size_multiplier",
  "s1.runtime.batch_scheduler",
  "s1.runtime.max_batch_size",
  "s1.runtime.kv_capacity_tokens",
  "s6.fabric.scale_up_bandwidth_gbps",
  "s6.fabric.scale_up_latency_us",
  "s6.fabric.scale_out_bandwidth_gbps",
  "s6.fabric.scale_out_latency_us",
] as const;

export type Phase1AgentExposedFieldId = (typeof PHASE1_AGENT_EXPOSED_FIELD_IDS)[number];

export type ContextAvailability = "available" | "unavailable" | "stale";

export interface ContextStaleState {
  state: "fresh" | "stale";
  reason:
    | "none"
    | "page_context_revision_changed"
    | "catalog_revision_changed"
    | "schema_set_revision_changed"
    | "capability_snapshot_revision_changed";
  expected_revision: string;
  current_revision: string;
}

export interface AgentContextResourceRef {
  resource_type: "run" | "experiment_form" | "field" | "artifact" | "chart_subject";
  resource_id: string;
  revision: string;
  display_label: string;
  availability: ContextAvailability;
}

/** Minimal, typed, read-only page projection. Never contains DOM or callbacks. */
export interface PageContextEnvelope {
  contract_revision: typeof PHASE1_LOCAL_CONTRACT_REVISION;
  page_id: string;
  route_name: string;
  context_revision: string;
  workspace_ref: string | null;
  run_ref: { run_id: string; revision: string } | null;
  selected_entity: { entity_type: string; entity_id: string; revision: string } | null;
  resources: readonly AgentContextResourceRef[];
  supported_actions: readonly ("explain" | "configure_current_subset" | "check_capability")[];
  data_classification: "public" | "workspace_internal";
  allowed_purposes: readonly ("explain" | "draft")[];
  expires_at: string | null;
  display_label: string;
  availability: ContextAvailability;
  /** Complete validated create-run payload owned by the experiment page. */
  run_request?: Readonly<Record<string, unknown>>;
}

export type DraftValueSource = "user" | "profile" | "template" | "calculator" | "system";

/**
 * Serialized values keep integers/uint64/decimal text lossless. Consumers may
 * parse bounded numeric fields only after descriptor validation.
 */
export type DraftFieldValue =
  | { value_type: "enum" | "string"; serialized_value: string }
  | { value_type: "integer" | "uint64" | "decimal" | "number"; serialized_value: string }
  | { value_type: "boolean"; serialized_value: "true" | "false" }
  | { value_type: "null"; serialized_value: "null" };

export type DraftCapabilityState =
  "available" | "conditional" | "not_exposed" | "unsupported" | "unresolved_not_executed" | "unavailable";

export interface DeterministicValidationIssue {
  issue_id: string;
  rule_id: string;
  severity: "error" | "warning" | "info";
  blocking: boolean;
  status: "fail" | "unknown" | "stale";
  field_ids: readonly string[];
  message: string;
  facts: Readonly<Record<string, string>>;
  repair_candidates: readonly {
    label: string;
    field_id: string;
    proposed_value: DraftFieldValue;
  }[];
}

export interface DraftField {
  field_id: string;
  request_json_pointer: string;
  original_value: DraftFieldValue | null;
  proposed_value: DraftFieldValue;
  unit: string;
  value_source: DraftValueSource;
  capability_state: DraftCapabilityState;
  validation_issues: readonly DeterministicValidationIssue[];
  catalog_revision: string;
  capability_snapshot_revision: string;
  context_revision: string;
  stale: ContextStaleState;
}

export interface DraftDiffItem {
  field_id: string;
  request_json_pointer: string;
  change: "add" | "replace" | "remove";
  original_value: DraftFieldValue | null;
  proposed_value: DraftFieldValue | null;
  unit: string;
  value_source: DraftValueSource;
}

/** Current-subset in-memory draft. It is not a formal Experiment Draft. */
export interface CurrentSubsetExperimentDraft {
  contract_revision: typeof PHASE1_LOCAL_CONTRACT_REVISION;
  status: "draft";
  notice: "not_a_run";
  task_summary: string;
  target_request_identity: "tilesim.bridge.create_run_request.v1";
  fields: readonly DraftField[];
  diff: readonly DraftDiffItem[];
  validation: {
    overall: "valid" | "invalid" | "unknown" | "stale";
    issues: readonly DeterministicValidationIssue[];
  };
  unresolved: readonly string[];
  catalog_revision: string;
  capability_snapshot_revision: string;
  schema_set_revision: string;
  context_revision: string;
  stale: ContextStaleState;
}

export interface Phase1CapabilityFieldProjection {
  field_id: string;
  aliases: readonly string[];
  value_type: "enum" | "integer" | "number";
  canonical_unit: string;
  accepted_units: readonly string[];
  request_json_pointer: string;
  enum_values: readonly string[];
  minimum: string | null;
  maximum: string | null;
  integer_only: boolean;
  capability_state: DraftCapabilityState;
}

export interface Phase1CapabilityProjection {
  catalog_identity: "tilesim.bridge.agent_orchestration_capability_catalog.v1";
  catalog_revision: string;
  capability_snapshot_revision: string;
  schema_set_revision: string;
  target_request_identity: "tilesim.bridge.create_run_request.v1";
  fields: readonly Phase1CapabilityFieldProjection[];
}
