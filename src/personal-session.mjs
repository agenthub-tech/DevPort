import { createHmac, randomBytes, timingSafeEqual, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './platform.mjs';

function same(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const actual = Buffer.from(left || '');
  const expected = Buffer.from(right || '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const derive = promisify(scrypt);
const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !password.trim()) throw new HttpError(400, '密码需为 12–128 个字符。');
}

async function passwordHash(password, salt) {
  return (await derive(password, salt, 32, passwordOptions)).toString('base64url');
}

export class PersonalSession {
  constructor(key, settings) {
    this.key = key;
    this.settings = settings;
    this.bootstrap = randomBytes(32).toString('base64url');
    this.expiresAt = Date.now() + 600000;
    this.launchKey = randomBytes(32).toString('base64url');
    this.recovery = null;
    this.busy = false;
    this.failures = 0;
    this.retryAt = 0;
  }
  get passwordConfigured() { return Boolean(this.settings.value.password); }
  localAccess(key) {
    if (!same(key, this.launchKey)) throw new HttpError(403, '本机恢复凭证无效。');
  }
  relaunch(key) {
    this.localAccess(key);
    if (this.passwordConfigured) return { url: `${this.origin}/` };
    this.bootstrap = randomBytes(32).toString('base64url'); this.expiresAt = Date.now() + 600000;
    return { url: `${this.origin}/#setup=${this.bootstrap}` };
  }
  recover(key) {
    this.localAccess(key);
    if (!this.passwordConfigured) return this.relaunch(key);
    this.recovery = { code: randomBytes(32).toString('base64url'), expiresAt: Date.now() + 600000 };
    return { url: `${this.origin}/#reset=${this.recovery.code}` };
  }
  checkCode(kind, code) {
    const expected = kind === 'setup' ? this.bootstrap : this.recovery?.code;
    const expires = kind === 'setup' ? this.expiresAt : this.recovery?.expiresAt;
    if (!expected || Date.now() >= expires || !same(code, expected) || (kind === 'setup' && this.passwordConfigured)) throw new HttpError(401, '链接已失效，请在本机重新生成。');
  }
  signature(value) { return createHmac('sha256', this.key).update(`personal-session:${this.origin}:${value}`).digest('base64url'); }
  checkRequest(request) {
    if (`http://${request.headers.host}` !== this.origin) throw new HttpError(403, '访问地址不匹配，请使用工作室的本机地址。');
    if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin && request.headers.origin !== this.origin)) throw new HttpError(403, '不允许跨站访问。');
    const client = request.headers['x-devport-client'];
    if (!['GET', 'HEAD'].includes(request.method) && client !== 'studio') throw new HttpError(403, '请求缺少同源保护。');
  }
  valid(request) {
    if (!this.passwordConfigured) return false;
    const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith('devport_session='))?.slice('devport_session='.length);
    if (!cookie) return false;
    const [expires, epoch, nonce, signature] = cookie.split('.');
    return Number(expires) > Date.now() && Number(expires) < Date.now() + 31 * 86400000 && Number(epoch) === this.settings.value.sessionEpoch && same(signature, this.signature(`${expires}.${epoch}.${nonce}`));
  }
  issue(response) {
    const value = `${Date.now() + 30 * 86400000}.${this.settings.value.sessionEpoch}.${randomBytes(16).toString('hex')}`;
    response.setHeader('Set-Cookie', `devport_session=${value}.${this.signature(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
  }
  async exclusive(operation) {
    if (this.busy) throw new HttpError(429, '正在验证，请稍后重试。');
    this.busy = true;
    try { await operation(); } finally { this.busy = false; }
  }
  async login(password, response) {
    return this.exclusive(async () => {
      if (Date.now() < this.retryAt) throw new HttpError(429, `尝试过多，请 ${Math.ceil((this.retryAt - Date.now()) / 1000)} 秒后重试。`);
      const record = this.settings.value.password;
      const epoch = this.settings.value.sessionEpoch;
      if (!record) throw new HttpError(409, '请先设置管理员密码。');
      checkPassword(password);
      const hash = await passwordHash(password, record.salt);
      if (!same(hash, record.hash) || this.settings.value.password?.hash !== record.hash || this.settings.value.sessionEpoch !== epoch) {
        this.failures += 1;
        if (this.failures >= 5) this.retryAt = Date.now() + Math.min(300000, 30000 * 2 ** Math.min(4, this.failures - 5));
        throw new HttpError(401, '密码不正确。');
      }
      this.failures = 0; this.retryAt = 0;
      this.issue(response);
    });
  }
  async setPassword(kind, input, response) {
    return this.exclusive(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '请求格式无效。');
      this.checkCode(kind, input.code);
      checkPassword(input.password);
      const salt = randomBytes(32).toString('base64url');
      const hash = await passwordHash(input.password, salt);
      await this.settings.mutate(next => {
        this.checkCode(kind, input.code);
        next.password = { algorithm: 'scrypt-32768-8-3', salt, hash };
        next.sessionEpoch += 1;
      });
      this.bootstrap = ''; this.recovery = null;
      this.failures = 0; this.retryAt = 0;
      this.onInvalidate?.();
      this.issue(response);
    });
  }
  async logout(response) {
    await this.settings.mutate(next => { next.sessionEpoch += 1; });
    this.onInvalidate?.();
    response.setHeader('Set-Cookie', 'devport_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  }
}
