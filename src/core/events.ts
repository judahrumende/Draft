/**
 * Typed event bus + the Chronicle (permanent world history).
 *
 * Modules communicate exclusively through components (shared data) and events
 * (shared happenings). Emission is deferred: events queue up during a phase
 * and are delivered between phases in deterministic FIFO order.
 *
 * Events marked `significant` are recorded in the Chronicle with a game
 * timestamp, location, actors, and an optional causal link to a prior entry.
 * The Chronicle is what makes emergent stories legible: quests, rumors, NPC
 * memories, and the demo's narrative log all read from it.
 */

import type { RegionId, WorldPos } from './domain.js';

export type ChronicleId = number;

export interface EventDef<T> {
  readonly type: string;
  readonly significant: boolean;
  /** Phantom field carrying T; never assigned. */
  readonly _payload?: T;
}

const registeredEvents = new Map<string, EventDef<unknown>>();

export function defineEvent<T>(type: string, opts: { significant?: boolean } = {}): EventDef<T> {
  const existing = registeredEvents.get(type);
  if (existing) return existing as EventDef<T>;
  const def: EventDef<T> = { type, significant: opts.significant ?? false };
  registeredEvents.set(type, def as EventDef<unknown>);
  return def;
}

export interface EventMeta {
  location?: WorldPos;
  region?: RegionId;
  /** Loosely-typed actor ids (entities, npcs, cities…) for chronicle search. */
  actors?: readonly number[];
  /** Chronicle id of the event that caused this one (causal chains). */
  cause?: ChronicleId;
  /** Human-readable line for the chronicle; falls back to the event type. */
  message?: string;
}

export interface ChronicleEntry {
  id: ChronicleId;
  tick: number;
  type: string;
  message: string;
  location?: WorldPos;
  region?: RegionId;
  actors?: readonly number[];
  causeId?: ChronicleId;
  data: unknown;
}

export interface ChronicleQuery {
  type?: string;
  sinceTick?: number;
  untilTick?: number;
  region?: RegionId;
  actor?: number;
}

export class Chronicle {
  private entries: ChronicleEntry[] = [];
  private nextId: ChronicleId = 1;

  append(
    tick: number,
    type: string,
    data: unknown,
    meta: EventMeta = {},
  ): ChronicleEntry {
    const entry: ChronicleEntry = {
      id: this.nextId++,
      tick,
      type,
      message: meta.message ?? type,
      data,
    };
    if (meta.location) entry.location = meta.location;
    if (meta.region) entry.region = meta.region;
    if (meta.actors && meta.actors.length > 0) entry.actors = [...meta.actors];
    if (meta.cause !== undefined) entry.causeId = meta.cause;
    this.entries.push(entry);
    return entry;
  }

  get(id: ChronicleId): ChronicleEntry | undefined {
    // Ids are dense and ascending; direct index with fallback scan.
    const guess = this.entries[id - 1];
    if (guess && guess.id === id) return guess;
    return this.entries.find((e) => e.id === id);
  }

  query(q: ChronicleQuery = {}): ChronicleEntry[] {
    return this.entries.filter((e) => {
      if (q.type !== undefined && e.type !== q.type) return false;
      if (q.sinceTick !== undefined && e.tick < q.sinceTick) return false;
      if (q.untilTick !== undefined && e.tick > q.untilTick) return false;
      if (q.region !== undefined && e.region !== q.region) return false;
      if (q.actor !== undefined && !(e.actors ?? []).includes(q.actor)) return false;
      return true;
    });
  }

  latest(n: number): ChronicleEntry[] {
    return this.entries.slice(-n);
  }

  /** Walk the causal chain from an entry back to its root cause. */
  causeChain(id: ChronicleId): ChronicleEntry[] {
    const chain: ChronicleEntry[] = [];
    let current = this.get(id);
    while (current) {
      chain.push(current);
      current = current.causeId !== undefined ? this.get(current.causeId) : undefined;
      if (chain.length > 64) break; // defensive: malformed cycles
    }
    return chain.reverse();
  }

  get length(): number {
    return this.entries.length;
  }

  all(): readonly ChronicleEntry[] {
    return this.entries;
  }

  /** FNV-1a hash over the structural history — for determinism tests. */
  hash(): number {
    let h = 0x811c9dc5;
    const mixStr = (s: string) => {
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
    };
    for (const e of this.entries) {
      mixStr(`${e.id}|${e.tick}|${e.type}|${e.message}|${e.causeId ?? ''}`);
      mixStr(JSON.stringify(e.data) ?? '');
    }
    return h >>> 0;
  }

  capture(): { entries: ChronicleEntry[]; nextId: number } {
    return { entries: this.entries, nextId: this.nextId };
  }

  restore(snapshot: { entries: ChronicleEntry[]; nextId: number }): void {
    this.entries = snapshot.entries;
    this.nextId = snapshot.nextId;
  }
}

type Handler<T> = (payload: T, entry: ChronicleEntry | null) => void;

interface PendingEvent {
  def: EventDef<unknown>;
  payload: unknown;
  meta: EventMeta;
}

export class EventBus {
  private readonly handlers = new Map<string, Handler<unknown>[]>();
  private pending: PendingEvent[] = [];

  constructor(
    private readonly chronicle: Chronicle,
    private readonly tickSource: () => number,
  ) {}

  on<T>(def: EventDef<T>, handler: Handler<T>): () => void {
    let list = this.handlers.get(def.type);
    if (!list) {
      list = [];
      this.handlers.set(def.type, list);
    }
    list.push(handler as Handler<unknown>);
    return () => {
      const l = this.handlers.get(def.type);
      if (!l) return;
      const idx = l.indexOf(handler as Handler<unknown>);
      if (idx >= 0) l.splice(idx, 1);
    };
  }

  /**
   * Queue an event for the next flush. Significant events are chronicled at
   * delivery time; handlers receive the chronicle entry for causal linking.
   */
  emit<T>(def: EventDef<T>, payload: T, meta: EventMeta = {}): void {
    this.pending.push({ def: def as EventDef<unknown>, payload, meta });
  }

  /**
   * Deliver queued events in FIFO order. Events emitted by handlers are
   * appended to the same flush (bounded to avoid runaway cascades).
   */
  flush(maxCascade = 10_000): number {
    let delivered = 0;
    while (this.pending.length > 0) {
      if (delivered >= maxCascade) {
        throw new Error(`EventBus.flush exceeded ${maxCascade} events — runaway cascade?`);
      }
      const batch = this.pending;
      this.pending = [];
      for (const { def, payload, meta } of batch) {
        delivered++;
        const entry = def.significant
          ? this.chronicle.append(this.tickSource(), def.type, payload, meta)
          : null;
        const list = this.handlers.get(def.type);
        if (!list) continue;
        for (const handler of [...list]) handler(payload, entry);
      }
    }
    return delivered;
  }

  get pendingCount(): number {
    return this.pending.length;
  }
}
