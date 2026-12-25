import { Binary, decodeCzech, readStringTable, type Installation, type Loot } from './assets.ts';
import type { LocatedEffect, SoundEffect } from './audio.ts';
import { newEventProgress, type EventProgress } from './state.ts';
import { removePacket, setPackCount, storePacket, type ItemLocation } from './party.ts';
import type { CombatResult } from './combat.ts';
import type { ScriptLocation } from './campaign-script.ts';

const END = 0xffff;
const BLOCK_SIZE = 12;
const EXIT = 1;
const END_SEQUENCE = 4;
const DOOR = 2;
const CHEST = 3;
const TEXT = 4;
// EVENTS.H PERMANENT_TEXT_TYPE: a text for the status line.
const PERMANENT_TEXT = 6;
const SPINNER = 5;
const TRAP = 6;
const CHANGE_USED_ITEM = 7;
const CHANGE_DATA = 8;
const CHANGE_ICON = 9;
export const ENCOUNTER = 10;
const PLACE = 11;
const QUERY = 12;
const MODIFY = 13;
const ACTION = 14;
const SIGNAL = 15;
const CLONE_AUTOMAP = 16;
const SOUND = 17;
const START_DIALOGUE = 18;
const EXECUTE = 20;
const REMOVE_MEMBER = 21;
const WIPE = 23;
const PLAY_ANIMATION = 24;
const OFFSET = 25;
const PAUSE = 26;
const SIMPLE_CHEST = 27;
const SCRIPT = 29;
const SWITCH = 0;
const CHAIN_OFF = 1;
const DOOR_UNLOCKED = 2;
const CHEST_LOOTED = 3;
const NPC_OFF = 4;
const PARTY_MEMBER = 5;
const HAS_ITEM = 6;
const USED_ITEM = 7;
const KNOWN_WORD = 8;
const CHANGE_ITEM_COUNT = 19;
const NPC_TARGET = 5;
const NPC_EVENT_SET_1 = 12;
const NPC_EVENT_SET_2 = 13;
const QUERY_SUCCESS = 9;
// QUERMOD.C WAITING_QM_TYPE (MAIN.EXE 0x3cdad): true while Wait_x_hours is running.
const QUERY_WAITING = 10;
const LIGHT_STATE = 11;
const DIRECTION = 12;
const TRIGGERING_NPC = 14;
const GOLD = 15;
const RATIONS = 16;
const QUERY_RANDOM = 17;
const QUERY_TRIGGER = 20;
const CONSCIOUS = 21;
const ACTIVE_MEMBER = 26;
const DAY = 27;
const COUNTER = 28;
const MAP_NUMBER = 29;
const STEP_OF_DAY = 30;
const QUERY_CONFIRM = 31;
const VISIBLE = 33;
const QUERY_DEMO = 35;
const MAP_2D = 40;
const PARTY_X = 41;
const PARTY_Y = 42;
const QUERY_NUMBER = 43;
const EXPERIENCE = 8;
const MODIFY_HOURS = 18;
export const CHANGE_UNDERLAY = 0;
export const CHANGE_OVERLAY = 1;
export const CHANGE_NPC_MOVEMENT = 5;
export const CHANGE_NPC_GRAPHIC = 6;
export const CHANGE_ENTRY = 7;
export const CHANGE_BLOCK_REPLACE = 8;
export const CHANGE_BLOCK_MIX = 9;
export const CHANGE_TRIGGER = 10;

export const STEP = 1;
export const EXAMINE = 2;
export const MANIPULATE = 4;
export const SPEAK = 8;
export const USE_ITEM = 16;
export const MAP_INIT = 32;
export const EVERY_STEP = 64;
export const EVERY_HOUR = 128;
export const NPC_STEP = 2048;
export const TAKE = 4096;
export const SCRIPT_TRIGGER = 8192;
export type Interaction = typeof EXAMINE | typeof MANIPULATE | typeof SPEAK | typeof USE_ITEM | typeof TAKE;
export const INTERACTION_KEYS = new Map<string, Interaction>([
  ['KeyF', EXAMINE], ['KeyR', MANIPULATE], ['KeyT', SPEAK], ['KeyU', USE_ITEM], ['KeyG', TAKE],
]);

export interface Spawn {
  x: number;
  y: number;
  yaw: number;
}

export function readEventBlocks(reader: Binary, count: number) {
  return Array.from({ length: count }, () => {
    const data = reader.bytes(BLOCK_SIZE - 2);
    return { data, next: reader.u16() };
  });
}

export function readMapEvents(reader: Binary, height: number, chainCount: number, paths?: (end: number) => void) {
  if (!reader.remaining) return { zones: [], blocks: [], chains: [] };
  const zones = Array.from({ length: height + 1 }, () =>
    Array.from({ length: reader.u16() }, () => ({
      x: reader.u16(), triggers: reader.u16(), block: reader.u16(),
    })),
  );
  if (!reader.remaining) return { zones, blocks: [], chains: [] };

  const blocks = readEventBlocks(reader, reader.u16());
  if (!blocks.length) {
    paths?.(reader.offset + reader.remaining);
    return { zones, blocks, chains: [] };
  }
  // The fixed chain table follows variable NPC waypoints and, in 3D, automap data.
  if (reader.remaining < chainCount * 2) reader.fail('chybí tabulka řetězců událostí');
  const end = reader.offset + reader.remaining - chainCount * 2;
  paths?.(end);
  reader.skip(end - reader.offset);
  const chains = Array.from({ length: chainCount }, () => reader.u16());
  return { zones, blocks, chains };
}

export { readStringTable };

export function formatText(text: string) {
  return text.replace(/ *\^ */g, '\n').trim();
}

/** Text `id` of a map's texts (Installation.mapTexts) or of a raw MAPTEXT entry. */
export function readMapText(table: Uint8Array | readonly string[], id: number) {
  const text = (table instanceof Uint8Array ? readStringTable(table) : table)[id];
  if (text === undefined) throw new Error(`MAPTEXT: chybí text ${id}`);
  return formatText(text);
}

export function readEventSet(bytes: Uint8Array) {
  const reader = new Binary(bytes, 'EVNTSET');
  const chainCount = reader.u16();
  const blockCount = reader.u16();
  const chains = Array.from({ length: chainCount }, () => reader.u16());
  const blocks = readEventBlocks(reader, blockCount);
  if (reader.remaining) reader.fail('za bloky jsou další data');
  return { chains, blocks };
}

