import type { GameState } from './state.ts';
import { isDifficulty, type Difficulty } from './game-settings.ts';
import { tr } from './lang.ts';
import { FORMATION_SIZE } from './party.ts';

const VERSION = 1;
const STORE = 'positions';

function integer(value: unknown, min = 0, max = 65535): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function validPacket(value: unknown, max = 65535, empty = false) {
  return record(value) && integer(value.count, empty ? 0 : 1, max) &&
    integer(value.item, empty && value.count === 0 ? 0 : 1)
    && [value.charges, value.enchantments, value.flags].every(field => field === undefined || integer(field, 0, 255));
}

function validStats(value: unknown) {
  if (value === undefined) return true;
  if (!record(value)) return false;
  const rating = (v: unknown) => record(v) && integer(v.value, -32768, 65535) && integer(v.max, 0, 65535);
  return [value.sex, value.race, value.profession, value.level, value.portrait].every(v => integer(v, 0, 255))
    && integer(value.conditions) && integer(value.training) && integer(value.experience, 0, 0xffffffff)
    && integer(value.protection, -32768, 32767) && integer(value.damage, -32768, 32767)
    && (value.attacks === undefined || integer(value.attacks, 0, 255))
    && (value.languages === undefined || integer(value.languages, 0, 255))
    && (value.bodyPicture === undefined || integer(value.bodyPicture, 0, 255))
    && (value.schools === undefined || integer(value.schools, 0, 255))
    && (value.growth === undefined || (record(value.growth) && typeof value.growth.magical === 'boolean'
      && [value.growth.levelsPerAttack, value.growth.health, value.growth.magic, value.growth.training]
        .every(v => integer(v, 0, 65535))))
    && (value.spells === undefined || (record(value.spells) && Object.entries(value.spells)
      .every(([id, strength]) => /^\d+$/.test(id) && integer(Number(id), 1, 210) && integer(strength, 0, 10000))))
    && rating(value.health) && rating(value.magic)
    && Array.isArray(value.attributes) && value.attributes.length === 9 && value.attributes.every(rating)
    && Array.isArray(value.skills) && value.skills.length === 4 && value.skills.every(rating);
}

function validChanges(value: unknown, temporary: boolean) {
  return value instanceof Map && [...value].every(([key, change]: [unknown, unknown]) =>
    record(change) && integer(change.mapId, 1)
      && integer(change.kind) && [0, 1, 2, 3, 4, 5, 6, 7, 10].includes(change.kind)
      && (change.kind === 5 || change.kind === 6
        ? integer(change.x, 0, 95) && integer(change.y, 0, 255)
        // DOS positions can carry a trigger record with no tile coordinates.
        : (change.kind === 10 && change.x === 0 && change.y === 0)
          || (integer(change.x, 1, 255) && integer(change.y, 1, 255)))
      && integer(change.value, 0, change.kind < 2 ? 4095 : change.kind <= 4 ? 255 : 65535)
      && change.temporary === temporary
      && key === `${change.mapId}:${change.x}:${change.y}:${change.kind}`);
}

function validMember(member: unknown) {
  return record(member) && integer(member.id, 1) && integer(member.spriteId, 1)
    && typeof member.name === 'string' && member.name.length > 0
    && integer(member.gold) && integer(member.rations) && Array.isArray(member.equipment)
    && member.equipment.length <= 9 && new Set(member.equipment.map(item => item?.slot)).size === member.equipment.length
    && member.equipment.every(entry => record(entry) && integer(entry.slot, 0, 8) && validPacket(entry, 255))
    && validStats(member.stats);
}

function validParty(value: unknown) {
  return value === undefined || (Array.isArray(value) && value.length > 0 && value.length <= 6
    && new Set(value.map(member => member?.id)).size === value.length && value.every(validMember));
}

function validDepartedMembers(value: unknown) {
  return value === undefined || (value instanceof Map && [...value].every(([id, entry]) =>
    record(entry) && record(entry.member) && entry.member.id === id && validMember(entry.member)
    && Array.isArray(entry.backpack) && entry.backpack.length <= 24
    && entry.backpack.every(packet => validPacket(packet, 255, true))));
}

