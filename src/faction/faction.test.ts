import { describe, expect, it } from 'vitest';

import type { CityId, FactionId, NpcId } from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import type { GameModule } from '../core/module.js';
import {
  CityDirectoryKey,
  FactionDirectoryKey,
  NpcDirectoryKey,
  type CityView,
  type NpcView,
} from '../core/services.js';
import { TICKS_PER_YEAR } from '../core/time.js';
import { BattleFought, CityChangedHands, FactionFormed, WarDeclared } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { factionModule } from './index.js';

function makeCity(id: number, name: string, x: number, pop: number, ruined = false): CityView {
  return {
    id: id as CityId,
    name,
    location: { x, y: 0 },
    region: '0,0' as never,
    specialization: 'farmingTown',
    population: pop,
    wealth: 1000,
    foodReserveDays: 50,
    stability: 0.8,
    foundedTick: 0,
    ruined,
    playerFounded: false,
    districts: [],
    radius: 60,
  };
}

// Cluster of 3 in the west, 2 in the east, plus a ruin.
const CITIES = [
  makeCity(1, 'Westgate', 0, 9000),
  makeCity(2, 'Westmill', 400, 3000),
  makeCity(3, 'Westwood', 700, 2500),
  makeCity(4, 'Eastharbor', 3000, 7000),
  makeCity(5, 'Eastfen', 3400, 2000),
  makeCity(6, 'Oldfall', 1800, 0, true),
];

function stubs(cities: CityView[]): GameModule[] {
  const factionByCity = new Map<CityId, FactionId>();
  const cityStub: GameModule = {
    id: 'city',
    init: (ctx) => {
      ctx.services.provide(CityDirectoryKey, {
        cities: () => cities.map((c) => ({ ...c, faction: factionByCity.get(c.id) })),
        get: (id) => {
          const c = cities.find((v) => v.id === id);
          return c ? { ...c, faction: factionByCity.get(c.id) } : undefined;
        },
        nearest: () => cities[0],
        cityAt: () => undefined,
        citiesIn: () => [],
        buildingsOf: () => [],
        adjustPopulation: (id, delta) => {
          const c = cities.find((v) => v.id === id);
          if (c) c.population = Math.max(0, c.population + delta);
        },
        foundSettlement: () => 999 as CityId,
      });
      ctx.bus.on(CityChangedHands, (p) => factionByCity.set(p.city, p.to));
    },
  };
  const npcStub: GameModule = {
    id: 'npc',
    init: (ctx) => {
      const npc = (id: number, city: CityId): NpcView => ({
        id: id as NpcId,
        entity: 0 as Entity,
        name: `Notable${id}`,
        age: 40,
        occupation: 'noble',
        home: city,
        alive: true,
        notable: true,
        dispositionToward: () => 0,
      });
      ctx.services.provide(NpcDirectoryKey, {
        get: (id) => npc(id as number, 1 as CityId),
        byEntity: () => undefined,
        notablesOf: (city) => [npc((city as number) * 10, city)],
        activeIn: () => [],
        markNotable: () => undefined,
      });
    },
  };
  return [cityStub, npcStub];
}

function makeEngine(seed = 42): Engine {
  const engine = new Engine({
    worldSeed: seed,
    modules: [...stubs(CITIES.map((c) => ({ ...c }))), factionModule],
  });
  engine.init();
  return engine;
}

describe('faction founding', () => {
  it('clusters cities into factions deterministically and claims every city', () => {
    const changed: number[] = [];
    const formed: string[] = [];
    const engine = new Engine({ worldSeed: 42, modules: [...stubs(CITIES.map((c) => ({ ...c }))), factionModule] });
    engine.bus.on(CityChangedHands, (p) => changed.push(p.city));
    engine.bus.on(FactionFormed, (p) => formed.push(p.name));
    engine.init();

    const dir = engine.services.get(FactionDirectoryKey);
    const real = dir.factions().filter((f) => f.kind !== 'banditClan');
    expect(real).toHaveLength(2);
    expect(changed.sort()).toEqual([1, 2, 3, 4, 5]);
    expect(dir.factionOf(1 as CityId)).toBe(dir.factionOf(2 as CityId));
    expect(dir.factionOf(1 as CityId)).not.toBe(dir.factionOf(4 as CityId));

    const engine2 = makeEngine(42);
    const real2 = engine2.services.get(FactionDirectoryKey).factions().filter((f) => f.kind !== 'banditClan');
    expect(real2.map((f) => [f.name, f.cities])).toEqual(real.map((f) => [f.name, f.cities]));
  });

  it('writes pre-history with negative ticks and causal links', () => {
    const engine = makeEngine();
    const preHistory = engine.chronicle.all().filter((e) => e.tick < 0);
    expect(preHistory.length).toBeGreaterThanOrEqual(4);
    expect(preHistory.some((e) => e.causeId !== undefined)).toBe(true);
    expect(preHistory.some((e) => e.type === 'history:legend')).toBe(true);
  });
});

describe('living politics', () => {
  it('keeps stances symmetric and treasuries finite over many seasons', () => {
    const engine = makeEngine();
    engine.advanceTicks(TICKS_PER_YEAR * 3);
    const dir = engine.services.get(FactionDirectoryKey);
    const factions = dir.factions();
    for (const a of factions) {
      expect(Number.isFinite(a.treasury)).toBe(true);
      expect(a.treasury).toBeGreaterThanOrEqual(0);
      expect(a.might).toBeGreaterThanOrEqual(0);
      for (const b of factions) {
        expect(dir.stance(a.id, b.id)).toBe(dir.stance(b.id, a.id));
      }
    }
  }, 60_000);

  it('wars break out and produce battles across enough years', () => {
    // Across several seeds, at least one war with battles should occur.
    let sawWar = false;
    let sawBattle = false;
    for (const seed of [3, 11, 42]) {
      const engine = makeEngine(seed);
      engine.bus.on(WarDeclared, () => (sawWar = true));
      engine.bus.on(BattleFought, () => (sawBattle = true));
      engine.advanceTicks(TICKS_PER_YEAR * 6);
      if (sawWar && sawBattle) break;
    }
    expect(sawWar).toBe(true);
    expect(sawBattle).toBe(true);
  }, 120_000);

  it('round-trips through the save serializer', () => {
    const engine = makeEngine();
    engine.advanceTicks(TICKS_PER_YEAR);
    const save = JSON.parse(JSON.stringify(engine.snapshot()));
    const engine2 = makeEngine();
    engine2.restore(save);
    const a = engine.services.get(FactionDirectoryKey).factions();
    const b = engine2.services.get(FactionDirectoryKey).factions();
    expect(b.map((f) => [f.id, f.name, f.might, f.cities])).toEqual(
      a.map((f) => [f.id, f.name, f.might, f.cities]),
    );
  }, 60_000);
});
