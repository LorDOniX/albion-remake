import { indexedImage, readMultiSprite, readSprite, rgba, XldArchive,
  type DataFile, type IndexedImage } from './assets.ts';
import { ENCOUNTER, word } from './events.ts';
import { Flic } from './flic.ts';
import { MASKED_WALL, parseLabyrinth, parseMap, TRANSPARENT_WALL } from './map.ts';
import { parseFighter } from './party.ts';
import { readPicture } from './picture.ts';
import { TILE_SIZE } from './tiles.ts';

const SPRITES = new Set(['3DBCKGR', 'FBODPIX', 'NPCGR', 'NPCKL', 'PARTGR', 'PARTKL']);
const MAP_SPRITES = new Set(['NPCGR', 'NPCKL', 'PARTGR', 'PARTKL']);
const MULTI_SPRITES = new Set(['COMGFX', 'MONGFX']);
const LAB_TEXTURES = new Set(['3DOBJEC', '3DOVERL', '3DWALLS']);
const LAB_GRAPHICS = new Set([...LAB_TEXTURES, '3DBCKGR', '3DFLOOR']);
const FIXED_SIZES = new Map<string, [number, number]>([
  ['3DFLOOR', [64, 64]], ['ICONGFX', [TILE_SIZE, TILE_SIZE]], ['COMBACK', [360, 192]],
  ['SMLPORT', [34, 37]], ['TACTICO', [32, 48]], ['FONTS', [8, 8]],
]);
const COMBAT_PALETTES = [23, 24, 27, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 52, 53, 54];
const GAP = 2;
const MAX_PIXELS = 96_000_000;
const MAX_HEIGHT = 32_767;

type Pixels = { indices: Uint8Array; palette: Uint8Array; transparent?: number };
export type Frames = { width: number; height: number; count: number; pixels(): Iterable<Pixels> };
type Texture = { width: number; height: number; frames: number; transparent?: number };
type MapPalette = { id: number; count: number };

const gray = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3));
const glyphColors = Uint8Array.from({ length: 768 }, (_, i) => i < 3 ? 0 : 255);

export function archiveGraphics(name: string) {
  const match = /^(\w+?)(\d+)\.xld$/i.exec(name);
  if (!match) return;
  const family = match[1].toUpperCase();
  if (SPRITES.has(family) || MULTI_SPRITES.has(family) || FIXED_SIZES.has(family) || LAB_TEXTURES.has(family)
    || ['PICTURE', 'FLICS', 'AUTOGFX', 'PALETTE'].includes(family)) {
    return { family, group: Number(match[2]) };
  }
}

function* entries(archive: XldArchive) {
  for (let slot = 0; slot < archive.count; slot++) {
    if (archive.entryInfo(slot)!.size) yield [slot, archive.entry(slot)] as const;
  }
}

async function* familyEntries(files: DataFile[], family: string) {
  for (const file of files) {
    const name = file.path.split('/').at(-1)!.toUpperCase();
    const group = new RegExp(`^${family}(\\d+)\\.XLD$`).exec(name);
    if (!group) continue;
    const start = Number(group[1]) * 100;
    const archive = new XldArchive(new Uint8Array(await file.arrayBuffer()), file.path);
    for (const [slot, bytes] of entries(archive)) yield [start ? start + slot : slot + 1, bytes] as const;
  }
}

/** The palette used by most maps (the lower number on a tie). */
function preferredPalette(counts: Map<number, number>) {
  let preferred: MapPalette | undefined;
  for (const [id, count] of counts) {
    if (!preferred || count > preferred.count || (count === preferred.count && id < preferred.id)) preferred = { id, count };
  }
  return preferred;
}

function countPalette(choices: Map<number, Map<number, number>>, key: number, palette: number) {
  let counts = choices.get(key);
  if (!counts) choices.set(key, counts = new Map());
  counts.set(palette, (counts.get(palette) ?? 0) + 1);
}

