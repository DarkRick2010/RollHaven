// End-to-end encryption between participants, protocol v2 (docs/PLANO.md seção 25). Owlbear has no
// private channel: every broadcast and every player metadata reaches all clients of the room.
//
// - One ECDH P-256 key pair PER ROOM per account (private key non-extractable, only `deriveBits`):
//   the public key of one room says nothing about the same person in another room.
// - Per message direction and purpose a separate AES-GCM-256 key, derived with HKDF-SHA-256 from the
//   ECDH secret (Web Crypto; MDN: HKDF is meant for high-entropy input such as ECDH output):
//     salt = SHA-256("fate-roller/v2/salt|<room>")  (32 bytes = digest size, not secret)
//     info = "fate-roller/v2|<purpose>|<sender id>:<sender fp>><recipient id>:<recipient fp>"
//   so a key made for "share" never opens an "edit", A→B never opens B→A, and no room reuses another's.
// - IV: 96 random bits per message (AES-GCM: never reuse an IV with the same key). The sender also
//   refuses to reuse one within a session; receivers reject a repeated IV (replay) — ReplayGuard.
// - AAD binds the clear-text header (type, room, ids, revision) to the ciphertext.
import { currentDbName, dbGet, dbPut } from "../storage/db";

export const CRYPTO_VERSION = 2;
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Public key as published in the player's own Owlbear metadata. */
export type PublicJwk = { kty: "EC"; crv: "P-256"; x: string; y: string };

export interface RoomIdentity {
  privateKey: CryptoKey;
  publicJwk: PublicJwk;
  /** SHA-256 of the public key (hex): what users compare and what pinning stores. */
  fingerprint: string;
}

const B64URL = /^[A-Za-z0-9_-]{43}$/; // 32-byte P-256 coordinate, base64url
/** Validates a public key read from another player's metadata (untrusted). */
export function parsePublicJwk(v: unknown): PublicJwk | null {
  const o = v as Record<string, unknown> | null;
  if (!o || o.kty !== "EC" || o.crv !== "P-256" || typeof o.x !== "string" || typeof o.y !== "string") return null;
  return B64URL.test(o.x) && B64URL.test(o.y) ? { kty: "EC", crv: "P-256", x: o.x, y: o.y } : null;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function fingerprint(jwk: PublicJwk): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(`P-256|${jwk.x}|${jwk.y}`)));
}

/** Short, groupable form for people to compare (first 16 hex digits). */
export const shortFingerprint = (fp: string) => fp.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");

async function exportPublic(key: CryptoKey): Promise<PublicJwk> {
  const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", key);
  return { kty: kty as "EC", crv: crv as "P-256", x: x!, y: y! };
}

/** Builds an identity from a key pair (also used by tests with in-memory keys). */
export async function identityFrom(pair: CryptoKeyPair): Promise<RoomIdentity> {
  const publicJwk = await exportPublic(pair.publicKey);
  return { privateKey: pair.privateKey, publicJwk, fingerprint: await fingerprint(publicJwk) };
}

export const newKeyPair = () => crypto.subtle.generateKey(ECDH, false, ["deriveBits"]) as Promise<CryptoKeyPair>;

const pending = new Map<string, Promise<RoomIdentity>>();
/**
 * This account's key pair for one room, created on first use and kept (reconnecting keeps it, so the
 * others' pinned fingerprint still matches). Stored in the account's own database.
 */
export function roomIdentity(roomId: string): Promise<RoomIdentity> {
  const cacheKey = `${currentDbName()}|${roomId}`; // per account AND room: never another account's key
  let p = pending.get(cacheKey);
  if (!p) {
    p = (async () => {
      const key = `ecdh.v2/${roomId}`;
      const stored = await dbGet<{ pair: CryptoKeyPair }>("meta", key);
      if (stored?.pair?.privateKey && stored.pair.publicKey) return identityFrom(stored.pair);
      const pair = await newKeyPair();
      await dbPut("meta", key, { pair, created: Date.now() });
      return identityFrom(pair);
    })();
    p.catch(() => pending.delete(cacheKey));
    pending.set(cacheKey, p);
  }
  return p;
}

