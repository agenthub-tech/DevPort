import { createDecipheriv, randomInt, randomUUID } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { HttpError } from './platform.mjs';
import { WecomGateway, helpText, imageType, safeFilename, splitCommand } from './wecom.mjs';
import { splitByBytes } from './wecom-format.mjs';
import { clawbotAccess } from './channels/clawbot.mjs';

const defaultBaseUrl = 'https://ilinkai.weixin.qq.com';
const cdnBaseUrl = 'https://novac2c.cdn.weixin.qq.com/c2c';
const qrTimeout = 5 * 60 * 1000;
const longPollTimeout = 35000;
const textByteLimit = 1800;
const progressInterval = 5000;
const terminalStatuses = new Set(['completed', 'tests_failed', 'failed', 'cancelled', 'timed_out', 'interrupted']);

export class ClawbotApiError extends Error {
  constructor(message, { code, status } = {}) {
    super(message);
    this.name = 'ClawbotApiError';
    this.code = code;
    this.status = status;
  }
}

export function isClawbotAuthError(error) {
  return error instanceof ClawbotApiError && (error.code === -14 || error.status === 401 || error.status === 403);
}

function timeoutError() {
  const error = new Error('ClawBot 请求超时。');
  error.code = 'CLAWBOT_TIMEOUT';
  return error;
}

function abortError() {
  const error = new Error('ClawBot 请求已取消。');
  error.name = 'AbortError';
  error.code = 'CLAWBOT_ABORTED';
  return error;
}

function safeBaseUrl(value) {
  let parsed;
  try { parsed = new URL(value || defaultBaseUrl); }
  catch { throw new HttpError(500, 'ClawBot 服务地址无效。'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new HttpError(500, 'ClawBot 服务地址必须是 HTTPS。');
  return `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`;
}

function safeRedirectHost(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9.-]{1,253}$/.test(value) || !value.includes('.')) return '';
  return `https://${value}`;
}

function randomWechatUin() {
  return Buffer.from(String(randomInt(0, 0x100000000)), 'utf8').toString('base64');
}

function headers(token) {
  const value = {
    'Content-Type': 'application/json',
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': '132106',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
  };
  if (token) value.Authorization = `Bearer ${token.trim()}`;
  return value;
}

const losslessIdFields = new Set(['message_id', 'msg_id', 'svr_id']);

export function parseClawbotJson(rawText) {
  let output = '';
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') { output += rawText[index++]; continue; }
    const start = index++;
    let escaped = false;
    while (index < rawText.length) {
      const character = rawText[index++];
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') break;
    }
    const token = rawText.slice(start, index);
    output += token;
    let cursor = index;
    while (/\s/.test(rawText[cursor] || '')) cursor += 1;
    if (rawText[cursor] !== ':') continue;
    let key;
    try { key = JSON.parse(token); } catch { continue; }
    if (!losslessIdFields.has(key)) continue;
    output += rawText.slice(index, cursor + 1);
    cursor += 1;
    while (/\s/.test(rawText[cursor] || '')) output += rawText[cursor++];
    const numberStart = cursor;
    if (rawText[cursor] === '-') cursor += 1;
    while (/\d/.test(rawText[cursor] || '')) cursor += 1;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === '-')) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else index = numberStart;
  }
  return JSON.parse(output);
}

function responseError(response) {
  const code = Number(response?.errcode ?? response?.ret ?? 0);
  if (!Number.isInteger(code) || code === 0) return null;
  if (code === -14) return new ClawbotApiError('微信 ClawBot 登录已失效，请在项目设置中重新扫码。', { code });
  return new ClawbotApiError(`微信 ClawBot 服务返回错误（${code}）。`, { code });
}

export class ClawbotApi {
  constructor(record = {}, options = {}) {
    this.record = record;
    this.fetch = options.fetch || globalThis.fetch;
    this.baseUrl = safeBaseUrl(record.baseUrl);
  }

