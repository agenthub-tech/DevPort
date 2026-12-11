import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

export class AppServer extends EventEmitter {
  constructor(spec) {
    super();
    this.spec = spec;
    this.sequence = 0;
    this.pending = new Map();
    this.closed = false;
    this.stderr = '';
  }

  async start(handshake = true) {
    this.child = spawn(this.spec.command, this.spec.args, { cwd: this.spec.cwd, env: this.spec.env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-8000); });
    this.child.on('error', error => this.fail(error));
    this.child.on('close', code => this.fail(new Error(`App Server 已退出 (${code}): ${this.stderr.slice(-2000)}`)));
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.method && message.id !== undefined) this.emit('request', message);
      else if (message.method) this.emit('notification', message);
      else if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
      }
    });
    if (handshake) {
      await this.request('initialize', {
        clientInfo: { name: 'devport', title: 'DevPort', version: '0.1.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      this.send({ method: 'initialized' });
    }
  }

  send(message) { if (!this.closed) this.child.stdin.write(`${JSON.stringify(message)}\n`); }

  request(method, params, timeout = 30000) {
    if (this.closed) return Promise.reject(new Error('App Server 已关闭'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} 请求超时`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }

  respond(id, result) { this.send({ id, result }); }
  rejectRequest(id, message = 'Unsupported by this proof of concept') { this.send({ id, error: { code: -32601, message } }); }

  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.emit('failure', error);
  }

  close() {
    this.fail(new Error('App Server 已关闭'));
    this.child?.stdin.end();
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    timer.unref();
    child.once('close', () => clearTimeout(timer));
    this.lines?.close();
  }
}
