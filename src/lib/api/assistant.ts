import { bridgePaths } from "../../contracts/generated/bridge-client";
import { parseJsonLossless } from "../../contracts/lossless-json";
import type { CreateRunResponse } from "../../contracts/bridge-api";
import { readSseFrames } from "./sse";
import { parseResponse } from "./transport";
import type { AssistantRequest, AssistantEvent } from "./assistant-types";
export type {
  AssistantConnection,
  AssistantEvidence,
  AssistantEvent,
  AssistantMessage,
  ProviderModel,
  ProviderProtocol,
} from "./assistant-types";

export const browserAssistant =
  import.meta.env.MODE === "personal" ||
  !["localhost", "127.0.0.1", "[::1]"].includes(globalThis.location?.hostname ?? "localhost");

export async function streamAssistant(
  request: AssistantRequest,
  signal: AbortSignal,
  receive: (event: AssistantEvent) => void,
) {
  if (browserAssistant) {
    const { runBrowserAssistant } = await import("./browser-assistant");
    return runBrowserAssistant(request, signal, receive);
  }
  const response = await fetch("/api" + bridgePaths.streamClaudeCode(), {
    method: "POST",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) await parseResponse<never>(response);
  for await (const { event, data } of readSseFrames(response)) {
    if (event === "terminal") return;
    if (event === "ping") continue;
    const payload = event === "tool" ? parseJsonLossless(data) : JSON.parse(data);
    if (event === "error") throw new Error(payload.message);
    if (event === "models" || event === "health" || event === "text" || event === "tool" || event === "proposal")
      receive({ ...payload, type: event });
  }
  throw new Error("连接已中断，请重新发送。");
}

// Preserve the validated bytes, including large ps/bytes integers.
export async function submitAssistantProposal(requestJson: string, idempotencyKey: string) {
  const response = await fetch("/api" + bridgePaths.createRun(), {
    method: "POST",
    mode: "same-origin",
    redirect: "error",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: requestJson,
  });
  return parseResponse<CreateRunResponse>(response);
}
