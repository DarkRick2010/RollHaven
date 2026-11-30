// Ordered, de-duplicated queue of roll notifications: one on screen at a time, never interrupted.
// Bounded: at most MAX_PENDING wait (when full, the OLDEST waiting one is dropped) and none waits more
// than MAX_WAIT_MS — a busy table or a flood never delays the latest rolls. Dropped notifications are
// only notifications: the rolls stay in the room history.

export const MAX_PENDING = 4;
export const MAX_WAIT_MS = 15_000;

export class NotificationQueue<T extends { id: string }> {
  private items: Array<{ item: T; at: number }> = [];
  /** Notifications dropped so far (full queue or waited too long). */
  dropped = 0;
  private seen: string[] = [];
  private seenSet = new Set<string>();
  current: T | null = null;

  constructor(
    private onChange: (current: T | null, pending: number) => void,
    /** How many ids to remember for de-duplication (bounded memory). */
    private memory = 500,
    private now: () => number = Date.now,
  ) {}

  get pending(): number {
    return this.items.length;
  }

  /** Adds a roll; returns false if this id was already queued or shown. */
  push(item: T): boolean {
    if (this.seenSet.has(item.id)) return false;
    this.seenSet.add(item.id);
    this.seen.push(item.id);
    if (this.seen.length > this.memory) this.seenSet.delete(this.seen.shift()!);
    this.items.push({ item, at: this.now() });
    while (this.items.length > MAX_PENDING) {
      this.items.shift();
      this.dropped++;
    }
    if (!this.current) this.advance();
    else this.onChange(this.current, this.items.length);
    return true;
  }

  /** Called when the notification with this id finished; stale calls are ignored. */
  done(id: string): void {
    if (this.current?.id !== id) return;
    this.advance();
  }

  private advance() {
    let next = this.items.shift();
    while (next && this.now() - next.at > MAX_WAIT_MS) {
      this.dropped++;
      next = this.items.shift();
    }
    this.current = next?.item ?? null;
    this.onChange(this.current, this.items.length);
  }
}
