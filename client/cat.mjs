import * as THREE from 'three';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';

export const CAT_SCALE = 1.35;
export const CAT_MODEL_YAW = 0;
export const CAT_CLIP_NAMES = Object.freeze({
  idle: 'Idle',
  idle_alt: 'IdleAlt',
  walk: 'Walk',
  run: 'Run',
  jump: 'Jump',
  eat: 'Eat',
  sit: 'Sit',
  sleep: 'Sleep',
  attack: 'Attack',
  call: 'Call',
  hit: 'Hit',
  death: 'Death',
});
export const CAT_ANIMATIONS = Object.freeze(Object.values(CAT_CLIP_NAMES));
export const CAT_BONES = Object.freeze([
  'Root', 'Hips', 'Spine', 'Neck', 'Head', 'Jaw', 'Lids', 'Ear_L', 'Ear_R',
  'FrontUpperLeg_L', 'FrontLowerLeg_L', 'FrontUpperLeg_R', 'FrontLowerLeg_R',
  'Tail_1', 'Tail_2',
  'BackUpperLeg_L', 'BackLowerLeg_L', 'BackUpperLeg_R', 'BackLowerLeg_R',
]);

const REQUIRED_ANIMATIONS = Object.freeze(['Idle', 'Walk', 'Run', 'Jump', 'Sit', 'Sleep', 'Call']);

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const templateAnimations = new WeakMap();

function tuneMaterial(material, anisotropy) {
  if (!material) return;
  material.envMapIntensity = .55;
  for (const value of Object.values(material)) {
    if (value?.isTexture) value.anisotropy = Math.max(1, anisotropy);
  }
}

export function createCatTemplate(sourceScene, { animations = [], anisotropy = 1 } = {}) {
  sourceScene.getObjectByName('cat_LOD1')?.removeFromParent();
  sourceScene.updateMatrixWorld(true);
  let meshCount = 0;
  sourceScene.traverse(node => {
    if (!node.isMesh) return;
    meshCount += 1;
    node.geometry?.computeBoundingBox();
    node.geometry?.computeBoundingSphere();
    node.castShadow = false;
    node.receiveShadow = false;
    node.frustumCulled = false;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) tuneMaterial(material, anisotropy);
  });
  if (!meshCount) throw new Error('猫咪模型中缺少网格。');

  const pivot = new THREE.Group();
  pivot.name = 'cat-model-pivot';
  pivot.rotation.y = CAT_MODEL_YAW;
  pivot.add(sourceScene);
  const root = new THREE.Group();
  root.name = 'cat-template';
  root.rotation.order = 'YXZ';
  root.add(pivot);
  root.userData.catMeshCount = meshCount;
  const clips = animations.flatMap(clip => {
    const name = CAT_CLIP_NAMES[clip.name.toLowerCase()];
    if (!name) return [];
    const copy = clip.clone();
    copy.name = name;
    return [copy];
  });
  const names = new Set(clips.map(clip => clip.name));
  const missing = REQUIRED_ANIMATIONS.filter(name => !names.has(name));
  if (missing.length) throw new Error(`猫咪模型缺少动作：${missing.join(', ')}`);
  templateAnimations.set(root, clips);
  return root;
}

export function cloneCat(template) {
  const root = cloneSkeleton(template);
  root.name = 'workshop-cat';
  root.rotation.order = 'YXZ';
  const bones = Object.fromEntries(CAT_BONES.map(name => [name, root.getObjectByName(name)]));
  const missing = CAT_BONES.filter(name => !bones[name]);
  if (missing.length) throw new Error(`猫咪骨骼克隆不完整：${missing.join(', ')}`);

  const meshes = [];
  root.traverse(node => { if (node.isMesh && node.visible) meshes.push(node); });
  const boundsMesh = meshes.sort((first, second) => (second.geometry.attributes.position?.count || 0) - (first.geometry.attributes.position?.count || 0))[0];
  if (!boundsMesh) throw new Error('猫咪模型克隆后缺少网格。');

  const mixer = new THREE.AnimationMixer(root);
  const actions = Object.fromEntries((templateAnimations.get(template) || []).map(clip => [clip.name, mixer.clipAction(clip)]));
  const actor = {
    root, bones, mesh: boundsMesh, boundsMesh, mixer, actions,
    current: null, currentName: '', poseAt: undefined, headYawOffset: 0, headPitchOffset: 0, headTiltOffset: 0,
  };
  playCat(actor, 'Idle', { fade: 0 });
  return actor;
}

