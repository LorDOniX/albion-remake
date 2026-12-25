import type { Installation } from './assets.ts';
import { changeAmount, changeBit, compare, readEventSet, readPlace, word, type PlaceService } from './events.ts';
import { language } from './lang.ts';
import { setPackCount } from './party.ts';
import type { EventProgress } from './state.ts';

const START = 6;
const FINISH = 7;
const ANSWER = 8;
const TOPIC = 0;
const ITEM = 1;
const ANY_WORD = 2;
const ASK_TO_LEAVE = 5;
// EVELOGIC.H UNKNOWN_WORD_ACTION: a typed word that is not in the dictionary (DIALOGUE.C Handle_word_default_MC_entry).
const UNKNOWN = 9;
const END = 0xffff;
// DIALOGUE.C default entries: ask about a word, show an item, leave the party, say goodbye; 5 is the FAQ entry.
const DEFAULT_ENTRIES = [0, 1, 3, 4];
const FAQ = 5;

/** A multiple-choice entry; `gap` puts DIALOGUE.C's empty entry (8 lines) before it. */
export interface DialogueChoice { value: string; label: string; gap?: boolean; used?: boolean }
export interface TextSpan { text: string; tone?: number; strong?: boolean; technical?: boolean }
export interface TextPerson { name: string; sex?: number; race?: number; profession?: number }
/** The characters GAMETEXT.C can select with LEAD, SELF, SUBJ, INVE, DIAL, COMB and VICT. */
export interface TextCast {
  leader?: TextPerson; self?: TextPerson; subject?: TextPerson; inventory?: TextPerson;
  partner?: TextPerson; combat?: TextPerson; victim?: TextPerson;
  /** GAMETEXT.C HLC_Unknown_word ({UNKN}), HLC_Weapon ({WEAP}), HLC_Damage ({DAMG}), HLC_Price ({PRIC}). */
  unknownWord?: string; weapon?: string; damage?: number; price?: number;
}

// GAMETEXT.C system texts: he/him/his/man by sex, then class, class insult, race and race insult.
const PRONOUNS: Record<string, number> = { HE: 75, HIM: 78, HIS: 81, MAN: 84 };
const PROFESSION_TEXT = 95, PROFESSION_INSULT = 135, RACE_TEXT = 456, RACE_INSULT = 472;
const variableTexts = new Map<number, string>();

/** Loads the system texts that replace the text variables {HE}, {HIS}, {RACE}, {CLAS}… */
export async function loadTextVariables(source: Pick<Installation, 'systemText'>) {
  if (variableTexts.size) return;
  const ids = [...Array.from({ length: 12 }, (_, i) => 75 + i), ...Array.from({ length: 40 }, (_, i) => PROFESSION_TEXT + i),
    ...Array.from({ length: 32 }, (_, i) => RACE_TEXT + i)];
  const texts = await Promise.all(ids.map(id => source.systemText(id).catch(() => '')));
  ids.forEach((id, index) => variableTexts.set(id, texts[index] ?? ''));
}

function textVariable(tag: string, person: TextPerson | undefined) {
  if (tag === 'NAME') return person?.name ?? '';
  if (tag in PRONOUNS) return variableTexts.get(PRONOUNS[tag] + (person?.sex === 0 ? 0 : person?.sex === 1 ? 1 : 2)) ?? '';
  if (tag === 'RACE' || tag === 'RACI') return variableTexts.get((tag === 'RACE' ? RACE_TEXT : RACE_INSULT) + (person?.race ?? 0)) ?? '';
  if (tag === 'CLAS' || tag === 'CLSI') {
    return variableTexts.get((tag === 'CLAS' ? PROFESSION_TEXT : PROFESSION_INSULT) + (person?.profession ?? 0)) ?? '';
  }
}

type CastRole = 'leader' | 'self' | 'subject' | 'inventory' | 'partner' | 'combat' | 'victim';
const SELECTORS: Record<string, CastRole> = {
  LEAD: 'leader', SELF: 'self', SUBJ: 'subject', INVE: 'inventory', DIAL: 'partner', COMB: 'combat', VICT: 'victim', PUM: 'subject',
};