function validState(value: unknown): value is GameState {
  if (!record(value) || !record(value.location) || !record(value.events)) return false;
  const { mapId, x, z, yaw, pitch, horizonY } = value.location;
  if (!integer(mapId, 1) || typeof x !== 'number' || x < 0 || x >= 255
    || typeof z !== 'number' || z < 0 || z >= 255 || ![x, z, yaw, pitch].every(Number.isFinite)
    || (horizonY !== undefined && !integer(horizonY, -32768, 32767))) return false;

  const { switches, disabledChains, openDoors, lootedChests, inventory, hour, npcPoses, npcEventSets,
    knownWords, dialogueHistory, disabledNpcs, counters, packets, merchantStocks, day, clockStep, campHours, backpacks,
    unlockedChests, lightSpell, chests, automaps, automapPoints, locatedSounds, mapMusic, lightState, journal, automapNotes } = value.events;
  return [switches, openDoors, lootedChests].every(set => set instanceof Set && [...set].every(id => integer(id)))
    && (value.events.specialItems === undefined || integer(value.events.specialItems, 0, 65535))
    && (unlockedChests === undefined || (unlockedChests instanceof Set && [...unlockedChests].every(id => integer(id))))
    && (automaps === undefined || (automaps instanceof Map && [...automaps].every(([id, tiles]) =>
      integer(id, 1) && tiles instanceof Uint8Array && tiles.length <= 8192)))
    && (automapPoints === undefined || (automapPoints instanceof Set && [...automapPoints].every(id => integer(id, 0, 255))))
    && (automapNotes === undefined || (automapNotes instanceof Map && [...automapNotes].every(([key, note]) =>
      typeof key === 'string' && /^\d+:\d+:\d+$/.test(key) && typeof note === 'string' && note.length <= 200)))
    && (journal === undefined || (Array.isArray(journal) && journal.length <= 200 && journal.every(entry =>
      record(entry) && typeof entry.text === 'string' && entry.text.length <= 1000
      && (entry.speaker === undefined || typeof entry.speaker === 'string')
      && (entry.day === undefined || integer(entry.day, 0, 0x7fffffff))
      && (entry.hour === undefined || integer(entry.hour, 0, 23))
      && (entry.mapId === undefined || integer(entry.mapId, 0, 65535)))))
    && disabledChains instanceof Set && [...disabledChains].every(key => typeof key === 'string' && /^\d+:\d+$/.test(key))
    && inventory instanceof Map && [...inventory].every(([id, count]) => integer(id, 1) && integer(count, 1))
    && (packets === undefined || (packets instanceof Map && [...packets].every(([id, entries]) =>
      integer(id, 1) && Array.isArray(entries) && entries.every(entry => validPacket(entry) && entry.item === id)
        && entries.reduce((sum, packet) => sum + packet.count, 0) <= (inventory.get(id) ?? 0))))
    && (merchantStocks === undefined || (merchantStocks instanceof Map && [...merchantStocks].every(([id, stock]) =>
      integer(id, 1) && Array.isArray(stock) && stock.length === 24 && stock.every(packet => validPacket(packet, 255, true)))))
    && (chests === undefined || (chests instanceof Map && [...chests].every(([id, chest]) =>
      integer(id, 1) && record(chest) && Array.isArray(chest.slots) && chest.slots.length === 24
        && chest.slots.every(packet => validPacket(packet, 255, true))
        && integer(chest.gold, 0, 65535) && integer(chest.rations, 0, 65535))))
    && (backpacks === undefined || (backpacks instanceof Map && [...backpacks].every(([id, slots]) =>
      integer(id, 1) && Array.isArray(slots) && slots.length === 24 && slots.every(packet => validPacket(packet, 255, true)))))
    && (hour === undefined || integer(hour, 0, 23))
    && (day === undefined || integer(day, 1, 0x7fffffff))
    && (clockStep === undefined || integer(clockStep, 0, 47))
    && (campHours === undefined || integer(campHours, 0, 255))
    && (mapMusic === undefined || integer(mapMusic, 0, 255))
    && (lightState === undefined || integer(lightState, 0, 3))
    && (locatedSounds === undefined || (Array.isArray(locatedSounds) && locatedSounds.length <= 64
      && locatedSounds.every(sound => record(sound) && ['sample', 'priority', 'volume', 'probability', 'frequency']
        .every(key => integer(sound[key as keyof typeof sound], 0, 65535))
        && typeof sound.x === 'number' && typeof sound.y === 'number')))
    && (lightSpell === undefined || (record(lightSpell) && integer(lightSpell.steps, 0, 32767)
      && integer(lightSpell.strength, 0, 100)))
    && (knownWords === undefined || (knownWords instanceof Set && [...knownWords].every(id => integer(id, 0, 1499))))
    && (dialogueHistory === undefined || (dialogueHistory instanceof Set
      && [...dialogueHistory].every(key => typeof key === 'string' && /^\d+:\d+:\d+:\d+$/.test(key))))
    && (disabledNpcs === undefined || (disabledNpcs instanceof Set
      && [...disabledNpcs].every(key => typeof key === 'string' && /^\d+:\d+$/.test(key))))
    && (npcPoses === undefined || (npcPoses instanceof Map && [...npcPoses].every(([key, pose]) =>
      typeof key === 'string' && /^\d+:\d+$/.test(key) && record(pose)
      && integer(pose.x, 1, 255) && integer(pose.y, 1, 255) && Number.isFinite(pose.yaw))))
    && (npcEventSets === undefined || (npcEventSets instanceof Map && [...npcEventSets].every(([key, set]) =>
      typeof key === 'string' && /^\d+:[01]$/.test(key) && integer(set))))
    && (counters === undefined || (counters instanceof Map
      && [...counters].every(([id, count]) => integer(id) && integer(count, 0, 255))))
    && (value.formation === undefined || (value.formation instanceof Map
      && [...value.formation].every(([id, cell]) => integer(id, 1) && integer(cell, 0, FORMATION_SIZE - 1))))
    && (value.temporarySpells === undefined || (value.temporarySpells instanceof Map
      && [...value.temporarySpells].every(([id, spells]) => integer(id, 1) && Array.isArray(spells) && spells.length <= 3
        && spells.every(spell => record(spell) && integer(spell.type, 0, 2)
          && integer(spell.steps, 1, 32767) && integer(spell.strength, -32768, 32767)))))
    && (value.activeMember === undefined || integer(value.activeMember, 1))
    && (value.difficulty === undefined || isDifficulty(value.difficulty))
    && validParty(value.party) && validDepartedMembers(value.departedMembers)
    && validChanges(value.permanentChanges, false)
    && validChanges(value.temporaryChanges, true);
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('albion-web', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function access<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error(tr('Uložení bylo přerušeno.', 'Saving was interrupted.')));
    });
  } finally {
    database.close();
  }
}

