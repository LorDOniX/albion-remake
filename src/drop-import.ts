/**
 * Client-side folder drag-and-drop and zero-dependency ZIP archive extractor
 * (Store + Deflate via the native DecompressionStream('deflate-raw') API).
 */
import { tr } from './lang.ts';

export type NamedDataFile = File & { path: string };

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

export function normalizePath(path: string) {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
}

export function withPath(file: File, path: string): NamedDataFile {
  const normalized = normalizePath(path || file.webkitRelativePath || file.name);
  return Object.assign(file, { path: normalized });
}

interface ZipEntry {
  path: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function parseCentralDirectory(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of Central Directory sits at the end (22 bytes + optional comment up to 65535 bytes).
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) {
    throw new Error(tr('Soubor není platný .zip archiv.', 'The file is not a valid .zip archive.'));
  }
  const totalEntries = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset >= bytes.length) {
    throw new Error(tr('Poškozený .zip archiv (neplatná hlavička).', 'Corrupted .zip archive (invalid header).'));
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= bytes.length; i++) {
    if (view.getUint32(pos, true) !== CD_SIG) break;
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const rawName = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const path = normalizePath(decoder.decode(rawName));
    pos += 46 + nameLen + extraLen + commentLen;
    if (!path || path.endsWith('/') || path.startsWith('__MACOSX/') || path.includes('/__MACOSX/')) continue;
    entries.push({ path, method, flags, compressedSize, uncompressedSize, localOffset });
  }
  return entries;
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(tr('Prohlížeč nepodporuje rozbalování .zip (DecompressionStream). Rozbalte archiv a vyberte složku.',
      'This browser does not support .zip decompression (DecompressionStream). Extract the archive and choose the folder.'));
  }
  const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Extracts game-relevant files from a .zip archive (Store and Deflate) without external dependencies. */
export async function extractZipFiles(
  source: Blob | ArrayBuffer,
  onProgress?: (done: number, total: number) => void,
): Promise<NamedDataFile[]> {
  const buffer = source instanceof ArrayBuffer ? source : await source.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const all = parseCentralDirectory(bytes);

  // If the archive contains XLDLIBS/, only decompress XLDLIBS and DRIVERS/ALBISND.* to skip large unrelated files (videos, executables).
  const hasXldLibs = all.some(entry => entry.path.toUpperCase().split('/').includes('XLDLIBS'));
  const wanted = hasXldLibs
    ? all.filter(entry => {
      const parts = entry.path.toUpperCase().split('/');
      if (parts.includes('XLDLIBS')) return true;
      const base = parts.at(-1) ?? '';
      return parts.includes('DRIVERS') && (base === 'ALBISND.OPL' || base === 'ALBISND.AD');
    })
    : all.filter(entry => !/\.(?:exe|dll|smk|mp4|mkv|avi|pdf|txt|doc|iso|bin|cue)$/i.test(entry.path));

  const files: NamedDataFile[] = [];
  for (let i = 0; i < wanted.length; i++) {
    const entry = wanted[i];
    if (entry.flags & 1) {
      throw new Error(tr('Archiv .zip je zaheslovaný. Rozbalte ho na disk a vyberte složku.',
        'The .zip archive is password-protected. Extract it to disk and choose the folder.'));
    }
    if (entry.localOffset + 30 > bytes.length || view.getUint32(entry.localOffset, true) !== LFH_SIG) {
      throw new Error(tr(`Poškozený záznam v .zip: ${entry.path}`, `Corrupted .zip entry: ${entry.path}`));
    }
    const nameLen = view.getUint16(entry.localOffset + 26, true);
    const extraLen = view.getUint16(entry.localOffset + 28, true);
    const dataStart = entry.localOffset + 30 + nameLen + extraLen;
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);

    let data: Uint8Array;
    if (entry.method === 0) {
      data = compressed.slice();
    } else if (entry.method === 8) {
      data = await inflateRaw(compressed);
    } else {
      throw new Error(tr(`Nepodporovaná komprese v .zip (metoda ${entry.method}) u ${entry.path}. Použijte standardní Deflate ZIP nebo rozbalenou složku.`,
        `Unsupported .zip compression (method ${entry.method}) in ${entry.path}. Use standard Deflate ZIP or an extracted folder.`));
    }
    const baseName = entry.path.split('/').at(-1) ?? entry.path;
    files.push(withPath(new File([data as BlobPart], baseName), entry.path));
    if (onProgress && (i % 12 === 0 || i === wanted.length - 1)) onProgress(i + 1, wanted.length);
  }
  return files;
}

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => { readEntries: (success: (entries: FsEntry[]) => void, error?: (err: unknown) => void) => void };
}

async function readEntryTree(entry: FsEntry, prefix: string, out: NamedDataFile[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
    out.push(withPath(file, prefix ? `${prefix}/${entry.name}` : entry.name));
  } else if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const dirPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    // Chrome/Safari return at most 100 entries per readEntries() call; loop until empty.
    while (true) {
      const batch = await new Promise<FsEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await readEntryTree(child, dirPath, out);
    }
  }
}

/** Collects files from a drag-and-drop DataTransfer (supports dropped folders, multiple files, or a .zip archive). */
export async function collectDroppedFiles(
  dataTransfer: DataTransfer,
  onProgress?: (done: number, total: number) => void,
): Promise<NamedDataFile[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: FsEntry[] = [];
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.() as unknown as FsEntry | null;
    if (entry) entries.push(entry);
  }

  const collected: NamedDataFile[] = [];
  if (entries.length) {
    for (const entry of entries) await readEntryTree(entry, '', collected);
  } else {
    for (const file of Array.from(dataTransfer.files ?? [])) collected.push(withPath(file, file.webkitRelativePath || file.name));
  }

  // If a .zip file was dropped (and no XLDLIBS folder alongside it), unpack the archive directly.
  const hasXldLibs = collected.some(file => file.path.toUpperCase().split('/').includes('XLDLIBS'));
  if (!hasXldLibs) {
    const zip = collected.find(file => /\.zip$/i.test(file.name));
    if (zip) return extractZipFiles(zip, onProgress);
  }
  return collected;
}
