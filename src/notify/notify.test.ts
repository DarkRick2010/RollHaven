import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { resolveRoll, type FateDie } from "../dice/fate";
import { encodeRollMessage, toSharedRoll, type RollMessage } from "../sync/protocol";
import { createRoomSync, type Member, type RoomBus } from "../sync/roomSync";
import { createRollNotifier, type RollNotice } from "./notifier";
import { NotificationQueue } from "./queue";

let seq = 0;
const roll = (die: FateDie, id = `aaaaaaaa-${++seq}`) =>
  toSharedRoll(
    { ...resolveRoll({ skill: { name: "Lutar", rating: 3 }, modifier: 1, target: { kind: "difficulty", value: 2 } }, die), id, at: Date.now() - 500, characterName: "Ailin" },
    { id: "user-b", name: "Nome falso" },
  );

const B: Member = { id: "user-b", connectionId: "conn-b", name: "Jogadora", color: "#00ff00", metadata: {} };

/** Minimal bus: lets the test deliver broadcasts and change the party. */
function fakeBus(members: Member[] = [B]) {
  const msg = new Set<(d: unknown, c: string) => void>();
  const party = new Set<(m: Member[]) => void>();
  const bus: Pick<RoomBus, "onMessage" | "getParty" | "onPartyChange"> = {
    onMessage: (cb) => (msg.add(cb), () => msg.delete(cb)),
    getParty: async () => members,
    onPartyChange: (cb) => (party.add(cb), () => party.delete(cb)),
  };
  return {
    bus,
    deliver: (data: unknown, from = "conn-b") => msg.forEach((cb) => cb(JSON.parse(JSON.stringify(data)), from)),
    setParty: (m: Member[]) => party.forEach((cb) => cb(m)),
  };
}

describe("fila de notificações", () => {
  const setup = () => {
    const changes: Array<[string | null, number]> = [];
    const q = new NotificationQueue<{ id: string }>((c, p) => changes.push([c?.id ?? null, p]));
    return { q, changes };
  };

  it("mostra uma por vez, na ordem de chegada", () => {
    const { q } = setup();
    ["a", "b", "c"].forEach((id) => q.push({ id }));
    const shown = [q.current!.id];
    q.done("a"); shown.push(q.current!.id);
    q.done("b"); shown.push(q.current!.id);
    q.done("c");
    expect(shown).toEqual(["a", "b", "c"]);
    expect(q.current).toBeNull();
  });

  it("não interrompe a animação atual quando chegam outras", () => {
    const { q } = setup();
    q.push({ id: "a" });
    q.push({ id: "b" });
    q.push({ id: "c" });
    expect(q.current!.id).toBe("a");
    expect(q.pending).toBe(2);
  });

  it("ignora duplicatas (mesmo id), inclusive depois de exibida", () => {
    const { q } = setup();
    expect(q.push({ id: "a" })).toBe(true);
    expect(q.push({ id: "a" })).toBe(false);
    q.done("a");
    expect(q.push({ id: "a" })).toBe(false);
    expect(q.current).toBeNull();
  });

  it("'done' atrasado de uma notificação antiga não pula a atual", () => {
    const { q } = setup();
    q.push({ id: "a" });
    q.push({ id: "b" });
    q.done("a");
    q.done("a"); // stale
    expect(q.current!.id).toBe("b");
  });

  it("memória de ids é limitada", () => {
    const q = new NotificationQueue<{ id: string }>(() => {}, 3);
    ["a", "b", "c", "d"].forEach((id) => (q.push({ id }), q.done(id)));
    expect(q.push({ id: "a" })).toBe(true); // forgotten after 3 newer ids
    expect(q.push({ id: "d" })).toBe(false);
  });
});

