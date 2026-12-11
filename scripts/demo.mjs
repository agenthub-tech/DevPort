import { join } from 'node:path';
import { readConfig } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';
import { seedRepositories, samplePrompt } from './sample.mjs';

const config = await readConfig({ storage: 'json', mode: 'fixture', allowLocal: true, allowLocalRepos: true, dataDir: new URL('../.data/demo', import.meta.url).pathname });
const app = await startServer(config);
if (!app.store.state.projects.length) await app.platform.createProject({ name: '订单系统 · 双仓库演示', allowedUsers: ['developer'], repositories: await seedRepositories(join(config.dataDir, 'samples')) });
console.log(`演示控制台：${app.url}`);
console.log(`管理令牌文件：${join(config.dataDir, 'admin-token')}`);
console.log('这是确定性模拟模式，不调用模型，也没有连接企微。发送任务后请在页面批准文件修改。');
console.log(`建议任务：${samplePrompt}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close());
