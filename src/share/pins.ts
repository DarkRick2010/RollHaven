// Which keys (devices) of each participant this browser trusts, per room — with an audit trail.
// docs/PLANO.md seção 28.
// - First key ever seen for (room, player id): trusted ("trust on first use").
// - Any OTHER key of that player is PENDING: nothing is sent to it or accepted from it until the user
//   decides — Add (one more device), Replace (revoke all the others) or Reject.
// - Up to MAX_TRUSTED trusted keys and MAX_PENDING pending ones per player and room.
// - Revoked keys stay revoked: reconnecting with one never trusts it again; only Restore does.
// - Each trusted key remembers the highest message `seq` accepted from it (persistent anti-replay).
// Player id = Owlbear's id (documented as the same when the player joins a room again). The trust
// decision is LOCAL to this browser: it says nothing to the others and erases nothing elsewhere.
import { dbAll, dbGet, dbUpdate } from "../storage/db";

export const MAX_TRUSTED = 5;
export const MAX_PENDING = 3;
/** A device not seen for this long is shown as old (it keeps its status). */
export const OLD_DEVICE_MS = 90 * 24 * 3600_000;
/** lastSeen is refreshed at most this often (no database write on every party change). */
const SEEN_GRANULARITY_MS = 3600_000;
const MAX_HISTORY = 100;

export interface DeviceKey {
  fingerprint: string;
  status: "trusted" | "revoked";
  firstSeen: number;
  lastSeen: number;
  /** null = trusted on first contact (never explicitly confirmed). */
  confirmedAt: number | null;
  revokedAt: number | null;
  /** Highest message sequence accepted from this key (anti-replay across reloads). */
  lastSeq: number;
  /**
   * Values accepted inside the window (lastSeq - REPLAY_WINDOW, lastSeq]: lets a legitimate message
   * that arrives late be accepted ONCE. Absent on older records: then nothing ≤ lastSeq is accepted.
   */
  seen?: number[];
  /**
   * Removals by this key (tombstones), by sequence: an unshare per sheet, and the last manifest (every
   * sheet NOT listed counts as removed at its sequence). A share from this key with a LOWER sequence
   * for a removed sheet is refused, so a late message never brings a withdrawn sheet back. Entries
   * below the replay window are forgotten: the window already refuses anything that old.
   */
  removed?: Record<string, number>;
  manifest?: { seq: number; sheetIds: string[] };
}

export interface PendingKey {
  fingerprint: string;
  firstSeen: number;
  lastSeen: number;
}

export type PinEvent = { at: number; fingerprint: string } & (
  | { event: "first-seen" | "pending" | "added" | "rejected" | "revoked" | "restored" | "migrated" | "pending-dropped" }
  | { event: "replaced"; previous: string[] }
  // v1 records (kept as they were):
  | { event: "changed" | "confirmed"; previous: string }
);

export interface PinRecord {
  v: 2;
  key: string;
  roomId: string;
  playerId: string;
  /** Name at the last check (display only; never used for identity). */
  name: string;
  keys: DeviceKey[];
  pending: PendingKey[];
  history: PinEvent[];
  /** Converted from a v1 record (the "migrated" event is logged on its first real write). */
  migratedFrom?: 1;
}

/** The record format before multi-device (one key, one pending). */
interface PinRecordV1 {
  key: string;
  roomId: string;
  playerId: string;
  name: string;
  fingerprint: string;
  pending: { fingerprint: string; at: number } | null;
  history: PinEvent[];
}

export type Trust = "trusted" | "pending" | "revoked";

export class TrustLimitError extends Error {}

export interface PinStore {
  get(key: string): Promise<PinRecord | undefined>;
  list(roomId: string): Promise<PinRecord[]>;
  /** Atomic read-modify-write; returning undefined writes nothing. Records come normalized (v2). */
  update(key: string, fn: (p: PinRecord | undefined) => PinRecord | undefined): Promise<PinRecord | undefined>;
}

export const pinKey = (roomId: string, playerId: string) => `${roomId}/${playerId}`;

/**
 * Old (v1) record → v2, WITHOUT writing: the trusted key stays the only trusted one (with its first
 * contact and last confirmation from the history), the pending key stays pending, history is kept.
 */
