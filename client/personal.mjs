import { element, button, confirmAction } from './ui.mjs';
import { mountModelSettings, connectionOptions } from './connections.mjs';
import { runtimeFields, agentField, agentConnections, projectToolchains, agentName } from './environment.mjs';
import { toolchainCatalog } from '../src/toolchain-catalog.mjs';
import { repositoryEditor } from './repository-editor.mjs';

function field(form, title, value = '', type = 'text', required = true) {
  const label = element('label', title, 'field-label');
  const input = element('input', undefined, 'input');
  input.type = type; input.value = value; input.required = required; input.autocomplete = 'off';
  if (type === 'password') input.placeholder = required ? '输入密钥' : '已保存，留空保留';
  label.append(input); form.append(label);
  return input;
}

function action(form, label, operation) {
  const status = element('p', '', 'field-help'); status.setAttribute('role', 'status');
  const submit = element('button', label, 'button primary');
  const actions = element('div', undefined, 'form-actions'); actions.append(status, submit); form.append(actions);
  form.onsubmit = async event => {
    event.preventDefault(); submit.disabled = true; status.textContent = '处理中…';
    try { status.textContent = await operation() || '已保存。'; }
    catch (error) { status.textContent = error.message; }
    finally { submit.disabled = false; }
  };
}

function elapsedSeconds(startedAt) {
  const started = Date.parse(startedAt || '');
  return Number.isFinite(started) ? Math.max(0, Math.round((Date.now() - started) / 1000)) : null;
}

export function personalSettingTabs(project) {
  return project ? [['project', '代码库'], ['model', '模型'], ['wecom', '企微'], ['wechat', '微信'], ['clawbot', '微信 ClawBot']] : [['start', '环境'], ['model', '模型连接'], ['git', 'Git 凭证'], ['robots', '项目机器人'], ['backup', '备份']];
}

export function robotStatus(record) {
  return ({ authenticated: '已连接', webhook_ready: '等待公众号消息', connected: '已连接', waiting_login: '等待扫码', connecting: '连接中', reconnecting: '正在重连', reauth_required: '需重新扫码', error: '连接失败', disconnected: '已断开', disabled: '已停用', archived: '已归档', not_configured: '未接入' })[record?.status] || '未接入';
}