/** An event set (EVNTSET) with its texts (EVNTTXT). */
export type EventSet = ReturnType<typeof readEventSet> & { id: number; texts: string[] };
// GAME.H: the global event sets.
export const DEFAULT_EVENT_SET = 1, ITEM_EVENT_SET = 2, MAGIC_EVENT_SET = 3;
const eventSets = new WeakMap<Installation, Map<number, Promise<EventSet | undefined>>>();

/** An event set read once per installation; undefined when the archive has no such set. */
export function loadEventSet(source: Installation, id: number) {
  let sets = eventSets.get(source);
  if (!sets) eventSets.set(source, sets = new Map());
  let set = sets.get(id);
  if (!set) {
    set = Promise.all([source.entry('EVNTSET', id), source.eventTexts(id).catch(() => [] as string[])])
      .then(([bytes, texts]): EventSet => ({ id, ...readEventSet(bytes), texts }))
      .catch(() => undefined);
    sets.set(id, set);
  }
  return set;
}

export async function readDefaultSignal(source: Installation, signal: number) {
  const set = await loadEventSet(source, DEFAULT_EVENT_SET);
  if (!set) return;
  const { chains, blocks, texts } = set;
  const handler = chains.find(index => {
    const data = blocks[index]?.data;
    return data?.[0] === ACTION && data[1] === SIGNAL_ACTION && word(data, 6) === signal;
  });
  if (handler !== undefined) return { blocks, texts, start: blocks[handler].next };
}

const USE_ITEM_ACTION = 46;
// EVELOGIC.H: ITMLOGIC.C Take_item_from_character (unequip from the body, take from the backpack) and
// Put_item_in_character (equip on the body).
export const EQUIP_ITEM_ACTION = 47, UNEQUIP_ITEM_ACTION = 48, TAKE_ITEM_FROM_CHAR_ACTION = 54;
// EVELOGIC.H: MAGIC.C Cast_spell and Do_cast_combat_spell, COMBAT.C Do_combat_damage, CAMP.C Enter_camp.
export const CAST_SPELL_ACTION = 45, PART_ATTACKS_MAGIC_ACTION = 23, PART_DIES_ACTION = 14, MAKE_CAMP_ACTION = 61;
// EVELOGIC.H: the chest screen's actions (CHEST.C Take_item_from_chest, Put_item_in_chest).
export const TAKE_ITEM_FROM_CHEST_ACTION = 50, TAKE_ITEM_FROM_JUNKPILE_ACTION = 51, STORE_ITEM_IN_CHEST_ACTION = 52;
const SIGNAL_ACTION = 57;
const ANY_ACTION_TYPE = 255;
const ANY_ACTION_VALUE = 32000;
const ACTION_TRIGGER = 1 << 10;

// EVELOGIC.H: byte 2 of an ACTION event says whose action a character's set reacts to: its own or a friend's.
const ME_ACTOR = 0, FRIEND_ACTOR = 1;

/** EVELOGIC.C Search_event_set: the ACTION chain for an action, a specific one before a catch-all. With `actor`, only
 *  chains whose byte 2 has that actor bit. */
function findAction(starts: Iterable<number>, blocks: { data: Uint8Array }[], action: number, extra: number, value: number,
  actor?: number) {
  let found: number | undefined, foundData: Uint8Array | undefined;
  for (const start of starts) {
    const data = blocks[start]?.data;
    if (data?.[0] !== ACTION || data[1] !== action) continue;
    if (actor !== undefined && !(data[2] & 1 << actor)) continue;
    const candidate = word(data, 6);
    if (data[3] !== extra) {
      if (data[3] !== ANY_ACTION_TYPE) continue;
      if (candidate === ANY_ACTION_VALUE) {
        // A more specific chain found earlier wins over a catch-all.
        if (foundData && (foundData[3] !== ANY_ACTION_TYPE || word(foundData, 6) !== ANY_ACTION_VALUE)) continue;
      } else if (candidate !== value) continue;
      found = start;
      foundData = data;
    } else if (candidate === value) {
      return start;
    } else if (candidate === ANY_ACTION_VALUE) {
      found = start;
      foundData = data;
    }
  }
  return found;
}

/** EVELOGIC.C Search_event_set over ITEM_EVENT_SET (2): the chain run when an item is used from the inventory. */
export async function readItemUse(source: Installation, item: number, type: number) {
  const set = await loadEventSet(source, ITEM_EVENT_SET);
  if (!set) return;
  const { chains, blocks, texts } = set;
  const found = findAction(chains, blocks, USE_ITEM_ACTION, type, item);
  if (found !== undefined) return { blocks, texts, start: blocks[found].next };
}

