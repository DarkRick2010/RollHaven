// Minimal IndexedDB access. Each browser keeps its own data; nothing here is shared with other players.

const DB_NAME = "fate-roller";
const DB_VERSION = 4; // v2: + "sheets"; v3: + "rolls"; v4: + "roomRolls"
export const STORES = ["meta", "sheets", "rolls", "roomRolls"] as const;
export type StoreName = (typeof STORES)[number];
/** Written by background.ts on load; read by the popover to prove both share this database. */
export const HEARTBEAT_KEY = "backgroundHeartbeat";

let dbPromise: Promise<IDBDatabase> | undefined;

export function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another page (popover/background) wants a newer schema: close so its upgrade is not blocked.
      db.onversionchange = () => {
        db.close();
        dbPromise = undefined;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = undefined; // allow a retry instead of caching the failure
      reject(req.error);
    };
  });
  return dbPromise;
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
export const dbAll = <T>(store: StoreName) => run<T[]>(store, "readonly", (s) => s.getAll());
export const dbDelete = (store: StoreName, key: string) => run<undefined>(store, "readwrite", (s) => s.delete(key));
