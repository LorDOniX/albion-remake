import './xld.css';
import { rgba, XldArchive, type DataFile } from './assets.ts';
import { locale, tr, translatePage } from './lang.ts';
import { knownDataFiles } from './stored-data.ts';
import { formatText, readStringTable } from './events.ts';
import { parseLabyrinth, parseMap } from './map.ts';
import { archiveGraphics, archiveImage, graphicsContext, slotImages, type GraphicsContext } from './xld-graphics.ts';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const archiveList = element('archives');
const entryList = element('entries');
const archiveFilter = element<HTMLInputElement>('archive-filter');
const showEmpty = element<HTMLInputElement>('show-empty');
const directoryInput = element<HTMLInputElement>('directory');
const filesInput = element<HTMLInputElement>('files');
const sourceStatus = element('source');
const entryStatus = element('entry-status');
const preview = element('preview');
const decoded = element('decoded');
const download = element<HTMLButtonElement>('download');
const previous = element<HTMLButtonElement>('prev');
const next = element<HTMLButtonElement>('next');
const exportForm = element<HTMLFormElement>('archive-export');
const exportButton = element<HTMLButtonElement>('export-png');
const exportStatus = element('export-status');
const pngWidth = element<HTMLInputElement>('png-width');
const pngPalette = element<HTMLInputElement>('png-palette');
const hexView = element('hex-view');
const viewPreview = element<HTMLButtonElement>('view-preview');
const viewHex = element<HTMLButtonElement>('view-hex');
const zoom = element('zoom');
const slotNav = element('slot-nav');
const slotPrev = element<HTMLButtonElement>('slot-prev');
const slotNext = element<HTMLButtonElement>('slot-next');

const PAGE_SIZE = 512;
const SCALES = [1, 2, 3, 4, 6, 8];
const MAX_PREVIEW_FRAMES = 2048;
const MAX_PREVIEW_PIXELS = 8_000_000;
const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } };
const numbers = new Intl.NumberFormat(locale);
const sizeOf = (size: number) => `${numbers.format(size)} B`;
const hex = (value: number, width = 2) => value.toString(16).toUpperCase().padStart(width, '0');
const fileName = (path: string) => path.split('/').at(-1)!;

let files: DataFile[] = [];
let sourceFiles: DataFile[] = [];
let selected: DataFile | undefined;
let archive: XldArchive | undefined;
let slot = -1;
let bytes: Uint8Array | undefined;
let page = 0;
let sourceVersion = 0;
let previewVersion = 0;
let viewMode: 'preview' | 'hex' = stored('xld-view') === 'hex' ? 'hex' : 'preview';
let scale = SCALES.includes(Number(stored('xld-scale'))) ? Number(stored('xld-scale')) : 2;
let hasPreview = false;
let graphicsCache = new Map<string, Promise<GraphicsContext>>();

function row(index: number, title: string, subtitle: string, active: boolean, activate: () => void) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.index = String(index);
  button.setAttribute('aria-pressed', String(active));
  const name = document.createElement('strong');
  name.textContent = title;
  const description = document.createElement('span');
  description.textContent = subtitle;
  button.append(name, description);
  button.addEventListener('click', activate);
  item.append(button);
  return item;
}

function markSelected(list: HTMLElement, index: number) {
  for (const button of list.querySelectorAll('button')) {
    const active = Number(button.dataset.index) === index;
    button.setAttribute('aria-pressed', String(active));
    if (!active) continue;
    // Keep the selection visible inside the list without scrolling the page.
    const top = button.offsetTop - list.offsetTop, bottom = top + button.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 4;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
  }
}

/** Slots listed in the middle panel, in order. */
function listedSlots() {
  const slots: number[] = [];
  for (let index = 0; archive && index < archive.count; index++) {
    if (showEmpty.checked || archive.entryInfo(index)!.size) slots.push(index);
  }
  return slots;
}

function neighbour(step: -1 | 1) {
  const slots = listedSlots();
  return step < 0 ? slots.filter(index => index < slot).at(-1) : slots.find(index => index > slot);
}

function updateSlotNav() {
  slotNav.hidden = !archive || slot < 0;
  slotPrev.disabled = neighbour(-1) === undefined;
  slotNext.disabled = neighbour(1) === undefined;
}

function stepSlot(step: -1 | 1) {
  const target = neighbour(step);
  if (target !== undefined) showSlot(target);
}

