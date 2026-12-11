import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { deskPositions as positions, surfacePlacement, fitSurface, workshopLevel, workshopFloors } from './spatial.mjs';
import { motionSummary, scenePixelRatio, percentile, shouldAnimateCamera, cameraJourney, sampleCameraJourney, mobileMotion } from './motion.mjs';
import { createGpuTimer } from './gpu-timer.mjs';
import { createSurfaceAtlas, tileGeometry, surfaceTiles } from './surface-atlas.mjs';
import { CAT_SCALE, createCatTemplate, cloneCat, catMotionFor, poseCat } from './cat.mjs';
import catModelFile from './assets/cat/workshop-cat.glb';
import broadleafTreesModelFile from './assets/trees/broadleaf-trees.glb';
import birchTreesModelFile from './assets/trees/birch-trees.glb';
import mapleTreesModelFile from './assets/trees/maple-trees.glb';
import palmTreesModelFile from './assets/trees/palm-trees.glb';
import pineTreesModelFile from './assets/trees/pine-trees.glb';
import { KONAMI_SEQUENCE, ROOM_GUIDE_ROUTES, workshopCamera, workshopMood, workshopMoodAccent, konamiProgress, changedTones, effectsAllowed, workshopLighting, deskPresence, activeProjectIndex, catStation, nearestCatRoamWaypoint, nextCatRoamWaypoint, ambientCue, recordCompletedTasks, workshopGrowth, roomTransition, sampleRoomGuide, pickRoomGuideRoute, searchJourney, placeLabelAroundObstacle } from './workshop.mjs';

const catModelUrl = new URL(catModelFile, import.meta.url).href;
const treeModelUrls = {
  broadleaf: new URL(broadleafTreesModelFile, import.meta.url).href,
  birch: new URL(birchTreesModelFile, import.meta.url).href,
  maple: new URL(mapleTreesModelFile, import.meta.url).href,
  palm: new URL(palmTreesModelFile, import.meta.url).href,
  pine: new URL(pineTreesModelFile, import.meta.url).href,
};
const treeGround = -.475;
const treeSites = [
  { species: 'birch', variant: 0, x: -13.8, z: 8.9, height: 3.05, rotation: .42 },
  { species: 'maple', variant: 2, x: -19.4, z: 6.6, height: 3.7, rotation: 1.18 },
  { species: 'broadleaf', variant: 1, x: 13.6, z: 8.4, height: 3.4, rotation: 2.36 },
  { species: 'pine', variant: 3, x: 19.4, z: 9.4, height: 4.15, rotation: .76 },
  { species: 'maple', variant: 0, x: -13.9, z: -8.7, height: 3.55, rotation: 2.64 },
  { species: 'birch', variant: 4, x: 19.1, z: -8.1, height: 3.15, rotation: 1.92 },
  { species: 'pine', variant: 1, x: -7.4, z: 14.2, height: 4.05, rotation: .31 },
  { species: 'palm', variant: 2, x: 8.9, z: 14.7, height: 3.45, rotation: 2.18 },
  { species: 'broadleaf', variant: 3, x: -22.7, z: -3.1, height: 3.5, rotation: 1.05 },
  { species: 'palm', variant: 4, x: 22.7, z: -2.4, height: 3.25, rotation: .58 },
];

const colors = { ready: 0x26adb8, busy: 0x6b75ed, attention: 0xeea34d, error: 0xe56e90, muted: 0xb3b7ce };
const mobileTetherUp = new THREE.Vector3(0, 1, 0);
const mobileBase = new THREE.Vector3(-5.25, 4.35, -4.62);

