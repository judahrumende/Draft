/**
 * Economy module: per-city markets with supply/demand price discovery, trade
 * routes that open where price spreads beat transport cost and danger, and
 * caravans that physically cross the map — vulnerable to bandits, beasts and
 * weather. Player trades (Market.buy/sell) move the same state the AI uses.
 */

import {
  type CaravanId,
  type CityId,
  type GoodId,
  regionOf,
  type RouteId,
  type WorldPos,
} from '../core/domain.js';
import { IdAllocator } from '../core/ids.js';
import { dist, stepToward } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import {
  type CaravanView,
  CityDirectoryKey,
  MarketKey,
  type TradeRouteView,
  WeatherKey,
} from '../core/services.js';
import {
  CaravanArrived,
  CaravanDeparted,
  CaravanLost,
  FoodShortage,
  PeaceSigned,
  PriceCrash,
  PriceSpike,
  TradeRouteClosed,
  TradeRouteOpened,
  WarDeclared,
} from '../core/worldEvents.js';
import { ALL_GOODS, CONSUMPTION, GOOD_DEFS, PRODUCTION } from './goods.js';

interface MarketGood {
  supply: number;
  demand: number;
  price: number;
  /** Hysteresis flag so each spike/crash episode chronicles once. */
  episode: 'spike' | 'crash' | null;
}

interface RouteRecord {
  id: RouteId;
  from: CityId;
  to: CityId;
  goods: GoodId[];
  danger: number;
  active: boolean;
  unprofitableEvals: number;
  lastDepartureDay: number;
}

interface CaravanRecord {
  id: CaravanId;
  route: RouteId;
  from: CityId;
  to: CityId;
  position: WorldPos;
  cargo: [GoodId, number][];
  cargoValue: number;
}

const CARAVAN_SPEED = 150; // tiles per day
const ROUTE_RANGE = 1500;

