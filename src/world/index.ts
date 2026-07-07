/**
 * World module: provides geography (WorldQuery), simulation LOD tiers from
 * interest points (LodQuery), regional Markov weather (WeatherQuery), and
 * lazily generated structures with discovery tracking (StructureIndex).
 */

import { InterestPointC, PositionC } from '../core/components.js';
import {
  CHUNK_SIZE,
  REGION_SIZE,
  type RegionId,
  regionCell,
  regionCenter,
  regionIdOfCell,
  regionOf,
  SEASONS,
  STRUCTURE_KINDS,
  type StructureId,
  type StructureKind,
  type WeatherKind,
} from '../core/domain.js';
import { dist } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import { deriveSeed, Rng } from '../core/rng.js';
import {
  LodKey,
  type LodTier,
  StructureIndexKey,
  type StructureView,
  WeatherKey,
  type WeatherState,
  WorldQueryKey,
} from '../core/services.js';
import { NaturalDisaster, StructureDiscovered, WeatherChanged } from '../core/worldEvents.js';
import { Terrain } from './terrain.js';

const STRUCTURE_SYLLABLES = ['kar', 'mor', 'thal', 'ven', 'dur', 'esh', 'ael', 'grim', 'sol', 'nar'];
const STRUCTURE_TITLES: Record<StructureKind, string> = {
  ancientRuin: 'Ruins of',
  dungeon: 'Depths of',
  hiddenTemple: 'Temple of',
  abandonedSettlement: 'Lost hamlet of',
  castle: 'Castle',
  mine: 'Mines of',
  watchtower: 'Watchtower of',
  shrine: 'Shrine of',
  barrow: 'Barrow of',
};

interface StructureRecord extends StructureView {
  discovered: boolean;
}

