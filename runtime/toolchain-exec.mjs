#!/usr/local/bin/node
import { readFileSync, existsSync } from 'node:fs';
import { posix } from 'node:path';
import { spawn } from 'node:child_process';

const { basename, join } = posix;
const delimiter = ':';

export function environmentFor(config, cwd, original) {
  const relative = cwd.startsWith('/workspace/repos/') ? cwd.slice('/workspace/repos/'.length).split('/')[0] : null;
  let selected = relative ? config[relative] || {} : {};
  if (!relative) for (const language of ['node', 'python', 'java']) {
    const entries = Object.values(config).map(tools => tools[language]).filter(Boolean);
    if (entries.length && entries.every(entry => entry.home === entries[0].home)) selected[language] = entries[0];
    else if (entries.length) selected[language] = { conflict: true };
  }
  const env = { ...original };
  const paths = Object.values(selected).filter(entry => entry.home).map(entry => join(entry.home, 'bin'));
  const inherited = (original.PATH || '/usr/local/bin:/usr/bin:/bin').split(delimiter).filter(path => path !== '/opt/devport/shims' && !path.startsWith('/workspace/.toolchains/installs/'));
  env.PATH = ['/opt/devport/shims', ...paths, ...inherited].join(delimiter);
  if (selected.java?.home) env.JAVA_HOME = selected.java.home;
  return { selected, env };
}

export function commandFor(command, selected) {
  const language = ({ node: 'node', npm: 'node', npx: 'node', python: 'python', python3: 'python', pip: 'python', pip3: 'python', java: 'java', javac: 'java', jar: 'java', mvn: 'java' })[command];
  const entry = selected[language];
  if (entry && !entry.home) throw new Error(entry.conflict ? `${language} 有多个仓库版本，请先 cd 到目标仓库。` : `${language} 尚未安装，请先确认并执行环境计划。`);
  if (entry?.home && command !== 'mvn') return join(entry.home, 'bin', command === 'python' ? 'python3' : command === 'pip' ? 'pip3' : command);
  return command === 'mvn' || ['java', 'javac', 'jar', 'python3', 'pip3'].includes(command) ? `/usr/bin/${command}` : `/usr/local/bin/${command}`;
}

if (['node', 'npm', 'npx', 'python', 'python3', 'pip', 'pip3', 'java', 'javac', 'jar', 'mvn'].includes(basename(process.argv[1] || ''))) {
  try {
    const config = existsSync('/opt/devport/runtime.json') ? JSON.parse(readFileSync('/opt/devport/runtime.json', 'utf8')) : {};
    const { selected, env } = environmentFor(config, process.cwd(), process.env);
    const command = basename(process.argv[1]);
    const child = spawn(commandFor(command, selected), process.argv.slice(2), { env, stdio: 'inherit' });
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
    child.on('error', error => { console.error(error.message); process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
