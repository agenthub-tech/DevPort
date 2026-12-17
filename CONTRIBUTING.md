# 参与贡献

感谢参与 DevPort。先阅读 README、docs/architecture.md 与 docs/deployment-modes.md，区分当前能力和路线图。

## 本地开发

需要 Node.js 22 LTS 或更新的受支持 LTS，以及 npm、Git。`npm test` 自动构建前端后运行回归，干净检出无需预先准备资源；普通单元测试不需要 Docker、PostgreSQL、模型 Key 或机器人凭证。

```bash
npm ci
npm run check
npm test
npm run package:source
```

个人版用 `npm run personal -- --data=/绝对路径/独立开发目录`；需要 Docker。不要使用自己的日常工作室数据做破坏性验证。

无模型的 UI 演示用 `npm run demo`。真实数据库、镜像与环境验证分别使用：

```bash
npm run db:up
npm run test:postgres
npm run build:workspace
npm run test:workspace-image
npm run test:personal-docker
```

这些集成测试只操作自己的随机测试数据或容器，但镜像构建会下载公开依赖。不要在 CI 配置真实模型或企微密钥。真实模型验证会产生费用，须另行授权；协议替身结果不能冒充真实模型结果。

## 修改约定

- 使用现有 ES Modules 和命名风格，不为单个改动引入框架、配置体系或大型依赖。
- 渠道 SDK、验签、长连接、消息格式留在接入适配器；开发命令通过 DevelopmentController，不让渠道直接驱动 Docker。
- 不从请求正文信任 userId、管理员标识、项目归属或回执收件人；身份来自已认证会话或已验证绑定。
- 保持旧项目、对话、机器人路由兼容；数据库迁移只新增，不修改已应用的迁移。
- 修复附带回归测试。UI 改动检查键盘、中文输入、窄屏及流式状态；性能结论附测量条件。
- 交互遵循[交互约定](docs/interaction-design.md)：能读取不要求手填，合理默认、共享组件、低频折叠；简化操作不能省掉必要的安全确认。
- 不加入凭证、用户代码、运行数据库、备份、截图中的个人信息或真实聊天记录；不要上传 .data 或 .env。

## 提交改动

较大的需求先开 Issue 讨论边界。PR 写明问题、方案、验证命令、兼容性和未完成项；用脱敏截图说明界面修改。涉及安全问题不要开公开 Issue，见 SECURITY.md。

从最新 `main` 创建短期分支。没有写权限的贡献者先 Fork，以下示例的 `origin` 指自己有权限推送的仓库。使用 Fork 时先与上游同步。

```bash
git switch main
git pull --ff-only origin main
git switch -c fix/workspace-startup
# 完成修改和上面的本地验证后，只暂存本次改动
git add -p
git diff --cached
git commit -m "fix: 修复工作空间启动失败"
git push -u origin HEAD
```

1. 向 `agenthub-tech/DevPort:main` 提交 PR。未完成的改动可先用草稿。新文件需另外执行 `git add 文件路径`。用户可见的变更写入 [CHANGELOG.md](CHANGELOG.md) 的「未发布」。
2. 每次更新 PR 会取消同一 PR 的旧一轮检查。分支须与 `main` 同步，并通过 `checks (22)`、`checks (24)`、`postgres`、`workspace`。修改代码、运行时或打包配置等还会触发 macOS 双架构验证，触发时请等两项都通过。
3. 维护者核对改动和测试，解决所有评审讨论。当前单人维护允许零人批准，仍须走 PR。建议 Squash and merge。合并后仓库内的来源分支自动删除，在 Actions 复查 `main` 的 CI。

### 维护依赖

每周检查 Dependabot PR。对修改同一锁文件的 PR 逐个合并，每次先把下一个分支更新到最新 `main` 并等新提交的检查。失败时先看首个报错，只对临时故障重跑。

直接依赖保持精确版本。仅版本变化时，`npm ci` 后运行 `npm run notices` 核对 `.data/reports/THIRD_PARTY_NOTICES.md`。新增、删除依赖或变更许可证时，先审核上游条款和传递依赖，再改[第三方声明](THIRD_PARTY_NOTICES.md)中的组件与许可证表。正式发版参照[版本发布流程](docs/release.md)。

贡献者应有权提交相关代码。除明确另行约定外，提交给本项目的贡献按 Apache-2.0 授权；不要复制许可证不兼容或归属不明的代码。保持尊重、就事论事，不发布他人的隐私信息。维护者可关闭包含骚扰、歧视或泄露隐私的讨论。

公开仓库位于 https://github.com/agenthub-tech/DevPort 。安全问题不要通过公开 Issue 或 PR 披露，按 SECURITY.md 使用仓库的私密漏洞报告入口。行为准则相关报告使用仓库主页维护者列出的私密联系方式；不要用示例地址作为真实支持渠道。
