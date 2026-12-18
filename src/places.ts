import type { Installation, ItemPacket } from './assets.ts';
import type { PlaceService } from './events.ts';
import { CONDITION_KEYS, settings } from './game-settings.ts';
import { locale, tr } from './lang.ts';
import { learnSpell, spellExists } from './magic.ts';
import { alterResources, changePacket, effectiveStats, memberItems, partyLeader, partyTotal, type ItemLocation } from './party.ts';
import type { GameState, PartyMember } from './state.ts';

// PLACES.C: healer prices per condition in percent of Place_price (game-settings/economy.json); 0 cannot be cured.
const healConditionPrices = () => CONDITION_KEYS.map(key =>
  (settings.economy.healerConditionPricePercent as Partial<Record<string, number>>)[key] ?? 0);
// MAGIC.C Spells_per_class (MAIN.EXE 0x13e930): classes 0..6.
const SPELLS_PER_CLASS = [21, 11, 10, 15, 0, 4, 0];
const MAGIC_CHECK = 1, BROKEN = 2, CURSED = 4;
const GOLD = tr(' zl.', ' gold');

export type PlaceUi = {
  /** A system text with {SUBJ}{NAME} and {LEAD}{NAME} filled in. */
  text(id: number, fallback: string, subject?: string): Promise<string>;
  /** A text block of the event's own text set. */
  block(index: number): string | undefined;
  say(text: string): Promise<void>;
  choose(title: string, options: { value: string; label: string }[]): Promise<string | undefined>;
  amount(text: string, max: number): Promise<number | undefined>;
  /** BOOLREQ.C Boolean_requester, with the place's own button texts when its text gives them. */
  confirm(text: string, buttons?: { yes: string; no: string }): Promise<boolean>;
  /** ITEMSEL.C: the member's items in a window; a blocked one says why. Without it, choose() lists the candidates. */
  selectItem?(title: string, member: number, blocked: (at: ItemLocation) => string | undefined): Promise<ItemLocation | undefined>;
  /** CAMP.C Enter_Camp in inn mode: the night in a rented room, recovering this percentage. */
  camp?(recovery: number): Promise<void>;
};

type Context = { source: Installation; game: GameState; service: PlaceService; ui: PlaceUi };

// PLACES.C Place_total_price: the last price asked (here or by a merchant), for the {PRIC} text command.
let placeTotalPrice = 0;

/** GAMETEXT.C HLC_Price: {PRIC} becomes the price in force as gold.tenths ("2.2"). */
export function withPrice(text: string, total = placeTotalPrice) {
  return text.replace(/\{PRIC\}/g, `${Math.floor(total / 10)}.${total % 10}`);
}

/** Place_buy_requester's own text (Build_subblock_catalogue): the question is the text before the first {BLOKnnn};
 *  sub-blocks 0 and 1, when both are there, are the texts of the yes and no buttons (Boolean_requester_with_buttons).
 *  {PRIC} is the total price. */
export function buyRequesterText(text: string, total: number) {
  placeTotalPrice = total;
  const [question, ...parts] = withPrice(text, total).split(/\{BLOK(\d{3})\}/);
  const blocks = new Map<number, string>();
  for (let i = 0; i + 1 < parts.length; i += 2) blocks.set(Number(parts[i]), parts[i + 1].replace(/\{[^}]*\}/g, '').trim());
  const yes = blocks.get(0), no = blocks.get(1);
  return { question: question.trim(), buttons: yes && no ? { yes, no } : undefined };
}

/** Runs a place service other than merchants; returns the event success flag. */
export async function runPlace(source: Installation, game: GameState, service: PlaceService, ui: PlaceUi) {
  if (!game.party?.length) return false;
  // Every text block of the place may name the price in force ({PRIC}).
  const block = (index: number) => {
    const text = ui.block(index);
    return text === undefined ? undefined : withPrice(text);
  };
  const context = { source, game, service, ui: { ...ui, block } };
  switch (service.type) {
    case 'train': return train(context);
    case 'heal': return heal(context);
    case 'cure': return cure(context);
    case 'uncurse': return uncurse(context);
    case 'examine': return examine(context);
    case 'recharge': return recharge(context);
    case 'learn': return learn(context);
    case 'repair': return repair(context);
    case 'inn': return rentRoom(context);
    case 'food': return buyFood(context);
    default: return false;
  }
}

const gold = (game: GameState) => partyTotal(game, 'gold');

async function say({ ui }: Context, id: number, fallback: string, subject?: string) {
  await ui.say(await ui.text(id, fallback, subject));
  return false;
}

