import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startPersonal } from './personal.mjs';
import { localAccess } from './personal-access.mjs';
import { personalDataDirectory } from './personal-directory.mjs';

export async function launchPersonal({ directory, port, mode } = {}) {
  if (process.platform !== 'win32') process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), '/usr/local/bin', '/opt/homebrew/bin', '/Applications/Docker.app/Contents/Resources/bin'])].join(':');
  const dataDir = await personalDataDirectory(directory);
  const runtimeFile = join(dataDir, 'runtime.json');
  let app;
  let url;
  let closing;
  try { url = await localAccess(dataDir); } catch {}
  if (!url) {
    app = await startPersonal({ dataDir, ...(port === undefined ? {} : { port }), ...(mode ? { mode } : {}) });
    try {
      url = app.session.relaunch(app.session.launchKey).url;
      await writeFile(runtimeFile, JSON.stringify({ url: app.url, key: app.session.launchKey }), { mode: 0o600 });
      await chmod(runtimeFile, 0o600);
    } catch (error) { await app.close(); throw error; }
  }
  return {
    url, dataDir, owned: Boolean(app),
    open: (action = 'launch') => localAccess(dataDir, action),
    close() {
      if (!closing) closing = app ? app.close().then(() => rm(runtimeFile, { force: true })) : Promise.resolve();
      return closing;
    },
  };
}
