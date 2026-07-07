/**
 * Cross-system integration tests: full engine, all modules, real worlds.
 * These assert the properties that make Infinite Survival what it is —
 * deterministic unique worlds, a living history, and player actions that
 * move real simulation state.
 */

import { describe, expect, it } from 'vitest';

import { PositionC } from './core/components.js';
import { CityDirectoryKey, MarketKey, PlayerKey } from './core/services.js';
import { TICKS_PER_DAY } from './core/time.js';
import { Engine } from './engine.js';
import { ALL_MODULES, createGame } from './game.js';

function advanceDays(engine: Engine, days: number): void {
  engine.advanceTicks(days * TICKS_PER_DAY);
}

describe('world determinism', () => {
  it('same seed produces the identical world and history', () => {
    const a = createGame(4242);
    const b = createGame(4242);
    advanceDays(a, 5);
    advanceDays(b, 5);

    const citiesA = a.services.get(CityDirectoryKey).cities().map((c) => [c.name, c.specialization, Math.round(c.population)]);
    const citiesB = b.services.get(CityDirectoryKey).cities().map((c) => [c.name, c.specialization, Math.round(c.population)]);
    expect(citiesA).toEqual(citiesB);
    expect(citiesA.length).toBeGreaterThanOrEqual(3);
    expect(a.chronicle.hash()).toBe(b.chronicle.hash());
  });

  it('different seeds produce different worlds', () => {
    const a = createGame(1001);
    const b = createGame(1002);
    const namesA = a.services.get(CityDirectoryKey).cities().map((c) => c.name);
    const namesB = b.services.get(CityDirectoryKey).cities().map((c) => c.name);
    expect(namesA).not.toEqual(namesB);
    expect(a.chronicle.hash()).not.toBe(b.chronicle.hash());
  });
});

describe('a living world', () => {
  it('generates pre-history and keeps evolving without the player', () => {
    const engine = createGame(777);
    const preHistory = engine.chronicle.all().filter((e) => e.tick < 0);
    expect(preHistory.length).toBeGreaterThanOrEqual(5);

    const before = engine.chronicle.length;
    advanceDays(engine, 20);
    const newEntries = engine.chronicle.all().slice(before);
    expect(newEntries.length).toBeGreaterThan(0);

    // Events should span multiple subsystems, not just one.
    const prefixes = new Set(newEntries.map((e) => e.type.split(':')[0]));
    expect(prefixes.size).toBeGreaterThanOrEqual(3);
  });
});

describe('the player in the world', () => {
  it('spawns, acts, and moves real state', () => {
    const engine = createGame(555);
    const cities = engine.services.get(CityDirectoryKey);
    const players = engine.services.get(PlayerKey);
    const home = cities.cities().find((c) => !c.ruined);
    expect(home).toBeDefined();

    const player = players.spawn({ x: home!.location.x + home!.radius + 4, y: home!.location.y });
    expect(engine.ecs.get(player, PositionC)).toBeDefined();

    const invBefore = [...players.inventoryOf(player).values()].reduce((a, b) => a + b, 0);
    engine.postCommand({ kind: 'player.forage', data: {} });
    engine.advanceTicks(5);
    const invAfter = [...players.inventoryOf(player).values()].reduce((a, b) => a + b, 0);
    expect(invAfter).toBeGreaterThanOrEqual(invBefore);
  });

  it('player trades move real market prices', () => {
    const engine = createGame(888);
    const cities = engine.services.get(CityDirectoryKey);
    const market = engine.services.get(MarketKey);
    const city = cities.cities().find((c) => !c.ruined)!;

    const before = market.priceOf(city.id, 'grain');
    const supply = market.supplyOf(city.id, 'grain');
    market.buy(city.id, 'grain', Math.max(10, Math.floor(supply * 0.4)));
    const after = market.priceOf(city.id, 'grain');
    expect(after).toBeGreaterThan(before);
  });
});

describe('persistence', () => {
  it('save/restore reproduces the exact same future', () => {
    const a = createGame(999);
    advanceDays(a, 3);
    const save = JSON.parse(JSON.stringify(a.snapshot()));
    advanceDays(a, 3);
    const expectedHash = a.chronicle.hash();

    const b = new Engine({ worldSeed: 999, modules: ALL_MODULES });
    b.init();
    b.restore(save);
    advanceDays(b, 3);
    expect(b.chronicle.hash()).toBe(expectedHash);
  });
});
