/**
 * Deterministic geography: elevation, climate, biomes, rivers, fertility,
 * ore, and 3D cave density — all pure functions of tile coordinates and the
 * world seed, memoized in bounded caches. Nothing is precomputed globally;
 * the world is infinite because it is only ever sampled.
 */

import {
  type BiomeId,
  REGION_SIZE,
  regionIdOfCell,
  type RegionId,
} from '../core/domain.js';
import { gridKey } from '../core/math.js';
import { fbm2, fbm3, PerlinNoise, ridged2, warp2 } from '../core/noise.js';
import { deriveSeed, Rng } from '../core/rng.js';
import type { ClimateSample } from '../core/services.js';

const ELEVATION_CACHE_CAP = 400_000;

export class Terrain {
  private readonly continents: PerlinNoise;
  private readonly mountains: PerlinNoise;
  private readonly islands: PerlinNoise;
  private readonly moistureNoise: PerlinNoise;
  private readonly tempNoise: PerlinNoise;
  private readonly oreNoise: PerlinNoise;
  private readonly volcanoNoise: PerlinNoise;
  private readonly caveNoise: PerlinNoise;
  private readonly caveRiverNoise: PerlinNoise;

  private readonly elevationCache = new Map<string, number>();
  /** River tiles keyed by gridKey; filled lazily per source region. */
  private readonly riverTiles = new Map<string, 'river' | 'lake'>();
  private readonly riverRegionsDone = new Set<string>();

  constructor(private readonly seed: number) {
    this.continents = new PerlinNoise(deriveSeed(seed, 'terrain.continents'));
    this.mountains = new PerlinNoise(deriveSeed(seed, 'terrain.mountains'));
    this.islands = new PerlinNoise(deriveSeed(seed, 'terrain.islands'));
    this.moistureNoise = new PerlinNoise(deriveSeed(seed, 'climate.moisture'));
    this.tempNoise = new PerlinNoise(deriveSeed(seed, 'climate.temp'));
    this.oreNoise = new PerlinNoise(deriveSeed(seed, 'ore'));
    this.volcanoNoise = new PerlinNoise(deriveSeed(seed, 'volcano'));
    this.caveNoise = new PerlinNoise(deriveSeed(seed, 'caves'));
    this.caveRiverNoise = new PerlinNoise(deriveSeed(seed, 'caves.rivers'));
  }

  elevationAt(x: number, y: number): number {
    x = Math.floor(x);
    y = Math.floor(y);
    const key = gridKey(x, y);
    const cached = this.elevationCache.get(key);
    if (cached !== undefined) return cached;

    // Continent mass: warped low-frequency fBm biased so ~55% of the world
    // is ocean; mountain belts ride on ridged noise where continents are high.
    const w = warp2(this.continents, x / 2200, y / 2200, 0.55, 0.8);
    const continent = fbm2(this.continents, w.x, w.y, { octaves: 5 });
    const island = fbm2(this.islands, x / 700, y / 700, { octaves: 3 });
    const ridge = ridged2(this.mountains, x / 900, y / 900, { octaves: 4 });

    let elevation = continent * 220 - 28; // base landmass, sea level 0
    elevation += Math.max(0, island - 0.55) * 260; // island arcs in oceans
    if (elevation > -10) {
      const beltMask = Math.max(0, continent + 0.15);
      elevation += ridge * ridge * 900 * Math.min(1, beltMask);
    }
    elevation = Math.max(-80, Math.min(950, elevation));

    if (this.elevationCache.size >= ELEVATION_CACHE_CAP) this.elevationCache.clear();
    this.elevationCache.set(key, elevation);
    return elevation;
  }

  climateAt(x: number, y: number): ClimateSample {
    const elevation = Math.max(0, this.elevationAt(x, y));
    const latitude = Math.abs(y) / 3000; // 0 equator-ish .. 1 polar at |y|=3000
    const temperature =
      30 -
      latitude * 42 -
      elevation * 0.04 +
      fbm2(this.tempNoise, x / 400, y / 400, { octaves: 3 }) * 3;
    const moisture = Math.min(
      1,
      Math.max(
        0,
        0.5 +
          fbm2(this.moistureNoise, x / 600, y / 600, { octaves: 4 }) * 0.45 +
          (this.elevationAt(x, y) < 0 ? 0.2 : 0),
      ),
    );
    return { temperature, moisture };
  }

