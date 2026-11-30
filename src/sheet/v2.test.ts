// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { exportSheetJson, parseSheetJson, SheetJsonError } from "./json";
import { defaultResources, emptySheet, normalizeSheet, parseStunts, stuntsToText, type Sheet } from "./model";
import { dbPut } from "../storage/db";
import { getSheet, listSheets, saveSheet } from "./store";

/** Exactly what Phase 2–4 stored: stunts as text, no resources, no revision. */
const V1 = {
  id: "11111111-aaaa-bbbb-cccc-000000000001",
  name: "Ailin Duarte",
  highConcept: "conceito",
  trouble: "problema",
  aspects: ["a3", "a4"],
  skills: [{ name: "Vontade", rating: 4 }, { name: "Lutar", rating: 3 }],
  stunts: "Leitura do terreno - Acha uma rota segura.\n\nMão leve - Surrupia pequenos objetos.\n\nSem nome aqui",
  extras: "extras",
  description: "desc",
  source: { kind: "pdf", profile: "fate-basico-ptbr", fileName: "ficha-exemplo.pdf" },
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

describe("compatibilidade com fichas antigas (v1)", () => {
  it("normalizeSheet converte sem perder nenhum campo antigo", () => {
    const s = normalizeSheet(V1 as unknown as Sheet);
    const { stunts: _s, ...rest } = V1;
    expect(s).toMatchObject(rest);
    expect(s.stunts).toEqual([
      { name: "Leitura do terreno", text: "Acha uma rota segura." },
      { name: "Mão leve", text: "Surrupia pequenos objetos." },
      { name: "", text: "Sem nome aqui" },
    ]);
    expect(s).toMatchObject({ ...defaultResources(), revision: 0 });
  });

  it("a ficha v1 guardada no IndexedDB é lida como v2 e só é regravada quando editada", async () => {
    await dbPut("sheets", V1.id, V1);
    const read = (await listSheets()).find((s) => s.id === V1.id)!;
    expect(read.stunts).toHaveLength(3);
    expect(read.stress).toHaveLength(2);

    // Leitura não altera o registro armazenado (migração não destrutiva).
    const raw = await new Promise<Record<string, unknown>>((res) => {
      const rq = indexedDB.open("fate-roller");
      rq.onsuccess = () => {
        const g = rq.result.transaction("sheets").objectStore("sheets").get(V1.id);
        g.onsuccess = () => (res(g.result), rq.result.close());
      };
    });
    expect(typeof raw.stunts).toBe("string");
    expect(raw).not.toHaveProperty("revision");

    const saved = await saveSheet({ ...read, fatePoints: 2 });
    expect(saved.revision).toBe(1);
    expect((await getSheet(V1.id))!).toMatchObject({ fatePoints: 2, revision: 1, name: "Ailin Duarte" });
  });

  it("valores corrompidos de recursos caem para padrões seguros", () => {
    const s = normalizeSheet({ ...V1, fatePoints: -5, refresh: "x", stress: [{ label: 3, boxes: "nope" }], consequences: null } as unknown as Sheet);
    expect(s.fatePoints).toBe(0);
    expect(s.refresh).toBe(0);
    expect(s.stress).toEqual([{ label: "", boxes: [] }]);
    expect(s.consequences).toEqual(defaultResources().consequences);
  });

  it("estrutura padrão vem da ficha impressa: Físico/Mental 1–4; Suave 2, Suave 2, Moderada 4, Severa 6", () => {
    const d = defaultResources();
    expect(d.stress.map((t) => [t.label, t.boxes.map((b) => b.value)])).toEqual([["Físico", [1, 2, 3, 4]], ["Mental", [1, 2, 3, 4]]]);
    expect(d.consequences.map((c) => [c.label, c.value])).toEqual([["Suave", 2], ["Suave", 2], ["Moderada", 4], ["Severa", 6]]);
    expect(d.fatePoints).toBe(0);
    expect(d.refresh).toBeNull();
  });
});

describe("proezas", () => {
  it("texto ↔ lista ida e volta", () => {
    const list = parseStunts("A - um\n\nB: dois\n\ntexto solto");
    expect(parseStunts(stuntsToText(list))).toEqual(list);
  });
  it("texto vazio vira lista vazia", () => expect(parseStunts("  \n\n ")).toEqual([]));
});

describe("backup JSON v2", () => {
  it("exporta e importa recursos e proezas", () => {
    const s: Sheet = {
      ...emptySheet(), name: "Ana", fatePoints: 3, refresh: 2,
      stunts: [{ name: "Golpe", text: "+2 ao atacar" }],
      stress: [{ label: "Físico", boxes: [{ value: 1, checked: true }] }],
      consequences: [{ label: "Suave", value: 2, text: "Corte" }],
    };
    const back = parseSheetJson(exportSheetJson(s));
    expect(back).toMatchObject({ fatePoints: 3, refresh: 2, stunts: s.stunts, stress: s.stress, consequences: s.consequences });
  });

  it("backups v1 (façanhas em texto, sem recursos) continuam importáveis", () => {
    const back = parseSheetJson(JSON.stringify({ format: "fate-roller/sheet", version: 1, sheet: V1 }));
    expect(back.stunts.map((x) => x.name)).toEqual(["Leitura do terreno", "Mão leve", ""]);
    expect(back.stress).toEqual(defaultResources().stress);
  });

  it.each([
    ["PD negativo", { fatePoints: -1 }],
    ["PD fracionado", { fatePoints: 1.5 }],
    ["recarga absurda", { refresh: 1000 }],
    ["caixa com valor inválido", { stress: [{ label: "F", boxes: [{ value: "2", checked: false }] }] }],
    ["estresse que não é lista", { stress: "muito" }],
    ["consequência sem valor", { consequences: [{ label: "S", text: "x" }] }],
    ["proeza que não é objeto", { stunts: ["texto"] }],
  ])("recusa %s", (_, patch) => {
    const raw = JSON.stringify({ format: "fate-roller/sheet", version: 2, sheet: { ...V1, ...patch } });
    expect(() => parseSheetJson(raw)).toThrow(SheetJsonError);
  });
});
