/**
 * City module: procedural living cities replacing villages. Cities are sited
 * on real geography, laid out deterministically, and evolve daily — food,
 * population, stability, plagues, festivals, sieges, collapse. Player
 * settlements register here (foundSettlement) and become real cities.
 */

import type { Entity } from '../core/ecs.js';
import {
  type CityId,
  DISEASES,
  REGION_SIZE,
  regionIdOfCell,
  regionOf,
  type WorldPos,
} from '../core/domain.js';
import { IdAllocator } from '../core/ids.js';
import { dist } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import { Rng, deriveSeed } from '../core/rng.js';
import {
  CityDirectoryKey,
  MarketKey,
  type CityView,
  WorldQueryKey,
} from '../core/services.js';
import { TICKS_PER_YEAR } from '../core/time.js';
import {
  CaravanArrived,
  CityAbandoned,
  CityChangedHands,
  CityFestival,
  CityFounded,
  CityGrew,
  CityLeaderChanged,
  CityOverrun,
  CityShrank,
  DistrictBuilt,
  FoodShortage,
  FoodShortageEnded,
  LivestockRaided,
  NaturalDisaster,
  NpcMovedIn,
  PlagueEnded,
  PlagueOutbreak,
  SettlementFounded,
  SiegeEnded,
  SiegeStarted,
} from '../core/worldEvents.js';
import {
  type CityLayout,
  type CityRecord,
  cityName,
  districtsFor,
  generateLayout,
  pickSpecialization,
  radiusFor,
  scoreSite,
} from './model.js';

const SEASON_FOOD: Record<string, number> = { spring: 0.9, summer: 1.2, autumn: 1.5, winter: 0.2 };

/** Per-engine founding step, wired in init() and invoked from postInit(). */
const foundingByCtx = new WeakMap<EngineContext, () => void>();