export async function mountPersonalSettings(target, { api, project, notify, onProject, onOpenProject, onSharedSettings, onCreateProject, onTabChange, initial = 'start' }) {
  const page = element('div', undefined, 'personal-settings');
  const nav = element('nav', undefined, 'personal-tabs'); nav.setAttribute('aria-label', project ? '项目设置' : '公共设置');
  const content = element('div', undefined, 'personal-content');
  page.append(nav, content); target.replaceChildren(page);
  let sequence = 0;
  const open = async name => {
    const current = ++sequence;
    onTabChange?.(name);
    content.replaceChildren(element('p', '读取设置…', 'field-help'));
    for (const child of nav.children) child.setAttribute('aria-pressed', String(child.dataset.view === name));
    try {
      let settings = await api('/api/settings');
      if (!page.isConnected || current !== sequence) return;
      content.replaceChildren();
      if (name === 'model') {
        if (project) project = (await api('/api/studio')).projects.find(entry => entry.id === project.id);
        if (!content.isConnected || current !== sequence) return;
        await mountModelSettings(content, { api, project, notify, onProject, onManageConnections: () => onSharedSettings('model'), personal: true }); return;
      }
      if (name === 'start') {
        const status = element('p', '检查 Docker…', 'field-help'); content.append(status);
        const progress = element('div', undefined, 'setup-progress'); progress.hidden = true; progress.setAttribute('role', 'status');
        const progressTitle = element('strong');
        const progressBar = element('progress'); progressBar.setAttribute('aria-label', '运行镜像准备进度');
        const progressDetail = element('p', '', 'field-help');
        progress.append(progressTitle, progressBar, progressDetail); content.append(progress);
        let pollTimer;
        const renderProgress = (build, preparing) => {
          progress.hidden = !preparing;
          if (!preparing) return;
          progressTitle.textContent = build?.label || '正在准备运行镜像';
          if (Number.isFinite(build?.percent)) { progressBar.max = 100; progressBar.value = build.percent; }
          else { progressBar.max = 100; progressBar.removeAttribute('value'); }
          const elapsed = elapsedSeconds(build?.startedAt);
          progressDetail.textContent = [build?.detail, elapsed === null ? '' : `已用 ${elapsed} 秒`].filter(Boolean).join(' · ');
        };
        const check = async () => {
          clearTimeout(pollTimer);
          const result = await api('/api/environment');
          if (!content.isConnected || current !== sequence) return;
          status.textContent = result.docker === 'fixture' ? '测试环境' : result.docker !== 'ready' ? 'Docker 未运行，请启动 Docker。' : `Docker 已运行 · ${result.imagePreparing ? '镜像准备中…' : result.image === 'ready' ? '镜像已就绪' : result.image === 'outdated' ? '镜像需要更新' : '镜像未安装'}`;
          if (result.error) status.textContent += ` · ${result.error}`;
          form.hidden = result.docker !== 'ready' || result.image === 'ready' || result.imagePreparing;
          renderProgress(result.imageBuild, result.imagePreparing);
          if (result.imagePreparing) pollTimer = setTimeout(() => check().catch(error => { status.textContent = error.message; }), 1000);
        };
        content.append(button('重新检查', 'button subtle', () => check().catch(error => { status.textContent = error.message; })));
        const form = element('form');
        action(form, '安装开发镜像', async () => {
          if (!(await confirmAction({ title: '安装开发镜像？', body: '将从网络下载依赖并构建开发镜像，完成前无法启动项目容器。', confirmLabel: '开始安装' }))) return '已取消。';
          await api('/api/environment/prepare', { confirm: true }); await check(); return '镜像准备中…';
        });
        content.append(form);
        await check();
      }
      if (name === 'robots') {
        const snapshot = await api('/api/studio');
        if (!content.isConnected || current !== sequence) return;
        if (settings.legacyWecom) content.append(element('p', '1 个原机器人待接入', 'field-help'));
        if (!snapshot.projects.length) content.append(element('p', '暂无项目', 'field-help'), button('新建项目', 'button primary', onCreateProject, 'plus'));
        for (const entry of snapshot.projects) {
          const row = element('div', undefined, 'repository-edit');
          row.append(element('h4', entry.name), element('p', `${robotStatus(entry.wecom)}${entry.wecom?.botId ? ` · ${entry.wecom.botId}` : ''}`, 'field-help'), button(entry.wecom?.botId ? '设置机器人' : '接入机器人', 'button subtle', () => onOpenProject(entry, 'wecom')));
          content.append(row);
        }
      }
      if (name === 'wecom' && project) {
        let connection = await api(`/api/projects/${project.id}/wecom`);
        if (!content.isConnected || current !== sequence) return;
        const endpoint = `/api/projects/${project.id}/wecom`;
        const form = element('form');
        const botId = field(form, 'Bot ID（智能机器人 API）', connection.wecom.botId);
        const secret = field(form, 'Secret', '', 'password', !connection.wecom.keyConfigured);
        const enabled = field(form, '启用机器人', '', 'checkbox', false); enabled.checked = connection.wecom.enabled;
        const groupEnabled = field(form, '允许项目机器人群聊', '', 'checkbox', false); groupEnabled.checked = connection.wecom.groupEnabled === true;
        form.append(element('p', '开启后，机器人所在企微群内的成员可直接发送任务，无需绑定。只把机器人加入可信群；撤销权限时请将成员移出群或关闭群聊。', 'field-help'));
        const status = element('p', '', 'field-help');
        const binding = element('pre', '', 'binding-command');
        const bind = button('绑定本人', 'button subtle', async () => {
          try { const result = await api(`${endpoint}/bind`, {}); binding.textContent = `发送给此机器人：\n${result.command}\n5 分钟有效 · 仅限本人 · 一次使用${connection.wecom.ownerUserId ? '\n将替换当前绑定账号' : ''}`; } catch (error) { binding.textContent = error.message; }
        });
        const showStatus = () => {
          const reconnect = connection.wecom.status === 'reconnecting' && connection.wecom.reconnectAttempt ? ` · 第 ${connection.wecom.reconnectAttempt} 次重试` : '';
          status.textContent = `${robotStatus(connection.wecom)}${reconnect} · ${connection.wecom.ownerUserId || '未绑定'}${connection.wecom.groupEnabled ? ' · 群聊直接可用' : ''}`;
          bind.textContent = connection.wecom.ownerUserId ? '更换绑定' : '绑定本人';
          bind.disabled = !connection.wecom.enabled || connection.wecom.status === 'archived';
        };
        showStatus();
        action(form, '保存机器人', async () => {
          const value = secret.value; secret.value = '';
          connection = await api(endpoint, {
            version: connection.version, botId: botId.value.trim(), secret: value,
            enabled: enabled.checked, groupEnabled: groupEnabled.checked,
          });
          secret.required = false; secret.placeholder = '已保存，留空保留'; binding.textContent = ''; showStatus(); return '已保存';
        });
        content.append(status, form, button('刷新状态', 'button subtle', async () => {
          try { const latest = await api(endpoint); connection.wecom = latest.wecom; showStatus(); } catch (error) { status.textContent = error.message; }
        }), bind, binding);
        if (settings.legacyWecom && !connection.wecom.botId) {
          const migration = element('form');
          migration.append(element('h4', '原机器人'), element('p', settings.legacyWecom.botId, 'field-help'));
          action(migration, '接入原机器人', async () => {
            if (!(await confirmAction({ title: '接入原机器人？', body: '原机器人会迁移到当前项目并启用，之后需要重新绑定本人。', confirmLabel: '接入' }))) return '已取消。';
            await api(endpoint, { version: connection.version, importLegacy: true, confirm: true, enabled: true }); await open('wecom');
          });
          content.append(migration);
        }
      }
      if (name === 'wechat' && project) {
        let connection = await api(`/api/projects/${project.id}/wechat`);
        if (!content.isConnected || current !== sequence) return;
        const endpoint = `/api/projects/${project.id}/wechat`;
        const form = element('form');
        const appId = field(form, '公众号 AppID', connection.wechat.appId);
        const appSecret = field(form, 'AppSecret', '', 'password', !connection.wechat.secretConfigured);
        const token = field(form, '服务器 Token', '', 'password', !connection.wechat.tokenConfigured);
        const aesKey = field(form, 'EncodingAESKey（安全模式，可留空）', '', 'password', false);
        const enabled = field(form, '启用公众号', '', 'checkbox', false); enabled.checked = connection.wechat.enabled;
        const status = element('p', '', 'field-help');
        const binding = element('pre', '', 'binding-command');
        const webhook = element('pre', '', 'binding-command');
        const showWebhook = () => {
          webhook.textContent = connection.wechat.channelId ? `公网 HTTPS 地址：https://你的域名/api/wechat/${connection.wechat.channelId}` : '';
          webhook.hidden = !connection.wechat.channelId;
        };
        const bind = button('绑定本人', 'button subtle', async () => {
          try { const result = await api(`${endpoint}/bind`, {}); binding.textContent = `在公众号对话中发送：\n${result.command}\n5 分钟有效 · 仅限本人 · 一次使用`; } catch (error) { binding.textContent = error.message; }
        });
        const showStatus = () => {
          status.textContent = `${robotStatus(connection.wechat)} · ${connection.wechat.ownerOpenId || '未绑定'}${connection.wechat.encryptionConfigured ? ' · 安全模式' : ''}`;
          bind.textContent = connection.wechat.ownerOpenId ? '更换绑定' : '绑定本人';
          bind.disabled = !connection.wechat.enabled || connection.wechat.status === 'archived';
        };
        showStatus(); showWebhook();
        action(form, '保存公众号', async () => {
          const secretValue = appSecret.value; const tokenValue = token.value; const keyValue = aesKey.value;
          appSecret.value = ''; token.value = ''; aesKey.value = '';
          connection = await api(endpoint, {
            version: connection.version, appId: appId.value.trim(), appSecret: secretValue,
            token: tokenValue, encodingAESKey: keyValue, enabled: enabled.checked,
          });
          appSecret.required = false; token.required = false; appSecret.placeholder = '已保存，留空保留'; token.placeholder = '已保存，留空保留';
          binding.textContent = ''; showStatus(); showWebhook(); return '已保存';
        });
        content.append(status, element('p', '这里接入微信公众号/服务号官方接口，只支持单聊。个人微信请使用“微信 ClawBot”页签扫码登录。', 'field-help'));
        content.append(webhook);
        content.append(form, button('刷新状态', 'button subtle', async () => {
          try { const latest = await api(endpoint); connection.wechat = latest.wechat; showStatus(); showWebhook(); } catch (error) { status.textContent = error.message; }
        }), bind, binding);
      }
      if (name === 'clawbot' && project) {
        let connection = await api(`/api/projects/${project.id}/clawbot`);
        if (!content.isConnected || current !== sequence) return;
        const endpoint = `/api/projects/${project.id}/clawbot`;
        const status = element('p', '', 'field-help');
        const detail = element('p', '', 'field-help');
        const loginPanel = element('div', undefined, 'clawbot-login');
        const qrImage = element('img', undefined, 'clawbot-qr');
        qrImage.alt = '微信 ClawBot 登录二维码';
        qrImage.hidden = true;
        const loginHint = element('p', '用要接入项目的微信扫描二维码并在手机上确认。', 'field-help');
        const verifyForm = element('form', undefined, 'clawbot-verify');
        verifyForm.hidden = true;
        const verifyCode = field(verifyForm, '手机微信显示的数字验证码');
        verifyCode.inputMode = 'numeric'; verifyCode.pattern = '[0-9]*';
        const verifyStatus = element('p', '', 'field-help');
        const verifyButton = element('button', '继续验证', 'button primary');
        verifyButton.type = 'submit';
        const verifyActions = element('div', undefined, 'form-actions');
        verifyActions.append(verifyStatus, verifyButton);
        verifyForm.append(verifyActions);
        const loginActions = element('div', undefined, 'form-actions');
        const beginButton = button('生成登录二维码', 'button primary');
        loginActions.append(beginButton);
        loginPanel.append(qrImage, loginHint, verifyForm, loginActions);
        const controls = element('div', undefined, 'form-actions');
        content.append(status, detail, loginPanel, element('p', '这是腾讯官方 iLink 协议的个人微信单聊通道：扫码账号即项目所有者，不需要绑定码。当前协议不提供群聊发送能力。登录凭证、context_token 和同步游标只保存在本机加密设置中，不写入开发容器。', 'field-help'), controls);
        let loginId = '';
        let pollTimer;
        let polling = false;
        let closed = false;
        const stopPolling = () => { clearTimeout(pollTimer); pollTimer = undefined; polling = false; };
        content.addEventListener('clawbot:dispose', stopPolling, { once: true });
        const showStatus = () => {
          const reconnect = connection.clawbot.status === 'reconnecting' && connection.clawbot.reconnectAttempt ? ` · 第 ${connection.clawbot.reconnectAttempt} 次重试` : '';
          status.textContent = `${robotStatus(connection.clawbot)}${reconnect}${connection.clawbot.ownerUserId ? ` · ${connection.clawbot.ownerUserId}` : ''}`;
          detail.textContent = connection.clawbot.lastError || '';
          detail.hidden = !connection.clawbot.lastError;
          beginButton.textContent = connection.clawbot.configured ? '重新扫码登录' : '生成登录二维码';
          beginButton.disabled = connection.clawbot.status === 'archived' || polling;
          controls.replaceChildren();
          if (connection.clawbot.configured) {
            controls.append(button(connection.clawbot.enabled ? '停用 ClawBot' : '启用 ClawBot', 'button subtle', async () => {
              const enable = !connection.clawbot.enabled;
              if (!(await confirmAction({ title: `${enable ? '启用' : '停用'}微信 ClawBot？`, body: enable ? '将开始接收扫码微信账号的单聊任务。' : '将断开长轮询，不再接收微信消息；登录凭证保留。', confirmLabel: enable ? '启用' : '停用' }))) return;
              try {
                connection = await api(endpoint, { action: 'enable', version: connection.version, enabled: enable });
                if (!content.isConnected || current !== sequence) return;
                showStatus(); notify(enable ? '微信 ClawBot 已启用。' : '微信 ClawBot 已停用。');
              } catch (error) { detail.textContent = error.message; detail.hidden = false; }
            }));
            controls.append(button('退出登录', 'button subtle', async () => {
              if (!(await confirmAction({ title: '退出微信 ClawBot？', body: '会删除本机保存的 ClawBot 登录凭证和同步游标，下次需要重新扫码。历史任务仍可在工作室查看。', confirmLabel: '退出登录', danger: true }))) return;
              try {
                connection = await api(endpoint, { action: 'logout' });
                if (!content.isConnected || current !== sequence) return;
                showStatus(); loginPanel.hidden = false; notify('已退出微信 ClawBot。');
              } catch (error) { detail.textContent = error.message; detail.hidden = false; }
            }));
          }
        };
        const poll = async submittedCode => {
          if (!loginId || polling) return;
          polling = true;
          verifyButton.disabled = true;
          beginButton.disabled = true;
          try {
            const result = await api(endpoint, { action: 'poll', loginId, ...(submittedCode ? { verifyCode: submittedCode } : {}) });
            if (!content.isConnected || current !== sequence) { closed = true; return; }
            if (result.status === 'confirmed') {
              stopPolling(); qrImage.hidden = true; verifyForm.hidden = true;
              connection = await api(endpoint);
              closed = false; showStatus();
              notify('微信 ClawBot 已连接。直接发送开发任务即可。');
              return;
            }
            if (result.status === 'need_verifycode') {
              polling = false; verifyForm.hidden = false; verifyStatus.textContent = submittedCode ? '验证码不正确，请重新输入。' : '微信要求输入手机屏幕上的数字验证码。';
              verifyButton.disabled = false; beginButton.disabled = false;
              verifyCode.focus(); return;
            }
            if (['expired', 'blocked', 'already_bound'].includes(result.status)) {
              stopPolling(); loginId = ''; qrImage.hidden = true; verifyForm.hidden = true;
              loginHint.textContent = result.message || '二维码已失效，请重新生成。'; showStatus(); return;
            }
            verifyForm.hidden = true;
            loginHint.textContent = result.status === 'scanned' ? '已扫码，正在等待手机确认…' : '等待扫码…';
            polling = false; verifyButton.disabled = false; beginButton.disabled = false;
            if (!closed) pollTimer = setTimeout(() => poll().catch(() => {}), 1200);
          } catch (error) {
            polling = false; verifyButton.disabled = false; beginButton.disabled = false;
            loginHint.textContent = error.message;
          }
        };
        beginButton.addEventListener('click', async () => {
          if (connection.clawbot.configured && !(await confirmAction({ title: '重新扫码登录？', body: '新扫码账号会替换当前 ClawBot 登录凭证。若当前有消息任务，请先等待结束。', confirmLabel: '重新扫码' }))) return;
          beginButton.disabled = true; loginHint.textContent = '正在向微信请求二维码…'; qrImage.hidden = true; verifyForm.hidden = true;
          try {
            const result = await api(endpoint, { action: 'login' });
            if (!content.isConnected || current !== sequence) return;
            loginId = result.loginId; qrImage.src = result.qrDataUrl; qrImage.hidden = false;
            loginHint.textContent = '用微信扫码，确认后此账号会成为项目所有者。'; beginButton.disabled = false;
            closed = false; pollTimer = setTimeout(() => poll().catch(() => {}), 800);
          } catch (error) { loginHint.textContent = error.message; beginButton.disabled = false; }
        });
        verifyForm.onsubmit = event => {
          event.preventDefault();
          if (!verifyCode.value.trim() || polling) return;
          verifyStatus.textContent = '正在验证…'; poll(verifyCode.value.trim()).catch(() => {});
        };
        showStatus();
        content.prepend(element('h3', '微信 ClawBot'), element('p', '腾讯官方 iLink 扫码登录，适合个人微信单聊。', 'field-help'));
      }
      if (name === 'git') {
        const chooser = element('select', undefined, 'input'); chooser.setAttribute('aria-label', 'Git 连接');
        for (const entry of [{ id: '', name: '新建连接' }, ...settings.git]) { const option = element('option', entry.name); option.value = entry.id; chooser.append(option); }
        const form = element('form');
        const title = field(form, '名称'); const origin = field(form, 'Git 主机', 'https://github.com', 'url'); const username = field(form, 'Git 用户名', 'git'); const token = field(form, 'Git Token', '', 'password');
        chooser.onchange = () => { const record = settings.git.find(entry => entry.id === chooser.value); title.value = record?.name || ''; origin.value = record?.origin || 'https://github.com'; username.value = record?.username || 'git'; token.value = ''; token.required = !record; token.placeholder = record ? '已保存，留空保留' : '输入 Token'; };
        action(form, '保存 Git 连接', async () => { const secret = token.value; token.value = ''; settings = await api('/api/settings/git', { version: settings.version, id: chooser.value || undefined, name: title.value, origin: origin.value, username: username.value, token: secret }); notify('Git 连接已保存。'); await open('git'); });
        content.append(chooser, form);
        const testForm = element('form');
        const repositoryUrl = field(testForm, '测试仓库 URL', '', 'url');
        action(testForm, '验证读取权限', async () => {
          if (!chooser.value) throw new Error('请先保存并选择 Git 连接。');
          const result = await api('/api/connections/check', { type: 'git', id: chooser.value, url: repositoryUrl.value, confirm: true }); return result.scope;
        });
        const test = element('details'); test.append(element('summary', '测试凭证'), testForm); content.append(test);
      }
      if (name === 'backup') {
        content.append(element('p', '备份含密钥和代码，请加密保存。不含可重新安装的工具链、缓存和 .venv。', 'field-help'));
        const form = element('form');
        action(form, '创建备份', async () => {
          if (!(await confirmAction({ title: '创建本机备份？', body: '备份包含模型密钥、Git 凭证、代码和会话，并会暂停空闲工作区。请按敏感资料保管。', confirmLabel: '创建备份' }))) return '已取消。';
          const result = await api('/api/backups', { confirm: true }); return `已保存：${result.filename} · 工作区已停止`;
        });
        const restore = element('details');
        restore.append(element('summary', '恢复备份'), element('p', '退出工作室后运行；目标目录必须为空。', 'field-help'), element('pre', 'restore.command /绝对路径/备份.tgz /绝对路径/空目录\nstart.command --data=/绝对路径/空目录', 'setup-plan'));
        content.append(form, restore);
        const list = element('div'); content.append(list);
        const result = await api('/api/backups');
        for (const entry of result.backups) list.append(element('p', `${entry.name} · ${(entry.bytes / 1048576).toFixed(1)} MiB`, 'field-help'));
      }
      if (name === 'project') {
        const snapshot = await api('/api/studio');
        if (!content.isConnected || current !== sequence) return;
        project = snapshot.projects.find(entry => entry.id === project.id);
        const detection = await api(`/api/projects/${project.id}/environment`);
        if (!content.isConnected || current !== sequence) return;
        const form = element('form'); content.append(form);
        const title = field(form, '项目名称', project.name);
        const environment = element('details'); environment.append(element('summary', '运行环境'));
        const environmentFields = element('div', undefined, 'runtime-options'); environment.append(environmentFields);
        const agent = agentField(environmentFields, project.agent);
        const connections = (await api('/api/model-connections')).connections;
        const modelLabel = element('label', '模型连接', 'field-label');
        const model = element('select', undefined, 'input'); model.required = true; modelLabel.append(model); environmentFields.append(modelLabel);
        const updateModels = () => connectionOptions(model, agentConnections(connections, agent.value), model.value || project.modelConnectionId, true);
        updateModels(); agent.onchange = updateModels;
        const versions = element('details'); versions.append(element('summary', '语言版本'));
        const readVersions = runtimeFields(versions, project.runtimes, { detected: projectToolchains(detection.toolchains) }); environmentFields.append(versions);
        const rows = element('div'); form.append(rows);
        const add = (repository = {}) => {
          const row = repositoryEditor({ api, repository, toolchains: detection.toolchains[repository.name], credentials: settings.git,
            usedNames: exclude => [...rows.children].filter(entry => entry !== exclude).map(entry => entry.directoryName()),
            onRemove: entry => { if (rows.children.length <= 1) { notify('至少保留一个代码库。'); return; } entry.dispose(); entry.remove(); },
          });
          rows.append(row);
        };
        project.repositories.forEach(add);
        form.append(button('添加仓库', 'button subtle', () => { if (rows.children.length < 10) add(); }));
        form.append(environment);
        const advanced = element('details'); advanced.append(element('summary', '新建工作区'));
        const replace = field(advanced, '另建工作区，保留当前代码', '', 'checkbox', false); form.append(advanced);
        action(form, '保存项目', async () => {
          const repositories = [...rows.children].map(row => row.read());
          const switched = !replace.checked && repositories.some(repository => project.repositories.find(entry => entry.name === repository.name)?.branch !== repository.branch);
          const updated = await api(`/api/projects/${project.id}/edit`, { name: title.value, repositories, modelConnectionId: model.value, agent: agent.value, runtimes: readVersions(), revision: project.revision || 1, replaceWorkspace: replace.checked });
          project = updated; replace.checked = false; onProject(updated);
          return switched ? '分支已切换' : '已保存';
        });
        content.append(button('管理 Git 凭证', 'button subtle', () => onSharedSettings('git')));
      }
    } catch (error) { if (current === sequence && content.isConnected) content.replaceChildren(element('p', error.message, 'form-error')); }
  };
  const tabs = personalSettingTabs(project);
  for (const [name, title] of tabs) {
    const entry = button(title, 'button subtle small', () => open(name)); entry.dataset.view = name; nav.append(entry);
  }
  await open(tabs.some(([name]) => name === initial) ? initial : tabs[0][0]);
}

