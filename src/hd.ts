/** The HD texture pack (tools/export-hd.mjs): upscaled images in PNG pages with hd/pack.json saying where each frame
 *  lies. The images were drawn with one palette; the scenes recolour them by the palette in force, using the original
 *  indexed pixels, so day and night, dark maps and colour cycling stay as in the original. */
import type { Installation } from './assets.ts';
import { tr } from './lang.ts';
import { PixelArtUpscaler } from './upscale-gl.ts';

type PackImage = { width: number; height: number; palette: number; frames: [page: number, x: number, y: number][] };
type Pack = { version: number; scale: number; method: string; pages: string[]; images: Record<string, PackImage> };

/** An image of the pack at its upscaled size, with the palette its colours were drawn with. */
export interface HdImage { scale: number; width: number; height: number; frames: HTMLCanvasElement[]; basePalette: Uint8Array }

const SETTING = 'albion-hd';
const PORTRAIT_SETTING = 'albion-hd-portraits';

/** How HD mode renders SMLPORT portraits: AI remaster (with 62/38 hybrid fallback), pure 62/38 hybrid, or original pixels. */
export type HdPortraitStyle = 'remaster' | 'hybrid' | 'original';
/** Blend weight for pixel-preserving 62/38 hybrid mode used on ITEMGFX items and SMLPORT portraits. */
export const HYBRID_ORIGINAL_WEIGHT = 0.62;

export function hybridChannel(original: number, hd: number) {
  return Math.round(original * HYBRID_ORIGINAL_WEIGHT + hd * (1 - HYBRID_ORIGINAL_WEIGHT));
}

function readPortraitStyle(): HdPortraitStyle {
  if (typeof window === 'undefined') return 'remaster';
  try {
    const val = window.localStorage.getItem(PORTRAIT_SETTING);
    if (val === 'remaster' || val === 'hybrid' || val === 'original') return val;
  } catch { /* ignore */ }
  return 'remaster';
}

let portraitStyle: HdPortraitStyle = readPortraitStyle();
export const hdPortraitStyle = () => portraitStyle;
export function setHdPortraitStyle(style: HdPortraitStyle) {
  portraitStyle = style;
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(PORTRAIT_SETTING, style); } catch { /* ignore */ }
}

/** A palette as RGBA texels for the HD shaders: its 256 colours, then their average at 256. Where an image's base
 *  colour is very dark, the change of the whole palette's average stands in for that colour's change (see hdColour). */
export function paletteTexels(palette: Uint8Array) {
  const texels = new Uint8Array(257 * 4);
  const sum = [0, 0, 0];
  for (let index = 0; index < 256; index++) {
    for (let channel = 0; channel < 3; channel++) {
      const value = palette[index * 3 + channel] ?? 0;
      texels[index * 4 + channel] = value;
      sum[channel] += value;
    }
    texels[index * 4 + 3] = 255;
  }
  texels.set([...sum.map(value => Math.round(value / 256)), 255], 256 * 4);
  return texels;
}

/** The colour of an HD pixel: the upscaled colour times how its original pixel's palette colour changed; for very dark
 *  base colours, where that ratio says nothing, times how the palette's average changed. So the HD picture shows as it
 *  was made while the palette stays, and darkens or cycles with it. */
export function hdColour(upscaled: number, now: number, base: number, nowAverage: number, baseAverage: number) {
  const factor = base >= 8 ? now / base : nowAverage / Math.max(1, baseAverage);
  return Math.min(255, upscaled * factor);
}

/** HD mode: the URL parameter hd=1 or hd=0 decides for the session, otherwise the saved setting. */
export function hdRequested() {
  const parameter = new URLSearchParams(location.search).get('hd');
  if (parameter !== null) return parameter !== '0';
  try { return localStorage.getItem(SETTING) === '1'; } catch { return false; }
}

export function rememberHd(enabled: boolean) {
  try { localStorage.setItem(SETTING, enabled ? '1' : '0'); } catch { /* This session only. */ }
}

export class HdPack {
  private pages = new Map<number, Promise<ImageBitmap>>();
  private images = new Map<string, HdImage>();
  private remastered = new Map<string, HTMLCanvasElement>();
  private remasterLoading = new Map<string, Promise<void>>();
  private palettes = new Map<number, Promise<Uint8Array>>();

  private constructor(private base: string, private pack: Pack, private portraitFiles: Record<string, string>) {}

