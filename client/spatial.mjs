export const deskPositions = [[-5.35, .8], [-.7, .8], [3.95, .8], [-5.35, 4.15], [-.7, 4.15], [3.95, 4.15]];

export const workshopFloors = Object.freeze({
  baseHeight: 5.56,
  firstUpper: 6.08,
  spacing: 3.42,
  width: 18.2,
  depth: 13.2,
});

export function workshopLevel(zone = 1) {
  const level = Math.max(1, Math.round(zone));
  const y = level === 1 ? 0 : workshopFloors.firstUpper + (level - 2) * workshopFloors.spacing;
  return { level, y, height: level === 1 ? workshopFloors.baseHeight : workshopFloors.spacing, theme: (level - 1) % 6 };
}

export function surfacePlacement(kind, index = 0, compact = false) {
  const [horizontal, depth] = deskPositions[index] || deskPositions[0];
  const placements = {
    monitor: { center: [horizontal - .18, compact ? 2.67 : 1.87, depth - .263], size: compact ? [1.74, 2.65] : [1.74, 1.05], offset: [0, .025, .8] },
    reception: { center: [7.15, 1.83, .21], size: compact ? [1.75, 2.62] : [1.75, 1.1], offset: [0, .025, .9] },
    navigation: { center: [.5, 2.1, -6.24], size: [2.65, 1.85], offset: [0, .025, 1] },
    installation: { center: [7.15, 1.105, 1.22], size: [.85, 1.1], offset: [0, 1.5, .03], horizontal: true },
  };
  return placements[kind] || placements.reception;
}

export function fitSurface(size, viewportWidth, viewportHeight) {
  const availableWidth = Math.max(120, Math.min(1280, viewportWidth - (viewportWidth < 600 ? 36 : 120)));
  const availableHeight = Math.max(100, viewportHeight - 160);
  const scale = Math.min(availableWidth / size[0], availableHeight / size[1]);
  return { width: Math.round(size[0] * scale), height: Math.round(size[1] * scale), scale };
}
