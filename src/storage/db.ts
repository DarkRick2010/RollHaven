// Minimal IndexedDB access. Nothing here is shared with other players.
//
// One database PER OWLBEAR ACCOUNT (docs/PLANO.md seção 25): inside Owlbear every page calls
// `bindAccount(OBR.player.id)` before touching storage, so two accounts in the same browser never mix
// sheets, keys or copies. The name is a hash of the id (the raw id is not written into the browser's
// database list). Unbound (outside Owlbear, tests) = the browser-wide LEGACY database, which is also
// the pre-separation data: it is only ever copied from, never deleted (src/storage/account.ts).
//
// This separates accounts against MIXING, not against someone with access to this browser profile:
// every database of an origin can be read with the browser's developer tools.

export const LEGACY_DB = "fate-roller";
export const ACCOUNT_DB_PREFIX = "fate-roller.acct.";
// v2: + "sheets"; v3: + "rolls"; v4: + "roomRolls"; v5: + "shared", "campaign"; v6: + "pins"
export const DB_VERSION = 6;
export const STORES = ["meta", "sheets", "rolls", "roomRolls", "shared", "campaign", "pins"] as const;
export type StoreName = (typeof STORES)[number];
/** Written by background.ts on load; read by the popover to prove both share this database. */
export const HEARTBEAT_KEY = "backgroundHeartbeat";

let dbName = LEGACY_DB;
let dbPromise: Promise<IDBDatabase> | undefined;

/** Database name of an Owlbear account: a hash of the id, never the name or color. */
export async function accountDbName(userId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`fate-roller/account|${userId}`));
  return ACCOUNT_DB_PREFIX + [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const REGISTRY_KEY = "fate-roller.accounts"; // fallback list when indexedDB.databases() is missing

/** Binds this page to an account's database. Call before any storage access (after OBR.onReady). */
export async function bindAccount(userId: string): Promise<string> {
  if (!userId) throw new Error("conta do Owlbear sem identificador"); // never fall back silently
  const name = await accountDbName(userId);
  if (name !== dbName && dbPromise) {
    void dbPromise.then((db) => db.close(), () => {});
    dbPromise = undefined;
  }
  dbName = name;
  try {
    const known = new Set<string>(JSON.parse(localStorage.getItem(REGISTRY_KEY) ?? "[]"));
    if (!known.has(name)) localStorage.setItem(REGISTRY_KEY, JSON.stringify([...known, name]));
  } catch {
    /* registry is only a fallback */
  }
  return name;
}

/** The database this page uses now. */
export const currentDbName = () => dbName;

/** For tests: back to the unbound (legacy) database. */
export function unbindAccount(): void {
  void dbPromise?.then((db) => db.close(), () => {});
  dbPromise = undefined;
  dbName = LEGACY_DB;
}

function openAt(name: string, version: number | undefined, upgrade: boolean): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(name) : indexedDB.open(name, version);
    req.onupgradeneeded = () => {
      if (!upgrade) return;
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function openDb(): Promise<IDBDatabase> {
  const name = dbName;
  dbPromise ??= openAt(name, DB_VERSION, true).then(
    (db) => {
      // Another page (popover/background) wants a newer schema: close so its upgrade is not blocked.
      db.onversionchange = () => {
        db.close();
        if (dbName === name) dbPromise = undefined;
      };
      return db;
    },
    (e) => {
      dbPromise = undefined; // allow a retry instead of caching the failure
      throw e;
    },
  );
  return dbPromise;
}

/** Names of this origin's RollHaven databases (accounts + legacy) that actually exist. */
export async function existingDatabases(): Promise<string[]> {
  if (typeof indexedDB.databases === "function") {
    const all = await indexedDB.databases();
    return all.map((d) => d.name ?? "").filter((n) => n === LEGACY_DB || n.startsWith(ACCOUNT_DB_PREFIX));
  }
  try {
    return [LEGACY_DB, ...JSON.parse(localStorage.getItem(REGISTRY_KEY) ?? "[]")];
  } catch {
    return [LEGACY_DB];
  }
}

/**
 * Opens ANOTHER existing database (migration, "data of another identity") at its current version:
 * no schema change, and never creates it (callers check `existingDatabases` first). Close it after use.
 */
export const openOtherDb = (name: string) => openAt(name, undefined, false);

/** All [key, value] pairs of one store of an open database (absent store: none). */
export function readAllEntries(db: IDBDatabase, store: string): Promise<Array<[IDBValidKey, unknown]>> {
  if (!db.objectStoreNames.contains(store)) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const os = tx.objectStore(store);
    const keys = os.getAllKeys();
    const values = os.getAll();
    tx.oncomplete = () => resolve(keys.result.map((k, i) => [k, values.result[i]]));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function run<T>(store: StoreName, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = op(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

export const dbGet = <T>(store: StoreName, key: string) => run<T | undefined>(store, "readonly", (s) => s.get(key));
export const dbPut = (store: StoreName, key: string, value: unknown) =>
  run<IDBValidKey>(store, "readwrite", (s) => s.put(value, key));
/**
 * Read-modify-write in ONE transaction, so a concurrent writer (another tab) cannot slip in between.
 * `fn` gets the current value and returns the value to store; throwing aborts without writing.
 */
export function dbUpdate<T>(store: StoreName, key: string, fn: (current: T | undefined) => T): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        const os = tx.objectStore(store);
        let next: T;
        let failure: unknown;
        const req = os.get(key);
        req.onsuccess = () => {
          try {
            next = fn(req.result as T | undefined);
            os.put(next, key);
          } catch (e) {
            failure = e;
            tx.abort();
          }
        };
        tx.oncomplete = () => resolve(next);
        tx.onabort = () => reject(failure ?? tx.error);
        tx.onerror = () => reject(failure ?? tx.error);
      }),
  );
}

export const dbAll = <T>(store: StoreName) => run<T[]>(store, "readonly", (s) => s.getAll());
export const dbDelete = (store: StoreName, key: string) => run<undefined>(store, "readwrite", (s) => s.delete(key));
