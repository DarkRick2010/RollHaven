// @vitest-environment jsdom
// Markdown in free-text fields: formatting on display only, safe output, raw text kept everywhere else.
import "fake-indexeddb/auto";
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptySheet, type Sheet } from "../sheet/model";
import { exportSheetJson, parseSheetJson } from "../sheet/json";
import { getSheet, saveSheet } from "../sheet/store";
import { applyFields, contentOf, diffFields } from "../share/protocol";
import { Markdown, plainMarkdown } from "./Markdown";
import { SheetPanel } from "./SheetPanel";

let root: HTMLDivElement;
beforeEach(() => {
  localStorage.clear?.();
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});
const md = (text: string, inline = false) => {
  render(<Markdown text={text} inline={inline} />, root);
  return root;
};

/** Everything the renderer may produce. Anything else in the output is a failure. */
const ALLOWED_TAGS = new Set(["P", "H4", "H5", "H6", "EM", "STRONG", "S", "CODE", "PRE", "BLOCKQUOTE", "UL", "OL", "LI", "BR", "HR", "SPAN"]);
const ALLOWED_ATTRS = new Set(["class", "start"]);
function assertSafe(el: Element) {
  for (const e of el.querySelectorAll("*")) {
    expect(ALLOWED_TAGS.has(e.tagName), `tag ${e.tagName}`).toBe(true);
    for (const a of e.attributes) {
      expect(ALLOWED_ATTRS.has(a.name), `attr ${a.name} on ${e.tagName}`).toBe(true);
      if (a.name === "class") expect(a.value).toMatch(/^md-h[123]$/);
      if (a.name === "start") expect(a.value).toMatch(/^\d+$/);
    }
  }
}

describe("Markdown: formatação", () => {
  it("negrito, itálico e tachado", () => {
    const r = md("**forte**, *ênfase*, _também_ e ~~riscado~~ (~um til não risca~)");
    expect(r.querySelector("strong")!.textContent).toBe("forte");
    expect([...r.querySelectorAll("em")].map((e) => e.textContent)).toEqual(["ênfase", "também"]);
    expect(r.querySelector("s")!.textContent).toBe("riscado");
    expect(r.textContent).toContain("~um til não risca~");
    assertSafe(r);
  });

  it("títulos e subtítulos (níveis abaixo do título da seção)", () => {
    const r = md("# Título\n## Subtítulo\n### Menor\ntexto");
    expect(r.querySelector("h4.md-h1")!.textContent).toBe("Título");
    expect(r.querySelector("h5.md-h2")!.textContent).toBe("Subtítulo");
    expect(r.querySelector("h6.md-h3")!.textContent).toBe("Menor");
    assertSafe(r);
  });

  it("listas e citações", () => {
    const r = md("- um\n- dois\n\n3. três\n4. quatro\n\n> citação\n> continua");
    expect([...r.querySelectorAll("ul > li")].map((e) => e.textContent)).toEqual(["um", "dois"]);
    expect(r.querySelector("ol")!.getAttribute("start")).toBe("3");
    expect(r.querySelector("blockquote")!.textContent).toBe("citação\ncontinua");
    assertSafe(r);
  });

  it("código em linha e em bloco, sem interpretar o conteúdo", () => {
    const r = md("use `**não negrito**` aqui\n\n```\n<b>x</b>\n```");
    expect(r.querySelector("p code")!.textContent).toBe("**não negrito**");
    expect(r.querySelector("pre code")!.textContent).toBe("<b>x</b>");
    expect(r.querySelector("b")).toBeNull();
    assertSafe(r);
  });

  it("quebras de linha: dentro do parágrafo ficam como estão; linha em branco separa parágrafos", () => {
    const r = md("linha 1\nlinha 2\n\nparágrafo 2");
    const ps = r.querySelectorAll("p");
    expect(ps).toHaveLength(2);
    expect(ps[0]!.textContent).toBe("linha 1\nlinha 2"); // shown on two lines (white-space: pre-wrap)
    expect(md("fim com dois espaços  \nnova linha").querySelector("br")).not.toBeNull();
  });

  it("texto comum fica igual ao de antes (sem marcações extras)", () => {
    expect(md("Um aspecto simples", true).innerHTML).toBe("Um aspecto simples");
    expect(md("Detetive cansado, 3 vezes divorciado").textContent).toBe("Detetive cansado, 3 vezes divorciado");
    expect(plainMarkdown("**Negrito** e # não título")).toBe("Negrito e # não título");
    expect(plainMarkdown("# Título")).toBe("Título");
  });

  it("Markdown malformado não quebra nada e aparece como texto", () => {
    for (const t of ["**sem fechar", "*a **b* c**", "~~~", "> > > >", "- ", "[link](", "`", "#".repeat(10), "<", "&amp; &lt;"]) {
      const r = md(t);
      expect(r.textContent!.length).toBeGreaterThanOrEqual(0);
      assertSafe(r);
    }
    expect(md("**sem fechar").textContent).toBe("**sem fechar");
    // Absurd nesting is flattened to text instead of thousands of elements.
    const deep = md(">".repeat(500) + " fundo");
    expect(deep.querySelectorAll("blockquote").length).toBeLessThan(20);
    expect(deep.textContent).toContain("fundo");
  });
});

