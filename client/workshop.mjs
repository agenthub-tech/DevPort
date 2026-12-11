import { workshopLevel } from './spatial.mjs';
import { sampleSpline } from './motion.mjs';

export const KONAMI_SEQUENCE = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];

const overviewTargets = [[0, 1.48, 1.22], [-.55, 1.55, .78], [.45, 1.42, .86]];
const overviewOffsets = [[18.5, 11.6, 25], [14.8, 18, 25.2], [22.2, 14.2, 21.4]];
const atmospheres = [
  { name: 'daylight', sky: 0xf2f1ea, ground: 0x525b68, sun: 0xffe3bd, fill: 0xc7dce2, skyIntensity: .78, sunIntensity: 1.72, fillIntensity: .3, warmth: 22, exposure: .96 },
  { name: 'worklight', sky: 0xe8f0f1, ground: 0x46515b, sun: 0xe3eef1, fill: 0xaecbd6, skyIntensity: .73, sunIntensity: 1.54, fillIntensity: .38, warmth: 14, exposure: .98 },
  { name: 'lamplight', sky: 0xf1e5d7, ground: 0x4b4d52, sun: 0xffd6a5, fill: 0xaec3c3, skyIntensity: .7, sunIntensity: 1.48, fillIntensity: .24, warmth: 27, exposure: .92 },
];
const moodAccents = { alert: 0xc19056, careful: 0xa36a61, watching: 0x789da0, content: 0xb6a06e, idle: 0xae9e80 };
const daylightPhases = [
  { id: 'night', until: 5.5, sky: 0x3e4c5b, ground: 0x20252b, sun: 0xc4d7ea, fill: 0x6c7f8f, skyIntensity: .26, sunIntensity: .34, fillIntensity: .16, warmth: 12, exposure: .68 },
  { id: 'dawn', until: 9, sky: 0xd9d6cc, ground: 0x4a4b4f, sun: 0xffd4a3, fill: 0xb8c9cf, skyIntensity: .55, sunIntensity: 1.12, fillIntensity: .24, warmth: 18, exposure: .82 },
  { id: 'day', until: 16.5, sky: 0xe8f0f1, ground: 0x46515b, sun: 0xe4f1f4, fill: 0xb9d2dc, skyIntensity: .8, sunIntensity: 1.7, fillIntensity: .36, warmth: 16, exposure: .98 },
  { id: 'dusk', until: 20, sky: 0xdbc7b4, ground: 0x4b4647, sun: 0xffc078, fill: 0xb7c7c2, skyIntensity: .66, sunIntensity: 1.42, fillIntensity: .2, warmth: 30, exposure: .86 },
  { id: 'night', until: 24, sky: 0x3e4c5b, ground: 0x20252b, sun: 0xc4d7ea, fill: 0x6c7f8f, skyIntensity: .26, sunIntensity: .34, fillIntensity: .16, warmth: 12, exposure: .68 },
];

const deskCenters = [[-5.35, .8], [-.7, .8], [3.95, .8], [-5.35, 4.15], [-.7, 4.15], [3.95, 4.15]];

export const CAT_ROAM_WAYPOINTS = Object.freeze([
  Object.freeze({ id: 'back-west', point: Object.freeze([-6.55, -2.45]), links: Object.freeze([1]) }),
  Object.freeze({ id: 'back-left', point: Object.freeze([-3.05, -2.45]), links: Object.freeze([0, 2, 4]) }),
  Object.freeze({ id: 'back-right', point: Object.freeze([1.45, -2.45]), links: Object.freeze([1, 3, 5]) }),
  Object.freeze({ id: 'back-east', point: Object.freeze([4.95, -2.45]), links: Object.freeze([2]) }),
  Object.freeze({ id: 'aisle-left', point: Object.freeze([-3.05, 2.85]), links: Object.freeze([1, 5, 6]) }),
  Object.freeze({ id: 'aisle-right', point: Object.freeze([1.45, 2.85]), links: Object.freeze([2, 4, 7, 9]) }),
  Object.freeze({ id: 'front-left', point: Object.freeze([-3.05, 6.18]), links: Object.freeze([4, 7, 8]) }),
  Object.freeze({ id: 'front-right', point: Object.freeze([1.45, 6.18]), links: Object.freeze([5, 6]) }),
  Object.freeze({ id: 'front-west', point: Object.freeze([-6.55, 6.18]), links: Object.freeze([6]) }),
  Object.freeze({ id: 'east-bay', point: Object.freeze([4.95, 2.85]), links: Object.freeze([5]) }),
]);

