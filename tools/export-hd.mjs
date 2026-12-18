// Builds the HD texture pack in hd/ from the original game files, upscaled by xBR and packed into PNG pages with
// hd/pack.json saying where each frame lies: every 3D floor, wall, object and panorama and every 2D tile the maps use,
// the party's and the NPCs' figures, portraits, item icons, body pictures, the slab, the full-screen pictures, and the
// monsters, spell graphics, tactical icons and backgrounds of combat. A 2D tile is upscaled with its neighbours on the
// neighbours it has most often on all maps (each of the eight sides apart) and cut out again, so that it goes on into
// them as an AI or xBR upscales it (as IS4Code/AlbionHiRes upscales tiles in context). The pack is
// made from the player's own installation and stays out of git. Run from the project root:
//   node tools/export-hd.mjs [--scale 2|3|4] [--format webp|png] [--quality 1-100] [--nearest groups|none] [path to XLDLIBS]
// The figures and monsters (--nearest, by default figures,monsters) keep their pixels: nearest pixel, xBR outline.
// The images are drawn with the palette of the first map using them; the game recolours them by the palette in
// force (src/hd.ts), so day and night, dark maps and colour cycling keep working.
//
// For another upscaler (an AI such as ESRGAN, as in AlbionHiRes):
//   node tools/export-hd.mjs --ai-input [folder, default hd-ai] [path to XLDLIBS]
// writes every frame at its original size into <folder>/input (2D tiles with their neighbours, the panorama and
// repeating 3D surfaces with a wrapped border, see-through colour filled from the nearest colour), the see-through
// mask of each image that has one into <folder>/input-masks, and <folder>/manifest.json. Upscale input (and, if you
// like, input-masks) into output (and output-masks) under the same names, then run tools/import-hd.mjs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crop, nearest, nearestGroups, pageFormat, upscaler, writePack, writePng } from './hd-common.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const [value] = args.splice(at, 2).slice(1);
  return value;
};
const scale = Number(option('--scale', '4'));
const format = pageFormat(args);
const pixelated = nearestGroups(args);
if (![2, 3, 4].includes(scale)) throw new Error('--scale musí být 2, 3 nebo 4.');
// --ai-input takes an optional folder; a following argument that is a path to the game data stays the data.
const aiAt = args.indexOf('--ai-input');
let aiFolder;
if (aiAt >= 0) {
  const next = args[aiAt + 1];
  const folder = next && !next.startsWith('--') && !/XLDLIBS|original-game/i.test(next) ? next : 'hd-ai';
  args.splice(aiAt, folder === next ? 2 : 1);
  aiFolder = resolve(folder);
}
const root = resolve(args[0] ?? 'original-game-czech-language/XLDLIBS');
const out = resolve('hd');

