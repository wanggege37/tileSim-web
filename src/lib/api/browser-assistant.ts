import type { AssistantEvent, AssistantRequest, ProviderModel } from "./assistant-types";
import { instructions, invokeBrowserTool, tool } from "./browser-assistant-tools";
import { isRecord } from "./transport";

const modelId = /^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,127}$/;
type Emit = (event: AssistantEvent) => void;
type Chat = Extract<AssistantRequest, { mode: "chat" }>;
type Post = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

function provider(request: AssistantRequest, signal: AbortSignal) {
  const url = new URL(request.base_url);
  if (
    url.protocol !== "https:" ||
    url.origin === location.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("请填写独立的 HTTPS 供应商地址。");
  const openai = request.protocol === "openai";
  const prefix = url.pathname.replace(/\/+$/, "").replace(/\/(chat\/completions|models|messages)$/, "");
  const base = url.origin + (openai ? prefix || "/v1" : prefix.replace(/\/v1$/, "") + "/v1");
  const headers = new Headers({ Accept: "application/json" });
  if (openai) headers.set("Authorization", "Bearer " + request.api_key);
  else {
    headers.set("x-api-key", request.api_key);
    headers.set("anthropic-version", "2023-06-01");
    headers.set("anthropic-dangerous-direct-browser-access", "true");
  }
  async function send(path: string, body?: Record<string, unknown>) {
    const outgoing = new Headers(headers);
    if (body) outgoing.set("Content-Type", "application/json");
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: outgoing,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      cache: "no-store",
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    });
    if ([401, 403].includes(response.status)) throw new Error("认证或权限检查失败，请核对 API Key。");
    if (response.status === 429) throw new Error("供应商已限流，请稍后重试。");
    if (!response.ok)
      throw new Error(body ? "模型请求失败，请检查模型、协议和地址。" : "无法读取模型目录，可手动输入模型 ID。");
    const data: unknown = await response.json();
    if (!isRecord(data) || data.error) throw new Error("供应商响应异常，请检查协议和地址。");
    return data;
  }
  return {
    list: (after: string) => {
      const params = new URLSearchParams();
      if (!openai) params.set("limit", "100");
      if (after) params.set(openai ? "after" : "after_id", after);
      return send("/models" + (params.size ? "?" + params : ""));
    },
    post: (body: Record<string, unknown>) => send(openai ? "/chat/completions" : "/messages", body),
  };
}

async function discover(list: ReturnType<typeof provider>["list"]) {
  const models = new Map<string, ProviderModel>();
  const cursors = new Set<string>();
  let after = "";
  let partial = false;
  for (let page = 0; page < 5; page++) {
    const data = await list(after);
    if (!Array.isArray(data.data)) throw new Error("目录格式不兼容，可手动输入模型 ID。");
    for (const item of data.data) {
      if (!isRecord(item) || typeof item.id !== "string" || !modelId.test(item.id)) continue;
      const label = item.display_name || item.name;
      models.set(item.id, {
        id: item.id,
        name: typeof label === "string" ? label.trim().slice(0, 128) || item.id : item.id,
      });
      if (models.size > 500) break;
    }
    partial = data.has_more === true || models.size > 500;
    if (
      !partial ||
      models.size >= 500 ||
      typeof data.last_id !== "string" ||
      !modelId.test(data.last_id) ||
      cursors.has(data.last_id)
    )
      break;
    after = data.last_id;
    cursors.add(after);
  }
  if (!models.size) throw new Error("供应商未返回可用模型，请手动输入模型 ID。");
  return { models: [...models.values()].slice(0, 500), partial };
}

function limit(request: Exclude<AssistantRequest, { mode: "models" }>, tokens: number) {
  const modern = request.protocol === "openai" && /^(openai\/)?(o[1-9]|gpt-[5-9])([-.]|$)/i.test(request.model);
  return modern ? { max_completion_tokens: tokens } : { max_tokens: tokens };
}
function firstMessage(data: Record<string, unknown>) {
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  if (!isRecord(choice) || !isRecord(choice.message)) throw new Error("供应商返回的对话格式不匹配。");
  return choice.message;
}
function blocks(data: Record<string, unknown>) {
  if (data.type !== "message" || !Array.isArray(data.content) || !data.content.every(isRecord))
    throw new Error("供应商返回的消息格式不匹配。");
  return data.content as Record<string, unknown>[];
}

