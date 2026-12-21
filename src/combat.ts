import { Binary, type Installation, type ItemPacket, type Loot } from './assets.ts';
import { conditionMask, derived, settings, type CombatEffectSettings } from './game-settings.ts';
import { castStrength, improveSpell, itemSpellStrength, requiredLife, spellHealing } from './magic.ts';
import { alterResources, arrangeBackpacks, BODY, canTake, CONDITIONS, effectiveStats, FORMATION_COLUMNS, partyFormation, readFighter, removePacket, STEPS_PER_HOUR, storePacket } from './party.ts';
import type { EventProgress, GameState, MemberStats, PartyMember } from './state.ts';
import { chooseMonsterAction, monsterAttackResult, retreatAction } from './monster-ai.ts';
import { npcKey } from './npcs.ts';
import { tr } from './lang.ts';

export const COLUMNS = FORMATION_COLUMNS;
export const ROWS = 5;
const FRONT = COLUMNS * 3;
const DEAD = 1, POISONED = 1 << 1, DISEASED = 1 << 2, PARALYSED = 1 << 4, FLEEING = 1 << 5;
const BLIND = 1 << 7, PANIC = 1 << 8, SLEEP = 1 << 9;
const INSANE = 1 << 10, IRRITATED = 1 << 11;
const IMMOBILE = DEAD | PARALYSED | FLEEING | SLEEP;
const TEMPORARY_CONDITIONS = PARALYSED | FLEEING | PANIC | SLEEP | IRRITATED;
// Character_data.Flags (GAME.H).
const DEMON = 1 << 6, END_MONSTER = 1 << 7;
// GAME.H BROKEN_ITEM and the body places of armour and helmet (party.ts BODY, from 0).
const BROKEN_ITEM = 1 << 1, HEAD_SLOT = 1, RIGHT_HAND_SLOT = 3, BODY_SLOT = 4, AMMO_SLOT = 5;
const INFINITE_CHARGES = 255;

type SpellData = Awaited<ReturnType<Installation['spell']>>;
// Handlers from the original COMMAGIC/COMMAG0-4.C and SPELLS.C; damage is max(strength * damage / 100, 1).
// Handlers follow the 22 Nov 1995 COMMAGIC/COMMAG0-4.C; damage is max(strength * damage / 100, 1).
// Hurry, freeze, blindness and berserk are COMBAT.C temporary effects lasting max(strength * duration / 100, 1) + 1 rounds.
type SpellEffect = { damage?: number; freeze?: boolean; blind?: boolean; heal?: number;
  sleep?: boolean; flee?: boolean; inspect?: boolean; drain?: 'health' | 'magic';
  hurry?: boolean; shield?: 'ally' | 'self'; panic?: boolean; condition?: number; cure?: number;
  banish?: 'demon' | 'any'; mega?: boolean; area?: 'one' | 'row'; blink?: boolean; berserk?: boolean;
  trap?: Trap; disarm?: boolean; undefended?: boolean; fullStrength?: boolean };
// GAME.H TEMP_SPELL_TYPE_T: Party_data.Temporary_spells raise damage, protection and magic resistance by their strength in %.
const ATTACK_TEMP_SPELL = 0, DEFENCE_TEMP_SPELL = 1, ANTI_MAGIC_TEMP_SPELL = 2;
// COMBAT.C Install_trap: a trap on a tactical square hurts whoever stands there; mines and thorns go off once.
type Trap = { damage: number; lasting?: boolean };
// The spell that laid a trap decides how it is drawn and how it goes off.
export type LaidTrap = Trap & { power: number; spell: number; party?: boolean };
// COMBAT.H COMBAT_MONSTER_MASK: trap spells may target squares 0–23.
const TRAP_SQUARES = 24;
// COMBAT.C ENVIRONMENT_SPEED: traps go off between participants faster and slower than 51.
const ENVIRONMENT_SPEED = 51;
// game-settings/spells.json "combat": what each spell does in a battle. Notes on the original values:
// - Do_C0_Spell_6 applies C0_SPELL_8_DAMAGE, so Frost Splinter (6) hits as hard as the avalanche (8).
// - Spells 7, 8, 11 and 12 only check Temp_strength against magic resistance and then use the full strength.
// - Do_C3_Spell_2 (92) skips Handle_magical_defense.
// - MAGIC.C: class 5 holds the monster spells (COMMAG4.C C4 handlers, 151–154); class 4 has none.
const effects = derived(() => new Map(Object.entries(settings.spells.spells).flatMap(([id, spell]) =>
  spell.combat ? [[Number(id), combatEffect(Number(id), spell.combat)] as const] : [])));
const spellEffect = (id: number): SpellEffect | undefined => effects().get(id);

function combatEffect(id: number, own: CombatEffectSettings): SpellEffect {
  const choice = <T extends string>(value: string | undefined, allowed: readonly T[]) => {
    if (value === undefined || allowed.includes(value as T)) return value as T | undefined;
    throw new Error(`game-settings/spells.json: kouzlo ${id} má neznámou hodnotu „${value}“.`);
  };
  return { ...own, condition: own.condition ? conditionMask(own.condition) : undefined, cure: own.cure && conditionMask(own.cure),
    drain: choice(own.drain, ['health', 'magic']), shield: choice(own.shield, ['ally', 'self']),
    banish: choice(own.banish, ['demon', 'any']), area: choice(own.area, ['one', 'row']) };
}
/** The status text of a spell the target resisted (the combat view tells it by CombatEvent.resisted). */
const RESISTS = tr('odolává kouzlu', 'resists the spell');
const CONDITION_TEXT: Record<number, string> = {
  [POISONED]: tr('je otráven', 'is poisoned'), [DISEASED]: tr('onemocněl', 'falls ill'), [PARALYSED]: tr('je ochromen', 'is paralyzed'),
  [IRRITATED]: tr('je podrážděn', 'is irritated'),
};

export const combatSpellEffect = (id: number): Readonly<SpellEffect> | undefined => spellEffect(id);
export const scaledSpellDamage = (damage: number, strength: number) => Math.max(1, Math.floor(damage * strength / 100));
const scaledByPercent = (amount: number, percent: number) => percent === 100 ? amount : Math.max(1, Math.floor(amount * percent / 100));
/** spells.json partyDamagePercent (a difficulty): the damage of the party's spells. */
const partySpellDamage = (caster: Fighter, damage: number) =>
  caster.side === 'party' ? scaledByPercent(damage, settings.spells.rules.partyDamagePercent) : damage;

/** Target side and scope from SPELLDAT target bits (1/2/4 friend one/row/all, 8/16/32 enemy one/row/all). */
export function combatSpellTarget(spell: SpellData) {
  const effect = spellEffect(spell.id);
  if (effect?.inspect || effect?.mega) return { allies: false, scope: 'all' as const };
  if (effect?.flee || effect?.shield === 'self') return { allies: true, scope: 'none' as const };
  if (effect?.area) return { allies: false, scope: effect.area };
  const allies = Boolean(spell.target & 7);
  const scope = spell.target & (4 | 32) ? 'all' as const : spell.target & (2 | 16) ? 'row' as const
    : spell.target & (1 | 8) ? 'one' as const : 'none' as const;
  return { allies, scope };
}

// 'ended': a tactic stopped the fight (MONLOGIC.C AI_attack_result, COMBAT_ENDED); the event counts it as won.
export type CombatResult = 'victory' | 'retreat' | 'defeat' | 'ended';
export type Action =
  | { kind: 'wait' | 'flee' }
  | { kind: 'move'; cell: number }
  // crazy: an insane fighter's attack, which may hit anyone (COMBAT.C Try_crazy_attack, CRAZY_PART_TYPE).
  | { kind: 'melee' | 'ranged'; cell: number; crazy?: boolean }
  | { kind: 'cast'; spell: number; cell?: number; item?: number; destination?: number };

type Equipment = ItemPacket & { slot: number; data: Awaited<ReturnType<Installation['item']>> };
type RepeatableOrder = { action: Action; item?: number; target?: Fighter; spell?: SpellData };
/** A spell the fighter can cast, from memory or from an equipped item in body slot `item`. */
export type CastOption = { spell: SpellData; item?: number };
export interface Fighter {
  key: string;
  character: PartyMember;
  stats: MemberStats;
  side: 'party' | 'monster';
  icon: number;
  cell: number;
  left: boolean;
  frozen: number;
  blinded: number;
  sleep: number;
  hurry: number;
  berserk: number;
  /** MONLOGIC.C tactic of a monster (Character_data.Tactic_index, 0 = default). */
  tactic: number;
  /** PART_MAGIC_CAP: the monster may still try magic; a failed try drops it for the battle. */
  magicCapable: boolean;
  /** A copy of the member's Party_data.Temporary_spells (steps left, strength); none for monsters. */
  temporary: { type: number; strength: number; steps: number }[];
  flags: number;
  morale: number;
  spells: SpellData[];
  itemSpells: { slot: number; spell: SpellData }[];
  magicItems: Equipment[];
  equipment: Equipment[];
  reward: number;
  backpack: ItemPacket[];
  /** Item data of the backpack packets a monster may take up as weapons (MONLOGIC.C Search_and_equip_new_weapon). */
  packData?: Map<ItemPacket, Equipment['data']>;
  graphic: number;
  animations: number[][];
  scale: { width: number; height: number };
  baseline: number;
  /** COMSHOW.C Combat_show_sets index of a monster. */
  showSet: number;
  /** MONLOGIC.C Combat_participant.Target_part: the enemy a tactic made this monster stick to. */
  target?: string;
}