type EventMap = { id: number; events: ReturnType<typeof readMapEvents> };
export type EventEffects = {
  text(id: number, speaker?: number, npcSpeaker?: boolean, raw?: string): Promise<void>;
  /** EVENTS.C Text_event PERMANENT_TEXT_TYPE (6): Set_permanent_text, the status line, without waiting. */
  permanentText?(id: number, raw?: string): void;
  number?(id?: number): Promise<number | undefined>;
  confirm?(id: number): Promise<boolean>;
  script?(id: number, position: Spawn): Promise<ScriptLocation>;
  signal?(id: number): ReturnType<typeof readDefaultSignal>;
  diagnostic?(message: string): void;
  random?(): number;
  dialogue?(id: number): Promise<ScriptLocation | void>;
  place?(service: PlaceService): Promise<boolean>;
  recruit?(id: number): Promise<boolean>;
  hasMember?(id: number, conscious?: boolean): boolean;
  activeMember?(id: number): boolean;
  activeId?(): number | undefined;
  encounter?(group: number, background: number): Promise<CombatResult | undefined>;
  cloneMap?(from: number, to: number): Promise<void>;
  equipped?(id: number): number;
  confiscate?(id: number, count: number): void;
  resource?(key: 'gold' | 'rations', delta?: number): number | undefined;
  changeCharacter?(data: Uint8Array): Promise<void>;
  item?(id: number): Promise<{ consumed: boolean }>;
  trap?(data: Uint8Array): Promise<boolean>;
  /** QUERMOD.C WAITING_QM_TYPE (MAIN.EXE 0x3cdad): true while Wait_x_hours is running. */
  waiting?(): boolean;
  /** QUERMOD.C VISIBLE: false on an always-dark map without enough light. */
  visible?(): Promise<boolean>;
  dismiss?(member: number, mode: number, returnSlot: number): Promise<boolean>;
  activate?(member: number): boolean;
  face?(direction: number): void;
  npcPose?(slot: number): Spawn | undefined;
  is2D?(): boolean;
  ending?(): Promise<void>;
  lock?(lock: Lock): Promise<LockOutcome>;
  waitHours?(hours: number): Promise<void>;
  exit(mapId: number, destination: Spawn): Promise<void>;
  change(changes: MapChange[]): Promise<void>;
  sound(effect: SoundEffect): void;
  /** MAP.C Current_map_light_state: read without a value, set with one. */
  lightState?(state?: number): number;
  /** EVENTS.C Sound_event type 0 (Set_music): the map's logical music number; 255 the map's own. */
  music?(number: number): void;
  /** EVENTS.C Sound_event type 4: a located effect on the event's square, or none to remove those there. */
  located?(effect: LocatedEffect | undefined, x: number, y: number): void;
  /** EVENTS.C Wipe_event (SCRIPT.C Wipe): 0 plain redraw, 1 wipe, 2/3 fade to black/white, 4/5 fade from black/white. */
  wipe?(type: number): Promise<void>;
  /** EVENTS.C Pause_event: so many ticks of the 60 Hz timer with the map shown, or until the player reacts if 0. */
  pause?(ticks: number): Promise<void>;
  /** EVENTS.C Play_Animation_event (MAIN.EXE 0x3b9cf): plays a FLIC animation over the map. */
  playAnimation?(animation: { id: number; repetitions: number; relative: boolean; mode: number; x: number; y: number; tile: { x: number; y: number } }): Promise<void>;
  chest(id: number, looted: boolean): Promise<Loot | ReadonlyMap<number, number> | undefined>;
  /** CHEST.C Do_Chest: the chest screen, where the party takes and leaves items itself. Without it, chest() hands over
   *  the whole contents. 'emptied' reports a junk pile left empty. */
  openChest?(chest: { id: number; junkpile: boolean; keep: boolean; text?: number; act: ActionRunner }): Promise<'emptied' | 'closed'>;
  /** The party's event sets an action looks through after the map's (EVELOGIC.C Standard_event_set_list). */
  actionSets?(): Promise<ActionSets>;
  pickup?(loot: Loot, progress: EventProgress): Promise<boolean>;
  pickupAnimation?(at: { x: number; y: number; npc?: number }): (loot: Loot) => Promise<void>;
  useEquipped?(at: ItemLocation, id: number, consume: boolean): Promise<boolean>;
  /** QUERMOD.C Change_Used_Item_event: turns one piece of the used item into `nextItemId` in the owner's backpack. */
  changeUsedItem?(nextItemId: number): Promise<boolean>;
  unlock(key: number, inventory: ReadonlyMap<number, number>, description?: number): Promise<{ consumed: boolean } | undefined>;
};

export interface PlaceService {
  type: 'train' | 'heal' | 'cure' | 'uncurse' | 'examine' | 'recharge' | 'inn' | 'merchant' | 'food' | 'learn' | 'repair';
  spellMerchant?: boolean;
  price: number;
  stock: number;
  /** Place_value: skill to train, inn recovery percentage or spell class to learn. */
  recovery: number;
  selector?: number;
  prompt?: number;
  message?: number;
}

const PLACE_TYPES = ['train', 'heal', 'cure', 'uncurse', 'examine', 'recharge', 'inn', 'merchant', 'food', 'merchant',
  undefined, 'learn', 'repair'] as const;

export function readPlace(data: Uint8Array): PlaceService | undefined {
  const type = PLACE_TYPES[data[1]];
  const text = (value: number) => value === 255 ? undefined : value;
  return type && { type, price: word(data, 6), stock: word(data, 8), recovery: data[5],
    selector: text(data[2]), prompt: text(data[3]), message: text(data[4]),
    // PLACES.H SPELL_MERCHANT_PLACE_TYPE: a merchant who sells but does not buy (INVITEMS.C).
    ...(data[1] === 9 ? { spellMerchant: true } : {}) };
}

export interface MapChange {
  mapId: number;
  x: number;
  y: number;
  kind: number;
  value: number;
  temporary: boolean;
  layers?: number;
}

/** EVELOGIC.C Event_action: the action an ACTION chain reacts to; Execute events perform or forbid it. */
type PendingAction = { execute(): Promise<boolean>; forbidden: boolean };
type EventTarget = { x: number; y: number; trigger: number; item?: number; itemSlot?: ItemLocation; npc?: number;
  action?: PendingAction };
/** Performs an action through the ACTION chains (EVELOGIC.C Perform_action): type, the item type (or another extra)
 *  and value as in the event, and the action itself, which reports whether it succeeded. */
export type ActionRunner = (type: number, extra: number, value: number, execute: () => Promise<boolean>) => Promise<boolean>;
/** The party's event sets for EVELOGIC.C Standard_event_set_list: each member in party order with his two sets
 *  (PRTCHAR) and whether he can act (Character_capable), then the item, magic and default sets. */
export type ActionSets = {
  members: { id: number; capable: boolean; sets: EventSet[] }[];
  item?: EventSet; magic?: EventSet; fallback?: EventSet;
};
/** EVELOGIC.C Event_action: the action, its acting party member (Actor_index of PARTY_ACTOR_TYPE; none for
 *  NO_ACTOR_TYPE), the map square whose chains react (the event's square in a chest or door screen, otherwise the
 *  party's) and the action's own function (Action_ptr), which reports success. */
export type ActionRequest = {
  type: number; extra: number; value: number; actor?: number; at?: { x: number; y: number };
  execute?: () => Promise<boolean>;
};

export function viewDirection(yaw: number) {
  return (Math.round(-yaw / (Math.PI / 2)) % 4 + 4) % 4;
}

export type LockOutcome = 'unlocked' | 'picked' | 'trap' | undefined;
/** text is shown when the lock screen opens; opened, a door's text after unlocking, still over the lock screen. */
export interface Lock { kind: 'door' | 'chest'; percentage: number; key: number; trap: boolean; text?: number; opened?: number }

function lockOf(data: Uint8Array): Lock {
  return { kind: data[0] === DOOR ? 'door' : 'chest', percentage: data[1], key: data[2], trap: word(data, 8) !== END,
    text: data[4] === 255 ? undefined : data[4], ...(data[0] === DOOR && data[5] !== 255 ? { opened: data[5] } : {}) };
}

