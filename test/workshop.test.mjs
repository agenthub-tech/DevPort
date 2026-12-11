import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KONAMI_SEQUENCE, workshopCamera, workshopAtmosphere, workshopDaylight, workshopLighting,
  deskPresence, catStation, ambientCue, recordCompletedTasks, workshopGrowth, roomTransition, searchJourney,
  konamiProgress, workshopMood, workshopMoodAccent, changedTones, effectsAllowed,
  ROOM_GUIDE_ROUTES, pickRoomGuideRoute, sampleRoomGuide, placeLabelAroundObstacle,
  CAT_ROAM_WAYPOINTS, catRoamWaypoint, nearestCatRoamWaypoint, nextCatRoamWaypoint,
} from '../client/workshop.mjs';
import { workshopLevel } from '../client/spatial.mjs';
import { sampleCameraJourney } from '../client/motion.mjs';

test('三个工坊机位都保留有限坐标，并在翻房时产生真实的视角变化', () => {
  const poses = [1, 2, 3].map(zone => workshopCamera(zone, 'overview'));
  for (const pose of poses) {
    assert.equal(pose.target.length, 3);
    assert.equal(pose.offset.length, 3);
    assert.ok(pose.target.every(Number.isFinite));
    assert.ok(pose.offset.every(Number.isFinite));
    assert.ok(pose.zoom > 0);
  }
  assert.notDeepEqual(poses[0].target, poses[1].target);
  assert.notDeepEqual(poses[1].offset, poses[2].offset);
  assert.equal(workshopCamera(4, 'overview').target[0], poses[0].target[0]);
  assert.ok(workshopCamera(2, 'office').zoom > workshopCamera(2, 'overview').zoom);
  assert.ok(workshopCamera(2, 'overview', true).zoom > 2);
  assert.ok(workshopCamera(7, 'office').zoom < workshopCamera(1, 'office').zoom);
  assert.ok(workshopCamera(7, 'office').target[1] > workshopCamera(2, 'office').target[1]);
});

test('Konami 序列只在完整输入后解锁，错误输入会重新匹配开头', () => {
  let progress = 0;
  for (const key of KONAMI_SEQUENCE.slice(0, -1)) progress = konamiProgress(progress, key);
  assert.equal(progress, KONAMI_SEQUENCE.length - 1);
  assert.equal(konamiProgress(progress, 'ArrowLeft'), 0);
  assert.equal(konamiProgress(2, 'ArrowUp'), 1);
  assert.equal(konamiProgress(0, 'ArrowDown'), 0);
  assert.equal(konamiProgress(KONAMI_SEQUENCE.length - 1, KONAMI_SEQUENCE.at(-1)), KONAMI_SEQUENCE.length);
});

test('猫的情绪优先级由真实任务状态决定，不伪造额外消息', () => {
  assert.equal(workshopMood([]), 'idle');
  assert.equal(workshopMood([{ tone: 'busy' }, { tone: 'ready' }]), 'watching');
  assert.equal(workshopMood([{ tone: 'error' }, { tone: 'busy' }]), 'careful');
  assert.equal(workshopMood([{ tone: 'attention' }, { tone: 'error' }]), 'alert');
});

test('三个分区各有独立的真实光照氛围，状态色保持低饱和且覆盖全部情绪', () => {
  const scenes = [1, 2, 3].map(zone => workshopAtmosphere(zone));
  assert.deepEqual(scenes.map(scene => scene.name), ['daylight', 'worklight', 'lamplight']);
  for (const scene of scenes) {
    for (const key of ['sky', 'ground', 'sun', 'fill', 'skyIntensity', 'sunIntensity', 'fillIntensity', 'warmth', 'exposure']) assert.ok(Number.isFinite(scene[key]), key);
  }
  assert.equal(workshopAtmosphere(4).name, scenes[0].name);
  for (const mood of ['alert', 'careful', 'watching', 'content', 'idle']) assert.match(workshopMoodAccent(mood).toString(16), /^[0-9a-f]{6}$/);
  assert.equal(workshopMoodAccent('unknown'), workshopMoodAccent('idle'));
});

test('状态变化只对上一次已经存在的项目发出一次脉冲', () => {
  const previous = new Map([['one', 'busy'], ['two', 'ready']]);
  assert.deepEqual(changedTones(previous, [
    { project: { id: 'one' }, tone: 'ready' },
    { project: { id: 'two' }, tone: 'ready' },
    { project: { id: 'new' }, tone: 'error' },
  ]), [{ id: 'one', index: 0, before: 'busy', after: 'ready' }]);
});