/** One HKDF key per message kind (and direction, pair, room): a key made for one never opens another. */
export type Purpose = "share" | "edit" | "manifest" | "unshare" | "resync" | "edit-result" | "hello" | "share-refused";

/** Who sends to whom, in which room: part of the key derivation (direction separation). */
export interface Direction {
  roomId: string;
  fromId: string;
  fromFp: string;
  toId: string;
  toFp: string;
}

const derived = new WeakMap<CryptoKey, Map<string, Promise<CryptoKey>>>();

function directionalKey(myPrivate: CryptoKey, peer: PublicJwk, d: Direction, purpose: Purpose, usage: "encrypt" | "decrypt") {
  const info = `fate-roller/v${CRYPTO_VERSION}|${purpose}|${d.fromId}:${d.fromFp}>${d.toId}:${d.toFp}`;
  const id = `${d.roomId}|${info}|${usage}|${peer.x}.${peer.y}`;
  let mine = derived.get(myPrivate);
  if (!mine) derived.set(myPrivate, (mine = new Map()));
  let k = mine.get(id);
  if (!k) {
    k = (async () => {
      const pub = await crypto.subtle.importKey("jwk", { ...peer, ext: true }, ECDH, false, []);
      const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, myPrivate, 256);
      const ikm = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
      const salt = await crypto.subtle.digest("SHA-256", enc.encode(`fate-roller/v${CRYPTO_VERSION}/salt|${d.roomId}`));
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) },
        ikm, { name: "AES-GCM", length: 256 }, false, [usage],
      );
    })();
    k.catch(() => mine!.delete(id)); // a bad key must not stay cached
    mine.set(id, k);
  }
  return k;
}

const toB64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface Sealed {
  iv: string;
  ct: string;
}

/** IVs this page already used per derived key (paranoid: 96 random bits practically never repeat). */
const usedIvs = new WeakMap<CryptoKey, Set<string>>();

/** Encrypts JSON for one peer. `aad` (authenticated, not encrypted) must match on the other side. */
export async function seal(myPrivate: CryptoKey, peer: PublicJwk, d: Direction, purpose: Purpose, aad: string, data: unknown): Promise<Sealed> {
  const key = await directionalKey(myPrivate, peer, d, purpose, "encrypt");
  let used = usedIvs.get(key);
  if (!used) usedIvs.set(key, (used = new Set()));
  let iv: Uint8Array<ArrayBuffer>;
  do iv = crypto.getRandomValues(new Uint8Array(12));
  while (used.has(toB64(iv)));
  used.add(toB64(iv));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(data)));
  return { iv: toB64(iv), ct: toB64(ct) };
}

/** Decrypts from a peer; throws if tampered, wrong key, wrong direction/purpose or wrong AAD. */
export async function open(myPrivate: CryptoKey, peer: PublicJwk, d: Direction, purpose: Purpose, aad: string, sealed: Sealed): Promise<unknown> {
  const key = await directionalKey(myPrivate, peer, d, purpose, "decrypt");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(sealed.iv), additionalData: enc.encode(aad) }, key, fromB64(sealed.ct));
  return JSON.parse(dec.decode(pt));
}

/** Rejects an IV already seen from the same sender for the same purpose (replayed message). */
export class ReplayGuard {
  private seen = new Map<string, string[]>();
  constructor(private memory = 2000) {}

  /** True the first time; false for a repeat. Call only after the message decrypted correctly. */
  fresh(senderFp: string, purpose: Purpose, iv: string): boolean {
    const k = `${senderFp}|${purpose}`;
    const list = this.seen.get(k) ?? [];
    if (list.includes(iv)) return false;
    list.push(iv);
    if (list.length > this.memory) list.shift();
    this.seen.set(k, list);
    return true;
  }
}
