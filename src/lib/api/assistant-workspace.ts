import { runSummary } from "../../../tools/tilesim-cli/run-summary.mjs";
import type { ApiRun } from "../../contracts/bridge-api";
import type { AttributionItem, FidelityResolution, LosslessInteger } from "../../contracts/report-model";
import { BRIDGE_SCHEMA_SET_REVISION } from "../../contracts/generated/bridge-contracts";
import { createRunRequest } from "../../contracts/generated/experiment-validators.js";
import { parseJsonLossless } from "../../contracts/lossless-json";
import { getArtifactManifest, getVerifiedArtifact } from "./artifacts";
import { generatedBridgeClient as site } from "./client";
import { getExperimentDescriptor } from "./experiment-schema";
import { getApiManifest, SUPPORTED_BRIDGE_API_VERSION } from "./manifest";
import { isRecord } from "./transport";

export async function checkWorkspace() {
  const [manifest, health] = await Promise.all([getApiManifest(), site.health()]);
  return {
    api_compatible: manifest.api_version === SUPPORTED_BRIDGE_API_VERSION,
    schema_current: manifest.schema_set_revision === BRIDGE_SCHEMA_SET_REVISION,
    execution_ready: health.execution_ready === true,
  };
}

export type AssistantSummary = Pick<
  ApiRun,
  "run_id" | "run_name" | "scenario_id" | "created_at" | "status" | "failure_code" | "fidelity_policy"
> & {
  backend_revision?: string | null;
  evidence?: Record<string, { state: string; reason?: string; sha256?: string }>;
  report: null | {
    status?: string;
    completeness?: number;
    des_completion_state?: string;
    resolved_fidelity?: FidelityResolution[];
    validation_lane?: string;
    source_mode?: string;
    allowed_claim_scope?: string;
    end_to_end_latency_us?: number;
    fabric_record_count?: LosslessInteger;
    complete_events?: LosslessInteger;
    throughput_requests_per_second?: number;
    tail_request?: { id?: string; kind?: string };
    attribution_ranking?: AttributionItem[];
  };
};

export function loadAssistantSummary(runId: string): Promise<AssistantSummary> {
  return runSummary(runId, {
    getRun: (id: string) => site.getRun(id),
    getManifest: (id: string) => getArtifactManifest(id, BRIDGE_SCHEMA_SET_REVISION),
    readArtifact: getVerifiedArtifact,
  });
}

export async function validateAssistantRequest(raw: string) {
  const request = parseJsonLossless(raw);
  if (!isRecord(request)) throw new Error("实验参数需要使用 JSON 对象。");
  // Only the schema validator needs numeric JSON types. Keep the original bytes for submission.
  if (!createRunRequest(JSON.parse(raw)))
    return { valid: false, errors: (createRunRequest as { errors?: unknown[] }).errors?.slice(0, 5) };
  const descriptor = await getExperimentDescriptor(await getApiManifest());
  if (descriptor.schema_set_revision !== BRIDGE_SCHEMA_SET_REVISION)
    throw new Error("实验参数版本已更新，请刷新页面。");
  if (!descriptor.scenarios.some((item) => item.scenario_id === request.scenario_id && item.available))
    return { valid: false, errors: [{ instancePath: "/scenario_id", message: "当前工作区暂未开放此场景。" }] };
  return { valid: true, scope: "json_schema" };
}