function showArchives() {
  const query = archiveFilter.value.trim().toLocaleLowerCase('cs');
  const rows = files.flatMap((file, index) => {
    if (!file.path.toLocaleLowerCase('cs').includes(query)) return [];
    const name = fileName(file.path);
    const folder = file.path.slice(0, -(name.length + 1));
    return [row(index, name, folder || 'XLDLIBS', file === selected, () => void openArchive(file))];
  });
  archiveList.replaceChildren(...rows);
  element('archive-count').textContent = query ? `${rows.length} / ${files.length}` : String(files.length);
  const empty = element('archive-empty');
  empty.hidden = rows.length > 0;
  empty.textContent = files.length ? 'Filtru neodpovídá žádný archiv.' : 'Vyberte složku Albionu nebo soubory XLD.';
}

function showEntries() {
  const rows: HTMLLIElement[] = [];
  let filled = 0;
  for (let index = 0; archive && index < archive.count; index++) {
    const { size } = archive.entryInfo(index)!;
    if (size) filled++;
    if (!size && !showEmpty.checked) continue;
    rows.push(row(index, `Slot ${index}`, size ? sizeOf(size) : 'Prázdný', index === slot, () => showSlot(index)));
  }
  entryList.replaceChildren(...rows);
  element('entry-count').textContent = archive ? `${filled} / ${archive.count}` : '';
  if (archive) {
    entryStatus.textContent = 'V archivu nejsou žádné položky k zobrazení.';
    entryStatus.hidden = rows.length > 0;
  }
}

/** The archive and slot in the address (?archive=PICTURE0.XLD&slot=18), so a view can be linked and reopened. An
 *  archive outside XLDLIBS keeps its folder (CURRENT/chestdt0.xld), since the same name exists in several folders. */
function writeAddress() {
  if (!selected) return;
  const params = new URLSearchParams({ archive: selected.path });
  if (slot >= 0) params.set('slot', String(slot));
  history.replaceState(null, '', `?${params}${location.hash}`);
}

function requestedView() {
  const params = new URLSearchParams(location.search);
  const name = params.get('archive')?.toUpperCase();
  const slotParam = params.get('slot');
  const file = name ? files.find(file => file.path.toUpperCase() === name)
    ?? files.find(file => fileName(file.path).toUpperCase() === name) : undefined;
  return { file, slot: slotParam !== null && /^\d+$/.test(slotParam) ? Number(slotParam) : undefined };
}

async function openArchive(file: DataFile, requestedSlot?: number) {
  selected = file;
  markSelected(archiveList, files.indexOf(file));
  archive = undefined;
  exportForm.hidden = true;
  exportStatus.hidden = true;
  slot = -1;
  showEntries();
  showSlot(-1);
  entryStatus.hidden = false;
  entryStatus.textContent = `Načítám ${fileName(file.path)}…`;
  try {
    const loaded = new XldArchive(new Uint8Array(await file.arrayBuffer()), file.path);
    if (selected !== file) return;
    archive = loaded;
    const format = archiveGraphics(fileName(file.path));
    exportForm.hidden = !format;
    pngPalette.hidden = pngPalette.disabled = Boolean(format && ['PICTURE', 'PALETTE', 'FONTS'].includes(format.family));
    element('png-palette-label').hidden = pngPalette.hidden;
    showEntries();
    const first = Array.from({ length: archive.count }, (_, i) => i).find(i => archive!.entryInfo(i)!.size);
    const wanted = requestedSlot !== undefined && requestedSlot < archive.count ? requestedSlot : first;
    if (wanted !== undefined) showSlot(wanted);
    else writeAddress();
  } catch (error) {
    if (selected === file) entryStatus.textContent = error instanceof Error ? error.message : String(error);
  }
}