export const ANIMATION = { move: 0, melee: 1, ranged: 2, magic: 3, hit: 4, die: 5, initial: 6, retreat: 7 } as const;

export type CombatEvent =
  | { kind: 'move'; actor: string; from: number; to: number }
  | { kind: 'attack'; actor: string; target: string; ranged: boolean; weapon?: string; projectile?: number }
  | { kind: 'miss'; actor: string; target: string }
  | { kind: 'damage'; target: string; amount: number; critical?: boolean }
  | { kind: 'heal'; target: string; amount: number }
  | { kind: 'die'; target: string }
  | { kind: 'cast'; actor: string; spell: string; id: number; power: number; cells: number[] }
  | { kind: 'trap'; target: string; cell: number; spell: number; removed: boolean }
  | { kind: 'status'; target: string; text: string; resisted?: true }
  | { kind: 'flee'; actor: string }
  | { kind: 'fail'; actor: string };

const row = (cell: number) => Math.floor(cell / COLUMNS);
const column = (cell: number) => cell % COLUMNS;
const distance = (a: number, b: number) => Math.max(Math.abs(row(a) - row(b)), Math.abs(column(a) - column(b)));
const onBoard = (cell: number) => Number.isInteger(cell) && cell >= 0 && cell < COLUMNS * ROWS;
const hp = (f: Fighter) => f.character.stats!.health;
const sp = (f: Fighter) => f.character.stats!.magic;
const status = (f: Fighter) => f.character.stats!.conditions;
const active = (f: Fighter) => !f.left && hp(f).value > 0 && !(status(f) & DEAD);

export async function readMonsterGroup(source: Installation, group: number) {
  const data = new Binary(await source.entry('MONGRP', group), `MONGRP ${group}`);
  return Array.from({ length: FRONT }, (_, cell) => ({ cell, id: data.u16() & 255 })).filter(slot => slot.id);
}

type BattlePack = Pick<EventProgress, 'inventory' | 'packets' | 'backpacks'>;
const packOf = ({ inventory, packets, backpacks }: EventProgress): BattlePack => ({ inventory, packets, backpacks });

async function loadout(source: Installation, character: PartyMember, side: Fighter['side'], bag: ItemPacket[] = []) {
  const stats = (await effectiveStats(source, character))!;
  const worn = await Promise.all(character.equipment
    .map(async item => ({ ...item, data: await source.item(item.item) })));
  const equipment = worn.filter(item => !((item.flags ?? 0) & 2));
  const spells = (await Promise.all(Object.keys(stats.spells ?? {}).map(Number)
    .filter(id => spellEffect(id)).map(id => source.spell(id)))).filter(spell => spell.contexts & 32);
  // As in DOS, item slots after the body slots refer to the character's backpack.
  const packed = side === 'party' ? await Promise.all(bag.flatMap((packet, index) => packet.item && packet.count
    ? [source.item(packet.item).then(data => ({ ...packet, data, slot: BODY.length + index }))] : [])) : [];
  const magicItems = side === 'party' ? [...worn, ...packed].filter(item => item.data.spell) : [];
  const itemSpells = (await Promise.all(magicItems
    .filter(item => spellEffect(item.data.spell) && (item.slot >= BODY.length || item.data.classes & (1 << stats.profession)))
    .map(async item => ({ slot: item.slot, spell: await source.spell(item.data.spell) }))))
    .filter(({ spell }) => spell.contexts & 32);
  return { stats, equipment, spells, itemSpells, magicItems };
}

export async function createCombat(source: Installation, game: GameState, group: number, random = Math.random) {
  const roster = (game.party ?? []).slice(0, 6).filter(member => member.stats);
  const draft = { ...game, party: roster, events: { ...game.events, ...structuredClone(packOf(game.events)) } };
  await arrangeBackpacks(source, draft);
  const create = async (character: PartyMember, side: Fighter['side'], cell: number, details?: Awaited<ReturnType<typeof readFighter>>): Promise<Fighter> => {
    const kit = await loadout(source, character, side, draft.events.backpacks?.get(character.id));
    const backpack = details?.backpack ?? [];
    const packData = side === 'monster'
      ? new Map(await Promise.all(backpack.map(async packet => [packet, await source.item(packet.item)] as const))) : undefined;
    return { packData, key: side + ':' + cell, character, ...kit, side, cell, left: false, frozen: 0, blinded: 0,
      sleep: 0, hurry: 0, berserk: 0,
      temporary: side === 'party' ? structuredClone(game.temporarySpells?.get(character.id) ?? []) : [],
      tactic: details?.tactic ?? 0, magicCapable: Boolean(kit.stats.schools),
      icon: details ? details.graphic + 12 : character.id, reward: details?.experienceReward ?? 0,
      flags: details?.flags ?? 0, morale: details?.morale ?? 100, backpack,
      graphic: details?.graphic ?? 0, animations: details?.animations ?? [], scale: details?.scale ?? { width: 100, height: 100 },
      baseline: details?.baseline ?? 0, showSet: details?.showSet ?? 0 };
  };
  const enemies = await readMonsterGroup(source, group);
  if (!enemies.length) throw new Error(`Skupina nepřátel ${group} je prázdná.`);
  const formation = partyFormation(game);
  const party = await Promise.all(roster.map(member => create(structuredClone(member), 'party', FRONT + formation.get(member.id)!)));
  const sheets = await Promise.all(enemies.map(({ id }) => readFighter(source, id, true)));
  const monsters = await Promise.all(sheets.map((data, index) => {
    const stats = data.character.stats;
    const { min, max } = settings.combat.monsterHealthVariancePercent;
    const spread = Math.max(0, max - min);
    const vary = (value: number) => Math.floor(value * (min + Math.min(spread, Math.floor(random() * (spread + 1)))) / 100);
    // COMBAT.C Clone_monster_data varies each value but clamps it with max(min(Value, 0), Maximum), so attributes and
    // skills stay at their maximum; only the life points keep their ±5 %. The draws still happen.
    for (const rating of [...stats.attributes.slice(0, 8), ...stats.skills]) {
      rating.max = rating.value;
      vary(rating.max);
    }
    // MONCHAR maxima are editor limits; the authored current values set the monster's combat maxima.
    stats.health.max = stats.health.value;
    stats.health.value = stats.health.max > 0 ? Math.max(1, vary(stats.health.max)) : 0;
    stats.magic.max = stats.magic.value;
    const { cell } = enemies[index];
    return create(data.character, 'monster', cell, data);
  }));
  return new Combat([...party, ...monsters], random, packOf(draft.events));
}

export class Combat {
  round = 1;
  /** Traps on tactical squares with the strength they were cast at. */
  traps = new Map<number, LaidTrap>();
  result?: CombatResult;
  readonly log: string[] = [];
  events: CombatEvent[] = [];
  readonly orders = new Map<string, Action>();
  private lastOrders = new Map<string, Action>();
  private repeated = new Set<Action>();
  private settled = false;

  /** Nr_monsters: the monsters the battle started with, for Default_decider's global danger. */
  readonly monsterCount: number;

  constructor(readonly fighters: Fighter[], private random: () => number, private pack?: BattlePack) {
    this.monsterCount = fighters.filter(fighter => fighter.side === 'monster').length;
    this.checkEnd();
  }

  at(cell: number) { return this.fighters.find(fighter => active(fighter) && fighter.cell === cell); }

  /** APRES.C Store_item_in_Apres_pool (MAIN.EXE 0x665ce): items broken or put down in this fight, handed out with the loot after a victory. */
  apres: ItemPacket[] = [];

