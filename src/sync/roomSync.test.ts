// Several independent clients (each with its OWN IndexedDB, like separate browsers) connected by an
// in-memory network that follows the documented OBR semantics: broadcast REMOTE reaches the other
// connections in the same room; party lists the OTHER players with their metadata; party.onChange
// fires on join/leave/metadata change. This tests the real sync + storage code end to end, but it is
// not a substitute for the two-session test inside Owlbear (docs/PLANO.md).
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { resolveRoll, type FateDie } from "../dice/fate";
import { encodeRollMessage, toSharedRoll, type RollMessage, type SharedRoll } from "./protocol";
import type { Member, RoomBus, RoomSync } from "./roomSync";

type Conn = { member: Member; room: string; onMsg: Set<(d: unknown, c: string) => void>; onParty: Set<(m: Member[]) => void> };

class Network {
  conns = new Map<string, Conn>();
  private seq = 0;

  private others(c: Conn) {
    return [...this.conns.values()].filter((o) => o.room === c.room && o !== c);
  }
  notifyParty(room: string) {
    for (const c of this.conns.values()) {
      if (c.room !== room) continue;
      const party = this.others(c).map((o) => structuredClone(o.member));
      for (const cb of c.onParty) queueMicrotask(() => cb(party));
    }
  }

  join(room: string, user: { id: string; name: string; color: string }, metadata: Record<string, unknown> = {}): RoomBus & { connectionId: string; leave(): void } {
    const connectionId = `conn-${++this.seq}`;
    const conn: Conn = { member: { ...user, connectionId, metadata }, room, onMsg: new Set(), onParty: new Set() };
    this.conns.set(connectionId, conn);
    this.notifyParty(room);
    return {
      connectionId,
      roomId: room,
      getSelf: async () => structuredClone(conn.member),
      send: async (message: RollMessage) => {
        const wire = JSON.parse(JSON.stringify(message)); // what crosses the network is JSON
        for (const o of this.others(conn)) for (const cb of o.onMsg) queueMicrotask(() => cb(structuredClone(wire), connectionId));
      },
      onMessage: (cb) => (conn.onMsg.add(cb), () => conn.onMsg.delete(cb)),
      getParty: async () => this.others(conn).map((o) => structuredClone(o.member)),
      onPartyChange: (cb) => (conn.onParty.add(cb), () => conn.onParty.delete(cb)),
      setSnapshot: async (rolls) => {
        conn.member.metadata = { ...conn.member.metadata, "com.fate-roller/recent-rolls": JSON.parse(JSON.stringify(rolls)) };
        this.notifyParty(room);
      },
      leave: () => {
        this.conns.delete(connectionId);
        this.notifyParty(room);
      },
    };
  }

  /** Raw injection, as if a (possibly malicious) client sent something on our channel. */
  inject(fromConnectionId: string, data: unknown) {
    const from = this.conns.get(fromConnectionId)!;
    for (const o of this.others(from)) for (const cb of o.onMsg) cb(data, fromConnectionId);
  }
}

const settle = () => new Promise((r) => setTimeout(r, 20));

/** A client = fresh module graph bound to its own IndexedDB instance (a separate "browser"). */
async function browser() {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  const db = await import("../storage/db");
  await db.openDb(); // bind this module copy to this browser's database
  const sync = await import("./roomSync");
  const history = await import("./roomHistory");
  return { db, sync, history };
}

type Browser = Awaited<ReturnType<typeof browser>>;

async function connect(b: Browser, net: Network, room: string, user: { id: string; name: string; color: string }) {
  const bus = net.join(room, user);
  const rejected: string[] = [];
  const sync: RoomSync = b.sync.createRoomSync(bus, { onReject: (r) => rejected.push(r) });
  await sync.start();
  return { bus, sync, rejected };
}

let rollSeq = 0;
function roll(characterName: string, die: FateDie, rating = 3) {
  return {
    ...resolveRoll({ skill: { name: "Lutar", rating }, modifier: 0, target: { kind: "difficulty", value: 2 } }, die),
    id: crypto.randomUUID(), at: Date.now() - 1000 + ++rollSeq, characterName,
  };
}

const GM = { id: "user-gm", name: "Mestre", color: "#ff0000" };
const P1 = { id: "user-p1", name: "Jogadora", color: "#00ff00" };
const P2 = { id: "user-p2", name: "Terceiro", color: "#0000ff" };

