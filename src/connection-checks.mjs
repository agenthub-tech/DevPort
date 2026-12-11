import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAgentClient } from './agents/client.mjs';
import { execute } from './process.mjs';
import { HttpError } from './platform.mjs';

export async function checkConnection(platform, type, input) {
  if (platform.connectionCheck || platform.maintenance) throw new HttpError(409, '已有连接测试或维护操作，请稍后重试。');
  if (input.confirm !== true) throw new HttpError(400, '请确认连接测试；模型测试会产生少量调用费用。');
  platform.connectionCheck = true;
  const runtime = platform.runtime;
  const id = `check_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const workspace = { id, container: `devport-${id}`, status: 'ready' };
  let client;
  let timer;
  let created = false;
  try {
    await mkdir(join(runtime.root(workspace), 'files', 'repos'), { recursive: true, mode: 0o700 });
    await mkdir(join(runtime.root(workspace), 'codex'), { recursive: true, mode: 0o700 });
    const record = type === 'model' ? platform.connections.resolve(platform.connections.reference(input.id)) : null;
    const repository = type === 'git' ? { url: input.url, gitConnectionId: input.id } : null;
    if (repository) platform.settings.gitFor(repository);
    const agent = input.agent || (record?.protocol === 'anthropic' ? 'claude-code' : record?.protocol === 'codebuddy' ? 'codebuddy-code' : ['kimi', 'openai'].includes(record?.protocol) ? 'kimi-code' : 'codex');
    await runtime.createContainer(workspace, { repositories: [], agent });
    created = true;
    if (repository) {
      await runtime.git(workspace, repository, ['ls-remote', '--exit-code', '--', repository.url, 'HEAD'], { timeout: 30000 });
      return { ok: true, scope: '已验证目标仓库读取权限，未测试写入权限。' };
    }
    client = createAgentClient(runtime, workspace, record, agent);
    const completion = new Promise((resolve, reject) => {
      client.on('failure', reject);
      client.on('request', request => { client.rejectRequest(request.id); reject(new Error('连接测试不授权工具执行。')); });
      client.on('notification', ({ method, params }) => {
        if (method === 'turn/completed') params.turn.status === 'completed' ? resolve() : reject(new Error('模型未完成测试响应，请检查模型 ID、权限及网关兼容性。'));
      });
      timer = setTimeout(() => reject(new Error('模型连接测试超时（60 秒）。')), 60000);
    });
    completion.catch(() => {});
    await client.start();
    const cwd = runtime.cwd(workspace);
    const response = await client.request('thread/start', { cwd, model: record.model, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' });
    await client.request('turn/start', { threadId: response.thread.id, cwd, input: [{ type: 'text', text: '只解释连通性：只回复 OK，不读取文件，不使用工具。 [fixture:connection]', text_elements: [] }], sandboxPolicy: platform.config.mode === 'docker' ? { type: 'externalSandbox', networkAccess: 'enabled' } : { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false } });
    await completion;
    return { ok: true, version: record.version, scope: platform.config.mode === 'fixture' ? '仅测试替身通过，不代表真实模型可达。' : '容器内实际模型响应通过；未验证代码修改和全部工具能力。' };
  } finally {
    clearTimeout(timer); client?.close();
    try {
      if (created && platform.config.mode === 'docker') {
        await runtime.inspect(workspace);
        await execute('docker', ['rm', '--force', workspace.container]);
      }
      await rm(runtime.root(workspace), { recursive: true, force: true });
    } catch (error) { throw new Error(platform.clean(`连接测试清理失败，保留目录以便恢复：${error.message}`)); }
    finally { platform.connectionCheck = false; }
  }
}