export function workshopCamera(zone = 1, view = 'overview', compact = false) {
  const variant = (Math.max(1, Math.round(zone)) - 1) % 3;
  const floor = workshopLevel(zone);
  const rise = Math.max(0, floor.level - 1);
  if (compact) return { target: [-2.35, .9 + floor.y, 2.15], offset: [18, 16, 24], zoom: Math.max(1.45, 2.15 - rise * .12) };
  if (view === 'office') return {
    target: [overviewTargets[variant][0] * .85, 1.62 + floor.y, 2.28],
    offset: [...overviewOffsets[variant]],
    zoom: floor.level === 1 ? 1.48 : Math.max(1.02, 1.34 - rise * .02),
  };
  return {
    target: [overviewTargets[variant][0], overviewTargets[variant][1] + floor.y, overviewTargets[variant][2]],
    offset: [...overviewOffsets[variant]],
    zoom: Math.max(.92, 1.24 - rise * .021),
  };
}

export function workshopAtmosphere(zone = 1) {
  const variant = (Math.max(1, Math.round(zone)) - 1) % atmospheres.length;
  return { ...atmospheres[variant], zone: variant + 1 };
}

export function workshopDaylight(date = new Date()) {
  const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  const phase = daylightPhases.find(item => hour < item.until) || daylightPhases.at(-1);
  const golden = date.getDay() === 5 && hour >= 18.1 && hour < 18.45;
  return { ...phase, hour, golden, friday: date.getDay() === 5 };
}

export function workshopLighting(zone = 1, date = new Date()) {
  const base = workshopAtmosphere(zone);
  const daylight = workshopDaylight(date);
  const lighting = {
    ...base,
    ...daylight,
    name: `${base.name}-${daylight.id}`,
  };
  if (daylight.golden) {
    lighting.sky = 0xe4c28f;
    lighting.sun = 0xffa85b;
    lighting.ground = 0x51433b;
    lighting.warmth = 36;
    lighting.sunIntensity = 1.58;
    lighting.exposure = .9;
  }
  return lighting;
}

export function deskPresence(item) {
  const id = item?.project?.id;
  if (!id) return { occupied: false, ready: false, state: 'empty', tone: 'muted' };
  if (item.project.archived) return { occupied: true, ready: true, state: 'archived', tone: 'muted' };
  const ready = item.workspace?.status === 'ready';
  if (!ready) return { occupied: true, ready: false, state: 'growing', tone: item.tone || 'muted' };
  const state = {
    attention: 'attention',
    error: 'error',
    busy: 'running',
    ready: 'ready',
    muted: 'idle',
  }[item.tone] || 'idle';
  return { occupied: true, ready: true, state, tone: item.tone || 'muted' };
}

export function activeProjectIndex(items = [], selectedId) {
  const rank = { attention: 5, error: 4, busy: 3, ready: 2, muted: 1 };
  let best = -1;
  let bestRank = -1;
  items.forEach((item, index) => {
    const score = item?.project?.id === selectedId && rank[item.tone] === undefined ? 1 : rank[item.tone] || 0;
    if (score > bestRank) { best = index; bestRank = score; }
  });
  return best;
}

function labelRect({ x, y, width, height }) {
  return { left: x - width / 2, right: x + width / 2, top: y - height, bottom: y };
}

function rectanglesTouch(first, second, gap = 0) {
  return first.left < second.right + gap
    && first.right > second.left - gap
    && first.top < second.bottom + gap
    && first.bottom > second.top - gap;
}

export function catRoamWaypoint({ level = 1, index = 0 } = {}) {
  const waypoint = CAT_ROAM_WAYPOINTS[index];
  if (!waypoint) return null;
  return {
    index,
    id: waypoint.id,
    position: [waypoint.point[0], workshopLevel(level).y + .1, waypoint.point[1]],
    links: [...waypoint.links],
  };
}

