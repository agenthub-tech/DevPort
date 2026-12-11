export function installationConnections(settings, project, repository) {
  const selected = settings.gitFor(repository);
  const unique = entries => {
    const connections = new Map();
    const ambiguous = new Set();
    for (const connection of entries.filter(Boolean)) {
      if (connections.has(connection.origin) && connections.get(connection.origin).id !== connection.id) ambiguous.add(connection.origin);
      connections.set(connection.origin, connection);
    }
    for (const origin of ambiguous) connections.delete(origin);
    return connections;
  };
  const connections = unique(settings.value?.git || []);
  for (const [origin, connection] of unique(project.repositories.map(entry => settings.gitFor(entry)))) connections.set(origin, connection);
  if (selected) connections.set(selected.origin, selected);
  return [...connections.values()].map(({ origin, username, token }) => ({ origin, username, token }));
}

export function installationGitEnvironment(connections) {
  const config = [
    ['credential.helper', ''],
    ['credential.helper', '!/usr/local/bin/node /opt/devport/git-credential.mjs'],
    ['credential.interactive', 'false'],
    ['credential.useHttpPath', 'true'],
    ['core.askPass', '/bin/false'],
    ['core.hooksPath', '/dev/null'],
    ['http.followRedirects', 'false'],
    ['http.lowSpeedLimit', '1'],
    ['http.lowSpeedTime', '30'],
  ];
  const hosts = new Map();
  for (const connection of connections) {
    const host = new URL(connection.origin).hostname;
    if (!hosts.has(host)) hosts.set(host, []);
    hosts.get(host).push(connection.origin);
  }
  for (const [host, origins] of hosts) if (origins.length === 1) {
    for (const prefix of [`git@${host}:`, `ssh://git@${host}/`, `ssh://git@${host}:22/`]) config.push([`url.${origins[0]}/.insteadOf`, prefix]);
  }
  return {
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GIT_ASKPASS: '/bin/false', SSH_ASKPASS: '/bin/false',
    GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oConnectTimeout=10',
    DEVPORT_GIT_CREDENTIALS: JSON.stringify(connections), GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(config.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]])),
  };
}

export function installationFailure(error) {
  if (/Authentication failed|Git 凭证不可用|could not read (?:Username|Password)|terminal prompts disabled|HTTP Basic: Access denied|fatal:.*(?:401|403)/i.test(error.message)) return `Git 依赖认证失败。请在公共设置中检查该主机的 Git 凭证及依赖仓库读取权限；同主机多个凭证时请明确选择。\n${error.message}`;
  if (/Permission denied \(publickey\)|Host key verification failed|cannot run ssh|ssh: (?:not found|No such file)|ssh.*connect to host/i.test(error.message)) return `SSH 依赖未能认证。常见 git@主机地址可复用对应主机的 HTTPS 凭证；纯 SSH、非标准端口或独立 SSH 密钥暂不支持，请使用该服务的 HTTPS 依赖地址。\n${error.message}`;
  return error.message;
}

export function containerFailure(error) {
  return /zombie and can not be killed/i.test(error.message) ? new Error('容器进程无法回收，请重启 Docker Desktop 后再“重试准备”。工作区代码会保留。', { cause: error }) : error;
}