  /** MONLOGIC.C Search_and_equip_new_weapon as it is meant to work (its slot test is inverted and asks the inventory
   *  character's body): the item in the right hand goes to the Apres pool, and the first unbroken close range weapon
   *  from the backpack, or long range one, is taken up. A long range weapon that needs ammunition is taken only with
   *  one piece of matching unbroken ammunition from the backpack, which goes into the free ammunition slot. Returns
   *  the new weapon's type, if any. */
  rearm(monster: Fighter) {
    const hand = monster.equipment.find(item => item.slot === RIGHT_HAND_SLOT && item.count);
    if (hand) {
      monster.stats.damage -= hand.data.damage;
      const { data: _, slot: __, ...packet } = hand;
      this.apres.push({ ...packet, count: 1 });
      hand.count = 0;
    }
    const usable = (packet: ItemPacket) => packet.count > 0 && !((packet.flags ?? 0) & BROKEN_ITEM);
    const ammoSlotFree = !monster.equipment.some(item => item.slot === AMMO_SLOT && item.count);
    let ammo: ItemPacket | undefined;
    const found = monster.backpack.find(packet => {
      const data = monster.packData?.get(packet);
      if (!data || !usable(packet)) return false;
      if (data.type === 5 || (data.type === 6 && !data.ammo)) return true;
      if (data.type !== 6 || !ammoSlotFree) return false;
      ammo = monster.backpack.find(other => {
        const otherData = monster.packData?.get(other);
        return usable(other) && otherData?.type === 7 && otherData.ammo === data.ammo;
      });
      return Boolean(ammo);
    });
    const data = found && monster.packData?.get(found);
    if (!found || !data) return;
    const ammoData = ammo && monster.packData?.get(ammo);
    if (ammo && ammoData) {
      ammo.count--;
      monster.equipment.push({ ...ammo, count: 1, slot: AMMO_SLOT, data: ammoData });
      monster.stats.damage += ammoData.damage;
    }
    found.count--;
    monster.equipment.push({ ...found, count: 1, slot: RIGHT_HAND_SLOT, data });
    monster.stats.damage += data.damage;
    this.log.push(tr(`${monster.character.name} bere ${data.name}.`, `${monster.character.name} takes ${data.name}.`));
    return data.type;
  }

  /** COMACTS.C Break_combat_items: a worn item breaks with its Break_chance per mille (text 736); it leaves the body
   *  with its damage and protection and lies in the loot as broken. */
  private breakItem(fighter: Fighter, entry: Equipment | undefined) {
    if (!entry?.count || (entry.flags ?? 0) & BROKEN_ITEM) return false;
    const chance = entry.data.breakChance;
    // Probe(Break_chance, 1000).
    if (chance <= 0 || (chance < 1000 && this.roll(1000) > chance)) return false;
    fighter.stats.damage -= entry.data.damage;
    fighter.stats.protection -= entry.data.protection;
    const { data: _, slot: __, ...packet } = entry;
    const broken = { ...packet, count: 1, flags: (packet.flags ?? 0) | BROKEN_ITEM };
    this.apres.push(broken);
    entry.count = 0;
    const broke = tr(`${entry.data.name} je zničen!`, `${entry.data.name} is broken!`);
    this.log.push(broke);
    this.events.push({ kind: 'status', target: fighter.key, text: broke });
    return true;
  }

  /** TACTICAL.C Party_has_advanced: set once the party advanced in this round's planning. */
  advanced = false;

  /** Tactical_square_PUM_evaluator: "Posunout partu" exists while rows 2–4 hold no monster, once a round. */
  advanceState(): 'absent' | 'blocked' | 'ready' {
    if (this.result || this.standing().some(fighter => fighter.side === 'monster' && row(fighter.cell) >= 2)) return 'absent';
    return this.advanced ? 'blocked' : 'ready';
  }

  /** TACTICAL.C PUM_Advance_tactical_square: every monster (the fallen ones too) and every trap moves a row closer;
   *  orders that no longer fit are dropped. Returns the monsters' moves for the picture. */
  advance() {
    if (this.advanceState() !== 'ready') return [];
    const moves: { key: string; from: number; to: number }[] = [];
    for (const fighter of this.fighters.filter(other => other.side === 'monster' && !other.left)) {
      if (row(fighter.cell) >= ROWS - 1) continue;
      moves.push({ key: fighter.key, from: fighter.cell, to: fighter.cell + COLUMNS });
      fighter.cell += COLUMNS;
    }
    this.traps = new Map([...this.traps].filter(([cell]) => row(cell) < ROWS - 1).map(([cell, trap]) => [cell + COLUMNS, trap]));
    for (const [key, order] of this.orders) {
      const fighter = this.fighters.find(other => other.key === key);
      if (!fighter || !this.valid(fighter, order)) this.orders.delete(key);
    }
    this.advanced = true;
    this.log.push(tr('Družina postupuje.', 'The party advances.'));
    return moves;
  }
  party() { return this.fighters.filter(fighter => fighter.side === 'party'); }
  standing() { return this.fighters.filter(active); }
  living(fighter: Fighter) { return active(fighter); }
  canOrder(fighter: Fighter) { return this.living(fighter) && !(status(fighter) & (PANIC | INSANE)); }
  showsSpellCommand(fighter: Fighter) {
    return Boolean(fighter.stats.schools && !(status(fighter) & (IMMOBILE | IRRITATED | PANIC | INSANE)));
  }

  private currentEquipment(fighter: Fighter) {
    return fighter.character.equipment.flatMap(packet => {
      const used = fighter.equipment.find(other => other.slot === packet.slot);
      if (!used) return [{ ...packet }];
      if (!used.count) return [];
      const { data: _, ...current } = used;
      return [current];
    });
  }

  /** MAGIC.C Do_cast_combat_spell: the spells party members are ordered to cast, each sent through the event chains
   *  (PART_ATTACKS_MAGIC_ACTION) before the round. */
  partyCasts() {
    return this.party().filter(fighter => active(fighter)).flatMap(fighter => {
      const action = this.orders.get(fighter.key);
      return action?.kind === 'cast' ? [{ fighter, spell: action.spell }] : [];
    });
  }

  /** An order an event chain forbade (EVENTS.C Execute_event with byte 1): the fighter waits instead. */
  cancelOrder(fighter: Fighter) {
    const action = this.orders.get(fighter.key);
    if (action) this.repeated.delete(action);
    this.orders.delete(fighter.key);
  }

  /** The party's items as the battle has them, written into `events` for event chains, and read back afterwards. */
  writePack(events: EventProgress) {
    if (this.pack) Object.assign(events, structuredClone(this.pack));
  }

  readPack(events: EventProgress) {
    if (this.pack) this.pack = structuredClone(packOf(events));
  }

  inventoryState(game: GameState): GameState {
    return {
      ...game,
      events: structuredClone({ ...game.events, ...this.pack }),
      party: this.party().map(fighter => ({ ...structuredClone(fighter.character), equipment: this.currentEquipment(fighter) })),
      temporarySpells: new Map(this.party().map(fighter => [fighter.character.id, structuredClone(fighter.temporary)])),
    };
  }

  async applyInventory(source: Installation, draft: GameState) {
    const changes = await Promise.all(this.party().map(async fighter => {
      const character = draft.party!.find(member => member.id === fighter.character.id)!;
      const action = this.orders.get(fighter.key);
      const previousItem = action && this.orderItem(fighter, action);
      const kit = await loadout(source, character, 'party', draft.events.backpacks?.get(character.id));
      character.stats!.health.value = Math.min(character.stats!.health.value, kit.stats.health.max);
      character.stats!.magic.value = Math.min(character.stats!.magic.value, kit.stats.magic.max);
      return { fighter, character, kit, action, previousItem };
    }));
    this.pack = packOf(draft.events);
    for (const { fighter, kit, character } of changes) Object.assign(fighter, kit, { character });
    for (const { fighter, kit, action, previousItem } of changes) {
      if (!action) continue;
      const spell = action.kind === 'cast' && action.item === undefined && this.repeated.has(action)
        ? kit.spells.find(spell => spell.id === action.spell) : undefined;
      if (previousItem !== this.orderItem(fighter, action) || !this.valid(fighter, action)
        || (spell && this.lifeCost(fighter, spell) !== 0)) this.orders.delete(fighter.key);
    }
  }

  moveCells(fighter: Fighter) {
    if (!active(fighter) || status(fighter) & IMMOBILE || fighter.frozen) return [];
    return this.movementRange(fighter);
  }

  /** COMBAT.C Get_nr_moves: speed / 30, one to three squares. */
  moveCount(fighter: Fighter) {
    const { speedPerMove, maxMovesPerRound } = settings.combat;
    return Math.min(maxMovesPerRound, Math.max(1, Math.floor(fighter.stats.attributes[3].value / speedPerMove)));
  }

  /** COMBAT.C Get_movement_range: spreads over the side's rows (monsters 0–3, party 3–4), also across occupied
   *  squares, and ends on free ones. */
  movementRange(fighter: Fighter) {
    const allowed = (cell: number) => fighter.side === 'party' ? row(cell) >= 3 : row(cell) <= 3;
    const reachable = new Set<number>([fighter.cell]);
    let edge = [fighter.cell];
    for (let i = 0; i < this.moveCount(fighter) && edge.length; i++) {
      const next = new Set<number>();
      for (const cell of edge) {
        for (let y = row(cell) - 1; y <= row(cell) + 1; y++) for (let x = column(cell) - 1; x <= column(cell) + 1; x++) {
          const target = y * COLUMNS + x;
          if (x < 0 || x >= COLUMNS || y < 0 || y >= ROWS || !allowed(target) || reachable.has(target)) continue;
          next.add(target);
        }
      }
      for (const cell of next) reachable.add(cell);
      edge = [...next];
    }
    return [...reachable].filter(cell => cell !== fighter.cell && !this.at(cell));
  }

  /** MONLOGIC.C Check_if_long_range_weapon_has_ammo. */
  canShoot(fighter: Fighter) {
    const weapon = this.weapon(fighter);
    return Boolean(weapon && (!weapon.data.ammo || this.ammunition(fighter, weapon)));
  }

