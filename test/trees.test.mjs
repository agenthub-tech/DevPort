import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(new URL('../client/assets/trees/manifest.json', import.meta.url)));
const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));

function readGlbJson(buffer) {
  assert.equal(buffer.readUInt32LE(0), 0x46546c67, 'GLB magic');
  assert.equal(buffer.readUInt32LE(4), 2, 'glTF version');
  assert.equal(buffer.readUInt32LE(8), buffer.length, 'GLB declared byte length');
  assert.equal(buffer.readUInt32LE(16), 0x4e4f534a, 'first chunk must be JSON');
  return JSON.parse(buffer.subarray(20, 20 + buffer.readUInt32LE(12)).toString('utf8').trim());
}

test('树木 GLB 全部为内嵌纹理的 CC0 原生模型，哈希与清单一致', async () => {
  assert.equal(manifest.license, 'CC0-1.0');
  assert.equal(manifest.commercialUse, true);
  assert.equal(manifest.attributionRequired, false);
  assert.match(manifest.credit, /Quaternius/);
  assert.deepEqual(Object.keys(manifest.assets).sort(), [
    'birch-trees.glb', 'broadleaf-trees.glb', 'maple-trees.glb', 'palm-trees.glb', 'pine-trees.glb',
  ]);
  for (const [name, asset] of Object.entries(manifest.assets)) {
    const buffer = await readFile(join(directory, name));
    const glb = readGlbJson(buffer);
    assert.equal(asset.bytes, buffer.length, `${name} 字节数`);
    assert.equal(asset.sha256, createHash('sha256').update(buffer).digest('hex'), `${name} 哈希`);
    assert.equal(glb.buffers?.length, 1, `${name} 不应引用外部二进制文件`);
    assert.equal(glb.buffers[0].uri, undefined, `${name} 必须内嵌缓冲区`);
    assert.ok(glb.images?.length >= 2 && glb.images.every(image => image.mimeType === 'image/png'), `${name} 贴图`);
    const root = glb.nodes.find(node => node.name === 'RootNode');
    assert.equal(root.children.length, asset.variants, `${name} 变体数`);
    assert.equal(asset.usedVariants.length, 2);
    assert.ok(asset.usedVariants.every(index => index >= 0 && index < asset.variants));
    const triangles = glb.meshes.flatMap(mesh => mesh.primitives).reduce((total, primitive) => total + Math.round(glb.accessors[primitive.indices].count / 3), 0);
    assert.equal(triangles, asset.triangles, `${name} 三角形数`);
  }
});

test('场景从五个 GLB 树种生成固定种植位，不保留程序化球树', async () => {
  const scene = await readFile(new URL('../client/scene.mjs', import.meta.url), 'utf8');
  assert.match(scene, /function loadTreeModels\(/);
  assert.match(scene, /treeModelUrls/);
  assert.match(scene, /treeSites/);
  assert.match(scene, /installTreeSites\(/);
  assert.match(scene, /disposeTreeResources\(/);
  assert.doesNotMatch(scene, /function tree\(/);
  for (const species of ['broadleaf', 'birch', 'maple', 'palm', 'pine']) {
    assert.match(scene, new RegExp(`species: '${species}'`));
  }
});
