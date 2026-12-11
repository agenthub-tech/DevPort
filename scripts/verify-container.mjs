import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { loadEnv, readConfig, redact } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';
import { execute } from '../src/process.mjs';
import { AppServer } from '../src/app-server.mjs';
import { seedRepositories } from './sample.mjs';

await loadEnv();
const dataDir = resolve('.data', 'verifications', `${new Date().toISOString().replaceAll(':', '-')}-container`);
const config = await readConfig({ storage: 'json', mode: 'docker', dataDir, port: 0, allowLocalRepos: true, wecomBotId: '', wecomBotSecret: '' });
const report = { startedAt: new Date().toISOString(), mode: 'container-smoke', realContainer: true, realModelInference: false, realWecom: false, status: 'running', checks: [] };
let app;
let workspace;
let client;
try {
  report.dockerVersion = (await execute('docker', ['info', '--format', '{{.ServerVersion}}'])).stdout.trim();
  report.imageId = (await execute('docker', ['image', 'inspect', config.image, '--format', '{{.Id}}'])).stdout.trim();
  report.checks.push('Docker 引擎健康，工作区镜像可用');
  app = await startServer(config);
  const response = await fetch(`${app.url}/api/projects`, { method: 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '容器环境独立验证', allowedUsers: ['developer'], repositories: await seedRepositories(join(dataDir, 'samples')) }) });
  const created = await response.json();
  assert.equal(response.status, 201, created.error);
  workspace = created.workspace;
  assert.equal(workspace.status, 'ready', workspace.error);
  report.checks.push('通过平台创建真实容器并克隆前后端两个仓库');
  const inspected = JSON.parse((await execute('docker', ['inspect', workspace.container])).stdout)[0];
  assert.ok(inspected.Config.User && !/^0(?:[:]|$)|^root(?:[:]|$)/.test(inspected.Config.User));
  assert.equal(inspected.HostConfig.ReadonlyRootfs, true);
  assert.ok(inspected.HostConfig.CapDrop.includes('ALL'));
  assert.ok(inspected.HostConfig.SecurityOpt.includes('no-new-privileges'));
  assert.equal(inspected.HostConfig.PidsLimit, 256);
  assert.equal(inspected.HostConfig.Memory, 2 * 1024 ** 3);
  assert.ok(!inspected.Mounts.some(mount => mount.Source.includes('docker.sock')));
  assert.ok(!inspected.Config.Env.some(value => value.startsWith('WECOM_') || value.startsWith('CODEX_API_KEY=')));
  report.checks.push('非 root、只读根目录、禁提权、资源限制生效；未挂载 Docker Socket 或注入企微凭证');
  report.codexVersion = (await app.runtime.run(workspace, 'codex', ['--version'])).stdout.trim();
  report.baselineTests = [];
  for (const repository of created.project.repositories) {
    const cwd = join(app.runtime.cwd(workspace), repository.name);
    assert.equal((await app.runtime.run(workspace, 'git', ['status', '--porcelain'], { cwd })).stdout, '');
    const baseline = await app.runtime.run(workspace, 'node', ['--test'], { cwd, acceptCodes: [0, 1] });
    assert.equal(baseline.code, 1, `${repository.name} 原始测试应失败`);
    assert.match(baseline.stdout, /# tests 2\b/);
    assert.match(baseline.stdout, /# fail [1-9]\d*\b/);
    report.baselineTests.push({ repository: repository.name, ...baseline });
  }
  report.checks.push('容器内 Codex 可执行，两个仓库保持干净，原始失败测试可以执行');
  client = new AppServer({ command: 'docker', args: ['exec', '-i', '--workdir', app.runtime.cwd(workspace), workspace.container, 'codex', 'app-server'] });
  await client.start();
  const thread = await client.request('thread/start', { cwd: app.runtime.cwd(workspace), sandbox: 'workspace-write', approvalPolicy: 'on-request' });
  assert.ok(thread.thread.id);
  report.threadId = thread.thread.id;
  report.checks.push('容器内 App Server stdio 握手及 Thread 创建成功，未发起模型推理');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = redact(config, error.message);
  process.exitCode = 1;
} finally {
  client?.close();
  await app?.close();
  if (workspace) {
    try { await execute('docker', ['rm', '--force', workspace.container]); } catch (error) { report.cleanupError = redact(config, error.message); }
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(join(dataDir, 'report.json'), redact(config, JSON.stringify(report, null, 2)), { mode: 0o600 });
  console.log(`${report.status.toUpperCase()}: ${report.checks.length} 项容器检查\n报告: ${join(dataDir, 'report.json')}`);
  if (report.error) console.error(report.error);
  if (report.status === 'passed') console.log('仅验证容器环境和真实 App Server 协议，不代表真实模型或企微任务闭环通过。');
}
