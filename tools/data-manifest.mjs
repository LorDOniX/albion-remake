// Writes game-data/manifest.json for a production build that brings its own game data: copy the Albion installation (the
// whole folder, its XLDLIBS folder or the files of XLDLIBS) into a game-data/ folder next to index.html, then run
//   node tools/data-manifest.mjs [data folder, default dist/game-data]
// The game, the map browser and the other helper pages then load the data from the server without a folder picker
// (src/assets.ts servedDataFiles). Static servers cannot list a folder, hence the list of files.
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const folder = resolve(process.argv[2] ?? 'dist/game-data');
const files = readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .filter(path => path !== 'manifest.json')
  .sort();
const anchor = files.find(path => /(^|\/)MAPDATA1\.XLD$/i.test(path));
if (!anchor) throw new Error(`Ve složce ${folder} chybí MAPDATA1.XLD: zkopírujte do ní instalaci Albionu nebo její XLDLIBS.`);
const size = files.reduce((sum, path) => sum + statSync(join(folder, path)).size, 0);
writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ files }, null, 1) + '\n');
console.log(`${join(folder, 'manifest.json')}: ${files.length} souborů, ${(size / 1048576).toFixed(1)} MB (${anchor})`);
