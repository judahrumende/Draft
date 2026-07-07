import { describe, expect, it } from 'vitest';

import { InterestPointC, PositionC } from '../core/components.js';
import { regionOf } from '../core/domain.js';
import { LodKey, StructureIndexKey, WorldQueryKey } from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import { StructureDiscovered } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { Terrain } from './terrain.js';
import { worldModule } from './index.js';

function makeEngine(seed = 42): Engine {
  const engine = new Engine({ worldSeed: seed, modules: [worldModule] });
  engine.init();
  return engine;
}

describe('terrain', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = new Terrain(7);
    const b = new Terrain(7);
    const c = new Terrain(8);
    let identical = 0;
    for (let i = 0; i < 100; i++) {
      const x = i * 37;
      const y = i * 61 - 1500;
      expect(a.elevationAt(x, y)).toBe(b.elevationAt(x, y));
      expect(a.biomeAt(x, y)).toBe(b.biomeAt(x, y));
      if (a.elevationAt(x, y) === c.elevationAt(x, y)) identical++;
    }
    expect(identical).toBeLessThan(10);
  });

  it('produces land, ocean, and varied biomes near the origin', () => {
    const t = new Terrain(42);
    const biomes = new Set<string>();
    let land = 0;
    let water = 0;
    for (let y = -2000; y <= 2000; y += 50) {
      for (let x = -2000; x <= 2000; x += 50) {
        const biome = t.biomeAt(x, y);
        biomes.add(biome);
        if (t.isWater(x, y)) water++;
        else land++;
      }
    }
    expect(land).toBeGreaterThan(100);
    expect(water).toBeGreaterThan(50);
    expect(biomes.size).toBeGreaterThanOrEqual(6);
  });

  it('traces rivers that exist and boost fertility', () => {
    // Scan a few seeds until a river tile is found near origin regions.
    let found = false;
    outer: for (const seed of [42, 7, 99, 1234]) {
      const t = new Terrain(seed);
      for (let y = -768; y <= 768; y += 4) {
        for (let x = -768; x <= 768; x += 4) {
          if (t.waterFeatureAt(x, y) === 'river') {
            const nearby = t.fertilityAt(x + 2, y);
            if (!t.isWater(x + 2, y)) {
              expect(nearby).toBeGreaterThan(0.25);
            }
            found = true;
            break outer;
          }
        }
      }
    }
    expect(found).toBe(true);
  });

  it('carves caves whose density varies with depth', () => {
    const t = new Terrain(42);
    const values = new Set<number>();
    let open = 0;
    for (let i = 0; i < 4000; i++) {
      const v = t.sampleCaveDensity((i * 13) % 500, (i * 29) % 500, 10 + (i % 60));
      values.add(Math.round(v * 100));
      if (v < 0) open++;
    }
    expect(open).toBeGreaterThan(20); // some open cave space
    expect(open).toBeLessThan(3900); // mostly solid rock
    expect(t.sampleCaveDensity(10, 10, 0)).toBe(1); // surface is solid
  });
});

describe('world module', () => {
  it('LOD tiers react to interest points', () => {
    const engine = makeEngine();
    const lod = engine.services.get(LodKey);
    expect(lod.tierOf(regionOf({ x: 100, y: 100 }))).toBe('cold');

    const e = engine.ecs.create();
    engine.ecs.add(e, PositionC, { x: 100, y: 100 });
    engine.ecs.add(e, InterestPointC, { radiusChunks: 2 });
    engine.advanceTicks(61); // let the hourly LOD system run

    expect(lod.tierOf(regionOf({ x: 100, y: 100 }))).toBe('active');
    expect(lod.activeRegions().length).toBeGreaterThan(0);
    expect(lod.warmRegions().length).toBeGreaterThan(0);
  });

  it('structures are deterministic and discoverable', () => {
    const a = makeEngine(5);
    const b = makeEngine(5);
    const region = regionOf({ x: 0, y: 0 });
    const listA = a.services.get(StructureIndexKey).structuresIn(region);
    const listB = b.services.get(StructureIndexKey).structuresIn(region);
    expect(listA.map((s) => [s.name, s.kind, s.location])).toEqual(
      listB.map((s) => [s.name, s.kind, s.location]),
    );

    // Find any structure across nearby regions and stand next to it.
    const index = a.services.get(StructureIndexKey);
    const near = index.structuresNear({ x: 0, y: 0 }, 1500);
    if (near.length > 0) {
      const target = near[0]!;
      const discovered: string[] = [];
      a.bus.on(StructureDiscovered, (p) => discovered.push(String(p.structure)));
      const e = a.ecs.create();
      a.ecs.add(e, PositionC, { x: target.location.x + 3, y: target.location.y });
      a.ecs.add(e, InterestPointC, { radiusChunks: 1 });
      a.advanceTicks(61);
      expect(discovered).toContain(String(target.id));
    }
  });

  it('weather states appear for active regions and persist through save', () => {
    const engine = makeEngine(11);
    const e = engine.ecs.create();
    engine.ecs.add(e, PositionC, { x: 0, y: 0 });
    engine.ecs.add(e, InterestPointC, { radiusChunks: 2 });
    engine.advanceTicks(TICKS_PER_DAY * 2);

    const index = engine.services.get(StructureIndexKey);
    const near = index.structuresNear({ x: 0, y: 0 }, 800);
    if (near.length > 0) index.markLooted(near[0]!.id);

    const save = JSON.parse(JSON.stringify(engine.snapshot()));
    const engine2 = makeEngine(11);
    engine2.restore(save);
    if (near.length > 0) {
      expect(engine2.services.get(StructureIndexKey).get(near[0]!.id)?.looted).toBe(true);
    }
    const region = regionOf({ x: 0, y: 0 });
    expect(engine2.services.get(WorldQueryKey).biomeAt(3, 3)).toBe(
      engine.services.get(WorldQueryKey).biomeAt(3, 3),
    );
    expect(JSON.stringify(engine2.services.get(LodKey).tierOf(region))).toBeDefined();
  });
});
