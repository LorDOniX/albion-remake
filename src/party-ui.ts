import { indexedImage, type IndexedImage, type Installation, type ItemPacket, type Loot } from './assets.ts';
import { readPicture } from './picture.ts';
import { capitalizeCzech, loadTextVariables, parseDialogueText } from './dialogue.ts';
import './inventory.css';
import { interfaceArt, interfaceArtHd } from './interface-art.ts';
import { readItemUse } from './events.ts';
import { learnFromScroll, spellClass } from './magic.ts';
import { INVENTORY_SYMBOLS } from './inventory-symbols.ts';
import { arrangeBackpacks, ATTRIBUTES, BODY, carriedWeight, changePacket, chestEmpty, combatLootContents, CONDITIONS, discardChestItem, discardItem, effectiveStats,
  FORMATION_COLUMNS, FORMATION_SIZE, goldLabel, ITEM_TYPES, liftItemPacket, merchantPrice, merchantStock,
  backpackRoom, buyInto, itemPacketAt, merchantSaleRoom,
  partyFormation, partyLeader, partyTotal, placePacketInBackpack, placePacketInChest, placePacketInMemberBackpack, placePacketOnBody,
  restHours, restParty, PROFESSIONS, RACES, sell, sellFromBackpack, setPartyLeader, SKILLS, STACK_LIMIT, storePacket,
  RESOURCE_WEIGHT, transferResource, type ItemLocation, type Resource, type ResourceBalance, type SlotRef } from './party.ts';
import type { ChestContents, GameState, PartyMember, Rating } from './state.ts';
import { contextMenu, imageCanvas, type MenuItem } from './ui.ts';
import { copyCanvas, cssImage, hdImageCanvas, interfaceHdReady, shownSize } from './hd.ts';
import { buyRequesterText, withPrice } from './places.ts';
import { language, tr } from './lang.ts';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

type Action = (work: () => Promise<void>, message?: string) => void;
type Screen = { dialog: HTMLDialogElement; content: HTMLElement; feedback: HTMLElement; action: Action; redraw: () => Promise<void> };

function button(label: string, work: () => void, className = 'quiet') {
  const element = node('button', label, className);
  element.type = 'button';
  element.onclick = work;
  return element;
}

async function screen(title: string, draw: (ui: Screen) => Promise<void>, inventory = false, opened?: (ui: Screen) => void) {
  const dialog = document.querySelector<HTMLDialogElement>('#party-screen')!;
  const content = document.querySelector<HTMLElement>('#party-screen-content')!;
  const feedback = document.querySelector<HTMLElement>('#party-feedback')!;
  const close = document.querySelector<HTMLButtonElement>('#party-close')!;
  document.querySelector('#party-screen-title')!.textContent = title;
  feedback.textContent = '';
  let active = false;
  const preventClose = (event: Event) => { if (active) event.preventDefault(); };
  const ui: Screen = {
    dialog, content, feedback,
    redraw: () => dialog.open ? draw(ui) : Promise.resolve(),
    action(work, message) {
      if (active) return;
      active = true;
      const focus = document.activeElement;
      content.inert = true;
      close.disabled = true;
      feedback.textContent = '';
      void (async () => {
        try {
          await work();
          if (message) feedback.textContent = message;
          if (dialog.open) await draw(ui);
        } catch (error) {
          feedback.textContent = error instanceof Error ? error.message : String(error);
        } finally {
          active = false;
          content.inert = false;
          close.disabled = false;
          if (dialog.open && focus instanceof HTMLButtonElement) {
            if (focus.isConnected) focus.focus();
            else [...content.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
              .find(button => button.getAttribute('aria-label') === focus.getAttribute('aria-label')
                && button.textContent === focus.textContent)?.focus();
          }
        }
      })();
    },
  };
  dialog.toggleAttribute('data-inventory', inventory);
  try { await draw(ui); }
  catch (error) {
    dialog.removeAttribute('data-inventory');
    throw error;
  }
  return new Promise<void>(resolve => {
    dialog.addEventListener('cancel', preventClose);
    dialog.addEventListener('close', () => {
      dialog.removeEventListener('cancel', preventClose);
      dialog.removeAttribute('data-inventory');
      resolve();
    }, { once: true });
    dialog.showModal();
    opened?.(ui);
  });
}

// FBODPIX renders correctly only with this palette; item icons share it on the inventory screen.
const INVENTORY_PALETTE = 19;
// INVITEMS.C Body_slot_positions, in 360 × 240 screen coordinates and BODY slot order.
const BODY_POSITIONS = [
  [[220,25],[177,16],[205,10],[151,67],[200,60],[247,67],[151,86],[200,155],[247,86]],
  [[220,28],[178,15],[205,10],[161,77],[201,61],[244,77],[161,96],[201,149],[244,96]],
  [[191,32],[191,13],[153,34],[183,63],[211,58],[254,63],[183,82],[203,158],[254,82]],
  [[233,27],[187,12],[247,133],[168,45],[207,55],[254,65],[168,64],[202,159],[254,84]],
  [[238,27],[195,13],[205,10],[148,33],[215,63],[253,82],[148,52],[207,158],[253,101]],
  [[228,33],[194,13],[205,10],[157,39],[206,63],[253,54],[157,58],[198,159],[253,73]],
  [[220,17],[173,13],[205,10],[152,57],[197,55],[244,57],[152,76],[193,157],[244,76]],
  [[145,10],[175,10],[205,10],[145,40],[175,40],[205,40],[145,70],[175,70],[205,70]],
  [[227,27],[185,15],[205,10],[151,77],[207,60],[245,77],[151,96],[206,154],[245,96]],
  [[243,28],[191,13],[205,10],[157,87],[218,60],[251,76],[157,106],[220,157],[251,95]],
  [[145,10],[175,10],[205,10],[145,40],[175,40],[205,40],[145,70],[175,70],[205,70]],
  [[145,10],[175,10],[205,10],[145,40],[175,40],[205,40],[145,70],[175,70],[205,70]],
];

type Item = Awaited<ReturnType<Installation['item']>>;
type Art = ReturnType<typeof artCache>;

// Draw_enlarged_block gives each source pixel a lit top edge and two shaded edges.
function enlarged(image: IndexedImage, palette: Uint8Array) {
  const pattern = [1, 0, 2, 3, 0, 0, 2, 3, 2, 2, 2, 3, 3, 3, 3, 3];
  const shades = new Map<number, number[]>();
  const width = image.width * 4, height = image.height * 4;
  const pixels = new Uint8Array(width * height);
  image.frames[0].forEach((index, offset) => {
    if (!index) return;
    let colors = shades.get(index);
    if (!colors) {
      colors = [index, ...[1.25, .75, .5].map(scale => {
        const rgb = palette.subarray(index * 3, index * 3 + 3);
        let closest = index, error = Infinity;
        for (let candidate = 1; candidate < palette.length / 3; candidate++) {
          const distance = rgb.reduce((sum, value, channel) => sum +
            (value * scale - palette[candidate * 3 + channel]) ** 2, 0);
          if (distance < error) { error = distance; closest = candidate; }
        }
        return closest;
      })];
      shades.set(index, colors);
    }
    const origin = Math.floor(offset / image.width) * 4 * width + (offset % image.width) * 4;
    pattern.forEach((shade, i) => { pixels[origin + Math.floor(i / 4) * width + i % 4] = colors[shade]; });
  });
  return indexedImage(pixels, width, height, 1, false, 'Zvětšená grafika');
}

const ITEM_ANIMATION_MS = 100;

interface AnimatedIcon {
  canvas: HTMLCanvasElement;
  frames: HTMLCanvasElement[];
  mounted: boolean;
  createdAt: number;
}

const animatedIcons = new Set<AnimatedIcon>();
const animatedIconFrames = new WeakMap<HTMLCanvasElement, HTMLCanvasElement[]>();
let animatedIconTimer: number | undefined;
let animatedIconTick = 0;

function tickAnimatedIcons() {
  animatedIconTick++;
  const now = performance.now();
  for (const entry of animatedIcons) {
    if (entry.canvas.isConnected) {
      entry.mounted = true;
    } else if (entry.mounted || now - entry.createdAt > 5000) {
      animatedIcons.delete(entry);
      continue;
    }
    const frame = entry.frames[animatedIconTick % entry.frames.length];
    const context = entry.canvas.getContext('2d');
    if (context && frame) {
      context.clearRect(0, 0, entry.canvas.width, entry.canvas.height);
      context.drawImage(frame, 0, 0, entry.canvas.width, entry.canvas.height);
    }
  }
  if (!animatedIcons.size && animatedIconTimer !== undefined) {
    window.clearInterval(animatedIconTimer);
    animatedIconTimer = undefined;
  }
}

function animateIconCanvas(frames: HTMLCanvasElement[]) {
  const initial = frames[animatedIconTick % frames.length] ?? frames[0];
  const canvas = copyCanvas(initial);
  canvas.setAttribute('aria-hidden', 'true');
  if (frames.length > 1) {
    animatedIconFrames.set(canvas, frames);
    animatedIcons.add({ canvas, frames, mounted: false, createdAt: performance.now() });
    if (animatedIconTimer === undefined) {
      animatedIconTimer = window.setInterval(tickAnimatedIcons, ITEM_ANIMATION_MS);
    }
  }
  return canvas;
}

function artCache(source: Installation, palette: Uint8Array) {
  const caches = new Map<string, Promise<HTMLCanvasElement | undefined>>();
  const loadCached = (key: string, load: () => Promise<HTMLCanvasElement>) => {
    let entry = caches.get(key);
    if (!entry) {
      entry = load().catch(() => undefined);
      caches.set(key, entry);
    }
    return entry;
  };
  const cached = (key: string, load: () => Promise<HTMLCanvasElement>) => loadCached(key, load).then(canvas => {
    if (!canvas) return;
    const copy = copyCanvas(canvas);
    copy.setAttribute('aria-hidden', 'true');
    return copy;
  });
  const loadIconFrame = (index: number, large: boolean) => loadCached(`i${index}:${large}`, async () => {
    const image = await source.itemIcon(index);
    // Keep the authentic beveled 4×4 block enlargement (Draw_enlarged_block) in Examine Item even in HD.
    if (large) return imageCanvas(enlarged(image, palette), palette, 0);
    await interfaceHdReady([image.key]);
    return hdImageCanvas(image, palette, 0, 0, image.width) ?? imageCanvas(image, palette, 0);
  });
  return {
    source,
    palette,
    // An HD image (hd.ts) when the pack has one; multi-frame items (burning torch, light staff, seeds) cycle ITEMGFX frames.
    icon: async (index: number, large = false, frames = 1) => {
      if (frames <= 1) {
        const canvas = await loadIconFrame(index, large);
        if (!canvas) return;
        const copy = copyCanvas(canvas);
        copy.setAttribute('aria-hidden', 'true');
        return copy;
      }
      const loaded = (await Promise.all(
        Array.from({ length: frames }, (_, offset) => loadIconFrame(index + offset, large)),
      )).filter((canvas): canvas is HTMLCanvasElement => Boolean(canvas));
      if (!loaded.length) return;
      return animateIconCanvas(loaded);
    },
    portrait: (id: number, large = false) => cached(`p${id}:${large}`, async () => {
      const image = await source.portrait(id);
      // Keep the authentic beveled 4×4 block enlargement (Draw_enlarged_block) on the left inventory panel even in HD.
      if (large) return imageCanvas(enlarged(image, palette), palette, 0);
      await interfaceHdReady([image.key]);
      return hdImageCanvas(image, palette, 0, 0, image.width) ?? imageCanvas(image, palette, 0);
    }),
    body: (id: number) => cached(`b${id}`, async () => {
      const image = await source.bodyPicture(id);
      await interfaceHdReady([image.key]);
      return hdImageCanvas(image, palette, 0) ?? imageCanvas(image, palette, 0);
    }),
    symbol: (id: keyof typeof INVENTORY_SYMBOLS) => {
      const [width, height, encoded] = INVENTORY_SYMBOLS[id];
      const pixels = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      return imageCanvas(indexedImage(pixels, width, height, 1, false, id), palette, 0);
    },
  };
}

function describe(item: Item, packet?: ItemPacket, price?: string) {
  return [
    item.name, ITEM_TYPES[item.type], item.damage && `${tr('poškození', 'damage')} ${item.damage}`,
    item.protection && `${tr('ochrana', 'protection')} ${item.protection}`,
    item.hands && `${item.hands} ${item.hands === 1 ? tr('ruka', 'hand') : tr('ruce', 'hands')}`, `${item.weight} g`,
    price ?? `${tr('cena', 'price')} ${goldLabel(item.price)}`,
    packet?.charges && `${packet.charges} ${tr('nabití', packet.charges === 1 ? 'charge' : 'charges')}`,
    (packet?.flags ?? 0) & 1 && tr('prozkoumáno', 'examined'),
    (packet?.flags ?? 0) & 2 && tr('poškozený', 'broken'), (packet?.flags ?? 0) & 4 && tr('prokletý', 'cursed'),
  ].filter(Boolean).join(' · ');
}

async function itemButton(source: Installation, art: Art, packet: ItemPacket | undefined, label: string, showCount = true) {
  const slot = node('button', undefined, 'inv-slot');
  slot.type = 'button';
  if (packet?.item && packet.count) {
    const item = await source.item(packet.item);
    const icon = await art.icon(item.icon, false, item.iconFrames);
    if (icon) slot.append(icon);
    else slot.append(node('span', item.name.slice(0, 3), 'inv-fallback'));
    if (showCount && packet.count > 1) slot.append(node('span', String(packet.count), 'inv-count'));
    slot.toggleAttribute('data-broken', Boolean((packet.flags ?? 0) & 2));
    slot.title = item.name;
    slot.setAttribute('aria-label', `${label}: ${item.name}${showCount && packet.count > 1 ? ` × ${packet.count}` : ''}`);
  } else {
    slot.dataset.empty = '';
    slot.setAttribute('aria-label', `${label}: ${tr('prázdné', 'empty')}`);
  }
  return slot;
}

function readouts(entries: [string, string | number | undefined][]) {
  const list = node('dl', undefined, 'inv-table');
  for (const [label, value] of entries) {
    if (value === undefined || value === '') continue;
    const row = node('div');
    row.append(node('dt', label), node('dd', String(value)));
    list.append(row);
  }
  return list;
}

function onMenu(target: HTMLElement, open: (event: MouseEvent) => Promise<void>) {
  target.addEventListener('contextmenu', event => {
    event.preventDefault();
    void open(event);
  });
  target.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const { left, bottom } = target.getBoundingClientRect();
    void open(new MouseEvent('contextmenu', { clientX: left, clientY: bottom }));
  });
}

type Vitals = Pick<NonNullable<PartyMember['stats']>, 'health' | 'magic' | 'conditions'>;

/** A member in the party row under the map and in the inventory, as in the DOS version: the frameless portrait overlapping
 *  its neighbour with health and magic bars; the leader stands a little higher. */
export function partySlot(member: PartyMember, portrait: HTMLCanvasElement | undefined, leader: boolean,
  stats: Vitals | undefined = member.stats, palette?: Uint8Array, affected = false) {
  const entry = node('button', undefined, 'inv-member');
  entry.type = 'button';
  entry.toggleAttribute('data-selected', leader);
  const down = Boolean((stats?.conditions ?? 0) & 1) || stats?.health.value === 0;
  if (portrait && palette && (down || stats?.conditions || affected)) {
    // An HD portrait keeps its resolution; the symbols are drawn at its scale.
    const face = copyCanvas(portrait);
    const { scale } = shownSize(portrait);
    const ctx = face.getContext('2d')!;
    if (down) {
      const [red, green, blue] = palette.subarray(200 * 3, 201 * 3);
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = `rgb(${red}, ${green}, ${blue})`;
      ctx.fillRect(0, 0, face.width, face.height);
    } else {
      // The sick symbol at 14, 11 of the portrait, upscaled in HD mode like the portrait.
      const sick = interfaceArtHd('sick', palette), shown = shownSize(sick);
      ctx.imageSmoothingEnabled = shown.scale !== 1;
      ctx.drawImage(sick, 14 * scale, 11 * scale, shown.width * scale, shown.height * scale);
    }
    entry.append(face);
  } else if (portrait) entry.append(portrait);
  entry.append(node('span', member.name));
  const vitals = node('span', undefined, 'dos-vitals');
  for (const [key, stat] of [['health', stats?.health], ['magic', stats?.magic]] as const) {
    if (!stat?.max) continue;
    const bar = node('span', undefined, key);
    const fill = node('span');
    // STATAREA.C Calculate_bar_sizes: 20 steps, at least one while the value is above zero.
    const size = stat.value > 0 ? Math.min(Math.max(Math.floor(stat.value * 20 / stat.max), 1), 20) : 0;
    fill.style.width = `${size * 5}%`;
    bar.append(fill);
    vitals.append(bar);
  }
  entry.append(vitals);
  return entry;
}

