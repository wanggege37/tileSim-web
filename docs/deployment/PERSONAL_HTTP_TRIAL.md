# TileSim 内网 HTTP 试用记录

2026-12-13 北京时间。依据用户授权，暂停申请证书，停旧站后在原内网端口开放个人版试用。正式 HTTPS 仍按[发布手册](PERSONAL_RELEASE.md)和[路线图](MULTIUSER_SECURITY_AND_DURABLE_STORAGE_ROADMAP_2026-12-13.md)推进。

## 全部记录与匿名直跑

登录后进入[全部记录](http://10.26.65.251:5175/history?scope=all)。站内成员能看到运行名称、代号、状态、来源、时间和场景，并复制可共享合成参数。不要在名称及仿真参数中填写敏感信息。匿名直跑不会分配账号，不保留原始报告。通过现有 `POST /api/public/simulate` 执行会自动入库。使用 `X-TileSim-Mode: validate` 只做检查。绕过服务独立运行的 TileSimCLI、发布管理器离线测试和其他机器的本地实验没有写入通道。此前匿名运行的临时目录已清理，若本机保留完整的旧 Skill 结果，可以按下文导入。

修订 8 新增独立表和索引。升级前排空任务，停止 Bridge，用旧版完成离线备份。用安装所有者在同一部署环境执行新版 `multiuser.py upgrade-sessions`，同时更新健康检查，按当前 `candidate.json` 的 db_revision 核验数据库。迁移保留原账号、会话和运行记录，授权 HTTP 角色写直跑状态、备份角色只读。新版备份包括独立表，可以恢复旧版 v5 归档。若切换失败，在恢复旧服务前将安装修订恢复为原值，保留独立表。新服务启动时将中断的匿名运行标为 incomplete。

## 使用范围

访问 [TileSim 内网试用入口](http://10.26.65.251:5175/)，设置用户名和至少 8 个字符的新临时密码。已有账号可切换至登录。浏览器会提示不安全，**密码、会话、输入和结果均可能被读取或篡改**。不要复用任何其他系统的密码，不要上传敏感数据。HTTP Cookie 不按端口隔离。应用授权无法防止传输途中被截取或冒用。

- 无 OIDC、无共享。个人只能看自己的运行、报告、回放和工件。管理员仅在后台看到全部未删除运行的摘要。未指定任何初始管理员，首位注册者不会自动获得权限。
- 页面会话空闲 30 分钟或累计 8 小时失效。工作区登录仅用于网页账号。
- 单独设置 `TILESIM_HTTP_TRIAL_ORIGIN` 与 `TILESIM_PUBLIC_ORIGIN` 为完全一致的 RFC 1918 IPv4 地址及端口才允许 HTTP。校验 Host 和写请求 Origin。试用会话使用独立的 `tilesim_http_trial` Cookie，限定 HttpOnly、SameSite=Strict 和 /api 路径。默认 HTTPS 仍使用带 Secure 的 `__Host-tilesim`。恢复 HTTPS 时撤掉试用配置，停用试用库和会话，重新初始化独立正式环境。

## 后端 main 自动发布

任务 #10 已更新至 [bf259bc5](https://github.com/lqf0624/tileSim/commit/bf259bc5a0b78c71af9a38f6b3944defb50f7017)。175 项 CTest、两个基础仿真和九项注册工作负载通过。服务器保持 `TILESIM_WITH_SUE_SYSTEMC=OFF`。管理后台的 #8、#10 审阅确认现有工作台兼容，未验收波形输出。

[管理后台](https://10.26.65.251:5176/)独立于 [5175 工作台](http://10.26.65.251:5175/)，只管理 [lqf0624/tileSim 的 main 分支](https://github.com/lqf0624/tileSim/tree/main)。首次上线从 `acae08901fda` 更新到 `04063d2f2c24`，保留原 Web、Bridge、Skill 和业务数据库 v7。组装时沿用现有文件校验值，仅更新后端版本、部署校验脚本和测试基线。以后发布前端也要保留当前后端 SHA、`live/backend.env`、后端清单和配套测试报告。

### 注册工作负载发布检查

[PR #102](https://github.com/lqf0624/tileSim/pull/102) 合入后，任务 #8 自动发布 `e33d040c093d`。从 `6cc17c33aed1` 切换时首次引入六项字段声明并恢复九项工作负载，保留待审差异。任务 #9 使用同一版本重新验证，三项能力和九项工作负载均通过。以后查看变更依据请保留两份任务记录。

5176 的验证与发布任务在隔离目录下只读挂载后端和 Web，保留版本目录名，以便执行脚本核对发布清单与 CLI 摘要。两项基础仿真后，使用在服 Bridge 检查实验预览、互联竞争和工作负载入口，并逐项执行登记资源。任务详情和下载的记录都能查看结果，字段见[接口手册 G](../architecture/FRONTEND_INTEGRATION_API.md)。临时运行不会写入个人历史。

- [验证脚本](../../deploy/manager/smoke.py)从 Bridge 注册表读取应测资源。硬件、在线调度、故障接管采用有明确输入的样例。[发布判定](../../deploy/manager/release_record.py)另行保留九个必需资源 ID，防止资源从注册表消失后被漏检。更新必需集合时同步检查预检参数、报告、页面和测试。
- 缺少依赖或资源、预检或执行失败、报告校验失败均禁止新版本发布。此规则独立于“待审时暂停切换”。旧版本仍可手动回滚或重启，任务保留差异提示。回滚会暂停自动发布。
- 本次管理器文件备份在 `deploy-manager/transactions/workload-checks-cb6cta2x`，未改变数据库结构。回退管理器时先确认队列和事务空闲，停止 worker，恢复备份中的七个文件到 `deploy-manager/app`，再启动 worker。恢复旧管理器后将失去工作负载检查。

### 逐任务发布记录与前端跟进（内网已启用）

本次发布 `awareness-mxyvc8di` 保留后端 `6cc17c33aed1`，Bridge 和两个 Skill 包使用同一新契约 `sha256:321ad15abd0648ce2a137cc90227263f63a56ab4a8c2363db7cf59738aae911f`。任务 #6、#7 分别对应旧、新 Web 的验证，均已通过。旧管理器、管理库冷备和各后端旧产物分别在本次发布目录下的 `old-app`、`manager-db-backup`、`previous-artifacts`。上一个 Web 和运行清单位于 `deploy-manager/transactions/release-web-9xnodeao`。业务备份已完成。若需回退，须成套恢复旧 Web、旧后端清单和配套产物，保留现有业务数据及审阅记录。Windows 节点保留同名发布标识的 relay 备份。

[改造计划](../architecture/BACKEND_RELEASE_FRONTEND_AWARENESS_PLAN.md)和[接口手册 G](../architecture/FRONTEND_INTEGRATION_API.md)说明结果范围与字段。每次任务留存 `deploy-manager/records/<任务号>.json`，验证失败、重试与回滚分别记录。历史任务仅保留原始日志，缺失证据不会补写成已验证。

- 默认自动发布时，新增可选能力或待审变化会出现在任务列表中，验证正常即可继续发布。缺失基线、首次声明及未覆盖的实现变化进入待审。要暂停这类发布，在管理器根目录创建空文件 `enforce-review`。移除该文件后恢复默认策略，已暂停的任务仍需手工重新发起。已知字段冲突和明确要求改造的审阅会停止发布。
- 管理员在任务详情查看提交范围、文件、样例和字段差异。待审项可以直接在已验证的任务上填入功能区、对接任务与依据，确认后点击发布。新任务会复验。绑定包含前后 SHA、在服 Web 文件身份、Bridge 契约及两版对比证据，任何一项变化都会重新计算绑定。不兼容的发布不能手工确认放行。回滚和重启按保留产物校验与仿真流程执行。
- 发布 Web 时可给 `scripts/package_personal.py` 增加 `--coverage <JSON 文件>`。文件只含 `backend_revision`（与打包参数一致的完整 SHA）、`capability_revision`（任务详情下载记录中的 64 位十六进制摘要）、`tasks`（与审阅任务文本精确匹配的数组）、`tests`（通过的测试引用数组）。同一后端与能力版本且任务匹配时，当前需要改造的任务显示为已覆盖。回退到不匹配的组合时重新显示需要改造。该声明只作跟踪，不代替执行测试。
- 上线顺序为备份旧管理器和数据库、暂停自动发布并等待队列清空、更新管理器脚本与页面、在管理器目录执行 `../venv/bin/python -B app/control.py init`、重启管理服务和 worker、更新 Windows relay。worker 启动也会执行幂等建表。保留原账户、证书、队列、已验证产物、日志和记录。旧 relay 可继续发送心跳，完整范围从新 relay 首次同步新提交开始产生。
- 先执行仅验证，确认新记录和审阅权限。5175 需按个人版流程发布同一契约版本的 Web、Bridge、Skill 和后端验证清单。若当前 schema 已变化，先用新 Bridge 重验后端并准备匹配的清单。不得仅修改摘要跳过检查。回退时恢复原管理器、relay 和匹配的 5175 发布包，保留新增表和记录。确认服务与心跳健康后再恢复原自动发布设置。

### 使用与排障

**管理电脑登录**　在当前 Windows 账号桌面双击「TileSim 部署管理」。快捷方式使用本机保存的部署管理凭据，通过指定证书验证 5176 的 HTTPS 连接，再将短期管理会话传给独立 Edge 窗口。密码和会话均不放入 URL。普通浏览器直开原地址仍需处理自签证书并输入管理账号。打开快捷方式会以 admin 登录，因此离开电脑时请锁屏。退出后再次双击可重新登录。

- 安装脚本为 `deploy/manager/install-workstation.ps1`。重装需要本机的管理账号文件、5176 证书、Edge、Python、Node 与 Web 仓库的 Playwright 依赖。安装后使用 `%LOCALAPPDATA%\TileSim\DeploymentAccess\Dashboard` 内的独立启动文件。证书轮换时先核对指纹并更新本机证书副本。
- 服务器 `deploy-manager/workstation-ip` 存在时，每次成功接收同步心跳都会按 SSH 实际来源更新地址。来自该地址的登录免除重试冷却，仍需验证账号密码。共享同一出口地址的设备也会免除冷却。其他地址在 5 分钟内连续失败 8 次后会收到 429 和等待秒数。删除该文件即可停用豁免。管理站不读取浏览器提供的转发地址。

- 服务器使用内网自签证书，初始 SHA-256 指纹为 `4E:E3:C4:2D:B2:46:BE:42:0D:47:88:33:02:E7:82:DA:FB:3B:CF:44:95:46:06:ED:CC:E8:8C:45:52:8B:4A:E5`。核对指纹后再登录，证书到期前由运维更换并分发新指纹。Windows 本机 `%LOCALAPPDATA%\TileSim\DeploymentAccess` 保存证书副本与独立管理账号，目录仅授权当前用户。不要把凭据放进仓库、截图或工单。admin 可操作，viewer 只读。
- 总览显示生产版本、远端版本、同步心跳和服务状态。部署任务展示最近 100 条和每条最后 250 KB 日志，完整日志在服务器 `deploy-manager/logs/<任务号>.log`。查看敏感运行错误需登录服务器查看受限的 systemd 日志。故障仅在页面和日志呈现，未接入外部消息告警。
- 在自动部署设置中暂停或恢复发布。默认检测到新提交后等待 60 秒，编译使用 8 个并行任务，保留最近 10 个已部署版本，额外保护初始版本、当前版本和待发布版本。连续提交会合并到最新版本。遇到分叉或强推回退会暂停，先核对 GitHub 的提交关系。发布失败或中断后同一个提交不会自动重试，修复后点击“发布最新版本”。“仅构建与验证”会复用已构建的相同提交并重验摘要、测试报告和真实仿真。
- 版本管理中回滚到保留版本会暂停自动发布，重新验证并切换后端，保留用户和历史结果。回滚后按需再开启自动发布。重启 Bridge 也要经过验证与备份。操作日志记录账号、时间、任务与结果。

### 同步和服务

服务器无法直接访问 GitHub。当前 Windows 登录用户的计划任务 `TileSim-Main-Relay` 每分钟用 GitHub CLI 读取 main，上传到内网服务器。需要电脑开机、用户保持登录、GitHub CLI 有仓库读取权限、SSH 别名 `tilesim-intranet` 指向部署账号和主机，已验证主机且可非交互连接。休眠、退出或网络异常时同步中断，超过 4 分钟禁止新版本发布，恢复后补查最新提交。可在另一台满足条件的常在线 Windows 节点上运行 `deploy/manager/install-relay.ps1` 迁移任务，迁移后停用旧任务。同步日志位于 `%LOCALAPPDATA%\TileSim\DeploymentRelay\relay.log`。GitHub 登录信息留在同步节点。

服务器根目录为 `~/tilesim-personal/http-trial`。独立的 PostgreSQL 管理库仅使用私有 Unix socket 与 peer 身份认证。Python 服务、原生网页和发布进程位于 `deploy-manager/app`，systemd 用户服务已启用，用户已启用 linger。更新管理代码时同步 `deploy/manager` 中的服务端文件及 `deploy/personal` 的 `check_release.py`、`build_backend.py`、`ctest-baseline.json` 到该目录。先检查队列和事务，空闲时再重启管理服务。业务服务 `tilesim-trial-bridge@live` 的 drop-in 在 app.env 后加载 `live/backend.env`。仅手工加载 app.env 会选到旧后端。

```bash
cd ~/tilesim-personal/http-trial
systemctl --user is-active tilesim-manager-{db,web,worker} tilesim-trial-bridge@live
journalctl --user -u tilesim-manager-worker -n 50 --no-pager
./health.sh
venv/bin/python -B deploy-manager/app/test_manager.py
venv/bin/python -B deploy-manager/app/test_queue.py
```

发布进程核对存档 SHA-256、Git 树和提交标识，在无网络的 bubblewrap 环境构建并运行完整 CTest。要求保留初始 151 项测试、无失败或跳过，随后在隔离环境用线上 Bridge 执行两个真实仿真并核对输出。只有受信任且审查过的代码才应进入 main，发布后 CLI 会在业务服务权限下执行。源码无法重建、测试缺项或与 Bridge 不兼容都将阻止上线。

切换复用业务备份锁，等待仿真和连接空闲，短时返回 HTTP 503，离线备份并核对摘要，然后替换版本、重启 Bridge，验证环境、页面、契约、匿名访问、参数校验和用户、运行、工件数量。失败时自动恢复旧目录和配置。若发现 `deploy-manager/pending`，先查看 worker 日志，排除磁盘、锁或服务故障后由 worker 自动重试恢复，不要手动删除事务、维护标记或旧目录。备份位于 `backups/live`，部署回滚不会还原业务数据库。

首次验证任务 #1 复用了同一 SHA 的 175 项完整构建报告。自动发布 #2 因只读目录跨父目录移动失败而恢复旧服务。修复后通过只读目录往返测试，后台重试 #3 成功。切换前备份为 `20261218T101254Z.RdsIH6NB`。现场验证包含两种账号权限、八项恢复与策略测试、临时表队列测试，以及隔离站的 Skill 同步和助手图表回归。助手模型响应使用模拟数据。下文保留历史记录。

## 助手连接与图表

发布包 `6ef96bf412ca`，上一版位于 `previous-skill-6ef96bf412ca`，切换前离线备份为 `backups/live/20261218T064406Z.PDmGUJHp`。数据库仍为版本 7。账号、运行和工件数量一致，健康检查与线上助手资源比对通过。

个人版将模型连接以 AES-GCM 加密保存在当前浏览器。已登录浏览器通过会话接口取得与站点、账号、工作区和随机盐绑定的加密密钥。服务器不会通过此接口收到供应商 API Key。首次保存时生成状态目录中的 `.assistant-storage-key`。此文件独立于数据库离线备份，更换或丢失后需重新配置。HTTP 页面在传输途中仍可能被篡改，应使用限额测试密钥。共用设备请取消记住，或断开并清空。

## Skill 同步到个人运行记录

[登录下载](http://10.26.65.251:5175/skill)生成每个 Agent 单独使用的安装包，限 30 分钟内绑定一次。接收者在凭证有效期内可以绑定设备，请勿转发给他人。HTTP 试用仍无传输加密，限非敏感数据。公开静态 ZIP 不含凭证。设备私钥在当前系统用户的 `~/.tilesim/devices`，安装包与服务器均不保存私钥。重新安装或卸载后可在下载页撤销旧设备。重置密码或停用账号会删除绑定。设备不进入离线备份，灾后恢复需要重新安装。

已绑定的 `run simulate` 使用设备签名请求 `/api/skill/simulate`。服务器校验签名、时间、站点和单次请求 ID，按设备对应的账号和工作区写入数据库，设备不能读取网页历史。撤销后拒绝提交。只校验不入库。公开临时仿真接口继续兼容未绑定客户端。跨设备历史在[运行记录](http://10.26.65.251:5175/history)查看。要导入旧记录，请让 Agent 查看本机历史后对明确选择的 ID 调用 `run import --run-id <ID>`。导入保留原 ID，来源标记为未验证，重复导入返回 409。旧包缺少原始拓扑时，与拓扑相关的 metrics 文件无法通过引用校验，保留在本机。原始本机文件不改写。

发布包 SHA-256 为 `0703ffc8d44a969aed951baf08b4c92f6bed01787d4c4a4195e913a3d87f2224`。使用 cryptography 46.0.5，停服备份后用 owner 执行 `multiuser.py upgrade-sessions` 将数据库从 6 升至 7。旧版在 `previous-skill-0703ffc8d44a`，旧清单与健康检查在 `deploy-skill-0703ffc8d44a`，切换前离线备份为 `backups/live/20261218T061119Z.8WhEUhho`。健康检查同步更新为版本 7。切换前后原有账号、运行和工件计数一致。回退前需另备份最新状态并核对数据库版本，不能单独切换程序目录。以下为历史记录。

## 新建实验互联参数

[实验页面](http://10.26.65.251:5175/experiment)发布归档 SHA-256 为 `f679db9c3c0a2e9559d50efcfda5b7d11cd663c5e127c72c2f0cb9b69d81e548`。前一版位于 `previous-skill-f679db9c3c0a`，旧清单位于 `deploy-skill-f679db9c3c0a/previous-manifest.json`，离线备份为 `backups/live/20261217T121859Z.B9zVTbML`。Bridge、契约与数据库版本 6 均未变。确认无活动实验后切换，切换前后账号、运行与工件计数一致。

隔离站使用发布包完成实验 `run-20261217-121600-564c0c9b`。将跨机延迟从 4 改为 8 μs 后，预览与提交请求一致，跨机模型和四条跨机链路均为 8 μs，两条机内链路保持 0.8 μs。5175 已核对入口、实验脚本与样式摘要，服务健康检查和公开仿真参数校验通过，匿名读取个人运行列表返回 401。线上未创建测试账号或实验。

## Skill 本机历史与公开下载

[Skill 下载页](http://10.26.65.251:5175/skill)独立加载，直接下载和执行无需账号。新发布归档 SHA-256 为 `2b6090d689daeb43231f15bbed05647383b278eb886af379ec8576403f0a9e2f`。前一版位于 `previous-skill-2b6090d689da`，旧清单位于 `deploy-skill-2b6090d689da/previous-manifest.json`，离线备份为 `backups/live/20261216T165916Z.xkwjRh26`。切换前后账号、运行与工件计数一致。

旧 CLI 授权接口返回 410，已发放的 CLI 凭据不再受理。保留数据库版本 6 和历史表以兼容回滚。网页工作区仍需登录。内网用户可直接下载工具包和执行受限合成仿真。结果和回放默认保存于当前系统用户的 `~/.tilesim/history`，同一用户下各 Agent 按站点共享。升级和卸载不会删除历史。服务器上的旧实验仍在网页查看。以下为历史部署记录。

## 直接仿真

[Skill 页](http://10.26.65.251:5175/skill)发布归档 SHA-256 为 `6891659cfcc05d652a4c07fab86fa4b0a51d701ef505d2ca4f06402e84f4d3a0`。旧版位于 `previous-skill-6891659cfcc0`，旧清单位于 `deploy-skill-6891659cfcc0/previous-manifest.json`，离线备份为 `backups/live/20261216T150853Z.2kUO7W8F`。数据库版本仍为 6。Bridge 契约更新，后端二进制未变。切换前后账号、运行与工件计数相同。

内网试用站的 `/api/public/simulate` 允许能访问本站的客户端直接取合成模板、校验和同步执行。HTTPS 个人版默认关闭，仅显式设置 `TILESIM_DIRECT_SIMULATION=1` 才开放。请求不可携带账号信息。每个进程同时执行一次，CLI 超时 60 秒。JSON 输入最多 256 KiB，选定工件共计最多 16 MiB。自定义合成输入最多 128 个请求、65536 个 prompt 与 decode token、64 台设备和 512 条链路。只支持内置推理和 PD 分离两个场景。执行完清理临时目录。无个人记录，无按 ID 恢复，无自动重试。存入个人工作区、服务端 Trace 包和算子执行沿用个人授权。

隔离站验证了取模板、校验、调参、自定义请求、PD 分离、下载包直接运行和个人权限回归。5175 实测临时 DES 完成 3 个请求，五份报告和回放摘要通过校验。匿名访问个人运行列表、健康详情与安装包下载仍返回 401。

## 单按钮下载更新

[Skill 页](http://10.26.65.251:5175/skill)点击“下载 Skill 包”，将 `tilesim-skill.zip` 发给能读取附件和执行本机命令的 Agent。下载时不需要选择工具或包类型。发布归档 SHA-256 为 `4fb42c88c7cb29df13f40193607e48beab7f6a14b9e0705ab1acf393267a28c0`。站点沿用原 Bridge 和契约，旧发布保存在 `previous-skill-4fb42c88c7cb`，离线备份为 `backups/live/20261216T142625Z.rDFIsJuE`。切换前后账号、运行和工件数量一致。

## 跨 Agent Skill 发布与验收

2026-12-16 北京时间，[个人版入口](http://10.26.65.251:5175/skill)已切换到本地工作树打包的 Web、Bridge、通用工具包和 Windows x64 自带版。下文 12 月 13–14 日的归档摘要和安装指令仅对应早期版本。当时在 Skill 页面选 Agent，下载新包，完整解压后运行安装入口或把包与页面指令交给支持附件和本机命令的 AI。新版安装器会备份并移走旧版。新开对话说“检查 TileSim 可用性”。HTTP 仅用于受信内网的非敏感试用。

| 项目 | 核验结果 |
| --- | --- |
| 发布归档 | `tilesim-personal-skill-upgrade.tar.gz`，SHA-256 为 `8bc6ae63024524a5eb4a5d032e4add8bf655a64d25c29bd678b698b0118bd78c` |
| 契约 | `sha256:ede841e68607b63c273d16c4ae7b627304006c3037e46a18edc60e442b39ffef`。复用已验证的 `acae08901fdae63678cfb1fb8cc73c49edb9444f` 后端和数据库版本 6。核对原 CTest 报告和程序摘要，未重跑 CTest |
| 隔离实例 | 同一归档，临时独立 PostgreSQL、独立状态、35175 入口。Edge 下载、权限区分、真实仿真、报告、4,682,668 字节回放、撤销、账号隔离、人工终端和无标准输入读取仿真摘要均通过。实例已停止 |
| 上线检查 | `/skill` 和主资源返回 200，公开检查就绪，未登录的运行列表、详细健康和两种下载均为 401。服务器两版原始 ZIP 与本地摘要相符。定制包增加站点和安装目标后整体摘要会改变 |
| 回退 | 部署根为 `~/tilesim-personal/http-trial`。旧发布在 `previous-skill-8bc6ae630245`，配套的旧后端清单在 `deploy-skill-8bc6ae630245/previous-manifest.json`。切换前离线备份为 `backups/live/20261215T175033Z.v9DLhCy7`，清单摘要核验通过。切换前后账号、运行、工件数量相同 |

第一次尝试更换只读发布目录时跨父目录移动失败，自动恢复原 Bridge。改为同级目录重命名后成功。回退时沿用维护标记、无活动任务和离线备份检查。停止 Bridge 后在同级目录保留当前发布，换回旧发布及其配套清单，执行运行条件校验，启动 Bridge 并核验旧版后撤下维护标记。数据库结构不变。

## 2026-12-14 恢复 Skill 指南

个人版 [Skill 页面](http://10.26.65.251:5175/skill) 已恢复原版下载按钮、三步入门、分组指南和参数提问生成器。手动配对与撤销在“开始使用”下的“CLI 配对与授权”中。Agent 配对链接直接弹出确认框，仍需用户点击授权。举例和生成的提问会带上本站地址。

本次仅切换前端。发布包为 `guide-1214-v1.tar.gz`，SHA-256 为 `9db1a40efd2294963a43b2ed15b1bbddc639190483f5e918eebeb5e9039f073d`。为支持已打开的页面，在部署目录保留了前一版的 49 个静态资源，并更新文件校验清单。服务器原版目录保留在 `guide-1214-swap/`。Bridge、契约、数据库和工具包未改变，无需重新安装。隔离站用 Edge 验证了 10 个指南入口、下载、手动与 Agent 配对、仿真、撤销和账号隔离。实际入口已核验新页面资源、匿名下载拒绝和服务健康。

## 下载 Skill 与使用 Agent

1. 登录 [Skill 页面](http://10.26.65.251:5175/skill)，点击“下载 Skill 与 CLI”，解压后使用 Node.js 20.3 或更高版本。在可信渠道核对 ZIP 的 SHA-256。HTTP 下载的可执行文件可能被篡改。本次发布的摘要为 `6b921215630a2d9157e9d71466ed5ea787c4cda4f0e6fb8163a2450d10d9fb50`。
2. 在解压目录运行 `node install.mjs --agent codex` 或 `node install.mjs --agent claude`。若本地已有同名 Skill，先备份自定义内容。
3. 新开对话，发送“请用 tilesim-cli 访问 http://10.26.65.251:5175，发起内网 HTTP 配对，授权后列出可用仿真，先不提交实验。”
4. Agent 启动独立 CLI，生成本次任务的配对链接。2 分钟内打开链接，核对账号，明确点击只读或管理授权。只批准本人刚发起的任务。不要把密码、Cookie 或令牌交给 Agent。授权后同一进程可执行命令，最长 10 分钟。可在网页撤销全部 CLI 授权。
5. 默认只读。管理权限可提交、改名、取消和删除本人运行。CLI 无后台、跨用户、共享或服务端 Agent 接口权限。这里只支持能保持交互式子进程的本地 Agent。

手动配对请执行以下命令，填入终端配对码后，回到终端核对账号，逐行输入 `confirm`、`site doctor`、`run list` 和 `exit`。Agent 使用同一命令加 `--agent`，浏览器批准后直接从标准输入逐行读取命令。

```sh
node tilesim-cli/tools/tilesim-cli/tilesim.mjs --base-url http://10.26.65.251:5175 --http-trial auth login
```

试用仅支持显式给出的 RFC 1918 地址和端口，禁止跟随重定向。下载地址为 `GET /api/downloads/tilesim-toolkit.zip`，要求账号 Cookie，未登录返回 401。匿名下载、后台访问和服务器 Agent 服务均未开放。

## 2026-12-13 域名入口与证书进度

[域名入口](http://h1.syscall.cn:5175/)和 `/overview` 仅对内网 GET、HEAD 返回固定 302 至原 IP，不传查询参数。域名下的 API 不代理到 Bridge。Edge 实测首页跳转后返回 200 并显示注册表单，原 IP 未登录运行列表仍返回 401。最新网关副本在本机 `output/personal-20261213/nginx-http-alias.conf`，早于此次修改的运维归档不含该入口。原配置在部署目录 `check-alias.329V8NHn/original.conf`。仅对照回退新增的别名和地址范围判断，先检查是否存在后续修改，再验证配置并平滑重载。

已暂缓 Let’s Encrypt DNS-01，尚未下单或签发。公网和本机 A 记录均为 `10.26.65.251`，权威 DNS 为 DNSPod。需由 `syscall.cn` 管理者确认授权，并配合在公网添加 `_acme-challenge.h1` 的 TXT 记录或委派验证。验证值在发起申请时生成。现有 A 记录不需要改变。签发后域名会进入公开证书透明度日志。

域名 CSR 已生成并核对签名和公钥，服务器密钥留在独立的 `~/tilesim-personal/pki/h1.syscall.cn.Mmxv6MUf/`。本机 `output/personal-20261213/h1.syscall.cn.csr` 的 SHA-256 为 `5e812a8bc7a908e616aadd874462b18ba4865c06ae2a62b33cdb610e2502091a`。本机可访问 ACME 目录，服务器侧解析曾超时。待确认验证渠道、自动续期、HTTPS 隔离验收和回滚后，再移除 HTTP 跳转并切换。

## 已部署内容

- 服务器目录 `~/tilesim-personal/http-trial/`。Web 与 Bridge 位于 `current/`，复用只读 RC1 的后端二进制和输入资源。12 月 13 日归档 `trial-agent-v1.tar.gz` 的 SHA-256 为 `a685d63ec4d504b88b05d491b97b7ff68c93aba7b269cf21fa3ef16f191936e0`。契约版本为 `sha256:2d35ff6034a01375d6dff857a593778d52aa82c2dd7f8a49e46bb7dfa8c64a24`。本机 `output/personal-20261213/` 留存试用包、登录页截图和运维脚本与测试日志归档 `trial-ops.tar.gz`。归档不含数据库密码文件。
- Nginx 仅监听 `10.26.65.251:5175`，按 RFC 1918 来源限制访问，代理到 `127.0.0.1:35177`。未核实上游 NAT 或研究所边界策略。独立 PostgreSQL 17 集群位于 `live/db/`，仅使用私有 Unix socket。库版本 5，工件位于 `live/state/runs/`。HTTP、账号运维、备份分开授权，使用同一系统用户，尚未实现独立主机账号隔离。
- `test/` 隔离实例和 35175 测试端口已停。切换前确认 `live` 零账号、零运行。未导入旧站或验收数据。旧发布 `~/tilesim-web-deploy/releases/hotfix-d7f893c0d93e` 和旧状态 `~/tilesim-web-deploy/runtime` 原地保留，未另做旧状态异机快照。
- 用户级 systemd 已启用 Linger、自启动和进程重启策略。每 5 分钟检查页面、匿名响应、服务、库与目录标记、10 GiB 剩余空间及 26 小时内的备份。异常记录在用户日志，尚无外部告警。未重启整机验证。

## 运维与备份

用已授权的服务器账号执行下列只读检查。账号授权前需另外核实本人及 UUID，按[隔离手册](PERSONAL_BRIDGE_LAB.md)执行。不要打印或外传密码文件。

```bash
cd ~/tilesim-personal/http-trial
systemctl --user is-active tilesim-trial-{db,bridge,web}@live
systemctl --user list-timers 'tilesim-trial-*'
journalctl --user -u tilesim-trial-health.service -u tilesim-trial-backup.service -n 30
( set -a; source live/operator.env; set +a; venv/bin/python -B current/bridge/multiuser.py lookup-account '待核实用户名' )
```

北京时间每日 04:15 尝试短时维护，发现执行中的任务则跳过。停止 Bridge 后分别导出表和已索引工件，核对清单并恢复服务。保留 `backups/live/` 下最近 7 份完整副本。手动执行 `systemctl --user start tilesim-trial-backup.service` 已在空库验证，尚未观察首次定时执行。副本与原数据在同一磁盘，含密码哈希及用户数据，仅限运维访问。磁盘损坏仍可造成全部丢失。尚无独立加密异机备份、正式保留策略、恢复时间或丢失窗口保证。

恢复时选择有 `complete` 的副本，使用可信来源留存的 `digest` 核对清单，按[恢复步骤](PERSONAL_BRIDGE_LAB.md)在全新库和目录运行 `restore-rehearsal`。禁止覆盖运行中的目录。复核账号和工件摘要后再授权管理角色。

## 验收与回滚

| 项目 | 实测及限制 |
| --- | --- |
| 构建 | 原后端二进制摘要一致，重跑 CTest 151/151。OpenAPI、客户端和 CLI 目录已更新。 |
| 前端与终端 | Vitest 首次受 PowerShell 脚本策略影响，测试进程使用 RemoteSigned 复跑 1610 通过、8 跳过。CLI 6 项通过。类型检查、改动前端文件的 ESLint 与 Prettier、契约漂移检查通过。未重跑完整桌面 E2E。 |
| 隔离实例 | PostgreSQL 用例 28 通过、3 跳过，跳过项为 HTTPS CLI、Playwright 子进程与建角色测试。另用 Edge 实测 HTTP 注册、刷新、退出、重新登录、找回编号和 CLI 配对。 |
| 访问控制 | 真实仿真完成。跨账号详情、报告、SSE、工件、回放返回 404。后台提权后可见摘要，仍不能读他人明细。撤销立即使会话失效。 |
| 持久化 | 重启测试库与 Bridge 后核对回放 4,682,668 字节及 SHA-256。离线恢复 3 个测试账号、1 次运行、13 个工件，不恢复会话、CLI 或后台授权。 |
| 实际入口 | 旧 Python 服务收到 TERM 后退出。内网 Edge 实测首页和 /overview 返回 200，未登录会话、运行列表、管理、SSE、工件返回 401，更新后复测未授权 CLI 会话和工具包下载均为 401，配对链接可达登录页。未在上线库写测试账号或运行。 |
| 本地 Agent | 在独立试用端口使用 Edge 下载 ZIP，核对构建摘要，子进程配对后测试只读拒写、管理授权提交真实仿真、报告及回放、网页撤销返回 401、其他用户查询报告返回 404，手动 CLI 也通过。未调用外部模型。 |
| 正式退出条件 | 缺受信域名证书、续期、独立账号与存储、异机调度和外部告警。未执行整机重启或旧站回切。 |

回归测试仅在隔离端口使用 `node scripts/test-personal-agent.mjs http://10.26.65.251:35175 runtime/agent-trial`，会创建测试账号和一次运行。测试需对应版本的本地构建用于比对 ZIP。

本次切换已完成同机离线备份。首次跨目录移动只读发布树失败，自动回退恢复服务，改用同级目录切换成功。退回不开放 CLI 的上一试用版时，先维护、排空任务、备份并停 Bridge，保留 `current/` 和 `verified-backend.json`，成对恢复同级 `previous-http-v1/` 与 `agent-v1/previous-manifest.json` 到原路径。保留新个人版库和工件，验收后解除维护。未实际执行该版本回切。

出现异常先在部署根创建 `live/maintenance`，确认返回 503，排空任务，保留新库和工件。修复后核对回环服务、库标记及匿名响应，再撤除维护文件。需要完全撤回时，停用试用定时器和入口，依次停止 Web、Bridge 和数据库，保留所有目录。优先使用维护页。旧站缺少个人授权，只有明确接受旧站可见性风险并隔离访问后，才可检查 `sha256sum -c legacy.sha256`、确认 5175 空闲，使用 `rollback-legacy.sh` 启动独立旧站。脚本语法和文件校验已验证，未实际回切。切勿将新库或新工件交给旧站。