describe("Markdown: segurança", () => {
  it("HTML e scripts aparecem como texto; nada é executado, carregado ou clicável", () => {
    (globalThis as { __pwned?: boolean }).__pwned = false;
    const attacks = [
      "<script>globalThis.__pwned = true</script>",
      "<img src=x onerror=\"globalThis.__pwned = true\">",
      "<a href=\"javascript:globalThis.__pwned=true\">clique</a>",
      "[clique](javascript:alert(1))",
      "![imagem](https://exemplo.invalid/rastreio.png)",
      "<iframe src=\"https://exemplo.invalid\"></iframe>",
      "<svg onload=alert(1)>",
      "[ref][1]\n\n[1]: javascript:alert(1)",
      "<style>body{display:none}</style>",
      "**<u onclick=alert(1)>x</u>**",
    ];
    for (const a of attacks) {
      const r = md(a);
      assertSafe(r);
      expect(r.querySelector("script, img, a, iframe, svg, style, u")).toBeNull();
    }
    expect((globalThis as { __pwned?: boolean }).__pwned).toBe(false);
    expect(md("<script>x</script>").textContent).toBe("<script>x</script>");
    expect(md("[clique](javascript:alert(1))").textContent).toBe("clique");
    expect(md("![imagem](https://exemplo.invalid/a.png)").textContent).toBe("imagem");
  });

  it("número inicial de lista absurdo não vira atributo", () => {
    const r = md("99999999999999999999. item");
    expect(r.querySelector("ol")?.getAttribute("start") ?? null).not.toBe("99999999999999999999");
    assertSafe(r);
  });
});

describe("Markdown: compatibilidade (o texto original é o que fica guardado e trafega)", () => {
  const MD = "**Ex-policial** com ~~dívidas~~\n\n- item\n> nota";
  const sheetWith = (): Sheet => ({
    ...emptySheet(), name: "Ailin", highConcept: "*Detetive* durão", trouble: "Dívida com `Máfia`",
    aspects: ["# não é título num aspecto?"], stunts: [{ name: "**Faro**", text: "Ganha +2 ao *investigar*" }],
    extras: MD, description: MD,
  });

  it("autosave/armazenamento e backup JSON guardam exatamente o texto digitado", async () => {
    const saved = await saveSheet(sheetWith());
    const back = (await getSheet(saved.id))!;
    expect(back.description).toBe(MD);
    expect(back.stunts[0]).toEqual({ name: "**Faro**", text: "Ganha +2 ao *investigar*" });
    const restored = parseSheetJson(exportSheetJson(back));
    expect(restored.description).toBe(MD);
    expect(restored.extras).toBe(MD);
    expect(exportSheetJson(back)).not.toContain("<strong>");
  });

  it("compartilhamento e edição do mestre levam o Markdown cru (sem HTML)", () => {
    const a = sheetWith();
    const b = { ...a, description: "## Novo\n**texto**" };
    const fields = diffFields(a, b);
    expect(fields).toEqual({ description: "## Novo\n**texto**" });
    expect(applyFields(a, fields).description).toBe("## Novo\n**texto**");
    expect(JSON.stringify(contentOf(applyFields(a, fields)))).not.toMatch(/<h|<strong/);
  });

  it("a ficha mostra formatado, mas o objeto da ficha não muda", () => {
    const s = sheetWith();
    const copy = structuredClone(s);
    localStorage.setItem("fate-roller.openSections", JSON.stringify(["aspects", "stunts", "extras", "description"]));
    render(<SheetPanel sheet={s} onChange={() => {}} onRollSkill={() => {}} />, root);
    expect(root.querySelector(".aspect em")!.textContent).toBe("Detetive");
    expect(root.querySelector(".aspect code")!.textContent).toBe("Máfia");
    expect(root.querySelector(".stunt-list dt strong")!.textContent).toBe("Faro");
    expect(root.querySelector(".prose.md strong")!.textContent).toBe("Ex-policial");
    expect(root.querySelector(".prose.md blockquote")).not.toBeNull();
    expect(s).toEqual(copy);
    // Summaries in the section headers carry no Markdown syntax.
    expect(root.textContent).not.toContain("**Faro**");
  });

  it("ficha antiga, sem Markdown, aparece igual (texto, quebras de linha e vazios)", () => {
    const old: Sheet = { ...emptySheet(), name: "Velha", highConcept: "Conceito simples", aspects: ["Outro aspecto"], extras: "linha 1\nlinha 2", description: "" };
    localStorage.setItem("fate-roller.openSections", JSON.stringify(["aspects", "extras", "description"]));
    render(<SheetPanel sheet={old} onChange={() => {}} onRollSkill={() => {}} />, root);
    expect([...root.querySelectorAll(".aspect dd")].map((d) => d.innerHTML)).toEqual(["Conceito simples", "Outro aspecto"]);
    expect(root.querySelector(".prose.md p")!.textContent).toBe("linha 1\nlinha 2");
    expect(root.textContent).toContain("Sem descrição.");
  });
});
