import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { createGpuTimer } from '../client/gpu-timer.mjs';
import { tileGeometry, surfaceTiles } from '../client/surface-atlas.mjs';

function fakeContext() {
  const context = {
    QUERY_RESULT_AVAILABLE: 'available', QUERY_RESULT: 'result',
    extension: { TIME_ELAPSED_EXT: 'elapsed', GPU_DISJOINT_EXT: 'disjoint' },
    queries: [], deleted: [], active: undefined, disjoint: false,
    getExtension() { return this.extension; },
    createQuery() { const query = { available: false, result: 3_000_000 }; this.queries.push(query); return query; },
    beginQuery(type, query) { assert.equal(this.active, undefined); this.active = query; },
    endQuery() { this.active = undefined; },
    getParameter() { return this.disjoint; },
    getQueryParameter(query, key) { if (key === 'result') assert.equal(query.available, true); return query[key]; },
    deleteQuery(query) { this.deleted.push(query); },
  };
  return context;
}

test('GPU 计时只在诊断中启用，不阻塞等待 GPU 结果', () => {
  const context = fakeContext();
  const timer = createGpuTimer(context);
  timer.begin(); timer.end();
  assert.equal(context.queries.length, 0);
  timer.start(); timer.begin(); timer.end();
  assert.equal(timer.finish().samples, 0);
  context.queries[0].available = true;
  const result = timer.finish();
  assert.equal(result.samples, 1);
  assert.equal(result.p95Ms, 3);
  assert.equal(context.deleted.length, 1);
  timer.dispose();
});

test('GPU 查询队列有上限，退出或重启诊断会释放未完成查询', () => {
  const context = fakeContext();
  const timer = createGpuTimer(context);
  timer.start();
  for (let index = 0; index < 100; index += 1) { timer.begin(); timer.end(); }
  assert.equal(context.queries.length, 8);
  timer.start();
  assert.equal(context.deleted.length, 8);
  timer.begin();
  timer.dispose();
  assert.equal(context.active, undefined);
  assert.equal(context.deleted.length, 9);
});

test('GPU 时钟失效的样本全部丢弃，不支持扩展时不伪造数值', () => {
  const context = fakeContext();
  const timer = createGpuTimer(context);
  timer.start(); timer.begin(); timer.end();
  context.disjoint = true;
  const result = timer.finish();
  assert.equal(result.samples, 0);
  assert.equal(result.discarded, 1);
  assert.equal(result.p95Ms, null);
  context.extension = null;
  const unavailable = createGpuTimer(context);
  unavailable.start(); unavailable.begin(); unavailable.end();
  assert.equal(unavailable.finish().supported, false);
  unavailable.dispose(); timer.dispose();
});

test('设备图集 UV 带内缩边界，四种细节各仅两个三角形', () => {
  for (const [column, row] of Object.values(surfaceTiles)) {
    const geometry = tileGeometry(column, row);
    assert.equal(geometry.index.count, 6);
    const coordinates = geometry.attributes.uv;
    for (let index = 0; index < coordinates.count; index += 1) {
      assert.ok(coordinates.getX(index) > column * .5);
      assert.ok(coordinates.getX(index) < (column + 1) * .5);
      assert.ok(coordinates.getY(index) > (1 - row) * .5);
      assert.ok(coordinates.getY(index) < (2 - row) * .5);
    }
    geometry.dispose();
  }
});

test('首页引用带内容指纹的脚本与样式，升级不复用旧版本缓存', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const extension of ['js', 'css']) {
    const match = html.match(new RegExp(`/assets/studio-[A-Z0-9]+\\.${extension}`));
    assert.ok(match, `${extension} should use a content hash`);
    await access(new URL(`../public${match[0]}`, import.meta.url));
  }
});

test('转场阅读面退出布局与合成，不保留常驻 will-change 图层', async () => {
  const css = await readFile(new URL('../client/studio.css', import.meta.url), 'utf8');
  const transitRule = css.match(/\.world-surface\.in-transit\{([^}]+)\}/)?.[1];
  assert.match(transitRule, /display:none!important/);
  const surfaceRules = [...css.matchAll(/(?:^|\n)\.world-surface\{([^}]+)\}/g)];
  assert.match(surfaceRules.at(-1)[1], /will-change:auto/);
  assert.match(surfaceRules.at(-1)[1], /contain:layout paint style/);
});

test('响应式缩放跳过动态椅子、猫和归档遮布等非实例工位节点', async () => {
  const scene = await readFile(new URL('../client/scene.mjs', import.meta.url), 'utf8');
  assert.match(scene, /if \(!mesh\.userData\.entities\) continue;/);
  assert.match(scene, /let projectSlotsBuilt = false;/);
  assert.match(scene, /if \(!projectSlotsBuilt\) \{/);
  assert.doesNotMatch(scene, /cat-preview|cat-guide-debug|__devportCatDebug/, '不应保留模型预览或导览诊断开关');
});

test('纸飞机风铃每帧更新，空闲时不会靠环境事件偶然推进', async () => {
  const scene = await readFile(new URL('../client/scene.mjs', import.meta.url), 'utf8');
  assert.match(scene, /if \(ambientMotionAllowed\(\)\) animateMobile\(timestamp\);/);
  assert.match(scene, /catAnimationAllowed\(\) \|\| ambientMotionAllowed\(\)/);
  assert.match(scene, /mobile\.position\.set\(\s*mobileBase\.x \+ pose\.swayX/);
  assert.match(scene, /entry\.thread\.quaternion\.setFromUnitVectors/);
  assert.match(scene, /basePosition\.x \+ motion\.driftX/);
});