test('后台、轻量模式、减少动态效果和性能采样都会停止环境动画', () => {
  const defaults = { visible: true, hidden: false, reducedMotion: false, paused: false };
  assert.equal(effectsAllowed(defaults), true);
  for (const flags of [{ visible: false }, { hidden: true }, { reducedMotion: true }, { paused: true }]) {
    assert.equal(effectsAllowed({ ...defaults, ...flags }), false);
  }
});

test('天光按本地时间变化，周五傍晚只产生一次金色斜阳条件', () => {
  const dawn = workshopDaylight(new Date(2026, 11, 4, 7, 0));
  const day = workshopDaylight(new Date(2026, 11, 4, 12, 0));
  const night = workshopDaylight(new Date(2026, 11, 4, 22, 0));
  assert.equal(dawn.id, 'dawn');
  assert.equal(day.id, 'day');
  assert.equal(night.id, 'night');
  const golden = workshopLighting(1, new Date(2026, 11, 4, 18, 18));
  assert.equal(golden.golden, true);
  assert.equal(golden.name, 'daylight-dusk');
  assert.equal(golden.sun, 0xffa85b);
  assert.ok(golden.warmth > workshopLighting(1, new Date(2026, 11, 4, 12, 0)).warmth);
  assert.equal(workshopLighting(2, new Date(2026, 11, 4, 22, 0)).name, 'worklight-night');
});

test('工位 Presence 区分脚手架、真实运行、审批、失败和归档', () => {
  assert.deepEqual(deskPresence(), { occupied: false, ready: false, state: 'empty', tone: 'muted' });
  assert.equal(deskPresence({ project: { id: 'growing' }, workspace: { status: 'provisioning' }, tone: 'busy' }).state, 'growing');
  const ready = tone => deskPresence({ project: { id: tone }, workspace: { status: 'ready' }, tone });
  assert.equal(ready('busy').state, 'running');
  assert.equal(ready('attention').state, 'attention');
  assert.equal(ready('error').state, 'error');
  assert.equal(ready('ready').state, 'ready');
  assert.equal(ready('muted').state, 'idle');
  assert.deepEqual(deskPresence({ project: { id: 'old', archived: true }, workspace: { status: 'ready' }, tone: 'muted' }), { occupied: true, ready: true, state: 'archived', tone: 'muted' });
});

test('猫的位置跟随楼层与真实状态，不越过当前工坊', () => {
  const first = catStation({ mode: 'watching', index: 0, level: 1 });
  const third = catStation({ mode: 'watching', index: 0, level: 3 });
  assert.ok(third.position[1] > first.position[1] + 5);
  assert.notDeepEqual(catStation({ mode: 'alert', index: 0, level: 1 }).position, catStation({ mode: 'watching', index: 0, level: 1 }).position);
  assert.equal(catStation({ mode: 'careful', level: 1 }).hidden, true);
  assert.ok(catStation({ mode: 'content', level: 2 }).position[1] > catStation({ mode: 'idle', level: 1 }).position[1]);
});

test('猫的巡游节点都位于工位间的安全通道，并能沿连通路径自主选路', () => {
  const desks = [[-5.35, .8], [-.7, .8], [3.95, .8], [-5.35, 4.15], [-.7, 4.15], [3.95, 4.15]];
  CAT_ROAM_WAYPOINTS.forEach((waypoint, index) => {
    const [horizontal, depth] = waypoint.point;
    assert.ok(horizontal > -8.8 && horizontal < 8.8, waypoint.id);
    assert.ok(depth > -6.2 && depth < 6.4, waypoint.id);
    for (const [deskX, deskZ] of desks) {
      assert.ok(Math.abs(horizontal - deskX) > 1.9 || Math.abs(depth - deskZ) > 1, `${waypoint.id} 不应穿过工位`);
    }
    for (const link of waypoint.links) {
      assert.ok(link >= 0 && link < CAT_ROAM_WAYPOINTS.length);
      assert.ok(CAT_ROAM_WAYPOINTS[link].links.includes(index), `${waypoint.id} 与 ${link} 应双向连通`);
    }
  });

  const ground = catRoamWaypoint({ level: 1, index: 5 });
  const upper = catRoamWaypoint({ level: 3, index: 5 });
  assert.equal(ground.position[1], .1);
  assert.ok(upper.position[1] > ground.position[1] + 5);
  assert.equal(nearestCatRoamWaypoint({ level: 1, position: [4.9, .1, 2.8] }).index, 9);
  assert.equal(nextCatRoamWaypoint({ level: 1, index: 4, previous: 1, random: () => 0 }).index, 5);
  assert.equal(nextCatRoamWaypoint({ level: 1, index: 4, previous: 1, random: () => .99 }).index, 6);
});