export function supported(data: Uint8Array) {
  return (data[0] === TEXT && [0, 1, 2, 3, 6, 10].includes(data[1]))
    || (data[0] === EXIT && [0, 1, 2, 3, END_SEQUENCE, 5, 6, 8, 9, 10].includes(data[5]))
    || (data[0] === DOOR)
    || (data[0] === CHEST)
    || (data[0] === MODIFY && [SWITCH, CHAIN_OFF, DOOR_UNLOCKED, CHEST_LOOTED, NPC_OFF, KNOWN_WORD].includes(data[1]) && data[2] <= 2)
    || (data[0] === MODIFY && data[1] === COUNTER && [0, 3, 4, 5].includes(data[2]))
    || (data[0] === MODIFY && data[1] === PARTY_MEMBER && data[2] === 3)
    || (data[0] === MODIFY && [ACTIVE_MEMBER, LIGHT_STATE].includes(data[1]))
    || (data[0] === MODIFY && [GOLD, RATIONS].includes(data[1]) && [0, 3, 4, 5].includes(data[2]))
    || (data[0] === MODIFY && data[1] === HAS_ITEM && [0, 3, 4, 5].includes(data[2]))
    || (data[0] === CHANGE_DATA && data[1] === CHANGE_ITEM_COUNT && [0, 3, 4, 5].includes(data[2])
      && (data[3] <= 2 || data[3] === 6) && data[4] === 0)
    || (data[0] === CHANGE_DATA && [0, 1, 2, 3, 5, 7, EXPERIENCE, 9, 17, 18, 20, 21].includes(data[1])
      && (data[3] <= 2 || data[3] === 6 || data[3] === 7) && !data[4])
    || (data[0] === CHANGE_DATA && [NPC_EVENT_SET_1, NPC_EVENT_SET_2].includes(data[1])
      && data[3] === NPC_TARGET && !data[4] && data[5] > 0)
    || (data[0] === MODIFY && data[1] === MODIFY_HOURS && ((data[2] === 3 && word(data, 6) < 24) || data[2] === 4))
    || (data[0] === QUERY && [SWITCH, CHAIN_OFF, DOOR_UNLOCKED, CHEST_LOOTED, NPC_OFF, PARTY_MEMBER, HAS_ITEM, USED_ITEM, KNOWN_WORD,
      QUERY_SUCCESS, QUERY_WAITING, GOLD, RATIONS, QUERY_RANDOM, MODIFY_HOURS, QUERY_TRIGGER, CONSCIOUS,
      ACTIVE_MEMBER, COUNTER, QUERY_CONFIRM, QUERY_DEMO, QUERY_NUMBER, DIRECTION, TRIGGERING_NPC, DAY, MAP_NUMBER,
      STEP_OF_DAY, VISIBLE, MAP_2D, PARTY_X, PARTY_Y, LIGHT_STATE].includes(data[1]))
    || data[0] === CHANGE_USED_ITEM
    || (data[0] === PLACE && readPlace(data) !== undefined)
    || (data[0] === SIMPLE_CHEST && data[1] <= 2 && word(data, 8) > 0)
    || (data[0] === CHANGE_ICON && data[3] <= 3 && (
      (data[4] <= CHANGE_OVERLAY && word(data, 6) <= 0xfff)
      || (data[4] >= 2 && data[4] <= 4 && word(data, 6) <= 255)
      || ([CHANGE_BLOCK_REPLACE, CHANGE_BLOCK_MIX].includes(data[4]) && data[5] > 0 && data[5] <= 3)
      || [CHANGE_NPC_MOVEMENT, CHANGE_NPC_GRAPHIC, CHANGE_ENTRY, CHANGE_TRIGGER].includes(data[4])))
    || (data[0] === OFFSET && [1, 3].includes(data[3]))
    || (data[0] === SOUND && [0, 1, 4].includes(data[1]))
    || (data[0] === TRAP && data[3] <= 2)
    || (data[0] === SPINNER && data[1] <= 4)
    || (data[0] === REMOVE_MEMBER && data[2] <= 3)
    || [ENCOUNTER, CLONE_AUTOMAP, SCRIPT, SIGNAL, WIPE, PAUSE, ACTION, EXECUTE, PLAY_ANIMATION].includes(data[0]) || (data[0] === START_DIALOGUE && data[1] === 1);
}

export function word(data: Uint8Array, offset: number) {
  return data[offset] | data[offset + 1] << 8;
}

function signed(byte: number) {
  return byte < 128 ? byte : byte - 256;
}

export function readExit(data: Uint8Array, mapId: number, position: Spawn): ScriptLocation {
  if (!supported(data) || data[0] !== EXIT) throw new Error(`Mapa ${mapId}: nepodporovaný přechod typu ${data[5]}.`);
  return { mapId: word(data, 6) || mapId, position: {
    x: [8, 10].includes(data[5]) ? position.x + signed(data[1]) : data[1] || position.x,
    y: [9, 10].includes(data[5]) ? position.y + signed(data[2]) : data[2] || position.y,
    yaw: data[3] === 255 ? position.yaw : -data[3] * Math.PI / 2,
  } };
}

export function changeBit<T>(bits: Set<T>, key: T, operation: number) {
  if (operation === 0 || (operation === 2 && bits.has(key))) bits.delete(key);
  else bits.add(key);
}

export function compare(value: number, operation: number, expected: number) {
  switch (operation) {
    // QUERMOD.H: LT_QUERY_MODE 1, LE_QUERY_MODE 2.
    case 1: return value < expected;
    case 2: return value <= expected;
    case 3: return value === expected;
    case 4: return value >= expected;
    case 5: return value > expected;
    default: return false;
  }
}

export function changeAmount(current: number, operation: number, amount: number, max: number) {
  if (operation === 0) return 0;
  return Math.max(0, Math.min(max, operation === 3 ? amount : current + amount * (operation === 4 ? 1 : -1)));
}

export class MapEventState {
  constructor(private progress: EventProgress = newEventProgress()) {}

  find(map: EventMap, x: number, y: number, trigger: number) {
    const { zones, blocks, chains } = map.events;
    const zone = zones[y]?.find(zone => zone.x === x && (zone.triggers & trigger)
      && zone.block !== END && !this.progress.disabledChains.has(`${map.id}:${chains.indexOf(zone.block)}`));
    return zone && blocks[zone.block] ? zone.block : undefined;
  }

  /** EVELOGIC.C Get_event_triggers: the trigger modes of the square's active chains (the map pop-up menu). */
  triggersAt(map: EventMap, x: number, y: number) {
    const { zones, blocks, chains } = map.events;
    return (zones[y] ?? []).reduce((all, zone) => zone.x === x && zone.block !== END && blocks[zone.block]
      && !this.progress.disabledChains.has(`${map.id}:${chains.indexOf(zone.block)}`) ? all | zone.triggers : all, 0);
  }

  npcStart(map: EventMap, npc: { event: number; triggers: number }, trigger: number) {
    const { blocks, chains } = map.events;
    if ((npc.triggers & trigger) && blocks[npc.event]
        && !this.progress.disabledChains.has(`${map.id}:${chains.indexOf(npc.event)}`)) return npc.event;
  }