export function nearestCatRoamWaypoint({ level = 1, position = [] } = {}) {
  const horizontal = Number(position[0]) || 0;
  const depth = Number(position[2]) || 0;
  let nearest = 0;
  let distance = Infinity;
  CAT_ROAM_WAYPOINTS.forEach((waypoint, index) => {
    const nextDistance = (waypoint.point[0] - horizontal) ** 2 + (waypoint.point[1] - depth) ** 2;
    if (nextDistance < distance) { nearest = index; distance = nextDistance; }
  });
  return catRoamWaypoint({ level, index: nearest });
}

export function nextCatRoamWaypoint({ level = 1, index = 0, previous = -1, random = Math.random } = {}) {
  const waypoint = CAT_ROAM_WAYPOINTS[index];
  if (!waypoint) return catRoamWaypoint({ level, index: 0 });
  const choices = waypoint.links.length > 1 && waypoint.links.includes(previous)
    ? waypoint.links.filter(candidate => candidate !== previous)
    : waypoint.links;
  const roll = Math.abs(Number(random()) || 0) % 1;
  const next = choices[Math.min(choices.length - 1, Math.floor(roll * choices.length))];
  return catRoamWaypoint({ level, index: next });
}

export function placeLabelAroundObstacle({
  x, y, width, height, obstacle, viewport, occupied = [], gap = 8,
}) {
  const fallback = { x, y, displaced: false };
  if (!obstacle || !viewport || !rectanglesTouch(labelRect({ x, y, width, height }), obstacle, gap)) return fallback;
  const candidates = [
    { x, y: obstacle.top - gap, distance: Math.abs(y - (obstacle.top - gap)) },
    { x: obstacle.left - gap - width / 2, y, distance: Math.abs(x - (obstacle.left - gap - width / 2)) },
    { x: obstacle.right + gap + width / 2, y, distance: Math.abs(x - (obstacle.right + gap + width / 2)) },
    { x, y: obstacle.bottom + gap + height, distance: Math.abs(y - (obstacle.bottom + gap + height)) },
  ].sort((first, second) => first.distance - second.distance);
  for (const candidate of candidates) {
    const rect = labelRect({ ...candidate, width, height });
    if (rect.left < viewport.left || rect.right > viewport.right || rect.top < viewport.top || rect.bottom > viewport.bottom) continue;
    if (rectanglesTouch(rect, obstacle, gap)) continue;
    if (occupied.some(other => rectanglesTouch(rect, other, gap))) continue;
    return { x: candidate.x, y: candidate.y, displaced: true, rect };
  }
  return fallback;
}

export function catStation({ mode = 'idle', index = -1, level = 1 } = {}) {
  const floorY = workshopLevel(level).y;
  if (mode === 'alert' && index >= 0) {
    const [horizontal, depth] = deskCenters[index];
    return { position: [horizontal - .92, floorY + 1.17, depth - .22], rotation: .8, hidden: false };
  }
  if (mode === 'watching' && index >= 0) {
    const [horizontal, depth] = deskCenters[index];
    return { position: [horizontal + 1.45, floorY + .08, depth + 1.58], rotation: -1.35, hidden: false };
  }
  if (mode === 'careful') return { position: [-2.18, floorY + .14, -3.68], rotation: 1.8, hidden: true };
  if (mode === 'content') return { position: [7.68, floorY + 1.23, 5.66], rotation: -1.9, hidden: false };
  if (mode === 'celebrate') return { position: [8.25, floorY + 1.38, 5.7], rotation: -2.1, hidden: false };
  if (mode === 'sleep') return { position: [3.95, floorY + .13, 5.76], rotation: 1.1, hidden: false };
  const idle = CAT_ROAM_WAYPOINTS[9].point;
  return { position: [idle[0], floorY + .1, idle[1]], rotation: -1.2, hidden: false };
}

export function ambientCue({ now, lastInteraction, active, pencilShown = false, sleeping = false, busy = false }) {
  if (active && now < active.until) return null;
  const idle = now - lastInteraction;
  if (sleeping) return busy ? 'work-pulse' : 'idle-pulse';
  if (!sleeping && idle >= 120000) return 'sleep';
  if (!pencilShown && idle >= 90000) return 'pencil';
  return busy ? 'work-pulse' : 'idle-pulse';
}