  async request(endpoint, { method = 'POST', token, body, timeoutMs = 15000, signal } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const url = new URL(endpoint, `${this.baseUrl.replace(/\/$/, '')}/`);
    try {
      const response = await this.fetch(url, {
        method,
        headers: headers(token),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      const raw = await response.text();
      if (!response.ok) throw new ClawbotApiError(`微信 ClawBot 服务暂时不可用（HTTP ${response.status}）。`, { status: response.status });
      let parsed;
      try { parsed = parseClawbotJson(raw); }
      catch { throw new ClawbotApiError('微信 ClawBot 返回了无法解析的数据。'); }
      const error = responseError(parsed);
      if (error) throw error;
      return parsed;
    } catch (error) {
      if (error?.name === 'AbortError') throw signal?.aborted ? abortError() : timeoutError();
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async newLoginQr() {
    return this.request('ilink/bot/get_bot_qrcode?bot_type=3', {
      body: { local_token_list: [] }, timeoutMs: 15000,
    });
  }

  async loginStatus(qrcodeValue, verifyCode, baseUrl = this.baseUrl) {
    const endpoint = new URL('ilink/bot/get_qrcode_status', `${baseUrl.replace(/\/$/, '')}/`);
    endpoint.searchParams.set('qrcode', qrcodeValue);
    if (verifyCode) endpoint.searchParams.set('verify_code', verifyCode);
    return this.request(endpoint.toString(), { method: 'GET', timeoutMs: 8000 });
  }

  async getUpdates(cursor, signal) {
    try {
      return await this.request('ilink/bot/getupdates', {
        token: this.record.botToken,
        body: { get_updates_buf: cursor || '', base_info: { channel_version: '1.0.0', bot_agent: 'DevPort/0.1.0' } },
        timeoutMs: longPollTimeout,
        signal,
      });
    } catch (error) {
      if (error?.code === 'CLAWBOT_TIMEOUT') return { ret: 0, msgs: [], get_updates_buf: cursor || '' };
      throw error;
    }
  }

  async sendText(toUserId, text, contextToken) {
    if (!contextToken) throw new ClawbotApiError('缺少微信消息上下文，等待用户再次发送消息后再试。', { code: 'CONTEXT_MISSING' });
    return this.request('ilink/bot/sendmessage', {
      token: this.record.botToken,
      body: {
        msg: {
          from_user_id: '', to_user_id: toUserId, client_id: `devport-${randomUUID()}`,
          message_type: 2, message_state: 2,
          item_list: [{ type: 1, text_item: { text } }],
          context_token: contextToken,
        },
        base_info: { channel_version: '1.0.0', bot_agent: 'DevPort/0.1.0' },
      },
    });
  }

  async getConfig(userId, contextToken) {
    return this.request('ilink/bot/getconfig', {
      token: this.record.botToken,
      body: { ilink_user_id: userId, context_token: contextToken, base_info: { channel_version: '1.0.0', bot_agent: 'DevPort/0.1.0' } },
      timeoutMs: 10000,
    });
  }

  async sendTyping(userId, typingTicket, status) {
    return this.request('ilink/bot/sendtyping', {
      token: this.record.botToken,
      body: { ilink_user_id: userId, typing_ticket: typingTicket, status, base_info: { channel_version: '1.0.0', bot_agent: 'DevPort/0.1.0' } },
      timeoutMs: 10000,
    });
  }

  async notifyStart() {
    return this.request('ilink/bot/msg/notifystart', {
      token: this.record.botToken,
      body: { base_info: { channel_version: '1.0.0', bot_agent: 'DevPort/0.1.0' } }, timeoutMs: 10000,
    });
  }

  async notifyStop() {
    return this.request('ilink/bot/msg/notifystop', {
      token: this.record.botToken,
      body: { base_info: { channel_version: '1.0.0', bot_agent: 'DevPort/0.1.0' } }, timeoutMs: 10000,
    });
  }

  async download(item, label) {
    const descriptor = item?.type === 2 ? item.image_item : item?.type === 3 ? item.voice_item : item?.type === 4 ? item.file_item : item?.type === 5 ? item.video_item : null;
    const media = descriptor?.media;
    if (!media?.full_url && !media?.encrypt_query_param) throw new HttpError(400, 'ClawBot 附件缺少下载地址。');
    const url = media.full_url || `${cdnBaseUrl}/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`;
    let parsed;
    try { parsed = new URL(url); } catch { throw new HttpError(400, 'ClawBot 附件地址无效。'); }
    if (parsed.protocol !== 'https:') throw new HttpError(400, 'ClawBot 附件必须通过 HTTPS 下载。');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await this.fetch(parsed, { signal: controller.signal });
      if (!response.ok) throw new HttpError(502, `ClawBot 附件下载失败（HTTP ${response.status}）。`);
      const length = Number(response.headers?.get?.('content-length') || 0);
      if (length > 101 * 1024 * 1024) throw new HttpError(413, 'ClawBot 附件超过 100 MiB。');
      const encrypted = Buffer.from(await response.arrayBuffer());
      if (encrypted.length > 101 * 1024 * 1024) throw new HttpError(413, 'ClawBot 附件超过 100 MiB。');
      const aesKey = item.type === 2 && item.image_item?.aeskey
        ? Buffer.from(item.image_item.aeskey, 'hex').toString('base64')
        : media.aes_key;
      if (!aesKey) return encrypted;
      const key = parseAesKey(aesKey, label);
      try {
        const decipher = createDecipheriv('aes-128-ecb', key, null);
        return Buffer.concat([decipher.update(encrypted), decipher.final()]);
      } catch { throw new HttpError(502, 'ClawBot 附件无法解密。'); }
    } catch (error) {
      if (error?.name === 'AbortError') throw new HttpError(504, 'ClawBot 附件下载超时。');
      throw error;
    } finally { clearTimeout(timer); }
  }
}

function parseAesKey(value, label) {
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString('ascii'))) return Buffer.from(decoded.toString('ascii'), 'hex');
  throw new HttpError(502, `${label}加密参数无效。`);
}

export function qrSvgDataUrl(value) {
  const code = qrcode(0, 'M');
  code.addData(String(value));
  code.make();
  const count = code.getModuleCount();
  const quiet = 4;
  let path = '';
  for (let row = 0; row < count; row += 1) {
    let column = 0;
    while (column < count) {
      if (!code.isDark(row, column)) { column += 1; continue; }
      const start = column;
      while (column < count && code.isDark(row, column)) column += 1;
      path += `M${start + quiet} ${row + quiet}h${column - start}v1H${start + quiet}z`;
    }
  }
  const size = count + quiet * 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="360" height="360" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#111827"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

export class ClawbotLoginManager {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.logins = new Map();
  }

  purge() {
    for (const [id, login] of this.logins) if (login.expiresAt < Date.now()) this.logins.delete(id);
  }

  async begin(projectId) {
    this.purge();
    for (const [id, login] of this.logins) if (login.projectId === projectId) this.logins.delete(id);
    const api = new ClawbotApi({ baseUrl: defaultBaseUrl }, { fetch: this.fetch });
    let response;
    try { response = await api.newLoginQr(); }
    catch (error) { throw new HttpError(502, `无法生成微信 ClawBot 二维码：${error.message}`); }
    if (typeof response?.qrcode !== 'string' || !response.qrcode || typeof response?.qrcode_img_content !== 'string' || !response.qrcode_img_content) throw new HttpError(502, '微信 ClawBot 没有返回有效二维码。');
    const id = randomUUID();
    const login = {
      projectId, qrcode: response.qrcode, pollBaseUrl: defaultBaseUrl,
      verifyCode: '', expiresAt: Date.now() + qrTimeout, api,
    };
    this.logins.set(id, login);
    return { loginId: id, qrDataUrl: qrSvgDataUrl(response.qrcode_img_content), expiresAt: new Date(login.expiresAt).toISOString() };
  }

  async poll(projectId, loginId, verifyCode = '') {
    this.purge();
    const login = this.logins.get(loginId);
    if (!login || login.projectId !== projectId) throw new HttpError(404, '扫码会话不存在，请重新生成二维码。');
    if (verifyCode) {
      if (!/^\d{1,20}$/.test(verifyCode)) throw new HttpError(400, '请输入微信显示的数字验证码。');
      login.verifyCode = verifyCode;
    }
    let response;
    try { response = await login.api.loginStatus(login.qrcode, login.verifyCode, login.pollBaseUrl); }
    catch (error) {
      if (error?.code === 'CLAWBOT_TIMEOUT') return { status: 'waiting', expiresAt: new Date(login.expiresAt).toISOString() };
      throw error;
    }
    const status = response?.status;
    if (status === 'wait' || status === 'scaned_but_redirect') {
      if (status === 'scaned_but_redirect') {
        const redirected = safeRedirectHost(response.redirect_host);
        if (redirected) login.pollBaseUrl = redirected;
      }
      return { status: status === 'scaned_but_redirect' ? 'scanned' : 'waiting', expiresAt: new Date(login.expiresAt).toISOString() };
    }
    if (status === 'scaned') return { status: 'scanned', expiresAt: new Date(login.expiresAt).toISOString() };
    if (status === 'need_verifycode') return { status: 'need_verifycode', expiresAt: new Date(login.expiresAt).toISOString() };
    if (status === 'expired') {
      this.logins.delete(loginId);
      return { status: 'expired', message: '二维码已过期，请重新生成。' };
    }
    if (status === 'verify_code_blocked') {
      this.logins.delete(loginId);
      return { status: 'blocked', message: '验证码多次错误，请稍后重新扫码。' };
    }
    if (status === 'binded_redirect') {
      this.logins.delete(loginId);
      return { status: 'already_bound', message: '此微信已绑定到其他 ClawBot 实例，请先在原实例退出登录。' };
    }
    if (status === 'confirmed') {
      if (!response.ilink_bot_id || !response.ilink_user_id || !response.bot_token) throw new HttpError(502, '微信 ClawBot 登录确认缺少必要凭证，请重新扫码。');
      this.logins.delete(loginId);
      return {
        status: 'confirmed',
        credentials: {
          botToken: response.bot_token, ilinkBotId: response.ilink_bot_id,
          ilinkUserId: response.ilink_user_id, baseUrl: response.baseurl || defaultBaseUrl,
        },
      };
    }
    return { status: 'waiting', expiresAt: new Date(login.expiresAt).toISOString() };
  }
}

function messageText(message) {
  const values = [];
  for (const item of Array.isArray(message?.item_list) ? message.item_list : []) {
    if (item?.type === 1 && typeof item.text_item?.text === 'string') values.push(item.text_item.text);
    else if (item?.type === 3 && typeof item.voice_item?.text === 'string') values.push(item.voice_item.text);
  }
  return values.join('\n').trim();
}

function messageId(message) {
  if (typeof message?.message_id === 'string' && message.message_id.trim()) return message.message_id.trim();
  for (const item of Array.isArray(message?.item_list) ? message.item_list : []) {
    if (typeof item?.msg_id === 'string' && item.msg_id.trim()) return item.msg_id.trim();
  }
  return '';
}

export class ClawbotGateway extends WecomGateway {
  constructor(platform, scope, options = {}) {
    const inert = { disconnect() {} };
    super(inert, platform, '', scope);
    this.api = new ClawbotApi(this.record(), { fetch: options.fetch });
    this.abort = new AbortController();
    this.typingWanted = false;
    this.typingApplied = false;
    this.typingTail = Promise.resolve();
    this.typingTickets = new Map();
    const inheritedTaskListener = this.taskListener;
    this.taskListener = task => {
      inheritedTaskListener(task);
      if (this.owns(task)) {
        if (task.status === 'running') this.setTyping(true).catch(() => {});
        else if (task.status === 'waiting_approval' || terminalStatuses.has(task.status)) this.setTyping(false).catch(() => {});
      }
    };
    this.loop = this.runLoop();
  }

