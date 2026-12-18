// Read-only description of map events for the map browser (maps/). The game itself runs them in events.ts.
import { word } from './events.ts';
import type { MapData } from './map.ts';

const END = 0xffff;
// EVENTS.H event types.
const EXIT = 1, DOOR = 2, CHEST = 3, TEXT = 4, SPINNER = 5, TRAP = 6, CHANGE_DATA = 8, CHANGE_ICON = 9,
  ENCOUNTER = 10, PLACE = 11, QUERY = 12, MODIFY = 13, ACTION = 14, SIGNAL = 15, CLONE_AUTOMAP = 16, SOUND = 17,
  START_DIALOGUE = 18, EXECUTE = 20, REMOVE_MEMBER = 21, WIPE = 23, PLAY_ANIMATION = 24, OFFSET = 25, PAUSE = 26,
  SIMPLE_CHEST = 27, SCRIPT = 29;
const END_SEQUENCE = 4;
const RELATIVE_EXITS = [8, 9, 10];

export type Block = { data: Uint8Array; next: number };

const TRIGGERS: [number, string][] = [
  [1, 'krok'], [2, 'prohlédnout'], [4, 'manipulovat'], [8, 'mluvit'], [16, 'použít předmět'],
  [32, 'vstup na mapu'], [64, 'každý krok hodin'], [128, 'každou hodinu'], [1024, 'akce'],
  [2048, 'krok NPC'], [4096, 'vzít'], [8192, 'scénář'],
];

export function triggerNames(mask: number) {
  const names = TRIGGERS.filter(([bit]) => mask & bit).map(([, name]) => name);
  const known = TRIGGERS.reduce((all, [bit]) => all | bit, 0);
  if (mask & ~known) names.push(`0x${(mask & ~known).toString(16)}`);
  return names;
}

const QUERIES = new Map([
  [0, 'přepínač'], [1, 'vypnutý řetězec'], [2, 'odemčené dveře'], [3, 'vybraná truhla'], [4, 'vypnuté NPC'],
  [5, 'člen družiny'], [6, 'má předmět'], [7, 'použitý předmět'], [8, 'známé slovo'], [9, 'úspěch'], [10, 'ladění'],
  [11, 'světlo'], [12, 'směr pohledu'], [14, 'spouštějící NPC'], [15, 'zlato'], [16, 'jídlo'], [17, 'náhoda'],
  [18, 'hodina'], [20, 'spouštěč'], [21, 'při vědomí'], [26, 'aktivní člen'], [27, 'den'], [28, 'počítadlo'],
  [29, 'číslo mapy'], [30, 'krok dne'], [31, 'potvrzení'], [33, 'viditelnost'], [35, 'demo'], [40, '2D mapa'],
  [41, 'pozice X'], [42, 'pozice Y'], [43, 'zadané číslo'],
]);
const MODIFIES = new Map([
  [0, 'přepínač'], [1, 'vypnutí řetězce'], [2, 'odemčení dveří'], [3, 'vybrání truhly'], [4, 'vypnutí NPC'],
  [5, 'člen družiny'], [6, 'předmět'], [8, 'známé slovo'], [11, 'světlo'], [15, 'zlato'], [16, 'jídlo'],
  [18, 'čas'], [26, 'aktivní člen'], [28, 'počítadlo'],
]);
const ICON_CHANGES = ['podklad', 'překryv', 'stěna/objekt', 'podlaha', 'strop', 'pohyb NPC', 'grafika NPC',
  'událost', 'blok', 'blok (mix)', 'spouštěč'];

function signed(byte: number) {
  return byte < 128 ? byte : byte - 256;
}

/** Every block reachable from a chain start, both branches of queries and lock traps included. */
export function chainBlocks(blocks: Block[], start: number, limit = 200) {
  const order: number[] = [];
  const seen = new Set<number>();
  const queue = [start];
  while (queue.length && order.length < limit) {
    const index = queue.shift()!;
    if (index === END || seen.has(index) || !blocks[index]) continue;
    seen.add(index);
    order.push(index);
    const { data, next } = blocks[index];
    if (data[0] === EXIT) continue;
    queue.push(next);
    if (data[0] === QUERY || ((data[0] === DOOR || data[0] === CHEST) && word(data, 8) !== END)) queue.push(word(data, 8));
  }
  return order;
}

export interface ExitTarget { mapId: number; x?: number; y?: number; relative?: [number, number]; end?: boolean }

