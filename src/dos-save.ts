import { Binary, decodeCzech, readItemPacket, type Installation, type ItemPacket } from './assets.ts';
import type { MapChange } from './events.ts';
import { tr } from './lang.ts';
import { expandMapChanges, parseLabyrinth, parseMap } from './map.ts';
import { FORMATION_SIZE, parseFighter, STEPS_PER_HOUR, storePacket } from './party.ts';
import { newGame, type GameState } from './state.ts';

// Layout of SAVES/SAVE.0xx follows UAlbion's SavedGame (version 138) and the bit arrays of the C sources.
const MAGIC = 0x25051971;
const VERSION = 138;
const HEADER_SIZE = 0x5b8c;
const MAPS = 512;
const CHAINS_PER_MAP = 250;
const NPCS_PER_MAP = 96;
const FLAG_COUNT = 999;
const MAP_CHANGE_SIZE = 8;

function bits(bytes: Uint8Array) {
  const set: number[] = [];
  bytes.forEach((byte, index) => {
    for (let bit = 0; bit < 8; bit++) if (byte & (1 << bit)) set.push(index * 8 + bit);
  });
  return set;
}

function flagBytes(count: number) { return Math.ceil(count / 8); }

// Embedded XLD archives follow a header: size, category and range (0 = IDs 1–99, n = n00–n99).
const PARTY_SHEETS = 0x11, AUTOMAPS = 0x1b, CHESTS = 0x21, MERCHANTS = 0x22, NPC_SHEETS = 0x23;
function readEmbeddedXld(reader: Binary, category: number) {
  const size = reader.u32(), saved = reader.u16(), range = reader.u16();
  const start = reader.offset;
  if (saved !== category) reader.fail(`očekáván vložený archiv kategorie ${category}, ne ${saved}`);
  if (String.fromCharCode(...reader.bytes(6)) !== 'XLD0I\0') reader.fail(`očekáván vložený archiv XLD (od offsetu ${start})`);
  const lengths = Array.from({ length: reader.u16() }, () => reader.u32());
  const entries = new Map<number, Uint8Array>();
  lengths.forEach((length, index) => {
    const bytes = reader.bytes(length);
    if (length) entries.set(range ? range * 100 + index : index + 1, bytes);
  });
  if (reader.offset - start !== size) reader.fail(`vložený archiv ${category}/${range} nemá ohlášenou délku`);
  return entries;
}

function readChanges(reader: Binary, temporary: boolean) {
  const size = reader.u32();
  let count = reader.u16();
  if (size !== count * MAP_CHANGE_SIZE + 2) count = Math.floor((size - 2) / MAP_CHANGE_SIZE);
  const changes: MapChange[] = [];
  for (let i = 0; i < count; i++) {
    // ICCHANGE.C struct Modification: X, Y, Type, Sub_type, Value, Map_nr. Sub_type holds the layers of a block change.
    const x = reader.u8(), y = reader.u8(), kind = reader.u8(), subType = reader.u8();
    const value = reader.u16(), mapId = reader.u16();
    if (!mapId) continue;
    if ([0, 1, 2, 3, 4, 5, 6, 7, 10].includes(kind)) changes.push({ mapId, x, y, kind, value, temporary });
    // Block changes (8 replace, 9 mix) copy a BLKLIST block; they are expanded into icon changes after reading.
    else if (kind === 8 || kind === 9) changes.push({ mapId, x, y, kind, value, temporary, layers: subType });
  }
  return changes;
}

export interface DosSave { name: string; state: GameState }

