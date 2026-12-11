# 项目语言版本与编码工具

更新：2026-12-07。此功能首先面向个人工作室 Docker 环境；协议替身测试不代表真实模型服务可达。

## 使用

新建项目只需仓库地址、编码工具与兼容的模型连接。容器和代码就绪后即可进入所选编码工具或终端，不把依赖安装成功作为前提。创建、切换分支、重建和服务重启都不自动执行项目安装脚本。无法识别版本或安装失败只记录为初始化问题，不把正常运行的容器标为损坏。

在「系统」点击「准备工具链」可按检测或选择的版本安装 Node/Python/Java，不执行 npm、pip 或 Maven 构建。需要项目特定命令时使用终端或 Codex；标准项目也可展开「通用安装」，查看命令并点击「安装依赖」。显式准备期间暂停新任务和环境变更；失败后恢复可操作状态。配置已声明但尚未准备的工具版本不会静默回退到基础镜像版本，平台编码工具本身仍可启动。

需覆盖版本时，在「系统 → 项目设置」展开运行环境或相应仓库的语言版本下拉框。只出现仓库实际检测到的语言，不显示无关的 Node/Python/Java 配置；下拉提供自动、常用版本及已检测/配置的版本，不是完整远端版本索引。无需记忆版本格式。

版本优先级：仓库配置 → 项目配置 → 仓库版本文件 → 构建清单 → 默认值。项目配置只是所需语言的默认覆盖，不会让前端仓库额外安装 Java。安装成功记录具体版本与目录，后续安装、测试、工具执行和重建使用该版本，不自动升级。

- 支持 `.nvmrc`、`.node-version`、`.python-version`、`.java-version`、`.tool-versions` 中的数字版本。
- 识别 `package.json` 的 Volta/engines、`pyproject.toml` 的 requires-python、Maven 的 java.version / maven.compiler.release / source，以及 Gradle JavaLanguageVersion.of。
- 自动解析常见 Node semver 范围、LTS 别名，以及 Python 的逗号分隔范围、`==` 和 `~=`。优先选完全符合约束的产品默认版本系列，其次常用系列；仅部分兼容时使用范围交集中的具体版本。不支持的供应商字符串、表达式或范围会停止准备，并保留对应语言下拉供用户选择，不执行文本。不会执行版本文件、Mise 配置、Gradle 或 Maven 脚本来识别版本；不跟随符号链接。
- 仅在清单没有声明版本且界面未指定时，Node 默认 22、Python 默认 3.12、Java 默认 Corretto 21，计划明确标记「默认」。Java 采用 Amazon Corretto 的 OpenJDK 发行版；供应商特有的版本字符串需改为数字版本配置，不静默转换供应商。这些是产品默认值，不是新增环境变量配置项。
- Mise 使用固定版本及 SHA-256 校验，只允许内置 Node/Python/Java 安装器，不加载仓库的 Mise 配置、插件或 hooks；安装失败不退回镜像自带版本。无对应架构预编译版本则报错，不自动编译 Python/Node。
- Node/Python/Java 按需安装在项目工作区内，构建缓存也按项目隔离。若镜像内置 Node 满足请求且与已有版本锁一致，直接复用只读安装，省去重复下载；更换镜像不能使锁定版本漂移。命令 shim 按当前仓库目录选择版本；在多仓库工作区根目录遇到版本冲突会要求先进入目标仓库，而不是随机选一个。
- Maven 使用项目 Wrapper（若有），否则用基础镜像的 Maven；Gradle 必须带 Wrapper。Node 安装使用 npm ci/install，Python requirements.txt 创建 .venv 并安装依赖，同一仓库可同时准备两者。`pyproject.toml` 目前只识别 Python 版本，不自动推断 Poetry/uv 的完整依赖安装流程。

基础镜像的 Node/Python/JDK 是平台工具的运行依赖与兼容底座，不是项目版本限制。Codex/ACP 启动器使用固定绝对路径，不会因项目切到 Node 18/20 而跟着降级。

## 真实终端与自定义项目

项目电脑 → 终端是同一 Docker 容器里的真实 Bash/PTY，起始目录 `/workspace/repos`。支持 Enter、Tab、方向键、中文、Ctrl+C、Ctrl+L、交互式输入和尺寸调整；`cd`、环境变量等在同一 shell 会话中保留。切换电脑内应用不关闭终端，结束终端、页面关闭/刷新、断线或登出会结束 shell；不自动重放命令。停止、重建、切分支或备份前须结束活动终端。Codex 与终端能看到同一代码文件，但终端里临时 `export` 的变量不会自动传播到已运行的 Codex 进程；需要共享时将非敏感环境配置保存为项目脚本并在相应会话加载。

