import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from './platform.mjs';
import { WecomGateway, helpText } from './wecom.mjs';
import { splitByBytes } from './wecom-format.mjs';
import { wechatAccess } from './channels/wechat.mjs';

const apiBase = 'https://api.weixin.qq.com';
const wechatTextLimit = 1800;

function same(left, right) {
  const actual = Buffer.from(String(left || ''));
  const expected = Buffer.from(String(right || ''));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function signature(token, timestamp, nonce, encrypted = '') {
  return createHash('sha1').update([token, timestamp, nonce, encrypted].sort().join('')).digest('hex');
}

function xmlUnescape(value) {
  return value
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'").replaceAll('&amp;', '&');
}

export function parseWechatXml(xml) {
  const result = {};
  const pattern = /<([A-Za-z0-9_]+)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/\1>/g;
  for (const match of String(xml || '').matchAll(pattern)) {
    if (/^[A-Za-z0-9_]+$/.test(match[1])) result[match[1]] = xmlUnescape(match[2] ?? match[3] ?? '').trim();
  }
  return result;
}

export function decryptWechatPayload(encrypted, encodingAESKey, appId) {
  if (typeof encodingAESKey !== 'string' || encodingAESKey.length !== 43) throw new HttpError(500, '公众号 EncodingAESKey 无效。');
  const key = Buffer.from(`${encodingAESKey}=`, 'base64');
  if (key.length !== 32) throw new HttpError(500, '公众号 EncodingAESKey 无效。');
  let data;
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    decipher.setAutoPadding(false);
    data = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]);
  } catch { throw new HttpError(400, '公众号加密消息无法解密。'); }
  const padding = data.at(-1);
  if (!padding || padding > 32 || padding > data.length) throw new HttpError(400, '公众号加密消息填充无效。');
  for (let index = data.length - padding; index < data.length; index += 1) {
    if (data[index] !== padding) throw new HttpError(400, '公众号加密消息填充无效。');
  }
  data = data.subarray(0, data.length - padding);
  if (data.length < 20) throw new HttpError(400, '公众号加密消息长度无效。');
  const messageLength = data.readUInt32BE(16);
  if (messageLength < 1 || messageLength > data.length - 20) throw new HttpError(400, '公众号加密消息长度无效。');
  const payload = data.subarray(20, 20 + messageLength).toString('utf8');
  const actualAppId = data.subarray(20 + messageLength).toString('utf8');
  if (appId && actualAppId !== appId) throw new HttpError(403, '公众号 AppID 不匹配。');
  return payload;
}

export function verifyWechatUrl({ token, timestamp, nonce, signature: supplied }) {
  if (![token, timestamp, nonce, supplied].every(value => typeof value === 'string' && value)) return false;
  return same(signature(token, timestamp, nonce), supplied);
}

export function openWechatEcho(record, query = {}, echo = '') {
  if (!verifyWechatUrl({ token: record.token, timestamp: query.timestamp, nonce: query.nonce, signature: query.signature })) throw new HttpError(403, '公众号签名无效。');
  const encrypted = query.encrypt_type === 'aes' || query.msg_signature !== undefined;
  if (!encrypted || !echo) return echo;
  if (!record.encodingAESKey) throw new HttpError(403, '公众号已加密，但项目未配置 EncodingAESKey。');
  if (typeof query.msg_signature !== 'string' || !query.msg_signature) throw new HttpError(403, '公众号消息签名缺失。');
  const expected = signature(record.token, query.timestamp, query.nonce, echo);
  if (!same(expected, query.msg_signature)) throw new HttpError(403, '公众号消息签名无效。');
  return decryptWechatPayload(echo, record.encodingAESKey, record.appId);
}

export function openWechatMessage(record, query, xml) {
  if (!verifyWechatUrl({ token: record.token, timestamp: query.timestamp, nonce: query.nonce, signature: query.signature })) throw new HttpError(403, '公众号签名无效。');
  const fields = parseWechatXml(xml);
  if (!fields.Encrypt) return fields;
  if (!record.encodingAESKey) throw new HttpError(403, '公众号已加密，但项目未配置 EncodingAESKey。');
  const expected = signature(record.token, query.timestamp, query.nonce, fields.Encrypt);
  if (!same(expected, query.msg_signature)) throw new HttpError(403, '公众号消息签名无效。');
  return parseWechatXml(decryptWechatPayload(fields.Encrypt, record.encodingAESKey, record.appId));
}

function imageType(data) {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return ['image', 'image/png', 'png'];
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return ['image', 'image/jpeg', 'jpg'];
  if (data.subarray(0, 4).toString('ascii') === 'GIF8') return ['image', 'image/gif', 'gif'];
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return ['image', 'image/webp', 'webp'];
  return null;
}

function safeFilename(value, fallback) {
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f/\\]/g, '-').trim().slice(0, 180) : '';
  return name || fallback;
}

