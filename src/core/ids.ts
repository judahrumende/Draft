/** Deterministic, serializable id allocation for branded numeric id types. */

export class IdAllocator<Id extends number> {
  private nextId: number;

  constructor(start = 1) {
    this.nextId = start;
  }

  allocate(): Id {
    return this.nextId++ as Id;
  }

  /** Highest id handed out so far (for snapshots). */
  capture(): number {
    return this.nextId;
  }

  restore(next: number): void {
    this.nextId = next;
  }
}