async function done(context: Context, id: number, fallback: string, subject?: string) {
  const { service, ui } = context;
  await ui.say(service.message !== undefined ? ui.block(service.message) ?? '' : await ui.text(id, fallback, subject));
  return true;
}

async function question(context: Context, id: number, fallback: string) {
  const { service, ui } = context;
  return service.selector !== undefined ? ui.block(service.selector) ?? fallback : ui.text(id, fallback);
}

// Place_buy_requester: a priced deal the party cannot afford is refused (text 555), otherwise it needs confirmation
// and the gold is taken.
async function pay({ game, service, ui }: Context, price: number) {
  if (price) {
    if (price > gold(game)) {
      await ui.say(await ui.text(555, 'Parta nemá dostatek peněz!'));
      return false;
    }
    placeTotalPrice = price;
    const prompt = service.prompt !== undefined ? ui.block(service.prompt) : undefined;
    if (prompt !== undefined) {
      const { question, buttons } = buyRequesterText(prompt, price);
      if (!await ui.confirm(question, buttons)) return false;
    } else {
      // System text 557 is printed with the price (_bprintf), not through {PRIC}.
      const text = (await ui.text(557, '"Bude to %d.%u mincí. Chceš to koupit?"'))
        .replace(/%d|%u/, String(Math.floor(price / 10))).replace(/%d|%u/, String(price % 10));
      if (!await ui.confirm(text)) return false;
    }
    if (!alterResources(game, 'gold', -price)) return false;
  }
  return true;
}

/** Rent_room_place_handler: the price for every living member, the place's text or system text 602, then the night
 *  in the camp screen. */
async function rentRoom(context: Context) {
  const { game, service, ui } = context;
  const alive = game.party!.filter(member => !(member.stats && member.stats.conditions & 1)).length;
  if (!alive || !await pay(context, alive * service.price)) return false;
  await done(context, 602, 'Družina si pronajala pokoj.');
  await ui.camp?.(service.recovery);
  return true;
}

/** Buy_food_place_handler: as many rations as the gold pays for, asked with the place's selector text or 588. */
async function buyFood(context: Context) {
  const { game, service, ui } = context;
  const max = service.price ? Math.floor(gold(game) / service.price) : 32767;
  if (!max) return say(context, 555, 'Parta nemá dostatek peněz!');
  const delta = await ui.amount(await question(context, 588, '"Kolik zásob chceš koupit?"'), max);
  if (!delta || !await pay(context, delta * service.price)) return false;
  alterResources(game, 'rations', delta);
  await done(context, 589, 'Zásoby byly koupeny.');
  return true;
}

async function chooseMember(context: Context, title: string, members: PartyMember[]) {
  const id = await context.ui.choose(title, members.map(member => ({ value: String(member.id), label: member.name })));
  return members.find(member => String(member.id) === id);
}

type Entry = { at: ItemLocation; packet: ItemPacket };
const sameLocation = (a: ItemLocation, b: ItemLocation) => a.member === b.member && a.slot === b.slot && Boolean(a.body) === Boolean(b.body);

/** The item to serve: in the item window (every item of the leader, those not in entries blocked with their reason),
 *  else from a list of the candidates. */
async function chooseItem(context: Context, title: string, entries: Entry[], reason: (entry: Entry) => Promise<string>) {
  const { game, ui } = context;
  if (ui.selectItem) {
    const leader = partyLeader(game)!;
    const reasons = new Map<Entry, string>();
    for (const entry of memberItems(game, leader.id)) {
      if (!entries.some(other => sameLocation(other.at, entry.at))) reasons.set(entry, await reason(entry));
    }
    const at = await ui.selectItem(title, leader.id, location =>
      [...reasons].find(([entry]) => sameLocation(entry.at, location))?.[1]);
    return at && entries.find(entry => sameLocation(entry.at, at));
  }
  const options = await Promise.all(entries.map(async ({ packet }, index) =>
    ({ value: String(index), label: (await context.source.item(packet.item)).name })));
  const choice = await context.ui.choose(title, options);
  return choice === undefined ? undefined : entries[Number(choice)];
}

async function train(context: Context) {
  const { game, service, ui } = context;
  const member = partyLeader(game)!;
  const stats = member.stats;
  const skill = stats?.skills[service.recovery];
  if (!stats || !skill) return false;
  if (!stats.training) return say(context, 553, 'Zde nejsou žádné výcvikové body nazbyt.');
  let max = skill.max - skill.value;
  if (max <= 0) return say(context, 554, '"Není zde nic, co bych tě mohl naučit."');
  max = Math.min(max, stats.training);
  if (service.price) max = Math.min(max, Math.floor(gold(game) / service.price));
  if (!max) return say(context, 555, 'Parta nemá dostatek peněz!');
  const delta = await ui.amount(await question(context, 556, '"Kolika body chceš zvýšit svou dovednost?"'), max);
  if (!delta || !await pay(context, delta * service.price)) return false;
  skill.value += delta;
  stats.training -= delta;
  return done(context, 558, '{LEAD}{NAME} dostává intensivní výcvik.');
}

