// @vitest-environment jsdom
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../obr";
import { emptySheet, type Sheet } from "../sheet/model";
import { defaultCampaign, placeItem, addCategory, removeCategory, GROUPS } from "../share/campaign";
import { newCopy } from "../share/copies";
import { CharacterPicker } from "./CharacterPicker";
import type { CampaignApi } from "./useCampaign";
import { stamp } from "./useSheets";

const root = document.createElement("div");
document.body.append(root);
afterEach(() => act(() => render(null, root)));

const player: Session = { id: "p1", roomId: "r1", name: "Ana", role: "PLAYER", color: "#fff", inOwlbear: true };
const gm: Session = { ...player, id: "gm", name: "Mestre", role: "GM" };
const sheet = (name: string, extra: Partial<Sheet> = {}): Sheet => ({ ...emptySheet(), name, roomId: "r1", ...extra });

function api(over: Partial<CampaignApi> = {}): CampaignApi {
  return {
    gm: false, copies: [], campaign: defaultCampaign(), hiddenCount: 0, open: null, openView: null,
    openCopy: vi.fn(), closeCopy: vi.fn(), editOpen: vi.fn(), resolve: vi.fn(), hide: vi.fn(), restoreHidden: vi.fn(),
    addCategory: vi.fn(), renameCategory: vi.fn(), removeCategory: vi.fn(), moveCategory: vi.fn(),
    toggleCategory: vi.fn(), place: vi.fn(), unplace: vi.fn(), ...over,
  } as CampaignApi;
}

const onDelete = vi.fn();
const onHideCopy = vi.fn();
function show(session: Session, sheets: Sheet[], activeId: string | null, campaign: CampaignApi, onSelect = vi.fn()) {
  onDelete.mockReset();
  onHideCopy.mockReset();
  act(() => render(
    <CharacterPicker session={session} sheets={sheets} activeId={activeId} campaign={campaign} onSelect={onSelect}
      onOpenCopy={campaign.openCopy} onNew={vi.fn()} onNewNpc={vi.fn()} onImportPdf={vi.fn()} onImportJson={vi.fn()}
      onDelete={onDelete} onHideCopy={onHideCopy} />,
    root,
  ));
  act(() => root.querySelector<HTMLButtonElement>(".char-pick")!.click());
  return onSelect;
}

const texts = (sel: string) => [...root.querySelectorAll(sel)].map((e) => e.textContent?.trim());

describe("seletor de personagens", () => {
  it("jogador: nome no cabeçalho, só as próprias fichas, ativa destacada, troca ao clicar", () => {
    const a = sheet("Ailin Ravel", { shareWithGm: true });
    const b = sheet("Bruna", { shareWithGm: false });
    const onSelect = show(player, [a, b], a.id, api());
    expect(root.querySelector(".char-pick .char-name")?.textContent).toBe("Ailin Ravel");
    expect(texts(".pick-name")).toEqual(["Ailin Ravel", "Bruna"]);
    expect(root.querySelector(".pick-row.on .pick-name")?.textContent).toBe("Ailin Ravel");
    expect(root.textContent).toContain("compartilhada");
    expect(root.textContent).not.toContain("Campanha desta sala");
    expect(root.textContent).not.toContain("Novo NPC");
    act(() => [...root.querySelectorAll<HTMLButtonElement>(".pick-item")][1]!.click());
    expect(onSelect).toHaveBeenCalledWith(b.id);
    expect(root.querySelector(".picker-panel")).toBeNull(); // closes after choosing
  });

  it("mestre: categorias padrão, fichas dos jogadores com dono, NPCs, grupos e mover", () => {
    const npc = sheet("Capanga", { kind: "npc" });
    const boss = sheet("Chefão", { kind: "npc" });
    const copy = newCopy("r1", "p1", "Ana", "s1", 0);
    copy.sheet.name = "Ailin";
    let camp = addCategory(defaultCampaign(), "Gangue", GROUPS, "g1");
    camp = placeItem(camp, boss.id, "g1");
    const c = api({ gm: true, copies: [copy], campaign: camp });
    show(gm, [npc, boss, sheet("Minha PC")], null, c);
    expect(texts(".pick-cat-toggle > span:nth-of-type(1)")).toEqual(["Jogadores", "NPCs", "Grupos de NPCs", "Gangue"]);
    expect(root.textContent).toContain("de Ana");
    expect(texts("section:first-of-type .pick-name")).toEqual(["Minha PC"]); // the GM's own sheet stays in "Minhas fichas"
    const players = root.querySelector(".pick-cat")!;
    expect(players.textContent).toContain("Ailin"); // received from a player
    expect(players.textContent).not.toContain("Minha PC");
    const gangue = [...root.querySelectorAll(".pick-cat.group")].find((e) => e.textContent?.includes("Gangue"))!;
    expect(gangue.textContent).toContain("Chefão");
    act(() => [...root.querySelectorAll<HTMLButtonElement>(".pick-item")].find((b) => b.textContent?.includes("Ailin"))!.click());
    expect(c.openCopy).toHaveBeenCalledWith(copy.key);

    act(() => root.querySelector<HTMLButtonElement>(".char-pick")!.click());
    const move = root.querySelector<HTMLSelectElement>(`select[aria-label="Mover Capanga para"]`)!;
    act(() => {
      move.value = "g1";
      move.dispatchEvent(new Event("change"));
    });
    expect(c.place).toHaveBeenCalledWith(npc.id, "g1");
  });

  it("categoria recolhida esconde os itens; padrões não têm 'Excluir'", () => {
    const c = api({ gm: true, campaign: { ...defaultCampaign(), collapsed: ["npcs"] } });
    show(gm, [sheet("Capanga", { kind: "npc" })], null, c);
    expect(root.textContent).not.toContain("Capanga");
    expect(root.textContent).not.toContain("Excluir categoria");
  });
});

