# TileSim 个人版内网发布手册

本手册供管理研究所服务器的运维人员使用。实际部署状态和验收证据见[核查与验收基线](MULTIUSER_SECURITY_CURRENT_BASELINE.md)。目标为 `10.26.65.251` 所在内网。旧站已停。当前的[临时 HTTP 试用](PERSONAL_HTTP_TRIAL.md)不接受正式凭据和敏感数据。本文描述正式 HTTPS 发布。

## 上线前要拿到什么

| 联系人 | 需落实的资源与证据 |
| --- | --- |
| 管理服务器的同事 | 受管发布任务或已配置的运维连接，当前系统版本、监听进程、启动方式、转发、旧目录与挂载清单，隔离测试实例及正式变更窗口 |
| 网络中心和证书管理员 | 内网主机名和用户网段，证书链、匹配的 SAN、受控私钥路径、终端信任及续期告警。保留端口时使用 `https://正式内网域名:5175`。如需直接通过 IP 访问，证书还须含对应 IP SAN |
| 数据库与存储管理员 | 独立 PostgreSQL、独立持久卷、异机加密备份和恢复主机、配额及告警接收人。测试与正式环境各用一套，禁止挂载旧状态 |
| 账号维护人 | 首位只读运行管理员、核验原账号持有人的方式、停用与撤权联系人。首版允许自助注册，无需组织 OIDC |

部署身份由主机管理员配置。不要在聊天、代码或清单中粘贴口令、私钥或令牌。先在隔离环境完成下列步骤。正式安装另取空库和新卷，不复制验收数据。

## 使用目标机离线应用包

该包用于 Ubuntu 22.04 x86_64、CPython 3.10，适用于已经完成后端构建的同一目标平台。归档包含个人版 Web、Bridge、客户端工具包、已验证的 TileSimCLI、运行所需示例和 TileLang 解析器、后端清单、离线 wheel 和锁定的依赖。PostgreSQL、Nginx、服务账号、证书、数据库和持久卷由运维单独提供。不要将验收目录、实验用 CA、测试库或旧运行目录作为正式资源。

先对照[核查与验收基线](MULTIUSER_SECURITY_CURRENT_BASELINE.md)里的独立记录核对包外摘要。在归档所在目录使用普通用户操作，`RELEASE` 为本次全新解包目录的绝对路径，`VENV` 为另一个全新的虚拟环境路径。请在最终安装位置创建虚拟环境，避免移动后入口失效。

```sh
set -eu
umask 077
pkg=tilesim-personal-v5-rc1-ubuntu2204-x86_64.tar.gz
sha256sum -c "$pkg.sha256"
test ! -e "$VENV"
mkdir "$RELEASE"
tar --no-same-owner -xzf "$pkg" -C "$RELEASE"
cd "$RELEASE"
sha256sum --quiet --check SHA256SUMS
python3 -B current/ops/check_release.py --files-only
python3 -m venv "$VENV"
"$VENV/bin/python" -m pip --isolated install --no-index --no-cache-dir \
  --find-links wheels --require-hashes -r requirements.lock
"$VENV/bin/python" -m pip --isolated check
```

安装时由运维将解包目录内的 `current/`、`backend/`、`backend-build/` 分别映射到下文的只读位置，并安装 `verified-backend.json`。服务账号需要对这些目录和虚拟环境有读取和执行权限，不应有写权限。已按上述步骤安装依赖时不需要联网安装。按“安装独立实例”完成空库初始化、分权和启动检查。不要将服务指向登录账号的家目录，systemd 模板启用了 `ProtectHome`。

需要在已验证的目标平台重新封装时，在 Web 仓库运行[离线封装脚本](../../scripts/bundle_personal_linux.py)。依次指定原始候选包的干净解包目录、有 Git 元数据的后端源码、含 `ctest.xml` 和 `verified-backend.json` 的构建目录、离线 wheel 目录、独立记录的 wheel 校验文件和新的输出文件。校验文件使用每行一个 SHA-256、两个空格和 wheel 文件名的格式。脚本从固定提交读取运行资源，不带入源码工作树中的未提交内容。保留原始测试报告供核查。

