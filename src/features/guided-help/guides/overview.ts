import { defineGuide } from "../schema";

export const overviewGuide = defineGuide({
  id: "overview",
  title: "运行概览",
  description: "运行概览汇总当前实验的执行状态、核心指标和结论适用范围。",
  takeaway:
    "运行完成表示执行结束，不代表模型已通过真实系统验证。指标应在报告声明的数据来源、校准状态和适用范围内使用。",
  steps: [
    {
      id: "status",
      title: "运行状态与服务连接",
      body: "先看实验名称、模拟时长和主要瓶颈。展开「报告详情」可核对运行状态和数据来源。",
      anchor: "overview-status",
    },
    {
      id: "numbers",
      title: "核心指标",
      body: "总时长、吞吐与请求完成数来自运行报告。数值缺失时保留缺失状态；验证完整度反映字段覆盖，不是预测准确率。",
      anchor: "overview-metrics",
    },
    {
      id: "finding",
      title: "瓶颈摘要",
      body: "瓶颈摘要呈现后端报告给出的主要贡献项。进入执行与资源可核查请求证据，进入性能与瓶颈可核查通信等待。",
      anchor: "overview-finding",
    },
    {
      id: "confidence",
      title: "结果可信度",
      body: "查看结论范围、校准状态和证据缺口。展开后可核对来源、实际模拟精度和逐项验证记录。",
      anchor: "overview-confidence",
    },
    {
      id: "next",
      title: "分析页面",
      body: "进入执行与资源查看运行结构，或进入性能与瓶颈比较同一次运行中的请求表现。",
      anchor: "overview-actions",
    },
  ],
  terms: [
    {
      id: "held-out",
      term: "held-out validation",
      definition: "用未参与校准的独立真实 trace 或测量验证结果。",
    },
    {
      id: "consistency",
      term: "synthetic consistency",
      definition: "检查合成数据内部是否一致，不证明真实硬件准确性。",
    },
    {
      id: "throughput",
      term: "吞吐",
      definition: "单位时间内完成的请求数量，通常与延迟一起判断。",
    },
    {
      id: "completeness",
      term: "验证完整度",
      definition: "需要的验证字段被覆盖的比例；它不是模型准确率，也不等于真实硬件验证。",
    },
  ],
  next: {
    label: "执行过程",
    routeName: "execution",
  },
  advanced: {
    title: "原始记录与复核",
    body: "原始工件包含已登记的输入和报告。复核时核对运行 ID、Schema identity、SHA-256 和 JSON Pointer，确认摘要与原始字段一致。",
  },
});
