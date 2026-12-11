import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { personalConfig } from '../src/personal.mjs';
import { startServer } from '../src/server.mjs';
import { execute } from '../src/process.mjs';

test('真实 Docker/npm 安装跨主机 HTTPS/SSH 私有 Git 依赖，缺权限快速失败且 init 可回收进程', { timeout: 180000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-git-dependency-'));
  const exportRoot = join(directory, 'git'); await mkdir(exportRoot);
  const keyFile = join(directory, 'server.key'); const certFile = join(directory, 'server.crt');
  await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=git-main.test', '-addext', 'subjectAltName=DNS:git-main.test,DNS:git-deps.test']);
  const token = randomBytes(24).toString('hex'); const dependencyToken = randomBytes(24).toString('hex');
  const origin = 'https://git-main.test:8443'; const dependencyOrigin = 'https://git-deps.test:8443';
  await writeFile(join(directory, 'auth.json'), JSON.stringify({ 'git-main.test:8443': `Basic ${Buffer.from(`developer:${token}`).toString('base64')}`, 'git-deps.test:8443': `Basic ${Buffer.from(`developer:${dependencyToken}`).toString('base64')}` }));
  await writeFile(join(directory, 'server.mjs'), `import { createServer } from 'node:https';
import { readFile, appendFile, access } from 'node:fs/promises';
import { resolve } from 'node:path';
const auth=JSON.parse(await readFile('/fixture/auth.json','utf8'));
createServer({key:await readFile('/fixture/server.key'),cert:await readFile('/fixture/server.crt')},async(request,response)=>{
  const pathname=new URL(request.url,'https://test.invalid').pathname;
  const denied=await access('/tmp/deny-dependency').then(()=>true,()=>false);
  const authorized=request.headers.authorization===auth[request.headers.host]&&!(denied&&pathname.startsWith('/dependency.git/'));
  await appendFile('/tmp/requests.jsonl',JSON.stringify({host:request.headers.host,pathname,authorized})+'\\n');
  if(!authorized){response.writeHead(401,{'WWW-Authenticate':'Basic realm="temporary-git-test"'});response.end('Authentication required');return;}
  const filename=resolve('/fixture/git','.'+pathname);
  if(!filename.startsWith('/fixture/git/')){response.writeHead(403);response.end();return;}
  try{const body=await readFile(filename);response.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':body.length});response.end(body);}
  catch{response.writeHead(404);response.end();}
}).listen(8443,'0.0.0.0');\n`);
  const suffix = randomBytes(6).toString('hex'); const network = `devport-git-test-${suffix}`; const server = `${network}-server`;
  let app; let networkCreated = false; let serverCreated = false;
  context.after(async () => {
    if (app) {
      await app.close();
      for (const workspace of app.platform.state.workspaces) { await app.runtime.inspect(workspace); await execute('docker', ['rm', '--force', workspace.container]); }
    }
    if (serverCreated) await execute('docker', ['rm', '--force', server]);
    if (networkCreated) await execute('docker', ['network', 'rm', network]);
    await rm(directory, { recursive: true, force: true });
  });
  for (const name of ['dependency', 'frontend']) {
    const source = join(directory, name); await mkdir(source);
    const manifest = name === 'dependency' ? { name: 'private-fixture', version: '1.0.0', main: 'index.cjs' } : { name: 'front-fixture', version: '1.0.0', private: true, engines: { node: '22' }, dependencies: { 'private-fixture': `git+${dependencyOrigin}/dependency.git#main`, 'private-ssh-fixture': 'git+ssh://git@git-deps.test/dependency.git#main' } };
    await writeFile(join(source, 'package.json'), JSON.stringify(manifest));
    await writeFile(join(source, 'index.cjs'), 'module.exports = "private-dependency-ok";\n');
    await execute('git', ['init', '--initial-branch=main', source]);
    await execute('git', ['-C', source, 'add', '--all']);
    await execute('git', ['-C', source, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Private dependency fixture']);
    await execute('git', ['clone', '--bare', source, join(exportRoot, `${name}.git`)]);
    await execute('git', ['--git-dir', join(exportRoot, `${name}.git`), 'update-server-info']);
  }
  const config = await personalConfig({ dataDir: join(directory, 'app'), port: 0 });
  await execute('docker', ['image', 'inspect', config.image]);
  await execute('docker', ['network', 'create', network]); networkCreated = true;
  await execute('docker', ['run', '--init', '--detach', '--name', server, '--network', network, '--network-alias', 'git-main.test', '--network-alias', 'git-deps.test', '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev', '--mount', `type=bind,src=${directory},dst=/fixture,readonly`, config.image, '/usr/local/bin/node', '/fixture/server.mjs']); serverCreated = true;
  await execute('docker', ['exec', server, '/usr/local/bin/node', '-e', "require('node:https').get('https://git-main.test:8443/',{ca:require('node:fs').readFileSync('/fixture/server.crt')},response=>{if(response.statusCode!==401)process.exitCode=1;response.resume();}).on('error',error=>{console.error(error.message);process.exitCode=1;});"]);
  app = await startServer(config);
  const metadata = await app.settings.saveGit({ version: app.settings.value.version, name: 'Project Git', origin, username: 'developer', token });
  const connection = metadata.git[0];
  await app.settings.saveGit({ version: app.settings.value.version, name: 'Dependency Git', origin: dependencyOrigin, username: 'developer', token: dependencyToken });
  const model = await app.platform.connections.save({ name: 'Not called', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'only-test-key' });
  const create = app.runtime.createContainer.bind(app.runtime);
  let legacyId;
  app.runtime.createContainer = async (workspace, project) => {
    const root = app.runtime.root(workspace);
    await writeFile(join(root, 'files', 'fixture-ca.pem'), await readFile(certFile));
    if (legacyId) { await create(workspace, project); await execute('docker', ['network', 'connect', network, workspace.container]); return; }
    await writeFile(join(root, 'files', 'keep.txt'), 'retain existing files');
    const result = await execute('docker', ['run', '--detach', '--name', workspace.container, '--network', network, '--label', `devport.installation=${config.installationId}`, '--label', `devport.workspace=${workspace.id}`, '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--mount', `type=bind,src=${join(root, 'files')},dst=/workspace`, '--mount', `type=bind,src=${join(root, 'codex')},dst=/home/node/.codex`, config.image]);
    legacyId = result.stdout.trim();
  };
  const git = app.runtime.git.bind(app.runtime);
  app.runtime.git = (workspace, repository, args, options) => git(workspace, repository, ['-c', 'http.sslCAInfo=/workspace/fixture-ca.pem', ...args], options);
  const run = app.runtime.run.bind(app.runtime);
  app.runtime.run = (workspace, command, args, options = {}) => run(workspace, command, args, { ...options, containerEnv: { ...options.containerEnv, GIT_SSL_CAINFO: '/workspace/fixture-ca.pem', npm_config_audit: 'false', npm_config_fund: 'false' } });
  const input = { name: 'Private Git fixture', repositories: [{ name: 'frontend', url: `${origin}/frontend.git`, branch: 'main', gitConnectionId: connection.id, testCommand: [] }], allowedUsers: ['owner'], modelConnectionId: model.id };
  const { project, workspace } = await app.platform.createProject(input);
  await app.personal.workspaceAction(project.id, { action: 'initialize' });
  assert.equal(workspace.status, 'ready', workspace.error);
  const requests = (await execute('docker', ['exec', server, 'cat', '/tmp/requests.jsonl'])).stdout.split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.ok(requests.some(entry => entry.host === 'git-deps.test:8443' && entry.authorized));
  const inspection = JSON.parse((await execute('docker', ['inspect', workspace.container])).stdout)[0];
  assert.equal(inspection.HostConfig.Init, true); assert.notEqual(inspection.Id, legacyId);
  assert.equal(JSON.stringify(inspection.Config.Env).includes(token), false);
  assert.equal((await app.runtime.inspect(workspace)).credentialHelper, true);
  const frontend = join(app.runtime.root(workspace), 'files', 'repos', 'frontend');
  assert.equal(await readFile(join(app.runtime.root(workspace), 'files', 'keep.txt'), 'utf8'), 'retain existing files');
  for (const name of ['private-fixture', 'private-ssh-fixture']) assert.equal((await run(workspace, 'node', ['-p', `require(${JSON.stringify(name)})`], { cwd: '/workspace/repos/frontend' })).stdout.trim(), 'private-dependency-ok');
  assert.equal((await run(workspace, 'node', ['-p', 'Boolean(process.env.DEVPORT_GIT_CREDENTIALS)'])).stdout.trim(), 'false');
  for (const name of ['package-lock.json', '.git/config']) for (const secret of [token, dependencyToken]) assert.equal((await readFile(join(frontend, name), 'utf8')).includes(secret), false);
  await execute('docker', ['exec', server, 'touch', '/tmp/deny-dependency']);
  const started = Date.now();
  const failed = await app.platform.createProject({ ...input, name: 'Missing dependency permission' });
  await assert.rejects(app.personal.workspaceAction(failed.project.id, { action: 'initialize' }), /Git 依赖认证失败/);
  assert.equal(failed.workspace.status, 'ready'); assert.match(failed.workspace.setupError, /Git 依赖认证失败/);
  assert.doesNotMatch(failed.workspace.setupError, /超时|无法回收/); assert.equal(failed.workspace.setupError.includes(dependencyToken), false);
  assert.ok(Date.now() - started < 60000);
  await execute('docker', ['exec', server, 'rm', '/tmp/deny-dependency']);
  await app.personal.workspaceAction(failed.project.id, { action: 'initialize' });
  assert.equal(failed.workspace.status, 'ready', failed.workspace.error);
  const reaping = `const fs=require('node:fs'); const {spawn}=require('node:child_process'); for(let index=0;index<25;index++)spawn('/bin/sh',['-c','sleep 0.1 &'],{stdio:'ignore'}); setTimeout(()=>{const zombies=fs.readdirSync('/proc').filter(name=>/^\\d+$/.test(name)).filter(name=>{try{return /^\\d+ \\(.*\\) Z /.test(fs.readFileSync('/proc/'+name+'/stat','utf8'));}catch{return false;}}); console.log(zombies.length);},1500);`;
  assert.equal((await run(workspace, '/usr/local/bin/node', ['-e', reaping])).stdout.trim(), '0');
  await app.runtime.resetExecution(workspace); assert.equal((await app.runtime.inspect(workspace)).running, true);
  assert.equal(app.platform.state.tasks.length, 0);
});
