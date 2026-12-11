import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { WebSocketServer, WebSocket } from 'ws';
import { HttpError } from './platform.mjs';
import { workspaceShellEnvironment } from './runtime.mjs';

export class Terminals {
  constructor(platform, session) {
    this.platform = platform;
    this.session = session;
    this.entries = new Set();
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: 32768, perMessageDeflate: false });
    this.spawn = spawn;
    this.timer = setInterval(() => {
      for (const entry of this.entries) {
        if (!entry.alive || !session.valid(entry.request)) this.end(entry, '连接已过期，请重新打开终端。');
        else { entry.alive = false; entry.socket.ping(); }
      }
    }, 20000);
    this.timer.unref();
  }

  count(workspaceId) { return [...this.entries].filter(entry => entry.workspace.id === workspaceId).length; }
  hasWorkspace(workspaceId) { return this.count(workspaceId) > 0; }
  hasActive() { return this.entries.size > 0; }

  workspace(projectId) {
    if (this.closed || this.platform.maintenance) throw new HttpError(409, '工作区正在维护。');
    if (this.platform.config.mode !== 'docker') throw new HttpError(409, '终端只在 Docker 工作区中运行。');
    const project = this.platform.projectFor(projectId, 'owner');
    const workspace = this.platform.state.workspaces.find(entry => entry.id === project.workspaceId);
    if (project.archived || workspace?.status !== 'ready' || workspace.rebuildRequired || workspace.restoreRequired) throw new HttpError(409, '请先启动工作区。');
    if (workspace.setupStatus === 'running') throw new HttpError(409, '正在准备工具或依赖，请稍后打开终端。');
    if (this.entries.size >= 8 || this.count(workspace.id) >= 2) throw new HttpError(409, '终端数量已达上限，请先结束不用的终端。');
    return workspace;
  }

  upgrade(request, socket, head) {
    try {
      this.platform.store.database?.assertReady();
      this.session.checkRequest(request);
      if (!this.session.valid(request)) throw new HttpError(401, '请先登录。');
      if (request.headers.origin !== this.session.origin) throw new HttpError(403, '终端只允许同源连接。');
      const route = new URL(request.url, this.session.origin).pathname.match(/^\/api\/projects\/(prj_[a-f0-9]+)\/terminal$/);
      if (!route) throw new HttpError(404, '终端不存在。');
      const workspace = this.workspace(route[1]);
      this.sockets.handleUpgrade(request, socket, head, client => this.accept(client, request, workspace));
    } catch (error) {
      socket.end(`HTTP/1.1 ${error.status || 500} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  }

  send(entry, value) {
    if (entry.socket.readyState === WebSocket.OPEN) entry.socket.send(JSON.stringify(value));
  }

  accept(socket, request, workspace) {
    const entry = { socket, request, workspace, alive: true, ended: false, pendingOutput: 0, unacknowledged: 0 };
    entry.finished = new Promise(resolve => { entry.finish = resolve; });
    this.entries.add(entry);
    this.platform.emit('change');
    socket.on('pong', () => { entry.alive = true; });
    socket.on('error', () => this.end(entry));
    socket.on('close', () => this.end(entry));
    socket.on('message', (data, binary) => {
      try {
        if (!this.session.valid(request)) throw new Error('登录已过期。');
        if (binary || !entry.child || entry.ended) throw new Error('终端尚未连接。');
        const message = JSON.parse(data.toString());
        if (message.type === 'ack') {
          if (!Number.isInteger(message.bytes) || message.bytes <= 0 || message.bytes > entry.unacknowledged) throw new Error('终端消息无效。');
          entry.unacknowledged -= message.bytes;
          if (entry.pendingOutput < 131072 && entry.unacknowledged < 131072) entry.child.stdout.resume();
          return;
        }
        let control;
        if (message.type === 'input' && typeof message.data === 'string' && Buffer.byteLength(message.data) <= 8192) control = { type: 'input', data: Buffer.from(message.data).toString('base64') };
        else if (message.type === 'resize' && Number.isInteger(message.cols) && Number.isInteger(message.rows) && message.cols >= 20 && message.cols <= 400 && message.rows >= 5 && message.rows <= 160) control = message;
        else throw new Error('终端消息无效。');
        if (entry.child.stdin.writableLength > 131072) throw new Error('输入过快，连接已结束。');
        entry.child.stdin.write(`${JSON.stringify(control)}\n`);
      } catch (error) { this.end(entry, error.message); }
    });
    this.start(entry).catch(error => { this.end(entry, this.platform.clean(error.message)); this.finish(entry); });
  }

  async start(entry) {
    if (!(await this.platform.runtime.inspect(entry.workspace)).running) throw new Error('容器已停止。');
    const bridge = await readFile(new URL('../runtime/terminal.py', import.meta.url), 'utf8');
    if (entry.ended) { this.finish(entry); return; }
    const env = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'TMPDIR', 'LANG'].filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
    const injected = { ...workspaceShellEnvironment, JAVA_HOME: entry.workspace.toolchains ? '/opt/devport/java' : '/opt/java' };
    const child = this.spawn('docker', ['exec', '-i', '--workdir', '/workspace/repos', ...Object.entries(injected).flatMap(([name, value]) => ['--env', `${name}=${value}`]), entry.workspace.container, '/usr/bin/python3', '-u', '-c', bridge], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    entry.child = child;
    child.stdin.on('error', () => this.end(entry, '终端输入已关闭。'));
    child.on('error', error => this.end(entry, this.platform.clean(error.message)));
    child.stdout.on('data', data => {
      if (entry.ended || entry.socket.readyState !== WebSocket.OPEN) return;
      entry.pendingOutput += data.length;
      entry.unacknowledged += data.length;
      if (entry.pendingOutput > 1048576 || entry.socket.bufferedAmount > 1048576) { this.end(entry, '输出过快，终端已结束。'); return; }
      if (entry.pendingOutput >= 262144 || entry.unacknowledged >= 262144) child.stdout.pause();
      entry.socket.send(data, { binary: true }, error => {
        entry.pendingOutput -= data.length;
        if (error) this.end(entry);
        else if (entry.pendingOutput < 131072 && entry.unacknowledged < 131072) child.stdout.resume();
      });
    });
    let diagnostic = '';
    child.stderr.on('data', data => { diagnostic = (diagnostic + data.toString()).slice(-4000); });
    child.on('close', code => {
      if (!entry.ended) this.send(entry, { type: 'exit', code, error: this.platform.clean(diagnostic) });
      this.end(entry);
      this.finish(entry);
    });
    this.send(entry, { type: 'ready' });
  }

  end(entry, reason) {
    if (entry.ended) return;
    entry.ended = true;
    if (reason) this.send(entry, { type: 'error', error: reason });
    entry.socket.close(1000);
    entry.socketTimeout = setTimeout(() => entry.socket.terminate(), 1000);
    entry.socketTimeout.unref();
    if (entry.child) {
      entry.child.stdout.resume();
      entry.child.stdin.end();
      entry.killTimer = setTimeout(() => entry.child.kill('SIGKILL'), 3000);
      entry.killTimer.unref();
    }
  }

  finish(entry) {
    clearTimeout(entry.killTimer);
    this.entries.delete(entry);
    entry.finish();
    this.platform.emit('change');
  }

  async disconnect(reason = '连接已结束。') {
    const entries = [...this.entries];
    for (const entry of entries) this.end(entry, reason);
    await Promise.all(entries.map(entry => entry.finished));
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.disconnect();
    this.sockets.close();
  }
}
