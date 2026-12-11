import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFile, writeFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './platform.mjs';
import { redactTerms, secretTerms } from './redaction.mjs';

function metadata(record) {
  const { id, version, name, baseUrl, model, updatedAt } = record;
  return { id, version, name, baseUrl, model, updatedAt, ...(record.protocol ? { protocol: record.protocol } : {}), ...(record.region ? { region: record.region } : {}) };
}

export class ModelConnections {
  constructor(config, database) {
    this.database = database;
    this.personal = config.personal === true;
    this.filename = join(config.dataDir, 'model-connections.json');
    this.keyFile = config.secretsKeyFile || join(config.dataDir, 'secrets.key');
    this.externalKey = Boolean(config.secretsKeyFile);
    this.records = [];
    this.current = new Map();
    this.versions = new Map();
    this.secrets = new Map();
    this.pending = Promise.resolve();
  }

  async key(create = false) {
    if (this.masterKey) return this.masterKey;
    let value;
    try { value = await readFile(this.keyFile); } catch (error) {
      if (error.code !== 'ENOENT' || !create || this.externalKey) throw new Error('无法读取模型密钥主文件；请恢复原主密钥，不要重新生成。');
      const generated = randomBytes(32);
      await writeFile(this.keyFile, generated, { flag: 'wx', mode: 0o600 });
      value = generated;
    }
    if (value.length !== 32 || ((await stat(this.keyFile)).mode & 0o077)) throw new Error('模型密钥主文件必须是 32 字节，且仅当前用户可读写。');
    this.masterKey = value;
    return value;
  }

  async open() {
    let data;
    try { data = this.database ? await this.database.loadConnections() : JSON.parse(await readFile(this.filename, 'utf8')); } catch (error) {
      if (this.database) throw error;
      if (error.code === 'ENOENT') return this;
      throw new Error('模型连接文件无法读取，请从备份恢复。');
    }
    if (data.schema !== 1 || !Array.isArray(data.records)) throw new Error('不支持的模型连接文件版本');
    if (data.records.length) await this.key();
    try {
      for (const record of data.records) {
        const decipher = createDecipheriv('aes-256-gcm', this.masterKey, Buffer.from(record.secret.iv, 'base64'));
        decipher.setAAD(Buffer.from(JSON.stringify(metadata(record))));
        decipher.setAuthTag(Buffer.from(record.secret.tag, 'base64'));
        const secret = Buffer.concat([decipher.update(Buffer.from(record.secret.value, 'base64')), decipher.final()]).toString('utf8');
        this.secrets.set(`${record.id}:${record.version}`, secret);
      }
    } catch { throw new Error('模型连接解密失败；主密钥不匹配或文件已损坏。'); }
    this.records = data.records;
    for (const record of this.records) this.index(record);
    return this;
  }

  index(record) {
    this.current.set(record.id, metadata(record));
    this.versions.set(`${record.id}:${record.version}`, metadata(record));
  }

  list() {
    return [...this.current.values()].map(record => ({ ...record, keyConfigured: true }));
  }

  reference(id) {
    if (!id) return null;
    const record = this.current.get(id);
    if (!record) throw new HttpError(400, '模型连接不存在，请重新选择');
    return metadata(record);
  }

  resolve(reference) {
    const record = this.versions.get(`${reference.id}:${reference.version}`);
    if (!record) throw new Error('任务绑定的模型版本不存在，不能回退到其他连接。');
    return { ...metadata(record), apiKey: this.secrets.get(`${record.id}:${record.version}`) };
  }

  redact(value) {
    const cache = this.redactionCache;
    if (cache?.records === this.records && cache.secrets === this.secrets.size) return redactTerms(value, cache.terms);
    const terms = secretTerms(this.secrets.values());
    this.redactionCache = { records: this.records, secrets: this.secrets.size, terms };
    return redactTerms(value, terms);
  }

  save(input, id) {
    const operation = this.pending.then(() => this.write(input, id));
    this.pending = operation.catch(() => {});
    return operation;
  }

