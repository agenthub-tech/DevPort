import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  CAT_ANIMATIONS, CAT_BONES, CAT_CLIP_NAMES, CAT_MODEL_YAW, CAT_SCALE, catMotionFor,
} from '../client/cat.mjs';

const modelUrl = new URL('../client/assets/cat/workshop-cat.glb', import.meta.url);
const manifestUrl = new URL('../client/assets/cat/manifest.json', import.meta.url);

function readGlbJson(buffer) {
  assert.equal(buffer.readUInt32LE(0), 0x46546c67, 'GLB magic');
  assert.equal(buffer.readUInt32LE(4), 2, 'glTF version');
  assert.equal(buffer.readUInt32LE(8), buffer.length, 'GLB declared byte length');
  assert.equal(buffer.readUInt32LE(16), 0x4e4f534a, 'first chunk must be JSON');
  const jsonLength = buffer.readUInt32LE(12);
  return JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8').trim());
}

test('工作间猫模型保留 CC0 授权、原生骨架、PBR 贴图和十二段动画', async () => {
  const [buffer, manifest] = await Promise.all([readFile(modelUrl), readFile(manifestUrl, 'utf8').then(JSON.parse)]);
  const glb = readGlbJson(buffer);
  assert.equal(manifest.license, 'CC0-1.0');
  assert.equal(manifest.commercialUse, true);
  assert.equal(manifest.attributionRequired, false);
  assert.match(manifest.credit, /Vuena/);
  assert.equal(manifest.bytes, buffer.length);
  assert.equal(manifest.sha256, createHash('sha256').update(buffer).digest('hex'));
  assert.equal(glb.asset.copyright, 'Vuena - Cute Pets & Wildlife, CC0');
  assert.equal(glb.skins?.[0]?.joints?.length, 19);
  assert.deepEqual(glb.animations?.map(animation => CAT_CLIP_NAMES[animation.name.toLowerCase()]), [...CAT_ANIMATIONS]);
  assert.deepEqual(glb.images?.map(image => image.mimeType), ['image/png', 'image/png']);
  assert.equal(glb.buffers?.length, 1, '模型不应引用外部二进制文件');
  const primitives = glb.meshes.flatMap(mesh => mesh.primitives);
  assert.equal(primitives.length, 2);
  assert.ok(primitives.every(primitive => primitive.attributes.JOINTS_0 !== undefined && primitive.attributes.WEIGHTS_0 !== undefined));
});

test('猫动画名称、骨骼和场景缩放固定且覆盖完整状态', () => {
  assert.equal(CAT_SCALE, 1.35);
  assert.equal(CAT_MODEL_YAW, 0);
  assert.deepEqual([...CAT_ANIMATIONS], ['Idle', 'IdleAlt', 'Walk', 'Run', 'Jump', 'Eat', 'Sit', 'Sleep', 'Attack', 'Call', 'Hit', 'Death']);
  assert.ok(CAT_BONES.includes('Head'));
  assert.ok(CAT_BONES.includes('Jaw'));
  assert.ok(CAT_BONES.includes('Lids'));
  assert.ok(CAT_BONES.includes('Tail_2'));
  assert.equal(CAT_BONES.length, 19);
});

test('点击、等待审批、运行、失败和睡眠都映射到真实动画片段', () => {
  assert.deepEqual(catMotionFor({ meowing: true }), { name: 'Call', once: true, timeScale: 1.05 });
  assert.deepEqual(catMotionFor({ celebrating: true }), { name: 'Jump', once: true, timeScale: 1.15 });
  assert.equal(catMotionFor({ walking: true }).name, 'Walk');
  assert.equal(catMotionFor({ walking: true, mood: 'watching' }).name, 'Walk');
  assert.equal(catMotionFor({ mood: 'alert' }).name, 'Sit');
  assert.equal(catMotionFor({ mood: 'watching' }).name, 'IdleAlt');
  assert.equal(catMotionFor({ mood: 'careful' }).name, 'Idle');
  assert.equal(catMotionFor({ sleeping: true }).name, 'Sleep');
  assert.ok(catMotionFor({ sleeping: true }).timeScale < 1);
  assert.equal(catMotionFor({ mood: 'content' }).name, 'Sit');
});

test('按需渲染场景持续驱动猫骨骼，并在点击时允许重新播放 Call', async () => {
  const scene = await readFile(new URL('../client/scene.mjs', import.meta.url), 'utf8');
  assert.match(scene, /function catAnimationAllowed\(\)/);
  assert.match(scene, /if \(catAnimationAllowed\(\)\) animateCat\(started\);/);
  assert.match(scene, /catAnimationAllowed\(\) \|\| ambientMotionAllowed\(\)\) \{/);
  assert.match(scene, /function beginCatRoam\(/);
  assert.match(scene, /nextCatRoamWaypoint\(\{ level: floor\.level/);
  assert.match(scene, /catMotionFor\(\{[^}]*walking,[^}]*mood: catMood/);
  assert.match(scene, /celebrating: now < catCelebrateUntil/);
  assert.match(scene, /restart: catMeowRestart && motion\.name === 'Call'/);
  assert.match(scene, /focusTarget = \{ kind, projectId, placement \};\n    if \(catRig\) catRig\.visible = false;/);
  assert.match(scene, /focusTarget = undefined;\n    if \(catRig\) catRig\.visible = true;/);
  assert.doesNotMatch(scene, /data-cat-load|data-cat-bounds/);
});
