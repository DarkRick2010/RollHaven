// Protocol v2 cryptography: keys per room, HKDF separation by purpose/direction/room, IV uniqueness.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { identityFrom, newKeyPair, open, ReplayGuard, roomIdentity, seal, shortFingerprint, type Direction, type RoomIdentity } from "./crypto";

const pair = async () => identityFrom(await newKeyPair());
const d = (a: RoomIdentity, b: RoomIdentity, roomId = "sala-1"): Direction => ({ roomId, fromId: "a", fromFp: a.fingerprint, toId: "b", toFp: b.fingerprint });
const flip = (x: Direction): Direction => ({ roomId: x.roomId, fromId: x.toId, fromFp: x.toFp, toId: x.fromId, toFp: x.fromFp });

describe("chaves por sala", () => {
  it("cada sala tem seu par de chaves; a mesma sala devolve o mesmo (reconexão)", async () => {
    const r1 = await roomIdentity("sala-1");
    const r2 = await roomIdentity("sala-2");
    expect(r1.fingerprint).not.toBe(r2.fingerprint); // nothing links the person across rooms
    expect((await roomIdentity("sala-1")).fingerprint).toBe(r1.fingerprint);
    expect(r1.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(shortFingerprint(r1.fingerprint)).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  });

  it("a chave privada não pode ser exportada", async () => {
    const r = await roomIdentity("sala-x");
    await expect(crypto.subtle.exportKey("jwk", r.privateKey)).rejects.toThrow();
  });
});

describe("HKDF: separação de finalidade, direção, sala e cabeçalho", () => {
  it("abre só com a mesma finalidade, direção, sala e AAD", async () => {
    const a = await pair();
    const b = await pair();
    const msg = { name: "Ailin" };
    const sealed = await seal(a.privateKey, b.publicJwk, d(a, b), "share", "aad-1", msg);
    expect(await open(b.privateKey, a.publicJwk, d(a, b), "share", "aad-1", sealed)).toEqual(msg);
    await expect(open(b.privateKey, a.publicJwk, d(a, b), "edit", "aad-1", sealed)).rejects.toThrow(); // other purpose
    await expect(open(a.privateKey, b.publicJwk, flip(d(a, b)), "share", "aad-1", sealed)).rejects.toThrow(); // reflected
    await expect(open(b.privateKey, a.publicJwk, d(a, b, "sala-2"), "share", "aad-1", sealed)).rejects.toThrow(); // other room
    await expect(open(b.privateKey, a.publicJwk, d(a, b), "share", "aad-2", sealed)).rejects.toThrow(); // header changed
    const c = await pair();
    await expect(open(c.privateKey, a.publicJwk, d(a, b), "share", "aad-1", sealed)).rejects.toThrow(); // third party
  });

  it("texto cifrado adulterado é recusado", async () => {
    const a = await pair();
    const b = await pair();
    const sealed = await seal(a.privateKey, b.publicJwk, d(a, b), "share", "x", { v: 1 });
    const bytes = Uint8Array.from(atob(sealed.ct), (ch) => ch.charCodeAt(0));
    bytes[0] = bytes[0]! ^ 1;
    const tampered = { ...sealed, ct: btoa(String.fromCharCode(...bytes)) };
    await expect(open(b.privateKey, a.publicJwk, d(a, b), "share", "x", tampered)).rejects.toThrow();
  });
});

describe("IV", () => {
  it("96 bits, únicos por mensagem com a mesma chave", async () => {
    const a = await pair();
    const b = await pair();
    const ivs = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const { iv } = await seal(a.privateKey, b.publicJwk, d(a, b), "share", "x", i);
      expect(atob(iv)).toHaveLength(12);
      ivs.add(iv);
    }
    expect(ivs.size).toBe(500);
  });

  it("o receptor recusa um IV repetido do mesmo remetente e finalidade (mensagem reenviada)", () => {
    const g = new ReplayGuard();
    expect(g.fresh("fp-a", "share", "iv-1")).toBe(true);
    expect(g.fresh("fp-a", "share", "iv-1")).toBe(false);
    expect(g.fresh("fp-a", "edit", "iv-1")).toBe(true); // other purpose: other key
    expect(g.fresh("fp-b", "share", "iv-1")).toBe(true); // other sender: other key
  });
});