export async function importDosSave(source: Installation, bytes: Uint8Array): Promise<DosSave> {
  const reader = new Binary(bytes, 'DOS save');
  const nameLength = reader.u16();
  if (nameLength > 1024) reader.fail('neplatná délka názvu');
  reader.skip(2);
  const name = decodeCzech(reader.bytes(nameLength));
  if (reader.u32() !== MAGIC) reader.fail(tr('soubor není uložená pozice Albionu', 'the file is not an Albion saved game'));
  const version = reader.u32();
  if (version !== VERSION) reader.fail(tr(`nepodporovaná verze uložené pozice ${version}`, `unsupported saved game version ${version}`));

  const header = reader.offset;
  const at = (offset: number) => { reader.offset = header + offset; };
  at(4);
  const days = reader.u16(), hours = reader.u16(), minutes = reader.u16();
  const mapId = reader.u16(), x = reader.u16(), y = reader.u16();
  const direction = reader.u8();
  // GAME.H Party_data.Light_spell: remaining hours and strength of the light spell.
  at(0x12);
  const lightSteps = reader.i16(), lightStrength = reader.i16();
  // Party_data.Player_X/Z and Camera_angle: the exact 3D position, written only when saving in a 3D map.
  at(0xac);
  reader.skip(2);
  const playerX = reader.u32();
  reader.skip(2);
  const playerZ = reader.u32();
  const cameraAngle = reader.u32() >>> 16;
  // Party_data.Horizon_Y (0xBE) is saved, but version 1.38 starts a loaded game at the labyrinth's horizon.
  // Party_data.Light_state (0xC4) and Map_music_nr (0xC6), verified in MAIN.EXE 0x24976 / 0x24982.
  at(0xc4);
  const lightState = reader.u16();
  const mapMusic = reader.u16();
  at(0x194);
  const activeSlot = reader.u16(); // Party_data.Active_member is a one-based slot.
  const memberSlots = Array.from({ length: 6 }, () => {
    const id = reader.u8();
    reader.skip(1);
    return id;
  });
  const activeId = memberSlots[activeSlot - 1];
  const members = memberSlots.filter(Boolean);
  at(0x1a6);
  const specialItems = reader.u16();
  reader.skip(2); // Internal_flags
  const campHours = reader.u16();
  const battleOrder = reader.bytes(6);
  at(0x272);
  const switches = bits(reader.bytes(flagBytes(1024)));
  const chains = bits(reader.bytes(flagBytes(MAPS * CHAINS_PER_MAP)));
  const removedNpcs = bits(reader.bytes(flagBytes(MAPS * NPCS_PER_MAP)));
  const automapPoints = bits(reader.bytes(flagBytes(256)));
  const unlockedChests = bits(reader.bytes(flagBytes(FLAG_COUNT)));
  const unlockedDoors = bits(reader.bytes(flagBytes(FLAG_COUNT)));
  const tickers = reader.bytes(0x100);
  if (reader.offset - header !== HEADER_SIZE) reader.fail('hlavička nemá očekávanou délku');
  // MAIN.EXE 0x24206..0x24254: Party_data ends with 0x2c trailing bytes, followed immediately by 96 × 128-byte
  // VNPC_data records (Present at +0x17, Map_X at +0x2a, Map_Y at +0x2c) and 0x8c0 bytes of located sound effects.
  reader.skip(0x2c);
  const npcPoses = new Map<string, { x: number; y: number; yaw: number }>();
  for (let slot = 0; slot < NPCS_PER_MAP; slot++) {
    const start = reader.offset;
    const raw = reader.bytes(128);
    const present = raw[0x17] | (raw[0x18] << 8);
    const nx = raw[0x2a] | (raw[0x2b] << 8);
    const ny = raw[0x2c] | (raw[0x2d] << 8);
    if (present && nx >= 1 && nx <= 255 && ny >= 1 && ny <= 255) {
      npcPoses.set(`${mapId}:${slot}`, { x: nx, y: ny, yaw: 0 });
    }
    reader.offset = start + 128;
  }
  reader.skip(0x8c0);
  const permanent = await expandMapChanges(source, readChanges(reader, false));
  const temporary = await expandMapChanges(source, readChanges(reader, true));
  // DIALOGUE.C Init_dialogue_log: u16 entry count followed by 6-byte Dialogue_log_entry records
  // (Char_type: u8, Char_index: u16, Action_type: u8, Action_value: u16).
  const visitedSize = reader.u32();
  const visitedEnd = reader.offset + visitedSize;
  const dialogueHistory = new Set<string>();
  const knownWords = new Set<number>();
  if (visitedSize >= 2) {
    const count = Math.min(reader.u16(), Math.floor((visitedSize - 2) / 6));
    for (let i = 0; i < count; i++) {
      reader.skip(1); // Char_type
      const charIndex = reader.u16();
      const actionType = reader.u8();
      const actionValue = reader.u16();
      dialogueHistory.add(`${charIndex}:${actionType}:0:${actionValue}`);
      if (actionType === 0 && actionValue) knownWords.add(actionValue);
    }
  }
  reader.offset = visitedEnd;

  const partySheets = new Map<number, Uint8Array>();
  const read = (category: number, count: number, into?: Map<number, Uint8Array>) => {
    for (let i = 0; i < count; i++) for (const [id, entry] of readEmbeddedXld(reader, category)) into?.set(id, entry);
  };
  read(PARTY_SHEETS, 3, partySheets);
  const automaps = new Map<number, Uint8Array>();
  read(AUTOMAPS, 3, automaps);
  const chests = new Map<number, Uint8Array>();
  read(CHESTS, 4, chests);
  const merchants = new Map<number, Uint8Array>();
  read(MERCHANTS, 3, merchants);
  const npcs = new Map<number, Uint8Array>();
  read(NPC_SHEETS, 3, npcs);

  const state = newGame();
  const occupied = new Set<number>();
  memberSlots.forEach((id, index) => {
    if (id >= 1 && id <= 12) {
      at(0x16 + (id - 1) * 12);
      // MAGIC.C Update_temporary_spells counts the durations down once an hour.
      const spells = Array.from({ length: 3 }, (_, type) => ({ type, steps: Math.min(32767, reader.i16() * STEPS_PER_HOUR), strength: reader.i16() }))
        .filter(spell => spell.steps > 0);
      if (spells.length) (state.temporarySpells ??= new Map()).set(id, spells);
    }
    const cell = battleOrder[index];
    if (!id || cell >= FORMATION_SIZE || occupied.has(cell)) return;
    (state.formation ??= new Map()).set(id, cell);
    occupied.add(cell);
  });
  const events = state.events;
  if (automaps.size) events.automaps = new Map([...automaps].map(([id, tiles]) => [id, tiles.slice()]));
  if (automapPoints.length) events.automapPoints = new Set(automapPoints);
  if (specialItems) events.specialItems = specialItems;
  if (lightState) events.lightState = lightState;
  if (mapMusic) events.mapMusic = mapMusic;
  if (dialogueHistory.size) events.dialogueHistory = dialogueHistory;
  if (knownWords.size) events.knownWords = knownWords;
  if (npcPoses.size) events.npcPoses = npcPoses;
  events.day = days + 1;
  events.hour = hours % 24;
  events.clockStep = Math.min(47, Math.floor(minutes * 48 / 60));
  events.campHours = Math.min(255, campHours);
  if (lightSteps > 0 && lightStrength > 0) {
    events.lightSpell = { steps: Math.min(32767, lightSteps * STEPS_PER_HOUR), strength: Math.min(lightStrength, 100) };
  }
  for (const bit of switches) events.switches.add(bit);
  for (const bit of chains) events.disabledChains.add(`${Math.floor(bit / CHAINS_PER_MAP) + 1}:${bit % CHAINS_PER_MAP}`);
  if (removedNpcs.length) {
    events.disabledNpcs = new Set(removedNpcs.map(bit => `${Math.floor(bit / NPCS_PER_MAP) + 1}:${bit % NPCS_PER_MAP}`));
  }
  for (const bit of unlockedDoors) events.openDoors.add(bit);
  if (unlockedChests.length) events.unlockedChests = new Set(unlockedChests);
  tickers.forEach((value, index) => { if (value) (events.counters ??= new Map()).set(index, value); });
  for (const change of permanent) state.permanentChanges.set(`${change.mapId}:${change.x}:${change.y}:${change.kind}`, change);
  for (const change of temporary) state.temporaryChanges.set(`${change.mapId}:${change.x}:${change.y}:${change.kind}`, change);

  state.party = [];
  events.backpacks = new Map();
  for (const id of members) {
    const sheet = partySheets.get(id);
    if (!sheet) throw new Error(`DOS save: chybí list člena družiny ${id}.`);
    const { character, backpack, backpackLayout } = parseFighter(sheet, `Uložený člen ${id}`, id, false);
    state.party.push(character);
    for (const packet of backpack) storePacket(events, packet);
    events.backpacks.set(id, backpackLayout);
  }
  if (!state.party.length) reader.fail('uložená družina je prázdná');
  // PARTY_DATA.Active_member: the active character keeps its place in the party.
  if (state.party.some(member => member.id === activeId)) state.activeMember = activeId;

  for (const [id, entry] of chests) {
    const saved = new Binary(entry, `Truhla ${id}`);
    const slots = Array.from({ length: 24 }, () => readItemPacket(saved))
      .map(packet => packet.item && packet.count ? packet : { item: 0, count: 0 });
    const items = slots.some(packet => packet.item);
    const gold = saved.remaining >= 4 ? saved.u16() : 0;
    const rations = saved.remaining >= 2 ? saved.u16() : 0;
    // CURRENT/CHESTDT holds the chest as the player left it.
    (events.chests ??= new Map()).set(id, { slots, gold, rations });
    if (items || gold || rations) continue;
    const original = await source.loot(id).catch(() => undefined);
    if (original && (original.packets.length || original.gold || original.rations)) events.lootedChests.add(id);
  }
  for (const [id, entry] of merchants) {
    const saved = new Binary(entry, `Obchod ${id}`);
    const stock: ItemPacket[] = Array.from({ length: 24 }, () => readItemPacket(saved));
    (events.merchantStocks ??= new Map()).set(id, stock);
  }
  for (const [id, entry] of npcs) {
    if (entry.length < 22) continue;
    const saved = [entry[18] | entry[19] << 8, entry[20] | entry[21] << 8];
    const original = await source.entry('INITIAL/NPCCHAR', id).catch(() => undefined);
    if (!original) continue;
    saved.forEach((set, slot) => {
      if (set !== (original[18 + slot * 2] | original[19 + slot * 2] << 8)) {
        (events.npcEventSets ??= new Map()).set(`${id}:${slot}`, set);
      }
    });
  }

  state.location = { mapId, x: x - .5, z: y - .5, yaw: -(direction & 3) * Math.PI / 2, pitch: 0 };
  const map = parseMap(mapId, await source.entry('MAPDATA', mapId));
  if (map.kind === '3d') {
    // 3D_MOVE.C _3D_to_map: X grows east, Z north from the map's bottom; 16384 angle steps a turn.
    const { squareSize } = parseLabyrinth(map.layoutId, await source.entry('LABDATA', map.layoutId));
    const yaw = cameraAngle / 16384 * 2 * Math.PI;
    state.location = { mapId, x: playerX / squareSize, z: map.height - playerZ / squareSize,
      yaw: yaw > Math.PI ? yaw - 2 * Math.PI : yaw, pitch: 0 };
  }
  return { name, state };
}

