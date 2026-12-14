import { metres } from './scale.js';

// Share the same apexes between distance markers and tyre walls.
export function circuitCorners(track) {
  const line = track.centerline;
  const n = line.length;
  // Curvature at each sample, smoothed over a car length or so.
  const look = Math.max(2, Math.round(n / 90));
  const turning = [];
  for (let i = 0; i < n; i += 1) {
    const a = line[(i - look + n) % n];
    const b = line[i];
    const c = line[(i + look) % n];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const cross = abx * bcy - aby * bcx;
    const dot = abx * bcx + aby * bcy;
    turning.push(Math.abs(Math.atan2(cross, dot)));
  }

  // Local maxima of curvature, spaced out so one long corner gets one set.
  const corners = [];
  const apart = Math.round(n / 22);
  for (let i = 0; i < n; i += 1) {
    if (turning[i] < 0.06) continue;
    let peak = true;
    for (let k = -apart; k <= apart; k += 1) {
      if (turning[(i + k + n) % n] > turning[i]) { peak = false; break; }
    }
    if (!peak) continue;
    if (corners.some((c) => Math.min(Math.abs(c - i), n - Math.abs(c - i)) < apart)) continue;
    corners.push(i);
  }

  return corners;
}

export function tyreWalls(track) {
  const line = track.centerline, n = line.length;
  const walls = [];
  for (const i of circuitCorners(track)) {
    const p = line[i], a = line[(i + n - 20) % n], b = line[(i + 20) % n];
    const edge = track.right[i];
    const side = (edge.x - p.x) * (2*p.x - a.x - b.x)
      + (edge.y - p.y) * (2*p.y - a.y - b.y) > 0 ? track.right : track.left;
    // Follow the outside arc beyond the gravel. Skip any segment that
    // would intrude into the runoff of a neighbouring section of track.
    let previous;
    for (let j = -12; j <= 12; j += 6) {
      const k = (i + j + n) % n, c = line[k];
      const scale = 1 + metres(8) / track.half;
      const point = { x: c.x + (side[k].x - c.x)*scale, y: c.y + (side[k].y - c.y)*scale };
      const clear = line.every(q => Math.hypot(q.x-point.x, q.y-point.y) > track.half + metres(6));
      if (previous && clear) walls.push({ a: previous, b: point });
      previous = clear ? point : null;
    }
  }
  return walls;
}
