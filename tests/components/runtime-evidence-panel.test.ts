/** @vitest-environment jsdom */

import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import RuntimeEvidencePanel from "../../src/features/execution-inspector/components/RuntimeEvidencePanel.vue";
import type { ArtifactManifestResponse } from "../../src/lib/api";

const fetchVerifiedArtifact = vi.hoisted(() => vi.fn());
vi.mock("../../src/features/run-evidence", () => ({ fetchVerifiedArtifact }));
enableAutoUnmount(afterEach);
afterEach(() => fetchVerifiedArtifact.mockReset());

const hash = "a".repeat(64);
function manifest(artifactId = "runtime-events", overrides: Record<string, unknown> = {}): ArtifactManifestResponse {
  const names: Record<string, string> = {
    "runtime-events": "runtime-events.json",
    "runtime-summary": "runtime-summary.json",
    "runtime-requests": "runtime-requests.json",
  };
  return {
    schema_version: "tilesim.bridge.artifact_manifest.v2",
    api_version: "tilesim.bridge.api.v1",
    schema_set_revision: `sha256:${hash}`,
    run_id: "run-evidence",
    artifacts: [
      {
        artifact_id: artifactId,
        report_kind: null,
        file_name: names[artifactId],
        media_type: "application/json",
        bytes: 4096,
        sha256: hash,
        schema_identity: "tilesim.s1_runtime_event_trace.v1",
        contract_status: "supported",
        content_status: "ready",
        ...overrides,
      },
    ],
    rejected_artifacts: [],
  } as ArtifactManifestResponse;
}

function panel(artifactManifest: ArtifactManifestResponse | null = manifest()) {
  return mount(RuntimeEvidencePanel, {
    props: { runId: "run-evidence", artifactManifest, backendRevision: "test-revision", bridgeManifest: null },
    global: { stubs: { ArtifactEvidenceLink: { template: "<span class='evidence-link' />" } } },
  });
}

function clientFixture(changes: Record<string, unknown> = {}) {
  const artifacts = manifest("runtime-requests");
  artifacts.artifacts.push({
    ...artifacts.artifacts[0],
    artifact_id: "client-delivery",
    file_name: "client-delivery.json",
    sha256: "d".repeat(64),
  });
  const requests = ["empty", "delayed", "one"].map((request_id) => ({
    request_id,
    arrived: true,
    arrival_time_ps: 0,
    admitted: true,
    admit_time_ps: 0,
    first_batch_issue_time_ps: 0,
    batch_issue_count: 1,
    has_first_token_time: true,
    first_token_time_ps: 10,
    completed: true,
    completion_time_ps: 20,
  }));
  const client = {
    run_id: "run-evidence",
    schema_version: "tilesim.bridge.client_delivery.v1",
    source: "synthetic_prediction",
    clock_origin: "engine_simulation",
    runtime_sha256: { "runtime-requests": hash },
    requests: requests
      .map(({ request_id }) => ({
        request_id,
        first_chunk_ps: request_id === "one" ? 40 : 15,
        first_visible_ps: request_id === "empty" ? null : 40,
        last_delivery_ps: 40,
        ttft_ps: request_id === "empty" ? null : 40,
        has_tpot_sample: request_id === "delayed",
        tpot_ps: request_id === "delayed" ? 0 : null,
        end_to_end_latency_ps: 40,
      }))
      .reverse(),
    ...changes,
  };
  fetchVerifiedArtifact.mockResolvedValueOnce({ requests }).mockResolvedValueOnce(client);
  return panel(artifacts);
}

