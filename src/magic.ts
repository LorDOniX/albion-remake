import type { Installation, ItemPacket } from './assets.ts';
import { conditionMask, derived, settings } from './game-settings.ts';
import { changePacket, effectiveStats, memberItems, STEPS_PER_HOUR, type ItemLocation } from './party.ts';
import type { GameState, MemberStats, PartyMember } from './state.ts';
import { tr } from './lang.ts';

export type SpellData = Awaited<ReturnType<Installation['spell']>>;
type ItemData = Awaited<ReturnType<Installation['item']>>;

// MAGIC.H spell areas: the map type (city, dungeon, wilderness, interior), combat and the spaceship.
export const COMBAT_AREA = 5;
const SPACESHIP_AREA = 6;
export const SPELLS_PER_CLASS = 30;
const SPELL_SCROLL = 9, BROKEN = 2, MAGIC_CHECK = 1, INFINITE_CHARGES = 255;

const EXHAUSTED = 1 << 3;

export function spellArea(mapFlags: number) {
  return mapFlags & 16 ? SPACESHIP_AREA : (mapFlags >> 2) & 3;
}

export const spellClass = (id: number) => Math.floor((id - 1) / SPELLS_PER_CLASS);
export const spellExists = (spell: SpellData) => spell.contexts !== 0;
export const castStrength = (raw: number) => Math.max(1, Math.floor((raw + 50) / 100));

/** Spell strength gained per point of magic talent when a spell is learnt or cast. */
export const magicTalentToStrength = () => settings.spells.rules.magicTalentToStrength;
/** MAGIC.C Handle_spell (MAIN.EXE 0x5fe34): every spell cast from an item uses this fixed strength (50). */
export const itemSpellStrength = () => settings.spells.rules.itemSpellStrength;

/** LP spent when SP run short (Calculate_required_LP); undefined if the caster cannot afford it. */
export function requiredLife(cost: number, magic: number, health: number, stamina: number) {
  const missing = cost - magic;
  if (missing <= 0) return 0;
  const { basePercent, staminaPercent } = settings.spells.rules.lifeCostWhenOutOfMagic;
  const life = Math.floor(missing * Math.max(Math.floor((100 - stamina) * staminaPercent / 100) + basePercent, 1) / 100);
  return life > health ? undefined : life;
}

/** Life points a healing spell gives: heal % of the maximum at full strength, times spells.json healingPercent. */
export const spellHealing = (max: number, heal: number, strength: number) =>
  Math.max(1, Math.floor(max * heal * strength * settings.spells.rules.healingPercent / 1000000));

export function improveSpell(stats: MemberStats, talent: number, id: number) {
  const spells = stats.spells ??= {};
  spells[id] = Math.min(settings.spells.rules.maxSpellStrength, (spells[id] ?? 0) + Math.max(0, talent) * magicTalentToStrength());
}

export function learnSpell(stats: MemberStats, id: number) {
  const spells = stats.spells ??= {};
  if (spells[id] === undefined) spells[id] = Math.max(0, stats.attributes[7].value) * magicTalentToStrength();
}

// SPELLS.C handlers usable outside combat (game-settings/spells.json "field"); heal is a percentage of maximum LP at
// full strength.
type FieldEffect = { heal?: number; cure?: number; light?: boolean; map?: boolean; recover?: boolean };
const fieldEffects = derived(() => new Map(Object.entries(settings.spells.spells).flatMap(([id, spell]) => {
  const field = spell.field;
  return field ? [[Number(id), { ...field, cure: field.cure && conditionMask(field.cure) } as FieldEffect] as const] : [];
})));
export const fieldSpellEffect = (id: number): Readonly<FieldEffect> | undefined => fieldEffects().get(id);

export type FieldMagicUi = {
  chooseMember(title: string, members: PartyMember[]): Promise<PartyMember | undefined>;
  showMap(): Promise<void>;
  is3D: boolean;
  text(id: number, fallback: string): Promise<string>;
  /** SPELLS.C: Play_sound_effect(38, 80, 100, 50, 0) at the start of the handlers. */
  sound?(): void;
  /** STATAREA.C Display_party_damage: the pain (negative) or healing symbol over the member's portrait. With it the
   *  life changes are not reported as text, as in the original. */
  hud?(member: PartyMember, change: number): void;
  /** STATAREA.C Set_permanent_message_nr: a line in the text area under the map instead of a window. */
  say?(text: string): void;
  /** MAGIC.C Cast_spell: once the target is chosen the cast goes through the event chains (CAST_SPELL_ACTION with the
   *  spell class and number); false means a chain forbade it, and nothing is cast or paid. */
  perform?(spellClass: number, spellNumber: number): Promise<boolean>;
};

