/**
 * The module contract: how subsystems plug into the engine.
 *
 * A GameModule registers components, systems, event listeners, services, and
 * save serializers in init(). Modules never call each other directly — they
 * share data through the ECS, happenings through the EventBus, and read-only
 * lookups through typed services (see core/services.ts).
 */

import type { EcsWorld } from './ecs.js';
import type { Chronicle, EventBus } from './events.js';
import type { Rng } from './rng.js';
import type { SaveRegistry } from './save.js';
import type { GameClock } from './time.js';

/** Fixed phase order within each tick; the bus flushes between phases. */
export const PHASES = [
  'input',
  'ambient',
  'ecosystem',
  'npc',
  'economy',
  'city',
  'faction',
  'quest',
  'combat',
  'survival',
  'building',
  'cleanup',
] as const;
export type Phase = (typeof PHASES)[number];

export interface System {
  readonly id: string;
  readonly phase: Phase;
  /**
   * Tick every `cadence` ticks (default 1). The engine staggers systems with
   * equal cadence by a deterministic offset so work spreads across ticks.
   * Convenience constants: CADENCE.hourly, CADENCE.daily, CADENCE.seasonal.
   */
  readonly cadence?: number;
  tick(ctx: EngineContext): void;
}

export const CADENCE = {
  everyTick: 1,
  hourly: 60,
  daily: 960, // TICKS_PER_DAY
  seasonal: 960 * 8,
} as const;

/** Typed service locator key. */
export class ServiceKey<T> {
  /** Phantom field carrying T; never assigned. */
  readonly _type?: T;
  constructor(readonly name: string) {}
}

export class ServiceLocator {
  private readonly services = new Map<ServiceKey<unknown>, unknown>();

  provide<T>(key: ServiceKey<T>, impl: T): void {
    if (this.services.has(key as ServiceKey<unknown>)) {
      throw new Error(`service '${key.name}' provided twice`);
    }
    this.services.set(key as ServiceKey<unknown>, impl);
  }

  get<T>(key: ServiceKey<T>): T {
    const impl = this.services.get(key as ServiceKey<unknown>);
    if (impl === undefined) throw new Error(`service '${key.name}' not provided`);
    return impl as T;
  }

  tryGet<T>(key: ServiceKey<T>): T | undefined {
    return this.services.get(key as ServiceKey<unknown>) as T | undefined;
  }
}

/** A player/agent command queued for the input phase (multiplayer-orderable). */
export interface Command {
  readonly kind: string;
  readonly data: unknown;
}

export interface EngineContext {
  readonly worldSeed: number;
  readonly ecs: EcsWorld;
  readonly bus: EventBus;
  readonly chronicle: Chronicle;
  readonly clock: GameClock;
  readonly services: ServiceLocator;
  readonly save: SaveRegistry;
  /**
   * Named deterministic RNG stream, stable across runs and unaffected by
   * other systems' consumption. One stream per concern: rng('npc.gossip').
   */
  rng(stream: string): Rng;
  /** Register a system to run in its declared phase. */
  addSystem(system: System): void;
  /** Queue a command for the next input phase. */
  postCommand(command: Command): void;
  /** Drain commands during the input phase (input systems only). */
  drainCommands(kind?: string): Command[];
}

export interface GameModule {
  readonly id: string;
  /** Init-order dependencies (module ids). Not call-coupling — order only. */
  readonly dependsOn?: readonly string[];
  init(ctx: EngineContext): void;
  /**
   * Called after every module's init(), in the same dependency order.
   * Use for bootstrap steps that need other modules' services (e.g. world
   * history generation, founding-era city placement).
   */
  postInit?(ctx: EngineContext): void;
}
