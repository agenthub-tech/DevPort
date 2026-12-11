import { defaultWorkspaceImage } from '../src/config.mjs';
import { codingAgent } from '../src/agents/catalog.mjs';
import { spawn } from 'node:child_process';

const codex = codingAgent('codex');
console.log(`构建开发镜像 ${defaultWorkspaceImage}，不更新已有容器。`);
const child = spawn('docker', ['build', '--progress=plain', '--tag', defaultWorkspaceImage, '--label', `devport.agent-version=${codex.version}`, '--build-arg', `CODEX_VERSION=${codex.version}`, '.'], { stdio: 'inherit', timeout: 1800000 });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
