// Several simulated browsers (own sheets, GM copies and key pair each) on an in-memory network with
// Owlbear's semantics: REMOTE broadcast to the other connections of the same room; party = the OTHER
// players with role and metadata; onChange on join/leave/metadata. Not a substitute for the real
// two-session test inside Owlbear.
import { describe, expect, it } from "vitest";
import { emptySheet, type Sheet } from "../sheet/model";
import { SheetConflictError } from "../sheet/store";
import { copyView, memoryCopies, newCopy, withDraft, type CopyStore } from "./copies";
import { identityFrom, open, seal, type RoomIdentity } from "./crypto";
import { decide, memoryPins, type PinStore } from "./pins";
import { memorySeq, type SeqCounter } from "./seq";
import { PendingByConnection } from "../sync/identity";
import { MAX_SHEET_MESSAGE_CHARS, messageChars, OutdatedProtocolError, parsePayload, parseSheetMessage, PUBKEY_KEY, PUBKEY_V2_KEY, sealedAad, sheetFitsShare, type SealedKind, type SheetMessage } from "./protocol";
import { addCategory, categoryOf, defaultCampaign, placeItem, PLAYERS } from "./campaign";
import { COPY_TTL_MS, createSheetSync, EDIT_MAX_ATTEMPTS, EDIT_RETRY_MS, HELLO_AFTER_MS, MAX_RESYNC_PER_MANIFEST, RECONCILE_MS, REFUSED_EVERY_MS, RESYNC_COOLDOWN_MS, SILENT_ORIGIN_MS, type Origins, WAIT_MS, WAIT_PER_CONNECTION, MAX_COPIES_PER_OWNER, type OwnSheets, type SheetBus, type SheetSync, type SyncMember } from "./sheetSync";

type Conn = {
  member: SyncMember; room: string; online: boolean;
  onMsg: Set<(d: unknown, c: string) => void>; onParty: Set<(m: SyncMember[]) => void>; onSelf: Set<(m: SyncMember) => void>;
};

class Network {
  conns = new Map<string, Conn>();
  log: SheetMessage[] = [];
  /** When set, messages are dropped (simulates a lost broadcast). */
  drop = false;
  private seq = 0;
  others(c: Conn) {
    return [...this.conns.values()].filter((o) => o.online && o.room === c.room && o !== c);
  }
  notifyParty(room: string) {
    for (const c of this.conns.values()) {
      if (!c.online || c.room !== room) continue;
      const party = this.others(c).map((o) => structuredClone(o.member));
      for (const cb of c.onParty) cb(party);
    }
  }
  /**
   * Owlbear role change: the server state changes at once (getSelf/party see it); the OTHER players
   * get a party change; the player itself gets player.onChange - here optionally later (`selfDelay`
   * ms, or never with -1) to reproduce the order in which the pages may learn about it.
   */
  setRole(c: Conn, role: "GM" | "PLAYER", selfDelay = 0) {
    c.member.role = role;
    this.notifyParty(c.room);
    const fire = () => c.onSelf.forEach((cb) => cb(structuredClone(c.member)));
    if (selfDelay === 0) fire();
    else if (selfDelay > 0) setTimeout(fire, selfDelay);
  }
  join(room: string, user: { id: string; name: string; role: "GM" | "PLAYER" }): SheetBus & { conn: Conn; leave(): void } {
    const connectionId = `conn-${++this.seq}`;
    const conn: Conn = {
      member: { ...user, connectionId, color: "#123456", metadata: {} }, room, online: true,
      onMsg: new Set(), onParty: new Set(), onSelf: new Set(),
    };
    this.conns.set(connectionId, conn);
    return {
      conn,
      roomId: room,
      getSelf: async () => structuredClone(conn.member),
      send: async (message) => {
        const json = JSON.stringify(message);
        // Owlbear refuses broadcasts above 16 KB: the engine must never even try.
        if (json.length > 16 * 1024) throw new Error(`broadcast too large: ${json.length}`);
        const wire = JSON.parse(json);
        this.log.push(wire);
        if (this.drop) return;
        for (const o of this.others(conn)) for (const cb of o.onMsg) cb(structuredClone(wire), connectionId);
      },
      onMessage: (cb) => (conn.onMsg.add(cb), () => conn.onMsg.delete(cb)),
      getParty: async () => this.others(conn).map((o) => structuredClone(o.member)),
      onPartyChange: (cb) => (conn.onParty.add(cb), () => conn.onParty.delete(cb)),
      onSelfChange: (cb) => (conn.onSelf.add(cb), () => conn.onSelf.delete(cb)),
      publishKey: async (jwk) => {
        const { [PUBKEY_KEY]: _old, ...rest } = conn.member.metadata;
        conn.member.metadata = { ...rest, [PUBKEY_V2_KEY]: { v: 2, jwk } };
        this.notifyParty(room);
      },
      leave: () => {
        conn.online = false;
        conn.onMsg.clear();
        conn.onParty.clear();
        conn.onSelf.clear();
        this.notifyParty(room);
      },
    };
  }
}

function memorySheets(): OwnSheets & { map: Map<string, Sheet> } {
  const map = new Map<string, Sheet>();
  return {
    map,
    listSheets: async () => [...map.values()].map((s) => structuredClone(s)),
    getSheet: async (id) => structuredClone(map.get(id)),
    saveSheet: async (sheet) => {
      const cur = map.get(sheet.id);
      if (cur && cur.revision !== sheet.revision) throw new SheetConflictError(structuredClone(cur));
      const next = { ...sheet, revision: (cur?.revision ?? sheet.revision) + 1 };
      map.set(sheet.id, structuredClone(next));
      return next;
    },
  };
}

const ecdh = () => crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]) as Promise<CryptoKeyPair>;

interface Client {
  bus: ReturnType<Network["join"]>;
  sync: SheetSync;
  sheets: ReturnType<typeof memorySheets>;
  copies: CopyStore;
  rejects: string[];
  changes: string[];
  clock: { t: number };
  /** This browser's key pins (kept across reconnects, like the rest of its storage). */
  pins: PinStore;
  /** This browser's message counter (persistent storage, kept across reconnects). */
  counter: SeqCounter;
  /** What the engine reported to the UI (origin states, refused notices, withdrawn copies). */
  origins: Origins[];
  refused: Array<{ sheetId: string; holderFp: string; at: number }>;
  dropped: Array<{ ownerName: string; sheetName: string; fields: string[]; at: number }>;
}

async function client(net: Network, room: string, user: { id: string; name: string; role: "GM" | "PLAYER" }, keep?: Partial<Client> & { pair?: CryptoKeyPair; pins?: PinStore }): Promise<Client> {
  const bus = net.join(room, user);
  const sheets = keep?.sheets ?? memorySheets();
  const copies = keep?.copies ?? memoryCopies();
  const pair = keep?.pair ?? (await ecdh());
  const id = await identityFrom(pair);
  const pins = keep?.pins ?? memoryPins();
  const counter = keep?.counter ?? memorySeq();
  const rejects: string[] = [];
  const changes: string[] = [];
  const clock = keep?.clock ?? { t: 1_000_000 };
  const origins: Client["origins"] = [];
  const refused: Client["refused"] = [];
  const dropped: Client["dropped"] = [];
  const sync = createSheetSync(bus, {
    sheets, copies, identity: async () => id, pins, counter, now: () => clock.t,
    onReject: (r) => rejects.push(r), onChange: (w) => changes.push(w),
    onOrigins: (x) => origins.push(x), onRefused: (x) => refused.push(x), onDropped: (x) => dropped.push(x),
  });
  await sync.start();
  const c = { bus, sync, sheets, copies, rejects, changes, clock, pair, id, pins, counter, origins, refused, dropped } as Client & { pair: CryptoKeyPair; id: RoomIdentity; pins: PinStore };
  return c;
}

/** Key-derivation direction from one simulated client to another (protocol v2). */
const dir = (room: string, from: { bus: { conn: Conn } }, to: { bus: { conn: Conn } }) => ({
  roomId: room,
  fromId: from.bus.conn.member.id, fromFp: (from as unknown as { id: RoomIdentity }).id.fingerprint,
  toId: to.bus.conn.member.id, toFp: (to as unknown as { id: RoomIdentity }).id.fingerprint,
});
const ident = (c: unknown) => (c as { id: RoomIdentity }).id;

/**
 * Builds a sealed message as `from` would (or a forgery, with `claimFp`), for one recipient device.
 * Without an explicit `seq`, it takes the next value of `from`'s own counter, like the engine.
 */
async function sealedMsg(room: string, from: Client, to: Client, kind: SealedKind, payload: Record<string, unknown> & { seq?: number }, claimFp?: string): Promise<SheetMessage> {
  const d = dir(room, from, to);
  const body = { ...payload, seq: payload.seq ?? (await from.counter.next(room, d.fromFp)) };
  const sealed = await seal(ident(from).privateKey, ident(to).publicJwk, d, kind, sealedAad(kind, room, d.fromId, d.fromFp, d.toId, d.toFp), body);
  return { v: 2, type: "sealed", kind, toId: d.toId, toFp: d.toFp, fromFp: claimFp ?? d.fromFp, ...sealed };
}
/** Opens a message from the log as its recipient would. */
async function openMsg(room: string, from: Client, to: Client, m: SheetMessage) {
  const d = dir(room, from, to);
  return parsePayload(m.kind, await open(ident(to).privateKey, ident(from).publicJwk, d, m.kind, sealedAad(m.kind, room, d.fromId, d.fromFp, d.toId, d.toFp), m));
}

/** Waits until every client has processed everything (messages trigger more messages). */
async function settle(...cs: Client[]) {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(cs.map((c) => c.sync.idle()));
  }
}

/** A blank stored copy to customise in retention tests. */
const blankCopy = () => newCopy("r1", "p", "P", crypto.randomUUID(), 0);

function pcSheet(room: string, name: string, extra: Partial<Sheet> = {}): Sheet {
  return { ...emptySheet(), name, roomId: room, skills: [{ name: "Luta", rating: 2 }], ...extra };
}

async function saveOwn(c: Client, sheet: Sheet) {
  const saved = await c.sheets.saveSheet(sheet);
  await c.sync.localChanged();
  return saved;
}