async function memberRow(art: Art, party: PartyMember[], current: PartyMember, leader: PartyMember | undefined, ratings: ReadonlyMap<PartyMember, Vitals | undefined>,
  pick: (member: PartyMember) => void,
  configure?: (button: HTMLButtonElement, member: PartyMember) => void) {
  const row = node('div', undefined, 'dos-party');
  for (const member of party) {
    const portrait = member.stats?.portrait ? await art.portrait(member.stats.portrait) : undefined;
    const entry = partySlot(member, portrait, member === leader, ratings.get(member), art.palette);
    if (member === current) entry.setAttribute('aria-current', 'true');
    entry.onclick = () => pick(member);
    configure?.(entry, member);
    row.append(entry);
  }
  return row;
}

type FloatingOrigin = { kind: 'pack'; ref: SlotRef } | { kind: 'body'; member: number; slot: number } | { kind: 'chest'; slot: number };
type HeldItem = { kind: 'pack'; ref: SlotRef; count?: number } | { kind: 'body'; member: number; slot: number }
  | { kind: 'chest'; slot: number; count?: number } | { kind: 'shop'; slot: number }
  | { kind: 'floating'; packet: ItemPacket; origin: FloatingOrigin; returnTo?: FloatingOrigin };
type HeldResource = { kind: 'resource'; origin: ResourceBalance; key: Resource; count: number };
type Held = HeldItem | HeldResource;
const STACK_DOUBLE_CLICK_MS = 500;
const RESOURCES = [
  { key: 'gold', symbol: 'gold', label: tr('Zlato', 'Gold'), prompt: 52, question: 'Kolik zlata vzít?' },
  { key: 'rations', symbol: 'food', label: tr('Zásoby', 'Rations'), prompt: 515, question: 'Kolik zásob vzít?' },
] as const;
const CANCEL = tr('Zrušit', 'Cancel');
const YES_NO = { yes: tr('Ano', 'Yes'), no: tr('Ne', 'No') };
const resourceValue = (key: Resource, count: number) => key === 'gold' ? (count / 10).toFixed(1) : String(count);
/** CHEST.C: the open chest (or junk pile) beside the inventory. intro shows the chest's text over the screen. */
export interface ChestScreen {
  kind: 'chest';
  contents: ChestContents;
  junkpile: boolean;
  aftermath?: boolean;
  intro?: () => Promise<void>;
  /** CHEST.C Take_item_from_chest / Put_item_in_chest: the move goes through the map's ACTION chains, which may run
   *  events around it or forbid it; resolves to whether the item was moved. */
  act?: (kind: 'take' | 'store', item: number, move: () => Promise<void>) => Promise<boolean>;
}
/** DOOR.C and CHEST.C Closed chest: the locked door or chest beside the inventory, with its lock button. A key or
 *  lockpick dropped on the lock opens it, its menu picks it. result and message are set once the lock gives way or
 *  a trap goes off, which closes the screen; sound plays the lock's sound effects. */
export interface LockScreen {
  kind: 'lock';
  chest: boolean;
  percentage: number;
  key: number;
  trap: boolean;
  intro?: () => Promise<void>;
  /** DOOR.C Door_MainLoop: the door's opening text, shown over the screen before it closes. */
  opened?: () => Promise<void>;
  sound?: (sample: number) => void;
  result?: 'unlocked' | 'picked' | 'trap';
  message?: string;
  closing?: boolean;
}
/** MERCHANT.C: the merchant's wares beside the inventory. prompt and bought are the place's own texts for the buy
 *  requester and after buying; traded reports whether anything changed hands. */
export interface MerchantScreen { kind: 'merchant'; shop: number; rate: number; prompt?: string; bought?: string; traded: boolean;
  /** PLACES.H SPELL_MERCHANT_PLACE_TYPE: no selling there. */
  spellMerchant?: boolean }

/** BOOLREQ.C and INPUTNR.C inside the inventory: a text, an optional number with the item's icon, and buttons. */
async function requester(host: HTMLDialogElement, text: string,
  { yes = 'OK', no, number }: { yes?: string; no?: string; number?: { max: number; icon?: HTMLCanvasElement; tenths?: boolean } } = {}) {
  const popup = node('dialog');
  popup.classList.add('dos-requester');
  const form = node('form');
  form.method = 'dialog';
  const row = node('div', undefined, 'dos-requester-body');
  if (number?.icon) row.append(number.icon);
  row.append(node('p', text.replace(/\{INK \d+\}/g, '').trim(), 'dos-requester-text'));
  form.append(row);
  let input: HTMLInputElement | undefined;
  const units = number?.tenths ? 10 : 1;
  if (number) {
    const step = String(1 / units);
    const max = String(number.max / units);
    const field = node('input');
    input = field;
    Object.assign(field, { type: 'number', min: step, max, step, value: step, required: true });
    if (number.tenths) field.classList.add('dos-amount-tenths');
    field.setAttribute('aria-label', text);
    const range = node('input');
    Object.assign(range, { type: 'range', min: step, max, step, value: step });
    range.setAttribute('aria-hidden', 'true');
    range.tabIndex = -1;
    range.oninput = () => { field.value = range.value; };
    field.oninput = () => { range.value = field.value; };
    const amount = node('div', undefined, 'dos-requester-amount');
    amount.append(range, field);
    const presets = node('div', undefined, 'dos-requester-buttons');
    const setAmount = (count: number) => {
      field.value = range.value = String(count / units);
    };
    const half = button('1/2', () => setAmount(Math.max(1, Math.floor(number.max / 2))), 'dos-control');
    half.title = tr('Polovina dostupného množství', 'Half of the available amount');
    const all = button('1/1', () => setAmount(number.max), 'dos-control');
    all.title = tr('Celé dostupné množství', 'The whole available amount');
    presets.append(half, all);
    form.append(amount, presets);
  }
  const buttons = node('div', undefined, 'dos-requester-buttons');
  for (const [value, label] of [['yes', yes], ...(no ? [['no', no]] : [])]) {
    const choice = node('button', label, 'dos-control');
    choice.value = value;
    choice.formNoValidate = value === 'no';
    buttons.append(choice);
  }
  form.append(buttons);
  popup.append(form);
  const answer = await inventoryModal(host, popup, text);
  const value = input ? Math.round(input.valueAsNumber * units) : 1;
  return answer === 'yes' && (!number || (value >= 1 && value <= number.max)) ? value : undefined;
}
// CHEST.C small pictures in PICTURE: the open chest empty and full, and a junk pile.
const CHEST_PICTURES = { empty: 11, full: 12, closed: 13, junkpile: 14 };
// DOOR.C DOOR_PICTURE, and where DOOR.C and CHEST.C put the 32 × 32 lock button over the picture.
const DOOR_PICTURE = 18;
const LOCK_BUTTON = { door: { x: 50, y: 112 }, chest: { x: 50, y: 50 } };
// ITEMLIST item types of keys and lockpicks.
const KEY_ITEM = 16, LOCKPICK_ITEM = 21;
// Where the picked-up item hangs from the mouse pointer, in 360 × 240 screen pixels (as in the DOS version).
const CARRY_OFFSET = 6;
/** Opens the spell flow for a magic item; supplied by the game, which knows the map and its dialogs. */
type CastItem = (member: PartyMember, at?: ItemLocation) => Promise<void>;
/** Runs the item event set chain of a used item (INVITEMS.C Use_item); supplied by the game, which knows the map. */
type UseItem = (member: PartyMember, at: ItemLocation, drinker?: PartyMember) => Promise<void>;
/** ITMLOGIC.C Take_item_from_character and Put_item_in_character: an item leaving a member (unequipped from the body
 *  or taken from the backpack) or put on his body goes through the party's ACTION chains, which may run events around
 *  it or forbid it. `move` is the move itself; resolves to whether it was allowed and done. */
type ItemAction = (kind: 'unequip' | 'take' | 'equip', member: PartyMember, packet: ItemPacket,
  move?: () => Promise<void>) => Promise<boolean>;
interface InventoryActions { area: number; cast: CastItem; use: UseItem; item?: ItemAction }
const DOCUMENT = 8, SPELL_SCROLL = 9, DRINK = 10, SPECIAL_ITEM = 19;

const SCROLL_TEXTS: Record<number, string> = {
  93: 'Toto není magický předmět!', 187: 'Nikdo nezná tuto kouzelnou třídu!', 188: 'Toto kouzlo je již známé!',
  189: 'Tato úroveň kouzel je příliš vysoká!', 190: '{SUBJ}{NAME} se naučil kouzlo!', 191: 'Předmět je zničený!', 599: 'Špatná třída!',
};

async function scrollText(source: Installation, id: number, name: string) {
  const text = await source.systemText(id).catch(() => undefined) || SCROLL_TEXTS[id] || '';
  return text.replace(/\{SUBJ\}\{NAME\}/g, name).replace(/\{[^}]*\}/g, '').trim();
}

const MODES = [tr('Přehled postavy', 'Character overview'), tr('Vlastnosti a dovednosti', 'Attributes and skills'),
  tr('Podmínky, jazyky a dočasná kouzla', 'Conditions, languages and temporary spells')];
const ROMAN = ['I', 'II', 'III'];
// The English abbreviations are the English game's texts 649–660.
const ATTR_SHORT = language === 'en' ? ['STR', 'INT', 'DEX', 'SPD', 'STA', 'LUC', 'M-R', 'M-T'] : ['SÍL', 'INT', 'OBR', 'RYC', 'ODO', 'ŠTĚ', 'M-O', 'M-N'];
const SKILL_SHORT = language === 'en' ? ['CLO', 'LON', 'CRI', 'L-P'] : ['BNB', 'BND', 'KRZ', 'P-Z'];

function at(element: HTMLElement, x: number, y: number, width: number, height?: number) {
  for (const [name, value] of [['left', x], ['top', y], ['width', width], ['height', height]] as const) {
    if (value !== undefined) element.style[name] = `calc(var(--dos-px) * ${value})`;
  }
  element.classList.add('dos-position');
  return element;
}

function caption(label: string) {
  return node('h3', label, 'dos-caption');
}

function valueBars(values: Rating[], names: string[], abbreviations: string[], hint: (row: HTMLElement, line: string) => void) {
  const rows = node('div', undefined, 'dos-ratings');
  values.forEach(({ value, max }, index) => {
    const row = node('div');
    row.tabIndex = 0;
    row.setAttribute('aria-label', `${names[index]}, ${tr(`aktuální hodnota ${value}, maximum ${max}`, `current value ${value}, maximum ${max}`)}`);
    row.setAttribute('role', 'img');
    hint(row, `${names[index]} ${value} / ${max}`);
    const track = node('span', undefined, 'dos-rating');
    track.style.width = `${Math.max(1, Math.min(100, max))}%`;
    track.toggleAttribute('data-bonus', value > max);
    track.toggleAttribute('data-overflow', max > 100);
    const fill = node('span');
    fill.style.width = `${Math.max(0, Math.min(100, value / Math.max(1, Math.min(100, max)) * 100))}%`;
    track.append(fill);
    row.append(node('span', abbreviations[index]), track);
    rows.append(row);
  });
  return rows;
}

async function inventoryModal(host: HTMLElement, popup: HTMLDialogElement, title: string) {
  popup.classList.add('dos-popup');
  popup.setAttribute('aria-label', title);
  host.append(popup);
  try {
    return await new Promise<string>(resolve => {
      popup.addEventListener('close', () => resolve(popup.returnValue), { once: true });
      popup.showModal();
    });
  } finally {
    popup.remove();
  }
}

/** MEMBRSEL.C: a centered row of portraits above the question. */
async function selectPotionDrinker(host: HTMLDialogElement, art: Art, party: PartyMember[], question: string) {
  const choices = await Promise.all(party.map(async member =>
    ({ member, portrait: member.stats?.portrait ? await art.portrait(member.stats.portrait) : undefined })));
  return selectPartyMember(host, choices, question);
}

/** MEMBRSEL.C Select_party_member: a centered row of portraits above the question. A blocked member lies on red and,
 *  when clicked, explains why (the help line); abort, when given, is the message instead of closing on a right click. */
export async function selectPartyMember(host: HTMLElement,
  choices: { member: PartyMember; portrait?: HTMLCanvasElement; blocked?: string }[], question: string,
  { abort, explain }: { abort?: string; explain?: (message: string) => void } = {}) {
  const popup = node('dialog', undefined, 'dos-drinker');
  const portraits = node('div', undefined, 'dos-drinker-portraits');
  const text = node('p', question, 'dos-drinker-question');
  const tell = explain ?? ((message: string) => { text.textContent = message; });
  portraits.append(...choices.map(({ member, portrait, blocked }) => {
    const entry = button('', () => {
      if (blocked) tell(blocked);
      else popup.close(String(member.id));
    }, 'dos-formation-slot');
    entry.setAttribute('aria-label', blocked ? `${member.name}: ${blocked}` : member.name);
    entry.title = member.name;
    entry.toggleAttribute('data-blocked', Boolean(blocked));
    entry.append(portrait ?? member.name);
    return entry;
  }));
  popup.append(portraits, text);
  popup.oncontextmenu = event => {
    event.preventDefault();
    if (abort) tell(abort);
    else popup.close();
  };
  popup.addEventListener('cancel', event => {
    if (!abort) return;
    event.preventDefault();
    tell(abort);
  });
  const choice = await inventoryModal(host, popup, question);
  return choices.find(({ member }) => String(member.id) === choice)?.member;
}

/** MEMBRSEL.C for a spell's target: the portrait window, cancelled with the right button. */
export async function choosePartyMember(source: Installation, host: HTMLElement, members: PartyMember[], question: string) {
  const art = artCache(source, await source.palette(INVENTORY_PALETTE));
  const choices = await Promise.all(members.map(async member => ({ member,
    portrait: member.stats?.portrait ? await art.portrait(member.stats.portrait) : undefined })));
  return selectPartyMember(host, choices, question.replace(/\{[^}]*\}/g, '').trim());
}

/** MAGIC.C Select_spell: the spell window over the map, ten spells a page. The name is silver, or "red" (the golden
 *  RED_TEXT ink) where the spell does not work here; the strength bar is 50 pixels for strength 100; the number of casts
 *  is SP / cost, 1 when life points must help (red ink) and 0 when even they do not suffice (red). Hovering puts the
 *  cost into the help line (texts 424 / 427) or why it cannot be cast (423 / 426); those spells cannot be clicked.
 *  Returns the chosen spell's id. */