describe("controle do próprio teste", () => {
  it("cada cliente tem seu próprio banco: sem rede, B não vê o que A gravou", async () => {
    const a = await browser();
    const b = await browser();
    await a.history.addRoomRolls([{ ...toSharedRoll(roll("A", 1), GM), roomId: "sala-iso", color: null, receivedAt: 0 }]);
    expect(await a.history.listRoomRolls("sala-iso")).toHaveLength(1);
    expect(await b.history.listRoomRolls("sala-iso")).toHaveLength(0);
  });

  it("sem broadcast e sem snapshot, a rolagem não chega (prova que o teste depende da rede)", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-off", GM);
    const b = await connect(await browser(), net, "sala-off", P1);
    a.bus.send = async () => {};
    a.bus.setSnapshot = async () => {};
    await a.sync.publish(roll("A", 1));
    await settle();
    expect(await a.sync.list()).toHaveLength(1);
    expect(await b.sync.list()).toHaveLength(0);
  });
});

describe("sincronização entre vários jogadores", () => {
  it("A (mestre) rola, B recebe em tempo real; B rola, A recebe", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-1", GM);
    const b = await connect(await browser(), net, "sala-1", P1);

    await a.sync.publish(roll("NPC", -1));
    await settle();
    const seenByB = await b.sync.list();
    expect(seenByB).toHaveLength(1);
    expect(seenByB[0]).toMatchObject({ playerName: "Mestre", playerId: "user-gm", color: "#ff0000", die: -1, total: 2, outcome: "tie" });

    await b.sync.publish(roll("Ailin", 1));
    await settle();
    const seenByA = await a.sync.list();
    expect(seenByA.map((r) => [r.playerName, r.die])).toEqual([["Jogadora", 1], ["Mestre", -1]]);
    expect(a.rejected).toEqual([]);
    expect(b.rejected).toEqual([]);
  });

  it("três jogadores rolando: todos veem as três rolagens, cada uma uma vez", async () => {
    const net = new Network();
    const clients = [
      await connect(await browser(), net, "sala-3", GM),
      await connect(await browser(), net, "sala-3", P1),
      await connect(await browser(), net, "sala-3", P2),
    ];
    for (const [i, c] of clients.entries()) await c.sync.publish(roll(`P${i}`, ([-1, 0, 1] as const)[i]!));
    await settle();
    for (const c of clients) {
      const list = await c.sync.list();
      expect(list).toHaveLength(3);
      expect(new Set(list.map((r) => r.id)).size).toBe(3);
      expect(list.map((r) => r.die).sort()).toEqual([-1, 0, 1]);
    }
  });

  it("a identidade vem do Owlbear, não do nome escrito na mensagem", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-id", GM);
    const b = await connect(await browser(), net, "sala-id", P1);
    const forged = toSharedRoll(roll("X", 0), { id: "user-gm", name: "Mestre (falso)" });
    net.inject(b.bus.connectionId, encodeRollMessage(forged));
    await settle();
    expect((await a.sync.list())[0]).toMatchObject({ playerName: "Jogadora", playerId: "user-p1", color: "#00ff00" });
  });
});

describe("duplicatas", () => {
  it("a mesma mensagem entregue várias vezes é gravada uma vez", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-d", GM);
    const b = await connect(await browser(), net, "sala-d", P1);
    const msg = encodeRollMessage(toSharedRoll(roll("A", 1), { id: P1.id, name: P1.name }));
    for (let i = 0; i < 5; i++) net.inject(b.bus.connectionId, msg);
    await settle();
    expect(await a.sync.list()).toHaveLength(1);
  });

  it("broadcast + snapshot da mesma rolagem não duplicam", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-d2", GM);
    const b = await connect(await browser(), net, "sala-d2", P1);
    await b.sync.publish(roll("B", 0)); // chega por broadcast E pela mudança de metadados
    await settle();
    expect(await a.sync.list()).toHaveLength(1);
  });

  it("ids gerados são únicos", () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => crypto.randomUUID()));
    expect(ids.size).toBe(10_000);
  });
});

describe("separação entre salas", () => {
  it("rolagens de uma sala não aparecem em outra", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-A", GM);
    const b = await connect(await browser(), net, "sala-A", P1);
    const c = await connect(await browser(), net, "sala-B", P2);
    await a.sync.publish(roll("A", 1));
    await settle();
    expect(await b.sync.list()).toHaveLength(1);
    expect(await c.sync.list()).toHaveLength(0);
  });

  it("no mesmo navegador, o histórico é filtrado pela sala", async () => {
    const br = await browser();
    const net = new Network();
    const inA = await connect(br, net, "sala-X", GM);
    await inA.sync.publish(roll("A", 1));
    inA.sync.stop();
    const inB = await connect(br, net, "sala-Y", GM);
    expect(await inB.sync.list()).toEqual([]);
    expect(await br.history.listRoomRolls("sala-X")).toHaveLength(1);
  });
});