  /** A close range weapon on the body (Search_body_for_item_type CLOSE_RANGE_IT). */
  hasCloseWeapon(fighter: Fighter) {
    return fighter.equipment.some(item => item.count && item.data.type === 5);
  }

  attackKind(fighter: Fighter) {
    return this.weapon(fighter) ? 'ranged' : 'melee';
  }

  private weapon(fighter: Fighter) {
    return fighter.equipment.find(item => item.count && item.slot === 3 && item.data.type === 6);
  }

  private closeWeapon(fighter: Fighter) {
    return fighter.equipment.find(item => item.count && item.data.type === 5 && [2, 3, 5].includes(item.slot));
  }

  private orderItem(fighter: Fighter, action: Action) {
    if (action.kind === 'melee') return this.closeWeapon(fighter)?.item;
    if (action.kind === 'ranged') return this.weapon(fighter)?.item;
    if (action.kind === 'cast' && action.item !== undefined) return this.magicItem(fighter, action.item)?.item;
  }

  magicItem(fighter: Fighter, slot: number): Equipment | undefined {
    const item = fighter.magicItems.find(entry => entry.slot === slot);
    if (slot < BODY.length) {
      // A broken item still appears in the menu, but cannot be used.
      const worn = fighter.equipment.find(entry => entry.slot === slot && entry.count && entry.data.spell);
      return worn ?? (item && ((item.flags ?? 0) & 2) ? item : undefined);
    }
    if (!item) return;
    const packet = this.pack?.backpacks?.get(fighter.character.id)?.[slot - BODY.length];
    if (packet?.count && packet.item === item.item) return { ...packet, slot, data: item.data };
  }

  hasMagicItems(fighter: Fighter) {
    return fighter.equipment.some(item => item.count && item.data.spell)
      || fighter.magicItems.some(item => this.magicItem(fighter, item.slot));
  }

  private consumePackedSpell(fighter: Fighter, slot: number, item: Equipment) {
    const bag = this.pack?.backpacks?.get(fighter.character.id);
    if (!this.pack || !bag) return false;
    const index = slot - BODY.length;
    const packet = bag[index];
    if (!item.data.stackable && packet.charges === INFINITE_CHARGES) return true;
    const count = item.data.stackable ? 1 : packet.count;
    if (!removePacket(this.pack, { ...packet, count })) return false;
    if (item.data.stackable) {
      if (--packet.count === 0) bag[index] = { item: 0, count: 0 };
    } else {
      const updated = { ...packet, charges: Math.max(0, (packet.charges ?? 0) - 1) };
      storePacket(this.pack, updated);
      bag[index] = updated;
    }
    return true;
  }

  private ammunition(fighter: Fighter, weapon: Equipment) {
    return fighter.equipment.find(item => item.count && item.slot === AMMO_SLOT && item.data.type === 7 && item.data.ammo === weapon.data.ammo);
  }

  private takeFromAmmoReserve(fighter: Fighter, ammo: Equipment) {
    if (!this.pack || fighter.side !== 'party') return false;
    const bag = this.pack.backpacks?.get(fighter.character.id);
    if (!bag) return false;
    const slot = bag.findIndex(packet => packet.item === ammo.item && packet.count > 0 && !((packet.flags ?? 0) & 2));
    if (slot < 0) return false;
    const packet = bag[slot];
    if (!removePacket(this.pack, { ...packet, count: 1 })) return false;
    if (--packet.count === 0) bag[slot] = { item: 0, count: 0 };
    return true;
  }

  spellTargets(fighter: Fighter, spell: SpellData) {
    if (spellEffect(spell.id)?.blink) return this.standing().map(other => other.cell);
    const effect = spellEffect(spell.id);
    if (effect?.trap || effect?.disarm) return Array.from({ length: TRAP_SQUARES }, (_, cell) => cell);
    const { allies } = combatSpellTarget(spell);
    return this.standing().filter(other => allies === (fighter.side === other.side)).map(other => other.cell);
  }

  spellNeedsCell(spell: SpellData) {
    const { scope } = combatSpellTarget(spell);
    return scope === 'one' || scope === 'row' || Boolean(spellEffect(spell.id)?.blink);
  }

  spellRow(spell: SpellData) { return combatSpellTarget(spell).scope === 'row'; }

  /** Teleport moves a participant to a free square on its own side (MAGIC.C Select_blink_target). */
  needsDestination(spell: SpellData) { return Boolean(spellEffect(spell.id)?.blink); }

  blinkDestinations(cell: number) {
    const target = this.at(cell);
    if (!target) return [];
    return Array.from({ length: COLUMNS * ROWS }, (_, index) => index)
      .filter(index => (target.side === 'party' ? row(index) >= 3 : row(index) < 3) && !this.at(index));
  }

  /** LP paid when SP run short (MAGIC.C Calculate_required_LP); undefined = cannot cast. */
  lifeCost(fighter: Fighter, spell: SpellData) {
    return requiredLife(spell.cost, sp(fighter).value, hp(fighter).value, fighter.stats.attributes[4].value);
  }

  private option(fighter: Fighter, spell: number, item?: number): CastOption | undefined {
    if (item === undefined) {
      const known = fighter.spells.find(candidate => candidate.id === spell);
      return known && fighter.stats.level >= known.level && this.lifeCost(fighter, known) !== undefined ? { spell: known } : undefined;
    }
    const equipped = this.magicItem(fighter, item);
    const source = fighter.itemSpells.find(entry => entry.slot === item && entry.spell.id === spell);
    if (!equipped || !source || equipped.data.spell !== spell || ((equipped.flags ?? 0) & 2)
      || (!equipped.data.stackable && !equipped.charges)) return;
    return { spell: source.spell, item };
  }

  /** Whether `cell` is a legal first target, ignoring a teleport destination still to be chosen. */
  validTarget(fighter: Fighter, option: CastOption, cell?: number) {
    return this.valid(fighter, { kind: 'cast', spell: option.spell.id, cell, item: option.item,
      destination: this.needsDestination(option.spell) && cell !== undefined ? this.blinkDestinations(cell)[0] : undefined });
  }

  castOptions(fighter: Fighter): CastOption[] {
    return [...fighter.spells.map(spell => ({ spell })), ...fighter.itemSpells.map(({ slot, spell }) => ({ spell, item: slot }))]
      .filter(option => this.spellNeedsCell(option.spell)
        ? this.spellTargets(fighter, option.spell).some(cell => this.validTarget(fighter, option, cell))
        : this.validTarget(fighter, option));
  }

  availableSpells(fighter: Fighter) {
    return this.castOptions(fighter).filter(option => option.item === undefined).map(option => option.spell);
  }

  valid(fighter: Fighter, action: Action): boolean {
    if (this.result || !active(fighter)) return false;
    const conditions = status(fighter);
    if (action.kind === 'wait') return true;
    if (conditions & IMMOBILE || fighter.frozen) return false;
    switch (action.kind) {
      case 'move': return this.moveCells(fighter).includes(action.cell);
      case 'flee': return row(fighter.cell) === (fighter.side === 'party' ? ROWS - 1 : 0);
      case 'melee':
      case 'ranged': {
        if (conditions & PANIC) return false;
        const target = this.at(action.cell);
        if (!target || target === fighter || (target.side === fighter.side && !action.crazy)) return false;
        if (action.kind === 'melee') return distance(fighter.cell, action.cell) === 1;
        const weapon = this.weapon(fighter);
        return Boolean(weapon && (!weapon.data.ammo || this.ammunition(fighter, weapon)));
      }
      case 'cast': {
        if (conditions & (PANIC | INSANE | IRRITATED)) return false;
        const option = this.option(fighter, action.spell, action.item);
        if (!option) return false;
        const { spell } = option;
        if (this.needsDestination(spell)) {
          return action.cell !== undefined && action.destination !== undefined
            && this.spellTargets(fighter, spell).includes(action.cell) && this.blinkDestinations(action.cell).includes(action.destination);
        }
        return this.spellNeedsCell(spell)
          ? action.cell !== undefined && this.spellTargets(fighter, spell).includes(action.cell)
          : action.cell === undefined;
      }
    }
    return false;
  }

  queue(fighter: Fighter, action: Action) {
    if (fighter.side !== 'party' || !this.valid(fighter, action)) return false;
    this.orders.set(fighter.key, action);
    return true;
  }

  arrange(fighter: Fighter, cell: number) {
    if (this.result || this.round !== 1 || this.orders.size || fighter.side !== 'party' ||
      !active(fighter) || !onBoard(cell) || cell < FRONT) return false;
    const other = this.at(cell);
    if (other) other.cell = fighter.cell;
    fighter.cell = cell;
    return true;
  }

  /** Fill unassigned orders for the practice battle using the ordinary combat actions. */
  queuePracticeOrders() {
    const moves = new Set([...this.orders.values()].flatMap(action => action.kind === 'move' ? [action.cell] : []));
    for (const fighter of this.party()) {
      if (!this.living(fighter) || this.orders.has(fighter.key)) continue;
      const action = this.ai(fighter, moves);
      if (this.queue(fighter, action) && action.kind === 'move') moves.add(action.cell);
    }
  }

