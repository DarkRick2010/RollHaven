// Room synchronization, independent of the Owlbear SDK so it can run against several clients in tests.
// Real time: broadcast. Late joiners / reconnects: each player's metadata snapshot (D17–D25).
import { addRoomRolls, listRoomRolls, type RoomRoll } from "./roomHistory";
import { PendingByConnection } from "./identity";
import {
  encodeRollMessage, parseRollMessage, parseSnapshot, RateLimiter, SNAPSHOT_KEY, SNAPSHOT_SIZE, toSharedRoll,
  type LocalRoll, type RollMessage, type SharedRoll,
} from "./protocol";

export interface Member {
  id: string;
  connectionId: string;
  name: string;
  color: string;
  metadata: Record<string, unknown>;
}

/** The subset of OBR the sync needs. `obrBus.ts` implements it with the real SDK. */
export interface RoomBus {
  roomId: string;
  getSelf(): Promise<Member>;
  send(message: RollMessage): Promise<void>;
  onMessage(cb: (data: unknown, connectionId: string) => void): () => void;
  /** Other players currently in the room. */
  getParty(): Promise<Member[]>;
  onPartyChange(cb: (members: Member[]) => void): () => void;
  setSnapshot(rolls: SharedRoll[]): Promise<void>;
}

export interface RoomSyncOptions {
  /** Called with rolls stored for the first time (from any source). */
  onNew?(rolls: RoomRoll[]): void;
  /**
   * Called after every store attempt, even when nothing was new. Another page (popover vs
   * background) may have stored the same roll first; the UI must still re-read the history.
   */
  onStored?(): void;
  /** Called when a message or snapshot entry is rejected. */
  onReject?(reason: string): void;
  limiter?: RateLimiter;
  now?(): number;
}

/** Sender: at most 1 roll per second (10 per 10 s), half of what receivers accept (20 per 10 s). */
export const MIN_SEND_INTERVAL_MS = 1000;

export function createRoomSync(bus: RoomBus, opts: RoomSyncOptions = {}) {
  const now = opts.now ?? Date.now;
  const limiter = opts.limiter ?? new RateLimiter();
  const party = new Map<string, Member>(); // connectionId → member
  const unsubs: Array<() => void> = [];
  // Serialize writes so concurrent sources (broadcast + party change) don't interleave.
  let queue: Promise<unknown> = Promise.resolve();

  // Ids already stored for this room (by this page or seen as already present). Repeated party changes
  // re-deliver the same snapshots; without this, each one re-ran a full IndexedDB ingest and the
  // serialized queue delayed later work — including, before Phase 6.1, the outgoing broadcast.
  const known = new Set<string>();
  let self: Member | null = null;
  /** Rolls whose sender the party does not list yet (never stored with a self-declared identity). */
  const unidentified = new PendingByConnection<SharedRoll>();

  const store = (rolls: RoomRoll[]) => {
    for (const r of rolls) known.add(r.id);
    const p = queue.then(() => addRoomRolls(rolls)).then((added) => {
      if (added.length) opts.onNew?.(added);
      opts.onStored?.();
      return added;
    });
    queue = p.catch(() => undefined);
    return p;
  };

  /**
   * Identity comes from Owlbear (party), never from the message. The sender's clock is capped at the
   * receive time: a roll dated in the future can neither stay on top nor push real rolls out.
   */
  const withIdentity = (roll: SharedRoll, member: Member): RoomRoll => ({
    ...roll,
    at: Math.min(roll.at, now()),
    playerId: member.id,
    playerName: member.name,
    color: member.color,
    roomId: bus.roomId,
    receivedAt: now(),
  });

  function setParty(members: Member[]) {
    party.clear();
    for (const m of members) party.set(m.connectionId, m);
    limiter.forget(party.keys());
    // Senders identified now: their waiting rolls are stored with Owlbear's identity.
    const ready = members.flatMap((m) => unidentified.take(m.connectionId, now()).map((r) => withIdentity(r, m)));
    const fresh = ready.filter((r) => !known.has(r.id));
    if (fresh.length) void store(fresh);
  }

  function ingestMembers(members: Member[]) {
    const rolls: RoomRoll[] = [];
    for (const m of members) {
      for (const r of parseSnapshot(m.metadata[SNAPSHOT_KEY], now())) if (!known.has(r.id)) rolls.push(withIdentity(r, m));
    }
    return rolls.length ? store(rolls) : Promise.resolve([]);
  }

  async function receive(data: unknown, connectionId: string) {
    if (!limiter.allow(connectionId, now())) return opts.onReject?.(`limite de frequência: ${connectionId}`);
    let roll: SharedRoll;
    try {
      roll = parseRollMessage(data, now());
    } catch (e) {
      return opts.onReject?.(String((e as Error).message));
    }
    const member = party.get(connectionId);
    if (!member) {
      if (!unidentified.add(connectionId, roll, now())) opts.onReject?.(`remetente não identificado: ${connectionId}`);
      return;
    }
    await store([withIdentity(roll, member)]);
  }

  async function publishSnapshot(selfId: string) {
    const mine = (await listRoomRolls(bus.roomId)).filter((r) => r.playerId === selfId).slice(0, SNAPSHOT_SIZE);
    // Strip local-only fields: only SharedRoll goes to the room.
    await bus.setSnapshot(mine.map(({ roomId: _r, color: _c, receivedAt: _t, ...shared }) => shared));
  }

  return {
    async start() {
      self = await bus.getSelf();
      for (const r of await listRoomRolls(bus.roomId)) known.add(r.id);
      setParty(await bus.getParty());
      unsubs.push(bus.onMessage((data, connectionId) => void receive(data, connectionId)));
      unsubs.push(
        bus.onPartyChange((members) => {
          setParty(members);
          void ingestMembers(members);
        }),
      );
      // Recover: what others still have in their snapshots, plus our own (reconnect from another device).
      await ingestMembers([...party.values(), self!]);
    },

    stop() {
      for (const u of unsubs.splice(0)) u();
    },

    /**
     * Shares a roll made locally. The local result is official; this never rolls again.
     * Sender throttling happens before rolling (useRolls), so a roll is never made and then dropped.
     */
    async publish(local: LocalRoll): Promise<RoomRoll | null> {
      const me = self ?? (self = await bus.getSelf());
      const shared = toSharedRoll(local, { id: me.id, name: me.name });
      // Real time first: the broadcast never waits for storage or for round trips to Owlbear.
      const sent = bus.send(encodeRollMessage(shared));
      const stored = store([withIdentity(shared, me)]);
      void bus.getSelf().then((s) => (self = s), () => {}); // refresh name/color for the next roll
      await sent;
      const [record] = await stored;
      await publishSnapshot(me.id);
      return record ?? null;
    },

    /** Exposed for tests: process a message as if it came from the network. */
    receive,
    list: () => listRoomRolls(bus.roomId),
  };
}

export type RoomSync = ReturnType<typeof createRoomSync>;