  async write(input, id) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '模型连接必须是对象');
    const previous = id ? this.reference(id) : null;
    const protocol = input.protocol || previous?.protocol || 'responses';
    if (!['responses', 'anthropic', 'openai', 'kimi', 'codebuddy'].includes(protocol)) throw new HttpError(400, '不支持的模型 API 协议。');
    if (previous && protocol !== (previous.protocol || 'responses')) throw new HttpError(400, '更换 API 协议请新建连接，避免影响引用它的项目。');
    if (previous && input.version !== previous.version) throw new HttpError(409, '连接已被更新，请重新打开后编辑');
    const codebuddy = protocol === 'codebuddy';
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80 || /[\u0000-\u001f\u007f]/.test(input.name)) throw new HttpError(400, '请填写有效的连接名称');
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (model.length > 160 || /[\u0000-\u001f\u007f]/.test(model)) throw new HttpError(400, '模型 ID 无效');
    if (!codebuddy && !model) throw new HttpError(400, '请填写模型 ID');
    let normalizedBaseUrl = '';
    if (!codebuddy) {
      if (typeof input.baseUrl !== 'string' || !input.baseUrl.trim() || input.baseUrl.length > 2000 || /[\u0000-\u001f\u007f]/.test(input.baseUrl)) throw new HttpError(400, '请填写有效的 API 地址');
      let url;
      try { url = new URL(input.baseUrl.trim()); } catch { throw new HttpError(400, 'API 地址无效'); }
      const localHost = ['localhost', 'host.docker.internal', '[::1]'].includes(url.hostname) || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname);
      const localHttp = this.personal && url.protocol === 'http:' && localHost && input.confirmLocalHttp === true;
      if (url.protocol !== 'https:' && !localHttp || url.username || url.password || url.search || url.hash || /\/(?:responses|messages|chat\/completions)\/?$/.test(url.pathname)) throw new HttpError(400, '请填写 HTTPS 基础地址，不含凭证、查询参数或 API 资源路径；个人内网 HTTP 需要明确确认明文传输风险。');
      normalizedBaseUrl = url.href.replace(/\/$/, '');
    } else if (typeof input.baseUrl === 'string' && input.baseUrl.trim()) throw new HttpError(400, 'WorkBuddy Code 使用官方服务地址，不需要填写 API 基础地址');
    const region = codebuddy ? (input.region || previous?.region || 'internal') : '';
    if (codebuddy && !['internal', 'global', 'ioa'].includes(region)) throw new HttpError(400, 'WorkBuddy Code 版本无效');
    if (input.apiKey !== undefined && typeof input.apiKey !== 'string') throw new HttpError(400, 'API Key 必须是文本');
    const secret = input.apiKey?.trim() || (previous ? this.resolve(previous).apiKey : '');
    if (secret.length < 8 || secret.length > 8192 || /\s/.test(secret)) throw new HttpError(400, '请填写 8–8192 字符、无空白的 API Key');
    if ([input.name, model, normalizedBaseUrl].some(value => value && (value.includes(secret) || this.redact(value) !== value))) throw new HttpError(400, '名称、模型和地址不能包含 API Key');
    const record = { id: id || `model_${randomUUID().replaceAll('-', '').slice(0, 12)}`, version: (previous?.version || 0) + 1, name: input.name.trim(), baseUrl: normalizedBaseUrl, model, updatedAt: new Date().toISOString() };
    record.protocol = protocol;
    if (region) record.region = region;
    await this.key(true);
    const iv = randomBytes(12);
    const encryptor = createCipheriv('aes-256-gcm', this.masterKey, iv);
    encryptor.setAAD(Buffer.from(JSON.stringify(metadata(record))));
    const encrypted = Buffer.concat([encryptor.update(secret, 'utf8'), encryptor.final()]);
    record.secret = { iv: iv.toString('base64'), tag: encryptor.getAuthTag().toString('base64'), value: encrypted.toString('base64') };
    const next = [...this.records, record];
    if (this.database) await this.database.saveConnection(record);
    else try {
      await writeFile(`${this.filename}.tmp`, JSON.stringify({ schema: 1, records: next }), { mode: 0o600 });
      await rename(`${this.filename}.tmp`, this.filename);
    } catch { throw new Error('模型连接未保存，请检查磁盘空间和文件权限。'); }
    this.records = next;
    this.index(record);
    this.secrets.set(`${record.id}:${record.version}`, secret);
    return { ...metadata(record), keyConfigured: true };
  }
}
