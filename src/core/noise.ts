/**
 * Seeded gradient noise (classic Perlin, 2D and 3D) plus the fractal
 * combinators world generation is built from. Zero dependencies, fully
 * deterministic for a given seed.
 */

import { Rng } from './rng.js';

// Unit-length gradients keep the theoretical output bound at ±sqrt(N)/2,
// so the normalization factors below map exactly into [-1, 1].
const D = Math.SQRT1_2;
const GRAD2: readonly (readonly [number, number])[] = [
  [D, D], [-D, D], [D, -D], [-D, -D],
  [1, 0], [-1, 0], [0, 1], [0, -1],
];

const GRAD3: readonly (readonly [number, number, number])[] = [
  [D, D, 0], [-D, D, 0], [D, -D, 0], [-D, -D, 0],
  [D, 0, D], [-D, 0, D], [D, 0, -D], [-D, 0, -D],
  [0, D, D], [0, -D, D], [0, D, -D], [0, -D, -D],
];

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class PerlinNoise {
  private readonly perm: Uint8Array;

  constructor(seed: number) {
    const rng = new Rng(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = rng.int(0, i);
      const tmp = p[i] as number;
      p[i] = p[j] as number;
      p[j] = tmp;
    }
    this.perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255] as number;
  }

  private hash2(x: number, y: number): number {
    return this.perm[((this.perm[x & 255] as number) + y) & 511] as number;
  }

  private hash3(x: number, y: number, z: number): number {
    return this.perm[
      (((this.perm[((this.perm[x & 255] as number) + y) & 511] as number) + z) & 511)
    ] as number;
  }

  /** 2D Perlin noise in [-1, 1]. */
  noise2(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = fade(xf);
    const v = fade(yf);

    const dot = (gx: number, gy: number, dx: number, dy: number): number => {
      const g = GRAD2[this.hash2(gx, gy) & 7] as readonly [number, number];
      return g[0] * dx + g[1] * dy;
    };

    const n00 = dot(xi, yi, xf, yf);
    const n10 = dot(xi + 1, yi, xf - 1, yf);
    const n01 = dot(xi, yi + 1, xf, yf - 1);
    const n11 = dot(xi + 1, yi + 1, xf - 1, yf - 1);

    // Normalize: 2D Perlin with these gradients spans roughly ±sqrt(2)/2·1.5.
    return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * 1.4142;
  }

  /** 3D Perlin noise in [-1, 1]. */
  noise3(x: number, y: number, z: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = x - xi;
    const yf = y - yi;
    const zf = z - zi;
    const u = fade(xf);
    const v = fade(yf);
    const w = fade(zf);

    const dot = (gx: number, gy: number, gz: number, dx: number, dy: number, dz: number): number => {
      const g = GRAD3[this.hash3(gx, gy, gz) % 12] as readonly [number, number, number];
      return g[0] * dx + g[1] * dy + g[2] * dz;
    };

    const n000 = dot(xi, yi, zi, xf, yf, zf);
    const n100 = dot(xi + 1, yi, zi, xf - 1, yf, zf);
    const n010 = dot(xi, yi + 1, zi, xf, yf - 1, zf);
    const n110 = dot(xi + 1, yi + 1, zi, xf - 1, yf - 1, zf);
    const n001 = dot(xi, yi, zi + 1, xf, yf, zf - 1);
    const n101 = dot(xi + 1, yi, zi + 1, xf - 1, yf, zf - 1);
    const n011 = dot(xi, yi + 1, zi + 1, xf, yf - 1, zf - 1);
    const n111 = dot(xi + 1, yi + 1, zi + 1, xf - 1, yf - 1, zf - 1);

    return (
      lerp(
        lerp(lerp(n000, n100, u), lerp(n010, n110, u), v),
        lerp(lerp(n001, n101, u), lerp(n011, n111, u), v),
        w,
      ) * 1.1547
    );
  }
}

export interface FbmOptions {
  octaves?: number;
  /** Amplitude falloff per octave (0..1). */
  persistence?: number;
  /** Frequency multiplier per octave. */
  lacunarity?: number;
  frequency?: number;
}

/** Fractal Brownian motion over 2D Perlin, output roughly in [-1, 1]. */
export function fbm2(noise: PerlinNoise, x: number, y: number, opts: FbmOptions = {}): number {
  const { octaves = 5, persistence = 0.5, lacunarity = 2, frequency = 1 } = opts;
  let amp = 1;
  let freq = frequency;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise.noise2(x * freq, y * freq) * amp;
    norm += amp;
    amp *= persistence;
    freq *= lacunarity;
  }
  return sum / norm;
}

/** Fractal Brownian motion over 3D Perlin, output roughly in [-1, 1]. */
export function fbm3(
  noise: PerlinNoise,
  x: number,
  y: number,
  z: number,
  opts: FbmOptions = {},
): number {
  const { octaves = 4, persistence = 0.5, lacunarity = 2, frequency = 1 } = opts;
  let amp = 1;
  let freq = frequency;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise.noise3(x * freq, y * freq, z * freq) * amp;
    norm += amp;
    amp *= persistence;
    freq *= lacunarity;
  }
  return sum / norm;
}

/** Ridged multifractal — sharp mountain crests. Output in [0, 1]. */
export function ridged2(noise: PerlinNoise, x: number, y: number, opts: FbmOptions = {}): number {
  const { octaves = 4, persistence = 0.5, lacunarity = 2, frequency = 1 } = opts;
  let amp = 0.5;
  let freq = frequency;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise.noise2(x * freq, y * freq));
    sum += n * n * amp;
    norm += amp;
    amp *= persistence;
    freq *= lacunarity;
  }
  return sum / norm;
}

/**
 * Domain warp: offsets sample coordinates by another noise field, turning
 * blobs into organic coastlines and swirled biome borders.
 */
export function warp2(
  noise: PerlinNoise,
  x: number,
  y: number,
  strength: number,
  frequency = 1,
): { x: number; y: number } {
  const dx = noise.noise2(x * frequency + 31.7, y * frequency + 11.3);
  const dy = noise.noise2(x * frequency - 74.1, y * frequency + 57.9);
  return { x: x + dx * strength, y: y + dy * strength };
}
