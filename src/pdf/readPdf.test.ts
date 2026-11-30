import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { MAX_PDF_BYTES, openPdf, PdfImportError } from "./readPdf";
import { importFields } from "../sheet/profiles";

async function pdfWithFields(fields: Record<string, string>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([842, 595]);
  const form = doc.getForm();
  let y = 560;
  for (const [name, value] of Object.entries(fields)) {
    const f = form.createTextField(name);
    if (value.includes("\n")) f.enableMultiline();
    if (value) f.setText(value);
    f.addToPage(page, { x: 20, y, width: 200, height: 14 });
    y -= 16;
  }
  return doc.save();
}

async function expectError(bytes: Uint8Array, code: string) {
  const err = await openPdf(bytes).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(PdfImportError);
  expect((err as PdfImportError).code).toBe(code);
}

describe("openPdf: campos de formulário", () => {
  it("lê nomes e valores de campos de texto, inclusive com acentos", async () => {
    const pdf = await openPdf(await pdfWithFields({ Nome: "Lia", "Ótimo1": "Vontade", "Razoável2": "Investigação", Bom1: "" }));
    expect(pdf.fields.get("Nome")).toBe("Lia");
    expect(pdf.fields.get("Ótimo1")).toBe("Vontade");
    expect(pdf.fields.get("Razoável2")).toBe("Investigação");
    expect(pdf.fields.get("Bom1")).toBe("");
    await pdf.close();
  });

  it("retorna mapa vazio para PDF sem formulário", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const pdf = await openPdf(await doc.save());
    expect(pdf.fields.size).toBe(0);
    await pdf.close();
  });

  it("não altera o buffer recebido (pdf.js transfere a cópia)", async () => {
    const bytes = await pdfWithFields({ Nome: "X" });
    const before = bytes.byteLength;
    await (await openPdf(bytes)).close();
    expect(bytes.byteLength).toBe(before);
  });
});

describe("openPdf: arquivos inválidos", () => {
  it("recusa arquivo que não é PDF", () => expectError(new TextEncoder().encode("isto não é um pdf"), "not-pdf"));
  it("recusa PDF danificado", () => expectError(new TextEncoder().encode("%PDF-1.7\nlixo lixo lixo\n%%EOF"), "corrupt"));
  it("recusa arquivo vazio", () => expectError(new Uint8Array(0), "not-pdf"));
  it("recusa arquivo grande demais sem tentar ler", () => expectError(new Uint8Array(MAX_PDF_BYTES + 1), "too-large"));
});

// Ficha completa de FATE Básico (mesmos campos do PDF oficial), com conteúdo fictício.
const FULL_SHEET: Record<string, string> = {
  Nome: "Ailin Duarte",
  "Aspecto Principal": "Ex-cartógrafa da Coroa que sabe demais sobre mapas falsos",
  Dificuldades: "Promessas demais a gente perigosa",
  "Aspecto 3": "Bússola herdada do avô",
  "Aspecto 4": "Conhece todo contrabandista do porto",
  "Aspecto 5": "Nunca deixa um enigma sem resposta",
  Façanhas: "Leitura do terreno - +2 em Conhecimentos para achar uma rota segura.\n\nPalavra empenhada - Uma vez por sessão, um aliado confia nela sem pedir provas.\n\nMão leve - +2 em Furtividade para surrupiar pequenos objetos.",
  "Ótimo1": "Conhecimentos",
  Bom1: "Investigação",
  Bom2: "Comunicação",
  "Razoável1": "Furtividade",
  "Razoável2": "Percepção",
  "Razoável3": "Atletismo",
  Regular1: "Empatia",
  Regular2: "Recursos",
  Regular3: "Contatos",
  Regular4: "Vontade",
};
describe("ficha completa de FATE Básico (dados fictícios)", () => {
  it("extrai perícias e níveis exatamente como na ficha", async () => {
    const pdf = await openPdf(await pdfWithFields(FULL_SHEET));
    const { sheet, profile, unrecognized, warnings } = importFields(pdf.fields, "ficha-exemplo.pdf");
    await pdf.close();

    expect(profile?.id).toBe("fate-basico-ptbr");
    expect(sheet.skills).toEqual([
      { name: "Conhecimentos", rating: 4 },
      { name: "Comunicação", rating: 3 },
      { name: "Investigação", rating: 3 },
      { name: "Atletismo", rating: 2 },
      { name: "Furtividade", rating: 2 },
      { name: "Percepção", rating: 2 },
      { name: "Contatos", rating: 1 },
      { name: "Empatia", rating: 1 },
      { name: "Recursos", rating: 1 },
      { name: "Vontade", rating: 1 },
    ]);
    expect(sheet.name).toBe("Ailin Duarte");
    expect(sheet.highConcept).toMatch(/^Ex-cartógrafa da Coroa/);
    expect(sheet.trouble).toMatch(/^Promessas demais/);
    expect(sheet.aspects).toHaveLength(3);
    expect(sheet.aspects[0]).toMatch(/^Bússola herdada/);
    // Três façanhas em parágrafos "Nome - descrição" viram uma lista.
    expect(sheet.stunts.map((s) => s.name)).toEqual(["Leitura do terreno", "Palavra empenhada", "Mão leve"]);
    expect(sheet.stunts[0]!.text).toMatch(/^\+2 em Conhecimentos/);
    expect(unrecognized).toEqual([]);
    expect(warnings).toEqual([]);
  });
});
