import { Binary, indexedImage, readSprite, type IndexedImage, type Installation } from './assets.ts';
import { CHANGE_BLOCK_MIX, CHANGE_BLOCK_REPLACE, CHANGE_ENTRY, CHANGE_NPC_GRAPHIC, CHANGE_NPC_MOVEMENT,
  CHANGE_OVERLAY, CHANGE_TRIGGER, CHANGE_UNDERLAY, readMapEvents, STEP, type MapChange } from './events.ts';
import { collision2D, loadTiles, setTile } from './tiles.ts';
import { readNpcPaths, readNpcSlots } from './npcs.ts';

export const FIRST_WALL = 101;
export const BLOCKS_WALKING = 1 << 11;
export const MASKED_WALL = 1 << 5;
export const TRANSPARENT_WALL = 1 << 6;
// 3D_MAP.H: a wall the party and NPCs cannot see through.
const WALL_VISION_BLOCKED = 1 << 2;

export function parseMap(id: number, bytes: Uint8Array) {
  const reader = new Binary(bytes, `Mapa ${id}`);
  const flags = reader.u16();
  const type = reader.u8();
  if (type !== 1 && type !== 2) reader.fail(`neznámý typ mapy ${type}`);
  const kind = type === 1 ? '3d' : '2d';
  // MAP.C Set_music: the logical music number, mapped to a song and an ambient song.
  const music = reader.u8();
  const width = reader.u8();
  const height = reader.u8();
  const layoutId = reader.u8();
  const combatBackground = reader.u8(), paletteId = reader.u8();
  const animationTicks = reader.u8() || 5;
  const npcs = readNpcSlots(reader, flags);
  if (!width || !height) reader.fail('mapa má nulový rozměr');
  const cells = reader.bytes(width * height * 3);
  let automapIcons: Uint8Array | undefined;
  const automapPoints: { x: number; y: number; direction: number; id: number }[] = [];
  const events = readMapEvents(reader, height, kind === '2d' ? 250 : 64, end => {
    readNpcPaths(reader, end, npcs);
    // MAP.C: the 3D event icon table follows the optional goto-point records.
    if (kind === '3d' && end - reader.offset >= 66) {
      const points = reader.u16();
      const tail = end - reader.offset - points * 19;
      // readMapEvents leaves the unused chain table in the tail when there are no event blocks.
      if (tail === 64 || tail === 192) {
        for (let i = 0; i < points; i++) {
          const x = reader.u8(), y = reader.u8(), direction = reader.u8(), id = reader.u8();
          reader.skip(15);
          if (x >= 1 && x <= width && y >= 1 && y <= height && direction < 4) automapPoints.push({ x, y, direction, id });
        }
        automapIcons = reader.bytes(64);
      }
    }
  });
  return { id, kind, flags, music, width, height, layoutId, paletteId, animationTicks, cells, events, npcs, combatBackground,
    automapIcons, automapPoints };
}

export type MapData = ReturnType<typeof parseMap>;

// Store block stamps as individual tile edits so overlapping stamps compose in event order.
export async function expandMapChanges(source: Installation, changes: MapChange[]) {
  const maps = new Map<number, MapData>();
  const resolved: MapChange[] = [];
  for (const change of changes) {
    if (change.kind !== CHANGE_BLOCK_REPLACE && change.kind !== CHANGE_BLOCK_MIX) {
      resolved.push(change);
      continue;
    }
    const { mapId, value, temporary, layers = 0 } = change;
    let map = maps.get(mapId);
    if (!map) {
      map = parseMap(mapId, await source.entry('MAPDATA', mapId));
      maps.set(mapId, map);
    }
    if (map.kind !== '2d') continue;
    const block = new Binary(await source.entry('BLKLIST', map.layoutId), `BLKLIST ${map.layoutId}, blok ${value}`);
    for (let i = 0; i < value; i++) {
      const width = block.u8();
      block.skip(width * block.u8() * 3);
    }
    const width = block.u8();
    const height = block.u8();
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const a = block.u8();
        const b = block.u8();
        const c = block.u8();
        const x = change.x + col;
        const y = change.y + row;
        if (x < 1 || y < 1 || x > map.width || y > map.height) continue;
        const under = ((b & 15) << 8) | c;
        const over = (a << 4) | (b >> 4);
        if ((layers & 1) && (change.kind === CHANGE_BLOCK_REPLACE || under > 1)) {
          resolved.push({ mapId, x, y, kind: CHANGE_UNDERLAY, value: under, temporary });
        }
        if ((layers & 2) && (change.kind === CHANGE_BLOCK_REPLACE || over > 1)) {
          resolved.push({ mapId, x, y, kind: CHANGE_OVERLAY, value: over, temporary });
        }
      }
    }
  }
  return resolved;
}

