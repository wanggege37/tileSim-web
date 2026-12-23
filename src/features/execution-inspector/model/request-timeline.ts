import { isLosslessInteger } from "../../../contracts/lossless-json";

function unsigned(value: unknown) {
  if (!isLosslessInteger(value)) return null;
  const n = BigInt(value);
  return n >= 0n && n <= 18446744073709551615n ? n : null;
}

type Step = { label: string; at: bigint | null };
type Delivery = {
  index: number;
  steps: [Step & { at: bigint }, Step, Step & { at: bigint }];
  sharedClock: boolean;
  ttft: bigint | null;
  tpot: bigint | null;
  endToEnd: bigint;
};

function requiredTime(value: unknown) {
  const n = unsigned(value);
  if (n === null) throw new Error("Invalid delivery timestamp");
  return n;
}

export function deliveryIndex(payload: unknown, runId: string, artifact: string, digest: string, requests: unknown[]) {
  const data = payload as Record<string, unknown>;
  const bindings = data?.runtime_sha256 as Record<string, unknown> | undefined;
  const ids = new Set(requests.map((r) => (r as Record<string, unknown>).request_id));
  if (
    data?.schema_version !== "tilesim.bridge.client_delivery.v1" ||
    data.run_id !== runId ||
    data.source !== "synthetic_prediction" ||
    bindings?.[artifact] !== digest ||
    !Array.isArray(data.requests) ||
    data.requests.length !== requests.length ||
    ids.size !== requests.length
  )
    throw new Error("Unbound client delivery");
  const result = new Map<string, Delivery>();
  for (const [index, row] of data.requests.entries()) {
    if (typeof row.request_id !== "string" || !ids.delete(row.request_id) || typeof row.has_tpot_sample !== "boolean")
      throw new Error("Invalid delivery request");
    const first = requiredTime(row.first_chunk_ps);
    const visible = row.first_visible_ps === null ? null : requiredTime(row.first_visible_ps);
    const last = requiredTime(row.last_delivery_ps);
    if (
      first > last ||
      (visible !== null && (visible < first || visible > last)) ||
      (visible === null && (row.ttft_ps !== null || row.has_tpot_sample))
    )
      throw new Error("Inconsistent delivery timestamps");
    result.set(row.request_id, {
      index,
      sharedClock: data.clock_origin === "engine_simulation",
      steps: [
        { label: "首块交付", at: first },
        { label: "首段可见文本", at: visible },
        { label: "末次交付", at: last },
      ],
      ttft: visible === null ? null : requiredTime(row.ttft_ps),
      tpot: row.has_tpot_sample ? requiredTime(row.tpot_ps) : null,
      endToEnd: requiredTime(row.end_to_end_latency_ps),
    });
  }
  return result;
}

function markers(steps: Step[], start: bigint, end: bigint) {
  if (start === end) return [];
  const times = steps.flatMap((step) => (step.at === null ? [] : [step.at]));
  return [...new Set(times)].map((at) => ({
    at: String(at),
    // Only a bounded percentage is converted to Number for CSS layout.
    percent: Number(((at - start) * 10000n) / (end - start)) / 100,
    labels: steps.filter((step) => step.at === at).map((step) => step.label),
  }));
}

export function engineTimeline(row: Record<string, unknown>, client?: Delivery) {
  // The runtime summary writes placeholders for milestones that never happened.
  const steps = [
    { label: "引擎接收", at: row.arrived === true ? unsigned(row.arrival_time_ps) : null },
    { label: "请求准入", at: row.admitted === true ? unsigned(row.admit_time_ps) : null },
    {
      label: "首次发批",
      at: (unsigned(row.batch_issue_count) ?? 0n) > 0n ? unsigned(row.first_batch_issue_time_ps) : null,
    },
    { label: "引擎首个 Token", at: row.has_first_token_time === true ? unsigned(row.first_token_time_ps) : null },
    { label: "引擎完成", at: row.completed === true ? unsigned(row.completion_time_ps) : null },
  ];
  const times = steps.flatMap((step) => (step.at === null ? [] : [step.at]));
  const tied = new Set(times).size < times.length;
  const inconsistent = times.some((time, index) => index > 0 && time < times[index - 1]);
  const firstToken = steps[3].at;
  const completion = steps[4].at;
  const start = times[0];
  const shared =
    client?.sharedClock &&
    !inconsistent &&
    firstToken != null &&
    completion != null &&
    client.steps[0].at >= firstToken &&
    client.steps[2].at >= completion
      ? client
      : undefined;
  const end = shared ? shared.steps[2].at : times[times.length - 1];
  return {
    steps,
    tied,
    inconsistent,
    aligned: Boolean(shared),
    client,
    markers: inconsistent || !times.length ? [] : markers(steps, start, end),
    clientMarkers: shared ? markers(shared.steps, start, end) : [],
  };
}
