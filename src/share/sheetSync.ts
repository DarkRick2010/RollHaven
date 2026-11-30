// Sheet sharing between a player and the GM(s) of the room, independent of the Owlbear SDK so several
// clients can run against each other in tests. Runs in ONE page per browser (background.ts).
//
// Rules (docs/PLANO.md seções 20, 25 e 28):
// - Every message is sealed for ONE recipient DEVICE (crypto.ts: key pair per room, HKDF per kind,
//   direction and pair; AAD with both devices). A device only processes messages for its own key.
// - Control messages (manifest, unshare, resync, edit result) are sealed too: Owlbear's identity alone
//   never authorizes anything that changes or deletes data.
// - Keys are trusted per device (pins.ts): first contact, or an explicit decision. Pending and revoked
//   keys can neither receive nor send. A persistent per-key counter (seq.ts, never the clock) plus a
//   persisted sliding window on the receiver (pins.acceptSeq) refuse replayed messages.
// - Identity and role still come from Owlbear's party (by connectionId), never from the message.
// - The owner device is the only writer of its sheet. A GM edit goes ONLY to the device the copy came
//   from (`sourceFp`); if the owner's sheet moved on, it is refused (conflict) — nothing is
//   overwritten in silence. A device's manifest/unshare only touches copies that came from it.
import { SheetConflictError } from "../sheet/store";
import type { Sheet } from "../sheet/model";
import { RateLimiter } from "../sync/protocol";
import { PendingByConnection } from "../sync/identity";
import type { Member } from "../sync/roomSync";
import { hasPending, newCopy, pruneFields, copyKey, type CopyStore, type SharedCopy } from "./copies";
import { fingerprint, open, parsePublicJwk, ReplayGuard, seal, type PublicJwk, type RoomIdentity } from "./crypto";
import { acceptSeq, keyState, observeKey, pinKey, type PinRecord, type PinStore } from "./pins";
import type { SeqCounter } from "./seq";
import {
  applyFields, contentOf, diffFields, fitsMessage, isOutdatedPeer, OutdatedProtocolError, parsePayload, parseSheetMessage,
  MAX_MANIFEST_CHARS, peerKeyField, sealedAad, type Fields, type ManifestEntry, type Payload, type SealedKind, type SheetMessage,
} from "./protocol";

export type Role = "GM" | "PLAYER";
export type SyncMember = Member & { role: Role };

export interface SheetBus {
  roomId: string;
  getSelf(): Promise<SyncMember>;
  send(message: SheetMessage): Promise<void>;
  onMessage(cb: (data: unknown, connectionId: string) => void): () => void;
  /** Other players in the room (Owlbear party, with role and metadata). */
  getParty(): Promise<SyncMember[]>;
  onPartyChange(cb: (members: SyncMember[]) => void): () => void;
  /** My own player changed (name, color, ROLE). Owlbear's party lists only the others. */
  onSelfChange(cb: (self: SyncMember) => void): () => void;
  /** Publishes this room's v2 public key (and removes any v1 key left in my metadata). */
  publishKey(jwk: PublicJwk): Promise<void>;
}

/** Who cannot exchange sheets with me right now, and why (shown to the user). */
export interface PeerStatus {
  /** Still on protocol v1: must update the extension. */
  outdated: Array<{ id: string; name: string }>;
  /** A device whose key is pending (waiting for my decision) or revoked by me. */
  blocked: Array<{ id: string; name: string; reason: "pending" | "revoked" }>;
}

export interface OwnSheets {
  listSheets(): Promise<Sheet[]>;
  getSheet(id: string): Promise<Sheet | undefined>;
  /** Revision-checked save (throws SheetConflictError). */
  saveSheet(sheet: Sheet): Promise<Sheet>;
}

export interface SheetSyncOptions {
  sheets: OwnSheets;
  copies: CopyStore;
  /** This account's key pair for THIS room (crypto.roomIdentity). */
  identity(): Promise<RoomIdentity>;
  pins: PinStore;
  onPeers?(status: PeerStatus): void;
  /** "own": one of my sheets changed (GM edit applied); "copies": GM copies changed. */
  onChange?(what: "own" | "copies"): void;
  onReject?(reason: string): void;
  /** Persistent per-key message counter (seq.ts): never the clock. */
  counter: SeqCounter;
  /** GM: state of the origin device of each copy of this room (key → state), when it changes. */
  onOrigins?(origins: Origins): void;
  /** Owner: the GM refused my share of a sheet because another device of mine is its origin. */
  onRefused?(notice: { sheetId: string; holderFp: string; at: number }): void;
  /** GM: a copy with my pending changes was withdrawn by its owner (no content kept: field names only). */
  onDropped?(notice: { ownerName: string; sheetName: string; fields: string[]; at: number }): void;
  now?(): number;
  newId?(): string;
}

/** An edit without answer for this long is sent again (same id: the owner applies it only once). */
export const EDIT_RETRY_MS = 10_000;

/**
 * Messages from a connection the party does not list yet, or whose key is not published yet, wait
 * this long (bounded in count and size) and are then validated from scratch, like any other message.
 */
export const WAIT_MS = 15_000;
export const WAIT_PER_CONNECTION = 40;
export const WAIT_CONNECTIONS = 10;
export const WAIT_TOTAL_CHARS = 1_000_000;
/** GM: a newly trusted device that sent nothing in this long is asked once for its sheets (hello). */
export const HELLO_AFTER_MS = 15_000;
/** Owner: at most one hello-triggered resend per GM device in this long (no storms). */
export const HELLO_COOLDOWN_MS = 10_000;

