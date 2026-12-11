export const toolchainCatalog = {
  node: { name: 'Node.js', default: '22', versions: ['24', '22', '20', '18'] },
  python: { name: 'Python', default: '3.12', versions: ['3.14', '3.13', '3.12', '3.11', '3.10'] },
  java: { name: 'Java', default: '21', versions: ['25', '21', '17', '11', '8'] },
};

export function versionChoices(language, current = '', detected = {}, inherited = false) {
  const automatic = inherited ? '继承项目 / 自动' : '自动';
  const versions = [...new Set([current, detected.requested, ...toolchainCatalog[language].versions].filter(Boolean))];
  return [{ value: '', label: `${automatic}${detected.requested && !current ? ` · ${detected.requested}` : ''}` }, ...versions.map(version => ({ value: version, label: version }))];
}
