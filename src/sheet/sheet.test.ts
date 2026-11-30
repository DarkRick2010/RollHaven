// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { formatRating, ladderLabel, ladderValue } from "./ladder";
import { blockingProblem, cleanSheet, emptySheet, sheetWarnings, type Sheet } from "./model";
import { detectProfile, importFields, type SheetProfile } from "./profiles";
import { exportSheetJson, parseSheetJson, SheetJsonError } from "./json";
import { deleteSheet, getActiveSheetId, getSheet, listSheets, saveSheet, setActiveSheetId, SheetConflictError } from "./store";

const fields = (o: Record<string, string>) => new Map(Object.entries(o));

describe("escada de adjetivos → modificador", () => {
  it.each([
    ["Excepcional", 5], ["Ótimo", 4], ["Bom", 3], ["Razoável", 2], ["Regular", 1],
    ["Lendário", 8], ["Medíocre", 0], ["Terrível", -2],
  ])("%s = %i", (word, value) => expect(ladderValue(word)).toBe(value));

  it("ignora acentos, maiúsculas e forma Unicode decomposta", () => {
    expect(ladderValue("OTIMO")).toBe(4);
    expect(ladderValue("razoavel")).toBe(2);
    expect(ladderValue("Ótimo".normalize("NFD"))).toBe(4);
  });

  it("retorna undefined para palavra desconhecida", () => expect(ladderValue("Incrível")).toBeUndefined());

  it("formata e rotula", () => {
    expect(formatRating(3)).toBe("+3");
    expect(formatRating(0)).toBe("+0");
    expect(formatRating(-1)).toBe("-1");
    expect(ladderLabel(4)).toBe("Ótimo");
    expect(ladderLabel(12)).toBe("+12");
  });
});

describe("importação de campos (perfil FATE Básico PT-BR)", () => {
  it("lê o nível pelo nome do campo, não pelo nome da perícia", () => {
    const { sheet } = importFields(fields({ "Excepcional1": "Atirar", "Regular5": "Vontade", "Bom3": "Furtividade" }));
    expect(sheet.skills).toEqual([
      { name: "Atirar", rating: 5 },
      { name: "Furtividade", rating: 3 },
      { name: "Vontade", rating: 1 },
    ]);
  });

  it("aceita nomes de campo sem acento ou em maiúsculas", () => {
    const { sheet, profile } = importFields(fields({ "OTIMO1": "Lutar", "Razoavel2": "Atletismo", "NOME": "Zé" }));
    expect(profile?.id).toBe("fate-basico-ptbr");
    expect(sheet.name).toBe("Zé");
    expect(sheet.skills.map((s) => s.rating)).toEqual([4, 2]);
  });

  it("mapeia aspectos e ordena os extras pelo número", () => {
    const { sheet } = importFields(fields({
      "Aspecto 5": "cinco", "Aspecto Principal": "conceito", "Dificuldades": "problema", "Aspecto 3": "três", "Bom1": "Lutar",
    }));
    expect(sheet.highConcept).toBe("conceito");
    expect(sheet.trouble).toBe("problema");
    expect(sheet.aspects).toEqual(["três", "cinco"]);
  });

  it("ignora campos de perícia vazios e com só espaços", () => {
    const { sheet } = importFields(fields({ "Bom1": "  ", "Bom2": "", "Ótimo1": "Vontade" }));
    expect(sheet.skills).toEqual([{ name: "Vontade", rating: 4 }]);
  });

  it("separa várias perícias escritas no mesmo campo", () => {
    const { sheet } = importFields(fields({ "Bom1": "Lutar, Atirar", "Regular1": "Vigor; Recursos" }));
    expect(sheet.skills.map((s) => s.name)).toEqual(["Atirar", "Lutar", "Recursos", "Vigor"]);
  });

  it("perícia em dois níveis: mantém o maior e avisa", () => {
    const { sheet, warnings } = importFields(fields({ "Regular1": "Lutar", "Ótimo1": "lutar" }));
    expect(sheet.skills).toEqual([{ name: "lutar", rating: 4 }]);
    expect(warnings[0]).toMatch(/dois níveis/);
  });

  it("lista campos preenchidos que não reconhece", () => {
    const { unrecognized } = importFields(fields({ "Bom1": "Lutar", "Recarga": "3", "Vazio": "" }));
    expect(unrecognized).toEqual([["Recarga", "3"]]);
  });

  it("modelo desconhecido: nenhum perfil, todos os campos listados e aviso", () => {
    const r = importFields(fields({ "Character Name": "Ann", "Superb1": "Shoot" }));
    expect(r.profile).toBeNull();
    expect(r.sheet.skills).toEqual([]);
    expect(r.unrecognized).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/não reconhecido/);
  });

  it("PDF sem campos gera ficha vazia, sem quebrar", () => {
    const r = importFields(new Map());
    expect(r.sheet.skills).toEqual([]);
    expect(r.sheet.name).toBe("");
  });

  it("é extensível: um novo perfil é escolhido quando reconhece mais campos", () => {
    const english: SheetProfile = {
      id: "fate-core-en", label: "Fate Core (EN)",
      text: { name: ["Name"], highConcept: ["High Concept"], trouble: ["Trouble"], stunts: [], extras: [], description: [] },
      aspect: /^aspect\s*(\d+)$/,
      skill: /^(regular)\s*\d*$/, // stand-in: only tests profile selection
    };
    const f = fields({ "Regular1": "A", "Regular2": "B", "Bom1": "C" });
    expect(detectProfile(f, [english])?.id).toBe("fate-core-en");
    expect(detectProfile(fields({ "Bom1": "C" }), [english])).toBeNull();
  });
});

