import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBrowserAssistant } from "../../src/lib/api/browser-assistant";
import type { AssistantEvent } from "../../src/lib/api/assistant-types";

const base = "https://gateway.example.test/v1";
const key = "mock-test-key";
const settings = { base_url: base, api_key: key, protocol: "openai" as const, model: "gpt-5-mini" };
const homepage = { origin: "http://intranet.example.test:5175", hostname: "intranet.example.test", port: "5175" };

beforeEach(() => {
  vi.stubEnv("VITE_SAME_ORIGIN_API", "true");
  vi.stubGlobal("location", homepage);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("personal workspace assistant", () => {
  it("keeps provider credentials off HTTP, even on a private site, and makes a single opt-in probe", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [{ id: "gpt-5-mini" }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { role: "assistant", content: "" } }] }));
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    const events: AssistantEvent[] = [];
    const emit = (event: AssistantEvent) => events.push(event);
    await expect(
      runBrowserAssistant({ ...settings, base_url: homepage.origin, mode: "test" }, signal, emit),
    ).rejects.toThrow("HTTPS");
    expect(fetch).not.toHaveBeenCalled();
    await runBrowserAssistant({ ...settings, mode: "models" }, signal, emit);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(base + "/models");
    expect(fetch.mock.calls[0][1].method).toBe("GET");
    expect(events[0].type).toBe("models");
    await runBrowserAssistant({ ...settings, mode: "test" }, signal, emit);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe(base + "/chat/completions");
    expect(init).toMatchObject({ redirect: "error", credentials: "omit", referrerPolicy: "no-referrer" });
    expect(init.headers.get("Authorization")).toBe("Bearer " + key);
    expect(init.headers.has("x-api-key")).toBe(false);
    expect(JSON.parse(init.body).max_completion_tokens).toBe(1);
    expect(events[1].type).toBe("health");
  });

  it.each(["anthropic", "openai"] as const)(
    "uses only the signed-in site's read API for %s tool calls",
    async (protocol) => {
      const openai = protocol === "openai";
      const args = { command: "run.list" };
      const call = openai
        ? {
            choices: [
              {
                message: {
                  role: "assistant",
                  tool_calls: [
                    { id: "abc", type: "function", function: { name: "tilesim_cli", arguments: JSON.stringify(args) } },
                  ],
                },
              },
            ],
          }
        : { type: "message", content: [{ type: "tool_use", name: "tilesim_cli", id: "abc", input: args }] };
      const reply = openai
        ? { choices: [{ message: { role: "assistant", content: "Ready" } }] }
        : { type: "message", content: [{ type: "text", text: "Ready" }] };
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json(call))
        .mockResolvedValueOnce(Response.json({ runs: [{ run_id: "run-demo" }] }))
        .mockResolvedValueOnce(Response.json(reply));
      vi.stubGlobal("fetch", fetch);
      const events: AssistantEvent[] = [];
      await runBrowserAssistant(
        {
          ...settings,
          protocol,
          mode: "chat",
          page: "概览",
          run_id: "",
          messages: [{ role: "user", text: "查看运行" }],
        },
        new AbortController().signal,
        (e) => events.push(e),
      );
      expect(fetch).toHaveBeenCalledTimes(3);
      const endpoint = base + (openai ? "/chat/completions" : "/messages");
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([endpoint, "/api/runs", endpoint]);
      const workspace = fetch.mock.calls[1][1];
      expect(workspace.body).toBeUndefined();
      expect(workspace.headers).toBeUndefined();
      expect(fetch.mock.calls[2][1].body).toContain("run-demo");
      expect(fetch.mock.calls[2][1].body).not.toContain(key);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "tool",
          command: "run.list",
          state: "done",
          recent: [expect.objectContaining({ run_id: "run-demo" })],
        }),
      );
      expect(events.at(-1)).toEqual({ type: "text", text: "Ready" });
    },
  );
});
