import { isHostedHubMode } from "./env";

type StorageRecord = Pick<Storage, "getItem" | "setItem">;

/**
 * Serialize a synchronous read-modify-write of an origin-wide storage record.
 * The callback must re-read inside the lock. Never retry a failed operation
 * (a destructive read, in particular, may already have taken effect).
 */
export async function withBrowserStorageLock<T>(
  storage: StorageRecord,
  key: string,
  operation: () => T,
): Promise<T> {
  if (isHostedHubMode()) throw new Error("Shared browser storage is disabled in hosted mode");
  if (typeof window === "undefined" || !window.navigator) return operation();
  if (window.navigator.locks) return window.navigator.locks.request(key, operation);

  // Web Locks require a secure context. On plain HTTP, readwrite transactions
  // on the same IndexedDB object store serialize operations across windows.
  const db = await openLockDatabase();
  try {
    for (let delay = 1; ; delay *= 2) {
      const result = await tryStorageOperation(db, storage, key, operation, delay > 256);
      if (result) return result.value;
      if (delay > 256) throw new Error("Waiting for another window's storage change");
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  } finally {
    db.close();
  }
}

const mutex = "ryco:storage-lock";

function openLockDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = window.indexedDB.open(mutex, 1);
    let blocked = false;
    open.addEventListener("blocked", () => {
      blocked = true;
      reject(new Error("Storage coordination is blocked"));
    });
    open.addEventListener("upgradeneeded", () => open.result.createObjectStore("mutex"));
    open.addEventListener("error", () => reject(open.error));
    open.addEventListener("success", () => {
      if (blocked) open.result.close();
      else resolve(open.result);
    });
  });
}

// localStorage updates can reach a renderer *after* another renderer's IDB
// transaction finished. Write a marker last and wait until it is visible.
// IDB holds just this marker, never the contents or the name of the record.
function tryStorageOperation<T>(
  db: IDBDatabase,
  storage: StorageRecord,
  key: string,
  operation: () => T,
  recoverEmpty: boolean,
): Promise<{ value: T } | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("mutex", "readwrite");
    let result: { value: T } | null = null;
    // A destructive take must reach its caller even if IDB fails after
    // localStorage committed. Never replay a completed callback.
    tx.addEventListener("abort", () => (result ? resolve(result) : reject(tx.error)));
    tx.addEventListener("complete", () => resolve(result));
    const store = tx.objectStore("mutex");
    const ready = store.get(0);
    ready.addEventListener("success", () => {
      try {
        const previous: string | undefined = ready.result;
        const current = storage.getItem(mutex);
        // localStorage.clear() can leave IDB intact. Reinitialize only if
        // the record is still missing after waiting for the previous writer.
        if (
          previous &&
          current !== previous &&
          !(recoverEmpty && current === null && storage.getItem(key) === null)
        )
          return;
        const token = Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) =>
          part.toString(16).padStart(8, "0"),
        ).join("");
        // Reserve enough space for the marker before changing user data.
        if (!current) storage.setItem(mutex, "0000000000000000");
        store.put(token, 0);
        result = { value: operation() };
        storage.setItem(mutex, token);
        resolve(result);
      } catch (error) {
        tx.abort();
        if (!result) reject(error);
      }
    });
  });
}
