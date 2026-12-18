// Writes the texts of game-texts/ from the original game files: system.json (ENGLISH/SYSTEXTS), words.json
// (ENGLISH/WORDLIS0.XLD), items.json (ITEMNAME.DAT), maps.json (ENGLISH/MAPTEXT*.XLD) and events.json
// (ENGLISH/EVNTTXT*.XLD). Each file names the installation it comes from; the game uses it only with that one.
// Run from the project root:
//   node tools/export-game-texts.mjs [path to XLDLIBS]
// The texts are written as the game reads them (the Czech code page decoded); edit them in the JSON, keeping the
// {…} codes, the %d placeholders, ^ for a line break and the characters the fonts have (src/game-texts.ts).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] ?? 'original-game-czech-language/XLDLIBS');
const out = resolve('game-texts');
const js = mkdtempSync(join(tmpdir(), 'albion-texts-'));
try {
  writeFileSync(join(js, 'package.json'), '{"type":"module"}');
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
    '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
  const load = name => import(pathToFileURL(join(js, 'src', name + '.js')).href);
  const [{ Installation, readStringTable }, { TEXT_CHARACTERS }] = await Promise.all(['assets', 'game-texts'].map(load));

  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name);
    const file = new File([readFileSync(path)], entry.name);
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  });
  const source = new Installation(files);
  const edition = await source.edition();

  const system = Object.fromEntries([...await source.originalSystemTexts()].map(([id, text]) => [id, text]));
  const words = Object.fromEntries((await source.originalWordList()).map((word, id) => [id, word]).filter(([, word]) => word));
  const items = {};
  for (const { id } of await source.itemsList()) items[id] = (await source.originalItem(id)).name;
  const table = async family => {
    const result = {};
    for (const id of await source.ids(family)) {
      try { result[id] = readStringTable(await source.entry(family, id)); } catch { /* an empty slot */ }
    }
    return result;
  };
  const maps = await table('ENGLISH/MAPTEXT');
  const events = await table('ENGLISH/EVNTTXT');

  mkdirSync(out, { recursive: true });
  const strange = new Set();
  const check = text => { if (!TEXT_CHARACTERS.test(text)) for (const char of text) if (!TEXT_CHARACTERS.test(char)) strange.add(char); };
  // One entry per line keeps the files readable and their diffs small.
  const write = (name, texts) => {
    const lines = Object.entries(texts).map(([id, value]) => {
      for (const text of [value].flat()) check(text);
      return `    ${JSON.stringify(id)}: ${Array.isArray(value)
        ? `[\n${value.map(text => `      ${JSON.stringify(text)}`).join(',\n')}\n    ]` : JSON.stringify(value)}`;
    });
    writeFileSync(join(out, name), `{\n  "edition": ${JSON.stringify(edition)},\n  "texts": {\n${lines.join(',\n')}\n  }\n}\n`);
    console.log(`game-texts/${name}: ${lines.length} položek`);
  };
  write('system.json', system);
  write('words.json', words);
  write('items.json', items);
  write('maps.json', maps);
  write('events.json', events);
  if (strange.size) console.log(`Znaky, které fonty hry nemají: ${[...strange].map(char => JSON.stringify(char)).join(' ')}`);
} finally {
  rmSync(js, { recursive: true, force: true });
}