describe("validação da ficha", () => {
  const sheet = (skills: [string, number][], name = "Ana"): Sheet => ({
    ...emptySheet(), name, skills: skills.map(([n, rating]) => ({ name: n, rating })),
  });

  it("pirâmide correta não gera aviso", () => {
    expect(sheetWarnings(sheet([["A", 4], ["B", 3], ["C", 3], ["D", 2], ["E", 2], ["F", 2], ["G", 1], ["H", 1], ["I", 1], ["J", 1]]))).toEqual([]);
  });

  it("pirâmide irregular gera aviso", () => {
    expect(sheetWarnings(sheet([["A", 3], ["B", 3], ["C", 2]])).join()).toMatch(/Pirâmide/);
  });

  it("avisa perícia repetida, nível inválido, perícia sem nome e ficha sem perícias", () => {
    expect(sheetWarnings(sheet([["Lutar", 1], ["lutar", 1]])).join()).toMatch(/repetida/);
    expect(sheetWarnings(sheet([["A", 9]])).join()).toMatch(/inválido/);
    expect(sheetWarnings(sheet([["", 1], ["A", 1]])).join()).toMatch(/sem nome/);
    expect(sheetWarnings(sheet([])).join()).toMatch(/Nenhuma perícia/);
  });

  it("nome vazio bloqueia a confirmação", () => {
    expect(blockingProblem(sheet([], "  "))).not.toBeNull();
    expect(blockingProblem(sheet([]))).toBeNull();
  });

  it("cleanSheet apara textos, remove vazios e ordena perícias", () => {
    const s = cleanSheet({ ...sheet([[" Vigor ", 1], ["", 2], ["Lutar", 3]], "  Ana "), aspects: [" a ", "", "b"] });
    expect(s.name).toBe("Ana");
    expect(s.aspects).toEqual(["a", "b"]);
    expect(s.skills).toEqual([{ name: "Lutar", rating: 3 }, { name: "Vigor", rating: 1 }]);
  });
});

describe("backup JSON", () => {
  const original: Sheet = {
    ...emptySheet(), name: "Ailin", highConcept: "conceito", aspects: ["a"],
    skills: [{ name: "Vontade", rating: 4 }], stunts: [{ name: "Brecha", text: "façanha" }],
  };

  it("exporta e importa a mesma ficha", () => {
    const back = parseSheetJson(exportSheetJson(original));
    expect({ ...back, source: undefined, updatedAt: 0 }).toEqual({ ...original, source: undefined, updatedAt: 0 });
    expect(back.source.kind).toBe("json");
  });

  const bad = (sheet: unknown, extra: object = {}) =>
    JSON.stringify({ format: "fate-roller/sheet", version: 1, sheet, ...extra });

  it.each([
    ["texto que não é JSON", "{oops"],
    ["JSON de outro programa", JSON.stringify({ hello: 1 })],
    ["versão futura", bad({ name: "A" }, { version: 99 })],
    ["sem ficha", bad(null)],
    ["sem nome", bad({ skills: [] })],
    ["nível fora da escada", bad({ name: "A", skills: [{ name: "X", rating: 12 }] })],
    ["nível fracionado", bad({ name: "A", skills: [{ name: "X", rating: 1.5 }] })],
    ["perícias que não são lista", bad({ name: "A", skills: "Lutar" })],
    ["texto com tipo errado", bad({ name: 42 })],
  ])("recusa %s", (_, raw) => expect(() => parseSheetJson(raw)).toThrow(SheetJsonError));

  it("descarta propriedades desconhecidas e gera id novo se o id for inválido", () => {
    const s = parseSheetJson(bad({ name: "A", id: "<script>", hack: true }));
    expect(s).not.toHaveProperty("hack");
    expect(s.id).toMatch(/^[\w-]+$/);
    expect(s.id).not.toBe("<script>");
  });
});

describe("persistência das fichas (IndexedDB)", () => {
  it("salva, lista, atualiza, define ativa e exclui", async () => {
    const a = { ...emptySheet(), name: "Bruna" };
    const b = { ...emptySheet(), name: "Ailin" };
    const savedA = await saveSheet(a);
    await saveSheet(b);
    expect((await listSheets()).map((s) => s.name)).toEqual(["Ailin", "Bruna"]);

    // Updating must start from the stored revision; a stale copy is refused (conflict check).
    await saveSheet({ ...savedA, name: "Bruna II" });
    expect((await getSheet(a.id))?.name).toBe("Bruna II");
    await expect(saveSheet({ ...a, name: "cópia velha" })).rejects.toBeInstanceOf(SheetConflictError);
    expect((await getSheet(a.id))?.name).toBe("Bruna II");
    expect(await listSheets()).toHaveLength(2);

    await setActiveSheetId(b.id);
    expect(await getActiveSheetId()).toBe(b.id);

    await deleteSheet(b.id);
    expect(await getSheet(b.id)).toBeUndefined();
    expect((await listSheets()).map((s) => s.id)).toEqual([a.id]);
  });
});
