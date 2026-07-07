/**
 * Ecosystem module: regional wildlife pools with logistic growth, predation
 * coupling, seasonal breeding and migration (the abstract path), expanded
 * into concrete animal agents around players (the active path). Overhunting
 * has consequences: prey collapse starves predators, and hungry predators
 * raid city livestock — feeding the quest and city food systems.
 */

import { CombatantC, HealthC, PositionC } from '../core/components.js';
import {
  REGION_SIZE,
  type RegionId,
  type SpeciesId,
  regionCell,
  regionCenter,
  regionIdOfCell,
} from '../core/domain.js';
import { defineComponent, type Entity } from '../core/ecs.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import { deriveSeed, Rng } from '../core/rng.js';
import { CityDirectoryKey, EcosystemQueryKey, LodKey, WorldQueryKey } from '../core/services.js';
import {
  EntityDied,
  HerdMigration,
  LivestockRaided,
  PopulationBoom,
  PopulationCollapse,
} from '../core/worldEvents.js';
import { ALL_SPECIES, PREDATORS, SPECIES_DEFS } from './species.js';

interface RegionPools {
  pops: Record<SpeciesId, number>;
  caps: Record<SpeciesId, number>;
  /** Species that have been at >50% capacity (collapse needs a fall). */
  healthy: Record<SpeciesId, boolean>;
  /** Culls since the last dynamics tick, for collapse-cause attribution. */
  recentCulls: Record<SpeciesId, number>;
  collapsed: Record<SpeciesId, boolean>;
}

interface AnimalTag {
  species: SpeciesId;
  region: RegionId;
}

export const AnimalC = defineComponent<AnimalTag>('ecosystem.animal');

const AGENTS_PER_REGION = 24;

