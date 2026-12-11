import test from 'node:test';
import assert from 'node:assert/strict';
import { motionSummary, motionOverview, percentile, scenePixelRatio, shouldAnimateCamera, cameraJourney, sampleCameraJourney, mobileMotion } from '../client/motion.mjs';
import { surfacePlacement, fitSurface } from '../client/spatial.mjs';

const poseFor = (kind, index = 0) => {
  const placement = surfacePlacement(kind, index);
  return { target: placement.center, offset: placement.offset, zoom: fitSurface(placement.size, 789, 1004).scale * 28 / 789 };
};

test('镜头摘要按真实帧间隔加权，不把 CPU 时间当作帧率', () => {
  const result = motionOverview([
    { frames: 61, frameMeanMs: 1000 / 60, frameP95Ms: 17.2, cpuP95Ms: 1 },
    { frames: 31, frameMeanMs: 1000 / 30, frameP95Ms: 34, cpuP95Ms: .1 },
  ]);
  assert.deepEqual(result, { segments: 2, fps: 45, worstSegmentP95Ms: 34 });
});

test('没有完整帧间隔时，镜头摘要不伪造 60 帧', () => {
  assert.deepEqual(motionOverview([{ frames: 1, frameMeanMs: null }, { frames: 60, frameMeanMs: 0, frameP95Ms: 0 }]), { segments: 0, fps: null, worstSegmentP95Ms: null });
});

test('接待台到项目电脑先退镜、再平移、再靠近，不在近景下横切', () => {
  const from = poseFor('reception');
  const to = poseFor('monitor');
  const journey = cameraJourney(from, to);
  assert.equal(journey.route, 'depart-travel-arrive');
  assert.deepEqual(sampleCameraJourney(journey, 0).target, from.target);
  const depart = sampleCameraJourney(journey, .28);
  assert.deepEqual(depart.target, from.target);
  assert.ok(depart.zoom < from.zoom / 2);
  const travel = sampleCameraJourney(journey, .48);
  assert.ok(travel.target[0] < from.target[0] && travel.target[0] > to.target[0]);
  assert.ok(travel.zoom < 2.21);
  const arrive = sampleCameraJourney(journey, 1);
  assert.deepEqual(arrive.target, to.target);
  assert.deepEqual(arrive.offset, to.offset);
  assert.ok(Math.abs(arrive.zoom - to.zoom) < 1e-8);
});

test('电脑、接待台和安装单的双向导航连续，关键点没有跳变', () => {
  const kinds = ['monitor', 'reception', 'installation', 'navigation'];
  for (const fromKind of kinds) for (const toKind of kinds) {
    const journey = cameraJourney(poseFor(fromKind), poseFor(toKind));
    for (const stop of journey.stops.slice(1, -1)) {
      const before = sampleCameraJourney(journey, stop.at - .000001);
      const after = sampleCameraJourney(journey, stop.at + .000001);
      assert.ok(Math.abs(before.zoom - after.zoom) < .001);
      assert.ok(Math.hypot(...before.target.map((value, index) => value - after.target[index])) < .001);
      assert.ok(Math.hypot(...before.offset.map((value, index) => value - after.offset[index])) < .001);
    }
    for (let step = 0; step <= 100; step += 1) {
      const pose = sampleCameraJourney(journey, step / 100);
      assert.ok(pose.zoom > 0 && Number.isFinite(pose.zoom));
      assert.ok(pose.target.every(Number.isFinite));
      assert.ok(pose.offset.every(Number.isFinite));
    }
  }
  assert.equal(cameraJourney(poseFor('reception'), poseFor('installation')).route, 'local-arc');
});

test('全景靠近与途中改选从当前相机位置开始，不重置到默认位置', () => {
  const overview = { target: [0, .4, .2], offset: [18, 17, 23], zoom: 1 };
  const journey = cameraJourney(overview, poseFor('reception'));
  assert.equal(journey.route, 'approach');
  const halfway = sampleCameraJourney(journey, .4);
  const interrupted = cameraJourney(halfway, poseFor('monitor', 4));
  assert.deepEqual(sampleCameraJourney(interrupted, 0).target, halfway.target);
  assert.deepEqual(sampleCameraJourney(interrupted, 0).offset, halfway.offset);
  assert.deepEqual(sampleCameraJourney(journey, -.1).target, overview.target);
  assert.deepEqual(sampleCameraJourney(journey, 1.1).target, poseFor('reception').target);
});

