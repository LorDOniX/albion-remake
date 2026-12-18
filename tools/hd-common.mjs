// Shared by tools/export-hd.mjs and tools/import-hd.mjs: pixel formats, xBR, PNG files and packing the HD frames into
// the pages and hd/pack.json the game reads (src/hd.ts). The pages are WebP (with sharp, npm install -D sharp): lossy
// colour, and a lossless alpha channel only on pages with see-through frames; or PNG with --format png.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pngjs from 'pngjs';

// Pages of 2048 × up to 2048 pixels, one set per group (labyrinth, tileset, …), so a map loads only its own pages.
const PAGE = 2048;

/** RGBA bytes as the 0xAARRGGBB words xBR works on, and back. */
export function toArgb(rgba) {
  const words = new Uint32Array(rgba.length / 4);
  for (let i = 0; i < words.length; i++) {
    const at = i * 4;
    words[i] = (rgba[at + 3] << 24 | rgba[at] << 16 | rgba[at + 1] << 8 | rgba[at + 2]) >>> 0;
  }
  return words;
}

export function fromArgb(words) {
  const rgba = new Uint8ClampedArray(words.length * 4);
  for (let i = 0; i < words.length; i++) {
    const word = words[i], at = i * 4;
    rgba[at] = word >>> 16 & 255;
    rgba[at + 1] = word >>> 8 & 255;
    rgba[at + 2] = word & 255;
    rgba[at + 3] = word >>> 24;
  }
  return rgba;
}

/** xBR at 2, 3 or 4 ×; other scales fall back to the nearest pixel. Returns RGBA bytes. */
export async function upscaler(scale) {
  const xbr = await import(pathToFileURL(resolve('node_modules/xbr-js/dist/xBRjs.esm.js')).href);
  const run = { 2: xbr.xbr2x, 3: xbr.xbr3x, 4: xbr.xbr4x }[scale];
  return (rgba, width, height, alpha = false) => {
    if (run) return fromArgb(run(toArgb(rgba), width, height, { scaleAlpha: alpha }));
    return nearest(rgba, width, height, scale);
  };
}

/** Each pixel as a scale × scale square. Returns RGBA bytes. */
export function nearest(rgba, width, height, scale) {
  const out = new Uint8ClampedArray(width * scale * height * scale * 4);
  for (let y = 0; y < height * scale; y++) for (let x = 0; x < width * scale; x++) {
    const from = (Math.floor(y / scale) * width + Math.floor(x / scale)) * 4;
    out.set(rgba.subarray(from, from + 4), (y * width * scale + x) * 4);
  }
  return out;
}

/** The groups whose frames stay pixelated (--nearest figures,monsters by default, --nearest none for no group), taken
 *  out of args. Their colours are upscaled by the nearest pixel and only the outline (the alpha) by xBR, so small
 *  faces stay as drawn instead of smeared by xBR or an AI. */
export function nearestGroups(args) {
  const at = args.indexOf('--nearest');
  const value = at < 0 ? 'figures,monsters' : args.splice(at, 2)[1];
  if (value === undefined) throw new Error('--nearest chce skupiny oddělené čárkou, nebo none.');
  return new Set(value === 'none' ? [] : value.split(',').map(group => group.trim()).filter(Boolean));
}

/** A rectangle of an RGBA image. */
export function crop(rgba, width, left, top, cropWidth, cropHeight) {
  const out = new Uint8ClampedArray(cropWidth * cropHeight * 4);
  for (let row = 0; row < cropHeight; row++) {
    const from = ((top + row) * width + left) * 4;
    out.set(rgba.subarray(from, from + cropWidth * 4), row * cropWidth * 4);
  }
  return out;
}

export function readPng(path) {
  const png = pngjs.PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, rgba: new Uint8ClampedArray(png.data) };
}

export function writePng(path, width, height, rgba) {
  const png = new pngjs.PNG({ width, height });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, width * height * 4);
  writeFileSync(path, pngjs.PNG.sync.write(png));
}

/** --format webp|png and --quality 1–100 (100 = lossless WebP) of the command line, taken out of args. */
export function pageFormat(args) {
  const option = (name, fallback) => {
    const at = args.indexOf(name);
    return at < 0 ? fallback : args.splice(at, 2)[1];
  };
  const explicit = args.includes('--format');
  const format = option('--format', 'webp'), quality = Number(option('--quality', '90'));
  if (!['webp', 'png'].includes(format)) throw new Error('--format musí být webp nebo png.');
  if (!(quality >= 1 && quality <= 100)) throw new Error('--quality musí být 1 až 100.');
  return { format, quality, explicit };
}

