import './xld.css';
import './story.css';
import campaign from '../docs/ALBION-POKRYTI-KAMPANE.md?raw';
import { Installation, type DataFile } from './assets.ts';
import { tr, translatePage } from './lang.ts';
import { knownDataFiles } from './stored-data.ts';
import { readEventSet } from './events.ts';
import { parseMap, type MapData } from './map.ts';
import { MAP_NAMES } from './map-names.ts';
import { collectEntrances, mapExits, mapKindLabel, triggerNames, type Entrance, type MapExit } from './map-overview.ts';
import { npcPosition } from './npcs.ts';
import { parseStory, routeMaps, type StorySegment } from './story-data.ts';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const story = parseStory(campaign);
const playLight = element<HTMLInputElement>('play-light');
const playDebug = element<HTMLInputElement>('play-debug');
const filter = element<HTMLInputElement>('story-filter');
const coordMenu = element('coord-menu');

const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } };

let maps = new Map<number, MapData>();
let exits = new Map<number, MapExit[]>();
let entrances = new Map<number, Entrance[]>();
let loadVersion = 0;
const segmentNodes = new Map<string, { segment: StorySegment; node: HTMLElement; details: HTMLElement }>();

const mapName = (id: number) => MAP_NAMES.get(id);
const mapsLink = (id: number, x?: number, y?: number) => `maps.html?map=${id}${x && y ? `&x=${x}&y=${y}` : ''}`;
function gameLink(id: number, x?: number, y?: number) {
  const params = new URLSearchParams({ map: String(id) });
  if (x && y) {
    params.set('x', String(x));
    params.set('y', String(y));
  }
  params.set('light', playLight.checked ? '1' : '0');
  if (playDebug.checked) params.set('debug', '1');
  return `../?${params}`;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, ...children: (Node | string)[]) {
  const result = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === 'class') result.className = value;
    else result.setAttribute(key, value);
  }
  result.append(...children);
  return result;
}

function link(href: string, text: string, attributes: Record<string, string> = {}) {
  return node('a', { href, ...attributes }, text);
}

// ——— Text of a segment ——————————————————————————————————————————————————————

const TOKENS = new RegExp([
  '`(?<code>[^`]+)`',
  '\\*\\*(?<bold>[^*]+)\\*\\*',
  '\\[(?<label>[^\\]]+)\\]\\((?<url>[^)]+)\\)',
  '\\b(?<word>map(?:a|u|ě|y|ou))\\s+(?<mapId>\\d{3})\\b',
  '\\((?<cx>\\d{1,3}), (?<cy>\\d{1,3})\\)',
  '\\((?<paren>\\d{3})(?=[,)])',
].join('|'), 'gu');

/** Markdown of the notes with map numbers as links and coordinates that open a map. */
function richText(text: string, segment: StorySegment) {
  const route = routeMaps(segment.route);
  const result = document.createDocumentFragment();
  let last = 0;
  let mentioned: number | undefined;
  for (const match of text.matchAll(TOKENS)) {
    const groups = match.groups!;
    result.append(text.slice(last, match.index));
    last = match.index + match[0].length;
    if (groups.code) result.append(node('code', {}, groups.code));
    else if (groups.bold) result.append(node('strong', {}, groups.bold));
    else if (groups.label) result.append(link(groups.url, groups.label, { target: '_blank', rel: 'noopener' }));
    else if (groups.mapId) {
      mentioned = Number(groups.mapId);
      result.append(`${groups.word} `, link(mapsLink(mentioned), groups.mapId, { class: 'map-ref', title: mapTitle(mentioned) }));
    } else if (groups.paren && route.includes(Number(groups.paren))) {
      mentioned = Number(groups.paren);
      result.append('(', link(mapsLink(mentioned), groups.paren, { class: 'map-ref', title: mapTitle(mentioned) }));
    } else if (groups.cx) {
      const button = node('button', { type: 'button', class: 'coord', title: 'Otevřít souřadnice na mapě' }, match[0]);
      const candidates = [...new Set([mentioned, ...route].filter((id): id is number => id !== undefined))];
      button.addEventListener('click', event => {
        event.stopPropagation();
        openCoordMenu(button, Number(groups.cx), Number(groups.cy), candidates);
      });
      result.append(button);
    } else result.append(match[0]);
  }
  result.append(text.slice(last));
  return result;
}

function mapTitle(id: number) {
  const map = maps.get(id);
  return [`Mapa ${id}`, mapName(id), map && mapKindLabel(map)].filter(Boolean).join(' · ');
}

