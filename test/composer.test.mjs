import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { composerKeyAction, composerSlashQuery, filterComposerItems, mountComposer, moveComposerSelection } from '../client/composer.mjs';

test('Enter 与 Ctrl/⌘+Enter 发送，Shift/Alt+Enter 保留换行，长按不连发', () => {
  for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) assert.equal(composerKeyAction({ key: 'Enter', ...modifiers }), 'send');
  for (const modifiers of [{ shiftKey: true }, { altKey: true }, { shiftKey: true, metaKey: true }]) assert.equal(composerKeyAction({ key: 'Enter', ...modifiers }), 'newline');
  assert.equal(composerKeyAction({ key: 'Enter', repeat: true }), 'suppress');
  assert.equal(composerKeyAction({ key: 'Enter', defaultPrevented: true }), 'none');
  assert.equal(composerKeyAction({ key: 'Escape' }), 'blur');
  assert.equal(composerKeyAction({ key: 'a' }), 'none');
});

test('中文选字 Enter/Escape 不发送或返回；兼容 Safari 229 与 compositionend 顺序', () => {
  for (const key of ['Enter', 'Escape']) {
    assert.equal(composerKeyAction({ key, isComposing: true }), 'none');
    assert.equal(composerKeyAction({ key, keyCode: 229 }), 'none');
    assert.equal(composerKeyAction({ key }, true), 'none');
  }
  assert.equal(composerKeyAction({ key: 'Enter' }, false, true), 'suppress');
});

test('键盘与点击走同一表单，空白、禁用和组合输入不会请求提交；高度有界', context => {
  const originalObserver = globalThis.ResizeObserver;
  let disconnected = false;
  globalThis.ResizeObserver = class { observe() {} disconnect() { disconnected = true; } };
  context.after(() => { if (originalObserver) globalThis.ResizeObserver = originalObserver; else delete globalThis.ResizeObserver; });
  const input = Object.assign(new EventTarget(), { value: '', disabled: false, clientWidth: 600, scrollHeight: 28, style: {}, blur() { this.blurred = true; } });
  const send = { disabled: true };
  const submitted = [];
  const form = { hidden: false, parentElement: { clientHeight: 360 }, requestSubmit(button) { submitted.push(button); } };
  const composer = mountComposer(form, input, send);
  const keydown = properties => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), properties);
    input.dispatchEvent(event); return event;
  };
  composer.setAvailable(true);
  assert.equal(send.disabled, true);
  input.value = '  \n '; input.dispatchEvent(new Event('input'));
  assert.equal(send.disabled, true);
  input.value = '第一行'; input.dispatchEvent(new Event('input'));
  assert.equal(send.disabled, false);
  assert.equal(keydown({ key: 'Enter' }).defaultPrevented, true);
  assert.deepEqual(submitted, [send]);
  assert.equal(keydown({ key: 'Enter', shiftKey: true }).defaultPrevented, false);
  keydown({ key: 'Enter', repeat: true });
  composer.setAvailable(false); keydown({ key: 'Enter' });
  assert.equal(submitted.length, 1);
  composer.setAvailable(true);
  input.dispatchEvent(new Event('compositionstart'));
  assert.equal(send.disabled, true);
  assert.equal(keydown({ key: 'Enter' }).defaultPrevented, false);
  input.dispatchEvent(new Event('compositionend'));
  assert.equal(keydown({ key: 'Enter' }).defaultPrevented, true);
  assert.equal(submitted.length, 1);
  input.value = '多行\n'.repeat(50); input.scrollHeight = 1200; composer.sync();
  assert.equal(input.style.height, '98px');
  input.value = ''; input.scrollHeight = 28; composer.sync();
  assert.equal(input.style.height, '28px');
  keydown({ key: 'Escape' }); assert.equal(input.blurred, true);
  composer.dispose(); assert.equal(disconnected, true);
});

test('任务执行中空输入不发送，有可追加内容时 Enter 提交追加', context => {
  const originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  context.after(() => { if (originalObserver) globalThis.ResizeObserver = originalObserver; else delete globalThis.ResizeObserver; });
  const input = Object.assign(new EventTarget(), { value: '', disabled: false, clientWidth: 600, scrollHeight: 28, style: {}, blur() {} });
  const send = { disabled: false };
  const submitted = [];
  const form = { hidden: false, parentElement: { clientHeight: 360 }, requestSubmit(button) { submitted.push(button); } };
  let busy = true;
  let canSteer = false;
  const composer = mountComposer(form, input, send, { isBusy: () => busy, canSubmitWhileBusy: () => canSteer });
  composer.setAvailable(true);
  input.dispatchEvent(new Event('input'));
  assert.equal(send.disabled, false);
  const enter = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' });
  input.dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.equal(submitted.length, 0);
  input.value = '继续';
  canSteer = true;
  input.dispatchEvent(new Event('input'));
  assert.equal(send.disabled, false);
  input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
  assert.deepEqual(submitted, [send]);
  canSteer = false;
  input.value = '';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
  assert.equal(submitted.length, 1);
  busy = false;
  composer.sync();
  assert.equal(send.disabled, true);
  input.value = '继续'; input.dispatchEvent(new Event('input'));
  assert.equal(send.disabled, false);
  input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
  assert.deepEqual(submitted, [send, send]);
  composer.dispose();
});

