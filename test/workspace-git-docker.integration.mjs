import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from '../src/process.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { syncWorkspaceGitConfig } from '../src/workspace-git.mjs';

const helperSource = fileURLToPath(new URL('../runtime/git-credential.mjs', import.meta.url));

test('project Git credentials are available inside the container', { timeout: 120000 }, async context => {
  try { await execute('docker', ['info'], { timeout: 15000 }); }
  catch { context.skip('Docker is unavailable'); return; }
  const image = process.env.DEVPORT_TEST_WORKSPACE_IMAGE || defaultWorkspaceImage;
  await execute('docker', ['image', 'inspect', image]);
  const directory = await mkdtemp(join(tmpdir(), 'devport-workspace-git-docker-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const workspaceRoot = join(directory, 'workspace');
  const repository = join(workspaceRoot, 'files', 'repos', 'demo');
  await mkdir(repository, { recursive: true });
  await execute('git', ['init', '--initial-branch=main', repository]);
  const token = randomBytes(24).toString('hex');
  const connection = { id: 'credential_docker', origin: 'https://git.example.test', username: 'developer', token };
  const settings = {
    value: { git: [connection] },
    gitFor(value) {
      if (new URL(value.url).origin !== connection.origin) throw new Error('仓库与 Git 凭证主机不匹配');
      return connection;
    },
  };
  await syncWorkspaceGitConfig({
    workspaceRoot,
    settings,
    helperSource,
    project: { repositories: [{ name: 'demo', url: 'https://git.example.test/team/demo.git', gitConnectionId: connection.id }] },
  });

  const result = await execute('docker', [
    'run', '--rm', '--init', '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`,
    '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev',
    '--mount', `type=bind,src=${join(workspaceRoot, 'files')},dst=/workspace`,
    '--mount', `type=bind,src=${join(workspaceRoot, 'git-credential.mjs')},dst=/opt/devport/git-credential.mjs,readonly`,
    '--env', 'GIT_CONFIG_NOSYSTEM=1', '--env', 'GIT_CONFIG_GLOBAL=/dev/null', '--env', 'GIT_TERMINAL_PROMPT=0',
    image, '/bin/sh', '-c', "stat -c '%a' /workspace/.devport/git-credentials.json; printf 'protocol=https\\nhost=git.example.test\\nusername=developer\\n\\n' | git -C /workspace/repos/demo credential fill",
  ], { timeout: 60000 });
  const [mode, ...credential] = result.stdout.trim().split('\n');
  assert.equal(mode, '600');
  assert.match(credential.join('\n'), /^username=developer$/m);
  assert.match(credential.join('\n'), new RegExp(`^password=${token}$`, 'm'));
});