例如 Maven 项目自带 `setting.xml` 时，在后端目录执行 `mvn -s ./setting.xml -DskipTests test-compile`，或请 Codex 按项目文档执行已有脚本；文件名并不触发平台自动猜测。Maven 私服凭证、npmrc、Python 镜像等由项目配置处理，不与 Git Token 混用。终端默认不读取 shell profile，也不自动注入公共凭证；不能把只供通用安装临时使用的 Git 凭证当成整个容器已登录。

终端不是宿主机管理员入口：仍受非 root、只读根文件系统、CPU/内存/PID 配额限制，不提供 sudo 或 Docker socket。代码和工作区内文件可持久化，但系统软件安装、任意 Dockerfile/Dev Container/Compose 导入、持久服务管理尚未实现；复杂系统依赖仍需维护基础镜像，不能宣称已支持所有技术栈。

## 私有 Git 依赖

依赖可以来自不同 Git 服务。在公共设置保存每个服务的 HTTPS 地址与只读凭证；安装时按依赖实际请求的协议、主机和端口匹配，不复用其他主机的 Token。当前仓库选择的凭证优先，其次项目其他仓库的明确选择，最后采用公共设置中该主机唯一的凭证；存在多个身份且项目没有明确选择时不猜测。

常见 `git@host:team/repo.git`、`ssh://git@host/team/repo.git` 和默认 SSH 端口 22，在该主机只有一个可确定的 HTTPS 服务时临时转换为 HTTPS，再使用该服务的凭证。转换只对安装进程生效，平台不改写仓库地址、依赖声明或全局 Git 配置；包管理器正常生成锁文件不受影响。非标准 SSH 端口、纯 SSH 服务、独立 SSH 密钥/Agent、主机别名，以及私有 npm/PyPI/Maven 仓库认证仍需专门支持，不宣称已覆盖。

通用安装使用的 Git 凭证仍经安装进程环境临时传递，不写入 Docker 创建参数、源代码或共享配置文件。Git helper 按目标服务返回对应凭证；安装进程及其子进程能读取注入的凭证，因此仅运行可信项目并使用最小权限 Token。通用安装的 Git/SSH 禁止交互式密码输入；认证失败立即显示原因，修正凭证或授权后重新执行「安装依赖」。这组仅安装使用的临时凭证不会进入长期容器配置。

项目每个仓库明确选择的 Git 凭证会用于容器内开发：平台在该仓库的本地 Git 配置中设置主机级 credential helper，并在工作区内保存仅当前用户可读写的凭证文件；Token 不写入 `.git/config`。终端和 Codex 在对应仓库执行 Git fetch/pull 时由 helper 读取，修改或删除项目绑定、更新公共凭证都会刷新配置和凭证文件，无需重建容器。helper 只返回主机和用户名完全匹配的记录；同一容器内的项目代码仍可能读取凭证文件，因此只保存最小权限、可撤销的 Token。未绑定的仓库或主机不会获得 helper。

新建和重建的容器启用 Docker `--init` 回收孤儿进程。安装重试会保留代码升级缺少 init/凭证组件的旧容器。已出现 Docker 无法移除的 zombie PID 时，需要先重启 Docker Desktop（会影响其他容器），再重试；平台不会擅自重启整个 Docker 或删除工作区。

## 可替换编码工具

| 工具 | 接入协议 | 支持的模型连接 |
| --- | --- | --- |
| Codex（默认，0.153.4） | App Server | OpenAI Responses |
| Claude Code | Claude Agent SDK 的 ACP 适配器，`@agentclientprotocol/claude-agent-acp@0.113.0` | Anthropic Messages |
| Kimi Code | `@moonshot-ai/kimi-code@2.8.1`，`kimi acp` | Kimi、Anthropic Messages、OpenAI Chat Completions |
| WorkBuddy Code | `@tencent-ai/codebuddy-code@2.190.0`，`codebuddy --acp` | WorkBuddy 中国版 / 国际版 / iOA API Key |

公共设置只保存可复用模型连接；编码工具是项目选择，不是模型 ID 的别名。模型连接的 API 协议参与密文认证，旧连接按 Responses 兼容读取。已有连接不能原地更换协议，避免误影响其他项目；新建另一连接再切换。

Claude/Kimi/WorkBuddy Code 在首次选用时才构建工具镜像，复用基础镜像和 Docker 层缓存。工具版本由源代码注册表固定，不接受用户提供任意启动命令，也不把所有 CLI 塞进基础镜像。WorkBuddy Code 安装包较大，首次准备该镜像需要更多磁盘空间和时间。Claude 的 SDK/CLI 有独立的厂商使用条款，不因平台 Apache-2.0 授权而变成开源软件；WorkBuddy Code 的账号、服务与计费仍受腾讯条款约束；参见第三方声明。