  /** The pack next to the game (hd/pack.json), or undefined when there is none. */
  static async open(base = './hd/') {
    const [response, portraitRes] = await Promise.all([
      fetch(`${base}pack.json`, { cache: 'no-cache' }).catch(() => undefined),
      fetch(`${base}portraits/manifest.json`, { cache: 'no-cache' }).catch(() => undefined),
    ]);
    if (!response?.ok) return;
    const pack: unknown = await response.json().catch(() => undefined);
    if (!pack || typeof pack !== 'object' || (pack as Pack).version !== 1 || !(pack as Pack).images) return;
    let portraitFiles: Record<string, string> = {};
    if (portraitRes?.ok) {
      const parsed: unknown = await portraitRes.json().catch(() => undefined);
      if (parsed && typeof parsed === 'object' && 'files' in parsed && parsed.files && typeof parsed.files === 'object') {
        portraitFiles = parsed.files as Record<string, string>;
      }
    }
    return new HdPack(base, pack as Pack, portraitFiles);
  }

  get scale() { return this.pack.scale; }

  /** A loaded image (see preload); undefined when the pack does not have it. */
  image(key: string | undefined) {
    return key === undefined ? undefined : this.images.get(key);
  }

  /** An AI-remastered portrait canvas from hd/portraits/ if present and preloaded. */
  remasteredImage(key: string | undefined) {
    return key === undefined ? undefined : this.remastered.get(key);
  }