async function webpEncoder({ format, explicit }) {
  if (format !== 'webp') return undefined;
  try {
    return (await import('sharp')).default;
  } catch {
    if (explicit) throw new Error('Pro WebP chybí sharp: npm install -D sharp (nebo --format png).');
    console.warn('Pozor: sharp chybí (npm install -D sharp), strany se uloží jako PNG.');
    return undefined;
  }
}

/**
 * Packs the frames ({ key, frame, group, width, height, rgba } at the HD size) into pages per group, the tallest first,
 * and writes them with pack.json into out (replacing it). images holds { width, height, palette } of each key at the
 * original size.
 */
export async function writePack(out, frames, images, scale, method, format = { format: 'png' }) {
  frames.sort((a, b) => a.group.localeCompare(b.group, 'en', { numeric: true }) || b.height - a.height || b.width - a.width);
  const sharp = await webpEncoder(format);
  // Lossy WebP mixes the colours of neighbouring frames into each other's edges, which shows as seams between tiles;
  // a border of each frame's own edge pixels keeps that outside the frames.
  const border = sharp && format.quality < 100 ? 8 : 0;
  const pages = [];
  let page, x = 0, y = 0, shelf = 0;
  const newPage = group => {
    page = { data: new Uint8Array(PAGE * PAGE * 4), used: 0, alpha: false, group, number: pages.filter(other => other.group === group).length };
    pages.push(page);
    x = 0; y = 0; shelf = 0;
  };
  const entries = {};
  for (const item of frames) {
    const width = item.width + 2 * border, height = item.height + 2 * border;
    if (page?.group !== item.group) newPage(item.group);
    if (x + width > PAGE) { x = 0; y += shelf; shelf = 0; }
    if (y + height > PAGE) newPage(item.group);
    for (let row = -border; row < item.height + border; row++) {
      const from = Math.max(0, Math.min(item.height - 1, row)) * item.width * 4;
      const at = ((y + border + row) * PAGE + x + border) * 4;
      page.data.set(item.rgba.subarray(from, from + item.width * 4), at);
      for (let i = 1; i <= border; i++) {
        page.data.set(item.rgba.subarray(from, from + 4), at - i * 4);
        page.data.set(item.rgba.subarray(from + (item.width - 1) * 4, from + item.width * 4), at + (item.width - 1 + i) * 4);
      }
    }
    page.used = Math.max(page.used, y + height);
    if (!page.alpha) for (let i = 3; i < item.rgba.length; i += 4) if (item.rgba[i] !== 255) { page.alpha = true; break; }
    const entry = entries[item.key] ??= { ...images[item.key], frames: [] };
    entry.frames[item.frame] = [pages.length - 1, x + border, y + border];
    x += width;
    shelf = Math.max(shelf, height);
  }

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // The build in the page names: a game still holding an older pack.json then finds no page instead of another's.
  const build = Date.now().toString(36);
  const names = [];
  for (const page of pages) {
    const name = `${page.group}-${page.number}.${build}.${sharp ? 'webp' : 'png'}`;
    // Only the rows in use are written.
    const rgba = page.data.subarray(0, PAGE * page.used * 4);
    if (!sharp) writePng(join(out, name), PAGE, page.used, rgba);
    else {
      let image = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length), { raw: { width: PAGE, height: page.used, channels: 4 } });
      // Pages without see-through frames go without alpha; the others keep it exactly (alphaQuality 100 is lossless),
      // with the colours under it, which the GPU's filtering mixes in at the edges.
      if (!page.alpha) image = image.removeAlpha();
      await image.webp(format.quality >= 100 ? { lossless: true, effort: 6, exact: true }
        : { quality: format.quality, alphaQuality: 100, smartSubsample: true, effort: 5, exact: true }).toFile(join(out, name));
    }
    names.push(name);
  }
  // One image per line: { width, height, palette, frames: [[page, x, y], …] } at the original size; a frame is
  // width × scale by height × scale pixels of its page.
  const lines = Object.entries(entries).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([key, image]) => `  ${JSON.stringify(key)}: ${JSON.stringify(image)}`);
  writeFileSync(join(out, 'pack.json'), `{\n "version": 1, "build": "${build}", "scale": ${scale}, "method": "${method}",\n`
    + ` "pages": ${JSON.stringify(names)},\n "images": {\n${lines.join(',\n')}\n }\n}\n`);
  return names;
}
