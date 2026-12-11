import { lstat, readFile } from 'node:fs/promises';
import { join, relative, sep, isAbsolute } from 'node:path';
import semver from 'semver';
import { toolchainCatalog } from './toolchain-catalog.mjs';

const languages = ['node', 'python', 'java'];
const defaults = Object.fromEntries(Object.entries(toolchainCatalog).map(([language, entry]) => [language, entry.default]));
const invalid = message => Object.assign(new Error(message), { status: 400 });

export function languageVersions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !languages.includes(key))) throw invalid('语言版本仅支持 Node.js、Python 和 Java。');
  const result = {};
  for (const language of languages) {
    const version = input[language];
    if (version === undefined || version === '') continue;
    if (typeof version !== 'string' || !/^\d{1,3}(?:\.\d{1,3}){0,2}$/.test(version)) throw invalid(`${toolchainCatalog[language].name} 版本无效，请重新选择。`);
    result[language] = version;
  }
  return result;
}

export async function repositoryReader(directory, boundary = directory) {
  const path = relative(boundary, directory);
  if (isAbsolute(path) || path.split(sep).includes('..')) throw invalid('仓库目录超出工作区。');
  let parent = boundary;
  for (const part of ['', ...path.split(sep).filter(Boolean)]) {
    if (part) parent = join(parent, part);
    const info = await lstat(parent);
    if (!info.isDirectory() || info.isSymbolicLink()) throw invalid('仓库路径必须由真实目录组成。');
  }
  const root = await lstat(directory);
  if (!root.isDirectory() || root.isSymbolicLink()) throw invalid('仓库根目录必须是真实目录。');
  return async name => {
    const filename = join(directory, name);
    const info = await lstat(filename).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (!info) return null;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1048576) throw invalid(`${name} 必须是小于 1 MiB 的普通文件。`);
    return readFile(filename, 'utf8');
  };
}

export function resolveVersion(language, input) {
  if (typeof input !== 'string' || input.length > 200) return null;
  let value = input.trim().replace(/^v(?=\d)/, '');
  if (language === 'java' && value === '1.8') value = '8';
  if (/^\d{1,3}(?:\.\d{1,3}){0,2}$/.test(value)) return value;
  if (language === 'java') return null;
  if (language === 'node' && /^lts\/(\*|iron|jod|krypton)$/.test(value)) return ({ iron: '20', jod: '22', krypton: '24' })[value.slice(4)] || defaults.node;
  if (language === 'python') {
    value = value.replace(/,/g, ' ').replace(/==/g, '=');
    const compatible = value.match(/^~=\s*(\d+)\.(\d+)(?:\.(\d+))?$/);
    if (compatible) value = `>=${compatible[1]}.${compatible[2]}.${compatible[3] || 0} <${compatible[3] ? `${compatible[1]}.${Number(compatible[2]) + 1}.0` : `${Number(compatible[1]) + 1}.0.0`}`;
  }
  if (!semver.validRange(value)) return null;
  const choices = [...new Set([defaults[language], ...toolchainCatalog[language].versions])];
  for (const version of choices) if (semver.subset(`${version}.x`, value)) return version;
  for (const version of choices) {
    for (const clause of new semver.Range(value).set) {
      const minimum = semver.minVersion(`${version}.x ${clause.map(entry => entry.value).join(' ')}`);
      if (minimum && !minimum.prerelease.length && semver.satisfies(minimum, value) && semver.satisfies(minimum, `${version}.x`)) return minimum.version;
    }
  }
  return null;
}

export async function detectToolchains(read, projectVersions = {}, repositoryVersions = {}, { tolerant = false } = {}) {
  const explicit = { ...languageVersions(projectVersions), ...languageVersions(repositoryVersions) };
  const detected = {};
  const add = (language, value, source) => {
    if (detected[language] || value == null) return;
    const requested = explicit[language] || resolveVersion(language, value);
    const error = !requested ? `${source} 的 ${toolchainCatalog[language].name} 版本无法识别，请在项目设置中选择版本。` : '';
    if (error && !tolerant) throw invalid(error);
    detected[language] = { requested, source: explicit[language] ? repositoryVersions[language] ? '仓库设置' : '项目设置' : source, ...(error ? { error } : {}) };
  };
  for (const [language, filename] of [['node', '.nvmrc'], ['node', '.node-version'], ['python', '.python-version'], ['java', '.java-version']]) add(language, await read(filename), filename);
  const tools = await read('.tool-versions');
  for (const line of (tools || '').split('\n')) {
    const match = line.replace(/#.*/, '').trim().match(/^(nodejs|node|python|java)\s+(.+)$/);
    if (match) add(match[1] === 'nodejs' ? 'node' : match[1], match[2], '.tool-versions');
  }
  const packageText = await read('package.json');
  if (packageText !== null) {
    const manifest = JSON.parse(packageText);
    add('node', manifest.volta?.node ?? manifest.engines?.node ?? defaults.node, manifest.volta?.node ? 'package.json · volta' : manifest.engines?.node ? 'package.json · engines' : '默认');
  }
  const pyproject = await read('pyproject.toml');
  const pythonRequirement = pyproject?.match(/^\s*requires-python\s*=\s*["']([^"']+)["']/m)?.[1];
  if (pyproject !== null || await read('requirements.txt') !== null) add('python', pythonRequirement ?? defaults.python, pythonRequirement ? 'pyproject.toml' : '默认');
  const pom = await read('pom.xml');
  const gradle = await read('build.gradle') ?? await read('build.gradle.kts');
  if (pom !== null || gradle !== null) {
    const declared = pom?.match(/<(?:maven.compiler.release|java.version|maven.compiler.source)>\s*([^<]+)\s*<\//)?.[1] ?? gradle?.match(/JavaLanguageVersion\.of\(\s*(\d+)\s*\)/)?.[1];
    add('java', declared ?? defaults.java, declared ? pom !== null ? 'pom.xml' : 'Gradle toolchain' : '默认');
  }
  return detected;
}

export function toolSpec(language, version) {
  languageVersions({ [language]: version });
  return `${language}@${language === 'java' ? 'corretto-' : ''}${version}`;
}

export function matchingBaseNode(output, entry) {
  const version = output.trim().match(/^v(\d+\.\d+\.\d+)$/)?.[1];
  if (!version || !(version === entry.requested || version.startsWith(`${entry.requested}.`))) return null;
  const resolved = `node@${version}`;
  if (entry.resolved && entry.resolved !== resolved) return null;
  return { resolved, home: '/usr/local' };
}

export const miseEnvironment = {
  MISE_DATA_DIR: '/workspace/.toolchains',
  MISE_CACHE_DIR: '/workspace/.cache/mise',
  MISE_STATE_DIR: '/workspace/.cache/mise-state',
  XDG_CACHE_HOME: '/workspace/.cache',
  MISE_CONFIG_DIR: '/opt/devport/empty',
  MISE_SYSTEM_CONFIG_DIR: '/opt/devport/empty',
  MISE_IGNORED_CONFIG_PATHS: '/workspace:/home',
  MISE_CEILING_PATHS: '/opt',
  MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS: '',
  MISE_AUTO_INSTALL: 'false',
  MISE_NODE_COMPILE: 'false',
  MISE_PYTHON_COMPILE: 'false',
};
