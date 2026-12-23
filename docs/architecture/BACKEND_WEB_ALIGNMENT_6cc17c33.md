# 5175 后端与前端功能对齐清单

## 先做什么

建议先修正结果解读和跨版本对比，再开放按通信域配置的网络竞争与故障，随后接入统一工作负载和在线请求分析。当前工作台能完成常规仿真。最大的风险是同一组输入在不同版本下输出不同，用户却可能把差异归因于自己的调参。

| 顺序 | 范围 | 交付标准 |
| --- | --- | --- |
| P0 · 01–04 | 结果解释、历史对比、发布校验 | 旧报告能读，新字段解释正确，跨版本比较有明确提示 |
| P1 · 05–12 | 互联、工作负载、成本与在线服务 | 用户能配置新能力、知道参数是否生效、能回到证据 |
| P2 · 13–17 | 高级执行、故障恢复、助手与 Skill | 能力按实际支持范围开放，各入口使用同一口径 |
| 条件开放 · 18–20 | 外部模拟器、校准、研究工具 | 先确认依赖、适用范围和数据授权，再决定是否产品化 |

编号是建议实施顺序。状态分为“已部分支持”“接入缺失”“部署阻塞”和“条件开放”。下列勾选框表示待验收事项。后端已有某个脚本不等于 5175 已支持，也不意味着要给每个内部优化增加开关。

## 核对范围

