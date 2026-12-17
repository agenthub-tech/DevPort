# DevPort · 开发港

自托管的 AI 开发工作空间。把代码库、容器环境和编码助手放在一起，通过浏览器、企业微信、微信公众号或微信 ClawBot 开发。

**个人版 0.1.0 · Apache-2.0 · 默认 Codex，可选 Claude Code / Kimi Code / WorkBuddy Code**

## 能做什么

- 一个项目连接多个代码库，独立容器与工作分支，不在宿主机安装项目依赖。
- 自动识别所需 Node.js、Python、Java，按需准备并锁定版本；需要调整时从下拉框选择。
- 全屏 Three.js 办公室：找到项目电脑，进入所选编码工具会话。提供搜索、房间切换和轻量模式。
- 同一会话连续展示 Codex 原生回复、计划、命令、文件修改、MCP/搜索等工具事件、用量与 Diff；支持单次审批、用户问答、权限/MCP 交互和取消。普通会话不重复运行测试或自行生成 Diff。
- 依赖准备完成后自动运行各仓库已配置的测试，并单独展示通过、失败与未配置状态。
- 每个项目独立接入企微智能机器人，单聊绑定本人后可远程开发；项目显式开启群聊后，机器人所在群内的成员无需绑定即可发任务、追加指令、显式审批、查看过程与原生 Diff、停止任务并接收最终结果。任务和会话按“群 + 发送者”隔离。
- 支持企业微信图文混排、图片、语音转写、文件、视频和引用消息；附件按原顺序作为 Codex 图片或文件输入。网络中断后企微长连接持续重试，恢复后继续过程流和结果投递。
- 可选接入微信公众号/服务号官方接口，通过签名校验、AES 安全模式、本人绑定和客服消息收发文本、图片与文件；不直接使用个人微信非官方协议。
- 可选接入腾讯官方 iLink 协议的微信 ClawBot：项目设置扫码登录个人微信，扫码账号即该项目所有者；复用 Codex 任务、追加、审批、停止、过程、Diff、计划、链接和会话命令。登录凭证、消息上下文与同步游标加密保存，断网自动重连，失效时提示重新扫码。官方协议当前只支持单聊。
- SQLite 自动保存，管理员密码登录，本机密码恢复，环境启停、保留代码重建、备份与恢复。

目前面向**单个本机拥有者和可信项目**。企业多用户、成员独立工作区、Kubernetes、自动部署和 IDE 不在当前交付范围。Claude/Kimi/WorkBuddy Code 已接入 ACP 协议适配器，但真实模型开发流程仍需在目标环境单独验证。详见[功能边界](docs/deployment-modes.md)和[验证指南](docs/verification.md)。

## 快速开始

### macOS App（个人使用）

安装 Docker Desktop。选择与你芯片对应的 `DevPort-<版本>-macOS-x64.dmg`（Intel）或 `DevPort-<版本>-macOS-arm64.dmg`（M 系列），将 **DevPort** 拖进「应用程序」，推出磁盘映像，再双击 App。需要 macOS 13.5 或更新版本。

菜单栏常驻状态图标：打开网页、启动/停止/重启服务、重设密码、查看日志、退出。不需要打开终端或安装 Node、SQLite。数据保存在 `~/.devport`，替换 App 不删除数据。核心仍是 B/S 应用，原生 App 只管理本机服务，不内嵌 Electron。

本地构建默认仅 ad-hoc 签名，**未经 Apple 公证，不是已正式发布的安装包**。两种架构分别打包；构建与架构检查说明见 [macOS 安装与打包](docs/macos.md)。

### 源码启动（开发者）

安装 Git、Node.js（要求 22 LTS 或更新的受支持 LTS），以及 Docker Desktop；Linux 可用 Docker Engine 和 Compose 插件。克隆并进入本项目源码目录：

```bash
git clone https://github.com/agenthub-tech/DevPort.git
cd DevPort
npm ci
npm run personal
```

