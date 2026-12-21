import { gameTextFile, type GameTexts, type TextKind } from './game-texts.ts';
import { ATTRIBUTE_KEYS, settings, SKILL_KEYS, type ItemSettings } from './game-settings.ts';
import { language, tr } from './lang.ts';

export class Binary {
  private view: DataView;
  offset = 0;

  constructor(private data: Uint8Array, private label: string) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get remaining() { return this.data.length - this.offset; }

  fail(message: string): never {
    throw new Error(`${this.label}, offset ${this.offset}: ${message}`);
  }

  skip(length: number) {
    if (length > this.remaining) this.fail(`chybí ${length - this.remaining} B`);
    this.offset += length;
  }

  bytes(length: number) {
    const start = this.offset;
    this.skip(length);
    return this.data.subarray(start, this.offset);
  }

  u8() { return this.bytes(1)[0]; }
  u16() { this.skip(2); return this.view.getUint16(this.offset - 2, true); }
  i16() { this.skip(2); return this.view.getInt16(this.offset - 2, true); }
  u32() { this.skip(4); return this.view.getUint32(this.offset - 4, true); }
}

export interface ItemPacket {
  item: number;
  count: number;
  charges?: number;
  enchantments?: number;
  flags?: number;
}

export function readItemPacket(reader: Binary): ItemPacket {
  const count = reader.u8();
  const charges = reader.u8();
  const enchantments = reader.u8();
  const flags = reader.u8();
  const item = reader.u16();
  return { item, count, ...(charges ? { charges } : {}), ...(enchantments ? { enchantments } : {}), ...(flags ? { flags } : {}) };
}

export interface Loot { packets: ItemPacket[]; gold: number; rations: number }

export class XldArchive {
  readonly count: number;
  private offsets: number[] = [];
  private lengths: number[];

  constructor(private data: Uint8Array, private name: string) {
    const reader = new Binary(data, name);
    if (String.fromCharCode(...reader.bytes(6)) !== 'XLD0I\0') {
      reader.fail('očekáván nekomprimovaný archiv XLD0I typu 0');
    }
    this.count = reader.u16();
    this.lengths = Array.from({ length: this.count }, () => reader.u32());
    for (const length of this.lengths) {
      this.offsets.push(reader.offset);
      reader.skip(length);
    }
    if (reader.remaining) reader.fail('za poslední položkou jsou další data');
  }

  entryInfo(index: number) {
    const offset = this.offsets[index];
    return offset === undefined ? undefined : { offset, size: this.lengths[index] };
  }

  entry(index: number): Uint8Array {
    const info = this.entryInfo(index);
    if (!info?.size) {
      throw new Error(`${this.name}: slot ${index} je prázdný nebo chybí`);
    }
    return this.data.subarray(info.offset, info.offset + info.size);
  }
}

// MAIN.EXE Font_translation (0x13f257): Czech glyphs plus uppercase/German aliases mapped by the released binary.
const CZECH = new Map<number, string>([
  ...[0x83, 0x90, 0xa0, 0x93, 0x95, 0x96, 0x87, 0x85, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x97]
    .map((byte, i) => [byte, 'áéíóúůčďěňřšťžý'[i]] as const),
  [0x80, 'č'], [0x81, 'ü'], [0x82, 'é'], [0x84, 'ä'], [0x8e, 'Ä'], [0x94, 'ö'], [0x99, 'Ö'], [0x9a, 'Ü'],
  [0x9e, 'ß'], [0xa2, 'ó'], [0xa3, 'ú'], [0xb5, 'í'], [0xb6, 'á'], [0xb7, 'ď'], [0xd2, 'ě'], [0xd3, 'é'],
  [0xd4, 'ř'], [0xd6, 'í'], [0xd7, 'ť'], [0xd8, 'š'], [0xe0, 'ó'], [0xe1, 'ß'], [0xe2, 'ó'], [0xe3, 'ú'],
  [0xe9, 'ú'], [0xea, 'ů'], [0xeb, 'ý'],
]);

export function decodeCzech(bytes: Uint8Array) {
  return Array.from(bytes, byte => CZECH.get(byte) ?? (byte < 128 ? String.fromCharCode(byte) : '�'))
    .join('').replace(/\0+$/, '').trim();
}

/** A MAPTEXT or EVNTTXT entry: a count, the lengths, then the texts in the Czech code page. */
export function readStringTable(bytes: Uint8Array) {
  const reader = new Binary(bytes, 'MAPTEXT');
  const lengths = Array.from({ length: reader.u16() }, () => reader.u16());
  return lengths.map(length => decodeCzech(reader.bytes(length)));
}