Controller 不关心选了哪个工具。`src/agents/client.mjs` 创建执行适配器；Codex 使用现有 App Server，ACP 使用 v1 JSON-RPC。两者统一输出对话增量、工具记录、单次审批、完成或失败，继续复用网页 SSE、企微通知、取消、队列与最终测试/Diff 采集。ACP 的工具记录标为「工具」，不会把一般工具调用伪装成 Codex 命令或构造不存在的退出码。

ACP 只协商当前实现的能力：不让编码工具通过反向 RPC 读取控制服务文件或在宿主机开终端；需要文件或 shell 时由工具在容器内执行。三款固定版本均选择 ACP `default` 手动审批模式（Kimi 的内部配置名为 manual，不能混用）。只接受单次允许/拒绝，不默认永久授权、不启用 YOLO/bypass；无法识别的请求或多选问题取消，不猜答案。原生 CLI 的斜杠命令、交互问题、图片/音频、MCP 管理界面未全量移植。

更换工具/工具版本或模型连接后开启新的底层会话，旧历史仍可查看，不把 Codex 线程 ID 交给 Claude/Kimi/WorkBuddy Code。每项任务冻结工具版本和模型连接版本；旧 Codex 线程在未更换配置时继续兼容恢复。

## 升级与恢复

首次准备基础镜像或某个编码工具镜像时，系统显示当前阶段、构建步骤和已用时间；界面不展示 Docker 日志、构建命令或密钥，失败时只给出检查提示，详细错误写入本机服务日志 `desktop.log`。基础镜像和 WorkBuddy Code 等较大的工具镜像可能需要较长时间，进度停在某个构建步骤表示该层仍在下载或安装，并不伪造剩余时间。

已有项目会在服务启动时比较容器实际镜像 ID 与当前 Codex、Claude Code、Kimi Code、WorkBuddy Code 目标镜像。Codex 基础镜像记录 Codex 版本；Claude/Kimi/WorkBuddy 派生镜像还记录所用基础镜像 ID，因此基础镜像更新也会触发这些派生环境升级。发现差异时，项目系统页显示「升级运行环境」。确认后先在旧容器仍运行期间准备新镜像，再检查活动任务和终端，空闲时删除旧容器并用同一代码目录、Codex 状态目录、ACP 状态目录和工具链配置重建。代码、未提交修改、对话、密钥和已安装语言工具链保留，但当前轮次、shell 和进程会中断；有活动任务、终端或维护操作时不会开始。镜像准备失败时旧容器保持运行并继续可用；只有旧容器已经移除而新容器创建失败时才标记环境异常。仅替换 App 不会在后台自动批量重建容器。

保存语言版本或编码工具后，当前项目保留代码重建基础容器，不自动安装依赖。需要新的项目工具版本时执行「准备工具链」。重建期间不能把任务发到旧环境。切换工具不会自动复制对话上下文；其他项目不受影响。

切换分支后刷新环境检测结果，不执行新分支脚本。安装失败保留已经切换的分支与脚本产生的文件，不自动回滚或清理代码。升级时，旧版待安装或纯安装失败的环境，在确认容器仍运行且无恢复/重建要求后转为基础可用，并保留安装错误；不把安装标记为完成。不唤醒停止、归档、缺失或待恢复的环境，也不在重启时执行安装。

备份包含设置、代码、会话文件和已锁定的语言版本；不包含工具链安装目录、构建缓存和 Python .venv。恢复后按锁定版本重新安装，需要网络。不能把这类备份当成完全离线开发镜像。

## 验证入口

```bash
npm test
npm run build:workspace
npm run test:toolchains-docker
npm run test:agents-docker
npm run test:personal-docker
node --test test/automatic-environment-docker.integration.mjs
node --test test/installation-git-docker.integration.mjs
node --test test/terminals.test.mjs test/automatic-environment.test.mjs
node --test test/terminal-docker.integration.mjs
```

`test:toolchains-docker` 在临时容器实际安装 Node20/Python3.12/Java21 并编译 Java；`test:agents-docker` 构建三款工具镜像，在禁网容器协商真实协议与安全模式，不发模型任务。单元/HTTP 测试覆盖流式、审批、拒绝、取消、续聊、工具切换、版本优先级和输入安全。实际模型响应、特定项目构建和各架构支持需分别验证，不能由协议握手推断已完成真实端到端验收。

完整语言安装、生命周期和真实模型测试需分别执行；一次环境检查不能外推到其他镜像、项目或架构。发布判定只采用当前版本可复现的测试结果。

参考：[Mise 设置](https://mise.jdx.dev/configuration/settings.html)、[Claude ACP](https://github.com/agentclientprotocol/claude-agent-acp)、[Kimi ACP](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp)、[Kimi 环境变量](https://moonshotai.github.io/kimi-code/en/configuration/env-vars)、[WorkBuddy Code ACP](https://www.workbuddy.ai/docs/zh/enterprise/222639544151072768)。
