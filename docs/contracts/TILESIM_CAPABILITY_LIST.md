# TileSim CLI 与 Skill 能力发现

[能力清单](tilesim-capability-list.json)是生成输入。[JSON Schema](tilesim-capability-list.schema.json)使用 Draft 2020-12 校验清单结构。[Bridge OpenAPI](../../bridge/contracts/openapi.json)定义每个操作的 HTTP 方法、路径、参数、请求体和返回类型。此清单用于开发时生成，站点能力通过对应的运行时接口读取。

## 生成规则

1. 使用 `capabilities` 的键作为稳定 ID。命令名称可以派生自 ID，操作绑定按 `operationId` 从 OpenAPI 解析，包含路径级参数和操作级参数。相对路径以清单文件所在目录解析。
2. `bridge` 能力映射到单个操作。`composite` 能力需要适配器，`operation_ids` 提供它可以调用的接口，列表顺序不代表工作流。`contract_only_operation_ids` 只提供类型信息。例如 `experiment.validate` 读取 `createRun` 的请求 Schema，并通过 `experimentSchema` 查询字段，校验时不提交实验。`browser` 能力由浏览器操作实现。
3. `generation` 表示首批生成策略。`default` 可列入首批命令，`explicit` 只生成需要调用者明确发起的入口，`manual` 需要手写适配器或浏览器流程，`disabled` 仅登记发现结果。生成 CLI 与 Skill 时保留 `effect`，便于调用方识别读取、校验、计算、写入、删除和浏览器操作。
4. 先通过 `site.doctor` 读取目标站点的 manifest 和 health，再按 `probe_operation_ids` 查询相关能力。请求规则跟随该站点发布的 Schema 与字段描述符。历史 `observations` 用于追溯验证，运行时启用应以当前响应为准。算子能力处于 `admission_pending` 时可稍后重查。Trace package 还需要有效目录和登记包。
5. 运行命令返回原始 `run_id`。后续状态、报告、工件和回放均绑定该运行。等候超时后可按 ID 继续。读取工件时在无损解析前验证原始字节，与清单核对 SHA-256 和工件身份。

## CLI 与 Agent Skill

个人版通过 `auth login` 启动浏览器配对。Agent 使用 `--agent` 发起独立配对，内网 HTTP 试用需另加 `--http-trial` 和本站私有 IPv4 地址及端口。授权仅供当前进程，默认只读，管理本人运行需单独勾选。无后台权限，不开放服务端 Agent API。详见[个人版验收手册](../deployment/PERSONAL_BRIDGE_LAB.md)。本机桌面版仍可指定回环 HTTP。后文的旧部署观测仅供追溯。

在 Web 仓库安装项目依赖后，运行 `node tools/tilesim-cli/tilesim.mjs --help` 查看命令。通过 `--base-url` 或 `TILESIM_BASE_URL` 选定 Bridge 站点。`pnpm cli:generate` 重新生成命令目录，`pnpm cli:check` 检查目录与能力清单及 OpenAPI 是否一致。

此前在本地桌面版隔离 Bridge 上验证了 `site doctor`、`experiment validate`、`run create`、`run wait` 和 `replay read`。请求校验命令验证结构并返回实时字段描述符，实际运行准入由 Bridge 执行。Agent 工作流见 [TileSim CLI Skill](../../skills/tilesim-cli/SKILL.md)。

## 实测范围

能力清单中的站点记录来自 2026-12-12 的 [5175 部署](http://10.26.65.251:5175/)，绑定 Web、后端及 Schema 修订。 `verified` 表示已观察到对应行为，`advertised` 表示存在声明但尚缺专项验收，`unavailable` 表示当前站点报告缺少前置条件，`not_tested` 表示本次记录未覆盖。未登记的能力也需要单独验收。5174 的 health 可读，该入口的 Web 版本缺少部署标记，5175 的验收结果仅适用于 5175。

从已有标准 DES 运行中读取了终态 SSE、报告列表和回放工件，并对下载字节执行了 SHA-256 核验。取消、删除、浏览器走查和 Harness 审批未纳入这次实测。编排目录已发布，Trace package 根目录和证据 Provider 在当前站点尚未配置。
