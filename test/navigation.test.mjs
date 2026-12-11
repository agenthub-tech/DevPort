import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { roomPage, findProjects, projectsPerRoom } from '../client/navigation.mjs';
import { projectItems } from '../client/model.mjs';
import { stressState } from '../client/demo.mjs';

test('100 个项目分 17 个房间，边界不循环或越界', () => {
  assert.equal(projectsPerRoom, 6);
  const first = roomPage(100);
  const last = roomPage(100, 100);
  assert.deepEqual(first, { page: 0, count: 17, start: 0, previous: false, next: true });
  assert.deepEqual(last, { page: 16, count: 17, start: 96, previous: true, next: false });
  assert.equal(roomPage(100, -1).page, 0);
  assert.equal(roomPage(6, 1).next, false);
  assert.equal(roomPage(0, 20).page, 0);
});

test('搜索全部项目与代码库，结果有限且保留真实房间号', () => {
  const items = projectItems(stressState());
  assert.equal(findProjects(items).items.length, 8);
  const last = findProjects(items, ' 项目 100 ');
  assert.equal(last.total, 1);
  assert.equal(last.items[0].room, 17);
  assert.equal(last.items[0].project.name, '项目 100');
  assert.equal(findProjects(items, '不存在').items.length, 0);
  assert.equal(findProjects(items, '项目 001', 10).page, 0);
  const first = items[0];
  const cloned = { ...first, project: { ...first.project, name: '测试', repositories: [{ name: 'WebFrontend' }] } };
  assert.equal(findProjects([cloned], 'webfront').items.length, 1);
  assert.equal(findProjects(items, '项目', 12).items.length, 4);
  assert.equal(items.length, 100);
});

test('办公室有独立搜索和翻房入口，查询不调用渲染或模型', async () => {
  const app = await readFile(new URL('../client/app.mjs', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const scene = await readFile(new URL('../client/scene.mjs', import.meta.url), 'utf8');
  assert.match(html, /id="officeNavigation"[^>]+aria-label="房间导览"/);
  assert.match(app, /find\('officeNext'\).onclick = \(\) => changeRoom\(1\)/);
  assert.match(app, /find\('officeSearch'\).onclick = openFinder/);
  assert.match(app, /openSurface\('projectFinder', 'navigation'\)/);
  assert.ok(app.indexOf("if (previous.id === 'projectFinder')") < app.indexOf('if (previous.projectId &&'));
  assert.match(app, /find\('finderSearch'\).addEventListener\('input', \(\) => \{ finderPage = 0; renderFinder\(\); \}\)/);
  assert.match(scene, /const \{ journey, guide, arriveAt \} = roomTransition\(from, zone, direction, compact, \{ route \}\)/);
  assert.match(scene, /if \(arrived \|\| progress < arriveAt\) return/);
  assert.match(scene, /beginRoomGuide\(guide\)/);
  assert.match(scene, /await waitForCamera\(\)/);
});