  /** Repeats each party member's previous round order (retargeting the nearest living foe if the old target fell). */
  repeatLastOrders() {
    let queued = 0;
    const moves = new Set([...this.orders.values()].flatMap(action => action.kind === 'move' ? [action.cell] : []));
    for (const fighter of this.party()) {
      if (!this.canOrder(fighter) || this.orders.has(fighter.key)) continue;
      const prev = this.lastOrders.get(fighter.key);
      if (!prev || prev.kind === 'wait') continue;
      if (this.valid(fighter, prev) && (prev.kind !== 'move' || !moves.has(prev.cell))) {
        if (this.queue(fighter, prev)) {
          if (prev.kind === 'move') moves.add(prev.cell);
          queued++;
          continue;
        }
      }
      if (prev.kind === 'melee' || prev.kind === 'ranged') {
        const foes = this.standing().filter(other => other.side === 'monster')
          .sort((a, b) => distance(a.cell, fighter.cell) - distance(b.cell, fighter.cell) || hp(a).value - hp(b).value);
        const next = foes.find(foe => this.valid(fighter, { kind: prev.kind, cell: foe.cell }));
        if (next && this.queue(fighter, { kind: prev.kind, cell: next.cell })) queued++;
      } else if (prev.kind === 'move') {
        const foes = this.standing().filter(other => other.side === 'monster')
          .sort((a, b) => distance(a.cell, fighter.cell) - distance(b.cell, fighter.cell) || hp(a).value - hp(b).value);
        const kind = this.attackKind(fighter);
        const foeInReach = foes.find(foe => this.valid(fighter, { kind, cell: foe.cell }));
        if (foeInReach && this.queue(fighter, { kind, cell: foeInReach.cell })) {
          queued++;
        } else if (foes.length) {
          const cells = this.moveCells(fighter).filter(cell => !moves.has(cell));
          const score = (cell: number) => Math.min(...foes.map(foe => distance(cell, foe.cell)));
          const best = cells.sort((a, b) => score(a) - score(b))[0];
          if (best !== undefined && score(best) < score(fighter.cell) && this.queue(fighter, { kind: 'move', cell: best })) {
            moves.add(best);
            queued++;
          }
        }
      } else if (prev.kind === 'cast' && prev.cell !== undefined) {
        const option = this.option(fighter, prev.spell, prev.item);
        const cells = option ? this.spellTargets(fighter, option.spell) : [];
        const foeCell = cells.find(cell => this.at(cell)?.side === 'monster');
        if (foeCell !== undefined && this.queue(fighter, { ...prev, cell: foeCell })) queued++;
      }
    }
    return queued;
  }

  /** Queues weapon attacks (or a step closer) for every unassigned party member without spending spell points. */
  queueAutoOrders() {
    let queued = 0;
    const moves = new Set([...this.orders.values()].flatMap(action => action.kind === 'move' ? [action.cell] : []));
    for (const fighter of this.party()) {
      if (!this.canOrder(fighter) || this.orders.has(fighter.key)) continue;
      const foes = this.standing().filter(other => other.side === 'monster')
        .sort((a, b) => distance(a.cell, fighter.cell) - distance(b.cell, fighter.cell) || hp(a).value - hp(b).value);
      const kind = this.attackKind(fighter);
      const target = foes.find(foe => this.valid(fighter, { kind, cell: foe.cell }));
      if (target && this.queue(fighter, { kind, cell: target.cell })) { queued++; continue; }
      const cells = this.moveCells(fighter).filter(cell => !moves.has(cell));
      const score = (cell: number) => foes.length ? Math.min(...foes.map(foe => distance(cell, foe.cell))) : 99;
      const best = cells.sort((a, b) => score(a) - score(b))[0];
      if (best !== undefined && score(best) < score(fighter.cell) && this.queue(fighter, { kind: 'move', cell: best })) {
        moves.add(best);
        queued++;
      }
    }
    return queued;
  }

  /** COMBAT.C Select_crazy_action: half the time a random step first, else an attack on anyone in reach first. */
  private crazy(fighter: Fighter, reserved?: ReadonlySet<number>): Action {
    const move = (): Action | undefined => {
      const cells = this.moveCells(fighter).filter(cell => !reserved?.has(cell)).sort((a, b) => a - b);
      return cells.length ? { kind: 'move', cell: cells[this.roll(cells.length)] } : undefined;
    };
    const attack = (): Action | undefined => {
      const ranged = Boolean(this.weapon(fighter));
      if (ranged && !this.canShoot(fighter)) return;
      const cells = this.standing().filter(other => other !== fighter && (ranged || distance(other.cell, fighter.cell) === 1))
        .map(other => other.cell).sort((a, b) => a - b);
      return cells.length ? { kind: ranged ? 'ranged' : 'melee', cell: cells[this.roll(cells.length)], crazy: true } : undefined;
    };
    return (this.roll(8) >= 4 ? move() ?? attack() : attack() ?? move()) ?? { kind: 'wait' };
  }

  private ai(fighter: Fighter, reserved?: ReadonlySet<number>): Action {
    // COMBAT.C Select_uncontrollable_action: asleep does nothing, panicked backs away to its own edge and flees there
    // (Select_panicked_action, for monsters Select_defensive_monster_action), insane goes berserk.
    if (status(fighter) & SLEEP) return { kind: 'wait' };
    if (status(fighter) & PANIC) return retreatAction(this, fighter, reserved ?? new Set()) ?? { kind: 'wait' };
    if (status(fighter) & INSANE) return this.crazy(fighter, reserved);
    // The practice battle's orders for the party: a harmful spell that costs no life, an attack, else a step closer.
    const others = this.standing().filter(other => other.side !== fighter.side)
      .sort((a, b) => distance(a.cell, fighter.cell) - distance(b.cell, fighter.cell) || hp(a).value - hp(b).value);
    const target = others[0];
    if (!target) return { kind: 'wait' };
    const spells = this.availableSpells(fighter).filter(spell => {
      const effect = spellEffect(spell.id)!;
      return this.lifeCost(fighter, spell) === 0 && (effect.damage || effect.blind || effect.sleep || effect.drain
        || effect.panic || effect.condition || effect.freeze);
    });
    if (spells.length) {
      const spell = spells[this.roll(spells.length)];
      return { kind: 'cast', spell: spell.id, ...(this.spellNeedsCell(spell) ? { cell: target.cell } : {}) };
    }
    if (this.valid(fighter, { kind: 'melee', cell: target.cell })) return { kind: 'melee', cell: target.cell };
    if (this.valid(fighter, { kind: 'ranged', cell: target.cell })) return { kind: 'ranged', cell: target.cell };
    const cells = this.moveCells(fighter).filter(cell => !reserved?.has(cell));
    const score = (cell: number) => Math.min(...others.map(other => distance(cell, other.cell)));
    const best = cells.sort((a, b) => score(a) - score(b))[0];
    return best !== undefined && score(best) < score(fighter.cell) ? { kind: 'move', cell: best } : { kind: 'wait' };
  }

