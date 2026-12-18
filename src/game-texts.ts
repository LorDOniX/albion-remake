/**
 * The game's texts from game-texts/*.json, written from the game files by tools/export-game-texts.mjs: the system
 * texts (SYSTEXTS), the dialogue words (WORDLIS0), the item names (ITEMNAME.DAT), the map texts (MAPTEXT) and the
 * event texts (EVNTTXT). Each file names the installation it was exported from (Installation.edition); the game uses
 * the files only with that installation and reads another one's texts from its own XLD files.
 * The files are loaded when a text of theirs is first needed, so they stay out of the main bundle.
 */
export interface TextFile<T> { edition: string; texts: T }
export interface GameTexts {
  /** System text number → text, with its {…} codes and %d placeholders. */
  system: Record<string, string>;
  /** Word number (500–1499) → word. */
  words: Record<string, string>;
  /** Item number → name. */
  items: Record<string, string>;
  /** Map number → its texts in order (MAPTEXT); ^ breaks a line. */
  maps: Record<string, string[]>;
  /** Event set number → its texts in order (EVNTTXT: conversations and item events). */
  events: Record<string, string[]>;
}
export type TextKind = keyof GameTexts;

const files: { [K in TextKind]: () => Promise<{ default: unknown }> } = {
  system: () => import('../game-texts/system.json', { with: { type: 'json' } }),
  words: () => import('../game-texts/words.json', { with: { type: 'json' } }),
  items: () => import('../game-texts/items.json', { with: { type: 'json' } }),
  maps: () => import('../game-texts/maps.json', { with: { type: 'json' } }),
  events: () => import('../game-texts/events.json', { with: { type: 'json' } }),
};
const loaded = new Map<TextKind, Promise<TextFile<unknown> | undefined>>();

/** A text file, or undefined when it is missing or broken (then the game files' texts apply). */
export function gameTextFile<K extends TextKind>(kind: K) {
  let file = loaded.get(kind);
  if (!file) {
    loaded.set(kind, file = files[kind]().then(module => {
      const value = module.default as TextFile<unknown>;
      return value && typeof value.edition === 'string' && value.texts && typeof value.texts === 'object' ? value : undefined;
    }, () => undefined));
  }
  return file as Promise<TextFile<GameTexts[K]> | undefined>;
}

/** The characters the game's fonts can draw (ASCII and the Czech/German letters of MAIN.EXE 0x13f257) and the line break. */
export const TEXT_CHARACTERS = /^[\x20-\x7e\náéíóúůčďěňřšťžýäÄöÖüÜß]*$/;