function setBit(bytes: Uint8Array, bit: number) {
  if (bit >= 0 && (bit >> 3) < bytes.length) bytes[bit >> 3] |= 1 << (bit & 7);
}

function writeItemPacket(view: DataView, offset: number, packet?: ItemPacket) {
  view.setUint8(offset, packet?.count ?? 0);
  view.setUint8(offset + 1, packet?.charges ?? 0);
  view.setUint8(offset + 2, packet?.enchantments ?? 0);
  view.setUint8(offset + 3, packet?.flags ?? 0);
  view.setUint16(offset + 4, packet?.item ?? 0, true);
}

function writeEmbeddedXld(category: number, range: number, entries: Map<number, Uint8Array>): Uint8Array {
  const count = range === 0 ? 99 : 100;
  const list: Uint8Array[] = [];
  let payload = 0;
  for (let i = 0; i < count; i++) {
    const id = range === 0 ? i + 1 : range * 100 + i;
    const entry = entries.get(id) ?? new Uint8Array(0);
    list.push(entry);
    payload += entry.length;
  }
  const xldSize = 6 + 2 + count * 4 + payload;
  const out = new Uint8Array(8 + xldSize);
  const view = new DataView(out.buffer);
  view.setUint32(0, xldSize, true);
  view.setUint16(4, category, true);
  view.setUint16(6, range, true);
  out.set([0x58, 0x4c, 0x44, 0x30, 0x49, 0x00], 8); // "XLD0I\0"
  view.setUint16(14, count, true);
  let off = 16;
  for (const entry of list) { view.setUint32(off, entry.length, true); off += 4; }
  for (const entry of list) { out.set(entry, off); off += entry.length; }
  return out;
}