  resolveRound() {
    if (this.result) return;
    // COMBAT.C: the party may advance again in the next round's planning.
    this.advanced = false;
    this.events = [];
    this.log.push(tr(`Kolo ${this.round}`, `Round ${this.round}`));
    for (const fighter of this.party()) {
      const action = this.orders.get(fighter.key);
      if (action && action.kind !== 'wait' && this.valid(fighter, action)) this.lastOrders.set(fighter.key, { ...action });
    }
    const repeats = new Map(this.party().flatMap<[Fighter, RepeatableOrder]>(fighter => {
      const action = this.orders.get(fighter.key);
      if (!action || !this.valid(fighter, action) || status(fighter) & (PANIC | INSANE)) return [];
      const item = this.orderItem(fighter, action);
      if (action.kind === 'melee' || action.kind === 'ranged') return [[fighter, { action, item, target: this.at(action.cell) }]];
      if (action.kind !== 'cast') return [];
      const effect = spellEffect(action.spell);
      const spell = this.option(fighter, action.spell, action.item)!.spell;
      if (effect?.blink || effect?.trap || effect?.disarm || effect?.inspect || combatSpellTarget(spell).allies) return [];
      const target = this.spellRow(spell) || action.cell === undefined ? undefined : this.at(action.cell);
      return [[fighter, { action, item, target, spell }]];
    }));
    // COMBAT.C Determine_monster_actions: monsters decide at the start of the round, avoiding each other's moves.
    const planned = new Set<number>();
    const decided = new Map<Fighter, Action>();
    for (const fighter of this.standing().filter(other => other.side === 'monster')) {
      // PART_UNCONTROL monsters (panicked, insane) skip their tactic (Select_uncontrollable_action).
      const action = status(fighter) & (PANIC | INSANE) ? this.ai(fighter, planned) : chooseMonsterAction(this, fighter, planned);
      if (action.kind === 'move') planned.add(action.cell);
      decided.set(fighter, action);
    }
    const order = this.standing().sort((a, b) => b.stats.attributes[3].value - a.stats.attributes[3].value)
      .map(fighter => ({ fighter, action: decided.get(fighter) ?? (status(fighter) & (PANIC | INSANE)
        ? this.ai(fighter) : this.orders.get(fighter.key) ?? { kind: 'wait' as const }) }));
    let sprung = false;
    for (const { fighter, action: plannedAction } of order) {
      if (!sprung && fighter.stats.attributes[3].value <= ENVIRONMENT_SPEED) {
        sprung = true;
        this.springTraps();
        if (this.result) break;
      }
      if (!active(fighter)) continue;
      const repeat = repeats.get(fighter);
      const target = repeat?.target;
      let action = target && 'cell' in plannedAction ? { ...plannedAction, cell: target.cell } : plannedAction;
      if (action.kind === 'cast' && repeat?.spell && this.spellRow(repeat.spell) && action.cell !== undefined) {
        const targetRow = row(action.cell);
        action = { ...action, cell: this.spellTargets(fighter, repeat.spell).find(cell => row(cell) === targetRow) };
      }
      const ranOutOfMagic = plannedAction.kind === 'cast' && plannedAction.item === undefined && this.repeated.has(plannedAction)
        && (!repeat?.spell || this.lifeCost(fighter, repeat.spell) !== 0);
      if (ranOutOfMagic || (target && !this.living(target)) || !this.valid(fighter, action)) {
        if (action.kind !== 'wait') {
          this.log.push(tr(`${fighter.character.name}: akce se nezdařila.`, `${fighter.character.name}: the action failed.`));
          this.events.push({ kind: 'fail', actor: fighter.key });
        }
        continue;
      }
      switch (action.kind) {
        case 'move':
          this.events.push({ kind: 'move', actor: fighter.key, from: fighter.cell, to: action.cell });
          fighter.cell = action.cell;
          break;
        case 'flee': this.flee(fighter); break;
        case 'melee': case 'ranged': this.attack(fighter, action); break;
        case 'cast': this.cast(fighter, action); break;
      }
      this.checkEnd();
      if (this.result) break;
    }
    if (!sprung && !this.result) this.springTraps();
    this.orders.clear();
    this.repeated.clear();
    if (!this.result) this.round++;
    // Store absolute expiry rounds so a slower caster doesn't shorten a status by a turn.
    for (const fighter of this.fighters) {
      if (fighter.frozen < this.round) fighter.frozen = 0;
      if (fighter.blinded < this.round) fighter.blinded = 0;
      if (fighter.hurry < this.round) fighter.hurry = 0;
      if (fighter.berserk && fighter.berserk < this.round) this.calm(fighter);
    }
    if (!this.result) this.checkEnd();
    if (!this.result) for (const [fighter, { action, item, target, spell }] of repeats) {
      if (status(fighter) & (PANIC | INSANE) || this.orderItem(fighter, action) !== item) continue;
      if (target && !this.living(target)) continue;
      let next = target ? { ...action, cell: target.cell } : action;
      if (action.kind === 'cast' && spell) {
        // A repeated spell must never switch to paying with the caster's health.
        if (action.item === undefined && this.lifeCost(fighter, spell) !== 0) continue;
        if (this.spellRow(spell) && action.cell !== undefined) {
          const targetRow = row(action.cell);
          const cell = this.spellTargets(fighter, spell).find(candidate => row(candidate) === targetRow);
          if (cell === undefined) continue;
          next = { ...action, cell };
        }
      }
      if (this.queue(fighter, next)) this.repeated.add(next);
    }
  }

  /** Get_member_temporary_spell_strength: the strength of an active temporary spell, 0 without one. */
  private temporary(fighter: Fighter, type: number) {
    return fighter.temporary.find(spell => spell.type === type && spell.steps > 0)?.strength ?? 0;
  }

  /** Handle_magical_defense: the spell strength left after the target's magic resistance. */
  private resist(target: Fighter, power: number) {
    const resistance = target.stats.attributes[6].value;
    return Math.max(0, power - resistance - Math.floor(this.temporary(target, ANTI_MAGIC_TEMP_SPELL) * resistance / 100));
  }

  /** COMBAT.C Handle_combat_environment_events: each trap with someone on it goes off. */
  private springTraps() {
    for (const [cell, trap] of [...this.traps]) {
      const victim = this.at(cell);
      if (!victim) continue;
      this.log.push(tr(`${victim.character.name} spustil past!`, `${victim.character.name} triggered a trap!`));
      this.events.push({ kind: 'trap', target: victim.key, cell, spell: trap.spell, removed: !trap.lasting });
      const strength = this.resist(victim, trap.power);
      if (strength) {
        const damage = scaledSpellDamage(trap.damage, strength);
        this.damage(victim, trap.party && victim.side === 'monster' ? scaledByPercent(damage, settings.spells.rules.partyDamagePercent) : damage);
      }
      else {
        this.log.push(`${victim.character.name} ${RESISTS}.`);
        this.events.push({ kind: 'status', target: victim.key, text: RESISTS, resisted: true });
      }
      if (!trap.lasting) this.traps.delete(cell);
      this.checkEnd();
      if (this.result) return;
    }
  }

  // Add_temporary_effect: the timer restarts and ticks down at the end of each round.
  private until(power: number, duration = settings.spells.rules.temporaryEffectRounds) {
    return this.round + Math.max(1, Math.floor(power * duration / 100));
  }

  // COMBAT.C BERSERKER_TEMP_EFFECT: costs 25 % of current LP, gives 150 % strength, combat skills and damage.
  private enrage(fighter: Fighter, power: number) {
    if (!fighter.berserk) {
      const { lifeCostPercent, strengthPercent } = settings.spells.rules.berserk;
      this.damage(fighter, Math.floor(hp(fighter).value * lifeCostPercent / 100));
      this.scaleBase(fighter, strengthPercent, 100);
    }
    fighter.berserk = this.until(power);
  }

  // Remove_temporary_effect divides back by 150 %, so odd values lose a point for good.
  private calm(fighter: Fighter) {
    if (!fighter.berserk) return;
    fighter.berserk = 0;
    this.scaleBase(fighter, 100, settings.spells.rules.berserk.strengthPercent);
  }

  /** Scales the character's own strength, close, long and critical skills and damage; items stay as they are. */
  private scaleBase(fighter: Fighter, times: number, by: number) {
    const base = fighter.character.stats!;
    const scale = (own: { value: number }, effective: { value: number }) => {
      const value = Math.floor(own.value * times / by);
      effective.value += value - own.value;
      own.value = value;
    };
    scale(base.attributes[0], fighter.stats.attributes[0]);
    for (let skill = 0; skill < 3; skill++) scale(base.skills[skill], fighter.stats.skills[skill]);
    const damage = { value: base.damage }, effective = { value: fighter.stats.damage };
    scale(damage, effective);
    base.damage = damage.value;
    fighter.stats.damage = effective.value;
  }

  roll(range: number) { return Math.min(range - 1, Math.max(0, Math.floor(this.random() * range))); }
  private probe(value: number) { return value >= 100 || (value > 0 && this.roll(100) <= value); }
  /** A random min–max % of the value (combat.json damageVariancePercent, protectionVariancePercent). */
  private variance(value: number, { min, max }: { min: number; max: number }) {
    return Math.floor(Math.max(0, value) * (min + this.roll(Math.max(0, max - min) + 1)) / 100);
  }

  /** combat.json monsterDamagePercent (a difficulty): the share of its blows, critical hits, damaging spells and
   *  drains a monster deals to the party, at least 1 when it would hurt. */
  private monsterHarm(attacker: Fighter, target: Fighter, amount: number) {
    const percent = settings.combat.monsterDamagePercent;
    if (attacker.side !== 'monster' || target.side !== 'party' || amount <= 0 || percent === 100) return amount;
    return Math.max(1, Math.floor(amount * percent / 100));
  }

  private flee(fighter: Fighter) {
    fighter.left = true;
    this.log.push(tr(`${fighter.character.name} ustupuje.`, `${fighter.character.name} is fleeing.`));
    this.events.push({ kind: 'flee', actor: fighter.key });
  }

  /** COMBAT.C End_of_battle: Count_remaining_party_members leaves out the unconscious and the insane. */
  private checkEnd() {
    if (this.result) return;
    if (!this.standing().some(fighter => fighter.side === 'party' && !(status(fighter) & INSANE))) {
      this.result = this.party().some(fighter => fighter.left) ? 'retreat' : 'defeat';
    } else if (!this.standing().some(fighter => fighter.side === 'monster')) this.result = 'victory';
  }

  private damage(target: Fighter, damage: number, critical = false) {
    const points = Math.min(hp(target).value, Math.max(0, damage));
    hp(target).value -= points;
    this.log.push(points ? tr(`${target.character.name}: −${points} zdraví.`, `${target.character.name}: -${points} LP.`)
      : tr(`${target.character.name} odolává.`, `${target.character.name} takes no damage.`));
    this.events.push({ kind: 'damage', target: target.key, amount: points, ...(critical ? { critical } : {}) });
    if (!hp(target).value) {
      target.character.stats!.conditions |= DEAD;
      this.log.push(tr(`${target.character.name} padá.`, `${target.character.name} falls.`));
      this.events.push({ kind: 'die', target: target.key });
    } else if (points && target.sleep) {
      target.character.stats!.conditions &= ~SLEEP;
      target.sleep = 0;
    }
    return points;
  }

