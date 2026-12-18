/**
 * File contents for demo attachments. Kept in IndexedDB (localStorage is too small for files);
 * only metadata lives in the demo state. Falls back to memory where IndexedDB is unavailable
 * (private browsing in some browsers, tests), in which case files last for the page visit.
 */
const DB = 'leadpulse-demo-files';
const STORE = 'files';
const memory = new Map<string, Blob>();

const hasIdb = () => typeof indexedDB !== 'undefined';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function putFile(id: string, blob: Blob) {
  if (!hasIdb()) return void memory.set(id, blob);
  try {
    await run('readwrite', (s) => s.put(blob, id));
  } catch {
    memory.set(id, blob);
  }
}

export async function getFile(id: string): Promise<Blob | undefined> {
  if (memory.has(id)) return memory.get(id);
  if (!hasIdb()) return undefined;
  try {
    return (await run<Blob | undefined>('readonly', (s) => s.get(id) as IDBRequest<Blob | undefined>)) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function deleteFile(id: string) {
  memory.delete(id);
  if (!hasIdb()) return;
  try {
    await run('readwrite', (s) => s.delete(id));
  } catch {
    /* already gone */
  }
}

export async function clearFiles() {
  memory.clear();
  if (!hasIdb()) return;
  try {
    await run('readwrite', (s) => s.clear());
  } catch {
    /* nothing to clear */
  }
}

/** Starts a download for a blob with the given file name. */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
