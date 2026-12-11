import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError } from './platform.mjs';
import { redactTerms, secretTerms } from './redaction.mjs';
import { validWecomUserId } from './wecom-user-id.mjs';

export class PersonalSettings {
  constructor(database, connections) {
    this.database = database;
    this.connections = connections;
    this.value = { version: 0, sessionEpoch: 0, wecom: { enabled: false, botId: '', secret: '', ownerUserId: '' }, projectWecom: {}, projectWechat: {}, projectClawbot: {}, git: [] };
    this.bindings = new Map();
    this.wechatBindings = new Map();
    this.pending = Promise.resolve();
    this.retiredSecrets = new Set();
  }

  async open() {
    const record = await this.database.loadSettings();
    const key = await this.connections.key(!record);
    if (record) try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
      decipher.setAAD(Buffer.from('devport:personal-settings:1'));
      decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
      this.value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.value, 'base64')), decipher.final()]).toString());
    } catch { throw new Error('个人设置无法解密，请恢复匹配的数据库与主密钥。'); }
    if (!this.value.projectWecom || !this.value.projectWechat || !this.value.projectClawbot) await this.mutate(next => {
      next.projectWecom ||= {}; next.projectWechat ||= {}; next.projectClawbot ||= {};
      if (!this.value.projectWecom) next.wecom.enabled = false;
    });
    return this;
  }

  metadata() {
    return {
      version: this.value.version,
      legacyWecom: this.value.wecom.botId ? { botId: this.value.wecom.botId, keyConfigured: Boolean(this.value.wecom.secret) } : null,
      projectWecom: Object.fromEntries(Object.keys(this.value.projectWecom || {}).map(id => [id, this.wecomMetadata(id)])),
      projectWechat: Object.fromEntries(Object.keys(this.value.projectWechat || {}).map(id => [id, this.wechatMetadata(id)])),
      projectClawbot: Object.fromEntries(Object.keys(this.value.projectClawbot || {}).map(id => [id, this.clawbotMetadata(id)])),
      git: this.value.git.map(({ token, ...record }) => ({ ...record, keyConfigured: Boolean(token) })),
    };
  }

  wecomMetadata(projectId) {
    const record = this.value.projectWecom?.[projectId];
    return {
      enabled: record?.enabled === true, botId: record?.botId || '', keyConfigured: Boolean(record?.secret),
      ownerUserId: record?.ownerUserId || '', groupEnabled: record?.groupEnabled === true,
    };
  }

  wechatMetadata(projectId) {
    const record = this.value.projectWechat?.[projectId];
    return {
      enabled: record?.enabled === true, appId: record?.appId || '', tokenConfigured: Boolean(record?.token),
      secretConfigured: Boolean(record?.appSecret), encryptionConfigured: Boolean(record?.encodingAESKey),
      ownerOpenId: record?.ownerOpenId || '', channelId: record?.channelId || '',
    };
  }

  clawbotMetadata(projectId) {
    const record = this.value.projectClawbot?.[projectId];
    return {
      enabled: record?.enabled === true, configured: Boolean(record?.botToken && record?.ilinkBotId),
      botId: record?.ilinkBotId || '', ownerUserId: record?.ilinkUserId || '',
      channelId: record?.channelId || '', contextConfigured: Object.values(record?.contexts || {}).some(Boolean),
    };
  }

  secrets() {
    return [
      this.value.wecom.secret,
      ...Object.values(this.value.projectWecom || {}).map(record => record.secret),
      ...Object.values(this.value.projectWechat || {}).flatMap(record => [record.appSecret, record.token, record.encodingAESKey]),
      ...Object.values(this.value.projectClawbot || {}).flatMap(record => [record.botToken, ...Object.values(record.contexts || {})]),
      ...this.value.git.flatMap(record => [record.token, encodeURIComponent(record.token), Buffer.from(`${record.username}:${record.token}`).toString('base64')]),
    ];
  }

  mutate(operation) {
    const saved = this.pending.then(async () => {
      const next = structuredClone(this.value);
      await operation(next);
      next.version += 1;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', await this.connections.key(), iv);
      cipher.setAAD(Buffer.from('devport:personal-settings:1'));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]);
      await this.database.saveSettings({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), value: encrypted.toString('base64') });
      for (const secret of this.secrets()) if (secret) this.retiredSecrets.add(secret);
      this.value = next;
      return this.metadata();
    });
    this.pending = saved.catch(() => {});
    return saved;
  }

  redact(value) {
    const cache = this.redactionCache;
    if (cache?.value === this.value && cache.version === this.value?.version && cache.retired === this.retiredSecrets.size) return redactTerms(value, cache.terms);
    const terms = secretTerms([...this.retiredSecrets, ...this.secrets()]);
    this.redactionCache = { value: this.value, version: this.value?.version, retired: this.retiredSecrets.size, terms };
    return redactTerms(value, terms);
  }

  saveWecom(projectId, input) {
    return this.mutate(next => {
      if (input.version !== next.version) throw new HttpError(409, '设置已更新，请重新打开。');
      const old = next.projectWecom[projectId] || {};
      if (input.importLegacy === true) {
        if (input.confirm !== true || old.botId || !next.wecom.botId) throw new HttpError(409, '请确认将原机器人接入一个尚未配置机器人的项目。');
        input = { ...input, botId: next.wecom.botId, secret: next.wecom.secret };
      }
      if (typeof input.botId !== 'string' || !/^[\w-]{1,200}$/.test(input.botId)) throw new HttpError(400, '请填写有效的 Bot ID。');
      if (Object.entries(next.projectWecom).some(([id, record]) => id !== projectId && record.botId === input.botId)) throw new HttpError(409, '此机器人已属于其他项目，不能重复接入。');
      if (next.projectWechat?.[projectId]?.enabled && input.enabled === true) throw new HttpError(409, '同一项目不能同时启用企业微信和微信公众号。');
      if (next.projectClawbot?.[projectId]?.enabled && input.enabled === true) throw new HttpError(409, '同一项目不能同时启用企业微信和微信 ClawBot。');
      if (!input.importLegacy && input.botId === next.wecom.botId) throw new HttpError(409, '请使用“接入原机器人”明确迁移归属。');
      if (old.botId && old.botId !== input.botId && !input.secret) throw new HttpError(400, '更换机器人时请重新填写对应的 Secret。');
      const secret = input.secret || old.secret;
      if (typeof secret !== 'string' || secret.length < 8 || secret.length > 8192 || /\s/.test(secret)) throw new HttpError(400, '请填写有效的机器人 Secret。');
      if (this.redact(input.botId) !== input.botId || input.botId.includes(secret)) throw new HttpError(400, 'Bot ID 不能包含密钥。');
      const unchanged = old.botId === input.botId;
      next.projectWecom[projectId] = {
        botId: input.botId, secret, enabled: input.enabled === true,
        channelId: unchanged ? old.channelId : randomUUID(), ownerUserId: unchanged ? old.ownerUserId : '',
        groupEnabled: unchanged && input.groupEnabled === undefined ? old.groupEnabled === true : input.groupEnabled === true,
      };
      if (input.importLegacy) next.wecom = { enabled: false, botId: '', secret: '', ownerUserId: '' };
      this.bindings.delete(projectId);
    });
  }

  saveWechat(projectId, input) {
    return this.mutate(next => {
      if (input.version !== next.version) throw new HttpError(409, '设置已更新，请重新打开。');
      const old = next.projectWechat[projectId] || {};
      if (typeof input.appId !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(input.appId)) throw new HttpError(400, '请填写有效的微信公众号 AppID。');
      if (Object.entries(next.projectWechat).some(([id, record]) => id !== projectId && record.appId === input.appId)) throw new HttpError(409, '此公众号已属于其他项目，不能重复接入。');
      if (old.appId && old.appId !== input.appId && !input.appSecret) throw new HttpError(400, '更换公众号时请重新填写 AppSecret。');
      const appSecret = input.appSecret || old.appSecret;
      if (typeof appSecret !== 'string' || appSecret.length < 8 || appSecret.length > 512 || /\s/.test(appSecret)) throw new HttpError(400, '请填写有效的公众号 AppSecret。');
      const token = input.token || old.token;
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(token)) throw new HttpError(400, '公众号 Token 需为 3–64 位字母、数字、下划线或短横线。');
      const encodingAESKey = input.encodingAESKey || old.encodingAESKey || '';
      if (encodingAESKey && !/^[A-Za-z0-9+/]{43}$/.test(encodingAESKey)) throw new HttpError(400, 'EncodingAESKey 需为 43 位 Base64 字符。');
      if (this.redact(input.appId) !== input.appId || [appSecret, token, encodingAESKey].filter(Boolean).some(value => input.appId.includes(value))) throw new HttpError(400, '公众号 AppID 不能包含密钥。');
      if (next.projectWecom[projectId] && next.projectWecom[projectId].enabled && input.enabled === true) throw new HttpError(409, '同一项目不能同时启用企业微信和微信公众号。');
      if (next.projectClawbot?.[projectId]?.enabled && input.enabled === true) throw new HttpError(409, '同一项目不能同时启用微信公众号和微信 ClawBot。');
      const unchanged = old.appId === input.appId;
      next.projectWechat[projectId] = {
        appId: input.appId, appSecret, token, encodingAESKey,
        enabled: input.enabled === true, channelId: unchanged ? old.channelId : randomUUID(),
        ownerOpenId: unchanged ? old.ownerOpenId || '' : '',
      };
      this.wechatBindings.delete(projectId);
    });
  }

  saveClawbotLogin(projectId, credentials) {
    return this.mutate(next => {
      if (next.projectWecom?.[projectId]?.enabled || next.projectWechat?.[projectId]?.enabled) throw new HttpError(409, '请先停用此项目的企微或公众号，再连接微信 ClawBot。');
      if (!credentials || typeof credentials !== 'object') throw new HttpError(400, 'ClawBot 登录结果无效。');
      const { botToken, ilinkBotId, ilinkUserId } = credentials;
      if (typeof botToken !== 'string' || botToken.length < 8 || botToken.length > 8192 || /\s/.test(botToken)) throw new HttpError(400, 'ClawBot 登录凭证无效。');
      if (typeof ilinkBotId !== 'string' || !/^[\w@.-]{1,200}$/.test(ilinkBotId)) throw new HttpError(400, 'ClawBot 机器人标识无效。');
      if (typeof ilinkUserId !== 'string' || !/^[\w@.-]{1,200}$/.test(ilinkUserId)) throw new HttpError(400, 'ClawBot 微信身份无效。');
      let baseUrl = 'https://ilinkai.weixin.qq.com';
      if (credentials.baseUrl) {
        let parsed;
        try { parsed = new URL(credentials.baseUrl); } catch { throw new HttpError(400, 'ClawBot 服务地址无效。'); }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new HttpError(400, 'ClawBot 服务地址必须是 HTTPS。');
        baseUrl = parsed.toString().replace(/\/$/, '');
      }
      if (Object.entries(next.projectClawbot).some(([id, record]) => id !== projectId && record.ilinkBotId === ilinkBotId)) throw new HttpError(409, '此微信 ClawBot 已属于其他项目。');
      const old = next.projectClawbot[projectId] || {};
      const unchanged = old.ilinkBotId === ilinkBotId && old.ilinkUserId === ilinkUserId;
      next.projectClawbot[projectId] = {
        enabled: true, botToken, ilinkBotId, ilinkUserId, baseUrl,
        channelId: unchanged ? old.channelId : randomUUID(),
        syncBuf: unchanged ? old.syncBuf || '' : '',
        contexts: unchanged ? old.contexts || {} : {},
        connectedAt: new Date().toISOString(),
      };
    });
  }

  setClawbotEnabled(projectId, input) {
    return this.mutate(next => {
      if (input.version !== next.version) throw new HttpError(409, '设置已更新，请重新打开。');
      const record = next.projectClawbot?.[projectId];
      if (!record?.botToken) throw new HttpError(409, '请先扫码连接微信 ClawBot。');
      if (input.enabled === true && (next.projectWecom?.[projectId]?.enabled || next.projectWechat?.[projectId]?.enabled)) throw new HttpError(409, '同一项目不能同时启用微信 ClawBot、企微或公众号。');
      record.enabled = input.enabled === true;
    });
  }

  clearClawbot(projectId) {
    return this.mutate(next => { delete next.projectClawbot[projectId]; });
  }

  saveClawbotCursor(projectId, cursor) {
    if (typeof cursor !== 'string' || cursor.length > 2 * 1024 * 1024) throw new HttpError(400, 'ClawBot 同步游标无效。');
    if (!cursor || this.value.projectClawbot?.[projectId]?.syncBuf === cursor) return Promise.resolve(this.metadata());
    return this.mutate(next => {
      const record = next.projectClawbot?.[projectId];
      if (record) record.syncBuf = cursor;
    });
  }

  saveClawbotContext(projectId, userId, contextToken) {
    if (typeof userId !== 'string' || !/^[\w@.-]{1,200}$/.test(userId)) throw new HttpError(400, 'ClawBot 微信身份无效。');
    if (typeof contextToken !== 'string' || !contextToken || contextToken.length > 8192) throw new HttpError(400, 'ClawBot 消息上下文无效。');
    if (this.value.projectClawbot?.[projectId]?.contexts?.[userId] === contextToken) return Promise.resolve(this.metadata());
    return this.mutate(next => {
      const record = next.projectClawbot?.[projectId];
      if (!record) throw new HttpError(409, '微信 ClawBot 已解除连接。');
      record.contexts ||= {};
      for (const key of Object.keys(record.contexts)) if (key !== userId) delete record.contexts[key];
      record.contexts[userId] = contextToken;
    });
  }

  saveGit(input) {
    return this.mutate(next => {
      if (input.version !== next.version) throw new HttpError(409, '设置已更新，请重新打开。');
      let url;
      try { url = new URL(input.origin); } catch { throw new HttpError(400, '请填写 HTTPS Git 主机地址。'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new HttpError(400, 'Git 主机只填写 HTTPS 协议和域名/端口。');
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80 || typeof input.username !== 'string' || !/^[^\s:\x00-\x1f]{1,100}$/.test(input.username)) throw new HttpError(400, '请填写连接名称和 Git 用户名。');
      const old = next.git.find(record => record.id === input.id);
      if (input.id && !old) throw new HttpError(404, 'Git 连接不存在。');
      if (old && (old.origin !== url.origin || old.username !== input.username) && !input.token) throw new HttpError(400, '更换 Git 主机或用户名时请重新填写 Token。');
      const token = input.token || old?.token;
      if (typeof token !== 'string' || token.length < 8 || token.length > 8192 || /\s/.test(token)) throw new HttpError(400, '请填写有效的 Git Token。');
      if ([input.name, input.username, url.origin].some(value => value.includes(token) || this.redact(value) !== value)) throw new HttpError(400, '连接信息不能包含密钥。');
      const record = { id: old?.id || `git_${randomUUID().replaceAll('-', '').slice(0, 12)}`, name: input.name.trim(), origin: url.origin, username: input.username, token };
      next.git = [...next.git.filter(item => item.id !== record.id), record];
    });
  }

  gitFor(repository) {
    if (!repository.gitConnectionId) return null;
    const record = this.value.git.find(item => item.id === repository.gitConnectionId);
    let url;
    try { url = new URL(repository.url); } catch { throw new HttpError(400, '仓库地址无效。'); }
    if (!record || url.origin !== record.origin || url.username || url.password || url.search || url.hash) throw new HttpError(400, '仓库与 Git 凭证主机不匹配，地址不得嵌入凭证。');
    return record;
  }

  issueBinding(projectId) {
    const record = this.value.projectWecom[projectId];
    if (!record?.enabled) throw new HttpError(409, '请先保存并启用此项目的机器人。');
    const binding = { code: randomBytes(12).toString('hex'), channelId: record.channelId, expiresAt: Date.now() + 300000, attempts: 0 };
    this.bindings.set(projectId, binding);
    return { command: `/bind ${binding.code}`, expiresAt: new Date(binding.expiresAt).toISOString() };
  }

  issueWechatBinding(projectId) {
    const record = this.value.projectWechat[projectId];
    if (!record?.enabled) throw new HttpError(409, '请先保存并启用此项目的公众号。');
    const binding = { code: randomBytes(12).toString('hex'), channelId: record.channelId, expiresAt: Date.now() + 300000, attempts: 0 };
    this.wechatBindings.set(projectId, binding);
    return { command: `/bind ${binding.code}`, expiresAt: new Date(binding.expiresAt).toISOString() };
  }

  async bind(projectId, channelId, code, userId, assertIdle) {
    if (!validWecomUserId(userId)) throw new HttpError(400, '企微身份格式无效。');
    const binding = this.bindings.get(projectId);
    if (!binding || binding.expiresAt < Date.now() || ++binding.attempts > 5) throw new HttpError(403, '绑定码已过期，请在本机重新生成。');
    const actual = Buffer.from(code || '');
    const expected = Buffer.from(binding.code);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new HttpError(403, '绑定码无效。');
    await this.mutate(next => {
      const record = next.projectWecom[projectId];
      if (this.bindings.get(projectId) !== binding || binding.channelId !== channelId || record?.channelId !== channelId || !record.enabled || binding.expiresAt < Date.now()) throw new HttpError(403, '绑定码已失效，请重新生成。');
      assertIdle();
      record.ownerUserId = userId;
      this.bindings.delete(projectId);
    });
  }

  async bindWechat(projectId, channelId, code, openId, assertIdle) {
    if (typeof openId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(openId)) throw new HttpError(400, '微信 OpenID 格式无效。');
    const binding = this.wechatBindings.get(projectId);
    if (!binding || binding.expiresAt < Date.now() || ++binding.attempts > 5) throw new HttpError(403, '绑定码已过期，请在本机重新生成。');
    const actual = Buffer.from(code || '');
    const expected = Buffer.from(binding.code);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new HttpError(403, '绑定码无效。');
    await this.mutate(next => {
      const record = next.projectWechat[projectId];
      if (this.wechatBindings.get(projectId) !== binding || binding.channelId !== channelId || record?.channelId !== channelId || !record.enabled || binding.expiresAt < Date.now()) throw new HttpError(403, '绑定码已失效，请重新生成。');
      assertIdle();
      record.ownerOpenId = openId;
      this.wechatBindings.delete(projectId);
    });
  }
}
