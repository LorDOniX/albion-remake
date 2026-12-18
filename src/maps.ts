import './xld.css';
import './maps.css';
import './context-menu.css';
import './font.css';
import { Installation, rgba, type DataFile, type IndexedImage } from './assets.ts';
import { tr, translatePage } from './lang.ts';
import { knownDataFiles } from './stored-data.ts';
import { ENCOUNTER, formatText, readEventSet, word } from './events.ts';
import { combatBackgroundAt, FIRST_WALL, loadWorld, parseMap, type MapData, type World } from './map.ts';
import { MAP_NAMES } from './map-names.ts';
import { chainBlocks, chainKind, collectEntrances, describeBlock, EVENT_KINDS, exitTarget, NPC_TYPES, triggerNames,
  type Entrance, type EventKind, type ExitTarget } from './map-overview.ts';
import { npcPosition, type MapNpc } from './npcs.ts';
import { collision2D, npcSpriteKey, overlayAt, TILE_SIZE, TILE_SOLID, underlayAt } from './tiles.ts';
import { openPracticeSetup } from './combat-preview.ts';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const list = element('maps');
const filter = element<HTMLInputElement>('map-filter');
const sourceStatus = element('source');
const mapStatus = element('map-status');
const viewport = element('viewport');
const stage = element('stage');
const canvas = element<HTMLCanvasElement>('map-canvas');
const overlay = document.getElementById('overlay') as unknown as SVGSVGElement;
const tooltip = element('tooltip');
const play = element<HTMLAnchorElement>('play');
const practice = element<HTMLButtonElement>('practice-combat');
const prevButton = element<HTMLButtonElement>('map-prev');
const nextButton = element<HTMLButtonElement>('map-next');
const cellBody = element('cell-body');
const playLight = element<HTMLInputElement>('play-light');
const playDebug = element<HTMLInputElement>('play-debug');

const SVG = 'http://www.w3.org/2000/svg';
const CELL = TILE_SIZE;
const MARGIN = 2;
// The NPC position the browser shows: where path NPCs stand at 8:00, the game's start hour.
const SHOWN_HOUR = 8;
const KIND_COLORS: Record<EventKind, string> = {
  exit: '#3fbf5f', end: '#ff4fd8', encounter: '#ff4a3d', chest: '#ffc93c', door: '#c98a4b',
  script: '#c6a2ff', talk: '#5fd4ff', text: '#4c8dff', other: '#4c8dff',
};
const ENTRANCE_COLOR = '#2bd56d';
const NPC_COLOR = '#b25cff';
const MONSTER_COLOR = '#ff4a3d';

interface Summary { id: number; map?: MapData; error?: string }
interface Zone { x: number; y: number; triggers: number; block: number; kind: EventKind; exit?: ExitTarget }
interface Shown {
  id: number;
  map: MapData;
  world?: World;
  worldError?: string;
  texts: string[];
  zones: Zone[];
  npcs: { npc: MapNpc; x: number; y: number }[];
  entrances: Entrance[];
}

const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } };

let source: Installation | undefined;
let summaries: Summary[] = [];
let entrances = new Map<number, Entrance[]>();
let shown: Shown | undefined;
let activeId: number | undefined;
let selectedCell: { x: number; y: number } | undefined;
let loadVersion = 0;
let kindFilter = '';
let mode: 'graphics' | 'schema' = stored('maps-mode') === 'schema' ? 'schema' : 'graphics';
let zoom: number | 'fit' = stored('maps-zoom') && stored('maps-zoom') !== 'fit' ? Number(stored('maps-zoom')) : 'fit';
const layers = new Set((stored('maps-layers') ?? 'grid,events,npcs,labels').split(',').filter(Boolean));

// Text formatting codes (dialogue.ts parseDialogueText) shown as plain text; variables such as {LEAD} stay.
const plainText = (text: string) => formatText(text)
  .replace(/\{WORD\s*([^{}]*)\}/g, '$1')
  .replace(/\{(?:INK +\d+|BLOK\d{3}|HIGH|BIG|FAT|FAHI|TECF|NORS|CNTR|LEFT|JUST|RGHT)\s*\}/g, '')
  .replace(/[ \t]+\n/g, '\n').trim();

const mapName = (id: number) => MAP_NAMES.get(id);
const mapTitle = (id: number) => `${tr('Mapa', 'Map')} ${id}${mapName(id) ? ` · ${mapName(id)}` : ''}`;

// ——— Loading ————————————————————————————————————————————————————————————————