不需要 PostgreSQL，不需要创建 `.env`，也不需要在本机安装 Codex、Java 或 Python。

1. 浏览器自动打开首次设置链接，设置管理员密码。
2. 接待台 → 公共设置：检查 Docker，添加模型连接；私有仓库另加 Git 凭证。开发镜像会在首次创建项目时自动准备，也可提前准备。
3. 创建项目：填写各仓库地址，选择模型与编码工具。系统准备基础容器并拉取代码，随后即可打开所选编码工具或真实终端；不会自动运行项目安装脚本。
4. 可选：项目电脑 → 系统 → 项目设置 → 企微、微信或微信 ClawBot。企业微信群聊默认关闭，开启后群内成员可直接 @机器人发任务，无需绑定；公众号需要可从公网访问的 HTTPS 回调地址；ClawBot 用要接入的微信扫码，当前只支持单聊。

公共设置只保存可复用的模型连接和 Git 凭证；**仓库地址、语言版本、编码工具及企微机器人属于项目**。保存模型连接不会调用模型，连通性测试和开发任务可能产生服务商费用。

项目电脑中的「终端」与 Codex 使用同一容器和代码目录，可按项目 README、脚本或自定义配置准备环境。需要指定语言版本时，在「系统」点击「准备工具链」；标准项目也可展开「通用安装」执行默认依赖命令。初始化失败不影响基础工作区可用，不自动反复重试。只运行可信代码，具体边界见[项目环境](docs/project-environments.md)。

