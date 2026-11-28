import { useEffect, useState } from "preact/hooks";
import { openPdf, PdfImportError } from "../pdf/readPdf";
import { exportSheetJson, parseSheetJson, SheetJsonError } from "../sheet/json";
import { emptySheet, type Sheet } from "../sheet/model";
import { importFields } from "../sheet/profiles";
import { deleteSheet, getActiveSheetId, listSheets, saveSheet, setActiveSheetId } from "../sheet/store";
import type { ImportReview } from "./SheetEditor";

export type Editing = { sheet: Sheet; review?: ImportReview } | null;
type Notice = { text: string; error: boolean } | null;

const message = (e: unknown) =>
  e instanceof PdfImportError || e instanceof SheetJsonError ? e.message : `Erro inesperado: ${String(e)}`;

export function useSheets() {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [loaded, setLoaded] = useState(false);

  const reload = async (preferId?: string | null) => {
    const all = await listSheets();
    const stored = preferId !== undefined ? preferId : await getActiveSheetId();
    const id = all.some((s) => s.id === stored) ? stored! : (all[0]?.id ?? null);
    setSheets(all);
    setActiveId(id);
    if (id !== stored) await setActiveSheetId(id);
  };

  useEffect(() => {
    reload()
      .catch((e) => setNotice({ text: `Não foi possível abrir o armazenamento local: ${String(e)}`, error: true }))
      .finally(() => setLoaded(true));
  }, []);

  const closeEditor = () => {
    void editing?.review?.pdf?.close();
    setEditing(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice({ text: message(e), error: true });
    }
  };

  return {
    sheets, loaded, busy, notice, editing,
    active: sheets.find((s) => s.id === activeId) ?? null,

    select: (id: string) => run(async () => { await setActiveSheetId(id); setActiveId(id); }),

    importPdf: (file: File) => run(async () => {
      setBusy(true);
      try {
        const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()));
        const result = importFields(pdf.fields, file.name);
        const warnings = pdf.fields.size === 0
          ? ["Este PDF não tem campos preenchíveis. Preencha a ficha manualmente."]
          : result.warnings;
        setEditing({
          sheet: result.sheet,
          review: { fileName: file.name, profileLabel: result.profile?.label ?? null, importWarnings: warnings, unrecognized: result.unrecognized, pdf },
        });
      } finally {
        setBusy(false);
      }
    }),

    importJson: (file: File) => run(async () => {
      const sheet = parseSheetJson(await file.text());
      const existing = sheets.find((s) => s.id === sheet.id);
      if (existing && !confirm(`Substituir a ficha "${existing.name}" pelos dados do arquivo?`)) return;
      await saveSheet(sheet);
      await setActiveSheetId(sheet.id);
      await reload(sheet.id);
      setNotice({ text: `Ficha "${sheet.name}" importada do JSON.`, error: false });
    }),

    newBlank: () => setEditing({ sheet: emptySheet() }),
    edit: (sheet: Sheet) => setEditing({ sheet }),
    cancelEdit: closeEditor,

    confirm: (sheet: Sheet) => run(async () => {
      await saveSheet(sheet);
      await setActiveSheetId(sheet.id);
      await reload(sheet.id);
      closeEditor();
      setNotice({ text: `Ficha "${sheet.name}" salva neste navegador.`, error: false });
    }),

    remove: (sheet: Sheet) => run(async () => {
      if (!confirm(`Excluir a ficha "${sheet.name}" deste navegador? Isso não pode ser desfeito (exporte o JSON antes, se quiser um backup).`)) return;
      await deleteSheet(sheet.id);
      await reload(null);
    }),

    download: (sheet: Sheet) => {
      const url = URL.createObjectURL(new Blob([exportSheetJson(sheet)], { type: "application/json" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `${sheet.name.replace(/[^\p{L}\p{N}]+/gu, "-") || "ficha"}.fate.json` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },

    copy: (sheet: Sheet) => run(async () => {
      await navigator.clipboard.writeText(exportSheetJson(sheet)).catch(() => {
        throw new SheetJsonError("O navegador bloqueou a área de transferência. Use \"Baixar JSON\".");
      });
      setNotice({ text: "JSON copiado para a área de transferência.", error: false });
    }),
  };
}
