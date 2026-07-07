/**
 * Quest module: a rule engine over the world chronicle. Every quest is
 * caused by a real recorded event — a famine, a lost caravan, a plague, a
 * wolf problem, a war, a discovered ruin — and names the real cities,
 * species, goods and people involved. If the world is quiet, there are no
 * quests. Completion pays from real coin and threads the causal chain from
 * trigger to offer to completion through the chronicle.
 */

import { PositionC } from '../core/components.js';
import type {
  CityId,
  GoodId,
  NpcId,
  QuestId,
  RegionId,
  SpeciesId,
  StructureId,
  WorldPos,
} from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import type { ChronicleId } from '../core/events.js';
import { defineEvent } from '../core/events.js';
import { IdAllocator } from '../core/ids.js';
import { dist } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import {
  CityDirectoryKey,
  type ItemId,
  MarketKey,
  NpcDirectoryKey,
  PlayerKey,
  type QuestView,
  QuestBoardKey,
  StructureIndexKey,
} from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import {
  AnimalHunted,
  CaravanLost,
  CrimeCommitted,
  FoodShortage,
  FoodShortageEnded,
  LivestockRaided,
  PeaceSigned,
  PlagueEnded,
  PlagueOutbreak,
  QuestAccepted,
  QuestCompleted,
  QuestFailed,
  QuestOffered,
  SiegeEnded,
  SiegeStarted,
  StructureDiscovered,
  StructureLooted,
  WarDeclared,
} from '../core/worldEvents.js';

type Requirement =
  | { type: 'deliver'; items: ItemId[]; qty: number; city: CityId }
  | { type: 'recover'; location: WorldPos; originCity: CityId; stage: 0 | 1 }
  | { type: 'cull'; species: SpeciesId; region: RegionId; needed: number; progress: number }
  | { type: 'delve'; structure: StructureId; location: WorldPos }
  | { type: 'visit'; city: CityId };

interface QuestRecord {
  id: QuestId;
  kind: string;
  title: string;
  description: string;
  city?: CityId;
  giver?: NpcId;
  causeChronicleId: ChronicleId;
  offerEntryId?: ChronicleId;
  state: QuestView['state'];
  rewardCoins: number;
  expiresTick?: number;
  requirement: Requirement;
  acceptedBy?: Entity;
  /** Dedup key: one live quest per (template, subject). */
  dedupKey: string;
}

export const QuestProgressed = defineEvent<{ quest: QuestId; note: string }>('quest:progressed');