describe("dono e sala de fichas novas", () => {
  it("preenche dono, autor e sala sem trocar o autor original", () => {
    const s = stamp({ ...emptySheet(), author: { id: "x", name: "Autor" } }, player);
    expect(s.owner).toEqual({ id: "p1", name: "Ana" });
    expect(s.author).toEqual({ id: "x", name: "Autor" });
    expect(s.roomId).toBe("r1");
  });
});

describe("mestre organiza fichas compartilhadas (correção)", () => {
  const named = () => {
    const c = newCopy("r1", "p1", "Ana", "s1", 0);
    c.sheet.name = "Ailin Ravel";
    return c;
  };
  const choose = (label: string, value: string) => act(() => {
    const sel = root.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    sel.value = value;
    sel.dispatchEvent(new Event("change"));
  });

  it("ficha compartilhada tem botão de mover visível e vai para categoria personalizada", () => {
    const copy = named();
    const c = api({ gm: true, copies: [copy], campaign: addCategory(defaultCampaign(), "Antagonistas", null, "ant") });
    show(gm, [], null, c);
    const row = [...root.querySelectorAll(".pick-row")].find((r) => r.textContent?.includes("Ailin Ravel"))!;
    expect(row.querySelector(".pick-move svg")).not.toBeNull(); // visible control, not a bare arrow
    expect(row.querySelector(".pick-move")?.getAttribute("title")).toBe("Mover para outra categoria");
    choose("Mover Ailin Ravel para", "ant");
    expect(c.place).toHaveBeenCalledWith(copy.key, "ant");
  });

  it("move entre categorias e mostra no lugar novo, ainda 'de Ana'", () => {
    const copy = named();
    let camp = addCategory(defaultCampaign(), "Antagonistas", null, "ant");
    camp = placeItem(camp, copy.key, "ant");
    const c = api({ gm: true, copies: [copy], campaign: camp });
    show(gm, [], null, c);
    const ant = [...root.querySelectorAll(".pick-cat")].find((e) => e.querySelector(".pick-cat-toggle")?.textContent?.includes("Antagonistas"))!;
    expect(ant.textContent).toContain("Ailin Ravel");
    expect(ant.textContent).toContain("de Ana");
    choose("Mover Ailin Ravel para", "npcs");
    expect(c.place).toHaveBeenCalledWith(copy.key, "npcs");
  });

  it("ficha importada pelo mestre fica em 'Minhas fichas', não em 'Jogadores'", () => {
    const mine = sheet("PC do Mestre", { source: { kind: "pdf", fileName: "mestre.pdf" }, owner: { id: "gm", name: "Mestre" } });
    const copy = named();
    show(gm, [mine], null, api({ gm: true, copies: [copy] }));
    expect(texts("section:first-of-type .pick-name")).toEqual(["PC do Mestre"]);
    const players = [...root.querySelectorAll(".pick-cat")].find((e) => e.querySelector(".pick-cat-toggle")?.textContent?.includes("Jogadores"))!;
    expect(players.textContent).toContain("Ailin Ravel");
    expect(players.textContent).not.toContain("PC do Mestre");
  });

  it("ficha própria movida para categoria personalizada aparece lá como 'sua' e pode voltar", () => {
    const mine = sheet("PC do Mestre");
    let camp = addCategory(defaultCampaign(), "Antagonistas", null, "ant");
    const c0 = api({ gm: true, campaign: camp });
    show(gm, [mine, sheet("Outra sala", { roomId: "r2" })], null, c0);
    choose("Mover PC do Mestre para", "ant");
    expect(c0.place).toHaveBeenCalledWith(mine.id, "ant");

    camp = placeItem(camp, mine.id, "ant");
    act(() => render(null, root)); // "reopen the panel" with the saved organization
    const c = api({ gm: true, campaign: camp });
    show(gm, [mine, sheet("Outra sala", { roomId: "r2" })], null, c);
    expect(texts("section:first-of-type .pick-name")).toEqual(["Outra sala"]);
    const ant = [...root.querySelectorAll(".pick-cat")].find((e) => e.querySelector(".pick-cat-toggle")?.textContent?.includes("Antagonistas"))!;
    expect(ant.textContent).toContain("PC do Mestre");
    expect(ant.textContent).toContain("sua"); // not mistaken for a player's sheet
    expect([...ant.querySelectorAll(".pick-tag")].map((t) => t.textContent)).toEqual(["sua"]); // no "de <jogador>"
    choose("Mover PC do Mestre para", "");
    expect(c.unplace).toHaveBeenCalledWith(mine.id);
  });

  it("NPC novo continua em 'NPCs'; categoria apagada devolve a ficha própria a 'Minhas fichas'", () => {
    const npc = sheet("Guarda", { kind: "npc" });
    const mine = sheet("PC do Mestre");
    let camp = addCategory(defaultCampaign(), "Antagonistas", null, "ant");
    camp = removeCategory(placeItem(camp, mine.id, "ant"), "ant");
    show(gm, [npc, mine], null, api({ gm: true, campaign: camp }));
    const npcs = [...root.querySelectorAll(".pick-cat")].find((e) => e.querySelector(".pick-cat-toggle")?.textContent?.includes("NPCs"))!;
    expect(npcs.textContent).toContain("Guarda");
    expect(texts("section:first-of-type .pick-name")).toEqual(["PC do Mestre"]);
  });
});