export async function selectSpell(source: Installation, host: HTMLElement, title: string, magic: number,
  entries: { spell: { id: number; name: string; cost: number; contexts: number }; strength: number; life?: number }[],
  area: number, help: (line: string, warning?: boolean) => void) {
  const sys = async (id: number, fallback: string) => ((await source.systemText(id).catch(() => '')) || fallback).replace(/\{[^}]*\}/g, '').trim();
  const [needs, needsLife, wrongArea, tooMuch] = await Promise.all([sys(424, 'Potřebuje %u magických bodů'),
    sys(427, 'Potřebuje %u MB a %u ŽB'), sys(423, 'Kouzlo nelze seslat tady a teď!'), sys(426, 'Nemá dostatek sil na vyvolání tohoto kouzla!')]);
  const palette = await source.palette(INVENTORY_PALETTE);
  const full = interfaceArt('strengthFull', palette), empty = interfaceArt('strengthEmpty', palette);
  const popup = node('dialog', undefined, 'dos-spells');
  const list = node('div', undefined, 'dos-spell-list');
  for (const { spell, strength, life } of entries) {
    const here = Boolean(spell.contexts & (1 << area));
    const castable = here && life !== undefined;
    const row = button('', () => { if (castable) popup.close(String(spell.id)); }, 'dos-spell');
    row.toggleAttribute('data-wrong-area', !here);
    // Put_masked_block of the full bar clipped to strength / 2 pixels, the empty one after it.
    const bar = node('span', undefined, 'dos-spell-strength');
    const fill = document.createElement('canvas');
    fill.width = 50;
    fill.height = 4;
    const filled = Math.floor(Math.min(100, Math.max(1, strength)) / 2);
    const draw = fill.getContext('2d')!;
    draw.drawImage(full, 0, 0, filled, 4, 0, 0, filled, 4);
    draw.drawImage(empty, filled, 0, 50 - filled, 4, filled, 0, 50 - filled, 4);
    bar.append(fill);
    const quantity = life === undefined ? 0 : life ? 1 : spell.cost ? Math.floor(magic / spell.cost) : 1;
    const count = node('span', here ? String(Math.min(999, quantity)) : '', 'dos-spell-count');
    count.toggleAttribute('data-red', life !== 0);
    const spellLabel = capitalizeCzech(spell.name);
    row.append(node('span', spellLabel, 'dos-spell-name'), bar, count);
    const line = !here ? wrongArea : life === undefined ? tooMuch
      : life ? needsLife.replace('%u', String(spell.cost)).replace('%u', String(life)) : needs.replace('%u', String(spell.cost));
    row.setAttribute('aria-label', `${spellLabel}: ${line}`);
    row.toggleAttribute('aria-disabled', !castable);
    row.onpointerenter = row.onfocus = () => help(line, !castable || Boolean(life));
    row.onpointerleave = row.onblur = () => help('');
    list.append(row);
  }
  popup.append(list);
  popup.oncontextmenu = event => { event.preventDefault(); popup.close(); };
  try {
    const choice = await inventoryModal(host, popup, title);
    return choice ? Number(choice) : undefined;
  } finally {
    help('');
  }
}

// GAME.H ACTIVE_MASK: unconscious, lamed, fleeing, panicked, asleep or insane members cannot lead.
const ACTIVE_MASK = 1 | (1 << 4) | (1 << 5) | (1 << 8) | (1 << 9) | (1 << 10);
/** Whether a member may lead the party (PRTLOGIC.C Can_be_active_member_evaluator). */
export const canLead = (member: PartyMember) => Boolean(member.stats && member.stats.health.value > 0 && !(member.stats.conditions & ACTIVE_MASK));

/** PRTLOGIC.C Select_new_active_member outside combat: the portrait window over the game (MEMBRSEL.C) with the members
 *  who cannot lead on red; it cannot be cancelled. Undefined when nobody can lead. */
export async function selectNewLeader(source: Installation, game: GameState, host: HTMLElement, explain?: (message: string) => void) {
  const party = (game.party ?? []).filter(member => member.stats);
  if (!party.some(canLead)) return;
  const art = artCache(source, await source.palette(INVENTORY_PALETTE));
  const sys = async (id: number, fallback: string) => ((await source.systemText(id).catch(() => '')) || fallback).replace(/\{[^}]*\}/g, '').trim();
  const blocked = await sys(544, 'Tato postava nemůže být aktivní!');
  const choices = await Promise.all(party.map(async member => ({ member, blocked: canLead(member) ? undefined : blocked,
    portrait: member.stats?.portrait ? await art.portrait(member.stats.portrait) : undefined })));
  return selectPartyMember(host, choices, await sys(545, 'Kdo nyní povede partu?'), { abort: await sys(541, 'Někdo musí vést partu!'), explain });
}

export async function editPracticeFormation(host: HTMLDialogElement, source: Installation, game: GameState) {
  await editFormation(host, artCache(source, await source.palette(INVENTORY_PALETTE)), game);
}

async function editFormation(host: HTMLDialogElement, art: Art, game: GameState) {
  const popup = node('dialog', undefined, 'dos-formation-popup');
  const board = node('div', undefined, 'dos-formation');
  const carried = node('div', undefined, 'dos-formation-carried');
  carried.setAttribute('aria-hidden', 'true');
  const places = Array<PartyMember | undefined>(FORMATION_SIZE).fill(undefined);
  const portraits = new Map<number, HTMLCanvasElement>();
  for (const [id, index] of partyFormation(game)) {
    const member = game.party!.find(member => member.id === id)!;
    places[index] = member;
    const portrait = member.stats?.portrait && await art.portrait(member.stats.portrait);
    if (portrait) portraits.set(id, portrait);
  }
  let picked: number | undefined;
  let dragged: number | undefined;
  let pointer: { x: number; y: number } | undefined;
  const slots = places.map((_, index) => {
    const entry = button('', () => {
      if (picked !== undefined && picked !== index) swap(picked, index);
      else {
        picked = picked === undefined && places[index] ? index : undefined;
        redraw();
      }
    }, 'dos-formation-slot');
    entry.ondragstart = event => {
      if (!places[index] || !event.dataTransfer) { event.preventDefault(); return; }
      dragged = index;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', places[index]!.name);
    };
    entry.ondragend = () => { dragged = undefined; };
    entry.ondragover = event => { if (dragged !== undefined) event.preventDefault(); };
    entry.ondrop = event => {
      if (dragged === undefined) return;
      event.preventDefault();
      swap(dragged, index);
      dragged = undefined;
    };
    return entry;
  });
  function swap(from: number, to: number) {
    [places[from], places[to]] = [places[to], places[from]];
    picked = undefined;
    redraw();
  }
  function redraw() {
    slots.forEach(slot => slot.replaceChildren());
    slots.forEach((slot, index) => {
      const actor = places[index];
      const label = `${index < FORMATION_COLUMNS ? tr('Přední řada', 'Front row') : tr('Zadní řada', 'Back row')}, ${index % FORMATION_COLUMNS + 1}: ${actor?.name ?? tr('prázdné', 'empty')}`;
      slot.setAttribute('aria-label', label);
      slot.setAttribute('aria-pressed', String(index === picked));
      slot.title = label;
      slot.draggable = Boolean(actor && picked === undefined);
      const portrait = actor && portraits.get(actor.id);
      if (portrait) slot.append(portrait);
      else if (actor) slot.append(node('span', actor.name));
    });
    const actor = picked === undefined ? undefined : places[picked];
    const portrait = actor && portraits.get(actor.id);
    carried.replaceChildren();
    if (portrait) {
      const copy = node('canvas');
      copy.width = portrait.width;
      copy.height = portrait.height;
      copy.getContext('2d')!.drawImage(portrait, 0, 0);
      carried.append(copy);
    } else if (actor) carried.textContent = actor.name;
    follow();
  }
  function follow() {
    if (picked === undefined || !pointer) {
      carried.hidden = true;
      popup.removeAttribute('data-carrying');
      return;
    }
    const bounds = popup.getBoundingClientRect();
    const inside = pointer.x >= bounds.left && pointer.x < bounds.right
      && pointer.y >= bounds.top && pointer.y < bounds.bottom;
    carried.hidden = !inside;
    popup.toggleAttribute('data-carrying', inside);
    if (!inside) return;
    const width = slots[picked].getBoundingClientRect().width;
    const offset = 3 * width / 34; // BATFORM.C places the portrait just below and right of the pointer.
    carried.style.width = `${width}px`;
    carried.style.left = `${pointer.x + offset}px`;
    carried.style.top = `${pointer.y + offset}px`;
  }
  const track = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    pointer = { x: event.clientX, y: event.clientY };
    follow();
  };
  popup.addEventListener('pointermove', track);
  popup.addEventListener('pointerdown', track);
  popup.addEventListener('pointerleave', () => { pointer = undefined; follow(); });
  popup.addEventListener('cancel', event => {
    if (picked === undefined) return;
    event.preventDefault();
    picked = undefined;
    redraw();
  });
  board.append(...slots);
  redraw();
  popup.append(board, button('OK', () => popup.close('apply'), 'dos-control dos-ok'), carried);
  if (await inventoryModal(host, popup, tr('Bojové pozice', 'Combat positions')) === 'apply') {
    game.formation = new Map(places.flatMap((actor, index) => actor ? [[actor.id, index] as const] : []));
  }
}

/** EXAMITEM.C: page 1 with type, weight, damage and protection (negative and red for a cursed item once it has been
 *  magically examined); with MAGIC_CHECK a "More…" button opens page 2 with the skill penalties, the life and magic
 *  bonus, the attribute and skill bonus, the spell with its charges and the enchantments. */
async function examineItem(host: HTMLDialogElement, art: Art, item: Item, packet: ItemPacket) {
  const { source } = art;
  const ids = [64, 675, 676, 681, 682, 683, 684, 685, 686, 687, 688, 689, 690, 691, 692, 693, 22 + item.type,
    635 + item.attribute, 643 + item.skill, 643 + item.skillTax1, 643 + item.skillTax2];
  const texts = new Map(await Promise.all(ids.map(async id =>
    [id, capitalizeCzech(((await source.systemText(id).catch(() => '')) ?? '').replace(/\{[^}]*\}/g, '').trim())] as const)));
  const sys = (id: number, fallback: string) => texts.get(id) || fallback;
  const flags = packet.flags ?? 0;
  const checked = Boolean(flags & 1), cursed = Boolean(flags & 4);
  // A cursed item shows its values negated in red, page 1 only after magical examination.
  const signed = (value: number, red: boolean) => {
    const cell = node('span', String(red ? -value : value));
    if (red) cell.style.color = '#ff7d6b';
    return cell;
  };
  const table = (rows: [string, string | HTMLElement][]) => {
    const list = node('dl', undefined, 'inv-table');
    for (const [label, value] of rows) {
      const row = node('div');
      const dd = node('dd');
      dd.append(value);
      row.append(node('dt', label), dd);
      list.append(row);
    }
    return list;
  };
  const page1 = () => {
    const info = node('div', undefined, 'dos-examine');
    const frame = node('div', undefined, 'dos-examine-art');
    info.append(frame, table([
      [sys(676, 'Druh'), sys(22 + item.type, ITEM_TYPES[item.type] ?? '')],
      [sys(675, 'Váha'), sys(684, '%d g').replace('%d', String(item.weight))],
      [sys(681, 'Poškození'), signed(item.damage, cursed && checked)],
      [sys(682, 'Ochrana'), signed(item.protection, cursed && checked)],
    ]));
    // The released game (grafika/predmet-vice.png) lists under a gold line who can use the item, five classes a column;
    // the 1995 sources and the Czech texts lack it, so the heading is the port's.
    const classes = PROFESSIONS.filter((name, bit) => name && item.classes & (1 << bit));
    if (classes.length) {
      const users = node('div', undefined, 'dos-examine-users');
      const names = node('div', undefined, 'dos-examine-classes');
      names.append(...classes.map(name => node('span', name)));
      users.append(node('p', tr('Mohou používat:', 'Can be used by:')), names);
      info.append(users);
    }
    return { info, frame };
  };
  const page2 = async () => {
    const none = sys(687, 'Žádný');
    const bonus = (label: string, value: number) => value ? `${label} ${cursed ? -value : value >= 0 ? `+${value}` : value}` : none;
    const rows: [string, string | HTMLElement][] = [
      [sys(685, 'Dovednost tax 1'), item.malus1 ? `${sys(643 + item.skillTax1, '')} ${-item.malus1}` : none],
      [sys(686, 'Dovednost tax 2'), item.malus2 ? `${sys(643 + item.skillTax2, '')} ${-item.malus2}` : none],
      [sys(688, 'Maximální bonus životů'), signed(item.health, cursed)],
      [sys(689, 'Maximální bonus magie'), signed(item.magic, cursed)],
      [sys(690, 'Bonus z vlastností'), bonus(sys(635 + item.attribute, ''), item.attributeBonus)],
      [sys(691, 'Bonus z dovedností'), bonus(sys(643 + item.skill, ''), item.skillBonus)],
    ];
    if (item.spell) {
      const spell = await source.spell(item.spell).catch(() => undefined);
      rows.push([sys(692, 'Kouzlo'), `${capitalizeCzech(spell?.name ?? '')} (${packet.charges ?? 0})`],
        [sys(693, 'Očarování'), `${packet.enchantments ?? 0} / ${item.maxEnchantments}`]);
    }
    const list = table(rows);
    if (cursed) for (const dd of list.querySelectorAll('dd')) (dd as HTMLElement).style.color = '#ff7d6b';
    return list;
  };
  const popup = node('dialog');
  const { info, frame } = page1();
  const icon = await art.icon(item.icon, true, item.iconFrames);
  if (icon) frame.append(icon);
  // EXAMITEM.C: OK in the middle at y 90, "Více..." (683) at width - 63 only once the item has been examined magically.
  const controls = node('div', undefined, 'dos-examine-buttons');
  controls.append(button(sys(64, 'OK'), () => popup.close(), 'dos-control dos-ok'));
  if (checked) {
    controls.append(button(sys(683, 'Více...'), async () => {
      const second = node('dialog');
      second.append(caption(item.name), await page2(), button(sys(64, 'OK'), () => second.close(), 'dos-control dos-ok'));
      await inventoryModal(host, second, item.name);
    }, 'dos-control dos-more'));
  }
  popup.append(caption(item.name), info, controls);
  await inventoryModal(host, popup, item.name);
}