```sh
python3 -B scripts/bundle_personal_linux.py "$WEB_RELEASE" "$SOURCE" "$BUILD" \
  "$WHEELS" "$WHEEL_CHECKSUMS" "$NEW_ARCHIVE"
```

## 从源码构建原始候选包

在 Web 仓库构建时，用全新输出目录。候选包只包含个人版 Web、CLI 工具包、Bridge、契约、数据库脚本、运维模板与校验清单。C++ 后端由独立仓库提供。

```sh
set -eu
dist="$(mktemp -d)"
pnpm exec vite build --mode personal --outDir "$dist"
python3 -B scripts/package_personal.py --dist "$dist" --output "$NEW_ARCHIVE" \
  --backend-revision acae08901fdae63678cfb1fb8cc73c49edb9444f
```

在目标平台以非特权构建身份运行。先通过受控发布记录核对包外 SHA-256，校验文件和归档若同时被替换，单独的校验文件无法证明来源。以下命令在候选包所在目录执行。`RELEASE` 为尚不存在的版本目录，`SOURCE` 为保留 Git 元数据的干净后端检出，`BUILD` 为源码和版本目录以外的新目录。使用 Python 3.10+、Git、CMake 和 CTest 3.21+ 及后端编译依赖。

```sh
set -eu
pkg=tilesim-personal-v5-rc1.tar.gz
sha256sum -c "$pkg.sha256"
mkdir "$RELEASE"
tar --no-same-owner -xzf "$pkg" -C "$RELEASE"
cd "$RELEASE"
python3 -B ops/check_release.py --files-only
# 为本批测试单独创建临时目录，避免同机其他批次使用相同文件名
TMPDIR="$(mktemp -d /tmp/tilesim-ci.XXXXXXXX)"
export TMPDIR
python3 -B ops/build_backend.py "$SOURCE" "$BUILD" --jobs 2
```

[后端构建脚本](../../deploy/personal/build_backend.py) 固定本批次的后端提交，执行 Release 构建，核对 151 项 CTest 和二进制摘要，再写入 `$BUILD/verified-backend.json`。保留 `ctest.xml` 和日志。`TileSimTraceKindDetectionTest` 和 `TileSimRequestGroupRoundtripTest` 会在临时根下使用固定名称，多个账号共用时可能写入失败。测试失败时核对构建目录的 `Testing/Temporary/LastTest.log`，设置独立 `TMPDIR` 后执行 `ctest --test-dir "$BUILD" --rerun-failed --output-on-failure` 诊断。随后用新构建目录完整复验，禁止手写成功清单。验收后只清理本批创建的临时目录。更换后端版本时重新审定测试清单。

## 安装独立实例

