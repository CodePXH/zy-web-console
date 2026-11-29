# Zylos Node Control P0

## 范围

P0 先验证安全连接链路，再考虑远程执行能力，包含：

- 管理员创建高熵、一次性配对码；
- 每个节点拥有独立凭据，服务端仅保存哈希；
- 节点设备主动向 Zylos 建立 WebSocket 连接；
- 心跳、在线/离线状态、撤销和审计事件；
- Zylos Web Console 中仅管理员可见的“节点”页面。

P0 **不**执行命令、不读写文件、不上传产物、不提供 MCP 工具、不提权，也不应以 root/Administrator 身份运行。

## 服务端要求

目标 Zylos Web Console 必须能被节点设备访问。除本机开发外，应使用 HTTPS 和反向代理，使 Agent 使用 WSS。不要在被控设备上开放入站端口；连接始终由节点主动发起。

按 [INSTALL.zh-CN.md](INSTALL.zh-CN.md) 安装或升级 Web Console 插件后，以管理员身份打开左侧“节点”。

## 注册设备

1. 在“节点”页面创建配对码。它只显示一次，有效期 1～60 分钟，默认 15 分钟。
2. 将与目标设备匹配的 Go 版 `zylos-node` 发布二进制拷贝到目标设备。设备不需要
   安装 Node.js、Go、npm 或其他运行时；macOS/Linux 上先执行
   `chmod 0755 zylos-node`。
3. 在目标设备运行：

   ```bash
   ./zylos-node enroll \
     --server https://zylos.example \
     --code '<一次性配对码>' \
     --name 'Linux-build-01'
   ./zylos-node run
   ```

   如果 Zylos 在反向代理的 `/console` 路径下，请使用
   `https://zylos.example/console`。
4. 一个心跳周期内，“节点”页面应显示该设备为“在线”。

Agent 会将节点独立凭据写入仅当前用户可读的配置文件，注册后不会再打印该凭据。`status` 和 `diagnose` 也会隐藏凭据。

## 撤销设备

在节点页面点击“撤销”。服务端会标记节点、关闭其当前 WebSocket，并拒绝该凭据的后续连接。设备如需重新使用，必须创建新的配对码后重新注册。

## 运维说明

- P0 默认每 30 秒发送一次心跳；90 秒未收到心跳的节点显示为离线。
- 服务端不保存原始配对码或节点凭据，只保存 SHA-256 哈希。
- 注册请求有内存级限速；公网部署还应由反向代理提供限速。
- 当前 Go Agent 在终端中运行。服务化安装属于后续包装工作，不能因此给 Agent 提升系统权限。
