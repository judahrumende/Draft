/**
 * Faction module: kingdoms and city-states cluster from real cities, then
 * live — taxing, arming, scheming, warring, besieging, rebelling, and
 * discovering technologies. Wars resolve statistically at cold LOD
 * (Lanchester-flavored attrition) but their sieges, conquests and collapses
 * land as concrete chronicle events the rest of the simulation reacts to.
 * postInit also writes ~200 years of pre-history the player can uncover.
 */

import {
  type CityId,
  type DiplomaticStance,
  type FactionId,
  type FactionKind,
  TECHS,
  type TechId,
  type WarId,
} from '../core/domain.js';
import { IdAllocator } from '../core/ids.js';
import { dist } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import { Rng, deriveSeed } from '../core/rng.js';
import {
  CityDirectoryKey,
  FactionDirectoryKey,
  NpcDirectoryKey,
  type CityView,
  type FactionView,
} from '../core/services.js';
import { TICKS_PER_YEAR } from '../core/time.js';
import {
  AllianceFormed,
  BattleFought,
  CityAbandoned,
  CityChangedHands,
  CityOverrun,
  FactionCollapsed,
  FactionFormed,
  NpcDied,
  PeaceSigned,
  Rebellion,
  SiegeEnded,
  SiegeStarted,
  TechDiscovered,
  TradeRouteClosed,
  TradeRouteOpened,
  WarDeclared,
} from '../core/worldEvents.js';

interface FactionRecord {
  id: FactionId;
  name: string;
  kind: FactionKind;
  capital?: CityId;
  cities: CityId[];
  leader?: number;
  techs: TechId[];
  treasury: number;
  might: number;
  collapsed: boolean;
  grudges: Record<number, number>;
}

interface WarRecord {
  id: WarId;
  attacker: FactionId;
  defender: FactionId;
  startDay: number;
  lastBattleDay: number;
  attackerLosses: number;
  defenderLosses: number;
  siege: { city: CityId; endDay: number } | null;
  declaredEntry?: number;
}

const NAME_PARTS = {
  prefix: ['Vor', 'Cal', 'Ther', 'Mar', 'Osk', 'Bel', 'Dra', 'Hal', 'Ker', 'Sol'],
  suffix: ['mark', 'gard', 'onia', 'heim', 'reach', 'wick', 'land', 'oria', 'moor', 'fell'],
  style: ['Kingdom of', 'Realm of', 'League of', 'Dominion of', 'Free Cities of'],
};

const postInitHooks = new WeakMap<EngineContext, () => void>();