export function normalizePin(raw: PinRecord | PinRecordV1 | undefined): PinRecord | undefined {
  if (!raw || (raw as PinRecord).v === 2) return raw as PinRecord | undefined;
  const old = raw as PinRecordV1;
  const firstSeen = old.history.find((h) => h.event === "first-seen")?.at ?? 0;
  const confirmed = [...old.history].reverse().find((h) => h.event === "confirmed" && h.fingerprint === old.fingerprint);
  return {
    v: 2, key: old.key, roomId: old.roomId, playerId: old.playerId, name: old.name,
    keys: [{ fingerprint: old.fingerprint, status: "trusted", firstSeen, lastSeen: firstSeen, confirmedAt: confirmed?.at ?? null, revokedAt: null, lastSeq: 0 }],
    pending: old.pending ? [{ fingerprint: old.pending.fingerprint, firstSeen: old.pending.at, lastSeen: old.pending.at }] : [],
    history: old.history,
    migratedFrom: 1,
  };
}

const log = (p: PinRecord, e: PinEvent): PinEvent[] => {
  const migrated = p.migratedFrom === 1 && !p.history.some((h) => h.event === "migrated")
    ? [{ at: e.at, event: "migrated" as const, fingerprint: "" }] : [];
  return [...p.history, ...migrated, e].slice(-MAX_HISTORY);
};
const trustedCount = (p: PinRecord) => p.keys.filter((k) => k.status === "trusted").length;

/**
 * A key seen for a participant (party change). Returns its trust and records what is new: first
 * contact, a new pending device, the name, lastSeen (hourly). Writes nothing when nothing changed.
 */
export async function observeKey(store: PinStore, roomId: string, playerId: string, name: string, fp: string, now: number): Promise<Trust> {
  let trust: Trust = "pending";
  await store.update(pinKey(roomId, playerId), (p) => {
    if (!p) {
      trust = "trusted";
      return {
        v: 2, key: pinKey(roomId, playerId), roomId, playerId, name,
        keys: [{ fingerprint: fp, status: "trusted", firstSeen: now, lastSeen: now, confirmedAt: null, revokedAt: null, lastSeq: 0 }],
        pending: [], history: [{ at: now, event: "first-seen", fingerprint: fp }],
      };
    }
    const known = p.keys.find((k) => k.fingerprint === fp);
    if (known) {
      trust = known.status; // revoked stays revoked: reconnecting never restores
      const stale = now - known.lastSeen >= SEEN_GRANULARITY_MS;
      if (!stale && p.name === name) return undefined;
      return { ...p, name, keys: p.keys.map((k) => (k.fingerprint === fp && stale ? { ...k, lastSeen: now } : k)) };
    }
    trust = "pending";
    const waiting = p.pending.find((k) => k.fingerprint === fp);
    if (waiting) {
      if (now - waiting.lastSeen < SEEN_GRANULARITY_MS && p.name === name) return undefined;
      return { ...p, name, pending: p.pending.map((k) => (k.fingerprint === fp ? { ...k, lastSeen: now } : k)) };
    }
    // A new key: pending (never trusted by itself). Bounded: the oldest pending one makes room.
    let pending = [...p.pending, { fingerprint: fp, firstSeen: now, lastSeen: now }];
    let history = log(p, { at: now, event: "pending", fingerprint: fp });
    while (pending.length > MAX_PENDING) {
      history = [...history, { at: now, event: "pending-dropped" as const, fingerprint: pending[0]!.fingerprint }];
      pending = pending.slice(1);
    }
    return { ...p, name, pending, history };
  });
  return trust;
}

export type Decision = "add" | "replace" | "reject" | "revoke" | "restore";

/**
 * The user's explicit decision about one key. Returns false when it does not apply (e.g. the key is
 * no longer pending). Throws TrustLimitError when adding/restoring would exceed MAX_TRUSTED.
 */
