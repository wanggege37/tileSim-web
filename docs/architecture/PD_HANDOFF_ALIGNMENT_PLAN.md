# TileSim 开发改造计划 · 物理 PD 分块交接与前后端对齐

**实施状态**　[候选版本施工与测评结果](PD_HANDOFF_EVALUATION.md) 记录 A–H 已完成的部分、当前边界及 I 的环境检查。以下保留立项基线与原始验收设计。实际参数以 [接口手册](FRONTEND_INTEGRATION_API.md) 和 OpenAPI 为准。

**交付目标**　用户能在同一份合成工作负载上比较整次传输与分块传输，查清每个请求搬了多少 KV 数据、哪一条传输最后完成、Decode 何时可以继续，并能回到报告复核。现有普通实验和历史报告保持可用。

**建议首发范围**　先打通一个完整场景。使用已登记的四卡、双请求、两端各两个 Rank 的示例，提供整次传输与 4 KiB 分块两种选择。后端同时覆盖单 Rank、非整除尾块及异常输入。自定义设备组、任意分块值、精简报告与波形独立交付。所有新增名称和工期都是设计建议，尚未上线。

[接口手册](FRONTEND_INTEGRATION_API.md) · [原分阶段方案](FRONTEND_INTEGRATION_PLAN.md) · [交接记录](../AI_HANDOFF.md) · [后端物理交接约定](https://github.com/lqf0624/tileSim/blob/1b4f11d762e8c40153a2799a125d46f1cc1fdfea/docs/PD_HANDOFF_DES_CONTRACT.md)

## 1. 依据与问题定位

以下是本次规划采用的版本快照。实施前重新读取两个仓库的远端 main、5175 版本、5176 发布记录和实际能力。若提交发生变化，先重放基线，记录差异再调整预期。

| 核对对象 | 规划依据 | 对开发的影响 |
| --- | --- | --- |
| 仿真后端 | [1b4f11d7](https://github.com/lqf0624/tileSim/commit/1b4f11d762e8c40153a2799a125d46f1cc1fdfea)，含 [运行时与脚本调整 #103](https://github.com/lqf0624/tileSim/pull/103)、[PD 分块 #104](https://github.com/lqf0624/tileSim/pull/104) | 在服版本与 GitHub 一致。本地后端检查时为 bf259bc，开发前基于最新 main 建分支，保留本地部署副本 |
| Web 与 Bridge | [fff3c3b0](https://github.com/wanggege37/tileSim-web/commit/fff3c3b0c01601874455daeac7aae9548346256c)，5175，数据库修订 8 | 保留现有页面、登记资源预检、个人和全部记录的权限边界 |
| 发布检查 | 5176 任务 #16 复核通过，180 项 CTest、两个基础场景、九项登记资源通过。发布任务 #11 尚未登记审阅决定 | 同版本复检不能替代跨版本功能审阅。#11 应附本次复现证据并由发布维护者跟踪 |
| 能力范围 | 现有 PD 示例使用 `pd_runtime_trace.json` 和交接时延参数。登记资源尚无物理 PD 示例 | 保留旧示例原有语义和结果，另加登记资源。旧参数不能换算成分块大小 |

### 1.1 可重放的合成对照

使用在服同版 CLI 与 `tests/fixtures/dense_pd_snapshot/{workload,topology}.json`。在隔离临时目录复制输入，只改 `dense_execution.pd_handoff_chunk_bytes`，用 `scripts/run_workload.py --web-reports` 生成报告。用临时快照验证 Bridge 的 `publish` 能读写两组结果。该检查没有经过网页目录选择、账号预检及提交，完整操作仍须验收。

| 两个请求合计，除非另注 | 未传分块字段 | 每块上限 4096 B |
| --- | ---: | ---: |
| 每次物理迁移的网络传输条数 | 1 | 4 |
| 回放中标记为 PD 交接的网络传输条数 | 4 | 16 |
| 传输总字节 | 65,536 | 65,536 |
| 请求级交接就绪事件 | 2 | 2 |
| 报告汇总 `handoff_record_count` | 0 | 0 |
| 请求 req000 的 `kv_pd_handoff_wait_ps` | 15,175,040 | 14,242,880 |
| 请求 pressure-waiter 的 `kv_pd_handoff_wait_ps` | 15,175,040 | 18,225,920 |

两次实验均观测到每个请求的就绪时间等于对应最后一条传输的完成时间。两个请求的等待变化方向相反，因此默认保留原传输方式。上述数值只适用于这个合成样例和版本。跨版本验收优先检查守恒、因果关系和字段来源，避免将固定耗时设为通用阈值。

### 1.2 两处独立的问题

1. **后端漏计。** [DenseRuntimeHost.cpp](https://github.com/lqf0624/tileSim/blob/1b4f11d762e8c40153a2799a125d46f1cc1fdfea/src/Core/DenseRuntimeHost.cpp#L2427) 在回放里写 `source_module=kv_cache`、`transfer_purpose=pd_handoff` 和交接 ID。[LayerMetrics.cpp](https://github.com/lqf0624/tileSim/blob/1b4f11d762e8c40153a2799a125d46f1cc1fdfea/src/Core/LayerMetrics.cpp#L564) 提取的 `transfer_kind`、`memory_operation` 在样本里为空。[SimulationTypes.cpp](https://github.com/lqf0624/tileSim/blob/1b4f11d762e8c40153a2799a125d46f1cc1fdfea/src/Core/SimulationTypes.cpp#L315) 的交接判定没有命中，导致有就绪事件但记录数为零、主导请求为空。未分块时同样可复现。
2. **前端可能误分类。** [执行记录](../../src/features/execution-inspector/model/records.ts) 将带 collective_id 的阶段分组，类型缺失时回退为集合通信。[性能页](../../src/views/MetricsView.vue) 从旧输入的 phase、placement_group_id 和 participants 查找设备归属。新样本没有前两个字段。修复汇总后仍需分别处理分类和实际设备来源。

## 2. 分批交付与估算

按有效开发人日估算，包含本批自动化测试和文档，不含排队、外部依赖准备及人工审阅时间。各批以可独立合并、可撤回为目标。一个人顺序实施时，首发约 **14–20 人日**。各角色可以提前用固定样本联调，开放提交依赖整条链路通过。

| 批次 | 负责模块 | 依赖 | 可交付成果与完成条件 | 人日 |
| --- | --- | --- | --- | ---: |
| A · 固定样本 | 仿真后端、测试 | 无 | 两套基线、失败断言、旧 PD 与非 PD 对照可复跑，登记 #11 影响范围 | 1 |
| B · 修正指标 | 仿真后端 | A | 物理交接分类、统计、跨 Rank 汇合和时延边界通过后端回归 | 3–4 |
| C · 可提交输入 | Bridge、后端示例 | A 定稿，B 完成后联调 | 登记示例、预检、执行、证据校验、诊断、开关及历史读取 | 3–4 |
| D · 新建实验 | Web | C 接口冻结 | 模式切换、参数、预检、复制和错误定位贯通 | 2–3 |
| E · 结果与回放 | Web、Bridge | B 报告样本、C 证据 | 指标、执行详情、分块回放、来源跳转、导出与旧报告兼容 | 3–5 |
| F · 发布验收 | 5176、测试、发布维护 | A 起准备，B–E 完成后放行 | 新旧样本门禁、版本审阅、发布和回退演练、助手基础解释 | 2–3 |
| G · 扩展配置与工具 | Web、Bridge、助手及 Skill | F | 设备组选择、可编辑分块值、工作负载工具能力按项开放 | 4–6 |
| H · 精简报告 | Bridge、Web | C 的模式与证据约定，可独立发布 | Dense 单样例的精简执行、重开、对比及完整重跑 | 3–5 |
| I · 条件能力 | 后端、平台 | 环境就绪后单独评审 | SUE 波形等完成依赖验证后再估时 | 待评估 |

**合并顺序。** 先提交 A 的复现材料与 B 的修复测试。C 先合兼容读取与关闭状态，D、E 用固定样本开发。F 的检查先以观察模式部署，首发开放前改为对应版本的强制验证。后端 main 会触发自动部署，B 合并前须用旧 Web 检查新增字段，禁止依赖两个仓库同时切换。

## 3. A–B · 统一指标含义

### 3.1 后端改动

- **A1** 在后端测试目录保存最小合成输入、生成命令、预期判据和版本。把已复现用例加入 `tests/test_kv_multirank_pd.cpp` 与报告序列化测试，先证明旧代码会漏计。不要提交在线运行目录、账号数据或整套临时报告。
- **B1** 在物理传输生成处统一写入分类，保留 `transfer_purpose`，为已确认的 PD 页面迁移填入 `transfer_kind=pd_kv_handoff`、`not_s5_collective=true` 和交接身份。真实集合通信、普通远程读、非 PD 迁移单独测试。`pd_handoff_copy` 保留独立用途，先明确按副本计量的规则再开放并行计划，不能仅凭 `kv_cache` 或名称后缀判断。
- **B2** 在 `LayerMetrics.cpp` 保留分类与来源，`SimulationTypes.cpp` 统一处理新标记和旧 `memory_operation=kv_handoff`。同一传输同时命中两种标记只统计一次。检查阶段聚合是否保留 record_count 与请求、交接、阶段的对应关系。保证网络等待与集合通信等待仍按原区间去重。
- **B3** 明确主导交接的既有评分规则、并列排序和证据来源。主导物理传输与运行时等待最长请求分别展示，禁止互相回填。没有明确设备组 ID 时保留缺失状态，不能将 GPU 编号写成放置组 ID。
- **B4** 在后端 `docs/PD_HANDOFF_DES_CONTRACT.md`、`deploy/web-contract.json` 及报告测试登记字段、单位、适用路径、可选性。原字段保持兼容；如果含义需要变化，新增版本化字段并保留旧定义。字段声明只有接入检查器后才算覆盖。

### 3.2 计量规则

| 用户看到的值 | 权威来源与定义 | 验收约束 |
| --- | --- | --- |
| 交接传输记录数 | `system_summary.pd_disaggregation.handoff_record_count`，命中阶段的 record_count 之和 | 固定样例修复后为 4 / 16。不能用请求数、唯一交接 ID 数或阶段数组长度替代 |
| 就绪事件数 | `handoff_ready_event_count` 与 `runtime-events` 的 `kv_handoff_ready` | 样例均为 2。同一请求等待所有参与 Rank 的块完成，再发一次就绪 |
| 请求 KV 迁移量 | `request_metrics[].kv_bytes_migrated`，字节 | 固定样例每请求 32,768 B，切块前后相同。副本、重试与物理页填充按后端约定另验 |
| 请求交接等待 | `request_metrics[].kv_pd_handoff_wait_ps` | 仅显示后端值。并发块的在途时间不能直接求和，不能与网络等待再次相加 |
| 到达至交接就绪 | `decode_wait_for_handoff_ps`，当前汇总沿用到达至就绪的请求累计区间 | 页面明确起止和累计口径。不得将这一值标为纯网络耗时 |
| 交接延迟及忙碌时间 | `handoff_latency_us` 按既有内存延迟字段汇总，`handoff_busy_time_ps` 为累计忙碌值 | 物理路径的内存延迟可以为零。若需端到端墙钟耗时，由后端新增明确定义的区间值，禁止前端用差值填补 |
| 首 Token 与后续解码 | 引擎 TTFT、TPOT、开始与完成事件 | 该路径首 Token 由 Prefill 产生，交接约束后续 Decode。竞争可能间接影响别的请求，不要求所有请求 TTFT 跨配置相同 |

**历史兼容。** 遇旧报告中就绪数大于零、记录数为零或主导字段缺失，先保留原始值和来源。若有已校验的物理交接证据，标注“该版本的交接汇总未覆盖这些传输”，提供回放入口。仅凭零值不能推断发生迁移或判定错误。没有物理路径证据的旧示例沿用原解释。

<a id="contracts"></a>

## 4. C · 接口与证据约定

**新增字段仍是提案。** 沿用[接口手册](FRONTEND_INTEGRATION_API.md)的 B09、B10、C01、D01、D02，不新增提交路由。优先复用 [OpenAPI](../../bridge/contracts/openapi.json)、[创建请求 Schema](../../bridge/contracts/schemas/create-run-request.schema.json) 和生成客户端，禁止手改生成物。

### 4.1 资源与预检

| 位置 | 需要做的改动 | 失败或回退 |
| --- | --- | --- |
| 后端示例目录 | 从回归输入整理面向用户的 `docs/examples/dense_pd_handoff/`，交付 workload.json、topology.json 和说明。声明合成来源、未校准、仅探索 | 测试夹具不直接作为用户资源。示例与拓扑未一同交付时关闭新入口 |
| [资源目录](../../bridge/services/workload_resources.py) · B09 `GET /api/workload-resources` | 新增 `resource_id=dense_pd_handoff`，kind 为 workload。返回模板摘要和 `pd_profile`，包含布局 ID、两端设备列表、允许的分块上限、默认方式及允许的报告模式 | 资源目录按能力返回，原九项独立可用。缺失、摘要错误、设备引用无效时返回管理端原因，不接受任意文件路径 |
| [工作负载服务](../../bridge/services/workloads.py) · B10 `POST /api/workload-intakes/preview` | 增加 `pd_handoff` 对象。服务端核对布局、分块与预算，返回规范化选项、实际绑定的设备、输入摘要和票据。预检不创建运行 | 换来源、参数、布局、报告模式、账号、工作区、后端版本或 Schema 后旧票据失效 |
| [运行入口](../../bridge/server.py) · C01 `POST /api/runs` | 保留现有 `workload_intake`，使用同一 Idempotency-Key 恢复已受理请求。解析票据后生成实际输入，保存规范化选项及版本 | 不在提交时再收一份可覆盖预检的 PD 参数。过期且未受理时重新预检，不自动创建第二次运行 |
| D01、D02 工件读取 | 复用 `workload-evidence`、`input-runtime-trace`、`metrics`、`execution-replay`、`runtime-events` 和 `request-attribution` | 工件缺失、身份不符、结构不支持分别报告；未核实的记录不参加聚合和跳转 |

**B09 返回的资源扩展示例**，以下仅列新增部分。现有目录项、预检输入、预检响应及其内嵌资源均限制额外字段，需同步修改契约。目录和响应中的资源共用同一份结构定义。资源加载器须显式选择本例的四卡拓扑，避免落入默认 dense_timing 拓扑。

```json
{
  "pd_profile": {
    "layouts": [
      {
        "layout_id": "tp2_to_tp2",
        "prefill_devices": ["gpu0", "gpu1"],
        "decode_devices": ["gpu2", "gpu3"]
      }
    ],
    "default_layout_id": "tp2_to_tp2",
    "default_transfer": "whole",
    "allowed_chunk_bytes": [4096]
  },
  "report_modes": ["full"]
}
```

**B10 预检示例**，尖括号为占位符。首发 `layout_id` 为登记布局，默认整次传输时省略 `chunk_bytes`，禁止用零表达关闭。

```json
{
  "resource_id": "dense_pd_handoff",
  "sha256": "<B09 返回的模板摘要>",
  "pd_handoff": {
    "layout_id": "tp2_to_tp2",
    "chunk_bytes": 4096
  }
}
```

B10 成功后在原响应顶层回传规范化的 `pd_handoff`，在 `resource.pd_profile` 中回传布局目录。浏览器比对布局、分块、资源摘要、Schema 及有效期。未请求的选项被擅自添加、请求值被丢弃或设备列表变化时，不启用提交。预检只检查静态限制，实际运行的事件预算仍由引擎判定。

**C01 提交示例**，维持原有受控工作负载入口。`s1_des_example` 用于现有路由分派，实际执行对象取自票据。

```json
{
  "scenario_id": "s1_des_example",
  "fidelity_policy": "des",
  "gpu_participation_mode": "gpu_free",
  "workload_intake": {
    "preview_id": "<B10 返回的预检 ID>",
    "input_sha256": "<B10 返回的输入摘要>"
  }
}
```

### 4.2 校验、执行与失败处理

1. **受控模板。** 使用后端已验证的 `vllm.0.6.tilesim_pd.v1`、`prefill_decode_separation=true` 与 `disaggregated_serving`。两端设备存在且互斥，显式多 Rank 布局同时校验参与者、Decode 组、TP 与设备容量。首发从模板读取，禁止通过通用手工输入放宽引擎白名单。与旧固定延迟、在线调度、硬件覆盖、恢复计划、任意 Trace 包和算子替换互斥。
2. **参数。** 将 `pd_handoff.chunk_bytes` 映射到 `dense_execution.pd_handoff_chunk_bytes`。后端边界为 1 至 9,007,199,254,740,991 的整数，拒绝布尔值、小数、零、负数、字符串和空值。首发额外限定为目录中的 4096。缺省时保证实际输入省略字段。后续任意值仍受事件预算、资源上限和部署策略限制。
3. **绑定。** 在 `preview → fingerprint → resolve → prepare → publish` 全程携带规范化配置。摘要绑定模板、拓扑、布局、分块、报告模式、后端身份与 Schema。沿用 600 秒有效期和账号、工作区校验。修改参数后旧响应即使晚到也不能重新启用提交。
4. **核验。** 在临时目录物化输入，完整模式沿用 `--web-reports`。比对封装入口与预检的实际配置、设备组和请求身份；核对源版本、CLI 摘要、拓扑、回执和工件身份。在新契约承诺的范围内，发现缺块、重复就绪、摘要不符或先 Decode 后交接，保留诊断并拒绝发布为已验证成功。不得用旧示例静默重跑。
5. **错误定位。** 复用 [RunFailureDetails](../../src/components/RunFailureDetails.vue)。B10 的无效字段走 400 `invalid_workload`，附字段路径。目录变化用 409 `workload_changed`，提交票据过期用 409 `workload_preview_expired`。引擎错误保留原码，例如 `DENSE_PD_CHUNK_EVENT_BUDGET_EXCEEDED` 提示增大分块或关闭分块，`DENSE_PD_RANK_GROUP_MISMATCH` 定位设备组。未识别错误仍显示受控原因，不暴露命令行和服务器路径。

### 4.3 结果数据与旧客户端

建议在 `workload-evidence` 增加可选 `pd_handoff` 摘要，记录已核验的布局、分块上限、执行输入引用和关联工件摘要。大批分块记录留在回放工件，按需读取。若旧解码器拒绝新字段，先发兼容读取端，必要时建立新 Schema 版本并双读，避免破坏原九类资源。

- 回放以 `/fabric/timeline/{index}` 定位。读取 `request_id`、`phase_id`、`resource_annotations` 中的 `pd_handoff_id`、`source_rank_id`、`destination_rank_id`、`bytes` 和 `transfer_purpose`。时间使用 `release_time_ps`、`start_time_ps`、`finish_time_ps`。原注解中的字节可能为十进制字符串，应校验后无损格式化。
- 就绪从 `/events/{index}` 的 `kind=kv_handoff_ready` 和 `event_time_ps` 取值。首发样例每请求一次交接，只有可唯一匹配时才关联。多交接路径要求后端补齐稳定的交接或操作标识，禁止按时间最近或请求名猜测。
- 以运行、请求、交接、源与目的 Rank 分组，块的唯一性由后端需求或阶段标识保证。保留原序号及 JSON Pointer。现有 ID 后缀只用于核查，若需展示字节偏移应由后端显式输出，不依赖解析名称。
- 数字统一走无损 JSON。ps 与 bytes 原值保存，显示可转换为 µs、KiB。图表只做排序、分组和单位换算，性能指标、瓶颈评分与临界路径由仿真后端给出。零、缺失、按模式省略、未覆盖、不适用和版本不支持分别显示。

## 5. D–E · 桌面交互与代码落点

保留当前侧栏、四个实验主标签和唯一运行按钮。常规实验不增加步骤。结果可信度继续放在概览的折叠摘要中，执行页保留整行环节详情，时间轴只放在独立回放页。

### 5.1 新建实验

```text
工作负载与运行策略    请求    拓扑    互联参数

输入来源    [已登记工作负载 ▾]    示例 [物理 PD 分离 · 双 Rank ▾]
设备布局    Prefill  gpu0、gpu1   →   Decode  gpu2、gpu3
KV 交接     (●) 整次传输    ( ) 分块传输    [4 KiB ▾]  仅选分块后显示
说明        所有参与设备的 KV 分块到齐后，才允许继续解码。
预检        [检查输入]   已核对 2 个请求 · 4 台设备 · 合成数据

                                       [运行实验]
```

这是固定样例的布局示意，实际设备、可选值与预检状态由目录及服务返回。默认显示整次传输，分块说明放在就近帮助中。切换来源时保留原普通实验草稿，清除旧票据。预检失败时聚焦第一个问题，历史副本只恢复选项，必须重新预检。

| 页面及模块 | 首发改动 | 验收要点 |
| --- | --- | --- |
| [工作负载表单](../../src/features/run-experiment/WorkloadInputPanel.vue) | 只在 pd_profile 存在时挂载专用表单。预检摘要显示两端布局、整次或分块、数据来源 | 既有示例与任意编辑器互不污染。票据未就绪时运行按钮不可用，显示原因 |
| [运行概览](../../src/views/OverviewView.vue) | 在已有 WorkloadEvidence 的紧凑行标明实际模式，点击定位请求详情 | 没有验证过的实际输入时仅写“配置待核实”。不新增常驻卡片 |
| [执行与资源](../../src/features/execution-inspector/model/build.ts) | KV 详情按请求、交接、Rank 展开。集合通信列表、图表、数量与请求证据链共用一套分类 | 新标记明确排除 KV 迁移。受影响旧记录有证据时单列，证据不足显示“类型未确认”，不能仅靠 collective_id 分类 |
| [性能与瓶颈](../../src/views/MetricsView.vue) | 复用“查看交接与放置归属”。区分物理传输记录、就绪次数、请求等待与到达至就绪，设备取实际配置与回放 | 主导传输与等待最长请求分列。选择请求能定位同一请求的回放。不同单位、不同区间不相加 |
| [执行回放](../../src/features/execution-replay/model/normalize.ts) | 在现有轨道增加“仅看 KV 交接”筛选。默认按请求折叠，可展开 Rank、块、到达时间和就绪事件 | 支持乱序到达，按实际时间展示并列传输，区分最后到达与最长耗时。大量记录按窗口或分页加载 |
| [历史与副本](../../bridge/services/shared_history.py) | 个人副本先提供受控资源 ID、布局、分块及报告模式的专用恢复路径。全部记录按共享权限独立评审 | 当前通用复制路径排除 workload，不能直接复用。资源已变更时提示重选；不能跨账号复制票据、原始报告或日志 |
| [运行证据](../../src/features/run-evidence/WorkloadEvidence.vue)与导出 | 保留输入、请求指标、实际传输与就绪记录的来源链接。导出同步版本、单位和适用范围 | 历史、原始证据、页面、助手和导出的值一致。旧运行不按当前版本回填或改写 |

### 5.2 开发边界

- [报告模型](../../src/contracts/report-model.ts)、[工件目录](../../src/lib/api/artifacts.ts) 与 [页面可用性](../../src/features/result-surface/useResultPageAccess.ts) 共同处理缺失和版本差异。跨页面共享分类通过功能模块的公开入口导出，视图只编排。
- 表单依赖、编辑状态与预检失效由实验模块负责。TanStack Query 缓存按账号、工作区、后端、修订、资源或运行身份和工件摘要隔离。Pinia 只保存交互状态，刷新恢复依靠运行 ID 与已归档输入。
- 交接详情链接沿用 `run` 和 `evidence_request`，同时核对工件摘要。切换运行清除失效选择，语言或主题变化保留同一请求。后退、刷新、缺失目标和权限不足均应给可理解的结果。

## 6. F · 让 5176 识别新增能力

[当前发布检查](../../deploy/manager/release_record.py)会比较 CLI、运行能力、样例字段以及登记资源结果。现有字段声明的类型核对集中在 `metrics.request_metrics[]`，无法覆盖工作负载内部参数和跨工件计量关系。需要同时修改声明、执行探针与检查器。

| 工作项 | 修改位置和交付物 | 通过条件 |
| --- | --- | --- |
| F1 · 资源依赖 | [可用性检查](../../bridge/services/workloads.py)、[资源筛选](../../bridge/services/workload_resources.py)、后端打包清单 | #103 后实际导入 `scripts/cpu_process.py` 与 `scripts/client_stream.py`。检查真实导入和隔离运行。旧版本按对应脚本依赖探测，解除新版本对旧 `tools/validation/stream_delivery.py` 包装文件的单独依赖 |
| F2 · 声明差异 | 后端声明可选能力、合法范围、报告模式与聚合语义版本。在管理器显式解析新增部分，版本化或用独立声明，兼容旧格式 | 只改工作负载参数、未改 CLI 时也能列出差异。证据不完整时标为待审阅，不显示已覆盖 |
| F3 · 真实探针 | [smoke.py](../../deploy/manager/smoke.py) 增加独立的物理 PD 场景，覆盖单 Rank、双 Rank、4 KiB 分块。执行预检、提交适配、报告归档和结果一致性检查 | 保留原两个基础场景和九个资源。新资源启用后合计十个；旧包无需伪造新资源通过。报告按样例记录检查明细和版本 |
| F4 · 审阅闭环 | [发布判定](../../deploy/manager/release_record.py)、[审阅记录](../../deploy/manager/control.py) 与管理页 | 分开展示“现有路径兼容”“新增功能覆盖”“待处理审阅”。保留 #11 原记录，用复现、关联 PR、目标版本和复测结果登记后续处理 |

**新旧版本并存。** 当前 smoke 遍历全部登记项，管理器会对返回的任一未通过项判失败。先把原九项必测集合与新版本的条件探针分开。由发布策略和上次已启用能力共同决定是否必测，禁止仅依赖候选版本自报。新能力关闭时记录“未启用”，不要把它伪装为一次成功测试。启用后即使候选目录丢失该项也必须报错。

**发布策略。** 已启用的必需能力失效、声明与结果矛盾、跨用户可见、错误成功归档或原场景回归时阻止发布。新能力尚未启用且只缺前端支持时保留待审阅，允许原路径继续工作。关闭新功能与修复现有错误分别处理。不能通过删除必测项或将未执行写成通过来解除阻塞。

## 7. G–I · 独立扩展

### G1 · 多种设备布局与分块大小

首发后增加单 Rank、双 Rank 和通过预算验收的自定义正整数字节值，设备组只取登记拓扑允许的布局。联动核对组大小、TP、设备复用、KV 容量及模型限制。界面可以用 KiB 显示，提交始终传整数字节。非整除尾块、整次迁移小于上限和并行计划的副本复制分别验证。后端没有发布相应能力的布局继续隐藏。

### G2 · 内置助手和外部 Skill

- 首发 F 同步帮助与解释词条。助手可解释当前已打开运行的统计边界，未开放的写操作只提供工作台入口。对结果的陈述要带运行 ID、来源和单位。
- 扩展 [浏览器工具](../../src/lib/api/browser-assistant-tools.ts)、[直接仿真](../../bridge/services/direct_simulation.py)、[CLI 能力说明](../contracts/TILESIM_CAPABILITY_LIST.md) 前，逐项区分网页可编辑、助手可提议、已绑定 CLI 可提交和匿名直接运行。现有匿名直接运行仍只接受原两种合成场景。
- 已绑定工具如支持新工作负载，复用相同的目录、预检、幂等和权限。同步源契约、生成目录、Skill 示例、错误指引、普通包和 Windows 自带运行时包。输入过期、未绑定、跨账号及能力关闭均应给出一致说明，不扩大匿名权限。
- 对同一份报告分别检查网页、导出、助手和 CLI。两种模式记录数可不同，字节与就绪次数应符合固定样本。禁止宣称分块必然更快，禁止把合成结果描述为真实硬件校准。

### H · 精简报告单独交付

**可行性验证。** 本次使用同版 `dense_timing` 合成输入，分别在临时目录执行完整和精简模式，两个进程均成功，每组 1 个请求。精简模式仍产出 `run.stdout`、`metrics.json`、`validation.json`、`runtime.json` 和回执，但未输出尾因果链、执行封套、回放、逐请求归因及三份额外运行时报告。仅验证了脚本产物，网页精简归档尚未实现。

| 项目 | 实施决策 |
| --- | --- |
| 适用条件 | 首批仅开放原始 dense_timing 登记模板。默认 full。暂不与物理 PD、显式资源 Trace、硬件覆盖、恢复、流式交付、在线策略或算子替换组合 |
| 契约 | B09 返回允许模式，B10 可选 `report_mode=full` 或 `request_metrics_only`，省略等同 full。预检摘要、票据、元数据、复制和幂等都绑定该值。C01 保留票据形式 |
| 命令 | [执行脚本](https://github.com/lqf0624/tileSim/blob/1b4f11d762e8c40153a2799a125d46f1cc1fdfea/scripts/run_workload.py#L72) 禁止精简与 `--web-reports` 同用。完整模式沿用原参数，精简模式在配置写 `request_metrics_only=true`，移除 `--web-reports`。不向 CLI 请求互斥的尾报告、归因、执行封套和运行绑定 DES 证据 |
| 归档 | [workloads.py](../../bridge/services/workloads.py) 的 prepare、publish 及 [execution.py](../../bridge/services/execution.py) 按模式建立必需文件白名单。精简核对回执 `resource_evidence=request_metrics_only`，保留主报告、输入、验证、请求指标、运行时事件与工作负载证据。内部回执不直接公开 |
| 阅读 | 新建实验提交摘要选择报告范围。概览标记“仅请求指标”。按实际清单显示可用页面，缺少详细工件的区域解释原因并提供“新建完整实验副本”。旧记录未带模式时保留原语义，禁止由缺文件推断精简 |
| 验收 | 同一固定样例的请求身份、完成数和共有指标一致。精简模式不请求清单外文件；删除任一必需工件必须报错。`compact_device_coverage` 另做适用性检查后才启用 |

### I · 依赖环境决定的能力

`--sue-wave-out` 只有在构建、实际 Worker、样例波形、体积与访问权限均验收后，才在现有回放页提供按需查看。当前部署未开启内嵌 SystemC 构建。真实 GPU、ASTRA、Verilator 和真实测量校准分别以独立探测与实测证据为准。保持关闭不影响本批 CPU 合成实验。

## 8. 验收矩阵

下表是交付前**待执行**的测试要求。前述隔离实测只用于建立基线。每个用例记录提交、构建、输入摘要、命令或测试名、预期、实得、状态和证据路径。

| 编号 | 输入或操作 | 必须观察到的结果 | 负责方 |
| --- | --- | --- | --- |
| T01 | 原普通推理、旧 PD、现有九种资源 | 原有入口、请求完成、报告读取、缺失状态与权限不退化 | Bridge、5176 |
| T02 | 两请求、双 Rank，缺省与 4096 B | 4 / 16 条物理记录，均 65,536 B、两次就绪；汇总与独立回放核对一致 | 后端 |
| T03 | 单次 16,384 B，上限 6,000 B | 6,000、6,000、4,384 B。无空块、重叠或漏传，物理页在最后一块完成后统一提交 | 后端 |
| T04 | 乱序完成、慢 Rank、重复反馈、在途恢复 | 同一请求所有参与者完成后仅就绪一次，Decode 不早于就绪；快照恢复不重算已提交的迁移 | 后端 |
| T05 | 单输出 Token、非 PD 迁移、普通集合通信、源端副本复制 | 单 Token 无交接，其他操作按分类分别计量；不把复制重复计入迁移量 | 后端 |
| T06 | 0、负数、小数、布尔、超安全范围、错误设备组、事件预算超限 | 参数错误尽早定位，后端预算错误有原码和建议。不能以默认值悄悄运行 | Bridge、Web |
| T07 | 改参数后旧预检迟到、过期、重启、换账号、换工作区、版本变化 | 旧票据不能用于新运行。重复提交或断流恢复最多产生一个已受理运行 | Bridge、Web |
| T08 | 旧汇总为零、有物理证据、无报告、未知 Schema、超大整数 | 历史值不改写，清楚标注范围。零与缺失可区分，原始证据无损可定位 | Web |
| T09 | 请求切换、跨页跳转、刷新、后退、工件摘要不符 | 定位同一运行与请求；摘要不符时拒绝绑定并显示原因，不误指另一块 | Web |
| T10 | 历史副本、资源变更、其他账号查看、失败记录 | 只复制允许的配置，需重新预检，无凭据与私有工件泄露，不触发自动运行 | Bridge、Web |
| T11 | 1100×900、1440×900、1920×1080，中文与英文、浅色与深色 | 首屏关键数据可见，无页面级横向溢出。键盘可展开和返回，助手开关不遮挡提交，保留关键截图 | Web |
| T12 | 新增工作负载字段但 CLI 不变、删除新脚本、伪造零计数、同版复检 | 发现声明差异或探针失败，原审阅不会被同版检查消除。已启用能力损坏时阻断 | 5176 |
| T13 | 精简、完整、缺失必需文件、冲突输入及旧记录 | 精简可重开且可生成完整副本；归档缺损不会被报告模式掩盖 | Bridge、Web |
| T14 | 网页、助手、Skill、导出读取同一次运行 | 数字、范围、来源与失败解释一致；未授权工具不提交，匿名能力保持原边界 | 工具、测试 |

### 测试入口

- **仿真后端**　优先复跑 `TileSimKVCacheStateMachineTest`、`TileSimPdHandoffTest`、`TileSimKVMultirankPdTest`、`TileSimDensePdSnapshotTest`，补充指标序列化、网络等待归因与 Canonical 输入校验。候选发布运行全量 CTest，按候选版本清单核对，不把 180 固定成上限。
- **Bridge 与管理站**　在隔离环境运行 [服务测试](../../bridge/test_server.py)、[多用户测试](../../bridge/test_multiuser.py) 与 [管理器测试](../../deploy/manager/test_release_record.py)，增加新资源的真实 CLI 往返及负例。不要在用户数据库做测试写入。
- **Web**　依据 [仓库门禁](../../AGENTS.md) 运行契约生成与漂移检查、文档、依赖、类型、Vitest、ESLint、格式和生产构建。改动 CLI 时另跑 `pnpm cli:check`、`pnpm test:cli`。桌面端在 [dashboard.spec.js](../../tests/e2e/dashboard.spec.js) 增加受控场景，全量 Playwright 单独运行。记录通过、失败、跳过和未执行，不能用受控响应替代真实部署验收。

## 9. 发布、回退和交接

| 步骤 | 放行条件 | 不满足时 |
| --- | --- | --- |
| 1. 上线前 | 记录两个 main、在服构建、Schema、能力摘要、可恢复版本。确认自动部署队列、空闲窗口及备份。5176 先能识别新旧声明 | 暂停切换，完成差异复核 |
| 2. 后端候选 | B 通过全量测试，与旧 Web 运行原两场景、九资源及独立 PD 探针 | 保持原后端服务，保存失败记录 |
| 3. 兼容读取 | Bridge 和 Web 能读取新旧证据。新资源默认关闭，原入口不变。确认已发布历史可重开 | 关闭新提交，回退至兼容读取版本 |
| 4. 限定试用 | 用专用测试工作区完成两模式提交、刷新、结果定位与副本。复核服务健康、摘要、权限及关键指标 | 关闭 PD 新入口，保留报告读取和诊断。禁止将未验证结果用于比较 |
| 5. 正式开放 | F 验收通过，新站十项资源可用，5176 检查和原变更审阅各自有记录。签收人核对监测数据 | 影响已有场景时按[个人版发布手册](../deployment/PERSONAL_RELEASE.md)回退已验证应用组合，保留用户库和历史工件 |
| 6. 后续扩展 | G、H、I 每项独立开关、样本、测试、版本和验收记录 | 单独关闭出错功能，不连带停用普通实验 |

**建议跟踪项**　发布后首个工作日核查物理 PD 预检失败原因、提交成功率、汇总与回放不一致次数、工件校验失败及历史重开情况。只记录聚合状态与可追溯的受控标识。发生跨账号访问、错绑报告、重复创建运行或已验证样本计量失配，立即关闭对应写入并复查。

### 每批签收单

- [ ] 负责人、关联 PR、前后端提交、Schema 修订、部署任务、能力开关及上一可恢复版本已登记。
- [ ] 对应 T 编号有可复跑样本与结果。失败、跳过及未执行项逐项说明影响。
- [ ] 接口手册、帮助、错误文案和工具说明已同步。未启用能力没有出现在可提交选项中。
- [ ] 验证历史记录可读、跨账号隔离、回退可用，5176 原始审阅与当前版本检查均可追溯。
- [ ] 仅将已验收范围写入[交接记录](../AI_HANDOFF.md)，保留未完成事项和后续负责人。