export function mountWorkspaceActions(target, item, { api, notify, refresh, edit, terminal, agent, runtime }) {
  const workspace = item.workspace;
  const busy = workspace.setupStatus === 'running' || ['provisioning', 'initializing', 'changing'].includes(workspace.status);
  const actions = element('div', undefined, 'workspace-actions action-row');
  actions.append(button('项目设置', 'button subtle', edit, 'settings'));
  const status = element('p', '', 'field-help'); status.setAttribute('role', 'status');
  const run = async (actionName, { scope, confirmation } = {}) => {
    if (confirmation && !(await confirmAction(confirmation))) return;
    for (const entry of [...actions.querySelectorAll('button'), ...details.querySelectorAll('button')]) entry.disabled = true;
    try { await api(`/api/projects/${item.project.id}/workspace`, { action: actionName, confirm: Boolean(confirmation), scope }); notify(actionName === 'upgrade' ? '运行环境已升级。' : '操作完成。'); await refresh(); }
    catch (error) { status.textContent = error.message; notify(error.message); await refresh(); }
    finally { for (const entry of [...actions.querySelectorAll('button'), ...details.querySelectorAll('button')]) entry.disabled = false; }
  };
  if (workspace.status === 'stopped' && !workspace.restoreRequired && !item.project.archived) actions.append(button('启动环境', 'button subtle', () => run('start')));
  if (workspace.restoreRequired || workspace.rebuildRequired) target.append(element('p', '待重建容器', 'environment-note'));
  for (const [repository, tools] of Object.entries(workspace.toolchains || {})) {
    const versions = Object.entries(tools).map(([language, entry]) => `${toolchainCatalog[language]?.name || language} ${entry.resolved?.replace(/^[^@]+@(?:corretto-)?/, '') || entry.requested || '待选择'}`);
    if (versions.length) target.append(element('p', `${repository} · ${versions.join(' / ')}`, 'field-help'));
  }
  if (workspace.tests) {
    const status = { passed: '通过', failed: '未通过', not_configured: '未配置' }[workspace.tests.status] || workspace.tests.status;
    const summary = element('p', `环境自动测试 · ${status}`, `environment-note environment-tests ${workspace.tests.status}`);
    summary.setAttribute('role', 'status');
    target.append(summary);
    if (workspace.tests.repositories?.length) {
      const details = element('details', undefined, 'setup-details');
      details.append(element('summary', '查看环境测试'));
      for (const result of workspace.tests.repositories) {
        const label = { passed: '通过', failed: '未通过', not_configured: '未配置测试命令' }[result.status] || result.status;
        const row = element('div', undefined, 'env-test-row');
        row.append(element('strong', `${result.name} · ${label}`));
        if (Number.isFinite(result.exitCode)) row.append(element('span', `退出码 ${result.exitCode}`, 'field-help'));
        details.append(row);
      }
      target.append(details);
    }
  }
  if (['ready', 'awaiting_setup'].includes(workspace.status)) actions.append(button('停止环境', 'button subtle', () => run('stop')));
  if (workspace.status === 'ready') actions.append(button('终端', 'button subtle', terminal, 'terminal'), button(agentName(item.project), 'button subtle', agent));
  if (workspace.terminalCount) target.append(element('p', `${workspace.terminalCount} 个终端已连接`, 'field-help'));
  if (workspace.imageUpgrade?.available && ['ready', 'stopped'].includes(workspace.status)) {
    const upgrade = workspace.imageUpgrade;
    target.append(element('p', `运行环境可升级：${upgrade.currentVersion || '旧版容器'} → ${upgrade.targetVersion || '最新版本'}。${upgrade.prepared ? '' : '升级前会先准备新镜像。'}`, 'environment-note'));
    const upgradeButton = button(upgrade.prepared ? '升级运行环境' : '准备并升级', 'button subtle', () => run('upgrade', { confirmation: { title: '升级运行环境？', body: '会先准备新镜像，然后在空闲时短暂重建开发容器；代码、对话和密钥保留。运行中的任务和终端需先结束。', confirmLabel: '开始升级' } }));
    upgradeButton.disabled = Boolean(workspace.terminalCount);
    actions.append(upgradeButton);
  }
  if (busy) {
    const progress = element('div', undefined, 'setup-progress'); progress.setAttribute('role', 'status');
    const build = runtime?.imageBuild?.active && runtime.imageBuild.agentId === (item.project.agent || 'codex') ? runtime.imageBuild : null;
    progress.append(element('strong', build?.label || workspace.step || '正在准备环境'));
    const bar = element('progress'); bar.setAttribute('aria-label', '环境准备进度');
    if (build) {
      bar.max = 100;
      if (Number.isFinite(build.percent)) bar.value = build.percent;
      else bar.removeAttribute('value');
      const elapsed = elapsedSeconds(build.startedAt);
      progress.append(bar, element('p', [build.detail, elapsed === null ? '' : `已用 ${elapsed} 秒`].filter(Boolean).join(' · '), 'field-help'));
    } else {
      if (workspace.setupStatus === 'running' && workspace.plan.length) { bar.max = workspace.setupScope === 'tools' ? workspace.plan.filter(step => step.kind === 'toolchain').length : workspace.plan.length; bar.value = workspace.setupCompleted || 0; }
      progress.append(bar);
    }
    target.append(progress);
  }
  if (workspace.status === 'failed') actions.append(button('重试准备', 'button primary', () => run('rebuild', { confirmation: { title: '重试准备？', body: '将重新创建开发容器，代码和会话文件会保留。', confirmLabel: '重试准备' } })));
  if (workspace.setupError) target.append(element('pre', workspace.setupError, 'detail-warning setup-plan'));
  if (workspace.status === 'ready' && Object.values(workspace.toolchains || {}).some(tools => Object.keys(tools).length)) actions.append(button('准备工具链', 'button subtle', () => run('initialize', { scope: 'tools' })));
  if (workspace.plan?.length) {
    const log = element('details', undefined, 'setup-details'); log.append(element('summary', '通用安装'), element('pre', workspace.plan.map(step => `${step.repository}: ${step.args.join(' ')}`).join('\n'), 'setup-plan'));
    const install = button('安装依赖', 'button subtle', () => run('initialize')); install.disabled = busy || workspace.status !== 'ready' || Boolean(workspace.terminalCount); log.append(install); target.append(log);
  }
  const details = element('details', undefined, 'workspace-maintenance'); details.append(element('summary', '环境维护'));
  details.open = Boolean(workspace.rebuildRequired);
  const maintenance = element('div', undefined, 'action-row');
  maintenance.append(
    button('重建容器', 'button subtle', () => run('rebuild', { confirmation: { title: '重建容器？', body: '将重新创建开发容器，代码和会话文件会保留；当前终端会断开。', confirmLabel: '重建容器', danger: true } })),
    button(item.project.archived ? '恢复项目' : '归档项目', 'button subtle', () => item.project.archived
      ? run('restore', { confirmation: { title: '恢复项目？', body: '项目将取消归档。环境需要另行启动，代码和会话文件会保留。', confirmLabel: '恢复项目' } })
      : run('archive', { confirmation: { title: '归档项目？', body: '项目将停止并归档，代码和会话文件会保留，可稍后恢复。', confirmLabel: '归档项目', danger: true } })),
  );
  details.append(maintenance); target.append(actions, status, details);
  if (busy) for (const entry of [...actions.querySelectorAll('button'), ...details.querySelectorAll('button')]) entry.disabled = true;
}