export const cityModule: GameModule = {
  id: 'city',
  dependsOn: ['world'],

  init(ctx: EngineContext) {
    const records = new Map<CityId, CityRecord>();
    const layouts = new Map<CityId, CityLayout>();
    const ids = new IdAllocator<CityId>();
    /** Delayed plague seeds: cityId -> day it may erupt. */
    let pendingInfections: [CityId, number, number | undefined][] = [];

    const view = (r: CityRecord): CityView => ({
      id: r.id,
      name: r.name,
      location: r.location,
      region: r.region,
      specialization: r.specialization,
      population: r.population,
      wealth: r.wealth,
      foodReserveDays: r.foodReserveDays,
      stability: r.stability,
      faction: r.faction,
      leader: r.leader,
      foundedTick: r.foundedTick,
      ruined: r.ruined,
      playerFounded: r.playerFounded,
      districts: layoutOf(r).districts,
      radius: r.radius,
    });

    const layoutOf = (r: CityRecord): CityLayout => {
      let layout = layouts.get(r.id);
      if (!layout) {
        layout = generateLayout(r);
        layouts.set(r.id, layout);
      }
      return layout;
    };

    const createRecord = (
      pos: WorldPos,
      spec: CityRecord['specialization'],
      population: number,
      opts: { name?: string; ruined?: boolean; playerFounded?: boolean; foundedTick?: number; fertility?: number },
    ): CityRecord => {
      const id = ids.allocate();
      const seed = deriveSeed(ctx.worldSeed, 'city', id);
      const rng = new Rng(seed);
      const record: CityRecord = {
        id,
        seed,
        name: opts.name ?? cityName(rng, regionOf(pos)),
        location: pos,
        region: regionOf(pos),
        specialization: spec,
        population,
        lastEmittedPop: population,
        capacity: Math.max(600, 500 + (opts.fertility ?? 0.4) * 30000 * (spec === 'tradeCapital' ? 1.5 : 1)),
        avgFertility: opts.fertility ?? 0.4,
        wealth: population * (spec === 'tradeCapital' ? 3 : 1.5),
        foodReserveDays: 45,
        stability: 0.7,
        foundedTick: opts.foundedTick ?? ctx.clock.tick,
        ruined: opts.ruined ?? false,
        playerFounded: opts.playerFounded ?? false,
        radius: radiusFor(population),
        shortage: false,
        siege: false,
        plague: null,
        connectivity: 0,
        collapseDays: 0,
        builtDistricts: districtsFor({ population, specialization: spec } as CityRecord),
      };
      records.set(id, record);
      return record;
    };

    // ---------------- CityDirectory service ----------------
    ctx.services.provide(CityDirectoryKey, {
      cities: () => [...records.values()].map(view),
      get: (id) => {
        const r = records.get(id);
        return r ? view(r) : undefined;
      },
      nearest: (pos, maxDist = Infinity) => {
        let best: CityRecord | undefined;
        let bestD = maxDist;
        for (const r of records.values()) {
          if (r.ruined) continue;
          const d = dist(r.location, pos);
          if (d <= bestD) {
            bestD = d;
            best = r;
          }
        }
        return best ? view(best) : undefined;
      },
      cityAt: (pos) => {
        for (const r of records.values()) {
          if (dist(r.location, pos) <= r.radius) return view(r);
        }
        return undefined;
      },
      citiesIn: (region) => [...records.values()].filter((r) => r.region === region).map(view),
      buildingsOf: (id) => {
        const r = records.get(id);
        return r ? layoutOf(r).buildings : [];
      },
      adjustPopulation: (id, delta) => {
        const r = records.get(id);
        if (!r) return;
        r.population = Math.max(0, r.population + delta);
        r.radius = radiusFor(r.population);
      },
      foundSettlement: (name, location, founder) => {
        const r = createRecord(location, 'frontierTown', 0, {
          name,
          playerFounded: true,
          fertility: sampleFertility(location),
        });
        r.stability = 0.6;
        r.foodReserveDays = 20;
        ctx.bus.emit(
          SettlementFounded,
          { city: r.id, name, location, founder },
          { location, region: r.region, actors: [founder], message: `The settlement of ${name} is founded` },
        );
        ctx.bus.emit(
          CityFounded,
          { city: r.id, name, location, specialization: 'frontierTown', byPlayer: true },
          { location, region: r.region, message: `${name} joins the map of the living world` },
        );
        return r.id;
      },
    });

    const sampleFertility = (pos: WorldPos): number => {
      const world = ctx.services.get(WorldQueryKey);
      let f = 0;
      for (const [dx, dy] of [[0, 0], [10, 0], [-10, 0], [0, 10], [0, -10]] as const) {
        f += world.fertilityAt(pos.x + dx, pos.y + dy) / 5;
      }
      return f;
    };

    // ---------------- Daily dynamics ----------------
    ctx.addSystem({
      id: 'city.daily',
      phase: 'city',
      cadence: CADENCE.daily,
      tick: (c) => {
        const rng = c.rng('city.daily');
        const season = c.clock.season;
        for (const r of records.values()) {
          if (r.ruined || r.population <= 0) continue;

          // Food: production vs consumption, expressed in reserve-days drift.
          const seasonFactor = SEASON_FOOD[season] ?? 1;
          const specBonus = r.specialization === 'farmingTown' ? 1.35 : 1;
          const production =
            (0.55 + r.avgFertility * 0.9) * seasonFactor * specBonus * (r.siege ? 0.5 : 1) * (r.plague ? 0.8 : 1) +
            Math.min(0.3, r.connectivity * 0.02);
          r.foodReserveDays = Math.max(0, Math.min(120, r.foodReserveDays + (production - 1)));

          if (!r.shortage && r.foodReserveDays < 15) {
            r.shortage = true;
            const severity = Math.min(1, 1 - r.foodReserveDays / 15);
            c.bus.emit(
              FoodShortage,
              { city: r.id, severity, reason: r.siege ? 'siege' : seasonFactor < 0.5 ? 'winter dearth' : 'failed harvests' },
              {
                location: r.location,
                region: r.region,
                actors: [r.id],
                message: `${r.name} is running out of food (${Math.round(r.foodReserveDays)} days of reserves left)`,
              },
            );
          } else if (r.shortage && r.foodReserveDays > 25) {
            r.shortage = false;
            c.bus.emit(FoodShortageEnded, { city: r.id }, { actors: [r.id] });
          }

          // Population: logistic growth scaled by food & stability; famine bites.
          const foodFactor = r.foodReserveDays < 5 ? -1 : Math.min(1, r.foodReserveDays / 30);
          let delta: number;
          if (foodFactor < 0) {
            delta = -r.population * 0.012;
          } else {
            delta =
              0.004 * r.population * (1 - r.population / r.capacity) * foodFactor * (0.4 + r.stability * 0.6);
          }
          if (r.plague) delta -= r.population * rng.float(0.005, 0.02);
          if (r.siege) delta -= r.population * 0.002;
          r.population = Math.max(0, r.population + delta);
          r.radius = radiusFor(r.population);

          const emitThreshold = Math.max(25, r.lastEmittedPop * 0.01);
          if (r.population - r.lastEmittedPop >= emitThreshold) {
            c.bus.emit(CityGrew, { city: r.id, population: Math.round(r.population), delta: Math.round(r.population - r.lastEmittedPop) });
            r.lastEmittedPop = r.population;
            // New districts unlock as the city grows.
            for (const kind of districtsFor(r)) {
              if (!r.builtDistricts.includes(kind)) {
                r.builtDistricts.push(kind);
                layouts.delete(r.id);
                c.bus.emit(
                  DistrictBuilt,
                  { city: r.id, district: kind },
                  { actors: [r.id], location: r.location, message: `${r.name} raises a new ${kind} district` },
                );
              }
            }
          } else if (r.lastEmittedPop - r.population >= emitThreshold) {
            c.bus.emit(CityShrank, {
              city: r.id,
              population: Math.round(r.population),
              delta: Math.round(r.population - r.lastEmittedPop),
              reason: r.plague ? 'plague' : r.shortage ? 'famine' : r.siege ? 'siege' : 'decline',
            });
            r.lastEmittedPop = r.population;
          }

          // Stability drift and festivals.
          let drift = 0.01;
          if (r.shortage) drift -= 0.03;
          if (r.plague) drift -= 0.025;
          if (r.siege) drift -= 0.04;
          r.stability = Math.max(0, Math.min(1, r.stability + drift));
          if (r.stability > 0.75 && r.foodReserveDays > 40 && rng.chance(0.015)) {
            const kind = rng.pick(['harvest feast', 'founding day', 'masked revel', 'lantern night']);
            r.stability = Math.min(1, r.stability + 0.05);
            c.bus.emit(
              CityFestival,
              { city: r.id, kind },
              { actors: [r.id], location: r.location, message: `${r.name} celebrates a ${kind}` },
            );
          }

          // Plague lifecycle.
          if (r.plague) {
            r.plague.daysLeft--;
            r.plague.deaths += Math.round(r.population * 0.01);
            if (r.plague.daysLeft <= 0) {
              c.bus.emit(
                PlagueEnded,
                { city: r.id, disease: r.plague.disease as never, deaths: r.plague.deaths },
                {
                  actors: [r.id],
                  location: r.location,
                  cause: r.plague.causeId,
                  message: `The ${r.plague.disease} burns out in ${r.name}, leaving ${r.plague.deaths} dead`,
                },
              );
              r.plague = null;
            }
          } else if (r.population > 2000 && rng.chance(0.0004 * (r.population / 5000) * (1 + r.connectivity * 0.1))) {
            startPlague(c, r, undefined);
          }

          r.connectivity *= 0.98;

          // Collapse.
          if (r.population < 30 || r.stability <= 0.05) {
            r.collapseDays++;
            if (r.population < 30 || r.collapseDays > 12) {
              r.ruined = true;
              c.bus.emit(
                CityAbandoned,
                { city: r.id, reason: r.population < 30 ? 'depopulation' : 'anarchy' },
                { actors: [r.id], location: r.location, message: `${r.name} is abandoned; its streets fall silent` },
              );
            }
          } else {
            r.collapseDays = 0;
          }
        }

        // Delayed plague seeds from infected trade partners.
        const today = c.clock.day;
        pendingInfections = pendingInfections.filter(([cityId, day, causeId]) => {
          if (day > today) return true;
          const r = records.get(cityId);
          if (r && !r.ruined && !r.plague && c.rng('city.plague').chance(0.4)) {
            startPlague(c, r, causeId);
          }
          return false;
        });
      },
    });

    const startPlague = (c: EngineContext, r: CityRecord, causeId: number | undefined): void => {
      const rng = c.rng('city.plague');
      const disease = rng.pick([...DISEASES]);
      const infected = Math.round(r.population * rng.float(0.05, 0.2));
      r.plague = { disease, infected, daysLeft: rng.int(6, 20), deaths: 0, causeId };
      c.bus.emit(
        PlagueOutbreak,
        { city: r.id, disease, infected },
        {
          actors: [r.id],
          location: r.location,
          region: r.region,
          cause: causeId,
          message: `${disease} breaks out in ${r.name} — ${infected} souls infected`,
        },
      );
    };

    // Thread PlagueEnded back to its own outbreak's chronicle entry.
    ctx.bus.on(PlagueOutbreak, (p, entry) => {
      const r = records.get(p.city);
      if (r?.plague && entry) r.plague.causeId = entry.id;
    });

    // ---------------- Listeners ----------------
    ctx.bus.on(LivestockRaided, (p, entry) => {
      const r = records.get(p.city);
      if (!r || r.ruined) return;
      r.foodReserveDays = Math.max(0, r.foodReserveDays - Math.min(10, p.losses / 4));
      r.stability = Math.max(0, r.stability - 0.02);
      void entry;
    });

    ctx.bus.on(NaturalDisaster, (p, entry) => {
      for (const r of records.values()) {
        if (r.ruined || r.region !== p.region) continue;
        r.stability = Math.max(0, r.stability - 0.15);
        const losses = Math.round(r.population * 0.02);
        r.population = Math.max(0, r.population - losses);
        if (losses > 20) {
          ctx.bus.emit(
            CityShrank,
            { city: r.id, population: Math.round(r.population), delta: -losses, reason: p.kind },
            { cause: entry?.id, actors: [r.id] },
          );
        }
      }
    });

    ctx.bus.on(SiegeStarted, (p) => {
      const r = records.get(p.city);
      if (r) {
        r.siege = true;
        r.stability = Math.max(0, r.stability - 0.2);
      }
    });
    ctx.bus.on(SiegeEnded, (p) => {
      const r = records.get(p.city);
      if (r) {
        r.siege = false;
        r.stability = Math.min(1, r.stability + 0.05);
      }
    });
    ctx.bus.on(CityChangedHands, (p) => {
      const r = records.get(p.city);
      if (!r) return;
      r.faction = p.to;
      if (p.how === 'conquest') r.stability = Math.max(0, r.stability - 0.2);
    });
    ctx.bus.on(CityOverrun, (p, entry) => {
      const r = records.get(p.city);
      if (!r || r.ruined) return;
      if (r.population < 800) {
        r.ruined = true;
        ctx.bus.emit(
          CityAbandoned,
          { city: r.id, reason: 'overrun' },
          { cause: entry?.id, actors: [r.id], location: r.location, message: `${r.name} falls and is left to the crows` },
        );
      } else {
        r.stability = Math.max(0, r.stability - 0.35);
        r.population *= 0.85;
      }
    });
    ctx.bus.on(CityLeaderChanged, (p) => {
      const r = records.get(p.city);
      if (r) r.leader = p.leader;
    });
    ctx.bus.on(NpcMovedIn, (p) => {
      const r = records.get(p.city);
      if (r && r.playerFounded) r.population += 1;
    });
    ctx.bus.on(CaravanArrived, (p, entry) => {
      const r = records.get(p.to);
      if (!r) return;
      r.connectivity += 1;
      r.wealth += p.cargoValue * 0.05;
      // Plague spread along trade: if the route's origin is infected, seed us.
      const market = ctx.services.tryGet(MarketKey);
      const route = market?.routes().find((rt) => rt.id === p.route);
      if (route) {
        const origin = records.get(route.from === p.to ? route.to : route.from);
        if (origin?.plague && !r.plague && !r.ruined) {
          pendingInfections.push([r.id, ctx.clock.day + 3, entry?.id]);
        }
      }
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'city',
      version: 1,
      capture: () => ({
        records: [...records.values()],
        nextId: ids.capture(),
        pendingInfections,
      }),
      restore: (data) => {
        const d = data as { records: CityRecord[]; nextId: number; pendingInfections: typeof pendingInfections };
        records.clear();
        layouts.clear();
        for (const r of d.records) records.set(r.id, r);
        ids.restore(d.nextId);
        pendingInfections = d.pendingInfections;
      },
    });

    // ---------------- Founding (postInit) ----------------
    foundingByCtx.set(ctx, () => {
      const world = ctx.services.get(WorldQueryKey);
      const rng = ctx.rng('city.founding');
      const candidates: { score: ReturnType<typeof scoreSite>; region: string }[] = [];

      for (let ry = -4; ry <= 4; ry++) {
        for (let rx = -4; rx <= 4; rx++) {
          const regionSeed = new Rng(deriveSeed(ctx.worldSeed, 'city.sites', rx, ry));
          let best: ReturnType<typeof scoreSite> = null;
          for (let i = 0; i < 24; i++) {
            const x = rx * REGION_SIZE + regionSeed.int(24, REGION_SIZE - 24);
            const y = ry * REGION_SIZE + regionSeed.int(24, REGION_SIZE - 24);
            const s = scoreSite(world, x, y);
            if (s && (!best || s.total > best.total)) best = s;
          }
          if (best && best.total > 1.1) candidates.push({ score: best, region: regionIdOfCell(rx, ry) });
        }
      }

      candidates.sort((a, b) => b.score!.total - a.score!.total);
      const placed: WorldPos[] = [];
      for (const { score } of candidates) {
        if (placed.length >= 12) break;
        const s = score!;
        if (placed.some((p) => dist(p, s.pos) < 384)) continue;
        placed.push(s.pos);

        const central = dist(s.pos, { x: 0, y: 0 }) < REGION_SIZE * 2;
        const spec = pickSpecialization(rng, s, central);
        // Log-distributed population: many small towns, few metropolises.
        const magnitude = Math.exp(rng.float(Math.log(300), Math.log(20000)));
        const population = Math.round(magnitude * (spec === 'tradeCapital' ? 1.6 : 1));
        const yearsAgo = rng.int(30, 250);
        const foundedTick = -yearsAgo * TICKS_PER_YEAR;
        const ruined = rng.chance(0.15);

        const r = createRecord(s.pos, spec, ruined ? 0 : population, {
          ruined,
          foundedTick,
          fertility: s.fertility,
        });

        if (ruined) {
          const fall = rng.pick(['overrun by monsters from the deep roads', 'consumed by plague', 'destroyed in a forgotten war']);
          const founding = ctx.chronicle.append(foundedTick, 'city:founded', { city: r.id }, {
            location: r.location,
            actors: [r.id],
            message: `${r.name} is founded, ${yearsAgo} years before the present age`,
          });
          const fallYears = rng.int(5, Math.max(6, yearsAgo - 5));
          ctx.chronicle.append(-fallYears * TICKS_PER_YEAR, 'city:fell', { city: r.id, how: fall }, {
            location: r.location,
            actors: [r.id],
            cause: founding.id,
            message: `${r.name} is ${fall}; only ruins remain`,
          });
        } else {
          ctx.chronicle.append(foundedTick, 'city:founded', { city: r.id }, {
            location: r.location,
            actors: [r.id],
            message: `${r.name} is founded as a ${spec} (${yearsAgo} years ago)`,
          });
          ctx.bus.emit(
            CityFounded,
            { city: r.id, name: r.name, location: r.location, specialization: spec, byPlayer: false },
            { location: r.location, region: r.region, actors: [r.id], message: `${r.name}, a ${spec} of ${population} souls, stands among the living cities` },
          );
        }
      }
    });
  },

  postInit(ctx: EngineContext) {
    foundingByCtx.get(ctx)?.();
  },
};
