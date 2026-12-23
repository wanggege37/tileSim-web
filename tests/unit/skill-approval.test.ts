/** @vitest-environment jsdom */
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import SkillGuide from "../../src/views/SkillGuideView.vue";

it("ignores legacy pairing links without opening a dialog or accessing the account", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const original = location.href;
  history.replaceState(null, "", "/skill#agent=" + "a".repeat(64));
  const wrapper = mount(SkillGuide);
  try {
    expect(wrapper.find(".skill-guide__intro button").exists()).toBe(true);
    expect(wrapper.find("#cli-code").exists()).toBe(false);
    expect(wrapper.text()).not.toMatch(/配对与授权|撤销全部/);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    wrapper.unmount();
    history.replaceState(null, "", original);
    vi.unstubAllGlobals();
  }
});