export function parseLabyrinth(id: number, bytes: Uint8Array) {
  const reader = new Binary(bytes, `LABDATA ${id}`);
  const wallHeight = reader.u16();
  const horizon = reader.i16();
  reader.skip(2); // Shade table.
  // 3D_PREP.C: the 3DBCKGR panorama and how far above the horizon its top row lies.
  const backgroundGraphic = reader.u16(), backgroundOffset = reader.i16();
  // 3D_MAP.H Lab_data: the darkest shading and the colour a changing-light map fades to by day.
  const shadeFactor = reader.u16();
  const target = [reader.u16(), reader.u16(), reader.u16()] as const;
  // 3DM DrawBackgroundPicture: palette colours below and above the panorama.
  const floorColor = reader.u16(), skyColor = reader.u16();
  // 3D_PREP.C Calculate_shade_function: unshaded up to Function_A, then one level darker every Function_B.
  const shadeStart = reader.u16(), shadeStep = reader.u16();
  const squareExponent = reader.u16();
  if (!wallHeight || squareExponent < 1 || squareExponent > 15) reader.fail('neplatné rozměry labyrintu');
  // 3DM m_ComputeBackgroundRows: how many times the panorama repeats in a full turn.
  const backgroundRepeats = reader.u16();
  const viewDepth = reader.u16();
  reader.skip(2); // Flags.
  // 3D_MAP.C Init_3DM_library: how strongly the wall sides differ in shade.
  const shadeDeviation = reader.u16();
  reader.skip(2);

  const groupIcons: number[] = [];
  const groups = Array.from({ length: reader.u16() }, () => {
    groupIcons.push(reader.u16());
    return Array.from({ length: 8 }, () => ({
      x: reader.i16(), z: reader.i16(), y: reader.i16(), id: reader.u16(),
    })).filter(part => part.id !== 0);
  });

  const floors = Array.from({ length: reader.u16() }, () => {
    const flags = reader.u32();
    const frames = reader.u8();
    reader.skip(1);
    return { flags, frames, graphic: reader.u16(), elevation: reader.u16() };
  });

  const objects = Array.from({ length: reader.u16() }, () => {
    const flags = reader.u32();
    const graphic = reader.u16();
    const frames = reader.u8();
    reader.skip(1);
    return {
      flags, graphic, frames, width: reader.u16(), height: reader.u16(),
      worldWidth: reader.u16(), worldHeight: reader.u16(),
    };
  });

  const walls = Array.from({ length: reader.u16() }, () => {
    const flags = reader.u32();
    const graphic = reader.u16();
    const frames = reader.u8();
    const automapIcon = reader.u8();
    const transparentIndex = reader.u8();
    reader.skip(1);
    const width = reader.u16();
    const height = reader.u16();
    const overlays = Array.from({ length: reader.u16() }, () => ({
      graphic: reader.u16(), frames: reader.u8(), masked: Boolean(reader.u8()),
      x: reader.u16(), y: reader.u16(), width: reader.u16(), height: reader.u16(),
    }));
    return { flags, graphic, frames, automapIcon, transparentIndex, width, height, overlays };
  });

  if (reader.remaining) reader.fail('za definicemi jsou další data');
  const background = backgroundGraphic && backgroundRepeats
    ? { graphic: backgroundGraphic, offset: backgroundOffset, repeats: backgroundRepeats } : undefined;
  return { id, wallHeight, horizon, shadeFactor, target, shadeStart, shadeStep, shadeDeviation, background, skyColor, floorColor,
    squareSize: 2 ** squareExponent, viewDepth, groups, groupIcons, floors, objects, walls };
}

export interface Surface extends IndexedImage {
  label: string;
  transparentIndex?: number;
  translucent?: boolean;
}

function definition<T>(table: T[], id: number, kind: string): T {
  const value = table[id - 1];
  if (value === undefined) throw new Error(`${kind} ${id} chybí v LABDATA.`);
  return value;
}

