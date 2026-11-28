// Sheets live only in this browser's IndexedDB; nothing here is sent to other players.
import { dbAll, dbDelete, dbGet, dbPut } from "../storage/db";
import type { Sheet } from "./model";

const ACTIVE_KEY = "activeSheetId";

export async function listSheets(): Promise<Sheet[]> {
  const all = await dbAll<Sheet>("sheets");
  return all.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export const saveSheet = (sheet: Sheet) => dbPut("sheets", sheet.id, sheet);
export const deleteSheet = (id: string) => dbDelete("sheets", id);
export const getSheet = (id: string) => dbGet<Sheet>("sheets", id);

export const getActiveSheetId = () => dbGet<string>("meta", ACTIVE_KEY);
export const setActiveSheetId = (id: string | null) => dbPut("meta", ACTIVE_KEY, id);
