import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnv, readConfig, redact } from '../src/config.mjs';

await loadEnv();
const config = await readConfig();
const report = { startedAt: new Date().toISOString(), mode: 'wecom-transport', realWecom: true, realModelInference: false, status: 'running', checks: [] };
const directory = join(config.dataDir, 'verifications', `${report.startedAt.replaceAll(':', '-')}-wecom`);
await mkdir(directory, { recursive: true, mode: 0o700 });
try {
  const response = await fetch(`http://${config.host === '::1' ? '[::1]' : config.host}:${config.port}/api/state`, { headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, `平台状态接口返回 HTTP ${response.status}`);
  const { runtime } = await response.json();
  assert.equal(runtime.wecomStatus, 'authenticated', '企微长连接尚未认证成功');
  report.authenticatedAt = runtime.wecomAuthenticatedAt;
  report.checks.push('真实企微长连接认证成功');
  assert.ok(runtime.wecomLastMessageAt, '请先在企微单聊发送 /whoami，再执行验证');
  report.lastMessageAt = runtime.wecomLastMessageAt;
  report.checks.push('收到真实企微消息，不使用伪造消息帧');
  assert.ok(Date.parse(runtime.wecomLastReplyAt) >= Date.parse(runtime.wecomLastMessageAt), '最近消息尚无成功回复记录，请稍后重试');
  report.lastSuccessfulReplyAt = runtime.wecomLastReplyAt;
  report.checks.push('最近一条消息已通过企微 SDK 成功回复');
  report.modelKeyConfigured = runtime.modelKeyConfigured;
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = redact(config, error.message);
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(join(directory, 'report.json'), redact(config, JSON.stringify(report, null, 2)), { mode: 0o600 });
  console.log(`${report.status.toUpperCase()}: ${report.checks.length} 项企微通道检查\n报告: ${join(directory, 'report.json')}`);
  if (report.error) console.error(report.error);
  if (report.status === 'passed') console.log('仅验证真实企微收发，不代表企微到模型的开发任务闭环已通过。');
}
