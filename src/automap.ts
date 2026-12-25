import type { Installation } from './assets.ts';
import { formatText, readMapText, type Spawn } from './events.ts';
import { hdArt, hdImageCanvas, interfaceHdOn, interfaceHdReady } from './hd.ts';
import { dosCursor, type Cursor } from './interface-art.ts';
import { FIRST_WALL, type World3D } from './map.ts';
import { tr } from './lang.ts';
import { inputStringWindow } from './main-menu.ts';
import type { EventProgress } from './state.ts';
import { imageCanvas } from './ui.ts';
import { PixelArtUpscaler } from './upscale-gl.ts';

const TILE = 8;
const RADIUS = 10;
const DIRECTIONS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
// Panning speed in map pixels per tick (25 ms): edge scrolling 240 px/s, arrow keys 320 px/s, with Shift 800 px/s.
const PAN_TICK = 25, EDGE_STEP = 6, KEY_STEP = 8;
const PAN_KEYS: Record<string, readonly [number, number]> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  KeyW: [0, -1], KeyS: [0, 1], KeyA: [-1, 0], KeyD: [1, 0],
  Numpad8: [0, -1], Numpad2: [0, 1], Numpad4: [-1, 0], Numpad6: [1, 0],
  Numpad7: [-1, -1], Numpad9: [1, -1], Numpad1: [-1, 1], Numpad3: [1, 1],
};
const MAP_CURSORS: Cursor[] = ['upLeft', 'up', 'upRight', 'left', 'normal', 'right', 'downLeft', 'down', 'downRight'];
const ICON_FRAMES = [4, 4, 4, 4, 4, 4, 4, 1, 1, 1, 1, 1, 1, 1, 1, 1, 8, 1];
// How long one frame of the blinking and pulsing icons stays.
const ICON_FRAME_MS = 110;
/** AUTOMAP.H extended automap function flags (used by C1_Spell_10 Map View). */
export const AUTOMAP_SHOW_NPCS = 1 << 0;
export const AUTOMAP_SHOW_MONSTERS = 1 << 1;
export const AUTOMAP_SHOW_TRAPS = 1 << 2;
export const AUTOMAP_SHOW_HIDDEN = 1 << 3;
export const AUTOMAP_SHOW_ALL = AUTOMAP_SHOW_NPCS | AUTOMAP_SHOW_MONSTERS | AUTOMAP_SHOW_TRAPS | AUTOMAP_SHOW_HIDDEN;

export interface AutomapOptions {
  flags?: number;
  npcPosition?: (slot: number) => Spawn | undefined;
}

const WALL_ICON = 1;
const TRAP_ICON = 5;
const MONSTER_ICON = 8;
const PERSON_ICON = 17;
/** The automap mark of a known waypoint. */
const WAYPOINT = 18;

// Reused across automap opens so WebGL2 shader compilation and icon upscaling happen only once per palette.
let bgUpscaler: PixelArtUpscaler | null | undefined;
let cachedIconsKey = '';
const cachedHdIcons = new Map<number, HTMLCanvasElement>();

function getBgUpscaler() {
  if (bgUpscaler === undefined) {
    try { bgUpscaler = new PixelArtUpscaler(); } catch { bgUpscaler = null; }
  }
  return bgUpscaler;
}

function paletteSignature(palette: Uint8Array) {
  let hash = 2166136261;
  for (let i = 0; i < palette.length; i += 3) {
    hash = Math.imul(hash ^ palette[i] ^ (palette[i + 1] << 8) ^ (palette[i + 2] << 16), 16777619);
  }
  return (hash >>> 0).toString(36);
}

function contents(world: World3D, x: number, y: number) {
  return world.map.cells[((y - 1) * world.map.width + x - 1) * 3];
}

function blocksSight(world: World3D, x: number, y: number) {
  return Boolean((world.lab.walls[contents(world, x, y) - FIRST_WALL]?.flags ?? 0) & 4);
}