export const worldModule: GameModule = {
  id: 'world',
  init(ctx: EngineContext) {
    const terrain = new Terrain(ctx.worldSeed);

    // ---------------- LOD ----------------
    let tiers = new Map<RegionId, LodTier>();
    const recomputeLod = () => {
      const next = new Map<RegionId, LodTier>();
      for (const e of ctx.ecs.query(InterestPointC, PositionC)) {
        const pos = ctx.ecs.require(e, PositionC);
        const radius = ctx.ecs.require(e, InterestPointC).radiusChunks * CHUNK_SIZE;
        const r0x = Math.floor((pos.x - radius) / REGION_SIZE);
        const r1x = Math.floor((pos.x + radius) / REGION_SIZE);
        const r0y = Math.floor((pos.y - radius) / REGION_SIZE);
        const r1y = Math.floor((pos.y + radius) / REGION_SIZE);
        for (let ry = r0y; ry <= r1y; ry++) {
          for (let rx = r0x; rx <= r1x; rx++) {
            next.set(regionIdOfCell(rx, ry), 'active');
          }
        }
      }
      for (const region of [...next.keys()].filter((r) => next.get(r) === 'active')) {
        const { rx, ry } = regionCell(region);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const n = regionIdOfCell(rx + dx, ry + dy);
            if (!next.has(n)) next.set(n, 'warm');
          }
        }
      }
      tiers = next;
    };
    const tiersOf = (tier: LodTier): RegionId[] =>
      [...tiers.entries()]
        .filter(([, t]) => t === tier)
        .map(([r]) => r)
        .sort();

    ctx.services.provide(LodKey, {
      tierOf: (region) => tiers.get(region) ?? 'cold',
      tierAt: (pos) => tiers.get(regionOf(pos)) ?? 'cold',
      activeRegions: () => tiersOf('active'),
      warmRegions: () => tiersOf('warm'),
    });

    ctx.addSystem({
      id: 'world.lod',
      phase: 'ambient',
      cadence: CADENCE.hourly,
      tick: () => recomputeLod(),
    });

    // ---------------- WorldQuery ----------------
    ctx.services.provide(WorldQueryKey, {
      elevationAt: (x, y) => terrain.elevationAt(x, y),
      biomeAt: (x, y) => terrain.biomeAt(x, y),
      isWater: (x, y) => terrain.isWater(x, y),
      climateAt: (x, y) => terrain.climateAt(x, y),
      fertilityAt: (x, y) => terrain.fertilityAt(x, y),
      oreRichnessAt: (x, y) => terrain.oreRichnessAt(x, y),
      sampleCaveDensity: (x, y, z) => terrain.sampleCaveDensity(x, y, z),
    });

    // ---------------- Structures ----------------
    const structures = new Map<StructureId, StructureRecord>();
    const structuresByRegion = new Map<RegionId, StructureId[]>();
    let structuresGenerated = new Set<string>();

    const generateRegionStructures = (region: RegionId): void => {
      if (structuresGenerated.has(region)) return;
      structuresGenerated.add(region);
      const { rx, ry } = regionCell(region);
      const rng = new Rng(deriveSeed(ctx.worldSeed, 'structures', rx, ry));
      const count = rng.int(0, 4);
      const ids: StructureId[] = [];
      for (let i = 0; i < count; i++) {
        const x = rx * REGION_SIZE + rng.int(16, REGION_SIZE - 16);
        const y = ry * REGION_SIZE + rng.int(16, REGION_SIZE - 16);
        const biome = terrain.biomeAt(x, y);
        if (terrain.isWater(x, y)) continue;
        const kind = pickStructureKind(rng, biome, terrain.oreRichnessAt(x, y), terrain.elevationAt(x, y));
        // Collision-free id: unique per (region cell, slot) for |r| < 4096.
        const id = ((rx + 4096) * 8192 + (ry + 4096)) * 8 + i;
        const name = `${STRUCTURE_TITLES[kind]} ${nameFrom(rng)}`;
        const danger = Math.min(
          1,
          0.15 +
            (kind === 'dungeon' || kind === 'ancientRuin' || kind === 'barrow' ? 0.35 : 0.1) +
            Math.min(0.4, dist({ x, y }, { x: 0, y: 0 }) / 8000),
        );
        const record: StructureRecord = {
          id: id as StructureId,
          kind,
          location: { x, y },
          region,
          name,
          danger,
          looted: false,
          discovered: false,
        };
        structures.set(record.id, record);
        ids.push(record.id);
      }
      structuresByRegion.set(region, ids);
    };

    const structuresIn = (region: RegionId): StructureView[] => {
      generateRegionStructures(region);
      return (structuresByRegion.get(region) ?? []).map((id) => structures.get(id)!);
    };

    ctx.services.provide(StructureIndexKey, {
      structuresIn,
      structuresNear: (pos, radiusTiles) => {
        const r0x = Math.floor((pos.x - radiusTiles) / REGION_SIZE);
        const r1x = Math.floor((pos.x + radiusTiles) / REGION_SIZE);
        const r0y = Math.floor((pos.y - radiusTiles) / REGION_SIZE);
        const r1y = Math.floor((pos.y + radiusTiles) / REGION_SIZE);
        const found: StructureView[] = [];
        for (let ry = r0y; ry <= r1y; ry++) {
          for (let rx = r0x; rx <= r1x; rx++) {
            for (const s of structuresIn(regionIdOfCell(rx, ry))) {
              if (dist(s.location, pos) <= radiusTiles) found.push(s);
            }
          }
        }
        return found.sort((a, b) => a.id - b.id);
      },
      get: (id) => structures.get(id),
      markLooted: (id) => {
        const s = structures.get(id);
        if (s) s.looted = true;
      },
    });

    ctx.addSystem({
      id: 'world.structureDiscovery',
      phase: 'ambient',
      cadence: CADENCE.hourly,
      tick: (c) => {
        for (const e of c.ecs.query(InterestPointC, PositionC)) {
          const pos = c.ecs.require(e, PositionC);
          const region = regionOf(pos);
          const { rx, ry } = regionCell(region);
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              for (const view of structuresIn(regionIdOfCell(rx + dx, ry + dy))) {
                const s = structures.get(view.id)!;
                if (!s.discovered && dist(s.location, pos) <= 24) {
                  s.discovered = true;
                  c.bus.emit(
                    StructureDiscovered,
                    { structure: s.id, kind: s.kind, location: s.location, by: e },
                    {
                      location: s.location,
                      region: s.region,
                      actors: [e],
                      message: `${s.name} discovered`,
                    },
                  );
                }
              }
            }
          }
        }
      },
    });

    // ---------------- Weather ----------------
    let weather = new Map<RegionId, WeatherState>();
    const weatherRng = ctx.rng('weather');

    const weatherAt = (region: RegionId): WeatherState =>
      weather.get(region) ?? { kind: 'clear', intensity: 0 };

    ctx.services.provide(WeatherKey, {
      weatherAt,
      effectiveTemperatureAt: (pos) => {
        const climate = terrain.climateAt(pos.x, pos.y);
        const seasonOffset = { spring: 0, summer: 8, autumn: -2, winter: -14 }[ctx.clock.season];
        const w = weatherAt(regionOf(pos));
        const weatherOffset =
          w.kind === 'blizzard' ? -15 : w.kind === 'snow' ? -8 : w.kind === 'heatwave' ? 10 : w.kind === 'rain' ? -3 : w.kind === 'storm' ? -5 : 0;
        return climate.temperature + seasonOffset + weatherOffset * (0.5 + w.intensity / 2);
      },
    });

    ctx.addSystem({
      id: 'world.weather',
      phase: 'ambient',
      cadence: CADENCE.hourly,
      tick: (c) => {
        const lod = c.services.get(LodKey);
        const regions = [...lod.activeRegions(), ...lod.warmRegions()];
        for (const region of regions) {
          const prev = weatherAt(region);
          if (weatherRng.chance(0.88)) continue; // persistence
          const center = regionCenter(region);
          const biome = terrain.biomeAt(center.x, center.y);
          const cold = terrain.climateAt(center.x, center.y).temperature +
            ({ spring: 0, summer: 8, autumn: -2, winter: -14 }[c.clock.season]) < 0;
          const kinds: WeatherKind[] = cold
            ? ['clear', 'overcast', 'snow', 'blizzard', 'fog']
            : ['clear', 'clear', 'overcast', 'rain', 'storm', 'fog', 'heatwave'];
          const kind = weatherRng.pick(kinds);
          const next: WeatherState = { kind, intensity: weatherRng.float(0.2, 1) };
          if (next.kind !== prev.kind) {
            weather.set(region, next);
            c.bus.emit(WeatherChanged, { region, kind: next.kind, intensity: next.intensity }, { region });
            // Rare disasters conditioned on context.
            if (weatherRng.chance(0.02)) {
              const disaster =
                next.kind === 'storm'
                  ? biome === 'forest' && c.clock.season === 'summer'
                    ? 'wildfire'
                    : 'storm'
                  : next.kind === 'rain' && c.clock.season === 'spring'
                    ? 'flood'
                    : next.kind === 'heatwave'
                      ? 'drought'
                      : biome === 'volcano'
                        ? 'eruption'
                        : null;
              if (disaster) {
                c.bus.emit(
                  NaturalDisaster,
                  { kind: disaster, region, location: center },
                  { region, location: center, message: `A ${disaster} strikes the region around (${Math.round(center.x)}, ${Math.round(center.y)})` },
                );
              }
            }
          }
        }
      },
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'world',
      version: 1,
      capture: () => ({
        weather: [...weather.entries()],
        structureDeltas: [...structures.values()]
          .filter((s) => s.discovered || s.looted)
          .map((s) => ({ id: s.id, region: s.region, discovered: s.discovered, looted: s.looted })),
      }),
      restore: (data) => {
        const d = data as {
          weather: [RegionId, WeatherState][];
          structureDeltas: { id: StructureId; region: RegionId; discovered: boolean; looted: boolean }[];
        };
        weather = new Map(d.weather);
        structuresGenerated = new Set();
        structures.clear();
        structuresByRegion.clear();
        for (const delta of d.structureDeltas) {
          generateRegionStructures(delta.region);
          const s = structures.get(delta.id);
          if (s) {
            s.discovered = delta.discovered;
            s.looted = delta.looted;
          }
        }
      },
    });
  },
};

function nameFrom(rng: Rng): string {
  const n = rng.int(2, 3);
  let name = '';
  for (let i = 0; i < n; i++) name += rng.pick(STRUCTURE_SYLLABLES);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function pickStructureKind(rng: Rng, biome: string, ore: number, elevation: number): StructureKind {
  const weights = STRUCTURE_KINDS.map((kind) => {
    switch (kind) {
      case 'dungeon':
        return biome === 'mountain' || biome === 'snowyMountain' ? 3 : 0.5;
      case 'hiddenTemple':
        return biome === 'jungle' ? 4 : 0.3;
      case 'mine':
        return ore > 0.5 ? 4 : 0.2;
      case 'castle':
        return elevation > 150 && elevation < 500 ? 2 : 0.3;
      case 'ancientRuin':
      case 'barrow':
        return biome === 'plains' || biome === 'forest' ? 2 : 0.7;
      case 'abandonedSettlement':
        return biome === 'desert' || biome === 'snow' ? 0.4 : 1.5;
      default:
        return 1;
    }
  });
  return STRUCTURE_KINDS[rng.weightedIndex(weights)] as StructureKind;
}