export const economyModule: GameModule = {
  id: 'economy',
  dependsOn: ['city'],

  init(ctx: EngineContext) {
    const markets = new Map<CityId, Map<GoodId, MarketGood>>();
    const routes = new Map<RouteId, RouteRecord>();
    const caravans = new Map<CaravanId, CaravanRecord>();
    const routeIds = new IdAllocator<RouteId>();
    const caravanIds = new IdAllocator<CaravanId>();
    /** Faction pairs at war, tracked from events ("a|b" with a<b). */
    let warPairs = new Set<string>();
    /** Cities with an active demand surge (food shortage), by day it ends. */
    const demandSurges = new Map<CityId, number>();

    const marketOf = (city: CityId): Map<GoodId, MarketGood> => {
      let m = markets.get(city);
      if (!m) {
        m = new Map();
        const cityView = ctx.services.get(CityDirectoryKey).get(city);
        const production = cityView ? PRODUCTION[cityView.specialization] : {};
        for (const good of ALL_GOODS) {
          const def = GOOD_DEFS[good];
          const produces = (production as Partial<Record<GoodId, number>>)[good] ?? 0;
          m.set(good, {
            supply: 50 + produces * 5,
            demand: 50,
            price: def.base * (produces > 0 ? 0.8 : 1.1),
            episode: null,
          });
        }
        markets.set(city, m);
      }
      return m;
    };

    // ---------------- Market service ----------------
    ctx.services.provide(MarketKey, {
      priceOf: (city, good) => marketOf(city).get(good)!.price,
      supplyOf: (city, good) => marketOf(city).get(good)!.supply,
      demandOf: (city, good) => marketOf(city).get(good)!.demand,
      buy: (city, good, quantity) => {
        const g = marketOf(city).get(good)!;
        const fill = Math.max(0, Math.min(Math.floor(quantity), Math.floor(g.supply * 0.5)));
        if (fill === 0) return { filled: 0, cost: 0 };
        // Slippage: average price over the depletion path.
        const impact = fill / Math.max(1, g.supply);
        const cost = fill * g.price * (1 + impact / 2);
        g.supply -= fill;
        g.price = Math.min(GOOD_DEFS[good].base * 5, g.price * (1 + impact * 0.5));
        return { filled: fill, cost };
      },
      sell: (city, good, quantity) => {
        const g = marketOf(city).get(good)!;
        const fill = Math.max(0, Math.min(Math.floor(quantity), Math.ceil(g.demand * 0.5)));
        if (fill === 0) return { filled: 0, revenue: 0 };
        const impact = fill / Math.max(1, g.demand);
        const revenue = fill * g.price * (1 - impact / 2);
        g.supply += fill;
        g.price = Math.max(GOOD_DEFS[good].base * 0.25, g.price * (1 - impact * 0.4));
        return { filled: fill, revenue };
      },
      routes: () => [...routes.values()].map(routeView),
      routesFrom: (city) =>
        [...routes.values()].filter((r) => r.active && (r.from === city || r.to === city)).map(routeView),
      caravans: () => [...caravans.values()].map(caravanView),
    });

    const routeView = (r: RouteRecord): TradeRouteView => ({
      id: r.id,
      from: r.from,
      to: r.to,
      goods: r.goods,
      danger: r.danger,
      active: r.active,
    });
    const caravanView = (c: CaravanRecord): CaravanView => ({
      id: c.id,
      route: c.route,
      position: c.position,
      cargoValue: c.cargoValue,
    });

    // ---------------- Daily market clearing ----------------
    ctx.addSystem({
      id: 'economy.markets',
      phase: 'economy',
      cadence: CADENCE.daily,
      tick: (c) => {
        const cities = c.services.get(CityDirectoryKey).cities();
        const season = c.clock.season;
        const seasonFarm = season === 'autumn' ? 1.5 : season === 'winter' ? 0.4 : 1;
        for (const city of cities) {
          if (city.ruined) continue;
          const market = marketOf(city.id);
          const per1000 = city.population / 1000;
          const production = PRODUCTION[city.specialization];
          const surge = (demandSurges.get(city.id) ?? -1) >= c.clock.day;
          for (const good of ALL_GOODS) {
            const def = GOOD_DEFS[good];
            const g = market.get(good)!;
            const isFarmGood = good === 'grain' || good === 'vegetables' || good === 'fruit' || good === 'livestock';
            // Hinterland self-provisioning: every city covers ~75% of its own
            // staple consumption; specialization and trade fight over the rest.
            const selfProvision = def.cls === 'staple' ? (CONSUMPTION[good] ?? 0) * per1000 * 0.75 : 0;
            const produced =
              ((production as Partial<Record<GoodId, number>>)[good] ?? 0) * per1000 * (isFarmGood ? seasonFarm : 1) +
              selfProvision;
            let consumed = (CONSUMPTION[good] ?? 0) * per1000;
            if (city.specialization === 'militaryStronghold' && (good === 'weapons' || good === 'armor')) {
              consumed += per1000 * 3;
            }
            if (surge && (good === 'grain' || good === 'bread')) consumed *= 2.2;

            // Exponential smoothing toward current flows.
            g.supply = Math.max(1, g.supply * 0.9 + produced * 1.2);
            g.demand = Math.max(1, g.demand * 0.9 + consumed * 1.2);
            g.price *= 1 + 0.08 * def.elasticity * ((g.demand - g.supply) / Math.max(g.demand, g.supply, 1));
            g.price = Math.max(def.base * 0.25, Math.min(def.base * 5, g.price));

            if (g.price > def.base * 2 && g.episode !== 'spike') {
              g.episode = 'spike';
              c.bus.emit(
                PriceSpike,
                { city: city.id, good, price: g.price, prevPrice: def.base },
                { actors: [city.id], location: city.location, message: `The price of ${good} soars in ${city.name}` },
              );
            } else if (g.price < def.base * 0.5 && g.episode !== 'crash') {
              g.episode = 'crash';
              c.bus.emit(
                PriceCrash,
                { city: city.id, good, price: g.price, prevPrice: def.base },
                { actors: [city.id], location: city.location, message: `${good} floods the market in ${city.name}; prices collapse` },
              );
            } else if (g.price > def.base * 0.7 && g.price < def.base * 1.6) {
              g.episode = null;
            }
          }
        }
        // Route danger decay.
        for (const r of routes.values()) r.danger = Math.max(0.05, r.danger * 0.985);
      },
    });

    // ---------------- Route evaluation (every 4 days) ----------------
    ctx.addSystem({
      id: 'economy.routes',
      phase: 'economy',
      cadence: CADENCE.daily * 4,
      tick: (c) => {
        const dir = c.services.get(CityDirectoryKey);
        const cities = dir.cities().filter((v) => !v.ruined && v.population > 100);
        const routeCount = new Map<CityId, number>();
        for (const r of routes.values()) {
          if (!r.active) continue;
          routeCount.set(r.from, (routeCount.get(r.from) ?? 0) + 1);
          routeCount.set(r.to, (routeCount.get(r.to) ?? 0) + 1);
        }

        for (let i = 0; i < cities.length; i++) {
          for (let j = i + 1; j < cities.length; j++) {
            const a = cities[i]!;
            const b = cities[j]!;
            const d = dist(a.location, b.location);
            if (d > ROUTE_RANGE) continue;
            const existing = [...routes.values()].find(
              (r) => (r.from === a.id && r.to === b.id) || (r.from === b.id && r.to === a.id),
            );
            const atWar =
              a.faction !== undefined &&
              b.faction !== undefined &&
              warPairs.has(pairKey(a.faction, b.faction));
            const danger = (existing?.danger ?? 0.1) + (atWar ? 0.4 : 0);

            // Best spread over tradeable goods.
            const ma = marketOf(a.id);
            const mb = marketOf(b.id);
            let bestGoods: GoodId[] = [];
            let bestProfit = 0;
            for (const good of ALL_GOODS) {
              const spread = Math.abs(ma.get(good)!.price - mb.get(good)!.price);
              const profit = spread * GOOD_DEFS[good].transport - (d / 400) * (1 + 2 * danger);
              if (profit > 0.5) {
                bestGoods.push(good);
                bestProfit += profit;
              }
            }
            bestGoods = bestGoods.slice(0, 4);

            if (existing) {
              if (bestProfit <= 0 || danger > 0.85) {
                existing.unprofitableEvals++;
                if (existing.active && (existing.unprofitableEvals >= 3 || danger > 0.85)) {
                  existing.active = false;
                  c.bus.emit(
                    TradeRouteClosed,
                    { route: existing.id, reason: danger > 0.85 ? 'too dangerous' : 'unprofitable' },
                    { message: `The road between ${a.name} and ${b.name} falls quiet` },
                  );
                }
              } else {
                existing.unprofitableEvals = 0;
                existing.goods = bestGoods;
                if (!existing.active && danger < 0.6) existing.active = true;
              }
            } else if (
              bestProfit > 2 &&
              (routeCount.get(a.id) ?? 0) < 3 &&
              (routeCount.get(b.id) ?? 0) < 3
            ) {
              const record: RouteRecord = {
                id: routeIds.allocate(),
                from: a.id,
                to: b.id,
                goods: bestGoods,
                danger: 0.1,
                active: true,
                unprofitableEvals: 0,
                lastDepartureDay: c.clock.day,
              };
              routes.set(record.id, record);
              routeCount.set(a.id, (routeCount.get(a.id) ?? 0) + 1);
              routeCount.set(b.id, (routeCount.get(b.id) ?? 0) + 1);
              c.bus.emit(
                TradeRouteOpened,
                { route: record.id, from: a.id, to: b.id, goods: bestGoods },
                { actors: [a.id, b.id], message: `A trade route opens between ${a.name} and ${b.name} (${bestGoods.join(', ')})` },
              );
            }
          }
        }
      },
    });

    // ---------------- Caravans ----------------
    ctx.addSystem({
      id: 'economy.caravans',
      phase: 'economy',
      cadence: CADENCE.daily,
      tick: (c) => {
        const dir = c.services.get(CityDirectoryKey);
        const rng = c.rng('economy.caravans');

        // Departures.
        for (const r of routes.values()) {
          if (!r.active || c.clock.day - r.lastDepartureDay < 3) continue;
          const fromView = dir.get(r.from);
          const toView = dir.get(r.to);
          if (!fromView || !toView || fromView.ruined || toView.ruined) continue;
          // Trade in whichever direction is profitable this departure.
          const [origin, dest] = rng.chance(0.5) ? [fromView, toView] : [toView, fromView];
          const originMarket = marketOf(origin.id);
          const destMarket = marketOf(dest.id);
          const cargo: [GoodId, number][] = [];
          let cargoValue = 0;
          for (const good of r.goods) {
            if (destMarket.get(good)!.price <= originMarket.get(good)!.price) continue;
            const g = originMarket.get(good)!;
            const qty = Math.min(40, Math.floor(g.supply * 0.25));
            if (qty <= 0) continue;
            g.supply -= qty;
            g.price *= 1 + (qty / Math.max(1, g.supply)) * 0.1;
            cargo.push([good, qty]);
            cargoValue += qty * g.price;
          }
          if (cargo.length === 0) continue;
          r.lastDepartureDay = c.clock.day;
          const caravan: CaravanRecord = {
            id: caravanIds.allocate(),
            route: r.id,
            from: origin.id,
            to: dest.id,
            position: { ...origin.location },
            cargo,
            cargoValue,
          };
          caravans.set(caravan.id, caravan);
          c.bus.emit(CaravanDeparted, {
            caravan: caravan.id,
            route: r.id,
            from: origin.id,
            to: dest.id,
            cargoValue,
          });
        }

        // Movement, losses, arrivals.
        for (const caravan of [...caravans.values()]) {
          const destView = dir.get(caravan.to);
          const route = routes.get(caravan.route);
          if (!destView || !route) {
            caravans.delete(caravan.id);
            continue;
          }
          caravan.position = stepToward(caravan.position, destView.location, CARAVAN_SPEED);

          const weather = c.services.tryGet(WeatherKey);
          const storm = weather?.weatherAt(regionOf(caravan.position)).kind === 'storm';
          const lossChance = route.danger * 0.05 + (storm ? 0.05 : 0);
          if (rng.chance(lossChance)) {
            caravans.delete(caravan.id);
            route.danger = Math.min(1, route.danger + 0.25);
            const cause = storm ? 'weather' : rng.weightedPick(['bandits', 'beasts', 'unknown'] as const, (k) => (k === 'bandits' ? 3 : k === 'beasts' ? 2 : 1));
            const fromName = dir.get(caravan.from)?.name ?? 'a distant city';
            c.bus.emit(
              CaravanLost,
              { caravan: caravan.id, route: route.id, location: caravan.position, cause, cargoValue: caravan.cargoValue },
              {
                location: caravan.position,
                region: regionOf(caravan.position),
                actors: [caravan.from, caravan.to],
                message: `A caravan out of ${fromName} vanishes on the road — ${cause === 'unknown' ? 'no trace is found' : `taken by ${cause}`}`,
              },
            );
            continue;
          }

          if (dist(caravan.position, destView.location) < 1) {
            const market = marketOf(caravan.to);
            for (const [good, qty] of caravan.cargo) {
              const g = market.get(good)!;
              g.supply += qty;
              g.price = Math.max(GOOD_DEFS[good].base * 0.25, g.price * (1 - (qty / Math.max(1, g.supply)) * 0.3));
            }
            caravans.delete(caravan.id);
            c.bus.emit(CaravanArrived, {
              caravan: caravan.id,
              route: caravan.route,
              to: caravan.to,
              cargoValue: caravan.cargoValue,
            });
          }
        }
      },
    });

    // ---------------- Listeners ----------------
    ctx.bus.on(FoodShortage, (p) => {
      demandSurges.set(p.city, ctx.clock.day + 12);
    });
    ctx.bus.on(WarDeclared, (p) => {
      warPairs.add(pairKey(p.aggressor, p.defender));
    });
    ctx.bus.on(PeaceSigned, (p) => {
      warPairs.delete(pairKey(p.a, p.b));
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'economy',
      version: 1,
      capture: () => ({
        markets: [...markets.entries()].map(([city, m]) => [city, [...m.entries()]]),
        routes: [...routes.values()],
        caravans: [...caravans.values()],
        nextRoute: routeIds.capture(),
        nextCaravan: caravanIds.capture(),
        warPairs: [...warPairs],
        demandSurges: [...demandSurges.entries()],
      }),
      restore: (data) => {
        const d = data as {
          markets: [CityId, [GoodId, MarketGood][]][];
          routes: RouteRecord[];
          caravans: CaravanRecord[];
          nextRoute: number;
          nextCaravan: number;
          warPairs: string[];
          demandSurges: [CityId, number][];
        };
        markets.clear();
        for (const [city, entries] of d.markets) markets.set(city, new Map(entries));
        routes.clear();
        for (const r of d.routes) routes.set(r.id, r);
        caravans.clear();
        for (const cv of d.caravans) caravans.set(cv.id, cv);
        routeIds.restore(d.nextRoute);
        caravanIds.restore(d.nextCaravan);
        warPairs = new Set(d.warPairs);
        demandSurges.clear();
        for (const [city, day] of d.demandSurges) demandSurges.set(city, day);
      },
    });
  },
};

function pairKey(a: number, b: number): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}