describe("compartilhamento de fichas (vários clientes)", () => {
  it("jogador compartilha com o mestre, cifrado; outro jogador não recebe nada legível", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    const p2 = await client(net, "r1", { id: "p2", name: "Bia", role: "PLAYER" });
    await settle(gm, p1, p2);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin Ravel", { description: "segredo" }));
    await settle(gm, p1, p2);

    const [copy] = await gm.copies.listCopies("r1");
    expect(copy?.sheet.name).toBe("Ailin Ravel");
    expect(copy?.sheet.revision).toBe(s.revision);
    expect(copy?.ownerId).toBe("p1");
    expect(copy?.ownerName).toBe("Ana");
    expect(await p2.copies.listCopies("r1")).toEqual([]); // players don't keep copies
    // Nothing on the wire in clear text.
    expect(JSON.stringify(net.log)).not.toMatch(/Ailin|segredo|Luta/);
  });

  it("ficha não compartilhada, de outra sala ou NPC nunca é enviada", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    await saveOwn(p1, pcSheet("r1", "Privada", { shareWithGm: false }));
    await saveOwn(p1, pcSheet("r2", "Outra sala"));
    await saveOwn(p1, pcSheet("r1", "Npc", { kind: "npc" }));
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    expect(net.log.filter((m) => m.kind === "share")).toEqual([]);
  });

  it("alterações seguintes vão como patch só com os campos alterados", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    net.log = [];
    await saveOwn(p1, { ...s, fatePoints: 3 });
    await settle(gm, p1);
    const patch = await openMsg("r1", p1, gm, net.log.find((m) => m.kind === "share")!);
    expect(patch).toMatchObject({ kind: "share", base: s.revision, fields: { fatePoints: 3 } });
    expect((await gm.copies.listCopies("r1"))[0]?.sheet.fatePoints).toBe(3);
  });

  it("mestre que chega depois recebe tudo; desligar o compartilhamento remove a cópia", async () => {
    const net = new Network();
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.name)).toEqual(["Ailin"]);
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false });
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
  });

  it("ficha excluída enquanto o mestre estava fora some pelo manifesto", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const a = await saveOwn(p1, pcSheet("r1", "A"));
    await saveOwn(p1, pcSheet("r1", "B"));
    await settle(gm, p1);
    gm.bus.leave();
    await settle(p1);
    p1.sheets.map.delete(a.id);
    await p1.sync.localChanged();
    const gm2 = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" }, gm);
    await settle(gm2, p1);
    expect((await gm2.copies.listCopies("r1")).map((c) => c.sheet.name)).toEqual(["B"]);
  });

  it("mestre edita: o dono aplica, marca 'modificada pelo mestre' e a cópia converge", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), trouble: "Dívida com a máfia" }));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, p1);

    const mine = (await p1.sheets.getSheet(s.id))!;
    expect(mine.trouble).toBe("Dívida com a máfia");
    expect(mine.lastEditor).toEqual({ id: "gm", name: "Mestre", role: "GM" });
    expect(mine.owner).toBeNull(); // owner/author untouched by the GM
    expect(p1.changes).toContain("own");
    const after = (await gm.copies.getCopy(copy!.key))!;
    expect(after.sheet.trouble).toBe("Dívida com a máfia");
    expect(after.sheet.revision).toBe(mine.revision);
    expect(after.fields).toEqual({});
    expect(after.inflight).toBeNull();
  });

  it("conflito: o dono mudou antes de a edição chegar → nada é sobrescrito; o mestre decide", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    // The player's change is saved but its share is lost; the GM edits the stale copy.
    net.drop = true;
    await saveOwn(p1, { ...s, highConcept: "Detetive (jogador)" });
    net.drop = false;
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), highConcept: "Detetive (mestre)" }));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, p1);

    expect((await p1.sheets.getSheet(s.id))!.highConcept).toBe("Detetive (jogador)");
    const c1 = (await gm.copies.getCopy(copy!.key))!;
    expect(c1.conflict).toBe(true);
    expect(c1.fields).toEqual({ highConcept: "Detetive (mestre)" }); // GM's change kept for the decision

    // The conflict made the GM fetch the owner's current version.
    expect(c1.sheet.highConcept).toBe("Detetive (jogador)");
    expect(copyView(c1).highConcept).toBe("Detetive (mestre)");
    // GM chooses to reapply on top of the owner's current version.
    await gm.copies.updateCopy(copy!.key, (c) => c && { ...c, conflict: false });
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, p1);
    expect((await p1.sheets.getSheet(s.id))!.highConcept).toBe("Detetive (mestre)");
  });

  it("edição feita com o dono offline é entregue quando os dois estão na sala", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    p1.bus.leave();
    await settle(gm);
    const [copy] = await gm.copies.listCopies("r1");
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), fatePoints: 5 }));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm);
    expect(net.log.some((m) => m.kind === "edit")).toBe(false); // nobody to deliver to
    const back = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" }, p1);
    await settle(gm, back);
    expect((await back.sheets.getSheet(s.id))!.fatePoints).toBe(5);
  });

  it("reenvio de edição sem resposta é idempotente (aplicada uma vez só)", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), refresh: 3 }));
    // Answer lost: owner applies, GM never hears back.
    const origSend = p1.bus.send;
    p1.bus.send = async (m) => (m.kind === "edit-result" ? undefined : origSend(m));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, p1);
    const rev = (await p1.sheets.getSheet(s.id))!.revision;
    p1.bus.send = origSend;
    gm.clock.t += EDIT_RETRY_MS + 1;
    await gm.sync.tick();
    await settle(gm, p1);
    const mine = (await p1.sheets.getSheet(s.id))!;
    expect(mine.refresh).toBe(3);
    expect(mine.revision).toBe(rev); // not applied twice
    expect((await gm.copies.getCopy(copy!.key))!.inflight).toBeNull();
  });

  it("recusa edição de quem não é mestre (papel vem do Owlbear, não da mensagem)", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    const evil = await client(net, "r1", { id: "p2", name: "Falso Mestre", role: "PLAYER" });
    await settle(gm, p1, evil);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1, evil);
    await evil.bus.send(await sealedMsg("r1", evil, p1, "edit", { editId: "e1", sheetId: s.id, base: s.revision, fields: { name: "Hackeado" } }));
    await settle(gm, p1, evil);
    expect((await p1.sheets.getSheet(s.id))!.name).toBe("Ailin");
    expect(p1.rejects.some((r) => r.includes("não é mestre"))).toBe(true);
  });

  it("recusa campos fora do conteúdo e dados inválidos vindos do mestre", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    for (const [i, fields] of [{ owner: { id: "gm", name: "x" } }, { fatePoints: -4 }, { skills: "x" }].entries()) {
      await gm.bus.send(await sealedMsg("r1", gm, p1, "edit", { editId: `bad${i}`, sheetId: s.id, base: s.revision, fields }));
    }
    await settle(gm, p1);
    const mine = (await p1.sheets.getSheet(s.id))!;
    expect(mine.revision).toBe(s.revision);
    expect(p1.rejects.filter((r) => r.startsWith("edição inválida"))).toHaveLength(3);
  });

  it("cabeçalho autenticado: mudar o tipo da mensagem em trânsito impede a abertura", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const share = net.log.find((m) => m.kind === "share")!;
    await p1.bus.send({ ...share, kind: "unshare" }); // same ciphertext, header changed: AAD/key mismatch
    await settle(gm, p1);
    expect(gm.rejects.some((r) => r.startsWith("mensagem não decifrável"))).toBe(true);
    expect((await gm.copies.listCopies("r1")).length).toBe(1);
  });

  it("salas isoladas e vários mestres recebem a ficha", async () => {
    const net = new Network();
    const gmA = await client(net, "r1", { id: "gmA", name: "A", role: "GM" });
    const gmB = await client(net, "r1", { id: "gmB", name: "B", role: "GM" });
    const gmX = await client(net, "r2", { id: "gmX", name: "X", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gmA, gmB, gmX, p1);
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gmA, gmB, gmX, p1);
    expect((await gmA.copies.listCopies("r1")).length).toBe(1);
    expect((await gmB.copies.listCopies("r1")).length).toBe(1);
    expect((await gmX.copies.listCopies("r2")).length).toBe(0);
    expect((await gmX.copies.listCopies("r1")).length).toBe(0);
  });

  it("patch perdido: o mestre pede a ficha de novo (resync) e converge", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    let s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    net.drop = true;
    s = await saveOwn(p1, { ...s, fatePoints: 1 });
    net.drop = false;
    await saveOwn(p1, { ...s, refresh: 2 });
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    expect(net.log.some((m) => m.kind === "resync")).toBe(true);
    expect(copy?.sheet.fatePoints).toBe(1);
    expect(copy?.sheet.refresh).toBe(2);
  });

  it("protocolo rejeita mensagens malformadas ou grandes demais", () => {
    expect(() => parseSheetMessage(null)).toThrow();
    const fp = "a".repeat(64);
    const ok = { v: 2, type: "sealed", kind: "unshare", toId: "p1", toFp: fp, fromFp: fp, iv: "x".repeat(16), ct: "QUJD" };
    expect(() => parseSheetMessage({ v: 2, type: "share" })).toThrow(); // old unsealed shapes are gone
    expect(() => parseSheetMessage({ ...ok, kind: "delete-all" })).toThrow(/kind/);
    expect(() => parseSheetMessage({ ...ok, toId: "../x" })).toThrow();
    expect(() => parseSheetMessage({ ...ok, toFp: "zz" })).toThrow();
    expect(() => parseSheetMessage({ ...ok, ct: "a".repeat(20000) })).toThrow();
    expect(parseSheetMessage({ ...ok, extra: 1 })).toEqual(ok);
    expect(() => parsePayload("manifest", { seq: 1, sheetIds: Array(201).fill("s") })).toThrow();
    expect(() => parsePayload("share", { seq: -1, sheetId: "s", revision: 1, base: null })).toThrow();
    // The previous protocol is refused with its own reason (never read, never silently accepted).
    expect(() => parseSheetMessage({ v: 1, type: "unshare", sheetId: "abc-1" })).toThrow(OutdatedProtocolError);
    expect(() => parseSheetMessage({ v: 3, type: "unshare", sheetId: "abc-1" })).toThrow(/versão desconhecida/);
  });

  it("categoria escolhida pelo mestre sobrevive a atualizações e reconexões; dono e jogador intactos", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    let s = await saveOwn(p1, pcSheet("r1", "Ailin Ravel", { source: { kind: "pdf", fileName: "ficha-exemplo.pdf" } }));
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");

    // Organizing is local to the GM: nothing goes to the network, the player's sheet is untouched.
    const before = net.log.length;
    const playerBefore = structuredClone(await p1.sheets.getSheet(s.id));
    let camp = addCategory(defaultCampaign(), "Antagonistas", null, "ant");
    camp = placeItem(camp, copy!.key, "ant");
    expect(categoryOf(camp, copy!.key, "pc")).toBe("ant");
    expect(net.log.length).toBe(before);
    expect(await p1.sheets.getSheet(s.id)).toEqual(playerBefore);

    // The player keeps editing: content updates reach the copy under the same key.
    s = await saveOwn(p1, { ...s, highConcept: "Detetive" });
    await settle(gm, p1);
    // GM reconnects (new connection) and receives everything again: same key, same category.
    gm.bus.leave();
    const gm2 = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" }, gm);
    await settle(gm2, p1);
    const [after] = await gm2.copies.listCopies("r1");
    expect(after?.key).toBe(copy!.key);
    expect(after?.sheet.highConcept).toBe("Detetive");
    expect(after?.ownerId).toBe("p1");
    expect(after?.sheet.owner).toEqual({ id: "p1", name: "Ana" });
    expect(categoryOf(camp, after!.key, "pc")).toBe("ant");
    expect(categoryOf(camp, after!.key, "pc")).not.toBe(PLAYERS);
  });

  it("ficha longa com dois mestres: uma mensagem por mestre, os dois recebem (regressão da auditoria)", async () => {
    const net = new Network();
    const gm1 = await client(net, "r1", { id: "gm1", name: "A", role: "GM" });
    const gm2 = await client(net, "r1", { id: "gm2", name: "B", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm1, gm2, p1);
    const long = pcSheet("r1", "Ailin", {
      description: "d".repeat(3000), extras: "e".repeat(1000),
      stunts: Array.from({ length: 5 }, (_, i) => ({ name: `F${i}`, text: "x".repeat(400) })),
    });
    expect(sheetFitsShare(long)).toBe(true);
    await saveOwn(p1, long);
    await settle(gm1, gm2, p1);
    expect((await gm1.copies.listCopies("r1"))[0]?.sheet.description).toHaveLength(3000);
    expect((await gm2.copies.listCopies("r1"))[0]?.sheet.description).toHaveLength(3000);
    const shares = net.log.filter((m) => m.kind === "share");
    expect(new Set(shares.map((m) => m.toFp)).size).toBe(2); // one message per GM device
    expect(shares.every((m) => JSON.stringify(m).length <= MAX_SHEET_MESSAGE_CHARS)).toBe(true);
  });

  it("ficha grande demais: nada é enviado, nada quebra, e volta a ser enviada quando encolhe", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const huge = pcSheet("r1", "Ailin", { description: "d".repeat(10_000), extras: "e".repeat(5000) });
    expect(sheetFitsShare(huge)).toBe(false);
    const s = await saveOwn(p1, huge); // must not throw
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "share")).toEqual([]);
    expect(p1.rejects.some((r) => r.includes("grande demais"))).toBe(true);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    await saveOwn(p1, { ...s, description: "curta", extras: "" });
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1"))[0]?.sheet.description).toBe("curta");
  });

  it("ficha que cresce além do limite é retirada do mestre (sem cópia desatualizada em silêncio)", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toHaveLength(1);
    await saveOwn(p1, { ...s, description: "d".repeat(10_000), extras: "e".repeat(5000) });
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
  });

  it("edição do mestre grande demais: não é enviada nem reenviada em laço", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), description: "d".repeat(10_000), extras: "e".repeat(5000) }));
    await gm.sync.copyChanged(copy!.key);
    gm.clock.t += EDIT_RETRY_MS + 1;
    await gm.sync.tick();
    await settle(gm, p1);
    expect(net.log.some((m) => m.kind === "edit")).toBe(false);
    expect((await gm.copies.getCopy(copy!.key))!.inflight).toBeNull();
    expect(gm.rejects.some((r) => r.includes("grande demais"))).toBe(true);
  });

  it("o cálculo de tamanho cobre a mensagem real (acentos incluídos)", async () => {
    const pa = await identityFrom(await ecdh());
    const pb = await identityFrom(await ecdh());
    for (const text of ["ação ".repeat(500), "x".repeat(3000), "Ünïcødé — façanhas ".repeat(200)]) {
      const fields = { description: text };
      const d = { roomId: "r".repeat(40), fromId: "a".repeat(128), fromFp: pa.fingerprint, toId: "b".repeat(128), toFp: pb.fingerprint };
      const payload = { sheetId: "a".repeat(128), revision: Number.MAX_SAFE_INTEGER, base: Number.MAX_SAFE_INTEGER, fields, seq: Number.MAX_SAFE_INTEGER };
      const sealed = await seal(pa.privateKey, pb.publicJwk, d, "share", "aad", payload);
      const real = JSON.stringify({ v: 2, type: "sealed", kind: "share", toId: "b".repeat(128), toFp: pb.fingerprint, fromFp: pa.fingerprint, ...sealed }).length;
      expect(messageChars(fields)).toBeGreaterThanOrEqual(real);
      expect(messageChars(fields) - real).toBeLessThan(400); // tight: no false "too large"
    }
  });

  it("jogador promovido a mestre recebe as fichas, mesmo antes de a propria pagina saber (regressao da auditoria)", async () => {
    const net = new Network();
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    const p2 = await client(net, "r1", { id: "p2", name: "Bia", role: "PLAYER" });
    await settle(p1, p2);
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(p1, p2);
    expect(await p2.copies.listCopies("r1")).toEqual([]); // players keep no copies
    // Promotion: the owner learns first (party) and shares at once; p2's own onChange never comes.
    net.setRole(p2.bus.conn, "GM", -1);
    await settle(p1, p2);
    const [copy] = await p2.copies.listCopies("r1");
    expect(copy?.sheet.name).toBe("Ailin");
    expect(copy?.holderId).toBe("p2");
  });

  it("mestre rebaixado: as copias dele nesta sala somem; as de outra conta no mesmo navegador ficam", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    // Another GM account used this same browser earlier: its copy must survive.
    const other = { ...blankCopy(), key: "r1/px/other", ownerId: "px", holderId: "other-gm", receivedAt: gm.clock.t };
    await gm.copies.updateCopy(other.key, () => other);
    expect(await gm.copies.listCopies("r1")).toHaveLength(2);
    net.setRole(gm.bus.conn, "PLAYER");
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1")).map((c) => c.holderId)).toEqual(["other-gm"]);
    expect(gm.changes).toContain("copies");
    // Promoted again: the owner shares again from scratch.
    net.setRole(gm.bus.conn, "GM");
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1")).filter((c) => c.holderId === "gm")).toHaveLength(1);
  });

  it("retencao: copia sem encontro com o dono ha mais de 60 dias some ao abrir; recente fica", async () => {
    const net = new Network();
    const copies = memoryCopies();
    const old = { ...blankCopy(), key: "r9/p/old", roomId: "r9", holderId: "gm", receivedAt: 1_000_000 - COPY_TTL_MS - 1 };
    const fresh = { ...blankCopy(), key: "r9/p/new", roomId: "r9", holderId: "gm", receivedAt: 1_000_000 - 1000 };
    await copies.updateCopy(old.key, () => old);
    await copies.updateCopy(fresh.key, () => fresh);
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" }, { copies });
    await settle(gm);
    expect((await copies.listAll()).map((c) => c.key)).toEqual(["r9/p/new"]);
  });

  it("limite de copias por jogador: excedentes sao recusadas sem apagar as existentes", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    for (let i = 0; i < MAX_COPIES_PER_OWNER + 3; i++) await p1.sheets.saveSheet(pcSheet("r1", "F" + i));
    await p1.sync.localChanged();
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toHaveLength(MAX_COPIES_PER_OWNER);
    expect(gm.rejects.some((r) => r.includes("limite de c"))).toBe(true);
  });

  it("troca de sala: cada pagina pertence a uma sala; dados e compartilhamento nao atravessam", async () => {
    const net = new Network();
    // Same browser storage, two pages (Owlbear loads a new page per room: obrref in the frame URL).
    const sheets = memorySheets();
    const gmA = await client(net, "rA", { id: "gm", name: "Mestre", role: "GM" });
    const pA = await client(net, "rA", { id: "p1", name: "Ana", role: "PLAYER" }, { sheets });
    await saveOwn(pA, pcSheet("rA", "Na sala A"));
    await settle(gmA, pA);
    pA.bus.leave();
    const gmB = await client(net, "rB", { id: "gm2", name: "Outro", role: "GM" });
    const pB = await client(net, "rB", { id: "p1", name: "Ana", role: "PLAYER" }, { sheets });
    await pB.sync.localChanged();
    await settle(gmB, pB);
    expect((await gmA.copies.listCopies("rA")).map((c) => c.sheet.name)).toEqual(["Na sala A"]);
    expect(await gmB.copies.listCopies("rB")).toEqual([]); // the room-A sheet never reaches room B
    expect(net.log.filter((m) => m.kind === "share")).toHaveLength(1);
  });

  it("jogador não apaga nem confirma a ficha de OUTRO jogador (manifesto e resultado forjados)", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    const evil = await client(net, "r1", { id: "p2", name: "Outro", role: "PLAYER" });
    await settle(gm, p1, evil);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1, evil);
    const [copy] = await gm.copies.listCopies("r1");
    // Another player, with its OWN valid key: empty manifest, unshare of Ana's sheet id, fake result.
    await gm.copies.updateCopy(copy!.key, (c) => c && { ...c, inflight: { editId: "e-1", base: s.revision, fields: {}, at: gm.clock.t } });
    await evil.bus.send(await sealedMsg("r1", evil, gm, "manifest", { sheetIds: [] }));
    await evil.bus.send(await sealedMsg("r1", evil, gm, "unshare", { sheetId: s.id }));
    await evil.bus.send(await sealedMsg("r1", evil, gm, "edit-result", { editId: "e-1", sheetId: s.id, ok: true, revision: 99 }));
    await settle(gm, p1, evil);
    const after = (await gm.copies.getCopy(copy!.key))!;
    expect(after.sheet.name).toBe("Ailin");
    expect(after.inflight?.editId).toBe("e-1"); // only Ana can answer for Ana's sheet
  });

  it("chave do mestre mudou: o jogador interrompe o envio, avisa, e só retoma depois de confirmar", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s1 = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    // The GM comes back with ANOTHER key (another browser, cleared data… or an impostor).
    gm.bus.leave();
    const gm2 = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" }, { copies: gm.copies });
    await settle(gm2, p1);
    expect(p1.sync.peers().blocked).toEqual([{ id: "gm", name: "Mestre", reason: "pending" }]);
    net.log = [];
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s1.id))!, fatePoints: 3 });
    await settle(gm2, p1);
    expect(net.log.filter((m) => m.kind === "share")).toEqual([]); // nothing sent to the unconfirmed key
    const pin = await p1.pins.get("r1/gm");
    expect(pin?.history.map((h) => h.event)).toEqual(["first-seen", "pending"]); // auditable
    expect(pin?.pending.map((k) => k.fingerprint)).toEqual([ident(gm2).fingerprint]);
    // Reconnecting again with the same NEW key does not confirm it by itself.
    gm2.bus.leave();
    const gm3 = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" }, { copies: gm.copies, pair: (gm2 as unknown as { pair: CryptoKeyPair }).pair });
    await settle(gm3, p1);
    expect(p1.sync.peers().blocked.map((x) => x.id)).toEqual(["gm"]);
    // The player verifies and confirms: sharing resumes, the confirmation is recorded.
    expect(await decide(p1.pins, "r1", "gm", ident(gm3).fingerprint, "add", p1.clock.t)).toBe(true);
    await p1.sync.trustChanged();
    await settle(gm3, p1);
    expect(p1.sync.peers().blocked).toEqual([]);
    expect((await gm3.copies.listCopies("r1"))[0]?.sheet.fatePoints).toBe(3);
    expect((await p1.pins.get("r1/gm"))?.history.map((h) => h.event)).toEqual(["first-seen", "pending", "added"]);
  });

  it("reconexão com a MESMA chave continua confiável (sem aviso)", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    gm.bus.leave();
    const back = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" }, gm);
    await settle(back, p1);
    expect(p1.sync.peers().blocked).toEqual([]);
    expect((await p1.pins.get("r1/gm"))?.history.map((h) => h.event)).toEqual(["first-seen"]);
  });

  it("participante na versão antiga (v1): é avisado, nada é enviado a ele e a mensagem dele é recusada", async () => {
    const net = new Network();
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    const old = await client(net, "r1", { id: "gm-old", name: "Mestre antigo", role: "GM" });
    // Simulate a not-updated extension: only the old global key in the metadata.
    old.bus.conn.member.metadata = { [PUBKEY_KEY]: ident(old).publicJwk };
    net.notifyParty("r1");
    await settle(p1, old);
    expect(p1.sync.peers().outdated).toEqual([{ id: "gm-old", name: "Mestre antigo" }]);
    net.log = [];
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(p1, old);
    expect(net.log.filter((m) => m.kind === "share")).toEqual([]);
    await p1.sync.receive({ v: 1, type: "unshare", sheetId: "x" }, old.bus.conn.member.connectionId);
    expect(p1.rejects.some((r) => r.includes("versão antiga"))).toBe(true);
  });

  it("mensagem capturada e reenviada (mesmo IV) é descartada pelo mestre", async () => {
    const net = new Network();
    const gm = await client(net, "r1", { id: "gm", name: "Mestre", role: "GM" });
    const p1 = await client(net, "r1", { id: "p1", name: "Ana", role: "PLAYER" });
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const captured = net.log.find((m) => m.kind === "share")!;
    await saveOwn(p1, { ...s, description: "nova" });
    await settle(gm, p1);
    await p1.bus.send(captured); // replay of the old full share
    await settle(gm, p1);
    expect(gm.rejects.some((r) => r.includes("sequência já vista"))).toBe(true);
    expect((await gm.copies.listCopies("r1"))[0]?.sheet.description).toBe("nova"); // not rolled back
  });

});