- 后端以 [原生产版本到本次上线的 80 个提交](https://github.com/lqf0624/tileSim/compare/acae08901fdae63678cfb1fb8cc73c49edb9444f...6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f) 为范围，含合并和文档提交。最后的 [PR #100](https://github.com/lqf0624/tileSim/pull/100) 只改 README。实际比较使用两个部署归档，未用落后的本地后端 main 代替线上代码。
- 5175 为个人工作区版，Web 以 `d4678ea` 的工作树构建，数据库 v7。线上 Bridge 的 server、execution、validation、personal 四个文件与本地 SHA-256 一致。核对了编译后的 JS、Vue 源码、Bridge 校验与 CLI 调用、Skill 和助手工具，未逐个页面进行浏览器回归。
- 现有路径为 [场景注册](../../bridge/server.py) → [请求校验](../../bridge/contracts/run_request.py) → [生成 CLI 参数与落盘](../../bridge/services/execution.py) → [报告与工件校验](../../bridge/repositories/runs.py) → Vue。个人版还要经过 [路由白名单](../../bridge/api/personal.py)。桌面版或开发环境中的能力不能直接算作 5175 已开放。
- 已有基础包括 6 个注册场景、三类引擎的受限语义配置、拓扑编辑、Trace 包检查、算子策略、TileLang、执行分区、指标、尾因果链、网络区间及回放。场景注册数不代表六个场景的所有组合都已验收。Skill 同步直跑只开放内置推理和 PD 分离两个场景。助手当前可对四项摘要指标作图。

## 实测证据

在无网络临时环境挂载线上 Bridge 与两版程序，按场景固定相同运行 ID 和输入，走 DES 执行函数，未写生产用户库。Dense 使用示例工作负载和拓扑，显式请求归因。数值直接来自 `metrics.summary.throughput_requests_per_second`，单位为请求/秒。

| 场景 | 两版一致的运行输入 / 拓扑 SHA-256 前 16 位 | 旧版 acae0890 | 新版 6cc17c33 | 观察 |
| --- | --- | ---: | ---: | --- |
| 内置推理 `s1_des_example` | `a0033c924862277a` / `8681600533187954` | 142.66 | 213.24 | 3 个请求完成 |
| PD 分离 `pd_disaggregation_example` | `e3a1aeb24205e276` / `82a47ec1ee3a2e69` | 9832.98 | 10153.31 | 4 个请求完成 |
| Dense `dense_des_package` | `77982fdf87b3fa7b` / `d949890d16a2e079` | 14.18 | 14.18 | 1 个请求完成 |

以上是相同输入的仿真预测差异。尚未通过逐提交回放定位各项变化的原因，不能据此宣称实机加速。正常运行时 Bridge 会把运行 ID 绑定到拓扑，直接比较原始文件摘要可能混入运行标识差异。应同时保留原始证据摘要和单独的可比参数快照。

## P0 · 先保证结论可信

- [ ] **01 · 请求级网络等待与背压（已部分支持，Bridge 契约与前端）。** [指标页](../../src/views/MetricsView.vue) 将总网络等待与 backpressure 并列，[覆盖表](../../src/features/report-coverage/model/metrics.ts) 也分别列出。新报告的 `network_backpressure_is_alias` 为真时两者指向同一段等待，不能作为两份开销或拥塞证明。新推理示例首个 Decode 请求两项均为 7,912,381,952 ps。保留独立的系统级 `max_fabric_backpressure_delay_us`。在 [指标 schema](../../bridge/contracts/schemas/metrics-report.schema.json) 和 [展示类型](../../src/contracts/report-model.ts) 声明可选别名标志，生成客户端。验收覆盖 true、false 和旧版缺字段，缺字段不得凭数值相同推断别名。
- [ ] **02 · 集合与非集合通信重叠（新增字段未展示，前端为主）。** 增加 `noncollective_network_wait_ps`、`network_wait_overlap_ps`，与 `collective_wait_ps`、`network_wait_ps` 同屏。复用[现有网络区间](../../src/features/report-coverage/model/tail.ts)和请求归因详情。验收使用总计 8、集合 6、非集合 4、重叠 2 微秒的夹具，页面照录后端总值，重叠有说明，不重新加总。旧记录缺字段显示未提供，0 仍显示 0。时间、字节和计数保留 64 位精度。依据见[网络等待契约](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/NETWORK_WAIT_ATTRIBUTION_CONTRACT.md)。
- [ ] **03 · 跨版本历史对比（已部分支持，记录与对比页）。** 网页运行和新 Skill 同步已有 `backend_identity` 元数据，旧导入可能缺失。[对比组件](../../src/components/ComparisonPanel.vue) 现有来源与证据级别说明，但指标优劣着色未按后端版本区分。贯通历史列表、详情、对比、导出、[CLI 摘要](../../tools/tilesim-cli/run-summary.mjs)和助手。并排展示各次实际运行的提交、CLI 摘要、场景、参数差异、来源、请求及实际保真度、报告模式和样本数。跨版本仍可看原值和差异，改用中性标记，不自动归功于调参。版本未知时不得用当前服务器版本回填。以上三组数据、同版调参、旧 Skill 导入各验一遍。
- [ ] **04 · 发布兼容性与结果缺失状态（已部分支持，部署与契约）。** [自动发布烟测](../../deploy/manager/smoke.py) 已验证两类直跑、文件摘要和 JSON，可补充网页标准执行、Dense、算子、包输入、空网络和可选 DES 证据。当前请求指标允许额外字段，新字段能随 JSON 通过而页面未消费。用真实报告对照 schema、生成类型和渲染夹具，新增未知可选字段生成待审清单，缺必需字段或已知语义冲突才阻断。回归旧报告、精简、缺失、校验拒绝及真实零值，禁止把可选文件缺失一概判成运行失败。

## P1 · 让新建实验能用到新能力

### 互联参数可以先独立交付

- [ ] **05 · 按域选择竞争范围（接入缺失，Bridge 与拓扑编辑器）。** [参数校验](../../bridge/contracts/validation.py) 当前仅接收带宽、时延、排队系数和超卖系数。实测在模板的首个模块绑定增加 `contention_scope` 即被拒绝。复用[通信域编辑](../../src/features/run-experiment/DomainInventoryForm.vue)和[拓扑图](../../src/features/run-experiment/TopologyGraphEditor.vue)，按域展示“全域共享 / 按链路方向 / 按端点收发端口”，分别绑定 `domain`、`directed_link`、`endpoint_port`。底层写入 `module_bindings[].override_params`，多域共享同一绑定时提示影响范围或拆分绑定。默认保留原行为。仅未绑定校准 Profile 的通用 DES、已展开点对点需求可用后两项。实测只改内置模板的通用 Scale-Up DES 时三者均运行成功，该样例吞吐相同。对分析模型域同时设置时 CLI 拒绝并返回 `ROUTED_CONTENTION_REQUIRES_UNPROFILED_GENERIC_DES`。验收另用共享与独立路径对照证明实际生效。
- [ ] **06 · 链路故障与恢复（接入缺失，Bridge、编辑器和回放）。** 在线或节点属性内提供静态断链 `disabled_link_id`、端点离线 `offline_endpoint`，临时中断使用 `outage_link_id` 加起止时间和超时。三种目标字段均已实测被 Bridge 拒绝。目标从拓扑选取，皮秒使用无损十进制字符串，限制一个中断区间。验收覆盖替代路由、`route_unavailable`、暂停续传、`link_outage_timeout` 和重复完成检查。回放只呈现后端提供的区间，缺少明细时只显示配置和执行结论。依据见[链路竞争与故障](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/ROUTED_CONTENTION.zh.md)。
- [ ] **07 · 让互联参数能解释实际生效值（已部分支持，前端与提交适配）。** 区分模块绑定的默认值、域与物理链路。现有快捷倍率或带宽时延覆盖会同时改绑定与匹配链路，专业编辑则保留逐条输入。提交前给出“选择域 → 受影响链路 → 生效值与来源”的预览，提示精细竞争与排队附加项可能同时计时。共享同一底层值的表单只有一处写入。验收使用两域、异构带宽、重名或悬空引用、保存再加载、复制实验与预览后实际输入比对。

### 统一工作负载与结果解释

- [ ] **08 · 发布包可复现执行（部署阻塞，后端先改）。** [统一脚本](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/scripts/run_workload.py#L233) 取 `git rev-parse HEAD` 写入 `source_head`。生产归档无 `.git`。在隔离环境用 `workload` 和 `request_metrics_only=true` 分别跑 `tilelang_model/workload.json`、`dense_timing/workload.json`，均生成 metrics 和多层消费账本，随后 Git 子进程退出 128，脚本退出 1，缺少最终 `intake_report.json`。建议发布态读取受信任的 `verified-backend.json`，核对源码与实际 CLI 摘要，开发态保留 Git。验收无 Git 环境可生成最终报告，伪造或不一致版本须拒绝。当前常规网页走 CLI 直调，不受这个脚本问题影响。
- [ ] **09 · 统一输入向导（接入缺失，依赖 08）。** 现有示例、自定义合成输入、包检查保留。新增来源选择与预检，分批接入 `workload`、`synthetic`、`package`、`canonical`、`empirical` 五种脚本输入。前端只传工作区资源 ID，服务端解析文件、限制体积和耗时，禁止任意服务器路径。区分请求生成、已给定批次重放与引擎动态组批，说明物理运行身份、采样来源和哪些字段可编辑。验收覆盖来源不符、重复请求 ID、包摘要变化、越权、角色未命中和重放身份保持。入口参考 [实验页](../../src/views/ExperimentView.vue)、[Trace 包面板](../../src/features/run-experiment/TracePackageInputPanel.vue)。
- [ ] **10 · 实际执行与参数命中（接入缺失，依赖 09）。** 在结果首页加“实际执行了什么”，接入 `intake_report.json`、`multilevel_consumption.json` 及适用的资源证据。展示 `execution.path`、`batch_source`、引擎语义是否应用、分阶段调用、实际求解粒度、成本命中、输入角色与实际消费次数。六类请求、批次、迭代、分片执行、KV、网络流可下钻。只有聚合代理时不得据此解释矩阵切分收益。报告先加入 Bridge 工件白名单、摘要和归属校验，避免把内部命令与绝对路径直接交给浏览器。验收用动态组批、固定重放、代理路径和必需角色零命中四种样本。依据见[执行证据生成](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/scripts/execution_evidence.py)。
- [ ] **11 · 引擎与客户端双时间线（接入缺失，依赖 09）。** [运行策略页](../../src/features/run-experiment/RuntimePolicyForm.vue) 可增加可选接入与交付配置，区分串行准备、整批提交、限时交接及异步客户端。结果页用两条轨道标注请求到达、准备完成、引擎接收、首次调度、首 Token、首个可见文本和末次交付。客户端投影读取 `client_delivery.json`，区分观测、预测和缺失。比较 TTFT、TPOT、端到端时延时要求口径匹配，单输出没有有效 TPOT 样本，空文本不补零。验收首 Token 早于首文本、同时到达但先后未知和只提供引擎结果。参考[接入窗口](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/FRONTEND_HANDOFF.zh.md)、[在线时钟](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/ONLINE_SERVICE_CLOCKS.zh.md)。
- [ ] **12 · 突发、KV 压力和混批（已部分支持，依赖 09–11）。** 保留现有批大小、活跃请求数、页大小和水位。补充突发总请求、每轮 token 预算、接入窗口、增量分配与重算，结果按实际批成员显示 Prefill、Decode、混批返回、驱逐、重算和停顿。区分并发量、引擎名额和 KV 页预算。对增量在线 Dense 策略禁用不兼容的共享前缀、滑窗、显式重放和 PD。验收分别只改变请求规模、名额、KV 页数，核对批次和输出守恒，不在浏览器推算丢失的时间段。参考[突发容量](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/BURST_CAPACITY.zh.md)。

## P2 · 面向高级实验与助手

- [ ] **13 · 硬件和并行成本（已部分支持）。** 基于现有设备与参与者编辑器接入[硬件目录与自定义参数](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/scripts/gpu_inventory.py)。同时列出精度、可用显存、保留量、布局、TP/EP/PP/副本分组、MoE 路由偏斜和实际命中。把固定布局和动态选择分开。验收不匹配精度、设备数量、跨组引用、慢 Rank 及用户声明参数，后者标为未验证。只有后端确实返回分片、专家或成本证据时才展开。
- [ ] **14 · 算子分层访存（接入缺失）。** 在[算子编辑页](../../src/features/kernel-authoring/OperatorAuthoringPanel.vue)和[算子校验](../../bridge/services/operator_execution.py)接入 `layered_memory_timing_enabled` 与每个算子的 `strategy.layered_memory`。区分冷/热缓存、配置存在与实际启用。对照同一输入开关前后，核对操作证据 `kernel_memory_timing` 和 `kernel_cache_state`。没有表的算子保留原策略。独立流量表生成工具需另行打包或预导入已校验的表。[后端算子契约](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/KERNEL_EXECUTION_CONTRACT.zh.md)
- [ ] **15 · 抢占重算与热备接管（接入缺失）。** 与 06 的物理断链分开。按请求编辑 `runtime_interruptions` 和 `rank_failover`，限制在已提交调用边界，校验同型且独立的备用设备、权重预装、检测、重试与超时。回放关联整个受影响的张量并行组。验收成功接管、超时、非法设备、重算无重复输出和不兼容 PD 组合。[运行恢复契约](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/RUNTIME_RECOVERY_DES_CONTRACT.md)
- [ ] **16 · 精简报告和大实验（接入缺失）。** 现有执行路径固定请求尾报告和执行封套，CLI 明确禁止与 `--request-metrics-only on` 同时启用。新增“完整证据 / 仅请求指标”，适用时提供 `compact_device_coverage`。按模式构建参数和必需工件清单，界面解释未采集范围，允许复制为详细运行。验收精简模式完成、无尾报告仍可看指标、归因入口说明原因、无证据不能写成零成本。保持直跑资源限制，长任务应走受控异步队列。
- [ ] **17 · Skill 和内置助手同步（已部分支持，随各阶段交付）。** [直跑入口](../../bridge/services/direct_simulation.py) 仅限两个场景、合成输入和选定报告，当前超时 60 秒、返回上限 16 MiB。[同步归档](../../bridge/services/skill_sync.py) 另有白名单，旧导入可能省略指标。[助手图表](../../src/lib/api/assistant-types.ts) 当前支持端到端时延、吞吐、完成事件和网络记录数。新增有证据的 TTFT/TPOT 分位数、等待拆解、版本与时间口径提示。实验提议、网页输入、安装包参考和 CLI 共享能力定义，保留单按钮下载。验收同一次运行在网页、Skill、助手和导出中数值及单位相同，不能越过场景或证据限制。

## 条件开放 · 暂不放入常规新建实验

- [ ] **18 · 外部网络模块。** 区分现有原生模块与 `sue_systemc_scale_up`。线上归档的 `third_party/SUE-Sim` 为空，未验证另行安装的模拟器。需在服务器确认可执行文件、协议 `sue.scale_up.v1`、单跳单交换机、端点与交换机卸载约束、超时与错误回传。未通过探测只显示“未配置”及原因，禁止静默降级。UE-Sim、真实 GPU、ASTRA 和局部 Cycle 各自检查依赖，不根据仓库目录名开放。[SUE 接口](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/SUE_SYSTEMC_SCALE_UP_V1.zh.md)
- [ ] **19 · 真实 Trace 和保真度验证。** 区分 [vLLM 采集与预测工具](https://github.com/lqf0624/tileSim/tree/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/trace_gen/vllm_trace)、冻结预测、测量和留出评估。先提供经校验的离线报告导入与只读展示，标出数据来源、样本数、版本、设备、适用场景、指标定义和未覆盖项。验收训练与留出集分离、缺测和不适用状态。不能把合成一致性、历史校准或某个数据集的得分推广成全平台精度。
- [ ] **20 · 多副本加速与通信验证工具。** [隔离副本等价执行](https://github.com/lqf0624/tileSim/blob/6cc17c33aed1cefa80c5d7a57e7bddcec6b5b71f/docs/ISOLATED_REPLICA_SCALE.md) 有固定样例和资源独占前提。若产品化，先提供执行方式、回退原因、实际执行与等价代表事件数，验证共享资源时回到完整 DES。Ring 尾部误差、协议进展、冻结反事实和内部事件回收属于验证或实现细节，除非有稳定输入输出契约，不增加普通用户开关。

## 开发与验收顺序

1. **先改读路径。** 01–04 先用存档报告做测试，补齐指标 schema、生成类型、对比条件和导出。用含重叠、无重叠、旧版缺字段和大于 JavaScript 安全整数的样本覆盖。任何新字段都要能追溯至运行、工件和原始字段路径。
2. **独立发布互联功能。** 05–07 先在后端允许的域内接通。页面、原始 JSON、复制实验、助手提议走同一校验，保留默认示例原有行为。与 08 的部署适配可以并行。
3. **再做新入口。** 08 是 09 的前提。09–12 先跑通一个带执行证据的工作负载，再扩展到其他来源，验证临时目录、身份、工件归属、资源预算和失败清理。避免在 Vue 调用脚本或重新计算仿真值。
4. **按证据开放高级功能。** 13–16 分项交付，17 随每批验收。18–20 只有在部署探测或离线证据可验证时才进入范围。全程保留现有示例、历史运行和单按钮 Skill 下载。

### 复测方法

- 常规执行对照使用部署库的 `artifacts/<提交>`、只读现有 Bridge 和临时状态目录。按场景调用 `materialize_inputs`，以相同运行 ID 和空覆盖生成输入，调用 `execution.execute_run`，检查终态、输入 SHA-256、请求行与指标摘要。Dense 直接使用场景输入并打开请求归因。该检查不等同于完整浏览器点击流程。
- 参数对照以原始内置推理示例通过 `validate_custom_inputs` 为基线，每次只加一个字段。再绕开表单在隔离环境直接向 CLI 传入指定模块配置，核对合法和非法组合。不要对正式用户提交测试实验。
- 统一脚本对照使用 `schema_version=tilesim.workload_input.v1`、`source.kind=workload`、前述两个工作负载和 `docs/examples/dense_timing/topology.json`，每次使用新输出目录。修复后还需核对报告内版本、工件摘要与运行身份。
- 本清单记录核查结果及建议。未修改运行逻辑、远端仓库或已部署服务。高级硬件、热备、客户端交付、真实校准及外部依赖项依据源码或文档评估，未做全组合实跑。
