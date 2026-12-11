import test from 'node:test';
import assert from 'node:assert/strict';
import { execute } from '../src/process.mjs';

const invoke = (stdout, stderr, ending = 'process.exitCode = 1;', options) => execute(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); ${ending}`], options);

test('stderr 只有 ANSI 重置符时，仍显示 stdout 中的 Maven 构建错误', async () => {
  await assert.rejects(invoke('\u001b[31m[ERROR] Non-resolvable parent POM: missing-parent\u001b[0m\n', '\u001b[0m\u001b[0m'), error => {
    assert.equal(error.exitCode, 1);
    assert.match(error.message, /Non-resolvable parent POM: missing-parent/);
    assert.doesNotMatch(error.message, /\u001b/);
    return true;
  });
});

test('两路都有内容时均保留，清除颜色与终端超链接但保留换行', async () => {
  await assert.rejects(invoke('[ERROR] dependency failed\n  at build.xml:12\n', '\u001b[33mwarning\u001b[0m\n\u001b]8;;https://example.invalid\u001b\\details\u001b]8;;\u001b\\'), error => {
    assert.match(error.message, /dependency failed\n  at build.xml:12/);
    assert.match(error.message, /warning\ndetails/);
    assert.doesNotMatch(error.message, /\u001b|https:\/\/example/);
    return true;
  });
});

test('输出限长分别保留两路尾部，不让大量 stdout 挤掉 stderr', async () => {
  await assert.rejects(invoke('output'.repeat(80) + 'stdout-final-error', 'warning'.repeat(80) + 'stderr-final-error', undefined, { maxOutputLength: 100 }), error => {
    assert.match(error.message, /stdout-final-error/);
    assert.match(error.message, /stderr-final-error/);
    assert.ok(error.message.length < 4200);
    return true;
  });
});

test('没有可读输出时明确说明，不展示空白或控制符', async () => {
  for (const value of ['', ' \n\t', '\u001b[0m\u001b[0m']) await assert.rejects(invoke(value, value), /命令没有输出可读的错误信息/);
});

test('超时保留两路有效诊断和超时标记', async () => {
  await assert.rejects(invoke('dependency download stalled', '\u001b[0mwaiting\u001b[0m', 'setInterval(() => {}, 1000);', { timeout: 1000 }), error => {
    assert.equal(error.timedOut, true);
    assert.equal(error.aborted, false);
    assert.match(error.message, /dependency download stalled/);
    assert.match(error.message, /waiting/);
    assert.doesNotMatch(error.message, /\u001b/);
    return true;
  });
});

test('成功或允许的退出码保留原始输出，不破坏机器可读内容和截断标记', async () => {
  const stdout = '\u001b[32mvalue\u001b[0m\n';
  const stderr = '\u001b[0m';
  const result = await invoke(stdout, stderr, 'process.exitCode = 0;');
  assert.deepEqual(result, { stdout, stderr, code: 0, stdoutTruncated: false });
  const accepted = await invoke('prefix-final', stderr, 'process.exitCode = 2;', { acceptCodes: [2], maxOutputLength: 5 });
  assert.deepEqual(accepted, { stdout: 'final', stderr, code: 2, stdoutTruncated: true });
});

test('进度回调可实时读取两路输出，同时保留完整命令结果', async () => {
  let stdout = '';
  let stderr = '';
  const result = await invoke('step one\nstep two\n', 'warning\n', 'process.exitCode = 0;', {
    onStdout: chunk => { stdout += chunk; },
    onStderr: chunk => { stderr += chunk; },
  });
  assert.equal(stdout, result.stdout);
  assert.equal(stderr, result.stderr);
  assert.match(stdout, /step two/);
  assert.match(stderr, /warning/);
});
