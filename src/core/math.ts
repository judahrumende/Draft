/** Small math/geometry toolkit shared by all modules. */

import { Rng } from './rng.js';

export interface Vec2 {
  x: number;
  y: number;
}

export function vec2(x: number, y: number): Vec2 {
  return { x, y };
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dist2(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.sqrt(dist2(a, b));
}

export function manhattan(a: Vec2, b: Vec2): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Move `from` toward `to` by at most `maxStep`, returning the new position. */
export function stepToward(from: Vec2, to: Vec2, maxStep: number): Vec2 {
  const d = dist(from, to);
  if (d <= maxStep || d === 0) return { x: to.x, y: to.y };
  const t = maxStep / d;
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

/** Deterministic string key for an integer grid cell. */
export function gridKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function parseGridKey(key: string): Vec2 {
  const idx = key.indexOf(',');
  return { x: Number(key.slice(0, idx)), y: Number(key.slice(idx + 1)) };
}

/**
 * Poisson-disk sampling (Bridson) inside [0,w)×[0,h): random-looking points
 * with no two closer than `minDist`. Deterministic for a given Rng.
 */
export function poissonDisk(rng: Rng, w: number, h: number, minDist: number, tries = 20): Vec2[] {
  const cell = minDist / Math.SQRT2;
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const grid: (Vec2 | null)[] = new Array(gw * gh).fill(null);
  const points: Vec2[] = [];
  const active: Vec2[] = [];

  const gridIndex = (p: Vec2) => Math.floor(p.x / cell) + Math.floor(p.y / cell) * gw;

  const fits = (p: Vec2): boolean => {
    if (p.x < 0 || p.y < 0 || p.x >= w || p.y >= h) return false;
    const gx = Math.floor(p.x / cell);
    const gy = Math.floor(p.y / cell);
    for (let yy = Math.max(0, gy - 2); yy <= Math.min(gh - 1, gy + 2); yy++) {
      for (let xx = Math.max(0, gx - 2); xx <= Math.min(gw - 1, gx + 2); xx++) {
        const q = grid[xx + yy * gw];
        if (q && dist2(p, q) < minDist * minDist) return false;
      }
    }
    return true;
  };

  const emit = (p: Vec2) => {
    points.push(p);
    active.push(p);
    grid[gridIndex(p)] = p;
  };

  emit({ x: rng.float(0, w), y: rng.float(0, h) });

  while (active.length > 0) {
    const idx = rng.int(0, active.length - 1);
    const origin = active[idx] as Vec2;
    let placed = false;
    for (let i = 0; i < tries; i++) {
      const angle = rng.float(0, Math.PI * 2);
      const radius = rng.float(minDist, minDist * 2);
      const candidate = {
        x: origin.x + Math.cos(angle) * radius,
        y: origin.y + Math.sin(angle) * radius,
      };
      if (fits(candidate)) {
        emit(candidate);
        placed = true;
        break;
      }
    }
    if (!placed) {
      active[idx] = active[active.length - 1] as Vec2;
      active.pop();
    }
  }
  return points;
}

/**
 * Bresenham line between integer tiles, inclusive of both endpoints.
 * Used for road tracing, line-of-sight, and river carving.
 */
export function lineTiles(x0: number, y0: number, x1: number, y1: number): Vec2[] {
  const tiles: Vec2[] = [];
  let x = Math.round(x0);
  let y = Math.round(y0);
  const tx = Math.round(x1);
  const ty = Math.round(y1);
  const dx = Math.abs(tx - x);
  const dy = -Math.abs(ty - y);
  const sx = x < tx ? 1 : -1;
  const sy = y < ty ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    tiles.push({ x, y });
    if (x === tx && y === ty) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return tiles;
}
