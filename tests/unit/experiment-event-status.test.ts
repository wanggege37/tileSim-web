import { describe, expect, it } from "vitest";
import experimentViewSource from "../../src/views/ExperimentView.vue?raw";

describe("experiment event status", () => {
  it("does not label the finite durable event replay as live status", () => {
    expect(experimentViewSource).toContain('t("事件回放")');
    expect(experimentViewSource).not.toContain('t("实时状态")');
  });
});