export interface DataFile { path: string; arrayBuffer(): Promise<ArrayBuffer> }

const ITEM_SIZE = 40, ITEM_NAME_SIZE = 60, SPELL_SIZE = 5;

type ItemData = Awaited<ReturnType<Installation['originalItem']>>;
function withItemSettings(item: ItemData, own: ItemSettings | undefined): ItemData {
  if (!own) return item;
  const index = (keys: readonly string[], key: string) => {
    const found = keys.indexOf(key);
    if (found < 0) throw new Error(`game-settings/items.json: neznámá vlastnost „${key}“ u předmětu ${item.name}.`);
    return found;
  };
  const [penalty1, penalty2] = own.skillPenalties ?? [];
  return {
    ...item,
    damage: own.damage ?? item.damage,
    protection: own.protection ?? item.protection,
    health: own.health ?? item.health,
    magic: own.magic ?? item.magic,
    ...(own.attributeBonus ? { attribute: index(ATTRIBUTE_KEYS, own.attributeBonus.attribute), attributeBonus: own.attributeBonus.value } : {}),
    ...(own.skillBonus ? { skill: index(SKILL_KEYS, own.skillBonus.skill), skillBonus: own.skillBonus.value } : {}),
    ...(own.skillPenalties ? {
      skillTax1: penalty1 ? index(SKILL_KEYS, penalty1.skill) : 0, malus1: penalty1?.value ?? 0,
      skillTax2: penalty2 ? index(SKILL_KEYS, penalty2.skill) : 0, malus2: penalty2?.value ?? 0,
    } : {}),
    spellStrength: own.spellStrength ?? item.spellStrength,
    charges: own.charges ?? item.charges,
    maxCharges: own.maxCharges ?? item.maxCharges,
    breakChance: own.breakChance ?? item.breakChance,
    weight: own.weight ?? item.weight,
    price: own.price ?? item.price,
  };
}

/** Game data the server gives: the dev server's /__albion (ALBION_DATA), else a game-data/ folder next to index.html with
 *  game-data/manifest.json listing its files (tools/data-manifest.mjs writes it). Without either, the player picks a folder.
 *  The English game (lang.ts) has its own: /__albion-en (ALBION_DATA_EN) and game-data-en/. */
export async function servedDataFiles(base = './') {
  const folders = language === 'en' ? ['__albion-en', 'game-data-en'] : ['__albion', 'game-data'];
  for (const folder of folders) {
    const response = await fetch(`${base}${folder}/manifest.json`, { cache: 'no-cache' }).catch(() => undefined);
    if (!response?.ok || !response.headers.get('Content-Type')?.includes('json')) continue;
    const { files } = await response.json() as { files: string[] };
    if (!Array.isArray(files) || !files.length) continue;
    // The dev server lists the files of XLDLIBS; a game-data/ folder may hold the files of XLDLIBS, the folder itself or the
    // whole installation.
    const inLibs = folder.startsWith('__albion') || !files.some(path => path.toUpperCase().split('/').includes('XLDLIBS'));
    return files.map(path => ({
      path: inLibs ? `XLDLIBS/${path}` : path,
      async arrayBuffer() {
        const file = await fetch(`${base}${folder}/${path.split('/').map(encodeURIComponent).join('/')}`);
        if (!file.ok) throw new Error(tr(`Soubor ${path} nelze načíst (${file.status}).`, `The file ${path} cannot be loaded (${file.status}).`));
        return file.arrayBuffer();
      },
    }));
  }
}

export function filePathOf(file: File | DataFile) {
  const raw = 'path' in file && typeof file.path === 'string' ? file.path
    : (file as File).webkitRelativePath || (file as File).name;
  return raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
}

/**
 * Normalizes picked/dropped/unzipped files into canonical Albion paths (`XLDLIBS/...` and `DRIVERS/ALBISND.*`).
 * Supports full installations, picked `XLDLIBS` folders, and flat folders/ZIPs containing `MAPDATA1.XLD` directly.
 */
