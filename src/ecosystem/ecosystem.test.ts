import { describe, expect, it } from 'vitest';

import type { CityId, RegionId } from '../core/domain.js';
import type { GameModule } from '../core/module.js';
import {
  CityDirectoryKey,
  EcosystemQueryKey,
  LodKey,
  WorldQueryKey,
  type CityView,
} from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import { HerdMigration, LivestockRaided, PopulationCollapse } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { AnimalC, ecosystemModule } from './index.js';

const REGION = '0,0' as RegionId;

function stubWorld(): GameModule {
  return {
    id: 'world',
    init: (ctx) => {
      ctx.services.provide(WorldQueryKey, {
        elevationAt: () => 50,
        biomeAt: () => 'forest',
        isWater: () => false,
        climateAt: () => ({ temperature: 12, moisture: 0.6 }),
        fertilityAt: () => 0.7,
        oreRichnessAt: () => 0.2,
        sampleCaveDensity: () => 1,
      });
    },
  };
}

function stubLod(activeRegions: RegionId[]): GameModule {
  return {
    id: 'stub-lod',
    init: (ctx) => {
      ctx.services.provide(LodKey, {
        tierOf: (r) => (activeRegions.includes(r) ? 'active' : 'warm'),
        tierAt: () => 'warm',
        activeRegions: () => activeRegions,
        warmRegions: () => [],
      });
    },
  };
}

function stubCity(city: CityView | null): GameModule {
  return {
    id: 'city',
    init: (ctx) => {
      ctx.services.provide(CityDirectoryKey, {
        cities: () => (city ? [city] : []),
        get: (id) => (city && city.id === id ? city : undefined),
        nearest: () => city ?? undefined,
        cityAt: () => undefined,
        citiesIn: (region) => (city && region === REGION ? [city] : []),
        buildingsOf: () => [],
        adjustPopulation: () => undefined,
        foundSettlement: () => 1 as CityId,
      });
    },
  };
}

function makeEngine(seed = 42, modules: GameModule[] = [stubWorld()]): Engine {
  const engine = new Engine({ worldSeed: seed, modules: [...modules, ecosystemModule] });
  engine.init();
  return engine;
}

describe('regional pools', () => {
  it('seeds deterministically with herbivores outnumbering predators', () => {
    const a = makeEngine(42);
    const b = makeEngine(42);
    const ea = a.services.get(EcosystemQueryKey);
    const eb = b.services.get(EcosystemQueryKey);
    expect(ea.populationOf(REGION, 'deer')).toBe(eb.populationOf(REGION, 'deer'));
    expect(ea.populationOf(REGION, 'deer')).toBeGreaterThan(ea.populationOf(REGION, 'wolf'));
    expect(ea.populationOf(REGION, 'wolf')).toBeGreaterThan(0);
  });

  it('growth is capacity-bounded', () => {
    const engine = makeEngine();
    const eco = engine.services.get(EcosystemQueryKey);
    const start = eco.populationOf(REGION, 'rabbit');
    engine.advanceTicks(TICKS_PER_DAY * 100);
    const end = eco.populationOf(REGION, 'rabbit');
    expect(end).toBeGreaterThan(0);
    expect(end).toBeLessThan(start * 4); // logistic, not exponential
  });

  it('cull returns actual kills and overhunting collapses prey then predators', () => {
    const engine = makeEngine();
    const eco = engine.services.get(EcosystemQueryKey);
    const collapses: { species: string; cause: string }[] = [];
    engine.bus.on(PopulationCollapse, (p) => collapses.push({ species: p.species, cause: p.cause }));

    const wolvesBefore = eco.populationOf(REGION, 'wolf');
    // Hunt the region's herbivores to the bone, repeatedly.
    for (let day = 0; day < 120; day++) {
      for (const prey of ['deer', 'rabbit', 'boar', 'elk'] as const) {
        eco.cull(REGION, prey, 200, 'test');
      }
      engine.advanceTicks(TICKS_PER_DAY);
    }
    const killed = eco.cull(REGION, 'deer', 10_000, 'test');
    expect(killed).toBeLessThanOrEqual(10_000);
    expect(eco.populationOf(REGION, 'deer')).toBe(0);
    expect(collapses.some((c) => c.cause === 'overhunting')).toBe(true);
    expect(eco.populationOf(REGION, 'wolf')).toBeLessThan(wolvesBefore);
    expect(eco.depletionOf(REGION)).toBeGreaterThan(0.6);
  });

  it('depleted pools emigrate to neighboring regions', () => {
    const engine = makeEngine();
    const eco = engine.services.get(EcosystemQueryKey);
    const migrations: string[] = [];
    engine.bus.on(HerdMigration, (p) => migrations.push(`${p.species}:${p.from}->${p.to}`));
    eco.populationOf('1,0' as RegionId, 'deer'); // materialize a neighbor
    eco.cull(REGION, 'deer', Math.floor(eco.populationOf(REGION, 'deer') * 0.95), 'test');
    engine.advanceTicks(TICKS_PER_DAY * 20);
    expect(migrations.length).toBeGreaterThan(0);
  });
});