function responseFilename(response) {
  const value = response.headers.get('content-disposition') || '';
  const encoded = value.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  if (encoded) try { return decodeURIComponent(encoded.trim().replace(/^"|"$/g, '')); } catch { /* fall through */ }
  return value.match(/filename\s*=\s*"([^"]+)"/i)?.[1] || value.match(/filename\s*=\s*([^;]+)/i)?.[1]?.trim() || '';
}

function wechatMessageId(message) {
  const value = message.MsgId || `${message.FromUserName || 'unknown'}-${message.CreateTime || Date.now()}-${message.MsgType || 'message'}-${message.Event || ''}`;
  return String(value).slice(0, 200);
}

export class WechatApi {
  constructor(record, platform, options = {}) {
    this.record = record;
    this.platform = platform;
    this.fetch = options.fetch || globalThis.fetch;
    this.token = '';
    this.tokenExpiresAt = 0;
  }

  async accessToken(force = false) {
    if (force) this.token = '';
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    const url = new URL('/cgi-bin/token', apiBase);
    url.search = new URLSearchParams({ grant_type: 'client_credential', appid: this.record.appId, secret: this.record.appSecret }).toString();
    const response = await this.fetch(url, { signal: AbortSignal.timeout(15000) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.access_token) throw new Error(this.platform.clean(result.errmsg || '公众号 access_token 获取失败。'));
    this.token = result.access_token;
    this.tokenExpiresAt = Date.now() + Math.max(60, (Number(result.expires_in) || 7200) - 120) * 1000;
    return this.token;
  }

  async sendText(openId, content) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.accessToken(attempt > 0);
      const url = new URL('/cgi-bin/message/custom/send', apiBase);
      url.search = new URLSearchParams({ access_token: token }).toString();
      const response = await this.fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ touser: openId, msgtype: 'text', text: { content } }),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && (result.errcode === undefined || result.errcode === 0)) return result;
      if (attempt === 0 && [40001, 40014, 42001].includes(result.errcode)) continue;
      const error = new Error(this.platform.clean(result.errmsg || '公众号消息发送失败。'));
      error.errcode = result.errcode;
      throw error;
    }
  }

  async downloadMedia(mediaId) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.accessToken(attempt > 0);
      const url = new URL('/cgi-bin/media/get', apiBase);
      url.search = new URLSearchParams({ access_token: token, media_id: mediaId }).toString();
      const response = await this.fetch(url, { signal: AbortSignal.timeout(30000) });
      const type = response.headers.get('content-type') || '';
      const buffer = Buffer.from(await response.arrayBuffer());
      const prefix = buffer.subarray(0, 256).toString('utf8').trimStart();
      let result = {};
      if (type.includes('application/json') || prefix.startsWith('{')) {
        try { result = JSON.parse(buffer.toString('utf8')); } catch { result = {}; }
      }
      if (response.ok && (result.errcode === undefined || result.errcode === 0)) {
        return { buffer, mediaType: type.split(';')[0], filename: responseFilename(response) };
      }
      if (attempt === 0 && [40001, 40014, 42001].includes(result.errcode)) continue;
      const error = new Error(this.platform.clean(result.errmsg || '公众号媒体下载失败。'));
      error.errcode = result.errcode;
      throw error;
    }
  }
}

export class WechatGateway extends WecomGateway {
  constructor(platform, scope, options = {}) {
    const inert = { reply: async () => ({}), sendMessage: async () => ({ errcode: 0 }), disconnect() {}, downloadFile: async () => ({}) };
    super(inert, platform, '', scope);
    this.api = new WechatApi(platform.settings.value.projectWechat[scope.projectId], platform, options);
  }

  record() { return this.platform.settings.value.projectWechat?.[this.scope.projectId]; }

  available() {
    const record = this.record();
    const project = this.platform.state.projects.find(item => item.id === this.scope.projectId);
    return Boolean(!this.closed && !this.platform.maintenance && project && !project.archived && record?.enabled && record.channelId === this.scope.channelId);
  }

  owns(task) {
    if (task?.source !== 'wechat' || !this.scope) return false;
    const record = this.record();
    const senderId = task.channel?.senderId || task.channel?.recipient || task.deliveryRecipient;
    return Boolean(record?.enabled && task.channel?.id === this.scope.channelId && senderId === record.ownerOpenId && this.controller.owns(this.accessFor(task), task));
  }

  accessFor(task) {
    const openId = task.channel?.senderId || task.channel?.recipient || task.deliveryRecipient || recordOwner(this.record());
    return wechatAccess(openId, this.scope);
  }

  target(frame) { return frame?.body?.FromUserName || frame?.replyTo; }

  async sendActive(recipient, content) {
    let receipt = null;
    for (const chunk of splitByBytes(this.platform.clean(content), wechatTextLimit)) receipt = await this.api.sendText(recipient, chunk);
    this.updateStatus({ lastReplyAt: new Date().toISOString() });
    return receipt;
  }

