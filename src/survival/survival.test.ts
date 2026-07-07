import { describe, expect, it } from 'vitest';

import type { CityId, GoodId, RegionId, SpeciesId } from '../core/domain.js';
import type { GameModule } from '../core/module.js';
import {
  EcosystemQueryKey,
  MarketKey,
  PlayerKey,
  WeatherKey,
  WorldQueryKey,
} from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import { AnimalHunted, EntityDied, SkillLevelUp } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { CommandFailed, survivalModule } from './index.js';

interface StubOptions {
  temperature?: number;
  oreRichness?: number;
  biome?: string;
}

function stubWorld(opts: StubOptions = {}): GameModule {
  return {
    id: 'world',
    init: (ctx) => {
      ctx.services.provide(WorldQueryKey, {
        elevationAt: () => 50,
        biomeAt: () => (opts.biome ?? 'plains') as never,
        isWater: () => false,
        climateAt: () => ({ temperature: opts.temperature ?? 15, moisture: 0.5 }),
        fertilityAt: () => 0.7,
        oreRichnessAt: () => opts.oreRichness ?? 0.3,
        sampleCaveDensity: () => 1,
      });
      ctx.services.provide(WeatherKey, {
        weatherAt: () => ({ kind: 'clear', intensity: 0 }),
        effectiveTemperatureAt: () => opts.temperature ?? 15,
      });
    },
  };
}

function stubEcosystem(pools: Partial<Record<SpeciesId, number>>): GameModule {
  return {
    id: 'ecosystem',
    init: (ctx) => {
      ctx.services.provide(EcosystemQueryKey, {
        populationOf: (_r, s) => pools[s] ?? 0,
        speciesIn: () => Object.keys(pools) as SpeciesId[],
        depletionOf: () => 0,
        cull: (_r, s, count) => {
          const have = pools[s] ?? 0;
          const killed = Math.min(have, count);
          pools[s] = have - killed;
          return killed;
        },
      });
    },
  };
}

function stubMarket(): GameModule {
  return {
    id: 'economy',
    init: (ctx) => {
      let supply = 100;
      ctx.services.provide(MarketKey, {
        priceOf: () => 2,
        supplyOf: () => supply,
        demandOf: () => 50,
        buy: (_c: CityId, _g: GoodId, qty: number) => {
          const filled = Math.min(qty, supply);
          supply -= filled;
          return { filled, cost: filled * 2 };
        },
        sell: (_c: CityId, _g: GoodId, qty: number) => ({ filled: qty, revenue: qty * 1.5 }),
        routes: () => [],
        routesFrom: () => [],
        caravans: () => [],
      });
    },
  };
}

function makeEngine(extras: GameModule[] = [], opts: StubOptions = {}): Engine {
  const engine = new Engine({
    worldSeed: 42,
    modules: [stubWorld(opts), ...extras, survivalModule],
  });
  engine.init();
  return engine;
}

describe('vitals', () => {
  it('an unattended player starves: hunger climbs, hp drains, death fires', () => {
    const engine = makeEngine();
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    const deaths: string[] = [];
    engine.bus.on(EntityDied, (p) => deaths.push(p.cause));

    engine.advanceTicks(TICKS_PER_DAY);
    const vitals = players.vitals(e)!;
    expect(vitals.hunger).toBeGreaterThan(30);
    expect(vitals.thirst).toBeGreaterThan(50);

    engine.advanceTicks(TICKS_PER_DAY * 10);
    expect(deaths.length).toBe(1);
    expect(['starvation', 'thirst']).toContain(deaths[0]);
    expect(players.player()).toBeUndefined();
  });

  it('eating and drinking restore the body', () => {
    const engine = makeEngine();
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    engine.advanceTicks(TICKS_PER_DAY / 2);
    const before = players.vitals(e)!;
    engine.postCommand({ kind: 'player.eat', data: { item: 'bread' } });
    engine.postCommand({ kind: 'player.drink', data: { item: 'waterskin' } });
    engine.advanceTicks(1);
    const after = players.vitals(e)!;
    expect(after.hunger).toBeLessThan(before.hunger - 10);
    expect(after.thirst).toBeLessThan(before.thirst - 20);
  });

  it('deep cold freezes an unclothed wanderer', () => {
    const engine = makeEngine([], { temperature: -30 });
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    engine.advanceTicks(TICKS_PER_DAY / 2);
    const vitals = players.vitals(e)!;
    expect(vitals.warmth).toBeLessThan(-20);
  });
});