// Multi-device (v2): one Owlbear account, several browsers (one key each). Each simulated client
// below is a separate browser: its own sheets, copies, pins and key pair.
const ANA = { id: "p1", name: "Ana", role: "PLAYER" } as const;
const GM = { id: "gm", name: "Mestre", role: "GM" } as const;
const fpOf = (c: Client) => ident(c).fingerprint;
const connOf = (c: Client) => c.bus.conn.member.connectionId;
/** The user of `c` confirms every pending device it sees in `room` ("Adicionar"). */
async function trustAll(c: Client, room = "r1") {
  for (const p of await c.pins.list(room)) for (const k of p.pending) await decide(c.pins, room, p.playerId, k.fingerprint, "add", c.clock.t);
  await c.sync.trustChanged();
}
const copiesFrom = async (gm: Client, dev: Client) => (await gm.copies.listCopies("r1")).filter((c) => c.sourceFp === fpOf(dev));
/** A GM, then Ana on device A with one shared sheet, then Ana on device B with another. */
async function anaTwoDevices(trustB = true) {
  const net = new Network();
  const gm = await client(net, "r1", GM);
  const a = await client(net, "r1", ANA);
  await settle(gm, a);
  const sa = await saveOwn(a, pcSheet("r1", "Ailin (A)"));
  await settle(gm, a);
  const b = await client(net, "r1", ANA);
  await settle(gm, a, b);
  const sb = await saveOwn(b, pcSheet("r1", "Bruna (B)"));
  await settle(gm, a, b);
  if (trustB) {
    await trustAll(gm);
    await settle(gm, a, b);
  }
  return { net, gm, a, b, sa, sb };
}

