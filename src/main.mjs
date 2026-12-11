import { resolve } from 'node:path';
import { loadEnv, readConfig, redact } from './config.mjs';
import { startServer } from './server.mjs';
import { startWecom } from './wecom.mjs';

await loadEnv();
const config = await readConfig();
const app = await startServer(config);
let bot;
try { if (config.wecomBotId) bot = await startWecom(config, app.platform, app.url); } catch (error) {
  await app.close();
  throw new Error(redact(config, error.message));
}
console.log(`DevPort: ${app.url}`);
console.log(`执行模式: ${config.mode}${config.mode === 'fixture' ? '（确定性模拟，不调用模型）' : ''}`);
console.log(`管理令牌: ${process.env.PLATFORM_TOKEN ? '使用 PLATFORM_TOKEN' : resolve(config.dataDir, 'admin-token')}`);
if (config.mode === 'local') console.log('警告：local 模式不是容器隔离，仅用于可信样例验证。');
if (config.mode === 'docker' && !config.apiKey) console.log('可在项目电脑 → 系统 → 模型连接中配置模型并为项目选择；未选择的项目不能调用容器内模型。');
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (closing) return;
  closing = true;
  bot?.close();
  await app.close();
});
