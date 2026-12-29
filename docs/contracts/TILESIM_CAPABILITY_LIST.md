# TileSim CLI 与 Skill 能力发现

[能力清单](tilesim-capability-list.json)是生成输入。[JSON Schema](tilesim-capability-list.schema.json)使用 Draft 2020-12 校验清单结构。[Bridge OpenAPI](../../bridge/contracts/openapi.json)定义每个操作的 HTTP 方法、路径、参数、请求体和返回类型。此清单用于开发时生成，站点能力通过对应的运行时接口读取。

## 生成规则

1. 使用 `capabilities` 的键作为稳定 ID。命令名称可以派生自 ID，操作绑定按 `operationId` 从 OpenAPI 解析，包含路径级参数和操作级参数。相对路径以清单文件所在目录解析。
2. `bridge` 能力映射到单个操作。`composite` 能力需要适配器，`operation_ids` 提供它可以调用的接口，列表顺序不代表工作流。`contract_only_operation_ids` 只提供类型信息。例如 `experiment.validate` 读取 `createRun` 的请求 Schema，并通过 `experimentSchema` 查询字段，校验时不提交实验。`browser` 能力由浏览器操作实现。
3. `generation` 表示首批生成策略。`default` 可列入首批命令，`explicit` 只生成需要调用者明确发起的入口，`manual` 需要手写适配器或浏览器流程，`disabled` 仅登记发现结果。生成 CLI 与 Skill 时保留 `effect`，便于调用方识别读取、校验、计算、写入、删除和浏览器操作。
4. 在外部 Agent 中先用 `site.check` 检查公开状态。需要详细诊断时，连接工作区后通过 `site.doctor` 读取目标站点的 manifest 和 health，再按 `probe_operation_ids` 查询相关能力。请求规则跟随该站点发布的 Schema 与字段描述符。历史 `observations` 用于追溯验证，运行时启用应以当前响应为准。算子能力处于 `admission_pending` 时可稍后重查。Trace package 还需要有效目录和登记包。
5. 运行命令返回原始 `run_id`。后续状态、报告、工件和回放均绑定该运行。等候超时后可按 ID 继续。读取工件时在无损解析前验证原始字节，与清单核对 SHA-256 和工件身份。

## CLI 与 Agent Skill

专用工具包从安装目录的 `tilesim-site.json` 读取版本和站点，命令行 `--base-url` 仅覆盖本次目标。`site check` 只读取 `GET /api/public/availability`，核对产品、协议、响应头中的 API 版本和 Schema 修订，并报告后端是否就绪。旧站点无法提供状态时返回未知，不自动发起授权。

内网试用版直接仿真用 `run simulate`，默认内置推理 DES。带参数时加 `--input request.json`。需要回放时同次加 `--output replay.json`。只校验加 `--validate-only`，返回 `submitted: false`。用 `run template --scenario-id s1_des_example` 或 `pd_disaggregation_example` 取合成模板。运行结束后，服务端清理临时文件。CLI 按当前系统用户和站点将结果、报告及回放保存在 `~/.tilesim/history`。可用 `run list`、`run summary`、`run compare` 和 `replay read` 在本机离线查看。读取工件时检查长度、SHA-256、版本及运行绑定。响应不明时不要自动重试。

登录后在 /skill 下载一次性安装包。绑定的设备通过签名提交到 /skill/simulate，运行自动写入网页工作区。签名不授予查询或管理权限。使用 run import --run-id 导入指定的旧记录。CLI 配对接口已退役。原网页工作区的历史仍在网页内查看。本机桌面版继续使用指定的回环 HTTP 服务。

在 Web 仓库安装项目依赖后，运行 `node tools/tilesim-cli/tilesim.mjs --help` 查看命令。通过 `--base-url` 或 `TILESIM_BASE_URL` 选定 Bridge 站点。`pnpm cli:generate` 重新生成命令目录，`pnpm cli:check` 检查目录与能力清单及 OpenAPI 是否一致。

此前在本地桌面版隔离 Bridge 上验证了 `site doctor`、`experiment validate`、`run create`、`run wait` 和 `replay read`。请求校验命令验证结构并返回实时字段描述符，实际运行准入由 Bridge 执行。Agent 工作流见 [TileSim CLI Skill](../../skills/tilesim-cli/SKILL.md)。

## 分发 Windows x64 自带版

在构建机上运行一次 `pnpm toolkit:windows`，然后执行原有本机版或个人版构建。离线时可运行 `node scripts/prepare-toolkit-runtime.mjs <官方压缩包路径>`，或设置 `TILESIM_WINDOWS_NODE_ZIP` 指向同一文件。脚本核对 [Node.js 官方摘要](https://nodejs.org/dist/v24.19.0/SHASUMS256.txt)中归档及可执行文件的固定 SHA-256，仅打包 `node.exe` 和许可。缓存位于忽略的 `runtime/toolkit/`。升级时需一起更新版本、两份摘要和端到端测试的预期值。

没有缓存或显式输入时，构建只分发依赖本机 Node.js 20.3+ 的通用版。校验失败会中止构建。提供自带版时，Windows 浏览器自动取得该包。网页仅提供一个下载按钮，由接收附件的 Agent 根据包内说明确定自己的安装目录。两者共用安装目标清单和命令目录。个人版通过 `GET /api/downloads/tilesim-toolkit.zip?platform=win-x64` 下载，需要浏览器登录。网页在后台线程加入本站地址和版本类型，安装和日常调用使用同目录的运行组件，无需改系统 PATH。运行组件校验只覆盖构建输入。分发仍应使用可信渠道，明文 HTTP 无法保障整个下载的完整性。

在 Windows 测试机准备好 Edge、个人版构建和隔离 PostgreSQL，设置 `TILESIM_TEST_PERSONAL_DIST` 和 `TILESIM_TEST_DSN`，在 `bridge` 运行 `python -B -m unittest test_multiuser.PersonalAccountHttpTest.test_windows_skill_download`。该测试使用临时用户目录，检查下载包内容、安装、复装、删除解压目录后检查站点、审批只读查询和回收授权。

## 实测范围

能力清单中的站点记录来自 2026-12-12 的 [5175 部署](http://10.26.65.251:5175/)，绑定 Web、后端及 Schema 修订。 `verified` 表示已观察到对应行为，`advertised` 表示存在声明但尚缺专项验收，`unavailable` 表示当前站点报告缺少前置条件，`not_tested` 表示本次记录未覆盖。未登记的能力也需要单独验收。5174 的 health 可读，该入口的 Web 版本缺少部署标记，5175 的验收结果仅适用于 5175。

从已有标准 DES 运行中读取了终态 SSE、报告列表和回放工件，并对下载字节执行了 SHA-256 核验。取消、删除、浏览器走查和 Harness 审批未纳入这次实测。编排目录已发布，Trace package 根目录和证据 Provider 在当前站点尚未配置。

## 已登记工作负载的操作边界

浏览器助手通过 site.catalog 读取已启用的布局和报告模式。网页在「新建实验 → 已登记工作负载」完成预检、确认与提交。双 Rank 和单 Rank 物理交接使用 dense_pd_handoff，整次传输省略 chunk_bytes。浏览器与 CLI 的 run.summary、run.compare 从已校验 metrics 读取交接记录数、就绪次数和累计到达至就绪时间（ps）。精简模式只用于普通 dense_timing，省略回放和归因。

本批保留原有工具写入范围。助手和外部 Skill 不代交工作负载票据。匿名 run simulate 仍仅开放原来的两个场景。固定延迟示例和物理交接的参数没有换算关系。
