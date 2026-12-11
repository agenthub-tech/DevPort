# macOS App

## 安装

1. 「关于本机」显示 Intel 处理器：选择 `DevPort-<版本>-macOS-x64.dmg`；显示 Apple M 系列芯片：选择 `DevPort-<版本>-macOS-arm64.dmg`。要求 macOS 13.5+。
2. 打开 DMG，将 DevPort 拖入 Applications。退出旧版后替换 App，不删除 `~/.devport`。
3. 推出磁盘映像，在「应用程序」双击 DevPort。浏览器自动打开，菜单栏出现状态图标；首次设置管理员密码，以后用密码登录。
4. 安装并启动 Docker Desktop，在网页中准备项目镜像、添加模型连接和项目。App 已包含匹配芯片的 Node 和 SQLite，不需要安装 Node、PostgreSQL 或宿主机开发工具链。

App 是原生 Swift/AppKit 菜单栏程序，不是 Electron，也不是将网页嵌入桌面窗口。网页关闭后服务继续运行。它不随开机自动运行；关机或休眠时无法继续企微开发。

## 菜单栏

| 状态/操作 | 行为 |
| --- | --- |
| 启动中 / 运行中 / 已停止 / 异常 | 图标、提示和菜单标题同步显示，运行时每 10 秒检查服务健康 |
| 打开 DevPort | 打开默认浏览器；已停止时启动，首次设置入口只通过本机生成 |
| 启动 / 停止 / 重启服务 | 停止和重启前确认；保留项目、密码与配置，中断进行中的任务，不删除项目容器 |
| 重设管理员密码 | 本机确认后打开一次性恢复链接，不打印到启动日志 |
| 打开数据文件夹 / 查看启动日志 | 默认 `~/.devport` 与其中的 `desktop.log`；只记录生命周期，不记录模型密钥、恢复链接或完整服务输出 |
| 停止并退出 | 正常关闭 App 自己启动的服务，释放端口，退出菜单栏 |

重复打开同一数据目录的 App 会转到已有实例，不产生多个写者或菜单栏图标。若源码脚本已在运行，App 显示「已连接已有服务」，只打开网页；不能停止/重启不归它管理的服务。退出 App 不影响该服务；要改由 App 管理，请先正常退出原脚本，再打开 App。

端口冲突会提示错误，不抢占其他程序的端口。服务意外退出不自动重放开发任务；从菜单栏重新启动。退出不等于停止 Docker Desktop 或永久删除容器，容器生命周期仍在项目设置中管理。

## 数据、升级和恢复

App 默认沿用 `~/.devport`，和源码/脚本运行包共用同一数据格式。先在网页备份，等任务结束，再从菜单栏退出并替换 App。不要并行运行不同版本或盲目降级。

需要自定义目录时（高级用法）：

```bash
open /Applications/DevPort.app --args --data=/绝对路径 --port=4312
```

从 Finder 打开默认仍使用 `~/.devport`，参数不会隐式保存。恢复到空目录时使用随包 Node 和恢复脚本：

```bash
/Applications/DevPort.app/Contents/Resources/payload/bin/node \
  /Applications/DevPort.app/Contents/Resources/payload/app/scripts/restore-personal.mjs \
  /绝对路径/backup.tgz /绝对路径/空目录
open /Applications/DevPort.app --args --data=/绝对路径/空目录
```

完整备份、重建容器和恢复后企微重启规则见 [个人指南](personal.md)。卸载 App 不删除个人数据。

## 构建与验证

在 macOS 安装 Xcode Command Line Tools，使用 Node 22+：

```bash
npm ci
npm run package:macos -- --arch=x64
npm run package:macos -- --arch=arm64
node scripts/verify-macos.mjs .data/releases/DevPort-0.1.0-macOS-x64.dmg
# 非本机芯片只能做静态检查，不能当作目标机器运行验收
node scripts/verify-macos.mjs .data/releases/DevPort-0.1.0-macOS-arm64.dmg --static-only
```

输出 DMG、SHA-256、构建清单以及便于本地验证的 `.app`。默认固定 Node 24.14.0，下载官方归档并校验官方 SHA-256；可用 `--node-version` 显式选受支持的完整 LTS 版本。生产依赖由锁文件安装；SQLite 优先使用匹配 Node ABI/架构的固定版本预构建文件，不可用时从锁定版本源码编译目标架构，不复制宿主机 `node_modules`。对 Node/SQLite/启动器逐一校验 Mach-O 架构，禁止假冒通用包。源码、许可证和文档走白名单，不打包开发者数据。

可在 Intel Mac 交叉编译 arm64 启动器并组装 arm64 Node/SQLite，但这**不等于已在 M 系列上运行通过**。`.github/workflows/macos.yml` 分别在 Intel/Apple Silicon runner 构建并验证；只有真实运行成功的报告才能标记该平台通过。验证使用临时数据和随机端口，不调用模型/企微，也不操作真实项目容器。涵盖 DMG 挂载、复制安装、签名、SQLite、原生 App 生命周期、重复启动、密码保留和外部服务归属。

## 签名与公证

默认构建仅 ad-hoc 签名，用于本机开发，不提供 Apple 开发者身份背书。下载后可能被 Gatekeeper 阻止；只在确认来源和校验和后通过系统「隐私与安全性」允许可信开发包，不建议关闭 Gatekeeper 或批量移除隔离标记。

公开发行前使用真实 Developer ID Application 证书及钥匙串中的公证配置：

```bash
npm run package:macos -- --arch=arm64 \
  '--identity=Developer ID Application: 真实名称 (TEAMID)' \
  --notary-profile=devport-release
```

流程对内层二进制、App 和 DMG 签名；签名版开启 hardened runtime，仅 Node 设置 V8 JIT 所需权限；提交 Apple 公证并核验 Accepted，附加并验证 ticket，最后计算 SHA-256。签名、公证需要维护者提供身份；默认 CI 不含证书、不会自动公开发布。尚未实测 Developer ID/公证流程，不宣称 Gatekeeper 验收已通过；自动更新和 Apple App Store 分发不在此版范围内。
