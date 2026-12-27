// The big tables' row caches (lib/crm.ts cachedRead), kept on disk so a new
// tab or a reload asks only for what changed, not ~30 MB of sellers, buyers
// and deals again. One IndexedDB record per user, workspace and table.
// Anything going wrong here just means a full read, as before.

const DB = 'clozr-rows';
const STORE = 'rows';

export type StoredRows<T> = { at: number; cursor: string | null; rpc: boolean; rows: T[] };

let dbP: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbP ??= new Promise((ok) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => ok(req.result);
      req.onerror = () => ok(null);
      req.onblocked = () => ok(null);
    } catch { ok(null); }
  });
  return dbP;
}

function run<R>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<R | null> {
  return db().then((d) => (d ? new Promise<R | null>((ok) => {
    try {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => ok((req.result as R) ?? null);
      req.onerror = () => ok(null);
    } catch { ok(null); }
  }) : null));
}

export const loadRows = <T,>(key: string) => run<StoredRows<T>>('readonly', (s) => s.get(key));
export const saveRows = <T,>(key: string, v: StoredRows<T>) => run('readwrite', (s) => s.put(v, key)).then(() => undefined);
/** Sign-out: nothing of the workspace stays on the device. */
export const clearRows = () => run('readwrite', (s) => s.clear()).then(() => undefined);