export function normalizeGameFiles<T extends File | DataFile>(files: Iterable<T>): { path: string; file: T }[] {
  const list = Array.from(files, file => ({ raw: filePathOf(file), file }));
  const hasXldLibs = list.some(item => item.raw.toUpperCase().split('/').includes('XLDLIBS'));
  let flatPrefix: string | undefined;
  if (!hasXldLibs) {
    const anchor = list.find(item => item.raw.toUpperCase().split('/').at(-1) === 'MAPDATA1.XLD');
    if (anchor) {
      const slash = anchor.raw.lastIndexOf('/');
      flatPrefix = slash < 0 ? '' : anchor.raw.slice(0, slash + 1).toUpperCase();
    }
  }
  const result: { path: string; file: T }[] = [];
  for (const { raw, file } of list) {
    const upper = raw.toUpperCase();
    const parts = upper.split('/');
    const base = parts.at(-1) ?? '';
    const xld = parts.lastIndexOf('XLDLIBS');
    if (xld !== -1) {
      const rel = parts.slice(xld + 1).join('/');
      if (rel) result.push({ path: `XLDLIBS/${rel}`, file });
      continue;
    }
    const drv = parts.lastIndexOf('DRIVERS');
    if (drv !== -1) {
      const rel = parts.slice(drv + 1).join('/');
      if (rel === 'ALBISND.OPL' || rel === 'ALBISND.AD') result.push({ path: `DRIVERS/${rel}`, file });
      continue;
    }
    if (base === 'ALBISND.OPL' || base === 'ALBISND.AD') {
      result.push({ path: `DRIVERS/${base}`, file });
      continue;
    }
    if (flatPrefix !== undefined && upper.startsWith(flatPrefix)) {
      const rel = upper.slice(flatPrefix.length);
      if (rel) result.push({ path: `XLDLIBS/${rel}`, file });
    }
  }
  return result;
}

export class Installation {
  private files = new Map<string, File | DataFile>();
  private drivers = new Map<string, File | DataFile>();
  private itemIcons?: Promise<Uint8Array>;
  private archives = new Map<string, Promise<XldArchive>>();
  private editionHash?: Promise<string>;
  private systemStrings?: Promise<Map<number, string>>;
  private itemTables?: Promise<[Uint8Array, Uint8Array]>;
  private spells?: Promise<Uint8Array>;
  private timbres?: Promise<Uint8Array | undefined>;

  constructor(files: Iterable<File | DataFile>) {
    for (const { path, file } of normalizeGameFiles(files)) {
      if (path.startsWith('XLDLIBS/')) this.files.set(path.slice(8), file);
      else if (path.startsWith('DRIVERS/')) this.drivers.set(path.slice(8), file);
    }
    for (const name of ['MAPDATA1.XLD', 'LABDATA0.XLD', 'PALETTE0.XLD', 'PALETTE.000']) {
      if (!this.files.has(name)) throw new Error(tr(`Chybí XLDLIBS/${name}. Vyberte kořen instalace nebo složku XLDLIBS.`,
        `XLDLIBS/${name} is missing. Choose the root of the installation or the XLDLIBS folder.`));
    }
  }

  private async read(name: string) {
    const file = this.files.get(name);
    if (!file) throw new Error(tr(`Chybí XLDLIBS/${name}.`, `XLDLIBS/${name} is missing.`));
    return new Uint8Array(await file.arrayBuffer());
  }

  /** Optional Miles Sound System OPL/AdLib timbre library (DRIVERS/ALBISND.OPL or ALBISND.AD). */
  timbreLibrary() {
    return this.timbres ??= (async () => {
      const file = this.drivers.get('ALBISND.OPL') ?? this.drivers.get('ALBISND.AD');
      return file ? new Uint8Array(await file.arrayBuffer()) : undefined;
    })().catch(() => undefined);
  }

