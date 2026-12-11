import { build } from 'esbuild';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const staging = 'public/assets.next';
await rm(staging, { recursive: true, force: true });
const result = await build({
  entryPoints: { studio: 'client/app.mjs' },
  outdir: staging, bundle: true, minify: true, format: 'esm',
  splitting: true, target: ['es2022'], metafile: true, legalComments: 'eof',
  loader: { '.glb': 'file' },
  entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', logLevel: 'warning',
});
const files = await Promise.all(Object.keys(result.metafile.outputs).map(async path => {
  const contents = await readFile(path);
  return { path: path.replace(/^public\/assets\.next/, 'public/assets'), bytes: contents.length, gzipBytes: gzipSync(contents).length };
}));
const outputs = Object.entries(result.metafile.outputs);
const [entryPath, entry] = outputs.find(([, output]) => output.entryPoint === 'client/app.mjs');
const html = Buffer.from((await readFile('public/index.html', 'utf8'))
  .replace(/\/assets\/studio(?:-[\w-]+)?\.js/g, entryPath.replace(/^public\/assets\.next/, '/assets'))
  .replace(/\/assets\/studio(?:-[\w-]+)?\.css/g, entry.cssBundle.replace(/^public\/assets\.next/, '/assets')));
await rm('public/assets', { recursive: true, force: true });
await rename(staging, 'public/assets');
await writeFile('public/index.html', html);
const report = { generatedAt: new Date().toISOString(), files, totalGzipBytes: files.reduce((total, file) => total + file.gzipBytes, gzipSync(html).length), htmlGzipBytes: gzipSync(html).length };
await mkdir('.data/reports', { recursive: true });
await writeFile('.data/reports/studio-build.json', JSON.stringify(report, null, 2));
console.log(`Studio: ${files.length} assets, ${(report.totalGzipBytes / 1024).toFixed(1)} KiB gzip including HTML`);
