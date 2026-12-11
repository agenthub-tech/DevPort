import { element } from './ui.mjs';
import { codingAgents } from '../src/agents/catalog.mjs';
import { toolchainCatalog, versionChoices } from '../src/toolchain-catalog.mjs';

export function agentName(project) { return codingAgents.find(agent => agent.id === project?.agent)?.name || 'Codex'; }

export function projectToolchains(repositories = {}) {
  const result = {};
  for (const language of Object.keys(toolchainCatalog)) {
    const entries = Object.values(repositories).map(tools => tools[language]).filter(Boolean);
    if (entries.length) result[language] = { requested: entries.every(entry => entry.requested === entries[0].requested) ? entries[0].requested : null };
  }
  return result;
}

export function runtimeFields(target, values = {}, { inherited = false, detected = {} } = {}) {
  const fields = {};
  for (const [name, catalog] of Object.entries(toolchainCatalog)) {
    if (!detected[name]) continue;
    const label = element('label', catalog.name, 'field-label');
    const input = element('select', undefined, 'input'); input.setAttribute('aria-label', catalog.name);
    for (const entry of versionChoices(name, values[name], detected[name], inherited)) {
      const option = element('option', entry.label); option.value = entry.value; input.append(option);
    }
    input.value = values[name] || '';
    label.append(input); target.append(label); fields[name] = input;
    if (detected[name].error) target.append(element('p', detected[name].error, 'form-error'));
  }
  target.hidden = !Object.keys(fields).length;
  return () => {
    const result = { ...values };
    for (const [name, input] of Object.entries(fields)) { if (input.value) result[name] = input.value; else delete result[name]; }
    return result;
  };
}

export function agentField(target, selected = 'codex') {
  const label = element('label', '编码工具', 'field-label');
  const select = element('select', undefined, 'input');
  for (const agent of codingAgents) { const option = element('option', agent.name); option.value = agent.id; select.append(option); }
  select.value = selected;
  label.append(select); target.append(label);
  return select;
}

export function agentConnections(connections, agentId = 'codex') {
  const agent = codingAgents.find(candidate => candidate.id === agentId);
  return connections.filter(connection => agent?.connections.includes(connection.protocol || 'responses'));
}
