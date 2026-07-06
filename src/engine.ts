/**
 * The Engine: owns the ECS, event bus, chronicle, clock, RNG streams, and
 * services; wires GameModules together and drives the fixed-phase tick loop.
 *
 * Determinism contract: a given (worldSeed, module list, ordered command
 * stream) always produces the identical world and chronicle.
 */

import { EcsWorld } from './core/ecs.js';
import { Chronicle, EventBus } from './core/events.js';
import {
  CADENCE,
  type Command,
  type EngineContext,
  type GameModule,
  PHASES,
  type Phase,
  ServiceLocator,
  type System,
} from './core/module.js';
import { Rng, deriveSeed } from './core/rng.js';
import { SaveRegistry, type SaveGame } from './core/save.js';
import { GameClock, TICKS_PER_DAY } from './core/time.js';
import { DayStarted, SeasonChanged } from './core/worldEvents.js';

export interface EngineOptions {
  worldSeed: number;
  modules: readonly GameModule[];
}

export class Engine {
  readonly worldSeed: number;
  readonly ecs = new EcsWorld();
  readonly chronicle = new Chronicle();
  readonly clock = new GameClock();
  readonly services = new ServiceLocator();
  readonly save = new SaveRegistry();
  readonly bus: EventBus;

  private readonly modules: GameModule[];
  private readonly rngStreams = new Map<string, Rng>();
  private readonly systemsByPhase = new Map<Phase, System[]>();
  private readonly systemOffsets = new Map<System, number>();
  private commandQueue: Command[] = [];
  private initialized = false;
  private lastSeason: string | null = null;

  readonly ctx: EngineContext;

  constructor(options: EngineOptions) {
    this.worldSeed = options.worldSeed >>> 0;
    this.modules = topoSort(options.modules);
    this.bus = new EventBus(this.chronicle, () => this.clock.tick);
    for (const phase of PHASES) this.systemsByPhase.set(phase, []);

    this.ctx = {
      worldSeed: this.worldSeed,
      ecs: this.ecs,
      bus: this.bus,
      chronicle: this.chronicle,
      clock: this.clock,
      services: this.services,
      save: this.save,
      rng: (stream) => this.rngStream(stream),
      addSystem: (system) => this.addSystem(system),
      postCommand: (command) => {
        this.commandQueue.push(command);
      },
      drainCommands: (kind) => this.drainCommands(kind),
    };

    this.save.register({
      id: 'engine.core',
      version: 1,
      capture: () => ({
        clock: this.clock.capture(),
        chronicle: this.chronicle.capture(),
        ecs: this.ecs.capture(),
        rngStreams: [...this.rngStreams.entries()].map(
          ([name, rng]) => [name, rng.captureState()] as const,
        ),
        lastSeason: this.lastSeason,
      }),
      restore: (data) => {
        const d = data as {
          clock: number;
          chronicle: { entries: never[]; nextId: number };
          ecs: Parameters<EcsWorld['restore']>[0];
          rngStreams: [string, [number, number, number, number]][];
          lastSeason: string | null;
        };
        this.clock.restore(d.clock);
        this.chronicle.restore(d.chronicle);
        this.ecs.restore(d.ecs);
        for (const [name, state] of d.rngStreams) {
          this.rngStream(name).restoreState(state);
        }
        this.lastSeason = d.lastSeason;
      },
    });
  }

  /** Named deterministic RNG stream; created lazily, stable across runs. */
  rngStream(name: string): Rng {
    let rng = this.rngStreams.get(name);
    if (!rng) {
      rng = new Rng(deriveSeed(this.worldSeed, 'stream', name));
      this.rngStreams.set(name, rng);
    }
    return rng;
  }

  private addSystem(system: System): void {
    const list = this.systemsByPhase.get(system.phase);
    if (!list) throw new Error(`system '${system.id}' declares unknown phase '${system.phase}'`);
    if (list.some((s) => s.id === system.id)) {
      throw new Error(`duplicate system id '${system.id}'`);
    }
    list.push(system);
    const cadence = system.cadence ?? CADENCE.everyTick;
    this.systemOffsets.set(
      system,
      cadence <= 1 ? 0 : deriveSeed(this.worldSeed, 'system.offset', system.id) % cadence,
    );
  }

  private drainCommands(kind?: string): Command[] {
    if (kind === undefined) {
      const all = this.commandQueue;
      this.commandQueue = [];
      return all;
    }
    const matched: Command[] = [];
    this.commandQueue = this.commandQueue.filter((c) => {
      if (c.kind === kind) {
        matched.push(c);
        return false;
      }
      return true;
    });
    return matched;
  }

  /** Initialize all modules (dependency order), then run their postInit. */
  init(): void {
    if (this.initialized) throw new Error('Engine.init called twice');
    this.initialized = true;
    for (const module of this.modules) {
      module.init(this.ctx);
      this.bus.flush();
    }
    for (const module of this.modules) {
      module.postInit?.(this.ctx);
      this.bus.flush();
    }
    this.lastSeason = this.clock.season;
  }

  postCommand(command: Command): void {
    this.commandQueue.push(command);
  }

  /** Advance the simulation by exactly one tick. */
  tick(): void {
    if (!this.initialized) throw new Error('Engine.tick before init');

    if (this.clock.isDayStart) {
      const c = this.clock.calendar;
      this.bus.emit(DayStarted, { day: this.clock.day, season: c.season, year: c.year });
      if (this.lastSeason !== null && this.lastSeason !== c.season) {
        this.bus.emit(
          SeasonChanged,
          { season: c.season, year: c.year },
          { message: `${c.season} arrives in year ${c.year}` },
        );
      }
      this.lastSeason = c.season;
    }

    for (const phase of PHASES) {
      const systems = this.systemsByPhase.get(phase);
      if (systems) {
        for (const system of systems) {
          const cadence = system.cadence ?? CADENCE.everyTick;
          if (cadence <= 1 || (this.clock.tick + (this.systemOffsets.get(system) ?? 0)) % cadence === 0) {
            system.tick(this.ctx);
          }
        }
      }
      this.bus.flush();
    }

    this.clock.advance();
  }

  advanceTicks(n: number): void {
    for (let i = 0; i < n; i++) this.tick();
  }

  advanceDays(n: number): void {
    this.advanceTicks(n * TICKS_PER_DAY);
  }

  snapshot(): SaveGame {
    return this.save.snapshot(this.worldSeed, this.clock.tick);
  }

  restore(saveGame: SaveGame): void {
    if (saveGame.worldSeed !== this.worldSeed) {
      throw new Error(
        `save seed ${saveGame.worldSeed} does not match engine seed ${this.worldSeed}`,
      );
    }
    this.save.restore(saveGame);
  }
}

/** Stable topological sort by dependsOn; throws on cycles/missing deps. */
function topoSort(modules: readonly GameModule[]): GameModule[] {
  const byId = new Map<string, GameModule>();
  for (const m of modules) {
    if (byId.has(m.id)) throw new Error(`duplicate module id '${m.id}'`);
    byId.set(m.id, m);
  }
  const sorted: GameModule[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();

  const visit = (m: GameModule): void => {
    if (done.has(m.id)) return;
    if (visiting.has(m.id)) throw new Error(`module dependency cycle at '${m.id}'`);
    visiting.add(m.id);
    for (const dep of m.dependsOn ?? []) {
      const depModule = byId.get(dep);
      if (!depModule) throw new Error(`module '${m.id}' depends on missing module '${dep}'`);
      visit(depModule);
    }
    visiting.delete(m.id);
    done.add(m.id);
    sorted.push(m);
  };

  for (const m of modules) visit(m);
  return sorted;
}