export type SpellEntry = { spell: SpellData; strength: number; life?: number; usable: boolean };

export async function spellBook(source: Installation, member: PartyMember, area: number) {
  const stats = member.stats;
  if (!stats?.spells) return [];
  const stamina = (await effectiveStats(source, member))!.attributes[4].value;
  const entries: SpellEntry[] = [];
  for (const [key, raw] of Object.entries(stats.spells)) {
    const spell = await source.spell(Number(key));
    if (!spellExists(spell)) continue;
    const life = requiredLife(spell.cost, stats.magic.value, stats.health.value, stamina);
    entries.push({ spell, strength: castStrength(raw), life,
      usable: Boolean(spell.contexts & (1 << area)) && life !== undefined && stats.level >= spell.level && !(stats.conditions & 1) });
  }
  return entries.sort((a, b) => a.spell.id - b.spell.id);
}

/** Why an item cannot cast its spell here: a system text number, -1 for no charges, 0 when it can. */
export function itemSpellBlock(item: ItemData, packet: ItemPacket, stats: MemberStats, spell: SpellData, area: number) {
  if (!item.spell) return 93;
  if ((packet.flags ?? 0) & BROKEN) return 191;
  if (!(item.classes & (1 << stats.profession))) return 599;
  if (!item.stackable && !packet.charges) return -1;
  if (!(spell.contexts & (1 << area))) return 423;
  return 0;
}

export async function learnFromScroll(source: Installation, game: GameState, at: ItemLocation, learner = at.member) {
  const member = game.party?.find(other => other.id === learner);
  const entry = memberItems(game, at.member).find(other => other.at.slot === at.slot && Boolean(other.at.body) === Boolean(at.body));
  const stats = member?.stats;
  if (!entry || !stats) return 191;
  const item = await source.item(entry.packet.item);
  if (item.type !== SPELL_SCROLL || !item.spell) return 93;
  if ((entry.packet.flags ?? 0) & BROKEN) return 191;
  if (!((stats.schools ?? 0) & (1 << spellClass(item.spell)))) return 187;
  if (stats.spells?.[item.spell] !== undefined) return 188;
  if ((await source.spell(item.spell)).level > stats.level) return 189;
  learnSpell(stats, item.spell);
  await consume(source, game, at, entry.packet, item);
  return 190;
}

async function consume(source: Installation, game: GameState, at: ItemLocation, packet: ItemPacket, item: ItemData) {
  if (item.stackable || item.type === SPELL_SCROLL) {
    await changePacket(source, game, at, packet.count > 1 ? { ...packet, count: packet.count - 1 } : undefined);
  } else if (packet.charges !== INFINITE_CHARGES) {
    const charges = Math.max(0, (packet.charges ?? 0) - 1);
    const { charges: _, ...rest } = packet;
    await changePacket(source, game, at, charges ? { ...packet, charges } : rest);
  }
}

export function examined(packet: ItemPacket) { return Boolean((packet.flags ?? 0) & MAGIC_CHECK); }

/**
 * Casts a spell outside combat (MAGIC.C Cast_spell / Handle_spell). Returns undefined when the player
 * cancels target selection; otherwise the messages to show, after costs have been paid.
 */