describe("entrada, saída e reconexão", () => {
  it("quem entra depois recupera as rolagens recentes de quem está na sala", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-late", GM);
    const b = await connect(await browser(), net, "sala-late", P1);
    await a.sync.publish(roll("A", 1));
    await b.sync.publish(roll("B", -1));
    await settle();
    const c = await connect(await browser(), net, "sala-late", P2);
    await settle();
    expect((await c.sync.list()).map((r) => r.playerName).sort()).toEqual(["Jogadora", "Mestre"]);
  });

  it("LIMITAÇÃO: rolagens de quem já saiu não chegam a quem entra depois", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-left", GM);
    const b = await connect(await browser(), net, "sala-left", P1);
    await a.sync.publish(roll("A", 1));
    await settle();
    a.bus.leave();
    a.sync.stop();
    await settle();
    expect(await b.sync.list()).toHaveLength(1); // B guardou
    const c = await connect(await browser(), net, "sala-left", P2);
    await settle();
    expect(await c.sync.list()).toHaveLength(0); // C não tem como recuperar
  });

  it("reconexão: o histórico local continua e o que passou durante a ausência é recuperado", async () => {
    const net = new Network();
    const brB = await browser();
    const a = await connect(await browser(), net, "sala-rc", GM);
    let b = await connect(brB, net, "sala-rc", P1);
    await a.sync.publish(roll("A", 0));
    await settle();

    b.bus.leave(); // B fecha a aba / cai a conexão
    b.sync.stop();
    await new Promise((r) => setTimeout(r, 1100));
    await a.sync.publish(roll("A", 1)); // enquanto B estava fora
    await settle();

    b = await connect(brB, net, "sala-rc", P1); // volta com nova conexão, mesmo navegador
    await settle();
    expect((await b.sync.list()).map((r) => r.die)).toEqual([1, 0]);
  });

  it("depois de sair, o remetente continua identificado nas rolagens já guardadas", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-out", GM);
    const b = await connect(await browser(), net, "sala-out", P1);
    await b.sync.publish(roll("B", 1));
    await settle();
    b.bus.leave();
    await settle();
    expect((await a.sync.list())[0]).toMatchObject({ playerName: "Jogadora", color: "#00ff00" });
  });
});

describe("proteções", () => {
  it("mensagens malformadas são recusadas sem quebrar a sincronização", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-p", GM);
    const b = await connect(await browser(), net, "sala-p", P1);
    for (const junk of [null, "x", 42, { v: 1, type: "roll", roll: { die: 7 } }, { ...encodeRollMessage(toSharedRoll(roll("B", 1), P1)), v: 9 }])
      net.inject(b.bus.connectionId, junk);
    await settle();
    expect(await a.sync.list()).toHaveLength(0);
    expect(a.rejected).toHaveLength(5);
    await b.sync.publish(roll("B", 1));
    await settle();
    expect(await a.sync.list()).toHaveLength(1);
  });

  it("resultado adulterado (total não confere com o dado) é recusado", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-t", GM);
    const b = await connect(await browser(), net, "sala-t", P1);
    const s: SharedRoll = { ...toSharedRoll(roll("B", -1), P1), total: 10, shifts: 8, outcome: "style" };
    net.inject(b.bus.connectionId, encodeRollMessage(s));
    await settle();
    expect(await a.sync.list()).toHaveLength(0);
    expect(a.rejected[0]).toMatch(/total/);
  });

  it("inundação de um remetente: só 20 mensagens por 10 s são aceitas", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-f", GM);
    const b = await connect(await browser(), net, "sala-f", P1);
    for (let i = 0; i < 30; i++) net.inject(b.bus.connectionId, encodeRollMessage(toSharedRoll(roll("B", 0), P1)));
    await settle();
    expect(await a.sync.list()).toHaveLength(20);
    expect(a.rejected.filter((r) => r.includes("frequência"))).toHaveLength(10);
  });

  it("snapshot com lixo nos metadados não derruba quem entra", async () => {
    const net = new Network();
    net.join("sala-s", P1, { "com.fate-roller/recent-rolls": [{ hack: true }, "x", null] });
    const c = await connect(await browser(), net, "sala-s", P2);
    expect(await c.sync.list()).toEqual([]);
  });
});

