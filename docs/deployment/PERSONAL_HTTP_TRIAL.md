# TileSim 内网 HTTP 试用记录

2026-12-13 北京时间。依据用户授权，暂停申请证书，停旧站后在原内网端口开放个人版试用。正式 HTTPS 仍按[发布手册](PERSONAL_RELEASE.md)和[路线图](MULTIUSER_SECURITY_AND_DURABLE_STORAGE_ROADMAP_2026-12-13.md)推进。

## 使用范围

访问 [TileSim 内网试用入口](http://10.26.65.251:5175/)，设置用户名和至少 8 个字符的新临时密码。已有账号可切换至登录。浏览器会提示不安全，**密码、会话、输入和结果均可能被读取或篡改**。不要复用任何其他系统的密码，不要上传敏感数据。HTTP Cookie 不按端口隔离。应用授权无法防止传输途中被截取或冒用。

- 无 OIDC、无共享。个人只能看自己的运行、报告、回放和工件。管理员仅在后台看到全部未删除运行的摘要。未指定任何初始管理员，首位注册者不会自动获得权限。
- 页面会话空闲 30 分钟或累计 8 小时失效。退出登录会撤销该网页会话签发的 CLI 授权。
- 单独设置 `TILESIM_HTTP_TRIAL_ORIGIN` 与 `TILESIM_PUBLIC_ORIGIN` 为完全一致的 RFC 1918 IPv4 地址及端口才允许 HTTP。校验 Host 和写请求 Origin。试用会话使用独立的 `tilesim_http_trial` Cookie，限定 HttpOnly、SameSite=Strict 和 /api 路径。默认 HTTPS 仍使用带 Secure 的 `__Host-tilesim`。恢复 HTTPS 时撤掉试用配置，停用试用库和会话，重新初始化独立正式环境。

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