export function createStudioScene(container, { onSelect, onAdd, onReception, onFind, onError, onFocusReady, surface, navigation }) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', { antialias: true, alpha: false, stencil: false, desynchronized: true, powerPreference: 'high-performance' });
  if (!context) throw new Error('WebGL 2 不可用。');
  const renderer = new THREE.WebGLRenderer({ canvas, context });
  const initialAtmosphere = workshopLighting(1, new Date());
  renderer.setClearColor(0xe7e6e4, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = initialAtmosphere.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  container.append(renderer.domElement);
  renderer.domElement.setAttribute('aria-label', 'DevPort 工作室。点击项目电脑，打开代码库、Codex 和系统信息；接待台创建项目。');
  renderer.domElement.setAttribute('role', 'img');
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-15, 15, 10, -10, .1, 120);
  renderer.info.autoReset = false;
  const gpuTimer = createGpuTimer(renderer.getContext());
  const target = new THREE.Vector3(0, .4, .2);
  const offset = new THREE.Vector3(18, 17, 23);
  const hemisphere = new THREE.HemisphereLight(initialAtmosphere.sky, initialAtmosphere.ground, initialAtmosphere.skyIntensity);
  scene.add(hemisphere);
  const sunlight = new THREE.DirectionalLight(initialAtmosphere.sun, initialAtmosphere.sunIntensity);
  sunlight.position.set(-4, 14, 7);
  sunlight.castShadow = true;
  sunlight.shadow.mapSize.set(1536, 1536);
  Object.assign(sunlight.shadow.camera, { left: -13, right: 13, top: 10, bottom: -10, near: .1, far: 45 });
  sunlight.shadow.bias = -.0002;
  sunlight.shadow.normalBias = .025;
  sunlight.shadow.camera.updateProjectionMatrix();
  scene.add(sunlight);
  const fill = new THREE.DirectionalLight(initialAtmosphere.fill, initialAtmosphere.fillIntensity);
  fill.position.set(10, 7, -7);
  scene.add(fill);
  const warmFill = new THREE.PointLight(0xffd3a2, initialAtmosphere.warmth, 13, 2);
  warmFill.position.set(6.2, 3.1, 2.4);
  scene.add(warmFill);

  const portalOutline = new THREE.Shape();
  portalOutline.moveTo(-.5, -.5);
  portalOutline.lineTo(.5, -.5);
  portalOutline.lineTo(.5, 0);
  portalOutline.absarc(0, 0, .5, 0, Math.PI, false);
  portalOutline.lineTo(-.5, -.5);
  const archOutline = portalOutline.clone();
  const opening = new THREE.Path();
  opening.moveTo(-.435, -.44);
  opening.lineTo(.435, -.44);
  opening.lineTo(.435, 0);
  opening.absarc(0, 0, .435, 0, Math.PI, false);
  opening.lineTo(-.435, -.44);
  archOutline.holes.push(opening);
  const leafOutline = new THREE.Shape();
  leafOutline.moveTo(0, -.5);
  leafOutline.bezierCurveTo(-.42, -.15, -.24, .32, 0, .5);
  leafOutline.bezierCurveTo(.28, .22, .42, -.2, 0, -.5);
  const leafGeometry = new THREE.ShapeGeometry(leafOutline, 8);
  const leafVertices = leafGeometry.attributes.position;
  for (let index = 0; index < leafVertices.count; index += 1) leafVertices.setZ(index, Math.sin((leafVertices.getY(index) + .5) * Math.PI) * .16);
  leafGeometry.computeVertexNormals();
  const paperOutline = new THREE.Shape();
  paperOutline.moveTo(0, .32);
  paperOutline.lineTo(.22, -.18);
  paperOutline.lineTo(0, -.08);
  paperOutline.lineTo(-.22, -.18);
  paperOutline.closePath();
  const geometries = {
    box: new THREE.BoxGeometry(1, 1, 1),
    rounded: new RoundedBoxGeometry(1, 1, 1, 2, .07),
    portal: new THREE.ShapeGeometry(portalOutline, 24),
    arch: new THREE.ExtrudeGeometry(archOutline, { depth: .04, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: .012, bevelThickness: .01, curveSegments: 16 }),
    leaf: leafGeometry,
    halo: new THREE.TorusGeometry(.5, .025, 6, 48),
    cylinder: new THREE.CylinderGeometry(.5, .5, 1, 24),
    cone: new THREE.CylinderGeometry(.38, .5, 1, 24),
    spike: new THREE.ConeGeometry(.5, 1, 16),
    capsule: new THREE.CapsuleGeometry(.5, 1, 6, 16),
    sphere: new THREE.SphereGeometry(.5, 20, 12),
    plane: new THREE.PlaneGeometry(1, 1),
    ring: new THREE.RingGeometry(.82, 1, 48),
    paper: new THREE.ShapeGeometry(paperOutline, 1),
    ...Object.fromEntries(Object.entries(surfaceTiles).map(([name, tile]) => [`panel-${name}`, tileGeometry(...tile)])),
  };
  const materials = new Map();
  const atlas = createSurfaceAtlas();
  atlas.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const atlasMaterial = new THREE.MeshBasicMaterial({ map: atlas, toneMapped: false });
  let prepared = false;
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 64; shadowCanvas.height = 64;
  const shadowContext = shadowCanvas.getContext('2d');
  const gradient = shadowContext.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(63,63,110,.28)');
  gradient.addColorStop(.45, 'rgba(63,63,110,.14)');
  gradient.addColorStop(1, 'rgba(63,63,110,0)');
  shadowContext.fillStyle = gradient; shadowContext.fillRect(0, 0, 64, 64);
  const shadowTexture = new THREE.CanvasTexture(shadowCanvas);
  const shadowMaterial = new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false });
  const matrixObject = new THREE.Object3D();
  const portraitDisplay = surfacePlacement('monitor', 0, true);
  const landscapeDisplay = surfacePlacement('monitor');
  const displayScale = portraitDisplay.size[1] / landscapeDisplay.size[1];
  const portraitMatrix = new THREE.Matrix4().makeScale(1, displayScale, 1);
  portraitMatrix.setPosition(0, portraitDisplay.center[1] - landscapeDisplay.center[1] * displayScale, 0);
  const displayMatrix = new THREE.Matrix4();
  const instanceColor = new THREE.Color();
  const hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const pickingMaterial = new THREE.MeshBasicMaterial();
  const pickingTargets = [];
  const staticGroup = new THREE.Group();
  const projectGroup = new THREE.Group();
  const effectsGroup = new THREE.Group();
  const towerGroup = new THREE.Group();
  const floorShowcase = new THREE.Group();
  const environmentGroup = new THREE.Group();
  const treeGroup = new THREE.Group();
  treeGroup.name = 'glb-trees';
  environmentGroup.add(treeGroup);
  scene.add(environmentGroup, staticGroup, towerGroup, floorShowcase, projectGroup, effectsGroup);
  const dynamicMaterials = [];
  const dynamicTextures = [];
  const dynamicGeometries = [];
  const ghostMaterials = new Map();
  const floorInteriors = new Map();
  let batches = new Map();
  let batchMode = 'solid';
  let batchLevel = 0;
  let entity = null;
  let projects = [];
  let selectedId;
  let view = 'overview';
  let signature = '';
  let projectSlotsBuilt = false;
  let visibleProjectCount = -1;
  let frame;
  let transition;
  let disposed = false;
  let treeLoadStarted = false;
  const treeTemplates = new Map();
  let visible = true;
  let userZoom = 1;
  let width = 1;
  let height = 1;
  let focusTarget;
  let surfaceSize;
  let pendingFocus = false;
  let drag;
  let dragged = false;
  let zoneSignature;
  let zone = 1;
  let zoneCount = 1;
  let floor = workshopLevel(1);
  let towerSignature = '';
  let towerGrowthRig;
  let towerGrowthMaterial;
  let towerGrowthStarted = 0;
  let towerGrowthUntil = 0;
  let staticGhostGroup;
  let sky;
  let skyUniforms;
  let sunShafts;
  let floorSign;
  let wallSign;
  let motionSample;
  let traveling = false;
  let effectsPaused = false;
  let ambientTimer;
  let ambientUntil = 0;
  let lastInteraction = performance.now();
  let catMood = 'idle';
  let catSleeping = false;
  let catBlinkUntil = 0;
  let catHopUntil = 0;
  let catPencilUntil = 0;
  let catCelebrateUntil = 0;
  let catMeowUntil = 0;
  let catHideUntil = 0;
  let catTargetIndex = -1;
  let catStationKey = '';
  let catMode = 'idle';
  let catRoaming = false;
  let catRoamNode = -1;
  let catRoamDestination = -1;
  let catRoamPreviousNode = -1;
  let catRoamWalking = false;
  let catRoamPauseUntil = 0;
  let catRoamHoldUntil = 0;
  let catPick;
  const initialCatStation = catStation({ mode: 'idle', level: floor.level });
  const catTarget = new THREE.Vector3(...initialCatStation.position);
  let catTargetRotation = initialCatStation.rotation;
  let lastCursorX = 0;
  let lastCursorY = 0;
  let moodPulseUntil = 0;
  let konami = 0;
  let logoTaps = [];
  let mushroomTaps = [];
  let mushroomHideAt = 0;
  let mushroomScale = 0;
  let bootTimer;
  let fridayTimer;
  let lightingTimer;
  let sceneCutTimer;
  let surprise;
  let activeMoment;
  let idlePencilShown = false;
  let idleSleepShown = false;
  let lastEffectsAt = 0;
  let lastCatAt = 0;
  let catMeowRestart = false;
  let catRig;
  let catActor;
  let catTemplate;
  let catPencil;
  let catLocator;
  let moodBars;
  let mobile;
  let mobileArms = [];
  let mobilePhaseMs = 0;
  let lastMobileAt = 0;
  let mushrooms;
  let paperFlight;
  let dust;
  let deskFocusLight;
  let errorBlind;
  let spotlight;
  let spotlightUntil = 0;
  let spotlightIndex = -1;
  let roomTransitioning = false;
  let sceneFade;
  let levelChangedAt = -Infinity;
  let levelChangedFrom;
  let completionLedger = {};
  let completionTotal = 0;
  let growthLeaves;
  let growthBlooms;
  let milestoneModels;
  let deskPlaques;
  let archiveCovers;
  let chairDrag;
  let ignoreClick = false;
  let travelCat;
  let travelPlane;
  let travelCatActor;
  let travelPlaneParts;
  let roomGuide;
  let roomGuideDone = true;
  let lastRoomGuideRoute = '';
  const deskRigs = [];
  const chairRigs = [];
  let hoverRing;
  let hoverBeam;
  let hoverIndex = -1;
  let hoverStarted = 0;
  const statusBeacons = [];
  const statusRipples = [];
  const zoneLayers = [];
  const previousTones = new Map();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const motionWaiters = new Set();
  const listeners = [];
  const diagnostics = { renders: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0, cpuFrameMs: [], motions: [], createdAt: performance.now() };
  const labelsLayer = document.createElement('div');
  labelsLayer.className = 'scene-labels';
  container.append(labelsLayer);
  let labels = [];
  const places = [];
  const decals = [];

  function material(color, kind = 'solid') {
    if (kind === 'shadow') return shadowMaterial;
    if (kind === 'atlas') return atlasMaterial;
    const key = `${color}:${kind}`;
    if (!materials.has(key)) materials.set(key, new THREE.MeshPhongMaterial({
      color,
      specular: kind === 'metal' ? 0x7188b2 : 0x363b4d,
      shininess: kind === 'metal' ? 75 : 22,
      ...(kind === 'leaf' ? { side: THREE.DoubleSide, shininess: 12 } : {}),
      ...(kind === 'glass' ? { transparent: true, opacity: .09, depthWrite: false, side: THREE.DoubleSide } : {}),
      ...(kind === 'glassFloor' ? { transparent: true, opacity: .18, depthWrite: false, side: THREE.DoubleSide, shininess: 55 } : {}),
      ...(kind === 'glassWall' ? { transparent: true, opacity: .055, depthWrite: false, side: THREE.DoubleSide } : {}),
      ...(kind === 'glow' ? { emissive: 0xf4dfbe, emissiveIntensity: .18 } : {}),
    }));
    return materials.get(key);
  }

  function ghostMaterial(color, kind = 'solid') {
    const key = `${color}:${kind}`;
    if (!ghostMaterials.has(key)) {
      const value = material(color, kind).clone();
      const opacity = {
        glass: .035, glassFloor: .045, glassWall: .022, leaf: .1, metal: .12,
        glow: .15, atlas: .075, shadow: 0,
      }[kind] ?? .085;
      value.transparent = true;
      value.opacity = Math.min(opacity, material(color, kind).opacity || opacity);
      value.depthWrite = false;
      ghostMaterials.set(key, value);
      dynamicMaterials.push(value);
    }
    return ghostMaterials.get(key);
  }

  function cloneGhostMaterial(source, kind = 'solid') {
    const value = source.clone();
    const opacity = {
      glass: .035, glassFloor: .045, glassWall: .022, leaf: .1, metal: .12,
      glow: .15, atlas: .075, shadow: 0,
    }[kind] ?? .085;
    value.transparent = true;
    value.opacity = Math.min(opacity, source.opacity || opacity);
    value.depthWrite = false;
    dynamicMaterials.push(value);
    return value;
  }

  function dynamicMaterial(color, options = {}) {
    const value = new THREE.MeshPhongMaterial({ color, specular: 0x394152, shininess: 18, ...options });
    dynamicMaterials.push(value);
    return value;
  }

  function unlitMaterial(color, options = {}) {
    const value = new THREE.MeshBasicMaterial({ color, toneMapped: false, ...options });
    dynamicMaterials.push(value);
    return value;
  }

  function mesh(type, material, parent, position, scale, rotation = [0, 0, 0]) {
    const node = new THREE.Mesh(geometries[type], material);
    node.position.set(...position);
    node.scale.set(...scale);
    node.rotation.set(...rotation);
    parent.add(node);
    return node;
  }

  function shape(type, position, scale, color, rotation = [0, 0, 0], kind = 'solid') {
    matrixObject.position.set(...position);
    matrixObject.scale.set(...scale);
    matrixObject.rotation.set(...rotation);
    matrixObject.updateMatrix();
    instance(type, matrixObject.matrix, color, kind);
  }

  function instance(type, matrix, color, kind = 'solid') {
    const key = `${batchMode}:${type}:${kind}`;
    if (!batches.has(key)) batches.set(key, { type, kind, mode: batchMode, material: batchMode === 'ghost' ? ghostMaterial(0xffffff, kind) : material(0xffffff, kind), instances: [] });
    batches.get(key).instances.push({ matrix: matrix.clone(), entity, color, level: batchLevel });
  }
  const box = (position, scale, color, rotation, kind) => shape('box', position, scale, color, rotation, kind);
  const roundedBox = (position, scale, color, rotation, kind) => shape('rounded', position, scale, color, rotation, kind);
  const cylinder = (position, scale, color, rotation, kind) => shape('cylinder', position, scale, color, rotation, kind);
  const sphere = (position, scale, color, rotation) => shape('sphere', position, scale, color, rotation);
  const panel = (name, position, scale, rotation) => shape(`panel-${name}`, position, [...scale, 1], 0xffffff, rotation, 'atlas');
  const shadow = (horizontal, elevation, depth, sizeX, sizeZ) => shape('plane', [horizontal, elevation, depth], [sizeX, sizeZ, 1], 0xffffff, [-Math.PI / 2, 0, 0], 'shadow');
  const up = new THREE.Vector3(0, 1, 0);
  const beamStart = new THREE.Vector3();
  const beamEnd = new THREE.Vector3();
  const beamDirection = new THREE.Vector3();
  const beamPosition = new THREE.Vector3();
  const beamRotation = new THREE.Quaternion();
  const beamScale = new THREE.Vector3();

  function beamBetween(start, end, thickness, color, kind = 'metal') {
    beamStart.set(...start);
    beamEnd.set(...end);
    beamDirection.subVectors(beamEnd, beamStart);
    const length = beamDirection.length();
    if (length < .001) return;
    beamPosition.addVectors(beamStart, beamEnd).multiplyScalar(.5);
    beamRotation.setFromUnitVectors(up, beamDirection.normalize());
    beamScale.set(thickness, length, thickness);
    instance('box', new THREE.Matrix4().compose(beamPosition, beamRotation, beamScale), color, kind);
  }

  function pendant(horizontal, depth, elevation = 4.55, length = 2.5, color = 0x78849a) {
    for (const offset of [-length * .38, length * .38]) cylinder([horizontal + offset, elevation + .34, depth], [.026, .68, .026], 0x939eb2, undefined, 'metal');
    roundedBox([horizontal, elevation, depth], [length, .09, .28], color, undefined, 'metal');
    roundedBox([horizontal, elevation - .07, depth], [length * .9, .035, .17], 0xfff7df, undefined, 'glow');
  }

  function stool(horizontal, depth, color = 0xb7a58a, elevation = 0) {
    cylinder([horizontal, elevation + .45, depth], [.05, .9, .05], 0x7e8799, undefined, 'metal');
    cylinder([horizontal, elevation + .04, depth], [.34, .05, .34], 0x707b8e, undefined, 'metal');
    shape('cone', [horizontal, elevation + .93, depth], [.42, .16, .42], color);
  }

  function pickTarget(position, scale, targetEntity) {
    const mesh = new THREE.Mesh(geometries.box, pickingMaterial);
    mesh.position.set(...position);
    mesh.scale.set(...scale);
    mesh.userData.entity = targetEntity;
    mesh.userData.floorBound = Boolean(targetEntity.floorBound);
    mesh.userData.basePosition = [...position];
    mesh.updateMatrixWorld();
    mesh.matrixAutoUpdate = false;
    pickingTargets.push(mesh);
    return mesh;
  }

  function placePickingTargets() {
    const levelY = floor.y;
    for (const mesh of pickingTargets) {
      const targetEntity = mesh.userData.entity;
      if (!mesh.userData.floorBound) continue;
      const base = mesh.userData.basePosition;
      mesh.position.set(base[0], base[1] + levelY, base[2]);
      if (targetEntity.display) {
        mesh.position.y = (width < 600 ? portraitDisplay.center[1] : landscapeDisplay.center[1]) + levelY;
        mesh.scale.y = width < 600 ? 1.23 * displayScale : 1.23;
      }
      mesh.updateMatrix();
      mesh.updateMatrixWorld(true);
    }
  }

  function flush(group) {
    for (const batch of batches.values()) {
      const mesh = new THREE.InstancedMesh(geometries[batch.type], batch.material, batch.instances.length);
      batch.instances.forEach((instance, index) => {
        mesh.setMatrixAt(index, instance.matrix);
        const color = typeof instance.color === 'object' ? colors[instance.color.status] : instance.color;
        mesh.setColorAt(index, instanceColor.setHex(color));
      });
      mesh.userData.entities = batch.instances.map(instance => instance.entity);
      mesh.userData.matrices = batch.instances.map(instance => instance.matrix);
      mesh.userData.instanceLevels = batch.instances.map(instance => instance.level);
      mesh.userData.kind = batch.kind;
      mesh.userData.statusColors = batch.instances.flatMap((instance, index) => typeof instance.color === 'object' ? [index] : []);
      mesh.castShadow = !['shadow', 'glass', 'glow', 'atlas'].includes(batch.kind);
      mesh.receiveShadow = mesh.castShadow;
      if (batch.mode === 'ghost' || batch.kind === 'shadow' && batch.material.transparent && batch.material.opacity === 0) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.renderOrder = 1;
      }
      mesh.matrixAutoUpdate = false;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
    batches = new Map();
  }

  function plant(horizontal, depth, scale = 1, elevation = 0) {
    shadow(horizontal, .09 + elevation, depth, 1.3 * scale, 1.3 * scale);
    shape('cone', [horizontal, elevation + .32 * scale, depth], [.67 * scale, .64 * scale, .67 * scale], 0xd9d0c1);
    cylinder([horizontal, elevation + .63 * scale, depth], [.53 * scale, .04 * scale, .53 * scale], 0x7d8586);
    cylinder([horizontal, elevation + 1.1 * scale, depth], [.045 * scale, 1.1 * scale, .045 * scale], 0x8d7f69);
    for (let index = 0; index < 7; index += 1) {
      const angle = index * 2.4;
      const leafElevation = elevation + (.98 + index * .13) * scale;
      shape('leaf', [horizontal + Math.cos(angle) * .22 * scale, leafElevation, depth + Math.sin(angle) * .22 * scale], [.72 * scale, .8 * scale, .65 * scale], index % 2 ? 0x71877c : 0x8b9b8a, [-.5, angle, -.55], 'leaf');
    }
    shape('halo', [horizontal, elevation + .65 * scale, depth], [.57 * scale, .57 * scale, .57 * scale], 0xb9aa91, [Math.PI / 2, 0, 0]);
  }

  function createSky() {
    skyUniforms = {
      topColor: { value: new THREE.Color(0x87a9c4) },
      horizonColor: { value: new THREE.Color(0xf1eadf) },
      glowColor: { value: new THREE.Color(0xffd6a0) },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      depthWrite: false,
      depthTest: false,
      fog: false,
      side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vUv; void main(){vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: `
        varying vec2 vUv;
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 glowColor;
        void main(){
          float horizon = smoothstep(0.04, 0.78, vUv.y);
          vec3 color = mix(horizonColor, topColor, horizon);
          float glow = pow(max(0.0, 0.74 - distance(vUv, vec2(0.78, 0.64))), 4.0);
          float haze = exp(-pow((vUv.y - 0.34) * 4.4, 2.0)) * 0.035;
          color += glowColor * glow * 0.3 + glowColor * haze;
          gl_FragColor = vec4(color, 1.0);
        }`,
    });
    sky = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    sky.frustumCulled = false;
    sky.renderOrder = -1000;
    sky.scale.set(260, 160, 1);
    scene.add(sky);
    scene.fog = new THREE.Fog(0xe7e2d8, 46, 132);
  }

  function cityBlock(horizontal, depth, width, height, color, seed = 0) {
    const pale = new THREE.Color(color).lerp(new THREE.Color(0xe3e2d8), .26).getHex();
    const dark = new THREE.Color(color).multiplyScalar(.78).getHex();
    const bodyDepth = width * .66;
    box([horizontal, height / 2 - .58, depth], [width, height, bodyDepth], color);
    box([horizontal, height - .49, depth], [width * .98, .16, bodyDepth * 1.02], pale);
    box([horizontal + width * .18, height - .22, depth - bodyDepth * .08], [width * .34, .28, bodyDepth * .34], dark);
    if (height > 9) {
      box([horizontal - width * .42, height * .52 - .58, depth + bodyDepth * .505], [width * .06, height * .82, .025], pale, undefined, 'glow');
      box([horizontal + width * .42, height * .52 - .58, depth + bodyDepth * .505], [width * .06, height * .82, .025], pale, undefined, 'glow');
    }
    const floors = Math.max(2, Math.floor(height / .88));
    for (let level = 1; level < floors; level += 1) {
      const live = (level + seed) % 7 === 0;
      const tone = live ? 0xe4d3aa : level % 3 === seed % 3 ? 0xaebabb : 0x859497;
      const elevation = .02 + level * .82;
      box([horizontal, elevation, depth + bodyDepth * .507], [width * .72, live ? .065 : .035, .025], tone, undefined, 'glow');
      box([horizontal + width * .507, elevation, depth], [.025, live ? .06 : .03, bodyDepth * .52], tone, undefined, 'glow');
    }
    if (height > 12) box([horizontal + width * .2, height + .34, depth], [.06, 1.8, .06], 0xaeb8b8, undefined, 'metal');
  }

  function constructEnvironment() {
    entity = null;
    box([0, -1.26, 0], [112, .74, 82], 0x6f7a6f);
    box([0, -1.02, 0], [96, .36, 70], 0x929a8e);
    roundedBox([0, -.84, 0], [62, .28, 48], 0xb7b6a9);
    box([0, -.66, 0], [37, .22, 28], 0xc9c5b7);
    box([0, -.53, 0], [30.8, .13, 21.4], 0xd9d4c6);

    box([0, -.49, 20.8], [94, .055, 8.4], 0x777c74);
    box([0, -.48, -20.8], [94, .055, 8.4], 0x777c74);
    box([-23.2, -.47, 0], [8.2, .055, 54], 0x747a72);
    box([23.2, -.47, 0], [8.2, .055, 54], 0x747a72);
    for (let stripe = -42; stripe <= 42; stripe += 6.2) {
      box([stripe, -.425, 20.8], [2.7, .022, .16], 0xd8d3c3, undefined, 'glow');
      box([stripe, -.425, -20.8], [2.7, .022, .16], 0xd8d3c3, undefined, 'glow');
    }
    for (let stripe = -20; stripe <= 20; stripe += 5.8) {
      box([-23.2, -.425, stripe], [.16, .022, 2.4], 0xd8d3c3, undefined, 'glow');
      box([23.2, -.425, stripe], [.16, .022, 2.4], 0xd8d3c3, undefined, 'glow');
    }

    for (const [horizontal, depth, width, depthSize] of [[-16.5, 8.6, 9.2, 6.1], [16.3, 8.4, 8.4, 5.8], [-16.2, -8.5, 8.8, 5.9], [16.2, -8.8, 8.6, 6]]) {
      box([horizontal, -.51, depth], [width, .045, depthSize], 0x7f947a);
      for (let row = 0; row < 3; row += 1) box([horizontal, -.48, depth - depthSize * .36 + row * depthSize * .36], [width * .84, .012, .025], 0x99aa8d, undefined, 'glow');
    }
    for (const site of treeSites) {
      const footprint = 2.1 + site.height * .34;
      shadow(site.x, treeGround + .015, site.z, footprint, footprint * .82);
    }

    for (const horizontal of [-12.8, 12.8, -20.2, 20.2]) {
      for (const depth of [12.6, -12.6]) {
        cylinder([horizontal, .92, depth], [.045, 3.1, .045], 0x667775, undefined, 'metal');
        sphere([horizontal, 2.5, depth], [.17, .13, .17], 0xffd49b);
        box([horizontal - .26, 2.43, depth], [.3, .045, .045], 0x667775, undefined, 'metal');
      }
    }
    for (const [horizontal, depth, color] of [[-13.4, 6.1, 0x9c6f58], [12.9, 6.2, 0x657b7f], [-12.7, -5.5, 0x9b876a], [18.5, -4.8, 0x8a7862], [-18.9, 2.4, 0x737d7a]]) {
      roundedBox([horizontal, -.18, depth], [2.8, .36, 1.12], color);
      for (const side of [-1, 1]) sphere([horizontal + side * .86, -.29, depth], [.54, .34, .54], 0x343c3c);
      box([horizontal, .06, depth - .24], [2.45, .05, .42], 0xa99f8b);
    }
    for (const [horizontal, depth] of [[-10.4, 10.2], [9.7, 10.4], [-20.6, -11.8], [20.2, -11.3]]) {
      roundedBox([horizontal, -.21, depth], [1.12, .24, .34], 0x697c79);
      cylinder([horizontal, -.4, depth], [.24, .18, .24], 0x323b3a);
    }

    const distant = [
      [-30, -20, 4.6, 54, 0x859397, 3], [-14, -37, 4.8, 56, 0x7b8a8e, 12],
      [-24, -27, 4.2, 48, 0x8d9998, 9], [-38, -10, 4, 35, 0x7f8e90, 6],
      [-4, -42, 4.4, 44, 0x929b95, 15],
    ];
    for (const [horizontal, depth, width, height, color, seed] of distant) cityBlock(horizontal, depth, width, height, color, seed);

    const neighbours = [
      [-18.6, -10.8, 5.2, 6.8, 0x929b96, 21], [-9.4, -15.4, 5.6, 8.4, 0x889592, 24],
      [1.6, -17.2, 5.1, 7.6, 0x9aa29b, 27], [11.2, -14.4, 4.8, 6.2, 0x889492, 30],
      [19.6, 11.6, 4.4, 4.8, 0x929b92, 33], [-21.4, 15.2, 5, 4.4, 0x929c93, 36],
    ];
    for (const [horizontal, depth, width, height, color, seed] of neighbours) cityBlock(horizontal, depth, width, height, color, seed);
    for (const [horizontal, depth, color] of [[-17.8, 10.8, 0x9f775f], [18.7, 7.8, 0x687e82], [-17.4, -1.4, 0x9c886d]]) {
      roundedBox([horizontal, -1.12, depth], [6.2, 2.7, 4.1], color);
      roundedBox([horizontal, .28, depth], [6.5, .22, 4.35], new THREE.Color(color).lerp(new THREE.Color(0xffffff), .16).getHex());
      for (let window = -2; window <= 2; window += 1) {
        box([horizontal + window * 1.05, .7, depth + 2.06], [.48, .56, .025], 0xc6d2cd, undefined, 'glow');
      }
    }
    flush(environmentGroup);
    for (const mesh of environmentGroup.children) { mesh.castShadow = false; mesh.receiveShadow = false; }
    createSky();
  }

  function constructWorkshop() {
    shadow(.4, -.57, .2, 27, 22);
    roundedBox([0, -.33, .1], [20.3, .62, 14.8], 0xaeb0c2);
    roundedBox([0, -.64, .1], [19.9, .2, 14.4], 0x7f8499);
    box([0, -.025, .1], [19.65, .075, 14.15], 0xd2d0d1);
    box([0, .02, 2.2], [18.15, .06, 9], 0xf3f0e8);
    box([0, .028, -4.35], [18.15, .078, 4.55], 0xdedfe5);
    box([0, -.38, 6.8], [19.3, .17, .16], 0x82899a);
    box([9.14, -.38, .1], [.15, .17, 13.3], 0x82899a);
    for (let row = 0; row < 6; row += 1) box([0, .052, -1.1 + row * 1.55], [18.1, .006, .014], 0xdedbe0);
    for (let column = 0; column < 10; column += 1) box([-8.25 + column * 1.83, .052, 2.35], [.014, .006, 8.9], 0xdedbe0);
    for (let horizontal = -8.3; horizontal < 9; horizontal += 1.45) box([horizontal, .07, -4.35], [.013, .008, 4.5], 0xc4cbd2);
    for (let depth = -6.25; depth < -2.1; depth += 1.1) box([0, .07, depth], [18.1, .008, .013], 0xc4cbd2);

    box([0, 2.8, -6.63], [18.6, 5.6, .22], 0xe8e8f1);
    box([-9.14, 2.8, .05], [.22, 5.6, 13.3], 0xf0eff6);
    box([0, .5, -6.5], [18.2, 1, .05], 0xd6d4dd);
    box([-9.01, .5, .05], [.05, 1, 13], 0xd6d4dd);
    box([0, 1.07, -6.48], [18.2, .045, .055], 0xb8b5c2, undefined, 'metal');
    box([-8.99, 1.07, .05], [.055, .045, 13], 0xb8b5c2, undefined, 'metal');
    for (let column = 0; column < 12; column += 1) box([-8.1 + column * 1.47, 2.95, -6.5], [.018, 4.4, .025], 0xd4d2dc);
    for (let depth = -5.9; depth < 6; depth += 1.6) box([-9.005, 2.95, depth], [.025, 4.4, .018], 0xd4d2dc);
    box([0, 3.48, -6.48], [18.2, .06, .06], 0xc6c2ce, undefined, 'metal');
    box([-9, 3.48, .05], [.06, .06, 13], 0xc6c2ce, undefined, 'metal');
    box([0, 5.56, -6.5], [18.5, .14, .17], 0xaab0bd, undefined, 'metal');
    box([-9, 5.56, .05], [.17, .14, 13.2], 0xaab0bd, undefined, 'metal');
    box([0, 5.56, 6.72], [19.3, .14, .17], 0xaab0bd, undefined, 'metal');
    box([9.08, 5.56, .1], [.17, .14, 13.2], 0xaab0bd, undefined, 'metal');

    for (let section = 0; section < 3; section += 1) {
      const depth = -.6 + section * 2.25;
      shape('portal', [-9.015, 1.97, depth], [1.96, 2.95, 1], 0xffffff, [0, Math.PI / 2, 0]);
      shape('portal', [-8.99, 1.98, depth], [1.72, 2.66, 1], section === 1 ? 0xc7d9d6 : 0xc9dce7, [0, Math.PI / 2, 0], 'glow');
      shape('arch', [-8.965, 1.98, depth], [1.86, 2.85, 1], 0xdde1e9, [0, Math.PI / 2, 0], 'metal');
      box([-8.91, 1.65, depth], [.035, 2.02, .028], 0xf7f4ef, undefined, 'metal');
      box([-8.93, .64, depth], [.18, .09, 1.94], 0xffffff);
      box([-8.96, 1.12, depth], [.02, .035, 1.7], 0xf2edff);
    }
    for (let panel = 0; panel < 8; panel += 1) {
      const horizontal = -7.65 + panel * 2.18;
      box([horizontal, 4.58, -6.47], [1.78, .76, .035], 0xc4dae2, undefined, 'glow');
      box([horizontal, 4.58, -6.445], [1.84, .035, .035], 0x99a4b2, undefined, 'metal');
      box([horizontal, 4.58, -6.445], [.025, .78, .035], 0x99a4b2, undefined, 'metal');
    }
    for (let panel = 0; panel < 7; panel += 1) {
      const depth = -5.65 + panel * 1.62;
      box([-8.992, 4.56, depth], [.035, .74, 1.3], 0xc8dde4, undefined, 'glow');
      box([-8.968, 4.56, depth], [.035, .035, 1.34], 0x99a4b2, undefined, 'metal');
    }

    box([-2.88, 2.82, -6.47], [.17, 5.5, .34], 0x5c6572, undefined, 'metal');
    box([2.88, 2.82, -6.47], [.17, 5.5, .34], 0x5c6572, undefined, 'metal');
    box([0, 5.3, -6.46], [5.92, .16, .36], 0x5c6572, undefined, 'metal');
    box([.5, 2.18, -6.46], [3.58, 4.08, .11], 0x3e485d);
    box([.5, 3.35, -6.38], [3.08, .13, .1], 0x232d40, undefined, 'metal');
    box([.5, 1.12, -6.38], [3.08, .13, .1], 0x232d40, undefined, 'metal');
    box([.5, 3.5, -6.37], [2.85, .025, .045], 0xc5a66b, undefined, 'glow');
    box([.5, 3, -6.46], [3.72, .32, .07], 0x4e5a70);
    roundedBox([.5, 2.1, -6.32], [2.85, 2.05, .15], 0xa5adb9, undefined, 'metal');
    panel('display', [.5, 2.1, -6.239], [2.65, 1.85]);
    roundedBox([.5, .92, -6.31], [2.5, .14, .34], 0xc9b087, undefined, 'metal');
    for (const horizontal of [-.25, .55, 1.25]) {
      cylinder([horizontal, 1.08, -6.23], [.11, .2, .11], 0xd4dde2);
      cylinder([horizontal, 1.2, -6.23], [.045, .16, .045], 0x9ca6b3, undefined, 'metal');
    }

    for (let stripe = 0; stripe < 18; stripe += 1) box([6.18 + stripe * .14, 1.42, -6.43], [.044, 1.9, .045], 0xb7bdc5);
    roundedBox([7.3, 2.42, -6.37], [2.5, .09, .22], 0xd7d5d9, undefined, 'metal');
    roundedBox([7.3, .42, -6.37], [2.5, .1, .22], 0xc5c2c8, undefined, 'metal');
    shape('portal', [5.05, 1.25, -6.33], [1.85, 2.35, 1], 0x9aa5c3, undefined, 'glow');
    shape('arch', [5.05, 1.25, -6.29], [1.95, 2.43, 1], 0xe5e7ec, undefined, 'metal');
    box([5.05, .08, -6.05], [1.85, .07, .68], 0xf7f5ee);

    box([-6.1, 2.55, -5.08], [5.7, .24, 2.62], 0x8d919e, undefined, 'metal');
    box([-6.1, 2.68, -5.08], [5.64, .035, 2.56], 0xb18b62);
    box([6.1, 2.55, -5.08], [5.7, .24, 2.62], 0x8d919e, undefined, 'metal');
    box([6.1, 2.68, -5.08], [5.64, .035, 2.56], 0xb18b62);
    box([-6.1, 2.43, -3.8], [5.76, .13, .12], 0x59616b, undefined, 'metal');
    box([6.1, 2.43, -3.8], [5.76, .13, .12], 0x59616b, undefined, 'metal');
    for (const horizontal of [-8.78, -3.35, 3.35, 8.78]) box([horizontal, 1.31, -3.91], [.18, 2.54, .18], 0x5f6874, undefined, 'metal');
    for (const horizontal of [-8.78, -6.1, -3.35, 3.35, 6.1, 8.78]) box([horizontal, 2.32, -5.75], [.14, .14, 1.67], 0x5f6874, undefined, 'metal');

    const balconyRail = (start, end, depth, alongX) => {
      const length = Math.abs(end - start);
      const segments = Math.max(3, Math.round(length / .82));
      for (let index = 0; index < segments; index += 1) {
        const middle = start + (index + .5) * (end - start) / segments;
        if (alongX) box([middle, 3.12, depth], [length / segments - .07, .78, .018], 0xe8f1f2, undefined, 'glass');
        else box([depth, 3.12, middle], [.018, .78, length / segments - .07], 0xe8f1f2, undefined, 'glass');
      }
      for (let index = 0; index <= segments; index += 1) {
        const point = start + index * (end - start) / segments;
        if (alongX) box([point, 3.07, depth], [.042, .92, .042], 0x58616c, undefined, 'metal');
        else box([depth, 3.07, point], [.042, .92, .042], 0x58616c, undefined, 'metal');
      }
      const middle = (start + end) / 2;
      if (alongX) {
        box([middle, 3.54, depth], [length, .055, .07], 0xa4774b, undefined, 'metal');
        box([middle, 2.85, depth], [length, .025, .035], 0x58616c, undefined, 'metal');
      } else {
        box([depth, 3.54, middle], [.07, .055, length], 0xa4774b, undefined, 'metal');
        box([depth, 2.85, middle], [.035, .025, length], 0x58616c, undefined, 'metal');
      }
    };
    balconyRail(-8.8, -3.4, -3.73, true);
    balconyRail(3.4, 8.8, -3.73, true);
    balconyRail(-3.36, -6.24, -3.36, false);
    balconyRail(3.36, -6.24, 3.36, false);

    for (let step = 0; step < 15; step += 1) {
      const vertical = .11 + step * .18;
      const depth = 4.18 - step * .56;
      box([-8.37, vertical, depth], [1.04, .18, .64], 0xb7b1c2);
      box([-8.37, vertical + .092, depth], [1.02, .018, .61], 0xdcd4d5);
    }
    beamBetween([-8.9, .08, 4.18], [-8.9, 2.66, -3.68], .085, 0x53606b);
    beamBetween([-7.84, .08, 4.18], [-7.84, 2.66, -3.68], .07, 0x53606b);
    beamBetween([-7.79, 1.02, 4.12], [-7.79, 3.58, -3.72], .045, 0xa4774b);
    beamBetween([-7.79, .62, 4.12], [-7.79, 3.18, -3.72], .026, 0x58616c);
    for (let step = 1; step < 15; step += 3) {
      const vertical = .2 + step * .18;
      const depth = 4.18 - step * .56;
      box([-7.79, vertical + .34, depth], [.038, .68, .038], 0x58616c, undefined, 'metal');
    }

    roundedBox([-6.15, 3.18, -5.2], [3.95, .11, .92], 0xb38d62);
    for (const horizontal of [-7.65, -4.65]) {
      box([horizontal, 2.94, -5.2], [.08, .46, .78], 0x7f8795, undefined, 'metal');
      box([horizontal, 2.72, -5.2], [.34, .05, .9], 0x7f8795, undefined, 'metal');
    }
    box([-6.15, 3.26, -5.57], [1.4, .025, .38], 0xe8e2d5);
    box([-6.68, 3.3, -5.13], [.62, .06, .36], 0x7b8e8b);
    cylinder([-4.98, 3.3, -5.08], [.11, .22, .11], 0xe7d8c0);
    stool(-6.9, -3.92, 0x9e8172, 2.67);
    stool(-5.4, -3.92, 0x9e8172, 2.67);
    box([-8.55, 3.83, -6.03], [.16, 2.1, .16], 0x7f8795, undefined, 'metal');
    box([-3.55, 3.83, -6.03], [.16, 2.1, .16], 0x7f8795, undefined, 'metal');
    for (const elevation of [2.98, 3.48, 3.98, 4.48]) box([-6.05, elevation, -6.03], [5.05, .075, .38], 0xb08a60);
    for (let book = 0; book < 17; book += 1) {
      const horizontal = -8.15 + (book % 9) * .48;
      const depth = book < 9 ? -6.02 : -6.02;
      const elevation = book < 9 ? 3.56 : 4.06;
      box([horizontal, elevation, depth], [.08 + (book % 3) * .035, .38 - (book % 4) * .04, .22], [0x879da0, 0xb57f69, 0xc6ad7f, 0x7d86a9][book % 4]);
    }

    for (let shelf = 0; shelf < 3; shelf += 1) box([6.2, 3.18 + shelf * .62, -6.1], [4.9, .08, .44], 0xb08a60);
    for (const horizontal of [3.85, 8.55]) box([horizontal, 3.82, -6.1], [.12, 2.3, .5], 0x7f8795, undefined, 'metal');
    for (let boxIndex = 0; boxIndex < 12; boxIndex += 1) {
      const horizontal = 4.05 + (boxIndex % 6) * .7;
      const elevation = boxIndex < 6 ? 3.42 : 4.05;
      roundedBox([horizontal, elevation, -6.08], [.48, .32 + (boxIndex % 3) * .06, .34], [0xadb6b2, 0xc1ad8f, 0xb5aab9][boxIndex % 3]);
    }
    roundedBox([6.3, 3.42, -4.55], [1.9, .13, .72], 0xb6a892);
    cylinder([5.62, 3.92, -4.72], [.07, .91, .07], 0x737d8d, undefined, 'metal');
    shape('cone', [5.62, 4.38, -4.72], [.58, .21, .58], 0xc8b28d);

    box([-4.3, .76, -5.05], [5.4, .98, .24], 0x9ba9a2);
    roundedBox([-4.3, .38, -4.62], [5.2, .34, 1.35], 0x98a8a1);
    for (const horizontal of [-5.75, -4.3, -2.85]) roundedBox([horizontal, .67, -4.48], [1.35, .23, 1.17], 0xb7c1b8);
    roundedBox([-4.3, .82, -5.32], [5.3, .68, .22], 0xb1b9af, [-.18, 0, 0]);
    roundedBox([-.2, .51, -4.18], [1.65, .12, 1.05], 0xddd2bd);
    cylinder([-.2, .27, -4.18], [.41, .46, .41], 0x8e9c9f, undefined, 'metal');
    plant(2.67, -4.45, 1.24);
    stool(-5.9, -3.85, 0x9e8172);
    stool(-2.85, -3.85, 0x9e8172);

    entity = { id: 'reception', area: 'reception' };
    roundedBox([7.15, 1, .8], [2.35, .16, 2.8], 0xf4efe4);
    roundedBox([7.15, .49, .8], [2.12, .95, 2.48], 0xaeb8bd);
    box([7.15, .55, 2.06], [1.9, .62, .02], 0x4f6a70);
    box([7.15, 1.13, .12], [.8, .09, .5], 0xb8c2c9);
    box([7.15, 1.43, .12], [.12, .6, .12], 0xb8c2c9);
    roundedBox([7.15, 1.83, .16], [1.9, 1.24, .08], 0xd9dee2, undefined, 'metal');
    panel('display', [7.15, 1.83, .211], [1.75, 1.1]);
    for (let rib = 0; rib < 14; rib += 1) roundedBox([6.3 + rib * .13, .53, 2.08], [.055, .76, .035], 0x745f4f);
    box([7.15, .16, 2.09], [1.95, .025, .03], 0xc3d0ce, undefined, 'glow');
    shape('halo', [7.15, 3.55, .7], [1.8, 1.8, 1.8], 0xc3ad83, [Math.PI / 2, 0, 0], 'glow');
    sphere([7.15, 3.55, .7], [.3, .3, .3], 0xb8d5d4);
    entity = { id: 'add', area: 'installation' };
    box([7.15, 1.09, 1.22], [.93, .025, 1.18], 0xb09b79);
    box([7.15, 1.11, 1.22], [.85, .01, 1.1], 0xfff9f2);
    box([7.15, 1.125, .73], [.32, .02, .08], 0x7b6a51, undefined, 'metal');
    panel('document', [7.15, 1.122, 1.22], [.85, 1.1], [-Math.PI / 2, 0, 0]);
    entity = null;

    roundedBox([7.9, .96, 4.85], [1.4, 1.95, 2.1], 0xd1d3d9);
    box([7.9, 1.96, 4.85], [1.5, .09, 2.18], 0xb08a60);
    for (let shelf = 0; shelf < 4; shelf += 1) box([7.13, .43 + shelf * .44, 4.85], [.025, .02, 2.02], 0x979da8);
    for (let boxIndex = 0; boxIndex < 8; boxIndex += 1) box([7.88, 1.98, 4.12 + (boxIndex % 4) * .46], [.47, .18 + (boxIndex % 3) * .025, .34], [0x6f7f86, 0x947966, 0xb6a17c][boxIndex % 3]);
    plant(7.9, 2.25, 1.25);
    plant(-7.9, 5.85, 1.15);
    plant(-8.1, -2.8, .82);

    box([-2.2, .115, -4.05], [5.05, .025, 2.8], 0x9e7665);
    box([-2.2, .13, -4.05], [4.7, .014, 2.45], 0xb88f7b);
    box([-2.2, .14, -4.05], [4.3, .008, 2.08], 0xd0aa8d);
    roundedBox([0, .44, -4.35], [3.4, .14, 1.42], 0xcbbaa1);
    for (const horizontal of [-1.2, 0, 1.2]) box([horizontal, .22, -4.35], [.09, .44, 1.1], 0x777f8e, undefined, 'metal');
    cylinder([0, .78, -4.05], [.13, .12, .13], 0x9fa9ae);
    cylinder([0, .87, -4.05], [.055, .06, .055], 0xa1aaaf);
    box([-.85, .58, -4.55], [.42, .055, .53], 0xddd2be);
    box([.64, .6, -4.17], [.35, .05, .43], 0x7f918c);

    roundedBox([7.15, 4.37, .7], [.6, .06, .6], 0xc9b48f, [0, 0, 0], 'metal');
    for (const horizontal of [-5.4, -.7, 3.95]) {
      box([horizontal, 1.12, 1.15], [.035, .08, .04], 0xc8ad7f, undefined, 'glow');
      box([horizontal, .11, 2.25], [3.78, .015, .04], 0xc8ad7f, undefined, 'glow');
    }
    pendant(0, .65, 4.72, 12.4, 0x7d8492);
    pendant(0, 4.25, 4.72, 12.4, 0x7d8492);
    shape('halo', [0, 4.58, -4.45], [2.35, 2.35, 2.35], 0xcaae7f, [Math.PI / 2, 0, 0], 'glow');
    cylinder([0, 4.58, -4.45], [.21, .07, .21], 0xf7eed8);
    for (const horizontal of [-6.2, 0, 6.2]) beamBetween([horizontal, 5.45, -6.4], [horizontal, 5.45, 6.4], .075, 0x5d6570);
    for (const depth of [-5.42, 4.55]) beamBetween([-9.02, 5.47, depth], [9.02, 5.47, depth], .07, 0x5d6570);
    beamBetween([-9, 3.55, 6.65], [-9, 5.47, 6.65], .12, 0x7a8393);
    beamBetween([9, 3.55, 6.65], [9, 5.47, 6.65], .12, 0x7a8393);
    beamBetween([-9, 3.55, -6.44], [-9, 5.47, -6.44], .12, 0x7a8393);
    beamBetween([9, 3.55, -6.44], [9, 5.47, -6.44], .12, 0x7a8393);

    flush(staticGroup);
  }

  function constructZoneLayers() {
    for (const index of [1, 2, 3]) {
      const layer = new THREE.Group();
      layer.name = `zone-${index}`;
      layer.visible = false;
      effectsGroup.add(layer);
      entity = null;
      if (index === 1) {
        for (const horizontal of [-7.4, -5.2, -3, -.8]) {
          box([horizontal, 4.52, -6.28], [1.9, .84, .03], 0xc8b995);
          for (let line = 0; line < 3; line += 1) box([horizontal, 4.25 + line * .27, -6.255], [1.72, .018, .012], 0xe8ddc8);
        }
        roundedBox([-5.5, 1.55, -6.35], [3.55, 1.58, .06], 0x8d7358);
        roundedBox([-5.5, 1.55, -6.312], [3.3, 1.33, .018], 0xa9957b);
        for (let row = 0; row < 3; row += 1) {
          for (let column = 0; column < 4; column += 1) {
            const horizontal = -6.65 + column * .77;
            const elevation = 1.11 + row * .4;
            box([horizontal, elevation, -6.296], [.59, .3, .008], [0xeee5d3, 0xd9d8cd, 0xc9d7d4][(row + column) % 3], [0, 0, (row + column) % 2 ? .025 : -.018]);
            box([horizontal, elevation + .17, -6.288], [.055, .024, .009], 0x554c43);
          }
        }
        for (const depth of [-4.92, -4.58, -4.2]) {
          cylinder([-8.37, .17, depth], [.12, 1.08, .12], 0xb4a58d, [Math.PI / 2, 0, 0]);
          cylinder([-8.37, .17, depth], [.055, 1.1, .055], 0x7a6f60, [Math.PI / 2, 0, 0]);
        }
        roundedBox([-8.37, .5, -4.15], [.38, .72, .38], 0x6f7b78, undefined, 'metal');
        beamBetween([-8.28, .08, 3.96], [-8.04, 1.54, 3.78], .055, 0x6d5b48);
        beamBetween([-7.52, .08, 3.96], [-7.77, 1.54, 3.78], .055, 0x6d5b48);
        roundedBox([-7.9, 1.45, 3.74], [1.12, .82, .075], 0xb49a77, [-.12, 0, 0]);
        box([-7.9, 1.47, 3.69], [.98, .68, .025], 0xe8dfcc, [-.12, 0, 0]);
        for (let line = 0; line < 3; line += 1) box([-7.9, 1.27 + line * .16, 3.65], [.73 - line * .1, .016, .012], 0x8d9b9a, [-.12, 0, .02]);
        cylinder([-7.9, .33, 4.02], [.17, .58, .17], 0x6e6357, undefined, 'metal');
        cylinder([-7.9, 1.05, 3.78], [.09, .42, .09], 0x615548, [0, 0, -.18]);
      } else if (index === 2) {
        for (const horizontal of [-7.4, -5.2, -3, -.8]) {
          box([horizontal, 4.52, -6.28], [1.9, .84, .03], 0x596b70);
          for (let line = 0; line < 5; line += 1) box([horizontal, 4.17 + line * .17, -6.252], [1.72, .055, .014], 0x90a3a4, [0, 0, .045]);
        }
        roundedBox([-5.5, 1.55, -6.35], [3.55, 1.58, .06], 0x586467);
        roundedBox([-5.5, 1.55, -6.312], [3.3, 1.33, .02], 0x44575a);
        for (let row = 0; row < 4; row += 1) {
          for (let column = 0; column < 8; column += 1) box([-6.86 + column * .39, .98 + row * .34, -6.296], [.035, .035, .008], 0x8a9996);
        }
        for (const [horizontal, elevation, length, tilt] of [[-6.55, 1.35, .72, .16], [-6.15, 1.72, .92, -.12], [-4.65, 1.2, .5, .3], [-4.55, 1.66, .82, -.24]]) {
          box([horizontal, elevation, -6.287], [length, .045, .026], 0xb7bdc0, [0, 0, tilt]);
          sphere([horizontal - length * .5, elevation - Math.sin(tilt) * length * .5, -6.285], [.08, .08, .03], 0x9ba5a8);
        }
        for (const horizontal of [-8.85, -2.6]) beamBetween([horizontal, 4.92, -6.22], [horizontal, 3.35, -6.22], .062, 0x9e6b4b);
        beamBetween([-8.85, 4.92, -6.22], [-2.6, 4.92, -6.22], .062, 0x9e6b4b);
        beamBetween([-2.6, 4.92, -6.22], [-2.6, 3.35, -6.22], .062, 0x9e6b4b);
        for (const depth of [-5.48, -5.12]) cylinder([-8.1, .28, depth], [.52, .24, .52], 0x9c714f, [Math.PI / 2, 0, 0]);
        roundedBox([-7.55, .32, -4.58], [.86, .6, .68], 0x71827f);
        roundedBox([-7.55, .8, -4.58], [.62, .38, .54], 0x9a7960);
        beamBetween([-6.3, 4.82, -4.35], [-2.1, 4.82, -4.35], .085, 0x5d6d70);
        roundedBox([-3.65, 4.57, -4.35], [.78, .26, .44], 0x7d8d8d, undefined, 'metal');
        cylinder([-3.65, 3.68, -4.35], [.026, 1.56, .026], 0x89999a, undefined, 'metal');
        shape('halo', [-3.65, 2.84, -4.35], [.42, .42, .42], 0x9a7b5b, [Math.PI / 2, 0, 0]);
        roundedBox([-8.08, .48, 4.16], [1.14, .68, .58], 0x5b6e71, undefined, 'metal');
        box([-8.08, .83, 4.16], [1.02, .05, .5], 0x8c9999, undefined, 'metal');
        for (const side of [-1, 1]) cylinder([-8.08 + side * .4, .11, 4.16], [.1, .08, .1], 0x454d4f, [Math.PI / 2, 0, 0]);
        for (let tool = 0; tool < 4; tool += 1) box([-8.42 + tool * .22, 1.02, 4.16], [.045, .28 + (tool % 2) * .12, .035], 0xb3af9d, [0, 0, (tool - 1.5) * .08]);
      } else {
        for (const horizontal of [-7.4, -5.2, -3, -.8]) {
          box([horizontal, 4.52, -6.28], [1.9, .84, .03], 0xb29a73);
          for (let line = 0; line < 4; line += 1) box([horizontal, 4.2 + line * .21, -6.255], [1.76, .034, .012], 0x715f48);
          box([horizontal, 4.52, -6.249], [.035, .8, .014], 0x715f48);
        }
        roundedBox([-5.5, 1.55, -6.35], [3.55, 1.58, .06], 0x6e5944);
        roundedBox([-5.5, 1.55, -6.312], [3.3, 1.33, .02], 0x89775e);
        for (let row = 0; row < 3; row += 1) {
          for (let column = 0; column < 6; column += 1) {
            const horizontal = -6.72 + column * .48;
            const elevation = 1.12 + row * .38;
            box([horizontal, elevation, -6.292], [.4, .27, .012], 0xa49478);
            box([horizontal, elevation, -6.282], [.14, .024, .011], 0x554b3f);
          }
        }
        for (const [horizontal, elevation, width, height] of [[-8.25, .38, 1.02, .72], [-8.25, .82, .76, .5], [-2.95, .42, 1.15, .8]]) {
          roundedBox([horizontal, elevation, -4.72], [width, height, .72], 0x9f8b6d);
          box([horizontal, elevation + height * .2, -4.34], [.34, .05, .02], 0xd0bd9b);
        }
        for (const side of [-1, 1]) cylinder([-2.95 + side * .4, .11, -4.46], [.1, .08, .1], 0x555b5d, [Math.PI / 2, 0, 0]);
        roundedBox([-2.95, .9, -4.72], [1.06, .06, .62], 0x5c6260, undefined, 'metal');
        roundedBox([-8.08, .48, 4.16], [1.16, .72, .62], 0x725e46);
        box([-8.08, .86, 4.16], [1.06, .05, .52], 0x9c8566);
        roundedBox([-8.34, 1.06, 4.16], [.48, .36, .42], 0xb09a78);
        roundedBox([-7.83, 1.03, 4.16], [.42, .3, .38], 0x8f7b5f);
        for (const side of [-1, 1]) cylinder([-8.08 + side * .41, .11, 4.16], [.1, .08, .1], 0x4d4e4b, [Math.PI / 2, 0, 0]);
        for (const [horizontal, depth, length] of [[.7, -2.35, 1.05], [1.55, -2.8, .72], [2.3, -2.05, .86]]) {
          beamBetween([horizontal, 5.02, depth], [horizontal, 4.36, depth], .022, 0x766551);
          shape('cone', [horizontal, 4.31, depth], [.32, .18, .32], 0xcdb88f);
          sphere([horizontal, 4.24, depth], [.105, .105, .105], 0xf0d9ab);
        }
        for (const [horizontal, depth, drop] of [[-5.45, -4.35, 1.08], [-4.42, -4.55, .82], [-3.52, -4.25, 1.22]]) {
          beamBetween([horizontal, 5.06, depth], [horizontal, 5.06 - drop, depth], .018, 0x766551);
          shape('cone', [horizontal, 5.01 - drop, depth], [.43, .22, .43], 0xcdb88f);
          sphere([horizontal, 4.96 - drop, depth], [.12, .12, .12], 0xf0d9ab);
        }
      }
      flush(layer);
      zoneLayers.push(layer);
    }
    zoneLayers[0].visible = true;
  }

  function upperFloorGeometry(level, levels, palette) {
    const pose = workshopLevel(level);
    const y = pose.y;
    const [warm, cool, pale] = palette[pose.theme];
    const glass = [0xa5c3c2, 0xaec8c6, 0xb9c9c0, 0xaec3c1, 0xbfc7bc, 0xa7c3c5][pose.theme];
    const edge = [0x89989a, 0x8c9798, 0x98988f, 0x8a9493, 0x96978d, 0x829396][pose.theme];

    box([-6.12, y - .06, .1], [5.72, .075, 12.72], glass, undefined, 'glassFloor');
    box([6.12, y - .06, .1], [5.72, .075, 12.72], glass, undefined, 'glassFloor');
    box([0, y - .06, 2.62], [6.32, .075, 7.74], glass, undefined, 'glassFloor');
    box([0, y - .06, -5.87], [6.32, .075, 1.28], glass, undefined, 'glassFloor');
    for (const horizontal of [-9.07, 9.07]) box([horizontal, y - .02, .1], [.1, .11, 13.2], edge, undefined, 'metal');
    for (const depth of [-6.55, 6.55]) box([0, y - .02, depth], [18.25, .11, .1], edge, undefined, 'metal');
    for (const horizontal of [-3.2, 3.2]) box([horizontal, y + .01, .1], [.045, .025, 12.5], 0xaab5b4, undefined, 'metal');
    for (const depth of [-5.28, -1.3, 2.62, 6.12]) box([0, y + .01, depth], [18.05, .025, .04], 0xaab5b4, undefined, 'metal');
    box([0, y + .04, 6.26], [17.8, .022, .035], 0xd2b16d, undefined, 'glow');

    const atriumFront = -1.3;
    const atriumBack = -5.28;
    for (const horizontal of [-3.2, 3.2]) {
      box([horizontal, y + .34, (atriumFront + atriumBack) * .5], [.035, .68, atriumFront - atriumBack], 0xd0e0dd, undefined, 'glassWall');
      for (const depth of [atriumFront, (atriumFront + atriumBack) * .5, atriumBack]) box([horizontal, y + .34, depth], [.05, .72, .05], 0x6f7e80, undefined, 'metal');
    }
    box([0, y + .34, atriumFront], [6.4, .68, .035], 0xd0e0dd, undefined, 'glassWall');
    box([0, y + .72, atriumFront], [6.4, .045, .055], 0xb6925c, undefined, 'metal');
    box([0, y + .72, atriumBack], [6.4, .045, .055], 0xb6925c, undefined, 'metal');

    box([0, y + 1.46, -6.48], [18.45, 2.92, .035], 0xc8dcda, undefined, 'glassWall');
    for (const horizontal of [-9.04, -5.98, -2.92, .14, 3.2, 6.26, 9.04]) box([horizontal, y + 1.46, -6.46], [.035, 2.96, .055], 0x7d8d8d, undefined, 'metal');
    for (const elevation of [.02, 2.87]) box([0, y + elevation, -6.45], [18.35, .055, .06], 0x7d8d8d, undefined, 'metal');
    for (const horizontal of [-9.04, 9.04]) {
      box([horizontal, y + 1.46, .12], [.035, 2.92, 12.75], 0xc3d8d5, undefined, 'glassWall');
      for (const depth of [-6.42, -3.26, -.1, 3.06, 6.18]) box([horizontal, y + 1.46, depth], [.06, 2.96, .035], 0x7d8d8d, undefined, 'metal');
    }

    roundedBox([5.86, y + .42, -3.18], [3.1, .16, 1.34], warm);
    for (const side of [-1, 1]) cylinder([5.86 + side * .72, y + .17, -3.18], [.08, .44, .08], 0x5e666a, undefined, 'metal');
    for (const horizontal of [4.75, 5.86, 6.97]) stool(horizontal, -2.76, cool, y);
    roundedBox([7.55, y + .76, -5.65], [2.3, 1.48, .48], cool, undefined, 'metal');
    for (let shelf = 0; shelf < 4; shelf += 1) box([7.55, y + .26 + shelf * .34, -5.38], [2.05, .035, .3], pale);
    for (let item = 0; item < 9; item += 1) box([6.7 + (item % 5) * .42, y + .45 + Math.floor(item / 5) * .67, -5.22], [.3, .22 + (item % 3) * .045, .22], [warm, cool, pale][item % 3]);
    roundedBox([-7.9, y + .58, -5.52], [1.25, 1.12, .85], 0x6f7a78);
    plant(-8.0, -5.15, .64, y + .05);
    plant(8.1, 5.1, .72, y + .05);
    plant(-3.1, -4.7, .5, y + .05);
    box([-8.6, y + 2.76, .2], [.06, .06, 10.5], 0xb8a07e, undefined, 'glow');
    for (const depth of [-5.2, -1.8, 1.6, 5.0]) {
      beamBetween([-3.6, y + 2.93, depth], [3.6, y + 2.93, depth], .025, 0x7b8788);
      for (const horizontal of [-3.6, 3.6]) cylinder([horizontal, y + 2.52, depth], [.018, .82, .018], 0x7b8788, undefined, 'metal');
      box([0, y + 2.9, depth], [2.5, .035, .16], pale, undefined, 'glow');
    }
    for (const horizontal of [-9.28, 9.28]) for (const depth of [-6.72, 6.72]) beamBetween([horizontal, y - .08, depth], [horizontal, y + 2.92, depth], .045, 0x8d999a);
    beamBetween([-9.28, y + 2.92, -6.72], [9.28, y + 2.92, -6.72], .045, 0x8d999a);
    beamBetween([-9.28, y + 2.92, 6.72], [9.28, y + 2.92, 6.72], .045, 0x8d999a);

    const last = level === levels;
    const nextY = last ? y + workshopFloors.spacing : workshopLevel(level + 1).y;
    const steps = Math.max(7, Math.round((nextY - y) / .27));
    for (let step = 0; step < steps; step += 1) {
      const direction = level % 2 ? 1 : -1;
      const depth = -5.2 + direction * step * .96;
      box([-9.82, y + (step + .5) * (nextY - y) / steps, depth], [1.08, .075, .66], 0x92a0a1, undefined, 'metal');
    }
    beamBetween([-10.28, y + .58, -5.2], [-10.28, nextY + .46, 3.72 * (level % 2 ? 1 : -1)], .028, 0x93a0a0);
    beamBetween([-9.35, y + .58, -5.2], [-9.35, nextY + .46, 3.72 * (level % 2 ? 1 : -1)], .028, 0x93a0a0);
    if (last) {
      box([0, y + 3.25, 0], [19.1, .055, 13.8], 0xbcd3d2, undefined, 'glass');
      for (const horizontal of [-6.2, 0, 6.2]) beamBetween([horizontal, y + 3.2, -6.9], [horizontal, y + 3.2, 6.9], .05, 0x8b9899);
      for (const depth of [-4.4, 0, 4.4]) beamBetween([-9.5, y + 3.2, depth], [9.5, y + 3.2, depth], .045, 0x8b9899);
    }
  }

  function createStaticGhost() {
    if (staticGhostGroup) return;
    staticGhostGroup = staticGroup.clone(true);
    staticGhostGroup.traverse(node => {
      if (!node.isMesh) return;
      node.material = cloneGhostMaterial(node.material, node.userData.kind || 'solid');
      node.castShadow = false;
      node.receiveShadow = false;
      node.renderOrder = 1;
      if (node.userData.kind === 'shadow') node.visible = false;
    });
    staticGhostGroup.visible = false;
    scene.add(staticGhostGroup);
  }

  function buildFloorSlab(level) {
    const y = workshopLevel(level).y;
    const parts = [
      { position: [-6.12, y - .145, .1], scale: [5.72, .17, 12.72] },
      { position: [6.12, y - .145, .1], scale: [5.72, .17, 12.72] },
      { position: [0, y - .145, 2.62], scale: [6.32, .17, 7.74] },
      { position: [0, y - .145, -5.87], scale: [6.32, .17, 1.28] },
    ];
    const geometry = mergedGeometry(geometries.box, parts);
    const slabMaterial = new THREE.MeshPhongMaterial({ color: 0xcfc6b7, specular: 0x6c6a63, shininess: 12 });
    const slab = new THREE.Mesh(geometry, slabMaterial);
    slab.castShadow = true;
    slab.receiveShadow = true;
    slab.userData.ownedGeometry = true;
    slab.userData.ownedMaterial = true;
    return slab;
  }

  function buildFloorInterior(level, levels, palette) {
    batchMode = 'solid';
    batchLevel = level;
    entity = null;
    upperFloorGeometry(level, levels, palette);
    const group = new THREE.Group();
    group.userData.level = level;
    flush(group);
    group.add(buildFloorSlab(level));
    group.visible = false;
    floorShowcase.add(group);
    floorInteriors.set(level, group);
  }

  function disposeFloorInterior(group) {
    group.traverse(node => {
      if (!node.isMesh) return;
      if (node.userData.ownedGeometry) node.geometry.dispose();
      if (node.userData.ownedMaterial) node.material.dispose();
    });
  }

  function hideGhostFloor(level) {
    for (const mesh of towerGroup.children) {
      const levels = mesh.userData.instanceLevels;
      const matrices = mesh.userData.matrices;
      if (!levels?.length || !matrices) continue;
      levels.forEach((candidate, index) => mesh.setMatrixAt(index, candidate === level ? hiddenMatrix : matrices[index]));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  function applyFloorFocus(level) {
    const active = Math.max(1, Math.round(level));
    if (staticGhostGroup) {
      staticGroup.visible = active === 1;
      staticGhostGroup.visible = active !== 1;
    }
    for (const [candidate, group] of floorInteriors) group.visible = candidate === active;
    hideGhostFloor(active > 1 ? active : -1);
    renderer.shadowMap.needsUpdate = true;
  }

  function rebuildTower(count) {
    const next = String(Math.max(1, Math.round(count)));
    if (towerSignature === next) return;
    const previousLevels = Number(towerSignature) || 0;
    towerSignature = next;
    towerGroup.clear();
    floorShowcase.clear();
    for (const group of floorInteriors.values()) disposeFloorInterior(group);
    floorInteriors.clear();
    entity = null;
    const palette = [
      [0xb49a78, 0x718d8d, 0xd0c2a4], [0x73868d, 0x9b7963, 0xc1cbd0],
      [0xa48264, 0x798d77, 0xd4c2a4], [0x6f7d85, 0x9a8870, 0xc6ced0],
      [0x9e8e78, 0x7b8b81, 0xcfc6b2], [0x71828a, 0xa07865, 0xbfc9cd],
    ];
    const levels = Math.max(1, Math.round(count));
    batchMode = 'ghost';
    for (let level = 2; level <= levels; level += 1) {
      batchLevel = level;
      upperFloorGeometry(level, levels, palette);
    }
    flush(towerGroup);
    for (const mesh of towerGroup.children) { mesh.castShadow = false; mesh.receiveShadow = false; }
    for (let level = 2; level <= levels; level += 1) buildFloorInterior(level, levels, palette);
    applyFloorFocus(zone);
    if (previousLevels && levels > previousLevels) startTowerGrowth(previousLevels, levels);
    renderer.shadowMap.needsUpdate = true;
  }

  function startTowerGrowth(fromLevel, toLevel) {
    if (towerGrowthRig) effectsGroup.remove(towerGrowthRig);
    const fromY = workshopLevel(fromLevel).y;
    const rise = workshopLevel(toLevel).y - fromY + 2.8;
    const parts = [];
    for (const horizontal of [-10.35, -9.35]) {
      for (const depth of [-5.25, -3.2]) parts.push({ position: [horizontal, rise * .5, depth], scale: [.045, rise, .045] });
    }
    for (const elevation of [.18, rise * .54, rise - .22]) {
      for (const depth of [-5.25, -3.2]) parts.push({ position: [-9.85, elevation, depth], scale: [1.08, .045, .045] });
      parts.push({ position: [-9.85, elevation, -4.22], scale: [.045, .045, 2.1] });
    }
    parts.push({ position: [-9.85, rise - .12, -4.22], scale: [1.24, .055, 2.34] });
    const geometry = mergedGeometry(geometries.box, parts);
    towerGrowthMaterial = dynamicMaterial(0xc7a16d, { transparent: true, opacity: .78, depthWrite: false, emissive: 0x4e3119, emissiveIntensity: .35 });
    towerGrowthRig = new THREE.Mesh(geometry, towerGrowthMaterial);
    towerGrowthRig.userData.towerGrowth = true;
    towerGrowthRig.position.set(0, fromY, 0);
    towerGrowthRig.scale.y = .06;
    effectsGroup.add(towerGrowthRig);
    towerGrowthStarted = performance.now();
    towerGrowthUntil = towerGrowthStarted + 1650;
    activateEffects(1700);
  }

  function createCat() {
    catRig = new THREE.Group();
    catRig.name = 'cat-station';
    const initial = catStation({ mode: 'idle', level: floor.level });
    catRig.position.set(...initial.position);
    catRig.rotation.y = initial.rotation;
    catRig.scale.setScalar(CAT_SCALE);
    effectsGroup.add(catRig);
    catLocator = createCatLocator();
  }

  function createCatLocator() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cat-locator';
    button.hidden = true;
    button.setAttribute('aria-label', '找到墨点，摸摸猫');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.classList.add('cat-locator-paw');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    for (const [cx, cy, rx, ry] of [[4.1, 5.9, 1.35, 1.65], [7.1, 4.7, 1.3, 1.7], [10.2, 5.1, 1.3, 1.7], [12.5, 7.2, 1.2, 1.45], [8, 10.2, 2.7, 2.2]]) {
      const pad = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
      pad.setAttribute('cx', String(cx));
      pad.setAttribute('cy', String(cy));
      pad.setAttribute('rx', String(rx));
      pad.setAttribute('ry', String(ry));
      icon.append(pad);
    }
    const name = document.createElement('span');
    name.textContent = '墨点';
    button.append(icon, name);
    button.addEventListener('click', () => petCat());
    labelsLayer.append(button);
    return button;
  }

  const catBoundsCorner = new THREE.Vector3();
  function catScreenBounds() {
    if (!catActor || !catRig?.visible || roomGuide || transition || focusTarget) return null;
    const boundsMesh = catActor.boundsMesh || catActor.mesh;
    const bounds = boundsMesh.geometry.boundingBox;
    if (!bounds) return null;
    boundsMesh.updateWorldMatrix(true, false);
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const horizontal of [bounds.min.x, bounds.max.x]) {
      for (const elevation of [bounds.min.y, bounds.max.y]) {
        for (const depth of [bounds.min.z, bounds.max.z]) {
          catBoundsCorner.set(horizontal, elevation, depth).applyMatrix4(boundsMesh.matrixWorld).project(camera);
          const x = (catBoundsCorner.x * .5 + .5) * width;
          const y = (-catBoundsCorner.y * .5 + .5) * height;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
    }
    if (![left, right, top, bottom].every(Number.isFinite) || right < 0 || left > width || bottom < 0 || top > height) return null;
    return { left: left - 5, right: right + 5, top: top - 5, bottom: bottom + 5 };
  }

  function updateCatLocator(bounds) {
    if (!catLocator) return;
    if (!bounds) { catLocator.hidden = true; return; }
    const horizontal = Math.max(38, Math.min(width - 38, (bounds.left + bounds.right) / 2));
    const vertical = Math.max(32, Math.min(height - 18, bounds.top - 3));
    catLocator.style.transform = `translate(${horizontal}px, ${vertical}px) translate(-50%, -100%)`;
    catLocator.hidden = false;
    catLocator.dataset.mood = catMood;
  }

  function createCatPencil() {
    const pencil = new THREE.Group();
    pencil.name = 'cat-pencil';
    pencil.visible = false;
    const wood = dynamicMaterial(0xd3a04f);
    const tip = dynamicMaterial(0xe3c79c);
    const eraser = dynamicMaterial(0x9b6b64);
    mesh('cylinder', wood, pencil, [0, 0, 0], [.036, .48, .036], [0, 0, Math.PI / 2]);
    mesh('cone', tip, pencil, [-.29, 0, 0], [.055, .12, .055], [0, 0, Math.PI / 2]);
    mesh('cylinder', eraser, pencil, [.27, 0, 0], [.04, .045, .04], [0, 0, Math.PI / 2]);
    catRig.add(pencil);
    return pencil;
  }

  function installCatTemplate(template) {
    const station = cloneCat(template);
    station.root.position.copy(catRig.position);
    station.root.rotation.copy(catRig.rotation);
    station.root.scale.copy(catRig.scale);
    station.root.visible = catRig.visible;
    station.root.userData.hidden = catRig.userData.hidden;
    effectsGroup.remove(catRig);
    effectsGroup.add(station.root);
    catRig = station.root;
    catActor = station;

    const travel = cloneCat(template);
    travel.root.name = 'cat-travel';
    travel.root.visible = false;
    travel.root.scale.setScalar(CAT_SCALE);
    effectsGroup.add(travel.root);
    travelCat = travel.root;
    travelCatActor = travel;
    catPencil = createCatPencil();
    catTemplate = template;

    catStationKey = '';
    refreshCatTarget(true);
    requestFrame();
  }

  function loadCatModel() {
    const loader = new GLTFLoader();
    const anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    loader.loadAsync(catModelUrl)
      .then(gltf => {
        if (disposed) return;
        const template = createCatTemplate(gltf.scene, { animations: gltf.animations, anisotropy });
        installCatTemplate(template);
      })
      .catch(error => { if (!disposed) console.warn('猫咪模型加载失败', error); });
  }

  function disposeCatResources() {
    if (!catTemplate) return;
    const materials = new Set();
    catTemplate.traverse(node => {
      if (!node.isMesh) return;
      node.geometry?.dispose();
      for (const candidate of Array.isArray(node.material) ? node.material : [node.material]) {
        if (!candidate || materials.has(candidate)) continue;
        materials.add(candidate);
        for (const texture of Object.values(candidate)) if (texture?.isTexture) texture.dispose();
        candidate.dispose();
      }
    });
    catTemplate = undefined;
  }

  function configureTreeMaterials(root, anisotropy) {
    const seen = new Set();
    root.traverse(node => {
      if (!node.isMesh) return;
      const candidates = Array.isArray(node.material) ? node.material : [node.material];
      for (const candidate of candidates) {
        if (!candidate || seen.has(candidate)) continue;
        seen.add(candidate);
        candidate.metalness = 0;
        candidate.roughness = Math.max(candidate.roughness ?? 1, .78);
        if (candidate.map) candidate.map.anisotropy = anisotropy;
        if (candidate.normalMap) candidate.normalMap.anisotropy = anisotropy;
        if (/leaf|leaves|flower/i.test(candidate.name || '')) {
          candidate.transparent = false;
          candidate.depthWrite = true;
          candidate.alphaTest = .32;
          candidate.side = THREE.DoubleSide;
        }
        candidate.needsUpdate = true;
      }
    });
  }

  function prepareTreeTemplate(variant) {
    const node = variant.clone(true);
    node.position.set(0, 0, 0);
    node.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(node);
    if (bounds.isEmpty()) return undefined;
    const size = bounds.getSize(new THREE.Vector3());
    node.scale.multiplyScalar(1 / Math.max(size.y, .000001));
    node.updateMatrixWorld(true);
    bounds.setFromObject(node);
    const center = bounds.getCenter(new THREE.Vector3());
    node.position.x -= center.x;
    node.position.z -= center.z;
    node.position.y -= bounds.min.y;
    node.traverse(child => {
      if (!child.isMesh) return;
      child.castShadow = false;
      child.receiveShadow = false;
    });
    const template = new THREE.Group();
    template.name = `${variant.name}-template`;
    template.add(node);
    return template;
  }

  function installTreeSites() {
    for (const child of [...treeGroup.children]) treeGroup.remove(child);
    for (const site of treeSites) {
      const variants = treeTemplates.get(site.species);
      if (!variants?.length) continue;
      const tree = variants[site.variant % variants.length].clone(true);
      tree.name = `${site.species}-${site.variant}`;
      tree.position.set(site.x, treeGround, site.z);
      tree.rotation.y = site.rotation;
      tree.scale.setScalar(site.height);
      treeGroup.add(tree);
    }
    treeGroup.updateMatrixWorld(true);
    requestFrame();
  }

  function loadTreeModels() {
    if (treeLoadStarted) return;
    treeLoadStarted = true;
    const loader = new GLTFLoader();
    const anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    Promise.all(Object.entries(treeModelUrls).map(async ([species, url]) => {
      try {
        const gltf = await loader.loadAsync(url);
        if (disposed) return;
        configureTreeMaterials(gltf.scene, anisotropy);
        const root = gltf.scene.getObjectByName('RootNode') || gltf.scene;
        const variants = root.children
          .filter(node => /tree/i.test(node.name || ''))
          .map(prepareTreeTemplate)
          .filter(Boolean);
        if (variants.length) treeTemplates.set(species, variants);
      } catch (error) {
        if (!disposed) console.warn(`树木模型加载失败：${species}`, error);
      }
    })).then(() => {
      if (!disposed) installTreeSites();
    });
  }

  function disposeTreeResources() {
    for (const child of [...treeGroup.children]) treeGroup.remove(child);
    const geometries = new Set();
    const materials = new Set();
    for (const variants of treeTemplates.values()) {
      for (const variant of variants) {
        variant.traverse(node => {
          if (!node.isMesh) return;
          if (node.geometry && !geometries.has(node.geometry)) {
            geometries.add(node.geometry);
            node.geometry.dispose();
          }
          for (const candidate of Array.isArray(node.material) ? node.material : [node.material]) {
            if (!candidate || materials.has(candidate)) continue;
            materials.add(candidate);
            for (const texture of Object.values(candidate)) if (texture?.isTexture) texture.dispose();
            candidate.dispose();
          }
        });
      }
    }
    treeTemplates.clear();
  }

  function createMobile() {
    mobile = new THREE.Group();
    mobile.name = 'paper-mobile';
    mobile.position.copy(mobileBase);
    mobile.rotation.order = 'YXZ';
    effectsGroup.add(mobile);
    mobileArms = [];
    const paperMaterial = unlitMaterial(0xf1e6d2, { side: THREE.DoubleSide });
    const threadMaterial = dynamicMaterial(0x8a8173);
    const initialPose = mobileMotion(0, 3);
    for (let index = 0; index < 3; index += 1) {
      const angle = index * Math.PI * 2 / 3;
      const radius = .8 + index * .035;
      const anchor = new THREE.Vector3(Math.cos(angle) * .075, .62, Math.sin(angle) * .075);
      const basePosition = new THREE.Vector3(Math.cos(angle) * radius, -.02 - index * .025, Math.sin(angle) * radius);
      const motion = initialPose.arms[index];
      const endpoint = new THREE.Vector3(
        basePosition.x + motion.driftX,
        basePosition.y + motion.driftY,
        basePosition.z + motion.driftZ,
      );
      const thread = new THREE.Mesh(geometries.cylinder, threadMaterial);
      thread.name = `mobile-tether-${index + 1}`;
      mobile.add(thread);
      const size = 1.15 - index * .12;
      const paper = mesh('paper', paperMaterial, mobile, endpoint.toArray(), [size, size, 1]);
      paper.name = `mobile-plane-${index + 1}`;
      paper.rotation.order = 'YXZ';
      const entry = { thread, paper, anchor, basePosition, direction: new THREE.Vector3() };
      placeMobilePlane(entry, motion);
      mobileArms.push(entry);
    }
  }

  function placeMobilePlane(entry, motion) {
    const { paper, anchor, basePosition, direction } = entry;
    paper.position.set(
      basePosition.x + motion.driftX,
      basePosition.y + motion.driftY,
      basePosition.z + motion.driftZ,
    );
    paper.rotation.set(Math.PI / 2 + .06 + motion.planePitch, motion.planeYaw, .26 + motion.planeRoll, 'YXZ');
    direction.subVectors(paper.position, anchor);
    entry.thread.position.addVectors(anchor, paper.position).multiplyScalar(.5);
    entry.thread.quaternion.setFromUnitVectors(mobileTetherUp, direction.normalize());
    entry.thread.scale.set(.011, anchor.distanceTo(paper.position), .011);
  }

  function createMushrooms() {
    mushrooms = new THREE.Group();
    mushrooms.position.set(-7.9, .04, 5.88);
    mushrooms.visible = false;
    effectsGroup.add(mushrooms);
    const stem = dynamicMaterial(0xe3d8c4);
    const cap = dynamicMaterial(0xb06f59, { specular: 0x6c554d, shininess: 28 });
    const spots = dynamicMaterial(0xe7d7c4);
    const items = [[-.48, .09, .78, .1], [-.74, .16, .48, .14], [-.52, .25, .88, .18], [.62, .1, .72, .1], [.84, .19, .35, .13]];
    items.forEach(([horizontal, vertical, depth, size]) => {
      mesh('cylinder', stem, mushrooms, [horizontal, vertical * .45, depth], [size * .24, vertical, size * .24]);
      mesh('sphere', cap, mushrooms, [horizontal, vertical + size * .09, depth], [size * .86, size * .34, size * .86]);
      mesh('sphere', spots, mushrooms, [horizontal - size * .14, vertical + size * .2, depth + size * .21], [size * .13, size * .035, size * .09]);
    });
  }

  function createStatusLights() {
    positions.forEach(([horizontal, depth]) => {
      const group = new THREE.Group();
      group.position.set(horizontal - .18, 2.62, depth - .25);
      group.visible = false;
      effectsGroup.add(group);
      const coreMaterial = unlitMaterial(colors.muted, { transparent: true, opacity: .78 });
      const ringMaterial = unlitMaterial(colors.muted, { transparent: true, opacity: .34, side: THREE.DoubleSide });
      const core = mesh('sphere', coreMaterial, group, [0, 0, 0], [.12, .12, .12]);
      const ring = mesh('halo', ringMaterial, group, [0, 0, .005], [.54, .54, .54]);
      mesh('cylinder', coreMaterial, group, [0, -.19, 0], [.026, .42, .026]);
      const rippleMaterial = unlitMaterial(colors.muted, { transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
      const ripple = mesh('ring', rippleMaterial, effectsGroup, [horizontal, .115, depth + .5], [2.1, 1.55, 1], [-Math.PI / 2, 0, 0]);
      ripple.visible = false;
      statusBeacons.push({ group, core, ring, coreMaterial, ringMaterial, pulse: undefined });
      statusRipples.push({ mesh: ripple, material: rippleMaterial, until: 0 });
    });
  }

  function createPaperFlight() {
    paperFlight = new THREE.Group();
    paperFlight.visible = false;
    effectsGroup.add(paperFlight);
    const paperMaterial = unlitMaterial(0xd7a15e, { side: THREE.DoubleSide });
    for (let index = 0; index < 4; index += 1) {
      const plane = mesh('paper', paperMaterial, paperFlight, [0, 0, 0], [1.35 - index * .13, 1.35 - index * .13, 1], [Math.PI / 2, index * .7, 0]);
      plane.userData.phase = index * 1.4;
    }
  }

  function createHoverGuide() {
    const ringMaterial = unlitMaterial(0xd6b97e, { transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    const beamMaterial = unlitMaterial(0xf0d8a3, { transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    hoverRing = mesh('ring', ringMaterial, effectsGroup, [0, .118, 0], [2.22, 1.74, 1], [-Math.PI / 2, 0, 0]);
    hoverBeam = mesh('cylinder', beamMaterial, effectsGroup, [0, 1.36, 0], [.018, 2.48, .018]);
    hoverRing.visible = false;
    hoverBeam.visible = false;
  }

  function createMoodBars() {
    moodBars = new THREE.Group();
    const accent = unlitMaterial(workshopMoodAccent(catMood), { transparent: true, opacity: .1, depthWrite: false, blending: THREE.AdditiveBlending });
    moodBars.userData.material = accent;
    effectsGroup.add(moodBars);
    for (const horizontal of [-6.2, 0, 6.2]) mesh('box', accent, moodBars, [horizontal, 5.33, -.75], [.035, .022, 10.4]);
    mesh('box', accent, moodBars, [0, 5.32, 4.56], [16.8, .018, .028]);
  }

  function mergedGeometry(base, parts) {
    const pieces = parts.map(({ position, scale, rotation = [0, 0, 0] }) => {
      const geometry = base.clone();
      const matrix = new THREE.Matrix4().compose(
        new THREE.Vector3(...position),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation)),
        new THREE.Vector3(...scale),
      );
      geometry.applyMatrix4(matrix);
      return geometry;
    });
    const merged = mergeGeometries(pieces, false);
    pieces.forEach(geometry => geometry.dispose());
    if (!merged) throw new Error('3D 家具几何体无法合并。');
    merged.computeBoundingSphere();
    dynamicGeometries.push(merged);
    return merged;
  }

  function createDeskLife() {
    const chairAccentGeometry = mergedGeometry(geometries.rounded, [
      { position: [0, .6, 0], scale: [.84, .14, .8] },
      { position: [0, 1.06, .37], scale: [.86, .86, .11], rotation: [-.12, 0, 0] },
      { position: [0, 1.08, .45], scale: [.7, .64, .035], rotation: [-.12, 0, 0] },
      { position: [-.44, .93, 0], scale: [.11, .065, .44] },
      { position: [.44, .93, 0], scale: [.11, .065, .44] },
    ]);
    const chairMetalParts = [
      { position: [0, .3, 0], scale: [.08, .5, .08] },
    ];
    for (let spoke = 0; spoke < 5; spoke += 1) {
      const angle = spoke * Math.PI * 2 / 5;
      chairMetalParts.push({ position: [Math.sin(angle) * .19, .12, Math.cos(angle) * .19], scale: [.045, .05, .5], rotation: [0, angle, 0] });
      chairMetalParts.push({ position: [Math.sin(angle) * .43, .09, Math.cos(angle) * .43], scale: [.13, .12, .13] });
    }
    const chairMetalGeometry = mergedGeometry(geometries.box, chairMetalParts.filter(part => part.scale[0] !== .13));
    const wheelGeometry = mergedGeometry(geometries.sphere, chairMetalParts.filter(part => part.scale[0] === .13));
    const frameMaterial = material(0xaeb9d1, 'metal');
    const scaffoldGeometry = mergedGeometry(geometries.box, [
      { position: [-1.42, 1.02, -.82], scale: [.045, 2.04, .045] },
      { position: [1.42, 1.02, -.82], scale: [.045, 2.04, .045] },
      { position: [-1.42, 1.02, .82], scale: [.045, 2.04, .045] },
      { position: [1.42, 1.02, .82], scale: [.045, 2.04, .045] },
      { position: [0, .78, -.82], scale: [2.88, .045, .045] },
      { position: [0, 1.62, -.82], scale: [2.88, .045, .045] },
      { position: [0, .78, .82], scale: [2.88, .045, .045] },
      { position: [0, 1.62, .82], scale: [2.88, .045, .045] },
      { position: [-1.42, 1.22, 0], scale: [.045, .045, 1.68] },
      { position: [1.42, 1.22, 0], scale: [.045, .045, 1.68] },
      { position: [0, 2.06, 0], scale: [2.94, .055, .9] },
    ]);
    const blindGeometry = mergedGeometry(geometries.box, Array.from({ length: 7 }, (_, index) => ({
      position: [0, index * .18, 0], scale: [2.7, .035, .07], rotation: [-.16, 0, 0],
    })));
    deskFocusLight = new THREE.PointLight(0xffd6a0, 0, 4.6, 2);
    scene.add(deskFocusLight);
    errorBlind = new THREE.Mesh(blindGeometry, material(0x4f5550, 'metal'));
    errorBlind.visible = false;
    effectsGroup.add(errorBlind);

    const accents = [0x758e8b, 0xb67b61, 0xbe9661, 0x7183a4, 0x7f9892, 0x987b91];
    const screenColors = { running: 0x79aebf, attention: 0xdab071, error: 0xc47d77, ready: 0xa8beb7, idle: 0xa99e8c };
    const lampColors = { running: 0xa9d2dc, attention: 0xf0bc70, error: 0xd99289, ready: 0xd8c39b, idle: 0xcdbb9e };
    positions.forEach(([horizontal, depth], index) => {
      const group = new THREE.Group();
      group.position.set(horizontal, 0, depth);
      projectGroup.add(group);
      const screenMaterial = unlitMaterial(screenColors.idle, { transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const screen = mesh('plane', screenMaterial, group, [-.18, 1.87, -.247], [1.76, 1.08, 1]);
      screen.renderOrder = 1;
      const lampMaterial = unlitMaterial(lampColors.idle, { transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const lamp = mesh('sphere', lampMaterial, group, [-1.05, 1.7, -.27], [.42, .25, .42]);
      lamp.renderOrder = 1;
      const construction = new THREE.Group();
      group.add(construction);
      const scaffold = new THREE.Mesh(scaffoldGeometry, frameMaterial);
      construction.add(scaffold);
      const carton = mesh('rounded', dynamicMaterial(0xaa8a67), construction, [1.08, .34, .82], [.54, .46, .5], [0, -.18, 0]);
      carton.castShadow = true;
      construction.visible = false;
      const chair = new THREE.Group();
      chair.position.set(horizontal - .16, 0, depth + 1.35);
      projectGroup.add(chair);
      const accentMaterial = dynamicMaterial(accents[index]);
      const seat = new THREE.Mesh(chairAccentGeometry, accentMaterial);
      seat.castShadow = true;
      chair.add(seat);
      chair.add(new THREE.Mesh(chairMetalGeometry, frameMaterial));
      chair.add(new THREE.Mesh(wheelGeometry, frameMaterial));
      chair.visible = false;
      chair.scale.setScalar(.001);
      const chairPick = pickTarget([horizontal - .16, .72, depth + 1.35], [.92, 1.35, .96], { id: '', area: 'office', index, type: 'chair', floorBound: true });
      const rig = { index, group, screen, screenMaterial, lamp, lampMaterial, construction, chair, chairPick, horizontal, depth, velocity: new THREE.Vector2(), state: 'empty', hovered: false, ready: undefined, revealUntil: 0, revealToReady: false };
      deskRigs.push(rig);
      chairRigs.push(rig);
    });
    deskPlaques = new THREE.InstancedMesh(geometries.box, dynamicMaterial(0xb18b4f, { specular: 0xffe1a4, shininess: 92 }), 6);
    deskPlaques.castShadow = false;
    deskPlaques.receiveShadow = false;
    deskPlaques.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    projectGroup.add(deskPlaques);
    archiveCovers = new THREE.InstancedMesh(geometries.rounded, dynamicMaterial(0xbcb29e, { transparent: true, opacity: .94 }), 6);
    archiveCovers.castShadow = false;
    archiveCovers.receiveShadow = false;
    archiveCovers.frustumCulled = false;
    archiveCovers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    projectGroup.add(archiveCovers);
    updateCompletionLife();
  }

  function updateCompletionLife() {
    if (!growthLeaves || !growthBlooms || !milestoneModels || !deskPlaques) return;
    const growth = workshopGrowth(completionTotal);
    const object = new THREE.Object3D();
    for (let index = 0; index < 12; index += 1) {
      const visible = index < growth.leaves;
      const angle = index * 2.19 + .4;
      const height = .87 + index * .105;
      object.position.set(Math.cos(angle) * (.18 + index * .014), height, Math.sin(angle) * (.18 + index * .014));
      object.rotation.set(-.5, angle, -.58);
      object.scale.setScalar(visible ? .66 + (index % 3) * .06 : 0);
      object.updateMatrix();
      growthLeaves.setMatrixAt(index, object.matrix);
      const bloomVisible = index < growth.blooms;
      object.position.set(Math.cos(angle + .8) * .36, 1.85 + (index % 2) * .22, Math.sin(angle + .8) * .36);
      object.rotation.set(0, angle, 0);
      object.scale.setScalar(bloomVisible ? .17 : 0);
      object.updateMatrix();
      growthBlooms.setMatrixAt(index, object.matrix);

      const modelVisible = index < growth.milestones;
      const shelf = Math.floor(index / 6);
      object.position.set(4.22 + (index % 6) * .7, 3.48 + shelf * .64, -6.02);
      object.rotation.set(0, (index % 4) * .28, 0);
      object.scale.set(modelVisible ? .36 : 0, modelVisible ? .24 + (index % 3) * .045 : 0, modelVisible ? .26 : 0);
      object.updateMatrix();
      milestoneModels.setMatrixAt(index, object.matrix);
    }
    growthLeaves.instanceMatrix.needsUpdate = true;
    growthBlooms.instanceMatrix.needsUpdate = true;
    milestoneModels.instanceMatrix.needsUpdate = true;
    if (milestoneModels.instanceColor) milestoneModels.instanceColor.needsUpdate = true;
    for (let index = 0; index < 6; index += 1) {
      const item = projects[index];
      const earned = Boolean(item?.project?.id && completionLedger[item.project.id]?.length);
      const [horizontal, depth] = positions[index];
      object.position.set(horizontal - .72, 1.03, depth + .73);
      object.rotation.set(0, 0, 0);
      object.scale.set(earned ? .38 : 0, earned ? .065 : 0, earned ? .022 : 0);
      object.updateMatrix();
      deskPlaques.setMatrixAt(index, object.matrix);
    }
    deskPlaques.instanceMatrix.needsUpdate = true;
  }

  function createCompletionLife() {
    const leafMaterial = dynamicMaterial(0x718a76, { side: THREE.DoubleSide, specular: 0x52645b, shininess: 12 });
    growthLeaves = new THREE.InstancedMesh(geometries.leaf, leafMaterial, 12);
    growthLeaves.position.set(-7.9, 0, 5.85);
    growthLeaves.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    effectsGroup.add(growthLeaves);
    growthBlooms = new THREE.InstancedMesh(geometries.sphere, unlitMaterial(0xd7b784), 4);
    growthBlooms.position.set(-7.9, 0, 5.85);
    growthBlooms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    effectsGroup.add(growthBlooms);
    milestoneModels = new THREE.InstancedMesh(geometries.rounded, dynamicMaterial(0xffffff), 12);
    milestoneModels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const modelColors = [0x93a6a0, 0xb49772, 0xa4a7b0, 0x8b9b89];
    const color = new THREE.Color();
    for (let index = 0; index < 12; index += 1) milestoneModels.setColorAt(index, color.setHex(modelColors[index % modelColors.length]));
    effectsGroup.add(milestoneModels);
  }

  function loadCompletionLedger() {
    try {
      const value = JSON.parse(localStorage.getItem('devport.workshop.deliveries.v1') || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) completionLedger = value;
    } catch { completionLedger = {}; }
    completionTotal = Object.values(completionLedger).reduce((sum, taskIds) => sum + (Array.isArray(taskIds) ? taskIds.length : 0), 0);
  }

  function recordDeliveries(items) {
    const result = recordCompletedTasks(completionLedger, items);
    if (!result.added.length) return false;
    completionLedger = result.ledger;
    completionTotal = result.total;
    try { localStorage.setItem('devport.workshop.deliveries.v1', JSON.stringify(completionLedger)); } catch {}
    updateCompletionLife();
    activateEffects(1600);
    return true;
  }

  function updateDeskPresence(items) {
    const now = performance.now();
    const errorIndex = items.findIndex(item => item?.tone === 'error');
    deskRigs.forEach((rig, index) => {
      const item = items[index];
      const presence = deskPresence(item);
      const hovered = hoverIndex === index;
      rig.state = presence.state;
      rig.hovered = hovered;
      const screenColor = { running: 0x79aebf, attention: 0xdab071, error: 0xc47d77, ready: 0xa8beb7, idle: 0xa99e8c, archived: 0x9a978c }[presence.state] || 0xa99e8c;
      const lampColor = { running: 0xa9d2dc, attention: 0xf0bc70, error: 0xd99289, ready: 0xd8c39b, idle: 0xcdbb9e, archived: 0xa39a86 }[presence.state] || 0xcdbb9e;
      const screenOpacity = { running: .2, attention: .18, error: .13, ready: .1, idle: .055, archived: 0 }[presence.state] ?? .055;
      const lampOpacity = { running: .28, attention: .52, error: .34, ready: .16, idle: .11, archived: .035 }[presence.state] ?? .11;
      rig.screen.visible = presence.ready && presence.state !== 'archived';
      rig.lamp.visible = presence.ready && presence.state !== 'archived';
      rig.screenMaterial.color.setHex(screenColor);
      rig.lampMaterial.color.setHex(lampColor);
      rig.screenBase = screenOpacity;
      rig.lampBase = lampOpacity;
      rig.screenMaterial.opacity = screenOpacity + (hovered ? .11 : 0);
      rig.lampMaterial.opacity = lampOpacity + (hovered ? .13 : 0);
      const awaken = hovered && presence.ready ? 1.045 : 1.01;
      rig.screen.scale.set(awaken * 1.74, awaken * 1.06, 1);
      if (rig.ready === undefined) rig.ready = presence.ready;
      else if (rig.ready !== presence.ready) {
        rig.ready = presence.ready;
        rig.revealToReady = presence.ready;
        rig.revealUntil = now + 920;
      }
      if (now < rig.revealUntil) {
        rig.construction.visible = true;
        rig.chair.visible = true;
        activateEffects(rig.revealUntil - now);
      } else {
        rig.construction.visible = !presence.ready;
        rig.construction.scale.setScalar(presence.ready ? .001 : 1);
        rig.chair.visible = presence.ready;
        rig.chair.scale.setScalar(presence.ready ? 1 : .001);
      }
      rig.chairPick.visible = presence.ready;
      if (hovered && presence.ready) {
        deskFocusLight.position.set(rig.horizontal - .35, floor.y + 1.55, rig.depth + .2);
        deskFocusLight.intensity = .42;
      }
    });
    if (!deskRigs.some(rig => rig.hovered)) {
      const focus = activeProjectIndex(items, selectedId);
      const rig = deskRigs[focus];
      if (rig) {
        deskFocusLight.position.set(rig.horizontal - .3, floor.y + 1.6, rig.depth + .18);
        deskFocusLight.intensity = .17;
      } else deskFocusLight.intensity = 0;
    }
    if (errorIndex >= 0) {
      const wasVisible = errorBlind.visible;
      errorBlind.position.set(positions[errorIndex][0], floor.y + 2.88, -6.36);
      errorBlind.visible = true;
      if (!wasVisible) errorBlind.scale.y = .34;
      errorBlind.rotation.z = .018;
    } else {
      errorBlind.visible = false;
    }
    updateArchiveCovers(items);
    catTargetIndex = activeProjectIndex(items, selectedId);
    refreshCatTarget();
    if (items.length) activateEffects(now < hoverStarted + 800 ? 1000 : 320);
  }

  function updateArchiveCovers(items) {
    if (!archiveCovers) return;
    const object = new THREE.Object3D();
    for (let index = 0; index < 6; index += 1) {
      const [horizontal, depth] = positions[index];
      const archived = deskPresence(items[index]).state === 'archived';
      object.position.set(horizontal - .18, 1.84, depth - .2);
      object.rotation.set(.035, 0, 0);
      object.scale.set(archived ? 1.96 : .001, archived ? 1.27 : .001, archived ? .16 : .001);
      object.updateMatrix();
      archiveCovers.setMatrixAt(index, object.matrix);
    }
    archiveCovers.instanceMatrix.needsUpdate = true;
  }

  function catModeAt(now) {
    if (catCelebrateUntil > now) return 'celebrate';
    if (catHideUntil > now) return 'careful';
    if (catSleeping || idleSleepShown) return 'sleep';
    if (catMood === 'alert') return 'alert';
    if (catMood === 'watching') return 'watching';
    return 'idle';
  }

  function catRoamAllowed(mode) {
    return mode === 'idle' || mode === 'watching' || mode === 'content';
  }

  function startCatRoamStep(waypoint) {
    if (!waypoint) return false;
    catRoamDestination = waypoint.index;
    catRoamWalking = true;
    catTarget.fromArray(waypoint.position);
    const horizontal = catTarget.x - catRig.position.x;
    const depth = catTarget.z - catRig.position.z;
    if (Math.hypot(horizontal, depth) > .04) catTargetRotation = Math.atan2(horizontal, depth);
    activateEffects(1300);
    return true;
  }

  function beginCatRoam(now = performance.now()) {
    const nearest = nearestCatRoamWaypoint({ level: floor.level, position: catRig.position.toArray() });
    catStationKey = '';
    catRoaming = true;
    catRoamNode = -1;
    catRoamDestination = nearest.index;
    catRoamPreviousNode = -1;
    catRoamHoldUntil = 0;
    catRig.userData.hidden = false;
    catTarget.fromArray(nearest.position);
    const horizontal = nearest.position[0] - catRig.position.x;
    const depth = nearest.position[2] - catRig.position.z;
    const distance = Math.hypot(horizontal, depth);
    if (distance <= .08) {
      catRoamNode = nearest.index;
      catRoamDestination = -1;
      catRoamWalking = false;
      catRoamPauseUntil = now + 650 + Math.random() * 1800;
    } else {
      catRoamWalking = true;
      catRoamPauseUntil = 0;
      catTargetRotation = Math.atan2(horizontal, depth);
    }
    activateEffects(1500);
  }

  function arriveAtCatRoamWaypoint(now) {
    catRoamPreviousNode = catRoamNode;
    catRoamNode = catRoamDestination;
    catRoamDestination = -1;
    catRoamWalking = false;
    catRoamPauseUntil = now + 700 + Math.random() * 2100;
  }

  function refreshCatTarget(force = false) {
    if (!catRig) return;
    const now = performance.now();
    const mode = catModeAt(now);
    catMode = mode;
    if (catRoamAllowed(mode)) {
      if (!catRoaming || force) beginCatRoam(now);
      return;
    }
    catRoaming = false;
    catRoamWalking = false;
    catRoamNode = -1;
    catRoamDestination = -1;
    catRoamPreviousNode = -1;
    catRoamPauseUntil = 0;
    catRoamHoldUntil = 0;
    const index = mode === 'alert' || mode === 'watching' ? catTargetIndex : -1;
    const station = catStation({ mode, index, level: floor.level });
    const key = `${mode}:${index}:${floor.level}:${station.position.join(',')}`;
    if (!force && key === catStationKey) return;
    catStationKey = key;
    catTarget.fromArray(station.position);
    catTargetRotation = station.rotation;
    catRig.userData.hidden = station.hidden;
    activateEffects(mode === 'careful' ? 900 : 1500);
  }

  function createSpotlight() {
    spotlight = document.createElement('div');
    spotlight.className = 'scene-spotlight';
    spotlight.setAttribute('aria-hidden', 'true');
    container.append(spotlight);
  }

  function showSpotlight(index) {
    if (!spotlight || index < 0) return;
    spotlightIndex = index;
    spotlight.classList.remove('active');
    void spotlight.offsetWidth;
    spotlight.classList.add('active');
    clearTimeout(sceneCutTimer);
    sceneCutTimer = setTimeout(() => spotlight?.classList.remove('active'), 1250);
    requestFrame();
  }

  function createAtmosphere() {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 512;
    const context = canvas.getContext('2d');
    const vertical = context.createLinearGradient(0, 0, 0, 512);
    vertical.addColorStop(0, 'rgba(255,245,218,0)');
    vertical.addColorStop(.18, 'rgba(255,242,209,.72)');
    vertical.addColorStop(.7, 'rgba(255,238,202,.5)');
    vertical.addColorStop(1, 'rgba(255,242,214,0)');
    context.fillStyle = vertical; context.fillRect(0, 0, 128, 512);
    const horizontal = context.createLinearGradient(0, 0, 128, 0);
    horizontal.addColorStop(0, 'rgba(0,0,0,0)');
    horizontal.addColorStop(.24, 'rgba(0,0,0,1)');
    horizontal.addColorStop(.76, 'rgba(0,0,0,1)');
    horizontal.addColorStop(1, 'rgba(0,0,0,0)');
    context.globalCompositeOperation = 'destination-in';
    context.fillStyle = horizontal; context.fillRect(0, 0, 128, 512);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    dynamicTextures.push(texture);
    const vertices = [];
    const uvs = [];
    const indices = [];
    const ribbons = [
      [[-8.9, 4.72, -5.1], [-8.9, 4.72, -3.55], [-3.3, .14, -4.4], [-4.8, .14, -2.75]],
      [[-8.88, 4.7, -1.5], [-8.88, 4.7, .05], [-2.1, .14, -.9], [-3.6, .14, .75]],
      [[-8.86, 4.7, 2.2], [-8.86, 4.7, 3.72], [-1.6, .14, 2.75], [-3.2, .14, 4.42]],
    ];
    ribbons.forEach((ribbon, ribbonIndex) => {
      const offset = ribbonIndex * 4;
      for (const point of ribbon) vertices.push(...point);
      uvs.push(0, 1, 1, 1, 0, 0, 1, 0);
      indices.push(offset, offset + 1, offset + 3, offset, offset + 3, offset + 2);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    dynamicGeometries.push(geometry);
    const material = unlitMaterial(0xfff2d7, { map: texture, transparent: true, opacity: .34, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    const shafts = new THREE.Mesh(geometry, material);
    shafts.renderOrder = 2;
    effectsGroup.add(shafts);
    sunShafts = shafts;
    const particleGeometry = new THREE.BufferGeometry();
    const particlePositions = new Float32Array(54 * 3);
    for (let index = 0; index < 54; index += 1) {
      particlePositions[index * 3] = -8 + (index * 2.41) % 7.6;
      particlePositions[index * 3 + 1] = .35 + (index * 1.37) % 3.8;
      particlePositions[index * 3 + 2] = -4.4 + (index * 1.91) % 8.2;
    }
    particleGeometry.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
    dynamicGeometries.push(particleGeometry);
    const particleMaterial = new THREE.PointsMaterial({ color: 0xffe8c3, size: .045, transparent: true, opacity: .42, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    dynamicMaterials.push(particleMaterial);
    dust = new THREE.Points(particleGeometry, particleMaterial);
    effectsGroup.add(dust);
  }

  function setHover(index) {
    if (!hoverRing || effectsPaused) return;
    const next = !focusTarget && !transition && index >= 0 && index < projects.length ? index : -1;
    if (next === hoverIndex) return;
    hoverIndex = next;
    hoverStarted = performance.now();
    updateDeskPresence(projects);
    if (next < 0) {
      hoverRing.visible = false;
      hoverBeam.visible = false;
      requestFrame();
      return;
    }
    const [horizontal, depth] = positions[next];
    hoverRing.position.set(horizontal, .118 + floor.y, depth + .55);
    hoverBeam.position.set(horizontal - .18, 1.36 + floor.y, depth - .24);
    hoverRing.visible = true;
    hoverBeam.visible = true;
    activateEffects(760);
  }

  function effectsReady() {
    return effectsAllowed({ visible, hidden: document.hidden, reducedMotion: reducedMotion.matches, paused: effectsPaused });
  }

  function ambientMotionAllowed() {
    return Boolean(mobile?.visible && !focusTarget && effectsReady());
  }

  function catAnimationAllowed() {
    return Boolean(catActor && catRig?.visible && !roomGuide && !focusTarget && effectsReady());
  }

  function animateMobile(now) {
    if (!mobile || !mobileArms.length) return;
    const elapsed = lastMobileAt ? Math.min(64, Math.max(1, now - lastMobileAt)) : 16.7;
    lastMobileAt = now;
    mobilePhaseMs += elapsed;
    const pose = mobileMotion(mobilePhaseMs, mobileArms.length);
    mobile.position.set(
      mobileBase.x + pose.swayX,
      mobileBase.y + pose.swayY,
      mobileBase.z + pose.swayZ,
    );
    mobile.rotation.set(pose.tiltX, pose.yaw, pose.tiltZ, 'YXZ');
    mobileArms.forEach((entry, index) => placeMobilePlane(entry, pose.arms[index]));
  }

  function activateEffects(duration = 900) {
    if (!effectsReady()) return;
    ambientUntil = Math.max(ambientUntil, performance.now() + duration);
    requestFrame();
  }

  function startAmbient(kind, duration = 1200) {
    if (!effectsReady()) return false;
    const now = performance.now();
    if (activeMoment && now < activeMoment.until) return false;
    activeMoment = { kind, started: now, until: now + duration };
    ambientUntil = Math.max(ambientUntil, activeMoment.until);
    requestFrame();
    return true;
  }

  function scheduleAmbient(delay = 18000 + Math.random() * 12000) {
    clearTimeout(ambientTimer);
    ambientTimer = undefined;
    if (!effectsReady()) return;
    ambientTimer = setTimeout(() => {
      ambientTimer = undefined;
      if (!effectsReady()) return;
      const now = performance.now();
      const cue = ambientCue({ now, lastInteraction, active: activeMoment, pencilShown: idlePencilShown, sleeping: idleSleepShown, busy: projects.some(item => item.tone === 'busy') });
      if (!cue) { scheduleAmbient(1000); return; }
      if (cue === 'sleep') {
        catSleeping = true;
        idleSleepShown = true;
        refreshCatTarget(true);
        ambientUntil = now + 900;
      } else if (cue === 'pencil') {
        idlePencilShown = true;
        catSleeping = false;
        catPencilUntil = now + 1450;
        startAmbient('pencil', 1700);
        refreshCatTarget(true);
      } else {
        if (Math.random() > .38) catBlinkUntil = now + 280;
        ambientUntil = now + 820;
      }
      requestFrame();
    }, delay);
  }

  function scheduleAmbientFrame() {
    clearTimeout(ambientTimer);
    ambientTimer = undefined;
    if (!effectsReady()) return;
    ambientTimer = setTimeout(() => { ambientTimer = undefined; requestFrame(); }, 118);
  }

  function markInteraction() {
    const now = performance.now();
    lastInteraction = now;
    idlePencilShown = false;
    let changed = false;
    if (idleSleepShown || catSleeping) {
      idleSleepShown = false;
      catSleeping = false;
      changed = true;
    }
    if (activeMoment?.kind === 'pencil') {
      catPencilUntil = 0;
      catBlinkUntil = now + 220;
      activeMoment.until = Math.min(activeMoment.until, now);
      changed = true;
    }
    if (changed) { refreshCatTarget(true); activateEffects(620); }
  }

  function setCatMood(mood) {
    const changed = catMood !== mood;
    catMood = mood;
    if (changed && mood === 'careful') catHideUntil = performance.now() + 4200;
    if (changed && mood === 'alert') catHideUntil = 0;
    if (moodBars) {
      moodBars.userData.material.color.setHex(workshopMoodAccent(mood));
      if (changed) {
        moodPulseUntil = performance.now() + 1050;
        activateEffects(1120);
      }
    }
    if (mood !== 'idle') catSleeping = false;
    refreshCatTarget();
  }

  function showBootMessage() {
    clearTimeout(bootTimer);
    labelsLayer.querySelector('.scene-boot')?.remove();
    const node = document.createElement('div');
    node.className = 'scene-boot';
    node.setAttribute('aria-hidden', 'true');
    node.textContent = 'DEVPORT SYSTEM 1989\nMEMORY ...... 640K OK\nWORKSHOP READY_';
    labelsLayer.append(node);
    bootTimer = setTimeout(() => node.remove(), 3600);
  }

  function triggerSurprise(kind = 'konami') {
    if (!effectsReady()) return false;
    if (kind === 'konami') {
      if (!startAmbient('konami', 1800)) return false;
      catBlinkUntil = performance.now() + 300;
      return true;
    }
    if (kind === 'friday') {
      if (!paperFlight || !startAmbient('friday', 5200)) return false;
      surprise = { kind, started: performance.now(), duration: 5200 };
      paperFlight.visible = true;
      catHopUntil = surprise.started + 940;
      catMeowUntil = surprise.started + 1450;
      return true;
    }
    if (kind === 'boot') {
      return startAmbient('boot', 1800);
    }
    return false;
  }

  function petCat() {
    if (!catActor) return;
    markInteraction();
    const now = performance.now();
    catHopUntil = now + 520;
    catMeowUntil = now + 1500;
    catMeowRestart = true;
    catBlinkUntil = 0;
    idleSleepShown = false;
    if (catSleeping) catSleeping = false;
    if (catRoaming) catRoamHoldUntil = now + 1550;
    activateEffects(1750);
  }

  function toggleMushrooms() {
    markInteraction();
    const now = performance.now();
    mushroomTaps = mushroomTaps.filter(timestamp => now - timestamp < 2600);
    mushroomTaps.push(now);
    catBlinkUntil = now + 180;
    activateEffects(260);
    if (mushroomTaps.length < 5 || !mushrooms) return;
    mushroomTaps = [];
    if (!startAmbient('mushrooms', 5600)) return;
    mushrooms.visible = true;
    mushroomScale = 0;
    mushroomHideAt = now + 4800;
  }

  function tapLogo() {
    const now = performance.now();
    logoTaps = logoTaps.filter(timestamp => now - timestamp < 4200);
    logoTaps.push(now);
    activateEffects(380);
    if (logoTaps.length >= 7) {
      logoTaps = [];
      if (triggerSurprise('boot')) showBootMessage();
    }
  }

  function updateStatusEffects(items, transitions) {
    const now = performance.now();
    statusBeacons.forEach((beacon, index) => {
      const item = items[index];
      if (!item || focusTarget) { beacon.group.visible = false; return; }
      const tone = item.tone || 'muted';
      const color = colors[tone] || colors.muted;
      beacon.group.visible = true;
      beacon.group.position.y = 2.62 + floor.y;
      beacon.coreMaterial.color.setHex(color);
      beacon.ringMaterial.color.setHex(color);
      beacon.coreMaterial.opacity = tone === 'muted' ? .28 : .82;
      beacon.ringMaterial.opacity = tone === 'attention' ? .66 : .26;
      const transition = transitions.find(change => change.index === index);
      if (transition && !effectsPaused) {
        beacon.pulse = { started: now, until: now + 920 };
        const ripple = statusRipples[index];
        ripple.until = now + 820;
        ripple.material.color.setHex(color);
        ripple.material.opacity = .62;
        ripple.mesh.visible = true;
        ripple.mesh.position.y = .115 + floor.y;
      }
    });
    for (const transition of transitions) {
      if (transition.after === 'ready' && ['busy', 'attention', 'error'].includes(transition.before)) {
        catCelebrateUntil = now + 1350;
        catMeowUntil = now + 2850;
        catHideUntil = 0;
        refreshCatTarget(true);
      } else if (transition.after === 'error') {
        catHideUntil = now + 4200;
        catCelebrateUntil = 0;
        catMeowUntil = 0;
        refreshCatTarget(true);
      }
    }
    if (transitions.length) activateEffects(1050);
  }

  function syncChairPick(rig) {
    if (!rig.chairPick) return;
    const horizontal = rig.group.position.x;
    const depth = rig.group.position.z;
    rig.chairPick.userData.basePosition = [horizontal, .72, depth];
    rig.chairPick.position.set(horizontal, .72 + floor.y, depth);
    rig.chairPick.updateMatrix();
    rig.chairPick.updateMatrixWorld(true);
  }

  function animateCat(now) {
    if (!catRig) return;
    if (catMode === 'celebrate' && now >= catCelebrateUntil) refreshCatTarget(true);
    else if (catMode === 'careful' && now >= catHideUntil) refreshCatTarget(true);
    const delta = lastCatAt ? Math.min(64, Math.max(1, now - lastCatAt)) : 16.7;
    lastCatAt = now;
    const follow = 1 - Math.exp(-delta / 145);
    const hop = now < catHopUntil ? Math.sin((catHopUntil - now) / 520 * Math.PI) * .075 : 0;
    const moodLift = catMood === 'alert' ? .045 : catMood === 'careful' ? -.035 : 0;
    if (catRoaming && now >= catRoamHoldUntil && !catRoamWalking && catRoamDestination < 0 && now >= catRoamPauseUntil) {
      startCatRoamStep(nextCatRoamWaypoint({ level: floor.level, index: catRoamNode, previous: catRoamPreviousNode }));
    }
    const holdRoam = catRoaming && now < catRoamHoldUntil;
    let walking = false;
    if (catRoaming) {
      catRig.position.y += (catTarget.y + hop + moodLift - catRig.position.y) * follow;
      if (!holdRoam && catRoamWalking) {
        const horizontal = catTarget.x - catRig.position.x;
        const depth = catTarget.z - catRig.position.z;
        const distance = Math.hypot(horizontal, depth);
        if (distance > .001) {
          const travel = Math.min(distance, .78 * delta / 1000);
          catRig.position.x += horizontal / distance * travel;
          catRig.position.z += depth / distance * travel;
          catTargetRotation = Math.atan2(horizontal, depth);
          walking = true;
          if (distance - travel <= .012) {
            catRig.position.x = catTarget.x;
            catRig.position.z = catTarget.z;
            arriveAtCatRoamWaypoint(now);
            walking = false;
          }
        } else {
          catRig.position.x = catTarget.x;
          catRig.position.z = catTarget.z;
          arriveAtCatRoamWaypoint(now);
        }
      } else if (!holdRoam) {
        catRig.position.x += (catTarget.x - catRig.position.x) * follow;
        catRig.position.z += (catTarget.z - catRig.position.z) * follow;
      }
    } else {
      catRig.position.x += (catTarget.x - catRig.position.x) * follow;
      catRig.position.y += (catTarget.y + hop + moodLift - catRig.position.y) * follow;
      catRig.position.z += (catTarget.z - catRig.position.z) * follow;
    }
    const rotationDelta = ((catTargetRotation - catRig.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    catRig.rotation.y += rotationDelta * (catRoaming ? 1 - Math.exp(-delta / 95) : follow * .8);
    const hidden = catRig.userData.hidden;
    const wantedScale = CAT_SCALE * (hidden ? .68 : catSleeping ? .94 : 1);
    const stretch = now < catCelebrateUntil ? Math.max(0, Math.sin((catCelebrateUntil - now) / 2600 * Math.PI)) : 0;
    const scale = catRig.scale.x + (wantedScale - catRig.scale.x) * follow;
    catRig.scale.set(scale * (1 + stretch * .11), scale * (1 - stretch * .075), scale * (1 - stretch * .045));
    const pushing = now < catPencilUntil ? Math.sin((catPencilUntil - now) / 1450 * Math.PI) : 0;
    if (catPick) {
      catPick.visible = Boolean(catActor) && catRig.visible && !roomGuide;
      if (catPick.visible) {
        catPick.position.set(catRig.position.x, catRig.position.y + .44, catRig.position.z);
        catPick.updateMatrix();
        catPick.updateMatrixWorld(true);
      }
    }
    if (catActor) {
      const pointerTilt = THREE.MathUtils.clamp(lastCursorX / Math.max(1, width) - .5, -.5, .5);
      const pointerPitch = THREE.MathUtils.clamp(.5 - lastCursorY / Math.max(1, height), -.5, .5) * .16;
      const operatorYaw = Math.atan2(camera.position.x - catRig.position.x, camera.position.z - catRig.position.z) - catRig.rotation.y;
      const motion = catMotionFor({ meowing: now < catMeowUntil, sleeping: catSleeping, walking, celebrating: now < catCelebrateUntil, mood: catMood });
      const lookingAtOperator = catMood === 'alert' || now < catMeowUntil;
      const wantedYaw = catSleeping || hidden
        ? 0
        : lookingAtOperator
          ? THREE.MathUtils.clamp(operatorYaw, -1.1, 1.1)
          : walking
            ? 0
            : pointerTilt * .42 + (catMood === 'watching' ? Math.sin(now * .0005) * .14 : 0);
      poseCat(catActor, {
        now,
        motion: motion.name,
        once: motion.once,
        timeScale: motion.timeScale,
        restart: catMeowRestart && motion.name === 'Call',
        sleeping: catSleeping,
        headYaw: wantedYaw,
        headPitch: catSleeping ? .03 : pointerPitch + (now < catBlinkUntil ? .025 : 0),
        headTilt: pointerTilt * .34 + (hidden ? .2 : 0),
      });
      if (catMeowRestart && motion.name === 'Call') catMeowRestart = false;
    }
    if (catPencil) {
      catPencil.visible = pushing > .001 && !hidden;
      catPencil.position.set(.42 + pushing * .14, .018, .18);
      catPencil.rotation.z = pushing * .12;
    }
  }

  function animateEffects(now) {
    const delta = lastEffectsAt ? Math.min(64, Math.max(1, now - lastEffectsAt)) : 16.7;
    lastEffectsAt = now;
    const follow = 1 - Math.exp(-delta / 145);
    if (activeMoment && now >= activeMoment.until) activeMoment = undefined;
    if (towerGrowthRig?.visible) {
      const progress = Math.min(1, (now - towerGrowthStarted) / (towerGrowthUntil - towerGrowthStarted));
      const settle = 1 - Math.pow(1 - progress, 3);
      towerGrowthRig.scale.y = .06 + settle * .94;
      towerGrowthMaterial.opacity = .78 * (progress < .68 ? 1 : Math.max(0, 1 - (progress - .68) / .32));
      if (progress >= 1) towerGrowthRig.visible = false;
    }
    if (mushrooms?.visible) {
      if (now >= mushroomHideAt) {
        mushroomScale = Math.max(0, mushroomScale - delta / 240);
        if (mushroomScale === 0) {
          mushrooms.visible = false;
          if (activeMoment?.kind === 'mushrooms') activeMoment.until = Math.min(activeMoment.until, now);
        }
      } else {
        mushroomScale += (1 - mushroomScale) * (1 - Math.exp(-delta / 190));
      }
      mushrooms.scale.setScalar(Math.max(.001, mushroomScale));
    }
    const floating = activeMoment?.kind === 'konami';
    if (floating) {
      const progress = THREE.MathUtils.clamp((now - activeMoment.started) / 1800, 0, 1);
      const lift = Math.sin(Math.min(1, progress * 1.08) * Math.PI) * .34;
      const tilt = Math.sin(progress * Math.PI * 2) * .004;
      staticGroup.position.y = lift * .48;
      if (staticGhostGroup) staticGhostGroup.position.y = lift * .48;
      floorShowcase.position.y = lift;
      projectGroup.position.y = floor.y + lift;
      effectsGroup.position.y = lift * 1.3;
      towerGroup.position.y = lift * .7;
      staticGroup.rotation.z = tilt;
      projectGroup.rotation.z = -tilt * 1.5;
      effectsGroup.rotation.z = tilt * 1.2;
      towerGroup.rotation.z = tilt * .7;
    } else {
      staticGroup.position.y = 0;
      if (staticGhostGroup) staticGhostGroup.position.y = 0;
      floorShowcase.position.y = 0;
      projectGroup.position.y = floor.y;
      effectsGroup.position.y = 0;
      towerGroup.position.y = 0;
      staticGroup.rotation.z = 0;
      projectGroup.rotation.z = 0;
      effectsGroup.rotation.z = 0;
      towerGroup.rotation.z = 0;
    }
    for (const rig of chairRigs) {
      if (rig.velocity.lengthSq() < 1e-7) continue;
      rig.group.position.x += rig.velocity.x * delta;
      rig.group.position.z += rig.velocity.y * delta;
      const clampX = THREE.MathUtils.clamp(rig.group.position.x, -8.25, 8.25);
      const clampZ = THREE.MathUtils.clamp(rig.group.position.z, -5.6, 6.25);
      if (clampX !== rig.group.position.x) rig.velocity.x *= -.18;
      if (clampZ !== rig.group.position.z) rig.velocity.y *= -.18;
      rig.group.position.x = clampX;
      rig.group.position.z = clampZ;
      rig.velocity.multiplyScalar(Math.exp(-delta / 390));
      if (rig.velocity.lengthSq() < 1e-7) rig.velocity.set(0, 0);
      syncChairPick(rig);
      renderer.shadowMap.needsUpdate = true;
    }
    if (deskRigs.length) {
      for (const rig of deskRigs) {
        if (rig.revealUntil) {
          if (now >= rig.revealUntil) {
            rig.revealUntil = 0;
            rig.construction.visible = !rig.ready;
            rig.construction.scale.setScalar(rig.ready ? .001 : 1);
            rig.chair.visible = rig.ready;
            rig.chair.scale.setScalar(rig.ready ? 1 : .001);
          } else {
            const progress = 1 - (rig.revealUntil - now) / 920;
            const ease = progress * progress * (3 - 2 * progress);
            rig.construction.scale.setScalar(rig.revealToReady ? Math.max(.001, 1 - ease) : Math.max(.001, ease));
            rig.chair.scale.setScalar(rig.revealToReady ? ease : Math.max(.001, 1 - ease));
            rig.construction.visible = true;
            rig.chair.visible = true;
          }
        }
        if (!rig.screen.visible) continue;
        const breathe = rig.state === 'running' ? Math.max(0, Math.sin(now * .0021)) * .028 : 0;
        rig.screenMaterial.opacity = Math.min(.38, (rig.screenBase || 0) + breathe + (rig.hovered ? .1 : 0));
        rig.lampMaterial.opacity = Math.min(.72, (rig.lampBase || 0) + (rig.hovered ? .12 : 0));
      }
    }
    if (growthLeaves) {
      const droop = catMood === 'careful' ? -.1 : 0;
      growthLeaves.rotation.z += (droop - growthLeaves.rotation.z) * follow;
      growthBlooms.rotation.z = growthLeaves.rotation.z;
    }
    if (errorBlind?.visible) errorBlind.scale.y += (1 - errorBlind.scale.y) * follow;
    if (moodBars) {
      const pulse = now < moodPulseUntil ? Math.sin((1 - (moodPulseUntil - now) / 1050) * Math.PI) : 0;
      moodBars.userData.material.opacity = .1 + Math.max(0, pulse) * .13;
    }
    if (dust) dust.rotation.y = Math.sin(now * .00013) * .055;
    if (hoverRing?.visible && hoverIndex >= 0) {
      const progress = Math.min(1, (now - hoverStarted) / 760);
      hoverRing.material.opacity = .16 + Math.sin(progress * Math.PI) * .42;
      hoverRing.scale.set(1.84 + progress * .38, 1.48 + progress * .26, 1);
      hoverBeam.material.opacity = .07 + Math.sin(progress * Math.PI) * .22;
      const height = 2.35 * progress + .18;
      hoverBeam.scale.y = height;
      hoverBeam.position.y = floor.y + .12 + height / 2;
    }
    for (const beacon of statusBeacons) {
      if (!beacon.pulse) continue;
      if (now >= beacon.pulse.until) {
        beacon.pulse = undefined;
        beacon.core.scale.setScalar(.12);
        beacon.ring.scale.setScalar(.54);
        continue;
      }
      const progress = 1 - (beacon.pulse.until - now) / 920;
      beacon.core.scale.setScalar(.12 + Math.sin(progress * Math.PI) * .06);
      beacon.ring.scale.setScalar(.54 + progress * .32);
    }
    for (const ripple of statusRipples) {
      if (!ripple.until) continue;
      if (now >= ripple.until) {
        ripple.until = 0;
        ripple.mesh.visible = false;
        continue;
      }
      const progress = 1 - (ripple.until - now) / 820;
      ripple.mesh.scale.set(1.35 + progress * 1.45, 1 + progress * 1.05, 1);
      ripple.material.opacity = .58 * (1 - progress);
    }
    if (paperFlight?.visible && surprise) {
      const progress = (now - surprise.started) / surprise.duration;
      if (progress >= 1) {
        paperFlight.visible = false;
        surprise = undefined;
      } else {
        for (const [index, plane] of paperFlight.children.entries()) {
          const angle = progress * Math.PI * 2.4 + plane.userData.phase;
          plane.position.set(Math.cos(angle) * (4.3 + index * .58), 2.72 + Math.sin(angle * 2.1) * .52, .7 + Math.sin(angle) * 3.3);
          plane.rotation.set(Math.sin(angle * .7) * .35, angle * .8, Math.cos(angle) * .32);
        }
      }
    }
  }

  function createWorkshopLife() {
    loadCompletionLedger();
    createCat();
    createFloorGuides();
    loadCatModel();
    loadTreeModels();
    createMoodBars();
    createMobile();
    createMushrooms();
    createCompletionLife();
    createDeskLife();
    createStatusLights();
    createPaperFlight();
    createHoverGuide();
    createAtmosphere();
    createSpotlight();
    sceneFade = document.createElement('div');
    sceneFade.className = 'scene-fade';
    sceneFade.setAttribute('aria-hidden', 'true');
    container.append(sceneFade);
    catPick = pickTarget([...catTarget.toArray()], [.78, .92, .82], { id: 'egg-cat', area: 'office' });
    catPick.visible = false;
    const fridayKey = new Date().toISOString().slice(0, 10);
    const maybeFridaySun = () => {
      const lighting = workshopLighting(zone, new Date());
      if (!lighting.golden) return;
      let seen = '';
      try { seen = localStorage.getItem('devport.workshop.fridaySun.v1') || ''; } catch {}
      if (seen === fridayKey) return;
      if (!triggerSurprise('friday')) return;
      try { localStorage.setItem('devport.workshop.fridaySun.v1', fridayKey); } catch {}
    };
    const refreshLighting = () => {
      applyAtmosphere(zone);
      maybeFridaySun();
      requestFrame();
    };
    lightingTimer = setInterval(refreshLighting, 5 * 60 * 1000);
    fridayTimer = setTimeout(maybeFridaySun, 1500);
  }

  function paperFace(vertices, material, parent) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices.flat(), 3));
    geometry.setIndex([0, 1, 2]);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    dynamicGeometries.push(geometry);
    const face = new THREE.Mesh(geometry, material);
    face.material.side = THREE.DoubleSide;
    parent.add(face);
    return face;
  }

  function paperEdge(start, end, material, parent, radius = .007) {
    const startPoint = new THREE.Vector3(...start);
    const endPoint = new THREE.Vector3(...end);
    const direction = endPoint.clone().sub(startPoint);
    const length = direction.length();
    const edge = new THREE.Mesh(geometries.cylinder, material);
    edge.position.copy(startPoint).add(endPoint).multiplyScalar(.5);
    edge.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
    edge.scale.set(radius, length, radius);
    parent.add(edge);
    return edge;
  }

  function buildPaperPlaneModel() {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';
    const wingMaterial = dynamicMaterial(0xf1dfb8, { side: THREE.DoubleSide, specular: 0xfff4dd, shininess: 44, emissive: 0x4b351b, emissiveIntensity: .08 });
    const foldMaterial = dynamicMaterial(0xd4b17d, { side: THREE.DoubleSide, specular: 0xe9cda3, shininess: 28, emissive: 0x3b2815, emissiveIntensity: .06 });
    const keelMaterial = dynamicMaterial(0xc79b64, { side: THREE.DoubleSide, specular: 0xe3bf8c, shininess: 22 });
    const creaseMaterial = dynamicMaterial(0x9c7549, { specular: 0x5c4228, shininess: 30 });
    const nose = [0, .035, .78];
    const spine = [0, .055, -.16];
    const tail = [0, -.035, -.62];
    const keel = [0, -.175, -.18];
    const leftTip = [-.94, .15, -.46];
    const rightTip = [.94, .15, -.46];
    const leftWing = new THREE.Group();
    const rightWing = new THREE.Group();
    root.add(leftWing, rightWing);
    paperFace([nose, leftTip, spine], wingMaterial, leftWing);
    paperFace([nose, spine, rightTip], wingMaterial, rightWing);
    paperFace([nose, spine, keel], foldMaterial, root);
    paperFace([nose, keel, tail], keelMaterial, root);
    paperFace([spine, rightTip, leftTip], foldMaterial, root);
    paperEdge(nose, leftTip, creaseMaterial, leftWing, .0065);
    paperEdge(leftTip, spine, creaseMaterial, leftWing, .0055);
    paperEdge(nose, spine, creaseMaterial, root, .008);
    paperEdge(nose, rightTip, creaseMaterial, rightWing, .0065);
    paperEdge(spine, rightTip, creaseMaterial, rightWing, .0055);
    paperEdge(keel, tail, creaseMaterial, root, .0055);
    const trailMaterial = unlitMaterial(0xe3be89, { transparent: true, opacity: .17, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    mesh('paper', trailMaterial, root, [0, -.015, -.83], [.46, .58, 1], [Math.PI / 2, 0, 0]);
    return { root, leftWing, rightWing };
  }

  function createFloorGuides() {
    const plane = buildPaperPlaneModel();
    travelPlane = plane.root;
    travelPlaneParts = plane;
    travelPlane.visible = false;
    effectsGroup.add(travelPlane);
  }

  function placeCatGuide(guide, pose, progress) {
    if (!travelCat || !travelCatActor) return;
    const stride = progress * Math.PI * 2 * guide.strides;
    const airborne = (guide.route === 'cat-facade' && progress > .24 && progress < .72)
      || (guide.route === 'cat-pipes' && progress > .38 && progress < .72)
      || (guide.route === 'cat-stairs' && progress > .44 && progress < .68);
    const travelMotion = airborne ? 'Run' : 'Walk';
    const landing = Math.max(0, 1 - Math.abs(progress - .76) / .08) * (guide.route === 'cat-stairs' ? 1 : .65);
    travelCat.position.fromArray(pose.position);
    travelCat.position.y += Math.sin(stride * 2) * .012 - landing * .055;
    travelCat.rotation.set(-pose.pitch * (airborne ? .82 : .58), pose.yaw, pose.bank * .82, 'YXZ');
    const wantedYaw = Math.sin(stride * .21) * .075 - pose.bank * .24;
    poseCat(travelCatActor, {
      now: performance.now(),
      motion: travelMotion,
      timeScale: guide.route === 'cat-stairs' ? 1.05 : 1.25,
      headYaw: wantedYaw,
      headTilt: -pose.bank * .46,
    });
    travelCat.visible = true;
  }

  function placePlaneGuide(pose, progress) {
    if (!travelPlane || !travelPlaneParts) return;
    const flutter = Math.sin(progress * Math.PI * 18) * .008;
    travelPlane.position.fromArray(pose.position);
    travelPlane.position.y += .04 + Math.sin(progress * Math.PI * 6) * .018;
    travelPlane.rotation.set(-pose.pitch + flutter, pose.yaw, pose.bank + flutter * .8, 'YXZ');
    travelPlaneParts.leftWing.rotation.z = .028 + Math.sin(progress * Math.PI * 13) * .018 - pose.bank * .07;
    travelPlaneParts.rightWing.rotation.z = -.028 - Math.sin(progress * Math.PI * 13) * .018 - pose.bank * .07;
    travelPlane.visible = true;
  }

  function placeGuide(guide, progress) {
    if (!guide) return;
    const pose = sampleRoomGuide(guide, progress);
    if (guide.kind === 'plane') placePlaneGuide(pose, progress);
    else placeCatGuide(guide, pose, progress);
  }

  function beginRoomGuide(guide) {
    roomGuide = guide;
    roomGuideDone = false;
    container.dataset.roomGuide = guide.route;
    if (travelCat) travelCat.visible = false;
    if (travelPlane) travelPlane.visible = false;
    if (catRig) catRig.visible = false;
    if (catPick) catPick.visible = false;
    placeGuide(guide, 0);
    activateEffects(guide.duration + 80);
  }

  function finishRoomGuide() {
    if (roomGuideDone) return;
    roomGuideDone = true;
    if (travelCat) travelCat.visible = false;
    if (travelPlane) travelPlane.visible = false;
    if (catRig) catRig.visible = true;
    if (catPick) catPick.visible = Boolean(catActor);
    catStationKey = '';
    refreshCatTarget(true);
    if (catRig) {
      catRig.position.copy(catTarget);
      catRig.rotation.set(0, catTargetRotation, 0);
      catRig.scale.setScalar(CAT_SCALE * (catRig.userData.hidden ? .72 : 1));
    }
    roomGuide = undefined;
    delete container.dataset.roomGuide;
    requestFrame();
  }

  function desk(index, item) {
    const [horizontal, depth] = positions[index];
    const accent = [0x758e8b, 0xb67b61, 0xbe9661, 0x7183a4, 0x7f9892, 0x987b91][index];
    entity = { id: item.project.id, area: 'office', index };
    box([horizontal, .07, depth + .5], [3.7, .025, 2.9], 0xe3dbcf);
    box([horizontal, .09, depth + 1.93], [3.4, .018, .035], accent, undefined, 'glow');
    shadow(horizontal, .087, depth + .4, 4, 3.2);
    roundedBox([horizontal, 1.02, depth], [3.16, .14, 1.45], 0xf5ecdf);
    box([horizontal, .94, depth], [2.95, .035, 1.32], 0xb8ab97);
    for (const side of [-1, 1]) {
      box([horizontal + side * 1.36, .49, depth], [.085, .92, 1.19], 0xd2d6d7, undefined, 'metal');
      box([horizontal + side * 1.36, .08, depth], [.16, .08, 1.3], 0x899092);
    }
    box([horizontal + 1.04, .56, depth - .02], [.5, .74, 1.09], 0xc7c4bd);
    for (const elevation of [.42, .66]) box([horizontal + 1.04, elevation, depth + .535], [.4, .015, .01], 0xafb4d5);
    roundedBox([horizontal - .13, 1.105, depth + .12], [1.7, .018, .84], accent);
    box([horizontal - .18, 1.14, depth - .25], [.48, .05, .33], 0xa9b5dc, undefined, 'metal');
    box([horizontal - .18, 1.36, depth - .32], [.075, .44, .07], 0xa9b5dc, undefined, 'metal');
    entity = { id: item.project.id, area: 'office', index, display: true };
    roundedBox([horizontal - .18, 1.87, depth - .34], [1.89, 1.22, .1], 0xa7b1c1, undefined, 'metal');
    roundedBox([horizontal - .18, 1.87, depth - .282], [1.83, 1.16, .025], 0x202734);
    panel('display', [horizontal - .18, 1.87, depth - .264], [1.74, 1.05]);
    cylinder([horizontal - .18, 2.43, depth - .26], [.018, .008, .018], 0x243456, [Math.PI / 2, 0, 0]);
    box([horizontal + .6, 1.31, depth - .26], [.025, .009, .008], { status: item.tone }, undefined, 'glow');
    entity = { id: item.project.id, area: 'office', index };
    roundedBox([horizontal - .22, 1.14, depth + .42], [.84, .05, .3], 0xd5ddea, undefined, 'metal');
    panel('keyboard', [horizontal - .22, 1.167, depth + .42], [.79, .27], [-Math.PI / 2, 0, 0]);
    sphere([horizontal + .52, 1.16, depth + .42], [.15, .065, .22], 0xfff7f2);
    cylinder([horizontal - 1.13, 1.12, depth - .27], [.35, .04, .35], 0xf5a281);
    cylinder([horizontal - 1.13, 1.42, depth - .27], [.04, .57, .04], 0xddb1b4, [0, 0, -.12]);
    shape('cone', [horizontal - 1.02, 1.73, depth - .27], [.39, .23, .39], 0xf6b99e, [0, 0, -.35]);
    cylinder([horizontal + 1.22, 1.23, depth + .4], [.19, .23, .19], 0xfff9f5);
    cylinder([horizontal + 1.22, 1.35, depth + .4], [.145, .008, .145], 0x99808d);
    shape('halo', [horizontal + 1.33, 1.24, depth + .4], [.19, .21, .19], 0xfff9f5);
    shadow(horizontal - .22, 1.112, depth + .42, 1, .44);
    roundedBox([horizontal + .97, 1.29, depth - .45], [.36, .32, .27], 0xf2f4ff);
    sphere([horizontal + .97, 1.61, depth - .45], [.4, .39, .34], 0xffffff);
    box([horizontal + .97, 1.62, depth - .272], [.28, .11, .018], 0x626ea2);
    box([horizontal + .9, 1.63, depth - .25], [.035, .035, .02], { status: item.tone }, undefined, 'glow');
    box([horizontal + 1.04, 1.63, depth - .25], [.035, .035, .02], { status: item.tone }, undefined, 'glow');
    entity = null;
  }

  const ringGeometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-1.85, 0, -1), new THREE.Vector3(1.85, 0, -1),
    new THREE.Vector3(1.85, 0, 2.05), new THREE.Vector3(-1.85, 0, 2.05),
  ]);
  const ringMaterial = new THREE.LineBasicMaterial({ color: 0x6b6ce9, transparent: true, opacity: .7 });
  const ring = new THREE.LineLoop(ringGeometry, ringMaterial);
  scene.add(ring);

  function newLabel(item, index) {
    const button = document.createElement('button');
    button.className = 'entity-label';
    const title = document.createElement('strong');
    title.textContent = item.project.name;
    const subtitle = document.createElement('small');
    const dot = document.createElement('i');
    dot.className = `status-dot ${item.tone}`;
    subtitle.append(dot, document.createTextNode(item.label));
    button.append(title, subtitle);
    button.setAttribute('aria-label', `${item.project.name}，${item.label}，打开电脑`);
    button.addEventListener('click', () => onSelect(button.dataset.projectId));
    button.addEventListener('pointerenter', () => setHover(index));
    button.addEventListener('pointerleave', () => setHover(-1));
    button.dataset.projectId = item.project.id;
    labelsLayer.append(button);
    return { button, title, subtitle, dot, id: item.project.id, index, width: 0, height: 0 };
  }

  function addPlace(title, caption, position, action) {
    const button = document.createElement('button');
    button.className = 'place-label';
    button.append(document.createTextNode(title));
    const subtitle = document.createElement('small'); subtitle.textContent = caption; button.append(subtitle);
    button.addEventListener('click', action);
    labelsLayer.append(button);
    places.push({ button, position: new THREE.Vector3(...position) });
  }

  function addDecal(title, caption, center, size, horizontal = true) {
    const node = document.createElement('div');
    node.className = `floor-decal${horizontal ? '' : ' wall-decal'}`;
    node.textContent = title;
    const subtitle = document.createElement('small'); subtitle.textContent = caption; node.append(subtitle);
    node.style.width = '600px'; node.style.height = '100px';
    labelsLayer.append(node);
    decals.push({ node, center, size, horizontal });
    return node;
  }

  function projectPoint(position) {
    const projected = position.clone().project(camera);
    return new THREE.Vector2((projected.x * .5 + .5) * width, (-projected.y * .5 + .5) * height);
  }

  function measureLabel(label) {
    if (label.width && label.height) return;
    const hidden = label.button.hidden;
    label.button.hidden = false;
    const bounds = label.button.getBoundingClientRect();
    label.width = Math.ceil(bounds.width);
    label.height = Math.ceil(bounds.height);
    label.button.hidden = hidden;
  }

  function placePlane(node, placement, pixelWidth, pixelHeight) {
    const center = new THREE.Vector3(...placement.center);
    const right = new THREE.Vector3(placement.size[0], 0, 0);
    const down = placement.horizontal ? new THREE.Vector3(0, 0, placement.size[1]) : new THREE.Vector3(0, -placement.size[1], 0);
    const origin = center.sub(right.clone().multiplyScalar(.5)).sub(down.clone().multiplyScalar(.5));
    const corner = projectPoint(origin);
    const edgeRight = projectPoint(origin.clone().add(right)).sub(corner).divideScalar(pixelWidth);
    const edgeDown = projectPoint(origin.clone().add(down)).sub(corner).divideScalar(pixelHeight);
    node.style.transform = `matrix(${edgeRight.x},${edgeRight.y},${edgeDown.x},${edgeDown.y},${corner.x},${corner.y})`;
  }

  function updateLabels() {
    if (transition || dragged && drag) { if (catLocator) catLocator.hidden = true; return; }
    const catBounds = catScreenBounds();
    updateCatLocator(catBounds);
    const obstacle = catBounds ? { ...catBounds, top: catBounds.top - 28 } : null;
    const occupied = [];
    const viewport = { left: 35, top: 65, right: width - 35, bottom: height - 65 };
    for (const label of [...labels].sort((first, second) => Number(second.id === selectedId) - Number(first.id === selectedId))) {
      if (label.index >= projects.length || focusTarget) { label.button.hidden = true; continue; }
      const position = new THREE.Vector3(positions[label.index][0] - .15, 1.12 + floor.y, positions[label.index][1] + 1.15);
      position.project(camera);
      const horizontal = (position.x * .5 + .5) * width;
      const vertical = (-position.y * .5 + .5) * height;
      measureLabel(label);
      const placement = placeLabelAroundObstacle({
        x: horizontal, y: vertical, width: label.width, height: label.height, obstacle, viewport, occupied,
      });
      const labelBounds = { left: placement.x - label.width / 2, right: placement.x + label.width / 2, top: placement.y - label.height, bottom: placement.y };
      label.button.style.transform = `translate(${placement.x}px, ${placement.y}px) translate(-50%, -100%)`;
      label.button.hidden = labelBounds.left < viewport.left || labelBounds.right > viewport.right || labelBounds.top < viewport.top || labelBounds.bottom > viewport.bottom;
      label.button.classList.toggle('cat-avoid', placement.displaced);
      if (width < 600 && !label.button.hidden) {
        const overlaps = occupied.some(other => labelBounds.left < other.right + 4 && labelBounds.right > other.left - 4 && labelBounds.top < other.bottom + 4 && labelBounds.bottom > other.top - 4);
        label.button.hidden = overlaps;
      }
      if (!label.button.hidden) occupied.push(labelBounds);
      label.button.classList.toggle('selected', label.id === selectedId);
      label.button.setAttribute('aria-pressed', String(label.id === selectedId));
    }
    for (const place of places) {
      const point = projectPoint(place.position);
      place.button.style.transform = `translate(${point.x}px,${point.y}px) translate(-50%,-100%)`;
      place.button.hidden = floor.level > 1 || Boolean(focusTarget) || point.x < 20 || point.x > width - 20 || point.y < 60 || point.y > height - 40;
    }
    for (const decal of decals) {
      decal.node.hidden = Boolean(focusTarget);
      if (!focusTarget) placePlane(decal.node, decal, 600, 100);
    }
    const navigationPoint = projectPoint(new THREE.Vector3(.5, 3.4 + floor.y, -5.7));
    const navigationHalfWidth = Math.min(180, (width - 24) / 2);
    navigation.style.transform = `translate(${Math.max(navigationHalfWidth + 12, Math.min(width - navigationHalfWidth - 12, navigationPoint.x))}px,${Math.max(80, Math.min(height - 100, navigationPoint.y))}px) translate(-50%, -100%)`;
    navigation.hidden = Boolean(focusTarget);
    if (focusTarget && surfaceSize) {
      placePlane(surface, focusTarget.placement, surfaceSize.width, surfaceSize.height);
      surface.inert = Boolean(transition);
    }
    updateSpotlightPosition();
  }

  function updateSpotlightPosition() {
    if (!spotlight || spotlightIndex < 0 || spotlightIndex >= positions.length) return;
    const point = projectPoint(new THREE.Vector3(positions[spotlightIndex][0] - .18, 1.86 + floor.y, positions[spotlightIndex][1] - .2));
    spotlight.style.setProperty('--spot-x', `${point.x}px`);
    spotlight.style.setProperty('--spot-y', `${point.y}px`);
  }

  function updateCamera() {
    const aspect = width / height;
    const halfHeight = Math.max(8.6, 14 / aspect);
    camera.left = -halfHeight * aspect;
    camera.right = halfHeight * aspect;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    if (sky) {
      const direction = offset.clone().normalize();
      sky.position.copy(target).addScaledVector(direction, -55);
      sky.lookAt(camera.position);
    }
  }

  function requestFrame() {
    if (!frame && !disposed && visible && !document.hidden) frame = requestAnimationFrame(render);
  }

  async function measureRenderLoad() {
    if (document.hidden || !visible || disposed) throw new Error('请在前台启用 3D 后再采样。');
    const savedEffectsPaused = effectsPaused;
    effectsPaused = true;
    clearTimeout(ambientTimer); ambientTimer = undefined; ambientUntil = 0;
    const phases = [];
    const savedPose = { target: target.toArray(), offset: offset.toArray(), zoom: camera.zoom };
    const savedColor = renderer.getClearColor(new THREE.Color());
    const changingColor = savedColor.clone();
    const placement = surfacePlacement('monitor', 0, width < 600);
    const readingSize = fitSurface(placement.size, width, height);
    const journey = cameraJourney(savedPose, { target: placement.center, offset: placement.offset, zoom: readingSize.scale * 2 * Math.max(8.6, 14 / (width / height)) / height });
    setTraveling(true);
    try {
      for (const mode of ['clock', 'clear', 'clear-change', 'scene', 'scene-motion', 'scene+gpu']) {
        const intervals = [];
        const cpu = [];
        let previous;
        target.fromArray(savedPose.target); offset.fromArray(savedPose.offset); camera.zoom = savedPose.zoom;
        updateCamera();
        renderer.setClearColor(savedColor);
        gpuTimer.dispose();
        if (mode === 'scene+gpu') gpuTimer.start();
        await new Promise((resolve, reject) => {
          let handle;
          let count = 0;
          const abort = () => {
            if (!document.hidden && visible && !disposed) return false;
            cancelAnimationFrame(handle);
            document.removeEventListener('visibilitychange', abort);
            reject(new Error('采样中断：页面必须保持前台。'));
            return true;
          };
          const sample = timestamp => {
            if (abort()) return;
            const started = performance.now();
            if (mode === 'scene-motion') {
              const pose = sampleCameraJourney(journey, count / 129);
              target.fromArray(pose.target); offset.fromArray(pose.offset); camera.zoom = pose.zoom;
              updateCamera();
            }
            if (mode === 'clear-change') renderer.setClearColor(changingColor.setRGB(.55 + .1 * Math.sin(count / 12), .62, .75));
            if (mode !== 'clock') {
              gpuTimer.begin();
              if (mode.startsWith('clear')) renderer.clear();
              else renderer.render(scene, camera);
              gpuTimer.end();
            }
            if (count >= 10 && previous !== undefined) {
              intervals.push(timestamp - previous);
              cpu.push(performance.now() - started);
            }
            previous = timestamp;
            count += 1;
            if (count < 130) handle = requestAnimationFrame(sample);
            else { document.removeEventListener('visibilitychange', abort); resolve(); }
          };
          document.addEventListener('visibilitychange', abort);
          handle = requestAnimationFrame(sample);
        });
        phases.push({ mode, frames: intervals.length, fps: Number((1000 * intervals.length / intervals.reduce((total, interval) => total + interval, 0)).toFixed(1)), medianMs: percentile(intervals, .5), p95Ms: percentile(intervals, .95), cpuP95Ms: percentile(cpu, .95), gpu: gpuTimer.finish() });
      }
      return { phases, viewport: { width, height, pixelRatio: renderer.getPixelRatio() }, measuredAt: new Date().toISOString(), note: 'clock 不绘制；clear 同色清屏；clear-change 变色清屏；scene 静态场景；scene-motion 无业务 DOM 的相机运动；scene+gpu 单独计时。只有最后一组发 GPU 查询。固定视口，包含合成与调度开销，不用 GPU 时间冒充实际帧率。' };
    } finally {
      gpuTimer.finish();
      renderer.setClearColor(savedColor);
      target.fromArray(savedPose.target); offset.fromArray(savedPose.offset); camera.zoom = savedPose.zoom;
      effectsPaused = savedEffectsPaused;
      setTraveling(false); requestFrame(); scheduleAmbient();
    }
  }

  function render(timestamp) {
    frame = undefined;
    if (disposed || !visible || document.hidden) return;
    const started = performance.now();
    if (transition) {
      transition.start ??= timestamp;
      const progress = Math.min(1, (timestamp - transition.start) / transition.journey.duration);
      const pose = sampleCameraJourney(transition.journey, progress);
      target.fromArray(pose.target);
      offset.fromArray(pose.offset);
      camera.zoom = pose.zoom;
      transition.onGuide?.(progress);
      transition.onProgress?.(progress);
      if (progress >= 1) {
        transition = undefined;
        setTraveling(false);
        if (roomGuide) finishRoomGuide();
      }
    }
    updateCamera();
    updateSpotlightPosition();
    if (catAnimationAllowed()) animateCat(started);
    if (ambientMotionAllowed()) animateMobile(timestamp);
    const chairsMoving = chairRigs.some(rig => rig.velocity.lengthSq() > 1e-7);
    if (ambientUntil > started || surprise || activeMoment || chairsMoving) animateEffects(started);
    renderer.info.reset();
    if (!prepared) { renderer.compile(scene, camera); prepared = true; }
    gpuTimer.begin();
    renderer.render(scene, camera);
    gpuTimer.end();
    updateLabels();
    if (pendingFocus && !transition) { pendingFocus = false; onFocusReady?.(); }
    diagnostics.renders += 1;
    diagnostics.drawCalls = renderer.info.render.calls;
    diagnostics.triangles = renderer.info.render.triangles;
    diagnostics.geometries = renderer.info.memory.geometries;
    diagnostics.textures = renderer.info.memory.textures;
    diagnostics.cpuFrameMs.push(performance.now() - started);
    if (diagnostics.cpuFrameMs.length > 300) diagnostics.cpuFrameMs.shift();
    if (motionSample) {
      motionSample.minimumZoom = Math.min(motionSample.minimumZoom ?? Infinity, camera.zoom);
      motionSample.finalZoom = camera.zoom;
      if (motionSample.previous !== undefined) motionSample.intervals.push(timestamp - motionSample.previous);
      else motionSample.firstFrame = started;
      motionSample.previous = timestamp;
      motionSample.cpu.push(performance.now() - started);
      if (!transition) {
        motionSample.finished = performance.now();
        diagnostics.motions.push(motionSummary(motionSample));
        if (diagnostics.motions.length > 32) diagnostics.motions.shift();
        motionSample = undefined;
      }
    }
    if (!transition) { for (const waiter of motionWaiters) waiter.resolve(); motionWaiters.clear(); }
    if (transition) requestFrame();
    else if (ambientUntil > performance.now() || activeMoment || chairRigs.some(rig => rig.velocity.lengthSq() > 1e-7) || catAnimationAllowed() || ambientMotionAllowed()) {
      if (!ambientTimer && !catSleeping) scheduleAmbient(projects.some(item => item.tone === 'busy') ? 6500 + Math.random() * 3500 : undefined);
      requestFrame();
    } else {
      if (ambientUntil) ambientUntil = 0;
      if (!ambientTimer && !catSleeping) scheduleAmbient(projects.some(item => item.tone === 'busy') ? 6500 + Math.random() * 3500 : undefined);
    }
  }

  function clearProjectGeometry() {
    for (const child of [...projectGroup.children]) {
      projectGroup.remove(child);
      child.dispose?.();
    }
    labels.forEach(label => label.button.remove());
    labels = [];
  }

  function setProjects(items, selected) {
    const nextSignature = JSON.stringify(items.map(item => [item.project.id, item.project.name, item.tone, item.label, item.project.archived === true, item.workspace?.status]));
    if (selectedId === selected && signature === nextSignature) return;
    selectedId = selected;
    projectGroup.position.y = floor.y;
    if (signature !== nextSignature) {
      signature = nextSignature;
      projects = items;
      if (hoverIndex >= items.length) setHover(-1);
      const transitions = changedTones(previousTones, items);
      previousTones.clear();
      items.forEach(item => previousTones.set(item.project.id, item.tone));
      setCatMood(workshopMood(items));
      if (!projectSlotsBuilt) {
        const slots = Array.from({ length: 6 }, (_, index) => items[index] || { project: { id: '', name: '' }, tone: 'muted', label: '' });
        slots.forEach((item, index) => {
          desk(index, item);
          const [deskX, deskZ] = positions[index];
          pickTarget([deskX, 1.02, deskZ], [3.2, .16, 1.5], { id: item.project.id, area: 'office', index, floorBound: true });
          pickTarget([deskX - .18, width < 600 ? portraitDisplay.center[1] : landscapeDisplay.center[1], deskZ - .32], [1.9, width < 600 ? 1.23 * displayScale : 1.23, .14], { id: item.project.id, area: 'office', index, display: true, floorBound: true });
          pickTarget([deskX, .16, deskZ], [3.5, .15, 1.9], { id: 'add', area: 'office', type: 'add', index, floorBound: true });
          entity = { id: 'add', type: 'add', area: 'office', index };
          box([deskX, .09, deskZ], [3.5, .09, 1.9], 0xb7c5e5);
          box([deskX, .14, deskZ], [.65, .015, .085], 0xf6f7ff);
          box([deskX, .14, deskZ], [.085, .015, .65], 0xf6f7ff);
          entity = null;
        });
        flush(projectGroup);
        labels = slots.map(newLabel);
        projectSlotsBuilt = true;
      }
      for (const mesh of projectGroup.children) {
        if (!mesh.userData.entities) continue;
        mesh.userData.entities.forEach((targetEntity, index) => {
          const item = items[targetEntity.index];
          if (targetEntity.type !== 'add') targetEntity.id = item?.project.id || '';
          if (visibleProjectCount !== items.length) {
            const show = targetEntity.type === 'add' ? targetEntity.index === items.length : Boolean(item);
            const matrix = mesh.userData.matrices[index];
            mesh.setMatrixAt(index, !show ? hiddenMatrix : targetEntity.display && width < 600 ? displayMatrix.multiplyMatrices(portraitMatrix, matrix) : matrix);
          }
        });
        if (visibleProjectCount !== items.length) { mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere(); }
        for (const index of mesh.userData.statusColors) {
          const targetEntity = mesh.userData.entities[index];
          const item = items[targetEntity.index];
          const tone = item?.tone || 'muted';
          mesh.setColorAt(index, instanceColor.setHex(colors[tone]));
        }
        if (mesh.userData.statusColors.length) mesh.instanceColor.needsUpdate = true;
      }
      if (visibleProjectCount !== items.length) renderer.shadowMap.needsUpdate = true;
      visibleProjectCount = items.length;
      for (const targetMesh of pickingTargets) {
        const targetEntity = targetMesh.userData.entity;
        if (targetEntity.index === undefined) continue;
        const item = items[targetEntity.index];
        targetMesh.visible = targetEntity.type === 'add' ? targetEntity.index === items.length : Boolean(item);
        if (targetEntity.type !== 'add') targetEntity.id = item?.project.id || '';
      }
      for (const label of labels) {
        const item = items[label.index];
        if (!item) { label.button.hidden = true; continue; }
        label.id = item.project.id;
        label.button.dataset.projectId = item.project.id;
        label.title.textContent = item.project.name;
        label.width = 0;
        label.height = 0;
        label.dot.className = `status-dot ${item.tone}`;
        const statusLabel = item.label;
        label.subtitle.replaceChildren(label.dot, document.createTextNode(statusLabel));
        label.button.setAttribute('aria-label', `${item.project.name}，${statusLabel}，打开电脑`);
      }
      updateDeskPresence(items);
      updateStatusEffects(items, transitions);
      recordDeliveries(items);
      updateCompletionLife();
    }
    const index = items.findIndex(item => item.project.id === selectedId);
    ring.visible = index >= 0 && !focusTarget;
    if (index >= 0) ring.position.set(positions[index][0], .095 + floor.y, positions[index][1]);
    placePickingTargets();
    requestFrame();
  }

  function setView(nextView, immediate = false) {
    setHover(-1);
    spotlight?.classList.remove('active');
    spotlightIndex = -1;
    focusTarget = undefined;
    if (catRig) catRig.visible = true;
    updateStatusEffects(projects, []);
    pendingFocus = false;
    surface.inert = false;
    view = nextView;
    userZoom = 1;
    const compact = width < 600;
    const pose = workshopCamera(zone, view, compact);
    if (!compact && view === 'overview') {
      const aspect = width / height;
      pose.zoom *= aspect >= 1.55 ? .7 : aspect > 1.05 ? .88 : 1;
    }
    moveCamera(new THREE.Vector3(...pose.target), new THREE.Vector3(...pose.offset), pose.zoom, immediate);
    ring.visible = projects.some(item => item.project.id === selectedId);
    for (const label of labels) {
      const item = projects[label.index];
      if (item) {
        const statusLabel = item.label;
        label.dot.className = `status-dot ${item.tone}`;
        label.subtitle.replaceChildren(label.dot, document.createTextNode(statusLabel));
        label.button.setAttribute('aria-label', `${item.project.name}，${statusLabel}，打开电脑`);
      }
    }
    requestFrame();
  }

  function applyAtmosphere(nextZone) {
    const next = workshopLighting(nextZone, new Date());
    hemisphere.color.setHex(next.sky);
    hemisphere.groundColor.setHex(next.ground);
    hemisphere.intensity = next.skyIntensity;
    sunlight.color.setHex(next.sun);
    sunlight.intensity = next.sunIntensity;
    fill.color.setHex(next.fill);
    fill.intensity = next.fillIntensity;
    warmFill.intensity = next.warmth;
    renderer.toneMappingExposure = next.exposure;
    renderer.setClearColor(next.sky, 1);
    if (skyUniforms) {
      const horizon = new THREE.Color(next.sky);
      const top = horizon.clone().lerp(new THREE.Color(next.id === 'night' ? 0x192431 : 0x7197b6), .72);
      skyUniforms.horizonColor.value.copy(horizon);
      skyUniforms.topColor.value.copy(top);
      skyUniforms.glowColor.value.setHex(next.sun);
    }
    if (scene.fog) scene.fog.color.setHex(next.sky);
    renderer.shadowMap.needsUpdate = true;
  }

  function applyZoneLayer(nextZone) {
    const variant = (Math.max(1, Math.round(nextZone)) - 1) % zoneLayers.length;
    zoneLayers.forEach((layer, index) => { layer.visible = index === variant; });
    if (mobile) mobile.visible = nextZone === 1;
    renderer.shadowMap.needsUpdate = true;
  }

  function applyLevelTransforms() {
    projectGroup.position.y = floor.y;
    for (const layer of zoneLayers) layer.position.y = floor.y;
    placePickingTargets();
    const selected = projects.findIndex(item => item.project.id === selectedId);
    if (selected >= 0) ring.position.set(positions[selected][0], .095 + floor.y, positions[selected][1]);
    if (hoverRing?.visible && hoverIndex >= 0) {
      const [horizontal, depth] = positions[hoverIndex];
      hoverRing.position.set(horizontal, .118 + floor.y, depth + .55);
      hoverBeam.position.set(horizontal - .18, 1.36 + floor.y, depth - .24);
    }
    statusBeacons.forEach(beacon => { beacon.group.position.y = 2.62 + floor.y; });
    statusRipples.forEach(ripple => { ripple.mesh.position.y = .115 + floor.y; });
    if (moodBars) moodBars.position.y = floor.y;
    if (dust) dust.position.y = floor.y;
    if (sunShafts) sunShafts.position.y = floor.y;
    if (paperFlight) paperFlight.position.y = floor.y;
    if (milestoneModels) milestoneModels.position.y = floor.y;
    if (catRig) refreshCatTarget(true);
    warmFill.position.y = 3.1 + floor.y;
    deskFocusLight.position.y = 1.6 + floor.y;
    if (errorBlind?.visible) {
      const errorIndex = projects.findIndex(item => item.tone === 'error');
      if (errorIndex >= 0) errorBlind.position.set(positions[errorIndex][0], floor.y + 2.88, -6.36);
    }
    if (floorSign) {
      const decal = decals.find(item => item.node === floorSign);
      if (decal) decal.center = [-1, .08 + floor.y, 6.25];
    }
    if (wallSign) {
      const decal = decals.find(item => item.node === wallSign);
      if (decal) decal.center = [.5, 3.3 + floor.y, -6.22];
    }
    requestFrame();
  }

  function moveCamera(destination, nextOffset, zoom, immediate = false) {
    motionSample = undefined;
    const unchanged = target.distanceToSquared(destination) < 1e-8 && offset.distanceToSquared(nextOffset) < 1e-8 && Math.abs(camera.zoom - zoom) < 1e-6;
    if (!shouldAnimateCamera({ visible, hidden: document.hidden, immediate, unchanged, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches })) {
      target.copy(destination); offset.copy(nextOffset); camera.zoom = zoom; transition = undefined;
    } else {
      const journey = cameraJourney({ target: target.toArray(), offset: offset.toArray(), zoom: camera.zoom }, { target: destination.toArray(), offset: nextOffset.toArray(), zoom });
      transition = { journey, to: destination, offset: nextOffset, zoom };
      motionSample = { destination: focusTarget?.kind || view, route: journey.route, startZoom: camera.zoom, started: performance.now(), intervals: [], cpu: [] };
    }
    setTraveling(Boolean(transition));
    requestFrame();
  }

  function setTraveling(value) {
    if (traveling === value) return;
    traveling = value;
    surface.classList.toggle('in-transit', value);
    surface.inert = value;
    labelsLayer.style.visibility = value ? 'hidden' : '';
    navigation.hidden = value || Boolean(focusTarget);
  }

  function updateResolution() {
    const ratio = scenePixelRatio(width, height, window.devicePixelRatio);
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
  }

  function stopMotion(message) {
    if (transition) {
      target.copy(transition.to);
      offset.copy(transition.offset);
      camera.zoom = transition.zoom;
    }
    transition = undefined;
    motionSample = undefined;
    drag = undefined;
    setTraveling(false);
    if (roomGuide) finishRoomGuide();
    for (const waiter of motionWaiters) waiter.reject(new Error(message));
    motionWaiters.clear();
  }

  function focus(kind, projectId, immediate = false) {
    if (hoverRing) {
      hoverIndex = -1;
      hoverRing.visible = false;
      hoverBeam.visible = false;
    }
    if (!immediate) pendingFocus = true;
    const index = Math.max(0, projects.findIndex(item => item.project.id === projectId));
    const placement = surfacePlacement(kind, index, width < 600);
    placement.center = [...placement.center];
    if (kind === 'monitor') placement.center[1] += floor.y;
    surfaceSize = fitSurface(placement.size, width, height);
    surface.style.width = `${surfaceSize.width}px`;
    surface.style.height = `${surfaceSize.height}px`;
    focusTarget = { kind, projectId, placement };
    if (catRig) catRig.visible = false;
    ring.visible = false;
    for (const beacon of statusBeacons) beacon.group.visible = false;
    for (const ripple of statusRipples) ripple.mesh.visible = false;
    const halfHeight = Math.max(8.6, 14 / (width / height));
    const destination = new THREE.Vector3(...placement.center);
    const destinationOffset = new THREE.Vector3(...placement.offset);
    const destinationZoom = surfaceSize.scale * 2 * halfHeight / height;
    const changedLevel = !immediate && performance.now() - levelChangedAt < 120 && levelChangedFrom;
    if (!changedLevel) {
      moveCamera(destination, destinationOffset, destinationZoom, immediate);
      return;
    }
    showSpotlight(index);
    const from = levelChangedFrom;
    const compact = width < 600;
    const journey = searchJourney({ from, destination: destination.toArray(), destinationOffset: destinationOffset.toArray(), destinationZoom, compact });
    transition = { journey, to: destination, offset: destinationOffset, zoom: destinationZoom, fromLevelSearch: true };
    motionSample = { destination: kind, route: journey.route, startZoom: camera.zoom, started: performance.now(), intervals: [], cpu: [] };
    setTraveling(true);
    requestFrame();
  }

  function waitForCamera() {
    if (document.hidden || disposed || !visible) return Promise.reject(new Error('请在前台启用 3D 后再操作。'));
    return new Promise((resolve, reject) => { motionWaiters.add({ resolve, reject }); requestFrame(); });
  }

  function resize() {
    const nextWidth = container.clientWidth;
    const nextHeight = container.clientHeight;
    if (!nextWidth || !nextHeight || nextWidth === width && nextHeight === height) return;
    const displayChanged = (width < 600) !== (nextWidth < 600);
    width = nextWidth;
    height = nextHeight;
    if (displayChanged) {
      for (const mesh of projectGroup.children) {
        if (!mesh.userData.entities) continue;
        mesh.userData.entities.forEach((targetEntity, index) => {
          if (!targetEntity.display || !projects[targetEntity.index]) return;
          const matrix = mesh.userData.matrices[index];
          mesh.setMatrixAt(index, width < 600 ? displayMatrix.multiplyMatrices(portraitMatrix, matrix) : matrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
      }
      renderer.shadowMap.needsUpdate = true;
    }
    placePickingTargets();
    updateResolution();
    renderer.setSize(width, height, false);
    if (focusTarget) focus(focusTarget.kind, focusTarget.projectId, true);
    else setView(view, true);
    requestFrame();
  }

  function hitTest(event) {
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -(event.clientY - bounds.top) / bounds.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(pickingTargets.filter(mesh => mesh.visible), false);
    return hits.find(hit => hit.object.userData.entity?.id === 'egg-cat')?.object.userData.entity
      || hits[0]?.object.userData.entity;
  }

  const listen = (targetElement, type, handler) => {
    targetElement.addEventListener(type, handler);
    listeners.push(() => targetElement.removeEventListener(type, handler));
  };
  listen(renderer.domElement, 'pointerdown', event => {
    if (focusTarget || traveling || event.button !== 0) return;
    setHover(-1);
    const hit = hitTest(event);
    if (hit?.type === 'chair') {
      const rig = chairRigs[hit.index];
      if (rig?.chair.visible) {
        const bounds = renderer.domElement.getBoundingClientRect();
        pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -(event.clientY - bounds.top) / bounds.height * 2 + 1);
        raycaster.setFromCamera(pointer, camera);
        const point = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -(floor.y + .2)), point)) {
          chairDrag = {
            rig,
            offset: new THREE.Vector2(rig.group.position.x - point.x, rig.group.position.z - point.z),
            last: point.clone(),
            lastAt: performance.now(),
            velocity: new THREE.Vector2(),
          };
          rig.velocity.set(0, 0);
          ignoreClick = true;
          renderer.domElement.setPointerCapture(event.pointerId);
          renderer.domElement.style.cursor = 'grabbing';
          markInteraction();
          return;
        }
      }
    }
    drag = { horizontal: event.clientX, vertical: event.clientY, target: target.clone() };
    dragged = false;
    renderer.domElement.setPointerCapture(event.pointerId);
  });
  listen(renderer.domElement, 'pointermove', event => {
    if (chairDrag) {
      const bounds = renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -(event.clientY - bounds.top) / bounds.height * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const point = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -(floor.y + .2)), point)) return;
      const now = performance.now();
      const elapsed = Math.max(8, now - chairDrag.lastAt);
      const nextX = THREE.MathUtils.clamp(point.x + chairDrag.offset.x, -8.2, 8.2);
      const nextZ = THREE.MathUtils.clamp(point.z + chairDrag.offset.y, -5.55, 6.2);
      chairDrag.velocity.set((nextX - chairDrag.last.x) / elapsed, (nextZ - chairDrag.last.z) / elapsed).clampLength(0, .0075);
      chairDrag.rig.group.position.x = nextX;
      chairDrag.rig.group.position.z = nextZ;
      chairDrag.last.set(nextX, 0, nextZ);
      chairDrag.lastAt = now;
      syncChairPick(chairDrag.rig);
      renderer.shadowMap.needsUpdate = true;
      requestFrame();
      return;
    }
    if (drag) {
      const horizontal = event.clientX - drag.horizontal;
      const vertical = event.clientY - drag.vertical;
      if (Math.hypot(horizontal, vertical) > 5) dragged = true;
      if (!dragged) return;
      transition = undefined;
      motionSample = undefined;
      setTraveling(true);
      const scale = (camera.right - camera.left) / camera.zoom / width;
      const cameraRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const cameraUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      target.copy(drag.target).addScaledVector(cameraRight, -horizontal * scale).addScaledVector(cameraUp, vertical * scale);
      target.set(THREE.MathUtils.clamp(target.x, -8, 8), drag.target.y, THREE.MathUtils.clamp(target.z, -5, 6));
      renderer.domElement.style.cursor = 'grabbing';
      requestFrame();
    } else if (!traveling && !focusTarget) {
      const hit = hitTest(event);
      setHover(hit?.index !== undefined && hit.id !== 'add' ? hit.index : -1);
      renderer.domElement.style.cursor = hit ? 'pointer' : 'grab';
    }
  });
  listen(renderer.domElement, 'pointerleave', () => setHover(-1));
  const finishDrag = () => {
    drag = undefined;
    if (chairDrag) {
      chairDrag.rig.velocity.copy(chairDrag.velocity);
      chairDrag = undefined;
      ambientUntil = Math.max(ambientUntil, performance.now() + 1600);
      requestFrame();
    }
    setTraveling(Boolean(transition));
    requestFrame();
  };
  listen(renderer.domElement, 'pointerup', finishDrag);
  listen(renderer.domElement, 'pointercancel', () => { finishDrag(); dragged = false; chairDrag = undefined; });
  listen(renderer.domElement, 'click', event => {
    if (ignoreClick) { ignoreClick = false; return; }
    if (focusTarget || traveling || dragged) return;
    const hit = hitTest(event);
    setHover(-1);
    if (hit?.id === 'egg-plant') toggleMushrooms();
    else if (hit?.id === 'egg-cat') petCat();
    else if (hit?.id === 'egg-logo') tapLogo();
    else if (hit?.id === 'add') onAdd();
    else if (hit?.id === 'reception') onReception();
    else if (hit?.id === 'navigation') onFind();
    else if (hit) onSelect(hit.id, hit.area);
  });
  listen(document, 'pointerdown', markInteraction);
  listen(document, 'pointermove', event => {
    lastCursorX = event.clientX;
    lastCursorY = event.clientY;
    if (idlePencilShown || catSleeping) markInteraction();
    else lastInteraction = performance.now();
  });
  listen(window, 'keydown', event => {
    const targetElement = event.target;
    if (targetElement instanceof HTMLElement && (targetElement.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(targetElement.tagName))) return;
    markInteraction();
    const key = event.key.length === 1 ? event.key.toLocaleLowerCase() : event.key;
    konami = konamiProgress(konami, key);
    if (konami === KONAMI_SEQUENCE.length) {
      konami = 0;
      triggerSurprise('konami');
    }
  });
  listen(renderer.domElement, 'webglcontextlost', event => { event.preventDefault(); onError('图形上下文暂不可用，已切换为轻量列表。'); });
  listen(document, 'visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(frame); frame = undefined;
      clearTimeout(ambientTimer); ambientTimer = undefined; ambientUntil = 0;
      stopMotion('页面进入后台，镜头采样已中断。');
    }
    else { requestFrame(); scheduleAmbient(); }
  });
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  constructEnvironment();
  constructWorkshop();
  createStaticGhost();
  constructZoneLayers();
  createWorkshopLife();
  pickTarget([7.15, .5, .8], [2.35, 1, 2.8], { id: 'reception', area: 'reception' });
  pickTarget([7.15, 1.83, .16], [1.9, 1.24, .12], { id: 'reception', area: 'reception' });
  pickTarget([7.15, 1.13, 1.22], [.93, .06, 1.18], { id: 'add', area: 'installation' });
  pickTarget([.5, 2.1, -6.24], [2.85, 2.05, .2], { id: 'navigation', area: 'office' });
  pickTarget([-7.9, .7, 5.88], [1.65, 1.4, 1.65], { id: 'egg-plant', area: 'office' });
  pickTarget([-1, .14, 6.28], [7.4, .2, 1.25], { id: 'egg-logo', area: 'office' });
  addPlace('接待台', '项目 · 连接', [7.15, 2.75, .3], onReception);
  floorSign = addDecal('DEVPORT', '01 / 办公室', [-1, .08, 6.25], [7.4, 1]);
  wallSign = addDecal('项目导航', '', [.5, 3.3, -6.22], [2.65, .3], false);
  resize();
  scheduleAmbient(4500);

  return {
    setProjects, setView, focus, measureRenderLoad,
    whenSettled: waitForCamera,
    async changeRoom(direction, arrive) {
      try {
        const compact = width < 600;
        const from = { target: target.toArray(), offset: offset.toArray(), zoom: camera.zoom };
        if (reducedMotion.matches) {
          roomTransitioning = true;
          sceneFade?.classList.add('active');
          await new Promise(resolve => setTimeout(resolve, 90));
          arrive();
          setView('office', true);
          await new Promise(resolve => requestAnimationFrame(resolve));
          sceneFade?.classList.remove('active');
          roomTransitioning = false;
          await new Promise(resolve => setTimeout(resolve, 160));
          return;
        }
        let route = ROOM_GUIDE_ROUTES[Math.floor(Math.random() * ROOM_GUIDE_ROUTES.length)] || pickRoomGuideRoute(Math.floor(Math.random() * 997));
        if (route === lastRoomGuideRoute) route = ROOM_GUIDE_ROUTES[(ROOM_GUIDE_ROUTES.indexOf(route) + 1) % ROOM_GUIDE_ROUTES.length];
        lastRoomGuideRoute = route;
        const { journey, guide, arriveAt } = roomTransition(from, zone, direction, compact, { route });
        let arrived = false;
        const destination = journey.stops.at(-1);
        roomTransitioning = true;
        beginRoomGuide(guide);
        motionSample = { destination: 'room', route: journey.route, startZoom: camera.zoom, started: performance.now(), intervals: [], cpu: [] };
        transition = {
          journey,
          to: new THREE.Vector3(...destination.target),
          offset: new THREE.Vector3(...destination.offset),
          zoom: destination.zoom,
          onGuide(progress) { placeGuide(guide, progress); },
          onProgress(progress) {
            if (arrived || progress < arriveAt) return;
            arrived = true;
            view = 'office';
            arrive();
          },
        };
        setTraveling(true);
        requestFrame();
        await waitForCamera();
        view = 'office';
        roomTransitioning = false;
        finishRoomGuide();
        requestFrame();
      } catch (error) {
        roomTransitioning = false;
        finishRoomGuide();
        setView(view, true);
        throw error;
      }
    },
    motionReport() {
      const context = renderer.getContext();
      const debug = context.getExtension('WEBGL_debug_renderer_info');
      return {
        viewport: { width, height, pixelRatio: renderer.getPixelRatio(), devicePixelRatio: window.devicePixelRatio },
        renderer: debug ? context.getParameter(debug.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.RENDERER),
        antialias: context.getContextAttributes()?.antialias,
        antialiasMode: 'Single-pass MSAA; cached shadow map',
        contextAttributes: context.getContextAttributes(),
        gpu: gpuTimer.finish(),
        drawCalls: diagnostics.drawCalls,
        triangles: diagnostics.triangles,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        samples: diagnostics.motions.slice(-12),
        resources: { ...renderer.info.memory },
        measuredAt: new Date().toISOString(),
        note: '真实相机过渡的 rAF 间隔；CPU 时间不等于 GPU 耗时。不写项目或请求模型。',
      };
    },
    async measureIdle() {
      const savedEffectsPaused = effectsPaused;
      effectsPaused = true;
      clearTimeout(ambientTimer); ambientTimer = undefined; ambientUntil = 0;
      try {
        const before = diagnostics.renders;
        const intervals = [];
        let previous;
        for (let index = 0; index < 25; index += 1) {
          const timestamp = await new Promise((resolve, reject) => {
            const abort = () => {
              if (!document.hidden) return;
              cancelAnimationFrame(handle);
              document.removeEventListener('visibilitychange', abort);
              reject(new Error('页面进入后台，镜头采样已中断。'));
            };
            const handle = requestAnimationFrame(timestamp => {
              document.removeEventListener('visibilitychange', abort);
              resolve(timestamp);
            });
            document.addEventListener('visibilitychange', abort);
            abort();
          });
          if (previous !== undefined) intervals.push(timestamp - previous);
          previous = timestamp;
        }
        return { frameMedianMs: percentile(intervals, .5), frameP95Ms: percentile(intervals, .95), renderCount: diagnostics.renders - before };
      } finally {
        effectsPaused = savedEffectsPaused;
        scheduleAmbient();
      }
    },
    resetMotionReport() { diagnostics.motions.length = 0; gpuTimer.dispose(); },
    setZone(nextZone, count) {
      const next = `${nextZone}/${count}`;
      if (zoneSignature === next) return;
      setHover(-1);
      zoneSignature = next;
      zone = Math.max(1, Math.round(nextZone));
      zoneCount = Math.max(zone, Math.round(count) || zone);
      const nextFloor = workshopLevel(zone);
      if (nextFloor.level !== floor.level) {
        levelChangedFrom = { target: target.toArray(), offset: offset.toArray(), zoom: camera.zoom };
        levelChangedAt = performance.now();
      }
      floor = nextFloor;
      rebuildTower(zoneCount);
      applyFloorFocus(zone);
      applyAtmosphere(zone);
      applyZoneLayer(zone);
      applyLevelTransforms();
      floorSign.querySelector('small').textContent = `工坊 ${String(zone).padStart(2, '0')} / ${String(zoneCount).padStart(2, '0')} · 生长中`;
      wallSign.firstChild.textContent = `项目索引 / L${String(floor.level).padStart(2, '0')}`;
      requestFrame();
    },
    zoom(delta) {
      transition = undefined;
      motionSample = undefined;
      setTraveling(false);
      userZoom = Math.max(.7, Math.min(1.65, userZoom + delta));
      camera.zoom = userZoom * workshopCamera(zone, view, width < 600).zoom;
      requestFrame();
    },
    setVisible(value) {
      visible = value;
      renderer.domElement.hidden = !value;
      labelsLayer.hidden = !value;
      if (spotlight) spotlight.hidden = !value;
      if (sceneFade) sceneFade.hidden = !value;
      if (!value) {
        cancelAnimationFrame(frame); frame = undefined;
        clearTimeout(ambientTimer); ambientTimer = undefined; ambientUntil = 0;
        stopMotion('3D 已暂停，镜头采样已中断。');
      } else { resize(); requestFrame(); scheduleAmbient(); }
    },
    diagnostics() { return { ...diagnostics, cpuFrameMs: [...diagnostics.cpuFrameMs], running: Boolean(frame), visible, projectCount: projects.length, view, pixelRatio: renderer.getPixelRatio() }; },
    async benchmark(groups) {
      const savedProjects = projects;
      const savedSelected = selectedId;
      const savedView = view;
      const savedEffectsPaused = effectsPaused;
      effectsPaused = true;
      clearTimeout(ambientTimer); ambientTimer = undefined; ambientUntil = 0;
      const intervals = [];
      const cpuFrames = [];
      const updates = [];
      const baseline = [];
      setView(savedView, true);
      await new Promise(resolve => requestAnimationFrame(resolve));
      const idleStarted = diagnostics.renders;
      let baselinePrevious;
      for (let index = 0; index < 24; index += 1) {
        const timestamp = await new Promise(resolve => requestAnimationFrame(resolve));
        if (baselinePrevious) baseline.push(timestamp - baselinePrevious);
        baselinePrevious = timestamp;
      }
      const idleRenderCount = diagnostics.renders - idleStarted;
      let previous;
      const before = { ...renderer.info.memory };
      let interrupted = false;
      const detectHidden = () => { if (document.hidden) interrupted = true; };
      document.addEventListener('visibilitychange', detectHidden);
      try {
        for (let index = 0; index < 110; index += 1) {
          const started = performance.now();
          const group = groups[index % groups.length];
          setProjects(group, group[index % group.length]?.project.id);
          setView(['overview', 'office'][index % 2], true);
          if (index >= 10) updates.push(performance.now() - started);
          const timestamp = await new Promise(resolve => requestAnimationFrame(resolve));
          if (index >= 10 && previous) { intervals.push(timestamp - previous); cpuFrames.push(diagnostics.cpuFrameMs.at(-1)); }
          previous = timestamp;
        }
      } finally {
        document.removeEventListener('visibilitychange', detectHidden);
        setProjects(savedProjects, savedSelected); setView(savedView, true);
        effectsPaused = savedEffectsPaused;
        await new Promise(resolve => requestAnimationFrame(resolve));
        scheduleAmbient();
      }
      const percentile = (values, fraction) => [...values].sort((first, second) => first - second)[Math.floor((values.length - 1) * fraction)];
      return {
        cycles: 100, warmupCycles: 10, projectSummaries: groups.reduce((total, group) => total + group.length, 0),
        frameMedianMs: percentile(intervals, .5), frameP95Ms: percentile(intervals, .95),
        browserFrameBaselineMedianMs: percentile(baseline, .5), updateP95Ms: percentile(updates, .95),
        idleRenderCount,
        cpuRenderP95Ms: percentile(cpuFrames, .95), drawCalls: diagnostics.drawCalls,
        resourcesBefore: before, resourcesAfter: { ...renderer.info.memory },
        viewport: { width, height, pixelRatio: renderer.getPixelRatio() },
        interruptedByBackground: interrupted,
        jsHeapAfterGC: '未测量，不代表已通过堆内存验收',
      };
    },
    dispose() {
      disposed = true;
      stopMotion('场景已关闭。');
      cancelAnimationFrame(frame);
      clearTimeout(ambientTimer); clearTimeout(bootTimer); clearTimeout(fridayTimer); clearTimeout(sceneCutTimer);
      clearInterval(lightingTimer);
      labelsLayer.querySelector('.scene-boot')?.remove();
      spotlight?.remove();
      sceneFade?.remove();
      resizeObserver.disconnect();
      listeners.forEach(remove => remove());
      clearProjectGeometry();
      disposeCatResources();
      disposeTreeResources();
      for (const group of floorInteriors.values()) disposeFloorInterior(group);
      floorInteriors.clear();
      for (const group of [environmentGroup, staticGroup, staticGhostGroup, towerGroup, floorShowcase, effectsGroup].filter(Boolean)) {
        group.traverse(node => { if (node.isMesh) node.dispose?.(); });
      }
      scene.remove(environmentGroup, staticGroup, towerGroup, projectGroup, effectsGroup, floorShowcase);
      if (staticGhostGroup) scene.remove(staticGhostGroup);
      if (sky) { scene.remove(sky); sky.geometry.dispose(); sky.material.dispose(); }
      Object.values(geometries).forEach(geometry => geometry.dispose());
      dynamicGeometries.forEach(geometry => geometry.dispose());
      materials.forEach(item => item.dispose());
      dynamicMaterials.forEach(item => item.dispose());
      dynamicTextures.forEach(texture => texture.dispose());
      shadowTexture.dispose();
      shadowMaterial.dispose();
      pickingMaterial.dispose();
      gpuTimer.dispose();
      atlas.dispose();
      atlasMaterial.dispose();
      sunlight.shadow.dispose();
      ringGeometry.dispose();
      ringMaterial.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      labelsLayer.remove();
    },
  };
}