私有 Git 依赖按目标主机匹配公共 Git 凭证，也支持跨主机及常见 SSH 地址转 HTTPS；缺少权限会直接报错，不等待交互登录。项目仓库明确绑定的凭证会写入该仓库的本地 Git 配置，Codex 与终端可执行 fetch/pull，修改或解绑后自动刷新。纯 SSH 私钥和私有包仓库认证尚未覆盖，详见[项目环境](docs/project-environments.md#私有-git-依赖)。

以后打开 [http://127.0.0.1:4312](http://127.0.0.1:4312) 用密码登录。关闭浏览器不停止服务；DevPort 服务、Docker 和电脑须保持运行，休眠或关机后无法远程开发。

### 数据与密码

默认数据目录 `~/.devport`。可指定位置或不自动打开浏览器：

```bash
npm run personal -- --data=/绝对路径 --port=4312 --no-open
```

忘记密码时，App 用户在菜单栏选择「重设管理员密码」。源码用户保持服务运行，在安装电脑执行：

```bash
npm run reset-password
# 使用自定义数据目录时
npm run reset-password -- --data=/相同的数据目录
```

打开生成的一次性链接重设密码；不删除代码或业务配置。不要转发设置/恢复链接。备份包含源代码、数据库和解密密钥，必须妥善加密保存。完整流程见[个人版指南](docs/personal.md)。

### 脚本运行包（非 App）

维护者可以构建包含 Node 和生产依赖的本机运行包：

```bash
npm run package:personal -- --node=/绝对路径/Node-LTS/bin/node
node scripts/verify-package.mjs /绝对路径/devport-personal-版本-系统-架构.tgz
```

解压后运行 `start.command`（macOS/Linux）或 `start.cmd`（Windows）。这是保留给脚本部署的入口，不是 macOS App；个人 Mac 用户优先选择 DMG。包须按系统和架构分别构建验证，不将开发包当作已验证的跨平台安装器。尚无自动更新或公开的预构建镜像。

## 架构

```text
网页 / 企业微信 / 微信公众号 / 微信 ClawBot / 后续渠道适配器
                ↓
       DevelopmentController
                ↓
   Platform：会话、队列、审批与 Codex 协议透传
          ↙                    ↘
 SQLite / PostgreSQL      Runtime / 编码工具适配器
                                 ↓
                   项目 Docker：代码、工具链、Agent
```

控制服务管理 Docker；项目容器不挂载 Docker Socket，不携带企微、公众号或 ClawBot 凭证。默认 Codex 使用 App Server，Claude/Kimi/WorkBuddy Code 使用 ACP。微信 ClawBot 采用腾讯官方 iLink 长轮询协议，当前仅提供个人微信单聊；企微和公众号分别使用各自的官方接口。后续飞书、钉钉可通过官方接口添加渠道适配器，不复制核心开发逻辑。

| 目录 | 职责 |
| --- | --- |
| `client/`、`public/index.html` | Three.js 场景、屏幕交互与页面 |
| `src/controller.mjs`、`src/platform.mjs` | 接入契约与任务编排 |
| `src/personal*.mjs` | 个人服务、登录、设置与容器生命周期 |
| `src/agents/`、`src/app-server.mjs` | 编码工具协议适配 |
| `src/runtime.mjs`、`runtime/`、`Dockerfile*` | 容器执行与语言版本入口 |
| `src/sqlite*.mjs`、`src/database.mjs`、`migrations/` | 数据持久化与迁移 |
| `scripts/`、`test/` | 构建、打包、验证与回归测试 |
| `scripts/macos/` | Swift 菜单栏 App、图标与 Node 签名权限 |

详见[架构与接入契约](docs/architecture.md)、[项目环境](docs/project-environments.md)、[模型连接](docs/model-connections.md)、[项目机器人](docs/project-robots.md)和[会话展示](docs/codex-conversation.md)。

## 开发与测试

```bash
npm run check
npm test
npm run build
npm run package:source
```

单元/HTTP 测试使用临时 SQLite 与协议替身，不调用付费模型。需要测试 PostgreSQL 适配器时：

```bash
npm run db:up
npm run test:postgres
npm run db:stop
```

专用开发库为 `devport`，只监听 `127.0.0.1:54329`，密码自动生成；不是个人版依赖。`npm start` 是 PostgreSQL/Bearer 开发入口，`npm run studio:fixture` 是隔离的界面演示，不是个人使用入口。数据库运维见[开发库说明](docs/database.md)，容器和真实渠道测试见[验证指南](docs/verification.md)。

## 安全与限制

- 只监听本机；不是可直接暴露公网的多租户服务。运行可信代码，使用最小权限、可撤销的模型和 Git 凭证。
- 容器采用非 root、只读根文件系统、资源限制和禁止提权；尚无完整出站域名控制、磁盘配额或不可信租户隔离。
- 任务串行、审批只对当前请求有效；重启中断未完成任务，不自动重放副作用。
- 模型密钥会交给编码工具进程，同容器恶意代码可能读取；加密存储不是硬件密钥保险库。
- 平台不提供专门的一键 commit/push、PR/MR 或部署按钮；编码工具可在项目仓库内执行这些操作，过程会出现在终端、会话和 Diff 中。
- 文件夹展示仓库接入信息，不是源代码编辑器。通知回执表示企微、公众号或 ClawBot 服务端接受，不保证已读或恰好一次送达。

更多边界见 [SECURITY.md](SECURITY.md)。

## 参与开源

[贡献指南](CONTRIBUTING.md) · [社区准则](CODE_OF_CONDUCT.md) · [更新记录](CHANGELOG.md) · [版本发布流程](docs/release.md)

源码采用 [Apache-2.0](LICENSE)，附 [NOTICE](NOTICE) 与[第三方声明](THIRD_PARTY_NOTICES.md)。编码工具及依赖遵守各自许可证，尤其 Claude SDK/CLI 的厂商条款。

`npm run package:source` 在 `.data/releases/` 生成白名单源码归档与 SHA-256，不包含运行数据、凭证或依赖目录。`private: true` 防止误发 npm。GitHub Actions 的手动演练只生成候选文件，版本标签通过验证后生成 Release 草稿，由维护者复核后公开。