export async function showParty(source: Installation, game: GameState, palette: Uint8Array, memberId?: number,
  actions?: InventoryActions, side?: ChestScreen | MerchantScreen | LockScreen, { inCombat = false } = {}): Promise<'emptied' | 'closed'> {
  if (!game.party?.length) return 'closed';
  const chest = side?.kind === 'chest' ? side : undefined;
  const chestMove = async (kind: 'take' | 'store', item: number, move: () => Promise<void>) => {
    if (!chest?.act || !item) {
      await move();
      return true;
    }
    return chest.act(kind, item, move);
  };
  const itemAction = async (kind: 'unequip' | 'take' | 'equip', memberId: number, packet: ItemPacket | undefined,
    move?: () => Promise<void>) => {
    const member = game.party?.find(other => other.id === memberId);
    if (!actions?.item || !member || !packet?.item) {
      await move?.();
      return true;
    }
    return actions.item(kind, member, packet, move);
  };
  /** INVITEMS.C Left_Body_item_slot_object / Left_Backpack_item_slot_object: picking an item up from a member is
   *  already taking it (Take_item_from_character), so his chains may refuse it then. */
  const mayLift = (item: HeldItem) => item.kind === 'pack'
    ? itemAction('take', item.ref.member, itemPacketAt(game, item.ref))
    : item.kind === 'body'
      ? itemAction('unequip', item.member, itemPacketAt(game, { member: item.member, slot: item.slot, body: true }))
      : Promise.resolve(true);
  const lock = side?.kind === 'lock' ? side : undefined;
  const merchant = side?.kind === 'merchant' ? side : undefined;
  let selected = game.party.find(member => member.id === memberId) ?? partyLeader(game)!;
  await loadTextVariables(source).catch(() => undefined);
  const personOf = (who?: PartyMember) => who && {
    name: who.name, sex: who.stats?.sex, race: who.stats?.race, profession: who.stats?.profession,
  };
  const formatText = (raw: string, person: PartyMember = selected, price?: number) => {
    const leader = personOf(partyLeader(game));
    const inv = personOf(person);
    const parsed = parseDialogueText(raw, {
      leader, self: inv, subject: inv, inventory: inv,
      ...(price !== undefined ? { price } : {}),
    });
    return capitalizeCzech(parsed.spans.map(span => span.text).join('').trim());
  };
  // Inventory and merchant system texts; %s, %d.%u and {…} codes are filled in by sys().
  const systemTexts = new Map(await Promise.all([
    15, 16, 17, 18, 19, 20, 21, 51, 52, 53, 54, 55, 56, 62, 66, 71, 72, 73, 131, 132, 184, 186, 191, 192, 193, 515, 516, 531,
    522, 523, 524, 525, 526, 527, 528, 529, 538, 548, 549, 550, 557, 572, 573, 574, 575, 576, 577, 578, 579, 580, 581, 582, 583, 584, 585, 586, 587, 599, 607, 666, 669, 670, 671, 672, 673, 677, 678, 680, 719, 751, 753, 754, 756,
  ]
    .map(async id => [id, await source.systemText(id).catch(() => '')] as const)));
  const sys = (id: number, fallback: string, ...values: (string | number)[]) => {
    let text = systemTexts.get(id) || fallback;
    for (const value of values) text = text.replace(/%l?[sdu]/, String(value));
    const named = typeof values[0] === 'string'
      ? (game.party?.find(other => other.name === values[0]) ?? { ...selected, name: values[0] })
      : selected;
    return formatText(text, named);
  };
  let emptied = false;
  const chestTitle = chest?.aftermath ? sys(548, 'Předměty zanechány vzadu')
    : chest ? await source.systemText(530).catch(() => '') || 'Truhla' : '';
  const pictures = new Map<number, HTMLCanvasElement | undefined>();
  const chestPicture = async (id: number) => {
    if (!pictures.has(id)) {
      const picture = await source.entry('PICTURE', id).then(readPicture).catch(() => undefined);
      const image = picture && { ...picture.image, key: `PICTURE/${id}` };
      if (image) await interfaceHdReady([image.key]);
      pictures.set(id, picture && image && (hdImageCanvas(image, picture.palette) ?? imageCanvas(picture.image, picture.palette)));
    }
    const canvas = pictures.get(id);
    if (!canvas) return;
    return copyCanvas(canvas);
  };
  let held: Held | undefined;
  type Flight = { place: string; icon: number; frames?: number; count?: number; from?: { x: number; y: number }; force?: boolean };
  // INVITEMS.C Move_drag_HDOB_towards_object / DOOR.C Abort_drag_drop_mode: icon glides from cursor into its target slot.
  let pendingFlight: Flight | undefined;
  // The last mouse position over the inventory, so the carried item stays at the pointer between redraws.
  let pointer: { x: number; y: number } | undefined;
  let info = '';
  let mode = 0;
  const languages = await Promise.all(Array.from({ length: 6 }, (_, index) => source.systemText(663 + index).catch(() => '')));
  const art = artCache(source, await source.palette(INVENTORY_PALETTE).catch(() => palette));
  await arrangeBackpacks(source, game);
  let confirmExit: (() => void) | undefined;
  let cancelHeldAction: (() => void) | undefined;
  let lootScroll = 0;
  const scheduleFlight = async (place: string, itemId: number, count?: number, force = false) => {
    if (!pointer) return;
    const data = await source.item(itemId).catch(() => undefined);
    if (!data) return;
    pendingFlight = { place, icon: data.icon, frames: data.iconFrames, count, from: { ...pointer }, force };
  };
  /** Places a detached floating swap packet safely back into its origin, a member's backpack, or the chest. */
  const returnFloating = async (animate = true) => {
    if (held?.kind !== 'floating') return;
    const { packet, origin, returnTo } = held;
    held = undefined;
    const tryOrigin = async (dest: FloatingOrigin | undefined): Promise<string | undefined> => {
      if (!dest) return;
      if (dest.kind === 'body') {
        const who = game.party?.find(other => other.id === dest.member);
        if (who && !who.equipment.some(entry => entry.slot === dest.slot)) {
          try {
            const placed = await placePacketOnBody(source, game, who, packet, dest.slot);
            if (!placed.remainder) return who.id === selected.id ? `body:${placed.slot}` : `member:${who.id}`;
          } catch { /* fall through */ }
        }
      } else if (dest.kind === 'pack') {
        const list = game.events.backpacks?.get(dest.ref.member);
        const slot = list?.[dest.ref.slot];
        if (slot && (!slot.item || !slot.count)) {
          await placePacketInBackpack(source, game, packet, dest.ref);
          return dest.ref.member === selected.id ? `pack:${dest.ref.slot}` : `member:${dest.ref.member}`;
        }
      } else if (dest.kind === 'chest' && chest && !chest.junkpile) {
        const slot = chest.contents.slots[dest.slot];
        if (slot && (!slot.item || !slot.count)) {
          await placePacketInChest(source, chest.contents, packet, dest.slot);
          return `chest:${dest.slot}`;
        }
      }
      return undefined;
    };
    let landed = await tryOrigin(returnTo) ?? await tryOrigin(origin);
    if (!landed) {
      const preferredMember = origin.kind === 'pack' ? origin.ref.member
        : origin.kind === 'body' ? origin.member : selected.id;
      const order = [preferredMember, selected.id, ...(game.party?.map(other => other.id) ?? [])];
      for (const id of new Set(order)) {
        try {
          const placed = await placePacketInMemberBackpack(source, game, packet, id);
          if (!placed.remainder) {
            landed = id === selected.id ? `pack:${placed.slot}` : `member:${id}`;
            break;
          }
          packet.count = placed.remainder.count;
        } catch { /* try next member */ }
      }
    }
    if (!landed && chest && !chest.junkpile) {
      const free = chest.contents.slots.findIndex(slot => !slot.item || !slot.count);
      if (free >= 0) {
        await placePacketInChest(source, chest.contents, packet, free);
        landed = `chest:${free}`;
      }
    }
    if (!landed) {
      storePacket(game.events, packet);
      await arrangeBackpacks(source, game);
    }
    if (animate && landed) await scheduleFlight(landed, packet.item, packet.count);
  };
  /** INVITEMS.C Move_drag_HDOB_towards_object: glides an item icon from the cursor to its target slot (~200 ms)
   *  when the pointer is not already over that slot (or always when `force` is set, e.g. returning a lock key). */
  const flyToSlot = async (layout: HTMLElement, flight: Flight) => {
    const target = layout.querySelector<HTMLElement>(`[data-place="${flight.place}"]`);
    if (!target || !flight.from || !layout.isConnected) return;
    const to = target.getBoundingClientRect();
    if (!flight.force && flight.from.x >= to.left && flight.from.x <= to.right
        && flight.from.y >= to.top && flight.from.y <= to.bottom) return;
    const icon = await art.icon(flight.icon, false, flight.frames ?? 1);
    if (!icon || !layout.isConnected) return;
    const box = layout.getBoundingClientRect();
    const unit = box.width / 360;
    const sprite = node('div', undefined, 'dos-carried dos-flying');
    sprite.append(icon);
    if (flight.count && flight.count > 1) sprite.append(node('span', String(flight.count), 'inv-count'));
    layout.append(sprite);
    const startX = flight.from.x - box.left + CARRY_OFFSET * unit, startY = flight.from.y - box.top + CARRY_OFFSET * unit;
    const endX = to.left - box.left + (to.width - 16 * unit) / 2, endY = to.top - box.top + (to.height - 16 * unit) / 2;
    const hiddenChildren = flight.place.startsWith('member:') ? []
      : [...target.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    for (const child of hiddenChildren) child.style.visibility = 'hidden';
    try {
      await sprite.animate([
        { transform: `translate(${startX}px, ${startY}px)` },
        { transform: `translate(${endX}px, ${endY}px)` },
      ], { duration: flight.force ? 300 : 200, easing: 'ease-out', fill: 'forwards' }).finished;
    } catch {
      // Cancelled if another redraw removed the sprite.
    } finally {
      for (const child of hiddenChildren) child.style.removeProperty('visibility');
      sprite.remove();
    }
  };
  await screen(tr('Inventář', 'Inventory'), async ui => {
    const party = game.party!;
    if (!party.includes(selected)) selected = partyLeader(game)!;
    const member = selected;
    const heldGear = held?.kind === 'body' ? held : undefined;
    // Keep the original slot for cancelling or completing the move. The inventory shows the gear already in hand.
    const withDisplayedEquipment = (other: PartyMember) => heldGear?.member === other.id
      ? { ...other, equipment: other.equipment.filter(packet => packet.slot !== heldGear.slot) }
      : other;
    const ratings = new Map(await Promise.all(party.map(async other => {
      const stats = await effectiveStats(source, withDisplayedEquipment(other));
      if (stats && heldGear?.member === other.id) {
        stats.health.value = Math.min(stats.health.value, stats.health.max);
        stats.magic.value = Math.min(stats.magic.value, stats.magic.max);
      }
      return [other, stats] as const;
    })));
    const stats = ratings.get(member);
    const run = (work: () => Promise<void>) => ui.action(work);
    const owner = (id: number) => party.find(other => other.id === id)!;
    const stock = merchant ? await merchantStock(source, game, merchant.shop) : undefined;
    const notice = (text: string) => requester(ui.dialog, text);
    /** INVITEMS.C / MERCHANT.C Show_moving_item: glides a bought or sold item icon between inventory and merchant. */
    const flyBetween = async (fromSelector: string, toSelector: string, itemId: number, count: number, hideSource = false) => {
      const currentLayout = ui.content.firstElementChild as HTMLElement | null;
      if (!currentLayout?.isConnected) return;
      const fromEl = currentLayout.querySelector<HTMLElement>(fromSelector);
      const toEl = currentLayout.querySelector<HTMLElement>(toSelector);
      if (!fromEl || !toEl) return;
      const data = await source.item(itemId).catch(() => undefined);
      const icon = data ? await art.icon(data.icon, false, data.iconFrames) : undefined;
      if (!icon || !currentLayout.isConnected) return;
      const box = currentLayout.getBoundingClientRect();
      const fromRect = fromEl.getBoundingClientRect(), toRect = toEl.getBoundingClientRect();
      const unit = box.width / 360;
      const sprite = node('div', undefined, 'dos-carried dos-flying');
      sprite.append(icon);
      if (count > 1) sprite.append(node('span', String(count), 'inv-count'));
      currentLayout.append(sprite);
      const startX = fromRect.left - box.left + (fromRect.width - 16 * unit) / 2;
      const startY = fromRect.top - box.top + (fromRect.height - 16 * unit) / 2;
      const endX = toRect.left - box.left + (toRect.width - 16 * unit) / 2;
      const endY = toRect.top - box.top + (toRect.height - 16 * unit) / 2;
      const hiddenChildren = hideSource
        ? [...fromEl.children].filter((child): child is HTMLElement => child instanceof HTMLElement)
        : [];
      for (const child of hiddenChildren) child.style.visibility = 'hidden';
      try {
        await sprite.animate([
          { transform: `translate(${startX}px, ${startY}px)` },
          { transform: `translate(${endX}px, ${endY}px)` },
        ], { duration: 360, easing: 'ease-in-out', fill: 'forwards' }).finished;
      } catch {
        // Cancelled if layout changed.
      } finally {
        for (const child of hiddenChildren) child.style.removeProperty('visibility');
        sprite.remove();
      }
    };

    /** MERCHANT.C PUM_Buy_merchant_item: how many (if more than one), the price requester, then into the backpack. */
    const buyFlow = async (index: number, buyer: PartyMember, target?: number) => {
      const packet = stock?.[index];
      if (!merchant || !packet?.item) return;
      const item = await source.item(packet.item);
      const price = merchantPrice(item.price, merchant.rate);
      const gold = partyTotal(game, 'gold');
      if (price > gold) return void await notice(sys(578, 'Toto je příliš drahé!'));
      const room = await backpackRoom(source, game, buyer.id, { ...packet, count: 1 });
      if (!room) return void await notice(sys(580, '%s nemá dostatek místa!', buyer.name));
      const available = packet.count === 255 ? 99 : packet.count;
      const max = Math.min(available, Math.floor(gold / price), room);
      const quantity = available > 1
        ? await requester(ui.dialog, sys(575, 'Kolik předmětů koupit?'), { no: CANCEL, number: { max, icon: await art.icon(item.icon, false, item.iconFrames) } })
        : 1;
      if (!quantity) return;
      const total = quantity * price;
      // PLACES.C Place_buy_requester: the merchant's own text with {PRIC} and maybe its own button texts, else text 557.
      const own = merchant.prompt === undefined ? undefined : buyRequesterText(merchant.prompt, total);
      const rawPrompt = (own?.question ?? (systemTexts.get(557) || '"Bude to %d.%u mincí. Chceš to koupit?"'))
        .replace(/%d|%u/, String(Math.floor(total / 10))).replace(/%d|%u/, String(total % 10));
      const prompt = formatText(rawPrompt, buyer, total);
      const buttons = own?.buttons
        ? { yes: formatText(own.buttons.yes, buyer, total), no: formatText(own.buttons.no, buyer, total) }
        : YES_NO;
      if (!await requester(ui.dialog, prompt, buttons)) return;
      const emptiesShelf = packet.count !== 255 && quantity >= packet.count;
      await buyInto(source, game, merchant.shop, merchant.rate, index, quantity, buyer.id, target);
      merchant.traded = true;
      const buyDest = target !== undefined && buyer.id === member.id ? `[data-place="pack:${target}"]` : `[data-place="member:${buyer.id}"]`;
      await flyBetween(`[data-place="shop:${index}"]`, buyDest, packet.item, quantity, emptiesShelf);
      await ui.redraw();
      await notice(merchant.bought === undefined ? sys(576, 'Předměty byly koupeny.') : formatText(withPrice(merchant.bought, total), buyer, total));
    };
    /** INVITEMS.C PUM_Sell_item: how many (unless part of a stack is already in hand), the merchant's offer, then the gold. */
    const sellFlow = async (ref: ItemLocation, count?: number) => {
      const packet = itemPacketAt(game, ref);
      if (!merchant || !stock || !packet?.item) return;
      const item = await source.item(packet.item);
      const price = merchantPrice(item.price, merchant.rate, true);
      if (item.flags & 2) return void await notice(sys(193, 'Toto je důležitý předmět!'));
      if ((packet.flags ?? 0) & 2) return void await notice(sys(751, 'Poškozený předmět nelze prodat.'));
      const max = Math.min(packet.count, merchantSaleRoom(stock, packet, item.stackable));
      if (!max) return void await notice(sys(581, 'Kupec nemá dostatek skladovacích prostor!'));
      if (price <= 1) return void await notice(sys(587, 'Toto je zbytečný předmět.'));
      const quantity = count ? Math.min(count, max) : packet.count > 1
        ? await requester(ui.dialog, sys(582, 'Kolik předmětů prodat?'), { no: CANCEL, number: { max, icon: await art.icon(item.icon, false, item.iconFrames) } })
        : 1;
      if (!quantity) return;
      const total = quantity * price;
      if (!await requester(ui.dialog, sys(584, '"Dám ti za to %d.%u mincí. Chceš to prodat?"', Math.floor(total / 10), total % 10),
        YES_NO)) return;
      // INVITEMS.C PUM_Sell_inventory_item takes the items from the member first.
      if (!await itemAction(ref.body ? 'unequip' : 'take', ref.member, packet)) return;
      const soldItem = packet.item;
      const emptiesSlot = quantity >= packet.count;
      try {
        if (ref.body) await sell(source, game, merchant.shop, merchant.rate, { ...packet, count: quantity }, ref);
        else await sellFromBackpack(source, game, merchant.shop, merchant.rate, ref, quantity);
      } catch (error) {
        // Not by the error's text: of sell()'s refusals left here, only a cursed item comes before a full merchant.
        const full = !((packet.flags ?? 0) & 4) && merchantSaleRoom(await merchantStock(source, game, merchant.shop), packet, item.stackable) < quantity;
        return void await notice(full ? sys(581, 'Kupec nemá dostatek skladovacích prostor!') : String(error instanceof Error ? error.message : error));
      }
      merchant.traded = true;
      const sellFrom = ref.member === member.id
        ? `[data-place="${ref.body ? 'body' : 'pack'}:${ref.slot}"]`
        : `[data-place="member:${ref.member}"]`;
      await flyBetween(sellFrom, '.dos-merchant-list', soldItem, quantity, emptiesSlot);
      await ui.redraw();
      await notice(sys(583, 'Předměty byly prodány.'));
    };
    /** INVITEMS.C: picking up a stack asks how many to take (at least one); undefined when cancelled. */
    const pickCount = async (packet: ItemPacket, wholeStack: boolean) => {
      if (wholeStack || packet.count <= 1) return packet.count;
      const item = await source.item(packet.item);
      return requester(ui.dialog, sys(66, 'Jak mnoho předmětů vzít?'),
        { no: CANCEL, number: { max: packet.count, icon: await art.icon(item.icon, false, item.iconFrames) } });
    };
    const partOf = (packet: ItemPacket, count: number) => count < packet.count ? count : undefined;
    let pendingStack: { slot: HTMLButtonElement; timer: number } | undefined;
    const cancelStackClick = () => {
      window.clearTimeout(pendingStack?.timer);
      pendingStack = undefined;
    };
    const onStackClick = (slot: HTMLButtonElement, stack: boolean,
      action: (wholeStack: boolean) => Promise<void>) => {
      slot.onclick = event => {
        const sameSlot = pendingStack?.slot === slot;
        cancelStackClick();
        if (held || !stack || event.detail === 0) {
          run(() => action(false));
        } else if (sameSlot && event.detail >= 2) {
          run(() => action(true));
        } else {
          // Give the second click a chance before the quantity dialog takes focus.
          pendingStack = { slot, timer: window.setTimeout(() => {
            pendingStack = undefined;
            if (ui.dialog.open && slot.isConnected && !held) run(() => action(false));
          }, STACK_DOUBLE_CLICK_MS) };
        }
      };
    };

    // CONTROL.C Help_line_object: details of the highlighted inventory element.
    const help = at(node('p', '', 'dos-help'), 180, 196, 180, 11);
    help.setAttribute('aria-live', 'polite');
    const hint = (target: HTMLElement, line: string, warning = false) => {
      if (line && !target.title) target.title = line;
      target.onpointerenter = target.onfocus = () => { help.textContent = line; help.toggleAttribute('data-warning', warning); };
      target.onpointerleave = target.onblur = () => { help.textContent = ''; help.removeAttribute('data-warning'); };
    };
    const itemHint = async (slot: HTMLButtonElement, packet: ItemPacket | undefined, emptyLabel?: string) => {
      if (packet?.item && packet.count) hint(slot, (await source.item(packet.item)).name);
      else if (emptyLabel) hint(slot, emptyLabel);
    };
    const itemMenu = (event: MouseEvent, title: string, items: MenuItem[]) =>
      contextMenu(event.clientX, event.clientY, title, items, { dos: true, explain(reason) {
        help.textContent = reason ?? '';
        help.toggleAttribute('data-warning', Boolean(reason));
      } });
    const cannotDrop = (item: Item, packet: ItemPacket) => item.flags & 2 ? sys(193, 'Toto je důležitý předmět!')
      : (packet.flags ?? 0) & 4 ? tr('Prokletý předmět nelze zahodit.', 'A cursed item cannot be thrown away.') : undefined;
    const askDiscard = async (item: Item, packet: ItemPacket) => {
      const count = packet.count > 1 ? await requester(ui.dialog, sys(192, 'Kolik předmětů zahodit?'), {
        no: CANCEL, number: { max: packet.count, icon: await art.icon(item.icon, false, item.iconFrames) },
      }) : 1;
      if (count && await requester(ui.dialog, sys(count > 1 ? 531 : 62, 'Opravdu zahodit?'), YES_NO)) return count;
    };
    /** INVITEMS.C uses one menu for body slots and the backpack. */
    const inventoryMenu = async (event: MouseEvent, packet: ItemPacket, ref: ItemLocation) => {
      const item = await source.item(packet.item);
      const broken = (packet.flags ?? 0) & 2 ? sys(191, 'Předmět je zničený!') : undefined;
      const specialMask = item.specialIndex < 16 ? 1 << item.specialIndex : 0;
      const items: MenuItem[] = [
        { value: 'drop', label: sys(15, 'Zahodit'), blocked: cannotDrop(item, packet) },
        { value: 'examine', label: sys(17, 'Prozkoumat') },
      ];
      if (item.type === SPELL_SCROLL && !inCombat) {
        items.push({ value: 'learn', label: sys(16, 'Naučit se kouzlo'), blocked: broken });
      }
      if (item.type === DRINK && actions) {
        items.push({ value: 'drink', label: sys(18, 'Vypít'), blocked: broken });
      }
      if (item.spell && actions) {
        const spell = await source.spell(item.spell);
        const blocked = broken ?? (!packet.charges ? sys(184, 'Předmět nemá žádné náboje.')
          : !(spell.contexts & (1 << actions.area)) ? sys(186, 'Kouzlo tady nelze vyvolat.') : undefined);
        items.push({ value: 'cast', label: sys(19, 'Vyvolat kouzlo'), blocked, tone: blocked ? 'gold' : undefined });
      }
      if (item.type === DOCUMENT && actions) {
        items.push({ value: 'read', label: sys(20, 'Číst'), blocked: broken });
      }
      if (item.type === SPECIAL_ITEM && specialMask && !inCombat) {
        const already = (game.events.specialItems ?? 0) & specialMask;
        items.push({ value: 'activate', label: sys(131, 'Vyvolat'), blocked: broken
          ?? (already ? sys(132, 'Tento předmět už byl aktivován.') : undefined) });
      }
      if (merchant && stock && !merchant.spellMerchant) {
        const blocked = cannotDrop(item, packet)
          ?? (broken ? sys(751, 'Poškozený předmět nelze prodat.')
            : !merchantSaleRoom(stock, packet, item.stackable) ? sys(581, 'Kupec nemá dostatek skladovacích prostor!')
            : merchantPrice(item.price, merchant.rate, true) <= 1 ? sys(587, 'Toto je zbytečný předmět.') : undefined);
        items.push({ value: 'sell', label: sys(574, 'Prodat'), blocked });
      }
      if (![SPELL_SCROLL, DRINK, DOCUMENT, SPECIAL_ITEM].includes(item.type) && actions
        && await readItemUse(source, packet.item, item.type)) {
        items.push({ value: 'use', label: sys(607, 'Použít') });
      }

      const choice = await itemMenu(event, item.name, items);
      if (!choice) return;
      run(async () => {
        held = undefined;
        switch (choice) {
          case 'drop': {
            const count = await askDiscard(item, packet);
            if (!count) break;
            // INVITEMS.C Drop_items takes the items from the member first.
            if (!await itemAction(ref.body ? 'unequip' : 'take', ref.member, packet)) break;
            await discardItem(source, game, ref, count);
            info = tr(`Zahozeno: ${item.name}.`, `Thrown away: ${item.name}.`);
            break;
          }
          case 'examine': await examineItem(ui.dialog, art, item, packet); break;
          case 'learn': {
            const school = item.spell ? 1 << spellClass(item.spell) : 0;
            const learner = [...party].reverse().find(actor => actor.stats && !(actor.stats.conditions & 1)
              && ((actor.stats.schools ?? 0) & school));
            const result = learner ? await learnFromScroll(source, game, ref, learner.id) : item.spell ? 187 : 93;
            await notice(await scrollText(source, result, learner?.name ?? member.name));
            break;
          }
          case 'cast': await actions?.cast(member, ref); break;
          case 'drink': {
            const drinker = await selectPotionDrinker(ui.dialog, art, party, sys(719, 'Kdo to má vypít?'));
            if (drinker) await actions?.use(member, ref, drinker);
            break;
          }
          case 'read':
          case 'use': await actions?.use(member, ref); break;
          case 'sell': await sellFlow(ref); break;
          case 'activate':
            await changePacket(source, game, ref, packet.count > 1 ? { ...packet, count: packet.count - 1 } : undefined);
            game.events.specialItems = (game.events.specialItems ?? 0) | specialMask;
            await notice(sys(753 + item.specialIndex, `${item.name}: aktivováno.`));
            break;
        }
      });
    };
    const placeResource = (current: HeldResource, target: ResourceBalance) => {
      if (current.origin === target) {
        held = undefined;
        info = '';
        return;
      }
      const amount = transferResource(current.origin, target, current.key, current.count);
      const remaining = current.count - amount;
      held = remaining ? { ...current, count: remaining } : undefined;
      const label = current.key === 'gold' ? goldLabel(amount) : tr(`${amount} zásob`, `${amount} ration${amount === 1 ? '' : 's'}`);
      info = amount ? tr(`Předáno: ${label}.`, `Given: ${label}.`) : tr('Na toto místo se už nic nevejde.', 'There is no room for it here.');
    };
    const resourceButton = (target: ResourceBalance, resource: typeof RESOURCES[number], label: string) => {
      const { key, symbol } = resource;
      const current = held?.kind === 'resource' && held.key === key && held.origin === target ? held : undefined;
      const value = resourceValue(key, target[key] - (current?.count ?? 0));
      const slot = button('', () => undefined, 'dos-indicator dos-resource');
      // Double click takes the whole amount, like a double click on an item stack.
      onStackClick(slot, !chest && target[key] > 1, async whole => {
        if (held) {
          if (held.kind === 'resource' && held.key === key) placeResource(held, target);
          return;
        }
        if (!target[key]) return;
        const count = chest || whole ? target[key] : await requester(ui.dialog, sys(resource.prompt, resource.question), {
          no: CANCEL, number: { max: target[key], tenths: key === 'gold', icon: art.symbol(symbol) },
        });
        if (!count) return;
        held = { kind: 'resource', origin: target, key, count };
        info = `${resource.label}: ${resourceValue(key, count)}`;
      });
      const resourceName = sys(key === 'gold' ? 51 : 53, resource.label);
      const helpText = `${resourceName}: ${value}`;
      slot.title = `${label}: ${value}`;
      slot.setAttribute('aria-label', label);
      slot.setAttribute('aria-description', value);
      hint(slot, helpText);
      slot.append(art.symbol(symbol), node('span', value));
      return slot;
    };
    const drops = new Map<HTMLElement, { place(item: HeldItem): Promise<void>; accepts(item: HeldItem): boolean }>();
    const targetAt = (event: PointerEvent) => {
      for (let current = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null; current; current = current.parentElement) {
        if (drops.has(current)) return current;
      }
      return undefined;
    };
    const dragPreview = node('div', undefined, 'dos-carried dos-drag-preview');
    dragPreview.hidden = true;
    dragPreview.setAttribute('aria-hidden', 'true');

    const dragSource = (button: HTMLButtonElement, item: HeldItem) => {
      let start: { id: number; x: number; y: number } | undefined;
      let dragging = false;
      let suppressClick = false;
      let highlight: HTMLElement | undefined;
      button.dataset.dragSource = '';

      const clear = () => {
        if (dragging) {
          dragPreview.hidden = true;
          dragPreview.replaceChildren();
        }
        button.removeAttribute('data-dragging');
        highlight?.removeAttribute('data-drop-target');
        highlight = undefined;
        start = undefined;
        dragging = false;
      };
      button.onpointerdown = event => {
        if (event.button !== 0 || event.pointerType !== 'mouse' || held?.kind === 'resource') return;
        start = { id: event.pointerId, x: event.clientX, y: event.clientY };
        button.setPointerCapture(event.pointerId);
      };
      button.onpointermove = event => {
        if (!start || start.id !== event.pointerId) return;
        if (!dragging) {
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
          cancelStackClick();
          dragging = true;
          const icon = button.querySelector('canvas');
          const count = button.querySelector('.inv-count');
          if (!held && icon && count) {
            const frames = animatedIconFrames.get(icon);
            const copy = frames ? animateIconCanvas(frames) : copyCanvas(icon);
            dragPreview.replaceChildren(copy, count.cloneNode(true));
            dragPreview.hidden = false;
          }
        }
        button.dataset.dragging = '';
        const target = targetAt(event);
        const next = target && target !== button && drops.get(target)?.accepts(item) ? target : undefined;
        if (highlight === next) return;
        highlight?.removeAttribute('data-drop-target');
        highlight = next;
        highlight?.setAttribute('data-drop-target', '');
      };
      button.onpointerup = event => {
        if (!start || start.id !== event.pointerId) return;
        const target = dragging ? targetAt(event) : undefined;
        const drop = target && target !== button ? drops.get(target) : undefined;
        if (dragging) {
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 0);
        }
        clear();
        if (drop?.accepts(item)) run(async () => {
          if (!await mayLift(item)) return;
          held = undefined;
          await drop.place(item);
        });
      };
      button.onpointercancel = button.onlostpointercapture = clear;
      button.addEventListener('click', event => {
        if (suppressClick) event.stopImmediatePropagation();
      }, true);
    };
    const dropTarget = (button: HTMLElement, place: (item: HeldItem) => Promise<void>,
      accepts: (item: HeldItem) => boolean = () => true) => { drops.set(button, { place, accepts }); };

    const originOf = (current: HeldItem): FloatingOrigin | undefined =>
      current.kind === 'pack' ? { kind: 'pack', ref: current.ref }
        : current.kind === 'body' ? { kind: 'body', member: current.member, slot: current.slot }
        : current.kind === 'chest' ? { kind: 'chest', slot: current.slot }
        : current.kind === 'floating' ? current.returnTo ?? current.origin : undefined;

    /** Lifts `current` into a detached packet with rollback (for DOS swap-in-hand transfers). */
    const detachHeld = async (current: HeldItem) => {
      if (current.kind === 'floating') {
        const snapshot = current;
        return {
          packet: { ...current.packet },
          returnTo: current.returnTo,
          restore: async () => { held = snapshot; },
        };
      }
      if (current.kind === 'pack') {
        const lifted = await liftItemPacket(source, game, current);
        const remaining = game.events.backpacks?.get(current.ref.member)?.[current.ref.slot];
        return { ...lifted, returnTo: !remaining?.item ? ({ kind: 'pack', ref: current.ref } as FloatingOrigin) : undefined };
      }
      if (current.kind === 'body') {
        const lifted = await liftItemPacket(source, game, current);
        return { ...lifted, returnTo: { kind: 'body', member: current.member, slot: current.slot } as FloatingOrigin };
      }
      if (current.kind === 'chest' && chest) {
        const lifted = await liftItemPacket(source, game, { kind: 'chest', chest: chest.contents, slot: current.slot, count: current.count });
        const remaining = chest.contents.slots[current.slot];
        return { ...lifted, returnTo: !chest.junkpile && !remaining?.item ? ({ kind: 'chest', slot: current.slot } as FloatingOrigin) : undefined };
      }
      throw new Error(tr('Předmět nelze přesunout.', 'This item cannot be moved.'));
    };

    const cancelHeld = async () => {
      if (!held) return;
      const current = held;
      if (current.kind === 'floating') {
        await returnFloating(true);
        return;
      }
      held = undefined;
      if (current.kind === 'pack') {
        const pkt = itemPacketAt(game, current.ref);
        if (pkt?.item) await scheduleFlight(current.ref.member === member.id ? `pack:${current.ref.slot}` : `member:${current.ref.member}`,
          pkt.item, current.count ?? pkt.count);
      } else if (current.kind === 'body') {
        const pkt = itemPacketAt(game, { member: current.member, slot: current.slot, body: true });
        if (pkt?.item) await scheduleFlight(current.member === member.id ? `body:${current.slot}` : `member:${current.member}`,
          pkt.item, pkt.count);
      } else if (current.kind === 'chest' && chest) {
        const pkt = chest.contents.slots[current.slot];
        if (pkt?.item) await scheduleFlight(`chest:${current.slot}`, pkt.item, current.count ?? pkt.count);
      }
    };
    cancelHeldAction = () => run(cancelHeld);

    const moveToMember = async (current: Held | undefined, other: PartyMember) => {
      if (current?.kind === 'resource') return placeResource(current, other);
      if (!current) { selected = other; return; }
      if (current.kind === 'shop') {
        held = undefined;
        await buyFlow(current.slot, other);
        return;
      }
      if (current.kind === 'pack' && current.ref.member === other.id) {
        await cancelHeld();
        return;
      }
      const sourceOrigin = originOf(current);
      const transfer = async () => {
        const lifted = await detachHeld(current);
        try {
          const result = await placePacketInMemberBackpack(source, game, lifted.packet, other.id);
          await arrangeBackpacks(source, game);
          await scheduleFlight(other.id === member.id ? `pack:${result.slot}` : `member:${other.id}`, lifted.packet.item, result.placed);
          held = result.remainder && sourceOrigin
            ? { kind: 'floating', packet: result.remainder, origin: sourceOrigin, returnTo: lifted.returnTo }
            : undefined;
          info = current.kind === 'chest' ? tr(`Vzato do batohu: ${other.name}.`, `Taken into ${other.name}'s backpack.`)
            : current.kind === 'body' ? tr(`Uloženo do batohu: ${other.name}.`, `Put into ${other.name}'s backpack.`)
            : tr(`Předáno: ${other.name}.`, `Given to ${other.name}.`);
        } catch (error) {
          await lifted.restore();
          throw error;
        }
      };
      if (current.kind === 'chest' && chest) {
        held = undefined;
        await chestMove('take', chest.contents.slots[current.slot].item, transfer);
      } else {
        held = undefined;
        await transfer();
      }
    };
    const people = await memberRow(art, party, member, partyLeader(game), ratings, other => run(() => moveToMember(held, other)), (entry, other) => {
      entry.dataset.place = `member:${other.id}`;
      const acceptsItem = (item: HeldItem) => item.kind !== 'pack' || item.ref.member !== other.id;
      dropTarget(entry, item => moveToMember(item, other), acceptsItem);
      entry.toggleAttribute('data-item-recipient', Boolean(held && held.kind !== 'resource' && acceptsItem(held)));
      entry.title = other.name;
      hint(entry, other.name);
      onMenu(entry, async event => {
        const down = Boolean((other.stats?.conditions ?? 0) & 0x211);
        const magical = Boolean(other.stats?.spells && Object.keys(other.stats.spells).length);
        const items: MenuItem[] = [
          { value: 'profile', label: tr('Obrazovka charakteru', 'Character screen') },
        ];
        if (!inCombat) items.push({ value: 'magic', label: tr('Použít magii', 'Use magic'), disabled: !magical || down || !actions },
          { value: 'leader', label: tr('Udělat vůdcem', 'Make leader'), disabled: partyLeader(game) === other || down });
        const choice = await contextMenu(event.clientX, event.clientY, other.name, items);
        if (choice) run(async () => {
          await returnFloating(false);
          held = undefined;
          if (choice === 'profile') selected = other;
          if (choice === 'magic') await actions?.cast(other);
          if (choice === 'leader') setPartyLeader(game, other);
        });
      });
    });

    const profile = at(node('section', undefined, 'dos-profile'), 0, 0, 135, 192);
    profile.setAttribute('aria-label', MODES[mode]);
    // INVLEFT.C: three 14 × 13 radio buttons (gap 3) right-aligned with the stats box (4 + 127 = 131), clear of the divider.
    const modes = at(node('div', undefined, 'dos-modes'), 83, 175, 48, 13);
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', tr('Režim informací', 'Information mode'));
    ROMAN.forEach((label, index) => {
      const tab = button(label, () => run(async () => { mode = index; }), 'dos-control');
      const modeTip = sys(54 + index, MODES[index]);
      tab.title = modeTip;
      tab.setAttribute('aria-label', modeTip);
      tab.setAttribute('aria-pressed', String(index === mode));
      hint(tab, modeTip);
      modes.append(tab);
    });
    if (mode === 0) {
      const portrait = stats?.portrait ? await art.portrait(stats.portrait, true) : undefined;
      if (portrait) profile.append(at(portrait, 0, 22, 136, 148));
      const description = stats
        ? tr(`${member.name} (${stats.sex ? '♀' : '♂'}), ${stats.attributes[8]?.value ?? '?'} let ${stats.sex ? 'stará' : 'starý'}, ${RACES[stats.race] ?? ''}, ${PROFESSIONS[stats.profession] ?? ''}, úroveň ${stats.level}.`,
          `${member.name} (${stats.sex ? '♀' : '♂'}), ${stats.attributes[8]?.value ?? '?'} years old, ${RACES[stats.race] ?? ''}, ${PROFESSIONS[stats.profession] ?? ''}, level ${stats.level}.`)
        : member.name;
      profile.append(at(node('p', description, 'dos-summary'), 4, 4, 127, 43));
      if (stats) {
        const current = ({ value, max }: Rating) => `${value}/${max}`;
        const vitals = readouts([
          [tr('Životní body', 'Life points'), current(stats.health)], [tr('Magické body', 'Spell points'), stats.magic.max ? current(stats.magic) : undefined],
          [tr('Zkušenostní body', 'Experience points'), stats.experience], [tr('Výcvikové body', 'Training points'), stats.training],
        ]);
        vitals.classList.add('dos-summary-stats');
        profile.append(at(vitals, 4, 127, 127, 43));
      }
    } else if (mode === 1 && stats) {
      profile.append(at(caption(tr('Vlastnosti', 'Attributes')), 4, 0, 127), at(valueBars(stats.attributes.slice(0, 8), ATTRIBUTES, ATTR_SHORT, hint), 9, 11, 122),
        at(caption(tr('Dovednosti', 'Skills')), 4, 92, 127), at(valueBars(stats.skills, SKILLS, SKILL_SHORT, hint), 9, 103, 122));
    } else if (mode === 2) {
      const conditions = node('ul', undefined, 'dos-two-columns dos-conditions');
      const speech = node('ul', undefined, 'dos-two-columns');
      if (stats) {
        CONDITIONS.forEach((label, index) => {
          if (stats.conditions & (1 << index)) {
            const entry = node('li', label);
            entry.style.gridArea = `${Math.floor(index / 2) + 1} / ${index % 2 + 1}`;
            conditions.append(entry);
          }
        });
        languages.forEach((label, index) => {
          if (label && (stats.languages ?? 0) & (1 << index)) speech.append(node('li', label));
        });
      }
      // INVLEFT.C Draw_InvLeft3_object: a row of 10 points per temporary spell type, empty while it is off; the name
      // (texts 670–672) at x 4 and text 673 „%d%% (%u hodin)“ at x 64. Get_member_temporary_spell_duration returns
      // the strength, so the released game shows the strength in both places, as the DOS screenshots do.
      const spells = node('ul', undefined, 'dos-temp-spells');
      for (const { type, strength } of game.temporarySpells?.get(member.id) ?? []) {
        const entry = node('li');
        entry.style.gridRow = String(type + 1);
        entry.append(node('span', sys(670 + type, ['Útok', 'Ochrana', 'Protimagie'][type] ?? '')),
          node('span', sys(673, '%d%% (%u hodin)', strength, strength).replace(/%%/g, '%')));
        spells.append(entry);
      }
      profile.append(at(caption(tr('Podmínky', 'Conditions')), 4, 0, 127), at(conditions, 4, 11, 127),
        at(caption(tr('Jazyky', 'Languages')), 4, 72, 127), at(speech, 4, 82, 127),
        at(caption(sys(669, 'Dočasná kouzla')), 4, 104, 127), at(spells, 4, 114, 127, 30));
      if (!inCombat) {
        const formationButton = button(tr('Bojové pozice', 'Combat positions'), () => run(() => editFormation(ui.dialog, art, game)), 'dos-control');
        hint(formationButton, sys(666, tr('Změnit bojové pozice', 'Change combat positions')));
        profile.append(at(formationButton, 4, 159, 127, 13));
      }
    }
    profile.append(modes);

    const body = node('section', undefined, 'dos-body');
    // INVITEMS.C Drop_on_body_item: accepts backpack, chest/loot, body, or swapped floating items; displaced gear stays in hand.
    const placeOnBody = async (current: HeldItem, part?: number) => {
      if (current.kind === 'body' && current.member === member.id && part === current.slot) return;
      const sourceOrigin = originOf(current);
      const incomingPreview = current.kind === 'floating' ? current.packet
        : current.kind === 'pack' ? itemPacketAt(game, current.ref)
        : current.kind === 'body' ? itemPacketAt(game, { member: current.member, slot: current.slot, body: true })
        : current.kind === 'chest' && chest ? chest.contents.slots[current.slot] : undefined;
      if (!incomingPreview?.item) return;
      const equipNow = async () => {
        const lifted = await detachHeld(current);
        try {
          const result = await placePacketOnBody(source, game, member, lifted.packet, part);
          await arrangeBackpacks(source, game);
          await scheduleFlight(`body:${result.slot}`, lifted.packet.item, result.placed);
          if (result.displaced) {
            held = { kind: 'floating', packet: result.displaced, origin: { kind: 'body', member: member.id, slot: result.slot }, returnTo: lifted.returnTo };
            info = describe(await source.item(result.displaced.item), result.displaced);
          } else if (result.remainder && sourceOrigin) {
            held = { kind: 'floating', packet: result.remainder, origin: sourceOrigin, returnTo: lifted.returnTo };
            info = tr('Předmět nasazen.', 'Item equipped.');
          } else {
            held = undefined;
            info = tr('Předmět nasazen.', 'Item equipped.');
          }
        } catch (error) {
          await lifted.restore();
          throw error;
        }
      };
      if (current.kind === 'chest' && chest) {
        await chestMove('take', incomingPreview.item, async () => {
          await itemAction('equip', member.id, incomingPreview, equipNow);
        });
      } else {
        await itemAction('equip', member.id, incomingPreview, equipNow);
      }
    };
    const acceptsOnBody = (current: HeldItem) =>
      current.kind === 'pack' || current.kind === 'chest' || current.kind === 'body' || current.kind === 'floating';
    const figure = await art.body(stats?.bodyPicture || member.id);
    if (figure) body.append(at(figure, 145, 9, shownSize(figure).width, shownSize(figure).height));
    const bodyZone = at(node('div', undefined, 'dos-body-drop'), 145, 10, 128, 169);
    dropTarget(bodyZone, current => placeOnBody(current), current => acceptsOnBody(current)
      && !(current.kind === 'body' && current.member === member.id));
    bodyZone.onclick = () => {
      if (!held || held.kind === 'resource') return;
      const current = held;
      if (current.kind === 'shop') {
        info = tr('Zboží nejdřív kup do batohu.', 'Buy the goods into the backpack first.');
        return;
      }
      if (current.kind === 'body' && current.member === member.id) { held = undefined; return; }
      run(async () => { held = undefined; await placeOnBody(current); });
    };
    body.append(at(caption(member.name), 161, 0, 92), bodyZone, at(node('div', undefined, 'dos-body-border'), 145, 10, 128, 169));
    const gear = node('div');
    gear.setAttribute('role', 'group');
    gear.setAttribute('aria-label', tr('Výbava', 'Equipment'));
    for (let part = 0; part < BODY.length; part++) {
      if (part === 2 && stats?.race !== 1) continue;
      const packet = member.equipment.find(entry => entry.slot === part);
      const slot = await itemButton(source, art, packet, BODY[part]);
      const [x, y] = (BODY_POSITIONS[member.id - 1] ?? BODY_POSITIONS[7])[part];
      at(slot, x, y, 18, 18);
      slot.classList.add('dos-gear-slot');
      slot.dataset.place = `body:${part}`;
      slot.toggleAttribute('data-held', held?.kind === 'body' && held.member === member.id && held.slot === part);
      if (packet) dragSource(slot, { kind: 'body', member: member.id, slot: part });
      await itemHint(slot, packet, BODY[part]);
      dropTarget(slot, current => placeOnBody(current, part), current => acceptsOnBody(current)
        && !(current.kind === 'body' && current.member === member.id && current.slot === part));
      slot.onclick = event => {
        event.stopPropagation();
        run(async () => {
          if (held?.kind === 'resource') return;
          const current = held;
          if (current?.kind === 'shop') {
            info = tr('Zboží nejdřív kup do batohu.', 'Buy the goods into the backpack first.');
          } else if (current && acceptsOnBody(current)
            && !(current.kind === 'body' && current.member === member.id && current.slot === part)) {
            held = undefined;
            await placeOnBody(current, part);
          } else if (packet && !(current?.kind === 'body' && current.member === member.id && current.slot === part)) {
            if ((packet.flags ?? 0) & 4) throw new Error(tr('Prokletý předmět nelze sundat.', 'A cursed item cannot be unequipped.'));
            held = undefined;
            if (!await itemAction('unequip', member.id, packet)) return;
            held = { kind: 'body', member: member.id, slot: part };
            info = describe(await source.item(packet.item), packet);
          } else held = undefined;
        });
      };
      if (packet) onMenu(slot, event => inventoryMenu(event, packet, { member: member.id, slot: part, body: true }));
      gear.append(slot);
    }
    body.append(gear);

    const pack = at(node('section', undefined, 'dos-pack'), 280, 11, 70, 128);
    pack.setAttribute('role', 'group');
    pack.setAttribute('aria-label', `${tr('Batoh', 'Backpack')}: ${member.name}`);
    const slots = game.events.backpacks?.get(member.id) ?? [];
    for (let index = 0; index < 24; index++) {
      const packet = slots[index];
      const ref = { member: member.id, slot: index };
      const own = held?.kind === 'pack' && held.ref.member === member.id && held.ref.slot === index ? held : undefined;
      // Part of the stack in hand leaves the rest showing in its slot.
      const slot = await itemButton(source, art, own?.count && packet ? { ...packet, count: packet.count - own.count } : packet,
        `${tr('Batoh', 'Backpack')} ${index + 1}`);
      slot.toggleAttribute('data-held', Boolean(own));
      slot.toggleAttribute('data-partial', Boolean(own?.count));
      slot.dataset.place = `pack:${index}`;
      if (packet?.item) dragSource(slot, { kind: 'pack', ref });
      await itemHint(slot, packet);
      const moveToSlot = async (current: HeldItem) => {
        if (current.kind === 'shop') {
          await buyFlow(current.slot, member, index);
          return;
        }
        if (current.kind === 'pack' && current.ref.member === ref.member && current.ref.slot === index) {
          await cancelHeld();
          return;
        }
        const sourceOrigin = originOf(current);
        const placeHere = async () => {
          const targetPacket = itemPacketAt(game, ref);
          const lifted = await detachHeld(current);
          try {
            const stackable = (await source.item(lifted.packet.item)).stackable;
            const willSwap = Boolean(targetPacket?.item && !(stackable && targetPacket.item === lifted.packet.item && targetPacket.count < STACK_LIMIT));
            if (willSwap && !await itemAction('take', member.id, targetPacket)) {
              await lifted.restore();
              return;
            }
            const result = await placePacketInBackpack(source, game, lifted.packet, ref);
            await arrangeBackpacks(source, game);
            await scheduleFlight(`pack:${index}`, lifted.packet.item, result.placed);
            if (result.displaced) {
              held = { kind: 'floating', packet: result.displaced, origin: { kind: 'pack', ref }, returnTo: lifted.returnTo };
              info = describe(await source.item(result.displaced.item), result.displaced);
            } else if (result.remainder && sourceOrigin) {
              held = { kind: 'floating', packet: result.remainder, origin: sourceOrigin, returnTo: lifted.returnTo };
            } else {
              held = undefined;
            }
          } catch (error) {
            await lifted.restore();
            throw error;
          }
        };
        if (current.kind === 'chest' && chest) {
          await chestMove('take', chest.contents.slots[current.slot].item, placeHere);
        } else {
          await placeHere();
        }
      };
      dropTarget(slot, moveToSlot);
      onStackClick(slot, Boolean(packet?.item && packet.count > 1), async wholeStack => {
        if (held?.kind === 'resource') return;
        const current = held;
        held = undefined;
        if (current) await moveToSlot(current);
        else if (packet?.item) {
          const count = await pickCount(packet, wholeStack);
          if (!count) return;
          if (!await itemAction('take', member.id, packet)) return;
          held = { kind: 'pack', ref, count: partOf(packet, count) };
          info = describe(await source.item(packet.item), packet);
        }
      });
      if (packet?.item) onMenu(slot, event => inventoryMenu(event, packet, ref));
      pack.append(slot);
    }

    /** DOOR.C Lock object: Drop_Lock_object tries the dropped key or lockpick, PUM_Pick_lock picks with the active
     *  member's lock-picking skill. Messages stay in the notice line; an opened lock or a sprung trap ends the screen. */
    const settle = (result: NonNullable<LockScreen['result']>, message: string) => {
      if (!lock) return;
      lock.result = result;
      lock.message = message;
      info = message;
    };
    const dropOnLock = async (item: HeldItem) => {
      if (!lock || (item.kind !== 'pack' && item.kind !== 'body' && item.kind !== 'floating')) return;
      const location: ItemLocation | undefined = item.kind === 'pack' ? item.ref
        : item.kind === 'body' ? { member: item.member, slot: item.slot, body: true } : undefined;
      const packet = item.kind === 'floating' ? item.packet : itemPacketAt(game, location!);
      if (!packet?.item || !packet.count) return;
      lock.sound?.(104);
      const data = await source.item(packet.item);
      const useUp = async () => {
        const left = packet.count - 1;
        if (item.kind === 'floating') {
          held = left ? { ...item, packet: { ...packet, count: left } } : undefined;
        } else {
          await changePacket(source, game, location!, left ? { ...packet, count: left } : undefined);
          if (held?.kind === 'pack' && held.count !== undefined) held = held.count > 1 && left ? { ...held, count: held.count - 1 } : undefined;
          else if (!left) held = undefined;
        }
      };
      if (packet.item === lock.key) {
        if (data.consumed) await useUp();
        else if (item.kind === 'floating') {
          await returnFloating(true);
          if (pendingFlight) pendingFlight.force = true;
        } else if (location && location.member === member.id) {
          await scheduleFlight(`${location.body ? 'body' : 'pack'}:${location.slot}`, packet.item, 1, true);
        }
        settle('unlocked', sys(526, 'Zámek je otevřený.'));
      } else if (data.type === LOCKPICK_ITEM) {
        await useUp();
        if (lock.percentage >= 100) info = sys(523, 'Tento zámek nemůže být vypáčen!');
        else settle('picked', sys(527, 'Zámek je vylomený.'));
      } else info = sys(data.type === KEY_ITEM ? 528 : 529, 'Tímhle předmětem zámek otevřít nemůžeš.');
      if (lock.result) {
        if (held?.kind === 'floating') await returnFloating(false);
        held = undefined;
      }
    };
    const pickLock = async () => {
      const leader = partyLeader(game);
      if (!lock || !leader) return;
      // DOOR.C:1050 Cheat_mode opens any lock immediately.
      if (document.body.dataset.cheat === '1') {
        settle('picked', sys(522, 'Zámek je vypáčený.'));
        return;
      }
      if (lock.percentage >= 100) { info = sys(523, 'Tento zámek nemůže být vypáčen!'); return; }
      const leaderStats = await effectiveStats(source, leader);
      const skill = leaderStats?.skills[3].value ?? 0;
      const probe = (value: number) => value >= 100 || (value > 0 && Math.floor(Math.random() * 100) <= value);
      if (skill >= lock.percentage || probe(Math.floor(skill * (100 - lock.percentage) / 100))) {
        settle('picked', sys(522, 'Zámek je vypáčený.'));
      } else if (!lock.trap) info = sys(538, 'Zámek se nepodařilo otevřít.');
      else {
        lock.trap = false;
        if (probe(leaderStats?.attributes[2].value ?? 0)) info = sys(524, 'Past se podařilo včas zastavit.');
        else {
          lock.sound?.(108);
          settle('trap', sys(525, 'Past sklapla!'));
        }
      }
    };
    const lockPanel = async (screen: LockScreen) => {
      const title = sys(71, 'Zámek');
      const panel = at(node('section', undefined, 'dos-chest dos-lock-screen'), 0, 0, 135, 192);
      panel.setAttribute('aria-label', title);
      const picture = await chestPicture(screen.chest ? CHEST_PICTURES.closed : DOOR_PICTURE);
      if (picture) {
        const { width, height } = shownSize(picture);
        panel.append(at(picture, (135 - width) / 2, (192 - height) / 2, width, height));
      }
      const menu = async (event: MouseEvent) => {
        const choice = await itemMenu(event, title, [{ value: 'pick', label: sys(72, 'Vypáčit zámek') }]);
        if (choice === 'pick') run(pickLock);
      };
      const lockButton = button('', () => undefined, 'dos-lock');
      lockButton.onclick = event => {
        if (held?.kind === 'pack' || held?.kind === 'body' || held?.kind === 'floating') { const item = held; run(() => dropOnLock(item)); }
        else if (!held) void menu(event);
      };
      onMenu(lockButton, menu);
      dropTarget(lockButton, dropOnLock, item => item.kind === 'pack' || item.kind === 'body' || item.kind === 'floating');
      lockButton.setAttribute('aria-label', title);
      lockButton.toggleAttribute('data-item-recipient', held?.kind === 'pack' || held?.kind === 'body' || held?.kind === 'floating');
      hint(lockButton, sys(73, 'Otevřít zámek'));
      const symbol = interfaceArt('lock', art.palette);
      symbol.setAttribute('aria-hidden', 'true');
      lockButton.append(at(symbol, 6, 5, 22, 22));
      const place = screen.chest ? LOCK_BUTTON.chest : LOCK_BUTTON.door;
      panel.append(at(lockButton, place.x, place.y, 32, 32));
      return panel;
    };
    /** CHEST.C Open chest object: the picture, 6 × 4 item slots from (16, 14) and the chest's gold and rations. */
    const chestPanel = async ({ contents, junkpile }: ChestScreen) => {
      const panel = at(node('section', undefined, 'dos-chest'), 0, 0, 135, 192);
      panel.setAttribute('aria-label', chestTitle);
      const picture = await chestPicture(junkpile ? CHEST_PICTURES.junkpile : chestEmpty(contents) ? CHEST_PICTURES.empty : CHEST_PICTURES.full);
      if (picture) {
        const { width, height } = shownSize(picture);
        panel.append(at(picture, (135 - width) / 2, (192 - height) / 2, width, height));
      }
      panel.append(at(caption(chestTitle), 4, 0, 127));
      const grid = chest?.aftermath ? at(node('div', undefined, 'dos-loot-grid'), 16, 14, 110, 85) : panel;
      if (grid !== panel) panel.append(grid);
      for (let index = 0; index < contents.slots.length; index++) {
        const packet = contents.slots[index];
        const own = held?.kind === 'chest' && held.slot === index ? held : undefined;
        const slot = await itemButton(source, art, own?.count ? { ...packet, count: packet.count - own.count } : packet,
          `${chestTitle} ${index + 1}`);
        at(slot, (grid === panel ? 17 : 1) + (index % 6) * 17,
          (grid === panel ? 15 : 1) + Math.floor(index / 6) * 21, 16, 20);
        slot.classList.add('dos-chest-slot');
        slot.dataset.place = `chest:${index}`;
        slot.toggleAttribute('data-held', Boolean(own));
        slot.toggleAttribute('data-partial', Boolean(own?.count));
        await itemHint(slot, packet);
        const place = async (current: HeldItem) => {
          // CHEST.C Drop_Chest_item_slot_object: nothing can be dropped into a junkpile (system text 516).
          if (junkpile) {
            info = sys(516, 'Na tuto hromadu nic pokládat nemůžeš!');
            held = current;
            return;
          }
          if (current.kind === 'chest' && current.slot === index) {
            await cancelHeld();
            return;
          }
          const sourceOrigin = originOf(current);
          const incomingItem = current.kind === 'floating' ? current.packet.item
            : current.kind === 'pack' ? (itemPacketAt(game, current.ref)?.item ?? 0)
            : current.kind === 'body' ? (itemPacketAt(game, { member: current.member, slot: current.slot, body: true })?.item ?? 0)
            : current.kind === 'chest' ? contents.slots[current.slot].item : 0;
          const placeHere = async () => {
            const lifted = await detachHeld(current);
            try {
              const result = await placePacketInChest(source, contents, lifted.packet, index);
              await arrangeBackpacks(source, game);
              await scheduleFlight(`chest:${index}`, lifted.packet.item, result.placed);
              if (result.displaced) {
                held = { kind: 'floating', packet: result.displaced, origin: { kind: 'chest', slot: index }, returnTo: lifted.returnTo };
                info = describe(await source.item(result.displaced.item), result.displaced);
              } else if (result.remainder && sourceOrigin) {
                held = { kind: 'floating', packet: result.remainder, origin: sourceOrigin, returnTo: lifted.returnTo };
              } else {
                held = undefined;
                if (current.kind !== 'chest') info = tr('Vloženo do truhly.', 'Put into the chest.');
              }
            } catch (error) {
              await lifted.restore();
              throw error;
            }
          };
          if (current.kind === 'chest') await placeHere();
          else await chestMove('store', incomingItem, placeHere);
        };
        if (packet.item) dragSource(slot, { kind: 'chest', slot: index });
        dropTarget(slot, place, current => !junkpile
          && (current.kind === 'pack' || current.kind === 'body' || current.kind === 'chest' || current.kind === 'floating'));
        onStackClick(slot, Boolean(packet?.item && packet.count > 1), async wholeStack => {
          if (held?.kind === 'resource') return;
          const current = held;
          held = undefined;
          if (current && !(current.kind === 'chest' && current.slot === index)) await place(current);
          else if (!current && packet.item) {
            const count = await pickCount(packet, wholeStack);
            if (!count) return;
            held = { kind: 'chest', slot: index, count: partOf(packet, count) };
            info = describe(await source.item(packet.item), packet);
          }
        });
        if (packet.item) onMenu(slot, async event => {
          const item = await source.item(packet.item);
          const choice = await itemMenu(event, item.name, [
            { value: 'drop', label: sys(15, 'Zahodit'), blocked: cannotDrop(item, packet) },
            { value: 'examine', label: sys(17, 'Prozkoumat') },
          ]);
          if (choice) run(async () => {
            held = undefined;
            if (choice === 'drop') {
              const count = await askDiscard(item, packet);
              if (!count) return;
              await discardChestItem(source, contents, index, count);
              info = tr(`Zahozeno: ${item.name}.`, `Thrown away: ${item.name}.`);
            } else await examineItem(ui.dialog, art, item, packet);
          });
        });
        grid.append(slot);
      }
      // CHEST.C adds gold and rations to a chest always, to a junk pile only when it holds them.
      for (const resource of RESOURCES) {
        if (junkpile && !contents[resource.key]) continue;
        const take = resourceButton(contents, resource, `${resource.label} · ${chestTitle}`);
        panel.append(at(take, resource.key === 'gold' ? 16 : 84, 167, 35, 20));
      }
      return panel;
    };

    /** MERCHANT.C Merchant object: the wares in 6 × 4 slots from (16, 14), with their price on the help line. */
    const merchantPanel = async ({ rate }: MerchantScreen) => {
      const panel = at(node('section', undefined, 'dos-merchant'), 0, 0, 135, 192);
      const title = sys(572, 'Kupec');
      panel.setAttribute('aria-label', title);
      panel.append(at(caption(title), 4, 0, 127), at(node('div', undefined, 'dos-merchant-list'), 16, 14, 103, 86));
      const gold = partyTotal(game, 'gold');
      for (let index = 0; index < 24; index++) {
        const packet = stock![index];
        const slot = await itemButton(source, art, packet.count === 255 ? { ...packet, count: 1 } : packet, `${title} ${index + 1}`);
        at(slot, 17 + (index % 6) * 17, 15 + Math.floor(index / 6) * 21, 16, 20);
        slot.classList.add('dos-chest-slot');
        slot.dataset.place = `shop:${index}`;
        slot.toggleAttribute('data-held', held?.kind === 'shop' && held.slot === index);
        dropTarget(slot, async current => {
          if (current.kind === 'pack') await sellFlow(current.ref, current.count);
          else if (current.kind === 'body') await sellFlow({ member: current.member, slot: current.slot, body: true });
        }, current => current.kind === 'pack' || current.kind === 'body');
        if (packet.item && packet.count) {
          const item = await source.item(packet.item);
          const price = merchantPrice(item.price, rate);
          const line = sys(price > gold ? 577 : 579, '%s (%d.%u zlato)', item.name, Math.floor(price / 10), price % 10);
          slot.title = line;
          hint(slot, line, price > gold);
          dragSource(slot, { kind: 'shop', slot: index });
          onMenu(slot, async event => {
            const room = await backpackRoom(source, game, member.id, { ...packet, count: 1 });
            const blocked = !room ? sys(580, '%s nemá dostatek místa!', member.name)
              : price > gold ? sys(578, 'Toto je příliš drahé!') : undefined;
            const choice = await itemMenu(event, item.name, [
              { value: 'buy', label: sys(573, 'Koupit'), blocked }, { value: 'examine', label: sys(17, 'Prozkoumat') },
            ]);
            if (choice) run(async () => {
              held = undefined;
              if (choice === 'buy') await buyFlow(index, member);
              else await examineItem(ui.dialog, art, item, packet);
            });
          });
        }
        slot.onclick = () => run(async () => {
          if (held?.kind === 'resource') return;
          const current = held;
          held = undefined;
          if (current?.kind === 'pack') await sellFlow(current.ref, current.count);
          else if (current?.kind === 'body') await sellFlow({ member: current.member, slot: current.slot, body: true });
          else if (current?.kind === 'chest') {
            held = current;
            info = tr('Prodávat lze jen předměty postavy.', 'Only character items can be sold.');
          } else if (!current && packet.item && packet.count) held = { kind: 'shop', slot: index };
        });
        panel.append(slot);
      }
      return panel;
    };

    // Whatever is on the cursor no longer counts for its owner (worn gear is already left out above).
    const heldBackpackPacket = held?.kind === 'pack' && held.ref.member === member.id
      ? game.events.backpacks?.get(member.id)?.[held.ref.slot] : undefined;
    const heldWeight = held?.kind === 'resource' && held.origin === member ? held.count * RESOURCE_WEIGHT[held.key]
      : held?.kind === 'pack' && heldBackpackPacket?.item
        ? (await source.item(heldBackpackPacket.item)).weight * (held.count ?? heldBackpackPacket.count) : 0;
    const weight = await carriedWeight(source, game, withDisplayedEquipment(member)) - heldWeight;
    const maxWeight = (stats?.attributes[0]?.value ?? 0) * 1000;
    const grams = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, tr('\u00a0', ','));
    const indicatorHint = (indicator: HTMLElement, line: string) => {
      indicator.tabIndex = 0;
      indicator.setAttribute('role', 'img');
      indicator.setAttribute('aria-label', line);
      indicator.title = line;
      hint(indicator, line);
    };
    const weightDisplay = node('div', `${tr('Váha', 'Weight')}: ${Math.trunc(weight / 1000)} Kg`, 'dos-indicator');
    weightDisplay.toggleAttribute('data-overweight', Boolean(stats && weight >= maxWeight));
    indicatorHint(weightDisplay, sys(680, tr('Nesená váha: %ld z %ld g', 'Carried weight: %ld of %ld g'), grams(weight), grams(maxWeight)));
    const symbolValue = (symbol: 'damage' | 'protection', textId: number, fallback: string, value: string) => {
      const indicator = node('div', undefined, 'dos-indicator');
      indicatorHint(indicator, sys(textId, fallback, value));
      indicator.append(art.symbol(symbol), node('span', value));
      return indicator;
    };
    confirmExit = () => {
      run(async () => {
        if (held?.kind === 'floating') await returnFloating(false);
        else held = undefined;
        if (!chest?.aftermath || chestEmpty(chest.contents)) { ui.dialog.close(); return; }
        const important = await Promise.all(chest.contents.slots.filter(packet => packet.item && packet.count)
          .map(async packet => Boolean((await source.item(packet.item)).flags & 2)));
        if (important.some(Boolean)) {
          await requester(ui.dialog, sys(550, 'Na bojišti zůstal důležitý předmět!'));
        } else if (await requester(ui.dialog, sys(549, 'Chceš zde nechat zbytek předmětů?'), YES_NO)) ui.dialog.close();
      });
    };
    const exit = button('', confirmExit, 'dos-exit');
    const exitLabel = sys(21, tr('Opustit obrazovku charakteru', 'Leave character screen'));
    exit.append(art.symbol('exit'));
    exit.title = exitLabel;
    exit.setAttribute('aria-label', exitLabel);
    hint(exit, exitLabel);
    const layout = node('div', undefined, 'dos-inventory');
    // The picked-up item leaves its slot and follows the mouse pointer until it is put down.
    const holding = held;
    const heldPacket = holding?.kind === 'floating' ? holding.packet
      : holding?.kind === 'pack' ? game.events.backpacks?.get(holding.ref.member)?.[holding.ref.slot]
      : holding?.kind === 'chest' ? chest?.contents.slots[holding.slot]
      : holding?.kind === 'shop' ? stock?.[holding.slot]
      : holding?.kind === 'body' ? owner(holding.member).equipment.find(entry => entry.slot === holding.slot) : undefined;
    const heldItem = heldPacket?.item ? await source.item(heldPacket.item) : undefined;
    const heldIcon = holding?.kind === 'resource' ? art.symbol(holding.key === 'gold' ? 'gold' : 'food')
      : heldItem ? await art.icon(heldItem.icon, false, heldItem.iconFrames) : undefined;
    const carried = node('div', undefined, 'dos-carried');
    carried.setAttribute('aria-hidden', 'true');
    if (heldIcon) carried.append(heldIcon);
    if (holding?.kind === 'resource') {
      carried.classList.add('dos-carried-resource');
      carried.append(node('span', resourceValue(holding.key, holding.count)));
    } else if (heldIcon && heldPacket) {
      const count = holding?.kind === 'pack' || holding?.kind === 'chest' ? holding.count ?? heldPacket.count : heldPacket.count;
      if (count > 1 && !(holding?.kind === 'shop' && count === 255)) {
        carried.append(node('span', String(count), 'inv-count'));
      }
    }
    const follow = () => {
      const rect = layout.getBoundingClientRect();
      const inside = pointer && pointer.x >= rect.left && pointer.x < rect.right && pointer.y >= rect.top && pointer.y < rect.bottom;
      layout.toggleAttribute('data-carrying', Boolean(heldIcon && inside));
      if (!pointer || !inside || (!heldIcon && dragPreview.hidden)) return;
      const unit = rect.width / 360;
      const preview = dragPreview.hidden ? carried : dragPreview;
      preview.style.left = `${pointer.x - rect.left + CARRY_OFFSET * unit}px`;
      preview.style.top = `${pointer.y - rect.top + CARRY_OFFSET * unit}px`;
    };
    const track = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      pointer = { x: event.clientX, y: event.clientY };
      follow();
    };
    layout.addEventListener('pointermove', track);
    layout.addEventListener('pointerdown', event => {
      if (pendingStack && (event.button !== 0 || !event.composedPath().includes(pendingStack.slot))) cancelStackClick();
    }, { capture: true });
    layout.addEventListener('pointerdown', track);
    layout.addEventListener('pointerleave', () => { pointer = undefined; follow(); });
    // DOS Abort_drag_drop_mode: right-clicking anywhere while holding an item returns it to its slot with a flight animation.
    layout.addEventListener('contextmenu', event => {
      if (!held) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run(cancelHeld);
    }, { capture: true });
    // INVENTO.C: in the merchant screen the party's whole gold replaces the member's gold and rations.
    const partyGold = node('div', undefined, 'dos-indicator dos-party-gold');
    if (merchant) {
      const totalRaw = partyTotal(game, 'gold');
      const total = (totalRaw / 10).toFixed(1);
      const totalTip = sys(586, tr('Celkem zlata: %ld.%u', 'Total gold: %ld.%u'), Math.floor(totalRaw / 10), totalRaw % 10);
      indicatorHint(partyGold, totalTip);
      partyGold.append(art.symbol('gold'), node('span', sys(585, 'Zlato(všechno)')), node('span', total));
    }
    layout.append(chest ? await chestPanel(chest) : merchant ? await merchantPanel(merchant) : lock ? await lockPanel(lock) : profile,
      body, pack,
      at(caption(tr('Batoh', 'Backpack')), 281, 0, 70),
      at(symbolValue('damage', 677, tr('Poškození: %d', 'Damage: %d'), String(stats?.damage ?? 0)), 142, 180, 29, 10),
      at(weightDisplay, 175, 180, 68, 10),
      at(symbolValue('protection', 678, tr('Ochrana: %d', 'Protection: %d'), String(stats?.protection ?? 0)), 247, 180, 29, 10),
      ...(merchant ? [at(partyGold, 280, 141, 70, 20)] : RESOURCES.map((resource, index) =>
        at(resourceButton(member, resource, `${resource.label} · ${member.name}`), 280 + index * 35, 141, 35, 20))),
      help,
      at(exit, 289, 171, 56, 17),
      at(people, 4, 194, 174, 44),
      at(node('p', info, 'dos-notice'), 184, 210, 172, 27), carried, dragPreview);
    ui.content.replaceChildren(layout);
    const lootGrid = layout.querySelector<HTMLElement>('.dos-loot-grid');
    if (lootGrid) {
      lootGrid.scrollTop = lootScroll;
      lootGrid.onscroll = () => { lootScroll = lootGrid.scrollTop; };
    }
    follow();
    // DOOR.C Door_MainLoop, CHEST.C Closed_chest_MainLoop: an opened lock or a sprung trap leaves the screen.
    if (lock?.result && ui.dialog.open && !lock.closing) {
      // The redraw runs inside the action that opened the lock, so the ending waits for that action to finish.
      lock.closing = true;
      const opened = lock.result === 'trap' ? undefined : lock.opened;
      const flight = pendingFlight;
      pendingFlight = undefined;
      setTimeout(() => ui.action(async () => {
        if (flight) await flyToSlot(layout, flight);
        await opened?.();
        ui.dialog.close();
      }), 0);
    } else if (pendingFlight && ui.dialog.open) {
      const flight = pendingFlight;
      pendingFlight = undefined;
      void flyToSlot(layout, flight);
    }
    // CHEST.C: an emptied junk pile closes its screen.
    if (chest?.junkpile && !chest.aftermath && chestEmpty(chest.contents) && !held && ui.dialog.open) {
      emptied = true;
      ui.dialog.close();
    }
  }, true, ui => {
    const onKeys = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      if (document.querySelector('dialog[open]:not(#party-screen)')) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.code === 'Escape' && held) {
        event.preventDefault();
        event.stopPropagation();
        cancelHeldAction?.();
      } else if (event.code === 'KeyI') {
        event.preventDefault();
        confirmExit?.();
      } else if (!side && !event.shiftKey && /^Digit[1-3]$/.test(event.code)) {
        const nextMode = Number(event.code.slice(5)) - 1;
        if (nextMode !== mode) {
          event.preventDefault();
          mode = nextMode;
          ui.action(async () => {});
        }
      } else if (event.shiftKey && /^Digit[1-6]$/.test(event.code)) {
        const member = game.party?.[Number(event.code.slice(5)) - 1];
        if (member && member !== selected) {
          event.preventDefault();
          selected = member;
          ui.action(async () => {});
        }
      }
    };
    ui.dialog.addEventListener('keydown', onKeys);
    ui.dialog.addEventListener('close', () => ui.dialog.removeEventListener('keydown', onKeys), { once: true });
    if (chest?.aftermath) {
      const cancel = (event: Event) => { event.preventDefault(); confirmExit?.(); };
      ui.dialog.addEventListener('cancel', cancel);
      ui.dialog.addEventListener('close', () => ui.dialog.removeEventListener('cancel', cancel), { once: true });
    }
    const intro = chest?.intro ?? lock?.intro;
    if (intro) ui.action(intro);
  });
  await returnFloating(false);
  return emptied ? 'emptied' : 'closed';
}