export async function decide(store: PinStore, roomId: string, playerId: string, fp: string, d: Decision, now: number): Promise<boolean> {
  let ok = false;
  let limit = false;
  await store.update(pinKey(roomId, playerId), (p) => {
    if (!p) return undefined;
    const pending = p.pending.find((k) => k.fingerprint === fp);
    const known = p.keys.find((k) => k.fingerprint === fp);
    const rest = p.pending.filter((k) => k.fingerprint !== fp);
    if ((d === "add" || d === "replace" || d === "reject") && !pending) return undefined;
    if (d === "revoke" && known?.status !== "trusted") return undefined;
    if (d === "restore" && known?.status !== "revoked") return undefined;
    if ((d === "add" || d === "restore") && trustedCount(p) >= MAX_TRUSTED) {
      limit = true;
      return undefined;
    }
    ok = true;
    const fresh = (status: DeviceKey["status"]): DeviceKey => ({
      fingerprint: fp, status, firstSeen: pending!.firstSeen, lastSeen: pending!.lastSeen,
      confirmedAt: status === "trusted" ? now : null, revokedAt: status === "revoked" ? now : null, lastSeq: 0,
    });
    switch (d) {
      case "add":
        return { ...p, keys: [...p.keys, fresh("trusted")], pending: rest, history: log(p, { at: now, event: "added", fingerprint: fp }) };
      case "replace": {
        const previous = p.keys.filter((k) => k.status === "trusted").map((k) => k.fingerprint);
        const keys = p.keys.map((k) => (k.status === "trusted" ? { ...k, status: "revoked" as const, revokedAt: now } : k));
        return { ...p, keys: [...keys, fresh("trusted")], pending: rest, history: log(p, { at: now, event: "replaced", fingerprint: fp, previous }) };
      }
      case "reject": // remembered as revoked: it never asks again, and never becomes trusted by reconnecting
        return { ...p, keys: [...p.keys, fresh("revoked")], pending: rest, history: log(p, { at: now, event: "rejected", fingerprint: fp }) };
      case "revoke":
        return { ...p, keys: p.keys.map((k) => (k.fingerprint === fp ? { ...k, status: "revoked" as const, revokedAt: now } : k)), history: log(p, { at: now, event: "revoked", fingerprint: fp }) };
      case "restore":
        return { ...p, keys: p.keys.map((k) => (k.fingerprint === fp ? { ...k, status: "trusted" as const, revokedAt: null, confirmedAt: now } : k)), history: log(p, { at: now, event: "restored", fingerprint: fp }) };
    }
  });
  if (limit) throw new TrustLimitError(`limite de ${MAX_TRUSTED} dispositivos confiáveis: revogue um antes`);
  return ok;
}

/** How far below the highest accepted value a late (out-of-order) message may still be accepted. */
export const REPLAY_WINDOW = 64;

/** What an accepted message does to the sheets of its key (for the tombstones). */
export type SeqEffect =
  | { kind: "share"; sheetId: string }
  | { kind: "unshare"; sheetId: string }
  | { kind: "manifest"; sheetIds: string[] };

/** A share older than a removal of the same sheet by the same key. */
const removedAfter = (k: DeviceKey, sheetId: string, seq: number) =>
  (k.removed?.[sheetId] ?? 0) >= seq || (!!k.manifest && seq < k.manifest.seq && !k.manifest.sheetIds.includes(sheetId));

/**
 * Anti-replay (sliding window, persisted with the key, so it survives reloads): accepts `seq` from a
 * TRUSTED key at most once. Higher than everything so far: accepted. Inside the window and never
 * seen: accepted (late delivery). Older than the window, already seen, or — for controls that delete
 * (unshare, manifest) — not higher than everything so far: refused. A share older than a removal of
 * its sheet (tombstone) is refused too. Check and record happen in ONE atomic write, before the
 * message is acted on; if the write fails, the caller gets the error and must not act on the message.
 */