function showSlot(index: number) {
  slot = index;
  page = 0;
  const info = archive?.entryInfo(index);
  bytes = info?.size ? archive!.entry(index) : undefined;
  markSelected(entryList, index);
  const title = element('preview-title');
  title.textContent = info && selected ? `${fileName(selected.path)} · slot ${index}` : 'Obsah položky';
  element('entry-meta').textContent = info ? `${sizeOf(info.size)} · offset archivu 0x${hex(info.offset, 8)}` : '';
  const empty = element('preview-empty');
  empty.hidden = Boolean(bytes);
  empty.textContent = info ? 'Tento slot je prázdný.' : 'Vyberte neprázdný slot.';
  preview.hidden = download.hidden = !bytes;
  updateSlotNav();
  previewVersion++;
  hasPreview = false;
  decoded.replaceChildren();
  decoded.classList.remove('images');
  if (bytes && selected) {
    const name = fileName(selected.path);
    try {
      const view = decode(name.toUpperCase(), index, bytes);
      if (view) {
        decoded.append(view);
        hasPreview = true;
      } else if (archiveGraphics(name)) {
        hasPreview = true;
        void showImages(selected, index, bytes, previewVersion);
      }
    } catch {
      decoded.textContent = 'Strukturovaný náhled se nepodařilo načíst. Obsah je dostupný v hexadecimálním výpisu.';
      hasPreview = true;
    }
  }
  applyView();
  showHex();
  writeAddress();
}

function applyView() {
  const showPreview = hasPreview && viewMode === 'preview';
  viewPreview.disabled = !hasPreview;
  viewPreview.title = hasPreview ? '' : 'Pro tento typ položky není náhled k dispozici.';
  viewPreview.setAttribute('aria-pressed', String(showPreview));
  viewHex.setAttribute('aria-pressed', String(!showPreview));
  decoded.hidden = !showPreview;
  hexView.hidden = showPreview;
  zoom.hidden = !showPreview || !decoded.classList.contains('images');
}

function applyScale() {
  decoded.style.setProperty('--scale', String(scale));
  for (const button of zoom.querySelectorAll<HTMLButtonElement>('button')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.scale) === scale));
  }
}

const paletteChoice = () => !pngPalette.disabled && pngPalette.value && pngPalette.validity.valid
  ? pngPalette.valueAsNumber : undefined;

function graphics(file: DataFile) {
  const palette = paletteChoice();
  const key = `${file.path}|${palette ?? ''}`;
  let context = graphicsCache.get(key);
  if (!context) {
    const cache = graphicsCache;
    context = graphicsContext(fileName(file.path), sourceFiles, palette);
    cache.set(key, context);
    context.catch(() => cache.delete(key));
  }
  return context;
}

