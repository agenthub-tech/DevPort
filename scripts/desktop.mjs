import { createInterface } from 'node:readline';
import { launchPersonal } from '../src/personal-launcher.mjs';

const args = process.argv.slice(2);
const directory = args.find(argument => argument.startsWith('--data='))?.slice(7);
const port = args.find(argument => argument.startsWith('--port='))?.slice(7);
const emit = event => process.stdout.write(`DEVPORT_DESKTOP:${JSON.stringify(event)}\n`);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let stopping = false;
let closing;
const launched = launchPersonal({ directory, ...(port ? { port: Number(port) } : {}) });
const stop = () => {
  stopping = true;
  input.close();
  process.stdin.pause();
  closing ||= launched.then(launcher => launcher.close());
  closing.catch(() => { process.exitCode = 1; });
  return closing;
};
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
input.once('close', stop);
process.stdout.on('error', stop);
try {
  const launcher = await launched;
  if (!stopping) {
    emit({ event: 'ready', url: launcher.url, owned: launcher.owned });
    for await (const line of input) {
      if (stopping) break;
      let command;
      try { command = line.length <= 4096 ? JSON.parse(line).command : null; } catch {}
      if (command === 'stop') break;
      if (command === 'open' || command === 'recovery') {
        try { emit({ event: 'open', url: await launcher.open(command === 'recovery' ? 'recovery' : 'launch') }); }
        catch { emit({ event: 'error', message: '无法连接服务，请重启服务后再试。' }); }
      } else if (command === 'ping') {
        try {
          const response = await fetch(`${new URL(launcher.url).origin}/api/health`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
          emit({ event: 'health', ok: response.ok });
        } catch { emit({ event: 'health', ok: false }); }
      }
    }
  }
} catch (error) {
  emit({ event: 'error', message: error.code === 'EADDRINUSE' ? '端口已被占用，请先退出占用该端口的程序。' : '服务启动失败，请检查数据目录权限、安装包是否完整，以及是否已有其他实例运行。' });
  process.exitCode = 1;
} finally {
  await stop().catch(() => { process.exitCode = 1; });
}
