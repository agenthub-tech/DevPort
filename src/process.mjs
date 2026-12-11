import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

export function execute(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...(options.env || process.env) };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(command, args, { cwd: options.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    const maxOutputLength = options.maxOutputLength || 200000;
    let stopped = false;
    const stop = () => {
      stopped = true;
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch {}
    };
    const timer = setTimeout(stop, options.timeout || 60000);
    options.signal?.addEventListener('abort', stop, { once: true });
    if (options.signal?.aborted) stop();
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    const observe = (callback, chunk) => { try { callback?.(chunk); } catch {} };
    child.stdout.on('data', chunk => { observe(options.onStdout, chunk); stdout += chunk; if (stdout.length > maxOutputLength) { stdoutTruncated = true; stdout = stdout.slice(-maxOutputLength); } });
    child.stderr.on('data', chunk => { observe(options.onStderr, chunk); stderr = (stderr + chunk).slice(-200000); });
    const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', stop); };
    child.on('error', error => { cleanup(); reject(error); });
    child.on('close', code => {
      cleanup();
      if (!stopped && (options.acceptCodes || [0]).includes(code)) resolve({ stdout, stderr, code, stdoutTruncated });
      else {
        const streams = [['stdout', stdout], ['stderr', stderr]]
          .map(([name, value]) => [name, stripVTControlCharacters(value.replace(/(?:\u001b\]|\u009d)[\s\S]*?(?:\u0007|\u001b\\|\u009c)/g, '')).trim()])
          .filter(([, value]) => value);
        const output = streams.map(([name, value]) => streams.length > 1 ? `${name}:\n${value.slice(-2000)}` : value.slice(-4000)).join('\n\n') || '命令没有输出可读的错误信息。';
        const message = stopped ? `命令已取消或超时：${output}` : `${command} 退出码 ${code}: ${output}`;
        reject(Object.assign(new Error(message), { timedOut: stopped && !options.signal?.aborted, aborted: options.signal?.aborted === true, exitCode: code }));
      }
    });
  });
}
