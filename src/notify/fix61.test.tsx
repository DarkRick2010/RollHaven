// @vitest-environment jsdom
// Regression tests for Phase 6.1 (latency, invisible die, compact card, player accent).
import "fake-indexeddb/auto";
import { render } from "preact";
import { act } from "preact/test-utils";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faceTowardViewer, planDie } from "../dice/face3d";
import { resolveRoll, type FateDie } from "../dice/fate";
import { encodeRollMessage, SNAPSHOT_KEY, toSharedRoll } from "../sync/protocol";
import { createRoomSync, type Member, type RoomBus } from "../sync/roomSync";
import { Die3D } from "../ui/Die3D";
import { accentStyle, safeColor } from "./color";
import type { RollNotice } from "./notifier";
import { Overlay, type Source } from "./Overlay";
import { EMPTY_SIZE, fitSize } from "./popover";

let root: HTMLDivElement;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
  vi.useRealTimers();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

let n = 0;
const notice = (die: FateDie, color: string | null): RollNotice => ({
  ...toSharedRoll(
    { ...resolveRoll({ skill: { name: "Lutar", rating: 3 }, modifier: 0, target: { kind: "difficulty", value: 2 } }, die), id: `fix61-${++n}-aaaa`, at: Date.now(), characterName: `P${n}` },
    { id: `u${n}`, name: `Jogador ${n}` },
  ),
  color,
});

/** Records every animate() call: which element, which properties, and finish() calls. */
function mockAnimate() {
  const calls: Array<{ cls: string; props: string[]; finish: ReturnType<typeof vi.fn> }> = [];
  HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    const finish = vi.fn();
    calls.push({ cls: this.className, props: [...new Set(frames.flatMap((f) => Object.keys(f)))], finish });
    return { finished: new Promise(() => {}), cancel() {}, finish } as unknown as Animation;
  } as never;
  return calls;
}

