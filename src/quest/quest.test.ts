import { describe, expect, it } from 'vitest';

import { PositionC } from '../core/components.js';
import type { CityId, NpcId, RegionId } from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import type { GameModule } from '../core/module.js';
import {
  CityDirectoryKey,
  type ItemId,
  MarketKey,
  NpcDirectoryKey,
  PlayerKey,
  QuestBoardKey,
  type CityView,
} from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import {
  AnimalHunted,
  FoodShortage,
  FoodShortageEnded,
  LivestockRaided,
  QuestCompleted,
  QuestFailed,
  QuestOffered,
} from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { questModule } from './index.js';

const CITY: CityView = {
  id: 1 as CityId,
  name: 'Milbrook',
  location: { x: 100, y: 100 },
  region: '0,0' as RegionId,
  specialization: 'farmingTown',
  population: 3000,
  wealth: 500,
  foodReserveDays: 10,
  stability: 0.6,
  foundedTick: 0,
  ruined: false,
  playerFounded: false,
  districts: [],
  radius: 60,
};

interface PlayerState {
  items: Map<ItemId, number>;
  coins: number;
  entity: Entity;
}

function stubs(playerState: PlayerState): GameModule[] {
  return [
    {
      id: 'city',
      init: (ctx) =>
        ctx.services.provide(CityDirectoryKey, {
          cities: () => [CITY],
          get: (id) => (id === CITY.id ? CITY : undefined),
          nearest: () => CITY,
          cityAt: (pos) => (Math.abs(pos.x - 100) < 60 ? CITY : undefined),
          citiesIn: () => [CITY],
          buildingsOf: () => [],
          adjustPopulation: () => undefined,
          foundSettlement: () => 2 as CityId,
        }),
    },
    {
      id: 'npc',
      init: (ctx) =>
        ctx.services.provide(NpcDirectoryKey, {
          get: () => undefined,
          byEntity: () => undefined,
          notablesOf: () => [
            {
              id: 7 as NpcId,
              entity: 0 as Entity,
              name: 'Elder Bram',
              age: 60,
              occupation: 'elder',
              home: CITY.id,
              alive: true,
              notable: true,
              dispositionToward: () => 0,
            },
          ],
          activeIn: () => [],
          markNotable: () => undefined,
        }),
    },
    {
      id: 'economy',
      init: (ctx) =>
        ctx.services.provide(MarketKey, {
          priceOf: () => 3,
          supplyOf: () => 100,
          demandOf: () => 100,
          buy: () => ({ filled: 0, cost: 0 }),
          sell: () => ({ filled: 0, revenue: 0 }),
          routes: () => [],
          routesFrom: () => [],
          caravans: () => [],
        }),
    },
    {
      id: 'survival',
      init: (ctx) => {
        ctx.services.provide(PlayerKey, {
          spawn: () => playerState.entity,
          player: () => playerState.entity,
          vitals: () => undefined,
          skillLevel: () => 0,
          grantSkillXp: () => undefined,
          inventoryOf: () => new Map(playerState.items),
          giveItem: (_e, item, count) =>
            playerState.items.set(item, (playerState.items.get(item) ?? 0) + count),
          takeItem: (_e, item, count) => {
            const have = playerState.items.get(item) ?? 0;
            const removed = Math.min(have, count);
            playerState.items.set(item, have - removed);
            return removed;
          },
          coinsOf: () => playerState.coins,
          adjustCoins: (_e, delta) => (playerState.coins += delta),
        });
      },
    },
  ];
}

function setup(seed = 42): { engine: Engine; player: PlayerState } {
  const playerState: PlayerState = { items: new Map(), coins: 0, entity: 0 as Entity };
  const engine = new Engine({ worldSeed: seed, modules: [...stubs(playerState), questModule] });
  engine.init();
  const e = engine.ecs.create();
  engine.ecs.add(e, PositionC, { x: 100, y: 100 }); // inside the city
  playerState.entity = e;
  return { engine, player: playerState };
}

