<script setup lang="ts">
import { ChevronRight, Download } from "@lucide/vue";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { cliPairingFlag, httpTrial } from "../stores/auth";
import { bridgePaths } from "../contracts/generated/bridge-client";
import CliApproval from "../components/CliApproval.vue";
import ModalDialog from "../components/ModalDialog.vue";
import { useI18n } from "../i18n";

const { t } = useI18n();
const personalMode = import.meta.env.MODE === "personal";
const desktopOrigin =
  !personalMode && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) ? location.origin : "";
const toolkitUrl = personalMode
  ? "/api" + bridgePaths.downloadPersonalToolkit()
  : `${import.meta.env.BASE_URL}downloads/tilesim-toolkit.zip`;

const quickStart = [
  { title: "下载工具包", body: "CLI、Skill、依赖和安装脚本都在一个 ZIP 里。" },
  { title: "运行安装脚本", body: "Windows 双击 install.cmd，其他系统运行 node install.mjs。" },
  { title: "直接开口提问", body: "告诉 Agent 想跑什么、改什么、最多跑几次。" },
];

function sitePrompt(prompt: string) {
  const origin = location.origin;
  if (personalMode) {
    return [
      t("请用 tilesim-cli 连接 {origin}，发起 Agent 配对。", { origin }),
      cliPairingFlag && t("配对时加上 {flag}。", { flag: cliPairingFlag }),
      prompt,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (desktopOrigin) return t("请用 tilesim-cli 连接本机版 {origin}。", { origin }) + " " + prompt;
  return prompt;
}

const promptMode = ref("run");
const baseline = ref<number | "">(2);
const batchSize = ref<number | "">(4);
const kvCapacity = ref<number | "">("");
const scheduler = ref("");
const candidateText = ref("1, 2, 4, 8");
const budget = ref<number | "">(3);
const validateOnly = ref(false);
const keepReplay = ref(true);
const builderFeedback = ref("");
const copiedPrompt = ref("");
const isBatchSize = (value: number | "") =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 64;
const candidateValues = computed(() =>
  candidateText.value
    .split(/[,，\s]+/u)
    .filter(Boolean)
    .map((value) => (/^\d+$/.test(value) ? Number(value) : NaN)),
);
const promptProblem = computed(() => {
  if (promptMode.value !== "run" && !isBatchSize(baseline.value)) return "基线批大小要填 1 到 64 的整数。";
  if (promptMode.value !== "explore" && !isBatchSize(batchSize.value)) return "最大批大小要填 1 到 64 的整数。";
  if (
    promptMode.value === "run" &&
    kvCapacity.value !== "" &&
    (!Number.isInteger(kvCapacity.value) || kvCapacity.value < 256 || kvCapacity.value > 1000000)
  ) {
    return "KV 容量要填 256 到 1000000 的整数。";
  }
  if (promptMode.value === "compare" && baseline.value === batchSize.value) return "对照组和基线的批大小要不同。";
  if (promptMode.value === "explore") {
    const candidates = candidateValues.value;
    if (candidates.length < 2 || !candidates.every(isBatchSize) || new Set(candidates).size !== candidates.length) {
      return "候选值请填至少两个不同的整数，每个值在 1 到 64 之间。";
    }
    if (!candidates.some((value) => value === baseline.value)) return "候选值里要包含基线。";
    if (
      typeof budget.value !== "number" ||
      !Number.isInteger(budget.value) ||
      budget.value < 2 ||
      budget.value > candidates.length
    ) {
      return "最多跑几次要填 2 到候选值数量之间的整数。";
    }
  }
  return "";
});
const generatedPrompt = computed(() => {
  if (promptProblem.value) return "";
  const values = {
    baseline: baseline.value,
    batch: batchSize.value,
    candidates: candidateValues.value.join(", "),
    budget: budget.value,
  };
  let instruction =
    promptMode.value === "compare"
      ? t(
          "用 TileSim 的内置推理示例 跑 DES 对照实验。基线最大批大小为 {baseline}，对照组为 {batch}，其余设置相同。",
          values,
        )
      : promptMode.value === "explore"
        ? t("准备一项 TileSim 的内置推理示例 DES 探索。基线最大批大小为 {baseline}，候选值为 {candidates}。", values)
        : t("用 TileSim 的内置推理示例 跑 DES。最大批大小设为 {batch}。", values);
  if (promptMode.value === "run") {
    if (kvCapacity.value !== "") instruction += " " + t("KV 容量设为 {tokens} tokens。", { tokens: kvCapacity.value });
    if (scheduler.value) instruction += " " + t("调度策略设为 {scheduler}。", { scheduler: scheduler.value });
    instruction += " " + t("其余设置保持默认。");
  }
  instruction = sitePrompt(instruction);
  if (validateOnly.value) {
    return instruction + " " + t("先查站点支持的参数，把计划和校验结果列成表。只做校验，先别提交。");
  }
  const limit =
    promptMode.value === "run"
      ? t("只提交一次。")
      : promptMode.value === "compare"
        ? t("只提交两次，以基线计算延迟变化。")
        : t(
            "最多提交 {budget} 次，含基线。等每轮结束再选下一组。在完成全部 3 个请求的已测配置中找端到端延迟最低的一组。汇报每轮选值的理由、停止原因和没试过的值。",
            values,
          );
  const report = t("等运行结束，用表格列出参数、运行 ID、完成请求数和端到端延迟。");
  return [
    instruction,
    limit,
    report,
    keepReplay.value ? t("把有回放的运行分别保存到不同文件，注明路径和校验结果。") : "",
  ]
    .filter(Boolean)
    .join(" ");
});

interface GuideStep {
  id: string;
  title: string;
  summary: string;
  prompt?: string;
  input?: string;
  result?: string;
  details?: ReadonlyArray<readonly [heading: string, body: string]>;
}

const setupSteps: GuideStep[] = [
  {
    id: "promptBuilder",
    title: "按参数生成提问",
    summary: "选好任务和参数，复制一段可以直接发给 Agent 的话。",
  },
  {
    id: "install",
    title: "安装 Skill",
    summary: "下一个 ZIP，CLI 和 Skill 一起装。",
  },
  {
    id: "connect",
    title: "先看看连不连得上",
    summary: "先问一句「现在能跑什么」，这一步不会提交实验。",
    prompt: "帮我看看 TileSim 现在能跑哪些仿真。只查询，先别提交。",
    details: [
      [
        "怎样算连接成功？",
        "Agent 应该告诉你站点地址、接口和请求格式是否匹配、仿真服务是否就绪，以及当前可用的场景。网页能打开但服务未就绪时，先处理 Agent 报出的后端原因。",
      ],
    ],
  },
];

const pairingStep: GuideStep = {
  id: "pair",
  title: "CLI 配对与授权",
  summary: "手动连接终端，或撤销已授予 CLI 和 Agent 的访问权限。",
};
if (personalMode) setupSteps.push(pairingStep);

const tasks: GuideStep[] = [
  {
    id: "run",
    title: "按我的参数跑一次",
    summary: "告诉它跑哪个场景、改哪些数，跑完把结果发回来。",
    prompt:
      "用内置推理示例 跑一次 DES 仿真。最大批大小设为 4，调度用 FIFO，KV 缓存容量设为 8192 tokens。告诉我完成了多少请求、端到端延迟是多少，并保存回放。",
    input: "告诉 Agent 要跑哪个场景、改哪些参数，以及需要哪些结果或文件。",
    result: "查看实际提交的参数、运行 ID、完成请求数和延迟。需要查看过程时，可以让 Agent 保存经过校验的回放。",
    details: [
      [
        "哪些参数可以改？",
        "常见的有最大批大小、调度策略、KV 缓存容量、通信消息倍率和链路带宽或延迟。写上单位，例如 8192 tokens、200 Gbps 或 4 µs。可用字段和取值以当前站点为准。",
      ],
      [
        "只想试跑，或者想先检查参数？",
        "用内置场景试跑时，可以明确说「其余配置保持默认，只提交一次」。如果还在确认参数，就说「只校验请求，暂不运行」，让 Agent 返回通过状态或出错字段。",
      ],
    ],
  },
  {
    id: "compare",
    title: "跑两组，看看差多少",
    summary: "比如只改批大小，看看延迟快了多少。",
    prompt:
      "用内置推理示例 的默认负载和 DES 分别跑最大批大小 1 和 4，只跑这两次。以 1 为基线，用表格给出运行 ID、完成请求数和端到端延迟变化。",
    input: "指定基线、要改的参数和值。除指定参数外，两组保持相同的负载、拓扑和仿真精度。",
    result: "看两组的完成请求数和同单位的延迟，再看相对基线的差值和百分比。两次都完成同一份负载，延迟才有可比性。",
    details: [
      [
        "已有实验可以当基线吗？",
        "可以提供基线的运行 ID，要求 Agent 先核对站点、输入和仿真精度。如果一致，只跑对照组。如果不一致，让它列出差别，再决定是否重跑基线。",
      ],
    ],
  },
  {
    id: "explore",
    title: "让 Agent 自己试几组",
    summary: "你定目标、可改的参数和最多跑几次。它每跑完一轮，再决定下一轮试什么。",
    prompt:
      "用内置推理示例 跑 DES。从最大批大小 2 开始，在 1、2、4、8 中最多提交 3 次，包含基线。每轮看完结果再选下一组。只在完成全部 3 个请求的配置中找延迟最低的一组。",
    input: "给出目标、必须满足的条件、允许调整的参数和值，以及最多能提交几次实验。",
    result: "看每轮试了什么、为什么选下一组，以及已测配置中哪一组最好。达到次数上限就停止，并说明还有哪些值没试过。",
    details: [
      [
        "给出目标和硬约束",
        "把「想更快」写成一个可比较的指标，例如最小化端到端延迟。把不能牺牲的条件单独写出来，例如必须完成全部 3 个请求。还可以给出阈值，例如达到目标就提前停止。",
      ],
      [
        "限定能改什么、最多跑几次",
        "告诉 Agent 起点、可调变量、允许值和总次数。基线和已被站点接受的失败运行都计入预算。每轮先等结果，再选下一组，碰到阻碍继续执行的错误时停下来汇报。",
      ],
      [
        "看清探索的结论范围",
        "例如从 2 起步，试到 4 后发现延迟持平，最后用一次机会试 1。结论可以是「2 和 4 在已测项中并列」，并列出没试的 8。",
      ],
    ],
  },
  {
    id: "custom",
    title: "换一组请求或设备连法",
    summary: "想换请求数、Token 数、卡数或链路，先让 Agent 把配置列出来。",
    prompt:
      "基于内置推理示例 草拟一个自定义 DES 实验。使用 4 张模拟卡、TP=4，保留模板拓扑，增加到 4 个请求，每个请求预填充 512 tokens、生成 32 tokens。先检查参与设备、链路和 KV 容量，列出最终参数，只校验，先别运行。",
    details: [
      [
        "先说清工作负载和设备",
        "说明请求数量、到达方式、输入和输出 Token、卡数及并行度。卡数是仿真拓扑里的设备数。TP 是单个请求参与张量并行的设备数，必须与实际参与设备列表一致。",
      ],
      [
        "只改默认参数，还是提供完整输入？",
        "批大小等少数开关可以覆盖场景默认值。请求列表、Token 数和设备连接通常要用自定义负载和拓扑。让 Agent 用场景模板起草，再按当前站点的请求格式校验。",
      ],
      [
        "可以用已有 Trace 或算子替换吗？",
        "有 Trace 包时，先列出站点可用的包，确认包 ID 和是否允许提交。做算子替换时，先查站点支持的模式和目标算子，再对实际请求做专项校验。",
      ],
    ],
  },
];

const followUpSteps: GuideStep[] = [
  {
    id: "evidence",
    title: "找回之前的结果和回放",
    summary: "有运行 ID 就能查状态、看延迟，还能把回放存下来。",
    prompt:
      "查看运行 <运行 ID>，只读，不提交新实验。告诉我终态、完成请求数、端到端延迟和网络记录数，注明单位及来源。若有回放，校验文件大小和 SHA-256 后保存为 replay.json。",
    details: [
      [
        "先定位到同一个站点和运行",
        "把示例中的 <运行 ID> 换成实验返回的编号。忘了编号时，可以让 Agent 按实验名称、场景或创建时间查找，再确认是哪条。",
      ],
      [
        "想把结果留成文件？",
        "可以要求 Agent 同时保存 Markdown 汇报、CSV 对比表和 JSON 原始数据。表格里保留单位、来源和运行 ID，回放单独保存，之后拿着这些文件就能复核。",
      ],
      [
        "运行完成了，为什么报告还可能不完整？",
        "运行状态说明仿真是否结束。指标和验证报告另有覆盖范围。有些数据可能缺失，或只支持合成负载的一致性验证。请 Agent 说明哪些值有证据、哪些没报告。",
      ],
      [
        "怎样拿到可核查的回放？",
        "让 Agent 提供实际保存路径，并说明文件大小和 SHA-256 是否匹配站点清单。Agent 在容器里运行时，还可以要求它把文件放到你能访问的项目目录。",
      ],
    ],
  },
  {
    id: "troubleshooting",
    title: "报错了，从哪查起？",
    summary: "连不上、参数填错、等太久，先分清卡在哪一步。",
    prompt:
      "帮我排查这次 TileSim 操作失败。先检查 CLI 和站点，再说明错误码、涉及的字段或运行 ID，并给出下一步。只做只读检查，不重新提交。",
    details: [
      [
        "Agent 没有识别 Skill，或找不到 CLI",
        "在新对话里明确让 Agent 读取 SKILL.md。确认文件位于它能读到的目录，并在同一个环境检查 tilesim 命令或项目内 CLI 脚本。",
      ],
      ["参数校验失败", "请 Agent 给出错误字段、你填的值和站点允许的范围。可以先只校验修正后的配置，确认后再运行。"],
      [
        "等候超时，或提示站点正忙",
        "拿到运行 ID 后可按 ID 继续等。站点忙时等有空位再试。提交结果不确定时，让 Agent 保留原请求和防重复用的标识，避免再创建一条相同实验。",
      ],
      [
        "找不到运行或运行失败",
        "先核对地址和运行 ID。如果站点已记录失败，查看错误原因和对应参数。查不到指标时，记录缺失原因，而不是把它填成 0。",
      ],
    ],
  },
];

const comparisonExample = [
  { batchSize: 1, runId: "run-20261212-130058-b6a9b630", latencyUs: "21,083.8" },
  { batchSize: 4, runId: "run-20261212-130058-d955b49c", latencyUs: "21,029.1" },
];

const sections: Array<{ title: string; steps: GuideStep[] }> = [
  { title: "开始使用", steps: setupSteps },
  { title: "想怎么跑？", steps: tasks },
  { title: "跑完怎么看，卡住怎么办", steps: followUpSteps },
];
const activeStep = ref<GuideStep | null>(null);
const copyFeedback = ref("");
const example = computed(() => (activeStep.value?.prompt ? sitePrompt(t(activeStep.value.prompt)) : ""));
const route = personalMode ? useRoute() : undefined;
const router = personalMode ? useRouter() : undefined;

function openAgentRequest() {
  if (route && /^#agent=[a-f0-9]{64}$/.test(route.hash)) showStep(pairingStep);
}
onMounted(openAgentRequest);
watch(() => route?.hash, openAgentRequest);

function closeStep() {
  if (activeStep.value?.id === "pair" && route?.hash.startsWith("#agent=")) {
    void router?.replace({ hash: "" });
  }
  activeStep.value = null;
}

function showStep(step: GuideStep) {
  activeStep.value = step;
  copyFeedback.value = "";
}

async function copyPrompt() {
  const step = activeStep.value;
  if (!step?.prompt) return;
  let message = "已复制示例。";
  try {
    await navigator.clipboard.writeText(example.value);
  } catch {
    message = "无法自动复制，请选中示例文字后手动复制。";
  }
  if (activeStep.value === step) copyFeedback.value = message;
}

async function copyGeneratedPrompt() {
  const prompt = generatedPrompt.value;
  if (!prompt) return;
  try {
    await navigator.clipboard.writeText(prompt);
    if (prompt === generatedPrompt.value) {
      copiedPrompt.value = prompt;
      builderFeedback.value = "已复制。";
    }
  } catch {
    const field = document.getElementById("skill-generated-prompt");
    if (prompt === generatedPrompt.value && field instanceof HTMLTextAreaElement) {
      field.focus();
      field.select();
      copiedPrompt.value = prompt;
      builderFeedback.value = "无法自动复制，请手动复制选中的文字。";
    }
  }
}
</script>

<template>
  <article class="skill-guide" aria-labelledby="skill-guide-title">
    <section class="skill-guide__intro">
      <div>
        <h2 id="skill-guide-title">{{ t("一句话，让 Agent 帮你跑 TileSim") }}</h2>
        <p>{{ t("安装 TileSim Skill 后，常用的 Agent 就能读取运行摘要、对比实验，或在指定次数内探索参数。") }}</p>
        <p class="skill-guide__compatibility">
          {{
            personalMode
              ? t("打开 Agent 发来的配对链接，核对账号后授权。默认只读，提交实验时需勾选管理权限。")
              : t("在运行 TileSim 的电脑上安装，Agent 通过 CLI 直接访问本机工作区。")
          }}
          <span v-if="personalMode && httpTrial">{{ t("内网 HTTP 未加密，请勿提交敏感数据。") }}</span>
        </p>
      </div>
      <a class="button button--primary" :href="toolkitUrl" download="tilesim-toolkit.zip">
        <Download :size="17" aria-hidden="true" />{{ t("下载 CLI + Skill 工具包") }}
      </a>
    </section>

    <ol class="skill-guide__quickstart" :aria-label="t('三步开始')">
      <li v-for="step in quickStart" :key="step.title">
        <span>
          <strong>{{ t(step.title) }}</strong>
          <span>{{ t(step.body) }}</span>
        </span>
      </li>
    </ol>

    <section v-for="section in sections" :key="section.title" class="skill-guide__section">
      <h3>{{ t(section.title) }}</h3>
      <ul class="skill-guide__topics">
        <li v-for="step in section.steps" :key="step.id">
          <button class="skill-guide__topic" type="button" aria-haspopup="dialog" @click="showStep(step)">
            <span>
              <strong>{{ t(step.title) }}</strong>
              <span>{{ t(step.summary) }}</span>
            </span>
            <ChevronRight :size="19" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </section>

    <ModalDialog :open="Boolean(activeStep)" :title="activeStep ? t(activeStep.title) : ''" @close="closeStep">
      <div v-if="activeStep" class="skill-guide__detail">
        <CliApproval v-if="personalMode && activeStep.id === 'pair'" />
        <p v-else>{{ t(activeStep.summary) }}</p>

        <template v-if="activeStep.id === 'promptBuilder'">
          <section class="skill-guide__builder" aria-labelledby="skill-prompt-title">
            <h3 id="skill-prompt-title">{{ t("调整仿真设置") }}</h3>
            <p>{{ t("用内置推理示例试跑一次 DES 仿真。把下面的话复制给 Agent，由它检查站点并执行。") }}</p>
            <div class="skill-guide__fields">
              <label>
                {{ t("想做什么？") }}
                <select v-model="promptMode">
                  <option value="run">{{ t("跑一次") }}</option>
                  <option value="compare">{{ t("对比两组") }}</option>
                  <option value="explore">{{ t("探索几组") }}</option>
                </select>
              </label>
              <label v-if="promptMode !== 'run'">
                {{ t("基线批大小") }}
                <input v-model.number="baseline" type="number" min="1" max="64" step="1" />
              </label>
              <label v-if="promptMode !== 'explore'">
                {{ t("最大批大小") }}
                <input v-model.number="batchSize" type="number" min="1" max="64" step="1" />
              </label>
              <template v-if="promptMode === 'run'">
                <label>
                  {{ t("KV 容量（tokens，可留空）") }}
                  <input v-model.number="kvCapacity" type="number" min="256" max="1000000" step="1" />
                </label>
                <label>
                  {{ t("调度策略") }}
                  <select v-model="scheduler">
                    <option value="">{{ t("场景默认") }}</option>
                    <option value="fifo">FIFO</option>
                    <option value="decode_priority">{{ t("解码优先") }}</option>
                    <option value="fabric_backpressure_aware">{{ t("互连背压感知") }}</option>
                    <option value="starvation_aware">{{ t("防饥饿") }}</option>
                  </select>
                </label>
              </template>
              <template v-else-if="promptMode === 'explore'">
                <label>
                  {{ t("候选值（用逗号隔开）") }}
                  <input v-model="candidateText" type="text" />
                </label>
                <label>
                  {{ t("最多跑几次") }}
                  <input v-model.number="budget" type="number" min="2" :max="candidateValues.length" step="1" />
                </label>
              </template>
            </div>
            <div class="skill-guide__choices">
              <label><input v-model="validateOnly" type="checkbox" />{{ t("只校验，先别运行") }}</label>
              <label v-if="!validateOnly"><input v-model="keepReplay" type="checkbox" />{{ t("保存回放") }}</label>
            </div>
            <p v-if="promptProblem" class="skill-guide__form-status" role="status">{{ t(promptProblem) }}</p>
            <label v-else class="skill-guide__preview">
              {{ t("把这句话发给 Agent") }}
              <textarea id="skill-generated-prompt" :value="generatedPrompt" readonly rows="5" />
            </label>
            <div class="skill-guide__copy-row">
              <button
                class="button button--secondary"
                type="button"
                :disabled="!generatedPrompt"
                @click="copyGeneratedPrompt"
              >
                {{ t("复制生成的提问") }}
              </button>
              <span v-if="builderFeedback && copiedPrompt === generatedPrompt" role="status">
                {{ t(builderFeedback) }}
              </span>
            </div>
          </section>
        </template>

        <template v-else-if="activeStep.id === 'install'">
          <ol class="skill-guide__steps">
            <li>
              <strong>{{ t("下载并解压工具包") }}</strong>
              <p>
                {{
                  t(
                    "ZIP 里有 Skill、全套 CLI、汇报模板和安装脚本。电脑上有 Node.js 20.3 或更新版本就行，CLI 的依赖已经一起打包。",
                  )
                }}
              </p>
            </li>
            <li>
              <strong>{{ t("装到你常用的 Agent") }}</strong>
              <p>
                {{
                  t(
                    "Windows 双击 install.cmd，其他系统在解压目录运行下方命令。安装器会更新当前用户的同名 Skill。可在「开始使用.txt」中查看单独安装选项。",
                  )
                }}
              </p>
              <code class="skill-guide__command">node install.mjs</code>
            </li>
            <li>
              <strong>{{ t("开个新对话试一下") }}</strong>
              <p>{{ sitePrompt(t("帮我看看 TileSim 现在能跑哪些仿真。只查询，先别提交。")) }}</p>
              <template v-if="desktopOrigin">
                <p>{{ t("也可以在解压目录直接检查本机连接。") }}</p>
                <code class="skill-guide__command"
                  >node tilesim-cli/tools/tilesim-cli/tilesim.mjs --base-url {{ desktopOrigin }} site doctor</code
                >
              </template>
            </li>
          </ol>
          <details>
            <summary>{{ t("指定 Skill 安装目录") }}</summary>
            <p>{{ t("知道它的 Skill 目录时，用下面这条命令安装，把引号里的内容换成实际路径。") }}</p>
            <code class="skill-guide__command">node install.mjs --skills-dir "&lt;Skill directory&gt;"</code>
            <p>
              {{
                t(
                  "把整个 tilesim-cli 文件夹放进它的 Skill 目录。也可以保留解压后的文件夹，让 Agent 先读里面的 SKILL.md，再用同目录的 CLI。",
                )
              }}
            </p>
          </details>
        </template>

        <template v-else-if="activeStep.id === 'connect'">
          <h3>{{ t("首次连接") }}</h3>
          <p>
            {{
              personalMode
                ? t("把下方示例发给 Agent，在两分钟内打开本次任务的配对链接。确认账号，点击只读授权即可查询。")
                : t("装好后开一个新对话，把下方示例发给本机 Agent。")
            }}
          </p>
          <details>
            <summary>{{ t("连不上怎么办？") }}</summary>
            <p v-if="personalMode">
              {{ t("请确认 Agent 能访问当前站点，并使用本站下载的工具包。若配对链接过期，请让 Agent 重新发起配对。") }}
            </p>
            <p v-else>{{ t("在运行 TileSim 的电脑上检查终端中的站点地址，并使用本站下载的工具包。") }}</p>
          </details>
        </template>

        <template v-if="activeStep.input">
          <h3>{{ t("先交代这几件事") }}</h3>
          <p>{{ t(activeStep.input) }}</p>
        </template>

        <template v-if="activeStep.prompt">
          <div class="skill-guide__prompt-heading">
            <h3>{{ t("这句话可以直接发") }}</h3>
            <button class="button button--secondary" type="button" @click="copyPrompt">{{ t("复制这句话") }}</button>
          </div>
          <blockquote>{{ example }}</blockquote>
          <p v-if="copyFeedback" role="status">{{ t(copyFeedback) }}</p>
        </template>

        <details v-if="activeStep.result">
          <summary>{{ t("跑完先看什么？") }}</summary>
          <p>{{ t(activeStep.result) }}</p>
        </details>

        <details v-for="[heading, body] in activeStep.details" :key="heading">
          <summary>{{ t(heading) }}</summary>
          <p>{{ t(body) }}</p>
        </details>

        <details v-if="activeStep.id === 'compare'">
          <summary>{{ t("一份对比结果长什么样？") }}</summary>
          <p>
            {{
              t(
                "下面是标准推理合成负载的一次实测。两组均完成 3 个请求，批大小 4 相对基线的延迟减少 54.7 µs（约 0.26%）。",
              )
            }}
          </p>
          <div class="skill-guide__table-wrap">
            <table class="skill-guide__table" :aria-label="t('最大批大小对比实测')">
              <thead>
                <tr>
                  <th scope="col">{{ t("最大批大小") }}</th>
                  <th scope="col">{{ t("端到端延迟（µs）") }}</th>
                  <th scope="col">{{ t("运行 ID") }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in comparisonExample" :key="row.runId">
                  <th scope="row">
                    {{ row.batchSize }}<template v-if="row.batchSize === 1"> {{ t("（基线）") }}</template>
                  </th>
                  <td>{{ row.latencyUs }}</td>
                  <td>
                    <code>{{ row.runId }}</code>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </ModalDialog>
  </article>
</template>

<style scoped>
.skill-guide {
  max-width: 1120px;
  margin-inline: auto;
  color: var(--ink);
}

.skill-guide__intro {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 24px 28px;
  border-radius: var(--radius-control);
  background: var(--surface-subtle);
}

.skill-guide__intro h2 {
  margin: 0 0 8px;
  font-size: 26px;
  line-height: 1.25;
}

.skill-guide__intro .button {
  flex: none;
}

.skill-guide__quickstart {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin: 18px 28px 0;
  padding: 0;
  list-style: none;
}

.skill-guide__quickstart li {
  min-width: 0;
  padding-inline-start: 12px;
  border-inline-start: 2px solid var(--line-strong);
}

.skill-guide__quickstart strong,
.skill-guide__quickstart span span {
  display: block;
}

.skill-guide__quickstart strong {
  margin-bottom: 3px;
  font-size: 14px;
}

.skill-guide__quickstart span span {
  color: var(--muted);
  font-size: var(--text-sm);
  line-height: 1.45;
}

.skill-guide p {
  margin: 0;
  color: var(--ink-soft);
  line-height: 1.6;
}

.skill-guide .skill-guide__compatibility {
  margin-top: 7px;
  color: var(--muted);
  font-size: var(--text-sm);
}

.skill-guide__section {
  margin: 26px 28px 0;
}

.skill-guide__section:last-child {
  margin-bottom: 28px;
}

.skill-guide__section h3 {
  margin: 0 0 8px;
  font-size: 18px;
}

.skill-guide__builder {
  padding: 2px 0;
}

.skill-guide__builder > p {
  margin-bottom: 10px;
}

.skill-guide__builder h3 {
  margin: 0 0 6px;
  font-size: 15px;
}

.skill-guide__fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 10px 14px;
  margin-block: 12px 10px;
}

.skill-guide__fields label,
.skill-guide__preview {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.skill-guide__fields input,
.skill-guide__fields select,
.skill-guide__preview textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--panel);
  color: var(--ink);
  font: inherit;
}

.skill-guide__choices {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.skill-guide__form-status {
  margin-top: 10px !important;
  color: var(--danger-ink) !important;
}

.skill-guide__choices label {
  display: flex;
  align-items: center;
  gap: 6px;
}

.skill-guide__preview {
  margin-top: 10px;
}

.skill-guide__preview textarea {
  min-height: 112px;
  resize: vertical;
}

.skill-guide__copy-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}

.skill-guide__topics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 18px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.skill-guide__topic {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  width: 100%;
  min-height: 74px;
  padding: 10px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink);
  text-align: start;
  cursor: pointer;
}

.skill-guide__topic:hover {
  background: var(--surface-subtle);
}

.skill-guide__topic strong,
.skill-guide__topic span span {
  display: block;
}

.skill-guide__topic strong {
  margin-bottom: 4px;
  font-size: 15px;
}

.skill-guide__topic span span {
  color: var(--muted);
  line-height: 1.5;
}

.skill-guide__topic svg {
  flex: none;
  color: var(--accent);
}

:global(.modal-card:has(.skill-guide__detail)) {
  width: min(600px, 100%);
}

.skill-guide__detail {
  display: grid;
  gap: 12px;
  max-height: min(68vh, 600px);
  overflow-y: auto;
  padding: 18px;
  color: var(--ink);
}

.skill-guide__detail h3,
.skill-guide__detail p {
  margin: 0;
}

.skill-guide__detail h3 {
  font-size: 15px;
}

.skill-guide__detail p,
.skill-guide__detail blockquote {
  color: var(--ink-soft);
  line-height: 1.6;
}

.skill-guide__detail blockquote {
  margin: 0;
  padding: 10px 12px;
  border-inline-start: 2px solid var(--accent);
  background: var(--surface-subtle);
}

.skill-guide__prompt-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
}