  private attack(fighter: Fighter, action: { kind: 'melee' | 'ranged'; cell: number; crazy?: boolean }) {
    const ranged = action.kind === 'ranged';
    const weapon = ranged ? this.weapon(fighter) : this.closeWeapon(fighter);
    const rules = settings.combat;
    const count = Math.max(1, fighter.stats.attacks ?? 1) * (fighter.hurry ? rules.hurryAttacksMultiplier : 1);
    for (let i = 0; i < count; i++) {
      const target = this.at(action.cell);
      if (!target || (target.side === fighter.side && !action.crazy) || (ranged && (!weapon?.count || !this.valid(fighter, action)))) break;
      // Remove_ammo_and_reload runs before the damage, so a spent last arrow no longer counts.
      let projectile: number | undefined;
      if (ranged && weapon) {
        const ammo = weapon.data.ammo ? this.ammunition(fighter, weapon) : weapon.data.consumed ? weapon : undefined;
        projectile = (ammo ?? weapon).data.projectile;
        if (ammo && !this.takeFromAmmoReserve(fighter, ammo) && --ammo.count === 0) fighter.stats.damage -= ammo.data.damage;
      }
      // COMACTS.C Calculate_afflicted_damage: Get_damage counts every body item, the ranged weapon too.
      let damage = fighter.stats.damage + Math.floor(fighter.stats.attributes[0].value / rules.strengthPerBonusDamage);
      // Temporary spells add their strength in % before the variance.
      damage += Math.floor(this.temporary(fighter, ATTACK_TEMP_SPELL) * damage / 100);
      const protection = target.stats.protection;
      this.log.push(`${fighter.character.name} → ${target.character.name}${weapon ? ` (${weapon.data.name})` : ''}.`);
      this.events.push({ kind: 'attack', actor: fighter.key, target: target.key, ranged,
        ...(weapon ? { weapon: weapon.data.name } : {}), ...(projectile !== undefined ? { projectile } : {}) });
      // PRTLOGIC.C Get_skill: blindness halves both attack skills.
      const skill = fighter.stats.skills[ranged ? 1 : 0].value;
      if (!this.probe(fighter.blinded || status(fighter) & BLIND ? Math.floor(skill * rules.blindAttackSkillPercent / 100) : skill)) {
        this.log.push(tr('Minul cíl.', 'Missed.'));
        this.events.push({ kind: 'miss', actor: fighter.key, target: target.key });
        continue;
      }
      let done: number;
      // Every blow that lands may break the attacker's weapon (ending the attack after this blow) and the target's
      // armour and helmet.
      const weaponBroke = this.breakItem(fighter, weapon);
      // Its type test (type or not broken) lets whatever is worn there take the roll.
      this.breakItem(target, target.equipment.find(item => item.slot === BODY_SLOT));
      this.breakItem(target, target.equipment.find(item => item.slot === HEAD_SLOT));
      if (!(target.flags & 128) && this.probe(fighter.stats.skills[2].value)) {
        this.log.push(tr('Kritický zásah.', 'Critical hit.'));
        done = this.damage(target, this.monsterHarm(fighter, target, hp(target).value), true);
      } else done = this.damage(target, this.monsterHarm(fighter, target, this.variance(damage, rules.damageVariancePercent)
        - this.variance(protection + Math.floor(this.temporary(target, DEFENCE_TEMP_SPELL) * protection / 100),
          rules.protectionVariancePercent)));
      // COMACTS.C: a monster's damaging hit runs its tactic's Attack_result.
      if (done && fighter.side === 'monster' && monsterAttackResult(this, fighter, target) === 'ended') {
        this.log.push(tr('Boj skončil.', 'The combat is over.'));
        this.result = 'ended';
        return;
      }
      if (weaponBroke) break;
    }
  }

  private cast(fighter: Fighter, action: Extract<Action, { kind: 'cast' }>) {
    const { spell, item } = this.option(fighter, action.spell, action.item)!;
    const effect = spellEffect(spell.id)!;
    let power: number;
    let life = 0;
    if (item !== undefined) {
      // MAGIC.C Handle_spell (MAIN.EXE 0x5fe34): spells cast from an item use a fixed strength (50) and lose a charge or piece.
      const equipped = this.magicItem(fighter, item)!;
      power = itemSpellStrength();
      if (item < BODY.length) {
        if (equipped.data.stackable) {
          if (--equipped.count === 0) fighter.stats.damage -= equipped.data.damage;
        } else if (equipped.charges !== INFINITE_CHARGES) equipped.charges = Math.max(0, (equipped.charges ?? 0) - 1);
      } else if (!this.consumePackedSpell(fighter, item, equipped)) {
        this.events.push({ kind: 'fail', actor: fighter.key });
        return;
      }
      this.log.push(tr(`${fighter.character.name} používá ${equipped.data.name}: ${spell.name}.`,
        `${fighter.character.name} uses ${equipped.data.name}: ${spell.name}.`));
    } else {
      const known = fighter.character.stats!.spells!;
      power = castStrength(known[spell.id]);
      life = this.lifeCost(fighter, spell) ?? 0;
      sp(fighter).value = Math.max(0, sp(fighter).value - spell.cost);
      improveSpell(fighter.character.stats!, fighter.stats.attributes[7].value, spell.id);
      this.log.push(tr(`${fighter.character.name} sesílá kouzlo ${spell.name}.`, `${fighter.character.name} casts ${spell.name}.`));
    }
    const status = (target: Fighter, text: string) => {
      this.log.push(`${target.character.name} ${text}.`);
      this.events.push({ kind: 'status', target: target.key, text, ...(text === RESISTS ? { resisted: true as const } : {}) });
    };
    if (life) {
      this.log.push(tr(`${fighter.character.name} platí kouzlo vlastním životem.`, `${fighter.character.name} pays for the spell with life points.`));
      this.damage(fighter, life);
      if (!active(fighter)) return;
    }
    const defend = (target: Fighter) => {
      const strength = this.resist(target, power);
      if (!strength) status(target, RESISTS);
      return strength;
    };
    if (effect.mega) {
      const monsters = this.standing().filter(other => other.side !== fighter.side);
      const count = Math.max(1, Math.floor(monsters.length * power / 100));
      const victims: Fighter[] = [];
      while (victims.length < Math.min(count, monsters.length)) {
        const pick = monsters[this.roll(monsters.length)];
        if (!victims.includes(pick)) victims.push(pick);
      }
      this.events.push({ kind: 'cast', actor: fighter.key, spell: spell.name, id: spell.id, power, cells: victims.map(victim => victim.cell) });
      for (const victim of victims) {
        if (defend(victim) && !(victim.flags & END_MONSTER)) this.damage(victim, hp(victim).value);
      }
      return;
    }
    if (effect.flee) {
      this.events.push({ kind: 'cast', actor: fighter.key, spell: spell.name, id: spell.id, power, cells: [] });
      for (const ally of this.standing().filter(other => other.side === fighter.side)) this.flee(ally);
      return;
    }
    if (effect.inspect) {
      this.events.push({ kind: 'cast', actor: fighter.key, spell: spell.name, id: spell.id, power, cells: [] });
      for (const target of this.standing().filter(other => other.side !== fighter.side)) {
        this.log.push(`${target.character.name}: ${hp(target).value}/${target.stats.health.max} ${tr('zdraví', 'LP')}.`);
      }
      return;
    }
    if (effect.blink) {
      const target = this.at(action.cell!);
      this.events.push({ kind: 'cast', actor: fighter.key, spell: spell.name, id: spell.id, power, cells: target ? [target.cell] : [] });
      if (!target) return;
      if (target.character.stats!.conditions & PARALYSED || target.frozen) { status(target, tr('nemůže být teleportován', 'cannot be teleported')); return; }
      if (!defend(target)) return;
      if (this.at(action.destination!)) { status(target, tr('má cíl teleportu obsazený', 'finds the teleport target occupied')); return; }
      this.events.push({ kind: 'move', actor: target.key, from: target.cell, to: action.destination! });
      target.cell = action.destination!;
      return;
    }
    if (effect.trap || effect.disarm) {
      // MAGIC.C Select_row_of_tactical_squares covers the whole row of the chosen square.
      const cells = effect.area === 'row'
        ? Array.from({ length: COLUMNS }, (_, index) => row(action.cell!) * COLUMNS + index) : [action.cell!];
      this.events.push({ kind: 'cast', actor: fighter.key, spell: spell.name, id: spell.id, power, cells });
      for (const cell of cells) {
        if (effect.trap) this.traps.set(cell, { ...effect.trap, power, spell: spell.id, party: fighter.side === 'party' });
        else if (this.traps.delete(cell)) this.log.push(tr('Past je odstraněna.', 'The trap is removed.'));
        else this.log.push(tr('Na poli není žádná past.', 'There is no trap on this square.'));
      }
      if (effect.trap) this.log.push(cells.length > 1 ? tr('Řada je zaminovaná.', 'The row is trapped.') : tr('Na poli je past.', 'The square is trapped.'));
      return;
    }
    const { scope } = combatSpellTarget(spell);
    const cells = effect.shield === 'self' ? [fighter.cell] : this.spellTargets(fighter, spell).filter(cell =>
      scope === 'all' || (scope === 'row' ? row(cell) === row(action.cell!) : cell === action.cell));
    this.events.push({ kind: 'cast', actor: fighter.key, spell: spell.name, id: spell.id, power, cells });
    for (const cell of cells) {
      const target = this.at(cell);
      if (!target) continue;
      if (effect.cure) {
        const conditions = target.character.stats!;
        if (conditions.conditions & effect.cure) status(target, tr('je vyléčen', 'is cured'));
        conditions.conditions &= ~effect.cure;
        if (effect.cure & SLEEP) target.sleep = 0;
        if (effect.cure & BLIND) target.blinded = 0;
      }
      if (effect.heal) {
        const gained = Math.min(target.stats.health.max - hp(target).value, spellHealing(target.stats.health.max, effect.heal, power));
        hp(target).value += gained;
        this.log.push(`${target.character.name}: +${gained} ${tr('zdraví', 'LP')}.`);
        this.events.push({ kind: 'heal', target: target.key, amount: gained });
        continue;
      }
      if (effect.cure) continue;
      if (effect.hurry) { target.hurry = this.until(power); status(target, tr('zrychluje', 'is accelerated')); continue; }
      if (effect.berserk) { this.enrage(target, power); status(target, tr('zuří', 'goes berserk')); continue; }
      if (effect.shield) {
        // Do_C2_Spell_6 / Do_C3_Spell_13: party members get defence and anti-magic temporary spells for
        // max(strength * 10 / 100, 1) hours of the 5 Nov 1995 sources (unverified in 1.38), unless already active.
        if (target.side !== 'party') continue;
        const steps = Math.max(1, Math.floor(power * settings.spells.rules.shieldHours / 100)) * STEPS_PER_HOUR;
        for (const type of [DEFENCE_TEMP_SPELL, ANTI_MAGIC_TEMP_SPELL]) {
          if (this.temporary(target, type)) continue;
          target.temporary = target.temporary.filter(spell => spell.type !== type);
          target.temporary.push({ type, strength: power, steps });
        }
        status(target, tr('je chráněn', 'is protected'));
        continue;
      }
      const defended = effect.undefended ? power : defend(target);
      if (!defended) continue;
      const strength = effect.fullStrength ? power : defended;
      if (effect.banish) {
        if (target.flags & END_MONSTER || (effect.banish === 'demon' && !(target.flags & DEMON))) status(target, RESISTS);
        else this.damage(target, hp(target).value);
        continue;
      }
      if (effect.damage) this.damage(target, this.monsterHarm(fighter, target, partySpellDamage(fighter, scaledSpellDamage(effect.damage, strength))));
      if (!active(target)) continue;
      if (effect.condition) {
        target.character.stats!.conditions |= effect.condition;
        status(target, CONDITION_TEXT[effect.condition] ?? CONDITIONS[Math.log2(effect.condition)]?.toLowerCase() ?? tr('trpí', 'suffers'));
      }
      if (effect.freeze) {
        target.frozen = this.until(strength, settings.spells.rules.freezeRounds);
        status(target, tr('zamrzá', 'is frozen'));
      }
      if (effect.blind) { target.blinded = this.until(strength); status(target, tr('je oslepen', 'is blinded')); }
      if (effect.sleep) {
        target.sleep = 1;
        target.character.stats!.conditions |= SLEEP;
        status(target, tr('usíná', 'falls asleep'));
      }
      if (effect.panic) {
        if (target.flags & END_MONSTER) status(target, RESISTS);
        else {
          if (target.side === 'party') target.character.stats!.conditions |= PANIC;
          else {
            const loss = settings.spells.rules.panicMoraleLoss;
            target.morale = Math.max(0, target.morale - loss.base - Math.floor(strength * loss.strengthPercent / 100));
          }
          status(target, tr('se leká', 'panics'));
        }
      }
      if (effect.drain) {
        // COMMAG3.C: drained share is max(strength * 30 / 100, 1) percent of the victim's maximum.
        const from = effect.drain === 'health' ? hp(target) : sp(target);
        const to = effect.drain === 'health' ? hp(fighter) : sp(fighter);
        const max = target.stats[effect.drain].max;
        const share = Math.max(1, Math.floor(strength * settings.spells.rules.drainPercent / 100));
        const amount = Math.min(from.value, this.monsterHarm(fighter, target, Math.max(1, Math.floor(max * share / 100))));
        if (effect.drain === 'health') this.damage(target, amount);
        else from.value -= amount;
        to.value = Math.min(effect.drain === 'health' ? fighter.stats.health.max : fighter.stats.magic.max, to.value + amount);
      }
    }
  }