describe("vários dispositivos da mesma conta (v2)", () => {
  it("1. dois dispositivos legítimos da mesma conta: o mestre recebe as fichas dos dois, cada cópia com a sua origem", async () => {
    const { gm, a, b, sa, sb } = await anaTwoDevices();
    expect((await copiesFrom(gm, a)).map((c) => c.sheet.id)).toEqual([sa.id]);
    expect((await copiesFrom(gm, b)).map((c) => c.sheet.id)).toEqual([sb.id]);
    expect(gm.sync.peers().blocked).toEqual([]);
    // Both keep working afterwards.
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, fatePoints: 4 });
    await saveOwn(b, { ...(await b.sheets.getSheet(sb.id))!, fatePoints: 1 });
    await settle(gm, a, b);
    expect((await copiesFrom(gm, a))[0]!.sheet.fatePoints).toBe(4);
    expect((await copiesFrom(gm, b))[0]!.sheet.fatePoints).toBe(1);
  });

  it("2. mensagem endereçada ao dispositivo A é ignorada pelo dispositivo B", async () => {
    const net = new Network();
    const g1 = await client(net, "r1", GM);
    const g2 = await client(net, "r1", GM); // the same GM on a second browser
    const p1 = await client(net, "r1", ANA);
    await trustAll(p1); // Ana confirms the GM's second device
    await settle(g1, g2, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(g1, g2, p1);
    const shares = net.log.filter((m) => m.kind === "share");
    expect(shares.map((m) => m.toFp).sort()).toEqual([fpOf(g1), fpOf(g2)].sort()); // one per device, each its own
    // An unshare sealed for G1 reaches G2 too (broadcast): G2 does not open it or act on it.
    const forG1 = await sealedMsg("r1", p1, g1, "unshare", { sheetId: s.id });
    const before = g2.rejects.length;
    await g2.sync.receive(forG1, connOf(p1));
    expect(await g2.copies.listCopies("r1")).toHaveLength(1);
    expect(g2.rejects.length).toBe(before); // silently ignored: not addressed to it
    await g1.sync.receive(forG1, connOf(p1));
    expect(await g1.copies.listCopies("r1")).toHaveLength(0);
  });

  it("3. chave nova fica pendente: nada sai para ela nem é aceito dela sem autorização", async () => {
    const { net, gm, a, b, sa } = await anaTwoDevices(false);
    expect(gm.sync.peers().blocked).toEqual([{ id: "p1", name: "Ana", reason: "pending" }]);
    expect((await gm.pins.get("r1/p1"))!.pending.map((k) => k.fingerprint)).toEqual([fpOf(b)]);
    expect(await copiesFrom(gm, b)).toEqual([]); // B's share was refused
    expect(gm.rejects.some((r) => r.includes("não confiável"))).toBe(true);
    // The GM edits A's copy: goes to A only, never to the pending B.
    const [copy] = await copiesFrom(gm, a);
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), refresh: 2 }));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, a, b);
    expect(net.log.some((m) => m.toFp === fpOf(b) && m.fromFp === fpOf(gm))).toBe(false);
    expect((await a.sheets.getSheet(sa.id))!.refresh).toBe(2);
    // The other way round: a pending GM device gets nothing from a player.
    const g2 = await client(net, "r1", GM);
    await settle(gm, a, b, g2);
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, fatePoints: 7 });
    await settle(gm, a, b, g2);
    expect(net.log.some((m) => m.toFp === fpOf(g2))).toBe(false);
    expect(a.sync.peers().blocked).toContainEqual({ id: "gm", name: "Mestre", reason: "pending" });
  });

  it("4. adicionar um dispositivo não revoga os outros", async () => {
    const { gm, a, b } = await anaTwoDevices();
    const pin = (await gm.pins.get("r1/p1"))!;
    expect(pin.keys.map((k) => [k.fingerprint, k.status])).toEqual([[fpOf(a), "trusted"], [fpOf(b), "trusted"]]);
    expect(pin.pending).toEqual([]);
    expect(pin.history.map((h) => h.event)).toEqual(["first-seen", "pending", "added"]);
  });

  it("5. substituir: os dispositivos antigos ficam revogados, só o novo continua", async () => {
    const { gm, a, b, sa } = await anaTwoDevices(false);
    expect(await decide(gm.pins, "r1", "p1", fpOf(b), "replace", gm.clock.t)).toBe(true);
    await gm.sync.trustChanged();
    await settle(gm, a, b);
    const pin = (await gm.pins.get("r1/p1"))!;
    expect(pin.keys.map((k) => [k.fingerprint, k.status])).toEqual([[fpOf(a), "revoked"], [fpOf(b), "trusted"]]);
    expect(pin.history.at(-1)).toMatchObject({ event: "replaced", fingerprint: fpOf(b), previous: [fpOf(a)] });
    expect(await copiesFrom(gm, b)).toHaveLength(1); // B re-sent its sheets after the "hello"
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, fatePoints: 9 });
    await settle(gm, a, b);
    expect((await copiesFrom(gm, a))[0]!.sheet.fatePoints).not.toBe(9); // A is no longer heard
  });

  it("6. recusar uma chave pendente e revogar uma confiável", async () => {
    const { gm, a, b } = await anaTwoDevices(false);
    expect(await decide(gm.pins, "r1", "p1", fpOf(b), "reject", gm.clock.t)).toBe(true);
    expect(await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t)).toBe(true);
    await gm.sync.trustChanged();
    await settle(gm, a, b);
    const pin = (await gm.pins.get("r1/p1"))!;
    expect(pin.keys.map((k) => k.status)).toEqual(["revoked", "revoked"]);
    expect(pin.pending).toEqual([]);
    expect(pin.history.map((h) => h.event)).toEqual(["first-seen", "pending", "rejected", "revoked"]);
    expect(gm.sync.peers().blocked.map((x) => x.reason)).toEqual(["revoked", "revoked"]);
    // A decision that does not apply changes nothing.
    expect(await decide(gm.pins, "r1", "p1", fpOf(b), "add", gm.clock.t)).toBe(false);
  });

  it("7. dispositivo revogado que reconecta continua revogado", async () => {
    const { net, gm, a } = await anaTwoDevices();
    await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    a.bus.leave();
    for (let i = 0; i < 2; i++) {
      const back = await client(net, "r1", ANA, a); // same browser, same key
      await settle(gm, back);
      expect((await gm.pins.get("r1/p1"))!.keys.find((k) => k.fingerprint === fpOf(a))!.status).toBe("revoked");
      expect(gm.sync.peers().blocked).toContainEqual({ id: "p1", name: "Ana", reason: "revoked" });
      back.bus.leave();
    }
  });

  it("8. restaurar só por ação explícita: o dispositivo volta a trocar fichas", async () => {
    const { gm, a, sa } = await anaTwoDevices();
    await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, fatePoints: 6 });
    await settle(gm, a);
    expect((await copiesFrom(gm, a))[0]!.sheet.fatePoints).not.toBe(6);
    expect(await decide(gm.pins, "r1", "p1", fpOf(a), "restore", gm.clock.t)).toBe(true);
    await gm.sync.trustChanged();
    await settle(gm, a);
    expect((await copiesFrom(gm, a))[0]!.sheet.fatePoints).toBe(6); // caught up after the "hello"
    const k = (await gm.pins.get("r1/p1"))!.keys.find((x) => x.fingerprint === fpOf(a))!;
    expect(k).toMatchObject({ status: "trusted", revokedAt: null, confirmedAt: gm.clock.t });
    expect((await gm.pins.get("r1/p1"))!.history.at(-1)!.event).toBe("restored");
  });

  it("9. revogação bloqueia mensagens novas (mesmo bem cifradas) e nada é enviado ao revogado", async () => {
    const { net, gm, a, sa } = await anaTwoDevices();
    const [copy] = await copiesFrom(gm, a);
    await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    const valid = await sealedMsg("r1", a, gm, "unshare", { sheetId: sa.id });
    await a.bus.send(valid);
    await settle(gm, a);
    expect(gm.rejects.some((r) => r.includes("não confiável"))).toBe(true);
    expect(await copiesFrom(gm, a)).toHaveLength(1);
    net.log = [];
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), refresh: 5 }));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, a);
    expect(net.log.filter((m) => m.fromFp === fpOf(gm))).toEqual([]); // the edit waits
    expect((await gm.copies.getCopy(copy!.key))!.fields).toEqual({ refresh: 5 }); // and is kept
  });

  it("10. mensagens de controle forjadas sem chave válida são recusadas (a identidade do Owlbear não basta)", async () => {
    const { net, gm, a, b, sa } = await anaTwoDevices(false);
    // B is Ana's account (same Owlbear id) but its key is pending: manifest/unshare/edit-result refused.
    const [copy] = await copiesFrom(gm, a);
    await gm.copies.updateCopy(copy!.key, (c) => c && { ...c, inflight: { editId: "e-1", base: sa.revision, fields: {}, at: gm.clock.t } });
    await b.bus.send(await sealedMsg("r1", b, gm, "manifest", { sheetIds: [] }));
    await b.bus.send(await sealedMsg("r1", b, gm, "unshare", { sheetId: sa.id }));
    await b.bus.send(await sealedMsg("r1", b, gm, "edit-result", { editId: "e-1", sheetId: sa.id, ok: true, revision: 99 }));
    // B claiming to be A (A's fingerprint in the header).
    await b.bus.send(await sealedMsg("r1", b, gm, "manifest", { sheetIds: [] }, fpOf(a)));
    // An outsider with a key nobody knows, posing as Ana's device A.
    const x = await client(net, "r1", { id: "p9", name: "Ana", role: "PLAYER" });
    await x.bus.send(await sealedMsg("r1", x, gm, "unshare", { sheetId: sa.id }, fpOf(a)));
    // Garbage that only looks like a control message.
    await b.bus.send({ v: 2, type: "sealed", kind: "manifest", toId: "gm", toFp: fpOf(gm), fromFp: fpOf(a), iv: "A".repeat(16), ct: "QUJDREVG" });
    await settle(gm, a, b, x);
    const left = (await gm.copies.getCopy(copy!.key))!;
    expect(left.inflight?.editId).toBe("e-1");
    expect(left.sheet.revision).toBe(sa.revision);
    expect(gm.rejects.filter((r) => r.includes("não confiável")).length).toBeGreaterThanOrEqual(5);
  });

  it("11. reenvio de mensagem antiga é recusado, mesmo depois de o mestre recarregar a página", async () => {
    const { net, gm, a, sa } = await anaTwoDevices();
    const captured = net.log.filter((m) => m.kind === "share" && m.toFp === fpOf(gm) && m.fromFp === fpOf(a)).at(0)!;
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, description: "nova" });
    await settle(gm, a);
    gm.bus.leave();
    const gm2 = await client(net, "r1", GM, gm); // reload: fresh in-memory guard, same stored pins
    await settle(gm2, a);
    await a.bus.send(captured);
    await settle(gm2, a);
    expect(gm2.rejects.some((r) => r.includes("sequência já vista"))).toBe(true);
    expect((await copiesFrom(gm2, a))[0]!.sheet.description).toBe("nova");
  });

  it("12. manifesto do dispositivo B preserva as cópias vindas do A", async () => {
    const { net, gm, a, b, sa, sb } = await anaTwoDevices();
    b.sheets.map.delete(sb.id); // B stops sharing everything (its manifest becomes empty)
    await b.sync.localChanged();
    await settle(gm, a, b);
    expect(await copiesFrom(gm, b)).toEqual([]);
    expect((await copiesFrom(gm, a)).map((c) => c.sheet.id)).toEqual([sa.id]);
    // B re-greets (reconnects) with an empty manifest: A's copy still stays.
    b.bus.leave();
    const b2 = await client(net, "r1", ANA, b);
    await settle(gm, a, b2);
    expect((await copiesFrom(gm, a)).map((c) => c.sheet.id)).toEqual([sa.id]);
  });

  it("13. unshare do dispositivo B (mesmo id de ficha) preserva a cópia vinda do A", async () => {
    const { gm, a, b, sa } = await anaTwoDevices();
    // B holds a sheet with the SAME id (restored from a backup): its share is refused, and its
    // unshare cannot remove A's copy.
    await saveOwn(b, { ...pcSheet("r1", "Ailin (cópia B)"), id: sa.id });
    await settle(gm, a, b);
    expect(gm.rejects.some((r) => r.includes("outro dispositivo"))).toBe(true);
    b.sheets.map.delete(sa.id);
    await b.sync.localChanged();
    await settle(gm, a, b);
    const [copy] = await copiesFrom(gm, a);
    expect(copy?.sheet.name).toBe("Ailin (A)");
  });

  it("13b. depois de substituir o dispositivo antigo, o novo assume a mesma ficha (backup restaurado); a alteração pendente do mestre vai para ele", async () => {
    const { net, gm, a, b, sa } = await anaTwoDevices();
    const [copy] = await copiesFrom(gm, a);
    a.bus.leave(); // old laptop gone; the GM had a change waiting for it
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), trouble: "Pendente" }));
    await gm.sync.copyChanged(copy!.key);
    await saveOwn(b, { ...(await a.sheets.getSheet(sa.id))!, revision: 0, name: "Ailin (restaurado)" });
    await settle(gm, b);
    expect((await gm.copies.getCopy(copy!.key))!.sourceFp).toBe(fpOf(a)); // A still trusted: refused
    await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    b.bus.leave();
    const b2 = await client(net, "r1", ANA, b); // B's next greeting carries the full sheet
    await settle(gm, b2);
    const now = (await gm.copies.getCopy(copy!.key))!;
    expect(now.sourceFp).toBe(fpOf(b));
    expect(now.sheet.name).toBe("Ailin (restaurado)");
    expect((await b2.sheets.getSheet(sa.id))!.trouble).toBe("Pendente"); // delivered to the new origin
  });

  it("dispositivos da própria conta não geram registro de confiança nem aviso", async () => {
    const { a, b } = await anaTwoDevices();
    expect(await a.pins.get("r1/p1")).toBeUndefined();
    expect(await b.pins.get("r1/p1")).toBeUndefined();
    expect(a.sync.peers().blocked).toEqual([]);
  });

  it("14. edição do mestre vai só para o dispositivo de origem da cópia", async () => {
    const { net, gm, a, b, sa } = await anaTwoDevices();
    const [copy] = await copiesFrom(gm, a);
    net.log = [];
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), trouble: "Dívida" }));
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, a, b);
    expect(net.log.filter((m) => m.kind === "edit").map((m) => m.toFp)).toEqual([fpOf(a)]);
    expect((await a.sheets.getSheet(sa.id))!.trouble).toBe("Dívida");
    expect(await b.sheets.getSheet(sa.id)).toBeUndefined();
    expect((await gm.copies.getCopy(copy!.key))!.inflight).toBeNull(); // A's result accepted
  });

  it("15. com a origem offline a edição espera (nunca vai a outro dispositivo) e é entregue na volta", async () => {
    const { net, gm, a, b, sa } = await anaTwoDevices();
    const [copy] = await copiesFrom(gm, a);
    a.bus.leave();
    await settle(gm, b);
    net.log = [];
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), fatePoints: 8 }));
    await gm.sync.copyChanged(copy!.key);
    gm.clock.t += EDIT_RETRY_MS + 1;
    await gm.sync.tick();
    await settle(gm, b);
    expect(net.log.filter((m) => m.kind === "edit")).toEqual([]); // B is online, but it is not the origin
    expect((await gm.copies.getCopy(copy!.key))!.fields).toEqual({ fatePoints: 8 });
    const a2 = await client(net, "r1", ANA, a);
    await settle(gm, a2, b);
    expect((await a2.sheets.getSheet(sa.id))!.fatePoints).toBe(8);
    expect(net.log.filter((m) => m.kind === "edit").map((m) => m.toFp)).toEqual([fpOf(a)]);
  });

  it("16. dois mestres editando ao mesmo tempo: uma edição entra, a outra vira conflito sem perda", async () => {
    const net = new Network();
    const g1 = await client(net, "r1", { id: "gm1", name: "Mestre 1", role: "GM" });
    const g2 = await client(net, "r1", { id: "gm2", name: "Mestre 2", role: "GM" });
    const p1 = await client(net, "r1", ANA);
    await settle(g1, g2, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(g1, g2, p1);
    const [c1] = await g1.copies.listCopies("r1");
    const [c2] = await g2.copies.listCopies("r1");
    await g1.copies.updateCopy(c1!.key, (c) => c && withDraft(c, { ...copyView(c), highConcept: "Versão do mestre 1" }));
    await g2.copies.updateCopy(c2!.key, (c) => c && withDraft(c, { ...copyView(c), highConcept: "Versão do mestre 2" }));
    await Promise.all([g1.sync.copyChanged(c1!.key), g2.sync.copyChanged(c2!.key)]);
    await settle(g1, g2, p1);
    const final = (await p1.sheets.getSheet(s.id))!;
    expect(final.revision).toBe(s.revision + 1); // exactly one applied
    const after = [(await g1.copies.getCopy(c1!.key))!, (await g2.copies.getCopy(c2!.key))!];
    const loser = after.find((c) => c.conflict)!;
    expect(loser).toBeDefined();
    expect(after.filter((c) => c.conflict)).toHaveLength(1);
    expect(loser.fields.highConcept).not.toBe(final.highConcept); // the losing change is kept for a decision
    expect(after.every((c) => c.sheet.highConcept === final.highConcept)).toBe(true); // both converge on the owner's
  });

  it("18. cópias antigas sem sourceFp: nunca apagadas por manifesto, sem origem presumida, esperam um envio completo", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    // As stored before multi-device: no origin; plus a GM change not yet sent.
    await gm.copies.updateCopy(copy!.key, (c) => {
      if (!c) return c;
      const { sourceFp: _drop, ...old } = c;
      return withDraft(old, { ...copyView(old), refresh: 4 });
    });
    net.log = [];
    await gm.sync.copyChanged(copy!.key);
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "edit")).toEqual([]); // origin unknown: the edit waits
    await p1.bus.send(await sealedMsg("r1", p1, gm, "manifest", { sheetIds: [] }));
    await p1.bus.send(await sealedMsg("r1", p1, gm, "unshare", { sheetId: s.id }));
    await settle(gm, p1);
    expect(await gm.copies.getCopy(copy!.key)).toBeDefined(); // never deleted by a manifest/unshare
    // A patch cannot apply to a copy of unknown origin: the GM asks for the full sheet.
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, fatePoints: 2 });
    await settle(gm, p1);
    expect(net.log.some((m) => m.kind === "resync")).toBe(true);
    const fixed = (await gm.copies.getCopy(copy!.key))!;
    expect(fixed.sourceFp).toBe(fpOf(p1));
    expect(fixed.sheet.fatePoints).toBe(2);
    // The GM's pending change survived the full share and went to the now-known origin.
    expect(net.log.filter((m) => m.kind === "edit").map((m) => m.toFp)).toEqual([fpOf(p1)]);
    expect((await p1.sheets.getSheet(s.id))!.refresh).toBe(4);
    expect(fixed.fields).toEqual({});
  });

  it("20. troca de sala e reconexões: confiança é por sala; reconectar com a mesma chave segue confiável", async () => {
    const { net, gm, a, sa } = await anaTwoDevices();
    // Reconnecting the GM (same browser) several times: no new trust events, sheets converge.
    let g = gm;
    for (let i = 0; i < 3; i++) {
      g.bus.leave();
      g = await client(net, "r1", GM, g);
      await settle(g, a);
    }
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, fatePoints: 3 });
    await settle(g, a);
    expect((await copiesFrom(g, a))[0]!.sheet.fatePoints).toBe(3);
    expect((await a.pins.get("r1/gm"))!.history.map((h) => h.event)).toEqual(["first-seen"]);
    // A revocation in r1 says nothing about r2 (each room has its own record and its own keys).
    await decide(g.pins, "r1", "p1", fpOf(a), "revoke", g.clock.t);
    const r1Copies = (await g.copies.listCopies("r1")).map((c) => c.sheet.id).sort();
    expect(r1Copies).toContain(sa.id);
    const g2 = await client(net, "r2", GM, { pins: g.pins, copies: g.copies });
    const a2 = await client(net, "r2", ANA, { pins: a.pins, sheets: a.sheets });
    await settle(g2, a2);
    const s2 = await saveOwn(a2, pcSheet("r2", "Ailin em r2"));
    await settle(g2, a2);
    expect((await g2.copies.listCopies("r2")).map((c) => c.sheet.id)).toEqual([s2.id]);
    expect((await g.pins.get("r1/p1"))!.keys.find((k) => k.fingerprint === fpOf(a))!.status).toBe("revoked");
    expect((await g2.copies.listCopies("r1")).map((c) => c.sheet.id).sort()).toEqual(r1Copies); // r1 untouched by r2
    expect(net.log.filter((m) => m.kind === "share" && m.toFp === fpOf(g2)).every((m) => m.fromFp === fpOf(a2))).toBe(true);
  });
});

