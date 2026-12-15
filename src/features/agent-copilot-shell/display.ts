import { reportLabel, subsystemLabel } from "../../lib/subsystem-labels";

export function display(text: string) {
  return reportLabel(text)
    .replace(/\bclaude[ -]?code\b/gi, "TileSim 助手")
    .replace(/s1_des_example/gi, () => reportLabel("s1_des_example"))
    .replace(/(?<![a-z0-9])s[0-9](?![a-z0-9])/gi, (code) => subsystemLabel(code.toUpperCase()));
}
