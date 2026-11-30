import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import {
  addCategory, categoryOf, defaultCampaign, getCampaign, GROUPS, moveCategory, NPCS, placeItem, PLAYERS,
  removeCategory, renameCategory, saveCampaign, toggleCollapsed,
} from "./campaign";
import { canEditCopy } from "./permissions";

describe("categorias da campanha", () => {
  it("padrões: Jogadores, NPCs, Grupos de NPCs; itens caem na categoria do seu tipo", () => {
    const c = defaultCampaign();
    expect(c.categories.map((x) => x.name)).toEqual(["Jogadores", "NPCs", "Grupos de NPCs"]);
    expect(categoryOf(c, "copy-1", "pc")).toBe(PLAYERS);
    expect(categoryOf(c, "npc-1", "npc")).toBe(NPCS);
  });

  it("cria, renomeia, reordena, move itens e recolhe", () => {
    let c = addCategory(defaultCampaign(), "  Vilões  ", null, "v");
    c = addCategory(c, "Gangue do Porto", GROUPS, "g1");
    expect(c.categories.find((x) => x.id === "g1")?.parentId).toBe(GROUPS);
    expect(addCategory(c, "neto", "g1", "x")).toBe(c); // one level only
    expect(addCategory(c, "   ", null, "y")).toBe(c);
    c = renameCategory(c, "v", "Antagonistas");
    expect(c.categories.find((x) => x.id === "v")?.name).toBe("Antagonistas");
    c = moveCategory(c, "v", -1);
    expect(c.categories.filter((x) => !x.parentId).map((x) => x.id)).toEqual([PLAYERS, NPCS, "v", GROUPS]);
    c = placeItem(c, "npc-1", "g1");
    expect(categoryOf(c, "npc-1", "npc")).toBe("g1");
    expect(placeItem(c, "npc-1", "inexistente")).toBe(c);
    c = toggleCollapsed(c, NPCS);
    expect(c.collapsed).toEqual([NPCS]);
  });

  it("excluir categoria nunca exclui fichas; padrões não podem ser excluídos", () => {
    let c = addCategory(defaultCampaign(), "Vilões", null, "v");
    c = addCategory(c, "Grupo", "v", "g");
    c = placeItem(placeItem(c, "npc-1", "v"), "npc-2", "g");
    c = removeCategory(c, "g");
    expect(categoryOf(c, "npc-2", "npc")).toBe("v"); // goes to the parent
    c = removeCategory(c, "v");
    expect(categoryOf(c, "npc-1", "npc")).toBe(NPCS); // back to the default of its kind
    expect(removeCategory(c, PLAYERS)).toBe(c);
  });

  it("persiste por sala", async () => {
    await saveCampaign("r1", addCategory(defaultCampaign(), "Só na r1", null, "a"));
    expect((await getCampaign("r1")).categories.some((x) => x.id === "a")).toBe(true);
    expect((await getCampaign("r2")).categories.some((x) => x.id === "a")).toBe(false);
  });
});

describe("permissões", () => {
  it("jogador só mexe nas próprias fichas; mestre gerencia a campanha", () => {
    expect(canEditCopy("PLAYER")).toBe(false);
    expect(canEditCopy("GM")).toBe(true);
  });
});
