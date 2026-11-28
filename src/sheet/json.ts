// JSON backup of a single sheet. Import is a trust boundary: the file may be hand-edited or foreign.
import { MAX_RATING, MIN_RATING } from "./ladder";
import { newId, sortSkills, type Sheet } from "./model";

export const SHEET_FORMAT = "fate-roller/sheet";
export const SHEET_FORMAT_VERSION = 1;

const MAX_TEXT = 10_000;
const MAX_ITEMS = 100;
const MAX_FILE_CHARS = 1_000_000;

export class SheetJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SheetJsonError";
  }
}

export function exportSheetJson(sheet: Sheet): string {
  return JSON.stringify({ format: SHEET_FORMAT, version: SHEET_FORMAT_VERSION, exportedAt: new Date().toISOString(), sheet }, null, 2);
}

function text(v: unknown, field: string, required = false): string {
  if (v === undefined || v === null) {
    if (required) throw new SheetJsonError(`Campo obrigatório ausente: ${field}.`);
    return "";
  }
  if (typeof v !== "string") throw new SheetJsonError(`Campo "${field}" deveria ser texto.`);
  if (v.length > MAX_TEXT) throw new SheetJsonError(`Campo "${field}" é longo demais.`);
  return v;
}

function list(v: unknown, field: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new SheetJsonError(`Campo "${field}" deveria ser uma lista.`);
  if (v.length > MAX_ITEMS) throw new SheetJsonError(`Campo "${field}" tem itens demais.`);
  return v;
}

/** Parses and validates a backup. Unknown properties are dropped. */
export function parseSheetJson(raw: string): Sheet {
  if (raw.length > MAX_FILE_CHARS) throw new SheetJsonError("Arquivo grande demais para uma ficha.");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new SheetJsonError("O arquivo não é um JSON válido.");
  }
  const root = data as Record<string, unknown> | null;
  if (!root || typeof root !== "object" || root.format !== SHEET_FORMAT)
    throw new SheetJsonError("O arquivo não é um backup de ficha do FATE Roller.");
  if (typeof root.version !== "number" || root.version > SHEET_FORMAT_VERSION)
    throw new SheetJsonError("Este backup foi criado por uma versão mais nova do FATE Roller.");

  const s = root.sheet as Record<string, unknown> | null;
  if (!s || typeof s !== "object") throw new SheetJsonError("O backup não contém uma ficha.");

  const skills = list(s.skills, "skills").map((item, i) => {
    const k = item as Record<string, unknown> | null;
    if (!k || typeof k !== "object") throw new SheetJsonError(`Perícia ${i + 1} inválida.`);
    const name = text(k.name, `skills[${i}].name`, true).trim();
    const rating = k.rating;
    if (typeof rating !== "number" || !Number.isInteger(rating) || rating < MIN_RATING || rating > MAX_RATING)
      throw new SheetJsonError(`Nível inválido na perícia "${name || i + 1}".`);
    return { name, rating };
  });

  const now = Date.now();
  const id = typeof s.id === "string" && /^[\w-]{1,64}$/.test(s.id) ? s.id : newId();
  const createdAt = typeof s.createdAt === "number" && Number.isFinite(s.createdAt) ? s.createdAt : now;

  return {
    id,
    name: text(s.name, "name", true),
    highConcept: text(s.highConcept, "highConcept"),
    trouble: text(s.trouble, "trouble"),
    aspects: list(s.aspects, "aspects").map((a, i) => text(a, `aspects[${i}]`)),
    skills: sortSkills(skills.filter((k) => k.name)),
    stunts: text(s.stunts, "stunts"),
    extras: text(s.extras, "extras"),
    description: text(s.description, "description"),
    source: { kind: "json" },
    createdAt,
    updatedAt: now,
  };
}