describe('livestock raids', () => {
  it('hungry predators raid city flocks when the wild is depleted', () => {
    const city: CityView = {
      id: 9 as CityId,
      name: 'Sheepfold',
      location: { x: 256, y: 256 },
      region: REGION,
      specialization: 'farmingTown',
      population: 3000,
      wealth: 100,
      foodReserveDays: 50,
      stability: 0.8,
      foundedTick: 0,
      ruined: false,
      playerFounded: false,
      districts: [],
      radius: 60,
    };
    const engine = makeEngine(42, [stubWorld(), stubCity(city)]);
    const eco = engine.services.get(EcosystemQueryKey);
    const raids: string[] = [];
    engine.bus.on(LivestockRaided, (p) => raids.push(p.predator));

    // Empty the wild larder so predators must turn to the flocks.
    for (let day = 0; day < 60; day++) {
      for (const prey of ['deer', 'rabbit', 'boar', 'elk', 'wildGoat'] as const) {
        eco.cull(REGION, prey, 500, 'test');
      }
      engine.advanceTicks(TICKS_PER_DAY);
      if (raids.length > 0) break;
    }
    expect(raids.length).toBeGreaterThan(0);
  });
});

describe('concrete agents', () => {
  it('expands pool members into entities in active regions and folds on demotion', () => {
    const active: RegionId[] = [REGION];
    const engine = makeEngine(42, [stubWorld(), stubLod(active)]);
    engine.services.get(EcosystemQueryKey).populationOf(REGION, 'deer');
    engine.advanceTicks(61);
    const agents = [...engine.ecs.pairs(AnimalC)];
    expect(agents.length).toBeGreaterThan(0);
    expect(agents.every(([, tag]) => tag.region === REGION)).toBe(true);

    active.length = 0; // demote the region
    engine.advanceTicks(61);
    expect([...engine.ecs.pairs(AnimalC)].length).toBe(0);
  });

  it('round-trips pools through the save serializer', () => {
    const engine = makeEngine();
    const eco = engine.services.get(EcosystemQueryKey);
    eco.cull(REGION, 'deer', 25, 'test');
    engine.advanceTicks(TICKS_PER_DAY * 3);
    const save = JSON.parse(JSON.stringify(engine.snapshot()));

    const engine2 = makeEngine();
    engine2.restore(save);
    const eco2 = engine2.services.get(EcosystemQueryKey);
    expect(eco2.populationOf(REGION, 'deer')).toBe(eco.populationOf(REGION, 'deer'));
    expect(eco2.populationOf(REGION, 'wolf')).toBe(eco.populationOf(REGION, 'wolf'));
  });
});
