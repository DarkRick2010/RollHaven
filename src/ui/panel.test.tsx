// @vitest-environment jsdom
import { render } from "preact";
import { act } from "preact/test-utils";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveRoll, type RollInput } from "../dice/fate";
import { emptySheet, type Sheet, type Skill } from "../sheet/model";
import { encodeRollMessage, toSharedRoll } from "../sync/protocol";
import { RollCard } from "./RollCard";
import { SheetPanel } from "./SheetPanel";

let root: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});

const SECRET = "SEGREDO-PRIVADO";
const sheet = (): Sheet => ({
  ...emptySheet(), name: "Ailin", highConcept: `Conceito ${SECRET}`, trouble: `Dificuldade ${SECRET}`,
  aspects: [`Aspecto ${SECRET}`],
  skills: [{ name: "Vontade", rating: 4 }, { name: "Lutar", rating: 3 }],
  stunts: [{ name: `Proeza ${SECRET}`, text: SECRET }], extras: SECRET, description: SECRET,
});

/** Panel wired to real state, like useSheets.update does. */
function Harness({ initial, onRollSkill = () => {}, spy }: { initial: Sheet; onRollSkill?(s: Skill): void; spy?(s: Sheet): void }) {
  const [s, setS] = useState(initial);
  return <SheetPanel sheet={s} onRollSkill={onRollSkill} onChange={(fn) => setS((prev) => { const next = fn(prev); spy?.(next); return next; })} />;
}

