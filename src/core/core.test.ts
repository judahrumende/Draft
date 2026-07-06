import { describe, expect, it } from 'vitest';

import { Engine } from '../engine.js';
import { NamedC, PositionC } from './components.js';
import { defineComponent, EcsWorld } from './ecs.js';
import { Chronicle, defineEvent, EventBus } from './events.js';
import { lineTiles, poissonDisk, dist } from './math.js';
import type { EngineContext, GameModule } from './module.js';
import { fbm2, PerlinNoise, ridged2 } from './noise.js';
import { deriveSeed, Rng } from './rng.js';
import { calendarOf, TICKS_PER_DAY, TICKS_PER_YEAR } from './time.js';

describe('rng', () => {
  it('is deterministic for equal seeds and divergent for different seeds', () => {
    const a = new Rng(1234);
    const b = new Rng(1234);
    const c = new Rng(1235);
    const seqA = Array.from({ length: 16 }, () => a.nextUint32());
    const seqB = Array.from({ length: 16 }, () => b.nextUint32());
    const seqC = Array.from({ length: 16 }, () => c.nextUint32());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
  });

  it('produces uniform-ish values in range', () => {
    const rng = new Rng(42);
    let sum = 0;
    for (let i = 0; i < 10_000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      sum += v;
    }
    expect(sum / 10_000).toBeGreaterThan(0.47);
    expect(sum / 10_000).toBeLessThan(0.53);
  });

  it('int() covers the inclusive range', () => {
    const rng = new Rng(7);
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) seen.add(rng.int(3, 6));
    expect([...seen].sort()).toEqual([3, 4, 5, 6]);
  });

  it('deriveSeed is order-sensitive and stable', () => {
    expect(deriveSeed(1, 'city', 4, 5)).toBe(deriveSeed(1, 'city', 4, 5));
    expect(deriveSeed(1, 'city', 4, 5)).not.toBe(deriveSeed(1, 'city', 5, 4));
    expect(deriveSeed(1, 'city', 4, 5)).not.toBe(deriveSeed(2, 'city', 4, 5));
    expect(deriveSeed(1, 'npc')).not.toBe(deriveSeed(1, 'city'));
  });

  it('restores captured state exactly', () => {
    const rng = new Rng(99);
    rng.next();
    const state = rng.captureState();
    const expected = Array.from({ length: 8 }, () => rng.nextUint32());
    rng.restoreState(state);
    const replayed = Array.from({ length: 8 }, () => rng.nextUint32());
    expect(replayed).toEqual(expected);
  });
});

describe('noise', () => {
  it('is deterministic and bounded', () => {
    const n1 = new PerlinNoise(5);
    const n2 = new PerlinNoise(5);
    for (let i = 0; i < 500; i++) {
      const x = i * 0.173;
      const y = i * 0.311;
      const v = n1.noise2(x, y);
      expect(v).toBe(n2.noise2(x, y));
      expect(Math.abs(v)).toBeLessThanOrEqual(1.01);
    }
  });

  it('fbm and ridged stay in expected ranges and vary', () => {
    const noise = new PerlinNoise(11);
    const values = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const f = fbm2(noise, i * 0.37, i * 0.21, { octaves: 5 });
      const r = ridged2(noise, i * 0.37, i * 0.21);
      expect(Math.abs(f)).toBeLessThanOrEqual(1.01);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1.01);
      values.add(Math.round(f * 1000));
    }
    expect(values.size).toBeGreaterThan(50);
  });
});

describe('math', () => {
  it('poissonDisk respects minimum distance', () => {
    const rng = new Rng(3);
    const points = poissonDisk(rng, 100, 100, 10);
    expect(points.length).toBeGreaterThan(20);
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        expect(dist(points[i]!, points[j]!)).toBeGreaterThanOrEqual(10 - 1e-9);
      }
    }
  });

  it('lineTiles connects endpoints contiguously', () => {
    const tiles = lineTiles(0, 0, 7, 3);
    expect(tiles[0]).toEqual({ x: 0, y: 0 });
    expect(tiles[tiles.length - 1]).toEqual({ x: 7, y: 3 });
    for (let i = 1; i < tiles.length; i++) {
      const dx = Math.abs(tiles[i]!.x - tiles[i - 1]!.x);
      const dy = Math.abs(tiles[i]!.y - tiles[i - 1]!.y);
      expect(Math.max(dx, dy)).toBe(1);
    }
  });
});

describe('ecs', () => {
  it('adds, queries, and destroys entities', () => {
    const world = new EcsWorld();
    const TagC = defineComponent<{ v: number }>('test.tag');
    const e1 = world.create();
    const e2 = world.create();
    world.add(e1, PositionC, { x: 1, y: 2 });
    world.add(e1, TagC, { v: 10 });
    world.add(e2, PositionC, { x: 3, y: 4 });

    expect([...world.query(PositionC)]).toEqual([e1, e2]);
    expect([...world.query(PositionC, TagC)]).toEqual([e1]);

    world.destroy(e1);
    expect(world.isAlive(e1)).toBe(false);
    expect([...world.query(PositionC)]).toEqual([e2]);
    expect(world.get(e1, TagC)).toBeUndefined();
  });

  it('round-trips through snapshots', () => {
    const world = new EcsWorld();
    const e = world.create();
    world.add(e, NamedC, { name: 'Ada' });
    const snap = world.capture();

    const restored = new EcsWorld();
    restored.restore(snap);
    expect(restored.get(e, NamedC)).toEqual({ name: 'Ada' });
    const fresh = restored.create();
    expect(fresh).not.toBe(e);
  });
});