async function mapPalettes(files: DataFile[], kind: '2d' | '3d') {
  const choices = new Map<number, Map<number, number>>();
  for await (const [id, bytes] of familyEntries(files, 'MAPDATA')) {
    const map = parseMap(id, bytes);
    if (map.kind !== kind || !map.paletteId) continue;
    countPalette(choices, map.layoutId, map.paletteId);
  }
  const preferred = new Map<number, MapPalette>();
  for (const [layout, counts] of choices) preferred.set(layout, preferredPalette(counts)!);
  return preferred;
}

/** Monster combat graphics take the palette of the combat background they are fought on (combat-ui.ts playCombat):
 *  map monsters on the map's background, encounters on their own or the map's. Groups (MONGRP, the three front rows)
 *  lead to monsters (MONCHAR) and their graphics; each graphic gets the palette of most such fights. */
async function monsterPalettes(files: DataFile[]) {
  const fights = new Map<number, Map<number, number>>();
  for await (const [id, bytes] of familyEntries(files, 'MAPDATA')) {
    const map = parseMap(id, bytes);
    const fight = (group: number, background: number) => { if (group && background) countPalette(fights, group, background); };
    for (const npc of map.npcs) if (npc.type === 2) fight(npc.id, map.combatBackground);
    for (const { data } of map.events.blocks) if (data[0] === ENCOUNTER) fight(word(data, 6), word(data, 8) || map.combatBackground);
  }
  const graphics = new Map<number, number>();
  for await (const [id, bytes] of familyEntries(files, 'MONCHAR')) {
    try { graphics.set(id, parseFighter(bytes, `MONCHAR ${id}`, id, true).graphic); } catch { /* Unused slots. */ }
  }
  const choices = new Map<number, Map<number, number>>();
  for await (const [group, bytes] of familyEntries(files, 'MONGRP')) {
    const backgrounds = fights.get(group);
    if (!backgrounds) continue;
    const monsters = new Set(Array.from({ length: Math.min(18, bytes.length >> 1) }, (_, cell) => bytes[cell * 2]).filter(Boolean));
    for (const monster of monsters) {
      const graphic = graphics.get(monster);
      if (!graphic) continue;
      for (const [background, count] of backgrounds) {
        const palette = COMBAT_PALETTES[background - 1];
        if (!palette) continue;
        let counts = choices.get(graphic);
        if (!counts) choices.set(graphic, counts = new Map());
        counts.set(palette, (counts.get(palette) ?? 0) + count);
      }
    }
  }
  const result = new Map<number, MapPalette>();
  const every = new Map<number, number>();
  for (const [graphic, counts] of choices) {
    const preferred = preferredPalette(counts)!;
    result.set(graphic, preferred);
    every.set(preferred.id, (every.get(preferred.id) ?? 0) + 1);
  }
  // A graphic no fight uses takes the palette most graphics have.
  return { graphics: result, common: preferredPalette(every) };
}

/** 2D NPC and party sprites are drawn in the palette of the map they walk on (tiles.ts loadTiles): small sprites
 *  (…KL) on the small-scale layouts 1, 2 and 4, large ones (…GR) elsewhere; NPCs of type 0 use the party archive.
 *  Each graphic gets the palette of most maps that show it, otherwise that of most maps of its scale. */
async function spritePalettes(files: DataFile[], family: string) {
  const small = family.endsWith('KL'), party = family.startsWith('PART');
  const choices = new Map<number, Map<number, number>>();
  const every = new Map<number, number>();
  for await (const [id, bytes] of familyEntries(files, 'MAPDATA')) {
    const map = parseMap(id, bytes);
    if (map.kind !== '2d' || !map.paletteId || [1, 2, 4].includes(map.layoutId) !== small) continue;
    every.set(map.paletteId, (every.get(map.paletteId) ?? 0) + 1);
    for (const npc of map.npcs) if (npc.graphic && (npc.type === 0) === party) countPalette(choices, npc.graphic, map.paletteId);
  }
  const graphics = new Map<number, MapPalette>();
  for (const [graphic, counts] of choices) graphics.set(graphic, preferredPalette(counts)!);
  return { graphics, common: preferredPalette(every) };
}

