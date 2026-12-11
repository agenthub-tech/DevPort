import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export const defaultWorkspaceImage = 'devport-workspace:0.5.0';

export async function loadEnv(filename = '.env') {
  let contents;
  try { contents = await readFile(filename, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    const value = match[2].trim();
    process.env[match[1]] = /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
  }
}

export async function readConfig(overrides = {}) {
  const env = process.env;
  const config = {
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT || 4310),
    dataDir: resolve(env.DATA_DIR || '.data'),
    databaseUrl: env.DATABASE_URL || '',
    databaseSchema: 'app',
    storage: 'postgres',
    mode: env.EXECUTION_MODE || 'docker',
    token: env.PLATFORM_TOKEN || '',
    codexBinary: env.CODEX_BINARY || 'codex',
    model: env.CODEX_MODEL || '',
    baseUrl: env.CODEX_BASE_URL || '',
    apiKey: env.CODEX_API_KEY || '',
    secretsKeyFile: env.SECRETS_KEY_FILE || '',
    effort: env.CODEX_EFFORT || 'low',
    image: env.WORKSPACE_IMAGE || defaultWorkspaceImage,
    taskTimeout: Number(env.TASK_TIMEOUT_MS || 300000),
    approvalTimeout: Number(env.APPROVAL_TIMEOUT_MS || 120000),
    allowLocal: env.ALLOW_LOCAL_EXECUTION === '1',
    allowLocalRepos: env.ALLOW_LOCAL_REPOS === '1',
    wecomBotId: env.WECOM_BOT_ID || '',
    wecomBotSecret: env.WECOM_BOT_SECRET || '',
    ...overrides,
  };
  if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) throw new Error('PoC 仅允许监听本机地址；请通过 SSH 隧道访问。');
  if (!['fixture', 'local', 'docker'].includes(config.mode)) throw new Error('无效的 EXECUTION_MODE');
  if (config.mode !== 'docker' && !config.allowLocal) throw new Error('宿主机执行需要显式设置 ALLOW_LOCAL_EXECUTION=1');
  if (Boolean(config.wecomBotId) !== Boolean(config.wecomBotSecret)) throw new Error('企微 Bot ID 和 Secret 必须同时配置');
  if (config.mode === 'fixture' && config.wecomBotId) throw new Error('模拟执行模式不能连接真实企微机器人');
  if (![config.taskTimeout, config.approvalTimeout].every(value => Number.isFinite(value) && value > 0)) throw new Error('超时必须是正数');
  if (config.baseUrl) {
    const url = new URL(config.baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('模型地址必须是无内嵌凭证的 HTTP(S) URL');
    if (!config.apiKey || !config.model) throw new Error('自定义模型地址需要 CODEX_API_KEY 和 CODEX_MODEL');
  }
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  if (!config.token) {
    const tokenPath = resolve(config.dataDir, 'admin-token');
    try { config.token = (await readFile(tokenPath, 'utf8')).trim(); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      config.token = randomBytes(32).toString('hex');
      await writeFile(tokenPath, config.token, { mode: 0o600, flag: 'wx' });
    }
  }
  return config;
}

export function redact(config, value) {
  let text = String(value ?? '');
  for (const secret of [config.apiKey, config.wecomBotSecret, config.token, config.databaseUrl].filter(Boolean)) text = text.split(secret).join('[REDACTED]');
  return text.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]');
}
