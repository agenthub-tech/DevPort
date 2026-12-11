import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const developmentDirectory = fileURLToPath(new URL('../.data/development/', import.meta.url));

export async function databaseOptions(config = {}) {
  if (config.databaseUrl) return { connectionString: config.databaseUrl };
  const filename = `${developmentDirectory}database.json`;
  try {
    if ((await stat(filename)).mode & 0o077) throw new Error('permissions');
    const options = JSON.parse(await readFile(filename, 'utf8'));
    if (options.host !== '127.0.0.1' || options.port !== 54329 || options.database !== 'devport' || options.user !== 'devport' || typeof options.password !== 'string' || options.password.length < 32) throw new Error('invalid');
    return options;
  } catch { throw new Error('本地数据库配置缺失或权限无效，请先运行 npm run db:up；部署环境可设置 DATABASE_URL。'); }
}