export async function loadWorld(installation: Installation, id: number, changes: Iterable<MapChange> = [], spriteIds: number | readonly number[] = 1) {
  const map = parseMap(id, await installation.entry('MAPDATA', id));
  // Cell data initially points into the cached archive. Copy it before applying edits.
  let copiedCells = false;
  for (const { mapId, x, y, kind, value } of changes) {
    if (mapId !== id) continue;
    if (kind === CHANGE_NPC_MOVEMENT || kind === CHANGE_NPC_GRAPHIC) {
      const npc = map.npcs.find(actor => actor.slot === x);
      if (npc && kind === CHANGE_NPC_GRAPHIC) npc.graphic = value;
      if (npc && kind === CHANGE_NPC_MOVEMENT && value !== 0 && value !== 4) npc.movement = value;
      continue;
    }
    if (x < 1 || x > map.width || y < 1 || y > map.height) continue;
    if (kind === CHANGE_ENTRY || kind === CHANGE_TRIGGER) {
      const zone = map.events.zones[y]?.find(zone => zone.x === x);
      if (zone && kind === CHANGE_ENTRY) zone.block = value;
      if (zone && kind === CHANGE_TRIGGER) zone.triggers = value;
      continue;
    }
    const tile2D = map.kind === '2d' && (kind === CHANGE_UNDERLAY || kind === CHANGE_OVERLAY);
    const tile3D = map.kind === '3d' && kind >= 2 && kind <= 4;
    if (!tile2D && !tile3D) continue;
    if (!copiedCells) {
      map.cells = map.cells.slice();
      copiedCells = true;
    }
    const offset = ((y - 1) * map.width + x - 1) * 3;
    if (tile2D) setTile(map.cells, offset, kind === CHANGE_OVERLAY, value);
    else map.cells[offset + kind - 2] = value;
  }
  if (map.kind === '2d') return loadTiles(installation, map, typeof spriteIds === 'number' ? [spriteIds] : spriteIds);
  const [labBytes, palette] = await Promise.all([
    installation.entry('LABDATA', map.layoutId), installation.palette(map.paletteId),
  ]);
  const lab = parseLabyrinth(map.layoutId, labBytes);
  const floorIds = new Set<number>();
  const wallIds = new Set<number>();
  const objectIds = new Set<number>();
  for (const npc of map.npcs) {
    for (const part of lab.groups[npc.graphic - 1] ?? []) objectIds.add(part.id);
  }
  for (let i = 0; i < map.cells.length; i += 3) {
    const [contents, floor, ceiling] = map.cells.subarray(i, i + 3);
    if (floor) floorIds.add(floor);
    if (ceiling) floorIds.add(ceiling);
    if (contents >= FIRST_WALL) wallIds.add(contents);
    else if (contents) {
      // Map 123 refers to group 65 of 36; the original shows nothing there.
      for (const part of lab.groups[contents - 1] ?? []) objectIds.add(part.id);
    }
  }

  async function image(family: string, graphic: number, width: number, height: number, count: number, transposed = false) {
    const bytes = await installation.entry(family, graphic);
    const size = width * height * count;
    // 3DWALLS 37 carries one extra 128 B column; the original reads only the defined size.
    const exact = bytes.length > size && bytes.length < size + width * height ? bytes.subarray(0, size) : bytes;
    return indexedImage(exact, width, height, count, transposed, `${family} ${graphic}`);
  }

  const [floors, walls, objects] = await Promise.all([
    Promise.all([...floorIds].map(async floorId => {
      const floor = definition(lab.floors, floorId, 'Povrch');
      const texture = await image('3DFLOOR', floor.graphic, 64, 64, floor.frames);
      return [floorId, { ...texture, label: `Povrch ${floorId} · grafika ${floor.graphic}`, key: `3DFLOOR/${floor.graphic}` }] as const;
    })),
    Promise.all([...wallIds].map(async wallId => {
      const wall = definition(lab.walls, wallId - FIRST_WALL + 1, 'Stěna');
      const base = await image('3DWALLS', wall.graphic, wall.width, wall.height, wall.frames, true);
      const overlays = await Promise.all(wall.overlays.map(async overlay => ({
        ...overlay,
        texture: await image('3DOVERL', overlay.graphic, overlay.width, overlay.height, overlay.frames, true),
      })));
      const frameCount = Math.max(wall.frames, ...overlays.map(overlay => overlay.frames));
      const frames = Array.from({ length: frameCount }, (_, frame) => {
        if (!overlays.length) return base.frames[frame];
        const pixels = base.frames[frame % wall.frames].slice();
        for (const overlay of overlays) {
          const source = overlay.texture.frames[frame % overlay.frames];
          if (overlay.x + overlay.width > wall.width || overlay.y + overlay.height > wall.height) {
            throw new Error(`Překryv ${overlay.graphic} přesahuje stěnu ${wallId}.`);
          }
          for (let y = 0; y < overlay.height; y++) {
            for (let x = 0; x < overlay.width; x++) {
              const pixel = source[y * overlay.width + x];
              if (pixel || !overlay.masked) pixels[(overlay.y + y) * wall.width + overlay.x + x] = pixel;
            }
          }
        }
        return pixels;
      });
      const translucent = Boolean(wall.flags & TRANSPARENT_WALL);
      const transparentIndex = !translucent && wall.flags & MASKED_WALL ? wall.transparentIndex : undefined;
      // The same graphic may be defined with another size or see-through colour elsewhere.
      const variant = `@${wall.width}x${wall.height}${transparentIndex === undefined ? '' : `~${transparentIndex}`}`;
      return [wallId, {
        ...base, frames, label: `Stěna ${wallId} · grafika ${wall.graphic}`, translucent, transparentIndex,
        key: overlays.length ? `LABDATA${map.layoutId}/WALL${wallId}${variant}` : `3DWALLS/${wall.graphic}${variant}`,
      }] as const;
    })),
    Promise.all([...objectIds].map(async objectId => {
      const object = definition(lab.objects, objectId, 'Objekt');
      const texture = await image('3DOBJEC', object.graphic, object.width, object.height, object.frames);
      return [objectId, { ...texture, label: `Objekt ${objectId} · grafika ${object.graphic}`, transparentIndex: 0,
        key: `3DOBJEC/${object.graphic}@${object.width}x${object.height}` }] as const;
    })),
  ]);
  const background: IndexedImage | undefined = lab.background && {
    ...readSprite(await installation.entry('3DBCKGR', lab.background.graphic), `3DBCKGR ${lab.background.graphic}`),
    key: `3DBCKGR/${lab.background.graphic}`,
  };
  return {
    kind: '3d' as const, map, lab, palette, background,
    floors: new Map<number, Surface>(floors),
    walls: new Map<number, Surface>(walls),
    objects: new Map<number, Surface>(objects),
  };
}

