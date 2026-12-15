import type { AssistantEvidence } from "../../lib/api/assistant";
import type { AssistantPreset } from "./types";

export function presetPrompt(id: AssistantPreset["id"], runId: string, against?: string, kind?: string) {
  const target = runId ? "运行 " + runId : "最近一次已完成的运行";
  const pair = against
    ? "运行 " + runId + " 和 " + against
    : runId
      ? "运行 " + runId + " 和最近另一次已完成的运行"
      : "最近两次已完成的运行";
  switch (id) {
    case "focus":
      return "请解读" + target + "中选中的" + kind + "，结合原始记录说明它的含义、影响和下一步该核对什么。";
    case "summary":
      return "请解读" + target + "的运行摘要，给出最值得关注的指标与结论范围。";
    case "tail":
      return "请分析" + target + "的尾延迟归因，指出主要等待发生在哪里，以及如何验证。";
    case "compare":
      return "请对比" + pair + "，判断可比性，解释延迟、吞吐量和精度上的差异。";
    case "recent":
      return "请梳理最近 5 次运行的状态，指出异常和优先排查的记录。";
    case "prepare":
      return "请为标准推理仿真准备一个内置示例的 DES 实验方案，核验场景和参数后给我确认。";
    case "doctor":
      return "请检查工作区的接口版本、报告契约和仿真服务，说明当前可用场景与需要处理的问题。";
  }
}

export function toolInstructions(id: AssistantPreset["id"], against?: string) {
  const instructions = {
    focus:
      "按本轮选择的 run_id、artifact_id 和 pointer 调用 artifact.get 读取这一条记录，按需用 run.summary 核对运行范围。",
    summary: "使用 run.summary 核验本次运行。",
    tail: "使用 run.summary 核验尾延迟对象与归因占比，只解释该对象。",
    compare: against
      ? "直接用 run.compare 按指定顺序核验这两个 ID。某条不可用时说明原因并保留原选择。"
      : "用 run.list 查找已完成的记录，使用 run.compare 核验两个不同 ID。若不足两次，说明缺少的记录。",
    recent: "使用 run.list 并设置 limit 为 5。",
    prepare: "用 experiment.fields 核对可用场景，调用 experiment.propose 生成一份待确认方案。",
    doctor: "通过 site.catalog 查看场景。",
  };
  return (
    "先调用 site.doctor。" +
    instructions[id] +
    "未指定 ID 时按需调用 run.list。依据本轮工具结果简洁回答，数据不足时说明原因。"
  );
}

export function evidenceNotice(id: AssistantPreset["id"], evidence: AssistantEvidence, proposed: boolean) {
  if (id === "focus") return evidence.source ? "" : "本轮未核对到选中的原始记录。请检查模型的工具调用或刷新运行证据。";
  if (id === "prepare") return proposed ? "" : "本轮没有通过校验的方案，尚未提交实验。";
  if (id === "doctor" && evidence.checks) return "";
  if (id === "recent" && evidence.recent) return "";
  if (id === "compare" && evidence.reports?.length === 2) return "";
  if ((id === "summary" || id === "tail") && evidence.reports?.length) return "";
  if (evidence.recent && !evidence.recent.length) return "当前查询没有匹配的运行。";
  if (id === "compare" && evidence.recent && evidence.recent.filter((run) => run.status === "completed").length < 2)
    return "最近记录中需要两次已完成的运行才能对比。";
  return "模型未返回本次任务所需的工具结果。请检查工作区和模型的工具调用能力。";
}