export function exitTarget(data: Uint8Array, mapId: number): ExitTarget | undefined {
  if (data[0] !== EXIT) return;
  if (data[5] === END_SEQUENCE) return { mapId, end: true };
  const target = word(data, 6) || mapId;
  if (RELATIVE_EXITS.includes(data[5])) {
    return { mapId: target, relative: [data[5] === 9 ? 0 : signed(data[1]), data[5] === 8 ? 0 : signed(data[2])] };
  }
  return { mapId: target, x: data[1] || undefined, y: data[2] || undefined };
}

export function describeBlock(data: Uint8Array, mapId: number, texts?: string[]) {
  const argument = word(data, 6);
  const lock = () => data[1] ? `zámek ${data[1]} %${data[2] ? `, klíč ${data[2]}` : ''}` : 'bez zámku';
  switch (data[0]) {
    case EXIT: {
      const exit = exitTarget(data, mapId)!;
      if (exit.end) return 'Konec hry';
      if (exit.relative) return `Posun o (${exit.relative.join(', ')})${exit.mapId !== mapId ? ` na mapě ${exit.mapId}` : ''}`;
      const at = exit.x || exit.y ? ` (${exit.x ?? '–'}, ${exit.y ?? '–'})` : '';
      return exit.mapId === mapId ? `Přesun na${at}` : `Přechod na mapu ${exit.mapId}${at}`;
    }
    case DOOR: return `Dveře${argument !== END ? ` ${argument}` : ''} · ${lock()}`;
    case CHEST: return `Truhla ${argument} · ${lock()}`;
    case TEXT: {
      const id = word(data, 5);
      const text = texts?.[id];
      return `Text ${id}${text ? `: „${text}“` : ''}`;
    }
    case SPINNER: return 'Otočení družiny';
    case TRAP: return 'Past';
    case CHANGE_DATA: return `Změna vlastností (${data[1]})`;
    case CHANGE_ICON: {
      const target = word(data, 8);
      const at = data[3] & 1 ? `posun (${signed(data[1])}, ${signed(data[2])})` : `(${data[1]}, ${data[2]})`;
      return `Změna mapy${target && target !== mapId ? ` ${target}` : ''}: ${ICON_CHANGES[data[4]] ?? data[4]} ${at} → ${argument}`
        + (data[3] & 2 ? ' · dočasně' : '');
    }
    case ENCOUNTER: return `Souboj se skupinou ${argument}`;
    case PLACE: return 'Místo (obchod nebo služba)';
    case QUERY: return `Podmínka: ${QUERIES.get(data[1]) ?? data[1]} ${argument}`;
    case MODIFY: return `Nastavení: ${MODIFIES.get(data[1]) ?? data[1]} ${argument}`;
    case ACTION: return `Akce ${data[1]}`;
    case SIGNAL: return `Signál ${data[1]}`;
    case CLONE_AUTOMAP: return `Kopie automapy ${argument} → ${word(data, 8)}`;
    case SOUND: return 'Zvuk';
    case START_DIALOGUE: return 'Rozhovor';
    case EXECUTE: return 'Spuštění události';
    case REMOVE_MEMBER: return 'Odchod člena družiny';
    case WIPE: return 'Prolínačka';
    case PLAY_ANIMATION: return 'Animace';
    case OFFSET: return 'Posun pohledu';
    case PAUSE: return 'Pauza';
    case SIMPLE_CHEST: {
      const count = word(data, 8);
      return data[1] === 1 ? `Zlato ${count}` : data[1] === 2 ? `Jídlo ${count}` : `Předmět ${argument} × ${count}`;
    }
    case SCRIPT: return `Scénář ${argument}`;
    default: return `Příkaz ${data[0]}/${data[1]}`;
  }
}

export type EventKind = 'exit' | 'end' | 'encounter' | 'chest' | 'door' | 'script' | 'talk' | 'text' | 'other';

export const EVENT_KINDS: Record<EventKind, string> = {
  exit: 'přechod', end: 'konec hry', encounter: 'souboj', chest: 'truhla nebo předmět', door: 'dveře',
  script: 'scénář', talk: 'rozhovor nebo místo', text: 'text', other: 'jiná událost',
};

