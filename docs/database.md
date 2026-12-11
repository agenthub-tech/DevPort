# PostgreSQL 开发环境与数据层

本文件描述 DevPort 的 PostgreSQL 开发数据层。个人版使用 SQLite，详见 [个人版指南](personal.md)，不需要本页开发库。

## 一键启动

```bash
npm ci
npm run db:up
npm run build
npm run studio:fixture
```

开发库监听 `127.0.0.1:54329`，数据库和开发角色为 `devport`。镜像为 PostgreSQL 17 Alpine，Compose 固定 17.12 对应的镜像摘要。数据保存在独立的 `devport-development_postgres-data` 卷中，内存上限 1 GiB、CPU 上限 2；不是实际常驻资源用量。

数据库、Compose、持久卷、应用连接名与排他锁统一使用 DevPort 命名。首次开源基线全新初始化，不自动导入其他安装的数据。

`db:up` 首次生成随机密码，只保存到权限 0600 的 `.data/development/database-password` 和 `database.json`，不输出到终端、不提交源码。Compose 通过文件 Secret 注入，不使用固定弱口令或免认证主机连接。凭证文件和数据卷必须一起保留；不要删除密码文件后试图用新密码访问旧卷。

`npm run db:status` 查看容器状态，`npm run db:stop` 只停库、保留数据卷。不要使用 `docker compose down -v` 清理有用数据。开发角色拥有初始化管理权限，只适用于本机开发；正式部署需独立服务账号、受限权限、TLS 与备份策略。

普通 `npm start` 默认使用 PostgreSQL 的 `app` schema 与 `.data` 工作区；界面验证使用 `studio_fixture` schema 与 `.data/studio-ui`。两者分开保存，不能把样例任务视为真实模型任务。隔离测试只创建随机 `test_*` schema。

本机配置无需填写环境变量；正式部署只用 `DATABASE_URL` 覆盖数据库连接。这个值属于部署凭证，不属于项目业务配置；服务不将它传给 Codex 子进程。已有模型主密钥仍使用 `SECRETS_KEY_FILE` 或数据目录中的受限主文件，**主密钥不写入 PostgreSQL**。

## 持久化方式

- 按实体保存 `projects`、`workspaces`、`conversations`、`tasks`、`approvals`、`messages`、`bindings`；不是把整个 state.json 放进一个数据库字段。
- 每个实体一行 JSONB，关键关联生成独立列，建立主键、外键、去重约束与任务历史/状态索引。模型连接和不可变版本单独成表，敏感值仍为 AES-256-GCM 密文。
- 一次状态保存的所有实体变更在同一事务提交；只写改变的行，不重写未变化的历史记录。无变化时不更新实体行。
- SQL 文件按顺序执行，记录 SHA-256 校验和。已执行迁移不得原地修改；缺少已应用迁移、校验和不同或版本过新会拒绝启动。
- 每个数据库/schema 持有会话级 advisory lock，第二个同源服务或导入进程被拒绝，避免现有内存调度器多写者覆盖。不同 schema 不代表正式多租户权限隔离。
- 数据库断连时关闭 SSE、拒绝 API 并中止运行中的任务，不重连后自动续跑，不回退写 JSON。状态写入失败后同样停止继续写入，防止脏内存被下一次请求误保存；恢复后需重启并检查工作区。
- 重启将运行中/排队中任务标为中断、待审批标为过期，不重放副作用。数据库已经提交但尚未回复的请求可以通过消息幂等键查询。
- 原始日志的 NUL 和不完整 Unicode 字符使用可逆编码保存；读取时无损恢复，用户对象不会与内部编码标记混淆。不删日志、不伪造测试通过。

**当前性能边界**：调度器仍持有启动时加载的实体集合，每次保存仍在内存中计算快照差异；任务日志/Diff 暂在任务行内，没有完成分段制品和数据库查询式历史分页。已消除整份历史 JSON 的磁盘重写，但不承诺任意规模、数据库故障自动切换或完整并发性能。

旧 JSON 适配器仅用于无数据库的隔离协议测试和旧验证脚本，不是正式服务失败时的备用数据源。

## 显式迁移旧 JSON

先停止旧服务、备份源目录和主密钥，确认目标为空。工具不会读取 `.env`、不会自动迁移业务环境变量，也不会移动工作区或修改 Git 文件。

```bash
npm run db:import -- --source=.data/studio-ui --schema=studio_fixture --confirm
```

此命令只适用于相同 DevPort 数据格式的 JSON 开发样例，不是实验版品牌数据或 SQLite 到 PostgreSQL 的迁移工具。涉及真实项目时须单独确认格式、主密钥和工作区路径。

导入会校验模型密文可用主密钥解密，再将连接版本及全部业务集合放在一个事务中写入。失败全量回滚；重复同一内容返回已经导入；目标已有不同数据时拒绝覆盖/合并。原 JSON、密钥和工作区保持原位，作为迁移前证据；切换成功后服务只读写 PostgreSQL，不双写。

新数据库为空而数据目录存在旧 state.json 时，服务拒绝展示空平台，明确要求导入。旧服务需真正停止：旧 JSON 进程不认识数据库锁，不能与新进程一起修改同一个工作区。

## 备份恢复

数据库备份不能替代工作区和主密钥备份。先停应用写入，记录镜像摘要与迁移版本，再分别备份：

1. 用 `pg_dump -Fc` 备份数据库或指定 schema；以下示例只导出开发样例，文件含任务内容，应限制权限。

```bash
umask 077
mkdir -p .data/backups
docker compose exec -T postgres pg_dump -U devport -d devport -Fc --schema=studio_fixture > .data/backups/studio-fixture.dump
```

2. 备份匹配的数据目录（工作区、Codex 状态、管理令牌）与原模型主密钥；外部主密钥单独加密保管，不能用新生成密钥替代。
3. 先恢复到隔离数据库，用 `pg_restore --no-owner` 导入，恢复匹配工作区路径与主文件权限，再用同版本服务启动、验证连接和任务记录。
4. 验证完成后才考虑切换正式入口。不要向正在运行的库直接 `--clean` 恢复，不能仅回退旧 JSON 而忽略迁移后新增任务。

**完整 pg_dump/pg_restore 灾难恢复演练仍待实施**，数据库重开测试不能代替它。

## 验证命令

```bash
npm test
npm run test:postgres
```

前者不依赖数据库；后者必须连接本机开发 PostgreSQL，创建随机测试 schema，结束仅清理这些 schema。覆盖真实 SQL 迁移、单实例锁、增量写入、外键回滚、加密版本、显式导入、HTTP/队列/App Server 测试替身、任务版本冻结、重启中断及数据库断连拒绝。不会连接真实模型或企微，也不会修改真实工作区容器。

每次发行须重新运行集成测试，并由维护者把结果保存在非公开的本地发布记录中。
