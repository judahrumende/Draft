/**
 * Entity-Component store. Data-oriented: all game state lives in per-type
 * component stores; systems are stateless functions over queries.
 *
 * Iteration order of stores is Map insertion order, which is deterministic —
 * queries never introduce nondeterminism.
 */

import type { Brand } from './domain.js';
import { IdAllocator } from './ids.js';

export type Entity = Brand<number, 'Entity'>;

export interface ComponentType<T> {
  readonly name: string;
  /** Phantom field carrying T; never assigned. */
  readonly _type?: T;
}

const registeredComponents = new Map<string, ComponentType<unknown>>();

/**
 * Define (or fetch) a component type. Component names are global and unique
 * so snapshots can address stores by name.
 */
export function defineComponent<T>(name: string): ComponentType<T> {
  const existing = registeredComponents.get(name);
  if (existing) return existing as ComponentType<T>;
  const type: ComponentType<T> = { name };
  registeredComponents.set(name, type as ComponentType<unknown>);
  return type;
}

export interface EcsSnapshot {
  nextEntity: number;
  entities: number[];
  components: Record<string, [number, unknown][]>;
}

export class EcsWorld {
  private readonly allocator = new IdAllocator<Entity>();
  private readonly alive = new Set<Entity>();
  private readonly stores = new Map<ComponentType<unknown>, Map<Entity, unknown>>();

  create(): Entity {
    const e = this.allocator.allocate();
    this.alive.add(e);
    return e;
  }

  isAlive(e: Entity): boolean {
    return this.alive.has(e);
  }

  destroy(e: Entity): void {
    if (!this.alive.delete(e)) return;
    for (const store of this.stores.values()) store.delete(e);
  }

  private storeOf<T>(type: ComponentType<T>): Map<Entity, T> {
    let store = this.stores.get(type as ComponentType<unknown>);
    if (!store) {
      store = new Map();
      this.stores.set(type as ComponentType<unknown>, store);
    }
    return store as Map<Entity, T>;
  }

  add<T>(e: Entity, type: ComponentType<T>, value: T): T {
    if (!this.alive.has(e)) throw new Error(`add ${type.name} to dead entity ${e}`);
    this.storeOf(type).set(e, value);
    return value;
  }

  get<T>(e: Entity, type: ComponentType<T>): T | undefined {
    return this.storeOf(type).get(e);
  }

  /** Like get(), but throws if missing — for invariants, not flow control. */
  require<T>(e: Entity, type: ComponentType<T>): T {
    const value = this.storeOf(type).get(e);
    if (value === undefined) throw new Error(`entity ${e} missing component ${type.name}`);
    return value;
  }

  has(e: Entity, type: ComponentType<unknown>): boolean {
    return this.storeOf(type).has(e);
  }

  remove(e: Entity, type: ComponentType<unknown>): void {
    this.storeOf(type).delete(e);
  }

  count(type: ComponentType<unknown>): number {
    return this.storeOf(type).size;
  }

  /** All entities holding every listed component, iterated deterministically. */
  *query(...types: ComponentType<unknown>[]): IterableIterator<Entity> {
    if (types.length === 0) {
      yield* this.alive;
      return;
    }
    // Iterate the smallest store; membership-check the rest.
    let smallest = this.storeOf(types[0] as ComponentType<unknown>);
    for (const type of types) {
      const store = this.storeOf(type);
      if (store.size < smallest.size) smallest = store;
    }
    const entities = [...smallest.keys()]; // snapshot: systems may mutate during iteration
    outer: for (const e of entities) {
      if (!this.alive.has(e)) continue;
      for (const type of types) {
        if (!this.storeOf(type).has(e)) continue outer;
      }
      yield e;
    }
  }

  /** Entities plus their component value for a single-component query. */
  *pairs<T>(type: ComponentType<T>): IterableIterator<[Entity, T]> {
    const store = this.storeOf(type);
    for (const [e, v] of [...store.entries()]) {
      if (this.alive.has(e)) yield [e, v];
    }
  }

  capture(): EcsSnapshot {
    const components: Record<string, [number, unknown][]> = {};
    for (const [type, store] of this.stores) {
      if (store.size === 0) continue;
      components[type.name] = [...store.entries()].map(([e, v]) => [e as number, v]);
    }
    return {
      nextEntity: this.allocator.capture(),
      entities: [...this.alive] as number[],
      components,
    };
  }

  restore(snapshot: EcsSnapshot): void {
    this.alive.clear();
    this.stores.clear();
    this.allocator.restore(snapshot.nextEntity);
    for (const e of snapshot.entities) this.alive.add(e as Entity);
    for (const [name, entries] of Object.entries(snapshot.components)) {
      const type = registeredComponents.get(name);
      if (!type) throw new Error(`snapshot references unknown component '${name}'`);
      const store = this.storeOf(type);
      for (const [e, v] of entries) store.set(e as Entity, v);
    }
  }
}
