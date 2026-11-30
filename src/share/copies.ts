// The GM's copies of the sheets players share, kept only in the GM's browser (IndexedDB "shared").
// A copy holds the owner's confirmed version plus the GM's own unconfirmed changes (`fields`), so
// nothing the owner wrote is ever overwritten by a stale GM view.
import { emptySheet, type Sheet } from "../sheet/model";
import { dbAll, dbDelete, dbGet, dbUpdate } from "../storage/db";
import { applyFields, diffFields, type Fields } from "./protocol";

export interface SharedCopy {
  key: string;
  roomId: string;
  ownerId: string;
  ownerName: string;
  /** Owner's version; `sheet.revision` is the owner's revision. */
  sheet: Sheet;
  receivedAt: number;
  /** GM changes not yet confirmed by the owner (only the fields the GM touched). */
  fields: Fields;
  /** Edit sent and waiting for the owner's answer (resent with the same id: idempotent). */
  inflight: { editId: string; base: number; fields: Fields; at: number; /** sends so far (backoff) */ attempts?: number } | null;
  /** Owner accepted an edit at this revision; wait for its share before sending more. */
  awaitRevision: number;
  /** Owner's sheet changed before the GM's edit arrived: GM must discard or reapply. */
  conflict: boolean;
  /**
   * Owlbear player id of the GM this copy was sealed for. Storage is per browser, so on a shared
   * computer this keeps one account's copies out of another's list and cleanup. Absent on old copies.
   */
  holderId?: string;
  /**
   * Key fingerprint of the owner's DEVICE this copy came from (multi-device, docs/PLANO.md seção 28).
   * Edits go only to it; only its manifest/unshare can drop the copy. Absent on copies made before
   * multi-device: set by the next FULL share from the device that really has the sheet, never guessed.
   */
  sourceFp?: string;
  /**
   * The SAME sheet id also arrives from another trusted device of the owner (`fp`). Metadata only:
   * that device's content is never stored. The copy keeps its origin until the user revokes it.
   */
  collision?: { fp: string; revision: number | null; at: number; notifiedAt: number };
}

/** The GM has changes not yet confirmed by the owner (never deleted without the GM's decision). */
export const hasPending = (c: SharedCopy) => Object.keys(c.fields).length > 0 || !!c.inflight;

/** Owner in the key: another player cannot overwrite a copy by reusing a sheet id. */
export const copyKey = (roomId: string, ownerId: string, sheetId: string) => `${roomId}/${ownerId}/${sheetId}`;

export function newCopy(roomId: string, ownerId: string, ownerName: string, sheetId: string, now: number): SharedCopy {
  return {
    key: copyKey(roomId, ownerId, sheetId), roomId, ownerId, ownerName,
    sheet: { ...emptySheet(), id: sheetId, shareWithGm: true }, receivedAt: now,
    fields: {}, inflight: null, awaitRevision: 0, conflict: false,
  };
}

/** What the GM sees: the owner's version with the GM's pending changes on top. */
export function copyView(c: SharedCopy): Sheet {
  try {
    return applyFields(c.sheet, c.fields);
  } catch {
    return c.sheet;
  }
}

/** Drops GM changes that the owner's version already has. */
export const pruneFields = (c: SharedCopy): Fields => diffFields(c.sheet, copyView(c));

/** GM edited the copy: keep only what differs from the owner's version. */
export const withDraft = (c: SharedCopy, edited: Sheet): SharedCopy => ({ ...c, fields: diffFields(c.sheet, edited) });

export interface CopyStore {
  getCopy(key: string): Promise<SharedCopy | undefined>;
  listCopies(roomId: string): Promise<SharedCopy[]>;
  /** Every room (retention cleanup). */
  listAll(): Promise<SharedCopy[]>;
  /** Atomic read-modify-write; returning undefined leaves the stored value unchanged. */
  updateCopy(key: string, fn: (c: SharedCopy | undefined) => SharedCopy | undefined): Promise<SharedCopy | undefined>;
  deleteCopy(key: string): Promise<void>;
}

class Unchanged extends Error {}

export const idbCopies: CopyStore = {
  getCopy: (key) => dbGet<SharedCopy>("shared", key),
  listCopies: async (roomId) => (await dbAll<SharedCopy>("shared")).filter((c) => c.roomId === roomId),
  listAll: () => dbAll<SharedCopy>("shared"),
  async updateCopy(key, fn) {
    let kept: SharedCopy | undefined;
    try {
      return await dbUpdate<SharedCopy>("shared", key, (c) => {
        const next = fn(c);
        if (!next) {
          kept = c;
          throw new Unchanged();
        }
        return next;
      });
    } catch (e) {
      if (e instanceof Unchanged) return kept;
      throw e;
    }
  },
  deleteCopy: (key) => dbDelete("shared", key),
};

/** In-memory store with the same contract (tests: one per simulated browser). */
export function memoryCopies(): CopyStore {
  const m = new Map<string, SharedCopy>();
  const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
  return {
    getCopy: async (k) => clone(m.get(k)),
    listCopies: async (roomId) => [...m.values()].filter((c) => c.roomId === roomId).map(clone),
    listAll: async () => [...m.values()].map(clone),
    async updateCopy(k, fn) {
      const next = fn(clone(m.get(k)));
      if (next) m.set(k, clone(next));
      return clone(next ?? m.get(k));
    },
    deleteCopy: async (k) => void m.delete(k),
  };
}