describe("dado 3D: estrutura e visibilidade", () => {
  it("a animação começa já na montagem (sem esperar um quadro pintado)", () => {
    const calls = mockAnimate();
    render(<Die3D value={-1} id="sync-start" duration={1000} animate />, root); // no act(): layout effects only
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it("opacidade nunca é animada num elemento preserve-3d (evita o achatamento que esconde − e 0)", () => {
    const calls = mockAnimate();
    act(() => render(<Die3D value={0} id="flat" duration={1000} animate />, root));
    const withOpacity = calls.filter((c) => c.props.includes("opacity")).map((c) => c.cls);
    expect(withOpacity).not.toContain("die3d-cube");
    const css = readFileSync(resolve(import.meta.dirname, "../styles.css"), "utf8");
    const rule = (sel: string) => css.match(new RegExp(`\\${sel} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(".die3d-cube")).toContain("preserve-3d");
    expect(rule(".die3d-pos")).not.toContain("preserve-3d"); // the element with opacity is flat
    expect(rule(".die3d-pos")).toContain("perspective");
  });

  it("no fallback, as animações são concluídas: o dado nunca fica invisível no 1º quadro", () => {
    vi.useFakeTimers();
    const calls = mockAnimate();
    const onDone = vi.fn();
    act(() => render(<Die3D value={-1} id="fb" duration={1000} animate onDone={onDone} />, root));
    act(() => { vi.advanceTimersByTime(1100); });
    expect(onDone).toHaveBeenCalledTimes(1);
    for (const c of calls) expect(c.finish).toHaveBeenCalled();
  });

  it.each<[FateDie, string[]]>([[1, ["front", "back"]], [0, ["top", "bottom"]], [-1, ["right", "left"]]])(
    "resultado %i: em todo o giro há uma face voltada para quem olha, e termina numa face certa",
    (v, faces) => {
      const plan = planDie(v, `vis-${v}`);
      const start = { x: -25, y: 35, z: 0 };
      for (let t = 0; t <= 1.0001; t += 0.05) {
        const rot = { x: start.x + (plan.end.x - start.x) * t, y: start.y + (plan.end.y - start.y) * t, z: start.z + (plan.end.z - start.z) * t };
        expect(faceTowardViewer(rot)).toBeTruthy();
      }
      expect(faces).toContain(faceTowardViewer(plan.end));
    },
  );
});

describe("sobreposição: popover do tamanho exato do cartão", () => {
  // jsdom has no layout: give the card a real-looking measured size (fractional, like browsers).
  const CARD = { width: 324.4, height: 84.2 };
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const r = this.classList.contains("toast") ? CARD : { width: 0, height: 0 };
      return { ...r, x: 0, y: 0, top: 0, left: 0, right: r.width, bottom: r.height, toJSON() {} } as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("fitSize: o tamanho do cartão arredondado para cima, sem margem nem faixa reservada", () => {
    expect(fitSize(CARD)).toEqual({ width: 325, height: 85 });
    expect(EMPTY_SIZE).toEqual({ width: 0, height: 0 });
  });

  it("vazio: nada é pedido (continua 0×0); ao receber: exatamente o tamanho medido do cartão", () => {
    let push!: (r: RollNotice) => void;
    const source: Source = (p) => ((push = p), () => {});
    const resize = vi.fn();
    act(() => render(<Overlay source={source} resize={resize} />, root));
    expect(resize).not.toHaveBeenCalled(); // idle: stays 0×0
    act(() => push(notice(1, "#ff0000")));
    expect(resize).toHaveBeenCalledWith({ width: 325, height: 85 }); // no empty band above the card
    expect(root.querySelector(".toast")).not.toBeNull();
    // A second roll while showing does not resize again (same size: no flicker).
    act(() => push(notice(0, "#00ff00")));
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("três notificações seguidas: ordem, cor de cada remetente sem vazar, e tamanho certo do início ao fim", () => {
    vi.useFakeTimers();
    let push!: (r: RollNotice) => void;
    const resize = vi.fn();
    act(() => render(<Overlay source={(p) => ((push = p), () => {})} resize={resize} />, root));
    const a = notice(1, "#ff0000"), b = notice(-1, "#00ff00"), c = notice(0, null);
    act(() => { push(a); push(b); push(c); });
    const seen: Array<[string, string]> = [];
    for (let i = 0; i < 3; i++) {
      const el = root.querySelector(".toast") as HTMLElement;
      seen.push([el.querySelector(".toast-who strong")!.textContent!, el.style.getPropertyValue("--player")]);
      act(() => { vi.advanceTimersByTime(2600); }); // animation (fallback) → reveal
      act(() => { vi.advanceTimersByTime(5000); }); // hold
      act(() => { vi.advanceTimersByTime(400); }); // leave
    }
    expect(seen).toEqual([[a.characterName, "#ff0000"], [b.characterName, "#00ff00"], [c.characterName, ""]]);
    expect(root.querySelector(".toast")).toBeNull();
    // Grew once to the card, stayed while the queue had cards, back to 0×0 when empty.
    expect(resize.mock.calls.map((x) => x[0])).toEqual([{ width: 325, height: 85 }, { width: 0, height: 0 }]);
  });

  it("o cartão não encolhe dentro do popover 0×0 (senão o popover cresceria para o tamanho encolhido)", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../styles.css"), "utf8");
    const toast = css.match(/\n\.toast \{([^}]*)\}/)?.[1] ?? "";
    expect(toast).toMatch(/flex:\s*none/);
    expect(toast).toMatch(/width:\s*\d+px/);
    const overlay = css.match(/\n\.overlay \{([^}]*)\}/)?.[1] ?? "";
    expect(overlay).not.toMatch(/padding/); // no margin around the card = no empty popover area
  });

  it("a queda do dado na notificação fica dentro do cartão (sem espaço reservado acima)", () => {
    const calls: Array<{ cls: string; frames: Keyframe[] }> = [];
    HTMLElement.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
      calls.push({ cls: this.className, frames });
      return { finished: new Promise(() => {}), cancel() {}, finish() {} } as unknown as Animation;
    } as never;
    act(() => render(<Overlay source={(p) => (p(notice(-1, "#00f")), () => {})} />, root));
    const pos = calls.find((c) => c.cls === "die3d-pos")!;
    const ys = pos.frames.map((f) => String(f.transform ?? "")).map((t) => Number(/translate\([^,]+,\s*(-?[\d.]+)px\)/.exec(t)?.[1] ?? 0));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(-4); // never thrown from far above the card
  });
});

describe("cor de destaque", () => {
  it.each(["#e33", "#E3B469", "#11223344", "rgb(10, 20, 30)", "rgba(10,20,30,0.5)"])("aceita %s", (c) => expect(safeColor(c)).toBe(c));
  it.each(["red; background:url(x)", "url(javascript:x)", "", "  ", "expression(1)", "#12", null, undefined, 42 as unknown as string])(
    "recusa %s (a interface usa o destaque neutro)",
    (c) => {
      expect(safeColor(c)).toBeNull();
      expect(accentStyle(c)).toBeUndefined();
    },
  );
});

describe("latência no envio", () => {
  const me: Member = { id: "me", connectionId: "c-me", name: "Eu", color: "#f00", metadata: {} };
  function setup() {
    const events: string[] = [];
    let partyCb: ((m: Member[]) => void) | null = null;
    const others: Member[] = [{ id: "p1", connectionId: "c1", name: "P1", color: "#0f0", metadata: {} }];
    const bus: RoomBus = {
      roomId: `lat-${Math.random()}`, getSelf: async () => me, getParty: async () => others,
      send: async () => void events.push("send"), onMessage: () => () => {}, setSnapshot: async () => {},
      onPartyChange: (cb) => ((partyCb = cb), () => {}),
    };
    const sync = createRoomSync(bus, { onStored: () => events.push("stored") });
    const snap = (k: number) => [toSharedRoll({ ...resolveRoll({ skill: { name: "X", rating: 1 }, modifier: 0 }, 0), id: `snap-${k}-aaaa`, at: Date.now() - 1000, characterName: "P1" }, { id: "p1", name: "P1" })];
    return { sync, events, others, party: () => partyCb!, snap };
  }
  const local = () => ({ ...resolveRoll({ skill: { name: "Vontade", rating: 4 }, modifier: 0 }, 1), id: crypto.randomUUID(), at: Date.now(), characterName: "Ailin" });

  it("o broadcast sai antes de qualquer gravação, mesmo com o armazenamento ocupado", async () => {
    const { sync, events, others, party, snap } = setup();
    await sync.start();
    for (let k = 0; k < 30; k++) party()([{ ...others[0]!, metadata: { [SNAPSHOT_KEY]: snap(k) } }]); // 30 new rolls queued
    events.length = 0;
    const p = sync.publish(local());
    await Promise.resolve();
    expect(events[0]).toBe("send"); // nothing stored yet when the broadcast leaves
    await p;
  });

  it("mudanças repetidas da party sem novidades não geram trabalho de armazenamento", async () => {
    const { sync, events, others, party, snap } = setup();
    await sync.start();
    const same = [{ ...others[0]!, metadata: { [SNAPSHOT_KEY]: snap(1) } }];
    party()(same);
    await new Promise((r) => setTimeout(r, 30));
    const before = events.filter((e) => e === "stored").length;
    for (let i = 0; i < 50; i++) party()(same.map((m) => ({ ...m })));
    await new Promise((r) => setTimeout(r, 30));
    expect(events.filter((e) => e === "stored").length).toBe(before);
  });

  it("a mensagem enviada continua no formato da Fase 4 (protocolo inalterado)", async () => {
    const sent: unknown[] = [];
    const bus: RoomBus = {
      roomId: "fmt", getSelf: async () => me, getParty: async () => [], send: async (m) => void sent.push(m),
      onMessage: () => () => {}, onPartyChange: () => () => {}, setSnapshot: async () => {},
    };
    const sync = createRoomSync(bus);
    await sync.start();
    const l = local();
    await sync.publish(l);
    expect(sent[0]).toEqual(encodeRollMessage(toSharedRoll(l, { id: "me", name: "Eu" })));
  });
});
