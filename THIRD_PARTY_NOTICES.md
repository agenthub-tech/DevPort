# 第三方组件

项目自身采用 Apache-2.0；该授权不替代依赖、运行时或镜像中软件各自的许可证。DevPort 不是 OpenAI、腾讯或其他渠道厂商的官方产品，不授予其商标使用权。

## 直接 npm 依赖

| 组件 | 锁定版本 | 许可证 |
| --- | --- | --- |
| @wecom/aibot-node-sdk | 1.0.7 | MIT |
| @xterm/xterm | 6.0.0 | MIT |
| @xterm/addon-fit | 0.11.0 | MIT |
| better-sqlite3 | 11.10.0 | MIT |
| pg | 8.16.3 | MIT |
| qrcode-generator | 2.0.4 | MIT |
| semver | 7.8.6 | ISC |
| tar | 8.1.2 | BlueOak-1.0.0 |
| three | 0.187.0 | MIT |
| ws | 8.23.1 | MIT |
| esbuild | 0.28.2 | MIT |

以上来自锁定安装包的元数据，不是完整 SBOM。传递依赖见 package-lock.json；重分发时保留包内 LICENSE、COPYING、NOTICE 及要求的声明。升级依赖后重新核验此清单和传递依赖，不以“MIT 为主”代替逐项核验。

## 3D 场景素材

| 素材 | 文件 | 作者/来源 | 许可证 |
| --- | --- | --- | --- |
| Low-Poly Cat（工作间猫） | `client/assets/cat/workshop-cat.glb` | Vuena，https://github.com/Vuena/free-low-poly-animals-cc0 | CC0 1.0 |
| Ultimate Stylized Nature Pack（树木） | `client/assets/trees/*.glb` | Quaternius，https://poly.pizza/bundle/Ultimate-Stylized-Nature-Pack-zyIyYd9yGr | CC0 1.0 |

“Low-Poly Cat” by Vuena (Cute Pets & Wildlife), CC0 1.0。该模型包含 19 关节原生骨架、LOD0/LOD1、2048 px 的 albedo/ORM 贴图及 idle、idle_alt、walk、run、jump、eat、sit、sleep、attack、call、hit、death 十二段动画，可商用、修改和再分发。CC0 不要求署名，DevPort 仍保留来源、下载地址、文件哈希和授权文本；来源名称不代表 Vuena 对 DevPort 的背书。下载文件 SHA-256 为 `326acc214d5f700940df3313647464a5a74356c96eb412d4c841de0e8cbb1d6e`，详细记录见 `client/assets/cat/LICENSE.txt` 和 `client/assets/cat/manifest.json`。

“Ultimate Stylized Nature Pack” by Quaternius, via Poly Pizza, CC0 1.0。DevPort 选取其中五种低多边形树（阔叶、桦树、枫树、棕榈、松树），每种包含五个变体及 1024 × 1024 内嵌纹理；场景固定使用其中十个变体作为室外树木，可商用、修改和再分发。CC0 不要求署名，DevPort 保留来源页面、下载地址、压缩包与逐文件 SHA-256、三角形数和授权说明；来源名称不代表 Quaternius 或 Poly Pizza 对 DevPort 的背书。详细记录见 `client/assets/trees/LICENSE.txt` 和 `client/assets/trees/manifest.json`。

`tar` 8.1.2 要求 Node.js 22 或更新版本；项目运行与构建最低版本随之调整为 Node.js 22。

本次安装树核对发现 6 个生产依赖只声明 MIT、没有独立 LICENSE 文件：`@wecom/aibot-node-sdk`、`agent-base`、`https-proxy-agent`、`pg-types`、`pgpass`、`qrcode-generator`。`agent-base`、`https-proxy-agent`、`pg-types`、`pgpass` 的 README 包含完整 MIT 条款。`qrcode-generator` 的源码头保留了版权声明和 MIT 许可证链接。企业微信 SDK 1.0.7 的 npm 包和上游公开仓库均只声明 MIT，没有提供独立许可文本。再分发包含该 SDK 的 DMG 或镜像前，发行者必须保存上游许可声明并确认版权/归属要求，不能把本说明视为已补齐该组件的完整许可文本。esbuild 仅在构建时使用，不进入个人运行包。

## 运行时与开发镜像

- 独立个人包包含 Node.js：随包保留 NODE-LICENSE，其中涵盖 Node 捆绑组件声明。
- 前端包含 Three.js；esbuild 保留打包输入中可识别的许可证声明。
- 开发镜像包含 Debian、Node.js 22、Codex CLI 0.153.4、Git、Python、OpenJDK 17、Maven、curl 等组件。Codex CLI 使用 Apache-2.0；OpenJDK 使用 GPL-2.0 with Classpath Exception，Git 使用 GPL-2.0，Maven 使用 Apache-2.0。其他组件以所安装版本的版权文件为准。
- Dockerfile 不删除 /usr/share/doc 下的版权声明。发布二进制镜像时还必须核验对应源码、源代码提供义务、基础镜像和各软件的再分发条件，不能把整个镜像标成只有 Apache-2.0。
- Maven/Gradle Wrapper 和用户项目依赖属于用户仓库，运行时下载，遵循各自许可证。
- 版本管理器 Mise 固定为 2026.11.15（MIT），下载包按架构校验 SHA-256；项目按需下载的 Node/Python/Amazon Corretto 各自遵守原许可证，Corretto 为 OpenJDK 发行版（GPL-2.0 with Classpath Exception）；发布离线工具链需另做源码与声明核验。
- Claude 可选镜像安装 `@agentclientprotocol/claude-agent-acp@0.113.0`（Apache-2.0）及其依赖的 `@anthropic-ai/claude-agent-sdk@0.3.331`。SDK npm 元数据为 `SEE LICENSE IN README.md`，包含厂商许可条款及平台二进制；**不能将 Claude SDK/CLI 视为 Apache/MIT 开源依赖或未经核验公开再分发其镜像**。当前只按用户选择在本机安装，不发布该工具镜像。
- Kimi 可选镜像安装 `@moonshot-ai/kimi-code@2.8.1`（MIT）。可选镜像保留 `/opt/agent/node_modules` 中的许可证与安装锁文件；平台根 package-lock.json 不覆盖这些运行时安装依赖，发布者须分别保存 SBOM/锁文件并审查传递依赖。
- WorkBuddy Code 可选镜像安装 `@tencent-ai/codebuddy-code@2.190.0`。npm 包内 `LICENSE.txt` 为 MIT 形式的许可文本，但包元数据标注 `SEE LICENSE IN README.md`，产品账号、模型服务、计费及再分发条件仍须按腾讯条款核验。该包体积较大并包含平台二进制与多位供应商组件，不能只按顶层 LICENSE 推断整个安装树已完成合规审查；发布镜像前须单独保存许可证、锁文件和 SBOM。

目前没有发布公共镜像或正式二进制发行版。镜像 SBOM、漏洞扫描和各平台再分发核验是正式发布门槛，不能仅凭此摘要认定全部合规完成。
