// @vitest-environment jsdom
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planDie } from "../dice/face3d";
import { resolveRoll, type FateDie } from "../dice/fate";
import { DEFAULT_FX, ROLL_DURATION_MS } from "../fx/settings";
import { toSharedRoll } from "../sync/protocol";
import { Die3D } from "../ui/Die3D";
import type { RollNotice } from "./notifier";
import { HOLD_MS, NotifyCard } from "./NotifyCard";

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

const notice = (die: FateDie, id = "abcdefgh-0001"): RollNotice => ({
  ...toSharedRoll(
    { ...resolveRoll({ skill: { name: "Lutar", rating: 3 }, modifier: 1, target: { kind: "difficulty", value: 2 } }, die), id, at: Date.now(), characterName: "Ailin" },
    { id: "u", name: "Jogadora" },
  ),
  color: "#8aa4ff",
});

describe("dado 3D", () => {
  it.each<[FateDie, string]>([[1, "mais"], [0, "branco"], [-1, "menos"]])("valor %i: rótulo e rotação final da face planejada", (v, label) => {
    const onDone = vi.fn();
    act(() => render(<Die3D value={v} id="roll-x" duration={1000} animate onDone={onDone} />, root));
    expect(root.querySelector(".die3d-stage")!.getAttribute("aria-label")).toBe(`dado ${label}`);
    const p = planDie(v, "roll-x").end;
    expect((root.querySelector(".die3d-cube") as HTMLElement).style.transform).toBe(`rotateX(${p.x}deg) rotateY(${p.y}deg) rotateZ(${p.z}deg)`);
    expect(root.querySelectorAll(".die3d-face")).toHaveLength(6);
    expect(onDone).toHaveBeenCalledTimes(1); // jsdom has no animation: final state immediately
  });

  it("sem animação (preferência desligada) revela na hora", () => {
    HTMLElement.prototype.animate = vi.fn() as never;
    const onDone = vi.fn();
    act(() => render(<Die3D value={0} id="r" duration={1000} animate={false} onDone={onDone} />, root));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(HTMLElement.prototype.animate).not.toHaveBeenCalled();
  });

  it("regressão: se o navegador não resolver 'finished' (aba/quadro oculto), o resultado aparece mesmo assim", () => {
    vi.useFakeTimers();
    HTMLElement.prototype.animate = (() => ({ finished: new Promise(() => {}), cancel() {}, finish() {} })) as never;
    const onDone = vi.fn();
    act(() => render(<Die3D value={1} id="r" duration={1000} animate onDone={onDone} />, root));
    expect(onDone).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1100); });
    expect(onDone).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onDone).toHaveBeenCalledTimes(1); // only once
  });
});

describe("cartão de notificação", () => {
  const animating = () => {
    vi.useFakeTimers();
    HTMLElement.prototype.animate = (() => ({ finished: new Promise(() => {}), cancel() {}, finish() {} })) as never;
  };

  it("o total e a classificação só aparecem depois que o dado para", () => {
    animating();
    act(() => render(<NotifyCard notice={notice(1)} pending={0} fx={DEFAULT_FX} onFinished={() => {}} />, root));
    expect(root.querySelector(".toast-total")).toBeNull();
    expect(root.textContent).toContain("Ailin");
    expect(root.textContent).toContain("Jogadora");
    expect(root.textContent).toContain("Lutar");
    act(() => { vi.advanceTimersByTime(ROLL_DURATION_MS.normal + 100); });
    expect(root.querySelector(".toast-total")!.textContent).toBe("+5");
    expect(root.querySelector(".toast-outcome .outcome-text")!.textContent).toBe("Sucesso com Estilo");
  });

  it("some sozinha depois do tempo de exibição; mais rápido quando há fila", () => {
    for (const [pending, hold] of [[0, HOLD_MS.alone], [3, HOLD_MS.queued]] as const) {
      animating();
      const onFinished = vi.fn();
      act(() => render(<NotifyCard key={pending} notice={notice(0, `id-${pending}-abcdef`)} pending={pending} fx={DEFAULT_FX} onFinished={onFinished} />, root));
      act(() => { vi.advanceTimersByTime(ROLL_DURATION_MS.normal + 100); });
      act(() => { vi.advanceTimersByTime(hold - 50); });
      expect(onFinished).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(100); }); // hold ends → exit animation starts (its timer is set by an effect)
      expect(onFinished).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(300); }); // exit animation (220 ms) done
      expect(onFinished).toHaveBeenCalledTimes(1);
      act(() => render(null, root));
      vi.useRealTimers();
    }
  });

  it("mostra a cor do jogador e quantas rolagens aguardam", () => {
    act(() => render(<NotifyCard notice={notice(-1)} pending={2} fx={{ ...DEFAULT_FX, animations: false }} onFinished={() => {}} />, root));
    expect((root.querySelector(".toast") as HTMLElement).style.getPropertyValue("--player")).toBe("#8aa4ff");
    expect(root.querySelector(".toast-more")!.textContent).toBe("+2");
    expect(root.querySelector(".toast-total")!.textContent).toBe("+3");
    expect(root.querySelector(".toast-outcome .outcome-text")!.textContent).toBe("Sucesso");
  });
});