  /** Loads the images of these keys the pack has, with the pages they lie on and the palettes they were drawn with. */
  async preload(source: Installation, keys: Iterable<string | undefined>) {
    const uniqueKeys = [...new Set(keys)].filter((key): key is string => key !== undefined);
    const wanted = uniqueKeys.filter(key => !this.images.has(key) && key in this.pack.images);
    const wantedRemasters = uniqueKeys.filter(key => key in this.portraitFiles && !this.remastered.has(key));
    await Promise.all([
      ...wanted.map(async key => {
        const { width, height, palette, frames } = this.pack.images[key];
        const scale = this.pack.scale;
        // A missing page (e.g. the pack was made again meanwhile) leaves the image to the original graphics.
        // Palette -1: a picture with its own palette, shown as it is.
        const loaded = await Promise.all([Promise.all(frames.map(([page]) => this.page(page))),
          palette < 0 ? new Uint8Array(0) : this.palette(source, palette)]).catch(() => undefined);
        if (!loaded) return;
        const [bitmaps, basePalette] = loaded;
        const canvases = frames.map(([, x, y], index) => {
          const canvas = document.createElement('canvas');
          canvas.width = width * scale;
          canvas.height = height * scale;
          canvas.getContext('2d')!.drawImage(bitmaps[index], x, y, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
          return canvas;
        });
        this.images.set(key, { scale, width, height, frames: canvases, basePalette });
      }),
      ...wantedRemasters.map(key => {
        let task = this.remasterLoading.get(key);
        if (!task) {
          const file = this.portraitFiles[key];
          task = fetch(`${this.base}portraits/${file}`)
            .then(res => { if (!res.ok) throw new Error(); return res.blob(); })
            .then(blob => createImageBitmap(blob))
            .then(bitmap => {
              const canvas = document.createElement('canvas');
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
              canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
              bitmap.close?.();
              this.remastered.set(key, canvas);
            })
            .catch(() => undefined);
          this.remasterLoading.set(key, task);
        }
        return task;
      }),
    ]);
  }

  /** One array per palette, so that images drawn with the same palette share it. */
  private palette(source: Installation, id: number) {
    let palette = this.palettes.get(id);
    if (!palette) this.palettes.set(id, palette = source.palette(id));
    return palette;
  }

  private page(index: number) {
    let page = this.pages.get(index);
    if (!page) {
      const name = this.pack.pages[index];
      page = fetch(`${this.base}${name}`).then(response => {
        if (!response.ok) throw new Error(tr(`HD balíček: chybí ${name}.`, `HD pack: ${name} is missing.`));
        return response.blob();
      }).then(blob => createImageBitmap(blob));
      page.catch(() => this.pages.delete(index));
      this.pages.set(index, page);
    }
    return page;
  }
}

// HD images in the interface (portraits, item icons, pictures): drawn once on the CPU for the palette they are shown
// with, since those palettes do not cycle. The canvas has the HD size; data-hd with --hd-width keeps its shown size
// where no rule sizes it (style.css :where(canvas[data-hd])).
let active: { pack: HdPack; source: Installation } | undefined;
const recoloured = new WeakMap<HTMLCanvasElement, ImageData>();

/** Whether HD mode is on with a pack (also for pictures upscaled as they are drawn, e.g. cinematics). */
export const interfaceHdOn = () => Boolean(active);

/** The pack for the interface images, or none (HD off). */
export function setInterfaceHd(pack: HdPack | undefined, source?: Installation) {
  active = pack && source ? { pack, source } : undefined;
}

/** Loads the HD images of these keys for hdImageCanvas, if HD is on. */
export async function interfaceHdReady(keys: (string | undefined)[]) {
  if (active) await active.pack.preload(active.source, keys).catch(() => undefined);
}

/** The HD version of an interface image in this palette, or undefined without one (then the caller draws the
 *  original). shownWidth is its width on the page in original pixels (by default the image's). */
export function hdImageCanvas(image: { width: number; height: number; frames: Uint8Array[]; key?: string }, palette: Uint8Array,
  transparentIndex?: number, frame = 0, shownWidth = image.width) {
  const isPortrait = Boolean(image.key?.startsWith('SMLPORT/'));
  const isItem = Boolean(image.key?.startsWith('ITEMGFX/'));
  if (isPortrait && portraitStyle === 'original') return;
  if (isPortrait && portraitStyle === 'remaster') {
    const remastered = active?.pack.remasteredImage(image.key);
    if (remastered) {
      const canvas = copyCanvas(remastered);
      canvas.dataset.hd = '';
      canvas.style.setProperty('--hd-width', String(shownWidth));
      return canvas;
    }
  }
  const hd = active?.pack.image(image.key);
  if (!hd || hd.width !== image.width || hd.height !== image.height || !hd.frames[frame]) return;
  const source = hd.frames[frame];
  let pixels = recoloured.get(source);
  if (!pixels) recoloured.set(source, pixels = source.getContext('2d')!.getImageData(0, 0, source.width, source.height));
  const indices = image.frames[frame], base = hd.basePalette, scale = hd.scale;
  const average = (colours: Uint8Array, channel: number) => {
    let sum = 0;
    for (let index = 0; index < 256; index++) sum += colours[index * 3 + channel] ?? 0;
    return sum / 256;
  };
  // A picture with its own palette (pack palette -1) is shown as the pack has it.
  if (!base.length) {
    const canvas = copyCanvas(source);
    canvas.dataset.hd = '';
    canvas.style.setProperty('--hd-width', String(shownWidth));
    return canvas;
  }
  const useHybrid = isItem || isPortrait;
  const out = new ImageData(source.width, source.height);
  const nowAverage = [0, 1, 2].map(channel => average(palette, channel));
  const baseAverage = [0, 1, 2].map(channel => average(base, channel));
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const at = (y * source.width + x) * 4;
      const index = indices[Math.floor(y / scale) * image.width + Math.floor(x / scale)];
      for (let channel = 0; channel < 3; channel++) {
        const orig = palette[index * 3 + channel] ?? 0;
        const hdVal = hdColour(pixels.data[at + channel], orig,
          base[index * 3 + channel] ?? 0, nowAverage[channel], baseAverage[channel]);
        out.data[at + channel] = useHybrid ? hybridChannel(orig, hdVal) : hdVal;
      }
      out.data[at + 3] = transparentIndex === undefined ? 255 : pixels.data[at + 3];
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext('2d')!.putImageData(out, 0, 0);
  canvas.dataset.hd = '';
  canvas.style.setProperty('--hd-width', String(shownWidth));
  return canvas;
}

/** A copy of a canvas, an HD one with its shown size. */
export function copyCanvas(canvas: HTMLCanvasElement) {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext('2d')!.drawImage(canvas, 0, 0);
  if (canvas.dataset.hd !== undefined) {
    copy.dataset.hd = '';
    copy.style.setProperty('--hd-width', canvas.style.getPropertyValue('--hd-width'));
  }
  return copy;
}

/** Chrome drops a custom property longer than 2 MB (CSSVariableData kMaxVariableBytes), with room for url(…). */
const CSS_VALUE_LIMIT = 2_000_000;

/**
 * A canvas as a CSS url() for a custom property. An HD picture as a PNG data URL may pass 2 MB (the stone slab at 4×
 * makes about 2.5 MB) and the property would then be dropped without a word, leaving the background empty: such a
 * picture goes as WebP, or as JPEG where the browser cannot write WebP (the pictures given here are opaque).
 */
export function cssImage(canvas: HTMLCanvasElement) {
  let url = canvas.toDataURL();
  if (url.length > CSS_VALUE_LIMIT) url = canvas.toDataURL('image/webp', .92);
  // Without a WebP encoder the browser writes PNG again.
  if (url.length > CSS_VALUE_LIMIT) url = canvas.toDataURL('image/jpeg', .92);
  return `url(${url})`;
}

/** The size a canvas stands for in original pixels: an HD one's shown size, otherwise its own. */
export function shownSize(canvas: HTMLCanvasElement) {
  const width = Number(canvas.style.getPropertyValue('--hd-width')) || canvas.width;
  return { width, height: Math.round(canvas.height * width / canvas.width), scale: canvas.width / width };
}

let artUpscaler: PixelArtUpscaler | null | undefined;

/**
 * Small interface art the pack does not hold (mouse pointers, the symbols over the portraits and in the 3D corners,
 * the special items' HUD): in HD mode upscaled 4× on the GPU like the cinematics (2xBR twice, upscale-gl.ts). The
 * see-through parts are filled with the nearest colour for the colour pass and come back from the mask upscaled the
 * same way, so the edges are smoothed too. Without HD or WebGL 2 the art stays as it is. The result is a new canvas;
 * callers keep it while the HD mode lasts.
 */
export function hdArt(art: HTMLCanvasElement) {
  if (!active || !art.width || !art.height) return art;
  if (artUpscaler === undefined) {
    try { artUpscaler = new PixelArtUpscaler(); } catch { artUpscaler = null; }
  }
  if (!artUpscaler) return art;
  const { width, height } = art;
  const pixels = art.getContext('2d')!.getImageData(0, 0, width, height);
  const masked = pixels.data.some((value, index) => index % 4 === 3 && value < 255);
  const pass = (data: Uint8ClampedArray<ArrayBuffer>) => {
    const flat = document.createElement('canvas');
    flat.width = width;
    flat.height = height;
    flat.getContext('2d')!.putImageData(new ImageData(data, width, height), 0, 0);
    artUpscaler!.render(flat);
    // The WebGL canvas keeps its picture only until the task ends: copied at once.
    const big = document.createElement('canvas');
    big.width = width * 4;
    big.height = height * 4;
    const ctx = big.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(artUpscaler!.canvas, 0, 0);
    return ctx;
  };
  const colours = pass(masked ? filledSeeThrough(pixels.data, width, height) : pixels.data);
  if (masked) {
    const mask = new Uint8ClampedArray(pixels.data.length);
    for (let i = 0; i < mask.length; i += 4) mask.set([pixels.data[i + 3], pixels.data[i + 3], pixels.data[i + 3], 255], i);
    const alpha = pass(mask).getImageData(0, 0, width * 4, height * 4).data;
    const out = colours.getImageData(0, 0, width * 4, height * 4);
    for (let i = 3; i < out.data.length; i += 4) out.data[i] = alpha[i - 3];
    colours.putImageData(out, 0, 0);
  }
  const canvas = colours.canvas;
  canvas.dataset.hd = '';
  canvas.style.setProperty('--hd-width', String(width));
  return canvas;
}

/** Opaque colours: every see-through pixel takes the colour of the nearest visible one (as export-hd.mjs does for
 *  an AI), so no dark fringe grows around the shapes. */
function filledSeeThrough(source: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) {
  const pixels = new Uint8ClampedArray(source);
  const done = new Uint8Array(width * height);
  let edge: number[] = [];
  for (let i = 0; i < width * height; i++) if (pixels[i * 4 + 3]) { edge.push(i); done[i] = 1; }
  while (edge.length) {
    const next: number[] = [];
    for (const i of edge) {
      const x = i % width, y = Math.floor(i / width);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, n = ny * width + nx;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || done[n]) continue;
        done[n] = 1;
        pixels.set(pixels.subarray(i * 4, i * 4 + 3), n * 4);
        next.push(n);
      }
    }
    edge = next;
  }
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return pixels;
}
