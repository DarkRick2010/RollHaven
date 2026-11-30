// Real-time roll notifications for the corner overlay. Listens to the SAME broadcast channel as the
// room sync and validates with the SAME protocol code, but stores nothing: the history stays the
// responsibility of roomSync (popover/background). Recovered snapshots are history, not notified.
import { parseRollMessage, RateLimiter, type SharedRoll } from "../sync/protocol";
import type { Member, RoomBus } from "../sync/roomSync";
import { PendingByConnection } from "../sync/identity";

export interface RollNotice extends SharedRoll {
  /** Player color from Owlbear (party), null if the sender is not in the party list yet. */
  color: string | null;
}

export interface NotifierOptions {
  limiter?: RateLimiter;
  now?(): number;
  onReject?(reason: string): void;
}

export function createRollNotifier(
  bus: Pick<RoomBus, "onMessage" | "getParty" | "onPartyChange">,
  onRoll: (notice: RollNotice) => void,
  opts: NotifierOptions = {},
) {
  const now = opts.now ?? Date.now;
  const limiter = opts.limiter ?? new RateLimiter();
  const party = new Map<string, Member>();
  const unsubs: Array<() => void> = [];
  const unidentified = new PendingByConnection<SharedRoll>();

  /** Identity and color from Owlbear only; sender clock capped at the receive time. */
  const notice = (roll: SharedRoll, m: Member): RollNotice =>
    ({ ...roll, at: Math.min(roll.at, now()), playerId: m.id, playerName: m.name, color: m.color });

  const setParty = (members: Member[]) => {
    party.clear();
    for (const m of members) party.set(m.connectionId, m);
    limiter.forget(party.keys());
    for (const m of members) for (const r of unidentified.take(m.connectionId, now())) onRoll(notice(r, m));
  };

  function receive(data: unknown, connectionId: string) {
    if (!limiter.allow(connectionId, now())) return opts.onReject?.(`limite de frequência: ${connectionId}`);
    let roll: SharedRoll;
    try {
      roll = parseRollMessage(data, now());
    } catch (e) {
      return opts.onReject?.(String((e as Error).message));
    }
    const member = party.get(connectionId);
    // Identity comes from Owlbear, never from the message (same rule as roomSync): an unknown sender
    // waits briefly for the party update, or is dropped.
    if (!member) {
      if (!unidentified.add(connectionId, roll, now())) opts.onReject?.(`remetente não identificado: ${connectionId}`);
      return;
    }
    onRoll(notice(roll, member));
  }

  return {
    async start() {
      setParty(await bus.getParty());
      unsubs.push(bus.onPartyChange(setParty)); // identity only; snapshots are not notifications
      unsubs.push(bus.onMessage(receive));
    },
    stop() {
      for (const u of unsubs.splice(0)) u();
    },
    receive,
  };
}
