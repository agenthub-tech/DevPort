import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function passwordRecoveryCommand(dataDir) {
  const argumentsList = [process.execPath, fileURLToPath(new URL('../scripts/reset-password.mjs', import.meta.url)), `--data=${dataDir}`];
  const quote = value => process.platform === 'win32' ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", "'\\''")}'`;
  return `${process.platform === 'win32' ? '& ' : ''}${argumentsList.map(quote).join(' ')}`;
}

export async function localAccess(dataDir, action = 'launch') {
  const file = await open(join(dataDir, 'runtime.json'), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  let runtime;
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size > 4096 || process.platform !== 'win32' && ((metadata.mode & 0o077) || metadata.uid !== process.getuid())) throw new Error('runtime.json 必须归当前系统用户所有，且仅本人可读写。');
    runtime = JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
  const address = new URL(runtime.url);
  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || runtime.url !== address.origin || !/^[\w-]{43}$/.test(runtime.key)) throw new Error('本机服务信息无效，请用原数据目录重启服务。');
  const response = await fetch(`${address.origin}/api/session/${action}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
    headers: { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' },
    body: JSON.stringify({ key: runtime.key }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '无法连接本机服务。');
  const link = new URL(result.url);
  if (link.origin !== address.origin || link.pathname !== '/' || link.search) throw new Error('本机服务返回了无效地址。');
  return link.href;
}
