import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';

const js = mkdtempSync(join(tmpdir(), 'albion-drop-test-'));
after(() => rmSync(js, { recursive: true, force: true }));
writeFileSync(join(js, 'package.json'), '{"type":"module"}');
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
  '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
const { extractZipFiles } = await import(pathToFileURL(join(js, 'src', 'drop-import.js')).href);
const { Installation } = await import(pathToFileURL(join(js, 'src', 'assets.js')).href);
const { collectStoredEntries } = await import(pathToFileURL(join(js, 'src', 'stored-data.js')).href);

function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const { name, data, method } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = Buffer.from(data);
    const compressed = method === 8 ? deflateRawSync(raw) : raw;

    const lfh = Buffer.alloc(30 + nameBytes.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(lfh, 30);
    localParts.push(lfh, compressed);

    const cd = Buffer.alloc(46 + nameBytes.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBytes.copy(cd, 46);
    cdParts.push(cd);

    offset += lfh.length + compressed.length;
  }
  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

test('extractZipFiles unpacks Store and Deflate Albion archives and skips __MACOSX / unrelated files', async () => {
  const mapBytes = new Uint8Array([0x58, 0x4c, 0x44, 0x30, 0x49, 0x00, 1, 2, 3, 4]);
  const oplBytes = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
  const zip = buildZip([
    { name: 'Albion/XLDLIBS/MAPDATA1.XLD', data: mapBytes, method: 8 },
    { name: 'Albion/DRIVERS/ALBISND.OPL', data: oplBytes, method: 0 },
    { name: '__MACOSX/Albion/XLDLIBS/._MAPDATA1.XLD', data: [9, 9], method: 0 },
    { name: 'Albion/MAIN.EXE', data: [0x4d, 0x5a], method: 0 },
  ]);

  const files = await extractZipFiles(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength));
  assert.deepEqual(files.map(f => f.path), ['Albion/XLDLIBS/MAPDATA1.XLD', 'Albion/DRIVERS/ALBISND.OPL']);
  assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()), mapBytes);
  assert.deepEqual(new Uint8Array(await files[1].arrayBuffer()), oplBytes);
});

test('extractZipFiles rejects invalid data with a clear error', async () => {
  await assert.rejects(() => extractZipFiles(new Uint8Array([1, 2, 3, 4]).buffer), /zip/i);
});

test('flat ZIP without XLDLIBS/ folder and DRIVERS/ALBISND.OPL normalize cleanly for Installation and IndexedDB', async () => {
  const dummy = new Uint8Array([1, 2, 3, 4]);
  const opl = new Uint8Array([0x10, 0x20, 0x30]);
  const zip = buildZip([
    { name: 'MAPDATA1.XLD', data: dummy, method: 8 },
    { name: 'LABDATA0.XLD', data: dummy, method: 0 },
    { name: 'PALETTE0.XLD', data: dummy, method: 0 },
    { name: 'PALETTE.000', data: dummy, method: 0 },
    { name: 'ENGLISH/SYSTEXTS', data: dummy, method: 8 },
    { name: 'ALBISND.OPL', data: opl, method: 0 },
  ]);
  const files = await extractZipFiles(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength));
  const stored = collectStoredEntries(files);
  assert.deepEqual(stored.map(e => e.path).sort(), [
    'DRIVERS/ALBISND.OPL',
    'XLDLIBS/ENGLISH/SYSTEXTS',
    'XLDLIBS/LABDATA0.XLD',
    'XLDLIBS/MAPDATA1.XLD',
    'XLDLIBS/PALETTE.000',
    'XLDLIBS/PALETTE0.XLD',
  ]);
  const inst = new Installation(files);
  assert.deepEqual(await inst.timbreLibrary(), opl);
});