/** AUTOMAP.C Update_automap: record visible tiles and the first wall in each direction. */
export function exploreAutomap(world: World3D, progress: EventProgress, at: Spawn) {
  const { id, width, height } = world.map;
  const point = world.map.automapPoints.find(point => point.x === at.x && point.y === at.y);
  if (point) (progress.automapPoints ??= new Set()).add(point.id);
  const maps = progress.automaps ??= new Map();
  const length = Math.ceil(width * height / 8);
  let tiles = maps.get(id);
  if (!tiles || tiles.length < length) {
    const expanded = new Uint8Array(length);
    if (tiles) expanded.set(tiles);
    maps.set(id, tiles = expanded);
  }
  const angle = Math.round(-at.yaw / (Math.PI / 4)) * Math.PI / 4;
  const east = Math.sin(angle), south = -Math.cos(angle);
  for (let y = Math.max(1, at.y - RADIUS); y <= Math.min(height, at.y + RADIUS); y++) {
    for (let x = Math.max(1, at.x - RADIUS); x <= Math.min(width, at.x + RADIUS); x++) {
      const dx = x - at.x, dy = y - at.y;
      if (Math.abs(dx * south - dy * east) > dx * east + dy * south + 1.01) continue;
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      let cx = at.x, cy = at.y, blocked = false;
      for (let step = 1; step <= distance; step++) {
        const nx = at.x + Math.round(dx * step / distance);
        const ny = at.y + Math.round(dy * step / distance);
        if ((step < distance && blocksSight(world, nx, ny))
          || (nx !== cx && ny !== cy && blocksSight(world, nx, cy) && blocksSight(world, cx, ny))) {
          blocked = true;
          break;
        }
        cx = nx;
        cy = ny;
      }
      if (!blocked) {
        const bit = (y - 1) * width + x - 1;
        tiles[bit >> 3] |= 1 << (bit & 7);
      }
    }
  }
}

