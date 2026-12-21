import { Binary, decodeCzech, readItemPacket, type Installation, type ItemPacket, type Loot } from './assets.ts';
import { ATTRIBUTE_KEYS, conditionMask, settings, SKILL_KEYS, type FighterSettings } from './game-settings.ts';
import { language, locale, tr } from './lang.ts';
import type { ChestContents, EventProgress, GameState, PartyMember } from './state.ts';

const MEMBERS_MAX = 6;
export const FORMATION_COLUMNS = 6;
export const FORMATION_SIZE = FORMATION_COLUMNS * 2;
const SLOTS = 24;
// GAME.H MAX_ITEMS_PER_SLOT (MAIN.EXE 0x63 across INVITEMS/ITMLOGIC/CHEST/MERCHANT).
export const STACK_LIMIT = 99;
const CURSED = 4;
const BROKEN = 2;
export const STEPS_PER_HOUR = 48;
// GAMETIME.C SUBSTEPS_PER_STEP = 1600 at 60 Hz (MAIN.EXE 0x109e1 AIL / 0x89834 PIT 0x4DAE):
// 3D (0x19c18) adds Update_duration * 10 -> 160 ticks (2666.7 ms) per step;
// 2D (0x13757) adds _2D_speed * 50 per 3-tick (50 ms) frame -> 400 ms (big) or 800 ms (small).
export const TICK_MS = 160 * 1000 / 60;
export const TICK_MS_2D_BIG = 400;
export const TICK_MS_2D_SMALL = 800;

export function stepMs(kind: '2d' | '3d', big = true) {
  return kind === '3d' ? TICK_MS : big ? TICK_MS_2D_BIG : TICK_MS_2D_SMALL;
}

export const RACES = language === 'en'
  ? ['Terran', 'Iskai', 'Celt', 'Kenget Kamulos', 'Dji Cantos', 'Mahino', 'Decadent', 'Umajo']
  : ['člověk', 'Iskai', 'Kelt', 'Kenget Kamulos', 'Dži-Kantos', 'Mahino', 'Dekadent', 'Umajo'];
export const PROFESSIONS = language === 'en'
  ? ['Pilot', 'Scientist', 'Iskai warrior', 'Dji-Kas mage', 'Druid', 'Enlightened One', 'Technician', '', 'Oqulo Kamulos', 'Warrior']
  : ['Pilot', 'Vědec', 'Iskai válečník', 'Mág Dži-Kas', 'Druid', 'Osvícený', 'Technik', '', 'Oqulo Kamulos', 'Válečník'];
export const ITEM_TYPES = language === 'en'
  ? ['', 'Armor', 'Helmet', 'Shoes', 'Shield', 'Close-range weapon', 'Long-range weapon', 'Ammo', 'Document',
    'Spell scroll', 'Drink', 'Amulet', '', 'Ring', 'Valuable', 'Tool', 'Key', 'Normal', 'Magical item', 'Special item',
    '', 'Lockpick', 'Torch']
  : ['', 'Zbroj', 'Přilba', 'Obuv', 'Štít', 'Zbraň na blízko', 'Zbraň na dálku', 'Střelivo', 'Dokument',
    'Kouzelný svitek', 'Nápoj', 'Amulet', '', 'Prsten', 'Cennost', 'Nástroj', 'Klíč', 'Běžný předmět', 'Magický předmět', 'Přístroj',
    '', 'Paklíč', 'Světlo'];
export const BODY = language === 'en'
  ? ['Neck', 'Head', 'Tail', 'Right hand', 'Torso', 'Left hand', 'Right finger', 'Feet', 'Left finger']
  : ['Krk', 'Hlava', 'Ocas', 'Pravá ruka', 'Trup', 'Levá ruka', 'Pravý prsten', 'Nohy', 'Levý prsten'];
export const ATTRIBUTES = language === 'en'
  ? ['Strength', 'Intelligence', 'Dexterity', 'Speed', 'Stamina', 'Luck', 'Magic resistance', 'Magic talent', 'Age']
  : ['Síla', 'Inteligence', 'Obratnost', 'Rychlost', 'Výdrž', 'Štěstí', 'Odolnost vůči magii', 'Magický talent', 'Věk'];
export const SKILLS = language === 'en'
  ? ['Close range combat', 'Long range combat', 'Critical hit', 'Lockpicking']
  : ['Boj zblízka', 'Boj na dálku', 'Kritický zásah', 'Otevírání zámků'];
export const CONDITIONS = language === 'en'
  ? ['Unconscious', 'Poisoned', 'Ill', 'Exhausted', 'Paralyzed', 'Fleeing', 'Intoxicated', 'Blind', 'Panicking', 'Asleep', 'Insane', 'Irritated']
  : ['Bezvědomí', 'Otrava', 'Nemoc', 'Vyčerpání', 'Ochromení', 'Útěk', 'Opilost', 'Slepota', 'Panika', 'Spánek', 'Šílenství', 'Podráždění'];

/** Positions are relative to the two party rows, keyed by character rather than leader order. */
export function partyFormation(game: GameState) {
  const defaults = [1, 11, 10, 9, 8, 7];
  const positions = new Map<number, number>();
  const occupied = new Set<number>();
  const party = (game.party ?? []).slice(0, MEMBERS_MAX);
  for (const { id } of party) {
    const cell = game.formation?.get(id);
    if (cell !== undefined && Number.isInteger(cell) && cell >= 0 && cell < FORMATION_SIZE && !occupied.has(cell)) {
      positions.set(id, cell);
      occupied.add(cell);
    }
  }
  party.forEach(({ id }, index) => {
    if (positions.has(id)) return;
    const cell = [defaults[index], ...defaults].find(position => !occupied.has(position))!;
    positions.set(id, cell);
    occupied.add(cell);
  });
  return positions;
}

/** The active member (PARTY_DATA.Active_member) acts for the party; without one it is the first member. */
export function partyLeader(game: GameState) {
  const party = game.party;
  return party?.find(member => member.id === game.activeMember) ?? party?.[0];
}

/** The 2D walking order: the active member leads, the others follow in party order. */
export function walkingOrder(game: GameState) {
  const leader = partyLeader(game);
  return leader ? [leader, ...game.party!.filter(member => member !== leader)] : [];
}

/** Makes a member active without changing the party order. */
export function setPartyLeader(game: GameState, member: PartyMember) {
  if (!game.party?.includes(member)) return false;
  game.activeMember = member.id;
  return true;
}

export async function readPartyMember(source: Installation, id: number) {
  const { character, backpack } = await readFighter(source, id, false);
  if (!character.spriteId) throw new Error(`PRTCHAR ${id}: chybí sprite postavy.`);
  return { member: character, backpack };
}

/** A party member or monster from the game files with game-settings/characters.json or monsters.json over it. */
export async function readFighter(source: Installation, id: number, monster: boolean) {
  const family = monster ? 'MONCHAR' : 'INITIAL/PRTCHAR';
  const fighter = parseFighter(await source.entry(family, id), `${family} ${id}`, id, monster);
  applyFighterSettings(fighter, (monster ? settings.monsters : settings.characters)[id]);
  return fighter;
}

function applyFighterSettings(fighter: ReturnType<typeof parseFighter>, own: FighterSettings | undefined) {
  if (!own) return;
  const { character } = fighter;
  const stats = character.stats;
  const rating = (target: { value: number; max: number }, value?: { value: number; max: number }) => {
    if (value) Object.assign(target, { value: value.value, max: value.max });
  };
  for (const key of ['level', 'experience', 'training', 'attacks', 'protection', 'damage'] as const) {
    if (own[key] !== undefined) stats[key] = own[key];
  }
  if (own.gold !== undefined) character.gold = own.gold;
  if (own.rations !== undefined) character.rations = own.rations;
  rating(stats.health, own.health);
  rating(stats.magic, own.magic);
  ATTRIBUTE_KEYS.forEach((key, index) => rating(stats.attributes[index], own.attributes?.[key]));
  SKILL_KEYS.forEach((key, index) => rating(stats.skills[index], own.skills?.[key]));
  const growth = own.growth;
  if (growth) {
    stats.growth.levelsPerAttack = growth.levelsPerAttack ?? stats.growth.levelsPerAttack;
    stats.growth.health = growth.healthPerLevel ?? stats.growth.health;
    stats.growth.magic = growth.magicPerLevel ?? stats.growth.magic;
    stats.growth.training = growth.trainingPerLevel ?? stats.growth.training;
  }
  if (own.spells) stats.spells = Object.fromEntries(own.spells.map(spell => [spell.id, spell.strength]));
  if (own.experienceReward !== undefined) fighter.experienceReward = own.experienceReward;
  if (own.morale !== undefined) fighter.morale = own.morale;
}

