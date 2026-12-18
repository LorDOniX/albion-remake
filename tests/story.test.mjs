import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';

const js = mkdtempSync(join(tmpdir(), 'albion-story-'));
after(() => rmSync(js, { recursive: true, force: true }));
writeFileSync(join(js, 'package.json'), '{"type":"module"}');
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
  '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
const { parseRoute, parseStory, routeMaps } = await import(pathToFileURL(join(js, 'src', 'story-data.js')).href);

test('map routes come from segment titles, ranges included', () => {
  assert.deepEqual(parseRoute('Toronto (300) a servisní paluba (150)'), [300, 150]);
  assert.deepEqual(parseRoute('Gratogel (201 → 143–148 → 141)'), [201, [143, 144, 145, 146, 147, 148], 141]);
  assert.deepEqual(routeMaps([157, 158, 157, 158]), [157, 158]);
});

test('every segment of the campaign notes lands in a chapter with a route and a unique anchor', () => {
  const { intro, chapters } = parseStory(readFileSync('docs/ALBION-POKRYTI-KAMPANE.md', 'utf8'));
  assert.match(intro, /^Souvislý průchod z nové hry/);
  const segments = chapters.flatMap(chapter => chapter.segments);
  assert.equal(segments.length, 27);
  assert.ok(!chapters.some(chapter => chapter.title === 'Další úseky'), 'a segment matches no chapter');
  assert.equal(new Set(segments.map(segment => segment.id)).size, segments.length);
  for (const segment of segments) assert.ok(segment.route.length, `${segment.title} has no maps`);
  assert.equal(chapters[0].segments[0].id, 'toronto-a-servisni-paluba');
  assert.deepEqual(chapters.map(chapter => chapter.segments[0].number), chapters.map(chapter => `${chapter.number}.1`));
  const murder = segments.find(segment => segment.heading === 'Vyšetření vraždy');
  assert.deepEqual(murder.route, [113, 114, 110, 200, 122, 116, 113]);
});
