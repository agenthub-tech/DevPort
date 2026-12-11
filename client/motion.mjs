const MAX_SCENE_PIXELS = 2_400_000;
const MAX_PIXEL_RATIO = 1.5;

export function scenePixelRatio(width, height, deviceRatio) {
  const nativeRatio = Math.max(.5, deviceRatio || 1);
  const affordableRatio = Math.sqrt(MAX_SCENE_PIXELS / Math.max(1, width * height));
  return Math.min(nativeRatio, MAX_PIXEL_RATIO, affordableRatio);
}

export function shouldAnimateCamera({ visible, hidden, immediate, unchanged, reducedMotion }) {
  return Boolean(visible && !hidden && !immediate && !unchanged && !reducedMotion);
}

export function mobileMotion(now = 0, count = 3) {
  const seconds = Math.max(0, Number(now) || 0) / 1000;
  const arms = Math.max(1, Math.round(Number(count) || 1));
  const gustWave = Math.max(0, Math.sin(seconds * .135 + .55));
  const breeze = 1 + gustWave * gustWave * .04;
  return {
    yaw: Math.sin(seconds * .087 + .4) * .58 + Math.sin(seconds * .19 + 1.1) * .07,
    tiltX: Math.sin(seconds * .17 + 1.4) * .023,
    tiltZ: Math.cos(seconds * .14 + .2) * .028,
    swayX: Math.sin(seconds * .11 + .3) * .08,
    swayY: Math.sin(seconds * .41 + 1.2) * .025,
    swayZ: Math.cos(seconds * .095 + .9) * .06,
    arms: Array.from({ length: arms }, (_, index) => {
      const phase = index * Math.PI * 2 / arms + .24;
      const orbit = seconds * (.34 + index * .012) + phase * 1.35;
      const orbitX = .37 + index * .014;
      const orbitZ = .31 + index * .012;
      const eddy = seconds * (.73 + index * .025) + phase * .8;
      return {
        driftX: (Math.cos(orbit) * orbitX + Math.sin(eddy) * .022) * breeze,
        driftY: (Math.sin(seconds * .47 + phase * 1.7) * .075 + Math.sin(seconds * .81 + phase * .55) * .022) * breeze,
        driftZ: (Math.sin(orbit) * orbitZ + Math.cos(eddy * .86) * .018) * breeze,
        planePitch: Math.sin(seconds * .59 + phase * 1.3) * .1,
        planeYaw: Math.atan2(-Math.sin(orbit) * orbitX, Math.cos(orbit) * orbitZ) + Math.sin(eddy) * .055,
        planeRoll: Math.cos(orbit) * .18 + Math.sin(eddy * .7) * .035,
      };
    }),
  };
}

export function cameraJourney(from, to) {
  const distance = Math.hypot(...to.target.map((value, index) => value - from.target[index]));
  const betweenSurfaces = from.zoom > 3 && to.zoom > 3;
  if (betweenSurfaces && distance > 2.5) {
    const travelOffset = [12, 13, 18];
    const travelZoom = Math.min(2.2, from.zoom, to.zoom);
    return { duration: 1250, route: 'depart-travel-arrive', stops: [
      { at: 0, ...from },
      { at: .28, target: from.target, offset: travelOffset, zoom: travelZoom },
      { at: .68, target: to.target, offset: travelOffset, zoom: travelZoom },
      { at: 1, ...to },
    ] };
  }
  const stops = [{ at: 0, ...from }];
  if (betweenSurfaces) stops.push({ at: .5, target: from.target.map((value, index) => (value + to.target[index]) / 2), offset: [1.2, 2.4, 3], zoom: Math.min(from.zoom, to.zoom) * .48 });
  stops.push({ at: 1, ...to });
  return { duration: 900, route: betweenSurfaces ? 'local-arc' : 'approach', stops };
}

function splineValues(stops, field) {
  return stops.map(stop => Array.isArray(stop[field]) ? stop[field] : [stop[field]]);
}

function splineTangent(stops, values, index) {
  const previous = Math.max(0, index - 1);
  const next = Math.min(stops.length - 1, index + 1);
  const span = Math.max(1e-9, stops[next].at - stops[previous].at);
  return values[index].map((value, axis) => (values[next][axis] - values[previous][axis]) / span);
}