describe("contador anti-replay no fluxo real (relógio não importa)", () => {
  /** The `seq` values of messages from `from` to `to`, decrypted as the recipient would. */
  const seqs = async (net: Network, from: Client, to: Client) =>
    Promise.all(net.log.filter((m) => m.fromFp === fpOf(from) && m.toFp === fpOf(to)).map(async (m) => (await openMsg("r1", from, to, m)).seq));
  async function pair() {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm, p1);
    return { net, gm, p1 };
  }

  it("2. várias mensagens no mesmo milissegundo: valores distintos, todas aceitas", async () => {
    const { net, gm, p1 } = await pair();
    for (let i = 0; i < 5; i++) await saveOwn(p1, pcSheet("r1", `Ficha ${i}`)); // the clock never moves
    await settle(gm, p1);
    const got = await seqs(net, p1, gm);
    expect(new Set(got).size).toBe(got.length);
    expect(await gm.copies.listCopies("r1")).toHaveLength(5);
    expect(gm.rejects).toEqual([]);
  });

  it("3/4/5. relógio adiantado, atrasado e alterado depois de recarregar: nada é recusado", async () => {
    const { net, gm, p1 } = await pair();
    p1.clock.t = 4_102_444_800_000; // year 2100
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    p1.clock.t = 1_000_000; // fixed back
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, fatePoints: 1 });
    await settle(gm, p1);
    p1.bus.leave();
    p1.clock.t = 0; // reload with the clock way behind
    const back = await client(net, "r1", ANA, p1);
    await settle(gm, back);
    await saveOwn(back, { ...(await back.sheets.getSheet(s.id))!, fatePoints: 2 });
    await settle(gm, back);
    expect((await gm.copies.listCopies("r1"))[0]!.sheet.fatePoints).toBe(2);
    expect(gm.rejects).toEqual([]);
    const got = await seqs(net, p1, gm);
    expect(got).toEqual([...got].sort((a, b) => a - b)); // the counter just kept going
    expect(new Set(got).size).toBe(got.length);
  });

  it("6. mensagem repetida é recusada (também depois de o mestre recarregar)", async () => {
    const { net, gm, p1 } = await pair();
    await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const m = net.log.find((x) => x.kind === "share")!;
    await p1.bus.send(m);
    await settle(gm, p1);
    gm.bus.leave();
    const gm2 = await client(net, "r1", GM, gm);
    await settle(gm2, p1);
    await p1.bus.send(m);
    await settle(gm2, p1);
    expect(gm.rejects.some((r) => r.includes("sequência já vista"))).toBe(true);
    expect(gm2.rejects.some((r) => r.includes("sequência já vista"))).toBe(true);
  });

  it("7. 'parar de compartilhar' antigo entregue depois de um compartilhamento novo é recusado (não apaga a cópia)", async () => {
    const { net, gm, p1 } = await pair();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    net.drop = true; // the unshare is delayed in transit
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false });
    net.drop = false;
    const late = net.log.filter((m) => m.kind === "unshare").at(-1)!;
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: true, fatePoints: 4 });
    await settle(gm, p1);
    await gm.sync.receive(late, connOf(p1));
    expect((await gm.copies.listCopies("r1"))[0]?.sheet.fatePoints).toBe(4);
    expect(gm.rejects.some((r) => r.includes("sequência já vista"))).toBe(true);
  });

  it("8. mensagens legítimas fora de ordem (ex.: duas abas com a mesma chave) são aceitas", async () => {
    const { gm, p1 } = await pair();
    const first = await p1.counter.next("r1", fpOf(p1));
    const second = await p1.counter.next("r1", fpOf(p1));
    const share = (name: string, seq: number) =>
      sealedMsg("r1", p1, gm, "share", { seq, sheetId: crypto.randomUUID(), revision: 1, base: null, fields: { name } });
    await gm.sync.receive(await share("Depois", second), connOf(p1));
    await gm.sync.receive(await share("Antes", first), connOf(p1));
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.name).sort()).toEqual(["Antes", "Depois"]);
    expect(gm.rejects).toEqual([]);
  });

  it("9. reinicialização: o remetente continua o contador e o receptor lembra o que já viu", async () => {
    const { net, gm, p1 } = await pair();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const before = await seqs(net, p1, gm);
    gm.bus.leave();
    p1.bus.leave();
    const gm2 = await client(net, "r1", GM, gm);
    const p2 = await client(net, "r1", ANA, p1);
    await settle(gm2, p2);
    await saveOwn(p2, { ...(await p2.sheets.getSheet(s.id))!, fatePoints: 3 });
    await settle(gm2, p2);
    const after = (await seqs(net, p1, gm)).slice(before.length);
    expect(Math.min(...after)).toBeGreaterThan(Math.max(...before));
    expect((await gm2.copies.listCopies("r1"))[0]!.sheet.fatePoints).toBe(3);
    expect(gm2.rejects).toEqual([]);
  });

  it("10. dispositivos diferentes da mesma conta usam contadores independentes (valores iguais não colidem)", async () => {
    const { net, gm, a, b } = await anaTwoDevices();
    const sa = await seqs(net, a, gm);
    const sb = await seqs(net, b, gm);
    expect(sa).toContain(1);
    expect(sb).toContain(1);
    expect(await copiesFrom(gm, a)).toHaveLength(1);
    expect(await copiesFrom(gm, b)).toHaveLength(1);
  });

  it("11. salas diferentes: estado independente, mesmo navegador", async () => {
    const net = new Network();
    const gm1 = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm1, p1);
    await saveOwn(p1, pcSheet("r1", "Em r1"));
    await settle(gm1, p1);
    const gm2 = await client(net, "r2", GM, { pins: gm1.pins });
    const p2 = await client(net, "r2", ANA, { pins: p1.pins, counter: p1.counter, sheets: p1.sheets });
    await settle(gm2, p2);
    await saveOwn(p2, pcSheet("r2", "Em r2"));
    await settle(gm2, p2);
    expect((await gm2.copies.listCopies("r2")).map((c) => c.sheet.name)).toEqual(["Em r2"]);
    expect(gm2.rejects).toEqual([]);
    expect((await gm1.pins.get("r2/p1"))!.keys[0]!.lastSeq).toBeLessThan(10); // r2 counted from 1
  });

  it("12. falha ao gravar: no remetente nada sai; no receptor nada é aplicado e a reentrega funciona", async () => {
    const { net, gm, p1 } = await pair();
    (p1.counter as ReturnType<typeof memorySeq>).fail = true;
    const s = await p1.sheets.saveSheet(pcSheet("r1", "Ailin"));
    await expect(p1.sync.localChanged()).rejects.toThrow(/contador/); // fails closed
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "share")).toEqual([]);
    expect(p1.rejects.some((r) => r.includes("erro interno"))).toBe(true);
    (p1.counter as ReturnType<typeof memorySeq>).fail = false;
    // Receiver storage fails while the share arrives: not applied.
    const orig = gm.pins.update;
    gm.pins.update = async (k, fn) => {
      if ((await orig(k, (p) => p))?.keys.length) throw new Error("disco cheio");
      return orig(k, fn);
    };
    await p1.sync.localChanged();
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    expect(gm.rejects.some((r) => r.includes("disco cheio"))).toBe(true);
    gm.pins.update = orig;
    await p1.bus.send(net.log.filter((m) => m.kind === "share").at(-1)!); // delivered again
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1"))[0]?.sheet.id).toBe(s.id);
  });
});

