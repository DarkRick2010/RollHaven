// Sheets live only in this browser's IndexedDB; nothing here is sent to other players.
import { dbAll, dbDelete, dbGet, dbPut, dbUpdate } from "../storage/db";
import { normalizeSheet, type Sheet } from "./model";

const ACTIVE_KEY = "activeSheetId";

/** Stored sheets may be v1; they are normalized on read and only rewritten when saved. */
export async function listSheets(): Promise<Sheet[]> {
  const all = (await dbAll<Sheet>("sheets")).map(normalizeSheet);
  return all.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export async function getSheet(id: string): Promise<Sheet | undefined> {
  const s = await dbGet<Sheet>("sheets", id);
  return s && normalizeSheet(s);
}

/** Thrown when the stored sheet changed since it was read (e.g. edited in another tab). */
export class SheetConflictError extends Error {
  constructor(public current: Sheet) {
    super("A ficha foi alterada em outra janela.");
    this.name = "SheetConflictError";
  }
}

/**
 * Saves only if the stored revision is still `sheet.revision` (the one this edit started from),
 * then bumps it. `force` skips the check (explicit user choice: overwrite / restore backup).
 * Returns the stored sheet with its new revision.
 */
export function saveSheet(sheet: Sheet, { force = false } = {}): Promise<Sheet> {
  return dbUpdate<Sheet>("sheets", sheet.id, (stored) => {
    const current = stored && normalizeSheet(stored);
    if (current && !force && current.revision !== sheet.revision) throw new SheetConflictError(current);
    return { ...sheet, revision: (current?.revision ?? sheet.revision) + 1, updatedAt: Date.now() };
  });
}

export const deleteSheet = (id: string) => dbDelete("sheets", id);

export const getActiveSheetId = () => dbGet<string>("meta", ACTIVE_KEY);
export const setActiveSheetId = (id: string | null) => dbPut("meta", ACTIVE_KEY, id);