/** The most telling kind of a chain, for the marker on the map. */
export function chainKind(blocks: Block[], start: number): { kind: EventKind; exit?: ExitTarget } {
  const types = chainBlocks(blocks, start).map(index => blocks[index].data);
  const exit = types.find(data => data[0] === EXIT);
  if (exit) return exit[5] === END_SEQUENCE ? { kind: 'end' } : { kind: 'exit', exit: exitTarget(exit, 0) };
  const has = (...kinds: number[]) => types.some(data => kinds.includes(data[0]));
  if (has(ENCOUNTER)) return { kind: 'encounter' };
  if (has(CHEST, SIMPLE_CHEST)) return { kind: 'chest' };
  if (has(DOOR)) return { kind: 'door' };
  if (has(SCRIPT)) return { kind: 'script' };
  if (has(START_DIALOGUE, PLACE)) return { kind: 'talk' };
  if (has(TEXT)) return { kind: 'text' };
  return { kind: 'other' };
}

export interface Entrance { from: string; fromMap?: number; x: number; y: number }

/** Exits into other maps: map → where parties arrive and from where. An exit that keeps the party's square (target
 *  0) arrives where its chain runs, e.g. map 122 swaps to 164 at Argim's structure. */
export function collectEntrances(entrances: Map<number, Entrance[]>, blocks: Block[], from: string, fromMap?: number,
  zones?: { x: number; block: number }[][]) {
  const add = (target: number, x: number, y: number) => {
    const list = entrances.get(target) ?? [];
    if (!list.some(entry => entry.from === from && entry.x === x && entry.y === y)) list.push({ from, fromMap, x, y });
    entrances.set(target, list);
  };
  const into = (data: Uint8Array) => data[0] === EXIT && data[5] !== END_SEQUENCE && !RELATIVE_EXITS.includes(data[5])
    && word(data, 6) !== 0 && word(data, 6) !== fromMap ? word(data, 6) : undefined;
  for (const { data } of blocks) {
    const target = into(data);
    if (target && data[1] && data[2]) add(target, data[1], data[2]);
  }
  zones?.forEach((row, y) => {
    if (!y) return;
    for (const zone of row) {
      for (const index of chainBlocks(blocks, zone.block)) {
        const data = blocks[index].data;
        const target = into(data);
        if (target && (!data[1] || !data[2])) add(target, data[1] || zone.x, data[2] || y);
      }
    }
  });
}

export interface MapExit {
  /** Where the chain starts: a square, an NPC (slot from 1) or the whole map (x = y = 0). */
  x: number;
  y: number;
  npc?: number;
  triggers: number;
  target: number;
  /** Where the party arrives; an exit that keeps the square arrives where its chain runs (unknown for map-wide
   *  chains, whose square is wherever the party stands). */
  arrival?: { x: number; y: number };
}

/** Every exit into another map, from squares, NPC chains and map-wide chains (the story page). */
export function mapExits(map: Pick<MapData, 'id' | 'events' | 'npcs'>, npcPosition?: (npc: MapData['npcs'][number]) => { x: number; y: number } | undefined) {
  const { blocks } = map.events;
  const exits: MapExit[] = [];
  const add = (start: number, x: number, y: number, triggers: number, npc?: number) => {
    for (const index of chainBlocks(blocks, start)) {
      const exit = exitTarget(blocks[index].data, map.id);
      if (!exit || exit.end || exit.relative || exit.mapId === map.id) continue;
      if (exits.some(other => other.x === x && other.y === y && other.target === exit.mapId && other.npc === npc)) continue;
      const arrival = { x: exit.x ?? x, y: exit.y ?? y };
      exits.push({ x, y, npc, triggers, target: exit.mapId, arrival: arrival.x && arrival.y ? arrival : undefined });
    }
  };
  map.events.zones.forEach((row, y) => {
    for (const zone of row) if (blocks[zone.block]) add(zone.block, zone.x, y, zone.triggers);
  });
  for (const npc of map.npcs) {
    if (!blocks[npc.event] || !npc.triggers) continue;
    const at = npcPosition?.(npc);
    add(npc.event, Math.round(at?.x ?? 0), Math.round(at?.y ?? 0), npc.triggers, npc.slot + 1);
  }
  return exits;
}

export function mapKindLabel(map: Pick<MapData, 'kind' | 'width' | 'height'>) {
  return `${map.kind.toUpperCase()} · ${map.width} × ${map.height}`;
}

export const NPC_TYPES = ['člen družiny', 'postava', 'nestvůra', 'objekt'];