export function playCat(actor, name = 'Idle', { fade = .2, once = false, timeScale = 1, restart = false } = {}) {
  const action = actor.actions[name];
  if (!action) return 0;
  if (actor.currentName === name && !restart) {
    action.timeScale = timeScale;
    return action.getClip().duration / Math.max(.01, timeScale);
  }
  const next = action.reset();
  next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
  next.clampWhenFinished = once;
  next.setEffectiveTimeScale(timeScale);
  next.setEffectiveWeight(1);
  next.play();
  if (actor.current && actor.current !== next && fade > 0) actor.current.crossFadeTo(next, fade, false);
  else if (actor.current && actor.current !== next) actor.current.stop();
  actor.current = next;
  actor.currentName = name;
  return next.getClip().duration / Math.max(.01, timeScale);
}

export function catMotionFor({ meowing = false, sleeping = false, walking = false, celebrating = false, mood = 'idle' } = {}) {
  if (celebrating) return { name: 'Jump', once: true, timeScale: 1.15 };
  if (meowing) return { name: 'Call', once: true, timeScale: 1.05 };
  if (sleeping) return { name: 'Sleep', once: false, timeScale: .85 };
  if (walking) return { name: 'Walk', once: false, timeScale: 1.08 };
  if (mood === 'alert') return { name: 'Sit', once: false, timeScale: .95 };
  if (mood === 'watching') return { name: 'IdleAlt', once: false, timeScale: 1 };
  if (mood === 'careful') return { name: 'Idle', once: false, timeScale: .68 };
  if (mood === 'content' || mood === 'celebrate') return { name: 'Sit', once: false, timeScale: .95 };
  return { name: 'Idle', once: false, timeScale: 1 };
}

export function poseCat(actor, {
  now = performance.now(),
  motion = 'Idle',
  once = false,
  timeScale = 1,
  restart = false,
  sleeping = false,
  headYaw = 0,
  headPitch = 0,
  headTilt = 0,
} = {}) {
  const previous = actor.poseAt;
  const delta = previous === undefined ? 1 / 60 : clamp((now - previous) / 1000, 0, .08);
  actor.poseAt = now;
  if (motion !== actor.currentName || restart) playCat(actor, motion, { once, timeScale, restart });
  else if (actor.current) actor.current.timeScale = timeScale;
  actor.mixer.update(delta);

  const follow = 1 - Math.exp(-Math.max(delta, 1 / 60) * 8);
  actor.headYawOffset += (clamp(headYaw, -.9, .9) * .42 - actor.headYawOffset) * follow;
  actor.headPitchOffset += (clamp(headPitch, -.4, .4) * .5 - actor.headPitchOffset) * follow;
  actor.headTiltOffset += (clamp(headTilt, -.5, .5) * .28 - actor.headTiltOffset) * follow;
  const head = actor.bones.Head;
  head.rotation.x += actor.headPitchOffset + (sleeping ? .12 : 0);
  head.rotation.y += actor.headYawOffset;
  head.rotation.z += actor.headTiltOffset;
  const earFlick = sleeping ? 0 : Math.sin(now * .0014) * .015;
  actor.bones.Ear_L.rotation.z += earFlick;
  actor.bones.Ear_R.rotation.z -= earFlick;
}
