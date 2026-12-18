import { Binary, indexedImage, readSprite, type IndexedImage, type Installation } from './assets.ts';
import type { MapData, Surface } from './map.ts';

export const TILE_SIZE = 16;
export const TILE_SOLID = 1 << 11;
const TILE_EDGE_NORTH = 1 << 7;
const USE_UNDERLAY = 1 << 1;
const NO_DRAW = 1 << 21;
export const ADD_NEXT_ICON = 1 << 22;
const BOUNCE = 1;

export function underlayAt(cells: Uint8Array, i: number) {
  return ((cells[i + 1] & 15) << 8) | cells[i + 2];
}

export function overlayAt(cells: Uint8Array, i: number) {
  return (cells[i] << 4) | (cells[i + 1] >> 4);
}

export function setTile(cells: Uint8Array, i: number, overlay: boolean, id: number) {
  if (overlay) {
    cells[i] = id >> 4;
    cells[i + 1] = (cells[i + 1] & 15) | ((id & 15) << 4);
  } else {
    cells[i + 1] = (cells[i + 1] & 240) | (id >> 8);
    cells[i + 2] = id & 255;
  }
}

interface Tile {
  flags: number;
  layer: number;
  bounce: boolean;
  surface?: Surface;
  // Bottom-left and bottom-right pixel of the first frame (Special_2D_low_check).
  bottom: [number, number];
}

export async function loadTiles(source: Installation, map: MapData, spriteIds: readonly number[]) {
  const small = [1, 2, 4].includes(map.layoutId);
  const family = small ? 'PARTKL' : 'PARTGR';
  const npcFamily = small ? 'NPCKL' : 'NPCGR';
  const npcSprites = new Map<string, IndexedImage>();
  const party = Promise.all((spriteIds.length ? spriteIds : [1]).map(async id =>
    ({ ...readSprite(await source.entry(family, id), `${family} ${id}`), key: `${family}/${id}` })));
  const spriteKeys = new Map(map.npcs.filter(npc => npc.graphic).map(npc => [npcSpriteKey(npc), npc]));
  const [definitions, graphics, [sprite, ...followers], palette] = await Promise.all([
    source.entry('ICONDAT', map.layoutId), source.entry('ICONGFX', map.layoutId),
    party, source.palette(map.paletteId),
  ]);
  if (sprite.frames.length < 12) throw new Error(`${family}: chybí směry chůze.`);
  await Promise.all([...spriteKeys].map(async ([key, npc]) => {
    const archive = npc.type === 0 ? family : npcFamily;
    const label = `${archive} ${npc.graphic}`;
    try {
      npcSprites.set(key, { ...readSprite(await source.entry(archive, npc.graphic), label), key: `${archive}/${npc.graphic}` });
    } catch {
      // Some test maps refer to unused or absent graphics. Keep the rest of the map playable.
    }
  }));

  const used = new Set<number>();
  for (let i = 0; i < map.cells.length; i += 3) {
    used.add(underlayAt(map.cells, i));
    used.add(overlayAt(map.cells, i));
  }
  used.delete(0);
  used.delete(1);

  const reader = new Binary(definitions, `ICONDAT ${map.layoutId}`);
  // Display_extra_icons draws the icon after an ADD_NEXT_ICON one over a seated party.
  for (const id of [...used]) {
    reader.offset = (id - 2) * 8;
    if (reader.offset + 8 <= definitions.byteLength && reader.u32() & ADD_NEXT_ICON) used.add(id + 1);
  }
  const tiles = new Map<number, Tile>();
  const surfaces = new Map<number, Surface>();
  for (const id of used) {
    // Map values 0 and 1 are empty; the first ICONDAT record is tile 2.
    reader.offset = (id - 2) * 8;
    const flags = reader.u32();
    const firstFrame = reader.u16();
    const frameCount = reader.u8();
    const corner = firstFrame * TILE_SIZE ** 2 + (TILE_SIZE - 1) * TILE_SIZE;
    const tile: Tile = { flags, layer: (flags >> 5) & 3, bounce: Boolean(flags & BOUNCE),
      bottom: [graphics[corner] ?? 0, graphics[corner + TILE_SIZE - 1] ?? 0] };
    if (frameCount && !(flags & NO_DRAW)) {
      const size = TILE_SIZE ** 2;
      const label = `Dlaždice ${id} · grafika ${firstFrame}`;
      tile.surface = {
        ...indexedImage(graphics.subarray(firstFrame * size, (firstFrame + frameCount) * size),
          TILE_SIZE, TILE_SIZE, frameCount, false, label),
        label, transparentIndex: 0, key: `ICONGFX${map.layoutId}/${firstFrame}+${frameCount}`,
      };
      surfaces.set(id, tile.surface);
    }
    tiles.set(id, tile);
  }
  return { kind: '2d' as const, map, palette, tiles, surfaces, sprite, followers, npcSprites };
}

export function npcSpriteKey(npc: { type: number; graphic: number }) {
  return `${npc.type === 0 ? 'party' : 'npc'}:${npc.graphic}`;
}

export type World2D = Awaited<ReturnType<typeof loadTiles>>;

// Directions are north, east, south and west, as in map exits.
export const TILE_DIRECTIONS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;

export function collision2D(world: World2D, x: number, y: number) {
  const { map, tiles } = world;
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return TILE_SOLID;
  const offset = (y * map.width + x) * 3;
  const over = tiles.get(overlayAt(map.cells, offset));
  const under = tiles.get(underlayAt(map.cells, offset));
  return over && !(over.flags & USE_UNDERLAY) ? over.flags : under?.flags ?? TILE_SOLID;
}

export function canStep2D(world: World2D, x: number, y: number, direction: number) {
  const [dx, dy] = TILE_DIRECTIONS[direction];
  const from = collision2D(world, x, y);
  const to = collision2D(world, x + dx, y + dy);
  return !(from & (TILE_EDGE_NORTH << direction))
    && !(to & (TILE_SOLID | (TILE_EDGE_NORTH << ((direction + 2) % 4))));
}
