import { element, button } from './ui.mjs';

export function passwordView({ configured, setupCode, resetCode }) {
  if (resetCode) return { title: '重置管理员密码', action: 'reset', code: resetCode, confirm: true };
  if (!configured) return { title: '设置管理员密码', action: 'setup', code: setupCode, confirm: true };
  return { title: '登录工作室', action: 'login', confirm: false };
}

export function mountPasswordForm(host, options) {
  const view = passwordView(options);
  host.replaceChildren();
  const recovery = element('details');
  recovery.append(element('summary', '忘记密码'));
  recovery.append(element('p', '在安装电脑的终端执行（Windows 使用 PowerShell）：', 'field-help'));
  recovery.append(element('code', options.recoveryCommand));
  const copy = button('复制命令', 'button subtle small', async () => {
    try { await navigator.clipboard.writeText(options.recoveryCommand); copy.textContent = '已复制'; }
    catch { copy.textContent = '请手动复制'; }
  });
  recovery.append(copy);
  recovery.append(element('p', '打开生成的链接设置新密码。链接 10 分钟有效，请勿转发。', 'field-help'));
  if (view.action === 'setup' && !view.code) {
    recovery.firstElementChild.textContent = '获取设置链接';
    host.append(element('p', '请使用本机生成的首次设置链接。', 'field-help'), recovery);
    return view.title;
  }
  const form = element('form');
  const field = (id, label, autocomplete) => {
    const caption = element('label', label, 'field-label'); caption.htmlFor = id;
    const input = element('input', undefined, 'input');
    Object.assign(input, { id, name: id, type: 'password', required: true, minLength: 12, maxLength: 128, autocomplete });
    form.append(caption, input);
    return input;
  };
  const password = field('personalPassword', view.confirm ? '新密码' : '管理员密码', view.confirm ? 'new-password' : 'current-password');
  if (view.confirm) form.append(element('p', '12–128 个字符', 'field-help'));
  const confirmation = view.confirm ? field('personalPasswordConfirmation', '确认密码', 'new-password') : null;
  const error = element('div', undefined, 'form-error'); error.setAttribute('role', 'alert');
  const submit = element('button', view.confirm ? '保存并登录' : '登录', 'button primary full-width'); submit.type = 'submit';
  const actions = element('div', undefined, 'password-actions');
  actions.append(error, submit);
  form.append(actions);
  if (view.action === 'reset') form.append(element('p', '其他设备将退出登录，项目和代码不受影响。', 'field-help'), button('返回登录', 'button subtle full-width', options.onLogin));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    error.textContent = '';
    if (confirmation && password.value !== confirmation.value) { error.textContent = '两次密码不一致。'; confirmation.focus(); return; }
    submit.disabled = true;
    try {
      await options.api(view.action === 'login' ? '/api/session' : `/api/session/${view.action}`, { password: password.value, ...(view.code ? { code: view.code } : {}) });
      form.reset();
      await options.onAuthenticated();
    } catch (failure) { error.textContent = failure.message; }
    finally { submit.disabled = false; }
  });
  host.append(form, recovery);
  return view.title;
}
