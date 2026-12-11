import { element, button } from './ui.mjs';
import { runtimeFields } from './environment.mjs';
import { commandArguments } from './model.mjs';

export function repositoryName(url, used = []) {
  try {
    const pathname = new URL(url).pathname;
    if (!pathname.split('/').filter(Boolean).length) return '';
    const name = decodeURIComponent(pathname.split('/').filter(Boolean).at(-1)).replace(/\.git$/i, '').replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^[^a-zA-Z0-9]+/, '').slice(0, 60) || 'repository';
    let candidate = name;
    let suffix = 2;
    while (used.includes(candidate)) candidate = `${name}-${suffix++}`;
    return candidate;
  } catch { return ''; }
}

export function matchingCredentials(url, credentials) {
  try { const origin = new URL(url).origin; return credentials.filter(entry => entry.origin === origin); }
  catch { return []; }
}

export function branchChoices(data, selected = '') {
  return [{ value: '', label: data?.defaultBranch ? `默认分支 · ${data.defaultBranch}` : '默认分支' }, ...(selected && !data?.branches.includes(selected) ? [{ value: selected, label: `${selected} · 当前配置` }] : []), ...(data?.branches || []).map(branch => ({ value: branch, label: branch }))];
}

export function branchSource(api, changed) {
  let generation = 0;
  let previous = '';
  let pending;
  return {
    load(input, force = false) {
      const key = JSON.stringify(input);
      if (!force && previous === key) return pending;
      previous = key;
      const current = ++generation;
      changed({ loading: true });
      pending = Promise.resolve().then(() => api('/api/repositories/branches', { ...input, ...(force ? { refresh: true } : {}) })).then(data => {
        if (generation === current) changed({ data, loading: false });
      }, error => { if (generation === current) changed({ error: error.message, loading: false }); });
      return pending;
    },
    clear() { generation += 1; previous = ''; pending = undefined; },
  };
}