export type World = Awaited<ReturnType<typeof loadWorld>>;
export type World3D = Extract<World, { kind: '3d' }>;

export function combatBackgroundAt(world: World, { x, y }: { x: number; y: number }) {
  const { map } = world;
  const offset = ((y - 1) * map.width + x - 1) * 3;
  const flags = world.kind === '2d' ? collision2D(world, x - 1, y - 1)
    : world.lab.walls[map.cells[offset] - FIRST_WALL]?.flags ?? world.lab.floors[map.cells[offset + 1] - 1]?.flags ?? 0;
  return (flags >>> 27) || map.combatBackground || 1;
}

export function isBlocked(world: World3D, x: number, y: number, travelMode = 0) {
  const { map, lab } = world;
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return true;
  const offset = (y * map.width + x) * 3;
  const contents = map.cells[offset];
  const floor = lab.floors[map.cells[offset + 1] - 1];
  const wall = lab.walls[contents - FIRST_WALL];
  // 3D_MOVE.C uses a separate collision bit for each travel mode.
  return Boolean(((floor?.flags ?? 0) | (wall?.flags ?? 0)) & (BLOCKS_WALKING << travelMode));
}

export function canStand(world: World3D, x: number, z: number, radius: number, travelMode = 0) {
  const { map } = world;
  for (let row = Math.floor(z - radius); row <= Math.floor(z + radius); row++) {
    for (let column = Math.floor(x - radius); column <= Math.floor(x + radius); column++) {
      if (isBlocked(world, column, row, travelMode)) return false;
    }
  }
  const column = Math.floor(x), row = Math.floor(z);
  const tile = (row * map.width + column) * 3;
  // City doors use a passable wall texture with no floor of their own.
  return Boolean(map.cells[tile + 1]) || (map.cells[tile] >= FIRST_WALL
    && Boolean(map.events.zones[row + 1]?.some(zone => zone.x === column + 1 && (zone.triggers & STEP))));
}

/** NPCS.C Check_line_of_sight: no vision-blocking wall from the NPC's square up to the party's (1-based tiles). */
export function visionClear(world: World3D, x: number, y: number, toX: number, toY: number) {
  const { map, lab } = world;
  // MAP.C Vision_blocked: walls only; outside the map counts as blocked.
  const blocked = (cx: number, cy: number) => {
    if (cx < 1 || cy < 1 || cx > map.width || cy > map.height) return true;
    const contents = map.cells[((cy - 1) * map.width + cx - 1) * 3];
    return contents >= FIRST_WALL && Boolean((lab.walls[contents - FIRST_WALL]?.flags ?? 0) & WALL_VISION_BLOCKED);
  };
  const dx = Math.abs(toX - x), dy = Math.abs(toY - y), sx = Math.sign(toX - x), sy = Math.sign(toY - y);
  const major = Math.max(dx, dy), minor = Math.min(dx, dy);
  let rest = Math.floor(major / 2);
  for (let i = 0; i < major - 1; i++) {
    if (blocked(x, y)) return false;
    rest += minor;
    if (rest > major) {
      rest -= major;
      if (dx > dy) y += sy; else x += sx;
    }
    if (dx > dy) x += sx; else y += sy;
  }
  return true;
}
