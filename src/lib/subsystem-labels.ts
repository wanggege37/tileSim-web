import { t } from "../i18n";

const modules: Record<string, string> = {
  S0: "工作负载输入",
  S1: "推理调度",
  S2: "执行语义",
  S3: "内存资源",
  S4: "设备计算",
  S5: "集合通信",
  S6: "网络执行",
  S7: "统一执行宿主",
  S8: "校准与验证",
  S9: "指标归因",
};

// Only the display layer uses these aliases. Evidence links still use the original IDs.
const reportLabels: Record<string, string> = {
  "Only S6 Fabric parameters are executed.": "本方案仅执行网络参数。",
  "Fixture manifest passed strict S6 validation.": "示例清单已通过严格的网络配置校验。",
  "Only S6 Fabric and workload-injection parameters are executed by this candidate lane.":
    "该方案仅执行网络和负载注入参数。",
  "TileSimCLI run --mode dev --from S1 --to S6": "开发模式 · 推理调度 → 网络执行",
  "Canonical replay evidence is available from the executed Fabric timeline and S5 collective state.":
    "可根据网络执行时间轴和集合通信状态回放。",
  "S6 Fabric ExecutionRecord[]": "网络执行记录",
  "Only the executed S6 domains and time window.": "仅限实际执行的网络域和时间窗口。",
  "S1 runtime + S3/S4/S6 evidence links": "推理调度、内存、设备和网络的证据链接",
  device_latency: "设备延迟",
  fabric_congestion_delay: "拥塞延迟",
  fabric_queue_delay: "队列延迟",
  memory_latency: "内存延迟",
  runtime_batching_delay: "组批等待",
  fabric_realization_with_resource_semantics: "资源汇合与网络执行",
  s0_workload: "工作负载输入",
  s2_execution: "执行语义",
  s2_kernel: "Kernel 语义 Trace",
  s3_memory: "内存资源",
  s4_device: "设备计算",
  s5_collective: "集合通信",
  s1_runtime_request_level: "请求级运行时指标",
  "S6 bandwidth-latency candidate": "网络带宽与延迟方案",
  "S6 release-interval candidate": "网络负载注入间隔方案",
  "后端明确标记 not_s5_collective。": "后端已标记该阶段无需集合通信。",
  "The backend explicitly marks not_s5_collective.": "后端已标记该阶段无需集合通信。",
  s7_ingress: "执行入口",
  s1_runtime: "推理调度",
  s3_s4_s5_resource_convergence: "资源汇合",
  s6_fabric: "网络执行",
  s9_tail_attribution: "尾延迟归因",
  s7_partitioned_des_run_evidence: "分区仿真记录",
  s7_partitioned_des_execution_evidence: "分区仿真执行证据",
  s7_envelope_present: "执行记录完整性检查",
  s1_des_example: "内置推理示例",
  S6_only: "仅网络与通信",
  exploratory_s6_only: "网络执行探索分析",
  "s1-runtime-example": "内置推理示例",
  "s1-runtime-example::events": "推理示例事件记录",
  "s1-runtime-example::events-envelope": "推理示例执行记录",
  "tilesim.s6_topology_input.v1": "网络拓扑输入 · v1",
  "tilesim.s7_execution_envelope.v1": "统一执行记录 · v1",
  "tilesim.s7_run_bound_des_evidence.v1": "离散事件仿真证据 · v1",
  "tilesim.s1_runtime_event_trace.v1": "运行期事件 · v1",
  "tilesim.s1_runtime_event_summary.v1": "运行期汇总 · v1",
  "tilesim.s1_runtime_request_summaries.v1": "逐请求运行记录 · v1",
  "tilesim.s1_runtime_analysis.v1": "运行期分析 · v1",
  "tilesim.candidate.s6_common_state.v1": "网络候选方案公共状态 · v1",
  "f8-s0-s1-s6-controlled-run-surface": "工作负载、推理调度与网络执行参数",
  built_in_synthetic: "内置合成负载",
  strict_s6_manifest: "严格校验的网络配置清单",
  explicit_s6_cycle_hotspot_request_surface_not_exposed: "暂未开放网络热点周期仿真参数",
  "The run starts from an S1 canonical boundary.": "本次运行从推理调度开始。",
  "The run starts from an S1 canonical boundary, so S0 is intentionally absent.":
    "本次运行从推理调度开始，按设置跳过工作负载输入。",
  "Boundary S1->S6 expects runtime evidence and Fabric realization.": "此执行范围需要运行时证据和网络执行记录。",
  "Boundary S1->S6 expects S1 runtime evidence in addition to S6 fabric realization.":
    "此执行范围需要运行时证据和网络执行记录。",
  "Execution envelope records S3/S4/S5 resource convergence before S6 fabric realization.":
    "执行记录显示，内存、设备与集合通信资源在网络执行前汇合。",
  "Accepted preferred execution path for S1->S6": "已采用从推理调度到网络执行的首选路径。",
  "Converged peer resource semantics into S6 request timing and annotations.":
    "并列资源的执行信息已汇入网络请求的时序和标注。",
  "Request-level TTFT, TPOT, and throughput are derived from synthetic runtime evidence within S1->S6; use these metrics for consistency checks, not final fidelity claims.":
    "请求级首字延迟、逐词延迟和吞吐量来自推理调度到网络执行的合成数据，仅适用于一致性检查。",
};