async function heal(context: Context) {
  const { source, game, service, ui } = context;
  const missing = new Map<PartyMember, number>();
  for (const member of game.party!) {
    const stats = member.stats;
    if (!stats) continue;
    const max = (await effectiveStats(source, member))!.health.max;
    if (stats.health.value < max) missing.set(member, max - stats.health.value);
  }
  if (!missing.size) return say(context, 626, '"Nikdo z party nepotřebuje ozdravit!"');
  const member = await chooseMember(context, await question(context, 563, '"Kdo z vás ode mne potřebuje uzdravit?"'), [...missing.keys()]);
  if (!member) return false;
  let max = missing.get(member)!;
  if (service.price) max = Math.min(max, Math.floor(gold(game) / service.price));
  if (max <= 0) return say(context, 555, 'Parta nemá dostatek peněz!');
  const delta = await ui.amount(await ui.text(560, '"Kolik životních bodů chceš, abych ti vyléčil?"'), max);
  if (!delta || !await pay(context, delta * service.price)) return false;
  const stats = member.stats!;
  stats.health.value += delta;
  if (stats.health.value > 0) stats.conditions &= ~1;
  return done(context, 561, "{SUBJ}{NAME}'s životní body byly obnoveny.", member.name);
}

async function cure(context: Context) {
  const { game, service, ui } = context;
  const prices = healConditionPrices();
  const curable = (member: PartyMember) => prices
    .map((price, index) => price && (member.stats?.conditions ?? 0) & (1 << index) ? index : -1).filter(index => index >= 0);
  const members = game.party!.filter(member => curable(member).length);
  if (!members.length) return say(context, 626, '"Nikdo z party nepotřebuje ozdravit!"');
  const member = await chooseMember(context, await question(context, 563, '"Kdo z vás ode mne potřebuje uzdravit?"'), members);
  if (!member) return false;
  const options = await Promise.all(curable(member).map(async index => ({ value: String(index),
    label: `${await ui.text(609 + index, `Stav ${index}`)} · ${(prices[index] * service.price / 1000).toLocaleString(locale)}${GOLD}` })));
  const choice = await ui.choose(await ui.text(608, 'Koho ozdravit?'), options);
  if (choice === undefined) return false;
  const condition = Number(choice);
  const price = Math.floor(prices[condition] * service.price / 100);
  if (price > gold(game)) return say(context, 555, 'Parta nemá dostatek peněz!');
  if (!await pay(context, price)) return false;
  member.stats!.conditions &= ~(1 << condition);
  return done(context, 625, '{SUBJ}{NAME} je uzdraven!', member.name);
}

async function uncurse(context: Context) {
  const { source, game, service } = context;
  const members = game.party!.filter(member => member.equipment.some(packet => (packet.flags ?? 0) & CURSED));
  if (!members.length) return say(context, 744, '"Nikdo z vás nemá žádný prokletý předmět!"');
  const member = await chooseMember(context, await context.ui.text(745, '"Který prokletý předmět chceš odstranit?"'), members);
  if (!member) return false;
  if (service.price > gold(game)) return say(context, 555, 'Parta nemá dostatek peněz!');
  if (!await pay(context, service.price)) return false;
  for (const packet of member.equipment.filter(packet => (packet.flags ?? 0) & CURSED)) {
    await changePacket(source, game, { member: member.id, slot: packet.slot, body: true });
  }
  return done(context, 562, '{SUBJ}{NAME}\'s prokletý předmět byl odstraněn!', member.name);
}

async function examine(context: Context) {
  const { source, game, service } = context;
  const leader = partyLeader(game)!;
  const entries = memberItems(game, leader.id).filter(({ packet }) => !((packet.flags ?? 0) & MAGIC_CHECK));
  if (!entries.length && !context.ui.selectItem) return say(context, 565, 'Tento předmět už byl prozkoumán!');
  const entry = await chooseItem(context, await question(context, 564, '"Který předmět chceš, abych prozkoumal?"'), entries,
    () => context.ui.text(565, 'Tento předmět už byl prozkoumán!'));
  if (!entry) return false;
  const price = Math.floor((await source.item(entry.packet.item)).price * service.price / 100);
  if (!await pay(context, price)) return false;
  await changePacket(source, game, entry.at, { ...entry.packet, flags: (entry.packet.flags ?? 0) | MAGIC_CHECK });
  return done(context, 566, 'Předmět byl prozkoumán, informace je nyní dostupná.');
}

