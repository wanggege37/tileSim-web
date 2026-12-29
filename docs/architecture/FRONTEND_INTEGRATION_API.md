# TileSim 前端对接接口手册

**物理 PD 与精简报告的候选接口**　[开发计划](PD_HANDOFF_ALIGNMENT_PLAN.md#contracts) · [测评与兼容性](PD_HANDOFF_EVALUATION.md)。以下接口已在隔离环境运行，站点是否启用须查 B09。下文 H5 的 C01 顶层 `report_mode` 是早期设想。

- B09 资源 `dense_pd_handoff` 携带 `pd_profile` 与 `report_modes`。当前布局为 `tp2_to_tp2`、`tp1_to_tp1`。允许 1024 至 65536 的整数字节，推荐选项为 4096、6000。该范围是登记示例的预算限制。
- B10 在资源 ID 和摘要外提交 `pd_handoff`，其中 `layout_id` 必填。整次传输省略 `chunk_bytes`。PD 只允许 `full`。普通 `dense_timing` 可提交 `report_mode=request_metrics_only`，与硬件覆盖互斥。未传模式按完整报告处理。
- C01 继续只引用 workload_intake 的 preview_id 和 input_sha256。账号、工作区、版本、资源、拓扑或选项变化需重新预检。无效选项响应包含字段路径。历史中的重新运行保留选项，重新签发票据。
- D 组的 workload-evidence 新增可选 report_mode 和 pd_handoff。后者包含请求级就绪、Decode 时间、字节、等待及受控模板下的传输明细，使用 hashes 关联指标、事件、归因和回放。精简模式的设备等待与瓶颈原因不用于归因。

[返回分阶段方案](FRONTEND_INTEGRATION_PLAN.md) · [版本核对与实测](BACKEND_WEB_ALIGNMENT_6cc17c33.md) · [OpenAPI](../../bridge/contracts/openapi.json) · [个人版分发](../../bridge/api/personal.py) · [Bridge 实现](../../bridge/server.py)

**使用范围**　以对齐清单中的 5175 个人版与 Web 工作树为准。A–F 记录本地工作树 42 项业务操作（含新增 B08–B10），表内路径统一加 `/api`。G 是独立 5176 管理站。H 记录阶段设计及已接入范围，包含后端已有、Bridge 尚未开放的字段。不凭本地 CLI、桌面路由或某份样例推断线上能力。

| 场景 | 调用顺序 | 结束条件 |
| --- | --- | --- |
| 新建普通实验 | A01 → A05 → A07–A09 → B01–B02 → 按需 B07 → C01 → C04 → C03 → D01–D02 | 运行终态、工件完整性、报告内容分别判断 |
| 已登记工作负载 | B01 → B09 → B10 → C01 → C04 → C03 → D01、D02 | 预检不建任务。提交后按运行 ID 重开，核对工作负载证据 |
| 查看历史 | A05 → A07 → C02 → C03 → D01 → 按需 D02 | 以该次运行的身份和摘要展示，禁止用当前版本回填 |
| Trace 包或算子 | 实验表单内按需 B03–B04 或 B05–B06 → C01 | 检查不创建运行，提交保留同一份输入 |
| 外部 Agent | 网页 E01、E02 → 设备 E05 → E06 → 网页 C02 | 绑定设备保存的运行可由所属账号查看，匿名 E09 单独处理 |
| 后端升级 | G 查看实际生效版本 → A07–B01 刷新 → 样本回归 | 版本变化使旧预检失效，已有运行仍绑定其原始版本 |

## A　启动、账号与版本

个人版网页走同源会话，写请求由浏览器提供 Origin。JSON 请求用 `application/json`。主体和工作区由服务端确定。运行归属不匹配会返回 404。下面每行表示一个方法与路径，成功默认 200。

| 编号 | 方法与路径 | 请求与关键返回 | 页面处理 |
| --- | --- | --- | --- |
| A01 | `GET /public/availability` | 无需登录 → product、protocol、execution_ready | 页面可访问和可执行分别判断 |
| A02 | `POST /auth/register` | username、password、可选 remember_me → 账号及会话 | 409 名称冲突定位到用户名 |
| A03 | `POST /auth/login` | 同 A02 → 同 A02 | 401 留在登录页，429 稍后再试 |
| A04 | `POST /auth/reset-password` | A02 字段加 reset_proof → 新会话 | 不记录密码和凭据 |
| A05 | `GET /auth/session` | user_id、username、workspace_id、can_review_runs | 恢复会话后再加载历史和助手连接 |
| A06 | `POST /auth/logout` | 无业务参数 → logged_out | 停止事件流，清空当前账号的内存状态 |
| A07 | `GET /manifest` | api_version、schema_set_revision、known_report_schema_identities、run_creation、run_events | 兼容检查失败时保留草稿，关闭不兼容操作 |
| A08 | `GET /health` | execution_ready、source_revision、build_revision、versions_match、state_digests_match | 核对部署身份和可运行状态，常规页面只显示短版本与异常 |
| A09 | `GET /catalog` | scenarios、fidelity_policies、input_modes、model_ids、design_space_modes 等 | 生成场景候选，再由 B01 约束 |

[A07 校验逻辑](../../src/lib/api/manifest.ts)要求 `tilesim.bridge.api.v1`、错误结构 v1、工件清单 v2 以及幂等和事件声明。404 仅标记旧版。契约响应头 `X-TileSim-Schema-Set-Revision` 与声明修订不一致时废弃响应，重取能力。账号变更时复核工作区，禁止将草稿、运行或助手密钥迁移到另一个账号。

## B　表单与校验

| 编号 | 方法与路径 | 请求与关键返回 | 页面处理 |
| --- | --- | --- | --- |
| B01 | `GET /capabilities` | run_surface、dependencies、cycle_scope、topology_node_types | 按部署环境过滤，禁用需缺失依赖的功能 |
| B02 | `GET /experiment-schema` | descriptor_revision、create_run_schema_identity、scenarios、parameter_groups、parameter_descriptors、resolved_fidelity_source | 与生成类型取交集，按场景构造表单 |
| B03 | `GET /trace-packages` | capability、packages、discovery_errors、backend_identity | 展示登记的包及不可用原因 |
| B04 | `POST /trace-packages/{package_id}/inspect` | 无正文 → package，校验包 ID 与修订 | 更新所选包，不切换到其他包 |
| B05 | `GET /operator-execution` | modes、examples、custom_inputs、authoring、model_catalog | 只加载当前适用的算子编辑能力 |
| B06 | `POST /operator-execution/validate` | C01 请求体 → status、config_sha256、sources、evidence_records、claim_scope、cost_scope | 展示诊断与成本适用范围，输入改变即作废 |
| B07 | `GET /templates/{scenario_id}` | scenario_id → runtime_trace、topology | 首次加载或重置时使用，迟到响应不能覆盖编辑 |
| B08 | `POST /experiments/preview` | 与 C01 同一创建体，不支持包 → schema_set_revision、backend_identity、input_sha256、domains | 仅在 B01 的 experiment_preview 为真时启用，拓扑按域返回模型值和链路值，无持久化运行 |
| B09 | `GET /workload-resources` | 无正文 → items，每项含 resource_id、label、kind、sha256、bytes、model_id、request_count，按来源附 seed、physical_run_id、scenario、eligible_records、delivery_profile、online_scheduling、hardware_catalog、规格摘要与 recovery_profile | 仅在 capabilities.workload_intake 为真时显示登记资源，按部署和契约隔离缓存 |
| B10 | `POST /workload-intakes/preview` | resource_id、sha256，在线调度示例另需 online_policy，dense_timing 可选 hardware，rank_recovery 可选 recovery → resource、preview_id、input_sha256、expires_at、schema_set_revision 和适用时的 online_policy、hardware 或 recovery | 预检十分钟有效，过期、换资源或升级后重新检查 |

**包检查与提交。** [包检查服务](../../bridge/services/trace_packages.py)可返回 `inspect_status=valid` 和 `submission_available=false`。此时保留详情，显示“检查通过，当前来源仅可查看”。当前只允许符合条件的 `synthetic_trace`。真实采集和兼容性测试包保留原分类。还要检查场景、粒度、执行状态及表单约束。B04 响应须通过[身份校验](../../src/lib/api/trace-packages.ts)。C01 仅引用包 ID，后端负责检查与物化。跨步骤固定摘要属于 H3。

## C　运行、历史与生命周期

| 编号 | 方法与路径 | 请求与关键返回 | 页面处理 |
| --- | --- | --- | --- |
| C01 | `POST /runs` | Idempotency-Key 和创建体 → 202 或 200，run_id、status、idempotent_replay | 先保存 ID，再订阅。受理后不重复提交 |
| C02 | `GET /runs` | 当前账号的 runs 数组 | 进入历史、切回窗口或运行结束时刷新，按 ID 合并 |
| C03 | `GET /runs/{run_id}` | 运行对象，含状态与可用元数据 | 重开、断流恢复、核对终态，读取该次 backend_identity |
| C04 | `GET /runs/{run_id}/events` | Accept 为 text/event-stream，可带 Last-Event-ID → run 或 timeout 事件 | 校验事件运行 ID，超时或断流转 C03 |
| C05 | `POST /runs/{run_id}/cancel` | 独立 Idempotency-Key 与下文取消体 → 200 或 202，status、idempotent_replay | 发出后等待确认，不能直接改成已取消 |
| C06 | `POST /runs/{run_id}/name` | run_name → run_id、run_name | 更新列表、标题和比较项，保留运行 ID |
| C07 | `DELETE /runs/{run_id}` | 已终止运行 → run_id、deleted | 明确提示工件同步删除，409 时刷新状态 |
| C08 | `GET /admin/runs` | 可选 owner、before → runs、next_before | 仅运行管理员，不能据此读取他人的工件 |

### 全部记录与实验副本

个人版 C02 的每条记录带有 `can_copy`。我的记录和全部记录使用相同的输入索引条件。可复用时点「新建副本」在新标签页打开 `/experiment?copyRun={run_id}`，读取下方配置接口，确认并提交后才创建运行。缺少输入的记录仍可查看原有状态。

个人版由同源[账号服务](../../bridge/api/personal.py)在登录检查后提供以下扩展。原 C02 至 C08 权限不变。

- `GET /api/history/runs?q=&source=&status=&page=1` 每页 25 条，按入库时间、运行 ID 倒序。q 为实验名、运行 ID 或场景的子串。来源可选 web、skill、import、direct。支持 preparing、running、completed、failed、incomplete、cancelled。返回 runs、page、page_size、total。仅展示标识、实验名、场景、请求精度、状态、来源、创建时间、是否本人、成员代号和配置可用标记。导入与匿名记录同 ID 时仅显示一次。
- `GET /api/history/runs/{run_id}/config` 返回供新建实验编辑的 scenario_id、fidelity_policy、gpu_participation_mode、custom_inputs。服务端校验两个输入文件的路径、长度与 SHA-256，移除运行绑定字段和备注。仅开放受控合成输入，旧 KV 失败仍可复制并修改。缺失或已删除返回 404。输入不完整、摘要不符、含外部包或私有执行源码等情况返回 409。读取时记审计。副本须重新通过当前提交校验。
- 匿名 E09 正式执行单独记录，validate、取模板、拒绝和未提交请求不入库。ephemeral 表示响应报告随临时目录清理，工作台仅保留摘要和可共享配置。历史助手、个人报告、重命名、取消和删除仍使用原本人接口。

### 失败原因与重试

C02 至 C04 返回的运行状态为 `failed` 时，使用 [runFailure](../../src/lib/run-failure.ts) 展示原因。CLI 执行错误优先用 `cli_cause`、`cli_next_action` 和 `cli_field_path`，工件校验失败使用 Bridge 的 `error`。诊断中保留原文、`failure_code`、`cli_error_code`、`exit_code` 和已有的 `stderr_summary`。没有具体原因时说明缺失。事件流和轮询保留相同的失败对象。运行记录可直接查看失败原因，禁止把失败记录加入对比。

C01 创建前拒绝时使用 `error.message`、`error.field_path` 和请求 ID。普通 legacy 模板及 JSON 输入若所有请求都超过初始 KV 可用量，提示最小需求和可用量。该检查无法保证分页、碎片和预留约束均满足。旧记录仅对可核验原始输入的 S1 无执行节点错误补充该提示。已确认运行失败后重新提交使用新键，状态暂时不可读时沿用原运行 ID。

### 创建与恢复示例

[创建 schema](../../bridge/contracts/schemas/create-run-request.schema.json)与[运行校验](../../bridge/contracts/run_request.py)共同约束输入。最小示例只需 scenario_id。以下为同源网页请求示意，实际每次新操作使用新的键。

```http
POST /api/runs HTTP/1.1
Content-Type: application/json
Idempotency-Key: web-run-sample-0001

{"scenario_id":"s1_des_example","run_name":"基准实验","fidelity_policy":"des","gpu_participation_mode":"gpu_free"}
```

- 快捷参数用 `overrides`，完整输入用 `custom_inputs` 内的 `runtime_trace` 和 `topology`，包模式用 `trace_package_id`。三者互斥，未选分支直接省略。包不与 `design_space_candidates` 同发。算子 `execution_input` 走完整输入，排除快捷参数、包和候选集。
- 注册场景包括上例、`pd_disaggregation_example`、`dense_des_package`、`kernel_strategy_example`、`tilelang_source_example`、`execution_partition_example`。Dense 需要包，Dense 与 PD 均要求 DES。请求值只表达意图，实际保真度从运行报告读取。
- 幂等键满足 `[A-Za-z0-9._:-]{8,128}`。提交后断网且未获 ID，只能用原键和原载荷恢复，冲突 409 时查历史。已获 ID 直接查 C03。[事件客户端](../../src/lib/api/run-events.ts)保留服务端事件 ID，当前接受 0、1、2。取消订阅只停止观察。
- **取消运行。** OpenAPI 在路径层声明必需的幂等头。正文必填与 URL 一致的 `run_id`、当前 `harness_backend_identity()` 对象及 `schema_set_revision`，身份字段名为 `backend_identity`，可选 `request_digest`。从 A08 的 cancel_backend_identity 原样回传当前公开身份，旧站未提供时不显示按钮。缺键验 400，身份或修订过期验 409。收到 `cancel_unknown` 继续查 C03，`confirmed_cancelled`、`already_terminal`、`cancel_rejected` 分别显示确认取消、原终态、拒绝原因。独立验证重复请求只生效一次。

[生成的 cancelRun](../../src/contracts/generated/bridge-client.ts) 同时发送路径、JSON 正文与幂等键。

## D　结果与证据

| 编号 | 方法与路径 | 请求与关键返回 | 页面处理 |
| --- | --- | --- | --- |
| D01 | `GET /runs/{run_id}/artifacts` | 运行工件清单，含 artifacts、schema_set_revision 和单项 artifact_id、bytes、sha256 | 确认身份、唯一 ID、状态及适用范围 |
| D02 | `GET /runs/{run_id}/files/{artifact_id}` | 按清单取原始内容 | 先核对原始字节长度和 SHA-256，再解码并校验对应结构 |
| D03 | `GET /runs/{run_id}/reports` | run_id、reports，按报告类型聚合 | 兼容已有读取。缺项回查清单，不用聚合替代摘要校验 |

[工件读取](../../src/lib/api/artifacts.ts)必须保留 ps、bytes 和大计数的整数精度。首次只取摘要所需内容，进入执行、回放或原文时再取大文件。校验失败隔离该证据和派生展示，保留其他已验证报告。区分 0、缺失、预计缺省、未覆盖、结构不支持和不适用。旧记录无法验证时给出原因，不跳过校验。

## E　Skill、直接仿真与内置助手

| 编号 | 方法与路径 | 请求与关键返回 | 调用方与处理 |
| --- | --- | --- | --- |
| E01 | `GET /downloads/tilesim-toolkit.zip` | 可选 platform=win-x64 → ZIP | 网页自动选择基础包，平台不作为用户选项 |
| E02 | `POST /skill/tickets` | 会话及 X-TileSim-Account → ticket、device_id | [下载器](../../src/lib/skill-toolkit.ts)组合为一个 tilesim-skill.zip，409 时刷新账号 |
| E03 | `GET /skill/devices` | devices 数组 | 设备管理中显示 Agent 和创建时间 |
| E04 | `DELETE /skill/devices/{device_id}` | 设备 UUID → revoked | 撤销后刷新列表，历史保留 |
| E05 | `POST /skill/install` | device_id、ticket、public_key、agent → bound | 安装器自动完成，票据已用或失效提示重新下载 |
| E06 | `POST /skill/simulate` | 设备签名与受限创建体 → ephemeral=false、run，成功时含 manifest、artifacts | 按设备所属工作区归档，复查 run.status |
| E07 | `POST /skill/import` | 设备签名与旧临时运行结果 → run_id、saved、imported、omitted_artifacts | 标为 skill_import，409 重复先查历史，缺失指标不回填 |
| E08 | `GET /public/simulate` | 可选 X-TileSim-Scenario → scenario_id、runtime_trace、topology | 匿名读取受限模板 |
| E09 | `POST /public/simulate` | X-TileSim-Mode 为 validate、run 或 replay → 校验或临时结果 | 校验返回 valid、submitted=false。运行返回 ephemeral=true，不写账号历史 |

- [直接仿真](../../bridge/services/direct_simulation.py)限内置推理和 PD、合成输入与 gpu_free，拒绝包、算子执行输入和候选集。自定义上限 128 请求、65,536 tokens、64 设备、512 链路。E06/E09 请求最多 256 KiB，CLI 超时 60 秒，选定文件合计最多 16 MiB。成功时 artifacts 为按 ID 索引的 Base64 内容。E07 请求体单独限制 16 MiB。
- E05–E09 不带网页会话或旧授权头，直跑不带幂等键。E06/E07 使用安装器管理的 `X-TileSim-Device`，见[验签与归档](../../bridge/services/skill_sync.py)。旧 CLI 授权端点已返回 410。设备失效不得静默切换匿名模式。更换包时验证旧安装已被替换、单一命令可用，并区分本地卸载与服务端撤销。
- [内置助手](../../src/lib/api/browser-assistant-tools.ts)使用浏览器工具。个人版不开放通用 `/api/agent/*`。A05 携带 X-TileSim-Settings-Salt 和 X-TileSim-Account 时可收到 X-TileSim-Settings-Key，限[本机连接恢复](../../src/features/agent-copilot-shell/connection-storage.ts)。日志、报告与 Skill 包均不得写入助手密钥。
- `display.table`、`display.chart` 目前支持 end_to_end_latency_us、throughput_requests_per_second、complete_events、fabric_record_count。新指标须扩展[类型与白名单](../../src/lib/api/assistant-types.ts)、读取器和测试。单次按顺序取最多 6 次运行摘要，缺失样本保留空位。

## F　后端全局证据

| 编号 | 方法与路径 | 请求与关键返回 | 页面处理 |
| --- | --- | --- | --- |
| F01 | `GET /week7/evidence-map` | 固定证据地图 | 首先加载覆盖范围 |
| F02 | `POST /week7/calibration-example` | 固定校准示例 | 仅解释该样例 |
| F03 | `POST /week7/orchestration-example` | 固定编排示例 | 标明演示条件和限制 |

[三个操作](../../bridge/services/week7.py)共用单槽，按 F01 → F02 → F03 串行请求。缓存绑定后端身份和 schema 修订，不以 run_id 替代。切页不清空当前运行。操作失败只影响对应全局模块。

## G　5176 发布管理站

独立 HTTPS 站点和会话，以下均为站点根路径，无 `/api` 前缀。实现见[管理服务](../../deploy/manager/dashboard.py)和[任务控制](../../deploy/manager/control.py)。5175 不代发管理命令。

| 编号 | 方法与路径 | 请求与响应 | 交互决策 |
| --- | --- | --- | --- |
| G01 | `POST /login` | user、password → 管理会话 | 失败留在管理登录页 |
| G02 | `GET /status` | role、settings、jobs、revisions、audit、live、now、stats | 分开展示同步头、候选任务和当前生效版本 |
| G03 | `GET /log/{id}` | 数字任务 ID → text | 展开时读取日志末尾，尚未生成显示等待 |
| G04 | `POST /action` | 管理员发送 action 及相关参数 → ok | 接受任务后查 G02 确认结果 |
| G05 | `POST /logout` | 空 JSON 对象 → 清会话 | 停止轮询 |
| G06 | `GET /release-record/{job_id}` | 数字任务 ID → `available, record, digest, reviews, followup, coverage_events` | 展示该任务的提交范围、改动路径、验证状态和待人工确认的前端影响。记录缺失时返回 `available: false` |

G04 的 check、publish 用最新 head 的完整 sha，rollback 用已部署且仍有验证清单的旧 sha，restart 作用于当前版本。settings 携带 automatic、jobs（1–16）、delay（0–900 秒）、retain（2–30）。回滚会暂停自动发布。最新同步必须正常且距服务器当前时间小于 240 秒才能验证或发布新版本。该时间衡量同步新鲜度，两次发布可相隔任意时长。同步过期只在 5176 提示维护者。

G02 的 `settings.enforce_review` 标明待审项是否暂停自动发布。新任务有 `compatibility` 和 `followup`。后者可取 `not_required`、`pending`、`accepted`、`changes_required`、`blocked`、`covered`。历史任务无记录时保持空值。

G04 的 `action=review` 由 admin 提交。请求使用整数 `job_id`、G06 原记录 `digest`、`decision`（`accepted` 或 `changes_required`）、`area`（1–80 字）、`task`（1–160 字）、`reason`（1–240 字）。服务端复核任务终态、CTest、两项仿真和记录摘要。禁止确认不兼容项。此操作只追加审阅，发布仍由发布任务完成。

G06 的 `record` 为不可变任务记录。提交范围不全时 `commit_range.complete=false`。缺少对照文件时 `changed_paths=null`。可下载的外层对象另含记录摘要、同一验证条件下的审阅历史、最新跟进结论和最近 20 次相关上线观测。测试依据来自前端发布声明。记录、日志和接口不共享 5175 会话。

G06 的 `record.validation.web_checks` 记录在服 Bridge 与候选后端组合的检查。旧任务没有该字段时展示“未检查”。`features` 包含布尔值 `experiment_preview`、`routed_contention`、`workload_intake`。`workloads` 以资源 ID 为键，取值为 `passed`（已通过预检、仿真、报告校验）、`disabled`（入口关闭）、`missing_or_invalid`（缺失或未通过登记校验）或 `failed`（执行或校验失败）。候选缺少必需能力、缺少九种必需资源中任一种、或登记项验证失败时，即使前后 SHA 相同，也会标记 `blocked`，禁止发布。变化列在 `capability_changes` 的 `/web_checks/` 路径下。浏览器交互和数据库重开另行验收。

5175 现有健康、清单和能力 GET 使用可选请求头 `X-TileSim-Probe: 1` 标识只读探测。仍验证账号和过期时间，不更新 `last_seen`。普通请求沿用原有会话规则。

## H　分阶段新增契约提案

**下列设计中已实现的接口以 A–G 和运行时能力为准，未发布的字段不得提交。** 路径及字段是拟定的接入方案。后端已有的字段以[对齐清单](BACKEND_WEB_ALIGNMENT_6cc17c33.md)所链版本为依据。新增 HTTP 操作需同时更新个人版白名单、OpenAPI、schema、生成客户端、能力描述、错误用例及隔离工作区测试。任何未知写字段都要经服务端校验。

### H1　结果与发布检查，01–04

扩展 [metrics schema](../../bridge/contracts/schemas/metrics-report.schema.json) 和 [RequestMetric](../../src/contracts/report-model.ts)，保留现有 `request_metrics[]` 请求行。以下为重叠夹具中的字段片段，单位 ps。

```json
{
  "request_id": "req-1",
  "network_wait_ps": 8000000,
  "collective_wait_ps": 6000000,
  "noncollective_network_wait_ps": 4000000,
  "network_wait_overlap_ps": 2000000,
  "network_backpressure_ps": 8000000,
  "network_backpressure_is_alias": true
}
```

期望只显示一次总等待 8 μs，展开显示 6、4 和重叠 2 μs。别名 false 时独立展示背压但不擅自累加，缺字段时标“关系未知”。系统级 `max_fabric_backpressure_delay_us` 独立保留。兼容测试再覆盖零、缺失、超出安全整数和未知可选字段。

- C03 与历史摘要保留运行时 backend_identity，拟补 CLI 摘要、剔除运行标识的参数快照摘要和报告模式。原始输入 SHA 保持不变。比较模型读取两个运行的身份、参数、时间边界、粒度、单位和有效样本。版本未知按不可判断处理，原值可见。
- G06 比较候选和在服样例、CLI 参数、能力快照与显式声明，输出四档兼容结论。未完成评估时保留 `not_assessed`。路径分类仅用于建议审阅区域。

### H2　互联预览与提交，05–07

B08 `POST /api/experiments/preview`，输入为待提交的 C01 草稿，不创建运行。复用 [Bridge 参数校验](../../bridge/contracts/validation.py)与正式物化函数。返回后端身份、契约修订、请求摘要、各域绑定参数和链路。对照原值与来源的差异表仍待扩展。相同输入的预览和提交必须得到一致的静态配置，预览不预测吞吐。

| 写入位置 | 拟接入参数 | 校验与反馈 |
| --- | --- | --- |
| `custom_inputs.topology.topology.module_bindings[].override_params` | contention_scope 取 domain、directed_link、endpoint_port | 默认沿用现值。精细竞争要求未绑定校准 Profile 的通用 DES 与已展开点对点需求 |
| 同一绑定 | disabled_link_id 或 offline_endpoint | 目标存在且属于所选范围。显示共享绑定的所有受影响域 |
| 同一绑定 | outage_link_id、outage_begin_ps、outage_end_ps、outage_timeout_ps | 仅一个区间，起点早于终点。编辑态 ps 用十进制字符串，线格式以正式 schema 为准 |
| 快捷覆盖与完整输入 | 沿用现有带宽、时延、排队和超卖字段 | 预览逐条标出哪些链路被覆盖，不能将绑定默认值直接填平异构链路 |

精细竞争不适用时把 `ROUTED_CONTENTION_REQUIRES_UNPROFILED_GENERIC_DES` 定位到当前绑定。运行返回 `route_unavailable` 或 `link_outage_timeout` 时跳到对应链路及证据，保留输入便于复制修正。缺事件时不绘制故障区间。

### H3　资源、统一执行和消费记录，08–10

[登记资源](../../bridge/services/workload_resources.py)只接受部署方随版本交付的合成示例。登录用户共享这些示例，预检凭据与运行记录按账号及工作区隔离。未开放上传、服务器路径或任意数据集。原 Trace 包目录仍走 B03、B04，同一个包 ID 在该目录出现时从 B09 隐藏。

| kind | resource_id | 预检与输入约束 |
| --- | --- | --- |
| workload | tilelang_model、dense_timing | 检查合成来源和唯一请求 ID |
| workload | rank_recovery | 读取本资源的三卡拓扑及两个同批请求。支持单次中断，默认不中断，详见 H5 |
| workload | online_dense | 唯一允许 online_policy 的资源。两条请求同时到达，每条输入 16 个 Token，生成 5 个 Token。具体选项见 H4 |
| workload | stream_delivery | 绑定工作负载和流式交付配置。后端需要 `tools/validation/stream_delivery.py`。使用三个合成请求检验延迟可见、全程无文本、单 Token |
| synthetic | s0_synthetic | 读取配置中的请求数、模型和种子，使用配套四设备拓扑。执行时由 CLI 生成请求 |
| package | sealed_short | 使用已封装的独立短请求示例。B10 复用 Trace 包检查，校验可提交状态、来源、入口和物理运行 ID |
| canonical | canonical_business_groups | 对照清单校验各文件大小与摘要。将转换配置和源文件一起绑定到预检，保留物理运行 ID |
| empirical | empirical_short | 使用三组合成的输入与输出长度，有放回抽样。seed 是十进制字符串，保留 64 位精度。检查样本摘要与请求模板 |

1. 在受控场景中选“已登记工作负载”。B09 按部署实际提供的示例逐项返回，缺件或摘要损坏的资源独立跳过。除按配置生成请求外，rank_recovery 使用配套的三卡拓扑，其余使用已登记的 Dense 拓扑。默认示例与手工草稿保持原有值。
2. B10 发送资源 ID 与 B09 返回的摘要。仅当 online_scheduling 为 true 时必须同时提交 online_policy。预检核对来源、请求 ID 唯一性、输入大小和拓扑摘要。输入摘要同时绑定后端身份与 schema 修订，服务端暂存十分钟，重启后重新预检。不会预先运行仿真。
3. C01 仍使用 Idempotency-Key。预检 ID 与输入摘要从 B10 取值。场景使用已有的推理入口，工作负载模式使用独立执行脚本。下列值为占位符。

```json
{
  "scenario_id": "s1_des_example",
  "fidelity_policy": "des",
  "gpu_participation_mode": "gpu_free",
  "workload_intake": {"preview_id": "<32位预检ID>", "input_sha256": "<64位输入摘要>"}
}
```

4. 注册工作负载与 overrides、custom_inputs、trace_package_id、execution_input、design_space_candidates 互斥。混用返回 400。换账号、版本变化、资源被替换或预检过期返回 409。幂等恢复优先找已受理运行，防止重试再建任务。
5. [工作负载服务](../../bridge/services/workloads.py)启动后端 `scripts/run_workload.py --web-reports`，要求 request 角色实际命中。分别检查原文件、转换后的执行入口、拓扑、CLI、配置文件和提交版本。最终报告缺失或消费账本不一致时拒绝发布成功状态。
6. D01 新增 `workload-evidence`，D02 读取 `workload-evidence.json`，结构标识为 `tilesim.bridge.workload_evidence.v1`。公开字段含 run_id、resource、source_head、input_sha256、execution、resolution 和 roles。执行页展示引擎、路径、批次来源、语义命中、分阶段调用、设备完成次数、请求和实际粒度。六类角色的 actual_hits 指读取输入的次数。计算引擎自行生成网络事件时 network_flow 可以为零。内部命令、原始 intake_report 与临时目录不对浏览器开放。
7. 新运行附 physical_run_id、request_count、entry_sha256、source_manifest_sha256。采样来源另附 sampling.dataset_id、records_sha256、selected_records。每个抽中的长度对都要和原始样本、执行请求相符。input-runtime-trace 保存执行包里的实际入口。合成生成示例使用聚合路径，无设备归因工件，其他报告按清单读取。

**部署顺序。** 先发布配套后端执行脚本及进程限制模块，再更新 Bridge 与前端。未探测到配套脚本的旧站隐藏该入口。停用新提交时保留含 `workload-evidence` 的读取契约，防止旧客户端拒绝新工件。封装包和标准化输入必须按 LF 原样部署，否则清单校验会拒绝资源。

### H4　时间、批次与 KV，11–12

**已接入请求时间线。** 在执行与资源页的后端运行期证据中按需读取 D02 的 runtime-requests 或 runtime-analysis，展开请求 ID 查看同一条记录。引擎接收、准入、首次发批、首个 Token 和完成分别要求 arrived、admitted、batch_issue_count 大于零、has_first_token_time 和 completed 成立。首次发批直接使用 first_batch_issue_time_ps，不以准入或数组顺序代替。使用原始皮秒整数，仅将相对位置转换为绘图百分比。时间倒序保留原值，同刻事件共享位置，拒绝请求不补完成时间。引擎首个 Token 与客户端首段可见文本分别展示。

**在线调度示例。** 在“已登记工作负载 → 在线调度 · Dense”中调整策略，再检查运行输入。H3 的 C01 提交方式保持不变。预检凭据同时绑定资源、拓扑与策略，任何修改都需重新预检。服务端只从已登记模板物化策略，拒绝客户端附加字段、错误类型、跨资源策略以及不适用的执行组合。原始资源 sha256 对应模板，input_sha256 对应绑定后的预检，entry_sha256 对应实际执行入口。

| B10 的 online_policy 字段 | 可选值与解释 |
| --- | --- |
| scheduler | `native` 完整预填充优先，`fair` 公平调度，`mixed` 解码优先并允许分块预填充。三种策略分别对应 vLLM 的 `vllm.0.5.prefill_budget.v1`、`vllm.0.6.tilesim_fair.v1`、`vllm.v1.mixed_batch.v1` |
| max_active_requests、max_batch_size | 均为 1 或 2，每批请求数上限不能超过活跃名额 |
| max_batch_tokens | 16、24 或 32，表示单轮调用的 Token 预算 |
| kv_capacity_tokens | 32 或 64，每块 16 个 Token，活跃名额与可用块各自受限 |
| incremental_kv | 布尔值。开启映射为 `tilesim.incremental_recompute.v1`，关闭恢复完整序列预留。共享前缀、滑窗、固定重放、分离部署等不适用 |

**怎样验证运行。** [调度校验](../../bridge/services/online_policy.py)对照真实发批事件、设备执行与输出事件。D02 的 workload-evidence.schedule 返回 policy、engine_version、events_sha256、attribution_sha256 和 rows。每行保留原始事件位置 event_index、时间 time_ps、阶段 phase 和成员 members，发批另含 batch_id、iteration_id、call_id、prefill_tokens、decode_tokens、recompute 与设备操作位置 operation_index。执行页对照 runtime-events 与 request-attribution 的清单摘要后显示表格，按请求筛选仍保留整批成员。回收事件由 discard_for_recompute 标明，重算依据已完成的设备操作属性。按调用和请求 ID 拒绝重复输出，逐请求比对输出步数。示例只涉及合成的在线 Dense，不能据此推断真实引擎的驱逐顺序。

- 查看重算可用默认的 native、2 个活跃名额、每批 2 条、预算 32、KV 容量 32，开启按需分配。
- 查看混批可将策略改为 mixed、预算改为 24、KV 容量改为 64，保留其余默认值。允许混批的运行也可能只发生单阶段调用。

**流式交付示例。** 在新建实验选择“已登记工作负载 → 流式交付 · Dense”，预检后提交。此示例的 B09、B10 返回 `delivery_profile=synthetic-stream-v1`。配置由服务端注册，浏览器无需发送脚本参数。B10 摘要同时锁定 `workload.json` 和 `profile.json`。示例给定每块的 Token 数与可见性，传输时间 200000000 ps，客户端处理每块 50000000 ps。均为演示设定。交付预测不反向改变引擎调度。

1. 后端 `scripts/run_workload.py` 按 `client_delivery_profile` 写出私有 `client_delivery.json`。该文件没有 Web 运行 ID。[交付服务](../../bridge/services/client_delivery.py)核对 `intake_report.execution.client_delivery` 的 profile、scope、path 和 sha256，再以请求 ID 校验输入、两份运行时记录以及每个输出块。拒绝交付回执缺失、摘要或可见性不符、请求重复、终止时间不一致的运行。
2. D01 的 `client-delivery` 对应 D02 `GET /api/runs/{run_id}/files/client-delivery`。公开结构为 `tilesim.bridge.client_delivery.v1`，含 run_id、profile_id、source_sha256、runtime_sha256、source、clock_origin 和 requests。workload-evidence.client_delivery_sha256 绑定公开文件。读取时还要核对选中的 runtime-requests 或 runtime-analysis 摘要。原始命令、内部目录和完整 Token 序列均不进入投影。
3. 有交付工件时，执行与资源页的运行期证据默认选中逐请求记录。点击“按需读取”后才加载。只在同一运行、同一请求集合、同一模拟时钟且时间顺序有效时共用坐标。时钟不明时分列原值。交付校验失败时保留引擎记录并提示。证据跳转按交付文件自己的请求索引定位，不以两个数组下标相同为前提。
4. 当前仅接入下表第一种输出，`source=synthetic_prediction`、`clock_origin=engine_simulation`。请求行另含 last_delivery_ps、end_to_end_latency_ps、has_tpot_sample 和 tpot_ps。无客户端发起、准备或交接证据时不推算。比较页与助手暂时沿用引擎指标。

| 后端输出 | 应读取的字段与限制 |
| --- | --- |
| `tilesim.stream_delivery_result.v1` | `requests[].first_chunk_ps` 是首块，`first_visible_ps` 是首段可见文本。全程不可见时 `first_visible_ps` 和 `ttft_ps` 均为 null。末次交付取最后一块的 `delivery_ps`。无有效样本时隐藏 `tpot_ps`，有效的零值要保留 |
| `tilesim.async_delivery_result.v1` | `token_delivery_ps` 记录 Token 交付，无可见文本标记。不能推断首文本 |
| `tilesim.http_burst_result.v1` | 检查 `joint_start_ps`、`order_observed` 与 `extrapolated`。保留启动偏移和批次顺序的不确定性，不能当作实测交付 |

| 契约位置 | 拟加入或读取的内容 | 展示限制 |
| --- | --- | --- |
| B02、H3 策略 | 到达规模、接入方式、活跃名额、批次与每轮 token 预算、KV 页数、增量分配和重算 | 固定重放不编辑动态决策。增量在线 Dense 与共享前缀、滑窗、显式重放、PD 互斥 |
| D02 引擎请求行 | request_id、arrival_time_ps、first_token_time_ps、completion_time_ps、ttft_ps、tpot_ps、has_*_sample 及来源 | 首次调度从对应事件取，样本标记无效时不显示数值 |
| D02 client-delivery | 请求 ID、时钟原点、首块、首个非空文本、末次交付和预测来源。准备、交接待有证据时再开放 | 同请求且同一原点才叠图，首文本缺失保持为空 |
| D02 调度与资源证据 | 批次 ID、真实成员、Prefill、Decode、混批、驱逐、停顿、重算 | 同刻未定序标为未知，禁止按数组顺序推断因果 |

### H5　高级实验，13–17

| 项目 | 请求面 | 结果与开放条件 |
| --- | --- | --- |
| 13 | B09/B10 已接入 Dense 的硬件目录、精度、预留量、TP 1/2。EP、PP 与副本组待接入 | D02 必须能追到成本来源、实际布局与设备。用户声明单独标记 |
| 14 | B05 声明预制表能力，B06 与 C01 接受 layered_memory_timing_enabled、strategy.memory_preset | 读取 kernel_memory_timing、kernel_cache_state。计时未命中时保留原始策略说明 |
| 15 | B09/B10 的 recovery_profile、recovery，由 Bridge 展开为 runtime_interruptions、rank_failover | 校验调用边界、备用设备独占与同型、权重预装、检测及超时。回放只消费实际事件 |
| 16 | C01 拟加 report_mode，默认 full，可选 request_metrics_only。按能力开放 compact_device_coverage | Bridge 按模式生成 CLI 参数和必需工件列表。精简时移除互斥的尾报告和执行封套请求 |
| 17 | 与各阶段同步更新 E 组、CLI 摘要及助手图表 | 先比对运行 ID、有效样本、单位、时间边界和摘要。无对应证据的指标不进入工具候选 |

#### 13　Dense 硬件与张量并行

“已登记工作负载 → Dense · Llama 3 8B → 设备与张量并行”默认沿用示例配置。登记拓扑只读，故在资源内选择已有设备。B09 仅在拓扑及后端 `profiles/gpu_specs.v1.json` 适用时为 `dense_timing` 提供 hardware_catalog、catalog_sha256、copy_bandwidth_GBps 和 launch_overhead_ps。下例为 B10 的可选字段，原 resource_id、sha256 仍必填。

```json
{
  "hardware": {
    "devices": ["nvidia-a100-pcie-80gb", "nvidia-h100-sxm-80gb"],
    "dtype": "bfloat16",
    "reserve_gb": 4
  }
}
```

- devices 按顺序对应 gpu0 和 gpu1，长度决定 TP 1 或 TP 2，同型或异型均可。仅 A100、H100 的 PCIe/SXM 80 GB 规格。精度为 float16 或 bfloat16。每卡预留 0 至 16 整数 GB，1 GB 等于 10⁹ 字节。峰值和显存带宽来自规格，复制带宽 100 GB/s、启动开销 2000000 ps 为合成假设。
- [硬件服务](../../bridge/services/hardware.py)在封装前设置参与者，双卡开启显式 Rank 执行。目录、拓扑、选择与版本一起绑定到预检。C01 继续只交 H3 的票据。禁用目录后仍可沿用无 hardware 的旧请求。
- D02 的 `workload-evidence.hardware` 保留 calibration_status、catalog_sha256、attribution_sha256、dtype、reserve_gb 和 devices。核对解析结果、实际执行配置和设备 profile_id。只比较同一调用首层 Prefill 的 norm_qkv，双卡结束时间不同才给较晚者标 finished_last。operation_index 指向 `request-attribution:/evidence/resource_operations/{index}`。该标记只适用这一次操作，不能据此判定全局瓶颈。

#### 14　Kernel 分层访存

B05 在基础 Kernel 及冷、热表均通过隔离 CLI 验证后返回 `modes.kernel_strategy.layered_memory_preset=cpu-prefill-qkv-v1`。探测失败保留基础模式。新建实验展开“替换执行步骤”，选择 Prefill 的 Norm QKV 和 Kernel 策略。其他模型可显式用访存示例替换请求与拓扑。示例仅支持 cpu-dense-2layer、单请求、8 个输入 Token、TP 1、默认策略与硬件。

- B06 与 C01 的 `execution_input.kernel_execution` 可在 `operations["prefill/norm_qkv"].strategy.memory_preset` 选 cold 或 warm。实验级 `layered_memory_timing_enabled` 默认关闭。启用前必须选表。未选表的算子保持原计时。旧客户端可省略两个字段。
- [算子服务](../../bridge/services/operator_execution.py)校验策略、硬件和固定摘要后将选项展开为 `strategy.layered_memory`，拒绝客户端波次表。部署时带上 [预制表](../../bridge/contracts/presets/prefill-norm-qkv.json) 和生成输入。复核时用后端 `TileSimKernelMemoryCLI` 依次传入 [场景](../../bridge/contracts/presets/scenario.json) 与 [配置](../../bridge/contracts/presets/profiles.json)，比对 cold_timing 和 warm_timing 各自的 layered_memory。表对应 8×24×8、三个波次、L1 旁路和合成 L2 配置。
- D02 的 input-execution 保留选择与展开结果。归因记录中仅命中表的操作带 `kernel_memory_timing=layered_bandwidth` 和 `kernel_cache_state`，其余保持原样。预检与执行都检查证据，拒绝静默回退。执行页的算子详情显示原始值。冷、热表可能返回相同的完成时间，不能承诺加速。

#### 15　请求中断、KV 重算与热备

入口为“已登记工作负载 → 中断与热备 · Dense TP2 → 请求恢复计划”。仅后端提供 `docs/examples/rank_recovery/{workload,topology}.json` 且资源通过校验时显示。双请求 q0、q1 同时到达，输入分别为 64、65 个 Token，各生成 3 个 Token。gpu0、gpu1 为同构 TP 组，gpu2 是拓扑中的独立同型热备。实验使用合成配置，权重预装为前提，未计入加载开销。不与链路断开、硬件改配、在线调度或 PD 混用。

B09 返回 recovery_profile，含 requests、participants、standby_device、checkpoints 及时间和次数预算。B10 省略 recovery 可跑无中断对照。下例用 B09 的实际 sha256 替换占位值。

```json
{
  "resource_id": "rank_recovery",
  "sha256": "<B09 返回的资源摘要>",
  "recovery": {
    "request_id": "q1",
    "after_output_tokens": 2,
    "mode": "retry",
    "failed_device": "gpu1"
  }
}
```

| mode | 范围 | 行为 |
| --- | --- | --- |
| retain | 触发请求 | 保留 KV，暂停 3000000 ps |
| recompute | 触发请求 | 释放 KV，暂停 3000000 ps 后重新接纳并重算 |
| first | 同批两个请求 | 立即就绪，第一次尝试成功，整组重建 KV |
| retry | 同批两个请求 | 失联后 6000000 ps 就绪，第三次尝试在截止时刻成功 |

仅后两种模式必须提交 failed_device，允许 gpu0 或 gpu1。检查点为第 1 或第 2 个输出的调用完成边界。检测 2000000 ps，每次尝试 1000000 ps，退避 500000 ps，最多三次。备用设备、时间和预装条件由登记资源锁定。计划、拓扑、账号、版本与预检绑定，修改后重新预检。C01 只使用原工作负载票据。

[恢复服务](../../bridge/services/recovery.py)校验执行入口、调用与输出唯一性、暂停归因、控制事件、KV 释放与重建、Rank 映射及网络路径。D02 的 `workload-evidence.recovery` 提供 plan、affected、before、after、outputs 与 rows。每行用 source 和 index 定位 runtime-events 的 /events 或 request-attribution 的 /evidence/des_events、/evidence/resource_operations。先核对 events_sha256 和 attribution_sha256，点击 time_ps 按运行、后端、修订与归因摘要定位回放。runtime_resume 只表示允许恢复调度，next_output 才表示恢复后的首次输出。停用登记资源保留既有报告读取。

### H6　有条件的扩展，18–20

- **18**　G02 拟报告设备、依赖及协议探测。B01 只公开可用状态、原因和支持范围。SUE 要求 `sue.scale_up.v1`、对应可执行文件、拓扑与最小运行通过。不可用时不自动替换模型。
- **19**　先为离线评估定义专用只读报告 schema，包含数据集版本、设备、预测、测量、留出划分、样本与适用范围。通过审查后接入全局证据页，F02 保持固定示例语义。
- **20**　D02 仅在报告提供时展示副本隔离、实际执行、等价代表事件数、回退原因。共享资源反例须回到完整 DES。暂不增加写接口。

## I　错误、重试与联调签收

| 现象 | 用户看到什么 | 客户端动作 |
| --- | --- | --- |
| 400 或 422 | 当前字段错误，或结果超限 | 按 error.field_path 定位并保留输入，超限引导缩小规模 |
| 401、403、404 | 会话失效、能力未开放、对象不可用 | 区分设备与网页。清除越权视图，不泄露别人的记录 |
| 409 | 账号、版本、资源或幂等冲突 | 按 error.code 刷新相应对象，禁止自动换键重提 |
| 429、503 或断流 | 资源繁忙、服务未就绪、正在恢复 | 仅对可重试读取做有限退避，写入先核对是否已受理 |
| HTTP 成功但 run.status 失败 | 真实失败状态和可用诊断 | 保留原运行及部分证据，不能显示成功 |
| 文件损坏或结构未知 | 对应图表不可用及原因 | 停止该证据的下游计算与导出，其他已验证部分继续可读 |

每项变更在隔离环境保存一份成功请求、一个违规请求、一个旧客户端样例和一个停用后的重开样例。记录方法、路径、脱敏载荷、响应状态、运行 ID、版本、摘要、页面截图和检查结论。签收时对照[主方案验收单](FRONTEND_INTEGRATION_PLAN.md)，区分未执行、通过、跳过和失败。