export function recordCompletedTasks(ledger = {}, items = []) {
  const next = {};
  for (const [projectId, taskIds] of Object.entries(ledger)) {
    if (Array.isArray(taskIds)) next[projectId] = taskIds.filter(id => typeof id === 'string').slice(-20);
  }
  const added = [];
  for (const item of items) {
    const projectId = item?.project?.id;
    const taskId = item?.task?.id;
    if (!projectId || !taskId || item.task.status !== 'completed') continue;
    const taskIds = next[projectId] || [];
    if (taskIds.includes(taskId)) continue;
    next[projectId] = [...taskIds, taskId].slice(-20);
    added.push({ projectId, taskId });
  }
  const total = Object.values(next).reduce((sum, taskIds) => sum + taskIds.length, 0);
  return { ledger: next, added, total };
}

export function workshopGrowth(total = 0) {
  const completed = Math.max(0, Math.round(total));
  return {
    leaves: Math.min(12, completed),
    blooms: completed >= 8 ? Math.min(4, Math.floor((completed - 4) / 4)) : 0,
    milestones: Math.min(12, completed),
  };
}

export const ROOM_GUIDE_ROUTES = ['cat-stairs', 'cat-facade', 'cat-pipes', 'paper-plane'];

const roomGuidePoses = {
  'cat-stairs': { kind: 'cat', offset: [-4.9, 2.15, 6.1], zoom: 5.0, duration: 2360, arriveAt: .78, strides: 15 },
  'cat-facade': { kind: 'cat', offset: [5.15, 2.3, 5.7], zoom: 4.8, duration: 2420, arriveAt: .79, strides: 14 },
  'cat-pipes': { kind: 'cat', offset: [-5.25, 2.05, 5.9], zoom: 4.7, duration: 2380, arriveAt: .78, strides: 16 },
  'paper-plane': { kind: 'plane', offset: [5.4, 2.4, 6.9], zoom: 2.94, duration: 2580, arriveAt: .76, strides: 0 },
};

export function pickRoomGuideRoute(seed = 0) {
  const index = Math.abs(Math.trunc(Number(seed) || 0)) % ROOM_GUIDE_ROUTES.length;
  return ROOM_GUIDE_ROUTES[index];
}