const js = mkdtempSync(join(tmpdir(), 'albion-hd-'));
try {
  writeFileSync(join(js, 'package.json'), '{"type":"module"}');
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', 'false',
    '--rewriteRelativeImportExtensions', '--rootDir', '.', '--outDir', js], { stdio: 'inherit' });
  const load = name => import(pathToFileURL(join(js, 'src', name + '.js')).href);
  const [{ Installation, indexedImage, readSprite, rgba }, { loadWorld, parseMap }, { overlayAt, underlayAt }, { COMBAT_PALETTES },
    { readPicture }, { parchment }] = await Promise.all(['assets', 'map', 'tiles', 'combat-art', 'picture', 'automap'].map(load));
  const upscale = await upscaler(scale);

  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name);
    const file = new File([readFileSync(path)], entry.name);
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  });
  const source = new Installation(files);

  // Every image once, with the palette of the first map showing it. lowRes(frame) gives the frame at its original
  // size, maybe with a border of context: { rgba, width, height, left, top, masked }, the image itself at (left, top).
  const surfaces = new Map();
  const plain = (surface, colours) => frame => ({ rgba: rgba(surface.frames[frame], colours, surface.transparentIndex),
    width: surface.width, height: surface.height, left: 0, top: 0, masked: surface.transparentIndex !== undefined });
  const add = (key, surface, palette, colours, group, lowRes = plain(surface, colours)) => {
    if (key && !surfaces.has(key)) surfaces.set(key, { surface, palette, group, lowRes });
  };
  // For each 2D tile (key of add) and each of its eight sides, how often which squares (underlay and overlay) lie there
  // on all maps: Map('underlay key|overlay key' → { count, under, over }); a ninth entry counts the underlays below an
  // overlay.
  const neighbourCounts = new Map();
  const SIDES = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
  const spritePalettes = new Map();
  for (const id of await source.ids('MAPDATA')) {
    let map;
    try { map = parseMap(id, await source.entry('MAPDATA', id)); } catch { continue; }
    let world;
    try { world = await loadWorld(source, id); } catch (error) {
      console.log(`mapa ${id} přeskočena: ${error.message}`);
      continue;
    }
    if (world.kind === '3d') {
      // See-through panes blend the palette colours behind them and keep the original look. Floors and whole walls
      // repeat square by square, so they are upscaled with a wrapped border.
      for (const surface of [...world.floors.values(), ...world.walls.values()]) {
        if (!surface.translucent) add(surface.key, surface, map.paletteId, world.palette, `lab${map.layoutId}`,
          surface.transparentIndex === undefined ? frame => wrapped(surface, world.palette, frame, 4, 4) : undefined);
      }
      for (const surface of world.objects.values()) add(surface.key, surface, map.paletteId, world.palette, `lab${map.layoutId}`);
      // The panorama goes round, so it is upscaled with columns of its other end on both sides.
      const background = world.background;
      if (background) add(background.key, background, map.paletteId, world.palette, `lab${map.layoutId}`,
        frame => wrapped(background, world.palette, frame, 8, 0));
      continue;
    }
    const { tiles } = world;
    const cells = map.cells;
    // Underlays are drawn whole, overlays (and the extra icons after an ADD_NEXT_ICON tile) with colour 0 see-through.
    for (const [role, at, masked] of [['u', underlayAt, false], ['o', overlayAt, true]]) {
      for (let i = 0; i < cells.length; i += 3) {
        const surface = tiles.get(at(cells, i))?.surface;
        if (!surface) continue;
        const cell = i / 3, key = surface.key + (masked ? 'm' : '');
        const palette = world.palette;
        add(key, surface, map.paletteId, palette, `map2d${map.layoutId}`, frame => tileInContext(key, palette, masked, frame, surface));
        const x = cell % map.width, y = Math.floor(cell / map.width);
        let counts = neighbourCounts.get(key);
        if (!counts) neighbourCounts.set(key, counts = [...SIDES, [0, 0]].map(() => new Map()));
        [...SIDES, [0, 0]].forEach(([dx, dy], side) => {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= map.width || ny >= map.height || !masked && !dx && !dy) return;
          const offset = (ny * map.width + nx) * 3;
          const under = tiles.get(underlayAt(cells, offset))?.surface;
          const over = dx || dy ? tiles.get(overlayAt(cells, offset))?.surface : undefined;
          const name = `${under?.key ?? ''}|${over?.key ?? ''}`;
          const count = counts[side].get(name);
          if (count) count.count++;
          else counts[side].set(name, { count: 1, under, over });
        });
      }
    }
    for (const [id, tile] of tiles) {
      const next = tiles.get(id + 1)?.surface;
      if (tile.flags & 1 << 22 && next) add(next.key + 'm', next, map.paletteId, world.palette, `map2d${map.layoutId}`);
    }
    for (const sprite of [world.sprite, ...world.npcSprites.values()]) {
      add(sprite.key, { ...sprite, transparentIndex: 0 }, map.paletteId, world.palette, 'figures');
      const family = sprite.key.split('/')[0];
      if (!spritePalettes.has(family)) spritePalettes.set(family, { palette: map.paletteId, colours: world.palette });
    }
  }
  // Every party figure, also of members who join later, in the palette of the first map of its size.
  for (const family of ['PARTGR', 'PARTKL']) {
    const { palette, colours } = spritePalettes.get(family) ?? { palette: 1, colours: await source.palette(1) };
    for (const id of await source.ids(family)) {
      let sprite;
      try { sprite = readSprite(await source.entry(family, id), `${family} ${id}`); } catch { continue; }
      add(`${family}/${id}`, { ...sprite, transparentIndex: 0 }, palette, colours, 'figures');
    }
  }
  // The interface: portraits, item icons and the inventory's body pictures in the inventory palette (19), the slab
  // behind the windows in palette 1, as the game draws them.
  const inventory = await source.palette(19), interfacePalette = await source.palette(1);
  for (const id of await source.ids('SMLPORT')) {
    const image = await source.portrait(id).catch(() => undefined);
    if (image) add(image.key, { ...image, transparentIndex: 0 }, 19, inventory, 'interface');
  }
  for (let index = 0; ; index++) {
    const image = await source.itemIcon(index).catch(() => undefined);
    if (!image) break;
    add(image.key, { ...image, transparentIndex: 0 }, 19, inventory, 'interface');
  }
  for (const id of await source.ids('FBODPIX')) {
    const image = await source.bodyPicture(id).catch(() => undefined);
    if (image) add(image.key, { ...image, transparentIndex: 0 }, 19, inventory, 'interface');
  }
  const slab = await source.slab();
  add(slab.key, slab, 1, interfacePalette, 'interface');

  // Combat: the monsters' frames (each its own size; the odd ones are shadow masks) and the tactical icons in the
  // first combat palette, the backgrounds in their own.
  const combatPalette = await source.palette(COMBAT_PALETTES[0]);
  for (const id of await source.ids('MONGFX')) {
    const frames = await source.monsterGraphics(id).catch(() => []);
    for (const frame of frames) {
      add(frame.key, { width: frame.width, height: frame.height, frames: [frame.pixels], transparentIndex: 0 },
        COMBAT_PALETTES[0], combatPalette, 'monsters');
    }
  }
  // Full-screen pictures (main menu, camp, chests, doors, scripts) carry their own palette: palette -1, shown as made.
  for (const id of await source.ids('PICTURE')) {
    const picture = await source.entry('PICTURE', id).then(readPicture).catch(() => undefined);
    if (picture) add(`PICTURE/${id}`, picture.image, -1, picture.palette, 'pictures');
  }
  for (const id of await source.ids('COMGFX')) {
    const frames = await source.combatGraphics(id).catch(() => []);
    for (const frame of frames) {
      add(frame.key, { width: frame.width, height: frame.height, frames: [frame.pixels], transparentIndex: 0 },
        COMBAT_PALETTES[0], combatPalette, 'spells');
    }
  }
  for (const id of await source.ids('TACTICO')) {
    const bytes = await source.entry('TACTICO', id).catch(() => undefined);
    if (bytes?.length === 32 * 48) {
      add(`TACTICO/${id}`, { ...indexedImage(bytes, 32, 48, 1, false, 'TACTICO'), transparentIndex: 0 },
        COMBAT_PALETTES[0], combatPalette, 'interface');
    }
  }
  for (const id of await source.ids('COMBACK')) {
    const palette = COMBAT_PALETTES[id - 1] ?? COMBAT_PALETTES[0];
    const bytes = await source.entry('COMBACK', id).catch(() => undefined);
    if (bytes?.length === 360 * 192) add(`COMBACK/${id}`, indexedImage(bytes, 360, 192, 1, false, 'COMBACK'), palette, await source.palette(palette), 'combat');
  }
  // 3D automap parchment, walls (576 × 8×8) and icons (56 × 16×16): tiles are upscaled in their real 3×3 neighbourhood.
  const automapGridW = 44, automapGridH = 36;
  const parchmentAt = new Map();
  for (let y = 0; y < automapGridH; y++) {
    for (let x = 0; x < automapGridW; x++) {
      const tileId = parchment(x, y, automapGridW, automapGridH);
      if (!parchmentAt.has(tileId)) parchmentAt.set(tileId, [x, y]);
    }
  }
  const wallDirections = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  for (const [id, paletteId] of [[1, 21], [2, 46]]) {
    const bytes = await source.entry('AUTOGFX', id).catch(() => undefined);
    if (!bytes || bytes.length < 576 * 64) continue;
    const colours = await source.palette(paletteId);
    const tileFrames = Array.from({ length: 576 }, (_, index) => bytes.subarray(index * 64, (index + 1) * 64));
    const tileSurface = { width: 8, height: 8, frames: tileFrames };
    add(`AUTOGFX/${id}/tiles`, tileSurface, paletteId, colours, 'interface', frame => {
      const size = 8, patch = new Uint8ClampedArray(size * 3 * size * 3 * 4);
      const put = (tileIndex, dx, dy) => {
        const pixels = rgba(tileFrames[tileIndex], colours);
        for (let row = 0; row < size; row++) {
          const from = row * size * 4;
          const to = (((dy + 1) * size + row) * size * 3 + (dx + 1) * size) * 4;
          patch.set(pixels.subarray(from, from + size * 4), to);
        }
      };
      if (frame < 560) {
        const [cx, cy] = parchmentAt.get(frame) ?? [12, 12];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.max(0, Math.min(automapGridW - 1, cx + dx));
          const ny = Math.max(0, Math.min(automapGridH - 1, cy + dy));
          put(parchment(nx, ny, automapGridW, automapGridH), dx, dy);
        }
      } else {
        const mask = frame - 560;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) { put(frame, 0, 0); continue; }
          const dir = wallDirections.findIndex(([ox, oy]) => ox === dx && oy === dy);
          put(dir >= 0 && (mask & (1 << dir)) ? 560 + 15 : 480, dx, dy);
        }
      }
      return { rgba: patch, width: size * 3, height: size * 3, left: size, top: size, masked: false };
    });
    const iconCount = Math.floor((bytes.length - 576 * 64) / 256);
    if (iconCount > 0) {
      const iconFrames = Array.from({ length: iconCount }, (_, index) =>
        bytes.subarray(576 * 64 + index * 256, 576 * 64 + (index + 1) * 256));
      add(`AUTOGFX/${id}/icons`, { width: 16, height: 16, frames: iconFrames, transparentIndex: 0 }, paletteId, colours, 'interface');
    }
  }
  console.log(`${surfaces.size} obrázků, zvětšení ${scale}×`);

  /** An opaque image with a border of across columns and down rows from its other ends, as when it repeats. */
  function wrapped(image, palette, frame, across, down) {
    const { width, height } = image, wide = width + 2 * across, high = height + 2 * down;
    const pixels = rgba(image.frames[frame], palette), patch = new Uint8ClampedArray(wide * high * 4);
    for (let row = 0; row < high; row++) for (let column = 0; column < wide; column++) {
      const from = (((row - down + height) % height) * width + (column - across + width) % width) * 4;
      patch.set(pixels.subarray(from, from + 4), (row * wide + column) * 4);
    }
    return { rgba: patch, width: wide, height: high, left: across, top: down, masked: false };
  }

  /** A tile with the squares it has most often on each side; where it was never seen with one (the edge of a map),
   *  itself. In rgba (for xBR, and the mask) the neighbours of its layer only; in opaque, for an AI, the map as shown:
   *  underlays with the overlays over them, an overlay over the underlay it lies on most often, the nearest colour
   *  where there is nothing. */
  function tileInContext(key, palette, masked, frame, surface) {
    const counts = neighbourCounts.get(key);
    const size = 16, patch = new Uint8ClampedArray(size * 3 * size * 3 * 4);
    const scene = new Uint8ClampedArray(patch.length);
    const put = (target, pixels, dx, dy, over) => {
      for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) {
        const from = (row * size + column) * 4;
        if (over && !pixels[from + 3]) continue;
        target.set(pixels.subarray(from, from + 4), (((dy + 1) * size + row) * size * 3 + (dx + 1) * size + column) * 4);
      }
    };
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const side = dx || dy ? SIDES.findIndex(([x, y]) => x === dx && y === dy) : SIDES.length;
      const best = counts[side].size ? [...counts[side].values()].reduce((best, next) => next.count > best.count ? next : best) : undefined;
      const own = (image, see) => rgba(image.frames[frame % image.frames.length], palette, see);
      // Never seen there: the tile itself goes on.
      if (!best) {
        const pixels = own(surface, masked ? 0 : undefined);
        put(patch, pixels, dx, dy, false);
        put(scene, pixels, dx, dy, masked);
        continue;
      }
      // The underlay (an empty square next to an underlay continues the tile itself), then the overlay; the patch has
      // the tile's own layer only, see-through where an overlay has no neighbour.
      const centre = !(dx || dy);
      const under = centre ? best.under : best.under ?? (masked ? undefined : surface);
      const over = centre ? surface : best.over;
      if (under) put(scene, own(under), dx, dy, false);
      if (over && (masked || !centre)) put(scene, own(over, 0), dx, dy, true);
      const layer = masked ? over : under;
      if (layer) put(patch, own(layer, masked ? 0 : undefined), dx, dy, false);
    }
    return { rgba: patch, width: size * 3, height: size * 3, left: size, top: size, masked,
      opaque: fillSeeThrough(scene, size * 3, size * 3) };
  }

  if (aiFolder) writeAiInput();
  else await writeXbrPack();

  /** The xBR pack: each frame upscaled with its border and cut out. */
  async function writeXbrPack() {
    const frames = [], images = {};
    for (const [key, { surface, group, palette, lowRes }] of surfaces) {
      images[key] = { width: surface.width, height: surface.height, palette };
      surface.frames.forEach((_, frame) => {
        const source = lowRes(frame);
        const big = upscale(source.rgba, source.width, source.height, source.masked);
        if (pixelated.has(group)) {
          // The colours by the nearest pixel (see-through filled, so no dark fringe), the outline of xBR.
          const opaque = source.masked ? fillSeeThrough(source.rgba, source.width, source.height) : source.rgba;
          const colours = nearest(opaque, source.width, source.height, scale);
          for (let i = 3; i < big.length; i += 4) colours[i] = source.masked ? big[i] : 255;
          big.set(colours);
        }
        frames.push({ key, frame, group, width: surface.width * scale, height: surface.height * scale,
          rgba: crop(big, source.width * scale, source.left * scale, source.top * scale, surface.width * scale, surface.height * scale) });
      });
    }
    const names = await writePack(out, frames, images, scale, 'xbr', format);
    console.log(`hd/pack.json, ${names.length} stran`);
  }

  /** The frames for another upscaler: colours without the see-through, masks apart, and a manifest to read them back. */
  function writeAiInput() {
    // output and output-masks stay: hours of AI work are not thrown away by exporting again (the names follow the
    // order of the frames, which stays the same for the same game data).
    for (const folder of ['input', 'input-masks']) rmSync(join(aiFolder, folder), { recursive: true, force: true });
    for (const folder of ['input', 'input-masks', 'output', 'output-masks']) mkdirSync(join(aiFolder, folder), { recursive: true });
    const items = [];
    for (const [key, { surface, group, palette, lowRes }] of surfaces) {
      surface.frames.forEach((_, frame) => {
        const source = lowRes(frame);
        const file = `${group}-${String(items.length).padStart(5, '0')}.png`;
        const opaque = source.opaque ?? fillSeeThrough(source.rgba, source.width, source.height);
        writePng(join(aiFolder, 'input', file), source.width, source.height, opaque);
        if (source.masked) {
          const mask = new Uint8ClampedArray(source.rgba.length);
          for (let i = 0; i < mask.length; i += 4) mask.set([source.rgba[i + 3], source.rgba[i + 3], source.rgba[i + 3], 255], i);
          writePng(join(aiFolder, 'input-masks', file), source.width, source.height, mask);
        }
        items.push({ file, key, frame, group, palette, width: surface.width, height: surface.height,
          left: source.left, top: source.top, masked: source.masked });
      });
    }
    writeFileSync(join(aiFolder, 'manifest.json'), JSON.stringify({ version: 1, items }, null, 0).replace(/},{/g, '},\n{') + '\n');
    console.log(`${aiFolder}: ${items.length} snímků v input/, ${items.filter(item => item.masked).length} masek v input-masks/`);
  }

  /** Opaque colours for an AI: every see-through pixel takes the colour of the nearest visible one, so no dark fringe
   *  grows around the shapes; the mask brings the see-through back. */
  function fillSeeThrough(source, width, height) {
    const pixels = new Uint8ClampedArray(source);
    let edge = [];
    for (let i = 0; i < width * height; i++) if (pixels[i * 4 + 3]) edge.push(i);
    const done = new Uint8Array(width * height);
    for (const i of edge) done[i] = 1;
    while (edge.length) {
      const next = [];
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

} finally {
  rmSync(js, { recursive: true, force: true });
}
