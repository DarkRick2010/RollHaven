// Local roll history (this browser only). The record holds only what is needed to show a roll,
// so the same shape can be shared with the room in Phase 4 without leaking the sheet.
import { dbAll, dbDelete, dbPut } from "../storage/db";
import type { RollResult } from "./fate";

export const HISTORY_LIMIT = 100;

export interface RollRecord extends RollResult {
  id: string;
  at: number;
  characterName: string;
}

/**
 * Records from the first Phase 3 build used 4 dice (`dice`/`diceSum`) under the wrong rule.
 * They are hidden, not deleted; "Limpar histórico" removes them.
 */
const isCurrent = (r: unknown): r is RollRecord =>
  typeof r === "object" && r !== null && [-1, 0, 1].includes((r as RollRecord).die);

export async function listRolls(): Promise<RollRecord[]> {
  return (await dbAll<unknown>("rolls")).filter(isCurrent).sort((a, b) => b.at - a.at);
}

/** Saves the roll and drops the oldest ones beyond HISTORY_LIMIT. */
export async function addRoll(record: RollRecord): Promise<void> {
  await dbPut("rolls", record.id, record);
  const all = await listRolls();
  for (const old of all.slice(HISTORY_LIMIT)) await dbDelete("rolls", old.id);
}

export async function clearRolls(): Promise<void> {
  for (const r of await dbAll<RollRecord>("rolls")) await dbDelete("rolls", r.id);
}
