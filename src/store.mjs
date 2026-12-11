import { readFile, writeFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { settleTranscript } from './transcript.mjs';

export class Store {
  constructor(directory, database) {
    this.database = database;
    this.filename = join(directory, 'state.json');
    this.state = { projects: [], workspaces: [], conversations: [], tasks: [], approvals: [], messages: [], bindings: [] };
    this.pending = Promise.resolve();
  }

  async open() {
    if (this.database) {
      if (await this.database.empty()) {
        const legacy = await stat(this.filename).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (legacy) throw new Error('发现旧 JSON 数据，请停止旧服务并用 db:import 显式导入；不会自动迁移或显示空库。');
      }
      this.state = await this.database.loadState();
    } else {
      try { this.state = JSON.parse(await readFile(this.filename, 'utf8')); } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    for (const task of this.state.tasks) {
      if (['queued', 'running', 'waiting_approval', 'cancelling'].includes(task.status)) {
        task.status = 'interrupted';
        settleTranscript(task);
        task.phase = 'finished';
        task.error = '平台重启：任务未自动重跑，请检查工作区后重新发送请求。';
        task.finishedAt = new Date().toISOString();
      }
    }
    for (const approval of this.state.approvals) if (approval.status === 'pending') approval.status = 'expired';
    for (const workspace of this.state.workspaces) if (workspace.status === 'provisioning') workspace.status = 'failed';
    for (const workspace of this.state.workspaces) {
      if (workspace.setupStatus === 'running') { workspace.setupStatus = 'failed'; workspace.setupFailed = true; workspace.setupError = '准备过程已中断，未自动重试。'; workspace.step = ''; }
      if (workspace.status === 'initializing') { workspace.status = 'failed'; workspace.setupFailed = true; workspace.error = '环境安装被中断，可重试准备。'; }
      if (workspace.status === 'changing') { workspace.status = 'failed'; workspace.error = '环境操作被中断，请检查容器状态。'; }
    }
    await this.save();
    return this;
  }

  save() {
    const contents = JSON.stringify(this.state, null, 2);
    const operation = this.pending.then(async () => {
      if (this.database) return this.database.saveState(contents);
      await writeFile(`${this.filename}.tmp`, contents, { mode: 0o600 });
      await rename(`${this.filename}.tmp`, this.filename);
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
}