export function repositoryEditor({ api, repository = {}, toolchains = {}, credentials = [], personal = true, lookup = personal, usedNames = () => [], onName = () => {}, onRemove }) {
  const row = element('fieldset', undefined, 'repository-editor');
  const heading = element('div', undefined, 'repository-heading');
  const title = element('strong', repository.name || '代码库');
  heading.append(title, button('移除', 'button subtle small', () => onRemove?.(row), 'close')); row.append(heading);
  const field = (target, label, value = '', type = 'text') => {
    const caption = element('label', label, 'field-label');
    const input = element('input', undefined, 'input'); input.type = type; input.value = value; input.autocomplete = 'off';
    caption.append(input); target.append(caption); return input;
  };
  const url = field(row, '仓库地址', repository.url, 'url'); url.required = true; url.placeholder = 'https://github.com/team/repository.git';
  const credentialLabel = element('label', 'Git 凭证', 'field-label');
  const git = element('select', undefined, 'input'); git.setAttribute('aria-label', 'Git 凭证'); credentialLabel.append(git); row.append(credentialLabel);
  const picker = element('div', undefined, 'branch-picker');
  const label = element('label', '分支', 'field-label');
  const branch = element('select', undefined, 'input'); branch.setAttribute('aria-label', '分支'); label.append(branch);
  const refresh = button('刷新', 'button subtle', () => load(true)); refresh.setAttribute('aria-label', '刷新分支');
  picker.append(label, refresh); row.append(picker);
  const status = element('p', '', 'field-help repository-status'); status.setAttribute('role', 'status'); row.append(status);
  const advanced = element('details', undefined, 'repository-advanced'); advanced.append(element('summary', '更多选项'));
  const directory = field(advanced, '目录名称', repository.name); directory.required = true; directory.pattern = '[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}'; directory.maxLength = 64;
  const test = field(advanced, '测试命令', (repository.testCommand || []).map(argument => JSON.stringify(argument)).join(' ')); test.placeholder = '自动识别';
  const versions = element('details'); versions.append(element('summary', '语言版本'));
  const readVersions = runtimeFields(versions, repository.runtimes, { inherited: true, detected: toolchains }); advanced.append(versions); row.append(advanced);
  let current = repository.branch || '';
  let directoryEdited = Boolean(repository.name);
  let credentialEdited = Boolean(repository.url || repository.gitConnectionId);
  let credentialChoice = repository.gitConnectionId || '';
  let credentialOrigin;
  let lastUrl = url.value;
  let timer;
  let disposed = false;
  const valid = () => { try { const value = new URL(url.value.trim()); return value.protocol === 'https:' && !value.username && !value.password && !value.search && !value.hash; } catch { return false; } };
  const choices = data => {
    branch.replaceChildren(...branchChoices(data, current).map(entry => { const option = element('option', entry.label); option.value = entry.value; return option; }));
    branch.value = current;
  };
  const source = branchSource(api, state => {
    if (disposed) return;
    if (state.data) choices(state.data);
    branch.disabled = state.loading || !valid();
    refresh.disabled = state.loading || !valid();
    status.textContent = state.loading ? '读取分支…' : state.error || (state.data?.branches.length === 0 ? '仓库暂无分支' : '');
    status.classList.toggle('form-error', Boolean(state.error));
    row.setAttribute('aria-busy', String(state.loading));
  });
  const updateCredentials = entries => {
    credentials = entries;
    if (!valid()) { credentialLabel.hidden = true; return; }
    const matching = matchingCredentials(url.value.trim(), credentials);
    const selected = credentialEdited ? credentialChoice : matching.length === 1 ? matching[0].id : '';
    const unavailable = credentialEdited && selected && !matching.some(entry => entry.id === selected);
    git.replaceChildren(...[{ id: '', name: '公开访问' }, ...matching, ...(unavailable ? [{ id: selected, name: '原凭证不可用' }] : [])].map(entry => { const option = element('option', entry.name); option.value = entry.id; return option; }));
    git.value = selected;
    credentialChoice = git.value;
    credentialLabel.hidden = !personal || !matching.length && !unavailable;
  };
  const load = (force = false) => {
    clearTimeout(timer);
    if (disposed || !lookup || !valid()) return;
    return source.load({ url: url.value.trim(), ...(git.value ? { gitConnectionId: git.value } : {}) }, force);
  };
  const update = () => {
    versions.hidden = !Object.keys(toolchains).length || url.value.trim() !== repository.url;
    if (lastUrl !== url.value) { source.clear(); lastUrl = url.value; current = ''; choices(); status.textContent = ''; row.setAttribute('aria-busy', 'false'); }
    if (valid()) {
      const origin = new URL(url.value.trim()).origin;
      if (credentialOrigin && credentialOrigin !== origin) { credentialEdited = false; credentialChoice = ''; }
      credentialOrigin = origin;
    }
    if (!directoryEdited) directory.value = repositoryName(url.value.trim(), usedNames(row));
    title.textContent = directory.value || '代码库'; row.setAttribute('aria-label', title.textContent); onName(directory.value);
    updateCredentials(credentials);
    branch.disabled = !valid(); refresh.disabled = !lookup || !valid();
    clearTimeout(timer); if (valid()) timer = setTimeout(() => load(), 450);
  };
  url.addEventListener('input', update);
  url.addEventListener('change', () => { update(); load(); });
  url.addEventListener('blur', () => load());
  git.addEventListener('change', () => { credentialEdited = true; credentialChoice = git.value; source.clear(); choices(); load(); });
  branch.addEventListener('change', () => { current = branch.value; });
  directory.addEventListener('input', () => { directoryEdited = true; title.textContent = directory.value || '代码库'; });
  directory.addEventListener('invalid', () => { advanced.open = true; });
  row.read = () => ({ name: directory.value.trim(), url: url.value.trim(), branch: branch.value, testCommand: commandArguments(test.value), gitConnectionId: git.value || undefined, runtimes: url.value.trim() === repository.url ? readVersions() : {} });
  row.directoryName = () => directory.value.trim();
  row.updateCredentials = entries => { updateCredentials(entries); load(); };
  row.dispose = () => { disposed = true; clearTimeout(timer); source.clear(); };
  choices(); updateCredentials(credentials); update();
  return row;
}
