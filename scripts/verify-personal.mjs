import { readFile, writeFile, mkdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { personalConfig } from '../src/personal.mjs';
import { startServer } from '../src/server.mjs';
import { seedRepositories, samplePrompt } from './sample.mjs';
import { execute } from '../src/process.mjs';

if (!process.argv.includes('--confirm')) throw new Error('此验证会读取明确授权的 .env 模型/企微凭证、调用真实模型并发送企微测试消息。需要 --confirm。');
const userId = process.argv.find(argument => argument.startsWith('--userid='))?.slice(9);
if (!/^[\w-]{1,128}$/.test(userId || '')) throw new Error('请指定已授权的 --userid。');
const passwordFile = process.argv.find(argument => argument.startsWith('--password-file='))?.slice(16);
if (!passwordFile) throw new Error('请用 --password-file 指定仅本人可读的管理员密码文件；不会自动设置或重置已有密码。');
const passwordHandle = await open(passwordFile, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
let password;
try {
  const metadata = await passwordHandle.stat();
  if (!metadata.isFile() || metadata.size > 1024 || process.platform !== 'win32' && ((metadata.mode & 0o077) || metadata.uid !== process.getuid())) throw new Error('密码文件必须为仅当前用户可读写的普通文件。');
  password = (await passwordHandle.readFile('utf8')).replace(/\r?\n$/, '');
} finally { await passwordHandle.close(); }
const source = await readFile('.env', 'utf8');
const allowed = new Set(['CODEX_API_KEY', 'CODEX_BASE_URL', 'CODEX_MODEL', 'WECOM_BOT_ID', 'WECOM_BOT_SECRET']);
const credentials = {};
for (const line of source.split(/\r?\n/)) {
  const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
  if (!match || !allowed.has(match[1])) continue;
  const value = match[2].trim();
  credentials[match[1]] = /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
}
if ([...allowed].some(name => !credentials[name])) throw new Error('授权的模型/企微配置不完整，不会输出凭证。');
const dataDir = resolve('.data/personal-validation');
const config = await personalConfig({ dataDir, port: 4312 });
config.allowLocalRepos = true;
const app = await startServer(config);
let cookie;
const api = async (path, input) => {
  const response = await fetch(`${app.url}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio', ...(cookie ? { Cookie: cookie } : {}) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
  if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
};
const report = { startedAt: new Date().toISOString(), database: 'sqlite', mode: 'docker', realModel: true, realWecom: true, status: 'preparing', checks: [] };
const save = async () => { await mkdir('.data/reports', { recursive: true }); await writeFile('.data/reports/personal-real-verification.json', app.platform.clean(JSON.stringify(report, null, 2)), { mode: 0o600 }); };
try {
  await api(app.session.passwordConfigured ? '/api/session' : '/api/session/setup', { code: app.session.bootstrap, password });
  password = '';
  if (Object.values(app.settings.value.projectWecom).some(record => record.botId === credentials.WECOM_BOT_ID)) throw new Error('验证机器人已归属一个项目；拒绝复用到新验证项目。请提供独立机器人，不会调用模型或改动原项目。');
  const previous = app.platform.connections.list().find(record => record.name === '个人真实验证连接');
  const model = await api(`/api/model-connections${previous ? `/${previous.id}` : ''}`, { name: '个人真实验证连接', model: credentials.CODEX_MODEL, baseUrl: credentials.CODEX_BASE_URL, apiKey: credentials.CODEX_API_KEY, confirmLocalHttp: true, ...(previous ? { version: previous.version } : {}) });
  const repositories = await seedRepositories(join(dataDir, 'samples', `${Date.now()}`));
  const baseline = new Map();
  for (const repository of repositories) baseline.set(repository.name, (await execute('git', ['-C', repository.url, 'rev-parse', 'HEAD'])).stdout.trim());
  const result = await api('/api/projects', { name: `个人开箱验证 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, modelConnectionId: model.id, repositories });
  if (result.workspace.status !== 'ready') throw new Error(result.workspace.error || '工作区未就绪');
  report.projectId = result.project.id; report.workspaceId = result.workspace.id; report.container = result.workspace.container;
  const details = JSON.parse((await execute('docker', ['inspect', result.workspace.container])).stdout)[0];
  if (!details.State.Running || details.Config.Labels['devport.installation'] !== config.installationId || !details.HostConfig.ReadonlyRootfs || details.Mounts.some(mount => mount.Source.includes('docker.sock'))) throw new Error('开发容器安全检查失败');
  report.checks.push('SQLite + 拥有者会话 + API 创建独立容器与双仓库；容器权限检查通过');
  report.modelCheck = await api('/api/connections/check', { type: 'model', id: model.id, confirm: true });
  report.checks.push('容器内真实模型连接测试通过');
  const robotEndpoint = `/api/projects/${result.project.id}/wecom`;
  if (app.settings.value.wecom.botId === credentials.WECOM_BOT_ID) await api(robotEndpoint, { version: app.settings.value.version, importLegacy: true, confirm: true, enabled: true });
  else await api(robotEndpoint, { version: app.settings.value.version, botId: credentials.WECOM_BOT_ID, secret: credentials.WECOM_BOT_SECRET, enabled: true });
  for (const name of allowed) delete credentials[name];
  const authenticationDeadline = Date.now() + 60000;
  while (app.personal.wecom(result.project.id).status !== 'authenticated' && Date.now() < authenticationDeadline) await new Promise(resolve => setTimeout(resolve, 1000));
  if (app.personal.wecom(result.project.id).status !== 'authenticated') throw new Error('企微认证超时');
  const binding = await api(`${robotEndpoint}/bind`, {});
  const instruction = `个人版真实验证已准备好（独立样例，不影响原项目）。此机器人只连接 ${result.project.name}。请在此单聊依次发送：\n${binding.command}\n${samplePrompt}\n若收到审批提示，请核对后批准。`;
  const receipt = await app.personal.gateways.get(result.project.id).client.sendMessage(userId, { msgtype: 'markdown', markdown: { content: instruction } });
  if (receipt?.errcode !== 0) throw new Error('企微测试指引未收到成功回执');
  report.status = 'waiting_real_message'; await save();
  const deadline = Date.now() + 20 * 60000;
  console.log(`READY: ${app.url}\n已向指定企微用户发送绑定与任务指引，请在机器人私聊完成操作。\n项目：${result.project.id}\n绑定命令：${binding.command}`);
  const seen = new Set();
  while (Date.now() < deadline) {
    const task = app.platform.state.tasks.find(entry => entry.projectId === result.project.id && entry.source === 'wecom');
    if (task && !seen.has(task.status)) { console.log(`${task.id}: ${task.status}`); seen.add(task.status); }
    if (task && !['queued', 'running', 'waiting_approval', 'cancelling'].includes(task.status)) {
      report.taskId = task.id;
      if (task.status !== 'completed' || task.repositories.length !== 2 || task.repositories.some(repository => repository.test.status !== 'not_run' || repository.head !== baseline.get(repository.name) || !repository.diff)) throw new Error(task.error || `真实任务未通过：${task.status}`);
      for (const repository of repositories) {
        const filename = repository.name === 'frontend' ? 'format-total.test.mjs' : 'calculator.test.mjs';
        if (await app.runtime.evidence(result.workspace, repository.name, filename) !== await readFile(join(repository.url, filename), 'utf8')) throw new Error('原始测试发生变化，不能通过验收。');
      }
      if (task.wecomDelivery?.status === 'completed' && task.wecomDelivery.errcode === 0) {
        report.verificationTests = [];
        for (const repository of task.repositories) {
          const test = await app.runtime.run(result.workspace, 'node', ['--test'], { cwd: join(app.runtime.cwd(result.workspace), repository.name) });
          report.verificationTests.push({ repository: repository.name, output: test.stdout + test.stderr, status: 'passed' });
        }
        report.checks.push('真实企微入站 → 已绑定本人 → 容器 Codex → Diff 与结果成功回执；验收脚本显式重跑两仓库原始测试通过');
        report.status = 'passed'; report.finishedAt = new Date().toISOString(); report.delivery = task.wecomDelivery;
        await save(); console.log('PASSED: 个人 SQLite / Docker / Codex / 企微真实闭环'); break;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (report.status !== 'passed') { report.status = 'waiting_user'; await save(); console.log('尚未完成真实企微入站验证，服务继续运行，不能视为通过。'); }
} catch (error) { report.status = 'failed'; report.error = app.platform.clean(error.message); await save(); console.error(report.error); }
password = '';
console.log(`个人界面入口：${app.url}/（使用管理员密码登录）`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close());
