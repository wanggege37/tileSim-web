import type { ApiRun } from "../contracts/bridge-api";
import { t } from "../i18n";

const failures: Record<string, [string, string]> = {
  cli_timeout: ["仿真超过执行时限，已停止。", "请减少请求数量或每条请求的 Token 数后重试。"],
  bridge_execution_interrupted: ["执行服务中断，仿真未完成。", "请确认服务已恢复后重新提交。"],
  cli_missing_primary_artifact: ["仿真未生成有效的主报告。", "请检查后端版本和报告输出。"],
  cli_output_decode_error: ["仿真输出无法按 UTF-8 解码。", "请检查后端输出编码。"],
  cli_output_unavailable: ["执行服务未收到完整的仿真输出。", "请检查后端日志。"],
  trace_package_changed: ["Trace 包在检查后发生了变化。", "请重新选择并检查 Trace 包。"],
  workload_intake_failed: ["工作负载执行或证据校验失败。", "请重新检查工作负载输入及资源版本。"],
  cli_invalid_execution_replay: ["执行回放校验失败。", "请检查回放工件与后端版本是否一致。"],
  execution_source_not_consumed: ["未能验证所选执行来源。", "请检查替换步骤和执行配置。"],
};

function brief(value: string) {
  const first = value.split(/\r?\n/, 1)[0];
  return first === value && first.length <= 180 ? first : first.slice(0, 180) + "…";
}

export function runFailure(run: Partial<ApiRun>) {
  const code = run.failure_code || "";
  const stderr = run.stderr_summary?.trim() || "";
  let error = run.error?.trim() || "";
  if (stderr && error.endsWith(stderr)) error = error.slice(0, -stderr.length).trim();
  error = error.replace(/^TileSimCLI returned a non-zero exit code\.\s*/, "");
  // A successful CLI can emit warnings before Bridge rejects an artifact.
  const known = Object.hasOwn(failures, code) ? failures[code] : null;
  const cliFailed = !known || code === "workload_intake_failed";
  const cause = (cliFailed && run.cli_cause?.trim()) || error || stderr;
  const next = cliFailed ? run.cli_next_action?.trim() : "";
  let reason = cause;
  let action = next || "";
  const admission =
    /^KV admission blocked: minimum (\d+), available (\d+), limit (\d+), initial (\d+), capacity (\d+)\.$/.exec(error);
  if (admission) {
    const [, minimum, available, limit, initial, capacity] = admission;
    reason = t("KV 缓存不足。最小请求需要 {minimum} 个 Token，当前仅可用 {available} 个。", { minimum, available });
    action = t("总容量 {capacity}，准入上限 {limit}，初始占用 {initial}。请增大 KV 容量或减少初始占用。", {
      capacity,
      limit,
      initial,
    });
  } else if (cause.includes("S1 runtime lowering produced no execution nodes")) {
    reason = t("S1 调度阶段没有生成可执行节点。");
    action = t("请检查请求列表、请求阶段和 Token 数，并确认批处理与 KV 缓存限制允许请求进入执行。");
  } else if (cause.includes("Dense execution requires dynamic request rows (phase=request).")) {
    reason = t("算子执行需要阶段为 request 的动态请求。");
    action = t("请将按 Prefill 或 Decode 分行的请求改为完整的 request 行。");
  } else if (cause.includes("DENSE_PD_CHUNK_EVENT_BUDGET_EXCEEDED")) {
    action = t("请增大分块上限或改用整次传输。");
  } else if (cause.includes("DENSE_PD_RANK_GROUP_MISMATCH")) {
    action = t("请重新选择匹配的 Prefill 和 Decode 设备组。");
  } else if (cause.includes("DENSE_EVENT_BUDGET_EXCEEDED")) {
    reason = t(
      cause.includes("pressure callbacks included")
        ? "网络反压回调使稠密 DES 事件预算超限。"
        : "稠密 DES 事件预算超限。",
    );
    action = t("请减少并行卡数、层数、请求或 Token 数，并检查网络反压配置。");
  } else if (cliFailed && (run.cli_error_code === "route_unavailable" || cause.includes("route_unavailable"))) {
    reason = t("请求的通信端点之间没有可用路径。");
    action = t("请检查拓扑链路、端点和故障配置。");
  } else if (known) {
    if (
      !cause ||
      code === "cli_timeout" ||
      code === "bridge_execution_interrupted" ||
      cause === "Workload execution or evidence validation failed." ||
      code === "trace_package_changed" ||
      code === "cli_missing_primary_artifact" ||
      code === "cli_output_decode_error" ||
      code === "cli_output_unavailable"
    )
      reason = t(known[0]);
    action ||= t(known[1]);
  } else if (!cause && code === "cli_nonzero_exit") {
    reason = t("仿真程序异常退出，这条记录未保存具体原因。");
    action = t("请用相同输入重新运行以获取诊断。");
  }
  return {
    code: (cliFailed && run.cli_error_code) || code,
    reason: brief(reason || t("执行服务未提供错误详情。")),
    action: brief(action),
    path: cliFailed || !run.run_id ? run.cli_field_path?.trim() : "",
  };
}