  /** Development helper (localhost): kills every remaining monster so the battle ends in victory with full XP and loot. */
  winInstantly() {
    if (this.result) return;
    for (const fighter of this.fighters) {
      if (fighter.side !== 'monster' || fighter.left) continue;
      if (hp(fighter).value > 0) this.damage(fighter, hp(fighter).value);
      else fighter.character.stats!.conditions |= DEAD;
    }
    this.orders.clear();
    this.repeated.clear();
    this.checkEnd();
  }

  spoils() {
    // COMBAT.C Destroy_participant: only killed monsters (not fled ones) grant experience and loot.
    const killed = this.fighters.filter(fighter => fighter.side === 'monster' && !active(fighter) && !fighter.left);
    // leveling.json experiencePercent (a difficulty) scales the reward.
    const experience = Math.floor(killed.reduce((sum, fighter) => sum + fighter.reward, 0) * settings.leveling.experiencePercent / 100);
    const loot: Loot = { gold: 0, rations: 0, packets: [] };
    for (const fighter of killed) {
      loot.gold += fighter.character.gold;
      loot.rations += fighter.character.rations;
      loot.packets.push(...fighter.equipment.filter(item => item.count).map(({ data: _, slot: __, ...packet }) => packet),
        ...fighter.backpack.filter(packet => packet.count > 0));
    }
    loot.packets.push(...this.apres.map(packet => ({ ...packet })));
    return { experience, loot };
  }

  private experienceRecipients() {
    return this.party().filter(fighter => hp(fighter).value > 0 && !(status(fighter) & DEAD));
  }

  experiencePerMember() {
    const count = this.experienceRecipients().length;
    const { experience } = this.spoils();
    return count && experience ? Math.max(1, Math.floor(experience / count)) : 0;
  }

  async settle(source: Installation, game: GameState, takeLoot: boolean, npc?: { map: number; slot: number }) {
    if (!this.result || this.settled) return false;
    this.settled = true;
    Object.assign(game.events, this.pack);
    for (const fighter of this.party()) {
      const member = game.party?.find(other => other.id === fighter.character.id);
      if (!member?.stats) continue;
      // Combat_ModExit ends every temporary effect; berserk leaves its rounded values behind.
      this.calm(fighter);
      const stats = fighter.character.stats!;
      member.stats.attributes[0].value = stats.attributes[0].value;
      for (let skill = 0; skill < 3; skill++) member.stats.skills[skill].value = stats.skills[skill].value;
      // Character data stores base damage. The next loadout adds the equipped bonuses again.
      member.stats.damage = stats.damage;
      member.stats.health.value = stats.health.value;
      member.stats.magic.value = stats.magic.value;
      member.stats.conditions = stats.conditions & ~TEMPORARY_CONDITIONS;
      member.stats.spells = stats.spells;
      member.gold = fighter.character.gold;
      member.rations = fighter.character.rations;
      const temporary = fighter.temporary.filter(spell => spell.steps > 0);
      if (temporary.length) (game.temporarySpells ??= new Map()).set(member.id, temporary);
      else game.temporarySpells?.delete(member.id);
      // Equipped ammunition and thrown weapons have already been consumed in the battle.
      member.equipment = this.currentEquipment(fighter);
    }
    if (this.result !== 'victory') return false;
    if (npc) (game.events.disabledNpcs ??= new Set()).add(npcKey(npc.map, npc.slot));
    const { loot } = this.spoils();
    const share = this.experiencePerMember();
    for (const fighter of this.experienceRecipients()) {
      const member = game.party?.find(other => other.id === fighter.character.id);
      if (member?.stats) member.stats.experience = Math.min(0xffffffff, member.stats.experience + share);
    }
    if (!takeLoot) return false;
    if (!await canTake(source, game, loot)) {
      // Taking the loot without the after-combat screen: what fits, item by item, as a player would pick it.
      let taken = false;
      for (const packet of loot.packets) {
        if (!await canTake(source, game, { gold: 0, rations: 0, packets: [packet] })) continue;
        storePacket(game.events, packet);
        taken = true;
      }
      return taken;
    }
    alterResources(game, 'gold', loot.gold);
    alterResources(game, 'rations', loot.rations);
    for (const packet of loot.packets) storePacket(game.events, packet);
    return true;
  }
}
