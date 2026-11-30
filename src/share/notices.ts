// What the background engine tells the UI about multi-device state (docs/PLANO.md seção 31), stored in
// the account's own database ("meta"): the origin state of the GM's copies, "refused" notices for an
// owner's sheets, and the copies an owner withdrew while the GM still had unsent changes. Local only.
import { dbGet, dbPut, dbUpdate } from "../storage/db";
import type { Origins } from "./sheetSync";
import type { ContentKey } from "./protocol";

export const originsKey = (room: string) => `origins/${room}`;
export const refusedKey = (room: string) => `refused/${room}`;
export const droppedKey = (room: string) => `dropped/${room}`;

/** A "refused" notice is shown this long after the GM last said so (it repeats while it is true). */
export const REFUSED_NOTICE_MS = 25 * 60_000;
/** Copies without contact for this long are flagged before the 60-day expiry. */
export const EXPIRY_WARN_MS = 50 * 24 * 3600_000;
const MAX_DROPPED = 20;

export type Refused = Record<string, { holderFp: string; at: number }>;
export type Dropped = { ownerName: string; sheetName: string; fields: string[]; at: number };

export const getOrigins = async (room: string) => (await dbGet<Origins>("meta", originsKey(room))) ?? {};
export const putOrigins = (room: string, o: Origins) => dbPut("meta", originsKey(room), o);

export const getRefused = async (room: string) => (await dbGet<Refused>("meta", refusedKey(room))) ?? {};
export const addRefused = (room: string, n: { sheetId: string; holderFp: string; at: number }) =>
  dbUpdate<Refused>("meta", refusedKey(room), (cur) => ({ ...(cur ?? {}), [n.sheetId]: { holderFp: n.holderFp, at: n.at } }));

export const getDropped = async (room: string) => (await dbGet<Dropped[]>("meta", droppedKey(room))) ?? [];
export const addDropped = (room: string, d: Dropped) => dbUpdate<Dropped[]>("meta", droppedKey(room), (cur) => [...(cur ?? []), d].slice(-MAX_DROPPED));
export const clearDropped = (room: string) => dbPut("meta", droppedKey(room), []);

const FIELD_LABEL: Record<ContentKey, string> = {
  name: "nome", highConcept: "conceito", trouble: "dificuldade", aspects: "aspectos", skills: "perícias",
  stunts: "façanhas", extras: "extras", description: "descrição", fatePoints: "pontos de destino",
  refresh: "recarga", stress: "estresse", consequences: "consequências",
};
export const fieldLabels = (fields: string[]) => fields.map((f) => FIELD_LABEL[f as ContentKey] ?? f).join(", ");
