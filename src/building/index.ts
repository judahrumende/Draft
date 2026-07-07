/**
 * Building module: player construction with real material costs, and the
 * settlement pipeline — cluster enough homes around water and food and the
 * simulation registers a real city (via CityDirectory.foundSettlement),
 * which the npc/economy/city modules then bring to life on their own.
 */

import type { BuildingKind, CityId, WorldPos } from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import { defineEvent } from '../core/events.js';
import { IdAllocator } from '../core/ids.js';
import { dist } from '../core/math.js';
import { CADENCE, type EngineContext, type GameModule } from '../core/module.js';
import { Rng, deriveSeed } from '../core/rng.js';
import { CityDirectoryKey, type ItemId, PlayerKey, WorldQueryKey } from '../core/services.js';
import { BuildingPlaced, NaturalDisaster, SiegeStarted } from '../core/worldEvents.js';

type BuildId = number;

interface BuildRecord {
  id: BuildId;
  owner: Entity;
  kind: BuildingKind;
  location: WorldPos;
  integrity: number;
  builtTick: number;
  settlement: CityId | null;
}

export const BuildingDestroyed = defineEvent<{ id: number; kind: BuildingKind; location: WorldPos }>(
  'building:destroyed',
);

export const BuildFailed = defineEvent<{ kind: string; reason: string }>('building:commandFailed');

/** Material costs per buildable kind. */
export const BUILD_COSTS: Partial<Record<BuildingKind, Record<ItemId, number>>> = {
  home: { wood: 12, stone: 6 },
  wall: { stone: 2 },
  gate: { wood: 4, stone: 4 },
  tower: { stone: 12, wood: 4 },
  well: { stone: 8 },
  farmhouse: { wood: 10 },
  workshop: { wood: 8, stone: 4 },
  market_stall: { wood: 6, cloth: 2 },
  barracks: { wood: 10, stone: 8 },
  dock: { wood: 14, rope: 2 },
  stable: { wood: 8 },
  warehouse: { wood: 12, stone: 4 },
};

const SETTLEMENT_SYLLABLES = ['new', 'fair', 'green', 'stone', 'wolf', 'river', 'high', 'oak'];
const SETTLEMENT_SUFFIX = ['haven', 'stead', 'field', 'watch', 'ford', 'rest', 'hollow', 'gate'];