  /** EVELOGIC.C Handle_map_set: an ACTION chain on the event's square first, then among the map's global chains. */
  actionStart(map: EventMap, x: number, y: number, action: number, extra: number, value: number) {
    const { blocks, chains, zones } = map.events;
    const open = (zone: { triggers: number; block: number }) => Boolean(zone.triggers & ACTION_TRIGGER && blocks[zone.block])
      && !this.progress.disabledChains.has(`${map.id}:${chains.indexOf(zone.block)}`);
    const here = y > 0 ? zones[y]?.filter(zone => zone.x === x && open(zone)).map(zone => zone.block) ?? [] : [];
    return findAction(here, blocks, action, extra, value)
      ?? findAction(zones[0]?.filter(open).map(zone => zone.block) ?? [], blocks, action, extra, value);
  }

  /** EVELOGIC.C Perform_action and Execute_event_action over Standard_event_set_list: the map's ACTION chain, the
   *  acting member's sets (chains for his own actions), the other members' (chains for a friend's), the item and
   *  magic sets, and the default set only when nothing reacted before. Every set that has a chain runs it. An Execute
   *  event in a chain goes on through the remaining sets and then performs the action (or follows its negative branch
   *  when that fails); with byte 1 it forbids the action. After the list an action neither performed nor forbidden is
   *  performed. Returns whether it was performed successfully (ACTION_SUCCESSFUL). */
  async performAction(map: EventMap, position: Spawn, effects: EventEffects, request: ActionRequest, sets?: ActionSets) {
    const { type, extra, value, actor, execute } = request;
    const at = request.at ?? position;
    const party = sets ?? await effects.actionSets?.() ?? { members: [] };
    let executed = false, success = false, found = false, step = 0;
    const action: PendingAction = { forbidden: false, execute: () => proceed() };
    const target: EventTarget = { x: at.x, y: at.y, trigger: ACTION_TRIGGER, action };
    // Search_member_sets: without an actor the actor bit does not matter.
    const searchSets = async (list: EventSet[], flag?: number) => {
      for (const set of list) {
        const start = findAction(set.chains, set.blocks, type, extra, value, actor === undefined ? undefined : flag);
        if (start === undefined) continue;
        found = true;
        await this.run(map, set.blocks[start].next, position, effects, target, set);
        return;
      }
    };
    const acting = party.members.find(member => member.id === actor && member.capable);
    const steps: (() => Promise<unknown>)[] = [
      async () => {
        const start = this.actionStart(map, at.x, at.y, type, extra, value);
        if (start === undefined) return;
        found = true;
        await this.run(map, map.events.blocks[start].next, position, effects, target);
      },
      async () => { if (acting) await searchSets(acting.sets, ME_ACTOR); },
      ...party.members.filter(member => member !== acting && member.capable)
        .map(member => () => searchSets(member.sets, FRIEND_ACTOR)),
      () => searchSets(party.item ? [party.item] : []),
      () => searchSets(party.magic ? [party.magic] : []),
      async () => { if (!found && party.fallback) await searchSets([party.fallback]); },
    ];
    const proceed = async () => {
      while (step < steps.length && !executed) await steps[step++]();
      if (!executed) {
        executed = true;
        if (!action.forbidden && execute) success = await execute();
      }
      return success;
    };
    await proceed();
    return success;
  }

  /** EVELOGIC.C Execute_chains_in_map: every zone with the trigger, each entry with its own position. */
  globalStarts(map: EventMap, trigger: number) {
    const { blocks, chains, zones } = map.events;
    return zones.flatMap((row, y) => row.filter(zone => zone.triggers & trigger && blocks[zone.block]
      && !this.progress.disabledChains.has(`${map.id}:${chains.indexOf(zone.block)}`))
      .map(zone => ({ block: zone.block, x: zone.x, y })));
  }

  async globals(map: EventMap, trigger: number, position: () => Spawn, effects: EventEffects, isCurrent: () => boolean) {
    for (const { block, x, y } of this.globalStarts(map, trigger)) {
      if (!isCurrent()) return;
      await this.run(map, block, position(), effects, { x, y, trigger });
    }
  }