function writeChangesBlock(changes: Iterable<MapChange>): Uint8Array {
  const list = [...changes];
  const size = 2 + list.length * MAP_CHANGE_SIZE;
  const out = new Uint8Array(4 + size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size, true);
  view.setUint16(4, list.length, true);
  let off = 6;
  for (const change of list) {
    view.setUint8(off, change.x);
    view.setUint8(off + 1, change.y);
    view.setUint8(off + 2, change.kind);
    view.setUint8(off + 3, change.layers ?? 0);
    view.setUint16(off + 4, change.value, true);
    view.setUint16(off + 6, change.mapId, true);
    off += MAP_CHANGE_SIZE;
  }
  return out;
}

function patchPartySheet(template: Uint8Array, member: NonNullable<GameState['party']>[number], backpack?: ItemPacket[]): Uint8Array {
  const out = template.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const stats = member.stats;
  if (stats) {
    view.setUint8(1, stats.sex);
    view.setUint8(2, stats.race);
    view.setUint8(3, stats.profession);
    if (stats.schools !== undefined) view.setUint8(4, stats.schools);
    view.setUint8(5, stats.level);
    if (stats.languages !== undefined) view.setUint8(8, stats.languages);
    view.setUint8(9, member.spriteId);
    view.setUint8(10, stats.portrait);
    if (stats.bodyPicture !== undefined) view.setUint8(11, stats.bodyPicture);
    if (stats.attacks !== undefined) view.setUint8(17, stats.attacks);
    view.setUint16(22, stats.training, true);
    view.setUint16(30, stats.conditions, true);
    stats.attributes.slice(0, 9).forEach((attr, i) => {
      view.setInt16(42 + i * 8, attr.value, true);
      view.setInt16(42 + i * 8 + 2, attr.max, true);
    });
    stats.skills.slice(0, 4).forEach((skill, i) => {
      view.setInt16(122 + i * 8, skill.value, true);
      view.setInt16(122 + i * 8 + 2, skill.max, true);
    });
    view.setInt16(202, stats.health.value, true);
    view.setInt16(204, stats.health.max, true);
    view.setInt16(208, stats.magic.value, true);
    view.setInt16(210, stats.magic.max, true);
    view.setInt16(214, stats.protection, true);
    view.setInt16(218, stats.damage, true);
    view.setUint32(238, stats.experience >>> 0, true);
    const masks = new Uint32Array(7);
    if (stats.spells) {
      for (const [idStr, strength] of Object.entries(stats.spells)) {
        const id = Number(idStr);
        if (id < 1 || id > 210) continue;
        const school = Math.floor((id - 1) / 30);
        const number = ((id - 1) % 30) + 1;
        masks[school] |= 1 << number;
        view.setUint16(322 + (school * 30 + (number - 1)) * 2, Math.max(0, Math.min(10000, strength)), true);
      }
      for (let s = 0; s < 7; s++) view.setUint32(242 + s * 4, masks[s], true);
    }
  }
  view.setUint16(24, Math.min(65535, member.gold), true);
  view.setUint16(26, Math.min(65535, member.rations), true);
  // 9 equipment slots + 24 backpack slots starting at byte 742.
  const bodyBySlot = new Map(member.equipment.map(item => [item.slot, item]));
  for (let slot = 0; slot < 9; slot++) writeItemPacket(view, 742 + slot * 6, bodyBySlot.get(slot));
  for (let slot = 0; slot < 24; slot++) writeItemPacket(view, 742 + (9 + slot) * 6, backpack?.[slot]);
  return out;
}