1. 新建无交互登录的 `tilesim-personal` 服务账号。按 [systemd 模板](../../deploy/personal/tilesim-personal.service) 安排路径。将专用卷挂载到 `/srv/tilesim-personal`，初始化前其子目录 `state` 必须不存在。核对挂载来源、权限及空间。服务账号只能写自己的状态，不得写发布目录或读取旧状态。
2. 在 `/opt/tilesim-personal` 下准备只读的版本目录、指向该版本的 `current`、对应后端 `backend` 和构建目录 `backend-build`。建立独立 `venv`，用该环境的 Python 执行 `-m pip install -r current/bridge/requirements-multiuser.txt`。将构建清单安装到 `/etc/tilesim-personal/verified-backend.json`，禁止服务账号改写。模板和实际环境配置都放在版本目录之外，保留包内原件。
3. 按 [环境示例](../../deploy/personal/bridge.env.example) 准备 `/etc/tilesim-personal/bridge.env`。用独立的 libpq 服务配置和权限为 0600 的 passfile。示例中的 `[tilesim_http]` 为连接配置段，使用单独的 LOGIN 账号，组角色本身保持 NOLOGIN。同机可用私有 Unix socket，跨机须使用 `sslmode=verify-full` 和受信 CA。固定唯一专用 schema，禁止继承旧服务环境变量。
4. 按[建库和分权步骤](PERSONAL_BRIDGE_LAB.md#分开数据库身份)在新集群创建空数据库和专用空 schema。用建库数据库身份和服务账号的文件身份执行一次 `python -B bridge/multiuser.py init`，核对用户与运行数均为 0。以同一 schema 执行 `bridge/repositories/personal_roles.sql`，分别授予 HTTP、运维和备份登录账号对应组。移除建库连接，服务只使用 HTTP 角色。重启时不执行 init。
5. 在已注入应用配置的服务环境中，从 `current` 执行 `/opt/tilesim-personal/venv/bin/python -B ops/check_release.py`。校验文件、后端与契约摘要、安装标记及数据库权限。安装独立服务单元后执行 `systemd-analyze verify`，检查日志和启动前校验，确认 Bridge 只监听同机专用回环端口。不要把检查脚本当作 DNS、证书、存储和备份验收的替代品。

## HTTPS 网关及维护

将 [Nginx 模板](../../deploy/personal/nginx.conf.in) 的副本放在 `http {}` 内加载。每个占位符都要替换，配置另存，勿修改包内文件。

| 占位符 | 值 |
| --- | --- |
| `@LISTEN@`、`@HOST@` | 经批准的内网监听地址及端口、证书覆盖的主机名。主机名不带端口。`TILESIM_PUBLIC_ORIGIN` 需包含 HTTPS 和实际非默认端口，末尾无斜杠 |
| `@CHAIN@`、`@KEY@` | 受管证书链及匹配的私钥绝对路径，仅网关可读私钥 |
| `@CLIENT_CIDR@` | 允许直连的内网网段。存在前置代理时需另行核实真实来源和限流策略 |
| `@BRIDGE_PORT@` | 与 `TILESIM_WEB_PORT` 一致，例如 15175。禁止用 5173 或 5175 回源 |
| `@MAINTENANCE@` | 网关可查、仅运维可创建的标记文件绝对路径。存在时新请求返回 503，不会主动断开既有 SSE |
| `@LOG@` | 专用访问日志路径。检查网关错误日志、上层代理和日志采集也不会留存凭据或请求正文 |

先用隔离地址验证 `nginx -t`、受信链、SAN、浏览器和 Node。不要在端口仍被旧进程占用时直接加载新监听。登录、注册和重置共享每来源地址每分钟 10 次的限额，突发 8 次。核对多人共用出口时的效果。对证书设置 30、14、7 天告警，自动续期失败立即通知。换证时先核对链和密钥，再校验配置并平滑重载，用新连接核对证书序列号、到期日、登录、CLI 和 SSE。失败时只可回退到未吊销且仍有效的证书。

## 验收、切换与回退

- 用两个新账号和单独授予的后台权限验证[验收矩阵](MULTIUSER_SECURITY_CURRENT_BASELINE.md)。未登录读取运行应返回 401。下载本站工具包，登录 CLI 并执行 doctor、创建、等待、报告和回放。对照数据库核对回放大小及 SHA-256。后台只显示未删除运行摘要，普通接口始终限本人。重启、撤权后复测。
- 按[离线演练](PERSONAL_BRIDGE_LAB.md#离线备份与恢复演练)验证两类归档。备份和恢复命令的静态路径须为真实绝对路径，可用 `realpath` 解析 `current/dist`。离线演练需排空并停止该隔离实例。生产另配数据库与 WAL 备份、工件版本备份、异机加密、监控和清理，验证共同恢复点不超过 1 小时、4 小时内恢复及告警送达。
- 验收通过后封存旧站独立快照。在窗口内限制旧 HTTP、释放目标端口、启用受信 HTTPS，先对验收人员开放，复核后更新内网书签与 CLI。记录首小时指标，持续观察 24 小时。
- 遇到认证、权限、工件或发布身份异常，立即启用 HTTPS 维护标记，核对存量连接、任务和新写入，排空或隔离服务。保留新库、工件和审计。首发保持维护页，后续仅可回退到与新库兼容的已验证版本。数据损坏时先在隔离环境恢复和核对差异。复验通过后撤除维护标记，禁止导回旧 HTTP。
