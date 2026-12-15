/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import SkillGuideView from "../../src/views/SkillGuideView.vue";
import { setLocale } from "../../src/i18n";

let guide: VueWrapper;
let shell: HTMLElement;

beforeEach(() => {
  setLocale("zh-CN");
  shell = document.createElement("main");
  shell.className = "app-shell";
  document.body.append(shell);
  guide = mount(SkillGuideView, {
    attachTo: shell,
    global: { stubs: { teleport: true } },
  });
});

afterEach(() => {
  guide.unmount();
  shell.remove();
  vi.unstubAllGlobals();
  setLocale("zh-CN");
});

it("opens the correct detail for each topic and restores focus on Escape", async () => {
  const topics = guide.findAll<HTMLButtonElement>("button[aria-haspopup='dialog']");
  expect(topics).toHaveLength(9);
  for (const topic of topics) {
    topic.element.focus();
    await topic.trigger("click");
    await flushPromises();
    const dialog = document.querySelector<HTMLElement>("[role='dialog']");
    expect(dialog?.querySelector("h2")?.textContent).toBe(topic.get("strong").text());
    expect(dialog?.textContent).not.toMatch(/claude[ -]?code/i);
    if (topic.text().includes("安装 Skill"))
      expect(dialog?.textContent).toContain("--base-url " + location.origin + " site doctor");
    if (topic.text().includes("生成提问")) {
      expect(dialog?.querySelector("textarea")).not.toBeNull();
    } else {
      expect(dialog?.querySelector("summary")).not.toBeNull();
    }
    expect(shell.inert).toBe(true);
    dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(shell.inert).toBe(false);
    expect(document.activeElement).toBe(topic.element);
  }
});

it("copies the visible prompt in the selected language", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  setLocale("en-US");
  await flushPromises();
  const explore = guide
    .findAll("button[aria-haspopup='dialog']")
    .find((button) => button.text().includes("Let the agent explore"))!;
  await explore.trigger("click");
  await flushPromises();
  const dialog = document.querySelector<HTMLElement>("[role='dialog']")!;
  const copy = Array.from(dialog.querySelectorAll("button")).find(
    (button) => button.textContent === "Copy this prompt",
  );
  copy?.click();
  await flushPromises();
  expect(writeText).toHaveBeenCalledWith(dialog.querySelector("blockquote")?.textContent);
  expect(dialog.querySelector("blockquote")?.textContent).toContain(location.origin);
  expect(dialog.querySelector("[role='status']")?.textContent).toBe("Prompt copied.");
  expect(guide.get("a[download]").attributes("download")).toBe("tilesim-toolkit.zip");
  expect(guide.get("a[download]").attributes("href")).toBe("/downloads/tilesim-toolkit.zip");
});

it("keeps the measured comparison available in a separate detail disclosure", async () => {
  const compare = guide
    .findAll("button[aria-haspopup='dialog']")
    .find((button) => button.text().includes("跑两组，看看差多少"))!;
  await compare.trigger("click");
  const table = document.querySelector<HTMLTableElement>("[role='dialog'] table")!;
  const disclosure = table.closest("details")!;
  expect(disclosure.open).toBe(false);
  disclosure.querySelector("summary")?.click();
  expect(disclosure.open).toBe(true);
  expect(Array.from(table.tBodies[0].rows).map((row) => row.cells[1].textContent)).toEqual(["21,083.8", "21,029.1"]);
});

it("generates and copies a single run with the selected overrides", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  expect(guide.find(".skill-guide__builder").exists()).toBe(false);
  const promptBuilder = guide
    .findAll("button[aria-haspopup='dialog']")
    .find((button) => button.text().includes("按参数生成提问"))!;
  await promptBuilder.trigger("click");
  await flushPromises();
  const builder = guide.get(".skill-guide__builder");
  const [batch, kv] = builder.findAll("input[type='number']");
  const scheduler = builder.findAll("select")[1];
  const preview = builder.get<HTMLTextAreaElement>("textarea");
  const copy = builder.get(".skill-guide__copy-row button");
  await batch.setValue("8");
  await kv.setValue("8192");
  await scheduler.setValue("decode_priority");
  expect(preview.element.value).toContain("最大批大小设为 8");
  expect(preview.element.value).toContain("8192 tokens");
  expect(preview.element.value).toContain("decode_priority");
  expect(preview.element.value).toContain("只提交一次");
  await copy.trigger("click");
  await flushPromises();
  expect(writeText).toHaveBeenCalledWith(preview.element.value);
  await kv.setValue("255");
  expect(copy.attributes("disabled")).toBeDefined();
});

it("requires distinct comparison groups and offers manual copying", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
  const promptBuilder = guide
    .findAll("button[aria-haspopup='dialog']")
    .find((button) => button.text().includes("按参数生成提问"))!;
  await promptBuilder.trigger("click");
  await flushPromises();
  const builder = guide.get(".skill-guide__builder");
  await builder.get("select").setValue("compare");
  const batch = builder.findAll("input[type='number']")[1];
  const copy = builder.get(".skill-guide__copy-row button");
  await batch.setValue("2");
  expect(copy.attributes("disabled")).toBeDefined();
  await batch.setValue("4");
  const preview = builder.get<HTMLTextAreaElement>("textarea");
  expect(preview.element.value).toContain("只提交两次");
  await copy.trigger("click");
  await flushPromises();
  expect(document.activeElement).toBe(preview.element);
  expect(preview.element.selectionEnd).toBe(preview.element.value.length);
});

it("checks exploration bounds and omits execution instructions in validation-only mode", async () => {
  const promptBuilder = guide
    .findAll("button[aria-haspopup='dialog']")
    .find((button) => button.text().includes("按参数生成提问"))!;
  await promptBuilder.trigger("click");
  await flushPromises();
  const builder = guide.get(".skill-guide__builder");
  await builder.get("select").setValue("explore");
  const candidates = builder.get("input[type='text']");
  const budget = builder.findAll("input[type='number']")[1];
  const copy = builder.get(".skill-guide__copy-row button");
  await candidates.setValue("1, 2, 2");
  expect(copy.attributes("disabled")).toBeDefined();
  await candidates.setValue("1, 4, 8");
  expect(copy.attributes("disabled")).toBeDefined();
  await candidates.setValue("1，2，4");
  await budget.setValue("4");
  expect(copy.attributes("disabled")).toBeDefined();
  await budget.setValue("3");
  const preview = builder.get<HTMLTextAreaElement>("textarea");
  expect(preview.element.value).toContain("最多提交 3 次");
  expect(preview.element.value).toContain("完成全部 3 个请求");
  await builder.get("input[type='checkbox']").setValue(true);
  await flushPromises();
  expect(preview.element.value).toContain("只做校验");
  expect(preview.element.value).not.toContain("最多提交");
  expect(preview.element.value).not.toContain("保存回放");
});
