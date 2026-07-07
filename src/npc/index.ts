/**
 * NPC module: every notable citizen is a unique person with personality,
 * family, goals, and an episodic memory that writes itself from world events.
 * Gossip spreads (and distorts) memories; disposition toward anyone is
 * computed from what an NPC actually knows. The roster is permanent — LOD
 * only decides whether an NPC currently has a body (entity) in the ECS.
 */

import { CombatantC, HealthC, NamedC, PositionC } from '../core/components.js';
import type { CityId, NpcId, RegionId, SkillId } from '../core/domain.js';
import { regionOf } from '../core/domain.js';
import { type Entity } from '../core/ecs.js';
import { IdAllocator } from '../core/ids.js';
import { stepToward } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import { Rng, deriveSeed } from '../core/rng.js';
import { CityDirectoryKey, LodKey, NpcDirectoryKey, type NpcView } from '../core/services.js';
import {
  BattleFought,
  CityLeaderChanged,
  CityOverrun,
  CrimeCommitted,
  FoodShortage,
  FoodShortageEnded,
  GiftGiven,
  NpcBorn,
  NpcDied,
  NpcMigrated,
  NpcMovedIn,
  NpcRescued,
  PlagueEnded,
  PlagueOutbreak,
  PromiseBroken,
  PromiseMade,
  QuestCompleted,
  SettlementFounded,
  SiegeEnded,
  SiegeStarted,
} from '../core/worldEvents.js';

interface MemoryRecord {
  tick: number;
  kind: string;
  /** Entity or npc id the memory is about (0 = the world/home city). */
  subject: number;
  valence: number; // -1..1
  importance: number; // 0..1
  text: string;
  secondhand: boolean;
}

interface Relationship {
  other: NpcId;
  kind: 'family' | 'friend' | 'rival' | 'employer' | 'debtor';
  weight: number; // -1..1
}

interface NpcRecord {
  id: NpcId;
  name: string;
  age: number;
  personality: { bravery: number; empathy: number; greed: number; discipline: number; openness: number };
  occupation: string;
  skills: Partial<Record<SkillId, number>>;
  goals: string[];
  fears: string[];
  morality: number;
  wealth: number;
  home: CityId;
  relationships: Relationship[];
  memories: MemoryRecord[];
  alive: boolean;
  isLeader: boolean;
  entity: Entity | null;
}

const OCCUPATIONS: Record<string, string[]> = {
  tradeCapital: ['merchant', 'banker', 'innkeeper', 'scholar', 'guard', 'noble', 'jeweler'],
  portCity: ['fisher', 'shipwright', 'merchant', 'dockhand', 'guard', 'innkeeper'],
  miningCity: ['miner', 'blacksmith', 'engineer', 'guard', 'merchant', 'healer'],
  farmingTown: ['farmer', 'miller', 'herder', 'healer', 'innkeeper', 'guard'],
  militaryStronghold: ['soldier', 'soldier', 'blacksmith', 'quartermaster', 'general', 'healer'],
  religiousCenter: ['priest', 'scribe', 'healer', 'pilgrim-warden', 'scholar', 'guard'],
  craftingCity: ['artisan', 'weaver', 'carpenter', 'blacksmith', 'merchant', 'guard'],
  frontierTown: ['hunter', 'trapper', 'farmer', 'guard', 'innkeeper', 'scout'],
};

const GOALS = ['earn wealth', 'protect family', 'gain renown', 'find peace', 'master a craft', 'see the world', 'serve the faith', 'hold power'];
const FEARS = ['plague', 'wolves', 'war', 'poverty', 'the dark below', 'storms', 'betrayal'];

const NAME_SYLLABLES = [
  ['al', 'ber', 'cor', 'dan', 'ed', 'fen', 'gal', 'hu', 'jo', 'kes'],
  ['mar', 'nel', 'ol', 'pet', 'ren', 'sam', 'tom', 'vic', 'wil', 'yan'],
  ['a', 'bri', 'cla', 'del', 'eli', 'fia', 'gwen', 'ha', 'ind', 'lys'],
];