  edition() {
    const anchors = [
      'MAPDATA1.XLD', 'MAPDATA2.XLD', 'MAPDATA3.XLD', 'ITEMLIST.DAT', 'ITEMNAME.DAT',
      'ENGLISH/MAPTEXT1.XLD', 'INITIAL/CHESTDT1.XLD',
    ];
    const hash = async (data: BufferSource) =>
      Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
        byte => byte.toString(16).padStart(2, '0')).join('');
    return this.editionHash ??= Promise.all(anchors.map(async name => {
      const file = this.files.get(name);
      return file ? hash(await file.arrayBuffer()) : '-';
    })).then(parts => hash(new TextEncoder().encode(parts.join(':')))).catch(error => {
      this.editionHash = undefined;
      throw error;
    });
  }

  private loadItemTables() {
    return this.itemTables ??= Promise.all([this.read('ITEMNAME.DAT'), this.read('ITEMLIST.DAT')]);
  }

  async itemsList() {
    const [names, items] = await this.loadItemTables();
    const count = items.length / ITEM_SIZE;
    if (!Number.isInteger(count) || names.length !== count * ITEM_NAME_SIZE) throw new Error('Tabulky předmětů nesouhlasí.');
    return Promise.all(Array.from({ length: count }, async (_, index) => ({ id: index + 1, ...await this.item(index + 1) })));
  }

  /** The item with game-settings/items.json over the game files' values. */
  async item(id: number) {
    const [item, names] = await Promise.all([this.originalItem(id), this.ownTexts('items')]);
    return withItemSettings({ ...item, name: names?.[id] ?? item.name }, settings.items[id]);
  }

  /** ITEMLIST.DAT and ITEMNAME.DAT as they are. */
  async originalItem(id: number) {
    const [names, items] = await this.loadItemTables();
    const name = new Binary(names, 'ITEMNAME.DAT');
    const item = new Binary(items, 'ITEMLIST.DAT');
    name.skip((id - 1) * ITEM_NAME_SIZE + 20);
    item.skip((id - 1) * ITEM_SIZE + 1);
    const type = item.u8();
    const slot = item.u8();
    // GAME.H Item_data.Break_chance: per mille, rolled on every blow that lands (COMACTS.C Break_combat_items).
    const breakChance = item.u8();
    const sex = item.u8();
    const hands = item.u8();
    const health = item.u8(), magic = item.u8();
    const attribute = item.u8(), attributeBonus = item.u8();
    const skill = item.u8(), skillBonus = item.u8();
    const protection = item.u8(), damage = item.u8();
    const ammo = item.u8();
    const skillTax1 = item.u8(), skillTax2 = item.u8(), malus1 = item.u8(), malus2 = item.u8();
    // Item_data.Misc[0] is spell strength for magical items, or the feature index for special items.
    const spellStrength = item.u8();
    const projectile = item.u8();
    const spellClass = item.u8(), spellNumber = item.u8(), charges = item.u8();
    item.skip(1);
    const maxEnchantments = item.u8(), maxCharges = item.u8();
    const flags = item.u8();
    // GAME.H Item_data: byte 28 is Init_packet_flags, byte 29 is Nr_frames (ITEMLIST.C animates Nr_frames > 1).
    item.skip(1);
    const iconFrames = Math.max(1, item.u8());
    const weight = item.u16(), price = item.u16();
    const icon = item.u16();
    const classes = item.u32();
    return { name: decodeCzech(name.bytes(20)) || tr(`Předmět ${id}`, `Item ${id}`), type, slot, sex, hands, health, magic, icon, iconFrames,
      attribute, attributeBonus, skill, skillBonus, protection, damage, skillTax1, skillTax2, malus1, malus2,
      flags, consumed: Boolean(flags & 0x10), stackable: Boolean(flags & 4), weight, price, classes, ammo, projectile,
      spell: spellNumber ? spellClass * 30 + spellNumber : 0, spellStrength, specialIndex: spellStrength, charges, maxCharges, maxEnchantments,
      breakChance };
  }

  private loadSpells() { return this.spells ??= this.read('SPELLDAT.DAT'); }

  async spellsList() {
    const data = await this.loadSpells();
    if (data.length % SPELL_SIZE) throw new Error('Tabulka kouzel neobsahuje celé záznamy.');
    const spells = await Promise.all(Array.from({ length: data.length / SPELL_SIZE }, (_, index) => this.spell(index + 1)));
    return spells.filter(spell => spell.contexts && spell.named);
  }

  /** The spell with its cost and level from game-settings/spells.json. */
  async spell(id: number) {
    const spell = await this.originalSpell(id);
    const own = settings.spells.spells[id];
    return { ...spell, cost: own?.cost ?? spell.cost, level: own?.level ?? spell.level };
  }

  /** SPELLDAT.DAT as it is. */
  async originalSpell(id: number) {
    const data = new Binary(await this.loadSpells(), 'SPELLDAT.DAT');
    data.skip((id - 1) * SPELL_SIZE);
    const contexts = data.u8(), cost = data.u8(), level = data.u8(), target = data.u8();
    const label = (await this.systemText(202 + id))?.trim();
    return { id, contexts, cost, level, target, name: label || tr(`Kouzlo ${id}`, `Spell ${id}`), named: Boolean(label) };
  }

  async loot(id: number): Promise<Loot> {
    const bytes = await this.entry('INITIAL/CHESTDT', id);
    const reader = new Binary(bytes, `Truhla ${id}`);
    const packets = Array.from({ length: 24 }, () => readItemPacket(reader)).filter(({ item, count }) => item && count);
    return { packets, gold: reader.u16(), rations: reader.u16() };
  }

  /** INITIAL/CHESTDT with its slot layout: 24 packets (empty ones too), gold and rations. */
  async chestSlots(id: number) {
    const reader = new Binary(await this.entry('INITIAL/CHESTDT', id), `Truhla ${id}`);
    const slots = Array.from({ length: 24 }, () => readItemPacket(reader))
      .map(packet => packet.item && packet.count ? packet : { item: 0, count: 0 });
    return { slots, gold: reader.u16(), rations: reader.u16() };
  }

  async chest(id: number) {
    const items = new Map<number, number>();
    for (const { item, count } of (await this.loot(id)).packets) items.set(item, (items.get(item) ?? 0) + count);
    return items;
  }

  async merchant(id: number) {
    const reader = new Binary(await this.entry('INITIAL/MERCHDT', id), `Obchod ${id}`);
    return Array.from({ length: 24 }, () => readItemPacket(reader));
  }

  private archive(name: string) {
    let archive = this.archives.get(name);
    if (!archive) {
      archive = this.read(name).then(bytes => new XldArchive(bytes, name)).catch(error => {
        this.archives.delete(name);
        throw error;
      });
      this.archives.set(name, archive);
    }
    return archive;
  }

  async entry(family: string, id: number) {
    if (!Number.isInteger(id) || id < 1) throw new Error(`${family}: neplatné ID ${id}`);
    const group = Math.floor(id / 100);
    return (await this.archive(`${family}${group}.XLD`)).entry(group === 0 ? id - 1 : id % 100);
  }

  /** IDs of all non-empty entries of a family, e.g. every map in MAPDATA1–3. */
  async ids(family: string) {
    const ids: number[] = [];
    for (let group = 0; group < 10; group++) {
      const name = `${family}${group}.XLD`;
      if (!this.files.has(name)) continue;
      const archive = await this.archive(name);
      for (let slot = 0; slot < archive.count; slot++) {
        if (archive.entryInfo(slot)!.size) ids.push(group ? group * 100 + slot : slot + 1);
      }
    }
    return ids;
  }

  flic(id: number) {
    const family = this.files.has('ENGLISH/FLICS0.XLD') ? 'ENGLISH/FLICS' : 'FLICS';
    return this.entry(family, id);
  }

  async palette(id: number) {
    const [map, common] = await Promise.all([this.entry('PALETTE', id), this.read('PALETTE.000')]);
    if (map.length !== 576 || common.length !== 192) throw new Error('Paleta nemá očekávaných 192 + 64 barev.');
    const colors = new Uint8Array(768);
    colors.set(map);
    colors.set(common, 576);
    return colors;
  }

  /** MAPTEXT of a map as it is in the game files. */
  mapText(id: number) {
    return this.entry('ENGLISH/MAPTEXT', id);
  }

  /** The texts of a map: game-texts/maps.json for this installation, else MAPTEXT. */
  async mapTexts(id: number): Promise<string[]> {
    const own = (await this.ownTexts('maps'))?.[id];
    return own ?? readStringTable(await this.mapText(id));
  }

  /** The texts of an event set (conversations, item events): game-texts/events.json for this installation, else EVNTTXT. */
  async eventTexts(id: number): Promise<string[]> {
    const own = (await this.ownTexts('events'))?.[id];
    return own ?? readStringTable(await this.entry('ENGLISH/EVNTTXT', id));
  }

  async systemText(id: number) {
    const own = await this.ownTexts('system');
    if (own) return own[id];
    return (await this.originalSystemTexts()).get(id);
  }

  /** SYSTEXTS as it is: text number → text. */
  originalSystemTexts() {
    return this.systemStrings ??= this.read('ENGLISH/SYSTEXTS').then(bytes =>
      new Map([...decodeCzech(bytes).matchAll(/\[(\d{4}):([^\]]*)\]/g)].map(([, key, value]) => [Number(key), value])));
  }

  async wordList() {
    const own = await this.ownTexts('words');
    const words = await this.originalWordList();
    return own ? words.map((word, id) => own[id] ?? word) : words;
  }

  /** WORDLIS0 as it is. */
  async originalWordList() {
    // Word ids are global: slot 1 holds words 500–999, slot 2 words 1000–1499; slot 0 only has markers.
    const archive = await this.archive('ENGLISH/WORDLIS0.XLD');
    const slots = [archive.entry(1), archive.entry(2)];
    if (slots.some(bytes => bytes.length !== 1500 * 21)) throw new Error('WORDLIS nemá celé záznamy.');
    return Array.from({ length: 1500 }, (_, id) => id < 500 ? ''
      : decodeCzech(slots[Math.floor(id / 500) - 1].subarray(id * 21, (id + 1) * 21)));
  }

  /** A file of game-texts/ when it was exported from this installation. */
  private ownTexts<K extends TextKind>(kind: K): Promise<GameTexts[K] | undefined> {
    return Promise.all([gameTextFile(kind), this.edition().catch(() => undefined)])
      .then(([file, edition]) => file && file.edition === edition ? file.texts : undefined);
  }

  async portrait(id: number) {
    const bytes = await this.entry('SMLPORT', id);
    return { ...indexedImage(bytes, 34, 37, 1, false, `Portrét ${id}`), key: `SMLPORT/${id}` };
  }

  async itemIcon(index: number) {
    const bytes = await (this.itemIcons ??= this.read('ITEMGFX'));
    const start = index * 256;
    if (index < 0 || start + 256 > bytes.length) throw new Error(`ITEMGFX: ikona ${index} chybí.`);
    return { ...indexedImage(bytes.subarray(start, start + 256), 16, 16, 1, false, `Ikona ${index}`), key: `ITEMGFX/${index}` };
  }

  async bodyPicture(memberId: number) {
    return { ...readSprite(await this.entry('FBODPIX', memberId), `Postava ${memberId}`), key: `FBODPIX/${memberId}` };
  }

  async slab() {
    return { ...indexedImage(await this.read('SLAB'), 360, 240, 1, false, 'SLAB'), key: 'SLAB' };
  }

  async monsterGraphics(id: number) {
    return readMultiSprite(await this.entry('MONGFX', id), `MONGFX ${id}`).map((frame, index) => ({ ...frame, key: `MONGFX/${id}#${index}` }));
  }

  async combatGraphics(id: number) {
    return readMultiSprite(await this.entry('COMGFX', id), `COMGFX ${id}`).map((frame, index) => ({ ...frame, key: `COMGFX/${id}#${index}` }));
  }
}

