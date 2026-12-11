import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export async function personalDataDirectory(directory, home = homedir()) {
  const selected = directory ? resolve(directory) : join(home, '.devport');
  const info = await stat(selected).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (info && !info.isDirectory()) throw new Error(`数据路径不是目录：${selected}；请用 --data 指定。`);
  return selected;
}