export const QUICK_SAVE_SLOT = 0;
export const AUTO_SAVE_SLOT = 99;
export const SAVE_SLOTS = 10;

// Installations whose saves load in each other (assets.ts Installation.edition): the Czech and the English game (lang.ts).
// They differ in texts, ITEMNAME.DAT and map 203 (a few event bytes), the rest of the game state is the same.
const EDITION_FAMILIES = [[
  '07fb120e2f0a98205f0e7bee7870d6a8036bdffb788114115be008156222ecb1', // Czech
  '3543e546cccf305929640bc3daf115e641903d34528d8c1fe4b9454c41cc029a', // English (7/29/1996)
]];

/** Whether a save of one installation loads in another. */
export function sameEdition(saved: unknown, edition: string) {
  return saved === edition || EDITION_FAMILIES.some(family => family.includes(edition) && family.includes(saved as string));
}

export interface SaveInfo { slot: number; name?: string; savedAt?: number; mapId: number; leader?: string; day?: number; hour?: number; compatible: boolean;
  difficulty?: Difficulty; storySegment?: number }

/** MAINMENU.C Save_game_state: the state with the name typed for it (MAX_SAVED_GAME_NAME_LENGTH 40). */
export async function saveGame(slot: number, edition: string, state: GameState, name?: string) {
  if (!validState(state)) throw new Error(tr('Aktuální pozici nelze uložit.', 'The current game cannot be saved.'));
  await access('readwrite', store => store.put({ version: VERSION, edition, state, savedAt: Date.now(),
    ...(name ? { name: name.slice(0, 40) } : {}) }, slot));
}