function roomGuidePoints(route, current, destination, compact) {
  const start = [compact ? 5.2 : 5.9, current.y + .04, compact ? 1.2 : 1.5];
  const end = [compact ? 5.2 : 5.9, destination.y + .04, compact ? 1.2 : 1.5];
  const climb = destination.y - current.y;
  if (route === 'cat-facade') {
    return [
      { at: 0, position: start },
      { at: .1, position: [4.2, current.y + .04, 3.3] },
      { at: .19, position: [7.85, current.y + .05, compact ? 4.6 : 5.35] },
      { at: .27, position: [9.88, current.y + .32, compact ? 4.8 : 5.7] },
      { at: .37, position: [9.36, current.y + 1.18, 3.25] },
      { at: .49, position: [9.33, current.y + climb * .48 + .72, .28] },
      { at: .6, position: [9.3, destination.y + 2.18, -3.28] },
      { at: .7, position: [9.28, destination.y + .94, -5.1] },
      { at: .78, position: [7.45, destination.y + .14, -4.15] },
      { at: .86, position: [3.1, destination.y + .04, -1.7] },
      { at: .94, position: [-1.4, destination.y + .04, 1.55] },
      { at: 1, position: end },
    ];
  }
  if (route === 'cat-pipes') {
    return [
      { at: 0, position: start },
      { at: .11, position: [-.6, current.y + .04, 0] },
      { at: .21, position: [-5.1, current.y + .04, -2.55] },
      { at: .3, position: [-8.75, current.y + .06, -4.7] },
      { at: .4, position: [-9.28, current.y + .54, -5.05] },
      { at: .52, position: [-9.3, current.y + climb * .42 + .38, -5.16] },
      { at: .63, position: [-9.28, destination.y + 2.06, -5.02] },
      { at: .71, position: [-9.28, destination.y + .92, -4.15] },
      { at: .8, position: [-7.15, destination.y + .09, -2.75] },
      { at: .89, position: [-3.3, destination.y + .04, -.65] },
      { at: .96, position: [1.1, destination.y + .04, 1.9] },
      { at: 1, position: end },
    ];
  }
  if (route === 'paper-plane') {
    const highY = Math.max(current.y, destination.y) + 4.9;
    const midY = (current.y + destination.y) * .5 + 3.6;
    return [
      { at: 0, position: [3.8, current.y + 1.08, 2.85] },
      { at: .1, position: [7.45, current.y + 1.82, 6.2] },
      { at: .22, position: [11.9, current.y + 2.85, 6.35] },
      { at: .34, position: [13.45, current.y + 3.68, 2.18] },
      { at: .46, position: [13.2, highY, -2.1] },
      { at: .58, position: [8.4, midY, -7.72] },
      { at: .68, position: [.45, destination.y + 4.85, -9.15] },
      { at: .78, position: [-7.9, destination.y + 3.55, -5.1] },
      { at: .87, position: [-10.15, destination.y + 2.05, .8] },
      { at: .94, position: [-5.7, destination.y + .9, 5.15] },
      { at: .98, position: [-.75, destination.y + .34, 4.5] },
      { at: 1, position: end },
    ];
  }
  return [
    { at: 0, position: start },
    { at: .11, position: [3.25, current.y + .04, 3.3] },
    { at: .22, position: [-1.4, current.y + .04, 3.55] },
    { at: .32, position: [-6.7, current.y + .04, 2.62] },
    { at: .4, position: [-9.32, current.y + .15, 1.15] },
    { at: .51, position: [-9.32, current.y + climb * .31 + .18, -1.2] },
    { at: .61, position: [-9.32, current.y + climb * .62 + .16, -3.25] },
    { at: .69, position: [-9.28, destination.y + .12, -4.78] },
    { at: .77, position: [-8.3, destination.y + .04, -3.35] },
    { at: .86, position: [-2.15, destination.y + .04, .05] },
    { at: .94, position: [2.65, destination.y + .04, 2.55] },
    { at: 1, position: end },
  ];
}

function smoothstep(value) {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function mixArray(from, to, amount) {
  return from.map((value, index) => value + (to[index] - value) * amount);
}

function mixCamera(from, to, amount) {
  return {
    target: mixArray(from.target, to.target, amount),
    offset: mixArray(from.offset, to.offset, amount),
    zoom: Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * amount),
  };
}

export function roomTransition(from, zone, direction, compact = false, options = {}) {
  const destinationZone = Math.max(1, Math.round(zone) + Math.sign(direction));
  const current = workshopLevel(zone);
  const destination = workshopLevel(destinationZone);
  const route = ROOM_GUIDE_ROUTES.includes(options.route) ? options.route : pickRoomGuideRoute(options.seed);
  const pose = roomGuidePoses[route];
  const points = roomGuidePoints(route, current, destination, compact);
  const office = workshopCamera(destinationZone, 'office', compact);
  const duration = pose.duration * (compact ? .88 : 1);
  const zoom = pose.zoom * (compact ? .91 : 1);
  const guide = { kind: pose.kind, route, duration, points, zoom, strides: pose.strides, cameraMode: 'spline-closeup' };
  const cameraStops = [{ at: 0, ...from }];
  const steps = compact ? 34 : 48;
  const followIn = pose.kind === 'plane' ? .15 : .12;
  const followOut = pose.kind === 'plane' ? .67 : .7;
  const scale = compact ? .84 : 1;
  for (let index = 1; index < steps; index += 1) {
    const at = index / steps;
    const position = sampleSpline(points, at, 'position');
    const ahead = sampleSpline(points, Math.min(1, at + .012), 'position');
    const target = [
      position[0] + (ahead[0] - position[0]) * .16,
      position[1] + (pose.kind === 'plane' ? .08 : .38),
      position[2] + (ahead[2] - position[2]) * .16,
    ];
    const drift = pose.kind === 'plane' ? .18 : .1;
    const follow = {
      target,
      offset: [
        (pose.offset[0] + Math.sin(at * Math.PI * 1.4) * drift) * scale,
        (pose.offset[1] + Math.cos(at * Math.PI * 1.1) * drift * .45) * scale,
        (pose.offset[2] + Math.sin(at * Math.PI * .8) * drift * .7) * scale,
      ],
      zoom,
    };
    let camera = follow;
    if (at < followIn) camera = mixCamera(from, follow, smoothstep(at / followIn));
    else if (at > followOut) camera = mixCamera(follow, office, smoothstep((at - followOut) / (1 - followOut)));
    cameraStops.push({ at, ...camera });
  }
  cameraStops.push({ at: 1, ...office });
  return {
    destinationZone,
    arriveAt: pose.arriveAt,
    guide,
    journey: { duration, route, stops: cameraStops },
  };
}