test('项目标签遇到猫时让位，并避开屏幕边界和其他标签', () => {
  const obstacle = { left: 430, right: 490, top: 410, bottom: 480 };
  const viewport = { left: 32, right: 900, top: 60, bottom: 720 };
  const direct = placeLabelAroundObstacle({ x: 460, y: 470, width: 82, height: 49, obstacle, viewport });
  assert.equal(direct.displaced, true);
  assert.ok(direct.rect.top >= obstacle.bottom + 8 || direct.rect.bottom <= obstacle.top - 8 || direct.rect.left >= obstacle.right + 8 || direct.rect.right <= obstacle.left - 8);
  const occupied = [{ left: 370, right: 454, top: 353, bottom: 402 }];
  const placed = placeLabelAroundObstacle({ x: 460, y: 470, width: 82, height: 49, obstacle, viewport, occupied });
  assert.equal(placed.displaced, true);
  assert.ok(placed.rect.top >= occupied[0].bottom + 8 || placed.rect.bottom <= occupied[0].top - 8 || placed.rect.left >= occupied[0].right + 8 || placed.rect.right <= occupied[0].left - 8);
  assert.deepEqual(placeLabelAroundObstacle({ x: 100, y: 200, width: 82, height: 49, obstacle, viewport }), { x: 100, y: 200, displaced: false });
});

test('空闲提示互斥，先推铅笔再睡觉，鼠标交互后可以重新触发', () => {
  const base = { lastInteraction: 1000, active: null };
  assert.equal(ambientCue({ ...base, now: 90999 }), 'idle-pulse');
  assert.equal(ambientCue({ ...base, now: 91000 }), 'pencil');
  assert.equal(ambientCue({ ...base, now: 91000, pencilShown: true }), 'idle-pulse');
  assert.equal(ambientCue({ ...base, now: 121000 }), 'sleep');
  assert.equal(ambientCue({ ...base, now: 121000, sleeping: true }), 'idle-pulse');
  assert.equal(ambientCue({ ...base, now: 121000, sleeping: true, busy: true }), 'work-pulse');
  assert.equal(ambientCue({ ...base, now: 95000, busy: true }), 'pencil');
  assert.equal(ambientCue({ ...base, now: 5000, active: { until: 6000 } }), null);
});

test('完成记录去重、保留最近任务，并驱动植物和材料墙生长', () => {
  const items = [
    { project: { id: 'a' }, task: { id: 'task-1', status: 'completed' } },
    { project: { id: 'a' }, task: { id: 'task-1', status: 'completed' } },
    { project: { id: 'b' }, task: { id: 'task-2', status: 'completed' } },
    { project: { id: 'b' }, task: { id: 'task-3', status: 'running' } },
  ];
  const first = recordCompletedTasks({}, items);
  assert.deepEqual(first.added, [{ projectId: 'a', taskId: 'task-1' }, { projectId: 'b', taskId: 'task-2' }]);
  assert.equal(first.total, 2);
  const again = recordCompletedTasks(first.ledger, items);
  assert.equal(again.added.length, 0);
  assert.equal(again.total, 2);
  const full = recordCompletedTasks({ a: Array.from({ length: 20 }, (_, index) => `old-${index}`) }, [{ project: { id: 'a' }, task: { id: 'new', status: 'completed' } }]);
  assert.equal(full.ledger.a.length, 20);
  assert.equal(full.ledger.a.at(-1), 'new');
  assert.deepEqual(workshopGrowth(0), { leaves: 0, blooms: 0, milestones: 0 });
  assert.deepEqual(workshopGrowth(8), { leaves: 8, blooms: 1, milestones: 8 });
  assert.deepEqual(workshopGrowth(20), { leaves: 12, blooms: 4, milestones: 12 });
});