export const questModule: GameModule = {
  id: 'quest',
  dependsOn: ['city', 'npc', 'economy'],

  init(ctx: EngineContext) {
    const quests = new Map<QuestId, QuestRecord>();
    const ids = new IdAllocator<QuestId>();

    const cityName = (city: CityId | undefined): string =>
      city !== undefined ? (ctx.services.get(CityDirectoryKey).get(city)?.name ?? 'a far city') : 'the wilds';

    const offeredInCity = (city: CityId): number =>
      [...quests.values()].filter((q) => q.city === city && (q.state === 'offered' || q.state === 'active'))
        .length;

    const isDuplicate = (dedupKey: string): boolean =>
      [...quests.values()].some(
        (q) => q.dedupKey === dedupKey && (q.state === 'offered' || q.state === 'active'),
      );

    const offer = (
      quest: Omit<QuestRecord, 'id' | 'state' | 'giver' | 'offerEntryId'>,
      causeEntry: ChronicleId | undefined,
    ): void => {
      if (isDuplicate(quest.dedupKey)) return;
      if (quest.city !== undefined && offeredInCity(quest.city) >= 3) return;
      const record: QuestRecord = { ...quest, id: ids.allocate(), state: 'offered' };
      if (quest.city !== undefined) {
        const notables = ctx.services.get(NpcDirectoryKey).notablesOf(quest.city);
        if (notables.length > 0) {
          record.giver = notables[ctx.rng('quest.giver').int(0, notables.length - 1)]!.id;
        }
      }
      quests.set(record.id, record);
      ctx.bus.emit(
        QuestOffered,
        {
          quest: record.id,
          kind: record.kind,
          title: record.title,
          city: record.city,
          giver: record.giver,
          causeChronicleId: record.causeChronicleId,
        },
        {
          cause: causeEntry,
          actors: record.city !== undefined ? [record.id, record.city] : [record.id],
          message: `Quest posted in ${cityName(record.city)}: ${record.title}`,
        },
      );
    };

    // Capture our own offer entries for later cause threading.
    ctx.bus.on(QuestOffered, (p, entry) => {
      const record = quests.get(p.quest);
      if (record && entry) record.offerEntryId = entry.id;
    });

    // ---------------- Triggers ----------------
    ctx.bus.on(FoodShortage, (p, entry) => {
      if (!entry) return;
      const city = ctx.services.get(CityDirectoryKey).get(p.city);
      if (!city) return;
      const qty = Math.max(3, Math.ceil((p.severity * city.population) / 40));
      const market = ctx.services.tryGet(MarketKey);
      const unitPrice = market ? market.priceOf(p.city, 'grain' as GoodId) : 3;
      offer(
        {
          kind: 'relief',
          title: `Bread for ${city.name}`,
          description: `${city.name} is starving (${p.reason}). Deliver ${qty} units of grain or bread before the granaries empty.`,
          city: p.city,
          causeChronicleId: entry.id,
          rewardCoins: Math.round(qty * unitPrice * 1.5),
          expiresTick: ctx.clock.tick + 12 * TICKS_PER_DAY,
          requirement: { type: 'deliver', items: ['grain', 'bread'], qty, city: p.city },
          dedupKey: `relief:${p.city}`,
        },
        entry.id,
      );
    });

    ctx.bus.on(FoodShortageEnded, (p) => {
      for (const q of quests.values()) {
        if (q.dedupKey === `relief:${p.city}` && (q.state === 'offered' || q.state === 'active')) {
          failQuest(q, 'the crisis passed');
        }
      }
    });

    ctx.bus.on(CaravanLost, (p, entry) => {
      if (!entry) return;
      const dir = ctx.services.get(CityDirectoryKey);
      const market = ctx.services.tryGet(MarketKey);
      const route = market?.routes().find((r) => r.id === p.route);
      const origin = route ? dir.get(route.from) : undefined;
      if (!origin) return;
      offer(
        {
          kind: 'recovery',
          title: `The caravan that never arrived`,
          description: `A caravan out of ${origin.name} vanished near (${Math.round(p.location.x)}, ${Math.round(p.location.y)}) — ${p.cause}. Find what remains and bring word (and cargo) home.`,
          city: origin.id,
          causeChronicleId: entry.id,
          rewardCoins: Math.max(15, Math.round(p.cargoValue * 0.4)),
          expiresTick: ctx.clock.tick + 20 * TICKS_PER_DAY,
          requirement: { type: 'recover', location: p.location, originCity: origin.id, stage: 0 },
          dedupKey: `recovery:${p.caravan}`,
        },
        entry.id,
      );
    });

    ctx.bus.on(PlagueOutbreak, (p, entry) => {
      if (!entry) return;
      const city = ctx.services.get(CityDirectoryKey).get(p.city);
      if (!city) return;
      const qty = Math.max(1, Math.ceil(p.infected / 50));
      offer(
        {
          kind: 'medicine',
          title: `Medicine for ${city.name}`,
          description: `${p.disease} ravages ${city.name} — ${p.infected} lie sick. Deliver ${qty} medicine.`,
          city: p.city,
          causeChronicleId: entry.id,
          rewardCoins: 40 * qty,
          expiresTick: ctx.clock.tick + 20 * TICKS_PER_DAY,
          requirement: { type: 'deliver', items: ['medicine'], qty, city: p.city },
          dedupKey: `medicine:${p.city}`,
        },
        entry.id,
      );
    });

    ctx.bus.on(PlagueEnded, (p) => {
      for (const q of quests.values()) {
        if (q.dedupKey === `medicine:${p.city}` && (q.state === 'offered' || q.state === 'active')) {
          failQuest(q, 'the plague burned out on its own');
        }
      }
    });

    ctx.bus.on(LivestockRaided, (p, entry) => {
      if (!entry) return;
      const city = ctx.services.get(CityDirectoryKey).get(p.city);
      if (!city) return;
      const needed = 3 + (ctx.rng('quest.cull').int(0, 3));
      offer(
        {
          kind: 'cull',
          title: `The ${p.predator}s of ${city.name}`,
          description: `${p.predator}s have taken ${p.losses} animals from the flocks of ${city.name}. Hunt ${needed} of them in the surrounding country.`,
          city: p.city,
          causeChronicleId: entry.id,
          rewardCoins: needed * 12,
          expiresTick: ctx.clock.tick + 24 * TICKS_PER_DAY,
          requirement: { type: 'cull', species: p.predator, region: city.region, needed, progress: 0 },
          dedupKey: `cull:${p.city}:${p.predator}`,
        },
        entry.id,
      );
    });

    ctx.bus.on(StructureDiscovered, (p, entry) => {
      if (!entry) return;
      const index = ctx.services.tryGet(StructureIndexKey);
      const structure = index?.get(p.structure);
      if (!structure || structure.danger <= 0.5 || structure.looted) return;
      const nearestCity = ctx.services.get(CityDirectoryKey).nearest(p.location);
      offer(
        {
          kind: 'delve',
          title: `Into ${structure.name}`,
          description: `${structure.name} has been found. Whatever sleeps inside, the bold could return rich — or not at all.`,
          city: nearestCity?.id,
          causeChronicleId: entry.id,
          rewardCoins: Math.round(30 + structure.danger * 120),
          requirement: { type: 'delve', structure: p.structure, location: structure.location },
          dedupKey: `delve:${p.structure}`,
        },
        entry.id,
      );
    });

    const warSupply = (city: CityId | undefined, warKey: string, entryId: ChronicleId): void => {
      if (city === undefined) return;
      const cityView = ctx.services.get(CityDirectoryKey).get(city);
      if (!cityView) return;
      offer(
        {
          kind: 'warSupply',
          title: `Arms for ${cityView.name}`,
          description: `War has come. ${cityView.name} pays well for weapons — 3 blades or spears, no questions asked.`,
          city,
          causeChronicleId: entryId,
          rewardCoins: 90,
          expiresTick: ctx.clock.tick + 32 * TICKS_PER_DAY,
          requirement: {
            type: 'deliver',
            items: ['shortsword', 'longsword', 'spear', 'dagger', 'mace'],
            qty: 3,
            city,
          },
          dedupKey: warKey,
        },
        entryId,
      );
    };

    ctx.bus.on(WarDeclared, (p, entry) => {
      if (!entry) return;
      // Arm the defender's most exposed market.
      const dir = ctx.services.get(CityDirectoryKey);
      const defenderCity = dir.cities().find((c) => c.faction === p.defender && !c.ruined);
      warSupply(defenderCity?.id, `war:${p.war}`, entry.id);
    });
    ctx.bus.on(SiegeStarted, (p, entry) => {
      if (entry) warSupply(p.city, `war:${p.war}:siege`, entry.id);
    });
    const endWarQuests = (warKeyPrefix: string, reason: string): void => {
      for (const q of quests.values()) {
        if (q.dedupKey.startsWith(warKeyPrefix) && (q.state === 'offered' || q.state === 'active')) {
          failQuest(q, reason);
        }
      }
    };
    ctx.bus.on(PeaceSigned, (p) => endWarQuests(`war:${p.war}`, 'peace was signed'));
    ctx.bus.on(SiegeEnded, (p) => endWarQuests(`war:${p.war}:siege`, 'the siege ended'));

    ctx.bus.on(CrimeCommitted, (p, entry) => {
      if (!entry || p.city === undefined) return;
      if (p.kind !== 'murder' && p.kind !== 'assault') return;
      // Only unresolved crimes (perpetrator unknown to the roster) get posted.
      if (ctx.services.get(NpcDirectoryKey).byEntity(p.perpetrator)) return;
      const city = ctx.services.get(CityDirectoryKey).get(p.city);
      if (!city) return;
      offer(
        {
          kind: 'investigation',
          title: `Blood in ${city.name}`,
          description: `A ${p.kind} shakes ${city.name} and no culprit is known. Come, walk the streets, ask questions.`,
          city: p.city,
          causeChronicleId: entry.id,
          rewardCoins: 25,
          expiresTick: ctx.clock.tick + 16 * TICKS_PER_DAY,
          requirement: { type: 'visit', city: p.city },
          dedupKey: `investigation:${entry.id}`,
        },
        entry.id,
      );
    });

    // ---------------- Progress ----------------
    ctx.bus.on(AnimalHunted, (p) => {
      for (const q of quests.values()) {
        if (q.state !== 'offered' && q.state !== 'active') continue;
        if (q.requirement.type !== 'cull') continue;
        if (q.requirement.species !== p.species || q.requirement.region !== p.region) continue;
        q.requirement.progress += p.count;
        ctx.bus.emit(QuestProgressed, {
          quest: q.id,
          note: `${q.requirement.progress}/${q.requirement.needed}`,
        });
      }
    });

    // ---------------- Board service ----------------
    const view = (q: QuestRecord): QuestView => ({
      id: q.id,
      kind: q.kind,
      title: q.title,
      description: q.description,
      city: q.city,
      giver: q.giver,
      causeChronicleId: q.causeChronicleId,
      state: q.state,
      rewardCoins: q.rewardCoins,
      expiresTick: q.expiresTick,
    });

    ctx.services.provide(QuestBoardKey, {
      offeredAt: (city) =>
        [...quests.values()].filter((q) => q.city === city && q.state === 'offered').map(view),
      all: () => [...quests.values()].map(view),
      get: (id) => {
        const q = quests.get(id);
        return q ? view(q) : undefined;
      },
      accept: (id, by) => {
        const q = quests.get(id);
        if (!q || q.state !== 'offered') return false;
        q.state = 'active';
        q.acceptedBy = by;
        ctx.bus.emit(QuestAccepted, { quest: id, by });
        return true;
      },
    });

    const failQuest = (q: QuestRecord, reason: string): void => {
      q.state = 'failed';
      ctx.bus.emit(
        QuestFailed,
        { quest: q.id, reason },
        { cause: q.offerEntryId, actors: [q.id], message: `Quest lapses: ${q.title} — ${reason}` },
      );
    };

    // ---------------- Commands ----------------
    ctx.addSystem({
      id: 'quest.commands',
      phase: 'input',
      tick: (c) => {
        const board = c.services.get(QuestBoardKey);
        for (const cmd of c.drainCommands('quest.accept')) {
          const id = Number((cmd.data as { quest?: number }).quest) as QuestId;
          const players = c.services.tryGet(PlayerKey);
          const player = players?.player();
          if (player !== undefined) board.accept(id, player);
        }
        for (const cmd of c.drainCommands('quest.complete')) {
          const id = Number((cmd.data as { quest?: number }).quest) as QuestId;
          const q = quests.get(id);
          if (!q || (q.state !== 'offered' && q.state !== 'active')) continue;
          tryComplete(c, q);
        }
      },
    });

    const tryComplete = (c: EngineContext, q: QuestRecord): void => {
      const players = c.services.tryGet(PlayerKey);
      const player = players?.player();
      const pos = player !== undefined ? c.ecs.get(player, PositionC) : undefined;
      if (!pos) return;
      const dir = c.services.get(CityDirectoryKey);
      const req = q.requirement;

      const insideCity = (city: CityId): boolean => {
        const cityView = dir.get(city);
        return cityView !== undefined && dist(pos, cityView.location) <= cityView.radius + 8;
      };

      switch (req.type) {
        case 'deliver': {
          if (!insideCity(req.city) || !players || player === undefined) return;
          // Count across all acceptable item forms, then consume.
          const inventory = players.inventoryOf(player);
          const have = req.items.reduce((sum, item) => sum + (inventory.get(item) ?? 0), 0);
          if (have < req.qty) return;
          let remaining = req.qty;
          for (const item of req.items) {
            if (remaining <= 0) break;
            remaining -= players.takeItem(player, item, remaining);
          }
          return complete(c, q, player, `delivered ${req.qty} goods to ${cityName(req.city)}`);
        }
        case 'recover': {
          if (req.stage === 0) {
            if (dist(pos, req.location) <= 8) {
              req.stage = 1;
              c.bus.emit(QuestProgressed, { quest: q.id, note: 'wreck found; return home' });
            }
            return;
          }
          if (insideCity(req.originCity) && player !== undefined) {
            return complete(c, q, player, 'brought the lost caravan home');
          }
          return;
        }
        case 'cull': {
          if (req.progress >= req.needed && player !== undefined && q.city !== undefined && insideCity(q.city)) {
            return complete(c, q, player, `culled ${req.needed} ${req.species}s`);
          }
          return;
        }
        case 'delve': {
          if (dist(pos, req.location) <= 8 && player !== undefined) {
            const index = c.services.tryGet(StructureIndexKey);
            const structure = index?.get(req.structure);
            if (structure && !structure.looted) {
              index!.markLooted(req.structure);
              c.bus.emit(
                StructureLooted,
                { structure: req.structure, kind: structure.kind, by: player, valueRecovered: q.rewardCoins },
                { location: structure.location, actors: [player], cause: q.offerEntryId, message: `${structure.name} is plundered` },
              );
            }
            return complete(c, q, player, 'returned from the depths');
          }
          return;
        }
        case 'visit': {
          if (insideCity(req.city) && player !== undefined) {
            return complete(c, q, player, 'walked the streets and asked the right questions');
          }
          return;
        }
      }
    };

    const complete = (c: EngineContext, q: QuestRecord, by: Entity, outcome: string): void => {
      q.state = 'completed';
      const players = c.services.tryGet(PlayerKey);
      players?.adjustCoins(by, q.rewardCoins);
      c.bus.emit(
        QuestCompleted,
        { quest: q.id, by, outcome },
        {
          cause: q.offerEntryId,
          actors: [q.id, by, ...(q.city !== undefined ? [q.city] : [])],
          message: `Quest completed: ${q.title} — ${outcome} (${q.rewardCoins} coins)`,
        },
      );
    };

    // ---------------- Expiry ----------------
    ctx.addSystem({
      id: 'quest.expiry',
      phase: 'quest',
      cadence: CADENCE.daily,
      tick: (c) => {
        for (const q of quests.values()) {
          if ((q.state === 'offered' || q.state === 'active') && q.expiresTick !== undefined && c.clock.tick > q.expiresTick) {
            failQuest(q, 'expired');
          }
        }
      },
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'quest',
      version: 1,
      capture: () => ({ quests: [...quests.values()], nextId: ids.capture() }),
      restore: (data) => {
        const d = data as { quests: QuestRecord[]; nextId: number };
        quests.clear();
        for (const q of d.quests) quests.set(q.id, q);
        ids.restore(d.nextId);
      },
    });
  },
};