describe("runtime evidence panel", () => {
  it("joins by request ID on a shared clock, retaining empty text, zero TPOT and missing samples", async () => {
    const wrapper = clientFixture();
    expect(fetchVerifiedArtifact).not.toHaveBeenCalled();
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(fetchVerifiedArtifact).toHaveBeenCalledTimes(2);
    await wrapper.get(".request-toggle").trigger("click");
    expect(wrapper.get(".client-track").text()).toContain("无可见文本");
    expect(wrapper.get(".client-track").text()).not.toContain("首文本延迟");
    expect(wrapper.get(".engine-rail:not(.client-rail) i:last-child").attributes("style")).toBe("left: 50%;");
    expect(wrapper.get(".client-rail i:last-child").attributes("style")).toBe("left: 100%;");
    await wrapper.findAll(".request-toggle")[1].trigger("click");
    expect(wrapper.get(".client-track").text()).toContain("TPOT 0 ps");
    expect(wrapper.get(".client-track").text()).toContain("首文本延迟 40 ps");
    await wrapper.findAll(".request-toggle")[2].trigger("click");
    expect(wrapper.get(".client-track").text()).not.toContain("TPOT");
    expect(wrapper.findAll(".client-rail i")).toHaveLength(1);
    expect(fetchVerifiedArtifact).toHaveBeenCalledTimes(2);
  });

  it("keeps independent clocks separate", async () => {
    const wrapper = clientFixture({ clock_origin: "unrelated" });
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    await wrapper.get(".request-toggle").trigger("click");
    expect(wrapper.get(".client-track").text()).toContain("无法对齐时钟");
    expect(wrapper.find(".client-rail").exists()).toBe(false);
    expect(wrapper.get(".client-track").text()).toContain("末次交付40");
  });

  it.each([{ run_id: "other" }, { runtime_sha256: {} }, { requests: [] }, { source: "unknown" }])(
    "retains engine data for an invalid delivery binding %o",
    async (changes) => {
      const wrapper = clientFixture(changes);
      await wrapper.get(".runtime-evidence-controls > button").trigger("click");
      await flushPromises();
      await wrapper.get(".request-toggle").trigger("click");
      expect(wrapper.find(".client-track").exists()).toBe(false);
      expect(wrapper.get(".engine-timeline").text()).toContain("引擎首个 Token10");
      expect(wrapper.get(".engine-timeline").text()).toContain("交付证据校验失败");
    },
  );

  it("keeps simultaneous engine milestones exact and clears the expanded row on a run change", async () => {
    fetchVerifiedArtifact.mockResolvedValue({
      requests: [
        {
          request_id: "r0",
          arrived: true,
          arrival_time_ps: "9007199254740993",
          admitted: true,
          admit_time_ps: "9007199254740993",
          batch_issue_count: 1,
          first_batch_issue_time_ps: "9007199254740994",
          has_first_token_time: true,
          first_token_time_ps: "9007199254740995",
          completed: true,
          completion_time_ps: "9007199254740995",
        },
      ],
    });
    const wrapper = panel(manifest("runtime-requests"));
    await wrapper.get("select").setValue("runtime-requests");
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(wrapper.find(".engine-timeline").exists()).toBe(false);
    await wrapper.get(".request-toggle").trigger("click");
    expect(wrapper.findAll(".engine-rail i").map((node) => node.attributes("style"))).toEqual([
      "left: 0%;",
      "left: 50%;",
      "left: 100%;",
    ]);
    expect(wrapper.get(".engine-timeline").text()).toContain("同刻事件");
    expect(wrapper.get(".engine-timeline").text()).toContain("9007199254740995");
    expect(wrapper.get(".engine-timeline").text()).toContain("客户端");
    await wrapper.setProps({ runId: "run-other" });
    expect(wrapper.find(".engine-timeline").exists()).toBe(false);
  });

  it("does not plot invalid placeholders, rejected requests or reversed intervals as valid durations", async () => {
    fetchVerifiedArtifact.mockResolvedValue({
      requests: [
        {
          request_id: "r1",
          arrived: true,
          arrival_time_ps: 0,
          admitted: false,
          admit_time_ps: 0,
          rejected: true,
          reject_reason: "capacity",
          batch_issue_count: 0,
          first_batch_issue_time_ps: 0,
          has_first_token_time: false,
          first_token_time_ps: 55,
          completed: false,
          completion_time_ps: 0,
        },
        {
          request_id: "r2",
          arrived: true,
          arrival_time_ps: "18446744073709551615",
          completed: true,
          completion_time_ps: 2,
        },
      ],
    });
    const wrapper = panel(manifest("runtime-requests"));
    await wrapper.get("select").setValue("runtime-requests");
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    await wrapper.findAll(".request-toggle")[0].trigger("click");
    expect(wrapper.findAll(".engine-timeline dd").map((x) => x.text())).toEqual([
      "0",
      "未报告",
      "未报告",
      "未报告",
      "未报告",
    ]);
    expect(wrapper.get(".engine-timeline").text()).toContain("capacity");
    await wrapper.findAll(".request-toggle")[1].trigger("click");
    expect(wrapper.findAll(".engine-timeline")).toHaveLength(1);
    expect(wrapper.get(".engine-timeline").text()).toContain("时间顺序不一致");
    expect(wrapper.get(".engine-timeline").text()).toContain("18446744073709551615");
    expect(wrapper.find(".engine-rail").exists()).toBe(false);
  });

  it("reads only on request, pages backend events, and retains exact uint64 text", async () => {
    fetchVerifiedArtifact.mockResolvedValue({
      schema_version: "tilesim.s1_runtime_event_trace.v1",
      run_id: "run-evidence",
      events: Array.from({ length: 27 }, (_, i) => ({
        event_time_ps: i === 0 ? "9007199254740993" : String(i),
        kind: "arrival",
        logical_step: i,
        request_id: `r${i}`,
        batch_id: "batch",
        batch_request_ids: [`r${i}`],
      })),
    });
    const wrapper = panel();
    expect(fetchVerifiedArtifact).not.toHaveBeenCalled();
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(fetchVerifiedArtifact).toHaveBeenCalledWith(
      "run-evidence",
      expect.objectContaining({ artifact_id: "runtime-events", sha256: hash }),
      expect.objectContaining({ backendRevision: "test-revision" }),
    );
    expect(wrapper.text()).toContain("9007199254740993");
    expect(wrapper.findAll("tbody tr")).toHaveLength(25);
    const next = wrapper.findAll("button").find((button) => button.text().includes("下一页"));
    expect(next).toBeTruthy();
    await next!.trigger("click");
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
    expect(wrapper.text()).toContain("r26");
  });

  it("distinguishes descriptor, rejection, unrequested, and oversize without eager downloads", async () => {
    const wrapper = panel(null);
    expect(wrapper.text()).toContain("没有可信工件清单");
    await wrapper.setProps({
      artifactManifest: manifest("runtime-events", {
        schema_identity: "tilesim.wind_tunnel_artifact_descriptor.v1",
        content_status: "expected_absence",
        bytes: 200,
      }),
    });
    fetchVerifiedArtifact.mockResolvedValue({
      state: "expected_absence",
      absence_reason: "not_expected_for_boundary",
      detail: "not runtime",
    });
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("期望缺席描述符");
    expect(wrapper.text()).toContain("not runtime");
    const rejected = {
      ...manifest(),
      artifacts: [],
      rejected_artifacts: [
        {
          artifact_id: "runtime-events",
          file_name: "runtime-events.json",
          reason: "unsupported_schema",
          schema_identity: "unknown",
          json_pointer: "/schema_version",
        },
      ],
    } as ArtifactManifestResponse;
    await wrapper.setProps({ artifactManifest: rejected });
    expect(wrapper.text()).toContain("unsupported_schema");
    expect(wrapper.text()).toContain("/schema_version");
    await wrapper.setProps({ artifactManifest: { ...manifest(), artifacts: [], rejected_artifacts: [] } });
    expect(wrapper.text()).toContain("未请求此工件");
    await wrapper.setProps({ artifactManifest: manifest("runtime-events", { bytes: 8_000_001 }) });
    expect(wrapper.get(".runtime-evidence-controls > button").attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("大工件不在此页解析");
    expect(fetchVerifiedArtifact).toHaveBeenCalledTimes(1);
  });

  it("resets content on run change and exposes verified-read errors", async () => {
    fetchVerifiedArtifact.mockResolvedValueOnce({ events: [] }).mockRejectedValueOnce(new Error("hash mismatch"));
    const wrapper = panel();
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("事件集合为空");
    await wrapper.setProps({ runId: "other-run" });
    expect(wrapper.text()).not.toContain("事件集合为空");
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("hash mismatch");
  });

  it("keeps runtime-analysis summary, requests, events, and uint64 values nested", async () => {
    fetchVerifiedArtifact.mockResolvedValue({
      schema_version: "tilesim.s1_runtime_analysis.v1",
      run_id: "run-evidence",
      summary: {
        total_events: "18446744073709551615",
        first_event_time_ps: "9007199254740993",
        last_event_time_ps: "9007199254740994",
        peak_active_requests: "2",
        monotonic_time_order: true,
      },
      requests: [
        {
          request_id: "r-analysis",
          arrival_time_ps: "9007199254740993",
          admit_time_ps: "9007199254740994",
          first_batch_issue_time_ps: "9007199254740995",
          completion_time_ps: "9007199254740996",
          final_kv_tokens: "18446744073709551615",
        },
      ],
      events: [
        {
          event_time_ps: "9007199254740997",
          kind: "arrival",
          logical_step: "18446744073709551615",
          request_id: "r-analysis",
        },
      ],
    });
    const wrapper = panel(
      manifest("runtime-analysis", {
        schema_identity: "tilesim.s1_runtime_analysis.v1",
      }),
    );
    await wrapper.get("select").setValue("runtime-analysis");
    await wrapper.get(".runtime-evidence-controls > button").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("18446744073709551615");
    const facts = wrapper.get(".runtime-evidence-facts");
    expect(facts.text()).toContain("首个事件时间 (ps) · 9007199254740993");
    expect(facts.text()).toContain("时间按顺序排列 · 是");
    expect(facts.text()).not.toContain("first_event_time_ps");
    expect(wrapper.text()).toContain("r-analysis");
    expect(wrapper.text()).toContain("9007199254740997");
    expect(wrapper.findAll("tbody tr")).toHaveLength(2);
  });
});