export async function castField(source: Installation, game: GameState, caster: PartyMember, id: number,
  area: number, ui: FieldMagicUi, item?: ItemLocation) {
  const stats = caster.stats;
  const spell = await source.spell(id);
  const effect = fieldSpellEffect(id);
  if (!stats || !effect || !(spell.contexts & (1 << area))) return [await ui.text(423, 'Kouzlo nelze seslat tady a teď!')];
  const party = game.party ?? [];
  let targets: PartyMember[] = [];
  if (spell.target & 1) {
    const chosen = await ui.chooseMember(await ui.text(87, 'Na kterého člena zakouzlit?'), party.filter(member => member.stats));
    if (!chosen) return;
    targets = [chosen];
  } else if (spell.target & 4) targets = party.filter(member => member.stats);
  const school = spellClass(id);
  if (ui.perform && !await ui.perform(school, id - school * SPELLS_PER_CLASS)) return [];

  const messages: string[] = [];
  let strength: number;
  if (item) {
    const entry = memberItems(game, item.member).find(other => other.at.slot === item.slot && Boolean(other.at.body) === Boolean(item.body));
    if (!entry) return [await ui.text(191, 'Předmět je zničený!')];
    const data = await source.item(entry.packet.item);
    const block = itemSpellBlock(data, entry.packet, stats, spell, area);
    if (block) return [await ui.text(block, 'Předmět nemá žádné náboje.')];
    strength = itemSpellStrength();
    await consume(source, game, item, entry.packet, data);
  } else {
    if (stats.spells?.[id] === undefined || stats.level < spell.level) return [await ui.text(423, 'Kouzlo nelze seslat tady a teď!')];
    const effective = (await effectiveStats(source, caster))!;
    const life = requiredLife(spell.cost, stats.magic.value, stats.health.value, effective.attributes[4].value);
    if (life === undefined) return [await ui.text(426, 'Nemá dostatek sil na vyvolání tohoto kouzla!')];
    if (life) {
      // MAGIC.C: Do_damage for the missing magic points, then message 725 in the text area.
      stats.health.value -= life;
      if (stats.health.value <= 0) { stats.health.value = 0; stats.conditions |= 1; }
      ui.hud?.(caster, -life);
      const paid = (await ui.text(725, '{SUBJ}{NAME} použil životní body na kouzlení!')).replace(/\{SUBJ\}\{NAME\}/g, caster.name);
      if (ui.say) ui.say(paid);
      else messages.push(paid);
    }
    stats.magic.value = Math.max(0, stats.magic.value - spell.cost);
    strength = castStrength(stats.spells[id]);
    improveSpell(stats, effective.attributes[7].value, id);
  }

  // Recuperation on a rested party stops before its sound (C1_Spell_11_handler); every other handler starts with it.
  const tired = (game.events.campHours ?? 0) > settings.survival.tiredAfterHours;
  if (!(effect.recover && !tired)) ui.sound?.();
  if (effect.map) {
    if (ui.is3D) await ui.showMap();
    else messages.push(await ui.text(600, 'Toto kouzlo účinkuje pouze na 3D mapě!'));
  }
  if (effect.light) {
    const light = game.events.lightSpell;
    // SPELLS.C C0_Spell_21_handler: Set_light_spell(Strength, Strength) lasts Strength hours, more casts add up.
    const steps = strength * STEPS_PER_HOUR;
    game.events.lightSpell = light?.steps
      ? { steps: Math.min(32767, light.steps + steps), strength: Math.max(light.strength, strength) } : { steps, strength };
    if (!ui.hud) messages.push(tr(`${spell.name}: okolí je osvětleno.`, `${spell.name}: the surroundings are lit.`));
  }
  // SPELLS.C C1_Spell_11_handler: Recuperation only works on a tired party (TIRED_DURATION, otherwise text 413).
  if (effect.recover && !tired) {
    messages.push(await ui.text(413, 'Družina není unavená!'));
  } else if (effect.recover) {
    for (const member of party) {
      const current = member.stats;
      if (!current || current.conditions & 1) continue;
      current.conditions &= ~EXHAUSTED;
      const full = (await effectiveStats(source, member))!;
      const before = current.health.value;
      const divisor = settings.survival.recoveryAttributeDivisor;
      current.health.value = Math.min(full.health.max, current.health.value + full.health.max + Math.floor(full.attributes[4].value / divisor));
      if (current.health.value > before) ui.hud?.(member, current.health.value - before);
      if (full.magic.max) current.magic.value = Math.min(full.magic.max,
        current.magic.value + full.magic.max + Math.floor(full.attributes[7].value / divisor));
    }
    game.events.campHours = 0;
    if (!ui.hud) messages.push(tr('Družina je zotavena.', 'The party has recuperated.'));
  }
  for (const target of targets) {
    const current = target.stats!;
    if (effect.cure) {
      const had = current.conditions & effect.cure;
      current.conditions &= ~effect.cure;
      if (had) messages.push((await ui.text(625, '{SUBJ}{NAME} je uzdraven!')).replace(/\{SUBJ\}\{NAME\}/g, target.name));
    }
    if (effect.heal) {
      // PRTLOGIC.C Do_healing: the life points rise and an unconscious member comes round (Revive_party_member).
      const max = (await effectiveStats(source, target))!.health.max;
      const gained = Math.min(max - current.health.value, spellHealing(max, effect.heal, strength));
      current.health.value += gained;
      if (current.health.value > 0) current.conditions &= ~1;
      // Show_party_member_healing: the healing symbol with the gain, no text.
      if (ui.hud) { if (gained > 0) ui.hud(target, gained); } else messages.push(`${target.name}: +${gained} ${tr('zdraví', 'LP')}.`);
    }
  }
  return messages.length || !targets.length || ui.hud ? messages : [tr(`${spell.name}: kouzlo nikoho nezasáhlo.`, `${spell.name}: the spell does not hit anybody.`)];
}
