// Messages of the sheet-sharing channel. Everything here crosses the room broadcast, so every
// message is validated as untrusted. Protocol v2, multi-device (docs/PLANO.md seção 28): there is ONE
// message shape, sealed for ONE recipient DEVICE (its key fingerprint). Everything meaningful — sheet,
// revision, edit, result, manifest — is inside the ciphertext; in clear text only the kind, the
// recipient (player id + key fingerprint) and the sender's key fingerprint, all bound by the AAD.
import { parseSheetObject, SheetJsonError } from "../sheet/json";
import type { Sheet } from "../sheet/model";
import type { Sealed } from "./crypto";

export const SHEET_CHANNEL = "com.fate-roller/sheets";
/** v1 (global key, no HKDF): only read to recognise not-updated participants and to clear our own. */
export const PUBKEY_KEY = "com.fate-roller/pubkey";
/** v2: this room's public key, `{ v: 2, jwk }`. */
export const PUBKEY_V2_KEY = "com.fate-roller/pubkey-v2";
export const SHEET_PROTOCOL_VERSION = 2;
/** Broadcast limit is 16 KB; a full encrypted sheet for 2 GMs is ~6 KB. */
export const MAX_SHEET_MESSAGE_CHARS = 15_000;

/** Content fields: the only ones that travel and that a GM may change. Never owner/author/revision. */
export const CONTENT_KEYS = [
  "name", "highConcept", "trouble", "aspects", "skills", "stunts", "extras", "description",
  "fatePoints", "refresh", "stress", "consequences",
] as const;
export type ContentKey = (typeof CONTENT_KEYS)[number];
export type Fields = Partial<Pick<Sheet, ContentKey>>;

export const SEALED_KINDS = ["share", "edit", "manifest", "unshare", "resync", "edit-result", "hello", "share-refused"] as const;
export type SealedKind = (typeof SEALED_KINDS)[number];

/** The only message on the channel: for one recipient device; the payload is encrypted. */
export type SheetMessage = { v: 2; type: "sealed"; kind: SealedKind; toId: string; toFp: string; fromFp: string } & Sealed;

/**
 * Decrypted payloads. `seq` comes from a persistent per-key counter (seq.ts; never the clock); the
 * receiver accepts each value at most once (persisted sliding window, pins.acceptSeq), even after a reload.
 */
export type Payload =
  /** Owner device → GM device: full content (`base` null) or a patch on top of revision `base`. */
  | { kind: "share"; seq: number; sheetId: string; revision: number; base: number | null; fields: unknown }
  /** GM device → owner device: field changes on top of the owner's revision `base`. */
  | { kind: "edit"; seq: number; editId: string; sheetId: string; base: number; fields: unknown }
  /**
   * Owner device → GM device: EVERY sheet this device currently shares, with its revision (null =
   * unknown, from an older manifest format: never read as a removal). Sent on greeting and
   * periodically (reconciliation). A sheet absent from the list is withdrawn.
   */
  | { kind: "manifest"; seq: number; sheets: ManifestEntry[] }
  | { kind: "unshare"; seq: number; sheetId: string }
  /** GM device → owner device: please send the full sheet again. */
  | { kind: "resync"; seq: number; sheetId: string }
  /** Owner device → the GM device that sent the edit (`ok` false = conflict). */
  | { kind: "edit-result"; seq: number; editId: string; sheetId: string; ok: boolean; revision: number }
  /** GM device → owner device it has just started trusting: please send your shares (full) again. */
  | { kind: "hello"; seq: number }
  /**
   * GM device → owner device: your share of `sheetId` was refused because the GM already receives that
   * sheet from ANOTHER trusted device of yours (`holderFp`). Informational: changes nothing on the GM.
   */
  | { kind: "share-refused"; seq: number; sheetId: string; holderFp: string };

export type ManifestEntry = { id: string; revision: number | null };
/** Plaintext budget of one manifest (fits one Owlbear message after encryption and base64). */
export const MAX_MANIFEST_CHARS = 10_000;

