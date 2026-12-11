import { join } from 'node:path';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readConfig, defaultWorkspaceImage } from './config.mjs';
import { startServer } from './server.mjs';
import { personalDataDirectory } from './personal-directory.mjs';

export async function personalConfig(options = {}) {
  const dataDir = await personalDataDirectory(options.dataDir);
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const filename = join(dataDir, 'installation.json');
  let installation;
  try { installation = JSON.parse(await readFile(filename, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('安装信息无法读取；请恢复原文件，不会自动重建数据源。');
    for (const name of ['state.json', 'model-connections.json', 'platform.sqlite']) {
      if (await stat(join(dataDir, name)).catch(failure => { if (failure.code !== 'ENOENT') throw failure; return null; })) throw new Error('目录包含已有数据但缺少个人安装标记，请先显式迁移或选择新的目录。');
    }
    installation = { format: 1, storage: 'sqlite', id: randomUUID() };
    await writeFile(filename, JSON.stringify(installation), { mode: 0o600, flag: 'wx' });
  }
  if (installation.format !== 1 || installation.storage !== 'sqlite' || typeof installation.id !== 'string') throw new Error('该目录不是受支持的个人安装，拒绝切换数据源。');
  return readConfig({
    host: '127.0.0.1', port: options.port ?? 4312, dataDir, storage: 'sqlite', personal: true,
    installationId: installation.id, databaseUrl: '', databaseSchema: 'app',
    mode: options.mode || 'docker', allowLocal: options.mode === 'fixture', allowLocalRepos: options.mode === 'fixture',
    token: `personal-${installation.id}`, model: '', apiKey: '', baseUrl: '', effort: 'low',
    secretsKeyFile: '', wecomBotId: '', wecomBotSecret: '', image: defaultWorkspaceImage,
    taskTimeout: 1800000, approvalTimeout: 300000,
  });
}

export async function startPersonal(options = {}) { return startServer(await personalConfig(options)); }
