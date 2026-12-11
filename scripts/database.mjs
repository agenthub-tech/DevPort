import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { resolve } from 'node:path';
import { developmentDirectory, databaseOptions } from '../src/database-config.mjs';
import { Database } from '../src/database.mjs';
import { importLegacy } from '../src/legacy-import.mjs';
import { execute } from '../src/process.mjs';

const command = process.argv[2];
try {
  if (command === 'up') {
    await mkdir(developmentDirectory, { recursive: true, mode: 0o700 });
    const passwordFile = `${developmentDirectory}database-password`;
    let password;
    try { password = (await readFile(passwordFile, 'utf8')).trim(); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      password = randomBytes(32).toString('hex');
      await writeFile(passwordFile, password, { mode: 0o600, flag: 'wx' });
    }
    if (!/^[a-f0-9]{64}$/.test(password) || ((await stat(passwordFile)).mode & 0o077)) throw new Error('本地数据库密码文件无效或权限过宽，不会自动覆盖。');
    const options = { host: '127.0.0.1', port: 54329, user: 'devport', database: 'devport', password };
    await writeFile(`${developmentDirectory}database.json`, JSON.stringify(options), { mode: 0o600 });
    const result = await execute('docker', ['compose', 'up', '-d', '--wait', '--wait-timeout', '120', 'postgres'], { timeout: 180000 });
    process.stdout.write(result.stdout + result.stderr);
    const client = new pg.Client({ ...await databaseOptions(), connectionTimeoutMillis: 5000 });
    try { await client.connect(); await client.query('SELECT 1'); }
    finally { await client.end(); }
    console.log('PostgreSQL 已就绪：127.0.0.1:54329 / devport；开发凭证已保存在受限本地文件，未输出密码。');
  } else if (command === 'stop' || command === 'status') {
    const result = await execute('docker', ['compose', command === 'stop' ? 'stop' : 'ps', 'postgres'], { timeout: 60000 });
    process.stdout.write(result.stdout + result.stderr);
  } else if (command === 'import') {
    const source = process.argv.find(value => value.startsWith('--source='))?.slice(9);
    const schema = process.argv.find(value => value.startsWith('--schema='))?.slice(9) || 'app';
    if (!source || !process.argv.includes('--confirm')) throw new Error('用法：npm run db:import -- --source=旧数据目录 --schema=app --confirm；先停止旧服务并备份。');
    const database = await new Database({ databaseUrl: process.env.DATABASE_URL || '', databaseSchema: schema }).open();
    try { console.log(JSON.stringify(await importLegacy(database, resolve(source), { confirmed: true, secretsKeyFile: process.env.SECRETS_KEY_FILE || '' }))); }
    finally { await database.close(); }
  } else throw new Error('支持 up、stop、status、import。不会自动删除数据卷。');
} catch (error) {
  const options = await databaseOptions().catch(() => ({}));
  let message = error.message;
  for (const secret of [options.password, process.env.DATABASE_URL].filter(Boolean)) message = message.split(secret).join('[REDACTED]');
  console.error(message);
  process.exitCode = 1;
}