describe('emergent quests', () => {
  it('a famine spawns a relief quest naming the city, with a true cause chain', () => {
    const { engine, player } = setup();
    const offered: { title: string; cause: number }[] = [];
    engine.bus.on(QuestOffered, (p) => offered.push({ title: p.title, cause: p.causeChronicleId }));

    engine.bus.emit(
      FoodShortage,
      { city: CITY.id, severity: 0.8, reason: 'failed harvests' },
      { message: 'Milbrook is running out of food', actors: [CITY.id] },
    );
    engine.bus.flush();

    expect(offered).toHaveLength(1);
    expect(offered[0]!.title).toContain('Milbrook');
    const causeEntry = engine.chronicle.get(offered[0]!.cause);
    expect(causeEntry?.type).toBe('city:foodShortage');

    // Deliver: stock the player and complete inside the city.
    player.items.set('bread', 100);
    const completions: number[] = [];
    engine.bus.on(QuestCompleted, (p) => completions.push(p.quest));
    const quest = engine.services.get(QuestBoardKey).offeredAt(CITY.id)[0]!;
    engine.postCommand({ kind: 'quest.accept', data: { quest: quest.id } });
    engine.postCommand({ kind: 'quest.complete', data: { quest: quest.id } });
    engine.advanceTicks(2);

    expect(completions).toEqual([quest.id]);
    expect(player.coins).toBe(quest.rewardCoins);
    expect((player.items.get('bread') ?? 0)).toBeLessThan(100);

    // The completion's causal chain reaches the original famine entry.
    const completionEntry = engine.chronicle.all().find((e) => e.type === 'quest:completed')!;
    const chain = engine.chronicle.causeChain(completionEntry.id);
    expect(chain.some((e) => e.type === 'city:foodShortage')).toBe(true);
  });

  it('the crisis passing fails an unfinished relief quest', () => {
    const { engine } = setup();
    const failures: string[] = [];
    engine.bus.on(QuestFailed, (p) => failures.push(p.reason));
    engine.bus.emit(FoodShortage, { city: CITY.id, severity: 0.5, reason: 'test' });
    engine.bus.flush();
    engine.bus.emit(FoodShortageEnded, { city: CITY.id });
    engine.bus.flush();
    expect(failures).toEqual(['the crisis passed']);
  });

  it('livestock raids spawn cull quests progressed by real hunts', () => {
    const { engine } = setup();
    engine.bus.emit(
      LivestockRaided,
      { city: CITY.id, predator: 'wolf', losses: 12 },
      { message: 'wolves raid Milbrook' },
    );
    engine.bus.flush();
    const quest = engine.services.get(QuestBoardKey).offeredAt(CITY.id)[0]!;
    expect(quest.kind).toBe('cull');
    expect(quest.title).toContain('wolf');

    const completions: number[] = [];
    engine.bus.on(QuestCompleted, (p) => completions.push(p.quest));
    for (let i = 0; i < 8; i++) {
      engine.bus.emit(AnimalHunted, {
        entity: 1 as Entity,
        region: '0,0' as RegionId,
        species: 'wolf',
        count: 1,
      });
    }
    engine.bus.flush();
    engine.postCommand({ kind: 'quest.complete', data: { quest: quest.id } });
    engine.advanceTicks(2);
    expect(completions).toEqual([quest.id]);
  });

  it('caps concurrent quests per city at 3 and dedupes causes', () => {
    const { engine } = setup();
    const offered: string[] = [];
    engine.bus.on(QuestOffered, (p) => offered.push(p.kind));
    // Duplicate famine events → one quest.
    engine.bus.emit(FoodShortage, { city: CITY.id, severity: 0.5, reason: 'a' });
    engine.bus.emit(FoodShortage, { city: CITY.id, severity: 0.9, reason: 'b' });
    engine.bus.flush();
    // Different templates fill remaining slots, then stop.
    engine.bus.emit(LivestockRaided, { city: CITY.id, predator: 'wolf', losses: 5 });
    engine.bus.emit(LivestockRaided, { city: CITY.id, predator: 'bear', losses: 5 });
    engine.bus.emit(LivestockRaided, { city: CITY.id, predator: 'fox', losses: 5 });
    engine.bus.flush();
    expect(offered.length).toBe(3);
  });

  it('quests expire', () => {
    const { engine } = setup();
    engine.bus.emit(FoodShortage, { city: CITY.id, severity: 0.9, reason: 'test' });
    engine.bus.flush();
    const failures: string[] = [];
    engine.bus.on(QuestFailed, (p) => failures.push(p.reason));
    engine.advanceTicks(TICKS_PER_DAY * 14);
    expect(failures).toContain('expired');
  });

  it('is deterministic and survives save/restore', () => {
    const { engine } = setup(7);
    engine.bus.emit(FoodShortage, { city: CITY.id, severity: 0.8, reason: 'x' });
    engine.bus.emit(LivestockRaided, { city: CITY.id, predator: 'wolf', losses: 9 });
    engine.bus.flush();
    const save = JSON.parse(JSON.stringify(engine.snapshot()));

    const { engine: engine2 } = setup(7);
    engine2.restore(save);
    const a = engine.services.get(QuestBoardKey).all();
    const b = engine2.services.get(QuestBoardKey).all();
    expect(b.map((q) => [q.id, q.title, q.rewardCoins, q.state])).toEqual(
      a.map((q) => [q.id, q.title, q.rewardCoins, q.state]),
    );
  });
});
