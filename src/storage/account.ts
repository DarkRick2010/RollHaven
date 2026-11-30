// Data from before the per-account separation, and from other identities of this browser.
// Rules (docs/PLANO.md seção 25):
// - The legacy database is NEVER deleted or modified, except for one marker saying who claimed it.
// - Claiming COPIES every record into the account database, never overwriting a record that already
//   exists there, then verifies the copy; only then the decision is written. A failure in the middle
//   leaves the legacy data intact and the choice open: running it again completes the copy.
// - Declining is remembered per account; the legacy data stays for whoever claims it.
import { dbGet, dbPut, existingDatabases, LEGACY_DB, currentDbName, openDb, openOtherDb, readAllEntries, STORES } from "./db";
import { normalizeSheet, type Sheet } from "../sheet/model";

const DECISION_KEY = "legacyDecision";
const CLAIMED_KEY = "legacyClaimedBy";
/** Stores that hold user data (meta also: keys, active sheet). Copied as they are. */
const DATA_STORES = ["sheets", "rolls", "roomRolls", "shared", "campaign", "meta"] as const;

export type LegacyDecision = { choice: "claimed" | "declined"; at: number };

export interface LegacySummary {
  sheets: Array<{ id: string; name: string }>;
  records: number;
  claimedBy: string | null;
}

async function withOther<T>(name: string, fn: (db: IDBDatabase) => Promise<T>): Promise<T | null> {
  if (!(await existingDatabases()).includes(name)) return null; // never create it by opening
  const db = await openOtherDb(name);
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

async function summarize(name: string): Promise<LegacySummary | null> {
  return withOther(name, async (db) => {
    let records = 0;
    for (const s of DATA_STORES) if (s !== "meta") records += (await readAllEntries(db, s)).length;
    const sheets = (await readAllEntries(db, "sheets")).map(([, v]) => normalizeSheet(v as Sheet)).map((s) => ({ id: s.id, name: s.name }));
    const meta = new Map(await readAllEntries(db, "meta"));
    return { sheets, records, claimedBy: (meta.get(CLAIMED_KEY) as string | undefined) ?? null };
  });
}

/**
 * Whether this account must decide about the legacy data now: it has data, nobody claimed it, and
 * this account has not decided yet. Unbound pages (outside Owlbear) ARE the legacy database: never.
 */
export async function pendingLegacyChoice(): Promise<LegacySummary | null> {
  if (currentDbName() === LEGACY_DB) return null;
  if (await dbGet<LegacyDecision>("meta", DECISION_KEY)) return null;
  const legacy = await summarize(LEGACY_DB);
  if (!legacy || legacy.records === 0 || legacy.claimedBy) return null;
  return legacy;
}

export const legacyDecision = () => dbGet<LegacyDecision>("meta", DECISION_KEY);

/** Copies records of another database into the current one (existing keys are kept). */
async function copyFrom(name: string, filter: (store: string, key: IDBValidKey) => boolean) {
  const target = await openDb();
  const copied = await withOther(name, async (src) => {
    const plan: Array<[string, IDBValidKey, unknown]> = [];
    for (const s of DATA_STORES) for (const [k, v] of await readAllEntries(src, s)) if (filter(s, k)) plan.push([s, k, v]);
    await new Promise<void>((resolve, reject) => {
      const tx = target.transaction([...STORES], "readwrite");
      for (const [s, k, v] of plan) {
        const os = tx.objectStore(s);
        const has = os.getKey(k);
        has.onsuccess = () => {
          if (has.result === undefined) os.put(v, k); // never overwrite what this account already has
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    // Verify: every planned key is present in the account database.
    for (const s of new Set(plan.map((p) => p[0]))) {
      const present = new Set((await readAllEntries(target, s)).map(([k]) => String(k)));
      for (const [ps, k] of plan) if (ps === s && !present.has(String(k))) throw new Error(`cópia incompleta: ${s}/${String(k)}`);
    }
    return plan.length;
  });
  if (copied === null) throw new Error("os dados antigos não existem mais neste navegador");
  return copied;
}

/** "Yes, these are mine": copy everything, verify, then record the decision. Safe to retry. */
export async function claimLegacy(): Promise<number> {
  const n = await copyFrom(LEGACY_DB, (store, key) => !(store === "meta" && (key === DECISION_KEY || key === CLAIMED_KEY)));
  await dbPut("meta", DECISION_KEY, { choice: "claimed", at: Date.now() } satisfies LegacyDecision);
  // Marker only (no data change): other accounts are not asked again; they still see it as "another
  // identity" and can import explicitly.
  await withOther(LEGACY_DB, (db) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction("meta", "readwrite");
    tx.objectStore("meta").put(currentDbName(), CLAIMED_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
  return n;
}

/** "No, start without them": remembered for this account; the legacy data is untouched. */
export const declineLegacy = () => dbPut("meta", DECISION_KEY, { choice: "declined", at: Date.now() } satisfies LegacyDecision);

export interface OtherIdentity {
  dbName: string;
  legacy: boolean;
  sheets: Array<{ id: string; name: string }>;
}

/** Sheets kept by other identities of THIS browser (other accounts, the legacy data). */
export async function otherIdentities(): Promise<OtherIdentity[]> {
  const out: OtherIdentity[] = [];
  for (const name of await existingDatabases()) {
    if (name === currentDbName()) continue;
    const s = await summarize(name);
    if (s && s.sheets.length) out.push({ dbName: name, legacy: name === LEGACY_DB, sheets: s.sheets });
  }
  return out;
}

/** Explicit import of chosen sheets from another identity (copy; existing sheets are not replaced). */
export async function importSheetsFrom(name: string, ids: string[]): Promise<number> {
  const want = new Set(ids);
  return copyFrom(name, (store, key) => store === "sheets" && want.has(String(key)));
}