/** M3: unanswered edits are resent with a growing pause (10 s, 20 s, 40 s… up to this), at most EDIT_MAX_ATTEMPTS times. */
export const EDIT_RETRY_MAX_MS = 10 * 60_000;
export const EDIT_MAX_ATTEMPTS = 6;
/**
 * M5: every owner device sends its manifest (ids + revisions) to each greeted GM device this often
 * (±20%), so a lost share, patch, hello or out-of-window message is noticed without new edits.
 */
export const RECONCILE_MS = 3 * 60_000;
const RECONCILE_JITTER = 0.2;
/** M5: a manifest asks for at most this many full sheets, and each sheet at most once per cooldown. */
export const MAX_RESYNC_PER_MANIFEST = 5;
export const RESYNC_COOLDOWN_MS = 5 * 60_000;
/** M3: an online, trusted origin silent for this long (no manifest, no answer) is shown as "no answer". */
export const SILENT_ORIGIN_MS = Math.round(2.5 * RECONCILE_MS);
/** M4: at most one "refused" notice per sheet and device in this long. */
export const REFUSED_EVERY_MS = 10 * 60_000;
/** Retention: a manifest listing a copy counts as meeting its owner (refreshed at most daily). */
const CONTACT_REFRESH_MS = 24 * 3600_000;

/**
 * GM's view of the device a copy came from. online/offline = presence in Owlbear right now;
 * "unanswered" = online and trusted but silent (an INFERENCE: it may have revoked me, or be stuck);
 * revoked/replaced/pending = my own decisions about its key; unknown = old copy without origin.
 */
export type OriginState = "online" | "offline" | "unanswered" | "revoked" | "replaced" | "pending" | "unknown";
export type Origins = Record<string, { state: OriginState; ownerOlder?: true }>;

/**
 * Retention of the GM's copies (docs/PLANO.md seção 24): a copy lives while the GM keeps the role and
 * meets the owner at least once in COPY_TTL_MS (every meeting refreshes it with a full share).
 * New copies beyond the caps are refused; existing ones are never evicted to make room.
 */
export const COPY_TTL_MS = 60 * 24 * 3600_000;
export const MAX_COPIES_PER_OWNER = 30;
export const MAX_COPIES_PER_ROOM = 150;

/** Shared in this room: player sheets with sharing on, created/shared in this room. */
export const sharedHere = (s: Sheet, roomId: string) => s.kind === "pc" && s.shareWithGm && s.roomId === roomId;

type Body<K extends SealedKind> = Omit<Extract<Payload, { kind: K }>, "kind" | "seq">;