export class InvalidSheetMessage extends Error {}
/** A participant on the old protocol: refused (never read), and reported so they can update. */
export class OutdatedProtocolError extends InvalidSheetMessage {}
const bad = (m: string): never => {
  throw new InvalidSheetMessage(m);
};

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const FP = /^[0-9a-f]{64}$/;
const B64 = /^[A-Za-z0-9+/=]{1,14000}$/;
const id = (v: unknown, f: string) => (typeof v === "string" && ID.test(v) ? v : bad(`${f} inválido`));
const fp = (v: unknown, f: string) => (typeof v === "string" && FP.test(v) ? v : bad(`${f} inválido`));
const rev = (v: unknown, f: string) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : bad(`${f} inválido`));
const sealed = (o: Record<string, unknown>): Sealed => ({
  iv: typeof o.iv === "string" && /^[A-Za-z0-9+/=]{16}$/.test(o.iv) ? o.iv : bad("iv inválido"),
  ct: typeof o.ct === "string" && B64.test(o.ct) ? o.ct : bad("ct inválido"),
});

/** Validates a received message: size first, then shape. Never trusts identity fields (there are none). */
export function parseSheetMessage(raw: unknown): SheetMessage {
  let size = 0;
  try {
    size = JSON.stringify(raw)?.length ?? 0;
  } catch {
    bad("mensagem não serializável");
  }
  if (!size || size > MAX_SHEET_MESSAGE_CHARS) bad("mensagem grande demais ou vazia");
  const m = raw as Record<string, unknown>;
  if (!m || typeof m !== "object" || Array.isArray(m)) bad("mensagem inválida");
  if (m.v === 1) throw new OutdatedProtocolError("participante com versão antiga do RollHaven (protocolo v1)");
  if (m.v !== SHEET_PROTOCOL_VERSION) bad("versão desconhecida");
  if (m.type !== "sealed") bad("tipo desconhecido");
  if (!(SEALED_KINDS as readonly unknown[]).includes(m.kind)) bad("kind desconhecido");
  return {
    v: 2, type: "sealed", kind: m.kind as SealedKind, toId: id(m.toId, "toId"), toFp: fp(m.toFp, "toFp"), fromFp: fp(m.fromFp, "fromFp"),
    ...sealed(m),
  };
}

/** Validates a DECRYPTED payload (still untrusted content: only the sender is authenticated). */
export function parsePayload(kind: SealedKind, raw: unknown): Payload {
  const p = raw as Record<string, unknown>;
  if (!p || typeof p !== "object" || Array.isArray(p)) bad("conteúdo inválido");
  const seq = rev(p.seq, "seq");
  switch (kind) {
    case "share":
      return { kind, seq, sheetId: id(p.sheetId, "sheetId"), revision: rev(p.revision, "revision"), base: p.base === null ? null : rev(p.base, "base"), fields: p.fields };
    case "edit":
      return { kind, seq, editId: id(p.editId, "editId"), sheetId: id(p.sheetId, "sheetId"), base: rev(p.base, "base"), fields: p.fields };
    case "manifest": {
      // Current format: sheets [{ id, revision }]. Older format: sheetIds (revision unknown → null).
      const raw = Array.isArray(p.sheets) ? p.sheets : Array.isArray(p.sheetIds) ? (p.sheetIds as unknown[]).map((x) => ({ id: x, revision: null })) : bad("manifesto inválido");
      if (raw.length > 200) bad("manifesto inválido");
      const seen = new Set<string>();
      const sheets: ManifestEntry[] = [];
      for (const e of raw as Array<Record<string, unknown>>) {
        if (!e || typeof e !== "object") bad("manifesto inválido");
        const sid = id(e.id, "sheets.id");
        const revision = e.revision === null || e.revision === undefined ? null : rev(e.revision, "sheets.revision");
        if (!seen.has(sid)) sheets.push({ id: sid, revision });
        seen.add(sid);
      }
      return { kind, seq, sheets };
    }
    case "unshare":
      return { kind, seq, sheetId: id(p.sheetId, "sheetId") };
    case "resync":
      return { kind, seq, sheetId: id(p.sheetId, "sheetId") };
    case "hello":
      return { kind, seq };
    case "share-refused":
      return { kind, seq, sheetId: id(p.sheetId, "sheetId"), holderFp: fp(p.holderFp, "holderFp") };
    case "edit-result":
      if (typeof p.ok !== "boolean") bad("ok inválido");
      return { kind, seq, editId: id(p.editId, "editId"), sheetId: id(p.sheetId, "sheetId"), ok: p.ok as boolean, revision: rev(p.revision, "revision") };
  }
}

