import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RepositoryBranches } from '../src/repository-branches.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { execute } from '../src/process.mjs';

test('真实容器读取公开仓库分支，结束后不保留探测容器', { timeout: 60000 }, async () => {
  const config = { mode: 'docker', image: defaultWorkspaceImage, installationId: `branch-test-${randomUUID()}` };
  const reader = new RepositoryBranches(config, { value: { version: 1 }, gitFor: () => null });
  const result = await reader.list({ url: 'https://github.com/octocat/Hello-World.git' });
  assert.ok(result.branches.length > 0);
  assert.ok(result.defaultBranch && result.branches.includes(result.defaultBranch));
  const remaining = await execute('docker', ['ps', '-aq', '--filter', `label=devport.installation=${config.installationId}`]);
  assert.equal(remaining.stdout.trim(), '');
});