test('停止与追加复用输入框发送键，右上角不再有追加入口', async () => {
  const [app, css, ui, html] = await Promise.all([
    readFile(new URL('../client/app.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../client/conversation.css', import.meta.url), 'utf8'),
    readFile(new URL('../client/ui.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(app, /taskView\.toolbar\.append\(button\('停止'/);
  assert.doesNotMatch(app, /codex-steer-toggle|renderCodexSteer|taskView\.steer/);
  assert.match(app, /isBusy: \(\) => Boolean\(composerStopTask\(\)\)/);
  assert.match(app, /canSubmitWhileBusy: \(\) => composerAction\(\)\.action === 'steer'/);
  assert.match(app, /task\.status === 'running' && \(task\.agent \|\| 'codex'\) === 'codex'/);
  assert.match(app, /send\.type = action === 'stop' \? 'button' : 'submit'/);
  assert.match(app, /send\.replaceChildren\(icon\(action === 'stop' \? 'stop' : 'arrow-up'\)\)/);
  assert.match(app, /function handleComposerInput\(event\) \{\n  syncComposerAction\(\)/);
  assert.match(app, /api\(`\/api\/tasks\/\$\{activeTask\.id\}\/codex\/steer`/);
  assert.match(app, /api\(`\/api\/tasks\/\$\{task\.id\}\/cancel`/);
  assert.match(ui, /stop: '<rect[^>]*fill="currentColor"/);
  assert.match(html, /<button type="submit" class="send-button" id="sendTask"/);
  assert.match(css, /\.conversation-message\.userMessage \{[^}]*width: fit-content;[^}]*max-width: min\(78%, 560px\);[^}]*margin: 15px 0 15px auto;/);
});

test('输入框提供真实的附件、菜单与工作台入口，不再展示服务器能力清单', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../client/composer.css', import.meta.url), 'utf8');
  const form = html.slice(html.indexOf('<form class="composer"'), html.indexOf('<div class="form-error" id="taskError"'));
  assert.match(form, /class="composer-box"/);
  assert.match(form, /aria-label="消息"/);
  assert.match(form, /enterkeyhint="send"/);
  assert.match(form, /class="composer-footer"[\s\S]*id="composerModel"[\s\S]*id="sendTask"/);
  assert.match(form, /id="composerAdd"[\s\S]*data-icon="plus"/);
  assert.match(form, /id="composerMenu"/);
  assert.match(form, /id="composerUpload" type="file" accept="image\/png,image\/jpeg,image\/gif,image\/webp" multiple/);
  assert.match(html, /id="workbenchPanel"/);
  assert.doesNotMatch(html, /Codex 服务器|服务器能力|技能列表|最近线程/);
  assert.doesNotMatch(form, /composer-target|composerTarget/);
  assert.match(css, /#taskForm #sendTask \{[^}]*border-radius: 50%/);
  assert.match(css, /#taskForm \.composer-footer \{[^}]*flex-wrap: nowrap/);
  assert.match(css, /resize: none/);
});

test('斜杠命令只在输入框末尾识别，并支持中英文过滤、环绕选择', () => {
  assert.equal(composerSlashQuery('/', 1), '');
  assert.equal(composerSlashQuery('/plan', 5), 'plan');
  assert.equal(composerSlashQuery('/目标', 3), '目标');
  assert.equal(composerSlashQuery('/plan', 2), null);
  assert.equal(composerSlashQuery('/plan next', 9), null);
  assert.equal(composerSlashQuery('hello /plan', 11), null);
  const items = [
    { label: '目标', hint: '设置持续目标', keywords: ['goal'] },
    { label: '代码审查', hint: '检查当前变更', keywords: ['review'] },
    { label: '计划模式', hint: '先规划再执行', keywords: ['plan'] },
  ];
  assert.deepEqual(filterComposerItems(items, 'review').map(item => item.label), ['代码审查']);
  assert.deepEqual(filterComposerItems(items, '计划').map(item => item.label), ['计划模式']);
  assert.equal(filterComposerItems(items, 'missing').length, 0);
  assert.equal(moveComposerSelection(2, 1, 3), 0);
  assert.equal(moveComposerSelection(0, -1, 3), 2);
  assert.equal(moveComposerSelection(0, 1, 0), 0);
});

test('附件可单独发送，菜单键盘事件可优先拦截发送', context => {
  const originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  context.after(() => { if (originalObserver) globalThis.ResizeObserver = originalObserver; else delete globalThis.ResizeObserver; });
  let hasContent = true;
  let canSend = true;
  let intercepted = 0;
  const input = Object.assign(new EventTarget(), { value: '', disabled: false, clientWidth: 600, scrollHeight: 28, style: {}, blur() {} });
  const send = { disabled: true };
  const submitted = [];
  const form = { hidden: false, parentElement: { clientHeight: 360 }, requestSubmit(button) { submitted.push(button); } };
  const composer = mountComposer(form, input, send, {
    hasContent: () => hasContent,
    canSend: () => canSend,
    onKeyDown: event => { if (event.key !== 'ArrowDown') return false; intercepted += 1; return true; },
  });
  composer.setAvailable(true);
  assert.equal(send.disabled, false);
  const arrow = Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowDown' });
  input.dispatchEvent(arrow);
  assert.equal(arrow.defaultPrevented, true);
  assert.equal(intercepted, 1);
  input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
  assert.deepEqual(submitted, [send]);
  canSend = false; composer.sync();
  assert.equal(send.disabled, true);
  canSend = true;
  hasContent = false; composer.sync();
  assert.equal(send.disabled, true);
});

test('镜头结束不抢走电脑输入框或工具栏焦点', async () => {
  const source = await readFile(new URL('../client/app.mjs', import.meta.url), 'utf8');
  const callback = source.slice(source.indexOf('onFocusReady: () => {'));
  assert.match(callback, /const focusHost = activeSurface\?\.kind === 'monitor' \? find\('computerDesktop'\)/);
  assert.match(callback, /if \(focusHost && !focusHost\.contains\(document\.activeElement\)\)/);
});
