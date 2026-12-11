import test from 'node:test';
import assert from 'node:assert/strict';
import { deskPositions, surfacePlacement, fitSurface, workshopFloors, workshopLevel } from '../client/spatial.mjs';

test('项目电脑屏幕锚定真实工位和加大的显示器', () => {
  for (let index = 0; index < 6; index += 1) {
    const [horizontal, depth] = deskPositions[index];
    const monitor = surfacePlacement('monitor', index);
    assert.equal(monitor.center[0], horizontal - .18);
    assert.equal(monitor.center[2], depth - .263);
    assert.equal(monitor.center[1], 1.87);
    assert.deepEqual(monitor.size, [1.74, 1.05]);
    assert.ok(monitor.offset[2] > monitor.offset[1]);
  }
});

test('接待台和安装单不受项目数量与选中槽位影响', () => {
  for (const kind of ['reception', 'installation', 'navigation']) {
    assert.deepEqual(surfacePlacement(kind, 0), surfacePlacement(kind, 5));
    assert.deepEqual(surfacePlacement(kind, -1), surfacePlacement(kind, 0));
  }
});

test('阅读面适配桌面和竖屏，保留返回导航与空间边缘', () => {
  for (const [width, height] of [[1440, 900], [789, 1004], [390, 844], [844, 390]]) {
    for (const kind of ['monitor', 'reception', 'installation', 'navigation']) {
      const placement = surfacePlacement(kind, 0, width < 600);
      const fitted = fitSurface(placement.size, width, height);
      assert.ok(fitted.width <= width - 35);
      assert.ok(fitted.height <= height - 159);
      assert.ok(fitted.width > 0 && fitted.height > 0);
      assert.ok(Math.abs(fitted.width / fitted.height - placement.size[0] / placement.size[1]) < .01);
    }
  }
  const portrait = surfacePlacement('monitor', 0, true);
  assert.ok(portrait.size[1] > portrait.size[0]);
  const landscape = surfacePlacement('monitor');
  assert.ok(Math.abs((portrait.center[1] - portrait.size[1] / 2) - (landscape.center[1] - landscape.size[1] / 2)) < .001);
});

test('工坊按稳定层高向上生长，每层共享同一套工位锚点', () => {
  assert.deepEqual(workshopLevel(1), { level: 1, y: 0, height: workshopFloors.baseHeight, theme: 0 });
  assert.equal(workshopLevel(2).y, workshopFloors.firstUpper);
  assert.ok(Math.abs(workshopLevel(3).y - workshopLevel(2).y - workshopFloors.spacing) < 1e-9);
  assert.ok(Math.abs(workshopLevel(18).y - workshopLevel(17).y - workshopFloors.spacing) < 1e-9);
  assert.equal(workshopLevel(7).theme, workshopLevel(1).theme);
  assert.equal(workshopLevel(0).level, 1);
  assert.equal(workshopLevel(2.4).level, 2);
  for (let zone = 1; zone <= 17; zone += 1) {
    const level = workshopLevel(zone);
    assert.ok(Number.isFinite(level.y));
    assert.ok(level.height >= workshopFloors.spacing || zone === 1);
  }
});