export const ecosystemModule: GameModule = {
  id: 'ecosystem',
  dependsOn: ['world'],

  init(ctx: EngineContext) {
    const pools = new Map<RegionId, RegionPools>();

    const materialize = (region: RegionId): RegionPools => {
      let p = pools.get(region);
      if (p) return p;
      const world = ctx.services.get(WorldQueryKey);
      const { rx, ry } = regionCell(region);
      const rng = new Rng(deriveSeed(ctx.worldSeed, 'ecosystem', rx, ry));
      const center = regionCenter(region);
      const q = REGION_SIZE / 4;
      const samples = [
        center,
        { x: center.x - q, y: center.y - q },
        { x: center.x + q, y: center.y - q },
        { x: center.x - q, y: center.y + q },
        { x: center.x + q, y: center.y + q },
      ].map((pos) => ({
        biome: world.biomeAt(pos.x, pos.y),
        fertility: world.fertilityAt(pos.x, pos.y),
      }));
      const fertility = samples.reduce((sum, s) => sum + s.fertility, 0) / samples.length;

      const pops = {} as Record<SpeciesId, number>;
      const caps = {} as Record<SpeciesId, number>;
      const healthy = {} as Record<SpeciesId, boolean>;
      const recentCulls = {} as Record<SpeciesId, number>;
      const collapsed = {} as Record<SpeciesId, boolean>;
      for (const species of ALL_SPECIES) {
        const def = SPECIES_DEFS[species];
        let affinity = 0;
        for (const s of samples) {
          if (def.biomes.includes(s.biome)) affinity += 1 / samples.length;
          else if (def.tolerated.includes(s.biome)) affinity += 0.3 / samples.length;
        }
        // Fish capacity keys on water presence, not soil fertility.
        const fertilityFactor = def.biomes[0] === 'river' || def.biomes[0] === 'ocean' ? 1 : 0.3 + fertility;
        const cap = def.livestock ? 0 : Math.round(def.density * affinity * fertilityFactor);
        caps[species] = cap;
        pops[species] = cap > 0 ? Math.round(cap * rng.float(0.5, 0.85)) : 0;
        healthy[species] = pops[species] > cap * 0.5;
        recentCulls[species] = 0;
        collapsed[species] = false;
      }
      // Livestock pools exist only near cities.
      const dir = ctx.services.tryGet(CityDirectoryKey);
      const cityHere = dir?.citiesIn(region).find((c) => !c.ruined);
      if (cityHere) {
        for (const species of ALL_SPECIES) {
          if (!SPECIES_DEFS[species].livestock) continue;
          caps[species] = Math.round(cityHere.population / 10);
          pops[species] = Math.round(cityHere.population / 20);
        }
      }
      p = { pops, caps, healthy, recentCulls, collapsed };
      pools.set(region, p);
      return p;
    };

    const dynamics = (c: EngineContext, region: RegionId, scale: number): void => {
      const p = materialize(region);
      const season = c.clock.season;
      const rng = c.rng('ecosystem.dynamics');

      for (const species of ALL_SPECIES) {
        const def = SPECIES_DEFS[species];
        const cap = p.caps[species];
        if (cap <= 0) {
          continue;
        }
        const pop = p.pops[species];
        const breeding = def.breedingSeason === season ? 2 : 1;
        let next = pop + def.r * breeding * scale * pop * (1 - pop / cap);

        // Predation: predators eat from local prey pools.
        if (def.prey.length > 0 && pop > 0) {
          // ~1 kill per predator per 20 days keeps prey/predator oscillation
          // alive without deterministic extinction spirals.
          const need = pop * 0.05 * scale;
          let taken = 0;
          const available = def.prey.reduce((sum, prey) => sum + p.pops[prey], 0);
          for (const prey of def.prey) {
            if (available <= 0) break;
            const share = (p.pops[prey] / available) * need;
            const eaten = Math.min(p.pops[prey] * 0.15, share);
            p.pops[prey] = Math.max(0, p.pops[prey] - eaten);
            taken += eaten;
          }
          const fed = need > 0 ? taken / need : 1;
          if (fed > 0.8) next *= 1 + 0.01 * scale;
          else if (fed < 0.4) next *= 1 - 0.03 * scale;
          // Even well-fed carnivores are territory-limited: the well-fed
          // bonus must not compound past carrying capacity.
          next = Math.min(next, cap * 1.15);
        }
        // Below one animal the line is extinct locally — snap to zero so
        // multiplicative decline cannot leave immortal fractional ghosts.
        p.pops[species] = next < 0.5 ? 0 : next;

        // Booms, collapses, and emigration.
        if (p.pops[species] > cap * 1.6) {
          c.bus.emit(PopulationBoom, { region, species, population: Math.round(p.pops[species]) });
        }
        if (p.healthy[species] && !p.collapsed[species] && p.pops[species] < cap * 0.05) {
          p.collapsed[species] = true;
          const cause =
            p.recentCulls[species] > cap * 0.1
              ? 'overhunting'
              : def.prey.length > 0
                ? 'starvation'
                : 'predation';
          c.bus.emit(
            PopulationCollapse,
            { region, species, cause },
            { region, message: `The ${species} of the region have all but vanished — ${cause}` },
          );
        }
        if (p.pops[species] > cap * 0.5) {
          p.healthy[species] = true;
          p.collapsed[species] = false;
        }

        // Migration: seasonal for migratory herds, or fleeing depletion.
        const migSeason = season === 'autumn' || season === 'spring';
        if (
          !def.livestock &&
          pop > 10 &&
          ((def.migratory && migSeason && rng.chance(0.1 * scale)) || p.pops[species] < cap * 0.15)
        ) {
          const { rx, ry } = regionCell(region);
          const neighbors = [
            regionIdOfCell(rx + 1, ry),
            regionIdOfCell(rx - 1, ry),
            regionIdOfCell(rx, ry + 1),
            regionIdOfCell(rx, ry - 1),
          ].filter((n) => pools.has(n));
          if (neighbors.length > 0) {
            const dest = rng.pick(neighbors);
            const moved = Math.round(p.pops[species] * 0.25);
            if (moved > 0) {
              p.pops[species] -= moved;
              const destPools = materialize(dest);
              destPools.pops[species] += moved;
              c.bus.emit(HerdMigration, { species, from: region, to: dest, count: moved });
            }
          }
        }
        p.recentCulls[species] = Math.max(0, p.recentCulls[species] * (1 - 0.2 * scale));
      }

      // Hungry predators raid livestock when the wild larder is empty.
      const dir = c.services.tryGet(CityDirectoryKey);
      if (dir) {
        const predatorCount = PREDATORS.reduce((sum, s) => sum + p.pops[s], 0);
        const depletion = depletionOf(region);
        if (predatorCount > 15 && depletion > 0.6) {
          const { rx, ry } = regionCell(region);
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const city = dir.citiesIn(regionIdOfCell(rx + dx, ry + dy)).find((v) => !v.ruined);
              if (!city) continue;
              const predator = PREDATORS.reduce((a, b) => (p.pops[a] >= p.pops[b] ? a : b));
              const losses = Math.max(2, Math.round(predatorCount * 0.15 * scale));
              for (const species of ALL_SPECIES) {
                if (SPECIES_DEFS[species].livestock) {
                  p.pops[species] = Math.max(0, p.pops[species] - losses / 4);
                }
              }
              c.bus.emit(
                LivestockRaided,
                { city: city.id, predator, losses },
                {
                  region,
                  location: city.location,
                  actors: [city.id],
                  message: `Starving ${predator}s raid the flocks of ${city.name}, killing ${losses} animals`,
                },
              );
              return; // one raid per region per tick is plenty
            }
          }
        }
      }
    };

    const depletionOf = (region: RegionId): number => {
      const p = materialize(region);
      let pop = 0;
      let cap = 0;
      for (const species of ALL_SPECIES) {
        const def = SPECIES_DEFS[species];
        if (def.livestock || def.biomes[0] === 'river' || def.biomes[0] === 'ocean') continue;
        pop += p.pops[species];
        cap += p.caps[species];
      }
      if (cap <= 0) return 0;
      return Math.max(0, Math.min(1, 1 - pop / cap));
    };

    // ---------------- Service ----------------
    ctx.services.provide(EcosystemQueryKey, {
      populationOf: (region, species) => materialize(region).pops[species],
      speciesIn: (region) => {
        const p = materialize(region);
        return ALL_SPECIES.filter((s) => p.pops[s] >= 1);
      },
      depletionOf,
      cull: (region, species, count) => {
        const p = materialize(region);
        const killed = Math.min(Math.floor(p.pops[species]), Math.max(0, Math.floor(count)));
        p.pops[species] -= killed;
        p.recentCulls[species] += killed;
        return killed;
      },
    });

    // ---------------- Abstract simulation ----------------
    ctx.addSystem({
      id: 'ecosystem.daily',
      phase: 'ecosystem',
      cadence: CADENCE.daily,
      tick: (c) => {
        const lod = c.services.tryGet(LodKey);
        for (const region of [...pools.keys()].sort()) {
          const tier = lod ? lod.tierOf(region) : 'warm';
          if (tier === 'active' || tier === 'warm') dynamics(c, region, 1);
        }
      },
    });
    ctx.addSystem({
      id: 'ecosystem.seasonal',
      phase: 'ecosystem',
      cadence: CADENCE.seasonal,
      tick: (c) => {
        const lod = c.services.tryGet(LodKey);
        for (const region of [...pools.keys()].sort()) {
          if (!lod || lod.tierOf(region) === 'cold') dynamics(c, region, 8);
        }
      },
    });

    // ---------------- Concrete agents ----------------
    ctx.addSystem({
      id: 'ecosystem.agents',
      phase: 'ecosystem',
      cadence: CADENCE.hourly,
      tick: (c) => {
        const lod = c.services.tryGet(LodKey);
        if (!lod) return;
        const active = new Set(lod.activeRegions());

        // Fold agents in demoted regions back into their pools (which never
        // stopped being the source of truth — just destroy the bodies).
        const perRegion = new Map<RegionId, number>();
        for (const [e, tag] of c.ecs.pairs(AnimalC)) {
          if (!active.has(tag.region)) {
            c.ecs.destroy(e);
          } else {
            perRegion.set(tag.region, (perRegion.get(tag.region) ?? 0) + 1);
          }
        }

        for (const region of active) {
          const have = perRegion.get(region) ?? 0;
          if (have >= AGENTS_PER_REGION) continue;
          const p = materialize(region);
          const wild = ALL_SPECIES.filter(
            (s) => !SPECIES_DEFS[s].livestock && p.pops[s] >= 1 && SPECIES_DEFS[s].biomes[0] !== 'ocean',
          );
          if (wild.length === 0) continue;
          const total = wild.reduce((sum, s) => sum + p.pops[s], 0);
          const rng = new Rng(deriveSeed(c.worldSeed, 'expand', region, c.clock.day));
          const { rx, ry } = regionCell(region);
          const want = Math.min(AGENTS_PER_REGION - have, Math.ceil(total / 40));
          for (let i = 0; i < want; i++) {
            const species = rng.weightedPick(wild, (s) => p.pops[s]);
            const def = SPECIES_DEFS[species];
            const e = c.ecs.create();
            c.ecs.add(e, PositionC, {
              x: rx * REGION_SIZE + rng.int(0, REGION_SIZE - 1),
              y: ry * REGION_SIZE + rng.int(0, REGION_SIZE - 1),
            });
            c.ecs.add(e, HealthC, { hp: 10 + def.combat.defense * 4, maxHp: 10 + def.combat.defense * 4 });
            c.ecs.add(e, CombatantC, {
              attack: def.combat.attack,
              defense: def.combat.defense,
              speed: def.combat.speed,
              morale: def.combat.aggressive ? 0.8 : 0.4,
              aggression: def.combat.aggressive ? 'aggressive' : 'passive',
              side: def.combat.aggressive ? 'wildlife' : 'wildlife-prey',
            });
            c.ecs.add(e, AnimalC, { species, region });
          }
        }
      },
    });

    ctx.addSystem({
      id: 'ecosystem.behavior',
      phase: 'ecosystem',
      cadence: 5,
      tick: (c) => {
        const hour = c.clock.calendar.hour;
        const asleep = hour >= 14;
        const rng = c.rng('ecosystem.behavior');
        const combatants = [...c.ecs.query(CombatantC, PositionC)];
        for (const [e, tag] of c.ecs.pairs(AnimalC)) {
          if (asleep || !c.ecs.isAlive(e)) continue;
          const pos = c.ecs.get(e, PositionC);
          const my = c.ecs.get(e, CombatantC);
          if (!pos || !my) continue;
          const def = SPECIES_DEFS[tag.species];

          if (my.aggression === 'aggressive') {
            // Predators stalk the nearest edible non-ally.
            let best: { x: number; y: number } | null = null;
            let bestD = 10;
            for (const other of combatants) {
              if (other === e) continue;
              const oc = c.ecs.get(other, CombatantC);
              const op = c.ecs.get(other, PositionC);
              if (!oc || !op || oc.side === my.side) continue;
              const d = Math.abs(op.x - pos.x) + Math.abs(op.y - pos.y);
              if (d < bestD) {
                bestD = d;
                best = op;
              }
            }
            if (best) {
              const step = def.combat.speed;
              pos.x += Math.sign(best.x - pos.x) * Math.min(step, Math.abs(best.x - pos.x));
              pos.y += Math.sign(best.y - pos.y) * Math.min(step, Math.abs(best.y - pos.y));
              continue;
            }
          } else {
            // Prey bolt from nearby aggression.
            for (const other of combatants) {
              const oc = c.ecs.get(other, CombatantC);
              const op = c.ecs.get(other, PositionC);
              if (!oc || !op || oc.aggression !== 'aggressive') continue;
              const d = Math.abs(op.x - pos.x) + Math.abs(op.y - pos.y);
              if (d < 8) {
                pos.x += Math.sign(pos.x - op.x) * def.combat.speed * 2;
                pos.y += Math.sign(pos.y - op.y) * def.combat.speed * 2;
                break;
              }
            }
          }
          // Idle graze/wander.
          if (rng.chance(0.4)) {
            pos.x += rng.int(-1, 1);
            pos.y += rng.int(-1, 1);
          }
        }
      },
    });

    ctx.bus.on(EntityDied, (p) => {
      const tag = ctx.ecs.get(p.entity as Entity, AnimalC);
      if (!tag) return;
      const pool = materialize(tag.region);
      pool.pops[tag.species] = Math.max(0, pool.pops[tag.species] - 1);
      ctx.ecs.destroy(p.entity as Entity);
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'ecosystem',
      version: 1,
      capture: () => ({ pools: [...pools.entries()] }),
      restore: (data) => {
        const d = data as { pools: [RegionId, RegionPools][] };
        pools.clear();
        for (const [region, p] of d.pools) pools.set(region, p);
      },
    });
  },
};
