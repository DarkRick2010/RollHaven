// Anti-replay sequence: the sender's persistent counter (seq.ts) and the receiver's persisted
// sliding window (pins.acceptSeq). Real IndexedDB code on a fake backend.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAccount, dbPut, unbindAccount } from "../storage/db";
import { acceptSeq, idbPins, memoryPins, observeKey, REPLAY_WINDOW, type PinStore } from "./pins";
import { idbSeq, memorySeq, seqKey } from "./seq";

const fp = (n: number) => n.toString(16).padStart(64, "0");
const A = fp(1);
const B = fp(2);

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  unbindAccount();
  await bindAccount("user-A");
});
afterEach(() => vi.restoreAllMocks());

/** A trusted key A (and B) of player p1 in `room`. */
async function trusted(store: PinStore, room = "r1") {
  await observeKey(store, room, "p1", "Ana", A, 0);
  await store.update(`${room}/p1`, (p) => p && { ...p, keys: [...p.keys, { ...p.keys[0]!, fingerprint: B }] });
}
const accept = (store: PinStore, seq: number, o: { room?: string; key?: string; strict?: boolean } = {}) =>
  acceptSeq(store, o.room ?? "r1", "p1", o.key ?? A, seq, o.strict ? { kind: "manifest", sheetIds: [] } : undefined);

describe("contador do remetente (persistente, sem relógio)", () => {
  it("1. mensagens consecutivas: 1, 2, 3… e o receptor aceita cada uma", async () => {
    const got = [await idbSeq.next("r1", A), await idbSeq.next("r1", A), await idbSeq.next("r1", A)];
    expect(got).toEqual([1, 2, 3]);
    await trusted(idbPins);
    for (const s of got) expect(await accept(idbPins, s)).toBe(true);
  });

  it("2. várias mensagens no mesmo milissegundo (e em paralelo, como duas abas): todas diferentes", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const got = await Promise.all(Array.from({ length: 50 }, () => idbSeq.next("r1", A)));
    expect(new Set(got).size).toBe(50);
    expect([...got].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("3/4/5. relógio adiantado, atrasado ou alterado entre recargas não muda nada", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(4_102_444_800_000); // year 2100
    const a = await idbSeq.next("r1", A);
    now.mockReturnValue(0); // 1970
    const b = await idbSeq.next("r1", A);
    unbindAccount(); // reload with the clock moved back again
    await bindAccount("user-A");
    now.mockReturnValue(1_000);
    const c = await idbSeq.next("r1", A);
    expect([a, b, c]).toEqual([1, 2, 3]);
  });

  it("9. reinicialização do navegador: o contador continua de onde parou (nunca repete)", async () => {
    await idbSeq.next("r1", A);
    await idbSeq.next("r1", A);
    unbindAccount();
    await bindAccount("user-A");
    expect(await idbSeq.next("r1", A)).toBe(3);
    // A stored counter at the safe-integer limit refuses to go on rather than wrap.
    await dbPut("meta", seqKey("r1", B), { n: Number.MAX_SAFE_INTEGER });
    await expect(idbSeq.next("r1", B)).rejects.toThrow(/esgotado/);
  });

  it("10/11. chaves (dispositivos) e salas diferentes têm contadores independentes", async () => {
    expect(await idbSeq.next("r1", A)).toBe(1);
    expect(await idbSeq.next("r1", A)).toBe(2);
    expect(await idbSeq.next("r1", B)).toBe(1);
    expect(await idbSeq.next("r2", A)).toBe(1);
    // Another account in the same browser: another database, another counter.
    unbindAccount();
    await bindAccount("user-B");
    expect(await idbSeq.next("r1", A)).toBe(1);
  });

  it("12. falha ao gravar o contador: o valor não é usado e nunca é reutilizado depois", async () => {
    const c = memorySeq();
    expect(await c.next("r1", A)).toBe(1);
    c.fail = true;
    await expect(c.next("r1", A)).rejects.toThrow();
    c.fail = false;
    expect(await c.next("r1", A)).toBe(2);
  });
});

describe("janela de repetição do receptor (persistida)", () => {
  it("6. mensagem repetida é recusada, também depois de recarregar", async () => {
    await trusted(idbPins);
    expect(await accept(idbPins, 5)).toBe(true);
    expect(await accept(idbPins, 5)).toBe(false);
    unbindAccount();
    await bindAccount("user-A");
    expect(await accept(idbPins, 5)).toBe(false);
  });

  it("7. mensagem antiga entregue depois de uma nova: já vista, fora da janela, ou de controle que apaga → recusada", async () => {
    const s = memoryPins();
    await trusted(s);
    expect(await accept(s, 10)).toBe(true);
    expect(await accept(s, 200)).toBe(true);
    expect(await accept(s, 10)).toBe(false); // seen (and out of the window)
    expect(await accept(s, 200 - REPLAY_WINDOW)).toBe(false); // too old, never seen: still refused
    expect(await accept(s, 190, { strict: true })).toBe(false); // manifest/unshare never out of order
    expect(await accept(s, 201, { strict: true })).toBe(true);
  });

  it("8. mensagens legítimas fora de ordem (dentro da janela) são aceitas uma única vez", async () => {
    const s = memoryPins();
    await trusted(s);
    for (const n of [3, 1, 2, 7, 5]) expect(await accept(s, n)).toBe(true);
    for (const n of [1, 2, 3, 5, 7]) expect(await accept(s, n)).toBe(false);
    expect(await accept(s, 6)).toBe(true);
    expect(await accept(s, 4)).toBe(true);
  });

  it("10/11. janelas independentes por chave e por sala", async () => {
    const s = memoryPins();
    await trusted(s, "r1");
    await trusted(s, "r2");
    expect(await accept(s, 1, { key: A })).toBe(true);
    expect(await accept(s, 1, { key: B })).toBe(true);
    expect(await accept(s, 1, { key: A, room: "r2" })).toBe(true);
    expect(await accept(s, 1, { key: A })).toBe(false);
  });

  it("valores inválidos e chaves não confiáveis são recusados; registro antigo (sem janela) fica estrito", async () => {
    const s = memoryPins();
    await trusted(s);
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) expect(await accept(s, bad)).toBe(false);
    expect(await acceptSeq(s, "r1", "p1", fp(9), 1)).toBe(false);
    await s.update("r1/p1", (p) => p && { ...p, keys: p.keys.map((k) => ({ ...k, lastSeq: 10, seen: undefined })) });
    expect(await accept(s, 9)).toBe(false); // unknown whether 9 was processed: refused
    expect(await accept(s, 11)).toBe(true);
    expect(await accept(s, 9)).toBe(false); // still unknown: window starts at 11
    expect(await accept(s, 11 - 1)).toBe(false);
  });

  it("12. falha ao gravar a janela: o receptor não aceita (o chamador não age) e a mensagem pode chegar de novo", async () => {
    const s = memoryPins();
    await trusted(s);
    const orig = s.update;
    s.update = async () => { throw new Error("disco cheio"); };
    await expect(accept(s, 1)).rejects.toThrow(/disco cheio/);
    s.update = orig;
    expect(await accept(s, 1)).toBe(true); // nothing was recorded, nothing was acted on
    expect(await accept(s, 1)).toBe(false);
  });
});
