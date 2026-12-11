# 当前架构与接入扩展

更新：2026-12-08。这里描述当前代码，不把规划中的渠道和企业功能当成已交付。

```text
Web HTTP / SSE ── Web 认证适配 ───┐
企微长连接 ────── 企微身份适配 ───┤
公众号回调 ────── 微信签名适配 ───┤
ClawBot 长轮询 ─── iLink 身份适配 ─┤
未来飞书/钉钉 ─── 渠道适配 ──────┤
                                 ▼
                      DevelopmentController
                   项目范围、开发命令、任务授权
                                 ▼
                         Platform 应用服务
                   队列、会话、审批、执行适配、事件
                       │                  │
                   Store/数据库       Runtime 执行接口
                  SQLite / PG          Docker 工作区
                                           │
                             Codex App Server / ACP
                         Claude Code / Kimi Code / WorkBuddy Code
```

## 边界

- `src/server.mjs` 是 Web 传输入口与依赖组装，不是唯一业务入口。它先完成登录验证，再用 `src/channels/web.mjs` 建立可信身份，开发操作统一调用 Controller。
- `src/wecom.mjs` 负责企微 SDK、单聊/群聊校验、绑定、命令文本、附件解析与通知回执；验证当前机器人、项目、群成员和发送者后，由 `src/channels/wecom.mjs` 转成统一上下文。`src/wechat.mjs` 负责公众号签名、AES 解密、媒体下载、客服消息和项目绑定，由 `src/channels/wechat.mjs` 转成相同上下文。`src/clawbot.mjs` 负责腾讯官方 iLink 二维码登录、个人微信单聊长轮询、附件解密、纯文本分段、`context_token` 与同步游标，由 `src/channels/clawbot.mjs` 转成相同上下文。提交、任务查看、取消、审批、新会话调用相同 Controller，不直接调用执行器。
- `src/controller.mjs` 不依赖 HTTP、企微 SDK 或 Docker。统一提供 `submit`、`task`、`tasks`、`cancel`、`decide`、`pendingApprovals`、`project`、`projects`、`conversation`。项目配置、凭证维护、备份仍由现有独立服务负责，不为了形式把全部 API 塞进一个类。
- `src/platform.mjs` 是应用服务；`src/runtime.mjs` 与 `src/personal-runtime.mjs` 处理工作区和外部进程；`src/app-server.mjs` 负责 stdio JSON-RPC。
- `src/agents/catalog.mjs` 固定工具注册表，`client.mjs` 选择执行适配器，`acp.mjs` 将 ACP v1 会话、增量和单次审批归一到既有执行事件契约；Platform 不直接选择某个 CLI。工具版本和模型连接版本随任务冻结，切换后不复用另一工具的线程。
- 输出侧使用应用服务的 task/change 事件：Web 经 SSE；企微用任务单气泡流式呈现 Codex 原生过程并在终态覆盖为最终回复，审批另用可读 Markdown，通知与回执失败有限重试；重连成功后恢复未完成过程流和失败投递。公众号用客服消息发送文本，受微信主动消息窗口限制。ClawBot 用纯文本分段发送 Codex 过程、审批与最终答复，显示输入态，并在重连后继续使用加密保存的 `context_token`。以后新渠道实现自己的发送格式与回执处理，不重新实现开发执行流程。当前没有通用持久化 Outbox 或运行时插件市场。

## 统一接入契约

上下文由服务端适配器构造，**不能来自用户可控的 JSON、URL 或聊天文本**：

```js
const access = {
  source: 'channel_name',
  userId: 'verified_platform_user',
  projectId: 'authorized_project',
  channelId: 'verified_connection_revision',
  recipient: 'verified_external_user',
  senderId: 'verified_group_sender',
  group: false,
};
await controller.submit(access, { messageId: 'provider_message_id', text: '开发需求' });
```

Controller 的权限检查不代替渠道验签。新适配器必须先验证官方回调签名/长连接身份、绑定和撤销状态，再生成上下文；发送通知时再次核对当前绑定，不能把历史回执发给新收件人。