export interface SpriteFrame { width: number; height: number; pixels: Uint8Array; key?: string }

// Every frame carries its own width/height header, unlike readSprite.
export function readMultiSprite(bytes: Uint8Array, label: string) {
  const reader = new Binary(bytes, label);
  const frames: SpriteFrame[] = [];
  while (reader.remaining >= 6) {
    const width = reader.u16(), height = reader.u16();
    reader.skip(2);
    if (!width || !height) break;
    frames.push({ width, height, pixels: reader.bytes(width * height) });
  }
  if (!frames.length) reader.fail('sprite nemá žádný snímek');
  return frames;
}

export interface IndexedImage {
  width: number;
  height: number;
  frames: Uint8Array[];
  /** The image in an HD pack (hd.ts), e.g. "NPCGR/12". */
  key?: string;
}

export function readSprite(bytes: Uint8Array, label: string) {
  const reader = new Binary(bytes, label);
  const width = reader.u16();
  const height = reader.u16();
  reader.skip(1);
  const count = reader.u8();
  return indexedImage(reader.bytes(reader.remaining), width, height, count, false, label);
}

export function indexedImage(
  bytes: Uint8Array, width: number, height: number, frames: number, transposed: boolean, label: string,
): IndexedImage {
  const size = width * height;
  if (!size || !frames || bytes.length !== size * frames) {
    throw new Error(`${label}: ${bytes.length} B neodpovídá ${width} × ${height} × ${frames}`);
  }
  return {
    width, height,
    frames: Array.from({ length: frames }, (_, frame) => {
      const source = bytes.subarray(frame * size, (frame + 1) * size);
      if (!transposed) return source;
      const pixels = new Uint8Array(size);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) pixels[y * width + x] = source[x * height + y];
      }
      return pixels;
    }),
  };
}

export function rgba(pixels: Uint8Array, palette: Uint8Array, transparentIndex?: number) {
  const result = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    const index = pixels[i];
    const target = i * 4;
    result[target] = palette[index * 3];
    result[target + 1] = palette[index * 3 + 1];
    result[target + 2] = palette[index * 3 + 2];
    result[target + 3] = index === transparentIndex ? 0 : 255;
  }
  return result;
}
