# 安装 Zylos Web Console 插件

## 本说明会安装什么

本说明安装当前的 `zylos-project-workspaces` 插件：项目工作区隔离和 README 中列出的 Web Console 定制功能。它**不会**安装远程节点 Agent，也不会启用远程命令能力。

## 前置条件

- 已正常运行的 Zylos，并已安装 `web-console` 和 `comm-bridge` 服务；
- Git、Node.js、Codex CLI，以及当前部署使用的服务管理器（通常为 PM2）；
- 有权限修改该 Zylos 安装。

先确认本机环境：

```bash
git --version
node --version
codex --version
pm2 list
```

## 安装

通过 HTTPS 克隆公开仓库，然后将克隆目录注册为本地 marketplace 并安装插件：

```bash
git clone https://github.com/CodePXH/zy-web-console.git
cd zy-web-console
codex plugin marketplace add "$PWD"
codex plugin add zylos-project-workspaces@zy-web-console
```

安装后请保留该克隆目录。Codex 将它作为 marketplace 源，兼容性脚本也从这里执行。

## 预检、应用、重载、验证

必须先预检。若出现合并冲突，立即停止，**不要**执行 `--apply`：

```bash
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
pm2 reload web-console c4-dispatcher
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

默认 Zylos 路径是 `~/zylos`。如实际路径不同，在预检、应用和验证时都使用相同的 `ZYLOS_DIR`：

```bash
export ZYLOS_DIR=/path/to/zylos
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --check
node plugins/zylos-project-workspaces/scripts/apply-overrides.mjs --apply
node plugins/zylos-project-workspaces/scripts/verify-project-workspaces.mjs
```

请以服务管理器显示的实际服务名为准。非 PM2 部署需要用该环境自己的方式重启两个服务。

## 升级插件或 Zylos Core

1. 在克隆目录执行 `git pull`；
2. 执行 `--check`；
3. 确认没有冲突后才执行 `--apply`；
4. 重载 `web-console` 和 `comm-bridge`；
5. 执行验证脚本。

`--apply` 只会为实际变化文件创建带时间戳的备份。确认控制台正常前请保留备份。不要手工把旧版 override 复制到新版 Zylos Core 文件上。

## 常见问题

- **PM2 找不到进程：** 使用 `pm2 list` 显示的真实名称。
- **出现 merge conflict：** 不要应用；先针对新版 Zylos Core 更新兼容层。
- **当前 Codex 会话看不到插件技能：** 新建 runner 会话。
- **验证脚本失败：** 不要盲目迁移数据或重启；先处理脚本指出的兼容边界问题。
