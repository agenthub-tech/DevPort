import { spawn } from 'node:child_process';
import { launchPersonal } from '../src/personal-launcher.mjs';

const args = process.argv.slice(2);
const directory = args.find(argument => argument.startsWith('--data='))?.slice(7);
const port = args.find(argument => argument.startsWith('--port='))?.slice(7);
const launcher = await launchPersonal({ directory, ...(port ? { port: Number(port) } : {}) });
const login = launcher.url;
console.log(`DevPort 个人工作室：${login.split('/#')[0]}`);
if (new URL(login).hash) console.log(`首次设置管理员密码（10 分钟有效，请勿转发）：${login}`);
else console.log('在浏览器使用管理员密码登录。');
console.log('SQLite 自动保存；关闭或休眠本机后，企微无法继续执行任务。');
if (!args.includes('--no-open')) {
  const command = process.platform === 'darwin' ? ['open', [login]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', login]] : ['xdg-open', [login]];
  const browser = spawn(command[0], command[1], { stdio: 'ignore', detached: true });
  browser.on('error', () => console.log('请在浏览器打开上面的工作室地址。'));
  browser.unref();
}
if (launcher.owned) for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { launcher.close().catch(error => { console.error(error.message); process.exitCode = 1; }); });