/** The notes rarely say on which map a square lies: offer the segment's maps, the last one mentioned first. */
function openCoordMenu(anchor: HTMLElement, x: number, y: number, candidates: number[]) {
  const rows = candidates.filter(id => !maps.size || (maps.get(id) && x <= maps.get(id)!.width && y <= maps.get(id)!.height));
  coordMenu.replaceChildren(node('p', { class: 'meta' }, `Políčko (${x}, ${y}) na mapě:`), ...(rows.length ? rows : candidates).map(id =>
    node('div', { class: 'coord-row' }, link(mapsLink(id, x, y), `${id}${mapName(id) ? ` · ${mapName(id)}` : ''}`),
      link(gameLink(id, x, y), 'hrát', { target: '_blank', rel: 'noopener', class: 'play' }))));
  const rect = anchor.getBoundingClientRect();
  coordMenu.hidden = false;
  coordMenu.style.left = `${Math.min(rect.left + scrollX, scrollX + innerWidth - coordMenu.offsetWidth - 12)}px`;
  coordMenu.style.top = `${rect.bottom + scrollY + 4}px`;
}

// ——— Segments ———————————————————————————————————————————————————————————————

function routeView(segment: StorySegment) {
  const list = node('ol', { class: 'route', 'aria-label': 'Pořadí map' });
  for (const step of segment.route) {
    const ids = Array.isArray(step) ? step : [step];
    const item = node('li', ids.length > 1 ? { class: 'group' } : {});
    ids.forEach((id, index) => {
      if (index) item.append(ids.length > 2 ? ' ' : ' / ');
      item.append(link(mapsLink(id), String(id), { title: mapTitle(id) }));
    });
    list.append(item);
  }
  return list;
}

/** Exits from one map of the route into the next. */
function transitions(segment: StorySegment) {
  const pairs: { from: number; to: number; grouped: boolean }[] = [];
  for (let i = 1; i < segment.route.length; i++) {
    const from = [segment.route[i - 1]].flat(), to = [segment.route[i]].flat();
    const grouped = from.length > 1 || to.length > 1;
    for (const a of from) for (const b of to) {
      if (a !== b && !pairs.some(pair => pair.from === a && pair.to === b)) pairs.push({ from: a, to: b, grouped });
    }
  }
  return pairs.map(pair => ({ ...pair, exits: (exits.get(pair.from) ?? []).filter(exit => exit.target === pair.to) }))
    // Groups such as 143–148 list only the pairs that connect.
    .filter(pair => pair.exits.length || !pair.grouped || !maps.size);
}

function arrivalIn(segment: StorySegment, id: number) {
  const route = segment.route;
  for (let i = 1; i < route.length; i++) {
    if (![route[i]].flat().includes(id)) continue;
    for (const from of [route[i - 1]].flat()) {
      const exit = exits.get(from)?.find(other => other.target === id && other.arrival);
      if (exit) return { ...exit.arrival!, from: `mapy ${from}` };
    }
  }
  const entrance = entrances.get(id)?.find(entry => entry.fromMap !== undefined && routeMaps(route).includes(entry.fromMap))
    ?? entrances.get(id)?.[0];
  return entrance && { x: entrance.x, y: entrance.y, from: entrance.from };
}

function mapCard(segment: StorySegment, id: number) {
  const map = maps.get(id);
  const card = node('div', { class: 'map-card' });
  card.append(node('div', { class: 'map-card-title' }, link(mapsLink(id), String(id), { class: 'map-id' }),
    ` ${mapName(id) ?? ''}`));
  if (!map) {
    card.append(node('p', { class: 'meta' }, maps.size ? 'Mapa v datech chybí.' : 'Bez dat hry.'));
    return card;
  }
  card.append(node('p', { class: 'meta' }, `${mapKindLabel(map)} · ${map.npcs.length} postav`));
  const arrival = arrivalIn(segment, id);
  const actions = node('div', { class: 'map-card-links' }, link(mapsLink(id, arrival?.x, arrival?.y), 'Mapa'));
  actions.append(link(gameLink(id, arrival?.x, arrival?.y), arrival ? `Hrát od (${arrival.x}, ${arrival.y})` : 'Hrát',
    { target: '_blank', rel: 'noopener', class: 'play', title: arrival ? `Příchod z ${arrival.from}` : 'Výchozí místo mapy' }));
  card.append(actions);
  const targets = new Map<number, MapExit[]>();
  for (const exit of exits.get(id) ?? []) targets.set(exit.target, [...targets.get(exit.target) ?? [], exit]);
  if (targets.size) {
    const list = node('p', { class: 'exits' }, 'Odtud: ');
    [...targets].sort(([a], [b]) => a - b).forEach(([target, found], index) => {
      if (index) list.append(' · ');
      const first = found[0];
      list.append(link(mapsLink(id, first.x || undefined, first.y || undefined), `→ ${target}`, {
        title: `${mapTitle(target)}\n${found.map(describeExit).join('\n')}`,
        class: routeMaps(segment.route).includes(target) ? 'on-route' : '',
      }));
    });
    card.append(list);
  }
  return card;
}