/** The 3D view is replaced by the scrollable DOS parchment while the party panel stays visible. */
export async function openAutomap(canvas: HTMLCanvasElement, closeButton: HTMLButtonElement, source: Installation, world: World3D,
  progress: EventProgress, at: Spawn, showLabel: (text?: string) => void, automapOptions: AutomapOptions = {}) {
  const flags = automapOptions.flags ?? 0;
  const spaceship = Boolean(world.map.flags & 16);
  const autogfxId = spaceship ? 2 : 1;
  const tileKey = `AUTOGFX/${autogfxId}/tiles`;
  const iconKey = `AUTOGFX/${autogfxId}/icons`;
  const hd = interfaceHdOn();
  const [bytes, automapPalette, uiPalette, pointText, iconLabels] = await Promise.all([
    source.entry('AUTOGFX', autogfxId), source.palette(spaceship ? 46 : 21),
    source.palette(1), source.mapTexts(world.map.id).then(texts => readMapText(texts, 0)).catch(() => ''),
    Promise.all(ICON_FRAMES.map((_, index) => source.systemText(168 + index).catch(() => ''))),
    hd ? interfaceHdReady([tileKey, iconKey]) : Promise.resolve(),
  ]);
  const cleanLabel = (label: string) => formatText(label.replace(/\{[^}]*\}/g, ''));
  const pointLabels = new Map(Array.from(pointText.matchAll(/\{BLOK\s*(\d+)\}([^]*?)(?=\{BLOK|$)/g),
    ([, index, label]) => [Number(index), cleanLabel(label)]));
  const palette = world.palette.slice();
  palette.set(automapPalette.subarray(152 * 3, 192 * 3), 152 * 3);
  const drawWidth = canvas.width, drawHeight = canvas.height;
  const scale = hd ? 4 : 1;
  if (hd) {
    canvas.width = drawWidth * scale;
    canvas.height = drawHeight * scale;
    canvas.dataset.hd = '';
  }
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = hd;
  if (hd) ctx.imageSmoothingQuality = 'high';
  const tileFrames = Array.from({ length: 576 }, (_, index) => bytes.subarray(index * 64, (index + 1) * 64));
  const iconCount = Math.max(0, Math.floor((bytes.length - 576 * 64) / 256));
  const iconFrames = Array.from({ length: iconCount }, (_, index) => bytes.subarray(576 * 64 + index * 256, 576 * 64 + (index + 1) * 256));
  const tileSheet = { width: 8, height: 8, frames: tileFrames, key: tileKey };
  const iconSheet = { width: 16, height: 16, frames: iconFrames, key: iconKey };
  const packHasTiles = hd && Boolean(hdImageCanvas(tileSheet, palette, undefined, 0));
  const rawTileImages = new Map<number, HTMLCanvasElement>();
  const tileImages = new Map<number, HTMLCanvasElement>();
  const iconsKey = `${autogfxId}:${paletteSignature(palette)}:${packHasTiles ? 1 : 0}`;
  if (hd && cachedIconsKey !== iconsKey) {
    cachedIconsKey = iconsKey;
    cachedHdIcons.clear();
  }
  const iconImages = hd ? cachedHdIcons : new Map<number, HTMLCanvasElement>();
  const rawTile = (index: number) => {
    let image = rawTileImages.get(index);
    if (!image) {
      image = imageCanvas({ width: 8, height: 8, frames: [tileFrames[index]] }, palette);
      rawTileImages.set(index, image);
    }
    return image;
  };
  const tile = (index: number) => {
    let image = tileImages.get(index);
    if (!image) {
      image = (packHasTiles ? hdImageCanvas(tileSheet, palette, undefined, index) : undefined) ?? rawTile(index);
      tileImages.set(index, image);
    }
    return image;
  };
  const icon = (frame: number) => {
    let image = iconImages.get(frame);
    if (!image) {
      if (frame < 0 || frame >= iconCount) return;
      image = (hd ? hdImageCanvas(iconSheet, palette, 0, frame) : undefined)
        ?? (() => {
          const raw = imageCanvas({ width: 16, height: 16, frames: [iconFrames[frame]] }, palette, 0);
          return hd ? hdArt(raw) : raw;
        })();
      iconImages.set(frame, image);
    }
    return image;
  };
  /** The visible pixels of a mark's icon in any of its frames, for the pointer: icons are 16 × 16, yet the waypoint
   *  circle fills only the 8 × 8 corner at the bottom left and doors leave gaps between their wings. */
  const iconMasks = new Map<number, Uint8Array>();
  const iconMask = (mark: number) => {
    let mask = iconMasks.get(mark);
    if (!mask) {
      mask = new Uint8Array(256);
      const first = ICON_FRAMES.slice(0, mark - 2).reduce((sum, count) => sum + count, 0);
      for (let frame = first; frame < first + ICON_FRAMES[mark - 2]; frame++) {
        const offset = 576 * 64 + frame * 256;
        for (let pixel = 0; pixel < 256; pixel++) if (bytes[offset + pixel]) mask[pixel] = 1;
      }
      iconMasks.set(mark, mask);
    }
    return mask;
  };
  const { map } = world;
  const tiles = progress.automaps?.get(map.id);
  const known = (x: number, y: number) => {
    if (!tiles || x < 1 || x > map.width || y < 1 || y > map.height) return false;
    const bit = (y - 1) * map.width + x - 1;
    return Boolean(tiles[bit >> 3] & (1 << (bit & 7)));
  };
  const floorImages = new Map<number, HTMLCanvasElement>();
  const eventIcons = new Map<number, number>();
  const npcWalls = new Set<number>();
  const points = map.automapPoints.filter(point => progress.automapPoints?.has(point.id));
  const chains = new Map(map.events.chains.map((block, chain) => [block, chain]));
  if (map.automapIcons) for (let y = 1; y <= map.height; y++) {
    for (const zone of map.events.zones[y] ?? []) {
      const chain = chains.get(zone.block);
      if (chain === undefined || progress.disabledChains.has(`${map.id}:${chain}`)) continue;
      const icon = map.automapIcons[chain];
      // AUTOMAP.C Insert_automap_events: trap icons appear only with SHOW_TRAPS_FUNCTION.
      if (icon && (icon !== TRAP_ICON || (flags & AUTOMAP_SHOW_TRAPS))) {
        eventIcons.set((y - 1) * map.width + zone.x - 1, icon);
      }
    }
  }
  // AUTOMAP.C Insert_automap_NPCs: object NPCs show their group icon; people and monsters require SHOW_NPCS / SHOW_MONSTERS.
  for (const npc of map.npcs) {
    if (progress.disabledNpcs?.has(`${map.id}:${npc.slot}`)) continue;
    const pose = automapOptions.npcPosition?.(npc.slot) ?? progress.npcPoses?.get(`${map.id}:${npc.slot}`);
    if (!pose) continue;
    const nx = Math.round(pose.x), ny = Math.round(pose.y);
    if (nx < 1 || nx > map.width || ny < 1 || ny > map.height) continue;
    let mark = 0;
    if (npc.type === 0 || npc.type === 1) mark = flags & AUTOMAP_SHOW_NPCS ? PERSON_ICON : 0;
    else if (npc.type === 2) mark = flags & AUTOMAP_SHOW_MONSTERS ? MONSTER_ICON : 0;
    else if (npc.type === 3) {
      const groupMark = world.lab.groupIcons[npc.graphic - 1] ?? 0;
      if (groupMark !== TRAP_ICON || (flags & AUTOMAP_SHOW_TRAPS)) mark = groupMark;
    }
    if (!mark) continue;
    const cell = (ny - 1) * map.width + nx - 1;
    if (mark === WALL_ICON) npcWalls.add(cell);
    else eventIcons.set(cell, mark);
  }
  for (const point of points) eventIcons.set((point.y - 1) * map.width + point.x - 1, WAYPOINT);
  const markAt = (x: number, y: number) => {
    if (!known(x, y)) return;
    const cell = (y - 1) * map.width + x - 1;
    if (npcWalls.has(cell)) return WALL_ICON;
    const content = map.cells[cell * 3];
    const base = content >= FIRST_WALL ? world.lab.walls[content - FIRST_WALL]?.automapIcon : world.lab.groupIcons[content - 1];
    const filteredBase = base === TRAP_ICON && !(flags & AUTOMAP_SHOW_TRAPS) ? undefined : base;
    return eventIcons.get(cell) ?? filteredBase;
  };
  const fieldSize = (view: number, mapSize: number) => Math.max(Math.ceil(view / 32) * 4, Math.ceil(mapSize / 4) * 4 + 8);
  const fieldWidth = fieldSize(drawWidth, map.width), fieldHeight = fieldSize(drawHeight, map.height);
  const paddingX = Math.floor((fieldWidth - map.width) / 2), paddingY = Math.floor((fieldHeight - map.height) / 2);
  // In HD mode without AUTOGFX tiles in hd/pack.json, upscale ONLY the visible viewport (+ 1 tile margin) of
  // parchment + connected walls on the GPU (~1 ms), rebuilding only when panning crosses an 8 px tile boundary.
  const upscaler = hd && !packHasTiles ? getBgUpscaler() : null;
  let bgCols = Math.ceil(drawWidth / TILE) + 2;
  let bgRows = Math.ceil(drawHeight / TILE) + 2;
  const bgRaw = upscaler ? document.createElement('canvas') : undefined;
  const bgHd = upscaler ? document.createElement('canvas') : undefined;
  let bgCol0 = Number.NaN, bgRow0 = Number.NaN;
  const updateBg = (col0: number, row0: number, needCols: number, needRows: number) => {
    if (!upscaler || !bgRaw || !bgHd) return;
    if (needCols > bgCols || needRows > bgRows || bgRaw.width !== bgCols * TILE || bgRaw.height !== bgRows * TILE) {
      bgCols = Math.max(bgCols, needCols);
      bgRows = Math.max(bgRows, needRows);
      bgRaw.width = bgCols * TILE;
      bgRaw.height = bgRows * TILE;
      bgHd.width = bgRaw.width * scale;
      bgHd.height = bgRaw.height * scale;
      bgCol0 = Number.NaN;
    }
    if (col0 === bgCol0 && row0 === bgRow0) return;
    bgCol0 = col0;
    bgRow0 = row0;
    const rawCtx = bgRaw.getContext('2d')!;
    for (let r = 0; r < bgRows; r++) {
      const row = row0 + r;
      for (let c = 0; c < bgCols; c++) {
        const col = col0 + c;
        const x = col - paddingX + 1, y = row - paddingY + 1;
        let idx = parchment(Math.max(0, Math.min(fieldWidth - 1, col)), Math.max(0, Math.min(fieldHeight - 1, row)), fieldWidth, fieldHeight);
        if (known(x, y) && markAt(x, y) === 1) {
          const mask = DIRECTIONS.reduce((m, [dx, dy], bit) =>
            known(x + dx, y + dy) && blocksSight(world, x + dx, y + dy) ? m | (1 << bit) : m, 0);
          idx = 560 + mask;
        }
        rawCtx.drawImage(rawTile(idx), c * TILE, r * TILE);
      }
    }
    upscaler.render(bgRaw);
    bgHd.getContext('2d')!.drawImage(upscaler.canvas, 0, 0);
  };
  // Original 3D floor art is already 64 × 64 (2× supersampled for 32 × 32 HD tiles): downsample directly without CPU recoloring.
  const floorThumb = (floor: number) => {
    let thumbnail = floorImages.get(floor);
    if (thumbnail) return thumbnail;
    const art = world.floors.get(floor);
    if (!art) return;
    const size = TILE * scale;
    thumbnail = document.createElement('canvas');
    thumbnail.width = thumbnail.height = size;
    const fCtx = thumbnail.getContext('2d')!;
    fCtx.imageSmoothingEnabled = hd;
    if (hd) fCtx.imageSmoothingQuality = 'high';
    fCtx.drawImage(imageCanvas(art, world.palette), 0, 0, size, size);
    floorImages.set(floor, thumbnail);
    return thumbnail;
  };
  const minZoom = Math.max(0.5, Math.min(1, drawWidth / (fieldWidth * TILE), drawHeight / (fieldHeight * TILE)));
  const maxZoom = 2.5;
  let zoom = 1;
  const viewWidth = () => drawWidth / zoom;
  const viewHeight = () => drawHeight / zoom;
  let left = 0, top = 0;
  let tick = 0;
  /** The icons of the last drawing (tile and top left corner on the canvas), for the pointer. */
  let drawn: { mark: number; x: number; y: number; left: number; top: number }[] = [];
  const draw = () => {
    const objects: { icon: number; x: number; y: number; tileX: number; tileY: number }[] = [];
    const tilePx = TILE * scale;
    const vw = viewWidth(), vh = viewHeight();
    const col0 = Math.floor(left / TILE), row0 = Math.floor(top / TILE);
    const colEnd = Math.min(fieldWidth, Math.ceil((left + vw) / TILE));
    const rowEnd = Math.min(fieldHeight, Math.ceil((top + vh) / TILE));
    ctx.setTransform(zoom, 0, 0, zoom, 0, 0);
    if (bgHd) {
      updateBg(col0, row0, Math.ceil(vw / TILE) + 2, Math.ceil(vh / TILE) + 2);
      ctx.drawImage(bgHd, (col0 * TILE - left) * scale, (row0 * TILE - top) * scale);
    }
    for (let row = Math.max(0, row0); row < rowEnd; row++) {
      for (let col = Math.max(0, col0); col < colEnd; col++) {
        const sx = col * TILE - left, sy = row * TILE - top;
        const x = col - paddingX + 1, y = row - paddingY + 1;
        let image = bgHd ? undefined : tile(parchment(col, row, fieldWidth, fieldHeight));
        if (known(x, y)) {
          const cell = (y - 1) * map.width + x - 1;
          const mark = markAt(x, y);
          if (mark === 1) {
            if (!bgHd) {
              const mask = DIRECTIONS.reduce((mask, [dx, dy], bit) =>
                known(x + dx, y + dy) && blocksSight(world, x + dx, y + dy) ? mask | (1 << bit) : mask, 0);
              image = tile(560 + mask);
            }
          } else {
            const thumbnail = floorThumb(map.cells[cell * 3 + 1]);
            if (thumbnail) image = thumbnail;
            // The 16 × 16 icon starts at the tile's left edge and stands on its bottom edge: a door spans its tile and
            // the next one (the two squares of a gate), the waypoint circle covers its own tile.
            if (mark && mark >= 2 && mark <= 19) objects.push({ icon: mark, x: sx, y: sy + TILE - 16, tileX: x, tileY: y });
          }
        }
        if (image) ctx.drawImage(image, sx * scale, sy * scale, tilePx, tilePx);
      }
    }
    drawn = [];
    // Draw waypoints under taller icons (such as doors whose 16 × 16 arch rises into the row above), keeping
    // AUTOMAP.C scanline order within each layer; hover and click still give a waypoint's own tile priority.
    objects.sort((a, b) => Number(b.icon === WAYPOINT) - Number(a.icon === WAYPOINT));
    const iconPx = 16 * scale;
    for (const mark of objects) {
      const frame = mark.icon - 2;
      const index = ICON_FRAMES.slice(0, frame).reduce((sum, count) => sum + count, 0) + tick % ICON_FRAMES[frame];
      const image = icon(index);
      if (!image) continue;
      ctx.drawImage(image, mark.x * scale, mark.y * scale, iconPx, iconPx);
      drawn.push({ mark: mark.icon, x: mark.tileX, y: mark.tileY, left: mark.x, top: mark.y });
    }
    // Custom player notes pinned on 3D automap tiles (drawn as crisp gold diamond pins).
    if (progress.automapNotes?.size) {
      const prefix = `${map.id}:`;
      for (const [key] of progress.automapNotes) {
        if (!key.startsWith(prefix)) continue;
        const [, nxStr, nyStr] = key.split(':');
        const nx = Number(nxStr), ny = Number(nyStr);
        const cx = ((paddingX + nx - 0.5) * TILE - left) * scale;
        const cy = ((paddingY + ny - 0.5) * TILE - top) * scale;
        if (cx < -tilePx || cy < -tilePx || cx > vw * scale + tilePx || cy > vh * scale + tilePx) continue;
        const r = 2.8 * scale;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
        ctx.fillStyle = '#ffe169';
        ctx.fill();
        ctx.lineWidth = Math.max(1, scale * 0.7);
        ctx.strokeStyle = '#1b1408';
        ctx.stroke();
        ctx.restore();
      }
    }
    // Like the other icons from the tile's left edge: the flag's pole then stands in the middle of the party's tile.
    const x = (paddingX + at.x - 1) * TILE - left;
    const y = (paddingY + at.y - 1) * TILE - top;
    const base = icon(47);
    const direction = ((Math.round(-at.yaw / (Math.PI / 4)) % 8) + 8) % 8;
    const flag = icon((progress.specialItems ?? 0) & 1 ? 48 + direction : 46);
    if (base) ctx.drawImage(base, x * scale, (y - 16) * scale, iconPx, iconPx);
    if (flag) ctx.drawImage(flag, x * scale, (y - 32) * scale, iconPx, iconPx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
  const panTo = (x: number, y: number) => {
    const clampX = Math.max(0, Math.min(Math.max(0, fieldWidth * TILE - viewWidth()), x));
    const clampY = Math.max(0, Math.min(Math.max(0, fieldHeight * TILE - viewHeight()), y));
    left = Math.round(clampX * scale * zoom) / (scale * zoom);
    top = Math.round(clampY * scale * zoom) / (scale * zoom);
    draw();
  };
  const zoomTo = (nextZoom: number, anchorX = drawWidth / 2, anchorY = drawHeight / 2) => {
    const clamped = Math.max(minZoom, Math.min(maxZoom, Math.round(nextZoom * 20) / 20));
    if (clamped === zoom) return;
    const mapX = left + anchorX / zoom;
    const mapY = top + anchorY / zoom;
    zoom = clamped;
    panTo(mapX - anchorX / zoom, mapY - anchorY / zoom);
  };
  const center = () => panTo((paddingX + at.x - .5) * TILE - viewWidth() / 2, (paddingY + at.y - .5) * TILE - viewHeight() / 2);
  const close = new AbortController();
  const options = { signal: close.signal };
  let destination: Spawn | undefined;
  const finished = new Promise<void>(resolve => close.signal.addEventListener('abort', () => resolve(), { once: true }));
  const finish = () => close.abort();
  closeButton.addEventListener('click', finish, options);
  let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | undefined;
  const cursorStyles = new Map<Cursor, string>();
  let hover: { x: number; y: number } | undefined;
  const canvasPoint = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * drawWidth / rect.width, y: (event.clientY - rect.top) * drawHeight / rect.height };
  };
  const markerAt = (point: { x: number; y: number }) => {
    const vx = point.x / zoom, vy = point.y / zoom;
    // AUTOMAP.C Touched_Automap_object & Left_Automap_object: a waypoint's own tile always answers hover and click,
    // even when an adjacent door's 16 × 16 graphic draws over part of its pulsing circle.
    const tileX = Math.floor((left + vx) / TILE) - paddingX + 1;
    const tileY = Math.floor((top + vy) / TILE) - paddingY + 1;
    if (points.some(entry => entry.x === tileX && entry.y === tileY)) {
      return { x: tileX, y: tileY, mark: WAYPOINT };
    }
    // Otherwise the icon whose visible pixel is under the pointer (the one drawn last is on top).
    const icon = [...drawn].reverse().find(({ mark, left, top }) => {
      const px = Math.floor(vx - left), py = Math.floor(vy - top);
      return px >= 0 && px < 16 && py >= 0 && py < 16 && iconMask(mark)[py * 16 + px] === 1;
    });
    if (icon) return { x: icon.x, y: icon.y, mark: icon.mark };
    return { x: tileX, y: tileY, mark: undefined };
  };
  const edgeDirection = (value: number, max: number) => value < 16 ? -1 : value >= max - 16 ? 1 : 0;
  const updateHover = () => {
    if (!hover || drag?.moved) { showLabel(); return; }
    const dx = edgeDirection(hover.x, drawWidth), dy = edgeDirection(hover.y, drawHeight);
    const name = MAP_CURSORS[(dy + 1) * 3 + dx + 1];
    if (!cursorStyles.has(name)) {
      const scale = Math.max(1, Math.min(3, Math.round(canvas.clientWidth / drawWidth)));
      cursorStyles.set(name, dosCursor(name, uiPalette, scale));
    }
    canvas.style.cursor = cursorStyles.get(name)!;
    if (dx || dy) { showLabel(); return; }
    const { x, y, mark } = markerAt(hover);
    const note = progress.automapNotes?.get(`${map.id}:${x}:${y}`);
    const generic = mark && mark > 1 ? cleanLabel(iconLabels[mark - 2] || '') : '';
    const index = mark === WAYPOINT ? map.automapPoints.findIndex(point => point.x === x && point.y === y) : -1;
    const baseLabel = pointLabels.get(index) || generic || '';
    showLabel(note ? (baseLabel ? `${baseLabel} · ${note}` : `✎ ${note}`) : (baseLabel || undefined));
  };
  let editingNote = false;
  const editNoteAt = async (tileX: number, tileY: number) => {
    if (editingNote || tileX < 1 || tileY < 1 || tileX > map.width || tileY > map.height) return;
    if (!tiles || !(tiles[(tileY - 1) * map.width + tileX - 1] & 1)) return;
    editingNote = true;
    try {
      const key = `${map.id}:${tileX}:${tileY}`;
      const existing = progress.automapNotes?.get(key) ?? '';
      const prompt = existing
        ? tr('Poznámka na mapě ("-" smaže):', 'Map note ("-" deletes):')
        : tr('Přidat vlastní poznámku na pole:', 'Add custom note to square:');
      const entered = await inputStringWindow(canvas.parentElement ?? document.body, prompt, existing, 40);
      if (entered !== undefined) {
        if (entered === '-' || !entered.trim()) progress.automapNotes?.delete(key);
        else (progress.automapNotes ??= new Map()).set(key, entered.trim());
        draw();
        updateHover();
      }
    } finally {
      editingNote = false;
      canvas.focus({ preventScroll: true });
    }
  };
  const touches = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  canvas.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 2) {
        drag = undefined;
        const [a, b] = [...touches.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        return;
      }
    }
    if (event.button !== 0 || drag) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top, moved: false };
  }, options);
  canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist > 10 && dist > 10) {
          const rect = canvas.getBoundingClientRect();
          const midX = ((a.x + b.x) / 2 - rect.left) * drawWidth / rect.width;
          const midY = ((a.y + b.y) / 2 - rect.top) * drawHeight / rect.height;
          zoomTo(zoom * (dist / pinchDist), midX, midY);
          pinchDist = dist;
        }
        return;
      }
    }
    hover = canvasPoint(event);
    updateHover();
    if (drag?.id !== event.pointerId) return;
    drag.moved ||= Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 4;
    if (!drag.moved) return;
    panTo(drag.left - (event.clientX - drag.x) * viewWidth() / canvas.clientWidth,
      drag.top - (event.clientY - drag.y) * viewHeight() / canvas.clientHeight);
  }, options);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const point = canvasPoint(event as unknown as PointerEvent);
    const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
    zoomTo(zoom * factor, point.x, point.y);
    hover = point;
    updateHover();
  }, { passive: false, signal: close.signal });
  canvas.addEventListener('pointerup', event => {
    touches.delete(event.pointerId);
    if (touches.size < 2) pinchDist = 0;
    if (drag?.id !== event.pointerId || drag.moved) return;
    const at = canvasPoint(event);
    const { x, y } = markerAt(at);
    const point = points.find(point => point.x === x && point.y === y);
    if (!point) return;
    destination = { x, y, yaw: -point.direction * Math.PI / 2 };
    finish();
  }, options);
  canvas.addEventListener('dblclick', event => {
    const point = canvasPoint(event as unknown as PointerEvent);
    const { x, y } = markerAt(point);
    if (points.some(p => p.x === x && p.y === y)) return;
    void editNoteAt(x, y);
  }, options);
  canvas.addEventListener('lostpointercapture', event => { touches.delete(event.pointerId); drag = undefined; updateHover(); }, options);
  canvas.addEventListener('pointerleave', () => { hover = undefined; showLabel(); }, options);
  canvas.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (event.shiftKey) {
      const point = canvasPoint(event as unknown as PointerEvent);
      const { x, y } = markerAt(point);
      void editNoteAt(x, y);
      return;
    }
    finish();
  }, options);
  // Held arrow (or WASD) keys pan continuously; two at once (or the numpad corners) pan diagonally.
  const held = new Set<string>();
  let fast = false;
  const keyPan = () => {
    let dx = 0, dy = 0;
    for (const code of held) { dx += PAN_KEYS[code][0]; dy += PAN_KEYS[code][1]; }
    return { dx: Math.sign(dx), dy: Math.sign(dy) };
  };
  window.addEventListener('keyup', event => {
    fast = event.shiftKey;
    if (held.delete(event.code)) event.preventDefault();
  }, { capture: true, signal: close.signal });
  window.addEventListener('blur', () => held.clear(), { signal: close.signal });
  window.addEventListener('keydown', event => {
    fast = event.shiftKey;
    if (event.code in PAN_KEYS) {
      if (!held.has(event.code)) {
        held.add(event.code);
        const { dx, dy } = keyPan();
        panTo(left + dx * KEY_STEP, top + dy * KEY_STEP);
      }
      event.preventDefault();
      event.stopPropagation();
      updateHover();
      return;
    }
    if (editingNote) return;
    switch (event.code) {
      case 'Home': center(); break;
      case 'KeyN':
        if (hover) { const { x, y } = markerAt(hover); void editNoteAt(x, y); }
        break;
      case 'Equal': case 'NumpadAdd': zoomTo(zoom * 1.25); break;
      case 'Minus': case 'NumpadSubtract': zoomTo(zoom / 1.25); break;
      case 'Digit0': case 'Numpad0': zoomTo(1); break;
      case 'Escape': case 'Tab': if (!event.repeat) finish(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    updateHover();
  }, { capture: true, signal: close.signal });
  const timer = window.setInterval(() => { tick++; draw(); }, ICON_FRAME_MS);
  const scroll = window.setInterval(() => {
    if (drag) return;
    if (held.size) {
      const { dx, dy } = keyPan(), step = fast ? KEY_STEP * 2.5 : KEY_STEP;
      if (dx || dy) { panTo(left + dx * step, top + dy * step); updateHover(); }
      return;
    }
    if (!hover) return;
    const dx = edgeDirection(hover.x, drawWidth), dy = edgeDirection(hover.y, drawHeight);
    if (dx || dy) panTo(left + dx * EDGE_STEP, top + dy * EDGE_STEP);
  }, PAN_TICK);
  try {
    center();
    canvas.hidden = false;
    closeButton.setAttribute('aria-pressed', 'true');
    canvas.focus({ preventScroll: true });
    await finished;
    return destination;
  } finally {
    close.abort();
    window.clearInterval(timer);
    window.clearInterval(scroll);
    showLabel();
    canvas.style.removeProperty('cursor');
    canvas.hidden = true;
    if (hd) {
      canvas.width = drawWidth;
      canvas.height = drawHeight;
      delete canvas.dataset.hd;
    }
    closeButton.setAttribute('aria-pressed', 'false');
  }
}

/** AUTOGFX packs the L-shaped corners in columns, then 4 × 4 edge and surface patches. */
export function parchment(x: number, y: number, width: number, height: number) {
  const right = width - x - 1, bottom = height - y - 1;
  if (x < 4 && y < 10) return x * 10 + y;
  if (y < 4 && x < 10) return 40 + (x - 4) * 4 + y;
  if (right < 4 && y < 10) return 64 + 24 + (3 - right) * 10 + y;
  if (y < 4 && right < 10) return 64 + (9 - right) * 4 + y;
  if (x < 4 && bottom < 10) return 128 + x * 10 + 9 - bottom;
  if (bottom < 4 && x < 10) return 128 + 40 + (x - 4) * 4 + 3 - bottom;
  if (right < 4 && bottom < 10) return 192 + 24 + (3 - right) * 10 + 9 - bottom;
  if (bottom < 4 && right < 10) return 192 + (9 - right) * 4 + 3 - bottom;
  if (y < 4 || bottom < 4) {
    const col = x - 10;
    return (y < 4 ? 256 : 320) + ((col >> 2) % 4) * 16 + (col & 3) * 4 + (y & 3);
  }
  if (x < 4 || right < 4) {
    const row = y - 10;
    return (x < 4 ? 384 : 432) + ((row >> 2) % 3) * 16 + (x & 3) * 4 + (row & 3);
  }
  const patch = (Math.imul(x >> 2, 17) ^ Math.imul(y >> 2, 31)) % 5;
  return 480 + patch * 16 + (x & 3) * 4 + (y & 3);
}
