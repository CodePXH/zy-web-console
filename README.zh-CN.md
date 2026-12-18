# Zylos 控制台定制插件

## 版本分支约定

- `develop/zylos-1.1.3`：承接 Zylos 1.1.3 及后续版本开发，包括会话模型切换、思考深度多语言和主题按钮等功能。新功能与新版兼容工作均以此分支为目标。
- `master`：承接 Zylos 1.0.0 之前版本的维护与开发，从原有 `main` 历史创建，不整体合入新版 Core 的改动。
- `main`：保留原有仓库历史，本次不修改，不作为 1.1.3 及后续开发的目标分支。

功能分支从对应版本分支创建，PR 也合入同一版本分支。跨版本修复应逐项确认兼容性后回移。本约定未为 Zylos 1.0.0 至 1.1.2 指定开发分支。


这是一个面向 Zylos 的本地插件市场仓库，用于保存并复用 Web Console 与项目工作区的自定义能力。仓库已按 Monorepo 方式整理：现有可安装插件保持稳定入口，未来的云端控制面和跨平台节点 Agent 将在清晰边界内逐步加入。它的目标是让自研功能不再散落在 Zylos Core 管理的运行目录中，并能在 Core 升级后以安全、可验证的方式恢复。

## 包含的能力

- 项目级工作目录，以及每个项目独立的 Codex runner 会话；
- 项目、会话、附件和消息路由的用户级隔离；
- 控制台顶部的当前模型与推理强度显示；
- 附件预览失败时的文件链接降级显示；
- 切换会话后仍能恢复“正在思考”状态；
- 按“登录用户 + 项目 + 会话”保存未发送的输入框草稿；
- 普通用户可查看自己的项目、会话、消息、附件使用汇总和近期活动；
- 管理员可查看所有用户的使用汇总、最后活动时间和近期审计事件；
- 管理员可打开运行驾驶舱，查看 14 天请求/估算 Token 趋势、用户 Token 排行、项目会话总量和既有监控指标；
- 所有登录用户可从左侧 Skills & guide 查看当前安装的可用技能、功能说明和示例提示词；
- Web Console 和 C4 Dispatcher 的升级兼容检查。
- Zylos Node Control P0：管理员创建一次性配对码，查看 macOS、Linux、Windows 节点的安全心跳、在线状态与撤销。P0 不执行命令、不读写文件、不提供 MCP 执行能力。

Node Control P0 的安装与操作说明见 [NODE-CONTROL-P0.zh-CN.md](docs/NODE-CONTROL-P0.zh-CN.md)。

P1.1 诊断与能力上报说明见 [NODE-CONTROL-P1.1.md](docs/NODE-CONTROL-P1.1.md)。
P1.2 受控诊断命令说明见 [NODE-CONTROL-P1.2.md](docs/NODE-CONTROL-P1.2.md)。
P1.3 沙箱文件操作说明见 [NODE-CONTROL-P1.3.md](docs/NODE-CONTROL-P1.3.md)。
P1.4 MCP 接入说明见 [NODE-CONTROL-P1.4.md](docs/NODE-CONTROL-P1.4.md)。

Node Control 完整项目计划与进度见 [NODE-CONTROL-PROJECT.md](docs/NODE-CONTROL-PROJECT.md)。

## 工作原理

插件保存每个自定义文件的两份快照：

- `baseline/`：制作该定制时对应的 Zylos Core 原始文件；
- `overrides/`：包含本地定制后的文件。

升级 Zylos Core 后，`apply-overrides.mjs` 会将“升级后的当前文件、基线文件和定制文件”进行三方合并。它会先完成所有文件的预演；只要其中一个文件有冲突，就不会写入任何运行文件。因此不会通过复制旧版本的方式覆盖新版 Core。

## 安装现有 Web Console 插件

这是 Zylos 集成插件，不是可独立部署的 Zylos 程序。仅应在 Zylos 已经正常运行、且已安装 `web-console` 与 `comm-bridge` 服务的机器上安装。还需要 Git、Node.js、Codex CLI，以及该 Zylos 部署所使用的进程管理器（通常为 PM2）。

修改运行中的 Zylos 文件前，请先确认工具与服务名称：

```bash
git --version
node --version
codex --version
pm2 list
```

请使用 HTTPS 克隆公开仓库，无需配置 GitHub SSH Key。不要只复制 `overrides/` 目录，必须保留完整仓库和 marketplace 路径。随后在克隆目录中执行：