/** Exports a web GameState back to a binary Albion v1.38 DOS save file (SAVES/SAVE.0xx). */
export async function exportDosSave(source: Installation, state: GameState, name = 'Albion Web'): Promise<Uint8Array> {
  if (!state.location || !state.party?.length) {
    throw new Error(tr('Nelze exportovat prázdnou pozici do DOS savu.', 'Cannot export an empty state to a DOS save.'));
  }
  const loc = state.location;
  const events = state.events;
  const map = parseMap(loc.mapId, await source.entry('MAPDATA', loc.mapId));
  const cleanName = (name || 'Albion').slice(0, 40);
  const nameBytes = Uint8Array.from(cleanName, ch => {
    const code = ch.charCodeAt(0);
    return code >= 32 && code < 127 ? code : 0x20;
  });

  // 1. Name prefix + magic + version.
  const prefix = new Uint8Array(4 + nameBytes.length + 8);
  const pView = new DataView(prefix.buffer);
  pView.setUint16(0, nameBytes.length, true);
  pView.setUint16(2, 0, true);
  prefix.set(nameBytes, 4);
  pView.setUint32(4 + nameBytes.length, MAGIC, true);
  pView.setUint32(8 + nameBytes.length, VERSION, true);

  // 2. Party_data (0x5b8c + 0x2c trailing).
  const partyData = new Uint8Array(HEADER_SIZE + 0x2c);
  const hView = new DataView(partyData.buffer);
  const tileX = Math.max(1, Math.min(255, Math.floor(loc.x) + 1));
  const tileY = Math.max(1, Math.min(255, Math.floor(loc.z) + 1));
  const dir = ((-Math.round(loc.yaw / (Math.PI / 2))) % 4 + 4) % 4;
  hView.setUint16(4, Math.max(0, (events.day ?? 1) - 1), true);
  hView.setUint16(6, (events.hour ?? 8) % 24, true);
  hView.setUint16(8, Math.min(59, Math.round(((events.clockStep ?? 0) * 60) / 48)), true);
  hView.setUint16(10, loc.mapId, true);
  hView.setUint16(12, tileX, true);
  hView.setUint16(14, tileY, true);
  hView.setUint8(16, dir);
  if (events.lightSpell && events.lightSpell.steps > 0) {
    hView.setInt16(0x12, Math.max(1, Math.ceil(events.lightSpell.steps / STEPS_PER_HOUR)), true);
    hView.setInt16(0x14, events.lightSpell.strength, true);
  }
  if (state.temporarySpells) {
    for (const [id, spells] of state.temporarySpells) {
      if (id < 1 || id > 12) continue;
      for (const spell of spells) {
        if (spell.type < 0 || spell.type > 2) continue;
        const off = 0x16 + (id - 1) * 12 + spell.type * 4;
        hView.setInt16(off, Math.max(1, Math.ceil(spell.steps / STEPS_PER_HOUR)), true);
        hView.setInt16(off + 2, spell.strength, true);
      }
    }
  }
  if (map.kind === '3d') {
    const { squareSize } = parseLabyrinth(map.layoutId, await source.entry('LABDATA', map.layoutId));
    const normYaw = ((loc.yaw % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const angle = Math.round(normYaw / (2 * Math.PI) * 16384) & 0x3fff;
    hView.setUint32(0xae, Math.max(0, Math.round(loc.x * squareSize)), true);
    hView.setUint32(0xb4, Math.max(0, Math.round((map.height - loc.z) * squareSize)), true);
    hView.setUint32(0xb8, (angle << 16) >>> 0, true);
  }
  hView.setUint16(0xc4, events.lightState ?? 0, true);
  hView.setUint16(0xc6, events.mapMusic ?? 0, true);

  const activeIdx = Math.max(0, state.party.findIndex(m => m.id === state.activeMember));
  hView.setUint16(0x194, activeIdx + 1, true);
  for (let i = 0; i < 6; i++) {
    const member = state.party[i];
    hView.setUint8(0x196 + i * 2, member?.id ?? 0);
    hView.setUint8(0x1ac + i, member && state.formation?.has(member.id) ? state.formation.get(member.id)! : 12 + i);
  }
  hView.setUint16(0x1a6, events.specialItems ?? 0, true);
  hView.setUint16(0x1aa, events.campHours ?? 0, true);

  let off = 0x272;
  const swLen = flagBytes(1024), chLen = flagBytes(MAPS * CHAINS_PER_MAP), npcLen = flagBytes(MAPS * NPCS_PER_MAP);
  const amLen = flagBytes(256), flLen = flagBytes(FLAG_COUNT);
  const swBytes = partyData.subarray(off, off += swLen);
  const chBytes = partyData.subarray(off, off += chLen);
  const npcBytes = partyData.subarray(off, off += npcLen);
  const amBytes = partyData.subarray(off, off += amLen);
  const chestBytes = partyData.subarray(off, off += flLen);
  const doorBytes = partyData.subarray(off, off += flLen);
  const tickerBytes = partyData.subarray(off, off += 0x100);
  for (const bit of events.switches) setBit(swBytes, bit);
  for (const key of events.disabledChains) {
    const [m, c] = key.split(':').map(Number);
    if (m >= 1 && m <= MAPS && c >= 0 && c < CHAINS_PER_MAP) setBit(chBytes, (m - 1) * CHAINS_PER_MAP + c);
  }
  for (const key of events.disabledNpcs ?? []) {
    const [m, n] = key.split(':').map(Number);
    if (m >= 1 && m <= MAPS && n >= 0 && n < NPCS_PER_MAP) setBit(npcBytes, (m - 1) * NPCS_PER_MAP + n);
  }
  for (const bit of events.automapPoints ?? []) setBit(amBytes, bit);
  for (const bit of events.unlockedChests ?? []) setBit(chestBytes, bit);
  for (const bit of events.openDoors) setBit(doorBytes, bit);
  for (const [idx, val] of events.counters ?? []) if (idx >= 0 && idx < 256) tickerBytes[idx] = val & 0xff;

  // 3. VNPC_data (96 × 128 B) + Located sound effects (0x8c0 B).
  const vnpcs = new Uint8Array(NPCS_PER_MAP * 128);
  const vView = new DataView(vnpcs.buffer);
  for (const [key, pose] of events.npcPoses ?? []) {
    const [m, slot] = key.split(':').map(Number);
    if (m !== loc.mapId || slot < 0 || slot >= NPCS_PER_MAP) continue;
    const base = slot * 128;
    vView.setUint16(base + 0x17, 1, true);
    vView.setUint16(base + 0x2a, Math.max(1, Math.min(255, Math.round(pose.x))), true);
    vView.setUint16(base + 0x2c, Math.max(1, Math.min(255, Math.round(pose.y))), true);
  }
  const locatedBlock = new Uint8Array(0x8c0);

  // 4. Permanent & temporary map changes.
  const permBlock = writeChangesBlock(state.permanentChanges.values());
  const tempBlock = writeChangesBlock(state.temporaryChanges.values());

  // 5. Dialogue log.
  const logEntries: [number, number, number][] = [];
  for (const entry of events.dialogueHistory ?? []) {
    const [charIndex, actionType, , actionValue] = entry.split(':').map(Number);
    if (Number.isInteger(charIndex) && Number.isInteger(actionType) && Number.isInteger(actionValue)) {
      logEntries.push([charIndex, actionType, actionValue]);
    }
  }
  const logSize = 2 + logEntries.length * 6;
  const logBlock = new Uint8Array(4 + logSize);
  const lView = new DataView(logBlock.buffer);
  lView.setUint32(0, logSize, true);
  lView.setUint16(4, logEntries.length, true);
  logEntries.forEach(([charIndex, actionType, actionValue], i) => {
    const base = 6 + i * 6;
    lView.setUint8(base, 1); // NPC_CHAR_TYPE
    lView.setUint16(base + 1, charIndex, true);
    lView.setUint8(base + 3, actionType);
    lView.setUint16(base + 4, actionValue, true);
  });

  // 6. Embedded XLD archives: party sheets, automaps, chests, merchants, NPC sheets.
  const partyEntries = new Map<number, Uint8Array>();
  for (const member of state.party) {
    const template = await source.entry('INITIAL/PRTCHAR', member.id);
    partyEntries.set(member.id, patchPartySheet(template, member, events.backpacks?.get(member.id)));
  }
  const automapEntries = new Map<number, Uint8Array>();
  for (const [id, tiles] of events.automaps ?? []) automapEntries.set(id, tiles);

  const chestEntries = new Map<number, Uint8Array>();
  for (const [id, chest] of events.chests ?? []) {
    const raw = new Uint8Array(24 * 6 + 4);
    const cv = new DataView(raw.buffer);
    for (let i = 0; i < 24; i++) writeItemPacket(cv, i * 6, chest.slots[i]);
    cv.setUint16(24 * 6, Math.min(65535, chest.gold), true);
    cv.setUint16(24 * 6 + 2, Math.min(65535, chest.rations), true);
    chestEntries.set(id, raw);
  }

  const merchantEntries = new Map<number, Uint8Array>();
  for (const [id, stock] of events.merchantStocks ?? []) {
    const raw = new Uint8Array(24 * 6);
    const mv = new DataView(raw.buffer);
    for (let i = 0; i < 24; i++) writeItemPacket(mv, i * 6, stock[i]);
    merchantEntries.set(id, raw);
  }

  const npcEntries = new Map<number, Uint8Array>();
  const changedNpcs = new Set<number>();
  for (const key of events.npcEventSets?.keys() ?? []) changedNpcs.add(Number(key.split(':')[0]));
  for (const id of changedNpcs) {
    const original = await source.entry('INITIAL/NPCCHAR', id).catch(() => undefined);
    if (!original || original.length < 22) continue;
    const copy = original.slice();
    const nv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
    const s0 = events.npcEventSets?.get(`${id}:0`);
    const s1 = events.npcEventSets?.get(`${id}:1`);
    if (s0 !== undefined) nv.setUint16(18, s0, true);
    if (s1 !== undefined) nv.setUint16(20, s1, true);
    npcEntries.set(id, copy);
  }

  const chunks: Uint8Array[] = [
    prefix, partyData, vnpcs, locatedBlock, permBlock, tempBlock, logBlock,
    ...[0, 1, 2].map(r => writeEmbeddedXld(PARTY_SHEETS, r, partyEntries)),
    ...[0, 1, 2].map(r => writeEmbeddedXld(AUTOMAPS, r, automapEntries)),
    ...[0, 1, 2, 3].map(r => writeEmbeddedXld(CHESTS, r, chestEntries)),
    ...[0, 1, 2].map(r => writeEmbeddedXld(MERCHANTS, r, merchantEntries)),
    ...[0, 1, 2].map(r => writeEmbeddedXld(NPC_SHEETS, r, npcEntries)),
  ];
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) { result.set(chunk, pos); pos += chunk.length; }
  return result;
}
