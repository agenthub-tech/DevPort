# 版本发布流程

维护者通过版本 PR 准备发行。合并到 `main` 后可以演练，推送版本标签后只会生成 GitHub Release 草稿。公开发布须由维护者复核并手动确认。仓库始终保留 `private: true`，不发布 npm 包。

## 1. 准备版本 PR

采用稳定版 `主版本.次版本.修订号`。不兼容变更升级主版本，向后兼容的新功能升级次版本，修复升级修订号。0.x 阶段在更新记录中明确不兼容变化和迁移步骤。下面以 0.2.0 举例，请按本次实际范围选版本。

在干净的工作区同步主分支，检查 [CHANGELOG.md](../CHANGELOG.md) 的「未发布」内容，写清用户可感知的变化、数据兼容性和升级前备份要求。

```bash
git switch main
git pull --ff-only origin main
git switch -c codex/release-0.2.0
npm ci
npm run release:prepare -- 0.2.0
npm run release:check -- v0.2.0
npm run check
npm test
npm run notices
npm run package:source
git diff --check
git diff -- package.json package-lock.json README.md CHANGELOG.md
```

`release:prepare` 只修改上述四个文件，按 UTC 日期将未发布内容移到新版本。它拒绝空说明、重复版本、降级或预发布后缀，不会提交、打标签或推送。检查改动后按[贡献指南](../CONTRIBUTING.md)提交版本 PR，等待四项核心检查和两项 macOS 原生验证。合并后等 [main 的 CI](https://github.com/agenthub-tech/DevPort/actions/workflows/ci.yml?query=branch%3Amain) 成功。

## 2. 演练

在 [Actions → Release](https://github.com/agenthub-tech/DevPort/actions/workflows/release.yml) 选择 **Run workflow** 和 `main`。工作流要求当前提交就是 `main` 的最新提交且对应的 push CI 已通过。演练允许存在「未发布」内容，使用当前清单版本，发行说明标明演练。它跳过写入草稿的作业，也不创建标签。

- `validate` 检查提交、CI、版本、锁文件、README 和更新记录。
- `macos` 在 Intel 与 Apple Silicon 上分别打包、安装并测试 App 生命周期。检查两个原生报告的 `status` 均为 `passed`。
- `assemble` 只收录白名单源码包、两个 DMG、精确版本的第三方声明和说明。它验证归档哈希、架构、签名状态和对应报告，并生成 `SHA256SUMS`。

下载 `devport-release-candidate`，解压后在目录中执行 `shasum -a 256 -c SHA256SUMS`，确认五项全部通过。Linux 可用 `sha256sum -c SHA256SUMS`。候选文件保留 14 天。演练产物仅供检查。

## 3. 锁定提交并生成草稿

确认版本 PR 已合并，「未发布」为空。重新同步本地 `main`，核对 `git log` 与演练的提交 SHA。若有新提交，先重新评估变更范围并演练。以下命令中的标签必须与版本一致。

```bash
git switch main
git pull --ff-only origin main
git log -1 --oneline
npm ci
npm run release:check -- v0.2.0
git tag -a v0.2.0 -m "DevPort 0.2.0"
git push origin refs/tags/v0.2.0
```

推送 `vX.Y.Z` 后，Release 为该提交重新构建并验证产物。仅 `draft` 作业有仓库写权限。它复查主分支、标签指向和校验和，使用已有标签创建[草稿](https://github.com/agenthub-tech/DevPort/releases)。草稿由维护者复核。公开仓库中有读取权限的用户可以下载 Actions 产物，请勿放入私钥、证书、凭证或用户数据。

## 4. 人工复核与故障处理

- 从草稿下载文件，重新校验全部 SHA-256，核对安装、升级、备份恢复及发行说明。检查[第三方声明](../THIRD_PARTY_NOTICES.md)、运行时与企业微信 SDK 的归属及再分发要求。
- 按 [SECURITY.md](../SECURITY.md) 确认私密漏洞报告入口可用。正式公开前提交测试报告，验证通知送达并清理测试内容。
- CI 生成的 DMG 仅供测试，只有 ad-hoc 签名，未经 Apple 公证。正式分发前按 [macOS 指南](macos.md) 完成 Developer ID 签名、公证和双架构复验。替换草稿附件后同步更新说明和校验和并再次验证。若仅发布源码，移除测试 DMG，更新说明和校验和，避免宣称已发布正式安装包。
- 条件满足后在 GitHub 手动选择 **Publish release**。暂时性失败可在 Actions 重跑失败作业，先确认已有草稿和附件状态。若代码或版本有误，走修复 PR 和新版本，保留旧标签。已发布版本有严重问题时在发行说明中标记影响、恢复建议和修复版本，涉及数据格式变化时先恢复兼容备份。