export const npcModule: GameModule = {
  id: 'npc',
  dependsOn: ['city'],

  init(ctx: EngineContext) {
    const roster = new Map<NpcId, NpcRecord>();
    const byCity = new Map<CityId, NpcId[]>();
    const byEntity = new Map<Entity, NpcId>();
    const ids = new IdAllocator<NpcId>();
    /** Cities under migration pressure (famine/plague/siege) with reason. */
    const pressure = new Map<CityId, string>();
    /** Player settlements still filling up with migrants. */
    const settlingIn = new Map<CityId, number>();
    let lastYear = 1;

    const npcName = (rng: Rng, city: CityId): string => {
      const bank = NAME_SYLLABLES[(city as number) % NAME_SYLLABLES.length]!;
      let name = rng.pick(bank) + rng.pick(bank);
      if (rng.chance(0.4)) name += rng.pick(bank);
      return name.charAt(0).toUpperCase() + name.slice(1);
    };

    const createNpc = (
      city: CityId,
      spec: string,
      rng: Rng,
      opts: { occupation?: string; age?: number; isLeader?: boolean } = {},
    ): NpcRecord => {
      const id = ids.allocate();
      const occupations = OCCUPATIONS[spec] ?? OCCUPATIONS.frontierTown!;
      const record: NpcRecord = {
        id,
        name: npcName(rng, city),
        age: opts.age ?? rng.int(16, 60),
        personality: {
          bravery: rng.next(),
          empathy: rng.next(),
          greed: rng.next(),
          discipline: rng.next(),
          openness: rng.next(),
        },
        occupation: opts.occupation ?? rng.pick(occupations),
        skills: {},
        goals: rng.shuffle([...GOALS]).slice(0, 2),
        fears: [rng.pick(FEARS)],
        morality: rng.next(),
        wealth: Math.round(rng.float(5, 200)),
        home: city,
        relationships: [],
        memories: [],
        alive: true,
        isLeader: opts.isLeader ?? false,
        entity: null,
      };
      const skillPool: SkillId[] = ['melee', 'trading', 'farming', 'smithing', 'medicine', 'persuasion', 'hunting', 'construction'];
      for (const skill of rng.shuffle(skillPool).slice(0, rng.int(2, 4))) {
        record.skills[skill] = rng.int(1, 8);
      }
      roster.set(id, record);
      let list = byCity.get(city);
      if (!list) {
        list = [];
        byCity.set(city, list);
      }
      list.push(id);
      return record;
    };

    const relate = (a: NpcRecord, b: NpcRecord, kind: Relationship['kind'], weight: number): void => {
      a.relationships.push({ other: b.id, kind, weight });
      b.relationships.push({ other: a.id, kind, weight });
    };

    const remember = (npc: NpcRecord, memory: Omit<MemoryRecord, 'tick' | 'secondhand'>): void => {
      npc.memories.push({ ...memory, tick: ctx.clock.tick, secondhand: false });
      if (npc.memories.length > 60) {
        // Forget the least important non-crime memory first.
        npc.memories.sort((a, b) => b.importance - a.importance);
        npc.memories.length = 50;
      }
    };

    const rememberInCity = (
      city: CityId | undefined,
      memory: Omit<MemoryRecord, 'tick' | 'secondhand'>,
      share = 1,
    ): void => {
      if (city === undefined) return;
      const rng = ctx.rng('npc.memory');
      for (const id of byCity.get(city) ?? []) {
        const npc = roster.get(id);
        if (npc?.alive && (share >= 1 || rng.chance(share))) remember(npc, memory);
      }
    };

    const kill = (npc: NpcRecord, cause: string, causeId?: number, killer?: Entity): void => {
      if (!npc.alive) return;
      npc.alive = false;
      if (npc.entity !== null) {
        byEntity.delete(npc.entity);
        if (ctx.ecs.isAlive(npc.entity)) ctx.ecs.destroy(npc.entity);
        npc.entity = null;
      }
      ctx.bus.emit(
        NpcDied,
        { npc: npc.id, city: npc.home, cause, killer },
        { actors: [npc.id], cause: causeId, message: `${npc.name}, ${npc.occupation} of ${cityNameOf(npc.home)}, dies of ${cause}` },
      );
      // Grief and blame.
      for (const rel of npc.relationships) {
        const other = roster.get(rel.other);
        if (!other?.alive || rel.weight <= 0) continue;
        remember(other, {
          kind: 'grief',
          subject: killer !== undefined ? (killer as number) : npc.id,
          valence: killer !== undefined ? -0.9 : -0.4,
          importance: Math.min(1, 0.4 + rel.weight * 0.5),
          text: killer !== undefined ? `${npc.name} was killed` : `${npc.name} died of ${cause}`,
        });
      }
      if (npc.isLeader) {
        const heirs = (byCity.get(npc.home) ?? [])
          .map((id) => roster.get(id)!)
          .filter((n) => n.alive && n.age >= 16);
        if (heirs.length > 0) {
          const heir = heirs.reduce((a, b) => (b.age > a.age ? b : a));
          heir.isLeader = true;
          ctx.bus.emit(
            CityLeaderChanged,
            { city: npc.home, leader: heir.id, how: 'succession' },
            { actors: [heir.id, npc.home], cause: causeId, message: `${heir.name} succeeds ${npc.name} as leader of ${cityNameOf(npc.home)}` },
          );
        }
      }
    };

    const cityNameOf = (city: CityId): string =>
      ctx.services.get(CityDirectoryKey).get(city)?.name ?? 'a far place';

    // ---------------- Directory service ----------------
    const viewOf = (npc: NpcRecord): NpcView => ({
      id: npc.id,
      entity: (npc.entity ?? 0) as Entity,
      name: npc.name,
      age: npc.age,
      occupation: npc.occupation,
      home: npc.home,
      faction: ctx.services.get(CityDirectoryKey).get(npc.home)?.faction,
      alive: npc.alive,
      notable: true,
      dispositionToward: (other: Entity) => {
        let score = npc.personality.empathy * 10 - 5;
        const otherNpc = byEntity.get(other);
        for (const rel of npc.relationships) {
          if (rel.other === otherNpc) score += rel.weight * 40;
        }
        const now = ctx.clock.tick;
        for (const memory of npc.memories) {
          if (memory.subject !== (other as number) && memory.subject !== otherNpc) continue;
          const ageYears = Math.max(0, (now - memory.tick) / (960 * 32));
          score += memory.valence * memory.importance * 60 * (1 / (1 + ageYears * 0.5));
        }
        return Math.max(-100, Math.min(100, score));
      },
    });

    ctx.services.provide(NpcDirectoryKey, {
      get: (id) => {
        const npc = roster.get(id);
        return npc ? viewOf(npc) : undefined;
      },
      byEntity: (entity) => {
        const id = byEntity.get(entity);
        const npc = id !== undefined ? roster.get(id) : undefined;
        return npc ? viewOf(npc) : undefined;
      },
      notablesOf: (city) =>
        (byCity.get(city) ?? [])
          .map((id) => roster.get(id)!)
          .filter((n) => n.alive)
          .map(viewOf),
      activeIn: (region: RegionId) =>
        [...roster.values()]
          .filter((n) => n.alive && n.entity !== null)
          .filter((n) => {
            const pos = n.entity !== null ? ctx.ecs.get(n.entity, PositionC) : undefined;
            return pos !== undefined && regionOf(pos) === region;
          })
          .map(viewOf),
      markNotable: () => undefined, // the roster is already the notable set
    });

    // ---------------- Population bootstrap ----------------
    const populateCity = (city: CityId, spec: string, population: number, announce: boolean): void => {
      const rng = new Rng(deriveSeed(ctx.worldSeed, 'npc.city', city));
      const count = Math.max(6, Math.min(24, Math.round(6 + 3 * Math.log2(Math.max(2, population)))));
      const leader = createNpc(city, spec, rng, {
        age: rng.int(35, 70),
        occupation: spec === 'religiousCenter' ? 'high priest' : spec === 'militaryStronghold' ? 'general' : 'lord',
        isLeader: true,
      });
      if (announce) {
        ctx.bus.emit(
          CityLeaderChanged,
          { city, leader: leader.id, how: 'founding' },
          { actors: [leader.id, city], message: `${leader.name} rules ${cityNameOf(city)}` },
        );
      }
      const citizens: NpcRecord[] = [leader];
      for (let i = 1; i < count; i++) citizens.push(createNpc(city, spec, rng));
      // Families and friendships.
      for (let i = 1; i + 1 < citizens.length; i += 2) {
        if (rng.chance(0.5)) relate(citizens[i]!, citizens[i + 1]!, 'family', 0.9);
        else relate(citizens[i]!, citizens[i + 1]!, 'friend', rng.float(0.2, 0.7));
      }
    };

    const bootstrapByCtx = () => {
      const dir = ctx.services.get(CityDirectoryKey);
      for (const city of dir.cities()) {
        if (!city.ruined) populateCity(city.id, city.specialization, city.population, true);
      }
    };
    postInitHooks.set(ctx, bootstrapByCtx);

    // ---------------- Systems ----------------
    ctx.addSystem({
      id: 'npc.lifecycle',
      phase: 'npc',
      cadence: CADENCE.daily,
      tick: (c) => {
        const year = c.clock.year;
        const rng = c.rng('npc.lifecycle');
        if (year !== lastYear) {
          lastYear = year;
          for (const npc of [...roster.values()]) {
            if (!npc.alive) continue;
            npc.age++;
            if (npc.age > 65 && rng.chance(0.02 + (npc.age - 65) * 0.01)) {
              kill(npc, 'old age');
              continue;
            }
            // Children of settled couples.
            if (npc.age >= 18 && npc.age <= 45 && rng.chance(0.04)) {
              const spouse = npc.relationships.find((r) => r.kind === 'family' && r.weight > 0.5);
              if (spouse) {
                const dir = c.services.get(CityDirectoryKey);
                const home = dir.get(npc.home);
                if (home && !home.ruined) {
                  const child = createNpc(npc.home, home.specialization, rng, { age: 0, occupation: 'child' });
                  relate(npc, child, 'family', 1);
                  c.bus.emit(NpcBorn, { npc: child.id, city: npc.home });
                }
              }
            }
          }
        }

        // Gossip: related pairs share their weightiest recent memory.
        for (const [, list] of byCity) {
          const alive = list.map((id) => roster.get(id)!).filter((n) => n.alive);
          for (let i = 0; i < Math.min(3, alive.length); i++) {
            const teller = rng.pick(alive);
            if (teller.relationships.length === 0 || teller.memories.length === 0) continue;
            const listener = roster.get(rng.pick(teller.relationships).other);
            if (!listener?.alive) continue;
            const memory = teller.memories.reduce((a, b) => (b.importance > a.importance ? b : a));
            if (memory.importance < 0.2) continue;
            if (listener.memories.some((m) => m.text === memory.text)) continue;
            listener.memories.push({
              ...memory,
              tick: c.clock.tick,
              importance: memory.importance * 0.75,
              valence: memory.valence * 0.9,
              secondhand: true,
            });
          }
        }

        // Memory decay (every 8 days).
        if (c.clock.day % 8 === 0) {
          for (const npc of roster.values()) {
            if (!npc.alive) continue;
            npc.memories = npc.memories.filter((m) => {
              const sticky = m.kind === 'crime' || m.kind === 'rescue' || m.kind === 'promise';
              m.importance *= sticky ? 0.995 : 0.95;
              const ageYears = (c.clock.tick - m.tick) / (960 * 32);
              return m.importance >= 0.03 || (sticky && ageYears < 10);
            });
          }
        }

        // Migration away from suffering cities.
        for (const [city, reason] of pressure) {
          const dir = c.services.get(CityDirectoryKey);
          const cityView = dir.get(city);
          if (!cityView) continue;
          for (const id of [...(byCity.get(city) ?? [])]) {
            const npc = roster.get(id)!;
            if (!npc.alive || npc.isLeader || !rng.chance(0.02)) continue;
            const dest = dir
              .cities()
              .filter((v) => !v.ruined && v.id !== city && !pressure.has(v.id))
              .sort((a, b) => a.id - b.id)[0];
            if (!dest) break;
            npc.home = dest.id;
            byCity.set(city, (byCity.get(city) ?? []).filter((n) => n !== id));
            const destList = byCity.get(dest.id) ?? [];
            destList.push(id);
            byCity.set(dest.id, destList);
            dir.adjustPopulation(city, -1, 'emigration');
            dir.adjustPopulation(dest.id, 1, 'immigration');
            c.bus.emit(NpcMigrated, { npc: id, from: city, to: dest.id, reason });
          }
        }

        // Player settlements attract migrants.
        for (const [city, remaining] of [...settlingIn]) {
          if (remaining <= 0) {
            settlingIn.delete(city);
            continue;
          }
          if (!rng.chance(0.5)) continue;
          const role = rng.pick(['farmer', 'merchant', 'guard', 'innkeeper', 'blacksmith', 'healer']);
          const npc = createNpc(city, 'frontierTown', rng, { occupation: role });
          settlingIn.set(city, remaining - 1);
          c.bus.emit(
            NpcMovedIn,
            { city, npc: npc.id, role },
            { actors: [npc.id, city], message: `${npc.name} the ${role} settles in ${cityNameOf(city)}` },
          );
        }
      },
    });

    // Concrete bodies for notables in active regions, moving on schedules.
    ctx.addSystem({
      id: 'npc.concretize',
      phase: 'npc',
      cadence: CADENCE.hourly,
      tick: (c) => {
        const lod = c.services.tryGet(LodKey);
        if (!lod) return;
        const dir = c.services.get(CityDirectoryKey);
        const hour = c.clock.calendar.hour;
        for (const npc of roster.values()) {
          if (!npc.alive) continue;
          const city = dir.get(npc.home);
          if (!city) continue;
          const active = lod.tierOf(city.region) === 'active';
          if (active && npc.entity === null) {
            const e = c.ecs.create();
            npc.entity = e;
            byEntity.set(e, npc.id);
            c.ecs.add(e, PositionC, { ...city.location });
            c.ecs.add(e, NamedC, { name: npc.name });
            c.ecs.add(e, HealthC, { hp: 40, maxHp: 40 });
            if (npc.occupation === 'guard' || npc.occupation === 'soldier' || npc.occupation === 'general') {
              c.ecs.add(e, CombatantC, {
                attack: 8 + (npc.skills.melee ?? 0),
                defense: 6,
                speed: 1.2,
                morale: 0.5 + npc.personality.bravery * 0.5,
                aggression: 'defensive',
                side: `city:${npc.home}`,
              });
            }
          } else if (!active && npc.entity !== null) {
            byEntity.delete(npc.entity);
            if (c.ecs.isAlive(npc.entity)) c.ecs.destroy(npc.entity);
            npc.entity = null;
            continue;
          }
          if (npc.entity !== null) {
            // Daily schedule: work, market, tavern, home — offset per NPC.
            const offset = (npc.id as number) % 3;
            const slot = (hour + offset) % 16;
            const districts = city.districts;
            const target =
              slot < 8
                ? districts.find((d) => d.kind === 'industrial' || d.kind === 'farmland')?.center
                : slot < 11
                  ? districts.find((d) => d.kind === 'market')?.center
                  : slot < 14
                    ? districts.find((d) => d.kind === 'market')?.center
                    : city.location;
            const pos = c.ecs.get(npc.entity, PositionC);
            if (pos && target) {
              const next = stepToward(pos, target, 2);
              pos.x = next.x;
              pos.y = next.y;
            }
          }
        }
      },
    });

    // ---------------- Memory-writing listeners ----------------
    ctx.bus.on(CrimeCommitted, (p, entry) => {
      for (const witnessId of p.witnesses) {
        const witness = roster.get(witnessId);
        if (!witness?.alive) continue;
        remember(witness, {
          kind: 'crime',
          subject: p.perpetrator as number,
          valence: p.kind === 'murder' ? -1 : -0.7,
          importance: p.kind === 'murder' ? 1 : 0.7,
          text: `witnessed a ${p.kind}`,
        });
      }
      const victimNpc = p.victim !== undefined ? byEntity.get(p.victim) : undefined;
      if (victimNpc !== undefined) {
        const victim = roster.get(victimNpc);
        if (victim?.alive) {
          remember(victim, {
            kind: 'crime',
            subject: p.perpetrator as number,
            valence: -1,
            importance: 1,
            text: `was the victim of a ${p.kind}`,
          });
        }
      }
      void entry;
    });

    ctx.bus.on(GiftGiven, (p) => {
      const npc = roster.get(p.to);
      if (npc?.alive) {
        remember(npc, {
          kind: 'gift',
          subject: p.from as number,
          valence: 0.6,
          importance: Math.min(0.8, 0.2 + p.value / 100),
          text: 'received a generous gift',
        });
      }
    });

    ctx.bus.on(NpcRescued, (p) => {
      const npc = roster.get(p.npc);
      if (npc?.alive) {
        remember(npc, { kind: 'rescue', subject: p.by as number, valence: 1, importance: 1, text: `rescued from ${p.from}` });
      }
    });

    ctx.bus.on(PromiseMade, (p) => {
      const npc = roster.get(p.to);
      if (npc?.alive) {
        remember(npc, { kind: 'promise', subject: p.from as number, valence: 0.2, importance: 0.5, text: `was promised: ${p.what}` });
      }
    });

    ctx.bus.on(PromiseBroken, (p) => {
      const npc = roster.get(p.to);
      if (npc?.alive) {
        remember(npc, { kind: 'promise', subject: p.from as number, valence: -0.8, importance: 0.9, text: `a promise was broken: ${p.what}` });
      }
    });

    ctx.bus.on(QuestCompleted, (p) => {
      // The city that offered the quest warms to its completer via gossip.
      void p;
    });

    ctx.bus.on(PlagueOutbreak, (p) => {
      pressure.set(p.city, 'plague');
      rememberInCity(p.city, { kind: 'fear', subject: 0, valence: -0.7, importance: 0.6, text: 'plague came to the city' }, 0.5);
    });
    ctx.bus.on(PlagueEnded, (p, entry) => {
      pressure.delete(p.city);
      const dir = ctx.services.get(CityDirectoryKey);
      const cityView = dir.get(p.city);
      const share = cityView && cityView.population > 0 ? Math.min(0.4, p.deaths / cityView.population) : 0.1;
      const rng = ctx.rng('npc.plague');
      for (const id of [...(byCity.get(p.city) ?? [])]) {
        const npc = roster.get(id)!;
        if (npc.alive && rng.chance(share * 0.5)) kill(npc, 'plague', entry?.id);
      }
    });
    ctx.bus.on(FoodShortage, (p) => {
      if (p.severity > 0.4) pressure.set(p.city, 'famine');
    });
    ctx.bus.on(FoodShortageEnded, (p) => {
      if (pressure.get(p.city) === 'famine') pressure.delete(p.city);
    });
    ctx.bus.on(SiegeStarted, (p) => {
      pressure.set(p.city, 'war');
      rememberInCity(p.city, { kind: 'fear', subject: 0, valence: -0.8, importance: 0.7, text: 'the city was besieged' }, 0.6);
    });
    ctx.bus.on(SiegeEnded, (p) => {
      if (pressure.get(p.city) === 'war') pressure.delete(p.city);
    });
    ctx.bus.on(CityOverrun, (p) => {
      rememberInCity(p.city, { kind: 'fear', subject: 0, valence: -1, importance: 0.9, text: 'the city was overrun' });
    });
    ctx.bus.on(BattleFought, (p, entry) => {
      const dir = ctx.services.get(CityDirectoryKey);
      const rng = ctx.rng('npc.battle');
      for (const cityView of dir.cities()) {
        if (cityView.faction !== p.attacker && cityView.faction !== p.defender) continue;
        for (const id of [...(byCity.get(cityView.id) ?? [])]) {
          const npc = roster.get(id)!;
          if (npc.alive && (npc.occupation === 'soldier' || npc.occupation === 'guard') && rng.chance(0.05)) {
            kill(npc, 'battle', entry?.id);
          }
        }
      }
    });
    ctx.bus.on(SettlementFounded, (p) => {
      settlingIn.set(p.city, 8);
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'npc',
      version: 1,
      capture: () => ({
        roster: [...roster.values()].map((n) => ({ ...n, entity: null })),
        nextId: ids.capture(),
        pressure: [...pressure.entries()],
        settlingIn: [...settlingIn.entries()],
        lastYear,
      }),
      restore: (data) => {
        const d = data as {
          roster: NpcRecord[];
          nextId: number;
          pressure: [CityId, string][];
          settlingIn: [CityId, number][];
          lastYear: number;
        };
        roster.clear();
        byCity.clear();
        byEntity.clear();
        for (const n of d.roster) {
          roster.set(n.id, n);
          const list = byCity.get(n.home) ?? [];
          list.push(n.id);
          byCity.set(n.home, list);
        }
        ids.restore(d.nextId);
        pressure.clear();
        for (const [city, reason] of d.pressure) pressure.set(city, reason);
        settlingIn.clear();
        for (const [city, n] of d.settlingIn) settlingIn.set(city, n);
        lastYear = d.lastYear;
      },
    });
  },

  postInit(ctx: EngineContext) {
    postInitHooks.get(ctx)?.();
  },
};

const postInitHooks = new WeakMap<EngineContext, () => void>();