describe('events & chronicle', () => {
  it('defers delivery until flush and records significant events with causes', () => {
    const chronicle = new Chronicle();
    let now = 100;
    const bus = new EventBus(chronicle, () => now);
    const Boom = defineEvent<{ size: number }>('test:boom', { significant: true });
    const Echo = defineEvent<{ from: number }>('test:echo', { significant: true });

    const received: string[] = [];
    bus.on(Boom, (payload, entry) => {
      received.push(`boom:${payload.size}`);
      bus.emit(Echo, { from: payload.size }, { cause: entry!.id, message: 'echo follows boom' });
    });
    bus.on(Echo, (payload) => received.push(`echo:${payload.from}`));

    bus.emit(Boom, { size: 3 });
    expect(received).toEqual([]); // deferred
    bus.flush();
    expect(received).toEqual(['boom:3', 'echo:3']);

    const entries = chronicle.all();
    expect(entries).toHaveLength(2);
    const chain = chronicle.causeChain(entries[1]!.id);
    expect(chain.map((e) => e.type)).toEqual(['test:boom', 'test:echo']);
    expect(entries[0]!.tick).toBe(100);
    now = 200; // later emissions timestamp at flush time
  });

  it('chronicle hash is stable and order-sensitive', () => {
    const build = (flip: boolean) => {
      const c = new Chronicle();
      c.append(1, flip ? 'a' : 'b', { n: 1 });
      c.append(2, flip ? 'b' : 'a', { n: 2 });
      return c.hash();
    };
    expect(build(false)).toBe(build(false));
    expect(build(false)).not.toBe(build(true));
  });
});

describe('time', () => {
  it('computes calendar fields', () => {
    const c = calendarOf(TICKS_PER_YEAR + TICKS_PER_DAY * 9 + 61);
    expect(c.year).toBe(2);
    expect(c.season).toBe('summer');
    expect(c.dayOfSeason).toBe(2);
    expect(c.hour).toBe(1);
    expect(c.minute).toBe(1);
  });
});

describe('engine', () => {
  const CounterC = defineComponent<{ ticks: number; daily: number }>('test.counter');

  function makeModule(): GameModule & { entityRef: { e: number } } {
    const entityRef = { e: 0 };
    return {
      id: 'test',
      entityRef,
      init(ctx: EngineContext) {
        const e = ctx.ecs.create();
        entityRef.e = e;
        ctx.ecs.add(e, CounterC, { ticks: 0, daily: 0 });
        ctx.addSystem({
          id: 'test.everyTick',
          phase: 'ambient',
          tick: (c) => {
            c.ecs.require(e, CounterC).ticks++;
          },
        });
        ctx.addSystem({
          id: 'test.daily',
          phase: 'city',
          cadence: TICKS_PER_DAY,
          tick: (c) => {
            c.ecs.require(e, CounterC).daily++;
          },
        });
      },
    };
  }

  it('runs systems by phase and cadence', () => {
    const mod = makeModule();
    const engine = new Engine({ worldSeed: 1, modules: [mod] });
    engine.init();
    engine.advanceDays(3);
    const counter = engine.ecs.require(mod.entityRef.e as never, CounterC);
    expect(counter.ticks).toBe(3 * TICKS_PER_DAY);
    expect(counter.daily).toBe(3); // cadence spreads by offset but averages 1/day
  });

  it('orders modules by dependency and rejects cycles', () => {
    const order: string[] = [];
    const a: GameModule = { id: 'a', dependsOn: ['b'], init: () => order.push('a') };
    const b: GameModule = { id: 'b', init: () => order.push('b') };
    const engine = new Engine({ worldSeed: 1, modules: [a, b] });
    engine.init();
    expect(order).toEqual(['b', 'a']);

    const c1: GameModule = { id: 'c1', dependsOn: ['c2'], init: () => undefined };
    const c2: GameModule = { id: 'c2', dependsOn: ['c1'], init: () => undefined };
    expect(() => new Engine({ worldSeed: 1, modules: [c1, c2] })).toThrow(/cycle/);
  });

  it('save/restore reproduces the exact same future', () => {
    const DriftC = defineComponent<{ value: number }>('test.drift');
    const makeDriftModule = (): GameModule => ({
      id: 'drift',
      init(ctx) {
        const e = ctx.ecs.create();
        ctx.ecs.add(e, DriftC, { value: 0 });
        ctx.addSystem({
          id: 'drift.walk',
          phase: 'ambient',
          tick: (c) => {
            for (const [, drift] of c.ecs.pairs(DriftC)) {
              drift.value += c.rng('drift').int(-3, 3);
            }
          },
        });
      },
    });

    const engine1 = new Engine({ worldSeed: 77, modules: [makeDriftModule()] });
    engine1.init();
    engine1.advanceTicks(500);
    const save = JSON.parse(JSON.stringify(engine1.snapshot()));
    engine1.advanceTicks(500);
    const finalValue1 = [...engine1.ecs.pairs(DriftC)].map(([, d]) => d.value);

    const engine2 = new Engine({ worldSeed: 77, modules: [makeDriftModule()] });
    engine2.init();
    engine2.restore(save);
    engine2.advanceTicks(500);
    const finalValue2 = [...engine2.ecs.pairs(DriftC)].map(([, d]) => d.value);

    expect(finalValue2).toEqual(finalValue1);
  });
});
