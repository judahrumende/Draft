import { describe, expect, it } from 'vitest';

import type { CityId, NpcId } from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import type { GameModule } from '../core/module.js';
import { CityDirectoryKey, NpcDirectoryKey, type CityView } from '../core/services.js';
import { TICKS_PER_DAY, TICKS_PER_YEAR } from '../core/time.js';
import {
  CityLeaderChanged,
  CrimeCommitted,
  FoodShortage,
  GiftGiven,
  NpcDied,
  NpcMigrated,
  NpcMovedIn,
  SettlementFounded,
} from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { npcModule } from './index.js';

function makeCity(id: number, name: string, pop = 4000): CityView {
  return {
    id: id as CityId,
    name,
    location: { x: id * 600, y: 0 },
    region: `${id},0` as never,
    specialization: 'farmingTown',
    population: pop,
    wealth: 1000,
    foodReserveDays: 50,
    stability: 0.8,
    foundedTick: 0,
    ruined: false,
    playerFounded: false,
    districts: [],
    radius: 80,
  };
}

function stubCity(cities: CityView[], popLog: string[] = []): GameModule {
  return {
    id: 'city',
    init: (ctx) =>
      ctx.services.provide(CityDirectoryKey, {
        cities: () => cities,
        get: (id) => cities.find((c) => c.id === id),
        nearest: () => cities[0],
        cityAt: () => undefined,
        citiesIn: () => [],
        buildingsOf: () => [],
        adjustPopulation: (id, delta) => popLog.push(`${id}:${delta}`),
        foundSettlement: () => 99 as CityId,
      }),
  };
}

function makeEngine(seed = 42, cities = [makeCity(1, 'Amber'), makeCity(2, 'Bastion')], popLog: string[] = []): Engine {
  const engine = new Engine({ worldSeed: seed, modules: [stubCity(cities, popLog), npcModule] });
  engine.init();
  return engine;
}

describe('roster', () => {
  it('creates a deterministic roster with announced leaders', () => {
    const leaders: number[] = [];
    const engine = new Engine({ worldSeed: 42, modules: [stubCity([makeCity(1, 'Amber')]), npcModule] });
    engine.bus.on(CityLeaderChanged, (p) => leaders.push(p.leader));
    engine.init();
    expect(leaders).toHaveLength(1);

    const a = makeEngine(42);
    const b = makeEngine(42);
    const notablesA = a.services.get(NpcDirectoryKey).notablesOf(1 as CityId);
    const notablesB = b.services.get(NpcDirectoryKey).notablesOf(1 as CityId);
    expect(notablesA.length).toBeGreaterThanOrEqual(6);
    expect(notablesA.map((n) => [n.name, n.age, n.occupation])).toEqual(
      notablesB.map((n) => [n.name, n.age, n.occupation]),
    );
  });

  it('witnessing a crime poisons disposition toward the perpetrator', () => {
    const engine = makeEngine();
    const dir = engine.services.get(NpcDirectoryKey);
    const witness = dir.notablesOf(1 as CityId)[1]!;
    const perpetrator = 5555 as Entity;
    const before = witness.dispositionToward(perpetrator);
    engine.bus.emit(CrimeCommitted, {
      perpetrator,
      city: 1 as CityId,
      kind: 'murder',
      witnesses: [witness.id],
    });
    engine.bus.flush();
    const after = dir.get(witness.id)!.dispositionToward(perpetrator);
    expect(after).toBeLessThan(before - 30);
  });

  it('gifts warm dispositions', () => {
    const engine = makeEngine();
    const dir = engine.services.get(NpcDirectoryKey);
    const npc = dir.notablesOf(1 as CityId)[2]!;
    const giver = 4444 as Entity;
    const before = npc.dispositionToward(giver);
    engine.bus.emit(GiftGiven, { from: giver, to: npc.id, value: 80 });
    engine.bus.flush();
    expect(dir.get(npc.id)!.dispositionToward(giver)).toBeGreaterThan(before + 10);
  });

  it('gossip spreads memories secondhand between related NPCs', () => {
    const engine = makeEngine();
    const dir = engine.services.get(NpcDirectoryKey);
    const notables = dir.notablesOf(1 as CityId);
    const perpetrator = 7777 as Entity;
    // Everyone in town 1 witnesses a murder except... only one witness:
    engine.bus.emit(CrimeCommitted, {
      perpetrator,
      city: 1 as CityId,
      kind: 'murder',
      witnesses: [notables[1]!.id],
    });
    engine.bus.flush();
    engine.advanceTicks(TICKS_PER_DAY * 30);
    // At least one other NPC should now dislike the perpetrator via gossip.
    const others = dir
      .notablesOf(1 as CityId)
      .filter((n) => n.id !== notables[1]!.id)
      .map((n) => n.dispositionToward(perpetrator));
    expect(Math.min(...others)).toBeLessThan(-5);
  });
});

describe('migration & settlement', () => {
  it('famine drives migration and adjusts populations', () => {
    const popLog: string[] = [];
    const engine = makeEngine(42, [makeCity(1, 'Hungry'), makeCity(2, 'Fed')], popLog);
    const migrations: string[] = [];
    engine.bus.on(NpcMigrated, (p) => migrations.push(`${p.from}->${p.to}`));
    engine.bus.emit(FoodShortage, { city: 1 as CityId, severity: 0.9, reason: 'test' });
    engine.advanceTicks(TICKS_PER_DAY * 60);
    expect(migrations.length).toBeGreaterThan(0);
    expect(popLog.some((l) => l === '1:-1')).toBe(true);
    expect(popLog.some((l) => l === '2:1')).toBe(true);
  });

  it('player settlements attract migrants with roles', () => {
    const engine = makeEngine();
    const movedIn: string[] = [];
    engine.bus.on(NpcMovedIn, (p) => movedIn.push(p.role));
    engine.bus.emit(SettlementFounded, {
      city: 2 as CityId,
      name: 'Newhaven',
      location: { x: 0, y: 0 },
      founder: 1 as Entity,
    });
    engine.advanceTicks(TICKS_PER_DAY * 30);
    expect(movedIn.length).toBeGreaterThan(2);
  });

  it('leaders die of old age and successors are crowned', () => {
    const engine = makeEngine(7);
    const deaths: string[] = [];
    const successions: number[] = [];
    engine.bus.on(NpcDied, (p) => deaths.push(p.cause));
    engine.bus.on(CityLeaderChanged, (p) => {
      if (p.how === 'succession') successions.push(p.leader);
    });
    engine.advanceTicks(TICKS_PER_YEAR * 12); // a dozen years
    expect(deaths.filter((c) => c === 'old age').length).toBeGreaterThan(0);
    expect(successions.length).toBeGreaterThan(0);
  }, 60_000);

  it('round-trips the roster through the save serializer', () => {
    const engine = makeEngine();
    engine.advanceTicks(TICKS_PER_DAY * 5);
    const save = JSON.parse(JSON.stringify(engine.snapshot()));
    const engine2 = makeEngine();
    engine2.restore(save);
    const a = engine.services.get(NpcDirectoryKey).notablesOf(1 as CityId);
    const b = engine2.services.get(NpcDirectoryKey).notablesOf(1 as CityId);
    expect(b.map((n) => [n.id, n.name, n.age])).toEqual(a.map((n) => [n.id, n.name, n.age]));
  });
});