  /** Ensure river polylines are traced for all regions within 2 of (rx, ry). */
  private ensureRiversAround(x: number, y: number): void {
    const rx = Math.floor(x / REGION_SIZE);
    const ry = Math.floor(y / REGION_SIZE);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        this.traceRegionRivers(rx + dx, ry + dy);
      }
    }
  }

  private traceRegionRivers(rx: number, ry: number): void {
    const key = gridKey(rx, ry);
    if (this.riverRegionsDone.has(key)) return;
    this.riverRegionsDone.add(key);

    const rng = new Rng(deriveSeed(this.seed, 'rivers', rx, ry));
    // Up to 3 spring candidates per region; springs need real altitude.
    for (let i = 0; i < 3; i++) {
      let sx = rx * REGION_SIZE + rng.int(0, REGION_SIZE - 1);
      let sy = ry * REGION_SIZE + rng.int(0, REGION_SIZE - 1);
      if (this.elevationAt(sx, sy) < 260 || !rng.chance(0.6)) continue;

      // Descend the elevation gradient until the sea, a lake, or step cap.
      for (let step = 0; step < 900; step++) {
        this.riverTiles.set(gridKey(sx, sy), 'river');
        const here = this.elevationAt(sx, sy);
        if (here < 0) break; // reached the sea
        let bestX = sx;
        let bestY = sy;
        let bestE = here;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const e = this.elevationAt(sx + dx, sy + dy);
            if (e < bestE) {
              bestE = e;
              bestX = sx + dx;
              bestY = sy + dy;
            }
          }
        }
        if (bestX === sx && bestY === sy) {
          // Local minimum: pool into a small lake.
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              this.riverTiles.set(gridKey(sx + dx, sy + dy), 'lake');
            }
          }
          break;
        }
        sx = bestX;
        sy = bestY;
      }
    }
  }

  /** 'river' | 'lake' | undefined at a tile (lazy, region-traced). */
  waterFeatureAt(x: number, y: number): 'river' | 'lake' | undefined {
    x = Math.floor(x);
    y = Math.floor(y);
    this.ensureRiversAround(x, y);
    return this.riverTiles.get(gridKey(x, y));
  }

  biomeAt(x: number, y: number): BiomeId {
    const elevation = this.elevationAt(x, y);
    if (elevation < -35) return 'deepOcean';
    if (elevation < 0) return 'ocean';

    const feature = this.waterFeatureAt(x, y);
    if (feature === 'river') return 'river';
    if (feature === 'lake') return 'lake';

    if (elevation < 3) return 'beach';

    const { temperature, moisture } = this.climateAt(x, y);
    if (elevation > 520) {
      if (
        elevation > 600 &&
        this.volcanoNoise.noise2(x / 350, y / 350) > 0.72
      ) {
        return 'volcano';
      }
      return temperature < -2 ? 'snowyMountain' : 'mountain';
    }
    if (temperature < -8) return 'snow';
    if (temperature < 0) return 'tundra';
    if (temperature < 7) return 'taiga';
    if (temperature > 22 && moisture < 0.3) return 'desert';
    if (temperature > 20 && moisture > 0.65) return 'jungle';
    if (temperature > 18 && moisture < 0.45) return 'savanna';
    if (moisture > 0.75 && elevation < 40) return 'swamp';
    if (moisture > 0.45) return 'forest';
    return 'plains';
  }

  isWater(x: number, y: number): boolean {
    const biome = this.biomeAt(x, y);
    return biome === 'ocean' || biome === 'deepOcean' || biome === 'river' || biome === 'lake';
  }

  fertilityAt(x: number, y: number): number {
    if (this.isWater(x, y)) return 0;
    const { temperature, moisture } = this.climateAt(x, y);
    const tempFit = 1 - Math.min(1, Math.abs(temperature - 14) / 20);
    let fertility = Math.max(0, moisture * 0.6 + tempFit * 0.4);
    // Floodplain bonus near rivers/lakes.
    for (const r of [2, 5]) {
      if (
        this.waterFeatureAt(x + r, y) ||
        this.waterFeatureAt(x - r, y) ||
        this.waterFeatureAt(x, y + r) ||
        this.waterFeatureAt(x, y - r)
      ) {
        fertility = Math.min(1, fertility + 0.3);
        break;
      }
    }
    const elevation = this.elevationAt(x, y);
    if (elevation > 300) fertility *= Math.max(0, 1 - (elevation - 300) / 300);
    return Math.min(1, fertility);
  }

  oreRichnessAt(x: number, y: number): number {
    const base = ridged2(this.oreNoise, x / 180, y / 180, { octaves: 3 });
    const biome = this.biomeAt(x, y);
    const bonus = biome === 'volcano' ? 0.35 : biome === 'mountain' || biome === 'snowyMountain' ? 0.2 : 0;
    return Math.min(1, base * 0.8 + bonus);
  }

  sampleCaveDensity(x: number, y: number, z: number): number {
    if (z <= 0) return 1; // above ground is not cave space
    // Tubes: ridged 3D noise carves where the field pinches; caverns favored
    // at 10-60m; sinuous underground rivers below ~40m.
    const tube = Math.abs(fbm3(this.caveNoise, x / 60, y / 60, z / 40, { octaves: 3 }));
    const depthWindow = z < 10 ? 0.4 : z <= 60 ? 1 : Math.max(0.3, 1 - (z - 60) / 120);
    let density = tube - 0.16 * depthWindow;
    if (z > 40) {
      const channel = Math.abs(fbm3(this.caveRiverNoise, x / 90, y / 90, z / 70, { octaves: 2 }));
      if (channel < 0.05) density = Math.min(density, -0.4); // underground river
    }
    return density;
  }
}