const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const byLabel = (label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const click = (el: Element) => act(() => (el as HTMLElement).click());
const type = (el: Element, value: string) =>
  act(() => {
    (el as HTMLInputElement).value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const openSection = (id: string) =>
  act(() => {
    const d = $<HTMLDetailsElement>(`.section[data-section="${id}"]`);
    d.open = true;
    d.dispatchEvent(new Event("toggle"));
  });

describe("painel compacto", () => {
  it("começa com todas as seções recolhidas e mostra as contagens", () => {
    act(() => render(<Harness initial={sheet()} />, root));
    const sections = [...root.querySelectorAll<HTMLDetailsElement>(".section")];
    expect(sections.map((d) => d.dataset.section)).toEqual(["aspects", "skills", "stunts", "resources", "extras", "description"]);
    expect(sections.every((d) => !d.open)).toBe(true);
    expect($(".section[data-section=skills] .count").textContent).toBe("2");
  });

  it("lembra quais seções estavam abertas (reabrir a extensão)", () => {
    act(() => render(<Harness initial={sheet()} />, root));
    openSection("resources");
    act(() => render(null, root));
    act(() => render(<Harness initial={sheet()} />, root));
    expect($<HTMLDetailsElement>(".section[data-section=resources]").open).toBe(true);
    expect($<HTMLDetailsElement>(".section[data-section=aspects]").open).toBe(false);
  });

  it("funciona sem localStorage (modo privado)", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => act(() => render(<Harness initial={sheet()} />, root))).not.toThrow();
    spy.mockRestore();
  });

  it("edição no lugar: proezas viram campos ao clicar em Editar e voltam ao concluir", () => {
    const spy = vi.fn();
    act(() => render(<Harness initial={sheet()} spy={spy} />, root));
    openSection("stunts");
    click($(".section[data-section=stunts] .edit-toggle"));
    type(byLabel("Nome da proeza"), "Golpe Duplo");
    click([...root.querySelectorAll("button")].find((b) => b.textContent === "+ Proeza")!);
    expect(spy.mock.calls.at(-1)![0].stunts).toEqual([{ name: "Golpe Duplo", text: SECRET }, { name: "", text: "" }]);
    click($(".section[data-section=stunts] .edit-toggle"));
    expect($(".section[data-section=stunts] dt").textContent).toBe("Golpe Duplo");
  });
});

describe("recursos", () => {
  it("pontos de destino: + e −, nunca abaixo de zero", () => {
    const spy = vi.fn();
    act(() => render(<Harness initial={sheet()} spy={spy} />, root));
    openSection("resources");
    expect((byLabel("Diminuir Pontos de destino") as HTMLButtonElement).disabled).toBe(true);
    click(byLabel("Aumentar Pontos de destino"));
    click(byLabel("Aumentar Pontos de destino"));
    click(byLabel("Diminuir Pontos de destino"));
    expect(spy.mock.calls.at(-1)![0].fatePoints).toBe(1);
  });

  it("estresse: marcar e desmarcar caixas", () => {
    const spy = vi.fn();
    act(() => render(<Harness initial={sheet()} spy={spy} />, root));
    openSection("resources");
    click(byLabel("Físico caixa 3"));
    expect(spy.mock.calls.at(-1)![0].stress[0].boxes.map((b: { checked: boolean }) => b.checked)).toEqual([false, false, true, false]);
    click(byLabel("Físico caixa 3"));
    expect(spy.mock.calls.at(-1)![0].stress[0].boxes[2].checked).toBe(false);
  });

  it("duas edições antes de uma nova renderização não se perdem (regressão)", () => {
    const spy = vi.fn();
    act(() => render(<Harness initial={sheet()} spy={spy} />, root));
    openSection("resources");
    // Both clicks inside ONE act: no re-render between them, like very fast clicks.
    act(() => {
      byLabel("Físico caixa 1").click();
      byLabel("Físico caixa 2").click();
    });
    expect((spy.mock.calls.at(-1)![0] as Sheet).stress[0]!.boxes.map((b) => b.checked)).toEqual([true, true, false, false]);
  });

  it("no modo configurar, a caixa vira só o campo de valor (sem marcar por engano)", () => {
    act(() => render(<Harness initial={sheet()} />, root));
    openSection("resources");
    click($(".section[data-section=resources] .edit-toggle"));
    expect(root.querySelector('[aria-label="Físico caixa 1"]')).toBeNull();
    expect(byLabel("Valor da caixa 1")).not.toBeNull();
    expect($(".section[data-section=resources]").classList.contains("editing")).toBe(true);
  });

  it("consequências: texto editável direto, sem modo de edição", () => {
    const spy = vi.fn();
    act(() => render(<Harness initial={sheet()} spy={spy} />, root));
    openSection("resources");
    type(byLabel("Consequência Moderada 4"), "Costela quebrada");
    expect(spy.mock.calls.at(-1)![0].consequences[2]).toEqual({ label: "Moderada", value: 4, text: "Costela quebrada" });
  });

  it("estrutura configurável: adicionar caixa, mudar valor, remover trilha, nova consequência", () => {
    const spy = vi.fn();
    act(() => render(<Harness initial={sheet()} spy={spy} />, root));
    openSection("resources");
    click($(".section[data-section=resources] .edit-toggle"));
    click(byLabel("Adicionar caixa em Mental"));
    let last = spy.mock.calls.at(-1)![0] as Sheet;
    expect(last.stress[1]!.boxes.map((b) => b.value)).toEqual([1, 2, 3, 4, 5]);
    type(byLabel("Valor da caixa 1"), "2");
    last = spy.mock.calls.at(-1)![0];
    expect(last.stress[0]!.boxes[0]!.value).toBe(2);
    click(byLabel("Remover trilha Mental"));
    expect((spy.mock.calls.at(-1)![0] as Sheet).stress.map((t) => t.label)).toEqual(["Físico"]);
    click([...root.querySelectorAll("button")].find((b) => b.textContent === "+ Consequência")!);
    expect((spy.mock.calls.at(-1)![0] as Sheet).consequences).toHaveLength(5);
  });
});

describe("rolagens pelas perícias", () => {
  it("clicar numa perícia entrega a perícia com o nível da ficha", () => {
    const onRollSkill = vi.fn();
    act(() => render(<Harness initial={sheet()} onRollSkill={onRollSkill} />, root));
    openSection("skills");
    click([...root.querySelectorAll(".skill-chip")].find((b) => b.textContent === "Lutar")!);
    expect(onRollSkill).toHaveBeenCalledWith({ name: "Lutar", rating: 3 });
  });

  it("a perícia escolhida chega pré-selecionada no teste existente e usa o 1dF", () => {
    const onRoll = vi.fn<(i: RollInput) => void>();
    act(() => render(<RollCard sheet={sheet()} error={null} skillName="Lutar" onSkillChange={() => {}} onRoll={onRoll} />, root));
    expect($<HTMLSelectElement>("#roll-card select").selectedOptions[0]!.textContent).toBe("+3 Lutar");
    click($("#roll-button"));
    const input = onRoll.mock.calls[0]![0];
    expect(input.skill).toEqual({ name: "Lutar", rating: 3 });
    // O mesmo motor: dado + perícia + modificador.
    expect(([-1, 0, 1] as const).map((d) => resolveRoll(input, d).total)).toEqual([2, 3, 4]);
  });

  it("perícia renomeada ou removida não quebra o teste (volta para a primeira)", () => {
    act(() => render(<RollCard sheet={sheet()} error={null} skillName="Inexistente" onSkillChange={() => {}} onRoll={() => {}} />, root));
    expect($<HTMLSelectElement>("#roll-card select").selectedOptions[0]!.textContent).toBe("+4 Vontade");
  });
});

describe("privacidade", () => {
  it("rolar pela ficha não envia aspectos, proezas, extras nem descrição", () => {
    const onRoll = vi.fn<(i: RollInput) => void>();
    const s = sheet();
    act(() => render(<RollCard sheet={s} error={null} skillName="Lutar" onSkillChange={() => {}} onRoll={onRoll} />, root));
    click($("#roll-button"));
    const record = { ...resolveRoll(onRoll.mock.calls[0]![0], 1), id: "abcdefgh-1234", at: Date.now(), characterName: s.name };
    const wire = JSON.stringify(encodeRollMessage(toSharedRoll(record, { id: "u", name: "Jogador" })));
    expect(wire).not.toContain(SECRET);
    expect(wire).not.toMatch(/stress|consequences|fatePoints|stunts|aspects/);
  });
});

describe("modo expandido", () => {
  it("usa action.setWidth/setHeight do SDK e lembra a preferência", async () => {
    vi.resetModules();
    const setWidth = vi.fn(async () => {});
    const setHeight = vi.fn(async () => {});
    vi.doMock("@owlbear-rodeo/sdk", () => ({ default: { isAvailable: true, action: { setWidth, setHeight } } }));
    const { setExpanded, getExpanded, PANEL_SIZE } = await import("../obr");
    await setExpanded(true);
    expect(setWidth).toHaveBeenLastCalledWith(PANEL_SIZE.expanded.width);
    expect(setHeight).toHaveBeenLastCalledWith(PANEL_SIZE.expanded.height);
    expect(getExpanded()).toBe(true);
    await setExpanded(false);
    expect(setWidth).toHaveBeenLastCalledWith(PANEL_SIZE.compact.width);
    expect(getExpanded()).toBe(false);
    vi.doUnmock("@owlbear-rodeo/sdk");
  });

  it("o tamanho compacto é o mesmo do manifesto", async () => {
    const { PANEL_SIZE } = await import("../obr");
    const manifest = (await import("../../public/manifest.json")).default;
    expect(PANEL_SIZE.compact).toEqual({ width: manifest.action.width, height: manifest.action.height });
  });
});