function describeExit(exit: MapExit) {
  const where = exit.npc ? `postava ${exit.npc}${exit.x ? ` (${exit.x}, ${exit.y})` : ''}` : exit.x ? `(${exit.x}, ${exit.y})` : 'událost mapy';
  const arrival = exit.arrival ? `příchod (${exit.arrival.x}, ${exit.arrival.y})` : 'příchod na místě družiny';
  return `${where} [${triggerNames(exit.triggers).join(', ') || 'bez spouštěče'}] → ${arrival}`;
}

function fillDetails(segment: StorySegment, details: HTMLElement) {
  const cards = node('div', { class: 'map-cards' }, ...routeMaps(segment.route).map(id => mapCard(segment, id)));
  const steps = transitions(segment);
  const list = node('ul', { class: 'transitions' });
  for (const { from, to, exits: found } of steps) {
    const item = node('li', {}, node('strong', {}, `${from} → ${to}`), ' ');
    if (!found.length) {
      item.append(node('span', { class: 'meta' }, maps.size
        ? 'přímý přechod v datech map není (scénář, rozhovor, souboj nebo cesta přes jinou mapu)' : 'čeká na data hry'));
    }
    found.slice(0, 4).forEach((exit, index) => {
      if (index) item.append(' · ');
      const source = exit.x ? link(mapsLink(from, exit.x, exit.y), exit.npc ? `postava ${exit.npc}` : `(${exit.x}, ${exit.y})`)
        : node('span', {}, exit.npc ? `postava ${exit.npc}` : 'událost mapy');
      item.append(source, ` ${triggerNames(exit.triggers).join('/')} → `);
      if (exit.arrival) {
        const { x, y } = exit.arrival;
        item.append(link(mapsLink(to, x, y), `(${x}, ${y})`), ' ',
          link(gameLink(to, x, y), 'hrát', { target: '_blank', rel: 'noopener', class: 'play' }));
      } else item.append(node('span', { class: 'meta' }, 'na místě družiny'), ' ',
        link(gameLink(to), 'hrát', { target: '_blank', rel: 'noopener', class: 'play' }));
    });
    if (found.length > 4) item.append(node('span', { class: 'meta' }, ` a ${found.length - 4} dalších`));
    list.append(item);
  }
  details.replaceChildren(cards, ...(steps.length ? [node('h4', {}, 'Přechody mezi mapami úseku'), list] : []));
}

function copyButton(id: string) {
  const button = node('button', { type: 'button', class: 'secondary copy', title: 'Zkopírovat odkaz na úsek' }, '#');
  button.addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}#${id}`;
    history.replaceState(null, '', `#${id}`);
    try {
      await navigator.clipboard.writeText(url);
      button.textContent = 'Zkopírováno';
    } catch {
      button.textContent = url;
    }
    setTimeout(() => { button.textContent = '#'; }, 1600);
  });
  return button;
}

function render() {
  element('intro').textContent = story.intro;
  const toc = element('toc');
  const chapters = element('chapters');
  for (const chapter of story.chapters) {
    const entries = node('ol');
    const section = node('section', { class: 'chapter', id: chapter.id },
      node('h2', {}, node('span', { class: 'number' }, `Kapitola ${chapter.number}`), ` ${chapter.title}`));
    for (const segment of chapter.segments) {
      entries.append(node('li', { 'data-segment': segment.id },
        link(`#${segment.id}`, `${segment.number} ${segment.heading}`)));
      const details = node('div', { class: 'segment-details' });
      const article = node('article', { class: 'panel segment', id: segment.id },
        node('header', { class: 'segment-head' },
          node('h3', {}, node('span', { class: 'number' }, segment.number), ` ${segment.heading}`),
          ...(segment.verified ? [node('span', { class: 'badge' }, 'ověřeno testem')] : []),
          copyButton(segment.id)),
        routeView(segment),
        node('p', { class: 'segment-text' }, richText(segment.text, segment)),
        details);
      section.append(article);
      segmentNodes.set(segment.id, { segment, node: article, details });
      fillDetails(segment, details);
    }
    toc.append(node('li', { 'data-chapter': chapter.id }, link(`#${chapter.id}`, `${chapter.number}. ${chapter.title}`), entries));
    chapters.append(section);
  }
}