describe("exclusão no seletor", () => {
  const trash = (name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  const reopen = () => act(() => root.querySelector<HTMLButtonElement>(".char-pick")!.click());

  it("jogador: lixeira nas próprias fichas pede a exclusão daquela ficha", () => {
    const a = sheet("Ailin Ravel");
    const b = sheet("Bruna");
    show(player, [a, b], a.id, api());
    act(() => trash("Excluir Bruna")!.click());
    expect(onDelete).toHaveBeenCalledWith(b);
    expect(root.querySelector(".picker-panel")).toBeNull();
  });

  it("mestre: exclui ficha própria e NPC; ficha de jogador só sai da organização", () => {
    const mine = sheet("PC do Mestre");
    const npc = sheet("Guarda", { kind: "npc" });
    const copy = newCopy("r1", "p1", "Ana", "s1", 0);
    copy.sheet.name = "Ailin Ravel";
    show(gm, [mine, npc], null, api({ gm: true, copies: [copy] }));
    expect(trash("Excluir Ailin Ravel")).toBeNull(); // never a definitive delete of a player's sheet
    act(() => trash("Remover Ailin Ravel da minha organização")!.click());
    expect(onHideCopy).toHaveBeenCalledWith(copy);
    expect(onDelete).not.toHaveBeenCalled();
    reopen();
    act(() => trash("Excluir Guarda")!.click());
    expect(onDelete).toHaveBeenCalledWith(npc);
    reopen();
    act(() => trash("Excluir PC do Mestre")!.click());
    expect(onDelete).toHaveBeenLastCalledWith(mine);
  });

  it("fichas removidas da organização podem ser mostradas de novo", () => {
    const c = api({ gm: true, hiddenCount: 2 });
    show(gm, [], null, c);
    const restore = root.querySelector<HTMLButtonElement>(".pick-restore")!;
    expect(restore.textContent).toContain("2 fichas removidas");
    act(() => restore.click());
    expect(c.restoreHidden).toHaveBeenCalled();
  });
});

describe("ficha grande demais para compartilhar", () => {
  it("o seletor mostra 'não enviada' em vez de 'compartilhada'", () => {
    const big = sheet("Ailin Ravel", { shareWithGm: true, description: "d".repeat(10_000), extras: "e".repeat(5000) });
    const ok = sheet("Bruna", { shareWithGm: true });
    show(player, [big, ok], big.id, api());
    const tags = (name: string) => [...root.querySelectorAll(".pick-row")].find((r) => r.textContent?.includes(name))!.textContent;
    expect(tags("Ailin Ravel")).toContain("não enviada");
    expect(tags("Ailin Ravel")).not.toContain("compartilhada");
    expect(tags("Bruna")).toContain("compartilhada");
  });
});

