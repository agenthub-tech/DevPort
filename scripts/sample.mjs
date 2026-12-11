import { mkdir, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from '../src/process.mjs';

export async function seedRepositories(directory) {
  const repositories = [];
  for (const name of ['frontend', 'backend']) {
    const target = join(directory, name);
    await mkdir(target, { recursive: true });
    await cp(fileURLToPath(new URL(`../examples/repos/${name}`, import.meta.url)), target, { recursive: true });
    await execute('git', ['init', '--initial-branch=main', target]);
    await execute('git', ['-C', target, 'add', '--all']);
    await execute('git', ['-C', target, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=PoC', '-c', 'user.email=poc@example.invalid', 'commit', '-m', 'Initial failing sample']);
    repositories.push({ name, url: target, branch: 'main', testCommand: ['node', '--test'] });
  }
  return repositories;
}

export const samplePrompt = '修复两个仓库的已有错误：backend/calculator.mjs 的 add 必须返回两个数的和；frontend/format-total.mjs 的 formatTotal 必须把分转换成保留两位小数的金额字符串。先阅读现有源码和测试，仅修改这两个实现文件，不修改测试、不提交或推送、不创建子代理。运行两个仓库的 node --test 并总结。';