async function paletteReader(files: DataFile[]) {
  const pathName = (file: DataFile) => file.path.toUpperCase().split('/').at(-1);
  const paletteFile = files.find(file => pathName(file) === 'PALETTE0.XLD');
  const uiFile = files.find(file => pathName(file) === 'PALETTE.000');
  const [palettes, common] = await Promise.all([
    paletteFile?.arrayBuffer().then(buffer => new XldArchive(new Uint8Array(buffer), paletteFile.path)),
    uiFile?.arrayBuffer(),
  ]);
  const commonColors = common ? new Uint8Array(common).subarray(0, 192) : gray.subarray(576);
  const colors = new Map<number, Uint8Array>();
  return {
    get(id: number) {
      const saved = colors.get(id);
      if (saved) return saved;
      const palette = gray.slice();
      if (palettes?.entryInfo(id - 1)?.size === 576) palette.set(palettes.entry(id - 1));
      palette.set(commonColors, 576);
      colors.set(id, palette);
      return palette;
    },
    has: (id: number) => palettes?.entryInfo(id - 1)?.size === 576,
  };
}

async function textureDefinitions(files: DataFile[], family: string, layoutPalettes: Map<number, MapPalette>) {
  const textures = new Map<number, Texture[]>();
  const palettes = new Map<number, MapPalette>();
  const add = (id: number, texture: Texture) => {
    if (!id || !texture.width || !texture.height || !texture.frames) return;
    const variants = textures.get(id) ?? [];
    variants.push(texture);
    textures.set(id, variants);
  };
  for await (const [id, bytes] of familyEntries(files, 'LABDATA')) {
    const lab = parseLabyrinth(id, bytes);
    const palette = layoutPalettes.get(id);
    const overlays = family === '3DOVERL' ? lab.walls.flatMap(wall => wall.overlays) : [];
    const definitions = family === '3DOBJEC' ? lab.objects
      : family === '3DWALLS' ? lab.walls : family === '3DFLOOR' ? lab.floors : overlays;
    const graphics = family === '3DBCKGR' ? [lab.background?.graphic ?? 0] : definitions.map(def => def.graphic);
    for (const graphic of graphics) {
      const previous = palettes.get(graphic);
      if (graphic && palette && (!previous || palette.count > previous.count
        || (palette.count === previous.count && palette.id < previous.id))) palettes.set(graphic, palette);
    }

    if (family === '3DOBJEC') {
      for (const object of lab.objects) add(object.graphic, { ...object, transparent: 0 });
    } else if (family === '3DWALLS') {
      for (const wall of lab.walls) {
        const transparent = wall.flags & TRANSPARENT_WALL ? 0
          : wall.flags & MASKED_WALL ? wall.transparentIndex : undefined;
        add(wall.graphic, { ...wall, transparent });
      }
    } else {
      for (const overlay of overlays) add(overlay.graphic, { ...overlay, transparent: overlay.masked ? 0 : undefined });
    }
  }
  return { textures, palettes };
}

function imageFrames({ width, height, frames }: IndexedImage, palette: Uint8Array, transparent?: number): Frames {
  return {
    width, height, count: frames.length,
    *pixels() { for (const indices of frames) yield { indices, palette, transparent }; },
  };
}

function fixedFrames(bytes: Uint8Array, width: number, height: number, label: string, palette: Uint8Array, transparent?: number) {
  const count = bytes.length / (width * height);
  if (!Number.isInteger(count)) throw new Error(`${label}: neúplný grafický snímek.`);
  return imageFrames(indexedImage(bytes, width, height, count, false, label), palette, transparent);
}