function applyFilter() {
  const query = filter.value.trim().toLocaleLowerCase('cs');
  const number = /^\d+$/.test(query) ? Number(query) : undefined;
  let shown = 0;
  for (const { segment, node: article } of segmentNodes.values()) {
    const match = !query || (number !== undefined ? routeMaps(segment.route).includes(number) || segment.text.includes(query)
      : `${segment.title} ${segment.text}`.toLocaleLowerCase('cs').includes(query));
    article.hidden = !match;
    document.querySelector<HTMLElement>(`[data-segment="${segment.id}"]`)!.hidden = !match;
    if (match) shown++;
  }
  for (const chapter of story.chapters) {
    const visible = chapter.segments.some(segment => !segmentNodes.get(segment.id)!.node.hidden);
    element(chapter.id).hidden = !visible;
    document.querySelector<HTMLElement>(`[data-chapter="${chapter.id}"]`)!.hidden = !visible;
  }
  element('story-empty').hidden = shown > 0;
}

// ——— Game data ——————————————————————————————————————————————————————————————

async function useSource(files: DataFile[] | File[], label: string) {
  const version = ++loadVersion;
  const status = element('source');
  let source: Installation;
  try {
    source = new Installation(files);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
    return;
  }
  status.textContent = `${label} · načítám mapy…`;
  const nextMaps = new Map<number, MapData>();
  const nextExits = new Map<number, MapExit[]>();
  const nextEntrances = new Map<number, Entrance[]>();
  for (const id of await source.ids('MAPDATA')) {
    try {
      const map = parseMap(id, await source.entry('MAPDATA', id));
      nextMaps.set(id, map);
      nextExits.set(id, mapExits(map, npc => npcPosition(npc, 8, 0)));
      collectEntrances(nextEntrances, map.events.blocks, `mapy ${id}`, id, map.events.zones);
    } catch { /* The map browser reports unreadable maps. */ }
  }
  for (const id of await source.ids('EVNTSET').catch(() => [])) {
    try {
      collectEntrances(nextEntrances, readEventSet(await source.entry('EVNTSET', id)).blocks, `sady událostí ${id}`);
    } catch { /* A broken set only loses its entrances. */ }
  }
  if (version !== loadVersion) return;
  maps = nextMaps;
  exits = nextExits;
  entrances = nextEntrances;
  const segments = story.chapters.flatMap(chapter => chapter.segments);
  status.textContent = `${label} · ${story.chapters.length} ${tr('kapitol', 'chapters')}, ${segments.length} ${tr('úseků', 'segments')}, ${maps.size} ${tr('map', 'maps')}`;
  const untouched = scrollY === linkedScroll;
  refreshDetails();
  // The map cards change the page height; keep a linked segment in view unless the reader has scrolled.
  if (untouched) scrollToHash();
}

function refreshDetails() {
  for (const { segment, details } of segmentNodes.values()) fillDetails(segment, details);
}

for (const [input, key, fallback] of [[playLight, 'maps-play-light', '1'], [playDebug, 'maps-play-debug', '0']] as const) {
  input.checked = (stored(key) ?? fallback) === '1';
  input.addEventListener('change', () => {
    store(key, input.checked ? '1' : '0');
    refreshDetails();
  });
}
filter.addEventListener('input', applyFilter);
document.addEventListener('click', event => {
  if (!coordMenu.hidden && !coordMenu.contains(event.target as Node)) coordMenu.hidden = true;
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') coordMenu.hidden = true; });
const directory = element<HTMLInputElement>('directory');
element('choose-directory').addEventListener('click', () => directory.click());
directory.addEventListener('change', () => {
  const files = Array.from(directory.files ?? []);
  directory.value = '';
  if (files.length) void useSource(files, 'Vybraná složka');
});

translatePage();
// The content is built by script, so the browser could not scroll to the linked segment on its own.
const scrollToHash = () => { if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView(); };
render();
scrollToHash();
const linkedScroll = scrollY;
void knownDataFiles('../').then(known => {
  const files = known?.files;
  if (files) return useSource(files, tr('Místní instalace Albionu', 'Local Albion installation'));
  element('source').textContent = tr('Bez dat hry: příběh je k dispozici, přechody a odkazy na hraní ne. Vyberte složku Albionu.', 'Without game data: story notes are shown, map links and transitions are hidden. Choose your Albion folder.');
}).catch(error => {
  element('source').textContent = error instanceof Error ? error.message : String(error);
});
