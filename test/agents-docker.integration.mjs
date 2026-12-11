import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Runtime } from '../src/runtime.mjs';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { createAgentClient } from '../src/agents/client.mjs';
import { execute } from '../src/process.mjs';

for (const agent of ['claude-code', 'kimi-code', 'codebuddy-code']) test(`${agent} 真实容器 ACP 协商与手动审批模式，不调用模型`, { timeout: 1800000 }, async context => {
  const runtime = new PersonalRuntime({ mode: 'docker', image: defaultWorkspaceImage }, {});
  await runtime.prepareImage(agent);
  const container = `devport-agent-smoke-${randomUUID()}`;
  let client;
  context.after(async () => {
    client?.close();
    try { await execute('docker', ['rm', '--force', container]); } catch (error) { if (!/No such (object|container)/i.test(error.message)) throw error; }
  });
  await execute('docker', ['run', '--detach', '--name', container, '--network', 'none', '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory', '2g', '--cpus', '2', '--tmpfs', '/workspace:rw,mode=1777', '--tmpfs', '/tmp:rw,mode=1777', '--tmpfs', '/home/agent:rw,mode=1777', runtime.imageFor(agent)]);
  await execute('docker', ['exec', container, 'mkdir', '-p', '/workspace/repos']);
  const connection = agent === 'claude-code'
    ? { protocol: 'anthropic', baseUrl: 'https://example.invalid', model: 'claude-sonnet-4-5', apiKey: 'test-only-no-real-model' }
    : agent === 'codebuddy-code'
      ? { protocol: 'codebuddy', region: 'internal', baseUrl: '', model: 'hy3', apiKey: 'test-only-no-real-model' }
      : { protocol: 'kimi', baseUrl: 'https://example.invalid', model: 'kimi-for-coding', apiKey: 'test-only-no-real-model' };
  client = createAgentClient(new Runtime({ mode: 'docker' }), { container }, connection, agent);
  client.on('failure', () => {});
  await client.start();
  assert.equal(client.capabilities.loadSession, true);
  let result;
  try { result = await client.request('thread/start', { cwd: '/workspace/repos' }); }
  catch (error) {
    const session = await client.wire.request('session/new', { cwd: '/workspace/repos', mcpServers: [] });
    context.diagnostic(JSON.stringify({ modes: session.modes, configOptions: session.configOptions }));
    throw error;
  }
  assert.ok(result.thread.id);
});
