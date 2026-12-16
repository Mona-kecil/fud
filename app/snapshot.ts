import type { OwnerRecord } from "../src/lib/record-types";

// Increment when the dashboard response shape changes.
const snapshotVersion = 2;
type Snapshot = { version: number; path: string; data: OwnerRecord };
let signingOut = false;
let generation: string | null | undefined;
export const generationKey = "fud.snapshot-generation";

function currentGeneration(): string | null {
  try {
    return localStorage.getItem(generationKey);
  } catch {
    return null;
  }
}

function invalidate(): void {
  signingOut = true;
  try {
    localStorage.setItem(generationKey, crypto.randomUUID());
  } catch {
    // Storage can be unavailable; the current tab still stops writing.
  }
}

function validGeneration(): boolean {
  if (generation === undefined) generation = currentGeneration();
  return !signingOut && generation === currentGeneration();
}

function monthOf(path: string): string | null {
  if (path.startsWith("home?")) return "home";
  return new URLSearchParams(path.split("?")[1]).get("month");
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("fud-record", 1);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new Error("Snapshot storage timed out."));
    }, 1500);
    request.onupgradeneeded = () => request.result.createObjectStore("owners");
    request.onsuccess = () => {
      clearTimeout(timer);
      if (timedOut) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
  });
}

function bounded<T>(transaction: IDBTransaction, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        transaction.abort();
      } catch {}
      reject(new Error("Snapshot storage timed out."));
    }, 1500);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function readSnapshot(owner: string, path: string): Promise<OwnerRecord | undefined> {
  if (!validGeneration()) return undefined;
  const db = await database();
  try {
    const transaction = db.transaction("owners");
    return await bounded(
      transaction,
      new Promise((resolve, reject) => {
        const request = transaction.objectStore("owners").get(owner);
        request.onsuccess = () => {
          const entries: Snapshot[] = request.result ?? [];
          resolve(
            validGeneration()
              ? entries.find(
                  (entry) =>
                    entry.version === snapshotVersion && monthOf(entry.path) === monthOf(path),
                )?.data
              : undefined,
          );
        };
        request.onerror = () => reject(request.error);
      }),
    );
  } finally {
    db.close();
  }
}

export async function saveSnapshot(owner: string, path: string, data: OwnerRecord): Promise<void> {
  if (!validGeneration()) return;
  const db = await database();
  try {
    if (!validGeneration()) return;
    const transaction = db.transaction("owners", "readwrite");
    await bounded(
      transaction,
      new Promise<void>((resolve, reject) => {
        const store = transaction.objectStore("owners");
        const request = store.get(owner);
        request.onsuccess = () => {
          if (!validGeneration()) return;
          const entries: Snapshot[] = request.result ?? [];
          const month = monthOf(path);
          const currentMonth = new URLSearchParams(path.split("?")[1]).get("today")?.slice(0, 7);
          const rest = entries.filter(
            (entry) => entry.version === snapshotVersion && monthOf(entry.path) !== month,
          );
          const home = rest.filter((entry) => monthOf(entry.path) === "home");
          const reports = rest.filter((entry) => monthOf(entry.path) !== "home");
          const current = reports.find((entry) => monthOf(entry.path) === currentMonth);
          const keep = month === "home" ? reports : [current ?? reports[0]].filter(Boolean);
          store.put([{ version: snapshotVersion, path, data }, ...home, ...keep], owner);
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      }),
    );
  } finally {
    db.close();
  }
}

/** Forget one Owner's stored records, so a deleted Transaction cannot return from storage. */
export async function dropSnapshots(owner: string): Promise<void> {
  const db = await database();
  try {
    const transaction = db.transaction("owners", "readwrite");
    await bounded(
      transaction,
      new Promise<void>((resolve, reject) => {
        transaction.objectStore("owners").delete(owner);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      }),
    );
  } finally {
    db.close();
  }
}

export async function clearSnapshots(): Promise<void> {
  invalidate();
  const db = await database();
  try {
    const transaction = db.transaction("owners", "readwrite");
    await bounded(
      transaction,
      new Promise<void>((resolve, reject) => {
        transaction.objectStore("owners").clear();
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      }),
    );
  } finally {
    db.close();
  }
}

export function signOut(event: MouseEvent): void {
  if (event.button === 2) return;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    void clearSnapshots().catch(() => {});
    return;
  }
  event.preventDefault();
  const link = event.currentTarget;
  if (!(link instanceof HTMLAnchorElement)) return;
  const target = link.href;
  void clearSnapshots()
    .catch(() => {})
    .finally(() => window.location.assign(target));
}
