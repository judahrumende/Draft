/**
 * Combat module: real-time tick encounters over the shared Combatant
 * components. Squads cooperate — focus fire, flanking bonuses, morale and
 * retreat — rather than trading blind blows. Combat never creates or
 * destroys entities: it deals damage and announces deaths; the entities'
 * owner modules clean up.
 */

import { CombatantC, HealthC, PositionC } from '../core/components.js';
import type { EncounterId, WorldPos } from '../core/domain.js';
import type { Entity } from '../core/ecs.js';
import { IdAllocator } from '../core/ids.js';
import { dist } from '../core/math.js';
import { type EngineContext, type GameModule } from '../core/module.js';
import { CombatEnded, CombatStarted, EntityDied } from '../core/worldEvents.js';

const SIGHT = 10;
const MERGE_RANGE = 12;
const REACH = 1.5;
const FLEE_ESCAPE = 20;
const STALE_TICKS = 30;

interface Member {
  entity: Entity;
  state: 'fighting' | 'fleeing';
}

interface Encounter {
  id: EncounterId;
  members: Member[];
  initiatorSide: string;
  /** Focus-fire target per side. */
  focus: Record<string, number>;
  startedTick: number;
  lastContactTick: number;
  location: WorldPos;
  casualties: Entity[];
  startingCounts: Record<string, number>;
}