.skill-guide__detail details {
  padding-block: 7px;
  border-top: 1px solid var(--line);
}

.skill-guide__detail summary {
  color: var(--accent-ink);
  font-weight: 600;
  cursor: pointer;
}

.skill-guide__detail details p {
  margin-top: 8px;
}

.skill-guide__table-wrap {
  overflow-x: auto;
  margin-top: 10px;
}

.skill-guide__table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}

.skill-guide__table th,
.skill-guide__table td {
  padding: 7px 8px;
  border-bottom: 1px solid var(--line);
  text-align: start;
}

.skill-guide__table thead {
  background: var(--surface-muted);
}

.skill-guide__table code {
  overflow-wrap: anywhere;
}

.skill-guide__steps {
  display: grid;
  gap: 12px;
  margin: 0;
  padding-inline-start: 22px;
}

.skill-guide__command {
  display: inline-block;
  margin-top: 6px;
  padding: 4px 6px;
  background: var(--surface-muted);
  overflow-wrap: anywhere;
}

@media (max-width: 700px) {
  .skill-guide__intro {
    align-items: flex-start;
    flex-direction: column;
  }

  .skill-guide__section {
    margin-inline: 12px;
  }

  .skill-guide__quickstart {
    grid-template-columns: 1fr;
    margin-inline: 12px;
  }

  .skill-guide__topics {
    grid-template-columns: 1fr;
  }
}
</style>