describe('actions and skills', () => {
  it('mining yields ore on rich ground and levels the skill', () => {
    const engine = makeEngine([], { oreRichness: 1 });
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    players.giveItem(e, 'pickaxe', 1);
    const levelUps: string[] = [];
    engine.bus.on(SkillLevelUp, (p) => levelUps.push(p.skill));

    for (let i = 0; i < 12; i++) {
      engine.postCommand({ kind: 'player.mine', data: {} });
      engine.postCommand({ kind: 'player.eat', data: { item: 'berries' } });
      engine.advanceTicks(2);
    }
    const inventory = players.inventoryOf(e);
    expect(inventory.get('stone') ?? 0).toBeGreaterThan(5);
    expect(inventory.get('ironOre') ?? 0).toBeGreaterThan(0);
    expect(levelUps).toContain('mining');
    expect(players.skillLevel(e, 'mining')).toBeGreaterThanOrEqual(1);
  });

  it('crafting consumes inputs, produces output, and gates on skill', () => {
    const engine = makeEngine();
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    const failures: string[] = [];
    engine.bus.on(CommandFailed, (p) => failures.push(p.reason));

    players.giveItem(e, 'hide', 2);
    engine.postCommand({ kind: 'player.craft', data: { recipe: 'tanLeather' } });
    engine.advanceTicks(1);
    expect(players.inventoryOf(e).get('leather') ?? 0).toBe(1);
    expect(players.inventoryOf(e).get('hide') ?? 0).toBe(0);

    // furCloak needs survival level 3 — far above a fresh character.
    players.giveItem(e, 'hide', 3);
    players.giveItem(e, 'rope', 1);
    engine.postCommand({ kind: 'player.craft', data: { recipe: 'sewFurCloak' } });
    engine.advanceTicks(1);
    expect(failures.some((r) => r.includes('level'))).toBe(true);
    expect(players.inventoryOf(e).get('hide')).toBe(3); // nothing consumed
  });

  it('hunting culls the ecosystem and emits AnimalHunted', () => {
    const pools: Partial<Record<SpeciesId, number>> = { deer: 50 };
    const engine = makeEngine([stubEcosystem(pools)]);
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    players.giveItem(e, 'spear', 1);
    engine.postCommand({ kind: 'player.equip', data: { item: 'spear' } });
    const hunts: string[] = [];
    engine.bus.on(AnimalHunted, (p) => hunts.push(p.species));

    for (let i = 0; i < 20 && hunts.length === 0; i++) {
      engine.postCommand({ kind: 'player.hunt', data: {} });
      engine.advanceTicks(2);
    }
    expect(hunts).toContain('deer');
    expect(pools.deer).toBeLessThan(50);
    expect(players.inventoryOf(e).get('rawMeat') ?? 0).toBeGreaterThan(0);
  });

  it('buying moves coins and grants goods as items', () => {
    const engine = makeEngine([stubMarket()]);
    const players = engine.services.get(PlayerKey);
    const e = players.spawn({ x: 0, y: 0 });
    const coinsBefore = players.coinsOf(e);
    engine.postCommand({ kind: 'player.buy', data: { city: 1, good: 'grain', qty: 5 } });
    engine.advanceTicks(1);
    expect(players.coinsOf(e)).toBeLessThan(coinsBefore);
    expect(players.inventoryOf(e).get('grain')).toBe(5);
  });

  it('commands fail loudly with reasons', () => {
    const engine = makeEngine();
    const players = engine.services.get(PlayerKey);
    players.spawn({ x: 0, y: 0 });
    const failures: string[] = [];
    engine.bus.on(CommandFailed, (p) => failures.push(`${p.kind}: ${p.reason}`));
    engine.postCommand({ kind: 'player.mine', data: {} }); // no pickaxe
    engine.postCommand({ kind: 'player.chopWood', data: {} }); // no axe
    engine.advanceTicks(1);
    expect(failures.some((f) => f.includes('pickaxe'))).toBe(true);
    expect(failures.some((f) => f.includes('axe'))).toBe(true);
  });
});
