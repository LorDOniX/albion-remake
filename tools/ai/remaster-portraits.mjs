#!/usr/bin/env node
/**
 * Batch AI Remaster generator for Albion's remaining SMLPORT portraits (155 unique faces) using Gemini Image API.
 * Saves masked 136x148 WebP files into hd/portraits/<id>.webp and updates hd/portraits/manifest.json.
 * Resumes cleanly: skips IDs that already exist in hd/portraits/ unless --force is passed, and reuses exact binary duplicates.
 *
 * Usage:
 *   GEMINI_API_KEY=... node tools/ai/remaster-portraits.mjs [--ids 11,12,13] [--limit 20] [--model gemini-2.5-flash-image] [--force]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');
const limit = Number(option('--limit', '0')) || Infinity;
const onlyIds = option('--ids', '') ? new Set(option('--ids', '').split(',').map(Number).filter(Boolean)) : null;
const model = option('--model', 'gemini-2.5-flash-image');
const apiKey = process.env.GEMINI_API_KEY;

if (!dryRun && !apiKey) {
  console.error('Missing GEMINI_API_KEY environment variable. Pass --dry-run to preview unique portraits without calling the API.');
  process.exit(1);
}

const outDir = resolve('hd/portraits');
mkdirSync(outDir, { recursive: true });
const manifestPath = join(outDir, 'manifest.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { version: 1, scale: 4, files: {} };

const js = mkdtempSync(join(tmpdir(), 'albion-remaster-'));
try {
  writeFileSync(join(js, 'package.json'), '{"type":"module"}');
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
    '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
  const load = name => import(pathToFileURL(join(js, 'src', name + '.js')).href);
  const { Installation, rgba } = await load('assets');

  const root = resolve(option('--data', 'original-game-czech-language/XLDLIBS'));
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => {
    const p = join(e.parentPath, e.name);
    const f = new File([readFileSync(p)], e.name);
    Object.defineProperty(f, 'webkitRelativePath', { value: p });
    return f;
  });
  const source = new Installation(files);
  const pal = await source.palette(19);
  const pack = existsSync(resolve('hd/pack.json')) ? JSON.parse(readFileSync(resolve('hd/pack.json'), 'utf8')) : null;

  const ids = await source.ids('SMLPORT');
  const byHash = new Map();
  let processed = 0;

  for (const id of ids) {
    if (onlyIds && !onlyIds.has(id)) continue;
    const img = await source.portrait(id).catch(() => undefined);
    if (!img) continue;
    const hash = createHash('sha1').update(img.frames[0]).digest('hex');
    const outFile = `${id}.png`;
    const outPath = join(outDir, outFile);

    if (byHash.has(hash)) {
      const firstFile = byHash.get(hash);
      if (!dryRun && existsSync(join(outDir, firstFile)) && (!existsSync(outPath) || force)) {
        copyFileSync(join(outDir, firstFile), outPath);
        manifest.files[`SMLPORT/${id}`] = outFile;
      }
      continue;
    }
    byHash.set(hash, outFile);
    if (!force && existsSync(outPath)) {
      manifest.files[`SMLPORT/${id}`] = outFile;
      continue;
    }
    if (processed >= limit) break;
    if (dryRun) {
      console.log(`[dry-run] Would remaster SMLPORT/${id} (${img.width}x${img.height})`);
      processed++;
      continue;
    }

    // Prepare 8x nearest PNG over dark charcoal (#181a18)
    const pixels = rgba(img.frames[0], pal, 0);
    const w8 = img.width * 8, h8 = img.height * 8;
    const inputRaw = Buffer.alloc(w8 * h8 * 4);
    for (let y = 0; y < h8; y++) {
      const sy = Math.floor(y / 8);
      for (let x = 0; x < w8; x++) {
        const si = (sy * img.width + Math.floor(x / 8)) * 4;
        const di = (y * w8 + x) * 4;
        if (pixels[si + 3] < 128) { inputRaw[di] = 24; inputRaw[di + 1] = 26; inputRaw[di + 2] = 24; inputRaw[di + 3] = 255; }
        else { inputRaw[di] = pixels[si]; inputRaw[di + 1] = pixels[si + 1]; inputRaw[di + 2] = pixels[si + 2]; inputRaw[di + 3] = 255; }
      }
    }
    const pngIn = execFileSync('ffmpeg', [
      '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w8}x${h8}`, '-i', 'pipe:0',
      '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1',
    ], { input: inputRaw });

    const prompt = 'Edit this 1995 RPG pixel portrait (Albion by Blue Byte) into a crisp, faithful hand-painted 1990s PC RPG portrait remaster. Keep the EXACT pose, species (human or feline Iskai), facial proportions, lighting, clothing, and color palette on a flat dark charcoal (#181a18) background. Natural painted brush texture, clear eyes, no melted or waxy AI artifacts.';
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { inline_data: { mime_type: 'image/png', data: pngIn.toString('base64') } },
            { text: prompt },
          ],
        }],
        generationConfig: { responseModalities: ['IMAGE'] },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status} on SMLPORT/${id}: ${await res.text()}`);
    const data = await res.json();
    const part = data.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data || p.inline_data?.data);
    const b64 = part?.inlineData?.data ?? part?.inline_data?.data;
    if (!b64) { console.warn(`No image returned for SMLPORT/${id}, skipping`); continue; }

    // Downscale to 136x148 and apply original silhouette alpha mask
    const w4 = img.width * 4, h4 = img.height * 4;
    const aiRaw = execFileSync('ffmpeg', [
      '-loglevel', 'error', '-i', 'pipe:0',
      '-vf', `scale=${w4}:${h4}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w4}:${h4}`,
      '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
    ], { input: Buffer.from(b64, 'base64') });

    const entry = pack?.images?.[`SMLPORT/${id}`];
    if (entry) {
      const [pageIdx, x, y] = entry.frames[0];
      const alphaRaw = execFileSync('ffmpeg', [
        '-loglevel', 'error', '-i', resolve('hd', pack.pages[pageIdx]),
        '-vf', `crop=${img.width * pack.scale}:${img.height * pack.scale}:${x}:${y},scale=${w4}:${h4}:flags=lanczos`,
        '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
      ]);
      for (let i = 3; i < aiRaw.length; i += 4) aiRaw[i] = alphaRaw[i];
    }
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w4}x${h4}`, '-i', 'pipe:0',
      outPath,
    ], { input: aiRaw });

    manifest.files[`SMLPORT/${id}`] = outFile;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    processed++;
    console.log(`Remastered SMLPORT/${id} -> ${outFile} (${processed})`);
  }
  if (!dryRun) writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(dryRun ? `Dry-run: ${processed} unique portrait(s) pending.` : `Done: ${processed} portrait(s) remastered.`);
} finally {
  rmSync(js, { recursive: true, force: true });
}
