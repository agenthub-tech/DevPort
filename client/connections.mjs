import { element, button, confirmAction } from './ui.mjs';
import { agentConnections } from './environment.mjs';

export function connectionOptions(select, connections, selected = '', personal = false) {
  select.replaceChildren(...[{ id: '', name: personal ? '选择模型连接' : '旧配置（环境变量 / 本机登录）' }, ...connections].map(connection => {
    const option = element('option', connection.name);
    option.value = connection.id;
    return option;
  }));
  select.value = selected;
}

export async function mountModelSettings(target, { api, project, onProject, notify, onManageConnections, personal = false }) {
  const page = element('div', undefined, 'model-settings');
  const status = element('p', '正在读取连接…', 'field-help');
  status.setAttribute('role', 'status');
  page.append(status);
  target.replaceChildren(page);
  try {
    let { connections } = await api('/api/model-connections');
    if (!page.isConnected) return;
    status.textContent = '';
    const selector = element('select', undefined, 'input');
    selector.setAttribute('aria-label', '项目模型连接');
    if (project) {
      const binding = element('form', undefined, 'connection-binding');
      const label = element('label', '模型连接');
      label.append(selector);
      connectionOptions(selector, agentConnections(connections, project.agent), project.modelConnectionId || '', personal);
      const save = element('button', '应用到项目', 'button primary small');
      save.disabled = personal && !selector.value;
      selector.onchange = () => { save.disabled = personal && !selector.value; };
      const errorText = element('p', '', 'form-error');
      errorText.setAttribute('role', 'alert');
      binding.append(label, save, errorText);
      binding.onsubmit = async event => {
        event.preventDefault(); save.disabled = true; errorText.textContent = '';
        try {
          const updated = await api(`/api/projects/${project.id}/model-connection`, { modelConnectionId: selector.value || null, previousId: project.modelConnectionId || null });
          if (!page.isConnected) return;
          project = { ...updated, modelConnection: connections.find(item => item.id === updated.modelConnectionId) || null };
          onProject(project);
          notify('已切换模型连接');
        } catch (error) { if (page.isConnected) errorText.textContent = error.message; }
        finally { save.disabled = false; }
      };
      page.append(binding);
      if (personal) {
        status.hidden = true;
        if (!connections.length) selector.options[0].textContent = '暂无模型连接';
        if (onManageConnections) page.append(button(connections.length ? '管理模型连接' : '添加模型连接', 'button subtle', onManageConnections, 'plug'));
        return;
      }
    }
    const layout = element('div', undefined, 'connection-editor');
    const list = element('nav', undefined, 'connection-list');
    list.setAttribute('aria-label', '已保存的模型连接');
    const form = element('form', undefined, 'connection-form');
    const fields = {};
    const fieldLabels = {};
    const protocolLabel = element('label', 'API 协议', 'field-label');
    const protocol = element('select', undefined, 'input');
    for (const [id, title] of [['responses', 'OpenAI Responses · Codex'], ['anthropic', 'Anthropic Messages · Claude / Kimi'], ['kimi', 'Kimi'], ['openai', 'OpenAI Chat Completions · Kimi'], ['codebuddy', 'WorkBuddy Code']]) { const option = element('option', title); option.value = id; protocol.append(option); }
    protocolLabel.append(protocol); form.append(protocolLabel);
    const regionLabel = element('label', 'WorkBuddy 版本', 'field-label');
    const region = element('select', undefined, 'input');
    for (const [id, title] of [['internal', '中国版'], ['global', '国际版'], ['ioa', 'iOA']]) { const option = element('option', title); option.value = id; region.append(option); }
    regionLabel.append(region); regionLabel.hidden = true; form.append(regionLabel);
    for (const [name, title, type, placeholder, limit] of [
      ['name', '连接名称', 'text', '例如：团队模型', 80],
      ['baseUrl', 'API 基础地址', 'url', '服务商提供的基础地址', 2000],
      ['model', '模型 ID', 'text', '服务商提供的模型 ID', 160],
      ['apiKey', 'API Key', 'password', '输入 API Key', 8192],
    ]) {
      const label = element('label', title, 'field-label');
      const field = element('input', undefined, 'input');
      field.type = type; field.placeholder = placeholder; field.maxLength = limit;
      field.autocomplete = 'off'; field.required = true;
      label.append(field); form.append(label); fields[name] = field; fieldLabels[name] = label;
    }
    const impact = element('p', '修改将应用到所有引用项目', 'field-help'); form.append(impact);
    let localHttp;
    let updateHttp;
    let localHttpLabel;
    let hostHint;
    if (personal) {
      const label = element('label', '允许 HTTP 明文传输 Key 和代码', 'field-label');
      localHttp = element('input'); localHttp.type = 'checkbox'; label.prepend(localHttp); form.append(label);
      hostHint = element('p', '访问本机模型服务：host.docker.internal', 'field-help'); form.append(hostHint);
      localHttpLabel = label;
      updateHttp = () => {
        const codebuddy = protocol.value === 'codebuddy';
        localHttpLabel.hidden = codebuddy || !/^http:\/\//i.test(fields.baseUrl.value.trim());
        hostHint.hidden = codebuddy || !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(fields.baseUrl.value.trim());
        if (localHttpLabel.hidden) localHttp.checked = false;
      };
      fields.baseUrl.addEventListener('input', updateHttp);
    }
    const updateProtocol = () => {
      const codebuddy = protocol.value === 'codebuddy';
      regionLabel.hidden = !codebuddy;
      fieldLabels.baseUrl.hidden = codebuddy;
      fields.baseUrl.required = !codebuddy;
      fields.model.required = !codebuddy;
      fields.model.placeholder = codebuddy ? '可选，留空使用 WorkBuddy 默认模型' : '服务商提供的模型 ID';
      fieldLabels.apiKey.firstChild.textContent = codebuddy ? 'WorkBuddy API Key' : 'API Key';
      if (codebuddy) fields.baseUrl.value = '';
      updateHttp?.();
    };
    protocol.onchange = updateProtocol;
    const submit = element('button', '保存连接', 'button primary');
    const errorText = element('p', '', 'form-error');
    errorText.setAttribute('role', 'alert');
    form.append(errorText, submit);
    if (personal) {
      const check = button('测试已保存连接', 'button subtle', async () => {
        if (!editing) { errorText.textContent = '请先保存连接再测试。'; return; }
        if (!(await confirmAction({ title: '测试模型连接？', body: '测试会从开发容器向模型服务发送请求，可能产生服务商费用。', confirmLabel: '开始测试' }))) return;
        check.disabled = true; errorText.textContent = '正在从开发容器测试…';
        try { const result = await api('/api/connections/check', { type: 'model', id: editing.id, confirm: true }); errorText.textContent = `v${result.version}：${result.scope}`; }
        catch (error) { errorText.textContent = error.message; }
        finally { check.disabled = false; }
      });
      form.append(check);
    }
    let editing;
    const edit = connection => {
      editing = connection;
      protocol.value = connection?.protocol || 'responses'; protocol.disabled = Boolean(connection);
      region.value = connection?.region || 'internal';
      for (const name of ['name', 'baseUrl', 'model']) fields[name].value = connection?.[name] || '';
      fields.apiKey.value = '';
      if (localHttp) localHttp.checked = false;
      fields.apiKey.required = !connection;
      fields.apiKey.placeholder = connection ? '已保存，留空保留' : '输入 API Key';
      submit.textContent = connection ? '保存修改' : '保存连接';
      status.textContent = connection ? `${connection.name} · v${connection.version}` : '新建连接';
      impact.hidden = !connection;
      updateProtocol();
      errorText.textContent = '';
      renderList();
    };
    const renderList = () => {
      list.replaceChildren(button('新建连接', `file-location${editing ? '' : ' selected'}`, () => edit(), 'plus'));
      for (const connection of connections) list.append(button(connection.name, `file-location${editing?.id === connection.id ? ' selected' : ''}`, () => edit(connection), 'plug'));
    };
    form.onsubmit = async event => {
      event.preventDefault(); submit.disabled = true; errorText.textContent = '';
      const input = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value.trim()]));
      input.protocol = protocol.value;
      input.region = protocol.value === 'codebuddy' ? region.value : '';
      if (personal) input.confirmLocalHttp = localHttp.checked;
      if (editing) input.version = editing.version;
      fields.apiKey.value = '';
      try {
        const saved = await api(`/api/model-connections${editing ? `/${editing.id}` : ''}`, input);
        if (!page.isConnected) return;
        connections = [...connections.filter(item => item.id !== saved.id), saved];
        const selected = selector.value;
        connectionOptions(selector, connections, selected, personal);
        edit(saved);
        notify('连接已保存');
      } catch (error) { if (page.isConnected) errorText.textContent = error.message; }
      finally { submit.disabled = false; input.apiKey = ''; }
    };
    layout.append(list, form); page.append(layout);
    edit(connections.find(item => item.id === project?.modelConnectionId));
  } catch (error) { if (page.isConnected) { status.hidden = false; status.textContent = error.message; } }
}
