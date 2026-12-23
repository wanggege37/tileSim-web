export const skillGuideEnglishCatalog: Readonly<Record<string, string>> = {
  "仿真会自动保存到账号 {name} 的运行记录。每份包限安装一次，30 分钟内有效，请勿转发给他人。":
    "Runs are saved to {name}. Install within 30 minutes. Each package works once. Keep it private.",
  管理已绑定的设备和待安装的包: "Manage devices and pending installs",
  "操作失败，请刷新后重试。": "Refresh the page and try again.",
  "暂无设备或待安装的包。": "No devices or pending installs.",
  待安装: "Pending installation",
  撤销: "Revoke",
  "Skill 同步": "Synced from Skill",
  "本机导入（未验证来源）": "Local import (unverified source)",
  "下载 Skill 包": "Download skill package",
  "把下载的 ZIP 直接发给你常用的 Agent，说「帮我安装或更新 TileSim Skill」。":
    "Send the ZIP to your agent and say “Install or update the TileSim skill.”",
  "已生成 tilesim-skill.zip，直接把它发给 Agent 即可。": "Send tilesim-skill.zip directly to your agent.",
  "下载失败，请刷新页面后重试。": "Download failed. Refresh the page and try again.",
  "安装完成后，新建对话说「检查 TileSim 可用性」。":
    "After installation, start a new chat and say “Check TileSim availability.”",
  "Agent 无法接收 ZIP 怎么办？": "What if my agent cannot receive ZIP files?",
  "在本机完整解压，把文件夹路径发给 Agent，请它按照 README.md 安装。Agent 需要能读取本机文件并执行命令。":
    "Extract the ZIP locally, send the folder path to your agent and ask it to follow README.md. Your agent needs local file and command access.",
  "把下载的 ZIP 发给 Agent 即可。": "Send the downloaded ZIP to your agent.",
  "怎样更新或卸载旧版？": "How do I update or remove an earlier version?",
  "把新包交给 Agent，安装器会先验证新版，自动移走旧版和重复副本，保留备份。安装失败时会尝试恢复原版。":
    "Give the agent the new package. The installer checks it first, moves earlier and duplicate copies to a backup, and attempts to restore them if installation fails.",
  "只想卸载时，告诉 Agent「卸载当前工具里的 TileSim Skill，保留备份」。共用目录的工具会一起生效，站点上的实验不受影响。":
    "For removal only, ask your agent to uninstall the TileSim skill from this tool and keep a backup. This affects tools sharing the directory and leaves your experiments intact.",
  "请用 TileSim Skill 连接个人站点 {origin}。": "Use the TileSim skill to connect to my personal site at {origin}.",
  "这是我选择的 HTTP 试用站，仅处理非敏感数据。": "I selected this HTTP trial site. Use only non-sensitive data.",
  "基础检查只验证连接和仿真状态。": "The basic check only verifies connectivity and simulation readiness.",
  "检查 TileSim 可用性，只报告连接、版本和仿真就绪状态。":
    "Check TileSim connectivity, version compatibility and simulation readiness only.",
  "确认站点可达、版本匹配和仿真就绪。旧站点可能只能确认连通性。":
    "Confirm connectivity, compatible versions and simulation readiness. Older sites may only confirm connectivity.",
  "装好后直接说「跑一次 DES 仿真」。结果和回放保存在本机，可跨对话查看。":
    "After installation, ask for a DES simulation. Results and replays are saved locally across chats.",
  "正在打包…": "Preparing…",
  按参数生成提问: "Build a prompt from settings",
  调整仿真设置: "Adjust simulation settings",
  "选好任务和参数，复制一段可以直接发给 Agent 的话。":
    "Choose a task and settings, then copy a prompt you can send to your agent.",
  "用 TileSim 的内置推理示例 跑 DES。最大批大小设为 {batch}。":
    "Run DES on TileSim's built-in inference example with maximum batch size {batch}.",
  "KV 容量设为 {tokens} tokens。": "Set KV capacity to {tokens} tokens.",
  "调度策略设为 {scheduler}。": "Set the scheduling policy to {scheduler}.",
  "其余设置保持默认。": "Keep all other settings at their defaults.",
  "KV 容量要填 256 到 1000000 的整数。": "Enter a whole number from 256 to 1,000,000 for KV capacity.",
  "KV 容量（tokens，可留空）": "KV capacity (tokens, optional)",
  调度策略: "Scheduling policy",
  场景默认: "Scenario default",
  解码优先: "Decode priority",
  互连背压感知: "Fabric backpressure aware",
  防饥饿: "Starvation aware",
  "无法自动复制，请手动复制选中的文字。": "Automatic copy is unavailable. Copy the selected text manually.",
  "知道它的 Skill 目录时，用下面这条命令安装，把引号里的内容换成实际路径。":
    "To install into another agent's skills directory, replace the quoted placeholder below with the actual path.",
  "想把结果留成文件？": "Want to save a report?",
  "可以要求 Agent 同时保存 Markdown 汇报、CSV 对比表和 JSON 原始数据。表格里保留单位、来源和运行 ID，回放单独保存，之后拿着这些文件就能复核。":
    "Ask the agent to save a Markdown report, a CSV comparison table, and the original JSON. Keep units, sources, and run IDs with the table. Save replays separately so you can verify the results later.",
  "基线批大小要填 1 到 64 的整数。": "Enter a whole number from 1 to 64 for the baseline.",
  "最大批大小要填 1 到 64 的整数。": "Enter a whole number from 1 to 64 for the maximum batch size.",
  "对照组和基线的批大小要不同。": "Use different batch sizes for the baseline and variant.",
  "候选值请填至少两个不同的整数，每个值在 1 到 64 之间。": "Enter at least two different whole numbers from 1 to 64.",
  "候选值里要包含基线。": "Include the baseline in the candidate values.",
  "最多跑几次要填 2 到候选值数量之间的整数。": "Enter a run limit from 2 to the number of candidates.",
  "用 TileSim 的内置推理示例 跑 DES 对照实验。基线最大批大小为 {baseline}，对照组为 {batch}，其余设置相同。":
    "Compare two DES runs of TileSim's built-in inference example with maximum batch sizes {baseline} (baseline) and {batch} (variant). Keep all other settings the same.",
  "准备一项 TileSim 的内置推理示例 DES 探索。基线最大批大小为 {baseline}，候选值为 {candidates}。":
    "Prepare a DES exploration on TileSim's built-in inference example. Use a baseline maximum batch size of {baseline} and limit candidates to {candidates}.",
  "用 TileSim 的内置推理示例 跑 DES。最大批大小设为 {batch}，其余设置保持默认。":
    "Run DES on TileSim's built-in inference example with maximum batch size {batch}. Keep the other settings at their defaults.",
  "先查站点支持的参数，把计划和校验结果列成表。只做校验，先别提交。":
    "Check the site's supported parameters, then show the plan and validation results in a table. Validate only, without submitting runs.",
  "只提交一次。": "Submit only one run.",
  "只提交两次，以基线计算延迟变化。": "Submit exactly two runs and report the latency change from the baseline.",
  "最多提交 {budget} 次，含基线。等每轮结束再选下一组。在完成全部 3 个请求的已测配置中找端到端延迟最低的一组。汇报每轮选值的理由、停止原因和没试过的值。":
    "Submit at most {budget} runs including the baseline. Wait for each result before choosing the next value. Find the lowest end-to-end latency among tested configurations that complete all three requests. Report each choice, the stopping reason, and untested values.",
  "等运行结束，用表格列出参数、运行 ID、完成请求数和端到端延迟。":
    "Wait for terminal results and show the settings, run IDs, completed requests, and end-to-end latency in a table.",
  "把有回放的运行分别保存到不同文件，注明路径和校验结果。":
    "Save any available replays to separate files and report their paths and verification results.",
  "填几个数，生成一句提问": "Build a prompt from your settings",
  "用内置推理示例试跑一次 DES 仿真。把下面的话复制给 Agent，由它检查站点并执行。":
    "Start with the built-in inference example in DES mode. Copy the prompt to your agent so it can check the site and run the task.",
  "想做什么？": "What do you want to do?",
  跑一次: "Run once",
  对比两组: "Compare two runs",
  探索几组: "Explore candidates",
  基线批大小: "Baseline batch size",
  "候选值（用逗号隔开）": "Candidate values (comma-separated)",
  最多跑几次: "Run limit",
  "只校验，先别运行": "Validate only",
  保存回放: "Save replays",
  "把这句话发给 Agent": "Send this prompt to your agent",
  复制生成的提问: "Copy generated prompt",
  "已复制。": "Copied.",
  下载工具包: "Download the toolkit",
  "CLI、Skill、依赖和安装脚本都在一个 ZIP 里。": "The CLI, skill, dependencies, and installer are in one ZIP.",
  运行安装脚本: "Run the installer",
  "Windows 双击 install.cmd，其他系统运行 node install.mjs。":
    "Double-click install.cmd on Windows, or run node install.mjs elsewhere.",
  直接开口提问: "Ask in plain language",
  "告诉 Agent 想跑什么、改什么、最多跑几次。":
    "Tell the agent what to run, what to change, and the maximum number of runs.",
  三步开始: "Three steps to start",

  "下载 Skill，查看安装和使用指南": "Download the skill and read the setup guide",
  "一句话，让 Agent 帮你跑 TileSim": "Ask your agent to run TileSim",
  "安装 TileSim Skill 后，常用的 Agent 就能读取运行摘要、对比实验，或在指定次数内探索参数。":
    "Install the TileSim Skill to let your agent read run summaries, compare experiments, or explore settings within a run budget.",
  "在运行 TileSim 的电脑上安装，Agent 通过 CLI 直接访问本机工作区。":
    "Install on the computer running TileSim. The agent uses the CLI to access this local workspace.",
  "下载 CLI + Skill 工具包": "Download CLI + Skill toolkit",
  开始使用: "Get started",
  "想怎么跑？": "What do you want to run?",
  "安装 Skill": "Install the skill",
  "下一个 ZIP，CLI 和 Skill 一起装。": "Install the CLI and skill together from one ZIP.",
  先看看连不连得上: "Check that it connects",
  "先问一句「现在能跑什么」，这一步不会提交实验。":
    "Start by asking what can run. This check doesn't submit an experiment.",
  "帮我看看 TileSim 现在能跑哪些仿真。只查询，先别提交。":
    "Check which simulations TileSim can run right now. Only check availability for now.",
  按我的参数跑一次: "Run once with my settings",
  "告诉它跑哪个场景、改哪些数，跑完把结果发回来。":
    "Give it a scenario and the values to change, then ask for the results.",
  "用内置推理示例 跑一次 DES 仿真。最大批大小设为 4，调度用 FIFO，KV 缓存容量设为 8192 tokens。告诉我完成了多少请求、端到端延迟是多少，并保存回放。":
    "Run the built-in inference example once with DES. Set the maximum batch size to 4, use FIFO, and set KV cache capacity to 8,192 tokens. Report completed requests and end-to-end latency, and save the replay.",
  "告诉 Agent 要跑哪个场景、改哪些参数，以及需要哪些结果或文件。":
    "Tell the agent which scenario to run, which parameters to change, and which results or files you need.",
  "查看实际提交的参数、运行 ID、完成请求数和延迟。需要查看过程时，可以让 Agent 保存经过校验的回放。":
    "Check the submitted settings, run ID, completed requests, and latency. Ask the agent to save a verified replay if you want to inspect what happened.",
  "跑两组，看看差多少": "Run two setups and compare",
  "比如只改批大小，看看延迟快了多少。": "Change just the batch size, for example, and see how latency moves.",
  "用内置推理示例 的默认负载和 DES 分别跑最大批大小 1 和 4，只跑这两次。以 1 为基线，用表格给出运行 ID、完成请求数和端到端延迟变化。":
    "Run the default inference example workload with DES exactly twice, with maximum batch sizes 1 and 4. Use 1 as the baseline and give me a table with run IDs, completed requests, and the change in end-to-end latency.",
  "指定基线、要改的参数和值。除指定参数外，两组保持相同的负载、拓扑和仿真精度。":
    "Specify a baseline, the parameter to change, and its values. Keep the workload, topology, and simulation fidelity fixed.",
  "看两组的完成请求数和同单位的延迟，再看相对基线的差值和百分比。两次都完成同一份负载，延迟才有可比性。":
    "Check completed request counts and latency in the same units, then read the absolute and percentage differences from the baseline. Compare latency when both runs complete the same workload.",
  "让 Agent 自己试几组": "Let the agent explore",
  "你定目标、可改的参数和最多跑几次。它每跑完一轮，再决定下一轮试什么。":
    "Set the goal, allowed changes, and run limit. The agent uses each result to decide what to try next.",
  "用内置推理示例 跑 DES。从最大批大小 2 开始，在 1、2、4、8 中最多提交 3 次，包含基线。每轮看完结果再选下一组。只在完成全部 3 个请求的配置中找延迟最低的一组。":
    "Run the built-in inference example with DES. Start with maximum batch size 2 and submit at most three runs, including the baseline, using values from 1, 2, 4, and 8. Review each result before choosing the next value. Find the lowest latency among tested configurations that complete all three requests.",
  "给出目标、必须满足的条件、允许调整的参数和值，以及最多能提交几次实验。":
    "Give the agent an objective, required constraints, allowed parameters and values, and a maximum number of runs.",
  "看每轮试了什么、为什么选下一组，以及已测配置中哪一组最好。达到次数上限就停止，并说明还有哪些值没试过。":
    "Check what was tried, why each value was chosen, and which tested configuration performed best. The agent stops at the run limit and reports any untested values.",
  下载并解压工具包: "Download and extract the toolkit",
  "ZIP 里有 Skill、全套 CLI、汇报模板和安装脚本。电脑上有 Node.js 20.3 或更新版本就行，CLI 的依赖已经一起打包。":
    "The ZIP includes the skill, full CLI, reporting templates, and installers. It needs Node.js 20.3 or later. All CLI dependencies are included.",
  "装到你常用的 Agent": "Install it for your agent",
  "Windows 双击 install.cmd，其他系统在解压目录运行下方命令。安装器会更新当前用户的同名 Skill。可在「开始使用.txt」中查看单独安装选项。":
    "Double-click install.cmd on Windows, or run the following command from the extracted folder. This updates the current user’s TileSim Skill. See 开始使用.txt for per-agent options.",
  "指定 Skill 安装目录": "Choose a Skill folder",
  "把整个 tilesim-cli 文件夹放进它的 Skill 目录。也可以保留解压后的文件夹，让 Agent 先读里面的 SKILL.md，再用同目录的 CLI。":
    "Place the entire tilesim-cli folder in its skill directory. You can also keep the extracted folder and ask your agent to read SKILL.md and use the CLI beside it.",
  首次连接: "First connection",
  "连不上怎么办？": "What if it cannot connect?",
  "确认 Agent 能访问本站，并使用本站下载的工具包。如版本不匹配，请下载新版并让 Agent 更新。":
    "Check that your agent can reach this site and uses its toolkit. If versions differ, send the latest package to your agent to update it.",
  "装好后开一个新对话，把下方示例发给本机 Agent。":
    "Start a new chat after installation and send the example to your local agent.",
  "请用 tilesim-cli 连接本机版 {origin}。": "Use tilesim-cli to connect to the desktop site at {origin}.",
  "内网 HTTP 未加密，请勿提交敏感数据。": " HTTP is unencrypted. Keep sensitive data off this site.",
  先交代这几件事: "What to tell the agent first",
  这句话可以直接发: "A prompt you can send",
  复制这句话: "Copy this prompt",
  "已复制示例。": "Prompt copied.",
  "无法自动复制，请选中示例文字后手动复制。":
    "Automatic copy is unavailable. Select the prompt text and copy it manually.",
  "跑完先看什么？": "What should I look at first?",
  "怎样算连接成功？": "How do I know the connection works?",
  "Agent 应该告诉你站点地址、接口和请求格式是否匹配、仿真服务是否就绪，以及当前可用的场景。网页能打开但服务未就绪时，先处理 Agent 报出的后端原因。":
    "The agent should report the site URL, API and request-schema compatibility, simulator readiness, and available scenarios. If the page opens but execution is unavailable, use the backend diagnostic to find the cause.",
  "哪些参数可以改？": "Which parameters can I change?",
  "常见的有最大批大小、调度策略、KV 缓存容量、通信消息倍率和链路带宽或延迟。写上单位，例如 8192 tokens、200 Gbps 或 4 µs。可用字段和取值以当前站点为准。":
    "Common options include maximum batch size, scheduling policy, KV cache capacity, message-size multiplier, and link bandwidth or latency. Include units such as 8,192 tokens, 200 Gbps, or 4 µs. Check the current site for supported fields and values.",
  "只想试跑，或者想先检查参数？": "Want a smoke run or a validation check?",
  "用内置场景试跑时，可以明确说「其余配置保持默认，只提交一次」。如果还在确认参数，就说「只校验请求，暂不运行」，让 Agent 返回通过状态或出错字段。":
    "For a built-in scenario, say “Keep the other settings at their defaults and submit only once.” To check a configuration first, say “Validate the request without running it” and ask the agent to report any invalid fields.",
  "已有实验可以当基线吗？": "Can I reuse an earlier run as the baseline?",
  "可以提供基线的运行 ID，要求 Agent 先核对站点、输入和仿真精度。如果一致，只跑对照组。如果不一致，让它列出差别，再决定是否重跑基线。":
    "Provide the baseline run ID and ask the agent to check the site, inputs, and simulation fidelity. If they match, run only the variant. If they differ, review the differences before deciding whether to rerun the baseline.",
  "一份对比结果长什么样？": "What does a comparison look like?",
  "下面是标准推理合成负载的一次实测。两组均完成 3 个请求，批大小 4 相对基线的延迟减少 54.7 µs（约 0.26%）。":
    "This comparison uses a measured result from the standard synthetic inference workload. Both runs completed three requests. Batch size 4 reduced end-to-end latency by 54.7 µs, about 0.26%.",
  最大批大小对比实测: "Measured batch-size comparison",
  最大批大小: "Maximum batch size",
  "端到端延迟（µs）": "End-to-end latency (µs)",
  "运行 ID": "Run ID",
  "（基线）": "(baseline)",
  给出目标和硬约束: "Set a goal and required constraints",
  "把「想更快」写成一个可比较的指标，例如最小化端到端延迟。把不能牺牲的条件单独写出来，例如必须完成全部 3 个请求。还可以给出阈值，例如达到目标就提前停止。":
    "Turn “make it faster” into a metric such as minimum end-to-end latency. State required constraints separately, such as completing all three requests. You can also set a threshold for stopping early.",
  "限定能改什么、最多跑几次": "Set allowed changes and a run budget",
  "告诉 Agent 起点、可调变量、允许值和总次数。基线和已被站点接受的失败运行都计入预算。每轮先等结果，再选下一组，碰到阻碍继续执行的错误时停下来汇报。":
    "Give the agent a starting point, tunable variables, allowed values, and total run limit. The baseline and failed runs accepted by the site count toward the budget. Wait for each result before selecting the next configuration. Stop and report blocking errors.",
  看清探索的结论范围: "Read the scope of the conclusion",
  "例如从 2 起步，试到 4 后发现延迟持平，最后用一次机会试 1。结论可以是「2 和 4 在已测项中并列」，并列出没试的 8。":
    "For example, start at 2, try 4, and use the final run to test 1 after seeing unchanged latency. Report that 2 and 4 tied among tested values, with 8 left untested.",
  换一组请求或设备连法: "Change the requests or device links",
  "想换请求数、Token 数、卡数或链路，先让 Agent 把配置列出来。":
    "Want different request counts, token counts, devices, or links? Ask for a draft setup first.",
  "基于内置推理示例 草拟一个自定义 DES 实验。使用 4 张模拟卡、TP=4，保留模板拓扑，增加到 4 个请求，每个请求预填充 512 tokens、生成 32 tokens。先检查参与设备、链路和 KV 容量，列出最终参数，只校验，先别运行。":
    "Draft a custom DES experiment using the built-in inference example. Use TP=4 on four simulated devices, keep the template topology, and configure four requests with 512 prefill tokens and 32 generated tokens each. Check participants, links, and KV capacity, then list and validate the final parameters without submitting.",
  先说清工作负载和设备: "Describe the workload and devices",
  "说明请求数量、到达方式、输入和输出 Token、卡数及并行度。卡数是仿真拓扑里的设备数。TP 是单个请求参与张量并行的设备数，必须与实际参与设备列表一致。":
    "Specify request count, arrival pattern, input and output tokens, device count, and parallelism. Device count refers to the simulated topology. TP is the number of devices doing tensor parallel work for a request and must match its participant list.",
  "只改默认参数，还是提供完整输入？": "Should I override defaults or provide full inputs?",
  "批大小等少数开关可以覆盖场景默认值。请求列表、Token 数和设备连接通常要用自定义负载和拓扑。让 Agent 用场景模板起草，再按当前站点的请求格式校验。":
    "Settings such as batch size can override scenario defaults. Request lists, token counts, and device links usually require a custom workload and topology. Start from the scenario template and validate against the site's current request format.",
  "可以用已有 Trace 或算子替换吗？": "Can I use a Trace package or replace an operator?",
  "有 Trace 包时，先列出站点可用的包，确认包 ID 和是否允许提交。做算子替换时，先查站点支持的模式和目标算子，再对实际请求做专项校验。":
    "For a Trace package, list what the site offers and verify the package ID and submission availability. For operator replacement, check available modes and target operators, then validate the actual request.",
  "跑完怎么看，卡住怎么办": "Read results and get unstuck",
  找回之前的结果和回放: "Find an earlier result and replay",
  "让 Agent 查看本机最近的仿真结果，或按运行 ID 导出回放。":
    "Use the run ID to check status, see latency, and save the replay.",
  "查看运行 <运行 ID>，只读，不提交新实验。告诉我终态、完成请求数、端到端延迟和网络记录数，注明单位及来源。若有回放，校验文件大小和 SHA-256 后保存为 replay.json。":
    "Inspect run <run ID> without submitting a new experiment. Report its terminal status, completed requests, end-to-end latency, and fabric record count with units and sources. If replay is available, verify its size and SHA-256 and save it as replay.json.",
  先定位到同一个站点和运行: "Confirm the site and run",
  "把示例中的 <运行 ID> 换成实验返回的编号。忘了编号时，可以让 Agent 按实验名称、场景或创建时间查找，再确认是哪条。":
    "Replace <run ID> with the identifier returned by the experiment. If you forgot it, ask the agent to search by name, scenario, or creation time and confirm the match.",
  "运行完成了，为什么报告还可能不完整？": "Why might reports be partial for a completed run?",
  "运行状态说明仿真是否结束。指标和验证报告另有覆盖范围。有些数据可能缺失，或只支持合成负载的一致性验证。请 Agent 说明哪些值有证据、哪些没报告。":
    "Run status tells you whether the simulation finished. Metrics and validation reports have their own coverage. Some data may be missing or scoped to synthetic consistency. Ask which values are backed by evidence and which were not reported.",
  "怎样拿到可核查的回放？": "How do I get a verifiable replay?",
  "让 Agent 提供实际保存路径，并说明文件大小和 SHA-256 是否匹配站点清单。Agent 在容器里运行时，还可以要求它把文件放到你能访问的项目目录。":
    "Ask for the saved path and confirmation that size and SHA-256 match the site's manifest. If the agent runs in a container, ask it to save the file to a project directory you can access.",
  "报错了，从哪查起？": "What should I check when it fails?",
  "连不上、参数填错、等太久，先分清卡在哪一步。":
    "Start by checking whether the site is unreachable, an input is invalid, or a run is still pending.",
  "帮我排查这次 TileSim 操作失败。先检查 CLI 和站点，再说明错误码、涉及的字段或运行 ID，并给出下一步。只做只读检查，不重新提交。":
    "Help troubleshoot this TileSim failure. Check the CLI and site first, then report the error code, affected field or run ID, and next step. Only perform read-only checks and do not resubmit.",
  "Agent 没有识别 Skill，或找不到 CLI": "The agent does not recognize the skill or cannot find the CLI",
  "在新对话里明确让 Agent 读取 SKILL.md。确认文件位于它能读到的目录，并在同一个环境检查 tilesim 命令或项目内 CLI 脚本。":
    "Ask the agent to read SKILL.md in a fresh chat. Make sure it can read the file and check for the tilesim command or project CLI script in the same environment.",
  参数校验失败: "Parameter validation fails",
  "请 Agent 给出错误字段、你填的值和站点允许的范围。可以先只校验修正后的配置，确认后再运行。":
    "Ask for the invalid field, submitted value, and allowed range. Validate the corrected configuration before submitting it.",
  "等候超时，或提示站点正忙": "Waiting timed out or the site is busy",
  "拿到运行 ID 后可按 ID 继续等。站点忙时等有空位再试。提交结果不确定时，让 Agent 保留原请求和防重复用的标识，避免再创建一条相同实验。":
    "Resume waiting with the run ID. If the site is busy, wait for capacity. If submission was uncertain, keep the original request and idempotency key to avoid creating a duplicate experiment.",
  找不到运行或运行失败: "The run is missing or failed",
  "先核对地址和运行 ID。如果站点已记录失败，查看错误原因和对应参数。查不到指标时，记录缺失原因，而不是把它填成 0。":
    "Check the site URL and run ID first. For a recorded failure, inspect the error and associated parameters. Mark unavailable metrics with an explanation.",
  开个新对话试一下: "Try it in a new chat",
  "也可以在解压目录直接检查本机连接。": "You can also check the local connection from the extracted folder.",
  "在运行 TileSim 的电脑上检查终端中的站点地址，并使用本站下载的工具包。":
    "Check the site address on the computer running TileSim and use this site's toolkit.",
};