function flicFrames(bytes: Uint8Array, palette: Uint8Array): Frames {
  const header = new Flic(bytes, palette);
  return {
    width: header.width, height: header.height, count: header.frames,
    *pixels() {
      const flic = new Flic(bytes, palette);
      for (let i = 0; i < flic.frames; i++) {
        flic.next();
        yield { indices: flic.pixels, palette: flic.palette };
      }
    },
  };
}

function paletteSwatch(palette: Uint8Array): Frames {
  const width = 128, height = 96;
  const indices = Uint8Array.from({ length: width * height }, (_, i) =>
    Math.floor(i / width / 8) * 16 + Math.floor((i % width) / 8));
  return imageFrames({ width, height, frames: [indices] }, palette);
}

export type GraphicsContext = Awaited<ReturnType<typeof graphicsContext>>;

/** Loads palettes and LABDATA texture sizes shared by every slot of one graphics archive. */
export async function graphicsContext(name: string, files: DataFile[], paletteId?: number) {
  const format = archiveGraphics(name);
  if (!format) throw new Error('Tento archiv nemá podporovaný grafický formát.');
  const { family, group } = format;
  const needsPalette = !['PICTURE', 'PALETTE', 'FONTS'].includes(family);
  const useMapPalettes = paletteId === undefined && (family === 'ICONGFX' || LAB_GRAPHICS.has(family));
  const [palettes, layoutPalettes] = await Promise.all([
    needsPalette ? paletteReader(files) : undefined,
    useMapPalettes ? mapPalettes(files, family === 'ICONGFX' ? '2d' : '3d') : new Map<number, MapPalette>(),
  ]);
  const lab = LAB_TEXTURES.has(family) || (useMapPalettes && LAB_GRAPHICS.has(family))
    ? await textureDefinitions(files, family, layoutPalettes) : undefined;
  const sprites = paletteId !== undefined ? undefined : MAP_SPRITES.has(family) ? await spritePalettes(files, family)
    : family === 'MONGFX' ? await monsterPalettes(files) : undefined;
  return { name, family, group, paletteId, palettes, layoutPalettes, lab, sprites };
}

/** Decodes all images stored in one archive slot. */
export function slotImages(context: GraphicsContext, slot: number, bytes: Uint8Array) {
  const { name, family, group, paletteId, palettes, layoutPalettes, lab, sprites } = context;
  const id = group ? group * 100 + slot : slot + 1;
  const label = `${name} · slot ${slot}`;
  const images: Frames[] = [];
  const result = { images, raw: false, usesGray: false, palette: undefined as number | undefined, fromMap: false };
  if (family === 'PICTURE') {
    const { image, palette } = readPicture(bytes);
    images.push(imageFrames(image, palette));
    return result;
  }
  if (family === 'PALETTE') {
    if (bytes.length !== 576) throw new Error(`${label}: neplatná velikost palety.`);
    images.push(paletteSwatch(bytes));
    return result;
  }
  if (family === 'FONTS') {
    images.push(fixedFrames(bytes, 8, 8, label, glyphColors, 0));
    return result;
  }

  const defaultPalette = family === 'COMBACK' ? COMBAT_PALETTES[slot] : family === 'AUTOGFX' ? (slot ? 46 : 21) : 19;
  const fromMap = family === 'ICONGFX' ? layoutPalettes.get(id)
    : sprites ? sprites.graphics.get(id) ?? sprites.common : lab?.palettes.get(id);
  const mapped = fromMap && palettes!.has(fromMap.id) ? fromMap.id : undefined;
  const chosenPalette = paletteId ?? mapped ?? defaultPalette ?? 19;
  const palette = palettes!.get(chosenPalette);
  result.palette = chosenPalette;
  result.fromMap = mapped !== undefined && paletteId === undefined;
  result.usesGray = family !== 'FLICS' && !palettes!.has(chosenPalette);
  if (family === 'FLICS') {
    images.push(flicFrames(bytes, palette));
  } else if (SPRITES.has(family)) {
    images.push(imageFrames(readSprite(bytes, label), palette, family === '3DBCKGR' ? undefined : 0));
  } else if (MULTI_SPRITES.has(family)) {
    for (const { width, height, pixels } of readMultiSprite(bytes, label)) {
      images.push(imageFrames({ width, height, frames: [pixels] }, palette, 0));
    }
  } else if (family === 'AUTOGFX') {
    // AUTOMAP.C stores 576 parchment/wall tiles before the 16×16 icons.
    const split = 576 * 64;
    images.push(fixedFrames(bytes.subarray(0, split), 8, 8, label, palette),
      fixedFrames(bytes.subarray(split), 16, 16, label, palette, 0));
  } else if (LAB_TEXTURES.has(family)) {
    const variants = lab?.textures.get(id) ?? [];
    const size = ({ width, height, frames }: Texture) => width * height * frames;
    const texture = variants.find(item => size(item) === bytes.length) ?? variants.find(item =>
      size(item) < bytes.length && bytes.length < size(item) + item.width * item.height);
    if (texture) {
      const { width, height, frames, transparent } = texture;
      images.push(imageFrames(indexedImage(bytes.subarray(0, size(texture)), width, height, frames,
        family !== '3DOBJEC', label), palette, transparent));
    } else {
      // Unused textures can have no LABDATA reference. Preserve their indices in storage order.
      result.raw = true;
      const width = 64, height = Math.ceil(bytes.length / width);
      const indices = new Uint8Array(width * height);
      indices.set(bytes);
      images.push(imageFrames({ width, height, frames: [indices] }, palette));
    }
  } else {
    const [width, height] = FIXED_SIZES.get(family)!;
    const transparent = family === 'ICONGFX' || family === 'SMLPORT' || family === 'TACTICO' ? 0 : undefined;
    images.push(fixedFrames(bytes, width, height, label, palette, transparent));
  }
  return result;
}