function hermite(from, to, fromTangent, toTangent, span, local) {
  const squared = local * local;
  const cubed = squared * local;
  const fromBasis = 2 * cubed - 3 * squared + 1;
  const fromTangentBasis = cubed - 2 * squared + local;
  const toBasis = -2 * cubed + 3 * squared;
  const toTangentBasis = cubed - squared;
  return from.map((value, axis) => value * fromBasis
    + fromTangent[axis] * span * fromTangentBasis
    + to[axis] * toBasis
    + toTangent[axis] * span * toTangentBasis);
}

export function sampleSpline(stops, progress, field) {
  const fraction = Math.max(0, Math.min(1, Number(progress) || 0));
  if (!stops?.length) return [];
  if (fraction === 0 || stops.length === 1) {
    const value = stops[0][field];
    return Array.isArray(value) ? [...value] : [value];
  }
  if (fraction === 1) {
    const value = stops.at(-1)[field];
    return Array.isArray(value) ? [...value] : [value];
  }
  const endIndex = Math.max(1, stops.findIndex(stop => stop.at >= fraction));
  const from = stops[endIndex - 1];
  const to = stops[endIndex];
  const values = stops.map(stop => Array.isArray(stop[field]) ? stop[field] : [stop[field]]);
  const span = to.at - from.at;
  const local = span > 0 ? (fraction - from.at) / span : 0;
  return hermite(
    values[endIndex - 1], values[endIndex],
    splineTangent(stops, values, endIndex - 1), splineTangent(stops, values, endIndex),
    span, local,
  );
}

export function sampleCameraJourney(journey, progress) {
  const fraction = Math.max(0, Math.min(1, progress));
  if (fraction === 0 || fraction === 1) {
    const endpoint = fraction === 0 ? journey.stops[0] : journey.stops.at(-1);
    return { target: [...endpoint.target], offset: [...endpoint.offset], zoom: endpoint.zoom };
  }
  const target = sampleSpline(journey.stops, fraction, 'target');
  const offset = sampleSpline(journey.stops, fraction, 'offset');
  const logarithmic = journey.stops.map(stop => ({ at: stop.at, zoom: Math.log(Math.max(1e-4, stop.zoom)) }));
  const logZoom = sampleSpline(logarithmic, fraction, 'zoom')[0];
  return { target, offset, zoom: Math.exp(logZoom) };
}

export function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((first, second) => first - second);
  return Number(sorted[Math.floor((sorted.length - 1) * fraction)].toFixed(2));
}

export function motionSummary(sample) {
  return {
    destination: sample.destination,
    route: sample.route,
    startZoom: sample.startZoom,
    minimumZoom: sample.minimumZoom,
    finalZoom: sample.finalZoom,
    frames: sample.cpu.length,
    elapsedMs: Number((sample.finished - sample.started).toFixed(2)),
    firstFrameDelayMs: Number((sample.firstFrame - sample.started).toFixed(2)),
    frameMeanMs: sample.intervals.length ? Number((sample.intervals.reduce((total, interval) => total + interval, 0) / sample.intervals.length).toFixed(2)) : null,
    frameMedianMs: percentile(sample.intervals, .5),
    frameP95Ms: percentile(sample.intervals, .95),
    cpuP95Ms: percentile(sample.cpu, .95),
    framesOver50Ms: sample.intervals.filter(interval => interval > 50).length,
  };
}

export function motionOverview(samples) {
  const valid = samples.filter(sample => sample.frames > 1 && Number.isFinite(sample.frameMeanMs) && sample.frameMeanMs > 0 && Number.isFinite(sample.frameP95Ms));
  const intervals = valid.reduce((total, sample) => total + sample.frames - 1, 0);
  const elapsed = valid.reduce((total, sample) => total + (sample.frames - 1) * sample.frameMeanMs, 0);
  return {
    segments: valid.length,
    fps: intervals ? Number((intervals * 1000 / elapsed).toFixed(1)) : null,
    worstSegmentP95Ms: valid.length ? Math.max(...valid.map(sample => sample.frameP95Ms)) : null,
  };
}
