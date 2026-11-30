// @vitest-environment jsdom
// User-facing flows against the real components and storage (outside Owlbear: local session).
import "fake-indexeddb/auto";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { listRolls } from "../dice/history";
import { getFx } from "../fx/settings";
import type { Session } from "../obr";
import { emptySheet } from "../sheet/model";
import { getSheet, saveSheet, setActiveSheetId } from "../sheet/store";
import { currentDbName } from "../storage/db";
import { addRoomRolls, listRoomRolls, purgeIdleRooms, ROOM_HISTORY_TTL_MS } from "../sync/roomHistory";
import { SheetHeader } from "./CharacterCard";
import { SheetEditor } from "./SheetEditor";
import { useCampaign, type CampaignApi } from "./useCampaign";
import { recoverDraft, useSheets } from "./useSheets";

// Only the save fails when asked to: everything else is the real campaign module.
const failSave = vi.hoisted(() => ({ on: false }));
vi.mock("../share/campaign", async (orig) => {
  const real = await orig<typeof import("../share/campaign")>();
  return { ...real, saveCampaign: (...a: Parameters<typeof real.saveCampaign>) => (failSave.on ? Promise.reject(new Error("disco cheio")) : real.saveCampaign(...a)) };
});

const root = document.createElement("div");
document.body.append(root);
afterEach(() => act(() => render(null, root)));
const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const byText = (sel: string, text: string) => [...root.querySelectorAll<HTMLElement>(sel)].find((e) => e.textContent?.includes(text));

describe("painel completo (fora do Owlbear)", () => {
  it("rolar a partir da ficha: resultado do motor 1dF na tela, no histórico pessoal; intervalo entre rolagens", async () => {
    const s = await saveSheet({ ...emptySheet(), name: "Ailin", skills: [{ name: "Lutar", rating: 3 }] });
    await setActiveSheetId(s.id);
    act(() => render(<App />, root));
    for (let i = 0; i < 50 && !root.querySelector("#roll-button"); i++) await wait(20);
    const before = (await listRolls()).length;
    act(() => root.querySelector<HTMLButtonElement>("#roll-button")!.click());
    await wait(60);
    const total = root.querySelector(".total-value")?.textContent ?? "";
    expect(total).toMatch(/^[+−-]?\d+$/); // revealed (no animation in this test browser)
    expect((await listRolls()).length).toBe(before + 1);
    const [last] = await listRolls();
    expect(last).toMatchObject({ characterName: "Ailin", skill: { name: expect.any(String) } });
    expect([-1, 0, 1]).toContain(last!.die);
    expect(last!.total).toBe(last!.die + last!.skill.rating + last!.modifier);
    // A second click right away is refused (sender throttle), nothing rolled.
    act(() => root.querySelector<HTMLButtonElement>("#roll-button")!.click());
    await wait();
    expect((await listRolls()).length).toBe(before + 1);
    expect(root.textContent).toContain("Aguarde um instante");
  });
});