async function showImages(file: DataFile, index: number, data: Uint8Array, version: number) {
  const status = document.createElement('p');
  status.className = 'meta';
  status.textContent = 'Připravuji náhled…';
  decoded.replaceChildren(status);
  try {
    const context = await graphics(file);
    if (version !== previewVersion) return;
    const result = slotImages(context, index, data);
    const gallery = document.createElement('div');
    gallery.className = 'frames';
    const sizes = new Set<string>();
    let total = 0, shown = 0, pixels = 0;
    for (const image of result.images) {
      total += image.count;
      sizes.add(`${image.width} × ${image.height} px`);
    }
    paint: for (const image of result.images) {
      for (const { indices, palette, transparent } of image.pixels()) {
        const area = image.width * image.height;
        if (shown >= MAX_PREVIEW_FRAMES || (shown && pixels + area > MAX_PREVIEW_PIXELS)) break paint;
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.style.setProperty('--w', String(image.width));
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Snímek ${shown + 1} · ${image.width} × ${image.height} px`);
        canvas.title = `Snímek ${shown + 1} · ${image.width} × ${image.height} px`;
        const frame = canvas.getContext('2d')!.createImageData(image.width, image.height);
        frame.data.set(rgba(indices, palette, transparent));
        canvas.getContext('2d')!.putImageData(frame, 0, 0);
        gallery.append(canvas);
        shown++;
        pixels += area;
      }
    }
    if (!shown) throw new Error('Položka neobsahuje žádný obrázek.');
    const notes = [total === 1 ? '1 snímek' : `${numbers.format(total)} snímků`,
      sizes.size === 1 ? [...sizes][0] : 'různé rozměry'];
    if (shown < total) notes.push(`zobrazeno prvních ${numbers.format(shown)}`);
    if (result.palette !== undefined) {
      notes.push(result.usesGray ? `paleta ${result.palette} chybí, náhrada stupni šedi`
        : `paleta ${result.palette}${result.fromMap ? ' (podle map)' : ''}`);
    }
    if (result.raw) notes.push('bez rozměrů v LABDATA, zobrazeno po řádcích 64 px');
    status.textContent = notes.join(' · ');
    decoded.classList.add('images');
    decoded.replaceChildren(status, gallery);
  } catch (error) {
    if (version !== previewVersion) return;
    status.textContent = `Náhled se nepodařilo vytvořit: ${error instanceof Error ? error.message : String(error)}`;
  }
  applyView();
}

function decode(name: string, index: number, data: Uint8Array): HTMLElement | undefined {
  if (/^(MAPTEXT|EVNTTXT)\d+\.XLD$/.test(name)) {
    const list = document.createElement('ol');
    list.className = 'strings';
    list.start = 0;
    for (const [id, text] of readStringTable(data).entries()) {
      if (!text) continue;
      const entry = document.createElement('li');
      entry.value = id;
      entry.textContent = formatText(text);
      list.append(entry);
    }
    if (list.children.length) return list;
  }
  if (/^PALETTE\d+\.XLD$/.test(name) && data.length === 576) {
    const palette = document.createElement('div');
    palette.className = 'palette';
    palette.setAttribute('aria-label', 'Paleta 192 barev');
    for (let i = 0; i < data.length; i += 3) {
      const color = '#' + Array.from(data.subarray(i, i + 3), value => hex(value)).join('');
      const swatch = document.createElement('span');
      swatch.style.backgroundColor = color;
      swatch.title = `${i / 3} · ${color}`;
      palette.append(swatch);
    }
    return palette;
  }
  const mapFamily = /^(MAPDATA|LABDATA)(\d+)\.XLD$/.exec(name);
  if (!mapFamily) return;
  const group = Number(mapFamily[2]);
  const id = group ? group * 100 + index : index + 1;
  const view = document.createElement('pre');
  if (mapFamily[1] === 'MAPDATA') {
    const map = parseMap(id, data);
    view.textContent = [
      `Mapa ${map.id} · ${map.kind.toUpperCase()}`, `Rozměry  ${map.width} × ${map.height}`,
      `Paleta   ${map.paletteId}`, `Grafika  ${map.layoutId}`, `Hudba    ${map.music}`,
      `Postavy  ${map.npcs.length}`, `Události ${map.events.blocks.length} bloků`,
    ].join('\n');
  } else {
    const lab = parseLabyrinth(id, data);
    view.textContent = [
      `Labyrint ${lab.id}`, `Velikost pole  ${lab.squareSize}`, `Výška zdí      ${lab.wallHeight}`,
      `Horizont       ${lab.horizon}`, `Dohled         ${lab.viewDepth} polí`,
      `Skupiny objektů  ${lab.groups.length}`, `Stěny            ${lab.walls.length}`,
    ].join('\n');
  }
  return view;
}

function showHex() {
  if (!bytes) return;
  const start = page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, bytes.length);
  const lines: string[] = [];
  for (let i = start; i < end; i += 16) {
    const line = bytes.subarray(i, Math.min(i + 16, end));
    const values = Array.from(line, value => hex(value)).join(' ').padEnd(47);
    const ascii = Array.from(line, value => value >= 32 && value < 127 ? String.fromCharCode(value) : '·').join('');
    lines.push(`${hex(i, 8)}  ${values}  ${ascii}`);
  }
  element('hex').textContent = lines.join('\n');
  element('range').textContent = `${numbers.format(start + 1)}–${numbers.format(end)} z ${sizeOf(bytes.length)}`;
  previous.disabled = page === 0;
  next.disabled = end >= bytes.length;
}

function loadFiles(input: DataFile[], label: string) {
  sourceFiles = input;
  files = input.filter(file => /\.xld$/i.test(file.path))
    .sort((a, b) => a.path.localeCompare(b.path, 'cs', { numeric: true }));
  selected = archive = bytes = undefined;
  graphicsCache = new Map();
  exportForm.hidden = true;
  slot = -1;
  archiveFilter.value = '';
  sourceStatus.textContent = files.length ? `${label} · ${files.length} archivů` : 'Ve výběru nejsou žádné soubory XLD.';
  showArchives();
  showEntries();
  showSlot(-1);
  entryStatus.hidden = false;
  entryStatus.textContent = 'Vyberte archiv.';
  const requested = requestedView();
  const first = requested.file ?? files.find(file => /(?:^|\/)MAPTEXT1\.XLD$/i.test(file.path)) ?? files[0];
  if (first) void openArchive(first, requested.file ? requested.slot : undefined);
}

function readPicker(input: HTMLInputElement, label: string) {
  if (!input.files?.length) return;
  sourceVersion++;
  const local = Array.from(input.files, file => {
    const path = (file.webkitRelativePath || file.name).split('/');
    const root = path.findIndex(part => part.toUpperCase() === 'XLDLIBS');
    return { path: path.slice(root + 1).join('/'), arrayBuffer: () => file.arrayBuffer() };
  });
  loadFiles(local, label);
  input.value = '';
}

archiveFilter.addEventListener('input', showArchives);
showEmpty.addEventListener('change', () => {
  if (archive && !showEmpty.checked && slot >= 0 && !bytes) showSlot(-1);
  showEntries();
  updateSlotNav();
});
element('choose-directory').addEventListener('click', () => directoryInput.click());
element('choose-files').addEventListener('click', () => filesInput.click());
directoryInput.addEventListener('change', () => readPicker(directoryInput, 'Vybraná složka'));
filesInput.addEventListener('change', () => readPicker(filesInput, 'Vybrané soubory'));
viewPreview.addEventListener('click', () => { viewMode = 'preview'; store('xld-view', viewMode); applyView(); });
viewHex.addEventListener('click', () => { viewMode = 'hex'; store('xld-view', viewMode); applyView(); });
zoom.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-scale]');
  if (!button) return;
  scale = Number(button.dataset.scale);
  store('xld-scale', String(scale));
  applyScale();
});
pngPalette.addEventListener('change', () => {
  if (slot >= 0 && bytes && decoded.classList.contains('images')) showSlot(slot);
});
applyScale();
slotPrev.addEventListener('click', () => stepSlot(-1));
slotNext.addEventListener('click', () => stepSlot(1));
entryList.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  stepSlot(event.key === 'ArrowUp' ? -1 : 1);
  entryList.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true });
});
previous.addEventListener('click', () => { page--; showHex(); });
next.addEventListener('click', () => { page++; showHex(); });
download.addEventListener('click', () => {
  if (!bytes || !selected) return;
  saveBlob(new Blob([bytes.slice().buffer], { type: 'application/octet-stream' }),
    `${fileName(selected.path).replace(/\.xld$/i, '')}-slot-${slot}.bin`);
});

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

exportForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!selected || !archive || exportButton.disabled) return;
  const current = archive;
  const name = fileName(selected.path);
  const palette = !pngPalette.disabled && pngPalette.value ? pngPalette.valueAsNumber : undefined;
  exportButton.disabled = true;
  exportStatus.hidden = false;
  exportStatus.title = '';
  exportStatus.textContent = 'Připravuji PNG…';
  try {
    const result = await archiveImage(current, name, sourceFiles, pngWidth.valueAsNumber, palette);
    saveBlob(result.png, name.replace(/\.xld$/i, '') + '.png');
    if (archive !== current) return;
    const notes = [`${numbers.format(result.count)} snímků · ${result.width} × ${result.height} px`];
    if (result.mapPaletteIds.size) {
      const ids = [...result.mapPaletteIds].sort((a, b) => a - b);
      notes.push(`Palety z map · ${ids.join(', ')}.`);
    }
    if (result.usesGray) notes.push('Chybějící paleta je nahrazena stupni šedi.');
    if (result.rawSlots.length) {
      notes.push(`${result.rawSlots.length} slotů bez rozměrů je zobrazeno po řádcích po 64 pixelech.`);
      exportStatus.title = `Sloty bez rozměrů · ${result.rawSlots.join(', ')}`;
    }
    exportStatus.textContent = notes.join(' ');
  } catch (error) {
    if (archive === current) exportStatus.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    exportButton.disabled = false;
  }
});

translatePage();
void knownDataFiles('../').then(known => {
  const local = known?.files;
  if (sourceVersion) return;
  if (local) loadFiles(local.map(file => ({ ...file, path: file.path.replace(/^XLDLIBS\//, '') })), tr('Místní instalace Albionu', 'Local Albion installation'));
  else sourceStatus.textContent = tr('Vyberte místní data Albionu.', 'Choose local Albion data.');
}).catch(() => {
  if (!sourceVersion) sourceStatus.textContent = tr('Data ze serveru se nepodařilo načíst. Vyberte složku nebo soubory XLD.', 'Could not load server data. Choose a folder or XLD files.');
});