  record() { return this.platform.settings.value.projectClawbot?.[this.scope.projectId]; }

  available() {
    const record = this.record();
    const project = this.platform.state.projects.find(item => item.id === this.scope.projectId);
    return Boolean(!this.closed && !this.paused && !this.platform.maintenance && project && !project.archived
      && record?.enabled && record.channelId === this.scope.channelId && record.ilinkUserId);
  }

  owns(task) {
    if (task?.source !== 'clawbot' || !this.scope) return false;
    const record = this.record();
    const senderId = task.channel?.senderId || task.channel?.recipient || task.deliveryRecipient;
    return Boolean(record?.enabled && task.channel?.id === this.scope.channelId && senderId === record.ilinkUserId && this.controller.owns(this.accessFor(task), task));
  }

  accessFor(task) {
    const userId = task.channel?.senderId || task.channel?.recipient || task.deliveryRecipient || this.record()?.ilinkUserId;
    return clawbotAccess(userId, this.scope);
  }

  target(frame) { return frame?.body?.from_user_id || frame?.replyTo; }

  async sendActive(recipient, content) {
    const record = this.record();
    if (!record || recipient !== record.ilinkUserId) throw new HttpError(403, 'ClawBot 只能回复扫码登录的微信账号。');
    const contextToken = record.contexts?.[recipient];
    let receipt = null;
    for (const chunk of splitByBytes(this.platform.clean(content), textByteLimit)) {
      receipt = await this.api.sendText(recipient, chunk, contextToken);
    }
    this.updateStatus({ lastReplyAt: new Date().toISOString() });
    return receipt;
  }