/** TEXTWIN.C Do_text_window: a framed text at the top of the screen, closed by a click or a key. */
async function textWindow(host: HTMLDialogElement, uiPalette: Uint8Array, text: string) {
  const popup = node('dialog', undefined, 'dos-aftermath-note');
  const rect = host.open ? host.getBoundingClientRect() : undefined;
  const unit = rect ? rect.width / 360 : Math.min(innerWidth / 360, innerHeight / 240);
  popup.style.setProperty('--dos-px', `${unit}px`);
  if (rect) popup.style.setProperty('--note-top', `${rect.top + 4 * unit}px`);
  popup.tabIndex = -1;
  const mouse = interfaceArt('click', uiPalette);
  mouse.setAttribute('aria-hidden', 'true');
  popup.append(node('p', text), mouse);
  popup.onclick = () => popup.close();
  popup.onkeydown = event => {
    if (event.repeat) return;
    if (['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      popup.close();
    }
  };
  await inventoryModal(host.open ? host : document.body, popup, text);
}

// CAMP.C CAMP_PICTURE: the camp fire in PICTURE.
const CAMP_PICTURE = 31;

/** CAMP.C Camp_ModInit: the camp picture over the slab with the party below. Text 604 (until dawn) or 605 opens it,
 *  text 606 names each member without food; then the party recovers, time passes and the screen closes. inn is the
 *  recovery percentage of a rented room (Enter_Camp with Inn_flag), which needs no food. Returns the hours rested. */
export async function showCamp(source: Installation, game: GameState, palette: Uint8Array,
  options: { mapType: number; inn?: number; passHours?: (hours: number) => Promise<void> }) {
  if (!game.party?.length) return 0;
  const host = document.querySelector<HTMLDialogElement>('#party-screen')!;
  const uiPalette = await source.palette(1).catch(() => palette);
  const art = artCache(source, await source.palette(INVENTORY_PALETTE).catch(() => palette));
  const sys = async (id: number, fallback: string) =>
    ((await source.systemText(id).catch(() => '')) || fallback).replace(/\{INK \d+\}/g, '').trim();
  const camp = await source.entry('PICTURE', CAMP_PICTURE).then(readPicture).catch(() => undefined);
  const campImage = camp && { ...camp.image, key: `PICTURE/${CAMP_PICTURE}` };
  if (campImage) await interfaceHdReady([campImage.key]);
  const picture = camp && campImage && (hdImageCanvas(campImage, camp.palette) ?? imageCanvas(camp.image, camp.palette));
  let hours = 0;
  await screen(tr('Tábor', 'Camp'), async ui => {
    const party = game.party!;
    const leader = partyLeader(game)!;
    const ratings = new Map(await Promise.all(party.map(async member => [member, await effectiveStats(source, member)] as const)));
    const layout = node('div', undefined, 'dos-inventory dos-camp');
    if (picture) {
      picture.setAttribute('aria-hidden', 'true');
      const { width, height } = shownSize(picture);
      layout.append(at(picture, (360 - width) / 2, (192 - height) / 2, width, height));
    }
    layout.append(at(await memberRow(art, party, leader, leader, ratings, () => undefined), 4, 194, 174, 44));
    ui.content.replaceChildren(layout);
  }, true, ui => ui.action(async () => {
    const { untilDawn } = restHours(game, options.mapType);
    await textWindow(host, uiPalette, await sys(untilDawn ? 604 : 605,
      untilDawn ? 'Družina odpočívá až do svítání.' : 'Družina odpočívala osm hodin.'));
    const result = await restParty(source, game, options);
    hours = result.hours;
    // PRTLOGIC.C Do_diseased_logic, text 761 for every diseased member.
    const disease = await source.systemText(761).catch(() => '') || '{SUBJ}{NAME} je nemocen a cítí, že tělo bylo trvale poškozeno!';
    for (const member of result.diseased) {
      const subject = { name: member.name, sex: member.stats?.sex, race: member.stats?.race, profession: member.stats?.profession };
      await textWindow(host, uiPalette, parseDialogueText(disease, { subject }).spans.map(span => span.text).join(''));
    }
    const hungry = await sys(606, '{SUBJ}{NAME} nemá dost jídla.');
    for (const member of result.hungry) await textWindow(host, uiPalette, hungry.replace(/\{SUBJ\}\{NAME\}/g, member.name));
    ui.dialog.close();
  }));
  return hours;
}

/** APRES.C Distribute_char_items: the leaving member's things in the after-combat window under its heading (text
 *  548, as in the DOS game); the exit asks text 549 while something is left and refuses with 550 while a vital item is. */
export async function showLeaverItems(source: Installation, game: GameState, palette: Uint8Array, contents: ChestContents) {
  const host = document.querySelector<HTMLDialogElement>('#party-screen')!;
  const uiPalette = await source.palette(1).catch(() => palette);
  const slab = await source.slab().catch(() => undefined);
  await interfaceHdReady([slab?.key]);
  const previous = host.style.getPropertyValue('--slab');
  if (slab) host.style.setProperty('--slab', cssImage(hdImageCanvas(slab, uiPalette) ?? imageCanvas(slab, uiPalette)));
  try {
    await showParty(source, game, palette, undefined, undefined, { kind: 'chest', contents, junkpile: true, aftermath: true });
  } finally {
    if (previous) host.style.setProperty('--slab', previous);
    else host.style.removeProperty('--slab');
  }
}

export async function showCombatLoot(source: Installation, game: GameState, palette: Uint8Array, loot: Loot, share: number) {
  const contents = await combatLootContents(source, loot);
  const text = (await source.systemText(share ? 552 : 551).catch(() => undefined)
    || (share ? 'Každý z party získal %u bodů zkušenosti.' : 'Nikdo nezískal žádnou zkušenost.')).replace('%u', String(share));
  const host = document.querySelector<HTMLDialogElement>('#party-screen')!;
  const uiPalette = await source.palette(1).catch(() => palette);
  const intro = () => textWindow(host, uiPalette, text);
  if (chestEmpty(contents)) { await intro(); return; }
  const slab = await source.slab().catch(() => undefined);
  await interfaceHdReady([slab?.key]);
  const previous = host.style.getPropertyValue('--slab');
  if (slab) host.style.setProperty('--slab', cssImage(hdImageCanvas(slab, uiPalette) ?? imageCanvas(slab, uiPalette)));
  try {
    await showParty(source, game, palette, undefined, undefined, { kind: 'chest', contents, junkpile: true, aftermath: true, intro });
  } finally {
    if (previous) host.style.setProperty('--slab', previous);
    else host.style.removeProperty('--slab');
  }
}

// ITEMSEL.C: the item window, its 11 × 3 slots from (12, 10) and the text box (14, height − 40, 185 × 28).
// ITEMSEL.C item window, measured on the released game: 11 × 3 slots of 17 × 21, the text box below them (positions
// inside the 3-pixel frame).
const ITEM_WINDOW = { width: 204, height: 111 };

/** ITEMSEL.C Select_character_item: the member's items (body first, then backpack) in a window over the game. A
 *  blocked item lies on red and, when clicked, shows why; the result is the chosen item's place. */
export async function selectItem(source: Installation, game: GameState, palette: Uint8Array, memberId: number, text: string,
  blocked: (at: ItemLocation) => string | undefined) {
  const member = game.party?.find(other => other.id === memberId);
  if (!member) return;
  const art = artCache(source, await source.palette(INVENTORY_PALETTE).catch(() => palette));
  const body = [...member.equipment].sort((a, b) => a.slot - b.slot)
    .map(({ slot, ...packet }) => ({ at: { member: memberId, slot, body: true } as ItemLocation, packet }));
  const pack = (game.events.backpacks?.get(memberId) ?? []).flatMap((packet, slot) =>
    packet.item && packet.count ? [{ at: { member: memberId, slot } as ItemLocation, packet }] : []);
  const entries = [...body, ...pack].slice(0, 33);
  const popup = node('dialog', undefined, 'dos-select');
  popup.setAttribute('aria-label', text);
  const unit = Math.min(innerWidth / 360, innerHeight / 240);
  popup.style.setProperty('--dos-px', `${unit}px`);
  const message = at(node('p', text, 'dos-select-text'), 5, 68, 189, 34);
  const grid = node('div');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', `${tr('Předměty', 'Items')}: ${member.name}`);
  for (let index = 0; index < 33; index++) {
    const entry = entries[index];
    const slot = await itemButton(source, art, entry?.packet, `${tr('Předmět', 'Item')} ${index + 1}`);
    at(slot, 5 + (index % 11) * 17, 3 + Math.floor(index / 11) * 21, 16, 20);
    slot.classList.add('dos-select-slot');
    const reason = entry && blocked(entry.at);
    slot.toggleAttribute('data-blocked', Boolean(reason));
    if (entry) slot.onclick = () => {
      if (reason) {
        message.textContent = reason.replace(/\{INK \d+\}/g, '').trim();
        message.toggleAttribute('data-warning', true);
      } else popup.close(String(index));
    };
    else slot.disabled = true;
    grid.append(slot);
  }
  popup.append(grid, message);
  popup.addEventListener('contextmenu', event => { event.preventDefault(); popup.close(''); });
  popup.addEventListener('click', event => { if (event.target === popup) popup.close(''); });
  const host = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  host.append(popup);
  try {
    const choice = await new Promise<string>(resolve => {
      popup.addEventListener('close', () => resolve(popup.returnValue), { once: true });
      popup.returnValue = '';
      popup.showModal();
    });
    return choice === '' ? undefined : entries[Number(choice)]?.at;
  } finally {
    popup.remove();
  }
}

/** MERCHANT.C Do_merchant: the inventory with the merchant's wares on the left; true when anything was traded. */
export async function showMerchant(source: Installation, game: GameState, _name: string, shop: number, rate: number,
  palette: Uint8Array, texts: { prompt?: string; bought?: string; spellMerchant?: boolean } = {}, actions?: InventoryActions) {
  const merchant: MerchantScreen = { kind: 'merchant', shop, rate, ...texts, traded: false };
  await showParty(source, game, palette, undefined, actions, merchant);
  return merchant.traded;
}
