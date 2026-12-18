import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test as nodeTest } from 'node:test';

const js = mkdtempSync(join(tmpdir(), 'albion-maps-'));
after(() => rmSync(js, { recursive: true, force: true }));
writeFileSync(join(js, 'package.json'), '{"type":"module"}');
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
  '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
const moduleFrom = name => import(pathToFileURL(join(js, 'src', name + '.js')).href);
const [{ Installation }, { parseMap }, overview, events] = await Promise.all(['assets', 'map', 'map-overview', 'events'].map(moduleFrom));

const dataDir = process.env.ALBION_DATA ?? 'original-game-czech-language';
const root = join(dataDir, 'XLDLIBS');
// The original game is not in git: without it the tests that read it are skipped.
const hasData = existsSync(root);
const test = hasData ? nodeTest : name => nodeTest(name, { skip: `needs the original game data in ${root}` }, () => {});
const source = hasData && new Installation(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => {
    const path = join(entry.parentPath, entry.name);
    const file = new File([readFileSync(path)], entry.name);
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  }));

test('the map browser lists every map and finds entrances, including exits that keep the square', async () => {
  const ids = await source.ids('MAPDATA');
  assert.equal(ids.length, 177);
  assert.ok(ids.includes(100) && ids.includes(123) && ids.includes(399));
  const entrances = new Map();
  for (const id of ids) {
    const map = parseMap(id, await source.entry('MAPDATA', id));
    overview.collectEntrances(entrances, map.events.blocks, `mapy ${id}`, id, map.events.zones);
  }
  assert.deepEqual(entrances.get(123), [{ from: 'mapy 111', fromMap: 111, x: 8, y: 4 }]);
  // Winning at Argim's structure swaps 122 for its lifeless twin 164 on the same square.
  assert.deepEqual(entrances.get(164).find(entry => entry.fromMap === 122), { from: 'mapy 122', fromMap: 122, x: 80, y: 11 });
});

test('events of map 123 are described with their texts and exits', async () => {
  const map = parseMap(123, await source.entry('MAPDATA', 123));
  const texts = events.readStringTable(await source.mapText(123)).map(events.formatText);
  const exit = map.events.zones[3].find(zone => zone.x === 8);
  const { kind, exit: target } = overview.chainKind(map.events.blocks, exit.block);
  assert.equal(kind, 'exit');
  assert.equal(target.mapId, 111);
  const descriptions = map.events.zones.flat().flatMap(zone => overview.chainBlocks(map.events.blocks, zone.block)
    .map(index => overview.describeBlock(map.events.blocks[index].data, 123, texts)));
  assert.ok(descriptions.some(text => text.startsWith('Přechod na mapu 111')));
  assert.ok(descriptions.includes('Text 1: „Velký hliněný hrnec. Není v něm nic cenného.“'));
  assert.deepEqual(overview.triggerNames(1 | 2 | 8), ['krok', 'prohlédnout', 'mluvit']);
});