export function createSheetSync(bus: SheetBus, o: SheetSyncOptions) {
  const now = o.now ?? Date.now;
  const newId = o.newId ?? (() => crypto.randomUUID());
  const limiter = new RateLimiter(60, 10_000); // a full resend of many sheets is legitimate
  const party = new Map<string, SyncMember>(); // connectionId → member
  /** Last content sent to the GMs, per sheet id (what their copies should hold). */
  const sent = new Map<string, Sheet>();
  /** GM connections (devices) that already received full shares. */
  let gmConns = new Set<string>();
  let self!: SyncMember;
  let me!: RoomIdentity;
  /** connectionId → that device's TRUSTED key (absent = pending, revoked or no key: no exchange). */
  const trust = new Map<string, { jwk: PublicJwk; fp: string }>();
  let status: PeerStatus = { outdated: [], blocked: [] };
  const replay = new ReplayGuard();
  /** A1: messages waiting for their sender (or its key) to be known. Stored raw: never trusted. */
  const waiting = new PendingByConnection<{ data: unknown; size: number }>(
    WAIT_PER_CONNECTION, WAIT_MS, WAIT_CONNECTIONS, (x) => x.size, WAIT_TOTAL_CHARS,
  );
  /** Connections in the party that have not published a v2 key yet (their messages may wait). */
  let noKey = new Set<string>();
  /** GM: newly trusted connections not heard from yet -> since when (one hello, see HELLO_AFTER_MS). */
  const silent = new Map<string, number>();
  /** Owner: last hello-triggered resend per GM connection. */
  const helloAt = new Map<string, number>();
  /** Owner: when each greeted GM connection gets its next periodic manifest. */
  const manifestDue = new Map<string, number>();
  /** GM: last resync asked per `fp/sheetId` (cooldown). */
  const resyncAt = new Map<string, number>();
  /** GM: last accepted message per origin key, and since when it is online (origin states). */
  const lastHeard = new Map<string, number>();
  const onlineSince = new Map<string, number>();
  /** GM: copies whose owner reported an OLDER revision than mine (restored backup): never resynced. */
  const ownerOlder = new Set<string>();
  let lastOrigins = "";
  const reconcileEvery = () => RECONCILE_MS * (1 - RECONCILE_JITTER + 2 * RECONCILE_JITTER * Math.random());
  const unsubs: Array<() => void> = [];
  let queue: Promise<unknown> = Promise.resolve();
  /** Serialize everything: messages, party changes and local changes touch the same state. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn);
    queue = p.catch((e) => o.onReject?.(`erro interno: ${String(e)}`));
    return p;
  };
  const reject = (r: string) => o.onReject?.(r);

  const keyOf = (m: Member) => trust.get(m.connectionId);
  /** Trusted GM DEVICES (one entry per connection: a GM with two devices gets two messages). */
  const gms = () => [...party.values()].filter((m) => m.role === "GM" && m.id !== self.id && keyOf(m));
  /** The one device of `playerId` holding key `fp`, if online and trusted. */
  const device = (playerId: string, fp: string | undefined) =>
    fp ? [...party.values()].find((m) => m.id === playerId && keyOf(m)?.fp === fp) : undefined;

  /** Seals one payload for one trusted device and broadcasts it (only that device can open it). */
  async function send<K extends SealedKind>(to: SyncMember, kind: K, body: Body<K> | (() => Promise<Body<K>>)): Promise<void> {
    const k = keyOf(to);
    if (!k) return; // never to a pending, revoked or unknown key
    const d = { roomId: bus.roomId, fromId: self.id, fromFp: me.fingerprint, toId: to.id, toFp: k.fp };
    const seq = await o.counter.next(bus.roomId, me.fingerprint); // reserved (persisted) before use; throws = not sent
    // A lazy body is read AFTER the reservation: a manifest never describes an older state than a
    // share with a lower sequence (two tabs of the same key).
    const b = typeof body === "function" ? await body() : body;
    const sealed = await seal(me.privateKey, k.jwk, d, kind, sealedAad(kind, bus.roomId, self.id, me.fingerprint, to.id, k.fp), { ...b, seq });
    await bus.send({ v: 2, type: "sealed", kind, toId: to.id, toFp: k.fp, fromFp: me.fingerprint, ...sealed });
  }

  /**
   * Sends a sheet (full, or a patch on top of `base`) to each target device. Returns false, sending
   * nothing, when the full content cannot fit one message (Owlbear's broadcast limit).
   */
  async function share(sheet: Sheet, targets: SyncMember[], base: Sheet | null): Promise<boolean> {
    if (!fitsMessage(contentOf(sheet))) {
      reject(`ficha grande demais para compartilhar: ${sheet.id}`);
      return false;
    }
    const fields = base ? diffFields(base, sheet) : contentOf(sheet);
    for (const g of targets) await send(g, "share", { sheetId: sheet.id, revision: sheet.revision, base: base ? base.revision : null, fields });
    return true;
  }

  const unshareAll = async (sheetId: string, targets: SyncMember[]) => {
    for (const g of targets) await send(g, "unshare", { sheetId });
  };

  /** Owner side: bring every GM device up to date with my shared sheets (patches when possible). */
  async function syncOwn() {
    const targets = gms();
    const mine = await o.sheets.listSheets();
    if (!targets.length) {
      sent.clear(); // nobody to keep in sync; a GM that arrives gets everything in full
      return;
    }
    for (const s of mine) {
      const prev = sent.get(s.id);
      if (sharedHere(s, bus.roomId)) {
        if (!prev || prev.revision !== s.revision) {
          if (await share(s, targets, prev && prev.revision < s.revision ? prev : null)) sent.set(s.id, s);
          else if (prev) {
            // Grew past the limit: withdraw it rather than leave the GM a silently outdated copy.
            await unshareAll(s.id, targets);
            sent.delete(s.id);
          }
        }
      } else if (prev) {
        await unshareAll(s.id, targets);
        sent.delete(s.id);
      }
    }
    for (const id of [...sent.keys()]) {
      if (!mine.some((s) => s.id === id)) {
        await unshareAll(id, targets);
        sent.delete(id);
      }
    }
  }

  /**
   * Every sheet I share here, with its revision, read when called (after the sequence is reserved).
   * Never truncated (a missing id means "withdrawn"): too large → not sent at all.
   */
  async function manifestBody(): Promise<{ sheets: ManifestEntry[] }> {
    const sheets = (await o.sheets.listSheets()).filter((s) => sharedHere(s, bus.roomId)).map((s) => ({ id: s.id, revision: s.revision }));
    if (JSON.stringify(sheets).length > MAX_MANIFEST_CHARS || sheets.length > 200) throw new Error("manifesto grande demais: não enviado");
    return { sheets };
  }

  /** A trusted GM device appeared: it gets every shared sheet in full, then this device's manifest. */
  async function greetGms() {
    const current = gms();
    const fresh = current.filter((g) => !gmConns.has(g.connectionId));
    if (fresh.length) {
      const mine = await o.sheets.listSheets();
      const shared = mine.filter((x) => sharedHere(x, bus.roomId));
      for (const s of shared) if ((await share(s, fresh, null)) && !sent.has(s.id)) sent.set(s.id, s);
      for (const g of fresh) {
        await send(g, "manifest", manifestBody);
        manifestDue.set(g.connectionId, now() + reconcileEvery());
      }
    }
    // Only after everything went out: if a send failed, the next party change greets them again.
    gmConns = new Set(current.map((g) => g.connectionId));
    for (const c of [...manifestDue.keys()]) if (!gmConns.has(c)) manifestDue.delete(c);
  }

  /** M5, owner side: the periodic manifest to each greeted GM device (small; never the sheets). */
  async function reconcileOwn() {
    for (const g of gms()) {
      const due = manifestDue.get(g.connectionId);
      if (!gmConns.has(g.connectionId) || due === undefined || now() < due) continue;
      manifestDue.set(g.connectionId, now() + reconcileEvery());
      await send(g, "manifest", manifestBody);
    }
  }

  /**
   * GM side: send my pending changes of one copy — ONLY to the device the copy came from. If that
   * device is offline (or the copy's origin is still unknown), the edit waits; never another device.
   */
  async function pushEdit(key: string) {
    const pre = await o.copies.getCopy(key);
    if (!pre || pre.conflict || self.role !== "GM") return;
    const owner = device(pre.ownerId, pre.sourceFp);
    if (!owner) return; // delivered when the ORIGIN device is online and trusted
    // Decide AND reserve in one atomic write: two tabs never both send an edit for the same copy,
    // and what goes out is exactly what was stored.
    const out: { edit?: NonNullable<SharedCopy["inflight"]>; tooLarge?: boolean } = {};
    await o.copies.updateCopy(key, (c) => {
      if (!c || c.conflict || c.sourceFp !== pre.sourceFp) return undefined;
      if (c.inflight) {
        // Growing pause between resends; after EDIT_MAX_ATTEMPTS, only contact with the origin (or the
        // GM's "try again") resumes them. The changes themselves are always kept.
        const n = c.inflight.attempts ?? 1;
        if (n >= EDIT_MAX_ATTEMPTS) return undefined;
        if (now() - c.inflight.at < Math.min(EDIT_RETRY_MS * 2 ** (n - 1), EDIT_RETRY_MAX_MS)) return undefined; // waiting (maybe another tab's)
        out.edit = { ...c.inflight, at: now(), attempts: n + 1 }; // retry: same id, the owner applies it once
        return { ...c, inflight: out.edit };
      }
      const fields = pruneFields(c);
      if (!Object.keys(fields).length || c.awaitRevision > c.sheet.revision) {
        return Object.keys(fields).length !== Object.keys(c.fields).length ? { ...c, fields } : undefined;
      }
      if (!fitsMessage(fields)) {
        out.tooLarge = true; // not sent (and not retried): the GM panel shows it is too large
        return undefined;
      }
      out.edit = { editId: newId(), base: c.sheet.revision, fields, at: now(), attempts: 1 };
      return { ...c, inflight: out.edit };
    });
    if (out.tooLarge) reject(`alteração do mestre grande demais para enviar: ${key}`);
    const e = out.edit;
    if (e) await send(owner, "edit", { editId: e.editId, sheetId: pre.sheet.id, base: e.base, fields: e.fields });
  }

  async function pushAllEdits() {
    if (self.role !== "GM") return;
    for (const c of await o.copies.listCopies(bus.roomId)) if (Object.keys(c.fields).length || c.inflight) await pushEdit(c.key);
  }

  /** Contact with an origin (a valid message, or it reconnected): stalled edits to it resume at once. */
  async function revive(ownerId: string, fp: string) {
    if (self.role !== "GM") return;
    for (const c of await o.copies.listCopies(bus.roomId)) {
      if (c.ownerId !== ownerId || c.sourceFp !== fp || !c.inflight || (c.inflight.attempts ?? 1) < 2) continue;
      await o.copies.updateCopy(c.key, (x) => x?.inflight ? { ...x, inflight: { ...x.inflight, attempts: 1, at: 0 } } : undefined);
      await pushEdit(c.key);
    }
  }

  /**
   * M4: `fp` (a device of the copy's owner) sends a sheet whose copy came from ANOTHER device. While
   * that device is trusted: keep the copy as it is, note the collision (metadata only) and tell the
   * sender, at most every REFUSED_EVERY_MS. Returns false when the current origin is no longer
   * trusted (the caller may then let this device take over, as before).
   */
  async function noteCollision(c: SharedCopy, from: SyncMember, fp: string, revision: number | null): Promise<boolean> {
    const pin = await o.pins.get(pinKey(bus.roomId, from.id));
    if (keyState(pin, c.sourceFp!) !== "trusted") return false;
    let notify = false;
    await o.copies.updateCopy(c.key, (x) => {
      if (!x || x.sourceFp !== c.sourceFp) return undefined;
      const prev = x.collision?.fp === fp ? x.collision.notifiedAt : 0;
      notify = now() - prev >= REFUSED_EVERY_MS;
      return { ...x, collision: { fp, revision, at: now(), notifiedAt: notify ? now() : prev } };
    });
    o.onChange?.("copies");
    reject(`ficha de outro dispositivo de ${from.name} recusada (a origem atual continua confiável)`);
    if (notify) await send(from, "share-refused", { sheetId: c.sheet.id, holderFp: c.sourceFp! });
    return true;
  }

  async function onShare(p: Extract<Payload, { kind: "share" }>, from: SyncMember, fp: string) {
    // Sealed for me as GM but I still think I am a player: the promotion may not have reached this
    // page yet (owners see it through the party first). Ask Owlbear instead of dropping it.
    if (self.role !== "GM") await refreshSelf(await bus.getSelf());
    if (self.role !== "GM") return;
    const key = copyKey(bus.roomId, from.id, p.sheetId);
    const existing = await o.copies.getCopy(key);
    // Another device's copy: refused while that device is trusted. Once the user revoked/replaced it,
    // a FULL share from this (trusted) device takes the copy over (backup restored on a new device).
    let takeover = false;
    if (existing?.sourceFp && existing.sourceFp !== fp) {
      if (await noteCollision(existing, from, fp, p.revision)) return;
      takeover = true; // the previous origin was revoked/replaced by the user
    }
    if (!existing) {
      const room = (await o.copies.listCopies(bus.roomId)).filter((c) => (c.holderId ?? self.id) === self.id);
      if (room.length >= MAX_COPIES_PER_ROOM || room.filter((c) => c.ownerId === from.id).length >= MAX_COPIES_PER_OWNER) {
        return reject(`limite de cópias atingido: ficha de ${from.name} não guardada`);
      }
    }
    let resync = false;
    let changed = false;
    try {
      await o.copies.updateCopy(key, (c) => {
        if (p.base !== null) {
          // A patch needs a copy from THIS device at revision `base`. A copy of unknown origin is never
          // given one by a patch: ask this device for the full sheet, which identifies the origin.
          if (!c || !c.sourceFp || c.sourceFp !== fp || c.sheet.revision !== p.base) {
            resync = !c || !c.sourceFp || c.sourceFp !== fp || c.sheet.revision < p.revision; // gap: ask for everything again
            return undefined;
          }
        } else if (c?.sourceFp === fp && c.sheet.revision > p.revision) {
          return undefined; // older than what I have from this device
        }
        const base = c ?? newCopy(bus.roomId, from.id, from.name, p.sheetId, now());
        // Full share: start from a blank sheet so nothing of an older version survives.
        const start = p.base === null ? newCopy(bus.roomId, from.id, from.name, p.sheetId, now()).sheet : base.sheet;
        const sheet = { ...applyFields(start, p.fields), revision: p.revision, owner: { id: from.id, name: from.name } };
        changed = true;
        // The device that sent the FULL sheet is its real origin (also for old copies without one).
        const next: SharedCopy = { ...base, ownerName: from.name, sheet, receivedAt: now(), holderId: self.id, sourceFp: takeover ? fp : base.sourceFp ?? fp };
        // An edit in flight to the revoked device will never be answered: resend to the new origin.
        if (takeover) Object.assign(next, { inflight: null, awaitRevision: 0, collision: undefined });
        return { ...next, fields: pruneFields(next) }; // the GM's pending changes are kept
      });
    } catch (e) {
      return reject(`ficha inválida: ${String((e as Error).message)}`);
    }
    if (resync) await send(from, "resync", { sheetId: p.sheetId });
    if (changed) {
      o.onChange?.("copies");
      await pushEdit(key);
    }
  }

  async function onEdit(p: Extract<Payload, { kind: "edit" }>, from: SyncMember) {
    const result = (ok: boolean, revision: number) => send(from, "edit-result", { editId: p.editId, sheetId: p.sheetId, ok, revision });
    if (from.role !== "GM") return reject(`edição recusada: ${from.name} não é mestre`);
    const sheet = await o.sheets.getSheet(p.sheetId);
    if (!sheet || !sharedHere(sheet, bus.roomId)) return reject("edição de ficha não compartilhada");
    if (sheet.lastEditId === p.editId) return result(true, sheet.revision); // already applied (retry)
    if (sheet.revision !== p.base) return result(false, sheet.revision);
    let next: Sheet;
    try {
      next = { ...applyFields(sheet, p.fields), lastEditor: { id: from.id, name: from.name, role: "GM" }, lastEditId: p.editId, updatedAt: now() };
    } catch (e) {
      return reject(`edição inválida: ${String((e as Error).message)}`);
    }
    let saved: Sheet;
    try {
      saved = await o.sheets.saveSheet(next);
    } catch (e) {
      if (e instanceof SheetConflictError) return result(false, e.current.revision);
      throw e;
    }
    await result(true, saved.revision);
    o.onChange?.("own");
    await syncOwn();
  }

  async function onEditResult(p: Extract<Payload, { kind: "edit-result" }>, from: SyncMember, fp: string) {
    if (self.role !== "GM") return;
    const key = copyKey(bus.roomId, from.id, p.sheetId);
    let hit = false;
    let behind = false;
    await o.copies.updateCopy(key, (c) => {
      // Only the origin device answers for its sheet.
      if (!c?.inflight || c.inflight.editId !== p.editId || c.sourceFp !== fp) return undefined;
      hit = true;
      behind = c.sheet.revision < p.revision;
      // Either way, wait for the owner's version p.revision before sending anything else.
      const next = { ...c, inflight: null, awaitRevision: Math.max(c.awaitRevision, p.revision) };
      return p.ok ? next : { ...next, conflict: true };
    });
    if (!hit) return;
    o.onChange?.("copies");
    // Conflict and my copy is older than the owner's sheet: fetch it so the GM decides on current data.
    if (!p.ok && behind) await send(from, "resync", { sheetId: p.sheetId });
    if (p.ok) await pushEdit(key);
  }

  /** A device's manifest/unshare only ever touches copies that came from THAT device. */
  async function dropCopies(from: SyncMember, fp: string, drop: (c: SharedCopy) => boolean) {
    if (self.role !== "GM") return;
    let dropped = false;
    for (const c of await o.copies.listCopies(bus.roomId)) {
      // Copies of unknown origin (before multi-device) are never deleted this way.
      if (c.ownerId === from.id && c.sourceFp === fp && drop(c)) {
        await o.copies.deleteCopy(c.key);
        dropped = true;
        // The owner withdrew it: my unsent changes cannot be delivered. Say so (field names only).
        if (hasPending(c)) {
          const fields = [...new Set([...Object.keys(c.fields), ...Object.keys(c.inflight?.fields ?? {})])];
          o.onDropped?.({ ownerName: c.ownerName, sheetName: c.sheet.name, fields, at: now() });
        }
      }
    }
    if (dropped) o.onChange?.("copies");
  }

  /**
   * M5, GM side: compare a device's manifest with my copies from it. Missing or behind → ask for the
   * full sheet (bounded: MAX_RESYNC_PER_MANIFEST, one per sheet per RESYNC_COOLDOWN_MS). Owner older
   * than me (restored backup) → never asked (no loop), only flagged. Unknown revision (old format) →
   * only a missing copy is asked for. Another trusted device's copy → collision (M4).
   */
  async function reconcileFrom(sheets: ManifestEntry[], from: SyncMember, fp: string) {
    if (self.role !== "GM") return;
    const listed = new Set(sheets.map((s) => s.id));
    const mine = (await o.copies.listCopies(bus.roomId)).filter((c) => c.ownerId === from.id);
    // This device stopped sending a sheet it collided on: the collision is over.
    for (const c of mine) {
      if (c.collision?.fp === fp && !listed.has(c.sheet.id)) await o.copies.updateCopy(c.key, (x) => x && { ...x, collision: undefined });
    }
    let budget = MAX_RESYNC_PER_MANIFEST;
    const room = mine.length;
    for (const s of sheets) {
      const key = copyKey(bus.roomId, from.id, s.id);
      const c = await o.copies.getCopy(key);
      if (c?.sourceFp && c.sourceFp !== fp && (await noteCollision(c, from, fp, s.revision))) continue;
      if (c && c.sourceFp === fp) {
        if (s.revision !== null && c.sheet.revision > s.revision) {
          ownerOlder.add(key);
          continue;
        }
        ownerOlder.delete(key);
        if (now() - c.receivedAt > CONTACT_REFRESH_MS) await o.copies.updateCopy(key, (x) => x && { ...x, receivedAt: now() });
        if (s.revision === null || c.sheet.revision >= s.revision) continue; // up to date
      }
      if (!c && room >= MAX_COPIES_PER_OWNER) continue; // would be refused anyway: do not ask
      const rk = `${fp}/${s.id}`;
      if (now() - (resyncAt.get(rk) ?? -Infinity) < RESYNC_COOLDOWN_MS) continue;
      if (budget-- <= 0) break;
      resyncAt.set(rk, now());
      await send(from, "resync", { sheetId: s.id });
    }
  }

  /** GM: the state of each copy's origin, published only when something changed. */
  async function publishOrigins() {
    if (self.role !== "GM" || !o.onOrigins) return;
    const pins = new Map<string, PinRecord | undefined>();
    const out: Origins = {};
    for (const c of await o.copies.listCopies(bus.roomId)) {
      if ((c.holderId ?? self.id) !== self.id) continue;
      if (!pins.has(c.ownerId)) pins.set(c.ownerId, await o.pins.get(pinKey(bus.roomId, c.ownerId)));
      out[c.key] = { state: originOf(c, pins.get(c.ownerId)), ...(ownerOlder.has(c.key) ? { ownerOlder: true as const } : {}) };
    }
    const json = JSON.stringify(out);
    if (json === lastOrigins) return;
    lastOrigins = json;
    o.onOrigins(out);
  }

  function originOf(c: SharedCopy, pin: PinRecord | undefined): OriginState {
    if (!c.sourceFp) return "unknown";
    const k = keyState(pin, c.sourceFp);
    if (k !== "trusted") return k;
    if (!device(c.ownerId, c.sourceFp)) return "offline";
    if ((c.inflight?.attempts ?? 0) >= EDIT_MAX_ATTEMPTS) return "unanswered";
    const heard = Math.max(lastHeard.get(c.sourceFp) ?? 0, onlineSince.get(c.sourceFp) ?? now());
    return now() - heard > SILENT_ORIGIN_MS ? "unanswered" : "online";
  }

  /**
   * Every message, also one released from the waiting area (`queued`), goes through ALL checks here:
   * shape, recipient, sender in the party, trusted key, decryption, sequence.
   */
  async function receive(data: unknown, connectionId: string, queued = false) {
    let m: SheetMessage;
    try {
      m = parseSheetMessage(data);
    } catch (e) {
      // Malformed: counted against the sender (so a flood stays cheap), never opened.
      if (!queued && !limiter.allow(connectionId, now())) return;
      const sender = party.get(connectionId);
      if (e instanceof OutdatedProtocolError && sender) markOutdated(sender);
      return reject(String((e as Error).message));
    }
    // A2: addressed to another device -> ignored before anything else, without using my limit.
    if (m.toId !== self.id || m.toFp !== me.fingerprint) return;
    if (!queued && !limiter.allow(connectionId, now())) return reject(`limite de frequência: ${connectionId}`);
    const from = party.get(connectionId);
    if (!from || noKey.has(connectionId)) {
      // A1: the party update (or the sender's key) may come after its first messages: wait, bounded.
      if (!queued && waiting.add(connectionId, { data, size: JSON.stringify(data).length }, now())) return;
      return reject(from ? `mensagem recusada: ${from.name} ainda sem chave publicada` : "remetente fora da sala");
    }
    const k = keyOf(from);
    if (!k) return reject(`mensagem recusada: dispositivo de ${from.name} não confiável (pendente, revogado ou sem chave)`);
    if (k.fp !== m.fromFp) return reject(`mensagem recusada: chave do remetente não confere (${from.name})`);
    let p: Payload;
    try {
      const d = { roomId: bus.roomId, fromId: from.id, fromFp: k.fp, toId: self.id, toFp: me.fingerprint };
      p = parsePayload(m.kind, await open(me.privateKey, k.jwk, d, m.kind, sealedAad(m.kind, bus.roomId, from.id, k.fp, self.id, me.fingerprint), m));
    } catch (e) {
      return reject(`mensagem não decifrável ou inválida (${m.kind}): ${String((e as Error).message)}`);
    }
    // Controls that delete are never applied out of order (a late manifest/unshare could undo a newer
    // share), and a share older than a removal of its sheet never brings it back (tombstones, pins.ts).
    const effect = p.kind === "share" || p.kind === "unshare" ? { kind: p.kind, sheetId: p.sheetId } : p.kind === "manifest" ? { kind: p.kind, sheetIds: p.sheets.map((s) => s.id) } : undefined;
    if (!(await acceptSeq(o.pins, bus.roomId, from.id, k.fp, p.seq, effect))) return reject("mensagem antiga recusada (sequência já vista ou anterior a uma remoção): descartada");
    // Second, in-memory line of defence; after the persistent check, so a failed write leaves no trace.
    if (!replay.fresh(k.fp, m.kind, m.iv)) return reject("mensagem repetida (IV já usado): descartada");
    silent.delete(connectionId); // heard from: no hello needed
    lastHeard.set(k.fp, now());
    await revive(from.id, k.fp);
    await dispatch(p, from, k.fp);
    await publishOrigins(); // a valid answer recomputes the origin state at once
  }

  async function dispatch(p: Payload, from: SyncMember, fp: string) {
    const k = { fp };
    switch (p.kind) {
      case "share":
        return onShare(p, from, k.fp);
      case "edit":
        return onEdit(p, from);
      case "edit-result":
        return onEditResult(p, from, k.fp);
      case "resync": {
        if (from.role !== "GM") return;
        const s = await o.sheets.getSheet(p.sheetId);
        if (s && sharedHere(s, bus.roomId)) await share(s, [from], null);
        else await send(from, "unshare", { sheetId: p.sheetId });
        return;
      }
      case "hello": {
        // A GM device that just started trusting this one (or never got my greeting): send it all again.
        if (from.role !== "GM") return;
        const last = helloAt.get(from.connectionId);
        if (last !== undefined && now() - last < HELLO_COOLDOWN_MS) return; // one resend per GM device per cooldown
        helloAt.set(from.connectionId, now());
        gmConns.delete(from.connectionId);
        return greetGms();
      }
      case "unshare":
        return dropCopies(from, k.fp, (c) => c.sheet.id === p.sheetId);
      case "manifest": {
        const keep = new Set(p.sheets.map((s) => s.id));
        await dropCopies(from, k.fp, (c) => !keep.has(c.sheet.id));
        return reconcileFrom(p.sheets, from, k.fp);
      }
      case "share-refused": {
        // Informational for the owner: a GM keeps this sheet from another device of mine.
        if (from.role !== "GM" || p.holderFp === me.fingerprint) return;
        const s = await o.sheets.getSheet(p.sheetId);
        if (s && sharedHere(s, bus.roomId)) o.onRefused?.({ sheetId: p.sheetId, holderFp: p.holderFp, at: now() });
        return;
      }
    }
  }

  /**
   * The ONE place where my own identity/role is updated (party handler, player.onChange, lazy check):
   * a role transition is acted on exactly once, whichever source reports it first.
   */
  async function refreshSelf(next: SyncMember) {
    const was = self.role;
    self = next;
    if (was === "GM" && next.role !== "GM") await purgeCopies(); // demoted: drop my copies of this room
    if (was !== "GM" && next.role === "GM") await pushAllEdits();
  }

  /** Copies this browser may no longer hold: expired anywhere, or of this room when I am not GM. */
  async function purgeCopies() {
    let dropped = false;
    for (const c of await o.copies.listAll()) {
      const mine = c.holderId === self.id; // never another account's copies (shared computer)
      // Expired copies go, EXCEPT those holding my unsent changes: kept until I discard them myself.
      const expired = now() - c.receivedAt > COPY_TTL_MS && !hasPending(c);
      if (expired || (mine && c.roomId === bus.roomId && self.role !== "GM")) {
        await o.copies.deleteCopy(c.key);
        dropped = true;
      }
    }
    if (dropped) o.onChange?.("copies");
  }

  function markOutdated(m: Member) {
    if (status.outdated.some((x) => x.id === m.id)) return;
    status = { ...status, outdated: [...status.outdated, { id: m.id, name: m.name }] };
    o.onPeers?.(status);
  }

  /** Party + trust: a device is reachable only with a valid v2 key that this browser trusts. */
  async function setParty(members: SyncMember[]) {
    party.clear();
    for (const m of members) party.set(m.connectionId, m);
    limiter.forget(party.keys());
    const before = new Set(trust.keys());
    trust.clear();
    noKey = new Set();
    const outdated: PeerStatus["outdated"] = [];
    const blocked: PeerStatus["blocked"] = [];
    for (const m of members) {
      if (m.id === self.id) continue; // my own account's other devices: never exchange anything
      const jwk = parsePublicJwk(peerKeyField(m.metadata));
      if (!jwk) {
        if (isOutdatedPeer(m.metadata)) outdated.push({ id: m.id, name: m.name });
        else noKey.add(m.connectionId);
        continue;
      }
      const fp = await fingerprint(jwk);
      const t = await observeKey(o.pins, bus.roomId, m.id, m.name, fp, now());
      if (t === "trusted") trust.set(m.connectionId, { jwk, fp });
      else blocked.push({ id: m.id, name: m.name, reason: t });
    }
    // Reconnected/updated members drop out of the list; outdated senders seen in messages stay until they update.
    const stillOutdated = status.outdated.filter((x) => members.some((m) => m.id === x.id && !peerKeyField(m.metadata)));
    const next = { outdated: [...new Map([...stillOutdated, ...outdated].map((x) => [x.id, x])).values()], blocked };
    if (JSON.stringify(next) !== JSON.stringify(status)) {
      status = next;
      o.onPeers?.(status);
    }
    // A GM device I can no longer talk to (pending, revoked, left) must be greeted again when trusted.
    for (const c of [...gmConns]) if (!trust.has(c)) gmConns.delete(c);
    // GM: newly trusted devices are watched; one that stays silent gets ONE hello (tick).
    for (const c of trust.keys()) if (self.role === "GM" && !before.has(c) && !silent.has(c)) silent.set(c, now());
    // Presence of each trusted key right now (origin states), and stalled edits resume on reconnect.
    const onlineFps = new Set([...trust.values()].map((t) => t.fp));
    for (const fp of [...onlineSince.keys()]) if (!onlineFps.has(fp)) onlineSince.delete(fp);
    for (const [conn, t] of trust) {
      if (before.has(conn)) continue;
      if (!onlineSince.has(t.fp)) onlineSince.set(t.fp, now());
      const m = party.get(conn);
      if (m) await revive(m.id, t.fp);
    }
    for (const c of [...silent.keys()]) if (!trust.has(c)) silent.delete(c);
    for (const c of [...helloAt.keys()]) if (!party.has(c)) helloAt.delete(c);
    await drainWaiting();
    await publishOrigins();
  }

  /** Senders now identified (with a key): their waiting messages go through receive() from scratch. */
  async function drainWaiting() {
    for (const m of party.values()) {
      if (noKey.has(m.connectionId)) continue; // still no key: keep waiting (until WAIT_MS)
      for (const x of waiting.take(m.connectionId, now())) await receive(x.data, m.connectionId, true);
    }
    waiting.prune(now());
  }

  /** GM: ask once each newly trusted device that sent nothing for its sheets (its greeting was lost). */
  async function helloSilent() {
    for (const [c, since] of [...silent]) {
      if (now() - since < HELLO_AFTER_MS) continue;
      silent.delete(c); // once: never a loop
      const m = party.get(c);
      if (m && trust.has(c) && self.role === "GM") await send(m, "hello", {});
    }
  }

  return {
    async start() {
      me = await o.identity();
      await bus.publishKey(me.publicJwk);
      self = await bus.getSelf();
      await setParty(await bus.getParty());
      unsubs.push(bus.onMessage((data, conn) => void serial(() => receive(data, conn))));
      unsubs.push(bus.onSelfChange((next) => void serial(() => refreshSelf(next))));
      unsubs.push(
        bus.onPartyChange((members) => {
          void serial(async () => {
            await setParty(members);
            await refreshSelf(await bus.getSelf()); // role may have changed
            await greetGms();
            await pushAllEdits();
          });
        }),
      );
      await serial(async () => {
        await purgeCopies(); // expired copies, and this room's if I am no longer GM here
        await greetGms();
        await pushAllEdits();
      });
    },

    stop() {
      for (const u of unsubs.splice(0)) u();
    },

    /** One of my sheets was saved, created, deleted or had sharing toggled (in any page). */
    localChanged: () => serial(syncOwn),
    /** The GM changed a copy (fields) or resolved a conflict. */
    copyChanged: (key: string) => serial(() => pushEdit(key)),
    /** Periodic: resend edits that got no answer; one hello to silent new devices; expire waiting messages. */
    tick: () => serial(async () => {
      waiting.prune(now());
      await helloSilent();
      await reconcileOwn();
      await pushAllEdits();
      await publishOrigins();
    }),
    /** The user decided about a device key (pins.ts): re-evaluate the party and resume/stop at once. */
    trustChanged: () => serial(async () => {
      const before = new Set(trust.keys());
      await setParty(await bus.getParty());
      // As GM: devices I now trust sent me their sheets while refused; ask them again.
      if (self.role === "GM") {
        for (const m of party.values()) {
          if (!trust.has(m.connectionId) || before.has(m.connectionId)) continue;
          silent.delete(m.connectionId); // asked right now: no second hello later
          await send(m, "hello", {});
        }
      }
      await greetGms();
      await pushAllEdits();
    }),
    peers: () => status,
    /** This device's key fingerprint in this room (for the UI). */
    fingerprint: () => me.fingerprint,

    /** For tests. */
    receive: (data: unknown, conn: string) => serial(() => receive(data, conn)),
    idle: () => serial(async () => {}),
  };
}

export type SheetSync = ReturnType<typeof createSheetSync>;
export type { Fields };