// Fixes of the adversarial audit (docs/PLANO.md seção 30): M1 tombstones, A1 waiting area + hello,
// A2 recipient before rate limit, M2 atomic in-flight edit.
describe("auditoria adversarial: correções M1, A1, A2, M2", () => {
  const conn = (c: Client) => c.bus.conn.member.connectionId;
  async function duo() {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm, p1);
    return { net, gm, p1 };
  }
  const pin = async (gm: Client, dev: Client) => (await gm.pins.get("r1/p1"))!.keys.find((k) => k.fingerprint === fpOf(dev))!;

  // ---------- M1 ----------
  it("M1.1 share seguido de unshare: a cópia sai e a remoção fica registrada para a chave de origem", async () => {
    const { gm, p1 } = await duo();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false });
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    expect((await pin(gm, p1)).removed?.[s.id]).toBeGreaterThan(0);
  });

  it("M1.2 share antigo entregue depois do unshare é recusado (não ressuscita)", async () => {
    const { gm, p1 } = await duo();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const old = await sealedMsg("r1", p1, gm, "share", { sheetId: s.id, revision: s.revision + 1, base: null, fields: { name: "Ailin" } });
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false }); // unshare: higher seq
    await settle(gm, p1);
    await gm.sync.receive(old, conn(p1));
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    expect(gm.rejects.some((r) => r.includes("anterior a uma remoção"))).toBe(true);
    // Same with a manifest that no longer lists the sheet.
    const s2 = await saveOwn(p1, pcSheet("r1", "Bia"));
    await settle(gm, p1);
    const old2 = await sealedMsg("r1", p1, gm, "share", { sheetId: s2.id, revision: s2.revision + 1, base: null, fields: { name: "Bia" } });
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheetIds: [] }), conn(p1));
    await gm.sync.receive(old2, conn(p1));
    expect(await gm.copies.listCopies("r1")).toEqual([]);
  });

  it("M1.3 share NOVO depois do unshare é aceito (compartilhar de novo funciona)", async () => {
    const { gm, p1 } = await duo();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false });
    await settle(gm, p1);
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: true, fatePoints: 3 });
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1"))[0]?.sheet.fatePoints).toBe(3);
  });

  it("M1.4 dois dispositivos: a remoção de um não é comparada com o contador do outro", async () => {
    const { gm, a, b, sa } = await anaTwoDevices();
    (a.counter as ReturnType<typeof memorySeq>).map.set(`seq.v2/r1/${fpOf(a)}`, { n: 10_000 }); // A far ahead
    a.sheets.map.delete(sa.id);
    await a.sync.localChanged(); // A removes its sheet at seq ~10 001
    await settle(gm, a, b);
    expect((await pin(gm, a)).removed?.[sa.id]).toBeGreaterThan(10_000);
    // B (small counter) shares the SAME sheet id after A was revoked: accepted, B's own context.
    await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    await saveOwn(b, { ...pcSheet("r1", "Ailin em B"), id: sa.id });
    await settle(gm, a, b);
    const [c] = (await gm.copies.listCopies("r1")).filter((x) => x.sheet.id === sa.id);
    expect(c?.sourceFp).toBe(fpOf(b));
    expect((await pin(gm, b)).lastSeq).toBeLessThan(100);
  });

  it("M1.5 recarga do mestre entre a remoção e a mensagem atrasada: continua recusada", async () => {
    const { net, gm, p1 } = await duo();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const old = await sealedMsg("r1", p1, gm, "share", { sheetId: s.id, revision: 9, base: null, fields: { name: "Ailin" } });
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false });
    await settle(gm, p1);
    gm.bus.leave();
    const gm2 = await client(net, "r1", GM, gm);
    await settle(gm2, p1);
    await gm2.sync.receive(old, conn(p1));
    expect(await gm2.copies.listCopies("r1")).toEqual([]);
  });

  it("M1.6 mensagens antigas não apagam nem substituem as alterações pendentes do mestre", async () => {
    const { gm, p1 } = await duo();
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const lateUnshare = await sealedMsg("r1", p1, gm, "unshare", { sheetId: s.id });
    const lateManifest = await sealedMsg("r1", p1, gm, "manifest", { sheetIds: [] });
    const lateFull = await sealedMsg("r1", p1, gm, "share", { sheetId: s.id, revision: s.revision, base: null, fields: { name: "Velho" } });
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, fatePoints: 2 }); // newer
    await settle(gm, p1);
    const [copy] = await gm.copies.listCopies("r1");
    await gm.copies.updateCopy(copy!.key, (c) => c && withDraft(c, { ...copyView(c), trouble: "Pendente do mestre" }));
    for (const m of [lateUnshare, lateManifest, lateFull]) await gm.sync.receive(m, conn(p1));
    const after = (await gm.copies.getCopy(copy!.key))!;
    expect(after.sheet.fatePoints).toBe(2);
    expect(after.sheet.name).toBe("Ailin");
    expect(after.fields).toEqual({ trouble: "Pendente do mestre" });
  });

  // ---------- A1 ----------
  /** Ana joins while the GM's party event is held back; returns a function that releases it. */
  async function lateParty(net: Network, gm: Client, sheetsFirst = true) {
    const sheets = memorySheets();
    const s = sheetsFirst ? await sheets.saveSheet(pcSheet("r1", "Ailin")) : null;
    const held = [...gm.bus.conn.onParty];
    gm.bus.conn.onParty.clear();
    const p1 = await client(net, "r1", ANA, { sheets });
    await settle(gm, p1);
    const release = async (members?: SyncMember[]) => {
      held.forEach((cb) => gm.bus.conn.onParty.add(cb));
      if (members) held.forEach((cb) => cb(members));
      else net.notifyParty("r1");
      await settle(gm, p1);
    };
    return { p1, s, release };
  }

  it("A1.1 mensagem chega antes da atualização do grupo: processada quando o grupo atualiza, sem o jogador mexer", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const { p1, s, release } = await lateParty(net, gm);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    expect(gm.rejects).toEqual([]); // waiting, not refused
    gm.clock.t += WAIT_MS - 1000; // still in time
    await release();
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.id)).toEqual([s!.id]);
    expect(p1.rejects).toEqual([]);
  });

  it("A1.2 chave chega depois da mensagem: espera a chave e então processa", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const { p1, s, release } = await lateParty(net, gm);
    await release([{ ...structuredClone(p1.bus.conn.member), metadata: {} }]); // in the party, key not yet visible
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    net.notifyParty("r1"); // now with the key
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.id)).toEqual([s!.id]);
  });

  it("A1.3/A1.4 fila expira: nada é processado; o mestre pede uma vez (hello) e a ficha chega", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const { p1, s, release } = await lateParty(net, gm);
    gm.clock.t += WAIT_MS + 1;
    await release();
    expect(await gm.copies.listCopies("r1")).toEqual([]); // expired: never processed
    gm.clock.t += HELLO_AFTER_MS;
    await gm.sync.tick();
    await settle(gm, p1);
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.id)).toEqual([s!.id]);
  });

  it("A1.5 fila atinge o limite: quantidade por conexão e tamanho total são limitados", async () => {
    const q = new PendingByConnection<{ size: number }>(3, 10_000, 2, (x) => x.size, 100);
    for (let i = 0; i < 5; i++) q.add("c1", { size: 10 }, 0);
    expect(q.size).toBe(3); // newest win
    expect(q.add("c2", { size: 60 }, 0)).toBe(true);
    expect(q.add("c2", { size: 20 }, 0)).toBe(false); // over the total budget (30 + 60 + 20 > 100)
    expect(q.add("c3", { size: 1 }, 0)).toBe(false); // too many connections
    expect(q.take("c1", 10_001)).toEqual([]); // expired
    // In the engine: a flood from an unknown connection never grows past the bound.
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm, p1);
    const m = await sealedMsg("r1", p1, gm, "hello", {});
    for (let i = 0; i < WAIT_PER_CONNECTION + 10; i++) await gm.sync.receive(m, "conn-desconhecida"); // capped (oldest dropped)
    for (let i = 0; i < 12; i++) await gm.sync.receive(m, `conn-x${i}`); // more unknown senders than the cap
    expect(gm.rejects.filter((r) => r === "remetente fora da sala").length).toBeGreaterThanOrEqual(3);
  });

  it("A1.6 mensagem inválida continua inválida ao sair da fila (guardar não dá confiança)", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const { p1, release } = await lateParty(net, gm, false);
    const evil = await client(net, "r1", { id: "p9", name: "Outro", role: "PLAYER" });
    // Sent on Ana's connection before she is known: one claiming another key, one sealed by someone else.
    const forged = await sealedMsg("r1", evil, gm, "manifest", { sheetIds: [] });
    await gm.sync.receive(forged, conn(p1));
    await gm.sync.receive({ ...(await sealedMsg("r1", p1, gm, "hello", {})), kind: "unshare" }, conn(p1));
    await release();
    expect(gm.rejects.some((r) => r.includes("não confere"))).toBe(true);
    expect(gm.rejects.some((r) => r.startsWith("mensagem não decifrável"))).toBe(true);
  });

  it("A1.7 hello: só para dispositivo confiável que ficou calado, uma única vez (sem laço)", async () => {
    const { net, gm, p1 } = await duo(); // normal path: Ana's greeting arrived
    gm.clock.t += HELLO_AFTER_MS * 3;
    await gm.sync.tick();
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "hello")).toEqual([]); // heard from: no hello
    // A new player (trusted at first contact) whose greeting is lost: ONE hello, then it is heard.
    const sheets = memorySheets();
    const s2 = await sheets.saveSheet(pcSheet("r1", "Bia"));
    net.drop = true;
    const b = await client(net, "r1", { id: "p2", name: "Bia", role: "PLAYER" }, { sheets });
    await settle(gm, p1, b);
    net.drop = false;
    net.log = [];
    for (let i = 0; i < 4; i++) {
      gm.clock.t += HELLO_AFTER_MS;
      b.clock.t += HELLO_AFTER_MS;
      await gm.sync.tick();
      await settle(gm, p1, b);
    }
    expect(net.log.filter((m) => m.kind === "hello")).toHaveLength(1);
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.id)).toContain(s2.id);
    // A GM decision (Adicionar) sends its own hello once, and no watcher hello comes after it.
    net.drop = true;
    const b2 = await client(net, "r1", { id: "p2", name: "Bia", role: "PLAYER" });
    await settle(gm, b2);
    net.drop = false;
    await trustAll(gm);
    net.log = [];
    for (let i = 0; i < 3; i++) {
      gm.clock.t += HELLO_AFTER_MS;
      await gm.sync.tick();
      await settle(gm, b, b2);
    }
    expect(net.log.filter((m) => m.kind === "hello")).toEqual([]);
    // A trusted GM sending hellos in a row gets at most one resend per cooldown.
    const before = net.log.filter((m) => m.kind === "manifest").length;
    for (let i = 0; i < 5; i++) await b.sync.receive(await sealedMsg("r1", gm, b, "hello", {}), conn(gm));
    expect(net.log.filter((m) => m.kind === "manifest").length - before).toBe(1);
  });

  // ---------- A2 ----------
  it("A2.1 broadcast para outro dispositivo não consome o limite", async () => {
    const net = new Network();
    const g1 = await client(net, "r1", { id: "g1", name: "M1", role: "GM" });
    const g2 = await client(net, "r1", { id: "g2", name: "M2", role: "GM" });
    const p1 = await client(net, "r1", ANA);
    await settle(g1, g2, p1);
    for (let i = 0; i < 100; i++) await g1.sync.receive(await sealedMsg("r1", p1, g2, "hello", {}), conn(p1));
    expect(g1.rejects).toEqual([]);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(g1, g2, p1);
    expect((await g1.copies.listCopies("r1"))[0]?.sheet.id).toBe(s.id);
  });

  it("A2.2 muitas fichas para vários mestres: cada mestre recebe todas (regressão da sonda P2)", async () => {
    const net = new Network();
    const gms = [await client(net, "r1", { id: "g1", name: "G1", role: "GM" }), await client(net, "r1", { id: "g2", name: "G2", role: "GM" }), await client(net, "r1", { id: "g3", name: "G3", role: "GM" })];
    const sheets = memorySheets();
    for (let i = 0; i < 30; i++) await sheets.saveSheet(pcSheet("r1", `F${i}`));
    const p1 = await client(net, "r1", ANA, { sheets });
    await settle(p1, ...gms);
    for (const g of gms) expect(await g.copies.listCopies("r1")).toHaveLength(30);
  });

  it("A2.3 mensagens para mim acima do limite continuam recusadas", async () => {
    const { gm, p1 } = await duo();
    for (let i = 0; i < 65; i++) await gm.sync.receive(await sealedMsg("r1", p1, gm, "hello", {}), conn(p1));
    expect(gm.rejects.filter((r) => r.startsWith("limite de frequ")).length).toBeGreaterThanOrEqual(5);
  });

  // ---------- M2 ----------
  async function gmTwoTabs() {
    const net = new Network();
    const t1 = await client(net, "r1", GM);
    const t2 = await client(net, "r1", GM, { copies: t1.copies, pins: t1.pins, counter: t1.counter, pair: (t1 as unknown as { pair: CryptoKeyPair }).pair, clock: t1.clock });
    const p1 = await client(net, "r1", ANA);
    await settle(t1, t2, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(t1, t2, p1);
    const [c] = await t1.copies.listCopies("r1");
    return { net, t1, t2, p1, s, key: c!.key };
  }

  it("M2.1-3 duas abas do mestre editam ao mesmo tempo: só uma reserva, uma edição sai, sem conflito falso", async () => {
    const { net, t1, t2, p1, s, key } = await gmTwoTabs();
    await t1.copies.updateCopy(key, (x) => x && withDraft(x, { ...copyView(x), trouble: "Do mestre" }));
    net.log = [];
    await Promise.all([t1.sync.copyChanged(key), t2.sync.copyChanged(key)]);
    await settle(t1, t2, p1);
    expect(net.log.filter((m) => m.kind === "edit")).toHaveLength(1);
    const after = (await t1.copies.getCopy(key))!;
    expect(after.conflict).toBe(false);
    expect(after.inflight).toBeNull();
    expect(after.fields).toEqual({});
    expect((await p1.sheets.getSheet(s.id))!.trouble).toBe("Do mestre");
    // Ticks from both tabs while an answer is pending do not send a second edit either.
    await t1.copies.updateCopy(key, (x) => x && withDraft(x, { ...copyView(x), extras: "Mais" }));
    const sendOrig = p1.bus.send;
    p1.bus.send = async (m) => (m.kind === "edit-result" ? undefined : sendOrig(m)); // answer lost
    net.log = [];
    await Promise.all([t1.sync.copyChanged(key), t2.sync.copyChanged(key), t1.sync.tick(), t2.sync.tick()]);
    await settle(t1, t2, p1);
    expect(net.log.filter((m) => m.kind === "edit")).toHaveLength(1);
    p1.bus.send = sendOrig;
  });

  it("M2.4 conflito real (o jogador mudou a ficha antes) continua sendo detectado", async () => {
    const { net, t1, t2, p1, s, key } = await gmTwoTabs();
    net.drop = true;
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, trouble: "Do jogador" });
    net.drop = false;
    await t1.copies.updateCopy(key, (x) => x && withDraft(x, { ...copyView(x), trouble: "Do mestre" }));
    await Promise.all([t1.sync.copyChanged(key), t2.sync.copyChanged(key)]);
    await settle(t1, t2, p1);
    expect((await p1.sheets.getSheet(s.id))!.trouble).toBe("Do jogador");
    const after = (await t1.copies.getCopy(key))!;
    expect(after.conflict).toBe(true);
    expect(after.fields).toEqual({ trouble: "Do mestre" });
  });
});

