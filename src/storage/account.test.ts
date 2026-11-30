// Per-account separation and migration of the pre-separation data (real IndexedDB code, fake backend).
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptySheet } from "../sheet/model";
import { listSheets, saveSheet } from "../sheet/store";
import { roomIdentity } from "../share/crypto";

// The account database can be made to fail to open (a crash in the middle of a migration).
const failOpen = vi.hoisted(() => ({ on: false }));
vi.mock("./db", async (orig) => {
  const real = await orig<typeof import("./db")>();
  return { ...real, openDb: () => (failOpen.on ? Promise.reject(new Error("disco indisponível")) : real.openDb()) };
});
const db = await import("./db");
const account = await import("./account");

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory(); // a fresh browser
  db.unbindAccount();
  failOpen.on = false;
  localStorage.clear?.();
});
// Node has no localStorage: a minimal one (the registry is only a fallback anyway).
const store = new Map<string, string>();
globalThis.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() } as Storage;

/** Data saved before the separation (unbound = the browser-wide legacy database). */
async function legacyData(...names: string[]) {
  db.unbindAccount();
  for (const name of names) await saveSheet({ ...emptySheet(), name });
}

describe("isolamento por conta", () => {
  it("duas contas no mesmo navegador não veem as fichas nem usam as chaves uma da outra", async () => {
    await db.bindAccount("user-A");
    await saveSheet({ ...emptySheet(), name: "Ficha da A" });
    const keyA = await roomIdentity("sala-1");
    await db.bindAccount("user-B");
    expect(await listSheets()).toEqual([]);
    expect(await db.dbGet("meta", "ecdh.v2/sala-1")).toBeUndefined(); // A's key pair is not in B's storage
    const keyB = await roomIdentity("sala-1");
    expect(keyB.fingerprint).not.toBe(keyA.fingerprint);
    await db.bindAccount("user-A");
    expect((await roomIdentity("sala-1")).fingerprint).toBe(keyA.fingerprint); // same key back (reconnect)
    expect((await listSheets()).map((s) => s.name)).toEqual(["Ficha da A"]);
    expect(keyA.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("o nome do banco vem de um hash do id (nunca nome ou cor) e conta sem id é recusada", async () => {
    const name = await db.accountDbName("user-A");
    expect(name).toMatch(/^fate-roller\.acct\.[0-9a-f]{32}$/);
    expect(name).not.toContain("user-A");
    expect(await db.accountDbName("user-A")).toBe(name);
    await expect(db.bindAccount("")).rejects.toThrow(/sem identificador/);
    expect(db.currentDbName()).toBe(db.LEGACY_DB); // nothing switched silently
  });

  it("troca de conta e logout (convidado = outra identidade): cada uma volta aos próprios dados", async () => {
    await db.bindAccount("conta");
    await saveSheet({ ...emptySheet(), name: "Logada" });
    await db.bindAccount("convidado-123"); // logged out: Owlbear gives another id
    expect(await listSheets()).toEqual([]);
    await saveSheet({ ...emptySheet(), name: "Convidado" });
    await db.bindAccount("conta"); // logged in again
    expect((await listSheets()).map((s) => s.name)).toEqual(["Logada"]);
    const others = await account.otherIdentities();
    expect(others.map((o) => o.sheets.map((s) => s.name))).toEqual([["Convidado"]]);
  });
});

describe("migração dos dados antigos", () => {
  it("pergunta uma vez; 'sim' copia tudo, mantém o original e marca quem assumiu", async () => {
    await legacyData("Ailin", "Bruna");
    await db.bindAccount("user-A");
    const pending = await account.pendingLegacyChoice();
    expect(pending?.sheets.map((s) => s.name).sort()).toEqual(["Ailin", "Bruna"]);
    await account.claimLegacy();
    expect((await listSheets()).map((s) => s.name).sort()).toEqual(["Ailin", "Bruna"]);
    expect(await account.pendingLegacyChoice()).toBeNull();
    db.unbindAccount();
    expect((await listSheets()).map((s) => s.name).sort()).toEqual(["Ailin", "Bruna"]); // never deleted
    await db.bindAccount("user-B");
    expect(await account.pendingLegacyChoice()).toBeNull(); // already claimed: B is not asked
    expect((await account.otherIdentities()).some((o) => o.legacy)).toBe(true); // ...but can import explicitly
  });

  it("'não' começa vazio, lembra a decisão e deixa os dados para outra conta", async () => {
    await legacyData("Ailin");
    await db.bindAccount("user-A");
    await account.declineLegacy();
    expect(await listSheets()).toEqual([]);
    expect(await account.pendingLegacyChoice()).toBeNull();
    await db.bindAccount("user-B");
    expect((await account.pendingLegacyChoice())?.sheets.map((s) => s.name)).toEqual(["Ailin"]);
  });

  it("falha no meio da migração: nada se perde, a escolha continua aberta e repetir completa a cópia", async () => {
    await legacyData("Ailin", "Bruna");
    await db.bindAccount("user-A");
    failOpen.on = true;
    await expect(account.claimLegacy()).rejects.toThrow(/indisponível/);
    failOpen.on = false;
    expect(await account.pendingLegacyChoice()).not.toBeNull(); // decision not recorded
    db.unbindAccount();
    expect((await listSheets()).map((s) => s.name).sort()).toEqual(["Ailin", "Bruna"]); // legacy intact
    await db.bindAccount("user-A");
    await account.claimLegacy();
    expect((await listSheets()).map((s) => s.name).sort()).toEqual(["Ailin", "Bruna"]); // no duplicates
  });

  it("a cópia nunca substitui uma ficha que a conta já tem", async () => {
    await legacyData();
    db.unbindAccount();
    const old = await saveSheet({ ...emptySheet(), name: "Versão antiga" });
    await db.bindAccount("user-A");
    await saveSheet({ ...old, name: "Versão da conta", revision: 0 });
    await account.claimLegacy();
    expect((await listSheets()).map((s) => s.name)).toEqual(["Versão da conta"]);
  });

  it("navegador sem dados antigos: nada a perguntar; fora do Owlbear (sem conta) também não", async () => {
    await db.bindAccount("user-A");
    expect(await account.pendingLegacyChoice()).toBeNull();
    await legacyData("Ailin");
    expect(await account.pendingLegacyChoice()).toBeNull(); // unbound page IS the legacy data
  });

  it("rede de segurança: importar fichas escolhidas de outra identidade, sem apagar lá", async () => {
    await db.bindAccount("antiga");
    const a = await saveSheet({ ...emptySheet(), name: "Ailin" });
    await saveSheet({ ...emptySheet(), name: "Outra" });
    await db.bindAccount("nova");
    const [other] = await account.otherIdentities();
    await account.importSheetsFrom(other!.dbName, [a.id]);
    expect((await listSheets()).map((s) => s.name)).toEqual(["Ailin"]);
    await db.bindAccount("antiga");
    expect((await listSheets()).map((s) => s.name).sort()).toEqual(["Ailin", "Outra"]);
  });
});
