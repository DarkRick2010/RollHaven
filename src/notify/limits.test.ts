// Notification limits: bounded queue (newest rolls never wait behind a flood) and identity only from
// Owlbear in the corner overlay (same rule as the room history).
import { describe, expect, it, vi } from "vitest";
import { resolveRoll } from "../dice/fate";
import { encodeRollMessage, toSharedRoll } from "../sync/protocol";
import type { Member } from "../sync/roomSync";
import { createRollNotifier, type RollNotice } from "./notifier";
import { MAX_PENDING, MAX_WAIT_MS, NotificationQueue } from "./queue";

describe("fila de notificações limitada", () => {
  const item = (id: string) => ({ id });

  it("cheia: descarta as mais antigas que esperam; a da tela e as mais novas ficam, na ordem", () => {
    const shown: Array<string | null> = [];
    const q = new NotificationQueue<{ id: string }>((c) => shown.push(c?.id ?? null));
    for (let i = 0; i < 10; i++) q.push(item(`r${i}`));
    expect(q.current?.id).toBe("r0"); // never interrupted
    expect(q.pending).toBe(MAX_PENDING);
    expect(q.dropped).toBe(10 - 1 - MAX_PENDING);
    const order: string[] = [];
    while (q.current) {
      order.push(q.current.id);
      q.done(q.current.id);
    }
    expect(order).toEqual(["r0", "r6", "r7", "r8", "r9"]);
  });

  it("deduplicação continua: o mesmo id não entra duas vezes", () => {
    const q = new NotificationQueue<{ id: string }>(() => {});
    expect(q.push(item("a"))).toBe(true);
    expect(q.push(item("a"))).toBe(false);
    expect(q.pending).toBe(0);
  });

  it("notificação que esperou demais é pulada, não atrasa as seguintes", () => {
    let t = 0;
    const q = new NotificationQueue<{ id: string }>(() => {}, 500, () => t);
    q.push(item("na-tela"));
    q.push(item("velha"));
    t += MAX_WAIT_MS + 1;
    q.push(item("nova"));
    q.done("na-tela");
    expect(q.current?.id).toBe("nova");
    expect(q.dropped).toBe(1);
  });
});

describe("notificador: identidade só do Owlbear", () => {
  const roll = () => ({
    ...resolveRoll({ skill: { name: "Lutar", rating: 2 }, modifier: 0, target: { kind: "difficulty", value: 1 } }, 1),
    id: crypto.randomUUID(), at: Date.now(), characterName: "Ailin",
  });
  function harness() {
    let party: Member[] = [];
    let onParty: (m: Member[]) => void = () => {};
    let onMsg: (d: unknown, c: string) => void = () => {};
    const got: RollNotice[] = [];
    const n = createRollNotifier({
      getParty: async () => party,
      onPartyChange: (cb) => ((onParty = cb), () => {}),
      onMessage: (cb) => ((onMsg = cb), () => {}),
    }, (r) => got.push(r));
    return {
      got, n,
      send: (data: unknown, conn: string) => onMsg(data, conn),
      setParty(m: Member[]) { party = m; onParty(m); },
    };
  }

  it("remetente desconhecido: nada aparece com o nome da mensagem; aparece com o do Owlbear quando ele é identificado", async () => {
    const h = harness();
    await h.n.start();
    h.send(encodeRollMessage(toSharedRoll(roll(), { id: "user-gm", name: "Mestre" })), "conn-x");
    expect(h.got).toEqual([]);
    h.setParty([{ id: "user-real", connectionId: "conn-x", name: "Real", color: "#abcdef", metadata: {} }]);
    expect(h.got).toHaveLength(1);
    expect(h.got[0]).toMatchObject({ playerId: "user-real", playerName: "Real", color: "#abcdef" });
  });

  it("horário futuro é limitado ao recebimento", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 29, 12) });
    try {
      const h = harness();
      h.setParty([{ id: "u", connectionId: "c", name: "U", color: "#000000", metadata: {} }]);
      await h.n.start();
      h.send(encodeRollMessage(toSharedRoll({ ...roll(), at: Date.now() + 5 * 60_000 }, { id: "u", name: "U" })), "c");
      expect(h.got[0]!.at).toBe(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });
});