  async reply(frame, content) {
    if (!content) return null;
    return this.sendActive(this.target(frame), content);
  }

  async replyStream(frame, _streamId, content) { return content ? this.sendActive(this.target(frame), content) : null; }

  scheduleStream(taskId, wait = progressInterval) {
    return super.scheduleStream(taskId, wait);
  }

  async attachTask(frame, task) {
    await this.setTyping(true).catch(() => {});
    return super.attachTask(frame, task);
  }

  async finishTaskStream(task) {
    const state = this.streams.get(task?.id);
    if (state?.timer) clearTimeout(state.timer);
    this.streams.delete(task?.id);
    await this.setTyping(false).catch(() => {});
    return null;
  }

  async notify(task) {
    if (task.status === 'waiting_approval' || terminalStatuses.has(task.status)) await this.setTyping(false).catch(() => {});
    return super.notify(task);
  }

  async partsForMessage(message) {
    const parts = [];
    const id = messageId(message) || 'clawbot';
    let attachmentCount = 0;
    let attachmentBytes = 0;
    const reserve = size => {
      attachmentCount += 1;
      attachmentBytes += size;
      if (attachmentCount > 20) throw new HttpError(400, '单条消息最多接收 20 个附件。');
      if (attachmentBytes > 100 * 1024 * 1024) throw new HttpError(413, '单条消息的附件总大小不能超过 100 MiB。');
    };
    const items = Array.isArray(message?.item_list) ? message.item_list : [];
    for (const [index, item] of items.entries()) {
      if (item?.type === 1) {
        if (typeof item.text_item?.text === 'string' && item.text_item.text.trim()) parts.push({ type: 'text', text: item.text_item.text });
        continue;
      }
      if (item?.type === 3) {
        if (typeof item.voice_item?.text === 'string' && item.voice_item.text.trim()) parts.push({ type: 'text', text: item.voice_item.text });
        continue;
      }
      if (![2, 4, 5].includes(item?.type)) continue;
      const buffer = await this.api.download(item, item.type === 2 ? '图片' : item.type === 5 ? '视频' : '附件');
      reserve(buffer.length);
      if (item.type === 2) {
        if (buffer.length > 8 * 1024 * 1024) throw new HttpError(413, 'ClawBot 图片不能超过 8 MiB。');
        const kind = imageType(buffer);
        if (kind) {
          parts.push({ type: 'image', data: buffer, mediaType: kind[1], name: safeFilename(undefined, `图片-${id}-${index}.${kind[2]}`) });
        } else {
          parts.push({ type: 'file', data: buffer, mediaType: 'application/octet-stream', name: safeFilename(undefined, `图片-${id}-${index}.bin`) });
        }
      } else if (buffer.length > 25 * 1024 * 1024) {
        throw new HttpError(413, item.type === 5 ? 'ClawBot 视频不能超过 25 MiB。' : 'ClawBot 附件不能超过 25 MiB。');
      } else if (item.type === 5) {
        parts.push({ type: 'file', data: buffer, mediaType: 'video/mp4', name: safeFilename(undefined, `视频-${id}.mp4`) });
      } else {
        const name = safeFilename(item.file_item?.file_name, `附件-${id}-${index}.bin`);
        parts.push({ type: 'file', data: buffer, mediaType: 'application/octet-stream', name });
      }
    }
    if (!parts.length) throw new HttpError(400, '此 ClawBot 消息类型暂不支持。');
    return parts;
  }