  async replyStream(frame, _streamId, content) { return content ? this.sendActive(this.target(frame), content) : null; }

  async reply(frame, content) {
    if (!content) return null;
    return this.sendActive(this.target(frame), content);
  }

  async attachTask(_frame, task) { await this.notify(task); }
  async finishTaskStream() { return null; }

  async partsForWechat(message) {
    const parts = [];
    const pushText = value => { if (typeof value === 'string' && value.trim()) parts.push({ type: 'text', text: value }); };
    if (message.MsgType === 'text') pushText(message.Content);
    else if (message.MsgType === 'voice') pushText(message.Recognition);
    else if (['image', 'video', 'shortvideo', 'file'].includes(message.MsgType)) {
      if (!message.MediaId) throw new HttpError(400, '公众号附件缺少 MediaId。');
      const result = await this.api.downloadMedia(message.MediaId);
      if (result.buffer.length > 25 * 1024 * 1024) throw new HttpError(413, '公众号附件不能超过 25 MiB。');
      if (message.MsgType === 'image') {
        if (result.buffer.length > 8 * 1024 * 1024) throw new HttpError(413, '公众号图片不能超过 8 MiB。');
        const kind = imageType(result.buffer);
        if (kind) parts.push({ type: 'image', data: result.buffer, mediaType: kind[1], name: safeFilename(message.FileName || result.filename, `图片-${wechatMessageId(message)}.${kind[2]}`) });
        else parts.push({ type: 'file', data: result.buffer, mediaType: 'application/octet-stream', name: safeFilename(message.FileName || result.filename, `附件-${wechatMessageId(message)}.bin`) });
      } else parts.push({ type: 'file', data: result.buffer, mediaType: result.mediaType || 'application/octet-stream', name: safeFilename(message.FileName || result.filename, `附件-${wechatMessageId(message)}.bin`) });
    }
    if (!parts.length) throw new HttpError(400, '此公众号消息类型暂不支持。');
    return parts;
  }

  async handle(frame) {
    const message = frame?.body;
    if (!message?.FromUserName || !['text', 'image', 'voice', 'video', 'shortvideo', 'file'].includes(message.MsgType)) return;
    if (!this.available() || this.closed) return;
    this.updateStatus({ lastMessageAt: new Date().toISOString() });
    const openId = message.FromUserName;
    const { projectId, channelId } = this.scope;
    try {
      const directText = message.MsgType === 'text' ? message.Content : message.MsgType === 'voice' ? message.Recognition : '';
      const parsed = splitCommand(directText);
      const { command, argument, text } = parsed;
      if (command === '/whoami') {
        await this.reply(frame, `你的微信 OpenID：${openId}\n请在项目电脑 → 项目设置 → 微信生成本人绑定码；此命令不授予权限。`);
        return;
      }
      if (command === '/bind') {
        await this.platform.settings.bindWechat(projectId, channelId, argument, openId, () => {
          if (this.platform.personal.changing.has(projectId) || !this.available()) throw new HttpError(409, '公众号配置正在更新，请稍后重试。');
          this.platform.personal.assertRobotIdle(projectId);
        });
        await this.reply(frame, '已绑定此项目。直接发送开发任务。');
        return;
      }
      if (openId !== this.record()?.ownerOpenId) throw new HttpError(403, '请在本机“项目设置 → 微信”生成本人绑定码，再向此公众号发送 /bind 绑定码。');
      const access = wechatAccess(openId, this.scope);
      const project = this.controller.project(access, projectId);
      if (command === '/help') { await this.reply(frame, `此公众号只服务 ${project.name}。\n\n${helpText}`); return; }
      if (command === '/projects') { await this.reply(frame, `当前项目：${project.name}\n${project.id}\n此公众号仅连接此项目。`); return; }
      if (command === '/use') throw new HttpError(403, '此公众号不能切换到其他项目。');
      const parts = await this.partsForWechat(message);
      const binding = await this.controller.bindingFor(access, true);
      await this.dispatch({ frame, message: { ...message, msgid: wechatMessageId(message), msgtype: message.MsgType }, access, binding, project, externalUserId: openId, command, argument, text, parts, route: { group: false } });
    } catch (error) {
      await this.reply(frame, `处理失败：${error.message}`).catch(() => {});
    }
  }
}

function splitCommand(value) {
  const original = String(value || '').trim();
  if (!original.startsWith('/')) return { command: '', argument: '', text: original };
  const match = original.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  return { command: (match?.[1] || '').toLowerCase(), argument: (match?.[2] || '').trim(), text: original };
}

function recordOwner(record) { return record?.ownerOpenId || ''; }

export function startWechat(platform, scope, options = {}) {
  const gateway = new WechatGateway(platform, scope, options);
  gateway.updateStatus({ status: 'authenticated', webhook: true });
  return gateway;
}
