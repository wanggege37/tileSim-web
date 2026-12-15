import type { ApiRun } from "../../contracts/bridge-api";
import type { AssistantSummary, checkWorkspace } from "./assistant-workspace";

export type ProviderProtocol = "openai" | "anthropic";

export interface AssistantConnection {
  protocol: ProviderProtocol;
  base_url: string;
  api_key: string;
  model: string;
}

export interface AssistantMessage {
  role: "assistant" | "user";
  text: string;
}

export type AssistantRequest =
  | (Omit<AssistantConnection, "model"> & { mode: "models" })
  | (AssistantConnection & { mode: "test" })
  | (AssistantConnection & { mode: "chat"; page: string; run_id: string; messages: AssistantMessage[] });

export interface ProviderModel {
  id: string;
  name: string;
}

export interface AssistantEvidence {
  source?: { run_id: string; artifact_id: string; sha256: string; pointer: string };
  reports?: AssistantSummary[];
  recent?: ApiRun[];
  checks?: Awaited<ReturnType<typeof checkWorkspace>>;
}

export type AssistantEvent =
  | { type: "models"; models: ProviderModel[]; partial: boolean; elapsed_ms: number }
  | { type: "health"; elapsed_ms: number }
  | { type: "text"; text: string }
  | ({ type: "tool"; command: string; state: "running" | "done" | "failed" } & AssistantEvidence)
  | { type: "proposal"; request_json: string };
