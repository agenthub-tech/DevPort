import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { ModelConnections } from './connections.mjs';

export async function importLegacy(database, directory, { confirmed = false, secretsKeyFile = '' } = {}) {
  if (!confirmed) throw new Error('导入必须显式确认；请先停止旧服务并备份数据。');
  const source = resolve(directory);
  const contents = await readFile(join(source, 'state.json'), 'utf8');
  const connections = await new ModelConnections({ dataDir: source, secretsKeyFile }).open();
  const digest = createHash('sha256').update(contents).update(JSON.stringify(connections.records)).digest('hex');
  return database.importLegacy(JSON.parse(contents), connections.records, source, digest);
}