export function subsystemLabel(id?: string | null): string {
  if (!id) return t("未报告");
  if (id === "S3/S4/S5") return t("并列资源环节");
  return Object.hasOwn(modules, id) ? t(modules[id]) : id;
}

export function reportLabel(value?: string | null): string {
  if (!value) return "";
  if (value.startsWith("/") || value.startsWith("{") || value.startsWith("[") || value.includes(":/")) return value;
  if (Object.hasOwn(reportLabels, value)) return t(reportLabels[value]);
  if (/^S\d(?:\/S\d)*$/.test(value)) return value.split("/").map(subsystemLabel).join(" / ");
  if (value.includes("week7-synthetic-s1-s6-example")) {
    return value.replace("week7-synthetic-s1-s6-example", t("合成推理示例"));
  }
  const partition = value.match(/^s7-timeline-partition-(\d+)$/);
  if (partition) return t("时间轴分区 {index}", { index: partition[1] });
  if (/^(stage|check|cause|request|fabric_phase):/.test(value)) {
    return value
      .split("、")
      .map((entry) => {
        const match = entry.match(/^(stage|check|cause):(.+)$/);
        if (!match) return entry;
        const [, kind, id] = match;
        const label = reportLabel(id);
        return label === id ? entry : kind + ":" + label;
      })
      .join("、");
  }
  const attribution = value.match(
    /^s1-runtime-example::events-tail-cause::(?:cause|attribution)::(S\d)::(\w+)(?:::interval::(\d+))?$/,
  );
  if (attribution) {
    const [, id, component, interval] = attribution;
    const parts = [subsystemLabel(id), reportLabel(component)];
    if (interval) parts.push(t("区间 {index}", { index: interval }));
    return parts.join(" · ");
  }
  const feedback = value.match(
    /^S7 executed a live-window fabric feedback policy application with scheduler (.+), s2_nodes=(\d+), fabric_records=(\d+)\.$/,
  );
  if (feedback)
    return t(
      "执行宿主已应用实时窗口网络反馈策略，调度器为 {scheduler}，执行语义节点 {nodes} 个，网络记录 {records} 条。",
      { scheduler: feedback[1], nodes: feedback[2], records: feedback[3] },
    );
  const collective = value.match(/^All (\d+) collective phase\(s\) matched S3 memory and S4 device semantics\.$/);
  if (collective) return t("全部 {count} 个集合通信阶段均已匹配内存和设备语义。", { count: collective[1] });
  // Match module tokens in explanatory prose, never parts of file names, custom IDs or JSON pointers.
  return value
    .replace(
      /(?<![\w.-])(S\d)(?:\s*(?:->|→)\s*|_to_)(S\d)(?![\w-])/gi,
      (_, from: string, to: string) => subsystemLabel(from.toUpperCase()) + " → " + subsystemLabel(to.toUpperCase()),
    )
    .replace(/(?<![\w.-])S\d (?=runtime|fabric|device|memory|collective|KV\b)/gi, "")
    .replace(/(?<![\w.-])S\d(?:(?![\w-])|(?=-(?:only|first)\b))/gi, (id) => subsystemLabel(id.toUpperCase()));
}