  async handle(frame) {
    const message = frame?.body;
    if (!message?.from_user_id || message.group_id || message.message_type === 2) return;
    if (!this.available() || this.closed) return;
    const record = this.record();
    if (message.from_user_id !== record.ilinkUserId) return;
    const externalUserId = message.from_user_id;
    this.updateStatus({ lastMessageAt: new Date().toISOString(), lastError: '' });
    if (typeof message.context_token === 'string' && message.context_token) {
      try { await this.platform.settings.saveClawbotContext(this.scope.projectId, externalUserId, message.context_token); }
      catch (error) { console.error(this.platform.clean(`ClawBot 上下文保存失败：${error.message}`)); }
    }
    const { projectId } = this.scope;
    try {
      const direct = messageText(message);
      const parsed = splitCommand(direct);
      const { command, argument, text } = parsed;
      if (command === '/whoami') {
        await this.reply(frame, `当前微信账号：${externalUserId}\n此账号由扫码登录绑定到当前项目，不需要再发送绑定码。`);
        return;
      }
      if (command === '/bind') {
        await this.reply(frame, '微信 ClawBot 通过项目设置中的扫码登录绑定，不需要发送 /bind。');
        return;
      }
      const access = clawbotAccess(externalUserId, this.scope);
      const project = this.controller.project(access, projectId);
      if (command === '/help') { await this.reply(frame, `此微信 ClawBot 只服务 ${project.name}。\n\n${helpText}`); return; }
      if (command === '/projects') { await this.reply(frame, `当前项目：${project.name}\n${project.id}\n此 ClawBot 仅连接此项目，当前平台不支持群聊。`); return; }
      if (command === '/use') throw new HttpError(403, '此 ClawBot 不能切换到其他项目，请使用目标项目的通道。');
      const id = messageId(message);
      if (!command && (!id || id.length > 200)) throw new HttpError(400, '消息 ID 无效。');
      if (!command && this.platform.state.messages.some(item => item.source === access.source && item.userId === access.userId && item.messageId === this.messageKey(access, id))) return;
      const parts = command ? [{ type: 'text', text: direct }] : await this.partsForMessage(message);
      const binding = await this.controller.bindingFor(access, true);
      await this.dispatch({ frame, message: { ...message, msgid: id }, access, binding, project, externalUserId, command, argument, text, parts, route: { group: false } });
    } catch (error) {
      await this.reply(frame, `处理失败：${error.message}`).catch(() => {});
      await this.setTyping(false).catch(() => {});
    }
  }

