import { describe, expect, it } from 'vitest';

import type { GameModule } from '../core/module.js';
import { CityDirectoryKey, WorldQueryKey, type WorldQuery } from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import { CityFounded, FoodShortage, SettlementFounded } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { dist } from '../core/math.js';
import { cityModule } from './index.js';

/** Synthetic geography: fertile plains, a river column at x≈200, ocean west of x=-800. */
function stubWorld(fertility = 0.7): GameModule {
  const world: WorldQuery = {
    elevationAt: (x) => (x < -800 ? -30 : 40 + (x % 7)),
    biomeAt: (x, y) => {
      if (x < -800) return 'ocean';
      if (Math.abs(x - 200) < 2 && y > -1000 && y < 1000) return 'river';
      return 'plains';
    },
    isWater: (x) => x < -800,
    climateAt: () => ({ temperature: 15, moisture: 0.6 }),
    fertilityAt: () => fertility,
    oreRichnessAt: (x, y) => (x > 900 && y > 900 ? 0.9 : 0.1),
    sampleCaveDensity: () => 1,
  };
  // Carries the real module id so cityModule's dependsOn: ['world'] resolves.
  return {
    id: 'world',
    init: (ctx) => ctx.services.provide(WorldQueryKey, world),
  };
}

function makeEngine(seed: number, fertility = 0.7): Engine {
  const engine = new Engine({ worldSeed: seed, modules: [stubWorld(fertility), cityModule] });
  engine.init();
  return engine;
}

describe('city founding', () => {
  it('founds a deterministic set of cities with spacing', () => {
    const a = makeEngine(42);
    const b = makeEngine(42);
    const citiesA = a.services.get(CityDirectoryKey).cities();
    const citiesB = b.services.get(CityDirectoryKey).cities();
    expect(citiesA.length).toBeGreaterThanOrEqual(6);
    expect(citiesA.length).toBeLessThanOrEqual(12);
    expect(citiesA.map((c) => [c.name, c.specialization, c.population])).toEqual(
      citiesB.map((c) => [c.name, c.specialization, c.population]),
    );
    for (let i = 0; i < citiesA.length; i++) {
      for (let j = i + 1; j < citiesA.length; j++) {
        expect(dist(citiesA[i]!.location, citiesA[j]!.location)).toBeGreaterThanOrEqual(384);
      }
    }
  });

  it('emits CityFounded and writes pre-history to the chronicle', () => {
    const events: string[] = [];
    const engine = new Engine({ worldSeed: 7, modules: [stubWorld(), cityModule] });
    engine.bus.on(CityFounded, (p) => events.push(p.name));
    engine.init();
    expect(events.length).toBeGreaterThan(0);
    const preHistory = engine.chronicle.all().filter((e) => e.tick < 0);
    expect(preHistory.length).toBeGreaterThan(0);
  });

  it('generates deterministic layouts with districts and buildings', () => {
    const engine = makeEngine(42);
    const dir = engine.services.get(CityDirectoryKey);
    const city = dir.cities().find((c) => !c.ruined)!;
    const buildings1 = dir.buildingsOf(city.id);
    const buildings2 = dir.buildingsOf(city.id);
    expect(buildings1.length).toBeGreaterThan(5);
    expect(buildings1).toEqual(buildings2);
    expect(city.districts.some((d) => d.kind === 'market')).toBe(true);
    expect(city.districts.some((d) => d.kind === 'farmland')).toBe(true);
  });
});

describe('city dynamics', () => {
  it('starves into FoodShortage when the land is barren', () => {
    const engine = makeEngine(42, 0.01);
    const shortages: number[] = [];
    engine.bus.on(FoodShortage, (p) => shortages.push(p.city));
    engine.advanceTicks(TICKS_PER_DAY * 100);
    expect(shortages.length).toBeGreaterThan(0);
  });

  it('grows population in good times', () => {
    const engine = makeEngine(42, 0.9);
    const dir = engine.services.get(CityDirectoryKey);
    const before = dir.cities().filter((c) => !c.ruined).reduce((s, c) => s + c.population, 0);
    engine.advanceTicks(TICKS_PER_DAY * 30);
    const after = dir.cities().filter((c) => !c.ruined).reduce((s, c) => s + c.population, 0);
    expect(after).toBeGreaterThan(before);
  });

  it('registers player settlements via foundSettlement', () => {
    const engine = makeEngine(42);
    const dir = engine.services.get(CityDirectoryKey);
    const founded: string[] = [];
    engine.bus.on(SettlementFounded, (p) => founded.push(p.name));
    const founder = engine.ecs.create();
    const id = dir.foundSettlement('Newhaven', { x: 5000, y: 5000 }, founder);
    engine.bus.flush();
    expect(founded).toEqual(['Newhaven']);
    const city = dir.get(id)!;
    expect(city.playerFounded).toBe(true);
    expect(city.specialization).toBe('frontierTown');
    expect(dir.cityAt({ x: 5000, y: 5000 })?.id).toBe(id);
  });

  it('round-trips through the save serializer', () => {
    const engine = makeEngine(42);
    engine.advanceTicks(TICKS_PER_DAY * 5);
    const save = JSON.parse(JSON.stringify(engine.snapshot()));

    const engine2 = makeEngine(42);
    engine2.restore(save);
    const citiesA = engine.services.get(CityDirectoryKey).cities();
    const citiesB = engine2.services.get(CityDirectoryKey).cities();
    expect(citiesB.map((c) => [c.name, Math.round(c.population), c.stability])).toEqual(
      citiesA.map((c) => [c.name, Math.round(c.population), c.stability]),
    );
  });
});
