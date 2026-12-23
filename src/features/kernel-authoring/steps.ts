import type { Document, SourceMode } from "./model";
import type { OperatorExecutionDescriptor } from "../../contracts/generated/bridge-contracts";

export type AuthoringCatalog = NonNullable<OperatorExecutionDescriptor["authoring"]>;
export type ModelExecutionCatalog = NonNullable<NonNullable<OperatorExecutionDescriptor["model_catalog"]>[string]>;

export type ReplacementMode = Exclude<SourceMode, "default">;
export interface InferenceStep {
  id: string;
  requestId: string;
  phase: "prefill" | "decode";
  operation: string;
}

type RequestRow = {
  request_id?: unknown;
  phase?: unknown;
  model_id?: unknown;
  prompt_tokens?: unknown;
  decode_tokens?: unknown;
  message_size_bytes?: unknown;
  prefill_message_size_bytes?: unknown;
  decode_message_size_bytes?: unknown;
  kv_handoff_id?: unknown;
  disaggregation_group_id?: unknown;
  participants?: unknown;
  tp_degree?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function readRequests(value: unknown): RequestRow[] {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  const record = asRecord(parsed);
  if (!record) return [];
  if (Array.isArray(record.requests)) return record.requests as RequestRow[];
  const trace = asRecord(record.runtime_trace);
  return Array.isArray(trace?.requests) ? (trace.requests as RequestRow[]) : [];
}

export type DenseModelBindingStatus =
  "matched" | "missing_runtime_model" | "multiple_runtime_models" | "missing_dense_model" | "mismatch";

export interface DenseModelBinding {
  status: DenseModelBindingStatus;
  runtimeModelIds: string[];
  denseModelId: string;
}

export function runtimeModelIds(value: unknown): string[] {
  return [
    ...new Set(
      readRequests(value)
        .map((row) => (typeof row.model_id === "string" ? row.model_id.trim() : ""))
        .filter(Boolean),
    ),
  ];
}

export function modelCatalogForRuntime(
  descriptor: OperatorExecutionDescriptor | null | undefined,
  runtime: unknown,
): ModelExecutionCatalog | null {
  const ids = runtimeModelIds(runtime);
  if (ids.length !== 1) return null;
  return descriptor?.model_catalog?.[ids[0]] ?? null;
}

export function authoringForRuntime(
  descriptor: OperatorExecutionDescriptor | null | undefined,
  runtime: unknown,
): AuthoringCatalog | null {
  const model = modelCatalogForRuntime(descriptor, runtime);
  const authoring = model?.authoring ?? descriptor?.authoring;
  return authoring && authoring.status === "available" ? authoring : null;
}

export function examplesForRuntime(
  descriptor: OperatorExecutionDescriptor | null | undefined,
  runtime: unknown,
): NonNullable<OperatorExecutionDescriptor["examples"]> | null {
  return modelCatalogForRuntime(descriptor, runtime)?.examples ?? descriptor?.examples ?? null;
}

export function customInputsForRuntime(
  descriptor: OperatorExecutionDescriptor | null | undefined,
  runtime: unknown,
): NonNullable<OperatorExecutionDescriptor["custom_inputs"]> | null {
  return modelCatalogForRuntime(descriptor, runtime)?.custom_inputs ?? descriptor?.custom_inputs ?? null;
}

export function denseModelBinding(dense: DenseStructure | null | undefined, runtime: unknown): DenseModelBinding {
  const ids = runtimeModelIds(runtime);
  const denseModelId = typeof dense?.model_id === "string" ? dense.model_id.trim() : "";
  if (!ids.length) return { status: "missing_runtime_model", runtimeModelIds: ids, denseModelId };
  if (ids.length > 1) return { status: "multiple_runtime_models", runtimeModelIds: ids, denseModelId };
  if (!denseModelId) return { status: "missing_dense_model", runtimeModelIds: ids, denseModelId };
  return {
    status: denseModelId === ids[0] ? "matched" : "mismatch",
    runtimeModelIds: ids,
    denseModelId,
  };
}

function phasesOf(row: RequestRow): Array<"prefill" | "decode"> {
  return row.phase === "prefill" || row.phase === "decode" ? [row.phase] : ["prefill", "decode"];
}

export function flowLanes(
  runtimeText: string,
  catalog: AuthoringCatalog | null | undefined,
): { phase: "prefill" | "decode"; steps: InferenceStep[] }[] {
  const lanes = new Map<"prefill" | "decode", InferenceStep[]>();
  for (const step of inferenceSteps(runtimeText, "operation", catalog)) {
    const lane = lanes.get(step.phase) ?? [];
    if (!lane.some((item) => item.operation === step.operation)) lane.push(step);
    lanes.set(step.phase, lane);
  }
  return [...lanes.entries()].map(([phase, steps]) => ({ phase, steps }));
}

export type FlowRole = "fixed" | "replaceable";
export interface FlowNode {
  id: string;
  phase: "prefill" | "decode";
  operation: string;
  role: FlowRole;
  requestId: string;
  labelKey?: string;
}
export interface FlowSegment {
  kind: "step" | "layer";
  nodes: FlowNode[];
  /** Declared transformer layer count from dense_execution; only on layer segments. */
  layerCount?: number;
}
export interface SemanticTrack {
  phase: "prefill" | "decode";
  requestId: string;
  parallel: boolean;
  segments: FlowSegment[];
}

/** Declared Dense model structure. Shapes are never inferred from model_id alone. */
export type DenseStructure = {
  model_id?: string;
  model_revision?: string;
  layers?: number;
  hidden_size?: number;
  intermediate_size?: number;
  attention_heads?: number;
  kv_heads?: number;
  vocab_size?: number;
  element_bytes?: number;
  head_dim?: number;
  prefill_kernel_layout?: string;
  attention_qk_norm?: string;
  moe_des?: { enabled?: boolean; [key: string]: unknown };
  attention_des?: { enabled?: boolean; [key: string]: unknown };
  [key: string]: unknown;
};

const DENSE_STRUCTURE_KEYS = [
  "schema_version",
  "model_id",
  "model_revision",
  "layers",
  "hidden_size",
  "intermediate_size",
  "attention_heads",
  "kv_heads",
  "vocab_size",
  "element_bytes",
  "head_dim",
  "prefill_kernel_layout",
  "attention_qk_norm",
  "moe_des",
  "attention_des",
] as const;

export function readDenseExecution(value: unknown): DenseStructure | null {
  const record = asRecord(value);
  if (!record) return null;
  const direct = asRecord(record.dense_execution);
  if (direct) return direct as DenseStructure;
  const trace = asRecord(record.runtime_trace);
  const nested = asRecord(trace?.dense_execution);
  return nested ? (nested as DenseStructure) : null;
}

export function denseStructureSummary(dense: DenseStructure | null | undefined): string {
  if (!dense) return "尚未声明 dense_execution 模型结构";
  const parts = [
    dense.model_id || "未命名模型",
    dense.model_revision ? `修订 ${dense.model_revision}` : "",
    Number.isFinite(Number(dense.layers)) ? `${dense.layers} 层` : "层数未声明",
    Number.isFinite(Number(dense.hidden_size)) ? `H${dense.hidden_size}` : "",
    Number.isFinite(Number(dense.intermediate_size)) ? `FFN${dense.intermediate_size}` : "",
    Number.isFinite(Number(dense.attention_heads)) && Number.isFinite(Number(dense.kv_heads))
      ? `${dense.attention_heads}/${dense.kv_heads} 头`
      : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

function nodeOf(
  phase: "prefill" | "decode",
  requestId: string,
  operation: string,
  role: FlowRole,
  labelKey?: string,
): FlowNode {
  return { id: `${requestId}/${phase}/${operation}`, phase, operation, role, requestId, labelKey };
}

export function semanticTracks(runtimeText: string, catalog?: AuthoringCatalog | null): SemanticTrack[] {
  const parsed = (() => {
    try {
      return JSON.parse(runtimeText);
    } catch {
      return null;
    }
  })();
  if (!catalog || catalog.status !== "available" || !catalog.flow || catalog.flow.status !== "available") return [];
  const steps = inferenceSteps(runtimeText, "operation", catalog);
  const seen = new Map<"prefill" | "decode", SemanticTrack>();
  const rows = readRequests(parsed);
  for (const step of steps) {
    if (seen.has(step.phase) || step.operation !== "norm_qkv") continue;
    const related = rows.filter((row) => phasesOf(row).includes(step.phase));
    const parallel = related.some((row) => {
      const participants = Array.isArray(row.participants) ? new Set(row.participants).size : 0;
      return Number(row.tp_degree) > 1 || participants > 1;
    });
    const track =
      catalog.flow.tracks.find((candidate) => candidate.phase === step.phase && candidate.parallel === parallel) ||
      catalog.flow.tracks.find((candidate) => candidate.phase === step.phase);
    if (!track) continue;
    const segments = track.segments.map((segment) => ({
      kind: segment.kind,
      ...(segment.layer_count !== undefined && segment.layer_count !== null ? { layerCount: segment.layer_count } : {}),
      nodes: segment.nodes.map((node) => nodeOf(step.phase, step.requestId, node.operation, node.role, node.label_key)),
    }));
    seen.set(step.phase, {
      phase: step.phase,
      requestId: step.requestId,
      parallel,
      segments,
    });
  }
  return [...seen.values()];
}

export function inferenceSteps(
  runtimeText: string,
  kind: "operation" | "window",
  catalog?: AuthoringCatalog | null,
): InferenceStep[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(runtimeText);
  } catch {
    return [];
  }
  const replaceable =
    kind === "operation" && catalog?.status === "available"
      ? catalog.replaceable_operations.map((item) => item.operation)
      : [];
  const steps: InferenceStep[] = [];
  readRequests(parsed).forEach((row) => {
    const requestId = typeof row?.request_id === "string" && row.request_id ? row.request_id : "";
    if (!requestId) return;
    for (const phase of phasesOf(row || {})) {
      if (kind === "window") {
        steps.push({ id: `${requestId}/${phase}`, requestId, phase, operation: "" });
        continue;
      }
      for (const operation of replaceable) {
        steps.push({ id: `${requestId}/${phase}/${operation}`, requestId, phase, operation });
      }
    }
  });
  return steps;
}

/** Copy declared model structure from the experiment runtime onto execution_input.dense_execution. */
export function alignExecutionDense(document: Document, runtimeText: string): Document {
  if (!document?.dense_execution) return document;
  const parsed = (() => {
    try {
      return JSON.parse(runtimeText);
    } catch {
      return null;
    }
  })();
  const fromRuntime = readDenseExecution(parsed);
  const next = clone(document);
  const dense = asRecord(next.dense_execution);
  if (!dense) return next;
  if (fromRuntime) {
    for (const key of DENSE_STRUCTURE_KEYS) {
      if (fromRuntime[key] !== undefined) dense[key] = clone(fromRuntime[key]);
    }
  }
  // Never invent shapes from request.model_id alone. If the runtime lacks
  // dense_execution, keep the declared execution_input structure as-is.
  const program = asRecord(next.execution_partition_program);
  if (program && typeof dense.model_id === "string") program.model_id = dense.model_id;
  return next;
}

function integerValue(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function groupedBlock(dimension: number): number {
  const start = Math.max(1, Math.ceil(dimension / 8));
  for (let block = start; block <= dimension; block += 1) {
    if (Math.ceil(dimension / block) % 8 === 0) return block;
  }
  return dimension;
}

/** Align source-program GEMM dimensions with the declared Dense task shape. */
export function alignTilelangSourceArguments(document: Document, runtimeText: string): Document {
  const dense = readDenseExecution(document);
  if (!dense) return document;
  const hidden = integerValue(dense.hidden_size, 1);
  const intermediate = integerValue(dense.intermediate_size, hidden);
  const heads = integerValue(dense.attention_heads, 1);
  const kvHeads = integerValue(dense.kv_heads, heads);
  const headDim = integerValue(dense.head_dim, Math.max(1, Math.floor(hidden / heads)));
  const queryWidth = heads * headDim;
  const keyWidth = kvHeads * headDim;
  const requests = readRequests(runtimeText);
  const next = clone(document);
  const alignedKernels: Array<Record<string, unknown>> = [];
  for (const original of (next.tilelang_kernels || []) as Array<Record<string, unknown>>) {
    const phase = original.phase === "decode" ? "decode" : "prefill";
    const phaseRows = requests.filter((row) => row.phase === "request" || row.phase === phase);
    const tokenValues = [
      ...new Set(phaseRows.map((row) => integerValue(phase === "decode" ? row.decode_tokens : row.prompt_tokens, 1))),
    ];
    const kernels = tokenValues.length ? tokenValues : [1];
    for (const [variantIndex, tokens] of kernels.entries()) {
      const kernel = clone(original);
      const source = asRecord(kernel.source);
      const args = asRecord(source?.arguments);
      if (!source || !args) {
        alignedKernels.push(kernel);
        continue;
      }
      const templateShape = Number(args.M) === 8 && Number(args.N) === 8 && Number(args.K) === 8;
      const tp = integerValue(phaseRows[0]?.tp_degree, 1);
      const operation = typeof kernel.operation === "string" ? kernel.operation : "";
      let m = tokens;
      let n = hidden;
      let k = hidden;
      if (operation === "norm_qkv") {
        n = Math.floor((queryWidth + 2 * keyWidth) / tp);
      } else if (operation === "attention_output") {
        k = Math.floor(queryWidth / tp);
      } else if (operation === "norm_gate_up") {
        n = Math.floor((2 * intermediate) / tp);
      } else if (operation === "activation_down") {
        k = Math.floor(intermediate / tp);
      } else if (operation === "final_norm_lm_head") {
        m = 1;
        n = Math.floor(integerValue(dense.vocab_size, hidden) / tp);
      }
      args.M = Math.max(1, m);
      args.N = Math.max(1, n);
      args.K = Math.max(1, k);
      if (templateShape && (m !== 8 || n !== 8 || k !== 8)) {
        args.block_M = Math.max(1, m);
        args.block_N = groupedBlock(Math.max(1, n));
        args.block_K = groupedBlock(Math.max(1, k));
      }
      if (kernels.length > 1) {
        const base = typeof kernel.selection_id === "string" ? kernel.selection_id : `${phase}_${operation}`;
        kernel.selection_id = `${base}_m${tokens}`;
      } else if (variantIndex > 0) {
        kernel.selection_id = `${String(kernel.selection_id || `${phase}_${operation}`)}_m${tokens}`;
      }
      source.arguments = args;
      kernel.source = source;
      alignedKernels.push(kernel);
    }
  }
  next.tilelang_kernels = alignedKernels;
  return next;
}
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function firstValue<T>(record: Record<string, T> | undefined): T | undefined {
  return record ? Object.values(record)[0] : undefined;
}

function sourceTextOf(kernel: Record<string, unknown> | undefined): string {
  const source = kernel?.source;
  if (!source || typeof source !== "object" || Array.isArray(source)) return "";
  const text = (source as Record<string, unknown>).source_text;
  return typeof text === "string" ? text.trim() : "";
}

export const memorySelector = "prefill/norm_qkv";
export function matchesMemoryRequest(runtime: string) {
  const rows = readRequests(runtime);
  return (
    rows.length === 1 &&
    rows[0]?.model_id === "cpu-dense-2layer" &&
    Number(rows[0].prompt_tokens) === 8 &&
    Number(rows[0].tp_degree ?? 1) === 1
  );
}
export function stripUnboundMemory(kernel: Document) {
  for (const [key, row] of Object.entries(kernel.operations) as [string, Document][]) {
    if (key !== memorySelector && row.strategy) delete row.strategy.memory_preset;
  }
  if (!kernel.operations[memorySelector]?.strategy?.memory_preset) delete kernel.layered_memory_timing_enabled;
}

export function bindExecutionDocument(
  document: Document,
  mode: ReplacementMode,
  steps: InferenceStep[],
  example?: Document | null,
  activeStepId = "",
): Document {
  if (!steps.length) return document;
  const next = clone(document);
  if (mode === "kernel_strategy") {
    const current = (next.kernel_execution?.operations || {}) as Record<string, unknown>;
    const template =
      firstValue(current) || firstValue(example?.kernel_execution?.operations as Record<string, unknown> | undefined);
    if (!template || !next.kernel_execution) return next;
    const operations: Record<string, unknown> = {};
    for (const step of steps) {
      const key = `${step.phase}/${step.operation}`;
      operations[key] = current[key] ? clone(current[key]) : clone(template);
    }
    next.kernel_execution.operations = operations;
    stripUnboundMemory(next.kernel_execution);
  } else if (mode === "tilelang_source") {
    const current = (next.tilelang_kernels || []) as Array<Record<string, unknown>>;
    const exampleKernel = (example?.tilelang_kernels as Array<Record<string, unknown>> | undefined)?.[0];
    const structural = exampleKernel || current[0];
    if (!structural) return next;
    const kernels: Array<Record<string, unknown>> = [];
    for (const step of steps) {
      const existing = current.find((kernel) => kernel.phase === step.phase && kernel.operation === step.operation);
      if (existing && sourceTextOf(existing)) {
        kernels.push(clone(existing));
        continue;
      }
      const matched =
        exampleKernel && exampleKernel.phase === step.phase && exampleKernel.operation === step.operation
          ? exampleKernel
          : null;
      if (matched) {
        kernels.push(clone(matched));
        continue;
      }
      // Empty drafts stay on the node being edited. Other nodes must not enter the array.
      if (step.id !== activeStepId) continue;
      const kernel = clone(structural);
      kernel.phase = step.phase;
      kernel.operation = step.operation;
      kernel.selection_id = `${step.phase}_${step.operation}`;
      kernel.instances = [];
      delete kernel.rank_programs;
      if (kernel.source && typeof kernel.source === "object") {
        (kernel.source as Record<string, unknown>).source_text = "";
        if (existing?.source && typeof existing.source === "object") {
          (kernel.source as Record<string, unknown>).arguments = clone(
            (existing.source as Record<string, unknown>).arguments,
          );
        }
      }
      kernels.push(kernel);
    }
    next.tilelang_kernels = kernels;
  } else {
    const program = next.execution_partition_program;
    const current = (program?.windows || []) as Array<Record<string, unknown>>;
    const template =
      current[0] || (example?.execution_partition_program?.windows as Array<Record<string, unknown>> | undefined)?.[0];
    if (!program || !template) return next;
    const seen = new Set<string>();
    program.windows = steps.flatMap((step) => {
      const key = `${step.requestId}/${step.phase}`;
      if (seen.has(key)) return [];
      seen.add(key);
      const existing = current.find((window) => window.request_id === step.requestId && window.phase === step.phase);
      const window = clone(existing || template);
      window.request_id = step.requestId;
      window.phase = step.phase;
      return [window];
    });
  }
  return next;
}

export function exampleStepId(mode: ReplacementMode, example: Document | null | undefined, runtime: unknown): string {
  const requestId = String(readRequests(runtime)[0]?.request_id || "");
  if (!requestId) return "";
  if (mode === "kernel_strategy") {
    const key = Object.keys((example?.kernel_execution?.operations || {}) as Record<string, unknown>)[0];
    if (!key) return "";
    const [phase, operation] = key.split("/");
    return `${requestId}/${phase}/${operation}`;
  }
  if (mode === "tilelang_source") {
    const kernel = example?.tilelang_kernels?.[0] as { phase?: string; operation?: string } | undefined;
    if (!kernel?.phase || !kernel.operation) return "";
    return `${requestId}/${kernel.phase}/${kernel.operation}`;
  }
  const window = example?.execution_partition_program?.windows?.[0] as { phase?: string } | undefined;
  return window?.phase ? `${requestId}/${window.phase}` : "";
}

export function replacementIssues(options: {
  scenarioId?: string;
  fidelity?: string;
  runtimeText: string;
  execution: Document | null;
}): string[] {
  if (!options.execution) return [];
  try {
    JSON.parse(options.runtimeText);
  } catch {
    return ["请求表还不能读取。"];
  }
  return [];
}