export function sampleRoomGuide(guide, progress) {
  const fraction = Math.max(0, Math.min(1, Number(progress) || 0));
  const points = guide?.points || [];
  if (!points.length) return { position: [0, 0, 0], yaw: 0, pitch: 0, bank: 0, speed: 0 };
  const position = sampleSpline(points, fraction, 'position');
  const epsilon = .0025;
  const before = sampleSpline(points, Math.max(0, fraction - epsilon), 'position');
  const after = sampleSpline(points, Math.min(1, fraction + epsilon), 'position');
  const delta = after.map((value, index) => value - before[index]);
  const horizontal = Math.hypot(delta[0], delta[2]);
  const curved = sampleSpline(points, Math.min(1, fraction + epsilon * 2), 'position');
  const previous = sampleSpline(points, Math.max(0, fraction - epsilon * 2), 'position');
  const turn = Math.atan2(curved[0] - position[0], curved[2] - position[2])
    - Math.atan2(position[0] - previous[0], position[2] - previous[2]);
  const normalizedTurn = Math.atan2(Math.sin(turn), Math.cos(turn));
  return {
    position,
    yaw: horizontal > .001 ? Math.atan2(delta[0], delta[2]) : 0,
    pitch: Math.atan2(delta[1], Math.max(.001, horizontal)),
    bank: Math.max(-.72, Math.min(.72, normalizedTurn * (guide.kind === 'plane' ? 2.6 : .55))),
    speed: Math.hypot(...delta) / (epsilon * 2),
  };
}

export function searchJourney({ from, destination, destinationOffset, destinationZoom, compact = false }) {
  const midpointY = (from.target[1] + destination[1]) * .5;
  return {
    duration: compact ? 780 : 880,
    route: 'search-through-building',
    stops: [
      { at: 0, ...from },
      { at: .26, target: [compact ? 0 : -3.8, midpointY + .7, compact ? 1.2 : -.8], offset: [compact ? 12 : 10.5, compact ? 10 : 8, compact ? 17 : 13], zoom: compact ? 2.4 : 2.2 },
      { at: .48, target: [-8.35, midpointY, -3.7], offset: [compact ? 7 : 6.4, compact ? 6 : 5.2, compact ? 10 : 8.5], zoom: compact ? 2.7 : 2.35 },
      { at: .72, target: [destination[0], destination[1] + .8, destination[2]], offset: destinationOffset.map(value => value * 1.3), zoom: destinationZoom * .82 },
      { at: 1, target: [...destination], offset: [...destinationOffset], zoom: destinationZoom },
    ],
  };
}

export function konamiProgress(progress, key) {
  if (key === KONAMI_SEQUENCE[progress]) return progress + 1;
  return key === KONAMI_SEQUENCE[0] ? 1 : 0;
}

export function workshopMood(items = []) {
  const tones = new Set(items.map(item => item?.tone));
  if (tones.has('attention')) return 'alert';
  if (tones.has('error')) return 'careful';
  if (tones.has('busy')) return 'watching';
  if (tones.has('ready')) return 'content';
  return 'idle';
}

export function workshopMoodAccent(mood = 'idle') {
  return moodAccents[mood] || moodAccents.idle;
}

export function changedTones(previous, items = []) {
  return items.flatMap((item, index) => {
    const id = item?.project?.id;
    if (!id || !previous.has(id)) return [];
    const before = previous.get(id);
    return before === item.tone ? [] : [{ id, index, before, after: item.tone }];
  });
}

export function effectsAllowed({ visible, hidden, reducedMotion, paused }) {
  return Boolean(visible && !hidden && !reducedMotion && !paused);
}