async function useSource(files: DataFile[] | File[], label: string) {
  const version = ++loadVersion;
  try {
    source = new Installation(files);
    practice.disabled = true;
  } catch (error) {
    sourceStatus.textContent = error instanceof Error ? error.message : String(error);
    return;
  }
  const current = source;
  sourceStatus.textContent = `${label} · načítám mapy…`;
  const ids = await current.ids('MAPDATA');
  const next: Summary[] = [];
  const found = new Map<number, Entrance[]>();
  for (const id of ids) {
    try {
      const map = parseMap(id, await current.entry('MAPDATA', id));
      next.push({ id, map });
      collectEntrances(found, map.events.blocks, `mapy ${id}`, id, map.events.zones);
    } catch (error) {
      next.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  // Dialogues and item uses can move the party too (e.g. the lights of Dji Cantos).
  for (const id of await current.ids('EVNTSET').catch(() => [])) {
    try {
      collectEntrances(found, readEventSet(await current.entry('EVNTSET', id)).blocks, `sady událostí ${id}`);
    } catch { /* A broken set only loses its entrances. */ }
  }
  if (version !== loadVersion) return;
  summaries = next;
  entrances = found;
  const counts: Record<string, number> = { '2d': 0, '3d': 0 };
  for (const { map } of next) if (map) counts[map.kind]++;
  sourceStatus.textContent = `${label} · ${next.length} map (${counts['2d']} 2D, ${counts['3d']} 3D)`;
  showList();
  const requested = Number(new URLSearchParams(location.search).get('map'));
  const first = summaries.find(summary => summary.id === requested) ?? summaries.find(summary => summary.map);
  if (first) void openMap(first.id, requestedCell());
}

function requestedCell() {
  const params = new URLSearchParams(location.search);
  const x = Number(params.get('x')), y = Number(params.get('y'));
  return x > 0 && y > 0 ? { x, y } : undefined;
}

// ——— Map list ———————————————————————————————————————————————————————————————

function visibleSummaries() {
  const query = filter.value.trim().toLocaleLowerCase('cs');
  return summaries.filter(({ id, map }) => (!kindFilter || map?.kind === kindFilter)
    && (!query || String(id).includes(query) || mapName(id)?.toLocaleLowerCase('cs').includes(query)));
}

function showList() {
  const rows = visibleSummaries().map(({ id, map, error }) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.index = String(id);
    button.setAttribute('aria-pressed', String(activeId === id));
    const name = document.createElement('strong');
    name.textContent = mapName(id) ? `${id} · ${mapName(id)}` : String(id);
    const detail = document.createElement('span');
    detail.textContent = map
      ? `${map.kind.toUpperCase()} · ${map.width} × ${map.height}${map.npcs.length ? ` · ${map.npcs.length} postav` : ''}`
      : `Chyba: ${error}`;
    button.append(name, detail);
    button.addEventListener('click', () => void openMap(id));
    item.append(button);
    return item;
  });
  list.replaceChildren(...rows);
  element('map-count').textContent = rows.length === summaries.length ? String(rows.length) : `${rows.length} / ${summaries.length}`;
  const empty = element('map-empty');
  empty.hidden = rows.length > 0;
  empty.textContent = summaries.length ? 'Filtru neodpovídá žádná mapa.' : 'Vyberte složku Albionu.';
  markSelected();
  updateNav();
}

function markSelected() {
  for (const button of list.querySelectorAll<HTMLButtonElement>('button')) {
    const active = Number(button.dataset.index) === activeId;
    button.setAttribute('aria-pressed', String(active));
    if (!active) continue;
    const top = button.offsetTop - list.offsetTop, bottom = top + button.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 4;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
  }
}

function neighbour(step: -1 | 1) {
  const ids = visibleSummaries().filter(summary => summary.map).map(summary => summary.id);
  const id = activeId ?? -1;
  return step < 0 ? ids.filter(other => other < id).at(-1) : ids.find(other => other > id);
}

function updateNav() {
  prevButton.disabled = neighbour(-1) === undefined;
  nextButton.disabled = neighbour(1) === undefined;
}

function step(direction: -1 | 1) {
  const id = neighbour(direction);
  if (id !== undefined) void openMap(id);
}

// ——— Opening a map ——————————————————————————————————————————————————————————

async function openMap(id: number, cell?: { x: number; y: number }) {
  const summary = summaries.find(entry => entry.id === id);
  if (!source || !summary) return;
  const version = ++loadVersion;
  practice.disabled = true;
  activeId = id;
  const params = new URLSearchParams({ map: String(id) });
  history.replaceState(null, '', `?${params}`);
  element('map-title').textContent = mapTitle(id);
  if (!summary.map) {
    shown = undefined;
    element('map-meta').textContent = '';
    showStatus(`Mapu nelze přečíst: ${summary.error}`);
    stage.hidden = true;
    markSelected();
    updateNav();
    return;
  }
  const map = summary.map;
  showStatus(`Načítám mapu ${id}…`);
  markSelected();
  updateNav();
  const current = source;
  const [world, texts] = await Promise.all([
    loadWorld(current, id).catch((error: unknown) => error instanceof Error ? error : new Error(String(error))),
    current.mapTexts(id).then(texts => texts.map(plainText)).catch(() => [] as string[]),
  ]);
  if (version !== loadVersion) return;

  const zones: Zone[] = [];
  const { blocks } = map.events;
  for (let y = 1; y < map.events.zones.length; y++) {
    for (const zone of map.events.zones[y]) {
      if (!blocks[zone.block]) continue;
      zones.push({ ...zone, y, ...chainKind(blocks, zone.block) });
    }
  }
  const npcs = map.npcs.flatMap(npc => {
    const at = npcPosition(npc, SHOWN_HOUR, 0);
    return at && at.x >= 1 && at.y >= 1 && at.x <= map.width && at.y <= map.height
      ? [{ npc, x: Math.round(at.x), y: Math.round(at.y) }] : [];
  });
  const here = (entrances.get(id) ?? []).filter(entry => entry.x <= map.width && entry.y <= map.height);
  shown = { id, map, texts, zones, npcs, entrances: here,
    world: world instanceof Error ? undefined : world, worldError: world instanceof Error ? world.message : undefined };
  selectedCell = cell && cell.x <= map.width && cell.y <= map.height ? cell : undefined;
  practice.disabled = false;

  const meta = [`${map.kind.toUpperCase()} · ${map.width} × ${map.height}`,
    map.kind === '3d' ? `labyrint ${map.layoutId}` : `sada dlaždic ${map.layoutId}`, `paleta ${map.paletteId}`,
    `${map.npcs.length} postav`, `${zones.length} políček s událostmi`];
  if (here.length) meta.push(`vstupy z: ${[...new Set(here.map(entry => entry.fromMap ?? entry.from))].join(', ')}`);
  element('map-meta').textContent = meta.join(' · ');
  showStatus(shown.worldError ? `Grafiku mapy nelze načíst (${shown.worldError}), zobrazuji schéma.` : '');
  stage.hidden = false;
  updatePlay();
  drawMap();
  drawOverlay();
  applyZoom();
  showLegend();
  showCell();
  fitHeights();
  applyZoom();
  if (selectedCell) scrollToCell(selectedCell);
  else viewport.scrollTo(0, 0);
}

function showStatus(text: string) {
  mapStatus.textContent = text;
  mapStatus.hidden = !text;
}

function gameLink(id: number, x?: number, y?: number) {
  const params = new URLSearchParams({ map: String(id) });
  if (x && y) {
    params.set('x', String(x));
    params.set('y', String(y));
  }
  // The game reads these for the session only (main.ts): full light and the debug panel.
  params.set('light', playLight.checked ? '1' : '0');
  if (playDebug.checked) params.set('debug', '1');
  return `../?${params}`;
}

function updatePlay() {
  if (!shown) return;
  const entrance = shown.entrances[0];
  play.hidden = false;
  play.href = gameLink(shown.id, entrance?.x, entrance?.y);
  play.textContent = entrance ? `Hrát od vstupu (${entrance.x}, ${entrance.y})` : 'Hrát na této mapě';
  play.title = entrance ? `Vstup z ${entrance.from}` : 'Začne na výchozím místě mapy.';
}

// ——— Map image ——————————————————————————————————————————————————————————————

function imageCanvas(image: IndexedImage, palette: Uint8Array, frame = 0, transparent?: number) {
  const result = document.createElement('canvas');
  result.width = image.width;
  result.height = image.height;
  result.getContext('2d')!.putImageData(
    new ImageData(rgba(image.frames[frame], palette, transparent), image.width, image.height), 0, 0);
  return result;
}

function drawMap() {
  if (!shown) return;
  const { map, world } = shown;
  canvas.width = map.width * CELL;
  canvas.height = map.height * CELL;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  if (mode === 'schema' || !world) drawSchema(ctx, map, world);
  else if (world.kind === '2d') draw2D(ctx, world);
  else draw3D(ctx, world);
}

function drawSchema(ctx: CanvasRenderingContext2D, map: MapData, world?: World) {
  ctx.fillStyle = '#cfd0cc';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const offset = (y * map.width + x) * 3;
      let fill: string | undefined;
      let object = false;
      if (map.kind === '2d') {
        if (underlayAt(map.cells, offset) < 2 && overlayAt(map.cells, offset) < 2) continue;
        fill = world?.kind === '2d' && collision2D(world, x, y) & TILE_SOLID ? '#444' : '#eee';
      } else {
        const contents = map.cells[offset];
        if (contents >= FIRST_WALL) {
          const wall = world?.kind === '3d' ? world.walls.get(contents) : undefined;
          fill = wall && (wall.translucent || wall.transparentIndex !== undefined) ? '#7f95a3' : '#444';
        } else if (map.cells[offset + 1] || contents) {
          fill = '#eee';
          object = contents > 0;
        }
      }
      if (!fill) continue;
      ctx.fillStyle = fill;
      ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
      if (object) {
        ctx.fillStyle = '#d68a2a';
        ctx.beginPath();
        ctx.arc(x * CELL + CELL / 2, y * CELL + CELL / 2, CELL * .22, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

function draw2D(ctx: CanvasRenderingContext2D, world: Extract<World, { kind: '2d' }>) {
  const { map, tiles, palette } = world;
  ctx.fillStyle = '#0d0e0e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const cache = new Map<string, HTMLCanvasElement | undefined>();
  const tile = (id: number, masked: boolean) => {
    const key = `${id}:${masked}`;
    if (!cache.has(key)) {
      const surface = tiles.get(id)?.surface;
      cache.set(key, surface && imageCanvas(surface, palette, 0, masked ? 0 : undefined));
    }
    return cache.get(key);
  };
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const offset = (y * map.width + x) * 3;
      const under = tile(underlayAt(map.cells, offset), false);
      const over = tile(overlayAt(map.cells, offset), true);
      if (under) ctx.drawImage(under, x * CELL, y * CELL);
      if (over) ctx.drawImage(over, x * CELL, y * CELL);
    }
  }
  if (!layers.has('npcs') || !shown) return;
  for (const { npc, x, y } of shown.npcs) {
    const art = world.npcSprites.get(npcSpriteKey(npc));
    if (!art) continue;
    // The standing frame facing south, placed like MapScene2D draws actors.
    const frame = art.frames.length >= 12 ? 7 : 0;
    ctx.drawImage(imageCanvas(art, palette, frame, 0), (x - 1) * CELL, y * CELL - art.height);
  }
}

function draw3D(ctx: CanvasRenderingContext2D, world: Extract<World, { kind: '3d' }>) {
  const { map, lab, palette } = world;
  ctx.fillStyle = '#0d0e0e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const cache = new Map<string, HTMLCanvasElement>();
  const picture = (key: string, image: IndexedImage, transparent?: number) => {
    let result = cache.get(key);
    if (!result) cache.set(key, result = imageCanvas(image, palette, 0, transparent));
    return result;
  };
  const groupImage = (group: number) => {
    const parts = (lab.groups[group - 1] ?? []).map(part => world.objects.get(part.id)).filter(Boolean);
    const biggest = parts.sort((a, b) => b!.width * b!.height - a!.width * a!.height)[0];
    return biggest && { image: picture(`o:${biggest.label}`, biggest, 0), width: biggest.width, height: biggest.height };
  };
  const contain = (image: { image: HTMLCanvasElement; width: number; height: number }, x: number, y: number) => {
    const scale = Math.min(CELL / image.width, CELL / image.height);
    const width = image.width * scale, height = image.height * scale;
    ctx.drawImage(image.image, x * CELL + (CELL - width) / 2, y * CELL + CELL - height, width, height);
  };
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const offset = (y * map.width + x) * 3;
      const [contents, floorId] = map.cells.subarray(offset, offset + 2);
      const floor = world.floors.get(floorId);
      if (floor) ctx.drawImage(picture(`f:${floorId}`, floor), x * CELL, y * CELL, CELL, CELL);
      if (contents >= FIRST_WALL) {
        const wall = world.walls.get(contents);
        if (!wall) continue;
        ctx.globalAlpha = wall.translucent ? .6 : 1;
        ctx.drawImage(picture(`w:${contents}`, wall, wall.transparentIndex), x * CELL, y * CELL, CELL, CELL);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = 'rgba(0, 0, 0, .55)';
        ctx.strokeRect(x * CELL + .5, y * CELL + .5, CELL - 1, CELL - 1);
      } else if (contents) {
        const image = groupImage(contents);
        if (image) contain(image, x, y);
      }
    }
  }
  if (layers.has('npcs') && shown) {
    for (const { npc, x, y } of shown.npcs) {
      const image = groupImage(npc.graphic);
      if (image) contain(image, x - 1, y - 1);
    }
  }
}