// Reliability of multi-device sharing (docs/PLANO.md seção 31): M3 origin states and backoff, M4 two
// trusted origins for one sheet, M5 periodic manifest (reconciliation), and the four adjustments.
describe("confiabilidade multi-dispositivo: M3, M4, M5", { timeout: 60_000 }, () => {
  const conn = (c: Client) => c.bus.conn.member.connectionId;
  /** Lets time pass in 5 s ticks (like the background page) on every client. */
  async function advance(ms: number, ...cs: Client[]) {
    for (let t = 0; t < ms; t += 10_000) {
      for (const c of cs) c.clock.t += 10_000;
      for (const c of cs) await c.sync.tick();
      await settle(...cs);
    }
  }
  const lastOrigin = (gm: Client, key: string) => gm.origins.at(-1)?.[key]?.state;
  async function duo() {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm, p1);
    const s = await saveOwn(p1, pcSheet("r1", "Ailin"));
    await settle(gm, p1);
    const [c] = await gm.copies.listCopies("r1");
    return { net, gm, p1, s, key: c!.key };
  }
  const draft = (gm: Client, key: string, change: Partial<Sheet>) => gm.copies.updateCopy(key, (x) => x && withDraft(x, { ...copyView(x), ...change }));

  // ---------- M3 ----------
  it("M3.1 mestre revoga a origem: estado 'revoked', nenhuma edição sai, alterações guardadas", async () => {
    const { net, gm, p1, key } = await duo();
    await decide(gm.pins, "r1", "p1", fpOf(p1), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    await draft(gm, key, { trouble: "Pendente" });
    net.log = [];
    await gm.sync.copyChanged(key);
    await advance(60_000, gm, p1);
    expect(net.log.filter((m) => m.kind === "edit")).toEqual([]);
    expect((await gm.copies.getCopy(key))!.fields).toEqual({ trouble: "Pendente" });
    expect(lastOrigin(gm, key)).toBe("revoked");
  });

  it("M3.2 estados distintos: substituído, offline (presença atual) e de volta a online ao reconectar", async () => {
    const { net, gm, p1, key } = await duo();
    expect(lastOrigin(gm, key)).toBe("online");
    p1.bus.leave();
    await settle(gm);
    expect(lastOrigin(gm, key)).toBe("offline"); // recalculated at the party change
    const back = await client(net, "r1", ANA, p1);
    await settle(gm, back);
    expect(lastOrigin(gm, key)).toBe("online"); // and back at once
    const b = await client(net, "r1", ANA);
    await settle(gm, back, b);
    await decide(gm.pins, "r1", "p1", fpOf(b), "replace", gm.clock.t);
    await gm.sync.trustChanged();
    await settle(gm, back, b);
    expect(lastOrigin(gm, key)).toBe("replaced");
  });

  it("M3.3 jogador revoga o mestre: reenvios com intervalo crescente, no máximo 6, depois 'sem resposta' (inferência)", async () => {
    const { net, gm, p1, key } = await duo();
    await decide(p1.pins, "r1", "gm", fpOf(gm), "revoke", p1.clock.t);
    await p1.sync.trustChanged();
    await draft(gm, key, { trouble: "Pendente" });
    net.log = [];
    await gm.sync.copyChanged(key);
    await advance(20 * 60_000, gm, p1);
    const edits = net.log.filter((m) => m.kind === "edit");
    expect(edits).toHaveLength(EDIT_MAX_ATTEMPTS); // never every 10 s forever
    expect(lastOrigin(gm, key)).toBe("unanswered");
    expect((await gm.copies.getCopy(key))!.fields).toEqual({ trouble: "Pendente" }); // kept
    // The player trusts this GM device again: contact resumes the edit at once.
    await decide(p1.pins, "r1", "gm", fpOf(gm), "restore", p1.clock.t);
    await p1.sync.trustChanged();
    await settle(gm, p1);
    const after = (await gm.copies.getCopy(key))!;
    expect(after.inflight).toBeNull();
    expect(after.fields).toEqual({});
    expect(lastOrigin(gm, key)).toBe("online");
  });

  it("M3.4 'Tentar de novo agora' faz exatamente uma tentativa", async () => {
    const { net, gm, p1, key } = await duo();
    await decide(p1.pins, "r1", "gm", fpOf(gm), "revoke", p1.clock.t);
    await p1.sync.trustChanged();
    await draft(gm, key, { trouble: "Pendente" });
    await gm.sync.copyChanged(key);
    await advance(20 * 60_000, gm, p1);
    net.log = [];
    await gm.copies.updateCopy(key, (c) => c?.inflight ? { ...c, inflight: { ...c.inflight, attempts: 1, at: 0 } } : undefined); // what the UI does
    await gm.sync.copyChanged(key);
    await gm.sync.copyChanged(key);
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "edit")).toHaveLength(1);
  });

  it("M3.5 'sem resposta' também quando a origem está na sala e calada (sem manifesto) — e volta ao ouvir dela", async () => {
    const { gm, p1, key } = await duo();
    p1.sync.stop(); // in the room, trusted, but sends nothing (e.g. it revoked me)
    await advance(SILENT_ORIGIN_MS + 10_000, gm);
    expect(lastOrigin(gm, key)).toBe("unanswered");
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheets: [] as never[] }), conn(p1)); // a valid message
    expect(lastOrigin(gm, key)).not.toBe("unanswered");
  });

  it("M3.6 expiração: sem alterações pendentes some aos 60 dias; com alterações pendentes é mantida", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const p1 = await client(net, "r1", ANA);
    await settle(gm, p1);
    await saveOwn(p1, pcSheet("r1", "Sem pendências"));
    const s2 = await saveOwn(p1, pcSheet("r1", "Com pendências"));
    await settle(gm, p1);
    const k2 = (await gm.copies.listCopies("r1")).find((c) => c.sheet.id === s2.id)!.key;
    p1.bus.leave();
    await draft(gm, k2, { trouble: "Minha mudança" });
    gm.bus.leave();
    gm.clock.t += COPY_TTL_MS + 1;
    const gm2 = await client(net, "r1", GM, gm); // reopened two months later
    await settle(gm2);
    const left = await gm2.copies.listCopies("r1");
    expect(left.map((c) => c.sheet.name)).toEqual(["Com pendências"]);
    expect(left[0]!.fields).toEqual({ trouble: "Minha mudança" });
  });

  it("M3.7 unshare com alterações pendentes: o mestre é avisado só com os nomes dos campos", async () => {
    const { gm, p1, s, key } = await duo();
    await draft(gm, key, { trouble: "SEGREDO-DO-MESTRE" }); // not sent yet: Ana stops sharing first
    await p1.bus.send(await sealedMsg("r1", p1, gm, "unshare", { sheetId: s.id }));
    await settle(gm, p1);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
    expect(gm.dropped).toHaveLength(1);
    expect(gm.dropped[0]).toMatchObject({ ownerName: "Ana", sheetName: "Ailin", fields: ["trouble"] });
    expect(JSON.stringify(gm.dropped)).not.toContain("SEGREDO");
  });

  // ---------- M4 ----------
  async function sameSheetTwoDevices() {
    const { net, gm, a, b, sa } = await anaTwoDevices();
    const [copy] = await copiesFrom(gm, a);
    await draft(gm, copy!.key, { trouble: "Pendente do mestre" });
    await saveOwn(b, { ...pcSheet("r1", "Ailin versão B"), id: sa.id });
    await settle(gm, a, b);
    return { net, gm, a, b, sa, key: copy!.key };
  }

  it("M4.1 mesma ficha de duas origens confiáveis: a cópia atual fica intacta, colisão registrada, B avisado uma vez", async () => {
    const { gm, a, b, key } = await sameSheetTwoDevices();
    const c = (await gm.copies.getCopy(key))!;
    expect(c.sourceFp).toBe(fpOf(a));
    expect(c.sheet.name).toBe("Ailin (A)");
    expect(c.fields).toMatchObject({ trouble: "Pendente do mestre" });
    expect(c.collision).toMatchObject({ fp: fpOf(b) });
    expect(JSON.stringify(c)).not.toContain("versão B"); // B's content is not stored
    expect(b.refused).toEqual([expect.objectContaining({ sheetId: c.sheet.id, holderFp: fpOf(a) })]);
  });

  it("M4.2 B continua mudando: no máximo um aviso a cada 10 min", async () => {
    const { gm, a, b, sa } = await sameSheetTwoDevices();
    for (let i = 0; i < 5; i++) await saveOwn(b, { ...(await b.sheets.getSheet(sa.id))!, fatePoints: i });
    await settle(gm, a, b);
    expect(b.refused).toHaveLength(1);
    gm.clock.t += REFUSED_EVERY_MS + 1;
    await saveOwn(b, { ...(await b.sheets.getSheet(sa.id))!, fatePoints: 9 });
    await settle(gm, a, b);
    expect(b.refused).toHaveLength(2);
  });

  it("M4.3 ficha separada (ID novo): o mestre fica com as duas, independentes; aviso antigo não bloqueia a nova", async () => {
    const { net, gm, a, b, sa, key } = await sameSheetTwoDevices();
    const oldRefused = net.log.filter((m) => m.kind === "share-refused").at(-1)!;
    const dup = await saveOwn(b, { ...(await b.sheets.getSheet(sa.id))!, id: crypto.randomUUID(), revision: 0, name: "Ailin (cópia)" });
    await settle(gm, a, b);
    await b.bus.send(oldRefused); // an old notice replayed: refused, and it names the ORIGINAL id anyway
    await settle(gm, a, b);
    const copies = await gm.copies.listCopies("r1");
    const original = (await gm.copies.getCopy(key))!;
    const separate = copies.find((c) => c.sheet.id === dup.id)!;
    expect(separate.sourceFp).toBe(fpOf(b));
    expect(original.sheet.name).toBe("Ailin (A)");
    expect(original.fields).toMatchObject({ trouble: "Pendente do mestre" });
    expect(b.refused.every((r) => r.sheetId === sa.id)).toBe(true);
    // They evolve apart.
    await saveOwn(b, { ...(await b.sheets.getSheet(dup.id))!, fatePoints: 7 });
    await saveOwn(a, { ...(await a.sheets.getSheet(sa.id))!, fatePoints: 2 });
    await settle(gm, a, b);
    expect((await gm.copies.getCopy(separate.key))!.sheet.fatePoints).toBe(7);
    expect((await gm.copies.getCopy(key))!.sheet.fatePoints).toBe(2);
  });

  it("M4.4 troca de origem só depois de revogar explicitamente o dispositivo anterior", async () => {
    const { gm, a, b, key } = await sameSheetTwoDevices();
    await advance(RECONCILE_MS * 2, gm, a, b); // manifests from B listing the sheet: still no takeover
    expect((await gm.copies.getCopy(key))!.sourceFp).toBe(fpOf(a));
    await decide(gm.pins, "r1", "p1", fpOf(a), "revoke", gm.clock.t);
    await gm.sync.trustChanged();
    await advance(RECONCILE_MS * 1.3, gm, a, b); // B's next manifest → resync → full share → takeover
    const c = (await gm.copies.getCopy(key))!;
    expect(c.sourceFp).toBe(fpOf(b));
    expect(c.collision).toBeUndefined();
    expect(c.sheet.name).toBe("Ailin versão B");
  });

  it("M4.5 'share-refused' nunca vai a chave pendente; forjado por quem não é mestre é ignorado", async () => {
    const { net, gm, a, b, sa } = await anaTwoDevices(false); // B pending at the GM
    await saveOwn(b, { ...pcSheet("r1", "B"), id: sa.id });
    await settle(gm, a, b);
    expect(net.log.filter((m) => m.kind === "share-refused")).toEqual([]);
    const evil = await client(net, "r1", { id: "p9", name: "Outro", role: "PLAYER" });
    await settle(evil, a);
    await a.sync.receive(await sealedMsg("r1", evil, a, "share-refused", { sheetId: sa.id, holderFp: fpOf(b) }), conn(evil));
    expect(a.refused).toEqual([]);
  });

  // ---------- M5 ----------
  it("M5.1 último envio perdido: o manifesto periódico detecta e a cópia converge sem nova edição", async () => {
    const { net, gm, p1, s, key } = await duo();
    net.drop = true;
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, fatePoints: 4 });
    net.drop = false;
    await advance(RECONCILE_MS * 1.3, gm, p1);
    expect((await gm.copies.getCopy(key))!.sheet.fatePoints).toBe(4);
  });

  it("M5.2 hello perdido: o manifesto do dispositivo recém-confiável traz as fichas", async () => {
    const { net, gm, a, b, sb } = await anaTwoDevices(false);
    net.drop = true;
    await trustAll(gm); // its hello is lost
    net.drop = false;
    expect(await copiesFrom(gm, b)).toEqual([]);
    await advance(RECONCILE_MS * 1.3, gm, a, b);
    expect((await copiesFrom(gm, b)).map((c) => c.sheet.id)).toEqual([sb.id]);
  });

  it("M5.3 patch perdido depois de edição aceita: awaitRevision se resolve e a próxima edição sai", async () => {
    const { gm, p1, s, key } = await duo();
    const orig = p1.bus.send;
    p1.bus.send = async (m) => (m.kind === "share" ? undefined : orig(m)); // the follow-up patch is lost
    await draft(gm, key, { trouble: "1" });
    await gm.sync.copyChanged(key);
    await settle(gm, p1);
    p1.bus.send = orig;
    const stuck = (await gm.copies.getCopy(key))!;
    expect(stuck.awaitRevision).toBeGreaterThan(stuck.sheet.revision);
    await draft(gm, key, { extras: "2" });
    await advance(RECONCILE_MS * 1.3, gm, p1);
    const mine = (await p1.sheets.getSheet(s.id))!;
    expect(mine.trouble).toBe("1");
    expect(mine.extras).toBe("2");
  });

  it("M5.4 mensagem legítima fora da janela de 64: recuperada pelo manifesto", async () => {
    const { gm, p1, s, key } = await duo();
    const held = await sealedMsg("r1", p1, gm, "share", { sheetId: s.id, revision: s.revision + 1, base: s.revision, fields: { fatePoints: 6 } });
    await p1.sheets.saveSheet({ ...(await p1.sheets.getSheet(s.id))!, fatePoints: 6 });
    for (let i = 0; i < 70; i++) {
      if (i % 50 === 49) gm.clock.t += 11_000; // stay under the rate limit: all 70 are accepted
      await gm.sync.receive(await sealedMsg("r1", p1, gm, "hello", {}), conn(p1));
    }
    gm.clock.t += 20_000; // past the rate limit window
    await gm.sync.receive(held, conn(p1));
    expect(gm.rejects.some((r) => r.includes("sequência já vista"))).toBe(true);
    await advance(RECONCILE_MS * 1.3, gm, p1);
    expect((await gm.copies.getCopy(key))!.sheet.fatePoints).toBe(6);
  });

  it("M5.5 dispositivo offline durante a edição e retornos em ordens diferentes: converge", async () => {
    const { net, gm, p1, s, key } = await duo();
    p1.bus.leave();
    await draft(gm, key, { trouble: "Feito offline" });
    await gm.sync.copyChanged(key);
    gm.bus.leave();
    const back = await client(net, "r1", ANA, p1); // player first
    const gm2 = await client(net, "r1", GM, gm); // then the GM
    await settle(gm2, back);
    await advance(30_000, gm2, back);
    expect((await back.sheets.getSheet(s.id))!.trouble).toBe("Feito offline");
    expect((await gm2.copies.getCopy(key))!.fields).toEqual({});
  });

  it("M5.6 sem perdas: só manifestos pequenos, nenhum resync e nenhuma ficha reenviada", async () => {
    const { net, gm, p1 } = await duo();
    net.log = [];
    await advance(RECONCILE_MS * 4, gm, p1);
    const kinds = net.log.map((m) => m.kind);
    expect(kinds.filter((k) => k !== "manifest")).toEqual([]);
    expect(kinds.length).toBeGreaterThanOrEqual(3);
    expect(kinds.length).toBeLessThanOrEqual(6);
  });

  it("M5.7 limites: no máximo 5 resync por manifesto e 1 por ficha a cada 5 min; dono com versão mais antiga não gera laço", async () => {
    const net = new Network();
    const gm = await client(net, "r1", GM);
    const sheets = memorySheets();
    for (let i = 0; i < 8; i++) await sheets.saveSheet(pcSheet("r1", `F${i}`));
    net.drop = true;
    const p1 = await client(net, "r1", ANA, { sheets }); // greeting lost entirely
    await settle(gm, p1);
    net.drop = false;
    net.log = [];
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheets: (await sheets.listSheets()).map((s) => ({ id: s.id, revision: s.revision })) }), conn(p1));
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "resync")).toHaveLength(MAX_RESYNC_PER_MANIFEST);
    net.log = [];
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheets: (await sheets.listSheets()).map((s) => ({ id: s.id, revision: s.revision })) }), conn(p1));
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "resync")).toHaveLength(3); // only the 3 not asked yet
    net.log = [];
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheets: (await sheets.listSheets()).map((s) => ({ id: s.id, revision: s.revision })) }), conn(p1));
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "resync")).toHaveLength(0); // all answered: nothing repeats
    expect(await gm.copies.listCopies("r1")).toHaveLength(8);
    // GM ahead of the owner (owner restored an old backup): flagged, never asked again and again.
    const [c] = await gm.copies.listCopies("r1");
    await gm.copies.updateCopy(c!.key, (x) => x && { ...x, sheet: { ...x.sheet, revision: x.sheet.revision + 10 } });
    net.log = [];
    gm.clock.t += RESYNC_COOLDOWN_MS + 1;
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheets: (await sheets.listSheets()).map((s) => ({ id: s.id, revision: s.revision })) }), conn(p1));
    await settle(gm, p1);
    expect(net.log.filter((m) => m.kind === "resync")).toEqual([]);
    await gm.sync.tick();
    expect(gm.origins.at(-1)?.[c!.key]?.ownerOlder).toBe(true);
  });

  it("M5.8 ficha descompartilhada nunca volta: nem por manifesto, resync atrasado ou share antigo", async () => {
    const { net, gm, p1, s } = await duo();
    const oldShare = await sealedMsg("r1", p1, gm, "share", { sheetId: s.id, revision: s.revision + 1, base: null, fields: { name: "Ailin" } });
    await saveOwn(p1, { ...(await p1.sheets.getSheet(s.id))!, shareWithGm: false });
    await settle(gm, p1);
    await advance(RECONCILE_MS * 2.5, gm, p1);
    await gm.sync.receive(oldShare, conn(p1));
    // A resync asked for it (late) is answered with "unshare", never the sheet.
    net.log = [];
    await p1.sync.receive(await sealedMsg("r1", gm, p1, "resync", { sheetId: s.id }), conn(gm));
    await settle(gm, p1);
    expect(net.log.map((m) => m.kind)).toEqual(["unshare"]);
    expect(await gm.copies.listCopies("r1")).toEqual([]);
  });

  it("M5.9 duas abas do jogador: um manifesto antigo de uma aba não apaga a ficha recém-compartilhada pela outra", async () => {
    const { net, gm, p1 } = await duo();
    const tab2 = await client(net, "r1", ANA, { sheets: p1.sheets, pins: p1.pins, counter: p1.counter, pair: (p1 as unknown as { pair: CryptoKeyPair }).pair, clock: p1.clock });
    await settle(gm, p1, tab2);
    const before = await sealedMsg("r1", tab2, gm, "manifest", { sheets: (await p1.sheets.listSheets()).map((s) => ({ id: s.id, revision: s.revision })) });
    const x = await saveOwn(p1, pcSheet("r1", "Nova da aba 1")); // shared AFTER that manifest was made
    await settle(gm, p1, tab2);
    await gm.sync.receive(before, conn(tab2)); // the older manifest arrives late
    expect((await gm.copies.listCopies("r1")).map((c) => c.sheet.id)).toContain(x.id);
  });

  it("M5.10 isolamento: manifesto em r2 não mexe nas cópias de r1 (mesmo navegador)", async () => {
    const { net, gm, p1, key } = await duo();
    const gmR2 = await client(net, "r2", GM, { pins: gm.pins, copies: gm.copies });
    const pR2 = await client(net, "r2", ANA, { pins: p1.pins, counter: p1.counter });
    await settle(gmR2, pR2);
    await advance(RECONCILE_MS * 1.3, gmR2, pR2); // empty manifests in r2
    expect(await gm.copies.getCopy(key)).toBeDefined();
  });

  // ---------- adjustments ----------
  it("Ajuste 2: manifesto novo {id, revision} e antigo (sheetIds) — revisão ausente nunca é remoção", async () => {
    expect(parsePayload("manifest", { seq: 1, sheetIds: ["a", "b"] })).toEqual({ kind: "manifest", seq: 1, sheets: [{ id: "a", revision: null }, { id: "b", revision: null }] });
    expect(parsePayload("manifest", { seq: 1, sheets: [{ id: "a", revision: 3 }, { id: "a", revision: 4 }] })).toEqual({ kind: "manifest", seq: 1, sheets: [{ id: "a", revision: 3 }] });
    expect(() => parsePayload("manifest", { seq: 1, sheets: [{ id: "a", revision: -1 }] })).toThrow();
    expect(() => parsePayload("manifest", { seq: 1, sheets: [{ id: "../a", revision: 1 }] })).toThrow();
    expect(() => parsePayload("manifest", { seq: 1 })).toThrow();
    const { net, gm, p1, s, key } = await duo();
    net.log = [];
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "manifest", { sheetIds: [s.id] }), conn(p1)); // old format
    expect(await gm.copies.getCopy(key)).toBeDefined(); // listed without revision: kept
    expect(net.log.filter((m) => m.kind === "resync")).toEqual([]); // and not re-fetched
  });

  it("Ajuste 4: 'sem resposta' é temporário — uma mensagem válida recalcula o estado na hora", async () => {
    const { gm, p1, key } = await duo();
    p1.sync.stop();
    await advance(SILENT_ORIGIN_MS + 10_000, gm);
    expect(lastOrigin(gm, key)).toBe("unanswered");
    const n = gm.origins.length;
    await gm.sync.receive(await sealedMsg("r1", p1, gm, "hello", {}), conn(p1));
    expect(gm.origins.length).toBe(n + 1);
    expect(lastOrigin(gm, key)).toBe("online");
  });
});
