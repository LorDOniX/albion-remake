// Builds the HD pack in hd/ from frames another upscaler (an AI such as ESRGAN) made of the input that
//   node tools/export-hd.mjs --ai-input [folder]
// wrote. Run from the project root:
//   node tools/import-hd.mjs [--format webp|png] [--quality 1-100] [--nearest groups|none] [folder, default hd-ai]
// Each frame of <folder>/output (same name as in input, every one upscaled by the same whole factor) is cut out of
// its border; frames with a see-through colour take their alpha from <folder>/output-masks, or from the input mask
// upscaled by xBR when there is no upscaled mask. Frames missing from output are upscaled by xBR, so a part (say the
// full-screen pictures only) can come from the AI and the rest stay as they are. The groups of --nearest (by default
// figures,monsters) leave out the AI and keep their pixels: colours by the nearest pixel, the outline by xBR. The game then recolours the frames
// by the palette in force as with the xBR pack (src/hd.ts).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { crop, nearest, nearestGroups, pageFormat, readPng, upscaler, writePack } from './hd-common.mjs';

const args = process.argv.slice(2);
const format = pageFormat(args);
const pixelated = nearestGroups(args);
const folder = resolve(args[0] ?? 'hd-ai');
const manifestPath = join(folder, 'manifest.json');
if (!existsSync(manifestPath)) throw new Error(`${manifestPath} chybí: nejdřív spusťte node tools/export-hd.mjs --ai-input.`);
const { version, items } = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (version !== 1) throw new Error(`${manifestPath}: neznámá verze ${version}.`);

// The factor of the AI output, the same for every frame.
const upscaled = new Set(existsSync(join(folder, 'output')) ? readdirSync(join(folder, 'output')) : []);
let scale;
const mismatched = [];
for (const item of items) {
  if (!upscaled.has(item.file) || pixelated.has(item.group)) continue;
  const input = readPng(join(folder, 'input', item.file)), output = readPng(join(folder, 'output', item.file));
  const factor = output.width / input.width;
  if (!Number.isInteger(factor) || output.height !== input.height * factor) mismatched.push(`${item.file} (${output.width} × ${output.height})`);
  else if (scale === undefined) scale = factor;
  else if (factor !== scale) mismatched.push(`${item.file} (${factor}×, ostatní ${scale}×)`);
}
if (mismatched.length) throw new Error(`Výstup musí být celým násobkem vstupu, u všech stejným:\n${mismatched.slice(0, 20).join('\n')}`);
if (scale === undefined) throw new Error(`${join(folder, 'output')} neobsahuje žádný zvětšený snímek.`);
const upscale = await upscaler(scale);

const frames = [], images = {};
let fromAi = 0, aiMasks = 0, fromNearest = 0;
for (const item of items) {
  const { file, key, frame, group, palette, width, height, left, top, masked } = item;
  images[key] ??= { width, height, palette };
  const input = readPng(join(folder, 'input', file));
  const mask = masked ? readPng(join(folder, 'input-masks', file)) : undefined;
  const pixels = pixelated.has(group);
  let colours;
  if (pixels) {
    // The input is opaque (see-through filled from the nearest colour); the alpha follows below.
    colours = nearest(input.rgba, input.width, input.height, scale);
    fromNearest++;
  } else if (upscaled.has(file)) {
    colours = readPng(join(folder, 'output', file)).rgba;
    fromAi++;
  } else {
    // xBR of the original, with its see-through, as the xBR pack has it.
    const original = new Uint8ClampedArray(input.rgba);
    if (mask) for (let i = 0; i < original.length; i += 4) original[i + 3] = mask.rgba[i];
    colours = upscale(original, input.width, input.height, masked);
  }
  const big = { width: input.width * scale, height: input.height * scale };
  if (mask) {
    // The alpha: the AI's upscaled mask, or the original one upscaled by xBR.
    const maskPath = join(folder, 'output-masks', file);
    let alpha;
    if (!pixels && existsSync(maskPath)) {
      const upscaledMask = readPng(maskPath);
      if (upscaledMask.width !== big.width || upscaledMask.height !== big.height) throw new Error(`${maskPath}: jiná velikost než ${file}.`);
      alpha = upscaledMask.rgba;
      aiMasks++;
    } else {
      alpha = upscale(mask.rgba, mask.width, mask.height);
    }
    for (let i = 0; i < colours.length; i += 4) colours[i + 3] = alpha[i];
  } else {
    for (let i = 3; i < colours.length; i += 4) colours[i] = 255;
  }
  frames.push({ key, frame, group, width: width * scale, height: height * scale,
    rgba: crop(colours, big.width, left * scale, top * scale, width * scale, height * scale) });
}

const names = await writePack(resolve('hd'), frames, images, scale, upscaled.size ? 'ai' : 'xbr', format);
console.log(`hd/pack.json: ${frames.length} snímků ve ${scale}× (${fromAi} z AI, ${aiMasks} masek z AI, ${fromNearest} nejbližším pixelem, ostatní xBR), ${names.length} stran`);