export function parseFighter(bytes: Uint8Array, label: string, id: number, monster: boolean) {
  const reader = new Binary(bytes, label);
  const type = reader.u8();
  if (type !== (monster ? 2 : 0)) reader.fail('neplatný typ postavy');
  const sex = reader.u8(), race = reader.u8(), profession = reader.u8();
  const schools = reader.u8();
  const level = reader.u8();
  reader.skip(2);
  const languages = reader.u8();
  const spriteId = reader.u8(), portrait = reader.u8();
  const bodyPicture = reader.u8();
  // GAME.H Character_data.Tactic_index chooses a monster's MONLOGIC.C tactic (0 = default).
  const tactic = reader.u8();
  // Character_data.Show_set_index: COMSHOW.C Combat_show_sets (1 standard, 2 Fear, 3 Warniak, 4 Storm).
  const showSet = reader.u8();
  const flags = reader.u8(), morale = reader.u8();
  reader.skip(1);
  const attacks = reader.u8();
  reader.skip(4);
  const training = reader.u16(), gold = reader.u16(), rations = reader.u16();
  reader.skip(2);
  const conditions = reader.u16();
  const experienceReward = reader.u16();
  reader.skip(8);
  const rating = (size: number) => {
    const value = reader.i16(), max = reader.i16();
    reader.skip(size - 4);
    return { value, max };
  };
  const attributes = Array.from({ length: 9 }, () => rating(8));
  reader.skip(8);
  const skills = Array.from({ length: 4 }, () => rating(8));
  reader.skip(48);
  const health = rating(6), magic = rating(6);
  const protection = reader.i16();
  reader.skip(2);
  const damage = reader.i16();
  reader.skip(6);
  // Character_data.Special[5]: levels per attack, LP/SP per level, spell learning points, training points.
  const levelsPerAttack = reader.u16(), healthPerLevel = reader.u16(), magicPerLevel = reader.u16();
  reader.skip(2);
  const trainingPerLevel = reader.u16();
  reader.skip(2);
  const experience = reader.u32();
  const spellMasks = Array.from({ length: 7 }, () => reader.u32());
  reader.skip(274 - reader.offset);
  const names = Array.from({ length: 3 }, () => decodeCzech(reader.bytes(16)));
  const name = names[1] || names[0] || names[2];
  if (!name) reader.fail('prázdná postava');
  const spells: Record<number, number> = {};
  for (let school = 0; school < 7; school++) for (let number = 1; number <= 30; number++) {
    const strength = reader.u16();
    if (schools & (1 << school) && spellMasks[school] & (1 << number)) spells[school * 30 + number] = strength;
  }
  const equipment: PartyMember['equipment'] = [];
  const backpackLayout: ItemPacket[] = [];
  for (let slot = 0; slot < 33; slot++) {
    const packet = readItemPacket(reader);
    const occupied = Boolean(packet.item && packet.count);
    if (slot >= BODY.length) backpackLayout.push(occupied ? packet : emptySlot());
    else if (occupied) equipment.push({ ...packet, slot });
  }
  const growth = { levelsPerAttack, health: healthPerLevel, magic: magicPerLevel, training: trainingPerLevel, magical: schools !== 0 };
  const stats = { sex, race, profession, level, portrait, bodyPicture, conditions, training, experience,
    health, magic, attributes, skills, protection, damage, attacks, spells, languages, growth, schools };
  const character = { id, name, spriteId, gold, rations, equipment, stats };
  const graphic = monster ? reader.u8() : 0;
  // UAlbion MonsterData: move, melee, ranged, magic, hit, die, initial, retreat; 32 frame slots each, then lengths.
  let animations: number[][] = [];
  let scale = { width: 100, height: 100 };
  // GAME.H Character_data.Baseline: how far below the combat floor the monster's feet stand.
  let baseline = 0;
  if (monster && reader.remaining >= 3 + 8 * 32 + 8 + 6) {
    reader.skip(3);
    const slots = Array.from({ length: 8 }, () => [...reader.bytes(32)]);
    const lengths = [...reader.bytes(8)];
    animations = slots.map((frames, index) => frames.slice(0, lengths[index]));
    baseline = reader.i16();
    scale = { width: reader.i16() || 100, height: reader.i16() || 100 };
  }
  return { character, backpack: backpackLayout.filter(packet => packet.item), backpackLayout,
    experienceReward, flags, morale, tactic, showSet, graphic, animations, scale, baseline };
}

export async function hydrateParty(source: Installation, game: GameState) {
  if (!game.party) return;
  for (const member of game.party) {
    if (!member.stats) member.stats = (await readPartyMember(source, member.id)).member.stats;
    else if (!member.stats.spells || member.stats.attacks === undefined || member.stats.languages === undefined
      || !member.stats.growth || member.stats.schools === undefined || member.stats.bodyPicture === undefined) {
      const { stats } = (await readPartyMember(source, member.id)).member;
      member.stats.spells ??= stats.spells;
      member.stats.attacks ??= stats.attacks;
      member.stats.languages ??= stats.languages;
      member.stats.growth ??= stats.growth;
      member.stats.schools ??= stats.schools;
      member.stats.bodyPicture ??= stats.bodyPicture;
    }
  }
  game.events.day ??= 1;
}

// game-settings/leveling.json holds PRTLOGIC.C (5 Nov 1995) Level_start_EP, LEVEL_MAKE_FACTOR and MAX_APR. The released
// game matches this version: Tom 3614 EP at level 11, 5800 at 14 and 13169 at 21; Rainer 3464 / 10, 5650 / 12,
// 13019 / 18 (the older 121095 table would give 14, 18 and 28 for Tom).
const levelStartExperience = (profession: number) =>
  (settings.leveling.professions as Record<string, { levelStartExperience: number } | undefined>)[profession]?.levelStartExperience ?? 0;

/** Experience needed to advance past `level`: Level_start_EP × Level_factors[level],
 *  Level_factors[i] = max(1, LEVEL_MAKE_FACTOR · i² / 100 + i − 14). */
export function experienceForLevel(profession: number, level: number) {
  const { multiplier, offset } = settings.leveling.levelFactor;
  const factor = Math.max(1, Math.floor(multiplier * level * level / 100) + level - offset);
  return levelStartExperience(profession) * factor;
}

export type LevelUp = { name: string; level: number; health: number; magic: number; training: number;
  attacks: number; magical: boolean; max: boolean };

export function checkLevels(game: GameState) {
  const reports: LevelUp[] = [];
  for (const member of game.party ?? []) {
    const stats = member.stats;
    if (!stats?.growth || !levelStartExperience(stats.profession)) continue;
    const { maxLevel, maxAttacksPerRound, intelligencePerMagicPointPerLevel } = settings.leveling;
    let level = stats.level;
    while (level < maxLevel && stats.experience >= experienceForLevel(stats.profession, level)) level++;
    const gained = level - stats.level;
    if (gained <= 0) continue;
    const { growth } = stats;
    stats.level = level;
    // Increase_character_level: the attacks per round (at most four), the maximum life and magic points set from the
    // level (the current ones stay), and the training points added; the message shows the new maxima and the
    // training points gained.
    stats.attacks = growth.levelsPerAttack ? Math.min(maxAttacksPerRound, Math.max(1, Math.floor(level / growth.levelsPerAttack))) : 1;
    stats.health.max = Math.min(32767, level * growth.health);
    stats.health.value = Math.min(stats.health.value, stats.health.max);
    if (growth.magical) {
      stats.magic.max = Math.min(32767, (growth.magic + Math.floor(stats.attributes[1].value / intelligencePerMagicPointPerLevel)) * level);
      stats.magic.value = Math.min(stats.magic.value, stats.magic.max);
    }
    const training = gained * growth.training;
    stats.training = Math.min(32767, stats.training + training);
    reports.push({ name: member.name, level, health: stats.health.max, magic: stats.magic.max,
      training, attacks: stats.attacks, magical: growth.magical, max: level >= maxLevel });
  }
  return reports;
}

export async function recruit(source: Installation, game: GameState, id: number) {
  if (!game.party || game.party.length >= MEMBERS_MAX || game.party.some(member => member.id === id)) return false;
  const departed = game.departedMembers?.get(id);
  const { member, backpack } = departed ?? await readPartyMember(source, id);
  const carried = backpack.filter(packet => packet.item && packet.count);
  // A returning member already has a backpack with its own slots.
  if (!departed && !await canStore(source, game.events, game.party.length + 1, carried)) return false;
  game.party.push(member);
  for (const packet of carried) storePacket(game.events, packet);
  game.events.backpacks?.set(id, backpackSlots(backpack));
  game.departedMembers?.delete(id);
  return true;
}

export type SlotRef = { member: number; slot: number };
const emptySlot = (): ItemPacket => ({ item: 0, count: 0 });

export function backpackSlots(packets: ItemPacket[]) {
  return Array.from({ length: SLOTS }, (_, index) => packets[index] ? { ...packets[index] } : emptySlot());
}

// Personal backpacks are a layout over the party item pool, which events and conditions read as a whole.
export async function arrangeBackpacks(source: Installation, game: GameState, preferLeader = false) {
  const party = game.party;
  if (!party?.length) return new Map<number, ItemPacket[]>();
  const layout = game.events.backpacks ??= new Map<number, ItemPacket[]>();
  for (const id of [...layout.keys()]) if (!party.some(member => member.id === id)) layout.delete(id);
  for (const member of party) if (layout.get(member.id)?.length !== SLOTS) layout.set(member.id, backpackSlots([]));
  const pool = backpack(game.events);
  const lists = party.map(member => layout.get(member.id)!);
  const leaderList = layout.get(partyLeader(game)!.id)!;
  for (const list of lists) list.forEach((packet, index) => {
    const entry = packet.item && packet.count ? pool.find(other => other.count > 0 && matches(other, packet)) : undefined;
    const count = Math.min(packet.count, entry?.count ?? 0);
    if (entry) entry.count -= count;
    list[index] = count ? { ...packet, count } : emptySlot();
  });
  for (const entry of pool) {
    if (entry.count <= 0) continue;
    const limit = (await source.item(entry.item)).stackable ? STACK_LIMIT : 1;
    while (entry.count > 0) {
      const find = (test: (packet: ItemPacket) => boolean, bags = lists) => {
        for (const list of bags) {
          const index = list.findIndex(test);
          if (index >= 0) return { list, index };
        }
      };
      // ITMLOGIC.C Auto_move_packet_to_backpack (MAIN.EXE 0x49818): MULTIPLE items stack by ID alone.
      const canStack = (packet: ItemPacket) => limit > 1 && packet.item === entry.item && packet.count < limit;
      const empty = (packet: ItemPacket) => !packet.item;
      const place = (preferLeader ? find(canStack, [leaderList]) ?? find(empty, [leaderList]) : undefined)
        ?? find(canStack)
        ?? find(empty);
      if (!place) break;
      const current = place.list[place.index];
      const held = current.item ? current.count : 0;
      const count = Math.min(entry.count, limit - held);
      if (current.item && !matches(current, entry)) {
        removePacket(game.events, { ...entry, count });
        storePacket(game.events, { ...current, count });
      }
      place.list[place.index] = { ...(current.item ? current : entry), count: held + count };
      entry.count -= count;
    }
  }
  return layout;
}

function slotOf(game: GameState, ref: SlotRef) {
  const list = game.events.backpacks?.get(ref.member);
  const packet = list?.[ref.slot];
  if (!list || !packet) throw new Error(tr('Slot batohu neexistuje.', 'This backpack slot does not exist.'));
  return { list, packet };
}

/** How many pieces of a packet move: the requested part of the stack, else all of it. */
const portion = (packet: ItemPacket, count?: number) => Math.max(1, Math.min(count ?? packet.count, packet.count));