export async function acceptSeq(store: PinStore, roomId: string, playerId: string, fp: string, seq: number, effect?: SeqEffect): Promise<boolean> {
  const strict = effect?.kind === "unshare" || effect?.kind === "manifest";
  let ok = false;
  await store.update(pinKey(roomId, playerId), (p) => {
    const k = p?.keys.find((x) => x.fingerprint === fp && x.status === "trusted");
    if (!p || !k || !Number.isSafeInteger(seq) || seq < 1) return undefined;
    if (effect?.kind === "share" && removedAfter(k, effect.sheetId, seq)) return undefined;
    let next: DeviceKey;
    if (seq > k.lastSeq) {
      // Record without a window: everything up to its old lastSeq may have been processed → mark it seen.
      const prior = k.seen ?? Array.from({ length: Math.max(0, k.lastSeq - Math.max(0, seq - REPLAY_WINDOW)) }, (_, i) => k.lastSeq - i);
      next = { ...k, lastSeq: seq, seen: [...prior, seq].filter((s) => s > seq - REPLAY_WINDOW).sort((x, y) => x - y) };
    } else {
      const late = !strict && k.seen !== undefined && seq > k.lastSeq - REPLAY_WINDOW && !k.seen.includes(seq);
      if (!late) return undefined;
      next = { ...k, seen: [...k.seen!, seq].sort((a, b) => a - b) };
    }
    // Tombstones: record this removal, forget those the window already covers.
    const floor = next.lastSeq - REPLAY_WINDOW;
    const removed = Object.fromEntries(Object.entries(next.removed ?? {}).filter(([, s]) => s > floor));
    if (effect?.kind === "unshare") removed[effect.sheetId] = seq;
    const manifest = effect?.kind === "manifest" ? { seq, sheetIds: effect.sheetIds } : next.manifest && next.manifest.seq > floor ? next.manifest : undefined;
    next = { ...next, removed, manifest };
    if (!Object.keys(removed).length) delete next.removed;
    if (!manifest) delete next.manifest;
    ok = true;
    return { ...p, keys: p.keys.map((x) => (x === k ? next : x)) };
  });
  return ok;
}

/** What this browser knows about one key of a participant (for the GM's view of a copy's origin). */
export type KeyState = "trusted" | "revoked" | "replaced" | "pending" | "unknown";
export function keyState(p: PinRecord | undefined, fp: string): KeyState {
  const k = p?.keys.find((x) => x.fingerprint === fp);
  if (!p || !k) return p?.pending.some((x) => x.fingerprint === fp) ? "pending" : "unknown";
  if (k.status === "trusted") return "trusted";
  const last = [...p.history].reverse().find((h) =>
    (h.fingerprint === fp && (h.event === "revoked" || h.event === "rejected" || h.event === "restored"))
    || (h.event === "replaced" && Array.isArray(h.previous) && h.previous.includes(fp)));
  return last?.event === "replaced" ? "replaced" : "revoked";
}

export const isOldDevice = (k: { lastSeen: number }, now: number) => now - k.lastSeen > OLD_DEVICE_MS;

class Unchanged extends Error {}

export const idbPins: PinStore = {
  get: async (key) => normalizePin(await dbGet<PinRecord | PinRecordV1>("pins", key)),
  list: async (roomId) => (await dbAll<PinRecord | PinRecordV1>("pins")).map((p) => normalizePin(p)!).filter((p) => p.roomId === roomId),
  async update(key, fn) {
    let kept: PinRecord | undefined;
    try {
      return await dbUpdate<PinRecord>("pins", key, (raw) => {
        const current = normalizePin(raw as PinRecord | PinRecordV1 | undefined);
        const next = fn(current);
        if (!next) {
          kept = current;
          throw new Unchanged(); // nothing changed: nothing written (old records stay as they are)
        }
        return next;
      });
    } catch (e) {
      if (e instanceof Unchanged) return kept;
      throw e;
    }
  },
};

/** In-memory store with the same contract; counts writes (tests check that unchanged = no write). */
export function memoryPins(): PinStore & { writes: number; raw: Map<string, unknown> } {
  const raw = new Map<string, unknown>();
  const store = {
    writes: 0,
    raw,
    get: async (k: string) => normalizePin(structuredClone(raw.get(k)) as PinRecord | undefined),
    list: async (roomId: string) => [...raw.values()].map((p) => normalizePin(structuredClone(p) as PinRecord)!).filter((p) => p.roomId === roomId),
    async update(k: string, fn: (p: PinRecord | undefined) => PinRecord | undefined) {
      const current = normalizePin(structuredClone(raw.get(k)) as PinRecord | undefined);
      const next = fn(current);
      if (!next) return current;
      store.writes++;
      raw.set(k, structuredClone(next));
      return structuredClone(next);
    },
  };
  return store;
}