/**
 * Exact size of a sealed payload on the wire: AES-GCM adds a 16-byte tag, then base64.
 * Plus a fixed allowance for the envelope (type, ids up to 128 chars, revision, iv, keys).
 */
const ENVELOPE_CHARS = 900; // clear header + the ids/numbers that now travel inside the ciphertext
export function messageChars(fields: unknown): number {
  const bytes = new TextEncoder().encode(JSON.stringify(fields)).length + 16;
  return 4 * Math.ceil(bytes / 3) + ENVELOPE_CHARS;
}

/** Whether this content fits ONE message for ONE recipient (each GM gets its own message). */
export const fitsMessage = (fields: unknown) => messageChars(fields) <= MAX_SHEET_MESSAGE_CHARS;

/**
 * Clear-text header bound to the ciphertext (AES-GCM AAD): kind, room and BOTH devices (player id +
 * key fingerprint). A ciphertext cannot be moved to another kind, room, sender or recipient device.
 */
export const sealedAad = (kind: SealedKind, roomId: string, fromId: string, fromFp: string, toId: string, toFp: string) =>
  `v2|${kind}|${roomId}|${fromId}:${fromFp}>${toId}:${toFp}`;

/** A player's v2 public key from their metadata (untrusted input; validated by parsePublicJwk). */
export function peerKeyField(metadata: Record<string, unknown>): unknown {
  const v = metadata[PUBKEY_V2_KEY] as { v?: unknown; jwk?: unknown } | undefined;
  return v && typeof v === "object" && v.v === 2 ? v.jwk : null;
}
/** Still on v1: publishes only the old global key. */
export const isOutdatedPeer = (metadata: Record<string, unknown>) => !!metadata[PUBKEY_KEY] && !metadata[PUBKEY_V2_KEY];

/** Whether this sheet can be shared at all (same rule the engine applies before sending). */
export const sheetFitsShare = (sheet: Sheet) => fitsMessage(contentOf(sheet));

export function contentOf(sheet: Sheet): Fields {
  const out: Record<string, unknown> = {};
  for (const k of CONTENT_KEYS) out[k] = sheet[k];
  return out as Fields;
}

/** Fields whose value changed between two versions (deep, by JSON). */
export function diffFields(before: Sheet, after: Sheet): Fields {
  const out: Record<string, unknown> = {};
  for (const k of CONTENT_KEYS) if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = after[k];
  return out as Fields;
}

/**
 * Applies decrypted fields from another participant on top of a sheet. Validated with the same rules
 * as a backup file; only content fields can change (owner, author, ids, revision are kept).
 */
export function applyFields(sheet: Sheet, fields: unknown): Sheet {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new InvalidSheetMessage("campos inválidos");
  const f = fields as Record<string, unknown>;
  for (const k of Object.keys(f)) if (!(CONTENT_KEYS as readonly string[]).includes(k)) throw new InvalidSheetMessage(`campo não permitido: ${k}`);
  let checked: Sheet;
  try {
    checked = parseSheetObject({ ...contentOf(sheet), ...f });
  } catch (e) {
    throw new InvalidSheetMessage(e instanceof SheetJsonError ? e.message : "campos inválidos");
  }
  return { ...sheet, ...contentOf(checked) };
}
