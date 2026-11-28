// Reads AcroForm fields from a PDF with pdf.js, loaded only when the player imports a file.
// The legacy build is used on purpose: the modern one needs Promise.try (Chrome 128+/Safari 18.2+).
import type { PdfFields } from "../sheet/profiles";

export const MAX_PDF_BYTES = 20 * 1024 * 1024;

export type PdfErrorCode = "not-pdf" | "too-large" | "encrypted" | "corrupt";

export class PdfImportError extends Error {
  constructor(public code: PdfErrorCode, message: string) {
    super(message);
    this.name = "PdfImportError";
  }
}

export interface OpenedPdf {
  fields: PdfFields;
  /** Draws page 1 into the canvas, `cssWidth` pixels wide. */
  renderFirstPage(canvas: HTMLCanvasElement, cssWidth: number): Promise<void>;
  close(): Promise<void>;
}

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjsPromise: Promise<PdfJs> | undefined;

function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= (async () => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // Node (tests) runs the worker in-process; browsers need the worker file URL.
    if (import.meta.env.MODE !== "test") {
      pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default;
    }
    return pdfjs;
  })();
  return pdfjsPromise;
}

function isPdf(bytes: Uint8Array): boolean {
  // "%PDF-" may be preceded by junk bytes; the spec tolerates up to 1024.
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/** Text value of a field: first widget with a non-empty string value. */
function fieldText(widgets: Array<Record<string, unknown>>): string {
  for (const w of widgets) {
    const v = w.value;
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

export async function openPdf(bytes: Uint8Array): Promise<OpenedPdf> {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new PdfImportError("too-large", "O arquivo tem mais de 20 MB.");
  if (!isPdf(bytes)) throw new PdfImportError("not-pdf", "O arquivo não é um PDF.");

  const pdfjs = await loadPdfJs();
  // pdf.js transfers the buffer to its worker, so give it a copy.
  const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    const name = (e as { name?: string })?.name;
    if (name === "PasswordException") throw new PdfImportError("encrypted", "O PDF é protegido por senha.");
    throw new PdfImportError("corrupt", "Não foi possível ler o PDF (arquivo danificado ou incompatível).");
  }

  const fields: PdfFields = new Map();
  const objects = (await doc.getFieldObjects()) as Map<string, Array<Record<string, unknown>>> | null;
  if (objects) for (const [name, widgets] of objects) fields.set(name, fieldText(widgets));

  return {
    fields,
    async renderFirstPage(canvas, cssWidth) {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const dpr = globalThis.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: (cssWidth / base.width) * dpr });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${cssWidth}px`;
      await page.render({ canvas, viewport }).promise;
    },
    close: () => task.destroy(), // v6: teardown lives on the loading task
  };
}
