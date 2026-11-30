// Sending side of the anti-replay sequence: a counter per (account, room, own key) that never repeats
// and never depends on the system clock.
// - Stored in the account's database next to the room key (crypto.roomIdentity): both live and die
//   together, so a new key always starts a new counter and an old key never restarts one.
// - Every value is reserved in ONE IndexedDB transaction BEFORE it is used: two tabs of the same room
//   (same key) never get the same value, and a value is never reused after a crash or reload.
// - If the reservation fails, nothing is sent (fail closed): a gap is harmless, a repeat is not.
import { dbUpdate } from "../storage/db";

export interface SeqCounter {
  /** The next value for this room and key: strictly greater than every value returned before. */
  next(roomId: string, fp: string): Promise<number>;
}

export class SeqExhaustedError extends Error {}

export const seqKey = (roomId: string, fp: string) => `seq.v2/${roomId}/${fp}`;

const bump = (c: { n: number } | undefined) => {
  const n = (c?.n ?? 0) + 1;
  if (!Number.isSafeInteger(n)) throw new SeqExhaustedError("contador de mensagens esgotado"); // never wraps
  return { n };
};

export const idbSeq: SeqCounter = {
  next: async (roomId, fp) => (await dbUpdate<{ n: number }>("meta", seqKey(roomId, fp), bump)).n,
};

/** In-memory counter with the same contract (tests). `fail` simulates a storage failure. */
export function memorySeq(): SeqCounter & { fail: boolean; map: Map<string, { n: number }> } {
  const map = new Map<string, { n: number }>();
  const c = {
    fail: false,
    map,
    async next(roomId: string, fp: string) {
      if (c.fail) throw new Error("falha ao gravar o contador");
      const v = bump(map.get(seqKey(roomId, fp)));
      map.set(seqKey(roomId, fp), v);
      return v.n;
    },
  };
  return c;
}
