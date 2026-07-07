import { describe, expect, it } from 'vitest';

import type { CityId } from '../core/domain.js';
import type { GameModule } from '../core/module.js';
import { CityDirectoryKey, MarketKey, type CityView } from '../core/services.js';
import { TICKS_PER_DAY } from '../core/time.js';
import { CaravanArrived, FoodShortage, PriceSpike, TradeRouteOpened } from '../core/worldEvents.js';
import { Engine } from '../engine.js';
import { economyModule } from './index.js';

function city(id: number, name: string, spec: CityView['specialization'], x: number): CityView {
  return {
    id: id as CityId,
    name,
    location: { x, y: 0 },
    region: '0,0' as never,
    specialization: spec,
    population: 5000,
    wealth: 10000,
    foodReserveDays: 60,
    stability: 0.8,
    foundedTick: 0,
    ruined: false,
    playerFounded: false,
    districts: [],
    radius: 60,
  };
}

function stubCity(cities: CityView[]): GameModule {
  return {
    id: 'city',
    init: (ctx) =>
      ctx.services.provide(CityDirectoryKey, {
        cities: () => cities,
        get: (id) => cities.find((c) => c.id === id),
        nearest: () => cities[0],
        cityAt: () => undefined,
        citiesIn: () => [],
        buildingsOf: () => [],
        adjustPopulation: () => undefined,
        foundSettlement: () => 999 as CityId,
      }),
  };
}

const THREE_CITIES = [
  city(1, 'Ironhold', 'miningCity', 0),
  city(2, 'Greenfield', 'farmingTown', 500),
  city(3, 'Saltmere', 'portCity', 1000),
];

function makeEngine(seed = 42): Engine {
  const engine = new Engine({
    worldSeed: seed,
    modules: [stubCity(THREE_CITIES.map((c) => ({ ...c }))), economyModule],
  });
  engine.init();
  return engine;
}

describe('markets', () => {
  it('specialization shapes prices: iron is cheaper where it is mined', () => {
    const engine = makeEngine();
    engine.advanceTicks(TICKS_PER_DAY * 15);
    const market = engine.services.get(MarketKey);
    expect(market.priceOf(1 as CityId, 'ironOre')).toBeLessThan(
      market.priceOf(2 as CityId, 'ironOre') * 0.8,
    );
    expect(market.priceOf(2 as CityId, 'grain')).toBeLessThan(
      market.priceOf(1 as CityId, 'grain'),
    );
  });

  it('player buys move supply and price', () => {
    const engine = makeEngine();
    engine.advanceTicks(TICKS_PER_DAY * 3);
    const market = engine.services.get(MarketKey);
    const before = market.priceOf(2 as CityId, 'grain');
    const supplyBefore = market.supplyOf(2 as CityId, 'grain');
    const { filled, cost } = market.buy(2 as CityId, 'grain', Math.floor(supplyBefore * 0.4));
    expect(filled).toBeGreaterThan(0);
    expect(cost).toBeGreaterThan(0);
    expect(market.supplyOf(2 as CityId, 'grain')).toBeLessThan(supplyBefore);
    expect(market.priceOf(2 as CityId, 'grain')).toBeGreaterThan(before);
  });

  it('food shortages surge demand and can spike prices', () => {
    const engine = makeEngine();
    const spikes: string[] = [];
    engine.bus.on(PriceSpike, (p) => spikes.push(p.good));
    engine.advanceTicks(TICKS_PER_DAY * 2);
    engine.bus.emit(FoodShortage, { city: 1 as CityId, severity: 0.9, reason: 'test' });
    engine.advanceTicks(TICKS_PER_DAY * 12);
    expect(spikes).toContain('grain');
  });
});

describe('trade', () => {
  it('opens routes between complementary cities and runs caravans', () => {
    const engine = makeEngine();
    const opened: number[] = [];
    const arrived: number[] = [];
    engine.bus.on(TradeRouteOpened, (p) => opened.push(p.route));
    engine.bus.on(CaravanArrived, (p) => arrived.push(p.caravan));
    engine.advanceTicks(TICKS_PER_DAY * 40);
    expect(opened.length).toBeGreaterThan(0);
    expect(arrived.length).toBeGreaterThan(0);
    const market = engine.services.get(MarketKey);
    expect(market.routes().length).toBeGreaterThan(0);
  });

  it('is deterministic: same seed, same prices after 20 days', () => {
    const a = makeEngine(7);
    const b = makeEngine(7);
    a.advanceTicks(TICKS_PER_DAY * 20);
    b.advanceTicks(TICKS_PER_DAY * 20);
    const ma = a.services.get(MarketKey);
    const mb = b.services.get(MarketKey);
    for (const cityId of [1, 2, 3] as CityId[]) {
      expect(ma.priceOf(cityId, 'grain')).toBe(mb.priceOf(cityId, 'grain'));
      expect(ma.priceOf(cityId, 'ironOre')).toBe(mb.priceOf(cityId, 'ironOre'));
    }
  });

  it('round-trips through the save serializer', () => {
    const engine = makeEngine();
    engine.advanceTicks(TICKS_PER_DAY * 10);
    const save = JSON.parse(JSON.stringify(engine.snapshot()));
    const engine2 = makeEngine();
    engine2.restore(save);
    const ma = engine.services.get(MarketKey);
    const mb = engine2.services.get(MarketKey);
    expect(mb.priceOf(1 as CityId, 'coal')).toBe(ma.priceOf(1 as CityId, 'coal'));
    expect(mb.routes()).toEqual(ma.routes());
    // And the future must be identical.
    engine.advanceTicks(TICKS_PER_DAY * 5);
    engine2.advanceTicks(TICKS_PER_DAY * 5);
    expect(mb.priceOf(2 as CityId, 'grain')).toBe(ma.priceOf(2 as CityId, 'grain'));
  });
});
