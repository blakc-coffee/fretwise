import type { Lesson } from './music/presets.ts';

const STORE = 'lessons';
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('fretwise', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => (db.close(), resolve(req.result));
    tx.onerror = tx.onabort = () => (db.close(), reject(tx.error));
  });
}
export const listLessons = () => run<Lesson[]>('readonly', (s) => s.getAll());
export const saveLesson = (l: Lesson) => run('readwrite', (s) => s.put(l));
export const deleteLesson = (id: string) => run('readwrite', (s) => s.delete(id));