test('换房由猫或纸飞机沿真实建筑路线引导，而不是翻页', () => {
  const from = { target: [0, 1.48, 1.22], offset: [18.5, 11.6, 25], zoom: 1.2 };
  assert.deepEqual(ROOM_GUIDE_ROUTES, ['cat-stairs', 'cat-facade', 'cat-pipes', 'paper-plane']);
  assert.equal(pickRoomGuideRoute(0), 'cat-stairs');
  assert.equal(pickRoomGuideRoute(5), 'cat-facade');
  for (const route of ROOM_GUIDE_ROUTES) {
    const result = roomTransition(from, 2, 1, false, { route });
    assert.equal(result.destinationZone, 3);
    assert.equal(result.guide.route, route);
    assert.equal(result.guide.strides, route === 'paper-plane' ? 0 : { 'cat-stairs': 15, 'cat-facade': 14, 'cat-pipes': 16 }[route]);
    assert.equal(result.arriveAt, route === 'paper-plane' ? .76 : route === 'cat-facade' ? .79 : .78);
    assert.ok(result.journey.duration >= 2300);
    assert.equal(result.guide.cameraMode, 'spline-closeup');
    assert.ok(route === 'paper-plane' || result.guide.zoom >= 4.7, '猫咪跟拍应保持特写景别');
    assert.ok(result.journey.stops.length >= 48);
    assert.ok(Math.max(...result.journey.stops.map(stop => stop.zoom)) > 2.9);
    for (let index = 1; index < result.guide.points.length; index += 1) assert.ok(result.guide.points[index].at > result.guide.points[index - 1].at);
    for (const progress of [0, .14, .44, .72, .9, 1]) {
      const pose = sampleRoomGuide(result.guide, progress);
      assert.equal(pose.position.length, 3);
      assert.ok(pose.position.every(Number.isFinite));
      assert.ok(Number.isFinite(pose.yaw) && Number.isFinite(pose.pitch) && Number.isFinite(pose.bank) && Number.isFinite(pose.speed));
    }
    assert.deepEqual(sampleRoomGuide(result.guide, 0).position, result.guide.points[0].position);
    assert.deepEqual(sampleRoomGuide(result.guide, 1).position, result.guide.points.at(-1).position);
    assert.deepEqual(result.journey.stops.at(-1), { at: 1, ...workshopCamera(3, 'office') });
  }
  assert.equal(roomTransition(from, 2, 1, false, { route: 'cat-stairs' }).journey.duration, 2360);
  assert.equal(roomTransition(from, 2, 1, false, { route: 'paper-plane' }).journey.duration, 2580);
  assert.equal(roomTransition(from, 2, 1, true, { route: 'cat-pipes' }).journey.duration, 2094.4);
  assert.equal(roomTransition(from, 2, 1, true, { route: 'paper-plane' }).journey.duration, 2270.4);
  const stairs = roomTransition(from, 2, 1, false, { route: 'cat-stairs' }).journey.stops.filter(stop => stop.at > .15 && stop.at < .78);
  assert.ok(stairs.every(stop => stop.offset[0] < 0), '楼梯跟拍必须站在建筑外侧，避免整层家具遮挡猫');
  assert.ok(roomTransition(from, 2, 1, false, { route: 'paper-plane' }).journey.stops[8].zoom > 2.8);
  assert.equal(roomTransition(from, 3, -1).destinationZone, 2);
  assert.equal(roomTransition(from, 1, -1).destinationZone, 1);
});

test('搜索跨楼层使用纯数组机位，途中可以逐帧采样到目标电脑', () => {
  const from = { target: [0, 1.48, 1.22], offset: [18.5, 11.6, 25], zoom: 1.2 };
  const destination = [3.77, 61.2, .44];
  const destinationOffset = [0, .025, .8];
  const journey = searchJourney({ from, destination, destinationOffset, destinationZoom: 4.6 });
  for (const stop of journey.stops) {
    assert.ok(stop.target.every(Number.isFinite));
    assert.ok(stop.offset.every(Number.isFinite));
  }
  for (const progress of [0, .1, .26, .48, .72, .9, 1]) {
    const pose = sampleCameraJourney(journey, progress);
    assert.ok(pose.target.every(Number.isFinite));
    assert.ok(pose.offset.every(Number.isFinite));
  }
  assert.deepEqual(sampleCameraJourney(journey, 1), { target: destination, offset: destinationOffset, zoom: 4.6 });
});
