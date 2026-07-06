/**
 * Deterministic randomness for the entire simulation.
 *
 * Everything random in Infinite Survival flows through this module. Simulation
 * code must never touch Math.random or wall-clock time — determinism is what
 * makes infinite worlds regenerable, saves tiny, and multiplayer lockstep
 * possible (see docs/ARCHITECTURE.md §3.1).
 */

/** 32-bit integer hash mixer (splitmix32 finalizer). */
export function mix32(h: number): number {
  h = h | 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x21f0aaad) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x735a2d97) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return h >>> 0;
}

export type SeedPart = number | string;

/**
 * Order-sensitive hash of a seed plus namespace parts.
 *
 * `deriveSeed(worldSeed, 'city', cx, cy)` gives every generator its own stable
 * stream: adding new generators never perturbs existing ones.
 */
export function deriveSeed(seed: number, ...parts: SeedPart[]): number {
  let h = mix32(seed >>> 0);
  for (const part of parts) {
    if (typeof part === 'number') {
      // Mix integer and fractional bits so non-integer parts still hash well.
      h = mix32(h ^ mix32(part | 0));
      const frac = part - Math.floor(part);
      if (frac !== 0) h = mix32(h ^ mix32((frac * 0xffffffff) >>> 0));
    } else {
      for (let i = 0; i < part.length; i++) {
        h = mix32(h ^ part.charCodeAt(i));
      }
      h = mix32(h ^ part.length);
    }
  }
  return h >>> 0;
}

/**
 * sfc32 PRNG — fast, high-quality 32-bit generator with a 128-bit state.
 * State is plain numbers, so it serializes trivially.
 */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;
  /** Spare value for gaussian() (Box-Muller produces pairs). */
  private spareGauss: number | null = null;

  constructor(seed: number) {
    // Expand the 32-bit seed into 128 bits of state via splitmix.
    this.a = mix32(seed);
    this.b = mix32(this.a ^ 0x9e3779b9);
    this.c = mix32(this.b ^ 0x85ebca6b);
    this.d = mix32(this.c ^ 0xc2b2ae35);
    for (let i = 0; i < 12; i++) this.nextUint32(); // warm up
  }

  /** Uniform uint32. */
  nextUint32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Uniform float in [0, 1). */
  next(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Uniform integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    if (max < min) [min, max] = [max, min];
    return min + (this.nextUint32() % (max - min + 1));
  }

  /** Uniform float in [min, max). */
  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** True with probability p. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Pick a uniformly random element. Throws on empty input. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick on empty array');
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Pick an index weighted by `weights` (non-negative). */
  weightedIndex(weights: readonly number[]): number {
    let total = 0;
    for (const w of weights) total += Math.max(0, w);
    if (total <= 0) return this.int(0, Math.max(0, weights.length - 1));
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= Math.max(0, weights[i] ?? 0);
      if (r <= 0) return i;
    }
    return weights.length - 1;
  }

  /** Pick an element weighted by weightOf(element). */
  weightedPick<T>(items: readonly T[], weightOf: (item: T) => number): T {
    if (items.length === 0) throw new Error('Rng.weightedPick on empty array');
    return items[this.weightedIndex(items.map(weightOf))] as T;
  }

  /** In-place Fisher–Yates shuffle; returns the same array. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = items[i] as T;
      items[i] = items[j] as T;
      items[j] = tmp;
    }
    return items;
  }

  /** Standard normal via Box-Muller. */
  gaussian(mean = 0, stdDev = 1): number {
    if (this.spareGauss !== null) {
      const g = this.spareGauss;
      this.spareGauss = null;
      return mean + g * stdDev;
    }
    let u = 0;
    let v = 0;
    do {
      u = this.next();
    } while (u <= 1e-12);
    v = this.next();
    const r = Math.sqrt(-2 * Math.log(u));
    this.spareGauss = r * Math.sin(2 * Math.PI * v);
    return mean + r * Math.cos(2 * Math.PI * v) * stdDev;
  }

  /** Derive an independent child generator; the parent stream is not consumed. */
  fork(...parts: SeedPart[]): Rng {
    return new Rng(deriveSeed(this.a >>> 0, 'fork', ...parts));
  }

  /** Serializable internal state. */
  captureState(): [number, number, number, number] {
    return [this.a, this.b, this.c, this.d];
  }

  restoreState(state: [number, number, number, number]): void {
    [this.a, this.b, this.c, this.d] = state;
    this.spareGauss = null;
  }
}