describe("ouvinte de rolagens (sobreposição)", () => {
  it("rolagem válida vira notificação com identidade e cor do Owlbear", async () => {
    const { bus, deliver } = fakeBus();
    const got: RollNotice[] = [];
    const n = createRollNotifier(bus, (r) => got.push(r));
    await n.start();
    deliver(encodeRollMessage(roll(1)));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ playerName: "Jogadora", color: "#00ff00", characterName: "Ailin", die: 1, total: 5, outcome: "style", modifier: 1 });
  });

  it("mensagens inválidas, adulteradas ou de versão desconhecida são ignoradas com segurança", async () => {
    const { bus, deliver } = fakeBus();
    const got: RollNotice[] = [];
    const rejected: string[] = [];
    const n = createRollNotifier(bus, (r) => got.push(r), { onReject: (r) => rejected.push(r) });
    await n.start();
    const good = encodeRollMessage(roll(0));
    for (const bad of [null, "x", { ...good, v: 2 }, { ...good, v: 0 }, { ...good, roll: { ...good.roll, die: 2 } }, { ...good, roll: { ...good.roll, total: 99 } }]) deliver(bad);
    expect(got).toEqual([]);
    expect(rejected).toHaveLength(6);
  });

  it("limite de frequência por remetente (20 a cada 10 s)", async () => {
    const { bus, deliver } = fakeBus();
    const got: RollNotice[] = [];
    const n = createRollNotifier(bus, (r) => got.push(r));
    await n.start();
    for (let i = 0; i < 25; i++) deliver(encodeRollMessage(roll(0)));
    expect(got).toHaveLength(20);
  });

  it("histórico recuperado (snapshot nos metadados) não dispara notificação", async () => {
    const { bus, setParty } = fakeBus();
    const got: RollNotice[] = [];
    const n = createRollNotifier(bus, (r) => got.push(r));
    await n.start();
    setParty([{ ...B, metadata: { "com.fate-roller/recent-rolls": [roll(1), roll(-1)] } }]);
    expect(got).toEqual([]);
  });

  it("funciona com o painel FECHADO: não depende de nada do painel (só broadcast + party)", async () => {
    // The bus has no action/popover API at all: the overlay listener does not consult the panel.
    const { bus, deliver } = fakeBus();
    const got: RollNotice[] = [];
    const n = createRollNotifier(bus, (r) => got.push(r));
    await n.start();
    deliver(encodeRollMessage(roll(-1)));
    expect(got.map((r) => r.die)).toEqual([-1]);
  });

  it("painel ABERTO: o histórico grava primeiro e mesmo assim a notificação acontece", async () => {
    // roomSync (panel) and the notifier listen to the same channel; whoever stores first must not
    // swallow the notification (this is why the overlay does not rely on onNew/storage).
    const { bus: notifyBus, deliver } = fakeBus();
    const roomBus: RoomBus = {
      ...notifyBus, roomId: "sala-1",
      getSelf: async () => ({ id: "user-a", connectionId: "conn-a", name: "Mestre", color: "#f00", metadata: {} }),
      send: async () => {}, setSnapshot: async () => {},
    };
    const stored = vi.fn();
    const sync = createRoomSync(roomBus, { onNew: stored });
    await sync.start();
    const got: RollNotice[] = [];
    const n = createRollNotifier(notifyBus, (r) => got.push(r));
    await n.start();
    deliver(encodeRollMessage(roll(1)));
    await new Promise((r) => setTimeout(r, 30));
    expect(stored).toHaveBeenCalledTimes(1);
    expect(got).toHaveLength(1);
  });

  it("várias rolagens seguidas + entregas repetidas: fila mostra cada uma uma vez, em ordem", async () => {
    const { bus, deliver } = fakeBus();
    const shown: string[] = [];
    // onChange also fires when only the pending count changes; record changes of the current item.
    const q = new NotificationQueue<RollNotice>((c) => c && shown.at(-1) !== c.id && shown.push(c.id));
    const n = createRollNotifier(bus, (r) => q.push(r));
    await n.start();
    const msgs: RollMessage[] = [encodeRollMessage(roll(1, "id-1aaaaa")), encodeRollMessage(roll(0, "id-2aaaaa")), encodeRollMessage(roll(-1, "id-3aaaaa"))];
    msgs.forEach((m) => deliver(m));
    msgs.forEach((m) => deliver(m)); // duplicates (e.g. retransmission)
    while (q.current) q.done(q.current.id);
    expect(shown).toEqual(["id-1aaaaa", "id-2aaaaa", "id-3aaaaa"]);
  });

  it("o protocolo não mudou: mensagem de um cliente antigo (v1, Fase 4) é aceita", async () => {
    const { bus, deliver } = fakeBus();
    const got: RollNotice[] = [];
    const n = createRollNotifier(bus, (r) => got.push(r));
    await n.start();
    const fromPhase4 = { v: 1, type: "roll", roll: roll(0) }; // exact Phase-4 wire format
    deliver(fromPhase4);
    expect(got).toHaveLength(1);
    expect(Object.keys(got[0]!).sort()).toEqual([...Object.keys(fromPhase4.roll), "color"].sort());
  });
});
