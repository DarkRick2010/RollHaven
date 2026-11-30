// Shared room history, stored locally per room. Popover and background page may both write the
// same roll; the key `roomId/id` makes that idempotent.
import { dbAll, dbDelete, dbGet, dbPut } from "../storage/db";
import type { SharedRoll } from "./protocol";

export const ROOM_HISTORY_LIMIT = 200;

export interface RoomRoll extends SharedRoll {
  roomId: string;
  /** Player color from Owlbear (party/player API); null when the sender was not found in the party. */
  color: string | null;
  receivedAt: number;
}

const keyOf = (roomId: string, id: string) => `${roomId}/${id}`;

export async function listRoomRolls(roomId: string): Promise<RoomRoll[]> {
  const all = await dbAll<RoomRoll>("roomRolls");
  return all.filter((r) => r.roomId === roomId).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

/** Stores rolls not seen before (first write wins) and returns only the new ones. */
export async function addRoomRolls(rolls: RoomRoll[]): Promise<RoomRoll[]> {
  const added: RoomRoll[] = [];
  const rooms = new Set<string>();
  for (const r of rolls) {
    const key = keyOf(r.roomId, r.id);
    if (added.some((a) => keyOf(a.roomId, a.id) === key)) continue;
    if (await dbGet("roomRolls", key)) continue;
    await dbPut("roomRolls", key, r);
    added.push(r);
    rooms.add(r.roomId);
  }
  for (const roomId of rooms) {
    const all = await listRoomRolls(roomId);
    for (const old of all.slice(ROOM_HISTORY_LIMIT)) await dbDelete("roomRolls", keyOf(roomId, old.id));
  }
  return added;
}

/** A room's history is dropped when nothing was received in it for this long (rooms left behind). */
export const ROOM_HISTORY_TTL_MS = 90 * 24 * 3600_000;

/**
 * Deletes the history of rooms with no roll RECEIVED in ROOM_HISTORY_TTL_MS (local clock, never the
 * sender's). The current room is always kept. Returns how many rolls were deleted.
 */
export async function purgeIdleRooms(currentRoomId: string, now = Date.now()): Promise<number> {
  const last = new Map<string, number>();
  const all = await dbAll<RoomRoll>("roomRolls");
  for (const r of all) last.set(r.roomId, Math.max(last.get(r.roomId) ?? 0, r.receivedAt ?? 0));
  let n = 0;
  for (const r of all) {
    if (r.roomId !== currentRoomId && now - (last.get(r.roomId) ?? 0) > ROOM_HISTORY_TTL_MS) {
      await dbDelete("roomRolls", keyOf(r.roomId, r.id));
      n++;
    }
  }
  return n;
}
