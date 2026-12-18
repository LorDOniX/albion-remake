/**
 * The game data of a folder the player picked, kept in the browser's IndexedDB (database albion-data), so the next
 * visit starts without picking it again. Only the files under XLDLIBS are kept (about 89 MB for the Czech
 * installation); localStorage would hold only some 5 MB of text. The browser is asked to keep the data
 * (navigator.storage.persist), otherwise it may drop them when the disk runs short.
 */
import { servedDataFiles, type DataFile } from './assets.ts';
import { language, tr } from './lang.ts';

// Each language (lang.ts) keeps its own installation: the Czech one in albion-data, the English one in albion-data-en.
const DATABASE = language === 'en' ? 'albion-data-en' : 'albion-data';
const FILES = 'files';
const META = 'meta';

export interface StoredInfo { files: number; bytes: number; savedAt: number; persisted: boolean }

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES, { keyPath: 'path' });
      request.result.createObjectStore(META);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore, meta: IDBObjectStore) => IDBRequest<T> | void) {
  const database = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const run = database.transaction([FILES, META], mode);
      const request = work(run.objectStore(FILES), run.objectStore(META));
      run.oncomplete = () => resolve(request ? request.result : undefined);
      run.onabort = run.onerror = () => reject(run.error ?? new Error(tr('Data hry se nepodařilo uložit do prohlížeče.', 'The game data could not be stored in the browser.')));
    });
  } finally {
    database.close();
  }
}

/** The path of a picked file from XLDLIBS on (XLDLIBS/…), as assets.ts Installation finds it, or undefined. */
function libsPath(file: File) {
  const parts = (file.webkitRelativePath || file.name).split('/');
  const root = parts.map(part => part.toUpperCase()).lastIndexOf('XLDLIBS');
  return root < 0 ? undefined : parts.slice(root).join('/');
}

/** Keeps the XLDLIBS files of a picked folder in place of any kept before. */
export async function storeDataFiles(files: File[]) {
  const kept = files.flatMap(file => {
    const path = libsPath(file);
    return path ? [{ path, data: file as Blob }] : [];
  });
  if (!kept.length) return;
  const info = { files: kept.length, bytes: kept.reduce((sum, file) => sum + file.data.size, 0), savedAt: Date.now() };
  await transaction('readwrite', (store, meta) => {
    store.clear();
    for (const file of kept) store.put(file);
    meta.put(info, 'installation');
  });
  await navigator.storage?.persist?.().catch(() => false);
}

/** The kept files as data files for Installation, or undefined when none are kept. */
export async function storedDataFiles(): Promise<DataFile[] | undefined> {
  if (typeof indexedDB === 'undefined') return;
  const records = await transaction<{ path: string; data: Blob }[]>('readonly', store => store.getAll()).catch(() => undefined);
  if (!records?.length) return;
  return records.map(({ path, data }) => ({ path, arrayBuffer: () => data.arrayBuffer() }));
}

/** What is kept, or undefined. */
export async function storedDataInfo(): Promise<StoredInfo | undefined> {
  if (typeof indexedDB === 'undefined') return;
  const info = await transaction<Omit<StoredInfo, 'persisted'>>('readonly', (_, meta) => meta.get('installation')).catch(() => undefined);
  if (!info) return;
  return { ...info, persisted: await navigator.storage?.persisted?.().catch(() => false) ?? false };
}

export async function forgetDataFiles() {
  await transaction('readwrite', (store, meta) => { store.clear(); meta.clear(); });
}

/** The game data the pages start with: the server's (servedDataFiles), else the kept ones, else none. */
export async function knownDataFiles(base = './'): Promise<{ files: DataFile[]; from: 'server' | 'browser' } | undefined> {
  const served = await servedDataFiles(base).catch(() => undefined);
  if (served) return { files: served, from: 'server' };
  const stored = await storedDataFiles();
  if (stored) return { files: stored, from: 'browser' };
}
