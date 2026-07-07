import { describe, expect, it } from 'vitest';

import type { CityId, RegionId, SkillId, WorldPos } from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import type { GameModule } from '../core/module.js';
import { CityDirectoryKey, type ItemId, PlayerKey, WorldQueryKey } from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import { BuildingPlaced, NaturalDisaster } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { BuildingDestroyed, buildingModule } from './index.js';

interface StubState {
  items: Map<ItemId, number>;
  founded: { name: string; location: WorldPos }[];
}

function stubs(state: StubState): GameModule[] {
  const playerEntity = 1 as Entity;
  return [
    {
      id: 'city',
      init: (ctx) =>
        ctx.services.provide(CityDirectoryKey, {
          cities: () => [],
          get: () => undefined,
          nearest: () => undefined,
          cityAt: () => undefined,
          citiesIn: () => [],
          buildingsOf: () => [],
          adjustPopulation: () => undefined,
          foundSettlement: (name, location) => {
            state.founded.push({ name, location });
            return (100 + state.founded.length) as CityId;
          },
        }),
    },
    {
      id: 'survival',
      init: (ctx) =>
        ctx.services.provide(PlayerKey, {
          spawn: () => playerEntity,
          player: () => playerEntity,
          vitals: () => undefined,
          skillLevel: () => 0,
          grantSkillXp: (_e: Entity, _s: SkillId, _xp: number) => undefined,
          inventoryOf: () => new Map(state.items),
          giveItem: (_e, item, count) => state.items.set(item, (state.items.get(item) ?? 0) + count),
          takeItem: (_e, item, count) => {
            const have = state.items.get(item) ?? 0;
            const removed = Math.min(have, count);
            state.items.set(item, have - removed);
            return removed;
          },
          coinsOf: () => 0,
          adjustCoins: () => undefined,
        }),
    },
    {
      id: 'world',
      init: (ctx) =>
        ctx.services.provide(WorldQueryKey, {
          elevationAt: () => 50,
          biomeAt: () => 'plains',
          isWater: (x) => x > 900, // water east of x=900
          climateAt: () => ({ temperature: 15, moisture: 0.5 }),
          fertilityAt: () => 0.6,
          oreRichnessAt: () => 0.2,
          sampleCaveDensity: () => 1,
        }),
    },
  ];
}

function makeEngine(state: StubState, seed = 42): Engine {
  const engine = new Engine({ worldSeed: seed, modules: [...stubs(state), buildingModule] });
  engine.init();
  return engine;
}

function stocked(): StubState {
  return {
    items: new Map<ItemId, number>([
      ['wood', 200],
      ['stone', 200],
      ['rope', 10],
      ['cloth', 10],
    ]),
    founded: [],
  };
}

describe('construction', () => {
  it('consumes materials and emits BuildingPlaced', () => {
    const state = stocked();
    const engine = makeEngine(state);
    const placed: string[] = [];
    engine.bus.on(BuildingPlaced, (p) => placed.push(p.kind));
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 10, y: 10 } });
    engine.advanceTicks(1);
    expect(placed).toEqual(['home']);
    expect(state.items.get('wood')).toBe(188);
    expect(state.items.get('stone')).toBe(194);
  });

  it('rejects builds without materials, consuming nothing', () => {
    const state: StubState = { items: new Map([['wood', 3]]), founded: [] };
    const engine = makeEngine(state);
    const placed: string[] = [];
    engine.bus.on(BuildingPlaced, (p) => placed.push(p.kind));
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 10, y: 10 } });
    engine.advanceTicks(1);
    expect(placed).toEqual([]);
    expect(state.items.get('wood')).toBe(3);
  });

  it('rejects overlapping placement and open-water sites', () => {
    const state = stocked();
    const engine = makeEngine(state);
    const placed: string[] = [];
    engine.bus.on(BuildingPlaced, (p) => placed.push(p.kind));
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 10, y: 10 } });
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 11, y: 10 } }); // overlap
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 950, y: 10 } }); // water
    engine.advanceTicks(1);
    expect(placed).toEqual(['home']);
  });

  it('docks require adjacent water', () => {
    const state = stocked();
    const engine = makeEngine(state);
    const placed: string[] = [];
    engine.bus.on(BuildingPlaced, (p) => placed.push(p.kind));
    engine.postCommand({ kind: 'build.place', data: { kind: 'dock', x: 10, y: 10 } }); // inland
    engine.postCommand({ kind: 'build.place', data: { kind: 'dock', x: 899, y: 10 } }); // shoreline
    engine.advanceTicks(1);
    expect(placed).toEqual(['dock']);
  });
});

describe('settlements', () => {
  it('a cluster of homes with water and food founds exactly one settlement', () => {
    const state = stocked();
    const engine = makeEngine(state);
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 0, y: 0 } });
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 6, y: 0 } });
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 0, y: 6 } });
    engine.postCommand({ kind: 'build.place', data: { kind: 'well', x: 6, y: 6 } });
    engine.postCommand({ kind: 'build.place', data: { kind: 'farmhouse', x: 12, y: 0 } });
    engine.advanceTicks(TICKS_PER_DAY * 3);
    expect(state.founded).toHaveLength(1);
    expect(state.founded[0]!.name.length).toBeGreaterThan(3);
    engine.advanceTicks(TICKS_PER_DAY * 5);
    expect(state.founded).toHaveLength(1); // never founded twice
  });

  it('settlement names are deterministic per seed', () => {
    const run = (): string => {
      const state = stocked();
      const engine = makeEngine(state, 77);
      engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 0, y: 0 } });
      engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 6, y: 0 } });
      engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 0, y: 6 } });
      engine.postCommand({ kind: 'build.place', data: { kind: 'well', x: 6, y: 6 } });
      engine.postCommand({ kind: 'build.place', data: { kind: 'farmhouse', x: 12, y: 0 } });
      engine.advanceTicks(TICKS_PER_DAY * 2);
      return state.founded[0]?.name ?? '';
    };
    const a = run();
    expect(a).not.toBe('');
    expect(run()).toBe(a);
  });

  it('disasters damage and destroy buildings', () => {
    const state = stocked();
    const engine = makeEngine(state);
    const destroyed: string[] = [];
    engine.bus.on(BuildingDestroyed, (p) => destroyed.push(p.kind));
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 10, y: 10 } });
    engine.advanceTicks(1);
    for (let i = 0; i < 2; i++) {
      engine.bus.emit(NaturalDisaster, {
        kind: 'eruption',
        region: '0,0' as RegionId,
        location: { x: 10, y: 10 },
      });
      engine.advanceTicks(1);
    }
    expect(destroyed).toEqual(['home']);
  });

  it('round-trips records through the save serializer', () => {
    const state = stocked();
    const engine = makeEngine(state);
    engine.postCommand({ kind: 'build.place', data: { kind: 'home', x: 10, y: 10 } });
    engine.postCommand({ kind: 'build.place', data: { kind: 'tower', x: 30, y: 30 } });
    engine.advanceTicks(1);
    const save = JSON.parse(JSON.stringify(engine.snapshot()));

    const state2 = stocked();
    const engine2 = makeEngine(state2);
    engine2.restore(save);
    // Overlap check proves the restored records are live.
    const placed: string[] = [];
    engine2.bus.on(BuildingPlaced, (p) => placed.push(p.kind));
    engine2.postCommand({ kind: 'build.place', data: { kind: 'home', x: 10, y: 10 } });
    engine2.advanceTicks(1);
    expect(placed).toEqual([]);
  });
});