async function chat(request: Chat, post: Post, emit: Emit, signal: AbortSignal) {
  const openai = request.protocol === "openai";
  const system = instructions + "\n" + JSON.stringify({ page: request.page, run_id: request.run_id });
  const messages: Record<string, unknown>[] = request.messages.map(({ role, text }) => ({ role, content: text }));
  if (openai) messages.unshift({ role: "system", content: system });
  const options = openai
    ? { tools: [{ type: "function", function: tool }] }
    : {
        system,
        tools: [{ name: tool.name, description: tool.description, input_schema: tool.parameters }],
      };
  for (let turn = 0; turn < 16; turn++) {
    signal.throwIfAborted();
    const data = await post({ model: request.model, ...limit(request, 8192), messages, ...options });
    let text = "";
    const calls: { id: string; args: unknown }[] = [];
    if (openai) {
      const message = firstMessage(data);
      if (typeof message.content === "string") text = message.content;
      if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          if (
            !isRecord(call) ||
            !isRecord(call.function) ||
            call.function.name !== tool.name ||
            typeof call.function.arguments !== "string" ||
            typeof call.id !== "string"
          )
            throw new Error("模型工具调用格式有误。");
          calls.push({ id: call.id, args: JSON.parse(call.function.arguments) });
        }
      }
      messages.push({ role: "assistant", content: text || null, tool_calls: message.tool_calls });
    } else {
      const content = blocks(data);
      for (const block of content) {
        if (block.type === "text" && typeof block.text === "string") text += block.text;
        if (block.type === "tool_use") {
          if (block.name !== tool.name || typeof block.id !== "string") throw new Error("模型工具调用格式有误。");
          calls.push({ id: block.id, args: block.input });
        }
      }
      messages.push({ role: "assistant", content });
    }
    if (text) emit({ type: "text", text });
    if (!calls.length) {
      if (!text.trim()) throw new Error("模型未返回文字，请检查模型配置。");
      return;
    }
    if (calls.length > 8) throw new Error("单次工具请求过多，请缩小查询范围。");
    const results = [];
    for (const call of calls) {
      const result = await invokeBrowserTool(call.args, emit, signal);
      if (openai) messages.push({ role: "tool", tool_call_id: call.id, content: result.text });
      else results.push({ type: "tool_result", tool_use_id: call.id, content: result.text, is_error: result.failed });
    }
    if (!openai) messages.push({ role: "user", content: results });
  }
  throw new Error("本轮工具调用已达上限，请缩小查询范围。");
}

export async function runBrowserAssistant(request: AssistantRequest, signal: AbortSignal, emit: Emit) {
  const start = performance.now();
  const timeout = AbortSignal.timeout(request.mode === "models" ? 7000 : request.mode === "test" ? 12000 : 180000);
  const combined = AbortSignal.any([signal, timeout]);
  const elapsed = () => Math.round(performance.now() - start);
  try {
    if (!/^[!-~]{1,4096}$/.test(request.api_key)) throw new Error("请检查 API Key。");
    const { list, post } = provider(request, combined);
    if (request.mode === "models") {
      const result = await discover(list);
      emit({ type: "models", ...result, elapsed_ms: elapsed() });
      return;
    }
    if (!modelId.test(request.model)) throw new Error("请检查模型 ID。");
    if (request.mode === "test") {
      const data = await post({
        model: request.model,
        ...limit(request, 1),
        messages: [{ role: "user", content: "OK?" }],
      });
      if (request.protocol === "openai") firstMessage(data);
      else blocks(data);
      emit({ type: "health", elapsed_ms: elapsed() });
      return;
    }
    await chat(request, post, emit, combined);
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new Error("供应商请求超时，请稍后重试。", { cause: error });
    if (error instanceof TypeError)
      throw new Error("无法直连供应商，请检查网络及供应商的跨域访问设置。", { cause: error });
    if (error instanceof SyntaxError) throw new Error("供应商返回的 JSON 格式有误，请检查接口协议。", { cause: error });
    throw error;
  }
}