```bash
git clone https://github.com/CodePXH/zy-web-console.git
cd zy-web-console

# 将当前仓库注册为本地 Codex 插件市场（每台机器首次安装时执行一次），并安装插件
codex plugin marketplace add "$PWD"
codex plugin add zylos-project-workspaces@zy-web-console

# 只读兼容性预检：不可跳过
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check

# 仅在预检无冲突时应用定制
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply

# 如果 pm2 list 中的名称不同，请替换为实际服务名
pm2 reload web-console c4-dispatcher

# 校验项目、会话、工作目录、附件与路由隔离边界
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

`codex plugin marketplace add` 仅把本地克隆目录注册为 Codex 插件市场；`codex plugin add` 才会安装插件。`--apply` 会修改 Zylos 的运行源文件，并在插件目录下为实际变化的文件创建带时间戳的备份。插件安装后不要删除或移动该克隆目录，Codex 仍会将它作为 marketplace 源。

默认会操作 `~/zylos`。如果 Zylos 安装在其他位置，请通过 `ZYLOS_DIR` 指定：

```bash
ZYLOS_DIR=/path/to/zylos \
  node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
```

设置 `ZYLOS_DIR` 后，`--check` 与 `--apply` 都应使用相同的变量，并重载该 Zylos 安装对应的服务。

## 首次安装与排障注意事项

- `--check` 成功时会显示 `All customizations are applied.`，或仅报告待应用文件且没有 conflict。若出现 conflict，**不要**运行 `--apply`；应先保留现有服务并处理兼容性差异。
- 若 `pm2 reload` 提示找不到进程，请以 `pm2 list` 显示的实际服务名为准。非 PM2 部署请使用本机服务管理器重载对应的 `web-console` 和 `comm-bridge` 服务。
- 新建的 Codex 会话会自动发现该插件。若 Runner 会话在安装前已启动，请重启该会话后再使用。
- 本插件的兼容性以 `baseline/` 中保存的 Zylos Core 结构为基础。对于生产环境或与基线差异较大的 Core 版本，应先在测试环境预检和验证。

## Zylos Core 升级后

升级完成后依次执行：

```bash
cd zy-web-console
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
pm2 reload web-console c4-dispatcher
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

说明：

- `--check` 不会修改任何文件；
- `--apply` 会在插件目录下生成仅包含受影响文件的时间戳备份；
- 若发生合并冲突，脚本会终止且不修改运行文件。此时应根据新 Core 的变化更新插件兼容层，而不是强行覆盖；
- 验证脚本会检查项目归属、会话归属、项目工作目录、附件范围与 C4 路由边界。

每次 Zylos Core 升级成功后，还应再次运行验证脚本。请在升级后控制台和项目隔离均确认正常之前，保留脚本生成的时间戳备份。

## 仓库结构

```text
.
├── plugins/zylos-project-workspaces/         # 可安装插件；稳定 marketplace 路径
│   ├── baseline/                             # Zylos Core 基线文件
│   ├── overrides/                            # 本地定制文件
│   ├── scripts/                              # 合并和验证脚本
│   └── skills/                               # Codex 维护说明
├── apps/                                     # 可独立部署的应用
│   ├── control-plane/                        # 预留：Zylos Node Control 云端控制面
│   └── node-agent/                           # Go 跨平台 P0 节点 Agent 源码与发布工具
├── packages/                                 # 协议、策略、UI、i18n、审计等复用模块
├── schemas/                                  # 版本化 API、任务和策略契约
├── deploy/                                   # 后续服务与安装包资源
├── docs/                                     # 架构与中英文安装说明
└── .agents/plugins/marketplace.json          # Codex 插件市场清单
```

`plugins/zylos-project-workspaces/` 刻意保留在 `plugins/` 目录：这是 marketplace 已发布的安装入口，不能随意移动。`apps/node-agent/` 已提供 Go 版 P0 节点 Agent，用于安全注册与心跳；它不具备命令执行或文件访问能力。

请以 [架构说明](docs/architecture.md)、[英文安装说明](docs/INSTALL.md) 与[中文安装说明](docs/INSTALL.zh-CN.md)为准。

## 安全边界

本仓库不包含运行时数据库、上传文件、会话 Cookie、环境变量、SSH 私钥或 API 密钥。使用审计仅记录操作类型、时间、资源 ID、附件大小/类型和消息/附件数量，不记录消息正文、附件文件名、密码或凭据。驾驶舱 Token 值会在服务端基于已路由消息文本聚合为估算值，页面不会返回消息正文，也不能作为模型供应商账单。普通用户接口在服务端按当前身份隔离；汇总审计和驾驶舱接口在服务端强制要求管理员角色。插件会修改 Zylos 的运行源文件，因此建议先运行 `--check`，并在生产环境升级前保留常规备份。

## 受限用户开发

新增 `restricted`（受限用户）角色：按用户保存独立记忆和文件空间，按会话保存
独立上下文；shell 通过 Linux 命名空间隔离，仅挂载当前用户空间和只读系统工具。
需要配置独立的模型 API，缺少配置时拒绝执行，不会回退到共享高权限会话。
配置、测试、能力边界和上线步骤见 [受限用户说明](docs/RESTRICTED-USERS.md)。
