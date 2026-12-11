# 验证指南

测试结果必须对应当前源码、镜像和发行包。历史环境中的结果不自动作为当前版本的证据，也不能跨版本或跨架构外推。

## 无业务凭证的回归

```bash
npm ci
npm run check
npm test
npm run build
npm run package:source
```

覆盖认证、SQLite、Controller、项目、流式事件、审批、恢复、工具协议、企微、公众号、ClawBot 协议替身与发行白名单。协议替身不证明模型、Docker 或真实消息通道可用。前端构建体积报告生成在 `.data/reports/studio-build.json`。

## PostgreSQL

```bash
npm run db:up
npm run test:postgres
npm run db:stop
```

测试连接真实开发库，使用随机 schema，并清理自己创建的 schema；不读取其他项目库。覆盖迁移校验、写锁、事务回滚、密文、重启恢复和故障关闭。

## Docker 与语言工具链

```bash
npm run build:workspace
npm run test:workspace-image
npm run test:toolchains-docker
npm run test:personal-docker
npm run test:agents-docker
```

- `test:workspace-image`：实际 Java/Maven 执行与 Codex App Server 配置握手，不推理。
- `test:toolchains-docker`：分别下载 Node 20、Python 3.12、Java 21，核对仓库版本与 Java 编译。需可用网络和足够磁盘空间。
- `test:personal-docker`：真实环境初始化、启停、保留代码重建、备份和空目录恢复。
- `test:agents-docker`：构建 Claude/Kimi/WorkBuddy Code 派生镜像，禁网容器内协商真实 ACP 与审批模式，不调用模型。

下载失败、超时或磁盘不足属于未通过，不能跳过后计为成功。工具握手成功不能代替真实模型开发任务。

## 真实开发闭环

使用专用测试项目和最小权限凭证，由用户明确授权模型费用及企微测试消息。

诊断脚本 `verify:codex`、`verify:docker`、`verify:wecom`、`verify:wecom-task` 用于开发排查，需要显式提供专用测试项目和当前版本配置，不属于个人版安装流程。这些脚本可能修改样例代码、创建容器、调用付费模型或发送消息，运行前阅读脚本并确认参数，不在 CI 无条件执行。环境变量模型配置必须同时提供 API 基础地址、模型 ID 和 Key。

验收至少核对：原始测试先失败、真实入站创建任务、模型仅修改预期实现、验收脚本显式重跑原始测试通过、Diff 与 HEAD 一致、同会话继续开发、审批/拒绝/取消、企微服务端回执。日常任务结束不强制测试；脚本独立复核的输出保存在报告的 `verificationTests`，不写回任务冒充编码工具输出。`errcode=0` 不等于用户已读。

## 发行包与界面

独立包用 `node scripts/verify-package.mjs /归档路径` 核验校验和、解压、随包 Node/SQLite、首次设密、空工作室和重复启动。每种系统/架构独立验收，不外推。

浏览器在「接待台 → 帮助 → 诊断」检查镜头与大量项目场景。保持前台，记录设备、浏览器、视口、平均 FPS、最慢分段 P95 和掉帧，不能用 CPU 时间或历史最好一轮结果代替当前 GPU/帧率验收。

发布验证结果应与版本、日期和测试命令一同归档；包含本机路径、身份或代码的报告不得随源码分发。
