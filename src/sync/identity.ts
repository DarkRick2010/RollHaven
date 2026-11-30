// Items from a connection that Owlbear's party does not list yet. They wait (bounded, briefly) for the
// party update that identifies the sender; if it never comes they are dropped. The identity written
// inside a message is never used instead (anyone could write any name or player id there).

export class PendingByConnection<T> {
  private waiting = new Map<string, Array<{ item: T; at: number }>>();

  constructor(
    private maxPerConnection = 5,
    private ttlMs = 10_000,
    private maxConnections = 20,
    /** Optional size of an item and budget for all waiting items together (e.g. characters). */
    private weight: (item: T) => number = () => 0,
    private maxWeight = Infinity,
  ) {}

  /** Keeps the item until its sender is identified. Returns false when it was dropped instead. */
  add(connectionId: string, item: T, now: number): boolean {
    this.prune(now);
    let total = 0;
    for (const l of this.waiting.values()) for (const x of l) total += this.weight(x.item);
    if (total + this.weight(item) > this.maxWeight) return false;
    let list = this.waiting.get(connectionId);
    if (!list) {
      if (this.waiting.size >= this.maxConnections) return false;
      this.waiting.set(connectionId, (list = []));
    }
    list.push({ item, at: now });
    if (list.length > this.maxPerConnection) list.shift(); // newest win: a flood cannot grow this
    return true;
  }

  /** Items of a sender that is now identified (still fresh), removed from the waiting area. */
  take(connectionId: string, now: number): T[] {
    const list = this.waiting.get(connectionId) ?? [];
    this.waiting.delete(connectionId);
    return list.filter((x) => now - x.at <= this.ttlMs).map((x) => x.item);
  }

  prune(now: number): void {
    for (const [conn, list] of this.waiting) {
      const fresh = list.filter((x) => now - x.at <= this.ttlMs);
      if (fresh.length) this.waiting.set(conn, fresh);
      else this.waiting.delete(conn);
    }
  }

  get size(): number {
    let n = 0;
    for (const l of this.waiting.values()) n += l.length;
    return n;
  }
}