export const factionModule: GameModule = {
  id: 'faction',
  dependsOn: ['city', 'npc'],

  init(ctx: EngineContext) {
    const factions = new Map<FactionId, FactionRecord>();
    const stances = new Map<string, DiplomaticStance>();
    const wars = new Map<WarId, WarRecord>();
    const factionIds = new IdAllocator<FactionId>();
    const warIds = new IdAllocator<WarId>();
    /** Faction pairs with open trade routes (dampens war pressure). */
    let tradePairs = new Map<string, number>();

    const key = (a: FactionId, b: FactionId): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const stanceOf = (a: FactionId, b: FactionId): DiplomaticStance =>
      a === b ? 'alliance' : (stances.get(key(a, b)) ?? 'neutral');

    const mightCapOf = (f: FactionRecord, dir = ctx.services.get(CityDirectoryKey)): number =>
      f.cities.reduce((sum, id) => sum + (dir.get(id)?.population ?? 0), 0) / 20 + 20;

    const view = (f: FactionRecord): FactionView => ({
      id: f.id,
      name: f.name,
      kind: f.kind,
      capital: f.capital,
      cities: f.cities,
      leader: f.leader as never,
      techs: f.techs,
      treasury: f.treasury,
      might: f.might,
      collapsed: f.collapsed,
    });

    ctx.services.provide(FactionDirectoryKey, {
      factions: () => [...factions.values()].map(view),
      get: (id) => {
        const f = factions.get(id);
        return f ? view(f) : undefined;
      },
      factionOf: (city) => {
        for (const f of factions.values()) {
          if (!f.collapsed && f.cities.includes(city)) return f.id;
        }
        return undefined;
      },
      stance: stanceOf,
      hasTech: (id, tech) => factions.get(id)?.techs.includes(tech) ?? false,
    });

    const factionName = (rng: Rng): string => {
      const root = rng.pick(NAME_PARTS.prefix) + rng.pick(NAME_PARTS.suffix);
      return `${rng.pick(NAME_PARTS.style)} ${root}`;
    };

    const removeCity = (city: CityId): void => {
      for (const f of factions.values()) {
        const idx = f.cities.indexOf(city);
        if (idx >= 0) {
          f.cities.splice(idx, 1);
          if (f.capital === city) f.capital = f.cities[0];
          if (f.cities.length === 0 && f.kind !== 'banditClan' && !f.collapsed) {
            f.collapsed = true;
            ctx.bus.emit(
              FactionCollapsed,
              { faction: f.id, reason: 'lost all cities' },
              { actors: [f.id], message: `The ${f.name} collapses, its last city gone` },
            );
          }
        }
      }
    };

    // ---------------- Founding & pre-history ----------------
    postInitHooks.set(ctx, () => {
      const dir = ctx.services.get(CityDirectoryKey);
      const npcs = ctx.services.get(NpcDirectoryKey);
      const rng = ctx.rng('faction.founding');
      const unassigned = dir
        .cities()
        .filter((c) => !c.ruined && !c.playerFounded)
        .sort((a, b) => b.population - a.population);

      const clusters: CityView[][] = [];
      const taken = new Set<CityId>();
      for (const seedCity of unassigned) {
        if (taken.has(seedCity.id)) continue;
        const cluster = [seedCity];
        taken.add(seedCity.id);
        for (const other of unassigned) {
          if (!taken.has(other.id) && dist(seedCity.location, other.location) < 800) {
            cluster.push(other);
            taken.add(other.id);
          }
        }
        clusters.push(cluster);
      }

      for (const cluster of clusters) {
        const capital = cluster[0]!;
        const kind: FactionKind =
          cluster.length >= 3
            ? 'kingdom'
            : capital.specialization === 'religiousCenter'
              ? 'religiousOrder'
              : capital.specialization === 'tradeCapital'
                ? 'merchantGuild'
                : 'cityState';
        const record: FactionRecord = {
          id: factionIds.allocate(),
          name: factionName(rng),
          kind,
          capital: capital.id,
          cities: cluster.map((c) => c.id),
          leader: npcs.notablesOf(capital.id).find(() => true)?.id,
          techs: [],
          treasury: cluster.reduce((sum, c) => sum + c.population, 0) / 10,
          might: cluster.reduce((sum, c) => sum + c.population, 0) / 25,
          collapsed: false,
          grudges: {},
        };
        factions.set(record.id, record);
        ctx.bus.emit(
          FactionFormed,
          { faction: record.id, name: record.name, kind, homeCity: capital.id },
          { actors: [record.id, capital.id], message: `The ${record.name} rises, ruled from ${capital.name}` },
        );
        for (const c of cluster) {
          ctx.bus.emit(CityChangedHands, { city: c.id, to: record.id, how: 'founding' });
        }
      }

      // Bandit clans lurk near the ruins.
      const ruinCount = dir.cities().filter((c) => c.ruined).length;
      for (let i = 0; i < Math.min(2, Math.max(1, ruinCount)); i++) {
        const record: FactionRecord = {
          id: factionIds.allocate(),
          name: `The ${rng.pick(['Red', 'Black', 'Ash', 'Broken'])} ${rng.pick(['Daggers', 'Wolves', 'Crows', 'Chains'])}`,
          kind: 'banditClan',
          cities: [],
          techs: [],
          treasury: 50,
          might: rng.int(15, 40),
          collapsed: false,
          grudges: {},
        };
        factions.set(record.id, record);
        ctx.bus.emit(
          FactionFormed,
          { faction: record.id, name: record.name, kind: 'banditClan' },
          { actors: [record.id], message: `${record.name}, a bandit clan, haunts the old ruins` },
        );
      }

      // Initial stances.
      const living = [...factions.values()].filter((f) => f.kind !== 'banditClan');
      for (let i = 0; i < living.length; i++) {
        for (let j = i + 1; j < living.length; j++) {
          const a = living[i]!;
          const b = living[j]!;
          stances.set(key(a.id, b.id), rng.chance(0.3) ? 'tradePact' : rng.chance(0.2) ? 'hostile' : 'neutral');
        }
      }
      for (const bandit of [...factions.values()].filter((f) => f.kind === 'banditClan')) {
        for (const f of living) stances.set(key(bandit.id, f.id), 'hostile');
      }

      // ---- Pre-history: ~200 years of chronicle the player can uncover ----
      const eras = ['the Sundering', 'the Long Winter', 'the Wolf Years', 'the Golden Peace'];
      let prior = ctx.chronicle.append(-200 * TICKS_PER_YEAR, 'history:era', {}, {
        message: `Two hundred years ago: the age remembered as ${rng.pick(eras)} begins`,
      });
      const ruined = dir.cities().filter((c) => c.ruined);
      const precursor = factionName(rng);
      for (const ruin of ruined) {
        const yearsAgo = rng.int(60, 180);
        prior = ctx.chronicle.append(-yearsAgo * TICKS_PER_YEAR, 'history:war', { city: ruin.id }, {
          cause: prior.id,
          actors: [ruin.id],
          location: ruin.location,
          message: `${precursor} marches on ${ruin.name}; the city never recovers`,
        });
      }
      const heroName = rng.pick(['Aldric', 'Sera', 'Kelvane', 'Morwen']) + ' the ' + rng.pick(['Unbowed', 'Grey', 'Lastborn']);
      ctx.chronicle.append(-rng.int(40, 120) * TICKS_PER_YEAR, 'history:legend', {}, {
        cause: prior.id,
        message: `${heroName} slays the terror of the deep roads; songs are still sung`,
      });
      for (const f of living) {
        const tech = rng.pick([...TECHS]);
        if (!f.techs.includes(tech)) {
          f.techs.push(tech);
          ctx.chronicle.append(-rng.int(10, 90) * TICKS_PER_YEAR, 'history:tech', { faction: f.id, tech }, {
            actors: [f.id],
            message: `The ${f.name} masters ${tech} in the years before the present age`,
          });
        }
      }
    });

    // ---------------- Daily: treasury, wars, sieges, bandits ----------------
    ctx.addSystem({
      id: 'faction.daily',
      phase: 'faction',
      cadence: CADENCE.daily,
      tick: (c) => {
        const dir = c.services.get(CityDirectoryKey);
        const rng = c.rng('faction.war');
        const day = c.clock.day;

        for (const f of factions.values()) {
          if (f.collapsed) continue;
          const tax = f.cities.reduce((sum, id) => sum + (dir.get(id)?.population ?? 0), 0) * 0.002;
          f.treasury = Math.max(0, f.treasury + tax - f.might * 0.05);
          const cap = mightCapOf(f, dir);
          const atWar = [...wars.values()].some(
            (w) => w.attacker === f.id || w.defender === f.id,
          );
          if (!atWar && f.might < cap) f.might = Math.min(cap, f.might + cap * 0.005);
        }

        for (const war of [...wars.values()]) {
          const attacker = factions.get(war.attacker)!;
          const defender = factions.get(war.defender)!;
          if (attacker.collapsed || defender.collapsed) {
            wars.delete(war.id);
            continue;
          }

          if (war.siege) {
            if (day >= war.siege.endDay) {
              const cityView = dir.get(war.siege.city);
              const ratio = attacker.might / Math.max(1, defender.might);
              const captured = cityView !== undefined && rng.chance(Math.min(0.85, 0.35 * ratio * (1.3 - (cityView.stability ?? 0.5))));
              c.bus.emit(
                SiegeEnded,
                { war: war.id, city: war.siege.city, attacker: attacker.id, outcome: captured ? 'captured' : 'repelled' },
                {
                  actors: [attacker.id, war.siege.city],
                  cause: war.declaredEntry,
                  location: cityView?.location,
                  message: captured
                    ? `${cityView?.name ?? 'The city'} falls to the ${attacker.name}`
                    : `${cityView?.name ?? 'The city'} repels the ${attacker.name} from its walls`,
                },
              );
              if (captured && cityView) {
                removeCity(war.siege.city);
                attacker.cities.push(war.siege.city);
                dir.adjustPopulation(war.siege.city, -Math.round(cityView.population * 0.08), 'siege');
                c.bus.emit(CityChangedHands, { city: war.siege.city, from: defender.id, to: attacker.id, how: 'conquest' });
                defender.grudges[attacker.id] = (defender.grudges[attacker.id] ?? 0) + 2;
              }
              war.siege = null;
            }
            continue;
          }

          if (day - war.lastBattleDay >= 10) {
            war.lastBattleDay = day;
            const total = attacker.might + defender.might;
            const attackerLosses = Math.round(defender.might * rng.float(0.05, 0.15));
            const defenderLosses = Math.round(attacker.might * rng.float(0.05, 0.15));
            attacker.might = Math.max(1, attacker.might - attackerLosses);
            defender.might = Math.max(1, defender.might - defenderLosses);
            attacker.treasury = Math.max(0, attacker.treasury - attackerLosses);
            defender.treasury = Math.max(0, defender.treasury - defenderLosses);
            war.attackerLosses += attackerLosses;
            war.defenderLosses += defenderLosses;
            const victor = defenderLosses > attackerLosses * 1.2 ? attacker : attackerLosses > defenderLosses * 1.2 ? defender : null;
            const battleground = dir.get(defender.capital ?? defender.cities[0] ?? attacker.cities[0]!)?.location ?? { x: 0, y: 0 };
            c.bus.emit(
              BattleFought,
              {
                war: war.id,
                attacker: attacker.id,
                defender: defender.id,
                location: battleground,
                attackerLosses,
                defenderLosses,
                victor: victor?.id ?? null,
              },
              {
                actors: [attacker.id, defender.id],
                cause: war.declaredEntry,
                location: battleground,
                message: victor
                  ? `The ${victor.name} wins a battle against the ${(victor === attacker ? defender : attacker).name}`
                  : `The ${attacker.name} and the ${defender.name} bleed each other in an indecisive battle`,
              },
            );

            // A dominant attacker lays siege to a defender city.
            if (attacker.might > defender.might * 1.4 && defender.cities.length > 0) {
              const target = defender.cities[0]!;
              war.siege = { city: target, endDay: day + rng.int(6, 16) };
              c.bus.emit(
                SiegeStarted,
                { war: war.id, city: target, attacker: attacker.id },
                {
                  actors: [attacker.id, target],
                  cause: war.declaredEntry,
                  location: dir.get(target)?.location,
                  message: `The ${attacker.name} lays siege to ${dir.get(target)?.name ?? 'a city'}`,
                },
              );
            }

            // War weariness → peace.
            const weariness = (war.attackerLosses + war.defenderLosses) / Math.max(20, total) + (day - war.startDay) / 200;
            if (weariness > 0.8) {
              wars.delete(war.id);
              stances.set(key(attacker.id, defender.id), 'neutral');
              c.bus.emit(
                PeaceSigned,
                { war: war.id, a: attacker.id, b: defender.id },
                { actors: [attacker.id, defender.id], cause: war.declaredEntry, message: `Peace is signed between the ${attacker.name} and the ${defender.name}` },
              );
            }
          }
        }

        // Bandit raids.
        if (day % 20 === 0) {
          for (const bandit of factions.values()) {
            if (bandit.kind !== 'banditClan' || bandit.collapsed) continue;
            const targets = dir.cities().filter((v) => !v.ruined && v.population > 50);
            if (targets.length === 0) continue;
            const target = targets.reduce((a, b) => (b.population < a.population ? b : a));
            if (!rng.chance(0.5)) continue;
            const militia = target.population / 40;
            if (target.population < 600 && bandit.might > militia * 2 && rng.chance(0.3)) {
              c.bus.emit(
                CityOverrun,
                { city: target.id, by: 'bandits' },
                { actors: [target.id, bandit.id], location: target.location, message: `${bandit.name} overruns ${target.name}` },
              );
            } else {
              dir.adjustPopulation(target.id, -Math.round(Math.min(20, bandit.might / 4)), 'bandit raid');
              bandit.treasury += 20;
            }
          }
        }
      },
    });

    // ---------------- Seasonal: diplomacy, rebellion, technology ----------------
    ctx.addSystem({
      id: 'faction.diplomacy',
      phase: 'faction',
      cadence: CADENCE.seasonal,
      tick: (c) => {
        const dir = c.services.get(CityDirectoryKey);
        const npcs = c.services.get(NpcDirectoryKey);
        const rng = c.rng('faction.diplomacy');
        const living = [...factions.values()].filter((f) => !f.collapsed && f.kind !== 'banditClan');

        for (let i = 0; i < living.length; i++) {
          for (let j = i + 1; j < living.length; j++) {
            const a = living[i]!;
            const b = living[j]!;
            const stance = stanceOf(a.id, b.id);
            if (stance === 'war') continue;

            // Border friction: their cities close to each other.
            let friction = 0;
            for (const ca of a.cities) {
              for (const cb of b.cities) {
                const va = dir.get(ca);
                const vb = dir.get(cb);
                if (va && vb && dist(va.location, vb.location) < 600) friction += 0.3;
              }
            }
            const leaderA = a.leader !== undefined ? npcs.get(a.leader as never) : undefined;
            void leaderA;
            const aggression = rng.float(0, 0.4); // leader temperament folded into seeded variance
            const grudge = (a.grudges[b.id] ?? 0) * 0.2 + (b.grudges[a.id] ?? 0) * 0.2;
            const trade = (tradePairs.get(key(a.id, b.id)) ?? 0) * 0.4;
            // Expansionism: a clearly stronger realm smells opportunity even
            // across distance; open hostility feeds on itself.
            const ambition = a.might > b.might * 1.3 || b.might > a.might * 1.3 ? 0.3 : 0;
            const hostility = stance === 'hostile' ? 0.25 : 0;
            const pressure =
              friction + aggression + grudge + ambition + hostility - trade -
              (stance === 'alliance' || stance === 'tradePact' ? 0.6 : 0);

            if (pressure > 0.6 && rng.chance(0.5)) {
              const war: WarRecord = {
                id: warIds.allocate(),
                attacker: a.might >= b.might ? a.id : b.id,
                defender: a.might >= b.might ? b.id : a.id,
                startDay: c.clock.day,
                lastBattleDay: c.clock.day,
                attackerLosses: 0,
                defenderLosses: 0,
                siege: null,
              };
              wars.set(war.id, war);
              stances.set(key(a.id, b.id), 'war');
              const attacker = factions.get(war.attacker)!;
              const defender = factions.get(war.defender)!;
              const cause = friction > grudge ? 'border raids over contested marches' : 'an old grudge rekindled';
              c.bus.emit(
                WarDeclared,
                { war: war.id, aggressor: war.attacker, defender: war.defender, cause },
                { actors: [war.attacker, war.defender], message: `The ${attacker.name} declares war on the ${defender.name} — ${cause}` },
              );
              const entry = c.chronicle.latest(1)[0];
              war.declaredEntry = entry?.id;
            } else if (pressure < -0.3 && stance === 'neutral' && rng.chance(0.2)) {
              stances.set(key(a.id, b.id), 'alliance');
              c.bus.emit(
                AllianceFormed,
                { a: a.id, b: b.id },
                { actors: [a.id, b.id], message: `The ${a.name} and the ${b.name} swear alliance` },
              );
            }
          }
        }

        // Rebellions in unstable cities.
        for (const f of living) {
          for (const cityId of [...f.cities]) {
            const cityView = dir.get(cityId);
            if (!cityView || cityView.stability >= 0.25 || cityView.ruined) continue;
            if (!rng.chance(0.3)) continue;
            c.bus.emit(
              Rebellion,
              { faction: f.id, city: cityId },
              { actors: [f.id, cityId], location: cityView.location, message: `${cityView.name} rises in rebellion against the ${f.name}` },
            );
            if (rng.chance(0.5)) {
              removeCity(cityId);
              const rebel: FactionRecord = {
                id: factionIds.allocate(),
                name: factionName(rng),
                kind: 'cityState',
                capital: cityId,
                cities: [cityId],
                techs: [...f.techs],
                treasury: 50,
                might: cityView.population / 30,
                collapsed: false,
                grudges: { [f.id]: 2 },
              };
              factions.set(rebel.id, rebel);
              stances.set(key(rebel.id, f.id), 'hostile');
              c.bus.emit(
                FactionFormed,
                { faction: rebel.id, name: rebel.name, kind: 'cityState', homeCity: cityId },
                { actors: [rebel.id, cityId], message: `${cityView.name} declares itself the ${rebel.name}` },
              );
              c.bus.emit(CityChangedHands, { city: cityId, from: f.id, to: rebel.id, how: 'rebellion' });
            }
          }
        }

        // Technology.
        for (const f of living) {
          const undiscovered = TECHS.filter((t) => !f.techs.includes(t));
          if (undiscovered.length > 0 && rng.chance(Math.min(0.3, f.treasury / 5000))) {
            const tech = rng.pick(undiscovered);
            f.techs.push(tech);
            f.might *= 1.05;
            c.bus.emit(
              TechDiscovered,
              { faction: f.id, tech },
              { actors: [f.id], message: `The ${f.name} masters ${tech}` },
            );
          }
        }
      },
    });

    // ---------------- Listeners ----------------
    ctx.bus.on(NpcDied, (p) => {
      for (const f of factions.values()) {
        if (f.leader === (p.npc as number) && !f.collapsed && f.capital !== undefined) {
          const heirs = ctx.services.get(NpcDirectoryKey).notablesOf(f.capital);
          f.leader = heirs.find((n) => n.alive)?.id;
        }
      }
    });
    ctx.bus.on(CityAbandoned, (p) => removeCity(p.city));
    ctx.bus.on(CityOverrun, (p) => removeCity(p.city));
    ctx.bus.on(TradeRouteOpened, (p) => {
      const dir = ctx.services.get(CityDirectoryKey);
      const fa = dir.get(p.from)?.faction;
      const fb = dir.get(p.to)?.faction;
      if (fa !== undefined && fb !== undefined && fa !== fb) {
        tradePairs.set(key(fa, fb), (tradePairs.get(key(fa, fb)) ?? 0) + 1);
      }
    });
    ctx.bus.on(TradeRouteClosed, () => {
      // Conservative: decay all pairs slightly rather than track route ids.
      for (const [k, v] of tradePairs) tradePairs.set(k, Math.max(0, v - 0.5));
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'faction',
      version: 1,
      capture: () => ({
        factions: [...factions.values()],
        stances: [...stances.entries()],
        wars: [...wars.values()],
        nextFaction: factionIds.capture(),
        nextWar: warIds.capture(),
        tradePairs: [...tradePairs.entries()],
      }),
      restore: (data) => {
        const d = data as {
          factions: FactionRecord[];
          stances: [string, DiplomaticStance][];
          wars: WarRecord[];
          nextFaction: number;
          nextWar: number;
          tradePairs: [string, number][];
        };
        factions.clear();
        for (const f of d.factions) factions.set(f.id, f);
        stances.clear();
        for (const [k, s] of d.stances) stances.set(k, s);
        wars.clear();
        for (const w of d.wars) wars.set(w.id, w);
        factionIds.restore(d.nextFaction);
        warIds.restore(d.nextWar);
        tradePairs = new Map(d.tradePairs);
      },
    });
  },

  postInit(ctx: EngineContext) {
    postInitHooks.get(ctx)?.();
  },
};