export const buildingModule: GameModule = {
  id: 'building',
  dependsOn: ['city', 'survival'],

  init(ctx: EngineContext) {
    const records = new Map<BuildId, BuildRecord>();
    const ids = new IdAllocator<BuildId>();
    let foundedCount = 0;

    const fail = (c: EngineContext, kind: string, reason: string): void => {
      c.bus.emit(BuildFailed, { kind, reason });
    };

    // ---------------- Commands ----------------
    ctx.addSystem({
      id: 'building.commands',
      phase: 'input',
      tick: (c) => {
        const players = c.services.get(PlayerKey);
        for (const cmd of c.drainCommands('build.place')) {
          const data = cmd.data as { kind?: BuildingKind; x?: number; y?: number };
          const kind = data.kind as BuildingKind;
          const costs = BUILD_COSTS[kind];
          const owner = players.player();
          if (!costs || owner === undefined) {
            fail(c, cmd.kind, costs ? 'no living player' : `cannot build ${String(kind)}`);
            continue;
          }
          const location = { x: Math.round(Number(data.x ?? 0)), y: Math.round(Number(data.y ?? 0)) };

          const world = c.services.tryGet(WorldQueryKey);
          if (world) {
            const water = world.isWater(location.x, location.y);
            if (kind === 'dock') {
              const nearWater =
                world.isWater(location.x + 2, location.y) || world.isWater(location.x - 2, location.y) ||
                world.isWater(location.x, location.y + 2) || world.isWater(location.x, location.y - 2);
              if (!nearWater) {
                fail(c, cmd.kind, 'a dock needs water within 2 tiles');
                continue;
              }
              if (water) {
                fail(c, cmd.kind, 'cannot build in open water');
                continue;
              }
            } else if (water) {
              fail(c, cmd.kind, 'cannot build on water');
              continue;
            }
          }
          if ([...records.values()].some((r) => dist(r.location, location) < 2)) {
            fail(c, cmd.kind, 'another structure stands too close');
            continue;
          }
          // Verify all materials first; only then consume.
          const inventory = players.inventoryOf(owner);
          const missing = Object.entries(costs).find(([item, count]) => (inventory.get(item) ?? 0) < count);
          if (missing) {
            fail(c, cmd.kind, `missing ${missing[1]} ${missing[0]}`);
            continue;
          }
          for (const [item, count] of Object.entries(costs)) players.takeItem(owner, item, count);
          players.grantSkillXp(owner, 'construction', 8 + Object.keys(costs).length * 2);

          const record: BuildRecord = {
            id: ids.allocate(),
            owner,
            kind,
            location,
            integrity: 100,
            builtTick: c.clock.tick,
            settlement: null,
          };
          records.set(record.id, record);
          c.bus.emit(
            BuildingPlaced,
            { owner, kind, location },
            { location, actors: [owner], message: `A ${kind} rises at (${location.x}, ${location.y})` },
          );
        }

        for (const cmd of c.drainCommands('build.demolish')) {
          const id = Number((cmd.data as { id?: number }).id);
          const record = records.get(id);
          const owner = players.player();
          if (!record || owner === undefined) continue;
          records.delete(id);
          for (const [item, count] of Object.entries(BUILD_COSTS[record.kind] ?? {})) {
            players.giveItem(owner, item, Math.floor(count / 2));
          }
        }
      },
    });

    // ---------------- Settlement formation ----------------
    ctx.addSystem({
      id: 'building.settlements',
      phase: 'building',
      cadence: CADENCE.daily,
      tick: (c) => {
        const unsettled = [...records.values()].filter((r) => r.settlement === null);
        if (unsettled.length < 5) return;

        // Union-find clustering by 24-tile adjacency.
        const parent = new Map<BuildId, BuildId>();
        const find = (a: BuildId): BuildId => {
          let root = a;
          while (parent.get(root) !== root) root = parent.get(root)!;
          return root;
        };
        for (const r of unsettled) parent.set(r.id, r.id);
        for (const a of unsettled) {
          for (const b of unsettled) {
            if (a.id < b.id && dist(a.location, b.location) <= 24) {
              parent.set(find(a.id), find(b.id));
            }
          }
        }
        const clusters = new Map<BuildId, BuildRecord[]>();
        for (const r of unsettled) {
          const root = find(r.id);
          const list = clusters.get(root) ?? [];
          list.push(r);
          clusters.set(root, list);
        }

        const dir = c.services.get(CityDirectoryKey);
        const world = c.services.tryGet(WorldQueryKey);
        for (const cluster of clusters.values()) {
          const homes = cluster.filter((r) => r.kind === 'home').length;
          const hasWell = cluster.some((r) => r.kind === 'well');
          const hasFood = cluster.some((r) => r.kind === 'farmhouse' || r.kind === 'dock');
          if (homes < 3 || !hasFood) continue;

          const centroid = {
            x: Math.round(cluster.reduce((s, r) => s + r.location.x, 0) / cluster.length),
            y: Math.round(cluster.reduce((s, r) => s + r.location.y, 0) / cluster.length),
          };
          let nearWater = hasWell;
          if (!nearWater && world) {
            for (const d of [3, 6]) {
              if (
                world.isWater(centroid.x + d, centroid.y) || world.isWater(centroid.x - d, centroid.y) ||
                world.isWater(centroid.x, centroid.y + d) || world.isWater(centroid.x, centroid.y - d)
              ) {
                nearWater = true;
                break;
              }
            }
          }
          if (!nearWater) continue;
          if (dir.cityAt(centroid)) continue; // already inside a real city

          const rng = new Rng(deriveSeed(c.worldSeed, 'settlement', foundedCount++));
          const name =
            (rng.pick(SETTLEMENT_SYLLABLES).charAt(0).toUpperCase() + rng.pick(SETTLEMENT_SYLLABLES).slice(1)) +
            rng.pick(SETTLEMENT_SUFFIX);
          const cityId = dir.foundSettlement(name, centroid, cluster[0]!.owner);
          for (const r of cluster) r.settlement = cityId;
        }
      },
    });

    // ---------------- Integrity ----------------
    const damageIn = (center: WorldPos, radius: number, amount: number): void => {
      for (const r of [...records.values()]) {
        if (dist(r.location, center) > radius) continue;
        r.integrity -= amount;
        if (r.integrity <= 0) {
          records.delete(r.id);
          ctx.bus.emit(
            BuildingDestroyed,
            { id: r.id, kind: r.kind, location: r.location },
            { location: r.location, message: `The ${r.kind} at (${r.location.x}, ${r.location.y}) is destroyed` },
          );
        }
      }
    };

    ctx.bus.on(NaturalDisaster, (p) => {
      const amount = p.kind === 'eruption' ? 80 : p.kind === 'wildfire' ? 60 : p.kind === 'flood' ? 40 : 25;
      damageIn(p.location, 512, amount);
    });
    ctx.bus.on(SiegeStarted, (p) => {
      const dir = ctx.services.get(CityDirectoryKey);
      const city = dir.get(p.city);
      if (city?.playerFounded) damageIn(city.location, city.radius + 24, 35);
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'building',
      version: 1,
      capture: () => ({ records: [...records.values()], nextId: ids.capture(), foundedCount }),
      restore: (data) => {
        const d = data as { records: BuildRecord[]; nextId: number; foundedCount: number };
        records.clear();
        for (const r of d.records) records.set(r.id, r);
        ids.restore(d.nextId);
        foundedCount = d.foundedCount;
      },
    });
  },
};
