import { readFile, realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const defaultCredentialsFile = '/workspace/.devport/git-credentials.json';

export function credentialFor(input, connections) {
  const fields = {};
  for (const line of input.split('\n')) {
    if (!line) break;
    const separator = line.indexOf('=');
    if (separator < 1 || Object.hasOwn(fields, line.slice(0, separator))) return null;
    fields[line.slice(0, separator)] = line.slice(separator + 1);
  }
  if (fields.protocol !== 'https' || !fields.host || /[\s/@\\?#]/.test(fields.host)) return null;
  let origin;
  try { origin = new URL(`https://${fields.host}`).origin; } catch { return null; }
  const matches = connections.filter(entry => entry.origin === origin && (!fields.username || fields.username === entry.username));
  if (matches.length !== 1) return null;
  const entry = matches[0];
  if (typeof entry.username !== 'string' || typeof entry.token !== 'string' || /[\r\n\0]/.test(entry.username + entry.token)) return null;
  return `username=${entry.username}\npassword=${entry.token}\n\n`;
}

async function loadCredentials(file) {
  if (process.env.DEVPORT_GIT_CREDENTIALS !== undefined) return JSON.parse(process.env.DEVPORT_GIT_CREDENTIALS || '[]');
  const metadata = await stat(file);
  if (!metadata.isFile() || (metadata.mode & 0o077) !== 0) throw new Error('Git 凭证文件权限无效');
  const contents = await readFile(file, 'utf8');
  if (contents.length > 131072) throw new Error('Git 凭证文件过大');
  return JSON.parse(contents);
}

function commandLine(args) {
  let file = process.env.DEVPORT_GIT_CREDENTIALS_FILE || defaultCredentialsFile;
  const index = args.indexOf('--file');
  if (index !== -1) {
    if (!args[index + 1]) throw new Error('Git 凭证文件参数缺失');
    file = args[index + 1];
    args.splice(index, 2);
  }
  return { file, action: args.at(-1) };
}

const invokedDirectly = process.argv[1] && await realpath(process.argv[1]).then(path => path === fileURLToPath(import.meta.url)).catch(() => false);

if (invokedDirectly) {
  try {
    const { file, action } = commandLine(process.argv.slice(2));
    if (action !== 'get') process.exit(0);
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 16384) throw new Error('Invalid credential request');
      if (input.includes('\n\n')) break;
    }
    const credentials = await loadCredentials(file);
    if (!Array.isArray(credentials)) throw new Error('Git 凭证格式无效');
    const result = credentialFor(input, credentials);
    if (result) process.stdout.write(result);
    else {
      const host = input.match(/^host=([^\s/@\\?#]+)$/m)?.[1];
      process.stderr.write(`Git 凭证不可用${host ? `：${host}` : ''}。请检查公共 Git 设置及当前项目选择。\n`);
    }
  } catch { process.exitCode = 1; }
}
