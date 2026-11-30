// Device trust records (multi-device v2): migration of v1 records, limits, decisions, anti-replay.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { bindAccount, dbGet, dbPut, unbindAccount } from "../storage/db";
import { decide, idbPins, isOldDevice, MAX_PENDING, MAX_TRUSTED, memoryPins, normalizePin, observeKey, OLD_DEVICE_MS, TrustLimitError } from "./pins";

const fp = (n: number) => n.toString(16).padStart(64, "0");
const H = 3600_000;

/** A record exactly as the previous version stored it (one key + one pending). */
const v1 = {
  key: "r1/p1", roomId: "r1", playerId: "p1", name: "Ana",
  fingerprint: fp(1),
  pending: { fingerprint: fp(2), at: 5_000 },
  history: [
    { at: 1_000, event: "first-seen", fingerprint: fp(1) },
    { at: 3_000, event: "confirmed", fingerprint: fp(1), previous: fp(9) },
    { at: 5_000, event: "changed", fingerprint: fp(2), previous: fp(1) },
  ],
};

describe("17. migração dos registros antigos (v1 → v2)", () => {
  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    unbindAccount();
    await bindAccount("user-A");
  });

  it("confiável continua confiável, pendente continua pendente, histórico preservado, sem promoção", () => {
    const p = normalizePin(v1 as never)!;
    expect(p.keys).toEqual([{ fingerprint: fp(1), status: "trusted", firstSeen: 1_000, lastSeen: 1_000, confirmedAt: 3_000, revokedAt: null, lastSeq: 0 }]);
    expect(p.pending).toEqual([{ fingerprint: fp(2), firstSeen: 5_000, lastSeen: 5_000 }]);
    expect(p.history).toEqual(v1.history);
    expect(p.migratedFrom).toBe(1);
  });

  it("registro antigo inalterado não é regravado (ler, observar as mesmas chaves, sequência inválida)", async () => {
    await dbPut("pins", v1.key, v1);
    expect((await idbPins.get(v1.key))!.keys[0]!.status).toBe("trusted");
    expect(await observeKey(idbPins, "r1", "p1", "Ana", fp(1), 1_000 + H / 2)).toBe("trusted");
    expect(await observeKey(idbPins, "r1", "p1", "Ana", fp(2), 5_000 + H / 2)).toBe("pending"); // not promoted
    expect(await decide(idbPins, "r1", "p1", fp(7), "add", 9_000)).toBe(false); // not pending: no-op
    expect(await idbPins.list("r1")).toHaveLength(1);
    expect(await dbGet("pins", v1.key)).toEqual(v1); // byte-for-byte the old record
  });

  it("primeira alteração real grava em v2 e registra a migração; nada é revogado ou substituído em silêncio", async () => {
    await dbPut("pins", v1.key, v1);
    expect(await observeKey(idbPins, "r1", "p1", "Ana", fp(3), 10_000)).toBe("pending");
    const stored = (await dbGet<Record<string, unknown>>("pins", v1.key))!;
    expect(stored.v).toBe(2);
    const p = (await idbPins.get(v1.key))!;
    expect(p.keys.map((k) => [k.fingerprint, k.status])).toEqual([[fp(1), "trusted"]]);
    expect(p.pending.map((k) => k.fingerprint)).toEqual([fp(2), fp(3)]);
    expect(p.history.map((h) => h.event)).toEqual(["first-seen", "confirmed", "changed", "migrated", "pending"]);
  });

  it("memória: mesma regra (sem escrita quando nada mudou)", async () => {
    const store = memoryPins();
    store.raw.set(v1.key, structuredClone(v1));
    await observeKey(store, "r1", "p1", "Ana", fp(1), 1_000 + H / 2);
    await observeKey(store, "r1", "p1", "Ana", fp(2), 5_000 + H / 2);
    expect(store.writes).toBe(0);
  });
});

describe("19. limites de 5 confiáveis e 3 pendentes por participante e sala", () => {
  it("pendentes: no máximo 3; o mais antigo sai, registrado no histórico", async () => {
    const s = memoryPins();
    await observeKey(s, "r1", "p1", "Ana", fp(1), 0);
    for (let i = 2; i <= 2 + MAX_PENDING; i++) expect(await observeKey(s, "r1", "p1", "Ana", fp(i), i)).toBe("pending");
    const p = (await s.get("r1/p1"))!;
    expect(p.pending.map((k) => k.fingerprint)).toEqual([fp(3), fp(4), fp(5)]);
    expect(p.history.filter((h) => h.event === "pending-dropped").map((h) => h.fingerprint)).toEqual([fp(2)]);
    // A dropped key that shows up again is pending again, never trusted.
    expect(await observeKey(s, "r1", "p1", "Ana", fp(2), 99)).toBe("pending");
  });

  it("confiáveis: no máximo 5; adicionar/restaurar além disso é recusado sem mudar nada", async () => {
    const s = memoryPins();
    await observeKey(s, "r1", "p1", "Ana", fp(1), 0);
    for (let i = 2; i <= MAX_TRUSTED; i++) {
      await observeKey(s, "r1", "p1", "Ana", fp(i), i);
      expect(await decide(s, "r1", "p1", fp(i), "add", i)).toBe(true);
    }
    await observeKey(s, "r1", "p1", "Ana", fp(6), 6);
    const before = await s.get("r1/p1");
    await expect(decide(s, "r1", "p1", fp(6), "add", 7)).rejects.toBeInstanceOf(TrustLimitError);
    expect(await s.get("r1/p1")).toEqual(before);
    // Revoking one makes room; restoring past the limit is refused too.
    await decide(s, "r1", "p1", fp(1), "revoke", 8);
    expect(await decide(s, "r1", "p1", fp(6), "add", 9)).toBe(true);
    await expect(decide(s, "r1", "p1", fp(1), "restore", 10)).rejects.toBeInstanceOf(TrustLimitError);
    // "Substituir" is always possible (it revokes every trusted key).
    await observeKey(s, "r1", "p1", "Ana", fp(7), 11);
    expect(await decide(s, "r1", "p1", fp(7), "replace", 12)).toBe(true);
    const p = (await s.get("r1/p1"))!;
    expect(p.keys.filter((k) => k.status === "trusted").map((k) => k.fingerprint)).toEqual([fp(7)]);
  });

  it("limites são por sala e por participante", async () => {
    const s = memoryPins();
    await observeKey(s, "r1", "p1", "Ana", fp(1), 0);
    expect(await observeKey(s, "r2", "p1", "Ana", fp(2), 0)).toBe("trusted"); // first contact in r2
    expect(await observeKey(s, "r1", "p2", "Bia", fp(3), 0)).toBe("trusted");
    expect(await observeKey(s, "r1", "p1", "Ana", fp(2), 1)).toBe("pending"); // r2's trust does not leak into r1
  });
});

describe("dispositivo antigo", () => {
  it("último contato é atualizado no máximo de hora em hora; marca 'antigo' após 90 dias", async () => {
    const s = memoryPins();
    await observeKey(s, "r1", "p1", "Ana", fp(1), 0);
    const w = s.writes;
    await observeKey(s, "r1", "p1", "Ana", fp(1), H - 1);
    expect(s.writes).toBe(w);
    await observeKey(s, "r1", "p1", "Ana", fp(1), H);
    expect((await s.get("r1/p1"))!.keys[0]!.lastSeen).toBe(H);
    expect(isOldDevice({ lastSeen: 0 }, OLD_DEVICE_MS)).toBe(false);
    expect(isOldDevice({ lastSeen: 0 }, OLD_DEVICE_MS + 1)).toBe(true);
  });
});