export async function moveItem(source: Installation, game: GameState, from: SlotRef, to: SlotRef, count?: number) {
  const origin = slotOf(game, from), target = slotOf(game, to);
  if (!origin.packet.item || origin.packet === target.packet) return;
  const stackable = (await source.item(origin.packet.item)).stackable;
  const moving = portion(origin.packet, count);
  if (moving < origin.packet.count) {
    // Part of a stack goes onto an empty slot or a matching stack; the rest stays where it was.
    if (target.packet.item && !(stackable && target.packet.item === origin.packet.item)) {
      throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
    }
    const pieces = Math.min(moving, STACK_LIMIT - (target.packet.item ? target.packet.count : 0));
    if (pieces <= 0) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
    if (target.packet.item && !matches(origin.packet, target.packet)) {
      removePacket(game.events, { ...origin.packet, count: pieces });
      storePacket(game.events, { ...target.packet, count: pieces });
    }
    target.list[to.slot] = { ...(target.packet.item ? target.packet : origin.packet), count: (target.packet.item ? target.packet.count : 0) + pieces };
    origin.list[from.slot] = { ...origin.packet, count: origin.packet.count - pieces };
    return;
  }
  // INVITEMS.C Drop_backpack_item (MAIN.EXE 0x2ac3b..0x2acc5): MULTIPLE items merge by ID up to 99.
  if (target.packet.item && stackable && origin.packet.item === target.packet.item && target.packet.count < STACK_LIMIT) {
    const pieces = Math.min(origin.packet.count, STACK_LIMIT - target.packet.count);
    if (!matches(origin.packet, target.packet)) {
      removePacket(game.events, { ...origin.packet, count: pieces });
      storePacket(game.events, { ...target.packet, count: pieces });
    }
    target.list[to.slot] = { ...target.packet, count: target.packet.count + pieces };
    origin.list[from.slot] = origin.packet.count > pieces
      ? { ...origin.packet, count: origin.packet.count - pieces } : emptySlot();
    return;
  }
  origin.list[from.slot] = target.packet;
  target.list[to.slot] = origin.packet;
}

export async function giveItem(source: Installation, game: GameState, from: SlotRef, member: number, count?: number) {
  const { packet } = slotOf(game, from);
  const list = game.events.backpacks?.get(member);
  if (!list || !packet.item) return;
  const moving = portion(packet, count);
  const stackable = (await source.item(packet.item)).stackable;
  const index = [stackable ? list.findIndex(other => other.item === packet.item && other.count + moving <= STACK_LIMIT) : -1,
    list.findIndex(other => !other.item)].find(index => index >= 0);
  if (index === undefined) throw new Error(tr('Batoh postavy je plný.', 'The character\'s backpack is full.'));
  await moveItem(source, game, from, { member, slot: index }, moving);
}

export async function equipFromBackpack(source: Installation, game: GameState, member: PartyMember, from: SlotRef, target?: number,
  pieces?: number) {
  const { list, packet } = slotOf(game, from);
  if (!packet.item) return;
  const before = [...member.equipment];
  const count = await equip(source, game, member, { ...packet, count: portion(packet, pieces) }, target);
  list[from.slot] = packet.count > count ? { ...packet, count: packet.count - count } : emptySlot();
  const previous = before.find(entry => !member.equipment.includes(entry));
  if (previous && !list[from.slot].item) {
    const { slot: _, ...removed } = previous;
    list[from.slot] = removed;
  }
  await arrangeBackpacks(source, game);
}

export async function unequipTo(source: Installation, game: GameState, member: PartyMember, body: number, to?: SlotRef) {
  const packet = member.equipment.find(entry => entry.slot === body);
  if (!packet) return;
  await unequip(source, game, member, body);
  const list = game.events.backpacks?.get(to?.member ?? member.id);
  if (list) {
    let index = to?.slot ?? -1;
    if (index < 0 || list[index]?.item) index = list.findIndex(other => !other.item);
    const { slot: _, ...removed } = packet;
    if (index >= 0) list[index] = removed;
  }
  await arrangeBackpacks(source, game);
}

/** A member's item: `body` slots are equipment, otherwise a personal backpack slot. */
export type ItemLocation = { member: number; slot: number; body?: boolean };

export function memberItems(game: GameState, id: number) {
  const member = game.party?.find(other => other.id === id);
  const body = (member?.equipment ?? []).map(({ slot, ...packet }) => ({ at: { member: id, slot, body: true }, packet }));
  const pack = (game.events.backpacks?.get(id) ?? []).map((packet, slot) => ({ at: { member: id, slot }, packet }))
    .filter(entry => entry.packet.item && entry.packet.count);
  return [...body, ...pack] as { at: ItemLocation; packet: ItemPacket }[];
}

/** Replaces the packet at a location; `undefined` destroys it. */
export async function changePacket(source: Installation, game: GameState, at: ItemLocation, next?: ItemPacket) {
  if (at.body) {
    const member = game.party?.find(other => other.id === at.member);
    if (!member) throw new Error(tr('Postava není v družině.', 'The character is not in the party.'));
    member.equipment = member.equipment.filter(packet => packet.slot !== at.slot);
    if (next?.count) member.equipment.push({ ...next, slot: at.slot });
    await clampVitals(source, member);
    return;
  }
  const { list, packet } = slotOf(game, at);
  if (!removePacket(game.events, packet)) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
  if (next?.count) storePacket(game.events, next);
  list[at.slot] = next?.count ? { ...next } : emptySlot();
  await arrangeBackpacks(source, game);
}

/** QUERMOD.C Change_Used_Item_event: turns one piece of the used item at `at` into `nextItemId` (with its initial
 *  charges) in the same character's backpack; returns false without changing anything if a split needs a free slot
 *  and the character's backpack is full (system text 752). */
export async function transformInventoryItem(source: Installation, game: GameState, at: ItemLocation, nextItemId: number) {
  await arrangeBackpacks(source, game);
  const current = itemPacketAt(game, at);
  if (!current?.item || !current.count) return false;
  const list = game.events.backpacks?.get(at.member);
  if (!list) return false;
  const nextData = await source.item(nextItemId);
  const created: ItemPacket = { item: nextItemId, count: 1, ...(nextData.charges ? { charges: nextData.charges } : {}) };
  const stackSlot = nextData.stackable
    ? list.findIndex(slot => slot.item === nextItemId && slot.count < STACK_LIMIT)
    : -1;
  const freesOwnSlot = !at.body && current.count === 1;
  const emptySlotIndex = list.findIndex(slot => !slot.item || !slot.count);
  const targetSlot = stackSlot >= 0 ? stackSlot : freesOwnSlot ? at.slot : emptySlotIndex;
  if (targetSlot < 0) return false;
  const remaining = current.count > 1 ? { ...current, count: current.count - 1 } : undefined;
  await changePacket(source, game, at, remaining);
  const freshList = game.events.backpacks!.get(at.member)!;
  storePacket(game.events, created);
  if (stackSlot >= 0 && freshList[stackSlot].item === nextItemId && freshList[stackSlot].count < STACK_LIMIT) {
    freshList[stackSlot] = { ...freshList[stackSlot], count: freshList[stackSlot].count + 1 };
  } else {
    const dest = !freshList[targetSlot].item ? targetSlot : freshList.findIndex(slot => !slot.item || !slot.count);
    if (dest >= 0) freshList[dest] = created;
  }
  await arrangeBackpacks(source, game);
  return true;
}

export function itemPacketAt(game: GameState, at: ItemLocation) {
  return at.body
    ? game.party?.find(member => member.id === at.member)?.equipment.find(packet => packet.slot === at.slot)
    : game.events.backpacks?.get(at.member)?.[at.slot];
}

