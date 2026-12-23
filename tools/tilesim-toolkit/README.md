# TileSim Skill · 安装或更新

用户要求安装或更新时，在当前 Agent 的本机环境执行以下步骤。使用可信来源的 ZIP。不要在临时云端沙箱里代装。

1. 将 ZIP 完整解压到 Skill 目录以外的新文件夹。读取 `agents.json`，按你正在运行的客户端名称找到对应的 `id`。例如 WorkBuddy 用 `workbuddy`，Codex 用 `codex`，Claude Code 用 `claude`，Cursor 用 `cursor`。用 `universal` 时说明哪些客户端共享该目录。只安装到当前工具。无法辨认宿主时再向用户核实，不要根据电脑上有哪些目录猜测。
2. 在解压目录执行一次安装。Windows 有 `tilesim-cli/runtime/node.exe` 时运行 `.\tilesim-cli\runtime\node.exe install.mjs --agent <id>`，其他情况运行 `node install.mjs --agent <id>`，需要 Node.js 20.3+。将 `<id>` 换成上一步确定的值。若宿主有明确的自定义 Skill 目录，可用 `--skills-dir "<目录>"` 替代 `--agent <id>`。
3. 安装器负责识别旧版、备份、替换和自检。不要先手工卸载，不要改动其他工具。如已有不同的站点，向用户确认后才使用 `--change-site`。本站地址在 `tilesim-cli/tilesim-site.json`。内网 HTTP 仅限非敏感试用。
4. 向用户汇报安装与自检结果。如需刷新技能，提示新建对话说“检查 TileSim 可用性”。个人版安装包在下载后 30 分钟内限用一次。安装器会自动绑定下载账号，切勿展示或转发凭证。需要再次安装时请重新下载。

For an install or update request, match your own local agent to its ID in `agents.json`. Run `node install.mjs --agent <id>` from the extracted folder, using the included `.\tilesim-cli\runtime\node.exe` on Windows when present. Install only for the current host. The installer handles backup, replacement and the public site check. Report its result. Ask before changing sites.

个人站点的全部记录页会显示实验名称、来源、状态和可复用的合成仿真配置。未绑定的直跑也会留下独立记录，报告仅随本次响应返回。请勿在名称或参数中填写敏感信息。只校验参数不会创建记录。

安装后用户要求“跑一次仿真”时，按新版 SKILL.md 执行。个人站点直接用 `run simulate`，需要回放时同次加入 `--output replay.json`。绑定后结果和回放同步到下载账号并保留本机历史。查询直接用 `run list` 和 `run summary`。
