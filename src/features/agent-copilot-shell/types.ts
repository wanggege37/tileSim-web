export type AgentCopilotPanelState = "closed" | "collapsed" | "open" | "expanded";

export interface AssistantPreset {
  id: "summary" | "tail" | "compare" | "recent" | "prepare" | "doctor" | "focus";
  label: string;
}