async function checkDiscard(source: Installation, packet: ItemPacket) {
  if ((await source.item(packet.item)).flags & 2) throw new Error(tr('Toto je důležitý předmět!', 'This is a vital item!'));
  if ((packet.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze zahodit.', 'A cursed item cannot be thrown away.'));
}

export async function discardItem(source: Installation, game: GameState, from: ItemLocation, count?: number) {
  const packet = itemPacketAt(game, from);
  if (!packet?.item) return;
  if ((packet.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze zahodit.', 'A cursed item cannot be thrown away.'));
  const left = packet.count - portion(packet, count);
  await changePacket(source, game, from, left ? { ...packet, count: left } : undefined);
}

export async function discardChestItem(source: Installation, chest: ChestContents, slot: number, count: number) {
  const packet = chest.slots[slot];
  if (!packet?.item) return;
  await checkDiscard(source, packet);
  const left = packet.count - portion(packet, count);
  chest.slots[slot] = left ? { ...packet, count: left } : emptySlot();
}

const LIGHT_ITEM = 22;
const ALWAYS_DARK = 1;

/** PRTLOGIC.C Calculate_party_light: the light of all carried light items (Misc[0]), at most 100. */
export async function partyLight(source: Installation, game: GameState) {
  let total = 0;
  const add = async (item: number, count: number) => {
    const data = await source.item(item);
    if (data.type === LIGHT_ITEM) total += data.spellStrength * count;
  };
  for (const [item, count] of game.events.inventory) if (count > 0) await add(item, count);
  for (const member of game.party ?? []) for (const packet of member.equipment) await add(packet.item, 1);
  return Math.min(total, 100);
}

/** QUERMOD.C VISIBLE: an always-dark map shows nothing below 25 % of light from a spell or carried lights. */
export async function partyCanSee(source: Installation, game: GameState, mapFlags: number) {
  if ((mapFlags & 3) !== ALWAYS_DARK) return true;
  return Math.min(Math.max(game.events.lightSpell?.strength ?? 0, await partyLight(source, game)), 100) >= 25;
}

// Trap_event / Do_trap in EVENTS.C: a lucky member escapes, others get the condition and 50–100 % of the damage
// (game-settings/survival.json trapDamagePercent).
export async function springTrap(source: Installation, game: GameState, data: Uint8Array, random = Math.random) {
  const [, condition, sexes, target, , member] = data;
  const damage = data[6] | data[7] << 8;
  const party = game.party ?? [];
  const victims = target === 0 ? party.slice(0, 1) : target === 1 ? party : party.filter(actor => actor.id === member);
  let success = false;
  const lucky: string[] = [];
  for (const victim of victims) {
    const stats = victim.stats;
    if (!stats || !(sexes & (1 << stats.sex)) || stats.conditions & 1) continue;
    success = true;
    const luck = (await effectiveStats(source, victim))!.attributes[5].value;
    if (Math.floor(random() * 100) < luck) {
      lucky.push(victim.name);
      continue;
    }
    if (condition < CONDITIONS.length) stats.conditions |= 1 << condition;
    if (damage) {
      const range = settings.survival.trapDamagePercent;
      const low = Math.floor(damage * range.min / 100), high = Math.max(low, Math.floor(damage * range.max / 100));
      stats.health.value = Math.max(0, stats.health.value - low - Math.floor(random() * (high - low + 1)));
      if (!stats.health.value) stats.conditions |= 1;
    }
  }
  const able = party.find(actor => !(actor.stats && actor.stats.conditions & 0x211));
  const leader = partyLeader(game);
  if (able && leader?.stats && leader.stats.conditions & 0x211) game.activeMember = able.id;
  return { success, lucky };
}

const NPCS_PER_MAP = 96;

// Remove_Member_event saves the departing character. Modes 0 and 2 hand their items back to the party.
/** EVENTS.C remove-member: modes 0 and 2 give the leaver's things to the party (APRES.C Distribute_char_items). With
 *  `distribute` the party picks them from a window holding the leaver's gear, backpack, gold and food, and what is
 *  left goes back to the leaver (Auto_move_packet_to_backpack); without it everything goes to the party. When the
 *  leader leaves, PRTLOGIC.C Remove_party_member has a new one chosen (`chooseLeader`) before the items are handed out,
 *  so the window opens on the new leader. */
export async function dismissMember(source: Installation, game: GameState, id: number, mode: number, returnSlot: number,
  distribute?: (member: PartyMember, contents: ChestContents) => Promise<void>, chooseLeader?: () => Promise<unknown>) {
  const party = game.party;
  const index = party?.findIndex(member => member.id === id) ?? -1;
  if (!party || index < 0 || party.length === 1) return false;
  await arrangeBackpacks(source, game);
  const wasLeader = partyLeader(game)?.id === id;
  const [member] = party.splice(index, 1);
  if (game.activeMember === id) game.activeMember = undefined;
  if (wasLeader) await chooseLeader?.();
  const slots = game.events.backpacks?.get(id) ?? [];
  const keepsItems = mode === 1 || mode === 3;
  let backpack = keepsItems ? slots : [];
  if (keepsItems) {
    for (const packet of slots) if (packet.item) removePacket(game.events, packet);
  } else if (distribute) {
    const pool: ItemPacket[] = [...member.equipment.map(({ slot: _, ...packet }) => packet), ...slots.filter(packet => packet.item && packet.count).map(packet => ({ ...packet }))];
    for (const packet of slots) if (packet.item) removePacket(game.events, packet);
    game.events.backpacks?.delete(id);
    const contents = await combatLootContents(source, { packets: pool, gold: member.gold, rations: member.rations });
    member.equipment = [];
    member.gold = member.rations = 0;
    await arrangeBackpacks(source, game);
    if (!chestEmpty(contents)) await distribute(member, contents);
    backpack = contents.slots.filter(packet => packet.item && packet.count);
    member.gold = contents.gold;
    member.rations = contents.rations;
  } else {
    // APRES.C Distribute_char_items: the leaver's gear, gold and food are left to the party.
    for (const { slot: _, ...packet } of member.equipment) storePacket(game.events, packet);
    member.equipment = [];
    for (const key of ['gold', 'rations'] as const) {
      if (member[key] && alterResources(game, key, member[key])) member[key] = 0;
    }
  }
  (game.departedMembers ??= new Map()).set(id, { member, backpack });
  game.events.backpacks?.delete(id);
  if (mode <= 1 && returnSlot !== 0xffff) {
    game.events.disabledNpcs?.delete(`${Math.floor(returnSlot / NPCS_PER_MAP) + 1}:${returnSlot % NPCS_PER_MAP}`);
  }
  await arrangeBackpacks(source, game);
  return true;
}

/** Grams per stored unit: gold is kept in tenths (2 g each, 20 g a coin), food in rations. */
export const RESOURCE_WEIGHT: Record<Resource, number> = { gold: 2, rations: 250 };

export async function carriedWeight(source: Installation, game: GameState, member: PartyMember) {
  // PRTLOGIC.C Get_carried_weight: gear counts once per slot; coins and food have weight too.
  const packets = [...member.equipment.map(packet => ({ ...packet, count: 1 })),
    ...(game.events.backpacks?.get(member.id) ?? [])].filter(packet => packet.item);
  const weights = await Promise.all(packets.map(async packet => (await source.item(packet.item)).weight * packet.count));
  return weights.reduce((a, b) => a + b, member.gold * RESOURCE_WEIGHT.gold + member.rations * RESOURCE_WEIGHT.rations);
}

const decorated = (packet: ItemPacket) => Boolean(packet.charges || packet.enchantments || packet.flags);
const matches = (a: ItemPacket, b: ItemPacket) => a.item === b.item &&
  (a.charges ?? 0) === (b.charges ?? 0) && (a.enchantments ?? 0) === (b.enchantments ?? 0) && (a.flags ?? 0) === (b.flags ?? 0);

export function backpack(progress: EventProgress): ItemPacket[] {
  return [...progress.inventory].flatMap(([item, total]) => {
    const extra = progress.packets?.get(item) ?? [];
    const plain = total - extra.reduce((sum, packet) => sum + packet.count, 0);
    return [...(plain > 0 ? [{ item, count: plain }] : []), ...extra.map(packet => ({ ...packet }))];
  });
}

export function storePacket(progress: Pick<EventProgress, 'inventory' | 'packets'>, packet: ItemPacket) {
  if (!packet.item || !packet.count) return;
  progress.inventory.set(packet.item, (progress.inventory.get(packet.item) ?? 0) + packet.count);
  if (!decorated(packet)) return;
  const packets = progress.packets ??= new Map<number, ItemPacket[]>();
  const current = packets.get(packet.item) ?? [];
  const previous = current.find(other => matches(other, packet));
  if (previous) previous.count += packet.count;
  else current.push({ ...packet });
  packets.set(packet.item, current);
}

export function removePacket(progress: Pick<EventProgress, 'inventory' | 'packets'>, packet: ItemPacket) {
  const total = progress.inventory.get(packet.item) ?? 0;
  const extra = progress.packets?.get(packet.item) ?? [];
  const matching = extra.find(other => matches(other, packet));
  const available = decorated(packet) ? matching?.count ?? 0
    : total - extra.reduce((sum, item) => sum + item.count, 0);
  if (packet.count > available) return false;
  if (matching) {
    matching.count -= packet.count;
    if (matching.count === 0) extra.splice(extra.indexOf(matching), 1);
    if (!extra.length) progress.packets?.delete(packet.item);
  }
  if (total === packet.count) progress.inventory.delete(packet.item);
  else progress.inventory.set(packet.item, total - packet.count);
  return true;
}

export function setPackCount(progress: EventProgress, item: number, count: number) {
  let change = count - (progress.inventory.get(item) ?? 0);
  if (change > 0) storePacket(progress, { item, count: change });
  else if (change < 0) {
    for (const packet of backpack(progress).filter(packet => packet.item === item)) {
      const count = Math.min(-change, packet.count);
      removePacket(progress, { ...packet, count });
      change += count;
      if (!change) break;
    }
  }
}

async function canStore(source: Installation, progress: EventProgress, members: number, incoming: ItemPacket[]) {
  if (!members) return true; // Reference maps and legacy inspector saves have no party.
  const packets = backpack(progress);
  const stackableById = new Map<number, boolean>();
  const isStackable = async (id: number) => {
    let value = stackableById.get(id);
    if (value === undefined) { value = (await source.item(id)).stackable; stackableById.set(id, value); }
    return value;
  };
  for (const packet of incoming) {
    if ((progress.inventory.get(packet.item) ?? 0) + packet.count > 65535) return false;
    const stackable = await isStackable(packet.item);
    const previous = packets.find(other => stackable ? other.item === packet.item : matches(other, packet));
    if (previous) previous.count += packet.count;
    else packets.push({ ...packet });
  }
  const slots = await Promise.all(packets.map(async packet =>
    await isStackable(packet.item) ? Math.ceil(packet.count / STACK_LIMIT) : packet.count));
  return slots.reduce((a, b) => a + b, 0) <= members * SLOTS;
}

/** CHEST.C: the chest as it is now. Its saved contents, else the initial ones; a chest emptied before chests were
 *  saved (only its bit is set) stays empty. */
export async function chestContents(source: Installation, game: GameState, id: number): Promise<ChestContents> {
  const chests = game.events.chests ??= new Map<number, ChestContents>();
  let chest = chests.get(id);
  if (!chest) {
    chest = game.events.lootedChests.has(id) ? { slots: backpackSlots([]), gold: 0, rations: 0 } : await source.chestSlots(id);
    chests.set(id, chest);
  }
  return chest;
}

export function chestEmpty(chest: ChestContents) {
  return !chest.gold && !chest.rations && chest.slots.every(packet => !packet.item || !packet.count);
}

/** APRES.C pools compatible stacks before opening the post-combat inventory. */
export async function combatLootContents(source: Installation, loot: Loot): Promise<ChestContents> {
  const slots: ItemPacket[] = [];
  for (const packet of loot.packets) {
    if (!packet.item || !packet.count) continue;
    const limit = (await source.item(packet.item)).stackable ? STACK_LIMIT : 1;
    let remaining = packet.count;
    for (const slot of slots) {
      if (limit === 1 || slot.item !== packet.item || slot.count >= limit) continue;
      const added = Math.min(remaining, limit - slot.count);
      slot.count += added;
      remaining -= added;
      if (!remaining) break;
    }
    while (remaining) {
      const count = Math.min(remaining, limit);
      slots.push({ ...packet, count });
      remaining -= count;
    }
  }
  const minimum = Math.max(SLOTS, Math.ceil(slots.length / 6) * 6);
  while (slots.length < minimum) slots.push(emptySlot());
  return { slots, gold: loot.gold, rations: loot.rations };
}

/** CHEST.C Take_item_from_chest: into a backpack slot; a different item there goes into the chest instead. */
export async function takeFromChest(source: Installation, game: GameState, chest: ChestContents, index: number, to: SlotRef,
  pieces?: number) {
  const incoming = chest.slots[index];
  if (!incoming?.item) return;
  const moving = portion(incoming, pieces);
  const { list, packet: current } = slotOf(game, to);
  if (current.item && current.item === incoming.item && (await source.item(incoming.item)).stackable) {
    const count = Math.min(moving, STACK_LIMIT - current.count);
    if (count <= 0) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
    storePacket(game.events, { ...current, count });
    list[to.slot] = { ...current, count: current.count + count };
    chest.slots[index] = incoming.count > count ? { ...incoming, count: incoming.count - count } : emptySlot();
  } else if (moving < incoming.count) {
    if (current.item) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
    storePacket(game.events, { ...incoming, count: moving });
    list[to.slot] = { ...incoming, count: moving };
    chest.slots[index] = { ...incoming, count: incoming.count - moving };
  } else {
    if (current.item && !removePacket(game.events, current)) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
    chest.slots[index] = current.item ? { ...current } : emptySlot();
    storePacket(game.events, { ...incoming });
    list[to.slot] = { ...incoming };
  }
  await arrangeBackpacks(source, game);
}

/** Into the member's backpack: onto a matching stack, else the first free slot. */
export async function takeFromChestTo(source: Installation, game: GameState, chest: ChestContents, index: number, member: number,
  pieces?: number) {
  const incoming = chest.slots[index];
  const list = game.events.backpacks?.get(member);
  if (!incoming?.item || !list) return;
  const moving = portion(incoming, pieces);
  const stackable = (await source.item(incoming.item)).stackable;
  const slot = [stackable ? list.findIndex(other => other.item === incoming.item && other.count + moving <= STACK_LIMIT) : -1,
    list.findIndex(other => !other.item)].find(found => found >= 0);
  if (slot === undefined) throw new Error(tr('Batoh postavy je plný.', 'The character\'s backpack is full.'));
  await takeFromChest(source, game, chest, index, { member, slot }, moving);
}

/** Detaches `count` pieces from a backpack, body, or chest slot (DOS Drag_packet) with a rollback helper. */
export async function liftItemPacket(source: Installation, game: GameState,
  origin: { kind: 'pack'; ref: SlotRef; count?: number }
    | { kind: 'body'; member: number; slot: number }
    | { kind: 'chest'; chest: ChestContents; slot: number; count?: number }) {
  if (origin.kind === 'pack') {
    const { list, packet } = slotOf(game, origin.ref);
    if (!packet.item || !packet.count) throw new Error(tr('Slot je prázdný.', 'The slot is empty.'));
    const moving = portion(packet, origin.count);
    const lifted: ItemPacket = { ...packet, count: moving };
    const before = { ...packet };
    if (!removePacket(game.events, lifted)) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
    list[origin.ref.slot] = packet.count > moving ? { ...packet, count: packet.count - moving } : emptySlot();
    return {
      packet: lifted,
      restore: async () => {
        storePacket(game.events, lifted);
        list[origin.ref.slot] = before;
        await arrangeBackpacks(source, game);
      },
    };
  }
  if (origin.kind === 'body') {
    const member = game.party?.find(other => other.id === origin.member);
    const packet = member?.equipment.find(entry => entry.slot === origin.slot);
    if (!member || !packet) throw new Error(tr('Slot je prázdný.', 'The slot is empty.'));
    if ((packet.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
    const { slot: _, ...lifted } = packet;
    member.equipment = member.equipment.filter(entry => entry !== packet);
    await clampVitals(source, member);
    return {
      packet: lifted,
      restore: async () => {
        member.equipment = [...member.equipment, { ...lifted, slot: origin.slot }];
        await clampVitals(source, member);
      },
    };
  }
  const packet = origin.chest.slots[origin.slot];
  if (!packet?.item || !packet.count) throw new Error(tr('Slot je prázdný.', 'The slot is empty.'));
  const moving = portion(packet, origin.count);
  const lifted: ItemPacket = { ...packet, count: moving };
  const before = { ...packet };
  origin.chest.slots[origin.slot] = packet.count > moving ? { ...packet, count: packet.count - moving } : emptySlot();
  return {
    packet: lifted,
    restore: async () => { origin.chest.slots[origin.slot] = before; },
  };
}

/** INVITEMS.C Drop_on_backpack_item: places a detached packet into `to`, merging stacks or returning the displaced slot
 *  item (so it stays in hand on the cursor). */
export async function placePacketInBackpack(source: Installation, game: GameState, packet: ItemPacket, to: SlotRef):
  Promise<{ placed: number; displaced?: ItemPacket; remainder?: ItemPacket }> {
  const { list, packet: target } = slotOf(game, to);
  const stackable = (await source.item(packet.item)).stackable;
  if (!target.item || !target.count) {
    storePacket(game.events, { ...packet });
    list[to.slot] = { ...packet };
    return { placed: packet.count };
  }
  if (stackable && target.item === packet.item && target.count < STACK_LIMIT) {
    const added = Math.min(packet.count, STACK_LIMIT - target.count);
    storePacket(game.events, { ...target, count: added });
    list[to.slot] = { ...target, count: target.count + added };
    const left = packet.count - added;
    return { placed: added, ...(left > 0 ? { remainder: { ...packet, count: left } } : {}) };
  }
  const displaced = { ...target };
  if (!removePacket(game.events, displaced)) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
  storePacket(game.events, { ...packet });
  list[to.slot] = { ...packet };
  return { placed: packet.count, displaced };
}

/** INVITEMS.C Drop_on_body_item: equips a detached packet onto `member` (auto-selecting a slot when `target` is omitted)
 *  and returns any displaced worn item so it stays in hand. */
export async function placePacketOnBody(source: Installation, game: GameState, member: PartyMember, packet: ItemPacket,
  target?: number): Promise<{ slot: number; placed: number; displaced?: ItemPacket; remainder?: ItemPacket }> {
  const { slot, previous, count } = await resolveEquipTarget(source, game, member, packet, target);
  if (previous && packet.count > count) {
    throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
  }
  const displaced = previous ? (({ slot: _, ...rest }) => rest)(previous) : undefined;
  member.equipment = [...member.equipment.filter(entry => entry !== previous), { ...packet, count, slot }];
  await clampVitals(source, member);
  const left = packet.count - count;
  return {
    slot,
    placed: count,
    ...(displaced ? { displaced } : {}),
    ...(left > 0 ? { remainder: { ...packet, count: left } } : {}),
  };
}

/** CHEST.C / APRES.C Drop_on_chest_item: places a detached packet into chest slot `index`, merging stacks or returning
 *  the displaced chest item so it stays in hand. */
export async function placePacketInChest(source: Installation, chest: ChestContents, packet: ItemPacket, index: number):
  Promise<{ placed: number; displaced?: ItemPacket; remainder?: ItemPacket }> {
  const target = chest.slots[index];
  if (!target) throw new Error(tr('Slot truhly neexistuje.', 'This chest slot does not exist.'));
  const stackable = (await source.item(packet.item)).stackable;
  if (!target.item || !target.count) {
    chest.slots[index] = { ...packet };
    return { placed: packet.count };
  }
  if (stackable && target.item === packet.item && target.count < STACK_LIMIT) {
    const added = Math.min(packet.count, STACK_LIMIT - target.count);
    chest.slots[index] = { ...target, count: target.count + added };
    const left = packet.count - added;
    return { placed: added, ...(left > 0 ? { remainder: { ...packet, count: left } } : {}) };
  }
  const displaced = { ...target };
  chest.slots[index] = { ...packet };
  return { placed: packet.count, displaced };
}

/** STATAREA.C Drop_Party_member_object: places a detached packet into a matching stack or free slot in `memberId`'s backpack. */
export async function placePacketInMemberBackpack(source: Installation, game: GameState, packet: ItemPacket, memberId: number):
  Promise<{ slot: number; placed: number; remainder?: ItemPacket }> {
  const list = game.events.backpacks?.get(memberId);
  if (!list) throw new Error(tr('Batoh postavy neexistuje.', 'The character\'s backpack does not exist.'));
  const stackable = (await source.item(packet.item)).stackable;
  const slot = [
    stackable ? list.findIndex(other => other.item === packet.item && other.count < STACK_LIMIT) : -1,
    list.findIndex(other => !other.item || !other.count),
  ].find(found => found >= 0);
  if (slot === undefined) throw new Error(tr('Batoh postavy je plný.', 'The character\'s backpack is full.'));
  const result = await placePacketInBackpack(source, game, packet, { member: memberId, slot });
  return { slot, placed: result.placed, ...(result.remainder ? { remainder: result.remainder } : {}) };
}

/** INVITEMS.C Drop_on_body_item with CHEST_ITEM_DD_DATA_ID / APRES_ITEM_DD_DATA_ID: equips directly from a chest or
 *  combat loot onto a member's body slot (auto-selecting a slot when `target` is omitted). */
export async function equipFromChest(source: Installation, game: GameState, member: PartyMember, chest: ChestContents,
  index: number, target?: number, pieces?: number, { junkpile = false } = {}) {
  const incoming = chest.slots[index];
  if (!incoming?.item || !incoming.count) return;
  const moving = portion(incoming, pieces);
  const { slot, previous, count } = await resolveEquipTarget(source, game, member, { ...incoming, count: moving }, target);
  if (previous) {
    const { slot: _, ...removed } = previous;
    const emptiesSlot = incoming.count === count;
    if (!junkpile && emptiesSlot) {
      chest.slots[index] = removed;
    } else if (!junkpile) {
      const freeChest = chest.slots.findIndex(entry => !entry.item || !entry.count);
      if (freeChest >= 0) {
        chest.slots[index] = { ...incoming, count: incoming.count - count };
        chest.slots[freeChest] = removed;
      } else if (await canStore(source, game.events, game.party!.length, [removed])) {
        chest.slots[index] = { ...incoming, count: incoming.count - count };
        storePacket(game.events, removed);
      } else throw new Error(tr('Truhla i batoh jsou plné.', 'Both the chest and the backpack are full.'));
    } else {
      if (!await canStore(source, game.events, game.party!.length, [removed])) {
        throw new Error(tr('Batoh je plný.', 'The backpack is full.'));
      }
      chest.slots[index] = emptiesSlot ? emptySlot() : { ...incoming, count: incoming.count - count };
      storePacket(game.events, removed);
    }
  } else {
    chest.slots[index] = incoming.count > count ? { ...incoming, count: incoming.count - count } : emptySlot();
  }
  member.equipment = [...member.equipment.filter(entry => entry !== previous), { ...incoming, count, slot }];
  await clampVitals(source, member);
  await arrangeBackpacks(source, game);
}

/** CHEST.C / APRES.C Drop_on_chest_item with BODY_ITEM_DD_DATA_ID: moves an equipped item directly into a chest slot
 *  (swapping with an equippable item already in that slot when possible). */
export async function putBodyInChest(source: Installation, game: GameState, member: PartyMember, bodySlot: number,
  chest: ChestContents, index?: number) {
  const packet = member.equipment.find(entry => entry.slot === bodySlot);
  if (!packet || !game.party?.includes(member)) return;
  if ((packet.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
  const { slot: _, ...removed } = packet;
  const stackable = (await source.item(packet.item)).stackable;
  const fits = (other: ItemPacket) => stackable && other.item === packet.item && other.count + packet.count <= STACK_LIMIT;
  const target = index ?? [chest.slots.findIndex(fits), chest.slots.findIndex(other => !other.item)].find(found => found >= 0);
  if (target === undefined) throw new Error(tr('Truhla je plná.', 'The chest is full.'));
  const current = chest.slots[target];
  if (current.item && fits(current)) {
    chest.slots[target] = { ...current, count: current.count + packet.count };
    member.equipment = member.equipment.filter(entry => entry !== packet);
    await clampVitals(source, member);
    return;
  }
  if (!current.item) {
    chest.slots[target] = removed;
    member.equipment = member.equipment.filter(entry => entry !== packet);
    await clampVitals(source, member);
    return;
  }
  const { count } = await resolveEquipTarget(source, game, member, current, bodySlot, packet);
  if (current.count !== count) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
  chest.slots[target] = removed;
  member.equipment = [...member.equipment.filter(entry => entry !== packet), { ...current, count, slot: bodySlot }];
  await clampVitals(source, member);
}

/** INVITEMS.C Drop_on_body_item with BODY_ITEM_DD_DATA_ID: moves or swaps equipped gear between body slots (same
 *  character, e.g. finger-to-finger or hand-to-tail, or directly between two party members). */
export async function moveBodyToBody(source: Installation, game: GameState, fromMember: PartyMember, fromSlot: number,
  toMember: PartyMember, toSlot?: number) {
  const packet = fromMember.equipment.find(entry => entry.slot === fromSlot);
  if (!packet || !game.party?.includes(fromMember) || !game.party?.includes(toMember)) return;
  if (fromMember === toMember && toSlot === fromSlot) return;
  if ((packet.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
  const ignore = fromMember === toMember ? packet : undefined;
  const { slot, previous, count } = await resolveEquipTarget(source, game, toMember, packet, toSlot, ignore);
  if (fromMember === toMember && slot === fromSlot) return;
  if (previous) {
    if ((previous.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
    await resolveEquipTarget(source, game, fromMember, previous, fromSlot, packet);
    if (fromMember === toMember) {
      fromMember.equipment = [
        ...fromMember.equipment.filter(entry => entry !== packet && entry !== previous),
        { ...packet, count, slot },
        { ...previous, slot: fromSlot },
      ];
    } else {
      fromMember.equipment = [...fromMember.equipment.filter(entry => entry !== packet), { ...previous, slot: fromSlot }];
      toMember.equipment = [...toMember.equipment.filter(entry => entry !== previous), { ...packet, count, slot }];
    }
  } else {
    fromMember.equipment = fromMember.equipment.filter(entry => entry !== packet);
    toMember.equipment = [...toMember.equipment, { ...packet, count, slot }];
  }
  await clampVitals(source, fromMember);
  if (toMember !== fromMember) await clampVitals(source, toMember);
}

/** CHEST.C Put_item_in_chest: into a chest slot (onto a matching stack, else swapping), or the first fitting one. */
export async function putInChest(source: Installation, game: GameState, chest: ChestContents, from: SlotRef, index?: number,
  pieces?: number) {
  const { list, packet } = slotOf(game, from);
  if (!packet.item) return;
  const moving = portion(packet, pieces);
  const part = { ...packet, count: moving };
  const rest = moving < packet.count ? { ...packet, count: packet.count - moving } : emptySlot();
  const stackable = (await source.item(packet.item)).stackable;
  const fits = (other: ItemPacket) => stackable && other.item === packet.item && other.count + moving <= STACK_LIMIT;
  const target = index ?? [chest.slots.findIndex(fits), chest.slots.findIndex(other => !other.item)].find(found => found >= 0);
  if (target === undefined) throw new Error(tr('Truhla je plná.', 'The chest is full.'));
  const current = chest.slots[target];
  if (rest.item && current.item && !fits(current)) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
  if (!removePacket(game.events, part)) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
  if (current.item && fits(current)) {
    chest.slots[target] = { ...current, count: current.count + moving };
    list[from.slot] = rest;
  } else {
    chest.slots[target] = part;
    list[from.slot] = current.item ? { ...current } : rest;
    if (current.item) storePacket(game.events, { ...current });
  }
  await arrangeBackpacks(source, game);
}

/** Within the chest: onto a matching stack, else swap the two slots; part of a stack goes only onto an empty or matching slot. */
export async function moveInChest(source: Installation, chest: ChestContents, from: number, to: number, pieces?: number) {
  const origin = chest.slots[from], target = chest.slots[to];
  if (!origin?.item || from === to) return;
  const stackable = (await source.item(origin.item)).stackable;
  const moving = portion(origin, pieces);
  if (moving < origin.count) {
    if (target.item && !(stackable && origin.item === target.item)) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
    const count = Math.min(moving, STACK_LIMIT - (target.item ? target.count : 0));
    if (count <= 0) throw new Error(tr('Na toto místo se už nic nevejde.', 'There is no room for it here.'));
    chest.slots[to] = { ...(target.item ? target : origin), count: (target.item ? target.count : 0) + count };
    chest.slots[from] = { ...origin, count: origin.count - count };
    return;
  }
  if (target.item && stackable && origin.item === target.item && target.count < STACK_LIMIT) {
    const count = Math.min(origin.count, STACK_LIMIT - target.count);
    chest.slots[to] = { ...target, count: target.count + count };
    chest.slots[from] = origin.count > count ? { ...origin, count: origin.count - count } : emptySlot();
  } else [chest.slots[from], chest.slots[to]] = [target, origin];
}

export type Resource = 'gold' | 'rations';
export type ResourceBalance = Pick<PartyMember, Resource>;

/** Gold is counted in tenths; leave any excess at the source until the player picks another target. */
export function transferResource(source: ResourceBalance, target: ResourceBalance, key: Resource, count: number) {
  if (source === target) return 0;
  const amount = Math.min(count, source[key], 32767 - target[key]);
  if (amount <= 0) return 0;
  source[key] -= amount;
  target[key] += amount;
  return amount;
}

export function partyTotal(game: GameState, key: 'gold' | 'rations') {
  return game.party?.reduce((total, member) => total + member[key], 0) ?? 0;
}

export function alterResources(game: GameState, key: 'gold' | 'rations', delta: number) {
  if (!game.party || partyTotal(game, key) + delta < 0
    || partyTotal(game, key) + delta > game.party.length * 32767) return false;
  const sign = Math.sign(delta);
  let left = Math.abs(delta);
  for (const member of game.party) {
    const amount = Math.min(left, sign < 0 ? member[key] : 32767 - member[key]);
    member[key] += sign * amount;
    left -= amount;
  }
  return true;
}

export function equippedCount(game: GameState, id: number) {
  return game.party?.reduce((sum, member) =>
    sum + member.equipment.reduce((total, packet) => total + (packet.item === id ? packet.count : 0), 0), 0) ?? 0;
}

export function confiscateEquipment(game: GameState, id: number, count: number) {
  for (const member of game.party ?? []) {
    for (const packet of member.equipment.filter(packet => packet.item === id)) {
      const removed = Math.min(count, packet.count);
      packet.count -= removed;
      count -= removed;
    }
    member.equipment = member.equipment.filter(packet => packet.count > 0);
    if (!count) break;
  }
}

export async function canTake(source: Installation, game: GameState, loot: Loot, progress = game.events) {
  const size = game.party?.length ?? 0;
  if (loot.gold + partyTotal(game, 'gold') > size * 32767 || loot.rations + partyTotal(game, 'rations') > size * 32767) return false;
  return canStore(source, progress, size, loot.packets);
}

export function goldLabel(value: number) {
  return (value / 10).toLocaleString(locale, { maximumFractionDigits: 1 }) + tr(' zl.', ' gold');
}

export async function effectiveStats(source: Installation, member: PartyMember) {
  const stats = member.stats ? structuredClone(member.stats) : undefined;
  if (!stats) return;
  if (stats.conditions & EXHAUSTED) {
    // PRTLOGIC.C Do_camp_logic: exhaustion leaves ¾ of the strength and half of every other attribute and skill
    // until the next rest (Recuperate restores them).
    const { strengthPercent, attributesPercent, skillsPercent } = settings.survival.exhaustion;
    stats.attributes.forEach((rating, index) => {
      rating.value = Math.trunc(rating.value * (index ? attributesPercent : strengthPercent) / 100);
    });
    for (const rating of stats.skills) rating.value = Math.trunc(rating.value * skillsPercent / 100);
  }
  for (const packet of member.equipment) {
    if ((packet.flags ?? 0) & BROKEN) continue;
    const item = await source.item(packet.item);
    // PRTLOGIC.C Get_attribute, Get_skill, Get_max_LP/SP: cursed items take their bonuses away instead.
    const sign = (packet.flags ?? 0) & CURSED ? -1 : 1;
    stats.health.max += sign * item.health;
    stats.magic.max += sign * item.magic;
    stats.protection += item.protection;
    stats.damage += item.damage;
    if (stats.attributes[item.attribute]) stats.attributes[item.attribute].value += sign * item.attributeBonus;
    if (stats.skills[item.skill]) stats.skills[item.skill].value += sign * item.skillBonus;
    if (stats.skills[item.skillTax1]) stats.skills[item.skillTax1].value -= item.malus1;
    if (stats.skills[item.skillTax2]) stats.skills[item.skillTax2].value -= item.malus2;
  }
  return stats;
}

async function clampVitals(source: Installation, member: PartyMember) {
  const stats = await effectiveStats(source, member);
  if (stats && member.stats) {
    member.stats.health.value = Math.min(member.stats.health.value, stats.health.max);
    member.stats.magic.value = Math.min(member.stats.magic.value, stats.magic.max);
  }
}

async function resolveEquipTarget(source: Installation, game: GameState, member: PartyMember, packet: ItemPacket,
  target?: number, ignore?: PartyMember['equipment'][number]) {
  const item = await source.item(packet.item);
  const stats = member.stats;
  if (!game.party?.includes(member) || !stats || item.slot < 1 || item.slot > 10) throw new Error(tr('Tento předmět nelze nasadit.', 'This item cannot be equipped.'));
  if ((packet.flags ?? 0) & BROKEN) throw new Error(tr('Poškozený předmět nelze nasadit.', 'A broken item cannot be equipped.'));
  if (!(item.classes & (1 << stats.profession)) || !(item.sex & (1 << stats.sex))) {
    throw new Error(tr('Tato postava nemůže předmět nosit.', 'This character cannot wear this item.'));
  }
  const occupied = (slot: number) => member.equipment.find(entry => entry.slot === slot && entry !== ignore);
  const slots = item.slot === 10 ? (stats.race === 1 ? [3, 2] : [3])
    : item.slot === 7 || item.slot === 9 ? [item.slot - 1, item.slot === 7 ? 8 : 6] : [item.slot - 1];
  if (stats.race !== 1 && slots[0] === 2) throw new Error(tr('Tato postava nemá ocas.', 'This character has no tail.'));
  if (target !== undefined && !slots.includes(target)) throw new Error(tr('Sem tento předmět nepatří.', 'This item does not go here.'));
  const slot = target ?? slots.find(candidate => !occupied(candidate)) ?? slots[0];
  const previous = occupied(slot);
  if ((previous?.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
  const hands = await Promise.all(member.equipment
    .filter(entry => entry !== previous && entry !== ignore)
    .map(async entry => (await source.item(entry.item)).hands));
  if (hands.reduce((a, b) => a + b, item.hands) > (stats.race === 1 ? 3 : 2)) {
    throw new Error(tr('Postava nemá dost volných rukou.', 'Not enough hands free.'));
  }
  const count = item.type === 7 || (item.type === 6 && item.consumed) ? Math.min(packet.count, STACK_LIMIT) : 1;
  return { item, slot, previous, count };
}

export async function equip(source: Installation, game: GameState, member: PartyMember, packet: ItemPacket, target?: number) {
  const { slot, previous, count } = await resolveEquipTarget(source, game, member, packet, target);
  const draft = structuredClone(game.events);
  if (!removePacket(draft, { ...packet, count })) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
  if (previous && !await canStore(source, draft, game.party!.length, [previous])) throw new Error(tr('Batoh je plný.', 'The backpack is full.'));
  if (previous) {
    const { slot: _, ...removed } = previous;
    storePacket(draft, removed);
  }
  game.events.inventory = draft.inventory;
  game.events.packets = draft.packets;
  member.equipment = [...member.equipment.filter(entry => entry !== previous), { ...packet, count, slot }];
  await clampVitals(source, member);
  return count;
}

export async function unequip(source: Installation, game: GameState, member: PartyMember, slot: number) {
  const packet = member.equipment.find(packet => packet.slot === slot);
  if (!packet || !game.party?.includes(member)) return;
  if ((packet.flags ?? 0) & CURSED) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
  if (!await canStore(source, game.events, game.party.length, [packet])) throw new Error(tr('Batoh je plný.', 'The backpack is full.'));
  const { slot: _, ...removed } = packet;
  storePacket(game.events, removed);
  member.equipment = member.equipment.filter(packet => packet.slot !== slot);
  await clampVitals(source, member);
}

export async function merchantStock(source: Installation, game: GameState, id: number) {
  const all = game.events.merchantStocks ??= new Map<number, ItemPacket[]>();
  let stock = all.get(id);
  if (!stock) {
    stock = await source.merchant(id);
    all.set(id, stock);
  }
  return stock;
}

/** Where a new packet would go in a member's backpack: the given slot first, then matching stacks, then free slots
 *  (one per piece for items that do not stack). Undefined when it does not fit. */
async function backpackPlacements(source: Installation, list: ItemPacket[], packet: ItemPacket, slot?: number) {
  const limit = (await source.item(packet.item)).stackable ? STACK_LIMIT : 1;
  const compatible = (other: ItemPacket) => limit > 1 ? other.item === packet.item : matches(other, packet);
  const order = [...new Set([...(slot === undefined ? [] : [slot]),
    ...list.flatMap((other, index) => other.item && compatible(other) ? [index] : []),
    ...list.flatMap((other, index) => other.item ? [] : [index])])];
  const placements = new Map<number, number>();
  let left = packet.count;
  for (const index of order) {
    const other = list[index];
    if (!left) break;
    if (other.item && !compatible(other)) continue;
    const count = Math.min(left, limit - (other.item ? other.count : 0));
    if (count <= 0) continue;
    placements.set(index, count);
    left -= count;
  }
  return left ? undefined : placements;
}

/** How many pieces of an item still fit in a member's backpack (Count_nr_items_that_will_fit_in_backpack). */
export async function backpackRoom(source: Installation, game: GameState, member: number, packet: ItemPacket) {
  const list = game.events.backpacks?.get(member) ?? [];
  const limit = (await source.item(packet.item)).stackable ? STACK_LIMIT : 1;
  return list.reduce((room, other) => room + (!other.item ? limit : (limit > 1 ? other.item === packet.item : matches(other, packet)) ? Math.max(0, limit - other.count) : 0), 0);
}

/** MERCHANT.C PUM_Buy_merchant_item: bought pieces go into the member's backpack, the given slot first. */
export async function buyInto(source: Installation, game: GameState, shop: number, rate: number, slot: number, count: number,
  member: number, target?: number) {
  const stock = await merchantStock(source, game, shop);
  const item = stock[slot];
  if (!item?.item || !Number.isInteger(count) || count < 1 || count > (item.count === 255 ? STACK_LIMIT : item.count)) {
    throw new Error(tr('Obchodník nemá tolik kusů.', 'The merchant does not have that many.'));
  }
  const price = count * merchantPrice((await source.item(item.item)).price, rate);
  if (partyTotal(game, 'gold') < price) throw new Error(tr('Družina nemá dost peněz.', 'The party does not have enough gold.'));
  const list = game.events.backpacks?.get(member);
  const packet = { ...item, count };
  const placements = list && await backpackPlacements(source, list, packet, target);
  if (!list || !placements) throw new Error(tr('Batoh postavy je plný.', 'The character\'s backpack is full.'));
  alterResources(game, 'gold', -price);
  for (const [index, pieces] of placements) {
    const current = list[index];
    storePacket(game.events, { ...(current.item ? current : packet), count: pieces });
    list[index] = current.item ? { ...current, count: current.count + pieces } : { ...packet, count: pieces };
  }
  if (item.count !== 255) {
    item.count -= count;
    if (!item.count) stock[slot] = { item: 0, count: 0 };
  }
  await arrangeBackpacks(source, game);
}

export function merchantPrice(value: number, rate: number, selling = false) {
  const { buyPriceDivisor, sellPriceDivisor } = settings.economy;
  return Math.max(1, Math.floor(value * rate / (selling ? sellPriceDivisor : buyPriceDivisor)));
}

export async function buy(source: Installation, game: GameState, shop: number, rate: number, slot: number, count: number) {
  const stock = await merchantStock(source, game, shop);
  const item = stock[slot];
  if (!item?.item || !Number.isInteger(count) || count < 1 || count > (item.count === 255 ? STACK_LIMIT : item.count)) {
    throw new Error(tr('Obchodník nemá tolik kusů.', 'The merchant does not have that many.'));
  }
  const price = count * merchantPrice((await source.item(item.item)).price, rate);
  if (partyTotal(game, 'gold') < price) throw new Error(tr('Družina nemá dost peněz.', 'The party does not have enough gold.'));
  if (!await canStore(source, game.events, game.party?.length ?? 0, [{ ...item, count }])) throw new Error(tr('Batoh je plný.', 'The backpack is full.'));
  alterResources(game, 'gold', -price);
  storePacket(game.events, { ...item, count });
  if (item.count !== 255) {
    item.count -= count;
    if (!item.count) stock[slot] = { item: 0, count: 0 };
  }
}

export function merchantSaleRoom(stock: ItemPacket[], packet: ItemPacket, stackable = false) {
  if (stock.some(entry => !entry.count)) return STACK_LIMIT;
  return stock.reduce((room, entry) => (stackable ? entry.item === packet.item : matches(entry, packet))
    ? Math.max(room, entry.count === 255 ? STACK_LIMIT : STACK_LIMIT - entry.count) : room, 0);
}

function merchantSaleSlot(stock: ItemPacket[], packet: ItemPacket, stackable: boolean) {
  const matching = stock.findIndex(other => (stackable ? other.item === packet.item : matches(other, packet))
    && (other.count === 255 || other.count + packet.count <= STACK_LIMIT));
  return matching >= 0 ? matching : stock.findIndex(other => !other.count);
}

export async function sell(source: Installation, game: GameState, shop: number, rate: number, packet: ItemPacket, body?: ItemLocation) {
  const item = await source.item(packet.item);
  const price = merchantPrice(item.price, rate, true);
  if (!Number.isInteger(packet.count) || packet.count < 1 || price <= 1 || item.flags & 2 || (packet.flags ?? 0) & (BROKEN | CURSED)) {
    throw new Error(tr('Tento předmět nelze prodat.', 'This item cannot be sold.'));
  }
  const stock = await merchantStock(source, game, shop);
  const target = merchantSaleSlot(stock, packet, item.stackable);
  if (target < 0 || (!stock[target].count && packet.count > STACK_LIMIT)) throw new Error(tr('Obchodník nemá místo.', 'The merchant has no storage room left.'));
  if (partyTotal(game, 'gold') + price * packet.count > (game.party?.length ?? 0) * 32767) {
    throw new Error(tr('Družina neunese více peněz.', 'The party cannot carry that much gold.'));
  }
  if (body?.body) {
    const current = itemPacketAt(game, body);
    if (!current || !matches(current, packet) || current.count < packet.count) throw new Error(tr('Předmět už není nasazený.', 'The item is no longer equipped.'));
    const left = current.count - packet.count;
    await changePacket(source, game, body, left ? { ...current, count: left } : undefined);
  } else if (!removePacket(game.events, packet)) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
  alterResources(game, 'gold', price * packet.count);
  if (stock[target].count !== 255) stock[target] = { ...packet, count: stock[target].count + packet.count };
}

export async function sellFromBackpack(source: Installation, game: GameState, shop: number, rate: number, from: SlotRef, count: number) {
  const { list, packet } = slotOf(game, from);
  if (!packet.item || count > packet.count) throw new Error(tr('Předmět už v batohu není.', 'The item is no longer in the backpack.'));
  await sell(source, game, shop, rate, { ...packet, count });
  list[from.slot] = packet.count > count ? { ...packet, count: packet.count - count } : emptySlot();
  await arrangeBackpacks(source, game);
}

export function timeLabel(progress: EventProgress) {
  if (progress.hour === undefined) return '–';
  const minute = Math.floor((progress.clockStep ?? 0) * 60 / STEPS_PER_HOUR);
  return `${progress.hour}:${String(minute).padStart(2, '0')}`;
}

export function advanceTime(game: GameState, steps: number) {
  const progress = game.events;
  const next = (progress.clockStep ?? 0) + steps;
  const hours = Math.floor(next / STEPS_PER_HOUR);
  const hour = (progress.hour ?? 8) + hours;
  progress.hour = hour % 24;
  progress.clockStep = next % STEPS_PER_HOUR;
  progress.day = (progress.day ?? 1) + Math.floor(hour / 24);
  // GAMETIME.C Next_hour → MAGIC.C Update_temporary_spells: the light and the members' temporary spells lose an hour
  // on every full hour, so a spell of one hour cast at 8:26 ends at 9:00 (DOS saves 12 and 13 of 25 Nov 2026).
  if (!hours) return hours;
  const spent = hours * STEPS_PER_HOUR;
  if (progress.lightSpell) {
    progress.lightSpell.steps = Math.max(0, progress.lightSpell.steps - spent);
    if (!progress.lightSpell.steps) progress.lightSpell = undefined;
  }
  for (const [id, spells] of game.temporarySpells ?? []) {
    const active = spells.map(spell => ({ ...spell, steps: spell.steps - spent })).filter(spell => spell.steps > 0);
    if (active.length) game.temporarySpells!.set(id, active);
    else game.temporarySpells!.delete(id);
  }
  return hours;
}

// GAME.H conditions and PRTLOGIC.H TIRED_DURATION / EXHAUSTED_DURATION (hours without rest).
const UNCONSCIOUS = 1, POISONED = 1 << 1, DISEASED = 1 << 2, EXHAUSTED = 1 << 3;

/** What an hour did to the party: damage per member and the system texts to show. */
export interface HourReport { damage: Map<PartyMember, number>; texts: number[] }

const alive = (member: PartyMember) => Boolean(member.stats && !(member.stats.conditions & UNCONSCIOUS) && member.stats.health.value > 0);

/** PRTLOGIC.C Do_damage outside combat: life points lost, unconscious at 0. */
function hurt(member: PartyMember, amount: number, report: HourReport) {
  const stats = member.stats!;
  const points = Math.min(stats.health.value, Math.max(0, amount));
  stats.health.value -= points;
  if (!stats.health.value) stats.conditions |= UNCONSCIOUS;
  if (points) report.damage.set(member, (report.damage.get(member) ?? 0) + points);
}

/** GAMETIME.C Next_hour after the clock has moved on an hour: carried lights burn down (Update_party_light), poison
 *  hurts (Do_poison_logic) and, unless the party waits or is on the spaceship, the hours without rest count and every
 *  second hour make the party tired and then exhausted (Do_camp_logic). */
export async function nextHour(source: Installation, game: GameState, { waiting = false, spaceship = false } = {}) {
  const report: HourReport = { damage: new Map(), texts: [] };
  const party = game.party ?? [];
  for (const member of party) {
    for (const packet of [...member.equipment]) {
      if ((await source.item(packet.item)).type !== LIGHT_ITEM) continue;
      // Charges 255 never run out; the count is a byte, so a light without charges wraps round to 255.
      const charges = packet.charges ?? 0;
      if (charges === 255) continue;
      const left = (charges + 255) % 256;
      if (left) packet.charges = left;
      else member.equipment.splice(member.equipment.indexOf(packet), 1);
    }
    const backpack = game.events.backpacks?.get(member.id);
    if (!backpack) continue;
    for (let slot = 0; slot < backpack.length; slot++) {
      const packet = backpack[slot];
      if (!packet?.item || !packet.count) continue;
      if ((await source.item(packet.item)).type !== LIGHT_ITEM) continue;
      const charges = packet.charges ?? 0;
      if (charges === 255) continue;
      const left = (charges + 255) % 256;
      if (left) {
        removePacket(game.events, packet);
        const updated = { ...packet, charges: left };
        storePacket(game.events, updated);
        backpack[slot] = updated;
      } else {
        removePacket(game.events, packet);
        backpack[slot] = emptySlot();
      }
    }
  }
  // Do_poison_logic: max(1, rand() % 6) life points for every poisoned member still standing.
  const poison = settings.survival.poisonDamagePerHour;
  for (const member of party) {
    if (alive(member) && member.stats!.conditions & POISONED) hurt(member, Math.max(poison.min, Math.floor(Math.random() * (poison.max + 1))), report);
  }
  if (!waiting && !spaceship) {
    const progress = game.events;
    progress.campHours = Math.min(255, (progress.campHours ?? 0) + 1);
    const { tiredAfterHours, exhaustedAfterHours, exhaustion } = settings.survival;
    if ((progress.hour ?? 0) % 2) {
      if (progress.campHours > exhaustedAfterHours) {
        let exhausted = 0;
        for (const member of party.filter(alive)) {
          if (member.stats!.conditions & EXHAUSTED) hurt(member, Math.trunc(member.stats!.health.value * exhaustion.damagePercent / 100), report);
          else { member.stats!.conditions |= EXHAUSTED; exhausted++; }
        }
        if (exhausted) report.texts.push(733);
      } else if (progress.campHours > tiredAfterHours) report.texts.push(732);
    }
  }
  return report;
}

/** PRTLOGIC.C Do_diseased_logic when the party makes camp: a random attribute (not the age) of every diseased member
 *  drops by one for good. */
function diseasedLogic(game: GameState) {
  const struck: PartyMember[] = [];
  for (const member of game.party ?? []) {
    if (!alive(member) || !(member.stats!.conditions & DISEASED)) continue;
    const attributes = member.stats!.attributes;
    const rating = attributes[Math.floor(Math.random() * (attributes.length - 1))];
    if (rating) rating.value = Math.max(0, rating.value - settings.survival.diseaseAttributeLoss);
    struck.push(member);
  }
  return struck;
}

/** PRTLOGIC.C Character_is_overweight: the first member carrying at least 1000 g per point of strength (as it counts
 *  now, with items and exhaustion). */
export async function overweightMember(source: Installation, game: GameState) {
  for (const member of game.party ?? []) {
    const stats = await effectiveStats(source, member);
    if (stats && await carriedWeight(source, game, member) >= 1000 * stats.attributes[0].value) return member;
  }
}

/** CAMP.C Camp_ModInit: outside a dungeon at night the party rests until dawn, otherwise CAMP_DURATION hours. */
export function restHours(game: GameState, mapType: number) {
  const hour = game.events.hour ?? 8;
  const untilDawn = mapType !== 1 && (hour < 4 || hour >= 19);
  return { untilDawn, hours: untilDawn ? (31 - hour) % 24 : settings.survival.camp.durationHours };
}

/** CAMP.C Camp_ModInit and Recuperate: two rations a member outside an inn, then the hours pass. The result lists
 *  the members who went without food and so did not recover. */
export async function restParty(source: Installation, game: GameState,
  options: { mapType: number; inn?: number; passHours?: (hours: number) => Promise<void> }) {
  // CAMP.C Recuperate: every member present, also the unconscious ones.
  const members = game.party?.filter(member => member.stats) ?? [];
  const hungry: PartyMember[] = [];
  if (!members.length) return { hours: 0, hungry, diseased: [] as PartyMember[] };
  const { hours } = restHours(game, options.mapType);
  const diseased = diseasedLogic(game);
  for (const member of members) {
    const current = member.stats!;
    const stats = (await effectiveStats(source, member))!;
    current.conditions &= ~(1 << 3);
    if (options.inn === undefined && !alterResources(game, 'rations', -settings.survival.camp.rationsPerMember)) {
      hungry.push(member);
      continue;
    }
    const percent = options.inn ?? settings.survival.camp.recoveryPercent;
    const gain = (max: number, bonus: number) => Math.max(1, Math.floor(max * percent / 100))
      + Math.floor(bonus / settings.survival.recoveryAttributeDivisor);
    current.health.value = Math.min(stats.health.max, current.health.value + gain(stats.health.max, stats.attributes[4].value));
    // PRTLOGIC.C Do_healing: healing revives an unconscious member.
    if (current.health.value > 0) current.conditions &= ~1;
    if (stats.magic.max) current.magic.value = Math.min(stats.magic.max,
      current.magic.value + gain(stats.magic.max, stats.attributes[7].value));
  }
  // CAMP.C: the counter is cleared, the hours pass as in Wait_x_hours (poison and hourly events included), cleared again.
  game.events.campHours = 0;
  if (options.passHours) await options.passHours(hours);
  else advanceTime(game, hours * STEPS_PER_HOUR);
  game.events.campHours = 0;
  return { hours, hungry, diseased };
}

/** game-settings/potions.json over a drink's CHANGE_DATA event: the percentage of maximum life or magic points it
 *  restores and the condition it cures. */
export function potionChange(item: number, data: Uint8Array) {
  const potion = settings.potions[item];
  if (!potion) return data;
  const [, property, operation] = data;
  const changed = data.slice();
  const word = (offset: number, value: number) => { changed[offset] = value & 255; changed[offset + 1] = (value >> 8) & 255; };
  const percent = property === 2 ? potion.healthPercent : property === 3 ? potion.magicPercent : undefined;
  if (percent !== undefined && (operation === 6 || operation === 7)) word(8, percent);
  if (property === 5 && operation === 0 && potion.cure !== undefined) word(6, Math.log2(conditionMask(potion.cure)));
  return changed;
}

export async function applyCharacterChange(source: Installation, game: GameState, data: Uint8Array,
  itemUser?: { owner: number; subject: number }) {
  const [, property, operation, target, , id, argLo, argHi, amountLo, amountHi] = data;
  const argument = argLo | argHi << 8;
  const amount = amountLo | amountHi << 8;
  const members = target === 1 ? game.party ?? [] : (game.party ?? []).filter((member, index) => {
    if (target === 2) return member.id === id;
    if (target === 6 && itemUser) return member.id === itemUser.owner;
    if (target === 7 && itemUser) return member.id === itemUser.subject;
    return member === partyLeader(game);
  });
  const change = (value: number, max: number) => {
    const candidate = [0, max, value, amount, value + amount, value - amount,
      value + Math.floor(max * amount / 100), value - Math.floor(max * amount / 100)][operation];
    return Math.max(0, Math.min(max, candidate ?? value));
  };
  for (const member of members) {
    const stats = member.stats;
    if (!stats) continue;
    const rating = property === 0 ? stats.attributes[argument] : property === 1 ? stats.skills[argument] : undefined;
    if (rating) rating.value = change(rating.value, rating.max);
    if (property === 2 || property === 3) {
      const key = property === 2 ? 'health' : 'magic';
      const effective = (await effectiveStats(source, member))!;
      stats[key].value = change(stats[key].value, effective[key].max);
      if (property === 2) stats.conditions = stats.health.value > 0 ? stats.conditions & ~1 : stats.conditions | 1;
    }
    if (property === 5 && argument < CONDITIONS.length) {
      const mask = 1 << argument;
      if (operation === 0) stats.conditions &= ~mask;
      if (operation === 1) stats.conditions |= mask;
      if (operation === 2) stats.conditions ^= mask;
    }
    if (property === 7 && argument < 8) {
      const mask = 1 << argument, languages = stats.languages ?? 0;
      if (operation === 0) stats.languages = languages & ~mask;
      if (operation === 1) stats.languages = languages | mask;
      if (operation === 2) stats.languages = languages ^ mask;
    }
    if (property === 9) stats.training = change(stats.training, 32767);
    if (property === 8) {
      const relative = Math.floor(stats.experience * amount / 100);
      // leveling.json experiencePercent (a difficulty) scales the experience events give.
      const gain = (points: number) => Math.floor(points * settings.leveling.experiencePercent / 100);
      stats.experience = Math.max(0, Math.min(0x7fffffff, [0, 0x7fffffff, stats.experience, amount,
        stats.experience + gain(amount), stats.experience - amount, stats.experience + gain(relative),
        stats.experience - relative][operation] ?? stats.experience));
    }
    if (property === 20 || property === 21) {
      const key = property === 20 ? 'gold' : 'rations';
      member[key] = change(member[key], 32767);
    }
    if (property === 17 || property === 18) {
      const key = property === 17 ? 'health' : 'magic';
      stats[key].max = change(stats[key].max, 32767);
      await clampVitals(source, member);
    }
  }
}
