// JSON backup of a single sheet. Import is a trust boundary: the file may be hand-edited or foreign.
import { MAX_RATING, MIN_RATING } from "./ladder";
import { campaignDefaults, defaultResources, MAX_RESOURCE, newId, parseStunts, sortSkills, type Person, type Sheet } from "./model";

export const SHEET_FORMAT = "fate-roller/sheet";
/** v2: façanhas em lista e recursos. Backups v1 continuam importáveis. */
export const SHEET_FORMAT_VERSION = 2;

const MAX_TEXT = 10_000;
const MAX_ITEMS = 100;
const MAX_FILE_CHARS = 1_000_000;
/** Checked on File.size BEFORE reading: a JSON file this big cannot be a sheet (UTF-8: ≤ 4 bytes/char). */
export const MAX_JSON_FILE_BYTES = 4 * MAX_FILE_CHARS;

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

function int(v: unknown, field: string, max = MAX_RESOURCE): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) throw new SheetJsonError(`Campo "${field}" deveria ser um inteiro entre 0 e ${max}.`);
  return v;
}

const obj = (v: unknown, field: string): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new SheetJsonError(`Campo "${field}" inválido.`);
  return v as Record<string, unknown>;
};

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
    throw new SheetJsonError("O arquivo não é um backup de ficha do RollHaven (ou do FATE Roller, seu nome anterior).");
  if (typeof root.version !== "number" || root.version > SHEET_FORMAT_VERSION)
    throw new SheetJsonError("Este backup foi criado por uma versão mais nova do RollHaven.");

  if (!root.sheet || typeof root.sheet !== "object") throw new SheetJsonError("O backup não contém uma ficha.");
  const sheet = parseSheetObject(root.sheet);
  // Imported sheets are shared with the GM by default unless the backup says otherwise.
  return { ...sheet, shareWithGm: (root.sheet as Record<string, unknown>).shareWithGm === false ? false : true };
}

const MAX_ID = 128;

function personField(v: unknown, field: string): Person | null {
  if (v === undefined || v === null) return null;
  const o = obj(v, field);
  const id = o.id === null || o.id === undefined ? null : text(o.id, `${field}.id`);
  if (id !== null && id.length > MAX_ID) throw new SheetJsonError(`Campo "${field}.id" é longo demais.`);
  return { id, name: text(o.name, `${field}.name`).slice(0, 80) };
}

/**
 * Validates one sheet object (from a backup file or, decrypted, from another participant).
 * Trust boundary: strict types and limits; unknown properties are dropped.
 */
export function parseSheetObject(raw: unknown): Sheet {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SheetJsonError("Ficha inválida.");
  const s = raw as Record<string, unknown>;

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
    stunts: Array.isArray(s.stunts)
      ? list(s.stunts, "stunts").map((x, i) => {
          const o = obj(x, `stunts[${i}]`);
          return { name: text(o.name, `stunts[${i}].name`), text: text(o.text, `stunts[${i}].text`) };
        })
      : parseStunts(text(s.stunts, "stunts")), // v1: texto único
    extras: text(s.extras, "extras"),
    description: text(s.description, "description"),
    ...resources(s),
    revision: 0,
    source: { kind: "json" },
    createdAt,
    updatedAt: now,
    ...campaignDefaults(),
    kind: s.kind === "npc" ? "npc" : "pc",
    shareWithGm: s.shareWithGm === true,
    owner: personField(s.owner, "owner"),
    author: personField(s.author, "author"),
    lastEditor: (() => {
      const p = personField(s.lastEditor, "lastEditor");
      return p ? { ...p, role: (s.lastEditor as Record<string, unknown>).role === "GM" ? "GM" : "PLAYER" } : null;
    })(),
    roomId: typeof s.roomId === "string" && s.roomId.length <= MAX_ID ? s.roomId : null,
  };
}

/** Resources are optional (v1 backups have none → template defaults). */
function resources(s: Record<string, unknown>): Pick<Sheet, "fatePoints" | "refresh" | "stress" | "consequences"> {
  const d = defaultResources();
  return {
    fatePoints: s.fatePoints === undefined ? d.fatePoints : int(s.fatePoints, "fatePoints"),
    refresh: s.refresh === undefined || s.refresh === null ? null : int(s.refresh, "refresh"),
    stress: s.stress === undefined
      ? d.stress
      : list(s.stress, "stress").map((t, i) => {
          const o = obj(t, `stress[${i}]`);
          return {
            label: text(o.label, `stress[${i}].label`),
            boxes: list(o.boxes, `stress[${i}].boxes`).map((b, j) => {
              const box = obj(b, `stress[${i}].boxes[${j}]`);
              return { value: int(box.value, `stress[${i}].boxes[${j}].value`), checked: box.checked === true };
            }),
          };
        }),
    consequences: s.consequences === undefined
      ? d.consequences
      : list(s.consequences, "consequences").map((c, i) => {
          const o = obj(c, `consequences[${i}]`);
          return { label: text(o.label, `consequences[${i}].label`), value: int(o.value, `consequences[${i}].value`), text: text(o.text, `consequences[${i}].text`) };
        }),
  };
}
