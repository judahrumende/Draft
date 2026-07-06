/**
 * Save system: each module registers a versioned serializer; a save is the
 * world seed + clock + chronicle + module snapshots (+ chunk delta journal,
 * owned by the world module). Unmodified terrain is never saved — it is
 * regenerable from the seed.
 */

export interface ModuleSerializer {
  readonly id: string;
  readonly version: number;
  capture(): unknown;
  restore(data: unknown, version: number): void;
}

export interface SaveGame {
  formatVersion: number;
  worldSeed: number;
  tick: number;
  modules: Record<string, { version: number; data: unknown }>;
}

export const SAVE_FORMAT_VERSION = 1;

export class SaveRegistry {
  private readonly serializers = new Map<string, ModuleSerializer>();

  register(serializer: ModuleSerializer): void {
    if (this.serializers.has(serializer.id)) {
      throw new Error(`duplicate save serializer '${serializer.id}'`);
    }
    this.serializers.set(serializer.id, serializer);
  }

  snapshot(worldSeed: number, tick: number): SaveGame {
    const modules: SaveGame['modules'] = {};
    for (const [id, s] of this.serializers) {
      modules[id] = { version: s.version, data: s.capture() };
    }
    return { formatVersion: SAVE_FORMAT_VERSION, worldSeed, tick, modules };
  }

  restore(save: SaveGame): void {
    if (save.formatVersion !== SAVE_FORMAT_VERSION) {
      throw new Error(`unsupported save format ${save.formatVersion}`);
    }
    for (const [id, s] of this.serializers) {
      const snap = save.modules[id];
      if (snap) s.restore(snap.data, snap.version);
    }
  }
}