describe("editor completo", () => {
  it("não confirma ficha sem nome; confirma com o nome limpo", () => {
    const onConfirm = vi.fn();
    act(() => render(<SheetEditor initial={emptySheet()} onCancel={() => {}} onConfirm={onConfirm} />, root));
    const confirm = root.querySelector<HTMLButtonElement>("button.primary")!;
    expect(confirm.disabled).toBe(true);
    const name = root.querySelector<HTMLInputElement>("input")!;
    act(() => {
      name.value = "  Ailin Ravel  ";
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(root.querySelector<HTMLButtonElement>("button.primary")!.disabled).toBe(false);
    act(() => root.querySelector<HTMLButtonElement>("button.primary")!.click());
    expect(onConfirm.mock.calls[0]![0].name).toBe("Ailin Ravel");
  });
});

describe("menu ⋯", () => {
  const props = (over: Record<string, unknown> = {}) => ({
    sheets: [], active: { ...emptySheet(), name: "Ailin" }, busy: false, notice: null, saveStatus: "saved" as const, conflict: null,
    lastRoll: null, onSelect() {}, onImportPdf() {}, onImportJson() {}, onEdit() {}, onNew() {}, onExport() {}, onCopyJson() {},
    onDelete() {}, onChange() {}, onResolveConflict() {}, onRetrySave() {}, onRollSkill() {}, picker: null, ...over,
  });

  it("compartilhar com o mestre aparece só quando se aplica e desliga ao clicar", () => {
    const onChange = vi.fn();
    act(() => render(<SheetHeader {...props({ share: { on: true, onChange } })} />, root));
    const box = byText("label", "Compartilhar com o mestre")!.querySelector("input")!;
    expect(box.checked).toBe(true);
    act(() => box.click());
    expect(onChange).toHaveBeenCalledWith(false);
    act(() => render(<SheetHeader {...props({ share: null })} />, root));
    expect(root.textContent).not.toContain("Compartilhar com o mestre");
  });

  it("som dos dados e dos resultados ligam separados; volume desativado quando a categoria está desligada", () => {
    act(() => render(<SheetHeader {...props()} />, root));
    const dice = byText(".sound-group", "Som dos dados")!;
    const result = byText(".sound-group", "Sons dos resultados")!;
    expect(dice.querySelector<HTMLInputElement>("input[type=range]")!.disabled).toBe(true);
    act(() => dice.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(getFx()).toMatchObject({ diceSound: true, resultSound: false });
    expect(dice.querySelector<HTMLInputElement>("input[type=range]")!.disabled).toBe(false);
    expect(result.querySelector<HTMLInputElement>("input[type=range]")!.disabled).toBe(true);
  });
});

describe("persistência e limites", () => {
  let api: ReturnType<typeof useSheets>;
  function Probe() {
    api = useSheets();
    return null;
  }

  it("painel fechado no meio de um salvamento: a cópia de emergência é recuperada ao reabrir", async () => {
    const s = await saveSheet({ ...emptySheet(), name: "Ailin", fatePoints: 1 });
    localStorage.setItem(`fate-roller.draft:${currentDbName()}`, JSON.stringify({ ...s, fatePoints: 4, updatedAt: s.updatedAt + 1000 }));
    act(() => render(<Probe />, root));
    for (let i = 0; i < 50 && !api.loaded; i++) await wait(20);
    expect((await getSheet(s.id))!.fatePoints).toBe(4);
    expect(api.notice?.text).toContain("recuperadas");
    expect(localStorage.getItem(`fate-roller.draft:${currentDbName()}`)).toBeNull();
  });

  it("cópia de emergência de uma revisão antiga nunca sobrescreve uma versão mais nova", async () => {
    const s = await saveSheet({ ...emptySheet(), name: "Ailin", fatePoints: 1 });
    const newer = await saveSheet({ ...s, fatePoints: 2 });
    localStorage.setItem(`fate-roller.draft:${currentDbName()}`, JSON.stringify({ ...s, fatePoints: 9, updatedAt: newer.updatedAt + 1000 }));
    expect(await recoverDraft()).toBeNull();
    expect((await getSheet(s.id))!.fatePoints).toBe(2);
  });

  it("JSON grande demais é recusado pelo tamanho, sem ler o arquivo", async () => {
    act(() => render(<Probe />, root));
    for (let i = 0; i < 50 && !api.loaded; i++) await wait(20);
    const text = vi.fn(async () => "{}");
    await act(async () => { await api.importJson({ size: 50_000_000, text } as unknown as File); });
    expect(text).not.toHaveBeenCalled();
    expect(api.notice).toMatchObject({ error: true });
    expect(api.notice?.text).toContain("grande demais");
  });

  it("falha ao salvar categorias aparece para o mestre (não é engolida)", async () => {
    let c!: CampaignApi;
    const gm: Session = { id: "gm", roomId: "r-cat", name: "M", role: "GM", color: "#fff", inOwlbear: true };
    function Cat() {
      c = useCampaign(gm);
      return null;
    }
    act(() => render(<Cat />, root));
    await wait();
    failSave.on = true;
    act(() => c.addCategory("Vilões", null));
    await wait();
    expect(c.saveError).toContain("disco cheio");
    expect(c.campaign.categories.some((x) => x.name === "Vilões")).toBe(true); // screen keeps the change
    failSave.on = false;
    act(() => c.addCategory("Aliados", null));
    await wait();
    expect(c.saveError).toBeNull();
  });

  it("salas sem uso há 90 dias perdem o histórico; a sala atual e as recentes ficam", async () => {
    const now = Date.now();
    const r = (roomId: string, receivedAt: number) => ({
      id: crypto.randomUUID(), at: receivedAt, playerId: "p", playerName: "P", characterName: "C",
      skill: { name: "S", rating: 1 }, die: 0 as const, modifier: 0, total: 1, target: null, shifts: null, outcome: null,
      roomId, color: null, receivedAt,
    });
    const old = now - ROOM_HISTORY_TTL_MS - 1;
    await addRoomRolls([r("antiga", old), r("recente", now - 1000), r("atual", old)]);
    expect(await purgeIdleRooms("atual", now)).toBe(1);
    expect(await listRoomRolls("antiga")).toEqual([]);
    expect(await listRoomRolls("recente")).toHaveLength(1);
    expect(await listRoomRolls("atual")).toHaveLength(1);
  });
});