export async function archiveImage(archive: XldArchive, name: string, files: DataFile[], maxWidth: number, paletteId?: number) {
  const graphics = await graphicsContext(name, files, paletteId);
  const images: Frames[] = [];
  const rawSlots: number[] = [];
  let usesGray = false;
  const mapPaletteIds = new Set<number>();

  for (const [slot, bytes] of entries(archive)) {
    const result = slotImages(graphics, slot, bytes);
    images.push(...result.images);
    if (result.raw) rawSlots.push(slot);
    if (result.usesGray) usesGray = true;
    if (result.fromMap) mapPaletteIds.add(result.palette!);
  }
  if (!images.length) throw new Error('Archiv neobsahuje žádné obrázky.');

  const positions: { x: number; y: number }[] = [];
  let x = 0, y = 0, rowHeight = 0, width = 0;
  for (const image of images) {
    if (image.width > maxWidth) throw new Error(`Nastavte šířku alespoň ${image.width} px.`);
    for (let frame = 0; frame < image.count; frame++) {
      if (x + image.width > maxWidth) {
        x = 0;
        y += rowHeight + GAP;
        rowHeight = 0;
      }
      positions.push({ x, y });
      width = Math.max(width, x + image.width);
      rowHeight = Math.max(rowHeight, image.height);
      x += image.width + GAP;
    }
  }
  const height = y + rowHeight;
  if (height > MAX_HEIGHT || width * height > MAX_PIXELS) {
    throw new Error('Výsledný PNG by byl příliš velký. Zkuste změnit šířku řádku.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Prohlížeč nemohl vytvořit obrázek této velikosti.');
  let painted = 0;
  for (const image of images) {
    const frame = context.createImageData(image.width, image.height);
    for (const { indices, palette, transparent } of image.pixels()) {
      const at = positions[painted++];
      frame.data.set(rgba(indices, palette, transparent));
      context.putImageData(frame, at.x, at.y);
      if (painted % 128 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Prohlížeč nemohl uložit PNG. Zkuste změnit šířku řádku.')), 'image/png');
  });
  return { png, width, height, count: painted, rawSlots, usesGray, mapPaletteIds };
}