  async setTyping(active) {
    const wanted = active === true;
    if (wanted === this.typingWanted && this.typingApplied === wanted) return;
    this.typingWanted = wanted;
    const operation = this.typingTail.then(async () => {
      if (this.closed || this.typingApplied === this.typingWanted) return;
      const record = this.record();
      const userId = record?.ilinkUserId;
      const contextToken = record?.contexts?.[userId];
      if (!userId || !contextToken) return;
      let ticket = this.typingTickets.get(userId);
      if (!ticket || ticket.at < Date.now() - 5 * 60 * 1000) {
        const config = await this.api.getConfig(userId, contextToken);
        ticket = { value: config?.typing_ticket || '', at: Date.now() };
        this.typingTickets.set(userId, ticket);
      }
      if (!ticket.value) return;
      while (!this.closed && this.typingApplied !== this.typingWanted) {
        const next = this.typingWanted;
        await this.api.sendTyping(userId, ticket.value, next ? 1 : 2);
        this.typingApplied = next;
      }
    });
    this.typingTail = operation.catch(() => {});
    return operation;
  }

  async runLoop() {
    this.updateStatus({ status: 'connecting' });
    await this.api.notifyStart().catch(() => {});
    let attempt = 0;
    while (!this.closed && !this.abort.signal.aborted) {
      try {
        const record = this.record();
        if (!record) break;
        const response = await this.api.getUpdates(record.syncBuf || '', this.abort.signal);
        if (this.closed || this.abort.signal.aborted) break;
        const messages = Array.isArray(response?.msgs) ? response.msgs : [];
        for (const message of messages) await this.accept({ body: message, replyTo: message.from_user_id });
        if (typeof response?.get_updates_buf === 'string' && response.get_updates_buf && response.get_updates_buf !== record.syncBuf) {
          await this.platform.settings.saveClawbotCursor(this.scope.projectId, response.get_updates_buf);
        }
        attempt = 0;
        this.updateStatus({ status: 'connected', lastConnectedAt: new Date().toISOString(), reconnectAttempt: 0, reconnectAt: null, lastError: '' });
      } catch (error) {
        if (this.closed || this.abort.signal.aborted || error?.code === 'CLAWBOT_ABORTED') break;
        if (isClawbotAuthError(error)) {
          this.updateStatus({ status: 'reauth_required', lastError: '微信 ClawBot 登录已失效，请重新扫码。' });
          break;
        }
        attempt += 1;
        const wait = Math.min(30000, 1000 * 2 ** Math.min(attempt - 1, 5));
        this.updateStatus({
          status: 'reconnecting', reconnectAttempt: attempt,
          reconnectAt: new Date(Date.now() + wait).toISOString(),
          lastDisconnectedAt: new Date().toISOString(),
          lastError: this.platform.clean(error?.message || 'ClawBot 网络连接中断。'),
        });
        await new Promise(resolve => {
          if (this.abort.signal.aborted) { resolve(); return; }
          const done = () => {
            clearTimeout(timer);
            this.abort.signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, wait);
          this.abort.signal.addEventListener('abort', done, { once: true });
        });
      }
    }
  }

  async close() {
    this.abort.abort();
    await this.setTyping(false).catch(() => {});
    await this.api.notifyStop().catch(() => {});
    await super.close();
  }
}

export function startClawbot(platform, scope, options = {}) {
  return new ClawbotGateway(platform, scope, options);
}