describe("persistência e retenção", () => {
  it("o histórico da sala sobrevive a fechar e reabrir (mesmo navegador)", async () => {
    const br = await browser();
    const net = new Network();
    const a = await connect(await browser(), net, "sala-r", GM);
    let b = await connect(br, net, "sala-r", P1);
    await a.sync.publish(roll("A", 1));
    await settle();
    b.sync.stop(); // popover fechado
    b = await connect(br, net, "sala-r", P1); // reaberto
    expect(await b.sync.list()).toHaveLength(1);
  });

  it("mantém no máximo 200 rolagens por sala", async () => {
    const br = await browser();
    const rolls = Array.from({ length: 210 }, (_, i) => ({
      ...toSharedRoll({ ...roll("A", 0), at: Date.UTC(2026, 0, 1) + i }, P1), roomId: "sala-cap", color: null, receivedAt: 0,
    }));
    await br.history.addRoomRolls(rolls);
    const list = await br.history.listRoomRolls("sala-cap");
    expect(list).toHaveLength(br.history.ROOM_HISTORY_LIMIT);
    expect(list.at(-1)!.at).toBe(Date.UTC(2026, 0, 1) + 10);
  });

  it("o snapshot publicado tem só as 10 rolagens mais recentes do próprio jogador e nenhum campo local", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-snap", GM);
    for (let i = 0; i < 12; i++) {
      await a.sync.publish(roll("A", 0));
    }
    const snap = (await a.bus.getSelf()).metadata["com.fate-roller/recent-rolls"] as SharedRoll[];
    expect(snap).toHaveLength(10);
    expect(Object.keys(snap[0]!)).not.toContain("roomId");
    expect(Object.keys(snap[0]!)).not.toContain("color");
  });
});

describe("identidade não verificada (auditoria, rodada 2)", () => {
  /** A connection that sends before Owlbear's party lists it, then (optionally) appears in the party. */
  function ghost(net: Network, room: string, user: { id: string; name: string; color: string }) {
    const connectionId = `ghost-${crypto.randomUUID()}`;
    return {
      connectionId,
      appear() {
        net.conns.set(connectionId, { member: { ...user, connectionId, metadata: {} }, room, onMsg: new Set(), onParty: new Set() });
        net.notifyParty(room);
      },
    };
  }
  const msg = (r: ReturnType<typeof roll>, claimed: { id: string; name: string }) => encodeRollMessage(toSharedRoll(r, claimed));

  it("rolagem de remetente ainda não identificado espera e é gravada com a identidade do Owlbear, nunca a da mensagem", async () => {
    const net = new Network();
    const b = await connect(await browser(), net, "sala-id", P1);
    const g = ghost(net, "sala-id", { id: "user-real", name: "Quem enviou", color: "#123456" });
    await b.sync.receive(msg(roll("Ailin", 1), GM), g.connectionId); // claims to be the GM
    await settle();
    expect(await b.sync.list()).toEqual([]); // not stored with an unverified identity
    g.appear();
    await settle();
    const [stored] = await b.sync.list();
    expect(stored).toMatchObject({ playerId: "user-real", playerName: "Quem enviou", color: "#123456" });
    expect(JSON.stringify(await b.sync.list())).not.toContain("user-gm");
  });

  it("se o Owlbear não identificar o remetente a tempo, a rolagem é descartada", async () => {
    const net = new Network();
    let t = Date.now();
    const b = await browser();
    const bus = net.join("sala-ttl", P1);
    const sync = b.sync.createRoomSync(bus, { now: () => t });
    await sync.start();
    const g = ghost(net, "sala-ttl", { id: "user-late", name: "Atrasado", color: "#111111" });
    await sync.receive(msg(roll("Ailin", 0), GM), g.connectionId);
    t += 11_000; // more than the 10 s wait
    g.appear();
    await settle();
    expect(await sync.list()).toEqual([]);
  });

  it("inundação de remetente desconhecido não cresce sem limite (só as 5 mais novas esperam)", async () => {
    const net = new Network();
    const b = await connect(await browser(), net, "sala-flood", P1);
    const g = ghost(net, "sala-flood", { id: "user-flood", name: "Flood", color: "#222222" });
    for (let i = 0; i < 15; i++) await b.sync.receive(msg(roll(`R${i}`, 0), GM), g.connectionId);
    g.appear();
    await settle();
    const names = (await b.sync.list()).map((r) => r.characterName).sort();
    expect(names).toEqual(["R10", "R11", "R12", "R13", "R14"]);
  });

  it("horário no futuro é limitado ao recebimento: não fica no topo nem empurra o histórico real", async () => {
    const net = new Network();
    const a = await connect(await browser(), net, "sala-fut", GM);
    const b = await connect(await browser(), net, "sala-fut", P1);
    await a.sync.publish(roll("Legítima", 1));
    await settle();
    const future = { ...roll("Do futuro", 0), at: Date.now() + 9 * 60_000 }; // accepted (≤10 min skew)
    net.inject(a.bus.connectionId, encodeRollMessage(toSharedRoll(future, GM)));
    await settle();
    const list = await b.sync.list();
    const f = list.find((r) => r.characterName === "Do futuro")!;
    expect(f.at).toBeLessThanOrEqual(f.receivedAt);
    expect(f.at).toBeLessThan(future.at);
  });
});
