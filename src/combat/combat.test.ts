import { describe, expect, it } from 'vitest';

import { CombatantC, HealthC, PositionC, type Combatant } from '../core/components.js';
import type { Entity } from '../core/ecs.js';
import { CombatEnded, CombatStarted, EntityDied } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { combatModule } from './index.js';

function makeEngine(seed = 42): Engine {
  const engine = new Engine({ worldSeed: seed, modules: [combatModule] });
  engine.init();
  return engine;
}

function spawn(
  engine: Engine,
  x: number,
  y: number,
  combatant: Partial<Combatant> & { side: string },
  hp = 30,
): Entity {
  const e = engine.ecs.create();
  engine.ecs.add(e, PositionC, { x, y });
  engine.ecs.add(e, HealthC, { hp, maxHp: hp });
  engine.ecs.add(e, CombatantC, {
    attack: 8,
    defense: 2,
    speed: 1.5,
    morale: 0.9,
    aggression: 'aggressive',
    ...combatant,
  });
  return e;
}

describe('combat', () => {
  it('two hostiles fight to the death with events', () => {
    const engine = makeEngine();
    const started: number[] = [];
    const ended: string[] = [];
    const deaths: number[] = [];
    engine.bus.on(CombatStarted, (p) => started.push(p.encounter));
    engine.bus.on(CombatEnded, (p) => ended.push(p.victor));
    engine.bus.on(EntityDied, (p) => deaths.push(p.entity));

    spawn(engine, 0, 0, { side: 'red' });
    spawn(engine, 2, 0, { side: 'blue' });
    engine.advanceTicks(120);

    expect(started.length).toBe(1);
    expect(deaths.length).toBe(1);
    expect(ended.length).toBe(1);
    expect(['attackers', 'defenders']).toContain(ended[0]);
  });

  it('a 3v1 squad focus-fires and wins faster than a 1v1', () => {
    const duel = makeEngine(7);
    spawn(duel, 0, 0, { side: 'red' });
    spawn(duel, 2, 0, { side: 'blue' });
    let duelTicks = 0;
    duel.bus.on(CombatEnded, () => (duelTicks = duel.clock.tick));
    duel.advanceTicks(200);

    const gank = makeEngine(7);
    spawn(gank, 0, 0, { side: 'red' });
    spawn(gank, 1, 1, { side: 'red' });
    spawn(gank, 0, 2, { side: 'red' });
    spawn(gank, 2, 0, { side: 'blue' });
    let gankTicks = 0;
    gank.bus.on(CombatEnded, () => (gankTicks = gank.clock.tick));
    gank.advanceTicks(200);

    expect(gankTicks).toBeGreaterThan(0);
    expect(duelTicks).toBeGreaterThan(0);
    expect(gankTicks).toBeLessThan(duelTicks);
  });

  it('a shattered side routs instead of dying to the last', () => {
    const engine = makeEngine();
    const ended: string[] = [];
    const deaths: number[] = [];
    engine.bus.on(CombatEnded, (p) => ended.push(p.victor));
    engine.bus.on(EntityDied, (p) => deaths.push(p.entity));
    // Strong attacker vs. cowardly weakling: the coward should flee.
    spawn(engine, 0, 0, { side: 'red', attack: 12 }, 60);
    spawn(engine, 2, 0, { side: 'blue', attack: 2, morale: 0.35 }, 40);
    engine.advanceTicks(150);
    // The coward routs (possibly re-engaged after the truce window) — a
    // running skirmish, not a fight to the death.
    expect(ended.length).toBeGreaterThanOrEqual(1);
    expect(ended.length).toBeLessThanOrEqual(3);
    expect(deaths.length).toBe(0);
  });

  it('same-side aggressives never fight each other', () => {
    const engine = makeEngine();
    const started: number[] = [];
    engine.bus.on(CombatStarted, (p) => started.push(p.encounter));
    spawn(engine, 0, 0, { side: 'wildlife' });
    spawn(engine, 2, 0, { side: 'wildlife' });
    engine.advanceTicks(60);
    expect(started.length).toBe(0);
  });

  it('passive prey flees and the encounter dissolves when it escapes', () => {
    const engine = makeEngine();
    const ended: string[] = [];
    engine.bus.on(CombatEnded, (p) => ended.push(p.victor));
    spawn(engine, 0, 0, { side: 'wildlife', speed: 1 });
    spawn(engine, 5, 0, { side: 'wildlife-prey', aggression: 'passive', speed: 2.5 }, 100);
    engine.advanceTicks(200);
    // Prey escapes: encounter ends without its death (victor attackers by rout).
    const preyAlive = [...engine.ecs.query(CombatantC)].length;
    expect(preyAlive).toBe(2);
    expect(ended.length).toBeGreaterThanOrEqual(1);
  });

  it('is deterministic for equal seeds', () => {
    const outcomes: string[] = [];
    for (let i = 0; i < 2; i++) {
      const engine = makeEngine(99);
      const log: string[] = [];
      engine.bus.on(EntityDied, (p) => log.push(`died:${p.entity}@${engine.clock.tick}`));
      engine.bus.on(CombatEnded, (p) => log.push(`end:${p.victor}@${engine.clock.tick}`));
      spawn(engine, 0, 0, { side: 'red' });
      spawn(engine, 1, 1, { side: 'red' });
      spawn(engine, 3, 0, { side: 'blue', attack: 12 }, 50);
      engine.advanceTicks(200);
      outcomes.push(log.join('|'));
    }
    expect(outcomes[0]).toBe(outcomes[1]);
    expect(outcomes[0]!.length).toBeGreaterThan(0);
  });

  it('round-trips a mid-fight encounter through the save serializer', () => {
    const engine = makeEngine(5);
    spawn(engine, 0, 0, { side: 'red', attack: 3 }, 200);
    spawn(engine, 2, 0, { side: 'blue', attack: 3 }, 200);
    engine.advanceTicks(20); // mid-fight
    const save = JSON.parse(JSON.stringify(engine.snapshot()));

    const engine2 = makeEngine(5);
    engine2.restore(save);
    const endedA: string[] = [];
    const endedB: string[] = [];
    engine.bus.on(CombatEnded, (p) => endedA.push(`${p.victor}@${engine.clock.tick}`));
    engine2.bus.on(CombatEnded, (p) => endedB.push(`${p.victor}@${engine2.clock.tick}`));
    engine.advanceTicks(400);
    engine2.advanceTicks(400);
    expect(endedB).toEqual(endedA);
    expect(endedA.length).toBe(1);
  });
});
