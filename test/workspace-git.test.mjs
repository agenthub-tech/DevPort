import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from '../src/process.mjs';
import { syncWorkspaceGitConfig } from '../src/workspace-git.mjs';

const helperSource = fileURLToPath(new URL('../runtime/git-credential.mjs', import.meta.url));

async function git(args, options = {}) {
  return execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], { ...options, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
}

async function readConfig(repository, key) {
  const result = await git(['-C', repository, 'config', '--local', '--get', key], { acceptCodes: [0, 1] });
  return result.code === 0 ? result.stdout.trim() : null;
}

function credential(helper, file, request) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, '--file', file, 'get'], { env: { ...process.env, DEVPORT_GIT_CREDENTIALS: undefined } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(stderr || `helper exited ${code}`)));
    child.stdin.end(request);
  });
}

function gitCredential(repository, request) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', repository, '-c', 'core.hooksPath=/dev/null', 'credential', 'fill'], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(stderr || `git credential fill exited ${code}`)));
    child.stdin.end(request);
  });
}

test('project Git bindings configure each container repository and refresh on changes or removal', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-workspace-git-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const workspaceRoot = join(directory, 'workspace');
  const repositories = {
    frontend: join(workspaceRoot, 'files', 'repos', 'frontend'),
    backend: join(workspaceRoot, 'files', 'repos', 'backend'),
  };
  for (const repository of Object.values(repositories)) {
    await mkdir(repository, { recursive: true });
    await git(['init', '--initial-branch=main', repository]);
  }

  const records = new Map([
    ['credential_a', { id: 'credential_a', origin: 'https://git-a.example.test', username: 'git-a', token: 'test-token-alpha' }],
  ]);
  const settings = {
    value: { git: [] },
    gitFor(repository) {
      const record = records.get(repository.gitConnectionId);
      if (!record) throw new Error('Git credential is unavailable');
      if (new URL(repository.url).origin !== record.origin) throw new Error('仓库与 Git 凭证主机不匹配');
      return record;
    },
  };
  const updateRecords = () => { settings.value.git = [...records.values()]; };
  updateRecords();
  const project = {
    repositories: [
      { name: 'frontend', url: 'https://git-a.example.test/team/frontend.git', gitConnectionId: 'credential_a' },
      { name: 'backend', url: 'https://git-a.example.test/team/backend.git', gitConnectionId: 'credential_a' },
    ],
  };
  const sync = () => syncWorkspaceGitConfig({ workspaceRoot, project, settings, helperSource });
  const credentialsFile = join(workspaceRoot, 'files', '.devport', 'git-credentials.json');

  await sync();
  assert.equal(await readConfig(repositories.frontend, 'credential.https://git-a.example.test.username'), 'git-a');
  assert.match(await readConfig(repositories.frontend, 'credential.https://git-a.example.test.helper'), /git-credential\.mjs --file \/workspace\/\.devport\/git-credentials\.json$/);
  assert.equal(await readConfig(repositories.frontend, 'http.https://git-a.example.test.followRedirects'), 'false');
  assert.equal(await readConfig(repositories.backend, 'credential.https://git-a.example.test.username'), 'git-a');
  assert.equal((await stat(credentialsFile)).mode & 0o777, 0o600);
  assert.equal((await readFile(join(repositories.frontend, '.git', 'config'), 'utf8')).includes('test-token-alpha'), false);
  assert.deepEqual(JSON.parse(await readFile(credentialsFile, 'utf8')), [{ origin: 'https://git-a.example.test', username: 'git-a', token: 'test-token-alpha' }]);
  assert.match(await credential(join(workspaceRoot, 'git-credential.mjs'), credentialsFile, 'protocol=https\nhost=git-a.example.test\nusername=git-a\n\n'), /^username=git-a\npassword=test-token-alpha\n\n$/);
  await git(['-C', repositories.frontend, 'config', '--local', 'credential.https://git-a.example.test.helper', `!${process.execPath} ${join(workspaceRoot, 'git-credential.mjs')} --file ${credentialsFile}`]);
  const filled = await gitCredential(repositories.frontend, 'protocol=https\nhost=git-a.example.test\nusername=git-a\n\n');
  assert.match(filled, /username=git-a/);
  assert.match(filled, /password=test-token-alpha/);

  records.set('credential_b', { id: 'credential_b', origin: 'https://git-b.example.test:8443', username: 'git-b', token: 'test-token-beta' });
  updateRecords();
  project.repositories[0].gitConnectionId = 'credential_b';
  project.repositories[0].url = 'https://git-b.example.test:8443/team/frontend.git';
  delete project.repositories[1].gitConnectionId;
  await sync();
  assert.equal(await readConfig(repositories.frontend, 'credential.https://git-a.example.test.username'), null);
  assert.equal(await readConfig(repositories.frontend, 'credential.https://git-b.example.test:8443.username'), 'git-b');
  assert.equal(await readConfig(repositories.backend, 'credential.https://git-a.example.test.username'), null);
  assert.deepEqual(JSON.parse(await readFile(credentialsFile, 'utf8')), [{ origin: 'https://git-b.example.test:8443', username: 'git-b', token: 'test-token-beta' }]);
  await assert.rejects(syncWorkspaceGitConfig({ workspaceRoot, settings, helperSource, project: { repositories: [{ name: 'frontend', url: 'https://git-a.example.test/team/frontend.git', gitConnectionId: 'credential_b' }] } }), /不匹配/);

  records.get('credential_b').token = 'test-token-beta-updated';
  await sync();
  assert.match(await credential(join(workspaceRoot, 'git-credential.mjs'), credentialsFile, 'protocol=https\nhost=git-b.example.test:8443\nusername=git-b\n\n'), /password=test-token-beta-updated/);

  records.delete('credential_b');
  updateRecords();
  await sync();
  assert.equal(await readConfig(repositories.frontend, 'credential.https://git-b.example.test:8443.username'), null);
  await assert.rejects(stat(credentialsFile), { code: 'ENOENT' });
  await assert.rejects(stat(join(workspaceRoot, 'files', '.devport', 'git-config.json')), { code: 'ENOENT' });
});

test('an unbound workspace does not create a credential directory', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-workspace-git-empty-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const workspaceRoot = join(directory, 'workspace');
  const settings = { value: { git: [] }, gitFor: () => null };
  await syncWorkspaceGitConfig({ workspaceRoot, project: { repositories: [] }, settings, helperSource });
  await assert.rejects(stat(join(workspaceRoot, 'files', '.devport')), { code: 'ENOENT' });
});
