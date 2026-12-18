/** The game's tunable rules and data from game-settings/*.json. The files hold the current values; the data files
 *  (characters, monsters, items, spells, potions) replace what the original game files say. A later settings layer,
 *  such as a difficulty, is merged over them with applySettingsOverride. */
import characters from '../game-settings/characters.json' with { type: 'json' };
import combat from '../game-settings/combat.json' with { type: 'json' };
import economy from '../game-settings/economy.json' with { type: 'json' };
import items from '../game-settings/items.json' with { type: 'json' };
import leveling from '../game-settings/leveling.json' with { type: 'json' };
import monsters from '../game-settings/monsters.json' with { type: 'json' };
import potions from '../game-settings/potions.json' with { type: 'json' };
import spells from '../game-settings/spells.json' with { type: 'json' };
import survival from '../game-settings/survival.json' with { type: 'json' };
import easy from '../game-settings/difficulties/easy.json' with { type: 'json' };
import normal from '../game-settings/difficulties/normal.json' with { type: 'json' };
import rules from '../game-settings/difficulties/rules.json' with { type: 'json' };
import { tr } from './lang.ts';

/** JSON keys of Character_data attributes, skills and conditions in their original order. */
export const ATTRIBUTE_KEYS = ['strength', 'intelligence', 'dexterity', 'speed', 'stamina', 'luck', 'magicResistance',
  'magicTalent', 'age'] as const;
export const SKILL_KEYS = ['closeCombat', 'rangedCombat', 'criticalHit', 'lockPicking'] as const;
export const CONDITION_KEYS = ['unconscious', 'poisoned', 'diseased', 'exhausted', 'lamed', 'fleeing', 'drunk', 'blind',
  'panic', 'asleep', 'insane', 'irritated'] as const;
export type AttributeKey = typeof ATTRIBUTE_KEYS[number];
export type SkillKey = typeof SKILL_KEYS[number];

type Rating = { value: number; max: number };
export interface FighterSettings {
  /** Only for orientation; the name comes from the game files. */
  name?: string;
  level?: number;
  experience?: number;
  training?: number;
  gold?: number;
  rations?: number;
  attacks?: number;
  health?: Rating;
  magic?: Rating;
  protection?: number;
  damage?: number;
  attributes?: Partial<Record<AttributeKey, Rating>>;
  skills?: Partial<Record<SkillKey, Rating>>;
  growth?: { levelsPerAttack?: number; healthPerLevel?: number; magicPerLevel?: number; trainingPerLevel?: number };
  spells?: { id: number; name?: string; strength: number }[];
  experienceReward?: number;
  morale?: number;
}

export interface ItemSettings {
  name?: string;
  type?: string;
  damage?: number;
  protection?: number;
  health?: number;
  magic?: number;
  attributeBonus?: { attribute: string; value: number };
  skillBonus?: { skill: string; value: number };
  skillPenalties?: { skill: string; value: number }[];
  spellStrength?: number;
  charges?: number;
  maxCharges?: number;
  breakChance?: number;
  weight?: number;
  price?: number;
}

export interface CombatEffectSettings {
  damage?: number; heal?: number; cure?: string[]; condition?: string;
  freeze?: boolean; blind?: boolean; sleep?: boolean; flee?: boolean; inspect?: boolean; hurry?: boolean; panic?: boolean;
  mega?: boolean; blink?: boolean; berserk?: boolean; disarm?: boolean; undefended?: boolean; fullStrength?: boolean;
  drain?: string; shield?: string; banish?: string; area?: string;
  trap?: { damage: number; lasting?: boolean };
}
export interface FieldEffectSettings { heal?: number; cure?: string[]; light?: boolean; map?: boolean; recover?: boolean }
export interface SpellSettings {
  name?: string;
  school?: string;
  cost?: number;
  level?: number;
  combat?: CombatEffectSettings;
  field?: FieldEffectSettings;
}

export interface PotionSettings { name?: string; healthPercent?: number; magicPercent?: number; cure?: string }

const original = {
  leveling,
  characters: characters as Record<string, FighterSettings>,
  monsters: monsters as Record<string, FighterSettings>,
  combat,
  spells: spells as { rules: typeof spells.rules; spells: Record<string, SpellSettings> },
  items: items as Record<string, ItemSettings>,
  potions: potions as Record<string, PotionSettings>,
  survival,
  economy,
};
export type GameSettings = typeof original;
export type SettingsOverride = DeepPartial<GameSettings>;
type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/** The settings in force. Read them when needed rather than copying values, so that an override reaches everything. */
export const settings: GameSettings = structuredClone(original);
const listeners: (() => void)[] = [];

/** Merges a partial settings layer (e.g. a difficulty) over the current settings: objects merge key by key, arrays and
 *  values replace. */
export function applySettingsOverride(override: SettingsOverride) {
  merge(settings as unknown as Record<string, unknown>, override as Record<string, unknown>);
  for (const listener of listeners) listener();
}

/** Back to the values of the game-settings files. */
export function resetSettings() {
  Object.assign(settings, structuredClone(original));
  for (const listener of listeners) listener();
}

/** Derived lookups built from the settings, rebuilt after an override. */
export function derived<T>(build: () => T) {
  let value: T | undefined;
  listeners.push(() => { value = undefined; });
  return () => value ??= build();
}

function merge(target: Record<string, unknown>, source: Record<string, unknown>) {
  for (const [key, value] of Object.entries(source)) {
    const current = target[key];
    if (isObject(value) && isObject(current)) merge(current, value);
    else if (value !== undefined) target[key] = structuredClone(value);
  }
}
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** game-settings/difficulties: each a settings layer over the files, in the order the new game offers them. */
export const DIFFICULTIES = [
  { id: 'easy', ...difficultyFile(easy as DifficultyFile) },
  { id: 'normal', ...difficultyFile(normal as DifficultyFile) },
  { id: 'rules', ...difficultyFile(rules as DifficultyFile) },
] as const;
/** name and description are Czech, nameEn and descriptionEn English; the entries hold those of the current language (lang.ts). */
type DifficultyFile = { name: string; nameEn?: string; description: string; descriptionEn?: string; settings: SettingsOverride };
function difficultyFile(file: DifficultyFile) {
  return { name: tr(file.name, file.nameEn ?? file.name), description: tr(file.description, file.descriptionEn ?? file.description),
    settings: file.settings };
}
export type Difficulty = typeof DIFFICULTIES[number]['id'];
/** "Podle pravidel": the original rules, also for games saved before difficulties existed. */
export const DEFAULT_DIFFICULTY: Difficulty = 'rules';
export const isDifficulty = (value: unknown): value is Difficulty => DIFFICULTIES.some(entry => entry.id === value);

let difficulty: Difficulty = DEFAULT_DIFFICULTY;
export const currentDifficulty = () => difficulty;

/** The settings files with the difficulty's layer over them. */
export function setDifficulty(id: Difficulty | undefined) {
  const next = DIFFICULTIES.find(entry => entry.id === (id ?? DEFAULT_DIFFICULTY))!;
  resetSettings();
  applySettingsOverride(next.settings);
  difficulty = next.id;
}

/** A condition bit mask from condition names (CONDITION_KEYS). */
export function conditionMask(names: readonly string[] | string | undefined) {
  let mask = 0;
  for (const name of typeof names === 'string' ? [names] : names ?? []) {
    const index = CONDITION_KEYS.indexOf(name as typeof CONDITION_KEYS[number]);
    if (index < 0) throw new Error(`game-settings: neznámý stav „${name}“.`);
    mask |= 1 << index;
  }
  return mask;
}
