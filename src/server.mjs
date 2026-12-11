import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Store } from './store.mjs';
import { Runtime } from './runtime.mjs';
import { Platform, HttpError } from './platform.mjs';
import { ModelConnections } from './connections.mjs';
import { Database } from './database.mjs';
import { SqliteDatabase } from './sqlite.mjs';
import { PersonalSettings } from './settings.mjs';
import { PersonalSession } from './personal-session.mjs';
import { passwordRecoveryCommand } from './personal-access.mjs';
import { PersonalRuntime } from './personal-runtime.mjs';
import { PersonalService } from './personal-service.mjs';
import { backupPersonal, listBackups } from './backup.mjs';
import { checkConnection } from './connection-checks.mjs';
import { runtimeSummary, studioSnapshot, studioEvents, taskSummary } from './studio.mjs';
import { conversationPage, conversationList, taskDetail } from './conversations.mjs';
import { DevelopmentController } from './controller.mjs';
import { webAccess } from './channels/web.mjs';
import { RepositoryBranches } from './repository-branches.mjs';
import { Terminals } from './terminals.mjs';
import { openWechatEcho, openWechatMessage } from './wechat.mjs';

function authorized(request, token) {
  const actual = Buffer.from(request.headers.authorization || '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function body(request) {
  let contents = '';
  for await (const chunk of request) {
    contents += chunk;
    if (contents.length > 100000) throw new HttpError(413, '请求过大');
  }
  try { return JSON.parse(contents); } catch { throw new HttpError(400, '无效的 JSON'); }
}

async function binaryBody(request, maximum = 25 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) throw new HttpError(413, '上传内容不能超过 25 MiB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function textBody(request, maximum = 1024 * 1024) {
  let contents = '';
  for await (const chunk of request) {
    contents += chunk;
    if (Buffer.byteLength(contents) > maximum) throw new HttpError(413, '请求过大');
  }
  return contents;
}

export async function startServer(config) {
  const database = config.storage === 'json' ? undefined : await new (config.storage === 'sqlite' ? SqliteDatabase : Database)(config).open();
  let connections;
  let store;
  let settings;
  try {
    connections = await new ModelConnections(config, database).open();
    store = await new Store(config.dataDir, database).open();
    if (config.personal) settings = await new PersonalSettings(database, connections).open();
  } catch (error) { await database?.close(); throw error; }
  const runtime = config.personal ? new PersonalRuntime(config, settings) : new Runtime(config);
  const platform = new Platform(config, store, runtime, connections);
  const controller = new DevelopmentController(platform);
  platform.controller = controller;
  runtime.onProgress = () => platform.emit('change');
  runtime.clean = value => platform.clean(value);
  platform.settings = settings;
  const personal = config.personal ? new PersonalService(platform, settings) : null;
  const branches = new RepositoryBranches(config, settings);
  const session = config.personal ? new PersonalSession(await connections.key(), settings) : null;
  const terminals = session ? new Terminals(platform, session) : null;
  platform.terminals = terminals;
  try { if (personal) await personal.reconcile(); }
  catch (error) { await terminals?.close(); await personal?.close(); await database?.close(); throw error; }
  database?.on('failure', () => {
    events.close();
    terminals?.disconnect('数据库连接中断，终端已结束。');
    for (const controller of platform.controllers.values()) controller.abort(new Error('数据库中断，停止执行；请检查工作区后恢复。'));
  });
  const events = studioEvents(platform);
  if (session) session.onInvalidate = () => { events.disconnect(); terminals.disconnect('登录已失效。'); };
  const assets = new Map();
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
    const send = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(platform.clean(JSON.stringify(value)));
    };
    try {
      const url = new URL(request.url, 'http://localhost');
      const wechatWebhook = url.pathname.match(/^\/api\/wechat\/([0-9a-f-]{36})$/);
      if (!wechatWebhook && session) session.checkRequest(request);
      if (personal && wechatWebhook) {
        const { record } = personal.wechatRecordByChannel(wechatWebhook[1]);
        if (request.method === 'GET') {
          const query = Object.fromEntries(url.searchParams);
          const value = openWechatEcho(record, query, query.echostr || '');
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end(value); return;
        }
        if (request.method === 'POST') {
          const query = Object.fromEntries(url.searchParams);
          const fields = openWechatMessage(record, query, await textBody(request));
          personal.wechatGatewayByChannel(wechatWebhook[1]).accept({ body: fields, replyTo: fields.FromUserName })
            .catch(error => console.error(platform.clean(error.message)));
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('success'); return;
        }
        throw new HttpError(405, '公众号通道只支持 GET 或 POST。');
      }
      if (request.method === 'GET' && (url.pathname === '/' || /^\/assets\/[a-zA-Z0-9_.-]+\.(js|css|glb)$/.test(url.pathname))) {
        const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const assetUrl = new URL(`../public/${filename}`, import.meta.url);
        let asset = assets.get(filename);
        try {
          const metadata = await stat(assetUrl);
          if (!asset || asset.modified !== metadata.mtimeMs) {
            const contents = await readFile(assetUrl);
            const compressible = /\.(?:js|css|html)$/.test(filename);
            asset = { contents, gzip: compressible ? gzipSync(contents) : undefined, modified: metadata.mtimeMs };
            assets.set(filename, asset);
          }
        } catch (error) {
          if (error.code === 'ENOENT') throw new HttpError(404, '页面资源不存在，请先运行 npm run build');
          throw error;
        }
        const compressed = Boolean(asset.gzip) && /\bgzip\b(?!\s*;\s*q=0(?:\D|$))/.test(request.headers['accept-encoding'] || '');
        response.setHeader('Vary', 'Accept-Encoding');
        if (compressed) response.setHeader('Content-Encoding', 'gzip');
        response.writeHead(200, { 'Content-Type': filename.endsWith('.js') ? 'text/javascript; charset=utf-8' : filename.endsWith('.css') ? 'text/css; charset=utf-8' : filename.endsWith('.glb') ? 'model/gltf-binary' : 'text/html; charset=utf-8' });
        response.end(compressed ? asset.gzip : asset.contents); return;
      }
      database?.assertReady();
      if (request.method === 'GET' && url.pathname === '/api/session') { send(200, { personal: Boolean(session), authenticated: Boolean(session?.valid(request)), passwordConfigured: Boolean(session?.passwordConfigured), ...(session ? { recoveryCommand: passwordRecoveryCommand(config.dataDir) } : {}) }); return; }
      if (session && request.method === 'POST' && url.pathname === '/api/session/launch') { send(200, session.relaunch((await body(request))?.key)); return; }
      if (session && request.method === 'POST' && url.pathname === '/api/session/recovery') { send(200, session.recover((await body(request))?.key)); return; }
      if (session && request.method === 'POST' && ['/api/session/setup', '/api/session/reset'].includes(url.pathname)) { await session.setPassword(url.pathname.endsWith('/setup') ? 'setup' : 'reset', await body(request), response); send(200, { ok: true }); return; }
      if (session && request.method === 'POST' && url.pathname === '/api/session') { await session.login((await body(request))?.password, response); send(200, { ok: true }); return; }
      if (request.method === 'GET' && url.pathname === '/api/health') {
        if (database) await database.health();
        send(200, { ok: true, mode: config.mode, storage: database?.kind || 'json-fixture' }); return;
      }
      if (session ? !session.valid(request) : !authorized(request, config.token)) throw new HttpError(401, session ? '请登录工作室。' : '请输入管理令牌');
      if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) throw new HttpError(403, '不允许跨域请求');
      if (platform.maintenance && request.method !== 'GET') throw new HttpError(409, '正在维护，请稍后操作。');
      const attachmentMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/attachments$/);
      if (attachmentMatch && request.method === 'POST') {
        const data = await binaryBody(request);
        send(201, await controller.uploadAttachment(webAccess(Boolean(personal)), attachmentMatch[1], {
          name: url.searchParams.get('name') || '', mediaType: request.headers['content-type'] || '', data,
        }));
        return;
      }
      const taskAttachmentMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)\/attachments\/(att_[a-f0-9]{24})$/);
      if (taskAttachmentMatch && request.method === 'GET') {
        const attachment = await controller.attachment(webAccess(Boolean(personal)), taskAttachmentMatch[1], taskAttachmentMatch[2]);
        response.writeHead(200, {
          'Content-Type': attachment.mediaType,
          'Content-Length': attachment.data.length,
          'Cache-Control': 'private, max-age=300',
          ...(attachment.type === 'file' ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}` } : {}),
        });
        response.end(attachment.data); return;
      }
      if (url.pathname === '/api/repositories/branches' && request.method === 'POST') {
        const lookup = branches.list(await body(request));
        platform.provisions.add(lookup);
        try { send(200, await lookup); } finally { platform.provisions.delete(lookup); }
        return;
      }
      if (personal) {
        const terminal = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/terminal$/);
        if (terminal && request.method === 'GET') { terminals.workspace(terminal[1]); send(200, { available: true }); return; }
        if (url.pathname === '/api/connections/check' && request.method === 'POST') {
          const input = await body(request);
          if (!['model', 'git'].includes(input.type)) throw new HttpError(400, '请选择模型或 Git 连接。');
          const checking = checkConnection(platform, input.type, input);
          platform.provisions.add(checking);
          try { send(200, await checking); } finally { platform.provisions.delete(checking); }
          return;
        }
        if (url.pathname === '/api/backups' && request.method === 'GET') { send(200, { backups: await listBackups(config.dataDir) }); return; }
        if (url.pathname === '/api/backups' && request.method === 'POST') {
          if ((await body(request)).confirm !== true) throw new HttpError(400, '请确认暂停工作区并创建含密钥的备份。');
          send(200, await backupPersonal(platform)); return;
        }
        if (url.pathname === '/api/session/logout' && request.method === 'POST') { await session.logout(response); send(200, { ok: true }); return; }
        if (url.pathname === '/api/settings' && request.method === 'GET') { send(200, settings.metadata()); return; }
        if (url.pathname === '/api/settings/git' && request.method === 'POST') { send(200, await personal.saveGit(await body(request))); return; }
        const robot = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/wecom(?:\/(bind))?$/);
        if (robot) {
          platform.projectFor(robot[1], 'owner');
          if (request.method === 'GET' && !robot[2]) { send(200, { version: settings.value.version, wecom: personal.wecom(robot[1]) }); return; }
          if (request.method === 'POST') { send(200, robot[2] ? await personal.issueBinding(robot[1]) : await personal.saveWecom(robot[1], await body(request))); return; }
        }
        const wechat = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/wechat(?:\/(bind))?$/);
        if (wechat) {
          platform.projectFor(wechat[1], 'owner');
          if (request.method === 'GET' && !wechat[2]) { send(200, { version: settings.value.version, wechat: personal.wechat(wechat[1]) }); return; }
          if (request.method === 'POST') { send(200, wechat[2] ? await personal.issueWechatBinding(wechat[1]) : await personal.saveWechat(wechat[1], await body(request))); return; }
        }
        const clawbot = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/clawbot$/);
        if (clawbot) {
          platform.projectFor(clawbot[1], 'owner');
          if (request.method === 'GET') { send(200, { version: settings.value.version, clawbot: personal.clawbot(clawbot[1]) }); return; }
          if (request.method === 'POST') {
            const input = await body(request);
            if (input.action === 'login') { send(200, await personal.beginClawbotLogin(clawbot[1])); return; }
            if (input.action === 'poll') { send(200, await personal.pollClawbotLogin(clawbot[1], input)); return; }
            if (input.action === 'enable') { send(200, await personal.setClawbotEnabled(clawbot[1], input)); return; }
            if (input.action === 'logout') { send(200, await personal.logoutClawbot(clawbot[1])); return; }
            throw new HttpError(400, '不支持的微信 ClawBot 操作。');
          }
        }
        if (url.pathname === '/api/environment' && request.method === 'GET') { send(200, { ...await runtime.diagnose(), imagePreparing: Boolean(runtime.building), imageBuild: runtime.imageBuildStatus?.() || null, error: platform.imageError || '' }); return; }
        if (url.pathname === '/api/environment/prepare' && request.method === 'POST') {
          if ((await body(request)).confirm !== true) throw new HttpError(400, '请确认下载与构建开发镜像。');
          platform.imageError = '';
          const building = runtime.prepareImage();
          platform.provisions.add(building);
          building.then(() => platform.emit('change'), error => { platform.imageError = platform.clean(error.message); platform.emit('change'); }).finally(() => platform.provisions.delete(building));
          send(202, { status: 'preparing' }); return;
        }
        const edit = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/edit$/);
        if (edit && request.method === 'POST') { send(200, await personal.updateProject(edit[1], await body(request))); return; }
        const environment = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/environment$/);
        if (environment && request.method === 'GET') {
          const project = platform.projectFor(environment[1], 'owner');
          const workspace = platform.state.workspaces.find(entry => entry.id === project.workspaceId);
          send(200, await runtime.detect(workspace, project)); return;
        }
        const workspace = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/workspace$/);
        if (workspace && request.method === 'POST') { send(200, await personal.workspaceAction(workspace[1], await body(request))); return; }
      }
      if (request.method === 'GET' && url.pathname === '/api/state') {
        send(200, { ...store.state, runtime: runtimeSummary(platform) }); return;
      }
      if (request.method === 'GET' && url.pathname === '/api/studio') { send(200, studioSnapshot(platform)); return; }
      if (request.method === 'GET' && url.pathname === '/api/events') { events.connect(response, () => !session || session.valid(request)); return; }
      if (request.method === 'GET' && url.pathname === '/api/model-connections') { send(200, { connections: connections.list() }); return; }
      const codexFilesMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/codex\/files$/);
      if (request.method === 'GET' && codexFilesMatch) {
        send(200, await controller.workspaceFiles(webAccess(Boolean(personal)), codexFilesMatch[1], {
          path: url.searchParams.get('path') || '', query: url.searchParams.get('query') || '',
        })); return;
      }
      const codexFileMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/codex\/file$/);
      if (request.method === 'GET' && codexFileMatch) {
        send(200, await controller.workspaceFile(webAccess(Boolean(personal)), codexFileMatch[1], { path: url.searchParams.get('path') || '' })); return;
      }
      const connectionMatch = url.pathname.match(/^\/api\/model-connections\/(model_[a-f0-9]+)$/);
      if (request.method === 'POST' && (url.pathname === '/api/model-connections' || connectionMatch)) {
        const saved = await connections.save(await body(request), connectionMatch?.[1]);
        platform.emit('change');
        send(connectionMatch ? 200 : 201, saved); return;
      }
      const projectModelMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/model-connection$/);
      if (request.method === 'POST' && projectModelMatch) {
        send(200, await platform.setModelConnection(projectModelMatch[1], await body(request))); return;
      }
      const catalogMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/codex\/catalog$/);
      if (request.method === 'GET' && catalogMatch) {
        const access = webAccess(Boolean(personal));
        const project = store.state.projects.find(item => item.id === catalogMatch[1]);
        if (!project) throw new HttpError(404, '项目不存在');
        if (url.searchParams.get('refresh') === '1') platform.codex.invalidate(project.id);
        send(200, await controller.catalog(access, project.id)); return;
      }
      const codexThreadsMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/codex\/threads$/);
      if (request.method === 'GET' && codexThreadsMatch) {
        send(200, await controller.searchThreads(webAccess(Boolean(personal)), codexThreadsMatch[1], {
          search: url.searchParams.get('search') || '',
          cursor: url.searchParams.get('cursor') || '',
          archived: url.searchParams.get('archived') === '1',
        })); return;
      }
      if (request.method === 'POST' && url.pathname === '/api/projects') {
        const background = url.searchParams.get('async') === '1';
        const input = await body(request);
        if (personal) input.allowedUsers = ['owner'];
        send(background ? 202 : 201, await platform.createProject(input, { background })); return;
      }
      if (request.method === 'POST' && url.pathname === '/api/messages') {
        const input = await body(request);
        send(202, await controller.submit(webAccess(Boolean(personal), input?.userId), input)); return;
      }
      const taskMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)$/);
      const conversationMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)\/(conversation|events)$/);
      if (request.method === 'GET' && conversationMatch) {
        const task = controller.task(webAccess(Boolean(personal)), conversationMatch[1]);
        if (conversationMatch[2] === 'events') events.connectTask(response, task.id, () => !session || session.valid(request));
        else send(200, conversationPage(store.state, task.id, url.searchParams.get('before')));
        return;
      }
      if (request.method === 'GET' && taskMatch) {
        const task = controller.task(webAccess(Boolean(personal)), taskMatch[1]);
        const after = Number(url.searchParams.get('afterItems'));
        const workspace = store.state.workspaces.find(item => item.id === task.workspaceId);
        send(200, taskDetail(store.state, task, url.searchParams.has('afterItems') ? after : undefined, {
          workingDirectory: workspace ? platform.runtime.cwd(workspace) : null,
        })); return;
      }
      const conversationMetaMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)\/conversation\/meta$/);
      if (request.method === 'POST' && conversationMetaMatch) {
        send(200, await controller.conversationMeta(webAccess(Boolean(personal)), conversationMetaMatch[1], await body(request))); return;
      }
      const codexTaskMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)\/codex\/(thread|steer|review)$/);
      if (request.method === 'POST' && codexTaskMatch) {
        const access = webAccess(Boolean(personal));
        const input = await body(request);
        if (codexTaskMatch[2] === 'thread') { send(200, await controller.thread(access, codexTaskMatch[1], input.action, input)); return; }
        if (codexTaskMatch[2] === 'steer') { send(200, await controller.steer(access, codexTaskMatch[1], input.text)); return; }
        send(202, await controller.review(access, codexTaskMatch[1], input.target)); return;
      }
      const conversationsMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/conversations$/);
      if (request.method === 'GET' && conversationsMatch) { send(200, conversationList(store.state, conversationsMatch[1], url.searchParams.get('before'))); return; }
      const historyMatch = url.pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/tasks$/);
      if (request.method === 'GET' && historyMatch) {
        const projectTasks = store.state.tasks.filter(task => task.projectId === historyMatch[1]).reverse();
        const before = url.searchParams.get('before');
        const position = before ? projectTasks.findIndex(task => task.id === before) : -1;
        if (before && position < 0) throw new HttpError(400, '任务游标已失效');
        const page = projectTasks.slice(position + 1, position + 31);
        send(200, { tasks: page.map(task => taskSummary(task, store.state)), next: projectTasks.length > position + 31 ? page.at(-1).id : null }); return;
      }
      const cancelMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)\/cancel$/);
      if (request.method === 'POST' && cancelMatch) { send(200, await controller.cancel(webAccess(Boolean(personal)), cancelMatch[1])); return; }
      const deliveryMatch = url.pathname.match(/^\/api\/tasks\/(task_[a-f0-9]+)\/retry-notification$/);
      if (personal && request.method === 'POST' && deliveryMatch) {
        const task = store.state.tasks.find(item => item.id === deliveryMatch[1]);
        if (!task || !['wecom', 'wechat', 'clawbot'].includes(task.source)) throw new HttpError(404, '没有对应的消息通知。');
        const gateway = personal.gatewayFor(task);
        if (task.delivery?.status === 'sent') throw new HttpError(409, '该通知已获成功回执，不重复发送。');
        if (task.delivery) { task.delivery.attempts = 0; task.delivery.nextAt = 0; }
        await platform.persist(); gateway.taskListener(task);
        send(202, { status: 'retrying' }); return;
      }
      const approvalMatch = url.pathname.match(/^\/api\/approvals\/(approval_[a-f0-9]+)$/);
      if (request.method === 'POST' && approvalMatch) {
        const input = await body(request);
        send(200, await controller.decide(webAccess(Boolean(personal)), approvalMatch[1], input.decision, input));
        return;
      }
      throw new HttpError(404, '接口不存在');
    } catch (error) {
      if (!response.headersSent) send(error.status || 500, { error: error.message });
      else response.end();
    }
  });
  server.requestTimeout = 180000;
  server.on('upgrade', (request, socket, head) => {
    if (terminals) terminals.upgrade(request, socket, head);
    else socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); }); }
  catch (error) { events.close(); await terminals?.close(); await personal?.close(); await database?.close(); throw error; }
  const address = server.address();
  const origin = `http://${config.host === '::1' ? '[::1]' : config.host}:${address.port}`;
  if (session) session.origin = origin;
  if (personal) await personal.connect().catch(error => { platform.wecomStatus = 'error'; console.error(platform.clean(error.message)); });
  let closing;
  return {
    server, platform, controller, runtime, store, database, settings, personal, session, terminals, url: origin,
    close() {
      if (!closing) closing = (async () => {
        events.close();
        await terminals?.close();
        await personal?.close();
        const closed = new Promise(resolve => server.close(resolve));
        server.closeIdleConnections?.();
        try { await platform.shutdown(); }
        catch (error) { if (!database?.failure) throw error; }
        finally { await closed; await database?.close(); }
      })();
      return closing;
    },
  };
}