export async function listSaves(edition: string) {
  const database = await openDatabase();
  try {
    return await new Promise<SaveInfo[]>((resolve, reject) => {
      const saves: SaveInfo[] = [];
      const transaction = database.transaction(STORE, 'readonly');
      const request = transaction.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const value: unknown = cursor.value;
        if (typeof cursor.key === 'number' && record(value) && record(value.state) && record(value.state.location)) {
          const state = value.state as GameState;
          saves.push({
            slot: cursor.key, name: typeof value.name === 'string' && value.name ? value.name : undefined, savedAt: typeof value.savedAt === 'number' ? value.savedAt : undefined,
            mapId: Number(state.location?.mapId), leader: (state.party?.find(member => member.id === state.activeMember) ?? state.party?.[0])?.name,
            day: state.events.day, hour: state.events.hour, difficulty: isDifficulty(state.difficulty) ? state.difficulty : undefined,
            storySegment: typeof state.events.storySegment === 'number' ? state.events.storySegment : undefined,
            compatible: value.version === VERSION && sameEdition(value.edition, edition),
          });
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve(saves);
      transaction.onabort = () => reject(transaction.error ?? new Error(tr('Čtení uložených pozic selhalo.', 'Reading the saved games failed.')));
    });
  } finally {
    database.close();
  }
}

export async function loadGame(slot: number, edition: string): Promise<GameState> {
  const value: unknown = await access('readonly', store => store.get(slot));
  if (value === undefined) throw new Error(tr('Tato pozice je prázdná.', 'This position is empty.'));
  if (!record(value) || value.version !== VERSION) throw new Error(tr('Formát uložené pozice není podporován.', 'The format of this saved game is not supported.'));
  if (!sameEdition(value.edition, edition)) throw new Error(tr('Pozice patří k jiné instalaci Albionu.', 'This saved game belongs to a different Albion installation.'));
  if (!validState(value.state)) throw new Error(tr('Uložená pozice je poškozená.', 'The saved game is damaged.'));
  return value.state;
}

function encodeBackup(value: unknown): unknown {
  if (value instanceof Map) return { $t: 'map', v: [...value.entries()].map(([k, v]) => [encodeBackup(k), encodeBackup(v)]) };
  if (value instanceof Set) return { $t: 'set', v: [...value.values()].map(encodeBackup) };
  if (value instanceof Uint8Array) return { $t: 'u8', v: Array.from(value) };
  if (Array.isArray(value)) return value.map(encodeBackup);
  if (record(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = encodeBackup(v);
    return out;
  }
  return value;
}

function decodeBackup(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeBackup);
  if (record(value)) {
    if (value.$t === 'map' && Array.isArray(value.v)) return new Map(value.v.map((pair: unknown) => {
      const [k, v] = Array.isArray(pair) ? pair : [];
      return [decodeBackup(k), decodeBackup(v)];
    }));
    if (value.$t === 'set' && Array.isArray(value.v)) return new Set(value.v.map(decodeBackup));
    if (value.$t === 'u8' && Array.isArray(value.v)) return Uint8Array.from(value.v as number[]);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = decodeBackup(v);
    return out;
  }
  return value;
}

/** Serializes a save backup payload (usable in both browser and unit tests). */
export function serializeSaveBackup(entries: { slot: number; record: unknown }[]) {
  return JSON.stringify({ format: 'albion-web-saves', version: VERSION, exportedAt: Date.now(), entries: encodeBackup(entries) });
}

/** Parses and validates a save backup JSON string into slot/record pairs. */
export function parseSaveBackup(json: string) {
  const parsed: unknown = JSON.parse(json);
  if (!record(parsed) || parsed.format !== 'albion-web-saves' || parsed.version !== VERSION || !Array.isArray(parsed.entries)) {
    throw new Error(tr('Soubor není platná záloha pozic Albionu.', 'The file is not a valid Albion save backup.'));
  }
  const entries = decodeBackup(parsed.entries);
  if (!Array.isArray(entries)) throw new Error(tr('Poškozená záloha pozic.', 'Damaged save backup.'));
  const valid: { slot: number; record: Record<string, unknown> }[] = [];
  for (const item of entries) {
    if (!record(item) || !integer(item.slot, 0, 100) || !record(item.record)) continue;
    if (item.record.version !== VERSION || !validState(item.record.state)) continue;
    valid.push({ slot: item.slot, record: item.record });
  }
  return valid;
}

/** Exports every saved game stored in IndexedDB as a JSON backup string. */
export async function exportSavesJson() {
  const database = await openDatabase();
  try {
    const entries = await new Promise<{ slot: number; record: unknown }[]>((resolve, reject) => {
      const list: { slot: number; record: unknown }[] = [];
      const tx = database.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === 'number') list.push({ slot: cursor.key, record: cursor.value });
        cursor.continue();
      };
      tx.oncomplete = () => resolve(list);
      tx.onabort = () => reject(tx.error ?? new Error(tr('Export zálohy selhal.', 'Backup export failed.')));
    });
    return { count: entries.length, json: serializeSaveBackup(entries) };
  } finally {
    database.close();
  }
}

/** Imports validated saved games from a JSON backup string into IndexedDB. */
export async function importSavesJson(json: string) {
  const valid = parseSaveBackup(json);
  if (!valid.length) throw new Error(tr('Záloha neobsahuje žádné platné pozice.', 'The backup contains no valid saved games.'));
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const { slot, record: rec } of valid) store.put(rec, slot);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error(tr('Import zálohy selhal.', 'Backup import failed.')));
    });
    return valid.length;
  } finally {
    database.close();
  }
}
