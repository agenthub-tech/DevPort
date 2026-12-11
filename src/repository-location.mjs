import { isAbsolute } from 'node:path';

const invalid = message => Object.assign(new Error(message), { status: 400 });

export function validateRepositoryLocation(repository, config, settings) {
  if (typeof repository?.url !== 'string' || !repository.url || repository.url.length > 2000) throw invalid('无效的仓库地址');
  if (!(config.allowLocalRepos && isAbsolute(repository.url))) {
    let url;
    try { url = new URL(repository.url); } catch { throw invalid('请使用 HTTPS 仓库地址'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw invalid('仓库只支持无内嵌凭证的 HTTPS 地址');
    if (!repository.gitConnectionId && (url.hostname === 'localhost' || /^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^\[/.test(url.hostname))) throw invalid('内网仓库需先配置并选择对应的可信 Git 连接');
  }
  if (repository.gitConnectionId) {
    if (!settings) throw invalid('当前模式不支持 Git 凭证。');
    settings.gitFor(repository);
  }
}

export function validBranchName(branch) {
  return typeof branch === 'string' && branch.length <= 250 && branch !== '@' && !/^-|[\s\x00-\x1f\x7f~^:?*\[\\]|\.\.|@\{|\.$/.test(branch) && branch.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}