// ——— Overlay ————————————————————————————————————————————————————————————————

function svg<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>, parent?: Element) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  parent?.append(node);
  return node;
}

function label(parent: Element, x: number, y: number, text: string, color = '#fff', size = .5, anchor = 'middle', axis = false) {
  const node = svg('text', { x, y, fill: color, 'font-size': size, 'text-anchor': anchor, 'dominant-baseline': 'central',
    'font-family': 'Arial, sans-serif', 'font-weight': 700,
    ...axis ? { class: 'axis' } : { stroke: '#000', 'stroke-width': size * .22, 'paint-order': 'stroke', 'stroke-linejoin': 'round' } }, parent);
  node.textContent = text;
  return node;
}

function drawOverlay() {
  if (!shown) return;
  const { map, zones, npcs } = shown;
  const { width: W, height: H } = map;
  overlay.setAttribute('viewBox', `${-MARGIN} ${-MARGIN} ${W + 2 * MARGIN} ${H + 2 * MARGIN}`);
  overlay.replaceChildren();
  const group = (name: string) => svg('g', { 'data-layer': name }, overlay);

  const grid = group('grid');
  let lines = '';
  for (let x = 0; x <= W; x++) lines += `M${x} 0V${H}`;
  for (let y = 0; y <= H; y++) lines += `M0 ${y}H${W}`;
  const gridColor = mode === 'schema' || !shown.world ? '#bdbdb8' : 'rgba(255,255,255,.18)';
  svg('path', { class: 'gridlines', d: lines, stroke: gridColor, 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke', fill: 'none' }, grid);
  for (let x = 5; x <= W; x += 5) for (const at of [-.7, H + .7]) label(grid, x - .5, at, String(x), '#d9d4c6', .7, 'middle', true);
  for (let y = 5; y <= H; y += 5) {
    label(grid, -.3, y - .5, String(y), '#d9d4c6', .7, 'end', true);
    label(grid, W + .3, y - .5, String(y), '#d9d4c6', .7, 'start', true);
  }

  const events = group('events');
  const eventLabels = group('labels');
  const byCell = new Map<string, Zone[]>();
  for (const zone of zones) {
    const key = `${zone.x},${zone.y}`;
    byCell.set(key, [...byCell.get(key) ?? [], zone]);
  }
  const priority: EventKind[] = ['exit', 'end', 'encounter', 'chest', 'door', 'script', 'talk', 'text', 'other'];
  for (const cell of byCell.values()) {
    const zone = cell.sort((a, b) => priority.indexOf(a.kind) - priority.indexOf(b.kind))[0];
    const color = KIND_COLORS[zone.kind];
    // Plain texts and other events are the bulk of a town; keep them lighter than exits, chests and fights.
    const minor = zone.kind === 'text' || zone.kind === 'other';
    svg('rect', { x: zone.x - .92, y: zone.y - .92, width: .84, height: .84, rx: .1, fill: color,
      'fill-opacity': minor ? .1 : .25, stroke: color, 'stroke-opacity': minor ? .75 : 1, 'stroke-width': minor ? 1.2 : 2,
      'vector-effect': 'non-scaling-stroke' }, events);
    if (zone.kind === 'exit' && zone.exit && zone.exit.mapId && zone.exit.mapId !== shown.id) {
      label(eventLabels, zone.x - .5, zone.y - .5, String(zone.exit.mapId), '#b9ffc8', .48);
    } else if (zone.kind === 'end') label(eventLabels, zone.x - .5, zone.y - .5, '■', color, .5);
  }

  const entranceGroup = group('events');
  const seen = new Set<string>();
  for (const entrance of shown.entrances) {
    const key = `${entrance.x},${entrance.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { x, y } = entrance;
    svg('rect', { x: x - 1, y: y - 1, width: 1, height: 1, fill: ENTRANCE_COLOR, 'fill-opacity': .85,
      stroke: '#0b3b1c', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, entranceGroup);
    label(entranceGroup, x - .5, y - .5, 'S', '#fff', .62);
    const sources = shown.entrances.filter(other => other.x === x && other.y === y).map(other => other.fromMap ?? '•');
    label(eventLabels, x - .5, y + .35, `z ${[...new Set(sources)].join(', ')}`, '#b9ffc8', .4);
  }

  const people = group('npcs');
  for (const { npc, x, y } of npcs) {
    const color = npc.type === 2 ? MONSTER_COLOR : NPC_COLOR;
    svg('circle', { cx: x - .5, cy: y - .5, r: .36, fill: 'none', stroke: color, 'stroke-width': 2.5,
      'vector-effect': 'non-scaling-stroke' }, people);
    label(eventLabels, x - .5, y - 1.08, String(npc.slot + 1), '#f3dcff', .38);
  }

  const marks = group('selection');
  if (selectedCell) {
    svg('rect', { x: selectedCell.x - 1, y: selectedCell.y - 1, width: 1, height: 1, fill: 'none', stroke: '#fff',
      'stroke-width': 2.5, 'vector-effect': 'non-scaling-stroke' }, marks);
  }
  svg('rect', { id: 'hover', x: 0, y: 0, width: 1, height: 1, fill: 'rgba(255,255,255,.15)', stroke: '#ffe28a',
    'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke', display: 'none' }, marks);
  applyLayers();
}

function applyLayers() {
  for (const node of overlay.querySelectorAll('[data-layer]')) {
    const name = node.getAttribute('data-layer')!;
    if (['grid', 'events', 'npcs', 'labels'].includes(name)) {
      node.setAttribute('display', layers.has(name) ? 'inline' : 'none');
    }
  }
  for (const input of document.querySelectorAll<HTMLInputElement>('[data-layer]')) input.checked = layers.has(input.dataset.layer!);
}

function showLegend() {
  if (!shown) return;
  const items: [string, string, string][] = [];
  if (shown.entrances.length) items.push(['entrance', ENTRANCE_COLOR, 'S vstup z jiné mapy']);
  const kinds = new Set(shown.zones.map(zone => zone.kind));
  for (const kind of Object.keys(EVENT_KINDS) as EventKind[]) {
    if (kinds.has(kind)) items.push(['event', KIND_COLORS[kind], kind === 'exit' ? 'přechod (číslo cílové mapy)' : EVENT_KINDS[kind]]);
  }
  if (shown.npcs.some(({ npc }) => npc.type !== 2)) items.push(['npc', NPC_COLOR, 'postava (číslo slotu)']);
  if (shown.npcs.some(({ npc }) => npc.type === 2)) items.push(['npc', MONSTER_COLOR, 'nestvůra']);
  if (mode === 'schema' || !shown.world) {
    items.push(['wall', '#444', shown.map.kind === '3d' ? 'zeď' : 'neprůchodné']);
    if (shown.map.kind === '3d') items.push(['object', '#d68a2a', 'objekt']);
  }
  element('legend').replaceChildren(...items.map(([shape, color, text]) => {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = `swatch ${shape}`;
    swatch.style.setProperty('--color', color);
    item.append(swatch, text);
    return item;
  }));
}

// ——— Zoom and pointer ———————————————————————————————————————————————————————

function currentZoom() {
  if (!shown) return 1;
  if (zoom !== 'fit') return zoom;
  const width = (shown.map.width + 2 * MARGIN) * CELL, height = (shown.map.height + 2 * MARGIN) * CELL;
  return Math.min(4, (viewport.clientWidth - 2) / width, Math.max(240, viewport.clientHeight - 2) / height);
}

function applyZoom() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
    button.setAttribute('aria-pressed', String(button.dataset.zoom === String(zoom)));
  }
  if (!shown) return;
  const scale = currentZoom();
  const cell = CELL * scale;
  const { width, height } = shown.map;
  stage.style.width = `${(width + 2 * MARGIN) * cell}px`;
  stage.style.height = `${(height + 2 * MARGIN) * cell}px`;
  Object.assign(canvas.style, { left: `${MARGIN * cell}px`, top: `${MARGIN * cell}px`,
    width: `${width * cell}px`, height: `${height * cell}px` });
  canvas.classList.toggle('smooth', scale < 1);
  // Axis numbers keep a readable size instead of growing with the cells.
  stage.style.setProperty('--axis-size', `${Math.min(.7, 13 / cell)}px`);
  stage.classList.toggle('tiny', cell < 10);
}

function cellAt(event: PointerEvent | MouseEvent) {
  if (!shown) return;
  const rect = stage.getBoundingClientRect();
  const cell = rect.width / (shown.map.width + 2 * MARGIN);
  const x = Math.floor((event.clientX - rect.left) / cell) - MARGIN + 1;
  const y = Math.floor((event.clientY - rect.top) / cell) - MARGIN + 1;
  return x >= 1 && y >= 1 && x <= shown.map.width && y <= shown.map.height ? { x, y } : undefined;
}

function scrollToCell({ x, y }: { x: number; y: number }) {
  if (!shown) return;
  const cell = stage.getBoundingClientRect().width / (shown.map.width + 2 * MARGIN);
  viewport.scrollTo({ left: (x + MARGIN - .5) * cell - viewport.clientWidth / 2, top: (y + MARGIN - .5) * cell - viewport.clientHeight / 2 });
}

function cellSummary(x: number, y: number) {
  if (!shown) return '';
  const parts = [`${x}, ${y}`];
  const { map } = shown;
  const offset = ((y - 1) * map.width + x - 1) * 3;
  if (map.kind === '3d') {
    const contents = map.cells[offset];
    if (contents >= FIRST_WALL) parts.push(`zeď ${contents}`);
    else if (contents) parts.push(`objekty ${contents}`);
  }
  for (const entrance of shown.entrances.filter(entry => entry.x === x && entry.y === y)) parts.push(`vstup z ${entrance.from}`);
  for (const zone of shown.zones.filter(entry => entry.x === x && entry.y === y)) {
    const first = map.events.blocks[zone.block];
    parts.push(`${triggerNames(zone.triggers).join('/')}: ${describeBlock(first.data, shown.id, shown.texts)}`);
  }
  for (const { npc } of shown.npcs.filter(entry => entry.x === x && entry.y === y)) {
    parts.push(npc.type === 2 ? `Skupina nepřátel ${npc.id}` : `${NPC_TYPES[npc.type] ?? `typ ${npc.type}`} ${npc.slot + 1}`);
  }
  return parts.join('\n');
}

// ——— Cell detail ————————————————————————————————————————————————————————————

function practiceGroupButton(current: Shown, group: number, cell?: { x: number; y: number }, backdrop = 0) {
  const installation = source;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary cell-practice';
  button.textContent = 'Cvičný souboj';
  button.setAttribute('aria-label', `Cvičný souboj se skupinou ${group}`);
  button.addEventListener('click', () => {
    if (!installation || source !== installation || shown !== current || activeId !== current.id || practice.disabled) return;
    const background = backdrop || (cell && current.world ? combatBackgroundAt(current.world, cell) : current.map.combatBackground);
    void openPracticeSetup(installation, current.map, { group, background, cell });
  });
  return button;
}

function chainList(start: number, cell?: { x: number; y: number }) {
  if (!shown) return document.createElement('ol');
  const { blocks, chains } = shown.map.events;
  const items = document.createElement('ol');
  items.className = 'chain';
  for (const index of chainBlocks(blocks, start)) {
    const { data } = blocks[index];
    const item = document.createElement('li');
    item.textContent = describeBlock(data, shown.id, shown.texts);
    item.title = `Blok ${index}`;
    if (data[0] === ENCOUNTER) {
      const group = word(data, 6);
      if (group) item.append(practiceGroupButton(shown, group, cell, word(data, 8)));
    }
    const exit = exitTarget(data, shown.id);
    if (exit && exit.mapId !== shown.id && !exit.end && !exit.relative) {
      const link = document.createElement('a');
      link.href = `?map=${exit.mapId}${exit.x && exit.y ? `&x=${exit.x}&y=${exit.y}` : ''}`;
      link.textContent = 'zobrazit';
      link.addEventListener('click', event => { event.preventDefault(); void openMap(exit.mapId, exit.x && exit.y ? { x: exit.x, y: exit.y } : undefined); });
      item.append(' · ', link);
    }
    items.append(item);
  }
  const chain = chains.indexOf(start);
  if (chain >= 0) items.dataset.chain = String(chain);
  return items;
}

function section(title: string, ...content: (Node | string)[]) {
  const block = document.createElement('section');
  const heading = document.createElement('h3');
  heading.textContent = title;
  block.append(heading, ...content);
  return block;
}

function paragraph(text: string) {
  const node = document.createElement('p');
  node.textContent = text;
  return node;
}

function showCell() {
  if (!shown) return;
  const { map } = shown;
  const parts: Node[] = [];
  if (!selectedCell) {
    element('cell-title').textContent = 'Celá mapa';
    element('cell-meta').textContent = 'Klikněte do mapy pro detail políčka.';
    if (shown.entrances.length) {
      const items = document.createElement('ul');
      for (const entrance of shown.entrances) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = '#';
        link.textContent = `(${entrance.x}, ${entrance.y})`;
        link.addEventListener('click', event => { event.preventDefault(); selectCell(entrance, true); });
        item.append(link, ` · z ${entrance.from}`);
        items.append(item);
      }
      parts.push(section('Vstupy', items));
    }
    const globals = map.events.zones[0]?.filter(zone => map.events.blocks[zone.block]) ?? [];
    if (globals.length) {
      parts.push(section('Události celé mapy', ...globals.map(zone =>
        section(triggerNames(zone.triggers).join(', ') || 'bez spouštěče', chainList(zone.block)))));
    }
    const hidden = map.npcs.filter(npc => !shown!.npcs.some(entry => entry.npc === npc));
    if (hidden.length) {
      parts.push(section('Postavy bez pozice v 8:00', paragraph(hidden.map(npc => `${npc.slot + 1}`).join(', '))));
    }
    if (!parts.length) parts.push(paragraph('Mapa nemá vstupy ani globální události.'));
    cellBody.replaceChildren(...parts);
    return;
  }
  const { x, y } = selectedCell;
  element('cell-title').textContent = `Políčko ${x}, ${y}`;
  const offset = ((y - 1) * map.width + x - 1) * 3;
  const facts: string[] = [];
  if (map.kind === '2d') {
    facts.push(`podklad ${underlayAt(map.cells, offset)}`, `překryv ${overlayAt(map.cells, offset)}`);
    if (shown.world?.kind === '2d') facts.push(collision2D(shown.world, x - 1, y - 1) & TILE_SOLID ? 'neprůchodné' : 'průchodné');
  } else {
    const [contents, floor, ceiling] = map.cells.subarray(offset, offset + 3);
    if (contents >= FIRST_WALL) facts.push(`zeď ${contents}`);
    else if (contents) facts.push(`skupina objektů ${contents}`);
    facts.push(`podlaha ${floor}`, `strop ${ceiling}`);
  }
  element('cell-meta').textContent = facts.join(' · ');

  const link = document.createElement('a');
  link.className = 'button';
  link.href = gameLink(shown.id, x, y);
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'Spustit hru na tomto políčku';
  parts.push(link);

  for (const entrance of shown.entrances.filter(entry => entry.x === x && entry.y === y)) {
    parts.push(section('Vstup', paragraph(`Sem vede přechod z ${entrance.from}.`)));
  }
  for (const zone of shown.zones.filter(entry => entry.x === x && entry.y === y)) {
    const chain = map.events.chains.indexOf(zone.block);
    parts.push(section(`Událost · ${triggerNames(zone.triggers).join(', ') || 'bez spouštěče'}`,
      paragraph(`${EVENT_KINDS[zone.kind]} · ${chain >= 0 ? `řetězec ${chain}, ` : ''}blok ${zone.block}`), chainList(zone.block, { x, y })));
  }
  for (const { npc } of shown.npcs.filter(entry => entry.x === x && entry.y === y)) {
    const enemy = npc.type === 2;
    const actor = enemy ? `Skupina nepřátel ${npc.id}` : `${NPC_TYPES[npc.type] ?? `typ ${npc.type}`} · postava ${npc.id}`;
    const content: Node[] = [paragraph(`${actor} · grafika ${npc.graphic} · pohyb ${npc.movement}`)];
    if (enemy) content.push(practiceGroupButton(shown, npc.id, { x, y }));
    if (map.events.blocks[npc.event] && npc.triggers) {
      content.push(paragraph(`Spouštěče: ${triggerNames(npc.triggers).join(', ')}`), chainList(npc.event, { x, y }));
    }
    parts.push(section(`Slot ${npc.slot + 1}`, ...content));
  }
  if (parts.length === 1) parts.push(paragraph('Na políčku nejsou události ani postavy.'));
  cellBody.replaceChildren(...parts);
}

function selectCell(cell: { x: number; y: number } | undefined, scroll = false) {
  if (!shown) return;
  selectedCell = cell;
  const params = new URLSearchParams({ map: String(shown.id) });
  if (cell) {
    params.set('x', String(cell.x));
    params.set('y', String(cell.y));
  }
  history.replaceState(null, '', `?${params}`);
  drawOverlay();
  showCell();
  if (cell && scroll) scrollToCell(cell);
}

// ——— Export —————————————————————————————————————————————————————————————————

async function downloadPng() {
  if (!shown) return;
  const { map } = shown;
  const scale = Math.max(1, Math.min(4, Math.floor(8192 / ((Math.max(map.width, map.height) + 2 * MARGIN) * CELL))));
  const cell = CELL * scale;
  const output = document.createElement('canvas');
  output.width = (map.width + 2 * MARGIN) * cell;
  output.height = (map.height + 2 * MARGIN) * cell;
  const ctx = output.getContext('2d')!;
  ctx.fillStyle = '#171819';
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, MARGIN * cell, MARGIN * cell, map.width * cell, map.height * cell);
  const copy = overlay.cloneNode(true) as SVGSVGElement;
  copy.querySelector('#hover')?.remove();
  copy.setAttribute('width', String(output.width));
  copy.setAttribute('height', String(output.height));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    ctx.drawImage(image, 0, 0);
  } finally {
    URL.revokeObjectURL(url);
  }
  const blob = await new Promise<Blob | null>(resolve => output.toBlob(resolve, 'image/png'));
  if (!blob) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `mapa-${shown.id}.png`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

// ——— Events —————————————————————————————————————————————————————————————————

practice.addEventListener('click', () => {
  if (source && shown) void openPracticeSetup(source, shown.map);
});
filter.addEventListener('input', showList);
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-kind]')) {
  button.addEventListener('click', () => {
    kindFilter = button.dataset.kind!;
    for (const other of document.querySelectorAll<HTMLButtonElement>('[data-kind]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    showList();
  });
}
list.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  step(event.key === 'ArrowUp' ? -1 : 1);
  list.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true });
});
prevButton.addEventListener('click', () => step(-1));
nextButton.addEventListener('click', () => step(1));
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
  button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  button.addEventListener('click', () => {
    mode = button.dataset.mode as typeof mode;
    store('maps-mode', mode);
    for (const other of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    drawMap();
    drawOverlay();
    showLegend();
    fitHeights();
  });
}
for (const input of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
  input.addEventListener('change', () => {
    if (input.checked) layers.add(input.dataset.layer!);
    else layers.delete(input.dataset.layer!);
    store('maps-layers', [...layers].join(','));
    applyLayers();
    if (input.dataset.layer === 'npcs' && mode === 'graphics') drawMap();
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
  button.addEventListener('click', () => {
    const value = button.dataset.zoom!;
    const before = selectedCell;
    zoom = value === 'fit' ? 'fit' : Number(value);
    store('maps-zoom', String(zoom));
    applyZoom();
    if (before) scrollToCell(before);
  });
}
const downloadButton = element<HTMLButtonElement>('download');
downloadButton.addEventListener('click', async () => {
  if (downloadButton.disabled) return;
  downloadButton.disabled = true;
  downloadButton.textContent = 'Připravuji PNG…';
  try {
    await downloadPng();
  } catch (error) {
    showStatus(`PNG se nepodařilo vytvořit: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    downloadButton.disabled = false;
    downloadButton.textContent = 'Stáhnout PNG';
  }
});
/** The map view and the list fill the window below their own top edge. */
function fitHeights() {
  for (const [node, minimum] of [[viewport, 320], [list, 200]] as const) {
    const top = node.getBoundingClientRect().top + scrollY;
    node.style.height = node.style.maxHeight = `${Math.max(minimum, innerHeight - top - 24)}px`;
  }
}
addEventListener('resize', fitHeights);
new ResizeObserver(() => { if (zoom === 'fit') applyZoom(); }).observe(viewport);

stage.addEventListener('pointermove', event => {
  const cell = cellAt(event);
  const hover = overlay.querySelector('#hover');
  if (!cell) {
    tooltip.hidden = true;
    hover?.setAttribute('display', 'none');
    return;
  }
  hover?.setAttribute('x', String(cell.x - 1));
  hover?.setAttribute('y', String(cell.y - 1));
  hover?.setAttribute('display', 'inline');
  tooltip.textContent = cellSummary(cell.x, cell.y);
  tooltip.hidden = false;
  const room = window.innerWidth - event.clientX < 320;
  tooltip.style.left = `${room ? event.clientX - tooltip.offsetWidth - 14 : event.clientX + 14}px`;
  tooltip.style.top = `${event.clientY + 14}px`;
});
stage.addEventListener('pointerleave', () => {
  tooltip.hidden = true;
  overlay.querySelector('#hover')?.setAttribute('display', 'none');
});
stage.addEventListener('click', event => {
  const cell = cellAt(event);
  if (cell && selectedCell?.x === cell.x && selectedCell.y === cell.y) selectCell(undefined);
  else selectCell(cell);
});
viewport.addEventListener('keydown', event => {
  if (event.key === 'Escape' && selectedCell) selectCell(undefined);
});

// Testing from the browser defaults to full light: dark labyrinths show nothing otherwise.
playLight.checked = stored('maps-play-light') !== '0';
playDebug.checked = stored('maps-play-debug') === '1';
for (const [input, key] of [[playLight, 'maps-play-light'], [playDebug, 'maps-play-debug']] as const) {
  input.addEventListener('change', () => {
    store(key, input.checked ? '1' : '0');
    updatePlay();
    showCell();
  });
}

const directory = element<HTMLInputElement>('directory');
element('choose-directory').addEventListener('click', () => directory.click());
directory.addEventListener('change', () => {
  const files = Array.from(directory.files ?? []);
  directory.value = '';
  if (files.length) void useSource(files, 'Vybraná složka');
});

translatePage();
fitHeights();
applyZoom();
void knownDataFiles('../').then(known => {
  const files = known?.files;
  if (files) return useSource(files, tr('Místní instalace Albionu', 'Local Albion installation'));
  sourceStatus.textContent = tr('Vyberte složku s instalací Albionu.', 'Choose your Albion installation folder.');
  element('map-empty').textContent = tr('Vyberte složku Albionu.', 'Choose an Albion folder.');
}).catch(error => {
  sourceStatus.textContent = error instanceof Error ? error.message : String(error);
});