test('场景在 Retina 屏保留高分辨率，同时把总像素量限制在流畅预算内', () => {
  for (const [width, height] of [[789, 1004], [390, 844], [1920, 1080], [3840, 2160]]) {
    for (const deviceRatio of [.75, 1, 2, 3]) {
      const ratio = scenePixelRatio(width, height, deviceRatio);
      assert.ok(ratio > 0 && ratio <= Math.min(deviceRatio, 1.5));
      assert.ok(width * height * ratio ** 2 <= 2_400_000 + .001);
      assert.equal(ratio, scenePixelRatio(width, height, deviceRatio));
    }
  }
  assert.equal(scenePixelRatio(0, 0, undefined), 1);
  assert.equal(scenePixelRatio(789, 1004, 2), 1.5);
});

test('纸飞机风铃持续缓慢漂移，三架飞机不共用固定轨迹', () => {
  const first = mobileMotion(0, 3);
  const later = mobileMotion(4200, 3);
  assert.equal(first.arms.length, 3);
  assert.notDeepEqual(first.arms[0], first.arms[1]);
  assert.notDeepEqual(first.arms[1], first.arms[2]);
  for (let index = 0; index < 3; index += 1) {
    const ranges = { driftX: [], driftY: [], driftZ: [] };
    for (let time = 0; time <= 60_000; time += 100) {
      const motion = mobileMotion(time, 3).arms[index];
      for (const field of Object.keys(ranges)) {
        assert.ok(Number.isFinite(motion[field]));
        assert.ok(Math.abs(motion[field]) < .55);
        ranges[field].push(motion[field]);
      }
      assert.ok(Number.isFinite(motion.planePitch + motion.planeYaw + motion.planeRoll));
    }
    assert.ok(Math.max(...ranges.driftX) - Math.min(...ranges.driftX) > .68);
    assert.ok(Math.max(...ranges.driftY) - Math.min(...ranges.driftY) > .14);
    assert.ok(Math.max(...ranges.driftZ) - Math.min(...ranges.driftZ) > .6);
  }
  assert.notDeepEqual(first.arms[0], later.arms[0]);
});

test('纸飞机逐帧位置连续，没有点位跳切', () => {
  let previous = mobileMotion(0, 3);
  const speeds = [];
  for (let time = 16.7; time <= 12_000; time += 16.7) {
    const current = mobileMotion(time, 3);
    for (let index = 0; index < 3; index += 1) {
      const before = previous.arms[index];
      const after = current.arms[index];
      const step = Math.hypot(after.driftX - before.driftX, after.driftY - before.driftY, after.driftZ - before.driftZ);
      assert.ok(step > 0 && step < .003, `第 ${index + 1} 架飞机在 ${time.toFixed(1)}ms 跳切了 ${step}`);
      if (index === 0) speeds.push(step);
    }
    previous = current;
  }
  assert.ok(Math.min(...speeds) > .0014, '纸飞机不应在轨迹节点附近接近停顿');
  assert.ok(Math.max(...speeds) / Math.min(...speeds) < 1.8, '纸飞机速度变化应保持流畅');
});

test('分位数不改变原采样顺序，缺少样本时不伪造帧率', () => {
  const intervals = [67, 16.7, 33.4, 50, 16.8];
  assert.equal(percentile(intervals, .5), 33.4);
  assert.equal(percentile(intervals, .95), 50);
  assert.deepEqual(intervals, [67, 16.7, 33.4, 50, 16.8]);
  assert.equal(percentile([], .5), null);
});

test('轻量模式、后台、相同位置与减少动态效果不进入等待动画状态', () => {
  const defaults = { visible: true, hidden: false, immediate: false, unchanged: false, reducedMotion: false };
  assert.equal(shouldAnimateCamera(defaults), true);
  for (const flags of [{ visible: false }, { hidden: true }, { immediate: true }, { unchanged: true }, { reducedMotion: true }]) {
    assert.equal(shouldAnimateCamera({ ...defaults, ...flags }), false);
  }
});

test('相机诊断分开记录帧间隔、首帧等待和 CPU 提交时间', () => {
  const result = motionSummary({
    destination: 'monitor', started: 100, firstFrame: 140, finished: 940,
    intervals: [16, 16, 52, 16], cpu: [1, 2, 1, 3, 2],
  });
  assert.equal(result.frames, 5);
  assert.equal(result.elapsedMs, 840);
  assert.equal(result.firstFrameDelayMs, 40);
  assert.equal(result.frameMeanMs, 25);
  assert.equal(result.frameMedianMs, 16);
  assert.equal(result.cpuP95Ms, 2);
  assert.equal(result.framesOver50Ms, 1);
  const singleFrame = motionSummary({ destination: 'overview', started: 0, firstFrame: 2, finished: 3, intervals: [], cpu: [1] });
  assert.equal(singleFrame.frameMedianMs, null);
  assert.equal(singleFrame.frameMeanMs, null);
});