export const combatModule: GameModule = {
  id: 'combat',

  init(ctx: EngineContext) {
    const encounters = new Map<EncounterId, Encounter>();
    const inEncounter = new Map<Entity, EncounterId>();
    /** Post-encounter truce: stops instant re-engagement of routed foes. */
    let cooldownUntil = new Map<Entity, number>();
    const ids = new IdAllocator<EncounterId>();

    const sideOf = (c: EngineContext, e: Entity): string | undefined =>
      c.ecs.get(e, CombatantC)?.side;

    const isDown = (c: EngineContext, e: Entity): boolean =>
      !c.ecs.isAlive(e) || (c.ecs.get(e, HealthC)?.hp ?? 0) <= 0;

    const startEncounter = (c: EngineContext, a: Entity, b: Entity, initiator: Entity): void => {
      if (isDown(c, a) || isDown(c, b)) return;
      const existingId = inEncounter.get(a) ?? inEncounter.get(b);
      if (existingId !== undefined) {
        const encounter = encounters.get(existingId);
        if (encounter) {
          for (const e of [a, b]) {
            if (!inEncounter.has(e)) {
              encounter.members.push({ entity: e, state: 'fighting' });
              inEncounter.set(e, encounter.id);
              const side = sideOf(c, e);
              if (side !== undefined) {
                encounter.startingCounts[side] = (encounter.startingCounts[side] ?? 0) + 1;
              }
            }
          }
        }
        return;
      }
      const posA = c.ecs.get(a, PositionC);
      if (!posA) return;
      const sideA = sideOf(c, a);
      const sideB = sideOf(c, b);
      if (sideA === undefined || sideB === undefined) return;
      const encounter: Encounter = {
        id: ids.allocate(),
        members: [
          { entity: a, state: 'fighting' },
          { entity: b, state: 'fighting' },
        ],
        initiatorSide: sideOf(c, initiator) ?? sideA,
        focus: {},
        startedTick: c.clock.tick,
        lastContactTick: c.clock.tick,
        location: { ...posA },
        casualties: [],
        startingCounts: { [sideA]: 1, [sideB]: (sideB === sideA ? 0 : 1) },
      };
      encounters.set(encounter.id, encounter);
      inEncounter.set(a, encounter.id);
      inEncounter.set(b, encounter.id);
      c.bus.emit(
        CombatStarted,
        { encounter: encounter.id, location: encounter.location, attackers: [initiator], defenders: [initiator === a ? b : a] },
        { location: encounter.location, actors: [a, b], message: `Combat erupts (${sideA} vs ${sideB})` },
      );
    };

    // ---------------- Detection ----------------
    ctx.addSystem({
      id: 'combat.detection',
      phase: 'combat',
      cadence: 2,
      tick: (c) => {
        // Keep the truce ledger from growing without bound over long runs.
        if (cooldownUntil.size > 1024) {
          for (const [e, until] of cooldownUntil) {
            if (until <= c.clock.tick) cooldownUntil.delete(e);
          }
        }
        // Coarse spatial buckets keep detection near O(n) even with many
        // combatants spread across the world.
        const buckets = new Map<string, [Entity, WorldPos, string, string][]>();
        const cell = 16;
        for (const e of c.ecs.query(CombatantC, PositionC, HealthC)) {
          if (c.ecs.require(e, HealthC).hp <= 0) continue; // corpses await cleanup
          if ((cooldownUntil.get(e) ?? 0) > c.clock.tick) continue;
          const pos = c.ecs.require(e, PositionC);
          const combatant = c.ecs.require(e, CombatantC);
          const key = `${Math.floor(pos.x / cell)},${Math.floor(pos.y / cell)}`;
          let list = buckets.get(key);
          if (!list) {
            list = [];
            buckets.set(key, list);
          }
          list.push([e, pos, combatant.side, combatant.aggression]);
        }
        for (const [key, list] of buckets) {
          const [bx, by] = key.split(',').map(Number) as [number, number];
          const neighborhood: [Entity, WorldPos, string, string][] = [];
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const other = buckets.get(`${bx + dx},${by + dy}`);
              if (other) neighborhood.push(...other);
            }
          }
          for (const [e, pos, side, aggression] of list) {
            if (aggression !== 'aggressive' || inEncounter.has(e)) continue;
            for (const [other, otherPos, otherSide] of neighborhood) {
              if (other === e || otherSide === side) continue;
              if (dist(pos, otherPos) <= SIGHT) {
                startEncounter(c, e, other, e);
                break;
              }
            }
          }
        }
      },
    });

    // ---------------- Player engage command ----------------
    ctx.addSystem({
      id: 'combat.engage',
      phase: 'input',
      tick: (c) => {
        for (const cmd of c.drainCommands('combat.engage')) {
          const target = (cmd.data as { target?: Entity }).target;
          let playerEntity: Entity | null = null;
          for (const e of c.ecs.query(CombatantC)) {
            if (c.ecs.require(e, CombatantC).side === 'player') {
              playerEntity = e;
              break;
            }
          }
          if (playerEntity === null || target === undefined) continue;
          if (!c.ecs.isAlive(target) || !c.ecs.has(target, CombatantC)) continue;
          startEncounter(c, playerEntity, target, playerEntity);
        }
      },
    });

    // ---------------- Resolution ----------------
    ctx.addSystem({
      id: 'combat.resolution',
      phase: 'combat',
      tick: (c) => {
        const rng = c.rng('combat');
        for (const encounter of [...encounters.values()].sort((a, b) => a.id - b.id)) {
          // Prune the dead and the escaped.
          encounter.members = encounter.members.filter((m) => {
            const alive =
              c.ecs.isAlive(m.entity) &&
              c.ecs.has(m.entity, CombatantC) &&
              (c.ecs.get(m.entity, HealthC)?.hp ?? 0) > 0;
            if (!alive) inEncounter.delete(m.entity);
            return alive;
          });

          const bySide = new Map<string, Member[]>();
          for (const m of encounter.members) {
            const side = sideOf(c, m.entity)!;
            const list = bySide.get(side) ?? [];
            list.push(m);
            bySide.set(side, list);
          }
          const fightingSides = [...bySide.entries()].filter(([, ms]) =>
            ms.some((m) => m.state === 'fighting'),
          );

          if (fightingSides.length <= 1) {
            for (const m of encounter.members) {
              inEncounter.delete(m.entity);
              cooldownUntil.set(m.entity, c.clock.tick + 120);
            }
            encounters.delete(encounter.id);
            const survivorSide = fightingSides[0]?.[0];
            const victor =
              survivorSide === undefined
                ? 'draw'
                : survivorSide === encounter.initiatorSide
                  ? 'attackers'
                  : 'defenders';
            c.bus.emit(
              CombatEnded,
              { encounter: encounter.id, victor, casualties: encounter.casualties },
              {
                location: encounter.location,
                message:
                  encounter.casualties.length > 0
                    ? `The fight ends; ${encounter.casualties.length} lie dead`
                    : 'The fight breaks off',
              },
            );
            continue;
          }

          if (c.clock.tick - encounter.lastContactTick > STALE_TICKS) {
            for (const m of encounter.members) inEncounter.delete(m.entity);
            encounters.delete(encounter.id);
            continue;
          }

          // Per-member action, deterministic order.
          for (const member of [...encounter.members].sort((a, b) => a.entity - b.entity)) {
            const e = member.entity;
            const combatant = c.ecs.get(e, CombatantC);
            const pos = c.ecs.get(e, PositionC);
            const health = c.ecs.get(e, HealthC);
            if (!combatant || !pos || !health) continue;
            const side = combatant.side;
            const enemies = encounter.members.filter(
              (m) => sideOf(c, m.entity) !== side && m.state === 'fighting',
            );
            const allies = bySide.get(side) ?? [];

            // Morale: hp ratio and side casualties erode the will to fight.
            const casualtyFrac =
              1 - allies.length / Math.max(1, encounter.startingCounts[side] ?? allies.length);
            const effectiveMorale =
              combatant.morale * (0.4 + 0.6 * (health.hp / health.maxHp)) - casualtyFrac * 0.3;
            if (combatant.aggression === 'passive' || effectiveMorale < 0.3) {
              member.state = 'fleeing';
            }

            if (member.state === 'fleeing') {
              // Run from the nearest enemy; escape ends participation.
              let nearest: WorldPos | null = null;
              let nearestD = Infinity;
              for (const enemy of enemies) {
                const ep = c.ecs.get(enemy.entity, PositionC);
                if (!ep) continue;
                const d = dist(pos, ep);
                if (d < nearestD) {
                  nearestD = d;
                  nearest = ep;
                }
              }
              if (nearest === null || nearestD > FLEE_ESCAPE) {
                inEncounter.delete(e);
                cooldownUntil.set(e, c.clock.tick + 120);
                encounter.members = encounter.members.filter((m) => m.entity !== e);
                continue;
              }
              const away = 2;
              pos.x += Math.sign(pos.x - nearest.x) * away || away;
              pos.y += Math.sign(pos.y - nearest.y) * away;
              continue;
            }

            if (enemies.length === 0) continue;

            // Focus fire: the whole side hunts the weakest enemy.
            let focus = encounter.focus[side] !== undefined
              ? enemies.find((m) => m.entity === encounter.focus[side])
              : undefined;
            if (!focus) {
              focus = enemies.reduce((a, b) =>
                (c.ecs.get(b.entity, HealthC)?.hp ?? Infinity) < (c.ecs.get(a.entity, HealthC)?.hp ?? Infinity) ? b : a,
              );
              encounter.focus[side] = focus.entity;
            }
            const targetPos = c.ecs.get(focus.entity, PositionC);
            const targetHealth = c.ecs.get(focus.entity, HealthC);
            const targetCombatant = c.ecs.get(focus.entity, CombatantC);
            if (!targetPos || !targetHealth || !targetCombatant) continue;

            const d = dist(pos, targetPos);
            if (d > REACH) {
              const step = Math.min(combatant.speed, d - REACH * 0.5);
              pos.x += ((targetPos.x - pos.x) / d) * step;
              pos.y += ((targetPos.y - pos.y) / d) * step;
              continue;
            }

            // Attack. Flanking: 2+ allies in reach of the target hit oftener.
            encounter.lastContactTick = c.clock.tick;
            const flankers = allies.filter((m) => {
              const ap = c.ecs.get(m.entity, PositionC);
              return ap && dist(ap, targetPos) <= REACH;
            }).length;
            const flankBonus = flankers >= 2 ? 1.25 : 1;
            const hitChance = Math.min(
              0.95,
              0.75 * flankBonus + (combatant.speed - targetCombatant.speed) * 0.05,
            );
            if (!rng.chance(hitChance)) continue;
            let damage = combatant.attack * rng.float(0.6, 1) - targetCombatant.defense * 0.4;
            if (rng.chance(0.05)) damage *= 2; // crit
            damage = Math.max(1, damage);
            targetHealth.hp -= damage;

            if (targetHealth.hp <= 0) {
              encounter.casualties.push(focus.entity);
              delete encounter.focus[side];
              c.bus.emit(
                EntityDied,
                { entity: focus.entity, cause: 'combat', location: { ...targetPos } },
                { location: { ...targetPos }, actors: [focus.entity, e], message: 'A combatant falls in battle' },
              );
            }
          }
        }
      },
    });

    // ---------------- Persistence ----------------
    ctx.save.register({
      id: 'combat',
      version: 1,
      capture: () => ({
        encounters: [...encounters.values()],
        nextId: ids.capture(),
        cooldowns: [...cooldownUntil.entries()].filter(([, until]) => until > ctx.clock.tick),
      }),
      restore: (data) => {
        const d = data as {
          encounters: Encounter[];
          nextId: number;
          cooldowns: [Entity, number][];
        };
        encounters.clear();
        inEncounter.clear();
        for (const encounter of d.encounters) {
          encounters.set(encounter.id, encounter);
          for (const m of encounter.members) inEncounter.set(m.entity, encounter.id);
        }
        ids.restore(d.nextId);
        cooldownUntil = new Map(d.cooldowns);
      },
    });
  },
};