  async run(
    map: EventMap, start: number, position: Spawn, effects: EventEffects,
    target: EventTarget = { x: position.x, y: position.y, trigger: STEP },
    signalSet?: { blocks: { data: Uint8Array; next: number }[]; texts: string[] },
  ): Promise<ScriptLocation | undefined> {
    const blocks = signalSet?.blocks ?? map.events.blocks;
    let steps = 0;
    const continuations: { index: number; target: EventTarget }[] = [];
    const draft = structuredClone(this.progress);
    let { switches, disabledChains, openDoors, lootedChests, inventory } = draft;
    let success = false;
    let changes: MapChange[] = [];
    let sounds: SoundEffect[] = [];
    let enteredNumber: number | undefined;
    let alreadyAsked = false;
    const originalTarget = target;
    const takeAnimation = target.trigger === TAKE ? effects.pickupAnimation?.(target) : undefined;

    const flush = async () => {
      if (changes.length) await effects.change(changes);
      changes = [];
      Object.assign(this.progress, structuredClone(draft));
      for (const sound of sounds) effects.sound(sound);
      sounds = [];
    };
    const rebase = () => {
      Object.assign(draft, structuredClone(this.progress));
      ({ switches, disabledChains, openDoors, lootedChests, inventory } = draft);
    };
    const award = (loot: Loot) => {
      for (const packet of loot.packets) storePacket(draft, packet);
      if (loot.gold) effects.resource?.('gold', loot.gold);
      if (loot.rations) effects.resource?.('rations', loot.rations);
    };
    const animatePickup = async (loot: Loot) => {
      if (!loot.packets.some(packet => packet.item && packet.count)) return;
      const animate = (target === originalTarget ? takeAnimation : undefined)
        ?? effects.pickupAnimation?.(target.x && target.y ? target : position);
      if (!animate) return;
      await flush();
      await animate(loot);
      rebase();
    };
    const adjustItems = async (id: number, operation: number, amount: number, checkCapacity = false) => {
      const inPack = inventory.get(id) ?? 0;
      const equipped = effects.equipped?.(id) ?? 0;
      const delta = changeAmount(inPack + equipped, operation, amount, 65535) - inPack - equipped;
      if (checkCapacity && delta > 0 && effects.pickup
          && !await effects.pickup({ packets: [{ item: id, count: delta }], gold: 0, rations: 0 }, draft)) return false;
      setPackCount(draft, id, Math.max(0, inPack + delta));
      if (inPack + delta < 0) effects.confiscate?.(id, -(inPack + delta));
      if (delta > 0 && target.trigger === TAKE) await animatePickup({ packets: [{ item: id, count: delta }], gold: 0, rations: 0 });
      return true;
    };

    for (let index = start;;) {
      if (index === END) {
        const resume = continuations.pop();
        if (!resume) break;
        ({ index, target } = resume);
        continue;
      }
      const block = blocks[index];
      const blockIndex = index;
      // Allow legitimate random-retry loops (e.g. map 200 mosquitoes jumping 111 -> 93) while still guarding true cycles.
      if (!block || ++steps > 4096) throw new Error(`Neplatný řetězec událostí v mapě ${map.id}.`);
      const { data, next } = block;
      if (!supported(data)) {
        effects.diagnostic?.(`Mapa ${map.id}, událost ${index} (${target.x}, ${target.y}): nepodporovaný příkaz ${data[0]}/${data[1]}.`);
        index = END;
        continue;
      }
      const argument = word(data, 6);
      const targetMap = argument || map.id;
      const chainKey = `${targetMap}:${data[3]}`;
      index = next;
      switch (data[0]) {
        case TEXT:
          if (data[1] === PERMANENT_TEXT && effects.permanentText) {
            const id = word(data, 5);
            effects.permanentText(id, signalSet ? formatText(signalSet.texts[id] ?? '') : undefined);
            break;
          }
          await flush();
          if (!signalSet && blocks[next]?.data[0] === QUERY && blocks[next]?.data[1] === QUERY_NUMBER
              && effects.number) {
            enteredNumber = await effects.number(word(data, 5));
            alreadyAsked = true;
          } else {
            const id = word(data, 5);
            const speaker = [2, 3].includes(data[1]) ? data[4] : data[1] === 10 ? effects.activeId?.() : undefined;
            await effects.text(id, speaker, data[1] === 3, signalSet ? formatText(signalSet.texts[id] ?? '') : undefined);
          }
          break;
        case EXIT: {
          await flush();
          if (data[5] === END_SEQUENCE) {
            await effects.ending?.();
            return;
          }
          const destination = readExit(data, map.id, position);
          await effects.exit(destination.mapId, destination.position);
          rebase();
          // EVENTS.C Map_Exit_event: only leaving the map breaks a map event chain; a same-map jump (such as being
          // pushed back from a closed shop door) continues with its follow-up blocks (wipe, sound, text).
          if (destination.mapId !== map.id && !signalSet) return destination;
          position = destination.position;
          break;
        }
        case DOOR: {
          if ((argument !== END && openDoors.has(argument)) || !data[1]) {
            success = true;
            break;
          }
          if (effects.lock) {
            await flush();
            const outcome = await effects.lock(lockOf(data));
            rebase();
            success = outcome === 'unlocked' || outcome === 'picked';
            if (outcome === 'trap') index = word(data, 8);
            // DOOR.C Door_MainLoop shows the opening text itself, over the door screen.
            if (success && argument !== END) openDoors.add(argument);
            break;
          }
          const key = data[2];
          const count = inventory.get(key) ?? 0;
          const result = await effects.unlock(key, inventory, data[4] === 255 ? undefined : data[4]);
          success = Boolean(result && count);
          if (result && count) {
            if (result.consumed) setPackCount(draft, key, count - 1);
            if (argument !== END) openDoors.add(argument);
            if (data[5] !== 255) await effects.text(data[5]);
          }
          break;
        }
        case CHEST: {
          await flush();
          success = false;
          const looted = lootedChests.has(argument);
          let unlocked = false;
          if (data[1] && !looted && !draft.unlockedChests?.has(argument) && effects.lock) {
            const outcome = await effects.lock(lockOf(data));
            rebase();
            if (outcome === 'trap') index = word(data, 8);
            if (outcome !== 'unlocked' && outcome !== 'picked') break;
            (draft.unlockedChests ??= new Set()).add(argument);
            unlocked = true;
            await flush();
          }
          if (effects.openChest) {
            // Byte 3 marks a junk pile (bit 0) and a chest whose contents are not kept (bit 1); byte 5 is the text
            // shown over the open chest each time.
            // EVELOGIC.C Handle_map_set: actions in the chest screen look for chains on the chest's square.
            const at = { x: target.x, y: target.y };
            const result = await effects.openChest({ id: argument, junkpile: Boolean(data[3] & 1), keep: !(data[3] & 2),
              text: data[5] === 255 ? undefined : data[5],
              act: (type, extra, value, execute) => this.performAction(map, position, effects,
                { type, extra, value, execute, at, actor: effects.activeId?.() }) });
            rebase();
            // EVENTS.C Chest_event: unlocking sets the chest's bit and success; so does emptying a junk pile.
            if (unlocked) lootedChests.add(argument);
            success = unlocked || result === 'emptied';
            break;
          }
          if (data[5] !== 255 && !looted) await effects.text(data[5]);
          const items = await effects.chest(argument, lootedChests.has(argument));
          if (items && !lootedChests.has(argument)) {
            const loot: Loot = 'packets' in items ? items
              : { packets: [...items].map(([item, count]) => ({ item, count })), gold: 0, rations: 0 };
            if (loot.packets.length || loot.gold || loot.rations) {
              award(loot);
              lootedChests.add(argument);
              success = true;
              await animatePickup(loot);
            }
          }
          break;
        }
        case SIMPLE_CHEST: {
          const count = word(data, 8);
          const loot = { packets: data[1] === 0 && argument ? [{ item: argument, count }] : [],
            gold: data[1] === 1 ? count : 0, rations: data[1] === 2 ? count : 0 };
          await flush();
          success = Boolean(await effects.pickup?.(loot, draft));
          if (success) {
            award(loot);
            await animatePickup(loot);
          }
          break;
        }
        case PLACE:
          await flush();
          success = Boolean(await effects.place?.(readPlace(data)!));
          rebase();
          break;
        case ENCOUNTER: {
          await flush();
          const outcome = await effects.encounter?.(argument, word(data, 8));
          rebase();
          if (outcome === 'defeat') return;
          // EVENTS.C Encounter_event: a won fight and one a tactic ended (COMBAT_ENDED) both succeed.
          success = outcome === 'victory' || outcome === 'ended';
          break;
        }
        case CLONE_AUTOMAP: {
          const to = word(data, 8);
          if (!argument || !to || to === argument) break;
          if (draft.automaps) {
            const explored = draft.automaps.get(argument);
            if (explored) draft.automaps.set(to, explored.slice());
            else draft.automaps.delete(to);
          }
          for (const keys of [draft.disabledChains, draft.disabledNpcs]) {
            if (!keys) continue;
            const prefix = `${argument}:`;
            const inherited = [...keys].filter(key => key.startsWith(prefix));
            for (const key of keys) if (key.startsWith(`${to}:`)) keys.delete(key);
            for (const key of inherited) keys.add(`${to}:${key.slice(prefix.length)}`);
          }
          await flush();
          await effects.cloneMap?.(argument, to);
          break;
        }
        case WIPE:
        case PAUSE:
          // Both show the map as it now is, so changes made so far appear before the transition or the wait.
          await flush();
          if (data[0] === WIPE) await effects.wipe?.(data[1]);
          else await effects.pause?.(data[1]);
          rebase();
          break;
        case PLAY_ANIMATION: {
          // EVENTS.C Play_Animation_event (MAIN.EXE 0x3b9cf): Byte_1 = FLIC nr, Byte_2 = repetitions,
          // Byte_3 & 2 = relative to event/party tile on 2D map, Byte_4 = mode, Word_6/8 = signed X/Y.
          await flush();
          const sx = (data[6] | data[7] << 8) << 16 >> 16;
          const sy = (data[8] | data[9] << 8) << 16 >> 16;
          await effects.playAnimation?.({
            id: data[1],
            repetitions: data[2] || 1,
            relative: Boolean(data[3] & 2),
            mode: data[4],
            x: sx,
            y: sy,
            tile: { x: target.x || Math.round(position.x), y: target.y || Math.round(position.y) },
          });
          rebase();
          break;
        }
        case SCRIPT: {
          await flush();
          if (!effects.script) {
            effects.diagnostic?.(`Mapa ${map.id}, scénář ${argument}: chybí přehrávač.`);
            return;
          }
          const location = await effects.script(argument, position);
          if (location.mapId !== map.id) return location;
          position = location.position;
          rebase();
          break;
        }
        case EXECUTE: {
          // EVENTS.C Execute_event: byte 1 forbids the pending action, otherwise it is performed now; one that fails
          // continues at word 8.
          const action = target.action;
          if (!action) break;
          action.forbidden = Boolean(data[1]);
          if (action.forbidden) break;
          await flush();
          const performed = await action.execute();
          rebase();
          if (!performed) index = word(data, 8);
          break;
        }
        case SIGNAL: {
          // EVENTS.C Signal_event: the map's own handler first, then the default event set.
          const own = signalSet ? undefined : this.actionStart(map, target.x, target.y, SIGNAL_ACTION, 0, data[1]);
          if (own !== undefined) {
            await flush();
            const destination = await this.run(map, blocks[own].next, position, effects, target);
            if (destination) return destination;
            rebase();
            break;
          }
          if (signalSet || !effects.signal) {
            effects.diagnostic?.(`Mapa ${map.id}, událost ${blockIndex}: neobsloužený signál ${data[1]}.`);
            break;
          }
          const set = await effects.signal(data[1]);
          if (!set) break;
          await flush();
          const destination = await this.run(map, set.start, position, effects, target, set);
          if (destination) return destination;
          rebase();
          break;
        }
        case SPINNER:
          effects.face?.(data[1] === 4
            ? (viewDirection(position.yaw) + 1 + Math.floor((effects.random?.() ?? Math.random()) * 3)) % 4 : data[1]);
          break;
        case TRAP:
          await flush();
          success = Boolean(await effects.trap?.(data));
          rebase();
          break;
        case REMOVE_MEMBER:
          await flush();
          success = Boolean(await effects.dismiss?.(data[1], data[2], argument));
          rebase();
          break;
        case MODIFY:
          if (data[1] === SWITCH) changeBit(switches, argument, data[2]);
          else if (data[1] === ACTIVE_MEMBER) success = Boolean(effects.activate?.(argument));
          // QUERMOD.C Modify_event: Current_map_light_state = Number (0 always light, 1 always dark, 2 changing).
          else if (data[1] === LIGHT_STATE) { effects.lightState?.(argument); success = true; }
          else if (data[1] === DOOR_UNLOCKED) changeBit(openDoors, argument, data[2]);
          else if (data[1] === CHEST_LOOTED) changeBit(lootedChests, argument, data[2]);
          else if (data[1] === MODIFY_HOURS && data[2] === 4) {
            await flush();
            await effects.waitHours?.(argument);
            rebase();
          } else if (data[1] === MODIFY_HOURS) {
            draft.hour = argument;
            draft.clockStep = 0;
          } else if (data[1] === PARTY_MEMBER) {
            await flush();
            success = Boolean(await effects.recruit?.(argument));
            rebase();
          } else if (data[1] === GOLD || data[1] === RATIONS) {
            const key = data[1] === GOLD ? 'gold' : 'rations';
            const total = effects.resource?.(key) ?? 0;
            success = effects.resource?.(key, changeAmount(total, data[2], argument, 6 * 32767) - total) !== undefined;
          }
          else if (data[1] === NPC_OFF) changeBit(draft.disabledNpcs ??= new Set(), chainKey, data[2]);
          else if (data[1] === KNOWN_WORD) {
            if (argument < 1500) changeBit(draft.knownWords ??= new Set(), argument, data[2]);
          }
          else if (data[1] === COUNTER) {
            const counters = draft.counters ??= new Map();
            counters.set(argument, changeAmount(counters.get(argument) ?? 0, data[2], data[3], 255));
          } else if (data[1] === HAS_ITEM) {
            success = await adjustItems(argument, data[2], data[3], true);
          }
          else changeBit(disabledChains, chainKey, data[2]);
          break;
        case CHANGE_DATA: {
          // QUERMOD.C Do_datachange sets the success flag; Modify_carried_items clears it and changes nothing when
          // the change is impossible (Is_modify_possible: fewer items than taken, more than the maximum).
          success = true;
          if (data[1] === CHANGE_ITEM_COUNT) {
            const amount = word(data, 8);
            const carried = (inventory.get(argument) ?? 0) + (effects.equipped?.(argument) ?? 0);
            if ((data[2] === 5 && carried < amount) || (data[2] === 4 && carried + amount > 65535)
              || (data[2] === 3 && amount > 65535)) success = false;
            else await adjustItems(argument, data[2], amount);
          }
          else if (data[1] === NPC_EVENT_SET_1 || data[1] === NPC_EVENT_SET_2) {
            const slot = data[1] - NPC_EVENT_SET_1;
            (draft.npcEventSets ??= new Map()).set(`${data[5]}:${slot}`, word(data, 8));
          }
          else await effects.changeCharacter?.(data);
          break;
        }
        case QUERY: {
          let result = false;
          const pose = (data[1] === DIRECTION || data[1] === PARTY_X || data[1] === PARTY_Y)
            ? data[3] === 255 ? position : effects.npcPose?.(data[3]) : undefined;
          switch (data[1]) {
            case QUERY_TRIGGER: result = target.trigger === 2 ** argument; break;
            case TRIGGERING_NPC: result = target.npc === argument; break;
            case DIRECTION: result = pose !== undefined && compare(viewDirection(pose.yaw), data[2], argument); break;
            case PARTY_X: result = pose !== undefined && compare(Math.round(pose.x), data[2], argument); break;
            case PARTY_Y: result = pose !== undefined && compare(Math.round(pose.y), data[2], argument); break;
            case DAY: result = compare((draft.day ?? 1) % (data[3] || Infinity), data[2], argument); break;
            case LIGHT_STATE: result = compare(effects.lightState?.() ?? 0, data[2], argument); break;
            case MAP_NUMBER: result = compare(map.id, data[2], argument); break;
            case STEP_OF_DAY: result = compare((draft.hour ?? 0) * 48 + (draft.clockStep ?? 0), data[2], argument); break;
            case VISIBLE: result = await effects.visible?.() ?? true; break;
            case MAP_2D: result = effects.is2D?.() ?? false; break;
            case QUERY_SUCCESS: result = success; break;
            case QUERY_WAITING: result = effects.waiting?.() ?? false; break;
            case QUERY_DEMO: result = false; break;
            case SWITCH: result = switches.has(argument); break;
            case DOOR_UNLOCKED: result = openDoors.has(argument); break;
            case CHEST_LOOTED: result = lootedChests.has(argument); break;
            case CHAIN_OFF: result = disabledChains.has(chainKey); break;
            case NPC_OFF: result = draft.disabledNpcs?.has(chainKey) ?? false; break;
            case PARTY_MEMBER: result = effects.hasMember?.(argument) ?? false; break;
            case CONSCIOUS: result = effects.hasMember?.(argument, true) ?? false; break;
            case ACTIVE_MEMBER: result = effects.activeMember?.(argument) ?? false; break;
            case KNOWN_WORD: result = draft.knownWords?.has(argument) ?? false; break;
            case HAS_ITEM: result = compare((inventory.get(argument) ?? 0) + (effects.equipped?.(argument) ?? 0), data[2], data[3]); break;
            case GOLD: case RATIONS:
              result = compare(effects.resource?.(data[1] === GOLD ? 'gold' : 'rations') ?? 0, data[2], argument);
              break;
            case QUERY_RANDOM: result = compare(Math.floor((effects.random?.() ?? Math.random()) * 100), data[2], argument); break;
            case MODIFY_HOURS: result = compare((draft.hour ?? 0) % (data[3] || 24), data[2], argument); break;
            case COUNTER: result = compare(draft.counters?.get(argument) ?? 0, data[2], data[3]); break;
            case QUERY_CONFIRM:
              await flush();
              result = Boolean(await effects.confirm?.(argument));
              break;
            case USED_ITEM: {
              const count = inventory.get(argument) ?? 0;
              if (target.trigger !== USE_ITEM || target.item !== argument) break;
              const consume = Boolean((await effects.item?.(argument))?.consumed);
              const at = target.itemSlot;
              if (at?.body) {
                result = Boolean(await effects.useEquipped?.(at, argument, consume));
              } else if (at) {
                const pack = draft.backpacks?.get(at.member);
                const packet = pack?.[at.slot];
                result = Boolean(packet && packet.item === argument && packet.count);
                if (result && consume && pack && packet) {
                  result = removePacket(draft, { ...packet, count: 1 });
                  if (result) pack[at.slot] = packet.count > 1 ? { ...packet, count: packet.count - 1 } : { item: 0, count: 0 };
                }
              } else {
                result = count > 0;
                if (result && consume) setPackCount(draft, argument, count - 1);
              }
              break;
            }
            case QUERY_NUMBER: {
              if (!alreadyAsked) {
                await flush();
                enteredNumber = await effects.number?.();
              }
              alreadyAsked = false;
              if (enteredNumber === undefined) return;
              result = compare(enteredNumber, data[2], argument);
              break;
            }
          }
          if (!result) index = word(data, 8);
          break;
        }
        case CHANGE_USED_ITEM:
          // QUERMOD.C Change_Used_Item_event: the item just used turns into the one in word 6.
          success = false;
          if (effects.changeUsedItem) {
            await flush();
            success = await effects.changeUsedItem(argument);
            rebase();
          } else if (target.trigger === USE_ITEM && target.item) {
            await adjustItems(target.item, 5, 1);
            success = await adjustItems(argument, 4, 1, true) !== false;
          }
          break;
        case CHANGE_ICON:
          changes.push({
            mapId: word(data, 8) || map.id,
            x: data[3] & 1 ? target.x + signed(data[1]) : data[1],
            y: data[3] & 1 ? target.y + signed(data[2]) : data[2],
            kind: data[4],
            value: data[4] === CHANGE_ENTRY ? map.events.chains[argument] ?? END : argument,
            temporary: Boolean(data[3] & 2),
            ...([CHANGE_BLOCK_REPLACE, CHANGE_BLOCK_MIX].includes(data[4]) ? { layers: data[5] } : {}),
          });
          break;
        case OFFSET: {
          const x = target.x + signed(data[1]);
          const y = target.y + signed(data[2]);
          const redirected = this.find(map, x, y, target.trigger);
          if (redirected === undefined) break;
          continuations.push({ index, target });
          target = { ...target, x, y };
          index = redirected;
          break;
        }
        case SOUND:
          // Byte 2 the number, then priority, volume, variability (probability for located effects), word 6 frequency.
          if (data[1] === 1) sounds.push({ sample: data[2], volume: data[4], variability: data[5], frequency: argument });
          else if (data[1] === 0) effects.music?.(data[2]);
          else if (data[1] === 4) effects.located?.(data[2] ? { sample: data[2], priority: data[3], volume: data[4],
            probability: data[5], frequency: argument } : undefined, target.x, target.y);
          break;
        case START_DIALOGUE: {
          await flush();
          const location = await effects.dialogue?.(argument);
          if (location && location.mapId !== map.id) return location;
          if (location) position = location.position;
          // The conversation can set quest flags used by the remainder of the map chain.
          rebase();
          break;
        }
      }
    }
    await flush();
  }
}