async function recharge(context: Context) {
  const { source, game, service, ui } = context;
  const leader = partyLeader(game)!;
  const entries = [];
  const reasons = new Map<string, number>();
  const key = ({ at }: Entry) => `${at.member}:${at.slot}:${Boolean(at.body)}`;
  let reason = 93;
  for (const entry of memberItems(game, leader.id)) {
    const item = await source.item(entry.packet.item);
    if (!item.spell) reasons.set(key(entry), 93);
    else if ((entry.packet.charges ?? 0) >= item.maxCharges) reasons.set(key(entry), reason = 567);
    else if ((entry.packet.enchantments ?? 0) >= item.maxEnchantments) reasons.set(key(entry), reason = 568);
    else entries.push(entry);
  }
  if (!entries.length && !ui.selectItem) return say(context, reason, 'Tento předmět nelze dobít.');
  const entry = await chooseItem(context, await question(context, 569, 'Který předmět chceš, abych dobyl?'), entries,
    other => ui.text(reasons.get(key(other)) ?? 93, 'Tento předmět nelze dobít.'));
  if (!entry) return false;
  const item = await source.item(entry.packet.item);
  let max = item.maxCharges - (entry.packet.charges ?? 0);
  if (service.price) max = Math.min(max, Math.floor(gold(game) / service.price));
  if (max <= 0) return say(context, 555, 'Parta nemá dostatek peněz!');
  const delta = await ui.amount(await ui.text(570, 'Kolik prostředků obnovit?'), max);
  if (!delta || !await pay(context, delta * service.price)) return false;
  await changePacket(source, game, entry.at, { ...entry.packet, charges: (entry.packet.charges ?? 0) + delta,
    enchantments: (entry.packet.enchantments ?? 0) + 1 });
  return done(context, 571, 'Tento předmět byl dobyt magickou energií.');
}

async function learn(context: Context) {
  const { source, game, service, ui } = context;
  const school = service.recovery;
  const members = game.party!.filter(member => member.stats && !(member.stats.conditions & 1)
    && (member.stats.schools ?? 0) & (1 << school));
  if (!members.length) return say(context, 628, '"Nikdo z tvé party se nemůže naučit můj druh magie."');
  const member = members.length === 1 ? members[0] : await chooseMember(context, tr('Kdo z vás se chce učit?', 'Who wants to learn?'), members);
  if (!member) return false;
  const stats = member.stats!;
  const options = [];
  for (let number = 1; number <= (SPELLS_PER_CLASS[school] ?? 0); number++) {
    const spell = await source.spell(school * 30 + number);
    if (!spellExists(spell) || stats.spells?.[spell.id] !== undefined || spell.level > stats.level) continue;
    options.push({ value: String(spell.id), label: `${spell.name} (${spell.level}) · ${(service.price * spell.level / 10).toLocaleString(locale)}${GOLD}` });
  }
  if (!options.length) return say(context, 554, '"Není zde nic, co bych tě mohl naučit."');
  const choice = await ui.choose(tr('"Které kouzlo se chceš naučit?"', '"Learn which spell?"'), options);
  if (choice === undefined) return false;
  const spell = await source.spell(Number(choice));
  const price = service.price * spell.level;
  if (price > gold(game)) return say(context, 555, 'Parta nemá dostatek peněz!');
  if (!await pay(context, price)) return false;
  learnSpell(stats, spell.id);
  return done(context, 190, '{SUBJ}{NAME} se naučil kouzlo!', member.name);
}

async function repair(context: Context) {
  const { source, game, service } = context;
  const leader = partyLeader(game)!;
  const entries = memberItems(game, leader.id).filter(({ packet }) => (packet.flags ?? 0) & BROKEN);
  if (!entries.length && !context.ui.selectItem) return say(context, 590, 'Tento předmět nebyl zničen!');
  const entry = await chooseItem(context, await question(context, 591, 'Který předmět opravit?'), entries,
    () => context.ui.text(590, 'Tento předmět nebyl zničen!'));
  if (!entry) return false;
  const price = Math.floor((await source.item(entry.packet.item)).price * service.price / 100);
  if (!await pay(context, price)) return false;
  await changePacket(source, game, entry.at, { ...entry.packet, flags: (entry.packet.flags ?? 0) & ~BROKEN });
  return done(context, 592, 'Předmět byl opraven.');
}
