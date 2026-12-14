export const navItems = [
  { id: "overview", group: "工作台", label: "运行概览", description: "结论与关键数字" },
  { id: "history", group: "工作台", label: "运行记录", description: "查找、打开与对比" },
  { id: "skill_guide", group: "工作台", label: "TileSim Skill", description: "下载 Skill，查看安装和使用指南" },
  { id: "execution", group: "分析", label: "执行与资源", description: "请求经过的环节与资源状态" },
  { id: "metrics", group: "分析", label: "性能与瓶颈", description: "速度、等待与慢请求原因" },
  { id: "validation", group: "分析", label: "结果可信度", description: "结果来源与边界" },
  { id: "design_space", group: "分析", label: "方案对比", description: "比较不同配置方案" },
  { id: "replay", group: "证据", label: "执行回放", description: "按时间查看已报告记录" },
  { id: "raw_evidence", group: "证据", label: "原始证据", description: "检索运行工件" },
  { id: "evidence_lab", group: "证据", label: "校准与追踪", description: "查看校准与来源" },
] as const;

export type WorkspaceView = (typeof navItems)[number]["id"] | "experiment" | "evidence_agent";

/**
 * Closed page identities published to the Agent.  These are route identities,
 * never URLs or callable names; model output is accepted only when it points
 * back into this directory.
 */
export const agentPageDirectory = [
  {
    page_id: "overview",
    display_label: "运行概览",
    route_name: "overview",
    capability_ids: ["overview"],
    supports_run: true,
  },
  {
    page_id: "execution",
    display_label: "执行与资源",
    route_name: "execution",
    capability_ids: ["execution", "attribution", "run_bound"],
    supports_run: true,
  },
  {
    page_id: "replay",
    display_label: "执行回放",
    route_name: "replay",
    capability_ids: ["execution_replay", "run_bound"],
    supports_run: true,
  },
  {
    page_id: "metrics",
    display_label: "性能与瓶颈",
    route_name: "metrics",
    capability_ids: ["metrics", "fabric", "run_bound"],
    supports_run: true,
  },
  {
    page_id: "validation",
    display_label: "结果可信度",
    route_name: "validation",
    capability_ids: ["validation", "run_bound"],
    supports_run: true,
  },
  {
    page_id: "raw_evidence",
    display_label: "原始证据",
    route_name: "raw_evidence",
    capability_ids: ["raw_evidence", "run_bound"],
    supports_run: true,
  },
  {
    page_id: "evidence_agent",
    display_label: "证据助手",
    route_name: "evidence_agent",
    capability_ids: ["evidence_agent", "run_bound"],
    supports_run: true,
  },
  {
    page_id: "evidence_lab",
    display_label: "校准与追踪",
    route_name: "evidence_lab",
    capability_ids: ["evidence_lab"],
    supports_run: false,
  },
  {
    page_id: "design_space",
    display_label: "方案对比",
    route_name: "design_space",
    capability_ids: ["design_space"],
    supports_run: false,
  },
  {
    page_id: "history",
    display_label: "运行记录",
    route_name: "history",
    capability_ids: ["history"],
    supports_run: false,
  },
  {
    page_id: "experiment",
    display_label: "实验配置",
    route_name: "experiment",
    capability_ids: ["experiment", "configuration"],
    supports_run: false,
  },
] as const;

export type AgentPublishedPage = (typeof agentPageDirectory)[number];

export function isWorkspaceView(value: unknown): value is WorkspaceView {
  return value === "experiment" || value === "evidence_agent" || navItems.some((item) => item.id === value);
}

export const communicationSection = { name: "metrics", hash: "#communication" } as const;
export const requestEvidenceSection = { name: "execution", hash: "#request-evidence" } as const;

export function isCommunicationHash(hash: string | undefined): boolean {
  return hash === communicationSection.hash || hash === "#fabric-selected-domain" || hash === "#fabric-all-domains";
}

export function isRequestEvidenceHash(hash: string | undefined): boolean {
  return hash === requestEvidenceSection.hash || hash === "#run-bound-evidence-title";
}