- 带项目通道的消息 ID、会话按 source、项目、通道和外部本人隔离；企微群聊额外按群标识和发送者隔离。单聊保留升级前的绑定与消息 ID。相同消息去重，换机器人或本人不继承旧权限。
- 请求正文中的 userId、source、administrator 和收件人不能覆盖上下文。
- 非 Web 渠道不能声明 administrator；网页当前仍是单拥有者模式，客户端请求字段不能提升身份或权限。
- 任务新增中性的 channel 元数据；既有企微 wecomChannelId/deliveryRecipient 保留兼容。原企微消息哈希、绑定 ID 和网页 console 来源不变，避免升级后重复任务或丢失续聊上下文。
- 微信公众号/服务号通过官方回调和客服消息接入；个人微信 ClawBot 通过腾讯官方 iLink 长轮询接入。两者均只支持单聊并各自绑定一个扫码/OpenID 所有者；企微单聊只允许绑定的所有者，显式开启的企微群聊则允许机器人所在群内成员直接使用，任务仍按群和发送者隔离。ClawBot 的登录凭证、`context_token` 和同步游标只在控制服务加密设置中保存，不进入项目容器。飞书、钉钉仍需后续官方适配与真实账号验收。

## 数据与执行

个人版 SQLite 在 Worker 线程工作，业务状态仍加载到内存；PostgreSQL 适配不是数据库驱动的分布式队列。个人开发任务全局串行，未完成任务重启后标为中断，不自动重复执行。控制服务单实例；多用户、独立成员工作区、Kubernetes、Outbox、多副本仍属后续工作。

基础镜像 `devport-workspace:0.5.0` 内的平台运行时保持固定，个人项目语言版本由 Mise 按项目/仓库安装并锁定；`src/toolchains.mjs` 仅静态读取版本声明，`runtime/toolchain-exec.mjs` 按命令当前目录路由到已安装版本。工具链安装在工作区，主控生成的版本映射只读挂载，不加载仓库 Mise 配置。Claude/Kimi/WorkBuddy Code 工具层首次选用时按需构建，编码工具自身 Node 启动器使用固定绝对路径，不受项目 Node 版本影响。

Maven/Gradle 缓存写入 `/workspace/.cache`，兼容非 root、只读根目录和宿主 UID。Codex shell 保留 core 继承策略，只显式设置非敏感路径和缓存变量，不把模型 Key 或机器人 Secret 加入白名单。Gradle 使用项目 Wrapper。个人项目克隆、切换分支或保存环境版本后，PersonalService 只刷新语言检测与安装计划；容器和代码就绪即为 `ready`，`setupStatus/setupError` 单独记录可选准备。用户可选择只安装工具链或执行通用依赖安装，失败不阻塞终端/编码工具，实际容器损坏仍标记基础环境失败。fixture 不在宿主机执行安装脚本。详细优先级、更新、协议能力与限制见 [项目环境与编码工具](project-environments.md)。

个人 Docker 终端由 `src/terminals.mjs` 管理：同源且已认证的 WebSocket → 固定 `docker exec` → 容器 `/usr/bin/python3` PTY → 非 root Bash。前端 xterm 按需加载，切换应用不重建会话；服务端校验工作区归属、基础状态和维护锁，限制并发、输入大小。输出同时受网络写入和浏览器解析确认的背压约束，避免快速输出堆积到前端。终端不回退宿主 Shell，不注入平台凭证、不持久化命令或原始输出；断连关闭输入并回收该 PTY 会话的普通子进程，不重启容器。备份/环境维护拒绝活动终端，服务退出或认证失效断开会话。它不是可重连的持久终端或进程托管器，手动脱离会话的后台服务需另行管理。

## 测试

`test/controller.test.mjs` 用测试渠道检验统一开发链路、身份不可覆盖、跨通道权限和旧企微路由兼容；它不证明未来渠道已真实接通。既有企微与个人版测试继续覆盖机器人轮换、重绑、审批和通知。

`test/java.test.mjs` 验证环境计划，不执行仓库构建代码；`npm run test:workspace-image` 在真实受限容器里运行 javac/java 和 Maven 构建，需要先构建镜像及可用 Maven 仓库网络。Gradle Wrapper 的项目兼容性须另测，不把计划识别测试当作实际 Gradle 项目验收。

真实 Docker 能力握手与 `config/read` 必须按当前镜像版本重新运行。旧镜像版本的结果不能作为当前版本验收，Gradle、真实模型和远端 CI 也需分别验证。
