import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';
import { seedRepositories } from './sample.mjs';

const config = await readConfig({
  host: '127.0.0.1', port: 4311, mode: 'fixture', allowLocal: true, allowLocalRepos: true,
  databaseSchema: 'studio_fixture',
  dataDir: fileURLToPath(new URL('../.data/studio-ui', import.meta.url)),
  token: 'studio-ui-fixture-token', model: '', baseUrl: '', apiKey: '', secretsKeyFile: '', wecomBotId: '', wecomBotSecret: '',
  taskTimeout: 300000, approvalTimeout: 300000,
});
const app = await startServer(config);
if (!app.store.state.projects.length) await app.platform.createProject({
  name: '界面验证 · 双仓库', allowedUsers: ['developer'],
  repositories: await seedRepositories(join(config.dataDir, 'samples')),
});
console.log(`隔离的界面验证：${app.url}`);
console.log('专用测试令牌：studio-ui-fixture-token');
console.log('仅在 .data/studio-ui 操作样例代码，不连接真实模型或企微。');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close());