// Czech edition typos: a variable whose opening brace became "(" or went missing ("vytriskla(LEAD}{NAME}",
// "^ ^ LEAD}{NAME}", "jed v HIS }těle"), or "{WO RDBathrig}" with a stray space in EVNTTXT3[20].
const BROKEN_VARIABLE = /(\p{L})?(?:\(|(?<![{\p{L}]))(LEAD|SUBJ|INVE|SELF|DIAL|COMB|VICT|HE|HIM|HIS|MAN)( *)\}/gu;

// Original Czech DOS FONTS0.XLD had no uppercase Czech glyphs, so sentence starts, quotes, labels and
// all-caps abbreviations ("šTě", "žB-") used lowercase accented letters ("útok", "řekni", ". úžasná").
// Also fixes the few original Czech shift-typos where two leading letters were capitalized ("NAstalo", "FAsiir", ...).
const DOUBLE_CAP_TYPO = /\b(NAstalo|NAprosto|MAsivn|SAmozřejm|MUsím|KAždičk|FAsiir)/g;

export function fixCzechCase(text: string, atStart = false) {
  let out = text.replace(DOUBLE_CAP_TYPO, word => word[0] + word[1].toLowerCase() + word.slice(2));
  if (!/[áéíóúůčďěňřšťžý]/.test(out)) return out;
  out = out
    .replace(/([áéíóúůčďěňřšťžý])(?=[A-Z])/g, ch => ch.toLocaleUpperCase('cs'))
    .replace(/(?<=[A-ZÁÉÍÓÚÝŮČĎĚŇŘŠŤŽ]{2})([áéíóúůčďěňřšťžý])(?![a-záéíóúůčďěňřšťžý])/g, ch => ch.toLocaleUpperCase('cs'));
  out = out.replace(/(^|\n|(?<!\.\.)[.!?]\s+|(?:^|[\s\n])["„])([áéíóúůčďěňřšťžý])/g, (match, prefix: string, ch: string) =>
    prefix === '' && !atStart ? match : prefix + ch.toLocaleUpperCase('cs'));
  return out;
}

export function capitalizeCzech(text: string) {
  return fixCzechCase(text, true);
}

export function parseDialogueText(raw: string, people: string | TextCast = 'Tom') {
  raw = raw.replace(/\{WO RD/g, '{WORD').replace(BROKEN_VARIABLE, (_, letter: string | undefined, tag: string, pad: string) =>
    `${letter ? `${letter} ` : ''}{${tag}${pad}}`);
  const cast: TextCast = typeof people === 'string' ? { leader: { name: people } } : people;
  let person = cast.leader;
  const words: string[] = [];
  const choices: DialogueChoice[] = [];
  const spans: TextSpan[] = [];
  let answer: { value: string; label: string } | undefined;
  let tone: number | undefined;
  let strong = false;
  let technical = false;
  let align: 'left' | 'center' | 'right' = 'left';
  let atStart = true;
  const append = (text: string) => {
    if (!text) return;
    // DOS all-capital terminal strings reuse the accent glyphs from lowercase.
    if (technical && /[A-Z]/.test(text) && !/[a-z]/.test(text)) text = text.toLocaleUpperCase('cs');
    else text = fixCzechCase(text, atStart);
    if (/\S/.test(text) || text.includes('\n')) {
      atStart = /(?:\n|(?<!\.\.)[.!?]\s+|(?:^|[\s\n])["„])$/.test(text);
    }
    if (answer) answer.label += text;
    else spans.push({ text, tone, strong, technical });
  };
  const tokens = /\{([^{}]+)\}| *\^ */g;
  let previous = 0;
  for (const match of raw.matchAll(tokens)) {
    append(raw.slice(previous, match.index));
    previous = match.index + match[0].length;
    const tag = match[1];
    if (!tag) append('\n');
    else if (tag.startsWith('WORD')) words.push(tag.slice(4).trim());
    else if (/^BLOK\d{3}$/.test(tag)) {
      answer = { value: String(Number(tag.slice(4))), label: '' };
      atStart = true;
      choices.push(answer);
    } else if (/^INK +\d+$/.test(tag)) tone = Number(tag.slice(3));
    else if (tag === 'HIGH' || ['BIG', 'FAT', 'FAHI'].includes(tag.trim())) strong = true;
    else if (tag === 'TECF') technical = true;
    else if (tag === 'NORS') { strong = false; technical = false; }
    else if (tag === 'CNTR') align = 'center';
    else if (tag === 'LEFT' || tag === 'JUST') align = 'left';
    else if (tag === 'RIGH' || tag === 'RGHT') align = 'right';
    else if (tag === 'UNKN') append(cast.unknownWord ?? '');
    else if (tag === 'WEAP') append(cast.weapon ?? '');
    else if (tag === 'DAMG') append(cast.damage !== undefined ? String(cast.damage) : '');
    else if (tag === 'PRIC' && cast.price !== undefined) append(String(cast.price));
    else if (tag === 'SEXC') append(person?.sex === 1 ? (language === 'en' ? 'F' : 'Ž') : person?.sex === 0 ? 'M' : '');
    else if (tag.trim() in SELECTORS) person = cast[SELECTORS[tag.trim()]] ?? cast.leader;
    else {
      const value = textVariable(tag.trim(), person);
      // The Czech texts mostly write "{HIS } přátel"; where the space after a pronoun is missing ("{HIS }na prst"),
      // it is put back. The English texts glue "{HIM }self" on purpose (himself).
      const rest = raw.slice(previous);
      const glued = value && tag.trim() in PRONOUNS && /^\p{L}/u.test(rest) && !(language === 'en' && /^self\b/.test(rest));
      // TEXTCOMM.C LLC_handler: unknown 4-character commands (such as Czech {WRNR----}) are silently skipped.
      if (value !== undefined) append(glued ? `${value} ` : value);
    }
  }
  append(raw.slice(previous));
  for (const choice of choices) choice.label = choice.label.trim();
  return { spans, choices: choices.filter(choice => choice.label), words, align };
}

type Text = ReturnType<typeof parseDialogueText>;
interface Action { kind: number; value?: number; source?: number; itemType?: number }
/** Who cuts into a conversation (TEXT event types 2, 3 and 10): a party member, an NPC or the active member. */
export type Interjector = { member: number } | { npc: number } | { active: true };
interface DialogueView {
  present(text: Text, choices: DialogueChoice[]): Promise<string>;
  /** A text another speaker says in its own window; without it the text joins the partner's words. */
  interject?(text: Text, speaker: Interjector): Promise<void>;
  /** GAMETEXT.C word window: a known word, or one typed in and looked up in the dictionary (lookup gives its id, or
   *  UNKNOWN_WORD). An empty result goes back to the choices. */
  topics(words: DialogueChoice[], lookup: (typed: string) => number): Promise<string>;
  items(items: DialogueChoice[]): Promise<string>;
  recruit?(id: number): Promise<boolean>;
  hasMember?(id: number, conscious?: boolean): boolean;
  place?(service: PlaceService, texts: string[]): Promise<boolean>;
  resources?(key: 'gold' | 'rations'): number;
  exit?(data: Uint8Array): Promise<void>;
  changeCharacter?(data: Uint8Array): Promise<void>;
  diagnostic?(message: string): void;
  equipped?(id: number): number;
  activeMember?(id: number): boolean;
  activate?(id: number): boolean;
  mapId?(): number;
  confirm?(text: Text): Promise<boolean>;
  alterResource?(key: 'gold' | 'rations', delta: number): boolean;
  /** EVENTS.C Trap_event: a condition and/or damage for the active member, the party or one member; true if it struck. */
  trap?(data: Uint8Array): Promise<boolean>;
  script?(id: number, texts?: readonly string[]): Promise<void>;
  encounter?(group: number, background: number): Promise<string | undefined>;
  dismiss?(member: number, mode: number, returnSlot: number): Promise<boolean>;
  changeIcon?(data: Uint8Array): Promise<void>;
  /** EVENTS.C Sound_event inside a conversation: music (type 0), sound effect (type 1) or stop effects (type 2). */
  sound?(effect: { sample: number; volume: number; variability: number; frequency: number }): void;
  music?(number: number): void;
  stopSounds?(): void;
  wipe?(type: number): Promise<void>;
  pause?(ticks: number): Promise<void>;
  /** Equipped item IDs carried by the party (DIALOGUE.C allows showing worn items too). */
  equippedItems?(): number[];
  /** QUERMOD.C Modify_carried_items in dialogue: move item to/from active member's backpack and animate Show_moving_item. */
  transferItem?(item: number, delta: number): Promise<void>;
  /** QUERMOD.C GOLD_DC_TYPE / FOOD_DC_TYPE in dialogue: animate Show_moving_gold / Show_moving_food. */
  transferResource?(key: 'gold' | 'rations', delta: number): Promise<void>;
}

/** GAMETEXT.C Word_input: the code of a typed word that is not in the dictionary. */
export const UNKNOWN_WORD = 0xfffe;

export async function converse(
  source: Installation, npc: { id: number; sets: number[]; name?: string; sex?: number; race?: number; profession?: number },
  progress: EventProgress, view: DialogueView, people: string | TextCast = 'Tom',
) {
  const [words, , ...sets] = await Promise.all([
    source.wordList(),
    loadTextVariables(source),
    ...npc.sets.map(async id => {
      const [bytes, texts] = await Promise.all([source.entry('EVNTSET', id), source.eventTexts(id)]);
      return { id, ...readEventSet(bytes), texts };
    }),
  ] as const);
  const cast: TextCast = typeof people === 'string' ? { leader: { name: people } } : people;
  cast.partner ??= { name: npc.name ?? '', sex: npc.sex, race: npc.race, profession: npc.profession };
  const history = progress.dialogueHistory ??= new Set();
  const known = progress.knownWords ??= new Set();
  // GAMETEXT.C USED_NEW_WORD: words already asked of this character show in white (SILVER_TEXT) instead of gold.
  const askedWords = new Set<string>();
  const topicPrefix = `${npc.id}:${TOPIC}:0:`;
  for (const key of history) {
    if (!key.startsWith(topicPrefix)) continue;
    const wordText = words[Number(key.slice(topicPrefix.length))];
    if (wordText) askedWords.add(wordText.toLowerCase());
  }
  const partner = Boolean(view.hasMember?.(npc.id));
  const system = (id: number, fallbackText: string) => source.systemText(id).catch(() => undefined).then(value => value || fallbackText);
  const standard = await Promise.all(DEFAULT_ENTRIES.filter(entry => entry !== 3 || partner)
    .map(async entry => ({ value: String(entry), label: await system(491 + entry, ['Co víš o...?', 'Co víš o tomto předmětu...?', '', 'Rád bych vás opustil.', 'Rozloučit se.'][entry]) })));
  const faq = { value: String(FAQ), label: await system(500, 'Jaké je tvé povolání?') };
  let defaults: DialogueChoice[] = [faq, ...standard];
  let fallback: { options: DialogueChoice[]; extraDefaults: DialogueChoice[]; sourceId: number; showDefaults: boolean } | undefined;

  const sameWord = (a: number, b: number) => a === b || Boolean(words[a] && words[a].toLowerCase() === words[b]?.toLowerCase());

  function text(raw: string) {
    const result = parseDialogueText(raw, cast);
    for (const token of result.words) {
      words.forEach((word, id) => {
        if (word && word.toLowerCase() === token.toLowerCase()) known.add(id);
      });
    }
    return result;
  }

  function joined(lines: Text[]): Text {
    const spans: TextSpan[] = [];
    for (const line of lines) {
      if (spans.length) spans.push({ text: '\n\n' });
      spans.push(...line.spans);
    }
    return { spans, choices: [], words: [], align: lines.at(-1)?.align ?? 'left' };
  }

  const historyKey = ({ kind, value = 0, source = 0 }: Action) => `${npc.id}:${kind}:${source}:${value}`;
  async function execute(action: Action) {
    for (const set of sets) {
      const start = set.chains.find(index => {
        const data = set.blocks[index]?.data;
        if (!data || data[0] !== 14 || data[1] !== action.kind) return false;
        if (action.kind === ANSWER) return data[3] === action.value && word(data, 6) === action.source;
        // WORDLIS0 holds some words more than once; a topic answers whichever of them was asked.
        if (action.kind === TOPIC) return sameWord(word(data, 6), action.value ?? -1);
        if (action.kind === ITEM) return data[3] === 255 ? word(data, 6) === action.value : data[3] === action.itemType;
        return true;
      });
      if (start === undefined) continue;
      const lines: Text[] = [];
      let current: typeof fallback;
      let done = false;
      let departure: Uint8Array | undefined;
      let success = false;
      const visited = new Set<number>();
      // DIALOGUE.C shows each text at once, so it must be read before a fight or script takes over the screen.
      const flush = async () => {
        if (lines.length) await view.present(joined(lines), []);
        lines.length = 0;
      };
      chain: for (let index = set.blocks[start].next; index !== END;) {
        const block = set.blocks[index];
        if (!block || visited.has(index)) throw new Error(`Neplatný rozhovor v sadě ${set.id}.`);
        visited.add(index);
        const { data } = block;
        index = block.next;
        if (data[0] === 1 && view.exit) {
          departure = data;
          done = true;
          break;
        } else if (data[0] === 4) {
          const id = word(data, 5);
          const parsed = text(set.texts[id] ?? '');
          // DIALOGUE.C Add_normal_MC_entries: FIRST_NORMAL_MC_ENTRY is 10; BLOK000..BLOK004 inside a NO_DEFAULT node
          // explicitly enable those default entries with custom labels (Add_some_default_MC_entries, e.g. Argim's BLOK001).
          const normalChoices = parsed.choices.filter(choice => Number(choice.value) >= 10);
          const extraDefaults = parsed.choices.filter(choice => Number(choice.value) >= 0 && Number(choice.value) <= 4);
          if (data[1] === 13) {
            defaults = parsed.choices;
          } else if (data[1] === 11 || data[1] === 12) {
            fallback = id === 255 ? undefined : {
              options: normalChoices, extraDefaults: data[1] === 12 ? extraDefaults : [], sourceId: id, showDefaults: data[1] === 11,
            };
          } else if ([2, 3, 10].includes(data[1]) && view.interject) {
            // DIALOGUE.C: the partner's words so far are read first, then the speaker's window opens over them.
            await flush();
            await view.interject(parsed, data[1] === 2 ? { member: data[4] } : data[1] === 3 ? { npc: data[4] } : { active: true });
          } else if ([0, 2, 3, 4, 6, 9, 10].includes(data[1])) {
            if (data[1] === 4 || data[1] === 9) {
              current = { options: normalChoices, extraDefaults: data[1] === 9 ? extraDefaults : [], sourceId: id, showDefaults: data[1] === 4 };
            }
            lines.push(parsed);
          }
        } else if (data[0] === 12) {
          const argument = word(data, 6);
          const mapNumber = argument || view.mapId?.();
          let result: boolean;
          switch (data[1]) {
            case 0: result = progress.switches.has(argument); break;
            case 1: result = Boolean(mapNumber && progress.disabledChains.has(`${mapNumber}:${data[3]}`)); break;
            case 2: result = progress.openDoors.has(argument); break;
            case 3: result = progress.lootedChests.has(argument); break;
            case 4: result = Boolean(mapNumber && progress.disabledNpcs?.has(`${mapNumber}:${data[3]}`)); break;
            case 5: case 21: result = view.hasMember?.(argument, data[1] === 21) ?? false; break;
            case 6:
              result = compare((progress.inventory.get(argument) ?? 0) + (view.equipped?.(argument) ?? 0), data[2], data[3]);
              break;
            case 7: result = action.kind === ITEM && action.value === argument; break;
            case 8: result = known.has(argument); break;
            case 9: result = success; break;
            case 10: result = false; break;
            case 11: result = compare(progress.lightState ?? 0, data[2], argument); break;
            case 14: result = npc.id === argument; break;
            case 15: case 16:
              result = compare(view.resources?.(data[1] === 15 ? 'gold' : 'rations') ?? 0, data[2], argument);
              break;
            case 17: result = compare(Math.floor(Math.random() * 100), data[2], argument); break;
            case 18: result = compare((progress.hour ?? 0) % (data[3] || 24), data[2], argument); break;
            case 26: result = view.activeMember?.(argument) ?? false; break;
            case 27: result = compare((progress.day ?? 1) % (data[3] || Infinity), data[2], argument); break;
            case 28: result = compare(progress.counters?.get(argument) ?? 0, data[2], data[3]); break;
            case 29: result = compare(view.mapId?.() ?? 0, data[2], argument); break;
            case 30: result = compare((progress.hour ?? 0) * 48 + (progress.clockStep ?? 0), data[2], argument); break;
            case 31: result = Boolean(await view.confirm?.(text(set.texts[argument] ?? ''))); break;
            case 34: result = history.has(historyKey(action)); break;
            case 35: result = false; break;
            default:
              view.diagnostic?.(`Sada rozhovoru ${set.id}, podmínka ${data[1]} není podporovaná.`);
              break chain;
          }
          if (!result) index = word(data, 8);
        } else if (data[0] === 13) {
          const argument = word(data, 6);
          // QUERMOD.C Modify_event sets the success flag first; map 0 of the event save and CD bits is the current map.
          success = true;
          const mapNumber = argument || view.mapId?.();
          if (data[1] === 0 && data[2] <= 2) changeBit(progress.switches, argument, data[2]);
          else if (data[1] === 1 && mapNumber && data[2] <= 2) {
            changeBit(progress.disabledChains, `${mapNumber}:${data[3]}`, data[2]);
          } else if (data[1] === 2 && data[2] <= 2) changeBit(progress.openDoors, argument, data[2]);
          else if (data[1] === 3 && data[2] <= 2) changeBit(progress.lootedChests, argument, data[2]);
          else if (data[1] === 4 && mapNumber && data[2] <= 2) {
            changeBit(progress.disabledNpcs ??= new Set(), `${mapNumber}:${data[3]}`, data[2]);
          } else if (data[1] === 5 && data[2] === 3) success = Boolean(await view.recruit?.(argument));
          else if (data[1] === 6 && [0, 3, 4, 5].includes(data[2])) {
            const before = progress.inventory.get(argument) ?? 0;
            const after = changeAmount(before, data[2], data[3], 65535);
            setPackCount(progress, argument, after);
            if (after !== before && view.transferItem) {
              await flush();
              await view.transferItem(argument, after - before);
            }
          } else if (data[1] === 8 && data[2] <= 2) {
            if (argument < 1500) changeBit(known, argument, data[2]);
          } else if (data[1] === 11) {
            progress.lightState = argument;
          } else if (data[1] === 15 || data[1] === 16) {
            const key = data[1] === 15 ? 'gold' : 'rations';
            const total = view.resources?.(key) ?? 0;
            const delta = changeAmount(total, data[2], argument, 6 * 32767) - total;
            success = view.alterResource?.(key, delta) ?? false;
            if (success && delta !== 0 && view.transferResource) {
              await flush();
              await view.transferResource(key, delta);
            }
          } else if (data[1] === 18) {
            progress.hour = changeAmount(progress.hour ?? 0, data[2], argument, 23);
            progress.clockStep = 0;
          } else if (data[1] === 26) success = view.activate?.(argument) ?? false;
          else if (data[1] === 27) {
            progress.day = Math.max(1, changeAmount(progress.day ?? 1, data[2], argument, 0x7fffffff));
          } else if (data[1] === 28) {
            const counters = progress.counters ??= new Map();
            counters.set(argument, changeAmount(counters.get(argument) ?? 0, data[2], data[3], 255));
          } else {
            view.diagnostic?.(`Sada rozhovoru ${set.id}, změna ${data[1]}/${data[2]} není podporovaná.`);
            break;
          }
        } else if (data[0] === 8) {
          if (data[1] === 19 && [0, 3, 4, 5].includes(data[2]) && data[3] === 0 && !data[4]) {
            const item = word(data, 6);
            const before = progress.inventory.get(item) ?? 0;
            const after = changeAmount(before, data[2], word(data, 8), 65535);
            setPackCount(progress, item, after);
            if (after !== before && view.transferItem) {
              await flush();
              await view.transferItem(item, after - before);
            }
          } else if (data[1] === 20 || data[1] === 21) {
            const key = data[1] === 20 ? 'gold' : 'rations';
            const before = view.resources?.(key) ?? 0;
            await view.changeCharacter?.(data);
            const after = view.resources?.(key) ?? before;
            if (after !== before && view.transferResource) {
              await flush();
              await view.transferResource(key, after - before);
            }
          } else if (data[1] === 12 || data[1] === 13) {
            // QUERMOD.C: a new event set for an NPC, e.g. Sebainah's farewell once the murder is solved.
            (progress.npcEventSets ??= new Map()).set(`${data[5]}:${data[1] - 12}`, word(data, 8));
          } else await view.changeCharacter?.(data);
        } else if (data[0] === 11) {
          const service = readPlace(data);
          if (!service) break;
          success = Boolean(await view.place?.(service, set.texts));
        } else if (data[0] === 22) {
          done = true;
          break;
        } else if (data[0] === 29 && view.script) {
          await flush();
          await view.script(word(data, 6), set.texts);
        } else if (data[0] === 10 && view.encounter) {
          await flush();
          success = await view.encounter(word(data, 6), word(data, 8)) === 'victory';
        } else if (data[0] === 21 && view.dismiss) {
          success = await view.dismiss(data[1], data[2], word(data, 6));
        } else if (data[0] === 9 && view.changeIcon) {
          await view.changeIcon(data);
        } else if (data[0] === 6 && view.trap) {
          // E.g. the innkeepers' drink (sets 144 and 145): the active member becomes drunk.
          await flush();
          success = await view.trap(data);
        } else if (data[0] === 17) {
          if (data[1] === 0) view.music?.(data[2]);
          else if (data[1] === 1) {
            view.sound?.({ sample: data[2], volume: data[4], variability: data[5], frequency: word(data, 6) });
          } else if (data[1] === 2) view.stopSounds?.();
        } else if (data[0] === 23) {
          await flush();
          await view.wipe?.(data[1]);
        } else if (data[0] === 26) {
          await flush();
          await view.pause?.(data[1]);
        } else if (data[0] === 20) {
          // DIALOGUE.C Do_give_item: Execute inside an ITEM action removes 1 of the given item and flies it to the partner.
          if (!data[1] && action.kind === ITEM && action.value !== undefined) {
            const before = progress.inventory.get(action.value) ?? 0;
            if (before > 0) {
              setPackCount(progress, action.value, before - 1);
              if (view.transferItem) {
                await flush();
                await view.transferItem(action.value, -1);
              }
            }
          }
        } else if (data[0] === 14) {
          // Nested actions do not change the conversation state; an action block inside a chain (set 185) has no handler.
        } else {
          view.diagnostic?.(`Sada rozhovoru ${set.id}, příkaz ${data[0]}/${data[1]} není podporovaný.`);
          break;
        }
      }
      history.add(historyKey(action));
      const node = current ?? fallback;
      return { lines, options: node?.options ?? [], extraDefaults: node?.extraDefaults ?? [], sourceId: node?.sourceId ?? -1,
        showDefaults: node?.showDefaults ?? true, done, departure };
    }
  }

  let action: Action = { kind: START };
  let override: Text | undefined;
  let leaving = false;
  for (;;) {
    if (action.kind === TOPIC && action.value !== undefined) {
      const asked = words[action.value];
      if (asked) askedWords.add(asked.toLowerCase());
    }
    let result = override ? undefined : await execute(action);
    if (!override && !result) {
      // DIALOGUE.C falls back to an any-word handler, then to the standard system replies.
      if (action.kind === TOPIC) result = await execute({ kind: ANY_WORD });
      const reply = action.kind === START ? 505 : action.kind === TOPIC ? 497 : action.kind === FINISH ? 503
        : action.kind === ITEM ? 499 : action.kind === ASK_TO_LEAVE ? 502 : action.kind === UNKNOWN ? 509 : undefined;
      if (!result && reply) {
        override = text(await system(reply + (partner && reply !== 499 && reply !== 502 ? 1 : 0), ''));
        if (action.kind === ASK_TO_LEAVE) leaving = true;
      }
    }
    const lines = override ? [override] : result?.lines ?? [];
    const ending = action.kind === FINISH || leaving || result?.done;
    // DIALOGUE.C: the node's answers, an empty line when there are any (Add_normal_MC_entries), the FAQ entry and the
    // standard entries in their order (or Add_some_default_MC_entries in NO_DEFAULT nodes such as Argim's BLOK001).
    const answers = (result?.options ?? []).map(({ value, label }) => ({ value: `answer:${value}`, label }));
    const standardSource = result?.showDefaults !== false
      ? [...defaults].sort((a, b) => (Number(a.value) === FAQ ? -1 : Number(a.value)) - (Number(b.value) === FAQ ? -1 : Number(b.value)))
      : (result?.extraDefaults ?? []);
    const standard = standardSource.map(({ value, label }, index) => ({
      value: `default:${value}`, label, ...(index === 0 && answers.length ? { gap: true } : {}),
    }));
    const choices = ending ? [] : [...answers, ...standard];
    override = undefined;
    if (!lines.length && !choices.length) {
      if (result?.departure) await view.exit?.(result.departure);
      return;
    }
    const selection = await view.present(joined(lines), choices);
    if (result?.departure) {
      await view.exit?.(result.departure);
      return;
    }
    if (leaving) {
      await view.dismiss?.(npc.id, 0, 0xffff);
      return;
    }
    if (ending) return;
    // A word or item window closed without a choice goes back to the same choices (DIALOGUE.C keeps its MC window).
    let next: Action | undefined;
    let choice = selection;
    while (!next) {
      if (!choice) {
        next = { kind: FINISH };
        break;
      }
      const [kind, raw] = choice.split(':');
      const number = Number(raw);
      if (kind === 'default' && number === 0) {
        // GAMETEXT.C: each known word once, in alphabetical order.
        const seen = new Set<string>();
        const options = [...known].filter(id => words[id] && !seen.has(words[id].toLowerCase()) && seen.add(words[id].toLowerCase()))
          .map(id => ({ value: String(id), label: words[id], used: askedWords.has(words[id].toLowerCase()) }))
          .sort((a, b) => a.label.toLowerCase() < b.label.toLowerCase() ? -1 : a.label.toLowerCase() > b.label.toLowerCase() ? 1 : 0);
        let typedUnknown = '';
        const picked = await view.topics(options, typed => {
          const clean = typed.trim();
          const id = words.findIndex(word => word && word.toLowerCase() === clean.toLowerCase());
          if (id < 0) {
            typedUnknown = clean;
            return UNKNOWN_WORD;
          }
          return id;
        });
        if (picked) {
          if (Number(picked) === UNKNOWN_WORD) {
            cast.unknownWord = typedUnknown;
            next = { kind: UNKNOWN };
          } else next = { kind: TOPIC, value: Number(picked) };
        }
      } else if (kind === 'default' && number === 1) {
        const ids = [...new Set([...progress.inventory.keys(), ...(view.equippedItems?.() ?? [])])];
        const items = await Promise.all(ids.map(async id =>
          ({ value: String(id), label: (await source.item(id)).name })));
        const picked = await view.items(items);
        if (picked) {
          const id = Number(picked);
          next = { kind: ITEM, value: id, itemType: (await source.item(id)).type };
        }
      } else break;
      if (!next) choice = await view.present(joined([]), choices);
    }
    if (next) {
      action = next;
      continue;
    }
    const [kind, raw] = choice.split(':');
    const number = Number(raw);
    if (kind === 'answer' && result && result.sourceId >= 0) {
      action = { kind: ANSWER, source: result.sourceId, value: number };
    } else if (kind === 'default' && number === 4) {
      action = { kind: FINISH };
    } else if (kind === 'default' && number === 3) {
      action = { kind: ASK_TO_LEAVE };
    } else if (kind === 'default' && number === FAQ) {
      override = text((sets[0]?.texts[0] ?? '').replace(/^\{BLOK000\}/, ''));
    } else return;
  }
}
