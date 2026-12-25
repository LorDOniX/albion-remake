import './style.css';
import { indexedImage, servedDataFiles, Installation, rgba, type IndexedImage, type ItemPacket, type Loot } from './assets.ts';
import { dosCursor, interfaceArtHd } from './interface-art.ts';
import { INVENTORY_SYMBOLS } from './inventory-symbols.ts';
import { AUTOMAP_SHOW_ALL, exploreAutomap, openAutomap } from './automap.ts';
import { COMBAT_SONG, GAME_OVER_SONG, GameAudio, LocatedSounds, mapSongs, MusicPlayer } from './audio.ts';
import { ALWAYS_LIGHT, CHANGING_LIGHT, dayBlending, FULL_LIGHT_SHADE, lightState, lightStrength, mapPalette, nightPalette, targetShadeFactor } from './lighting.ts';
import { converse, loadTextVariables, parseDialogueText, type DialogueChoice, type TextCast } from './dialogue.ts';
import { CHANGE_NPC_GRAPHIC, CHANGE_NPC_MOVEMENT, EVERY_HOUR, EVERY_STEP, EXAMINE, MANIPULATE, MAP_INIT, MapEventState,
  NPC_STEP, readDefaultSignal, readExit, readItemUse, readMapText, SCRIPT_TRIGGER, SPEAK, STEP, TAKE, USE_ITEM,
  STORE_ITEM_IN_CHEST_ACTION, TAKE_ITEM_FROM_CHEST_ACTION, TAKE_ITEM_FROM_JUNKPILE_ACTION, EQUIP_ITEM_ACTION,
  UNEQUIP_ITEM_ACTION, TAKE_ITEM_FROM_CHAR_ACTION, CAST_SPELL_ACTION, PART_ATTACKS_MAGIC_ACTION, PART_DIES_ACTION, MAKE_CAMP_ACTION,
  loadEventSet, DEFAULT_EVENT_SET, ITEM_EVENT_SET, MAGIC_EVENT_SET,
  type ActionSets, type EventEffects, type Interaction, type MapChange, type PlaceService, type Spawn } from './events.ts';
import { canStand, combatBackgroundAt, expandMapChanges, FIRST_WALL, isBlocked, loadWorld, type Surface, type World, type World3D } from './map.ts';
import { AUTO_SAVE_SLOT, exportSavesJson, importSavesJson, listSaves, loadGame, QUICK_SAVE_SLOT, saveGame, type SaveInfo } from './saves.ts';
import { inputStringWindow, numberBar, optionsWindow, saveWindow, type OptionChoice, type SaveRow } from './main-menu.ts';
import { onOptions } from './options.ts';
import { MAP_NAMES } from './map-names.ts';
import { MapScene } from './scene.ts';
import { bigGuy } from './movement2d.ts';
import { MapScene2D } from './scene2d.ts';
import { advanceStory, storyPlace } from './story-progress.ts';
import { forgetDataFiles, storeDataFiles, storedDataFiles, storedDataInfo } from './stored-data.ts';
import { collectDroppedFiles, extractZipFiles } from './drop-import.ts';
import { setupTouchControls, startGamepadController } from './input-extras.ts';
import { SpecialItemHud } from './special-item-hud.ts';
import { newGame, startOriginalGame, TORONTO_START, type GameState, type LocatedSound, type PartyMember } from './state.ts';
import { MONSTER_DELAY_STEPS, npcKey, npcPosition, NpcSounds, readNpcCharacter, type MapNpc } from './npcs.ts';
import { advanceTime, nextHour, overweightMember, potionChange, STEPS_PER_HOUR, alterResources, applyCharacterChange, arrangeBackpacks, canTake, changePacket, checkLevels, chestContents, confiscateEquipment, dismissMember, effectiveStats, equippedCount, partyCanSee, partyLight,
  goldLabel, hydrateParty, itemPacketAt, memberItems, partyLeader, partyTotal, recruit, setPartyLeader, springTrap, stepMs, TICK_MS, timeLabel, transformInventoryItem, walkingOrder, type ItemLocation } from './party.ts';
import { castField, spellArea, spellBook, spellClass, SPELLS_PER_CLASS } from './magic.ts';
import { runPlace, type PlaceUi } from './places.ts';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, isDifficulty, setDifficulty, settings, type Difficulty } from './game-settings.ts';
import { copyCanvas, cssImage, hdArt, hdImageCanvas, HdPack, hdPortraitStyle, hdRequested, interfaceHdOn, interfaceHdReady, rememberHd, setHdPortraitStyle, setInterfaceHd, type HdPortraitStyle } from './hd.ts';
import { canLead, choosePartyMember, showLeaverItems, partySlot, selectItem, selectNewLeader, selectSpell, showCamp, showCombatLoot, showMerchant, showParty, type LockScreen } from './party-ui.ts';
import { canStep2D, collision2D, overlayAt, TILE_DIRECTIONS, TILE_SOLID, underlayAt } from './tiles.ts';
import { createCombat, type Combat, type Fighter } from './combat.ts';
import { CombatLeft, playCombat } from './combat-ui.ts';
import { COMBAT_PAIN_ICON } from './combat-action-icons.ts';
import { runScript } from './campaign-script.ts';
import { DialogueScreen } from './dialogue-ui.ts';
import { Cinematic, paletteFade, VGA_FRAME_MS } from './cinematic.ts';
import { readPicture } from './picture.ts';
import { closeContextMenu, contextMenu, imageCanvas, type MenuItem } from './ui.ts';
import { language, LANGUAGES, locale, switchLanguage, tr, translatePage, type Language } from './lang.ts';

function element<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

// Before the elements below are looked up: data-en-html replaces some of them.
translatePage();

const importButton = element<HTMLButtonElement>('import');
const importZipButton = element<HTMLButtonElement>('import-zip');
const dropZone = element('drop-zone');
const directory = element<HTMLInputElement>('directory');
const zipFileInput = element<HTMLInputElement>('zip-file');
const mapSelect = element<HTMLSelectElement>('map-select');
const status = element('status');
const reset = element<HTMLButtonElement>('reset');
const canvas = element<HTMLCanvasElement>('scene');
const canvas2D = element<HTMLCanvasElement>('scene-2d');
const specialItemHud = new SpecialItemHud(element<HTMLCanvasElement>('special-item-hud'));
const minimap = element<HTMLCanvasElement>('minimap');
const surfaceSelect = element<HTMLSelectElement>('surface-select');
const texture = element<HTMLCanvasElement>('texture');
const nextFrame = element<HTMLButtonElement>('next-frame');
const messageDialog = element<HTMLDialogElement>('map-message');
let interfacePalette: Uint8Array | undefined;
const newButton = element<HTMLButtonElement>('new-game');
const continueButton = element<HTMLButtonElement>('continue-game');
const openLoadButton = element<HTMLButtonElement>('open-load');
const settingsButton = element<HTMLButtonElement>('open-settings');
const titleScreen = element('title-screen');
const gameScreen = element('game-screen');
const automapCanvas = element<HTMLCanvasElement>('automap');
const automapButton = element<HTMLButtonElement>('automap-button');
const debugPanel = element('debug-panel');
const debugToggle = element<HTMLInputElement>('debug-enabled');
const settingsDialog = element<HTMLDialogElement>('settings-dialog');
const hudParty = element('hud-party');
const soundToggle = element<HTMLInputElement>('sound-enabled');
const partyButton = element<HTMLButtonElement>('show-party');
const audio = new GameAudio();
const music = new MusicPlayer();

let installation: Installation | undefined;
let world: World | undefined;
let scene: MapScene | MapScene2D | undefined;
let scene3D: MapScene | undefined;
let scene2D: MapScene2D | undefined;
let surfaces: Surface[] = [];
let frame = 0;
let mapBackground: HTMLCanvasElement | undefined;
let lastPosition: [number, number, number] = [0, 0, 0];
let game = newGame();
let eventState = new MapEventState(game.events);
let loading = false;
let runningEvent = false;
let menuOpen = false;
// TEXTWIN.C / BOOLREQ.C / INPUTNR.C: modal text windows and requesters over the map freeze animations like the menu.
let modalOpen = 0;
// 2D_MAP.C Select_M2 / 3D_MAP.C Select_M3: while the right button is held to choose a square, the map stands still.
let selectingSquare = false;
let retreatDelay = 0;
// Debug: every map as if in daylight, without fog in 3D (settings, ?light=1 from the map browser, key L).
let fullLight = false;
// A test session started from a link (?map=…) keeps map, square and view angle in the address for sharing.
let testLocation = false;
let locationTimer = 0;
const diagnostics = new Set<string>();

function reportDiagnostic(message: string) {
  if (diagnostics.has(message)) return;
  const list = element('diagnostic-list');
  if (diagnostics.size >= 40) {
    diagnostics.delete(diagnostics.values().next().value!);
    list.firstElementChild?.remove();
  }
  diagnostics.add(message);
  const row = document.createElement('li');
  row.textContent = message;
  list.append(row);
  element('diagnostics').hidden = false;
}

function partyDefeated() {
  return Boolean(game.party?.length && game.party.every(member => member.stats && (member.stats.health.value === 0 || member.stats.conditions & 1)));
}

function updateControls() {
  const busy = loading || runningEvent;
  const defeated = partyDefeated();
  const playing = !gameScreen.hidden;
  importButton.disabled = busy;
  importZipButton.disabled = busy;
  mapSelect.disabled = busy || defeated || !installation;
  reset.disabled = busy || defeated || !scene;
  newButton.disabled = busy || !installation;
  openLoadButton.disabled = busy || !installation;
  element<HTMLButtonElement>('import-dos-save').disabled = busy || !installation;
  partyButton.disabled = busy || !game.party?.length;
  const frozen = menuOpen || modalOpen > 0;
  const halted = busy || defeated || frozen || selectingSquare || !playing;
  automapButton.hidden = world?.kind !== '3d' || !scene;
  automapButton.disabled = automapCanvas.hidden && halted;
  scene3D?.setPaused(halted || scene !== scene3D);
  scene2D?.setPaused(halted || scene !== scene2D);
  scene3D?.setMenuOpen(frozen);
  scene2D?.setMenuOpen(frozen);
}

const REST_LABELS = { wait: tr('Čekat', 'Wait'), camp: tr('Tábořit', 'Camp') };

function restLabel() {
  if (!world || !game.party?.length) return;
  const mapType = ((world.map.flags ?? 0) >> 2) & 3;
  const onToronto = world.map.id === 300;
  if (!onToronto && (Boolean(world.map.flags & 16) || mapType === 3)) return;
  return onToronto || mapType === 0 ? REST_LABELS.wait : REST_LABELS.camp;
}

function focusView() {
  if (scene) (scene === scene2D ? canvas2D : canvas).focus({ preventScroll: true });
}

// STATAREA.C Permanent_text: a message stays PERMANENT_TEXT_DURATION (200) updates, about 4 s, the first
// BLINK_DURATION (2) of them on a lightened box; then the line is empty again.
const STATUS_MS = 4000, STATUS_BLINK_MS = 40;
let statusTimer = 0, statusBlinkTimer = 0;

function setStatus(message: string, error = false) {
  for (const target of [status, element('title-status')]) {
    target.textContent = message;
    target.dataset.error = String(error);
  }
  window.clearTimeout(statusTimer);
  window.clearTimeout(statusBlinkTimer);
  status.toggleAttribute('data-new', Boolean(message));
  if (!message) return;
  statusBlinkTimer = window.setTimeout(() => status.removeAttribute('data-new'), STATUS_BLINK_MS);
  // The launcher's line (title-status) keeps its message; only the game's status line empties.
  statusTimer = window.setTimeout(() => {
    if (status.textContent === message) status.textContent = '';
  }, STATUS_MS);
}

function buildMinimap(current: World) {
  const { map } = current;
  const image = document.createElement('canvas');
  image.width = map.width;
  image.height = map.height;
  const ctx = image.getContext('2d')!;
  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const offset = (y * map.width + x) * 3;
      if (current.kind === '2d') {
        if (underlayAt(map.cells, offset) < 2 && overlayAt(map.cells, offset) < 2) continue;
        ctx.fillStyle = collision2D(current, x, y) & TILE_SOLID ? '#8c9c88' : '#374738';
      } else {
        const contents = map.cells[offset];
        const wall = current.walls.get(contents);
        if (wall) ctx.fillStyle = wall.transparentIndex === undefined ? '#8c9c88' : '#6f8b9d';
        else if (contents > 0 && contents < FIRST_WALL) ctx.fillStyle = '#957b56';
        else if (map.cells[offset + 1]) ctx.fillStyle = '#374738';
        else continue;
      }
      ctx.fillRect(x, y, 1, 1);
    }
  }
  mapBackground = image;
  minimap.hidden = false;
  element('minimap-placeholder').hidden = true;
  drawMinimap();
}

function drawMinimap(showPosition = false) {
  if (!mapBackground) return;
  const ctx = minimap.getContext('2d')!;
  const width = minimap.clientWidth;
  const height = minimap.clientHeight;
  if (!width || !height) return;
  if (minimap.width !== width) minimap.width = width;
  if (minimap.height !== height) minimap.height = height;
  const scale = Math.min((width - 16) / mapBackground.width, (height - 16) / mapBackground.height);
  const left = (width - mapBackground.width * scale) / 2;
  const top = (height - mapBackground.height * scale) / 2;
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(mapBackground, left, top, mapBackground.width * scale, mapBackground.height * scale);
  if (!showPosition) return;
  const [x, z, yaw] = lastPosition;
  ctx.save();
  ctx.translate(left + x * scale, top + z * scale);
  ctx.rotate(-yaw);
  ctx.fillStyle = '#e4ffb7';
  ctx.strokeStyle = '#171b19';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, -7);
  ctx.lineTo(4, 5);
  ctx.lineTo(0, 3);
  ctx.lineTo(-4, 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function updatePose(x: number, z: number, yaw: number) {
  lastPosition = [x, z, yaw];
  // The listener stands on the party's square (squares counted from 1); only the 3D view turns it.
  located.listen(x + 1, z + 1, world?.kind === '3d' ? yaw : 0);
  if (world && scene) game.location = { mapId: world.map.id, ...scene.getPose() };
  element('position').textContent = `${Math.floor(x) + 1}, ${Math.floor(z) + 1}`;
  drawMinimap(true);
  if (testLocation && !locationTimer) locationTimer = window.setTimeout(writeTestLocation, 400);
}

/** The view angle as in the links: radians in [0, 2π), 0 north, π/2 west, π south, 3π/2 east (scene yaw). */
function linkYaw(yaw: number) {
  const turn = 2 * Math.PI;
  return ((yaw % turn) + turn) % turn;
}

/** A regular game (new, loaded or imported) ends the test session and its address. */
function endTestLocation() {
  if (!testLocation) return;
  testLocation = false;
  history.replaceState(null, '', location.pathname);
}

function writeTestLocation() {
  locationTimer = 0;
  if (!world || !scene) return;
  const { x, z, yaw } = scene.getPose();
  const params = new URLSearchParams(location.search);
  params.set('map', String(world.map.id));
  params.set('x', String(Math.floor(x) + 1));
  params.set('y', String(Math.floor(z) + 1));
  params.delete('dir');
  params.set('yaw', linkYaw(yaw).toFixed(2));
  history.replaceState(null, '', `?${params}`);
}

function showTexture() {
  const surface = surfaces[Number(surfaceSelect.value)];
  if (!world || !surface) return;
  texture.width = surface.width;
  texture.height = surface.height;
  texture.getContext('2d')!.putImageData(
    new ImageData(rgba(surface.frames[frame], world.palette, surface.transparentIndex), surface.width, surface.height),
    0, 0,
  );
  element('texture-size').textContent = `${surface.width} × ${surface.height} px`;
  nextFrame.textContent = `${tr('Snímek', 'Frame')} ${frame + 1} / ${surface.frames.length}`;
  nextFrame.disabled = surface.frames.length === 1;
}

function showLibrary(current: World) {
  surfaces = [];
  const options = [];
  const groups = current.kind === '2d' ? [[tr('Dlaždice', 'Tiles'), current.surfaces]] as const : [
    [tr('Povrchy', 'Floors'), current.floors],
    [tr('Stěny', 'Walls'), current.walls],
    [tr('Objekty', 'Objects'), current.objects],
  ] as const;
  for (const [label, table] of groups) {
    if (!table.size) continue;
    const group = document.createElement('optgroup');
    group.label = label;
    for (const id of [...table.keys()].sort((a, b) => a - b)) {
      const surface = table.get(id)!;
      group.append(new Option(surface.label, String(surfaces.length)));
      surfaces.push(surface);
    }
    options.push(group);
  }
  surfaceSelect.replaceChildren(...options);
  const swatches = document.createDocumentFragment();
  for (let i = 0; i < 256; i++) {
    const color = document.createElement('span');
    const [r, g, b] = current.palette.subarray(i * 3, i * 3 + 3);
    color.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
    color.title = `Index ${i} · RGB ${r}, ${g}, ${b}`;
    swatches.append(color);
  }
  element('swatches').replaceChildren(swatches);
  frame = 0;
  element('library-empty').hidden = surfaces.length > 0;
  element('library-content').hidden = surfaces.length === 0;
  element('texture-count').textContent = `${surfaces.length} ${tr('TEXTUR', 'TEXTURES')}`;
  showTexture();
}

function updateMapPanels(current: World) {
  world = current;
  const { map } = current;
  element('viewport-title').textContent = current.kind === '2d' ? tr('2D pohled', '2D view') : tr('3D pohled', '3D view');
  element('turn-controls').hidden = current.kind === '2d';
  element('lab-label').textContent = current.kind === '2d' ? tr('Sada dlaždic', 'Tile set') : tr('Labyrint', 'Labyrinth');
  element('size').textContent = `${map.width} × ${map.height}`;
  element('lab').textContent = `#${map.layoutId}`;
  element('palette').textContent = `#${map.paletteId}`;
  element('position').textContent = '–';
  element('viewport-label').textContent = `${tr('MAPA', 'MAP')} ${map.id}`;
  buildMinimap(current);
  showLibrary(current);
}

function displayMap(current: World, spawn?: Spawn) {
  updateMapPanels(current);
  specialItemHud.hide();
  if (current.kind === '2d') {
    scene2D ??= new MapScene2D(canvas2D, updatePose, playerStep, interact, () => game.events, npcStep,
      (palette, watching, time) => specialItemHud.draw(game.events, palette, undefined, watching, time));
    if (!scene2D.cursors) updateCursors();
    scene2D.setHd(hdToggle.checked ? hdPack : undefined, false);
    scene2D.setNoclip(cheatNoclipToggle.checked);
    scene2D.show(current, spawn);
    scene = scene2D;
  } else {
    try {
      scene3D ??= new MapScene(canvas, updatePose, playerStep, interact, () => game.events, npcStep,
        npc => startNpcEncounter(npc, currentSpawn()),
        (palette, yaw, watching, time) => specialItemHud.draw(game.events, palette, yaw, () => watching, time));
      scene3D.setWideView(wideView.checked);
      scene3D.setMouseLook(mouseLookToggle.checked);
      scene3D.setLongView(longView.checked);
      scene3D.setHd(hdToggle.checked ? hdPack : undefined, false);
      scene3D.setFarView(fullLight);
      scene3D.setNoclip(cheatNoclipToggle.checked);
      if (!scene3D.cursors) updateCursors();
    } catch {
      element('empty-title').textContent = tr('WebGL 2 není dostupný', 'WebGL 2 is not available');
      element('empty-detail').textContent = tr('Půdorys a textury mapy jsou k dispozici.', 'The map\'s floor plan and textures are available.');
    }
    scene3D?.show(current, spawn);
    scene = scene3D;
  }
  canvas.hidden = !scene || current.kind !== '3d';
  canvas2D.hidden = current.kind !== '2d';
  element('empty').hidden = Boolean(scene);
}

/** MAP.C Set_music: the current map's song and ambient song. */
// EVENTS.C Current_map_music_nr: a Sound event or the script command song can change the map's music until it is left.
// It and the located effects live outside game.events while playing (an event chain writes its own copy of that back)
// and go into it when the game is saved.
let mapMusic: number | undefined;
let locatedSounds: LocatedSound[] = [];
let mapLightState: number | undefined;
function playMapMusic() {
  if (world && !gameScreen.hidden) music.play(...mapSongs(mapMusic ?? world.map.music));
}

// SOUND.C located sound effects and NPCSOUND.C NPC effects of the current map, updated about every 50 ms.
const located = new LocatedSounds(audio);
const npcSounds = new NpcSounds();
window.setInterval(() => {
  if (gameScreen.hidden || document.hidden) return;
  if (world && scene) npcSounds.update(world.map, scene.npcClock(), located);
  located.update();
}, 50);

const nightPalettes = new Map<number, Promise<Uint8Array>>();
// MAP.C Current_map_blending_percentage of a changing-light map.
let mapBlending: number | undefined;

/** Light and darkness of the current map (lighting.ts): palette and, in 3D, how far the party sees. Recomputed every
 *  clock step, so the light spell, carried lights, the leader and the hour take effect. */
async function applyLight(fresh = false) {
  const current = world, source = installation;
  if (!current || !source) return;
  const state = fullLight ? ALWAYS_LIGHT : mapLightState ?? lightState(current.map.flags);
  let night: Uint8Array = current.palette;
  const nightId = nightPalette(current.map.paletteId);
  if (state === CHANGING_LIGHT && nightId !== current.map.paletteId) {
    let loading = nightPalettes.get(nightId);
    if (!loading) nightPalettes.set(nightId, loading = source.palette(nightId));
    night = await loading;
  }
  const strength = lightStrength(game.events.lightSpell?.strength ?? 0, await partyLight(source, game), partyLeader(game)?.stats?.race);
  if (world !== current) return;
  // MAP.C Update_map_palette: a 2D map blends at most 8 % a clock step towards the hour's percentage, 3D at once.
  const target = fullLight ? 200 : dayBlending(game.events.hour ?? 8);
  mapBlending = fresh || mapBlending === undefined || current.kind === '3d'
    ? target : mapBlending + Math.max(-8, Math.min(8, target - mapBlending));
  const palette = mapPalette(state, current.palette, night, mapBlending, strength, current.kind === '3d');
  if (current.kind === '2d') {
    scene2D?.setPalette(palette);
    return;
  }
  // MAP.C Init_map_palette and Blend_map_palette: the 3D shade tables darken towards the labyrinth's target colour, a
  // changing-light labyrinth towards black while it is below night.
  const [r, g, b] = current.lab.target.map(value => Math.min(255, value));
  const color = state === CHANGING_LIGHT && mapBlending < 100 ? 0 : r << 16 | g << 8 | b;
  scene3D?.setLight(palette, fullLight ? FULL_LIGHT_SHADE : targetShadeFactor(state, current.lab.shadeFactor, strength), color);
}

interface MapOptions {
  destination?: Spawn;
  restored?: GameState;
  fresh?: GameState;
}

let mapLoadDepth = 0;
async function openMap(id: number, { destination, restored, fresh }: MapOptions = {}) {
  if (mapLoadDepth >= 16) throw new Error(tr(`Mapa ${id}: příliš mnoho zanořených přechodů.`, `Map ${id}: too many nested transitions.`));
  mapLoadDepth++;
  const wasLoading = loading;
  // EVENTS.C Do_map_exit (New_map_nr == 0): a same-map jump moves in place without tearing down the map.
  const inPlace = Boolean(destination && !fresh && !restored && world?.map.id === id && scene);
  if (!inPlace) {
    loading = true;
    updateControls();
    setStatus(tr(`Načítám mapu ${id}…`, `Loading map ${id}...`));
  }
  try {
    const source = installation;
    if (!source) return;
    if (inPlace && world && scene && destination) {
      if (destination.x < 1 || destination.x > world.map.width
        || destination.y < 1 || destination.y > world.map.height) {
        throw new Error(tr(`Cílová pozice v mapě ${id} je mimo mapu.`, `The target position on map ${id} is outside the map.`));
      }
      const previous = currentSpawn();
      scene.restorePose({ x: destination.x - 0.5, z: destination.y - 0.5, yaw: destination.yaw, pitch: 0 });
      const { x, z, yaw } = scene.getPose();
      updatePose(x, z, yaw);
      if (world.kind === '3d') exploreAutomap(world, game.events, currentSpawn());
      if (destination.x !== previous.x || destination.y !== previous.y) {
        const position = currentSpawn();
        const step = eventState.find(world.map, position.x, position.y, STEP);
        if (step !== undefined) await eventState.run(world.map, step, position, mapEffects(source, world.map));
      }
      return true;
    }
    let nextGame = fresh ?? restored ?? game;
    if ((id === 122 || id === 200) && !nextGame.party && !restored) {
      // An isolated Gratogel checkpoint, built from the original character sheets.
      nextGame = await startOriginalGame(source);
      await recruit(source, nextGame, 3);
      await recruit(source, nextGame, 4);
      giveTestGold(nextGame);
    }
    if (id === 261 && !nextGame.party && !restored) {
      // The reference entrance starts the Beloveno route with Tom's original sheet.
      const start = await startOriginalGame(source);
      nextGame = { ...nextGame, party: start.party,
        events: { ...nextGame.events, hour: nextGame.events.hour ?? 8, day: nextGame.events.day ?? 1 } };
      giveTestGold(nextGame);
    }
    // The game's difficulty layer over game-settings (finally puts back the current game's on failure).
    setDifficulty(nextGame.difficulty);
    if (restored) await hydrateParty(source, nextGame);
    const sameMap = Boolean(destination && !fresh && world?.map.id === id);
    const previous = scene && currentSpawn();
    const keepTemporary = restored || sameMap;
    const changes = [...nextGame.permanentChanges.values(), ...(keepTemporary ? nextGame.temporaryChanges.values() : [])];
    const next = await loadWorld(source, id, changes, partySprites(nextGame));
    await prepareHd(source, next);
    if (destination && (destination.x < 1 || destination.x > next.map.width
      || destination.y < 1 || destination.y > next.map.height)) {
      throw new Error(tr(`Cílová pozice v mapě ${id} je mimo mapu.`, `The target position on map ${id} is outside the map.`));
    }
    const location = restored?.location;
    if (location && (location.x >= next.map.width || location.z >= next.map.height)) {
      throw new Error(tr(`Uložená pozice v mapě ${id} je mimo mapu.`, `The saved position on map ${id} is outside the map.`));
    }
    const start = referenceStarts.get(id);
    displayMap(next, destination ?? start);
    if (location) scene?.restorePose(location);
    const replaceContext = restored || fresh || game !== nextGame;
    game = nextGame;
    if (!keepTemporary) game.temporaryChanges.clear();
    game.events.storySegment = advanceStory(game.events.storySegment, id);
    if (replaceContext) {
      retreatDelay = 0;
      eventState = new MapEventState(game.events);
      settleHudHealth();
    }
    // 2D_MAP.C and 3D_MAP.C: SOUND_Initialize_located_effects (20 or 12 squares) on entering another map; a loaded game
    // brings its located effects and changed music back.
    if (!sameMap || restored) {
      located.reset(next.kind === '2d' ? 20 : 12);
      npcSounds.reset();
      locatedSounds = restored ? [...game.events.locatedSounds ?? []] : [];
      mapMusic = restored ? game.events.mapMusic : undefined;
      mapLightState = restored ? game.events.lightState : undefined;
      for (const sound of locatedSounds) located.add(sound, sound.x, sound.y);
    }
    await applyLight(true);
    scene3D?.snapShade();
    playMapMusic();
    if (scene) {
      const { x, z, yaw } = scene.getPose();
      updatePose(x, z, yaw);
      if (next.kind === '3d') exploreAutomap(next, game.events, currentSpawn());
    }
    void showInventory();
    if (![...mapSelect.options].some(option => option.value === String(id))) {
      mapSelect.add(new Option(String(id), String(id)));
    }
    mapSelect.value = String(id);
    if (!restored && scene) {
      const effects = mapEffects(source, next.map);
      if (!sameMap) {
        await batchMapChanges(source, () => eventState.globals(next.map, MAP_INIT, currentSpawn, effects, () => world?.map.id === id));
      }
      // Original map entry runs the arrival tile after MAP_INIT. Inspector jumps leave control to the player.
      if (world?.map.id === id && (destination || fresh) && (!sameMap || !previous
        || destination!.x !== previous.x || destination!.y !== previous.y)) {
        const position = currentSpawn();
        const step = eventState.find(world.map, position.x, position.y, STEP);
        if (step !== undefined) await eventState.run(world.map, step, position, effects);
      }
    }
    if (world?.map.id === id) {
      setStatus(restored ? tr('Hra načtena.', 'Game loaded.') : scene
        ? '' : tr(`Mapa ${id} je načtená, ale pohled nelze zobrazit.`, `Map ${id} is loaded, but the view cannot be shown.`));
      if (!restored && !sameMap && !fresh && destination && scene && !debugToggle.checked) {
        void autoSave();
      }
    }
    return true;
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
    if (world) mapSelect.value = String(world.map.id);
  } finally {
    setDifficulty(game.difficulty);
    mapLoadDepth--;
    loading = wasLoading;
    updateControls();
  }
}

function currentSpawn(): Spawn {
  const { x, z, yaw } = scene?.getPose() ?? { x: .5, z: .5, yaw: 0 };
  return { x: Math.floor(x) + 1, y: Math.floor(z) + 1, yaw };
}

const referenceStarts = new Map<number, Spawn>([
  [122, { x: 81, y: 11, yaw: Math.PI / 2 }],
  [200, { x: 86, y: 153, yaw: 0 }],
  [144, { x: 33, y: 17, yaw: -Math.PI / 2 }],
  [145, { x: 6, y: 25, yaw: Math.PI }],
  [146, { x: 19, y: 19, yaw: 0 }],
  [157, { x: 9, y: 18, yaw: Math.PI / 2 }],
  [154, { x: 4, y: 22, yaw: -Math.PI / 2 }],
  [261, { x: 7, y: 16, yaw: -Math.PI / 2 }],
  [300, TORONTO_START],
  [310, { x: 29, y: 79, yaw: 0 }],
]);

/** Without a target the party acts on the square it faces; a 2D map selection (`target`) names the square itself. */
function interact(position: Spawn, trigger: Interaction, target?: { x: number; y: number }) {
  const direction = Math.round(position.yaw / (Math.PI / 2)) * Math.PI / 2;
  const facingX = -Math.round(Math.sin(direction)), facingY = -Math.round(Math.cos(direction));
  if (!world || !installation || loading || runningEvent || partyDefeated()) return;
  if (target && world.kind === '2d' && !scene2D?.canSelectTile(target)) return;
  // A big guy's right foot is on the next square, so east lies two squares on and north or south covers both.
  const big = world.kind === '2d' && bigGuy(world);
  const x = target?.x ?? position.x + facingX + (big && facingX > 0 ? 1 : 0);
  const y = target?.y ?? position.y + facingY;
  const map = world.map;
  const source = installation;
  const targets = [{ x, y }];
  if (!target && big && facingY) targets.push({ x: x + 1, y });
  // A wall panel on a tall 2D tile can be one row above its floor boundary.
  if (!target && world.kind === '2d' && y < position.y && world.sprite.height > 32) {
    const tall = world;
    for (const column of targets.map(t => t.x)) {
      if (collision2D(tall, column - 1, y - 1) & TILE_SOLID) targets.push({ x: column, y: y - 1 });
    }
  }
  if (!target) targets.push(position);
  let npcX = x, npcY = y;
  // NPCS.C Search_2D_NPC: a square chosen with the mouse finds the person whose figure covers it.
  let npc = target && world.kind === '2d' ? scene2D?.selectedNpc(x, y) : scene?.npcAt(x, y);
  const npcPose = npc && target && world.kind === '2d' ? scene2D?.npcPose(npc.slot) : undefined;
  if (npcPose) [npcX, npcY] = [Math.round(npcPose.x), Math.round(npcPose.y)];
  if (!npc && !target && big && facingY && scene?.npcAt(x + 1, y)) npc = scene.npcAt(npcX = x + 1, y);
  if (npc?.type === 2 && (trigger === MANIPULATE || trigger === SPEAK) && startNpcEncounter(npc, position)) return;
  if (!npc && !target && world.kind === '2d' && trigger === SPEAK) {
    // Like the original 2D map selection, speaking can reach across a shop counter; a big guy looking north or south
    // reaches over both his feet, as next to him.
    for (let distance = 2; distance <= 3 && !npc; distance++) {
      for (const foot of big && facingY ? [0, 1] : [0]) {
        npcX = position.x + facingX * distance + (big && facingX > 0 ? 1 : 0) + foot;
        npcY = position.y + facingY * distance;
        npc = scene?.npcAt(npcX, npcY);
        if (npc) break;
      }
    }
  }
  if (npc && npc.type !== 2 && (trigger === SPEAK || trigger === EXAMINE)) {
    void runActivity(async () => {
      const start = eventState.npcStart(map, npc, trigger);
      if (start !== undefined) {
        await eventState.run(map, start, position, mapEffects(source, map, map.kind === '3d' && trigger === EXAMINE),
          { x: npcX, y: npcY, trigger });
      } else if (npc.event !== 0xffff && (npc.triggers & trigger)) {
        return;
      } else if (npc.simple) {
        const title = await source.systemText(513).catch(() => undefined) ?? 'Osoba';
        await showMessage(title, readMapText(await source.mapTexts(map.id), npc.id));
      } else if (npc.type === 1) {
        if (trigger === SPEAK) await talkTo(source, npc.id);
        else {
          const person = await readNpcCharacter(source, npc.id);
          await showMessage(person.name, '');
        }
      }
    });
    return;
  }
  // MAP_PUM.C: touching or taking runs the NPC's own chain before the map's.
  const npcChain = npc && npc.type !== 2 ? eventState.npcStart(map, npc, trigger) : undefined;
  if (npcChain !== undefined && (trigger === MANIPULATE || trigger === TAKE)) {
    void runActivity(() => eventState.run(map, npcChain, position, mapEffects(source, map),
      { x: npcX, y: npcY, trigger, npc: npc!.slot }));
    return;
  }
  if (trigger === USE_ITEM) {
    const palette = world.palette;
    void runActivity(async () => {
      const leader = partyLeader(game);
      await arrangeBackpacks(source, game);
      if (!leader || !memberItems(game, leader.id).length) {
        await showMessage(tr('Použít předmět', 'Use item'), tr('Vůdce družiny nemá žádné předměty.', 'The party leader has no items.'));
        return;
      }
      const question = await source.systemText(430).catch(() => undefined) ?? 'Který předmět použít?';
      const itemSlot = await selectItem(source, game, palette, leader.id, question, () => undefined);
      const item = itemSlot && itemPacketAt(game, itemSlot)?.item;
      if (!item) return;
      if (npcChain !== undefined) {
        await eventState.run(map, npcChain, position, mapEffects(source, map),
          { x: npcX, y: npcY, trigger, item, itemSlot, npc: npc!.slot });
        return;
      }
      const target = targets.find(target => eventState.find(map, target.x, target.y, trigger) !== undefined) ?? position;
      const start = eventState.find(map, target.x, target.y, trigger);
      if (start !== undefined) {
        await eventState.run(map, start, position, mapEffects(source, map),
          { x: target.x, y: target.y, trigger, item, itemSlot });
      } else {
        await showMessage(tr('Použít předmět', 'Use item'), await source.systemText(431).catch(() => undefined)
          ?? 'Tento předmět zde neúčinkuje.');
      }
    });
    return;
  }
  if (!targets.some(target => triggerEvent(position, trigger, target.x, target.y)) && trigger === SPEAK) {
    setStatus(tr('Postav se vedle postavy a otoč se k ní.', 'Stand next to the person and turn to face them.'));
  }
}

async function fight(source: Installation, group: number, background: number, npc?: { map: number; slot: number }) {
  if (!game.party?.length || partyDefeated()) return;
  await autoSave(tr('Před bojem', 'Before combat'));
  const combat = await createCombat(source, game, group);
  // COMBAT.C: the combat song replaces the map's music and ambience.
  music.play(COMBAT_SONG);
  const result = await playCombat(source, combat, background, game.events.hour ?? 8,
    { game, sound: effect => { void audio.play(effect); }, mainMenu: screen => combatMainMenu(screen), actions: {
      cast(fighter, spell) {
        const school = spellClass(spell);
        return combatAction(source, combat, fighter, PART_ATTACKS_MAGIC_ACTION, school, spell - school * SPELLS_PER_CLASS);
      },
      async died(fighter) { await combatAction(source, combat, fighter, PART_DIES_ACTION, 0, 0); },
    } });
  await combat.settle(source, game, false, npc);
  // COMBAT.C Enter_Combat: a lost battle ends the game, without experience or loot (runActivity runs gameOver).
  if (result === 'defeat') return result;
  playMapMusic();
  settleHudHealth();
  const holdMs = MONSTER_DELAY_STEPS * (world ? stepMs(world.kind, world.kind === '2d' ? bigGuy(world) : true) : TICK_MS);
  scene3D?.holdMonsters(holdMs);
  scene2D?.holdMonsters(holdMs);
  if (result === 'victory') {
    await showCombatLoot(source, game, world?.palette ?? await source.palette(1), combat.spoils().loot, combat.experiencePerMember());
  }
  await announceLevels(source);
  if (result === 'retreat') {
    retreatDelay = 4;
    setStatus(tr('Družina ustoupila.', 'The party retreated.'));
  } else setStatus(result === 'ended' ? tr('Boj skončil.', 'The combat is over.') : tr('Družina zvítězila.', 'The party is victorious.'));
  return result;
}

/** PRTLOGIC.C Game_over: the game-over song, the Game Over animation over the view (the status area stays, with
 *  the fallen party), the closing text and the main menu over the last frame (MAIN_MENU_GAME_OVER). */
let gameOverShown = false;
async function gameOver(source: Installation) {
  if (gameOverShown) return;
  gameOverShown = true;
  menuOpen = true;
  updateControls();
  music.play(GAME_OVER_SONG);
  await updateHud();
  const cinematic = new Cinematic(source, element('cinematic-frame'), element('cinematic-fade'), element('cinematic-next'),
    world?.palette ?? await source.palette(1), message => reportDiagnostic(`Konec hry: ${message}`));
  let next: () => unknown = showTitle;
  try {
    await cinematic.start(GAME_OVER_FLIC, 0, 0, 3);
    await cinematic.play();
    await showMessage(tr('Konec hry', 'Game over'), await source.systemText(417).catch(() => undefined)
      ?? '{CNTR}{BIG }Smrt ukončila cestu.^^{NORS}Každý v partě je smrtelně zraněn. Dříve či později zemřou.');
    next = () => mainMenu('over');
  } finally {
    cinematic.close();
    menuOpen = false;
    gameOverShown = false;
    updateControls();
  }
  await next();
}

/** EVELOGIC.C Combat_event_set_list: a party member's combat action goes through the map's chains and the members'
 *  sets (not the item, magic and default sets). The battle keeps its own copy of the party's items, so a chain that
 *  takes items (Sira's Triifalai seeds) works on it and the battle reads it back. */
async function combatAction(source: Installation, combat: Combat, fighter: Fighter, type: number, value: number, extra: number) {
  if (!world) return true;
  const { members } = await partyActionSets(source);
  for (const member of members) {
    const other = combat.party().find(candidate => candidate.character.id === member.id);
    if (other) member.capable = combat.living(other) && !((other.stats.conditions ?? 0) & INCAPABLE);
  }
  combat.writePack(game.events);
  try {
    return await eventState.performAction(world.map, currentSpawn(), mapEffects(source, world.map),
      { type, extra, value, actor: fighter.character.id, execute: async () => true }, { members });
  } finally {
    combat.readPack(game.events);
  }
}

/** TACTICAL.C Enter_Main_menu(MAIN_MENU_COMBAT): the main menu over the combat screen. Continue goes back to the
 *  combat (true is returned for anything else); a new or loaded game and the end wait until the event chain around
 *  the combat has unwound (runActivity). */
async function combatMainMenu(screen: HTMLDialogElement) {
  const next = await mainMenu('combat', screen);
  if (!next) {
    music.play(COMBAT_SONG);
    return false;
  }
  afterActivity = next;
  return true;
}

/** The difficulty of the game in progress in the options window; a change applies at once and is saved with it. */
function difficultyOption(): OptionChoice {
  return {
    label: tr('Obtížnost', 'Difficulty'),
    choices: DIFFICULTIES.map(({ id, name, description }) => ({ value: id, label: name, description })),
    value: game.difficulty ?? DEFAULT_DIFFICULTY,
    change(value) {
      if (!isDifficulty(value)) return;
      game.difficulty = value;
      setDifficulty(value);
      setStatus(`${tr('Obtížnost', 'Difficulty')}: ${DIFFICULTIES.find(entry => entry.id === value)!.name}.`);
    },
  };
}

async function announceLevels(source: Installation) {
  for (const report of checkLevels(game)) {
    const values = report.magical
      ? [report.name, report.level, report.health, report.magic, report.training, report.attacks]
      : [report.name, report.level, report.health, report.training, report.attacks];
    const fallback = report.magical
      ? '%s dosáhl úrovně %u!^Životní body: %u^Magické body: %u^Výcvikové body: %u^Útoky za kolo: %u'
      : '%s dosáhl úrovně %u!^Životní body: %u^Výcvikové body: %u^Útoky za kolo: %u';
    const template = await source.systemText(report.magical ? 748 : 749).catch(() => undefined) ?? fallback;
    await showMessage(tr('Nová úroveň', 'New level'), printf(template, values));
    if (report.max) {
      const limit = await source.systemText(750).catch(() => undefined) ?? '%s dosáhl maximální úrovně charakteru!';
      await showMessage(tr('Nová úroveň', 'New level'), printf(limit, [report.name]));
    }
  }
}

function printf(template: string, values: (string | number)[]) {
  let index = 0;
  return template.replace(/%[su]/g, () => String(values[index++] ?? ''));
}

async function changeCharacter(source: Installation, data: Uint8Array, itemUser?: { owner: number; subject: number }) {
  await applyCharacterChange(source, game, data, itemUser);
  void updateHud();
  if (data[1] === 8) await announceLevels(source);
}

// PRTLOGIC.H GAME_OVER_FLIC_NR.
const GAME_OVER_FLIC = 11;

function startNpcEncounter(npc: MapNpc, position: Spawn) {
  if (!installation || !world || loading || runningEvent || npc.type !== 2 || !game.party?.length || partyDefeated()) return false;
  const source = installation;
  const map = world.map.id;
  const background = combatBackgroundAt(world, position);
  void runActivity(async () => {
    // NPCS.C Check_for_NPC_reaction: the party turns to the monster and the attack is announced before the fight
    // (unlike combat started by an event).
    await scene?.turnTowards(npc);
    await showMessage(tr('Útok', 'Attack'), await source.systemText(734).catch(() => undefined) ?? '{CNTR}{BIG }Útok!');
    await fight(source, npc.id, background, { map, slot: npc.slot });
  });
  return true;
}

/** MAP.C Execute_normal_map_events: the square stepped on, then for a big guy who stayed there the one to the right. */
function stepEvents(position: Spawn) {
  if (!world || !installation || loading || runningEvent || partyDefeated()) return false;
  const { map } = world;
  const source = installation;
  if (!hasStepEvents(map, position)) return false;
  void runActivity(() => runStepEvents(source, map, position));
  return true;
}

function hasStepEvents(map: World['map'], position: Spawn) {
  const big = world?.kind === '2d' && bigGuy(world);
  return eventState.find(map, position.x, position.y, STEP) !== undefined
    || (big && eventState.find(map, position.x + 1, position.y, STEP) !== undefined);
}

/** MAP.C Execute_normal_map_events: the square the party stands on, then for a big guy who stayed there the one to
 *  the right. */
async function runStepEvents(source: Installation, map: World['map'], position: Spawn) {
  const big = world?.kind === '2d' && bigGuy(world);
  const first = eventState.find(map, position.x, position.y, STEP);
  if (first !== undefined) {
    await eventState.run(map, first, position, mapEffects(source, map), { x: position.x, y: position.y, trigger: STEP });
  }
  const here = currentSpawn();
  if (!big || world?.map.id !== map.id || here.x !== position.x || here.y !== position.y) return;
  const second = eventState.find(world.map, position.x + 1, position.y, STEP);
  if (second !== undefined) {
    await eventState.run(world.map, second, position, mapEffects(source, world.map),
      { x: position.x + 1, y: position.y, trigger: STEP });
  }
}

function playerStep(position: Spawn) {
  if (world?.kind === '3d') exploreAutomap(world, game.events, position);
  if (stepEvents(position) || !world || !scene || !installation || !game.party?.length) return;
  if (retreatDelay) { retreatDelay--; return; }
  // A big guy stands on two squares.
  const feet = world.kind === '2d' && bigGuy(world) ? [position, { ...position, x: position.x + 1 }] : [position];
  for (const foot of feet) {
    const nearby = scene.npcAt(foot.x, foot.y);
    if (nearby?.type === 2 && startNpcEncounter(nearby, position)) return;
  }
  for (const foot of feet) for (const [direction, [dx, dy]] of TILE_DIRECTIONS.entries()) {
    const x = foot.x + dx, y = foot.y + dy;
    const npc = scene.npcAt(x, y);
    if (!npc || (npc.type !== 2 && npc.movement !== 3)) continue;
    const open = world.kind === '2d' ? canStep2D(world, foot.x - 1, foot.y - 1, direction)
      : canStand(world, x - .5, y - .5, .16);
    if (!open) continue;
    if (npc.type === 2) {
      if (startNpcEncounter(npc, position)) return;
    } else if (!loading && !runningEvent && !partyDefeated()) {
      const { map } = world, source = installation;
      const start = eventState.npcStart(map, npc, STEP);
      if (start !== undefined) {
        void runActivity(() => eventState.run(map, start, position, mapEffects(source, map), { x, y, trigger: STEP, npc: npc.slot }));
        return;
      }
    }
  }
}

/** NPCS.C Check_for_NPC_reaction: a triggering NPC runs the NPC_STEP chain of its new square, and an NPC that steps
 *  onto the party's square runs its own chain. */
function npcStep(target: Spawn, slot: number) {
  if (loading || runningEvent || partyDefeated()) return false;
  if (!scene || !world || !installation) return true;
  const { x, z, yaw } = scene.getPose();
  const position = { x: Math.floor(x) + 1, y: Math.floor(z) + 1, yaw };
  const { map } = world;
  const source = installation;
  const npc = map.npcs.find(actor => actor.slot === slot);
  // NPCS.C Check_for_NPC_reaction (2D_MAP.C NPC_reaction_radius): a monster that comes within one square of the
  // party, two for a big guy, attacks.
  if (npc?.type === 2 && world.kind === '2d'
      && Math.hypot(target.x - position.x, target.y - position.y) <= (bigGuy(world) ? 2 : 1)
      && startNpcEncounter(npc, position)) return true;
  const step = npc?.activates ? eventState.find(map, target.x, target.y, NPC_STEP) : undefined;
  const onParty = (target.x === position.x && target.y === position.y)
    || (world.kind === '2d' && bigGuy(world) && target.x === position.x + 1 && target.y === position.y);
  const own = npc && npc.type !== 2 && onParty
    ? eventState.npcStart(map, npc, STEP) : undefined;
  if (step === undefined && own === undefined) return true;
  void runActivity(async () => {
    if (step !== undefined) {
      await eventState.run(map, step, position, mapEffects(source, map), { x: target.x, y: target.y, trigger: NPC_STEP, npc: slot });
    }
    // EVELOGIC.C Trigger_NPC_event_chain: an NPC switched off by the square's chain does nothing more.
    if (own !== undefined && world?.map.id === map.id && !game.events.disabledNpcs?.has(npcKey(map.id, slot))) {
      await eventState.run(map, own, position, mapEffects(source, map), { x: target.x, y: target.y, trigger: STEP, npc: slot });
    }
  }, false);
  return true;
}

// Maps waiting for a rebuild while a batch of event chains runs (batchMapChanges).
let pendingReload: Set<number> | undefined;

/** Runs many chains at once (clock steps, map entry) and rebuilds the changed map once at the end. Map 122 alone
 *  sends some 170 separate floor edits each clock step; rebuilding the 3D view for each kept the party frozen. */
async function batchMapChanges<T>(source: Installation, work: () => Promise<T>) {
  if (pendingReload) return work();
  const pending = pendingReload = new Set<number>();
  try {
    return await work();
  } finally {
    pendingReload = undefined;
    const id = world?.map.id;
    if (id !== undefined && pending.has(id)) await reloadWorld(source, id);
  }
}

async function reloadWorld(source: Installation, mapId: number) {
  const next = await loadWorld(source, mapId, [...game.permanentChanges.values(), ...game.temporaryChanges.values()],
    partySprites(game));
  await prepareHd(source, next);
  if (world && world.map.id !== mapId) return;
  if (next.kind === '2d') scene2D?.refresh(next);
  else scene3D?.refresh(next);
  await applyLight(true);
  updateMapPanels(next);
  if (scene) {
    const { x, z, yaw } = scene.getPose();
    updatePose(x, z, yaw);
  }
}

async function changeMap(source: Installation, mapId: number, changes: MapChange[]) {
  const edits = await expandMapChanges(source, changes);
  const permanent = new Map(game.permanentChanges);
  const temporary = new Map(game.temporaryChanges);
  let changed = false;
  for (const change of edits) {
    const npc = change.kind === CHANGE_NPC_MOVEMENT || change.kind === CHANGE_NPC_GRAPHIC;
    if (npc ? change.x < 0 || change.x > 95 : change.x < 1 || change.x > 255 || change.y < 1 || change.y > 255) continue;
    const key = `${change.mapId}:${change.x}:${change.y}:${change.kind}`;
    // Chains that run every clock step mostly repeat the edit already in force.
    const current = temporary.get(key) ?? permanent.get(key);
    const same = current !== undefined && current.value === change.value && current.layers === change.layers
      && (change.temporary || !temporary.has(key));
    if (change.mapId === mapId && !same) changed = true;
    if (change.temporary) {
      temporary.set(key, change);
    } else {
      temporary.delete(key);
      permanent.set(key, change);
    }
  }
  game.permanentChanges = permanent;
  game.temporaryChanges = temporary;
  if (!changed) return;
  if (pendingReload) pendingReload.add(mapId);
  else await reloadWorld(source, mapId);
}

async function showInventory() {
  const source = installation;
  const inventory = game.events.inventory;
  void updateHud();
  element('party').textContent = game.party?.map(member => member.name).join(', ') ?? '–';
  updateTime();
  element('gold').textContent = game.party ? goldLabel(partyTotal(game, 'gold')) : '–';
  element('rations').textContent = game.party ? String(partyTotal(game, 'rations')) : '–';
  const equipment = game.party?.flatMap(member => member.equipment) ?? [];
  const gear = element('equipment');
  gear.textContent = equipment.length ? '…' : '–';
  const target = element('inventory');
  target.textContent = inventory.size ? '…' : tr('Prázdný', 'Empty');
  if (!source) return;
  const label = async (id: number, count: number) => {
    const name = await source.item(id).then(item => item.name, () => tr(`Předmět ${id}`, `Item ${id}`));
    return count === 1 ? name : `${name} × ${count}`;
  };
  const [labels, equipped] = await Promise.all([
    Promise.all([...inventory].map(([id, count]) => label(id, count))),
    Promise.all(equipment.map(({ item, count }) => label(item, count))),
  ]);
  if (game.events.inventory === inventory && installation === source) {
    target.textContent = labels.join(', ') || tr('Prázdný', 'Empty');
    gear.textContent = equipped.join(', ') || '–';
  }
}

type MessageText = ReturnType<typeof parseDialogueText>;
type Portrait = { image: IndexedImage; palette: Uint8Array };

/** Party members for the text variables: LEAD is the active member, SELF the first one (Tom). */
function textCast(inventory?: PartyMember, subject?: PartyMember): TextCast {
  const party = game.party ?? [];
  const person = (member?: PartyMember) => member && {
    name: member.name, sex: member.stats?.sex, race: member.stats?.race, profession: member.stats?.profession,
  };
  return { leader: person(partyLeader(game)), self: person(party.find(member => member.id === 1) ?? party[0]),
    inventory: person(inventory), subject: person(subject) };
}

function recordJournal(rawText: string, speaker?: string) {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 4) return;
  const list = game.events.journal ??= [];
  const last = list.at(-1);
  if (last && last.text === cleaned && last.speaker === speaker) return;
  list.push({
    text: cleaned.slice(0, 900),
    ...(speaker ? { speaker: speaker.slice(0, 80) } : {}),
    day: game.events.day,
    hour: game.events.hour,
    mapId: world?.map.id,
  });
  if (list.length > 120) list.splice(0, list.length - 120);
}

async function openJournal() {
  if (!installation || !world) return;
  const dialog = element<HTMLDialogElement>('journal-dialog');
  const container = element('journal-body');
  container.replaceChildren();
  const story = storyPlace(game.events.storySegment, world.map.id);
  const chapter = document.createElement('p');
  chapter.className = 'journal-chapter';
  const mapTitle = MAP_NAMES.get(world.map.id) ?? tr(`Mapa ${world.map.id}`, `Map ${world.map.id}`);
  const dayInfo = game.events.day ? `${tr('Den', 'Day')} ${game.events.day}, ${game.events.hour ?? 0}:00` : '';
  chapter.textContent = [story?.chapter ?? mapTitle, story?.heading && story.heading !== story.chapter ? story.heading : undefined, dayInfo].filter(Boolean).join(' · ');
  container.append(chapter);
  if (game.events.knownWords?.size) {
    const words = await installation.wordList().catch(() => [] as string[]);
    const known = [...game.events.knownWords].map(id => words[id]).filter(Boolean);
    if (known.length) {
      const heading = document.createElement('h3');
      heading.textContent = tr(`Známá témata (${known.length})`, `Known topics (${known.length})`);
      const box = document.createElement('div');
      box.className = 'journal-words';
      for (const word of known) {
        const tag = document.createElement('span');
        tag.className = 'journal-word';
        tag.textContent = word;
        box.append(tag);
      }
      container.append(heading, box);
    }
  }
  const entries = game.events.journal ?? [];
  const heading = document.createElement('h3');
  heading.textContent = tr(`Historie rozhovorů a zpráv (${entries.length})`, `Dialogue & message history (${entries.length})`);
  container.append(heading);
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'settings-data';
    empty.textContent = tr('Zatím žádné záznamy. Rozhovory s postavami a příběhové zprávy se sem ukládají automaticky.',
      'No entries yet. Conversations and story messages are recorded here automatically.');
    container.append(empty);
  } else {
    const ul = document.createElement('ul');
    ul.className = 'journal-list';
    for (const entry of [...entries].reverse()) {
      const li = document.createElement('li');
      li.className = 'journal-entry';
      const meta = document.createElement('div');
      meta.className = 'journal-meta';
      const who = document.createElement('strong');
      who.textContent = entry.speaker || tr('Zpráva', 'Message');
      const when = document.createElement('span');
      const where = entry.mapId ? MAP_NAMES.get(entry.mapId) : undefined;
      when.textContent = [where, entry.day ? `${tr('den', 'day')} ${entry.day}` : undefined, entry.hour !== undefined ? `${entry.hour}:00` : undefined].filter(Boolean).join(' · ');
      meta.append(who, when);
      const body = document.createElement('p');
      body.className = 'journal-text';
      body.textContent = entry.text;
      li.append(meta, body);
      ul.append(li);
    }
    container.append(ul);
  }
  await dialogChoice(dialog);
  focusView();
}

function showMessage(title: string, text: string | MessageText, choices: DialogueChoice[] = [],
  portrait?: Portrait, numberInput?: HTMLElement, script?: { picture?: Portrait; blank: boolean; cinematic?: boolean },
  figure?: HTMLCanvasElement, mapOverlay = false) {
  element('message-title').textContent = title;
  const body = element('message-text');
  body.tabIndex = script ? 0 : -1;
  messageDialog.toggleAttribute('data-script', Boolean(script));
  messageDialog.toggleAttribute('data-script-blank', Boolean(script?.blank));
  messageDialog.toggleAttribute('data-cinematic', Boolean(script?.cinematic));
  const picture = element<HTMLCanvasElement>('script-picture');
  picture.hidden = !script?.picture && !figure;
  if (figure) {
    picture.width = figure.width;
    picture.height = figure.height;
    picture.getContext('2d')!.drawImage(figure, 0, 0);
  }
  if (script?.picture) {
    const { image, palette } = script.picture;
    const hd = hdImageCanvas(image, palette);
    picture.width = hd?.width ?? image.width;
    picture.height = hd?.height ?? image.height;
    if (hd) picture.getContext('2d')!.drawImage(hd, 0, 0);
    else picture.getContext('2d')!.putImageData(new ImageData(rgba(image.frames[0], palette), image.width, image.height), 0, 0);
  }
  const content = typeof text === 'string' ? parseDialogueText(text, textCast()) : text;
  if (!choices.length && !numberInput && (!mapOverlay || Boolean(portrait)) && content.spans.length) {
    recordJournal(content.spans.map(s => s.text).join(''), title);
  }
  body.style.textAlign = content.align;
  // Paragraphs (an empty line in the text) become blocks with a small gap instead of a whole empty line.
  const paragraphs: HTMLElement[] = [document.createElement('span')];
  content.spans.forEach(({ text, tone, strong, technical }, index) => {
    const last = index === content.spans.length - 1;
    const parts = (index === 0 ? text.replace(/^\s+/, '') : text).replace(last ? /\s+$/ : /$^/, '').split(/\n[ \t]*\n\s*/);
    parts.forEach((part, at) => {
      if (at > 0) paragraphs.push(document.createElement('span'));
      if (!part) return;
      const span = document.createElement('span');
      span.textContent = part;
      if (tone !== undefined) span.dataset.ink = String(tone);
      if (strong) span.classList.add('message-emphasis');
      if (technical) span.classList.add('message-technical');
      paragraphs.at(-1)!.append(span);
    });
  });
  for (const paragraph of paragraphs) paragraph.className = 'message-paragraph';
  body.replaceChildren(...paragraphs.filter(paragraph => paragraph.childNodes.length));
  const image = element<HTMLCanvasElement>('message-portrait');
  image.hidden = !portrait;
  if (portrait) {
    const { width, height, frames } = portrait.image;
    image.width = width;
    image.height = height;
    image.getContext('2d')!.putImageData(new ImageData(rgba(frames[0], portrait.palette, 0), width, height), 0, 0);
  }
  // DOS look over the game or the inventory: a framed text window at the top of the view (TEXTWIN.C), with the
  // speaker's portrait on its left, or a requester in the middle (BOOLREQ.C, INPUTNR.C) when something is to be chosen.
  // Inline map figures and screens outside the game keep the plain dialog.
  const inventory = document.querySelector<HTMLElement>('#party-screen[data-inventory][open] .dos-inventory');
  const frame = gameScreen.hidden ? undefined : gameScreen.querySelector<HTMLElement>('.game-frame');
  const overlay = inventory ?? frame ?? undefined;
  const dos = Boolean(overlay && !figure && !script?.picture);
  const asking = Boolean(choices.length || numberInput);
  const requester = dos && asking && !portrait;
  // A yes/no question needs no extra cancel button; other choices keep one.
  const answered = choices.some(choice => ['no', ''].includes(choice.value));
  const cancel = numberInput ? tr('Zrušit', 'Cancel') : choices.length ? tr('Zavřít', 'Close') : tr('Pokračovat', 'Continue');
  const actions = dos && (answered || !asking) ? choices : [...choices, { value: '', label: cancel }];
  element('message-actions').replaceChildren(...(numberInput ? [numberInput] : []), ...actions.map(({ value, label }, index) => {
    const button = document.createElement('button');
    button.type = 'submit';
    button.value = value;
    button.textContent = label;
    button.className = index === 0 ? 'primary' : 'quiet';
    if (numberInput && !value) button.formNoValidate = true;
    return button;
  }));
  messageDialog.toggleAttribute('data-dos', dos);
  messageDialog.toggleAttribute('data-spoken', dos && !requester && Boolean(portrait));
  messageDialog.toggleAttribute('data-dos-requester', requester);
  messageDialog.toggleAttribute('data-dos-choices', dos && asking && !requester);
  messageDialog.toggleAttribute('data-dos-list', requester && !numberInput && actions.length > 2);
  messageDialog.toggleAttribute('data-map-overlay', dos && !requester && overlay === frame);
  const click = dos && !asking && interfacePalette ? interfaceArtHd('click', interfacePalette) : undefined;
  if (click) {
    click.className = 'dos-message-click';
    click.toggleAttribute('data-corner', Boolean(portrait));
    click.setAttribute('aria-hidden', 'true');
    messageDialog.append(click);
  }
  if (overlay && dos) {
    const rect = overlay.getBoundingClientRect();
    const unit = rect.width / 360;
    const onMap = overlay === frame;
    const box = requester ? DOS_REQUESTER : onMap ? DOS_MAP_TEXT_WINDOW : DOS_TEXT_WINDOW;
    messageDialog.style.setProperty('--dos-px', `${unit}px`);
    messageDialog.style.setProperty('--dos-left', `${rect.left + box.x * unit}px`);
    messageDialog.style.setProperty('--dos-top', `${rect.top + box.y * unit}px`);
    messageDialog.style.setProperty('--dos-width', `${box.width * unit}px`);
    messageDialog.style.setProperty('--dos-height', `${box.height * unit}px`);
  }
  const proceed = (event: Event) => {
    if (event instanceof KeyboardEvent) {
      if (event.repeat) return;
      // Let native <dialog> Escape handling close only this top dialog so Chromium's CloseWatcher never
      // cancels an open #party-screen underneath on keyup.
      if (event.key === 'Escape') return;
      if (!['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.stopPropagation();
    }
    event.preventDefault();
    const line = parseFloat(getComputedStyle(body).lineHeight) || 1;
    const more = body.scrollHeight - (body.scrollTop + body.clientHeight) > line / 2;
    if (more) {
      const page = Math.max(line, Math.floor(body.clientHeight / line) * line);
      body.scrollTop = Math.min(body.scrollTop + page, body.scrollHeight - body.clientHeight);
      return;
    }
    messageDialog.close('');
  };
  if (dos && !asking) {
    messageDialog.addEventListener('click', proceed);
    window.addEventListener('keydown', proceed, true);
  }
  return new Promise<string>(resolve => {
    modalOpen++;
    updateControls();
    messageDialog.returnValue = '';
    messageDialog.showModal();
    body.scrollTop = 0;
    if (dos && !asking) messageDialog.focus({ preventScroll: true });
    if (numberInput && !(numberInput instanceof HTMLInputElement)) numberInput.focus({ preventScroll: true });
    if (script) {
      body.focus({ preventScroll: true });
      body.scrollTop = 0;
    }
    messageDialog.addEventListener('close', () => {
      modalOpen = Math.max(0, modalOpen - 1);
      updateControls();
      messageDialog.removeEventListener('click', proceed);
      window.removeEventListener('keydown', proceed, true);
      for (const name of ['data-dos', 'data-spoken', 'data-dos-requester', 'data-dos-choices', 'data-dos-list', 'data-map-overlay']) {
        messageDialog.removeAttribute(name);
      }
      click?.remove();
      resolve(messageDialog.returnValue);
    }, { once: true });
  });
}
// The text window over the inventory, in 360 × 240 screen pixels (measured on the DOS version's chest screen).
const DOS_TEXT_WINDOW = { x: 27, y: 4, width: 310, height: 55 };
// TEXTWIN.C over the map: TEXT_WINDOW_X/Y/WIDTH, at least 64 pixels high; a requester sits in the middle of the view.
const DOS_MAP_TEXT_WINDOW = { x: 20, y: 8, width: 320, height: 40 };
const DOS_REQUESTER = { x: 55, y: 70, width: 250, height: 52 };

function updateTime() {
  const label = game.events.hour === undefined ? '–' : `${tr('Den', 'Day')} ${game.events.day ?? 1} · ${timeLabel(game.events)}`;
  element('hour').textContent = label;
  element('hud-time').textContent = game.events.hour === undefined ? '' : label;
}

const portraitCache = new Map<string, HTMLCanvasElement>();
let hudVersion = 0;

/** MAP.C Before_move: with an overweight member the scenes refuse to move and the status line says who (text 699). */
async function checkOverweight(source: Installation) {
  const member = await overweightMember(source, game);
  const blocked = member && (async () => {
    const raw = await source.systemText(699).catch(() => undefined) ?? '{SUBJ}{NAME} je příliš přetížen!';
    setStatus(parseDialogueText(raw, textCast(undefined, member)).spans.map(span => span.text).join(''));
  });
  const refuse = blocked ? () => { void blocked(); } : undefined;
  if (scene2D) scene2D.moveBlocked = refuse;
  if (scene3D) scene3D.moveBlocked = refuse;
}

// STATAREA.C Display_party_damage: outside combat a hurt member's portrait shows the pain symbol with the damage, a
// healed one the healing symbol with the life points gained (PRTLOGIC.C Show_party_member_damage / _healing), for
// DAMAGE_DISPLAY_INTERVAL (20) updates: about a third of a second in grafika/leceni.mp4. The HUD compares each member's
// life points with what it showed last.
const shownHealth = new Map<number, number>();
const hudDamage = new Map<number, { amount: number; healing: boolean; until: number }>();
const HUD_DAMAGE_MS = 340;
// The symbols as data URLs, made again when the HD mode changes.
let hudIcons: { hd: boolean; pain: string; healing: string } | undefined;
/** PRTLOGIC.C Show_party_member_damage / _healing: the latest change wins, as each sets the member's Damage. */
function showHudChange(member: PartyMember, change: number) {
  if (!change || !member.stats) return;
  hudDamage.set(member.id, { amount: Math.abs(change), healing: change > 0, until: performance.now() + HUD_DAMAGE_MS });
  shownHealth.set(member.id, member.stats.health.value);
}

/** Takes the party's life points as they are now, without showing any damage (after a fight, on loading). */
function settleHudHealth() {
  shownHealth.clear();
  hudDamage.clear();
  for (const member of game.party ?? []) if (member.stats) shownHealth.set(member.id, member.stats.health.value);
}

async function updateHud() {
  const version = ++hudVersion;
  const source = installation;
  const party = game.party ?? [];
  element('hud-gold').textContent = party.length ? goldLabel(partyTotal(game, 'gold')) : '';
  element('hud-rations').textContent = party.length ? `${tr('Zásoby', 'Rations')} ${partyTotal(game, 'rations')}` : '';
  if (!source || !world) return;
  void checkOverweight(source);
  const palette = world.palette;
  const paletteId = world.map.paletteId;
  const slots = await Promise.all(party.map(async (member, index) => {
    const stats = await effectiveStats(source, member);
    const key = `${stats?.portrait}:${paletteId}:${hdToggle.checked}:${hdPortraitStyle()}`;
    let portrait = portraitCache.get(key);
    if (!portrait && stats?.portrait) {
      const image = await source.portrait(stats.portrait).catch(() => undefined);
      if (image) await interfaceHdReady([image.key]);
      if (image) portraitCache.set(key, portrait = hdImageCanvas(image, palette, 0) ?? imageCanvas(image, palette, 0));
    }
    let copy: HTMLCanvasElement | undefined;
    if (portrait) {
      copy = copyCanvas(portrait);
      copy.setAttribute('aria-hidden', 'true');
    }
    const slot = partySlot(member, copy, member === partyLeader(game), stats, interfacePalette ?? palette);
    const health = member.stats?.health.value;
    const before = shownHealth.get(member.id);
    if (health !== undefined) {
      if (before !== undefined && health !== before) hudDamage.set(member.id,
        { amount: Math.abs(health - before), healing: health > before, until: performance.now() + HUD_DAMAGE_MS });
      shownHealth.set(member.id, health);
    }
    const hurt = hudDamage.get(member.id);
    const left = hurt ? hurt.until - performance.now() : 0;
    // An unconscious member shows no damage, only the silhouette.
    if (hurt && left > 0 && health) {
      if (hudIcons?.hd !== interfaceHdOn()) {
        const colours = interfacePalette ?? palette;
        const pain = imageCanvas({ width: 32, height: 32, frames: [Uint8Array.from(atob(COMBAT_PAIN_ICON), char => char.charCodeAt(0))] },
          colours, 0);
        hudIcons = { hd: interfaceHdOn(), pain: hdArt(pain).toDataURL(), healing: interfaceArtHd('healing', colours).toDataURL() };
      }
      const { pain: painIcon, healing: healingIcon } = hudIcons;
      const badge = document.createElement('span');
      badge.className = 'combat-damage';
      badge.toggleAttribute('data-healing', hurt.healing);
      badge.textContent = String(hurt.amount);
      badge.style.backgroundImage = `url(${hurt.healing ? healingIcon : painIcon})`;
      badge.style.animationDuration = `${left}ms`;
      badge.setAttribute('aria-hidden', 'true');
      slot.append(badge);
    } else hudDamage.delete(member.id);
    const vitals = stats ? `${tr('zdraví', 'LP')} ${stats.health.value}/${stats.health.max}`
      + (stats.magic.max ? `, ${tr('magie', 'SP')} ${stats.magic.value}/${stats.magic.max}` : '') : '';
    slot.title = `${member.name}${index === 0 ? tr(' (vůdce)', ' (leader)') : ''}${vitals ? ` · ${vitals}` : ''}`;
    slot.setAttribute('aria-label', slot.title);
    // A click does nothing (as in the DOS version); a double click or the keyboard opens the inventory.
    slot.addEventListener('dblclick', () => openInventory(member.id));
    slot.addEventListener('click', event => { if (event.detail === 0) openInventory(member.id); });
    slot.addEventListener('contextmenu', event => {
      event.preventDefault();
      void memberMenu(member.id, event.clientX, event.clientY);
    });
    return slot;
  }));
  if (version !== hudVersion) return;
  hudParty.replaceChildren(...slots);
}

/** The sprites of the 2D party in walking order, or none for a game without a party. */
function partySprites(state: GameState) {
  const ids = walkingOrder(state).map(member => member.spriteId);
  return ids.length ? ids : undefined;
}

function rosterKey() { return walkingOrder(game).map(member => member.id).join(':'); }

async function refreshRoster() {
  if (!world || world.kind !== '2d' || !installation) return;
  const next = await loadWorld(installation, world.map.id,
    [...game.permanentChanges.values(), ...game.temporaryChanges.values()], partySprites(game));
  await prepareHd(installation, next);
  if (next.kind === '2d') {
    world = next;
    scene2D?.refresh(next);
    void applyLight();
  }
}

async function askAmount(title: string, text: string, max: number) {
  let value = 1;
  const bar = numberBar(1, 1, max, next => { value = next; }, { maxButton: true, label: text });
  const choice = await showMessage(title, text, [{ value: 'submit', label: tr('Potvrdit', 'OK') }], undefined, bar);
  if (choice === 'submit') return value;
}

function memberPresent(id: number, conscious = false) {
  return Boolean(game.party?.some(member => member.id === id && (!conscious || !(member.stats && member.stats.conditions & 0x231))));
}

async function systemMessage(source: Installation, id: number, fallback: string, subject?: string) {
  const leader = partyLeader(game)?.name ?? '';
  const text = id > 0 ? await source.systemText(id).catch(() => undefined) || fallback : fallback;
  return text.replace(/\{SUBJ\}\{NAME\}/g, subject ?? leader).replace(/\{LEAD\}\{NAME\}/g, leader);
}

function placeUi(source: Installation, name: string, texts: string[]): PlaceUi {
  return {
    text: (id, fallback, subject) => systemMessage(source, id, fallback, subject),
    block: index => texts[index],
    say: async text => { await showMessage(name, text); },
    choose: async (title, options) => await showMessage(name, title, options) || undefined,
    amount: (text, max) => askAmount(name, text, max),
    // BOOLREQ.C Boolean_requester: Ano and Ne.
    confirm: async (text, buttons) => await showMessage(name, text,
      [{ value: 'yes', label: buttons?.yes ?? tr('Ano', 'Yes') }, { value: 'no', label: buttons?.no ?? tr('Ne', 'No') }]) === 'yes',
    selectItem: (title, member, blocked) => selectItem(source, game, world?.palette ?? new Uint8Array(768), member, title, blocked),
  };
}

function spellMap() {
  if (!world || !mapBackground) return;
  const scale = Math.max(1, Math.floor(480 / Math.max(mapBackground.width, mapBackground.height)));
  const canvas = document.createElement('canvas');
  canvas.width = mapBackground.width * scale;
  canvas.height = mapBackground.height * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(mapBackground, 0, 0, canvas.width, canvas.height);
  // Enter_Automap with SHOW_NPCS | SHOW_MONSTERS: people in yellow, monsters in red.
  for (const npc of world.map.npcs) {
    if (game.events.disabledNpcs?.has(npcKey(world.map.id, npc.slot))) continue;
    const at = game.events.npcPoses?.get(npcKey(world.map.id, npc.slot)) ?? npcPosition(npc, game.events.hour ?? 8, 0);
    if (!at) continue;
    ctx.fillStyle = npc.type === 2 ? '#ff5a4a' : '#ffd84a';
    ctx.fillRect((at.x - 1) * scale, (at.y - 1) * scale, scale, scale);
  }
  const [x, z] = lastPosition;
  ctx.fillStyle = '#e4ffb7';
  ctx.fillRect(Math.floor(x) * scale - 1, Math.floor(z) * scale - 1, scale + 2, scale + 2);
  return canvas;
}

/** INVITEMS.C Use_item: runs the item event set chain of the used item, then Do_use_item destroys a consumable. */
async function useInventoryItem(source: Installation, owner: PartyMember, at: ItemLocation, drinker?: PartyMember) {
  if (!world) return;
  const map = world.map;
  const packetAt = () => memberItems(game, at.member)
    .find(entry => entry.at.slot === at.slot && Boolean(entry.at.body) === Boolean(at.body))?.packet;
  const used = packetAt();
  if (!used) return;
  const item = await source.item(used.item);
  const set = await readItemUse(source, used.item, item.type);
  if (!set) {
    await showMessage(item.name, tr('Pro tento předmět není k dispozici žádná akce.', 'There is no action for this item.'));
    return;
  }
  const subject = drinker ?? partyLeader(game) ?? owner;
  const position = currentSpawn();
  const effects = mapEffects(source, map);
  const cast = textCast(owner, subject);
  await eventState.run(map, set.start, position, {
    ...effects,
    changeCharacter: data => changeCharacter(source, potionChange(used.item, data), { owner: owner.id, subject: subject.id }),
    async changeUsedItem(nextItemId) {
      const ok = await transformInventoryItem(source, game, at, nextItemId);
      if (!ok) {
        const full = await source.systemText(752).catch(() => undefined) ?? '%s nemá v batohu dost místa!';
        await showMessage(item.name, full.replace(/%s/g, owner.name));
      }
      return ok;
    },
    async text(id, speaker, npcSpeaker, raw) {
      if (raw === undefined || npcSpeaker) await effects.text(id, speaker, npcSpeaker, raw);
      else await showMessage(drinker ? subject.name : item.name, parseDialogueText(raw, cast));
    },
  }, { x: position.x, y: position.y, trigger: USE_ITEM, item: used.item }, set);
  const packet = packetAt();
  if (item.consumed && packet?.item === used.item) {
    await changePacket(source, game, at, packet.count > 1 ? { ...packet, count: packet.count - 1 } : undefined);
  }
  await applyLight(true);
  scene3D?.snapShade();
}

function inventoryActions(source: Installation, mapFlags: number) {
  return {
    area: spellArea(mapFlags),
    cast: (member: PartyMember, at?: ItemLocation) => castMenu(source, member, at),
    use: (member: PartyMember, at: ItemLocation, drinker?: PartyMember) => useInventoryItem(source, member, at, drinker),
    item: (kind: 'unequip' | 'take' | 'equip', member: PartyMember, packet: ItemPacket, move?: () => Promise<void>) =>
      memberItemAction(source, kind, member, packet, move),
  };
}

// GAME.H INCAPABLE_MASK: unconscious, lamed, fleeing and asleep members do not react to actions (Character_capable).
const INCAPABLE = 0x231;

/** EVELOGIC.C Standard_event_set_list after the map: each member's two event sets (PRTCHAR), then the item, magic
 *  and default sets. */
async function partyActionSets(source: Installation): Promise<ActionSets> {
  const members = await Promise.all((game.party ?? []).map(async member => {
    const character = await readNpcCharacter(source, member.id, undefined, 'INITIAL/PRTCHAR').catch(() => undefined);
    const sets = (await Promise.all((character?.sets ?? []).map(id => loadEventSet(source, id))))
      .filter(set => set !== undefined);
    return { id: member.id, capable: !((member.stats?.conditions ?? 0) & INCAPABLE), sets };
  }));
  const [item, magic, fallback] = await Promise.all([ITEM_EVENT_SET, MAGIC_EVENT_SET, DEFAULT_EVENT_SET]
    .map(id => loadEventSet(source, id)));
  return { members, item, magic, fallback };
}

/** ITMLOGIC.C Take_item_from_character / Put_item_in_character in the inventory: UNEQUIP_ITEM_ACTION from the body,
 *  TAKE_ITEM_FROM_CHAR_ACTION from the backpack, EQUIP_ITEM_ACTION onto the body, with the inventory's member as the
 *  actor. The item set's texts name him ({INVE}) and are titled with the item. */
async function memberItemAction(source: Installation, kind: 'unequip' | 'take' | 'equip', member: PartyMember,
  packet: ItemPacket, move?: () => Promise<void>) {
  if (!world) {
    await move?.();
    return true;
  }
  const map = world.map;
  const item = await source.item(packet.item);
  const effects = mapEffects(source, map);
  const type = kind === 'unequip' ? UNEQUIP_ITEM_ACTION : kind === 'take' ? TAKE_ITEM_FROM_CHAR_ACTION : EQUIP_ITEM_ACTION;
  return eventState.performAction(map, currentSpawn(), {
    ...effects,
    async text(id, speaker, npcSpeaker, raw) {
      if (raw === undefined || npcSpeaker) return effects.text(id, speaker, npcSpeaker, raw);
      const speaking = speaker ? game.party?.find(other => other.id === speaker) : undefined;
      const portrait = speaking?.stats?.portrait && world
        ? await portraitOf(source, speaking.stats.portrait, world.palette) : undefined;
      await showMessage(speaking?.name ?? item.name, parseDialogueText(raw, textCast(member)), [], portrait);
    },
  }, { type, extra: item.type, value: packet.item, actor: member.id, execute: async () => {
    await move?.();
    return true;
  } });
}

async function castMenu(source: Installation, member: PartyMember, item?: ItemLocation) {
  if (!world) return;
  const area = spellArea(world.map.flags);
  let id: number | undefined;
  if (item) {
    const entry = memberItems(game, item.member).find(other => other.at.slot === item.slot && Boolean(other.at.body) === Boolean(item.body));
    id = entry && (await source.item(entry.packet.item)).spell;
    if (!id) return;
  } else {
    const book = await spellBook(source, member, area);
    if (!book.length) {
      await showMessage(member.name, await systemMessage(source, 425, 'Dosud neznáš žádná kouzla!'));
      return;
    }
    const inventory = document.querySelector<HTMLDialogElement>('#party-screen[open]');
    const host = inventory ?? gameScreen.querySelector<HTMLElement>('.game-frame') ?? document.body;
    const line = inventory?.querySelector<HTMLElement>('.dos-help') ?? element('hud-help');
    const choice = await selectSpell(source, host, member.name, member.stats!.magic.value, book, area, (text, warning) => {
      line.textContent = text;
      line.toggleAttribute('data-warning', Boolean(text) && Boolean(warning));
    });
    const entry = book.find(other => other.spell.id === choice);
    if (!entry) return;
    if (!entry.usable) {
      const [text, fallback]: [number, string] = !(entry.spell.contexts & (1 << area)) ? [423, 'Kouzlo nelze seslat tady a teď!']
        : entry.life === undefined ? [426, 'Nemá dostatek sil na vyvolání tohoto kouzla!']
          : [189, 'Tato úroveň kouzel je příliš vysoká!'];
      await showMessage(entry.spell.name, await systemMessage(source, text, fallback));
      return;
    }
    id = entry.spell.id;
  }
  const name = (await source.spell(id)).name;
  const messages = await castField(source, game, member, id, area, {
    is3D: world.kind === '3d',
    text: (text, fallback) => systemMessage(source, text, fallback),
    sound: () => { void audio.play({ sample: 38, volume: 100, variability: 50, frequency: 0 }); },
    async chooseMember(title, members) {
      const host = document.querySelector<HTMLDialogElement>('#party-screen[open]') ?? gameScreen.querySelector<HTMLElement>('.game-frame') ?? document.body;
      return choosePartyMember(source, host, members, title);
    },
    async showMap() {
      if (world?.kind === '3d') {
        await runAutomap(source, world, AUTOMAP_SHOW_ALL);
      } else {
        await showMessage(name, tr('Mapa okolí s postavami a nestvůrami.', 'A map of the surroundings with people and monsters.'), [], undefined, undefined, undefined, spellMap());
      }
    },
    hud: (target, change) => showHudChange(target, change),
    say: text => setStatus(text),
    // MAGIC.C Cast_spell: CAST_SPELL_ACTION with the class as value and the spell number as extra.
    perform: (school, number) => world ? eventState.performAction(world.map, currentSpawn(), mapEffects(source, world.map),
      { type: CAST_SPELL_ACTION, extra: number, value: school, actor: member.id, execute: async () => true }) : Promise.resolve(true),
  }, item);
  void updateHud();
  if (messages?.length) await showMessage(name, messages.join('\n'));
}

async function placeService(source: Installation, name: string, service: PlaceService, texts: string[]) {
  if (!game.party?.length) return false;
  if (service.type === 'merchant') {
    // PLACES.C: a merchant's own texts for the buy requester and after buying, when the place gives them.
    const own = (index: number | undefined) => index === undefined ? undefined : texts[index];
    return showMerchant(source, game, name, service.stock, service.price, world?.palette ?? await source.palette(1),
      { prompt: own(service.prompt), bought: own(service.message), spellMerchant: service.spellMerchant }, world && inventoryActions(source, world.map.flags));
  }
  const map = world?.map;
  return runPlace(source, game, service, {
    ...placeUi(source, name, texts),
    // PLACES.C Rent_room_place_handler: Enter_Camp in inn mode.
    camp: async recovery => {
      if (world && map) await enterCamp(source, map, () => showCamp(source, game, world!.palette,
        { mapType: (map.flags >> 2) & 3, inn: recovery, passHours: hours => passHours(source, map, hours) }));
    },
  });
}

async function portraitOf(source: Installation, id: number, palette: Uint8Array) {
  if (!id) return;
  return source.portrait(id).then(async image => {
    await interfaceHdReady([image.key]);
    return { image, palette };
  }, () => undefined);
}

/** DIALOGUE.C: a conversation with an NPC, or with a party member (STATAREA.C PUM_Talk_to_member, from PRTCHAR). */
async function talkTo(source: Installation, id: number, member = false) {
  if (!world) return;
  const mapId = world.map.id;
  const person = member ? await readNpcCharacter(source, id, undefined, 'INITIAL/PRTCHAR') : await readNpcCharacter(source, id, game.events);
  if (!person.sets.length) return;
  const portrait = await portraitOf(source, person.portrait, world.palette);
  const effects = mapEffects(source, world.map);
  // DIALOGUE.C: the conversation runs in its own screen over the map, with the active member and the partner.
  const picture = (shown?: Portrait) => shown && (hdImageCanvas(shown.image, shown.palette, 0) ?? imageCanvas(shown.image, shown.palette, 0));
  const leader = partyLeader(game);
  const leaderPortrait = leader?.stats?.portrait ? await portraitOf(source, leader.stats.portrait, world.palette) : undefined;
  const wordPrompt = await source.systemText(507).catch(() => '') || 'Zadej slovo:';
  const clickIcon = interfacePalette ? interfaceArtHd('click', interfacePalette) : undefined;
  const screen = new DialogueScreen(gameScreen.querySelector<HTMLElement>('.game-frame')!,
    { name: leader?.name ?? '', portrait: picture(leaderPortrait) }, { name: person.name, portrait: picture(portrait) }, clickIcon);
  modalOpen++;
  updateControls();
  try {
  await converse(source, person, game.events, {
    present: (text, choices) => {
      if (text.spans.length) recordJournal(text.spans.map(s => s.text).join(''), person.name);
      return screen.present(text, choices);
    },
    // TEXT event types 2, 3 and 10: a party member, another NPC or the active member speaks in its own window.
    async interject(text, speaker) {
      const npc = 'npc' in speaker ? await readNpcCharacter(source, speaker.npc).catch(() => undefined) : undefined;
      const member = 'member' in speaker ? game.party?.find(other => other.id === speaker.member)
        : 'active' in speaker ? partyLeader(game) : undefined;
      const portraitId = npc?.portrait ?? member?.stats?.portrait;
      const shown = portraitId && world ? await portraitOf(source, portraitId, world.palette) : undefined;
      const speakerName = npc?.name ?? member?.name ?? '';
      if (text.spans.length) recordJournal(text.spans.map(s => s.text).join(''), speakerName);
      await screen.interject(text, { name: speakerName, portrait: picture(shown) });
    },
    topics: (words, lookup) => screen.words(words, lookup, wordPrompt.replace(/\{[^}]*\}/g, '').trim()),
    // ITEMSEL.C: the item to show is chosen from the active member's items.
    async items() {
      if (!leader || !world) return '';
      const prompt = (await source.systemText(496).catch(() => '') || 'Který předmět?').replace(/\{[^}]*\}/g, '').trim();
      const palette = world.palette;
      const at = await screen.overEmptyWindow(() => selectItem(source, game, palette, leader.id, prompt, () => undefined));
      return at ? String(itemPacketAt(game, at)?.item ?? '') : '';
    },
    recruit: id => recruitMember(source, game, id),
    hasMember: memberPresent,
    resources: key => partyTotal(game, key),
    changeCharacter: data => changeCharacter(source, data),
    diagnostic: message => reportDiagnostic(`Mapa ${mapId}, postava ${id}: ${message}`),
    async exit(data) {
      const destination = readExit(data, mapId, currentSpawn());
      if (!await openMap(destination.mapId, { destination: destination.position })) {
        throw new Error(status.textContent ?? tr('Přechod z rozhovoru selhal.', 'Leaving the conversation failed.'));
      }
    },
    place: (service, texts) => placeService(source, person.name, service, texts),
    equipped: item => equippedCount(game, item),
    activeMember: member => partyLeader(game)?.id === member,
    activate: member => effects.activate!(member),
    mapId: () => world?.map.id ?? mapId,
    async confirm(text) {
      const yes = text.choices.find(choice => choice.value === '0')?.label ?? tr('Ano', 'Yes');
      const no = text.choices.find(choice => choice.value === '1')?.label ?? tr('Ne', 'No');
      return await showMessage(person.name, text, [{ value: 'yes', label: yes }, { value: 'no', label: no }], portrait) === 'yes';
    },
    alterResource: (key, delta) => alterResources(game, key, delta),
    async script(script, texts) {
      if (!world) return;
      // SCRIPT.C: a script launched from a dialogue runs over the map with the dialogue's EVNTTXT handle.
      screen.setHidden(true);
      modalOpen = Math.max(0, modalOpen - 1);
      updateControls();
      try {
        await playCampaignScript(source, world.map, script, currentSpawn(), texts);
      } finally {
        screen.setHidden(false);
        modalOpen++;
        updateControls();
      }
    },
    encounter: (group, background) => effects.encounter!(group, background),
    dismiss: (member, mode, returnSlot) => dismissFromParty(source, member, mode, returnSlot),
    trap: async data => Boolean(await effects.trap?.(data)),
    sound: effect => { void audio.play(effect); },
    music: number => { mapMusic = number === 255 ? undefined : number; playMapMusic(); },
    stopSounds: () => { audio.stopEffects(); located.stopAll(); },
    wipe: wipeScreen,
    pause: async ticks => {
      if (ticks) await new Promise(resolve => setTimeout(resolve, ticks * 1000 / 60));
      else await waitForPlayer();
    },
    equippedItems: () => (game.party ?? []).flatMap(member => member.equipment.filter(item => item.count).map(item => item.item)),
    async transferItem(itemId, delta) {
      await arrangeBackpacks(source, game, true);
      const palette = await source.palette(19).catch(() => world?.palette);
      const item = await source.item(itemId).catch(() => undefined);
      const icon = item ? await source.itemIcon(item.icon).catch(() => undefined) : undefined;
      if (icon && palette) await screen.transferItem(imageCanvas(icon, palette, 0), delta > 0);
    },
    async transferResource(key, delta) {
      const palette = await source.palette(19).catch(() => world?.palette);
      if (!palette) return;
      const [width, height, encoded] = INVENTORY_SYMBOLS[key === 'gold' ? 'gold' : 'food'];
      const pixels = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      await screen.transferItem(imageCanvas(indexedImage(pixels, width, height, 1, false, key), palette, 0), delta > 0);
    },
    async changeIcon(data) {
      const at = currentSpawn();
      const x = data[3] & 1 ? at.x + (data[1] << 24 >> 24) : data[1];
      const y = data[3] & 1 ? at.y + (data[2] << 24 >> 24) : data[2];
      const target = (data[8] | data[9] << 8) || (world?.map.id ?? mapId);
      const raw = data[6] | data[7] << 8;
      await changeMap(source, world?.map.id ?? mapId, [{ mapId: target, x, y, kind: data[4],
        value: data[4] === 7 ? world?.map.events.chains[raw] ?? 0xffff : raw, temporary: Boolean(data[3] & 2),
        ...(data[4] === 8 || data[4] === 9 ? { layers: data[5] } : {}) }]);
    },
  }, textCast());
  } finally {
    modalOpen = Math.max(0, modalOpen - 1);
    updateControls();
    screen.close();
  }
  return { mapId: world?.map.id ?? mapId, position: currentSpawn() };
}

// A main menu choice made in combat (a new or loaded game, the end), run once the activity around the combat is over.
let afterActivity: (() => unknown) | undefined;

function runActivity(work: () => Promise<unknown>, restoreFocus = true) {

  runningEvent = true;
  const roster = rosterKey();
  updateControls();
  return work().then(async () => {
    if (roster !== rosterKey()) await refreshRoster();
    await keepLeader();
  }).catch(error => {
    // A combat left through the main menu stops the chain around it, which is not an error.
    if (error instanceof CombatLeft) return;
    setStatus(error instanceof Error ? error.message : String(error), true);
  }).finally(() => {
    runningEvent = false;
    // A chain that faded the screen out and ended there leaves the map visible again.
    const shade = element('cinematic-fade');
    if (Number(shade.style.opacity || 0) > 0 && !gameOverShown) void paletteFade(shade, shade.style.backgroundColor, true);
    updateControls();
    const next = afterActivity;
    afterActivity = undefined;
    if (next) {
      void next();
      return;
    }
    void showInventory();
    // PRTLOGIC.C Select_new_active_member: with nobody left to lead, the game is over.
    if (partyDefeated() && installation && !gameScreen.hidden) void gameOver(installation);
    else if (restoreFocus) focusView();
  });
}

let scriptDepth = 0;
// A Main_loop frame of the DOS version while a script runs, as the 2D map's own frame (scene2d FRAME_MS).
const SCRIPT_FRAME_MS = 50;
let activeCinematic: Cinematic | undefined;

async function playCampaignScript(source: Installation, map: World['map'], id: number, position: Spawn, eventTexts?: readonly string[]) {
  if (scriptDepth >= 8) throw new Error(`Mapa ${map.id}: příliš hluboké volání scénáře ${id}.`);
  scriptDepth++;
  const view = scene === scene2D ? scene2D : undefined;
  const ownsCinematic = !activeCinematic && Boolean(world);
  const cinematic = activeCinematic ?? (world
    ? activeCinematic = new Cinematic(source, element('cinematic-frame'), element('cinematic-fade'), element('cinematic-next'),
      world.palette, message => reportDiagnostic(`Mapa ${map.id}, scénář ${id}, ${message}`))
    : undefined);
  try {
    const [script, texts] = await Promise.all([source.entry('SCRIPT', id), eventTexts ? Promise.resolve(eventTexts) : source.mapTexts(map.id)]);
    const portraits = new Map<number, Promise<{ name: string; portrait: number }>>();
    const pictures = new Map<number, Promise<Portrait>>();
    return await runScript(id, script, { mapId: map.id, position }, {
      cinematic,
      wipe: wipeScreen,
      music: number => { mapMusic = number; playMapMusic(); },
      ambient: song => { music.play(mapSongs(mapMusic ?? map.music)[0], song); },
      // SCRIPT.C Update: one Main_loop frame per count; a 2D step takes four of them.
      wait: frames => new Promise(resolve => setTimeout(resolve, frames * SCRIPT_FRAME_MS)),
      async show(frame, at, lines) {
        if (at.x < 1 || at.y < 1 || at.x > map.width || at.y > map.height) {
          throw new Error(`Poloha ${at.x}, ${at.y} je mimo mapu.`);
        }
        const pose = { x: at.x - .5, z: at.y - .5, yaw: at.yaw, pitch: 0 };
        if (view) view.scriptMove(pose);
        else scene?.restorePose(pose);
        view?.setScriptView(frame);
        updatePose(at.x - .5, at.y - .5, at.yaw);
        if (!lines.length) return;
        const spans: MessageText['spans'] = [];
        // A single speaker gets the DOS text window with his portrait (Do_text_file_window_with_symbol).
        let speaker: { name?: string; portrait?: number } | undefined;
        for (const line of lines) {
          const raw = texts[line.text];
          if (raw === undefined) throw new Error(`Chybí text ${line.text}.`);
          let person: { name?: string; portrait?: number } | undefined;
          if (line.who === 'party' || line.who === 'active') {
            const member = line.who === 'active' ? partyLeader(game) : game.party?.find(actor => actor.id === line.speaker);
            if (!member || (line.who === 'party' && member.stats && member.stats.conditions & 0x231)) continue;
            person = { name: member.name, portrait: member.stats?.portrait };
          } else if (line.who === 'npc' && line.speaker !== undefined) {
            let request = portraits.get(line.speaker);
            if (!request) {
              request = readNpcCharacter(source, line.speaker).then(npc => ({ name: npc.name, portrait: npc.portrait }));
              portraits.set(line.speaker, request);
            }
            person = await request;
          }
          if (spans.length) spans.push({ text: '\n\n' });
          const spoken = line.who === 'party' || line.who === 'active' || line.who === 'npc';
          if (lines.length > 1 && person?.name) spans.push({ text: `${person.name}: `, tone: spoken ? 2 : undefined, strong: true });
          const parsedSpans = parseDialogueText(raw, textCast()).spans;
          spans.push(...(spoken && lines.length > 1
            ? parsedSpans.map(span => span.tone === undefined ? { ...span, tone: 2 } : span)
            : parsedSpans));
          speaker = lines.length === 1 ? person : undefined;
        }
        if (!spans.length) return;
        let picture: Portrait | undefined;
        if (frame.picture && !cinematic) {
          let request = pictures.get(frame.picture);
          if (!request) {
            const pictureId = frame.picture;
            request = source.entry('PICTURE', pictureId).then(readPicture)
              .then(async picture => {
                const image = { ...picture.image, key: `PICTURE/${pictureId}` };
                await interfaceHdReady([image.key]);
                return { ...picture, image };
              });
            pictures.set(frame.picture, request);
          }
          picture = await request.catch(error => {
            reportDiagnostic(`Mapa ${map.id}, scénář ${id}, obrázek ${frame.picture}: ${String(error)}`);
            return undefined;
          });
        }
        const portrait = speaker?.portrait && world ? await portraitOf(source, speaker.portrait, world.palette) : undefined;
        await showMessage(speaker?.name ?? tr('Příběh', 'Story'), { spans, choices: [], words: [], align: 'left' }, [], portrait, undefined,
          { blank: frame.blank, picture, cinematic: Boolean(cinematic) });
      },
      npc(slot) {
        const npc = world?.map.npcs.find(actor => actor.slot === slot);
        const at = game.events.npcPoses?.get(npcKey(map.id, slot))
          ?? (npc && npcPosition(npc, game.events.hour ?? 8, 0));
        return at && { x: Math.round(at.x), y: Math.round(at.y), yaw: at.yaw };
      },
      positionNpc(slot, pose) {
        const key = npcKey(map.id, slot);
        if (pose) (game.events.npcPoses ??= new Map()).set(key, pose);
        else game.events.npcPoses?.delete(key);
      },
      visibleNpc(slot, visible) {
        const key = npcKey(map.id, slot);
        if (visible) game.events.disabledNpcs?.delete(key);
        else (game.events.disabledNpcs ??= new Set()).add(key);
      },
      quest(bit, set) { if (set) game.events.switches.add(bit); else game.events.switches.delete(bit); },
      awaken(member) {
        const stats = game.party?.find(actor => actor.id === member)?.stats;
        if (stats && !stats.health.value) { stats.health.value = 1; stats.conditions &= ~1; }
      },
      activate(member) {
        const actor = game.party?.find(other => other.id === member);
        if (actor) setPartyLeader(game, actor);
      },
      async chain(chain, at) {
        const current = world?.map ?? map;
        const start = current.events.chains[chain];
        if (!current.events.blocks[start]) throw new Error(`Chybí řetězec ${chain} v mapě ${current.id}.`);
        if (!game.events.disabledChains.has(`${current.id}:${chain}`)) {
          await eventState.run(current, start, at, mapEffects(source, current), { x: 0, y: 0, trigger: SCRIPT_TRIGGER });
        }
        return { mapId: world?.map.id ?? map.id, position: currentSpawn() };
      },
      async change(x, y, type, kind, value) {
        await changeMap(source, map.id, [{ mapId: map.id, x, y, kind, value, temporary: Boolean(type & 2) }]);
      },
      sound: effect => { void audio.play(effect); },
      stopSounds: () => { audio.stopEffects(); located.stopAll(); },
      async loadPalette(paletteId) {
        if (!world) return;
        try { world.palette = await source.palette(paletteId); }
        catch (error) { reportDiagnostic(`Mapa ${map.id}, scénář ${id}, paleta ${paletteId}: ${String(error)}`); }
      },
    });
  } catch (error) {
    const message = `Mapa ${map.id}, scénář ${id}: ${error instanceof Error ? error.message : String(error)}`;
    reportDiagnostic(message);
    throw new Error(message);
  } finally {
    if (ownsCinematic) {
      cinematic?.close();
      activeCinematic = undefined;
    }
    if (world?.map.id === map.id) view?.setScriptView();
    scriptDepth--;
  }
}

async function showPickup(source: Installation, loot: Loot, point?: { x: number; y: number }) {
  const view = scene;
  const gameFrame = gameScreen.querySelector<HTMLElement>('.game-frame')!;
  const leader = hudParty.querySelector('[data-selected]') ?? hudParty.firstElementChild;
  await arrangeBackpacks(source, game, loot.packets.length === 1);
  if (!view || !leader || gameScreen.hidden) return;
  const viewport = (view === scene2D ? canvas2D : canvas).getBoundingClientRect();
  const portrait = (leader.querySelector('canvas') ?? leader).getBoundingClientRect();
  const frame = gameFrame.getBoundingClientRect();
  const x = Math.max(viewport.left, Math.min(viewport.right, point?.x ?? viewport.left + viewport.width / 2));
  const y = Math.max(viewport.top, Math.min(viewport.bottom, point?.y ?? viewport.top + viewport.height * .8));
  const dx = portrait.left + portrait.width / 2 - x;
  const dy = portrait.top + portrait.height / 2 - y;
  const palette = await source.palette(19).catch(() => world?.palette);
  if (!palette) return;
  const images = await Promise.all([...new Set(loot.packets.filter(packet => packet.count > 0).map(packet => packet.item))]
    .map(async id => {
      const item = await source.item(id);
      return source.itemIcon(item.icon).catch(() => undefined);
    }));
  await Promise.all(images.map(async (image, index) => {
    if (!image) return;
    const sprite = imageCanvas(image, palette, 0);
    sprite.className = 'pickup-flight';
    sprite.setAttribute('aria-hidden', 'true');
    sprite.style.left = `${x - frame.left}px`;
    sprite.style.top = `${y - frame.top}px`;
    gameFrame.append(sprite);
    try {
      await sprite.animate([
        { transform: 'translate(-50%, -50%)' },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))` },
      ], { duration: 340, delay: index * 70, easing: 'ease-in-out', fill: 'both' }).finished;
    } finally {
      sprite.remove();
    }
  }));
}

const MAP_TEXT_TITLE = tr('Text z mapy', 'Map text');
const CHEST_TITLE = tr('Truhla', 'Chest');
const LOCKED_DOOR_TITLE = tr('Zamčené dveře', 'Locked door');

function mapEffects(source: Installation, map: World['map'], mapOverlay = false): EventEffects {
  return {
    script: (id, position) => playCampaignScript(source, map, id, position),
    signal: id => readDefaultSignal(source, id),
    diagnostic: reportDiagnostic,
    permanentText(id, raw) {
      void (async () => {
        const text = raw ?? readMapText(await source.mapTexts(map.id), id);
        setStatus(parseDialogueText(text, textCast()).spans.map(span => span.text).join('').trim());
      })();
    },
    async text(id, speaker, npcSpeaker, raw) {
      const text = raw ?? readMapText(await source.mapTexts(map.id), id);
      const person = npcSpeaker && speaker && world ? await readNpcCharacter(source, speaker).catch(() => undefined) : undefined;
      // A party member speaking shows his small portrait too, as the DOS text window does.
      const member = !person && speaker ? game.party?.find(other => other.id === speaker) : undefined;
      const portraitId = person?.portrait ?? member?.stats?.portrait;
      const portrait = portraitId && world ? await portraitOf(source, portraitId, world.palette) : undefined;
      await showMessage(person?.name ?? member?.name ?? MAP_TEXT_TITLE,
        text, [], portrait, undefined, undefined, undefined, mapOverlay);
    },
    async number(id) {
      const label = await source.systemText(201).catch(() => undefined) ?? 'Zadej číslo:';
      const text = id === undefined ? label : readMapText(await source.mapTexts(map.id), id);
      const input = document.createElement('input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.pattern = '[0-9]{1,4}';
      input.maxLength = 4;
      input.required = true;
      input.autofocus = true;
      input.setAttribute('aria-label', label);
      if (await showMessage(tr('Číselný vstup', 'Number input'), text, [{ value: 'submit', label: tr('Potvrdit', 'OK') }], undefined, input) === 'submit') {
        return Number(input.value);
      }
    },
    dialogue: id => talkTo(source, id),
    async confirm(id) {
      const message = parseDialogueText(readMapText(await source.mapTexts(map.id), id), textCast());
      const yes = message.choices.find(choice => choice.value === '0')?.label ?? tr('Ano', 'Yes');
      const no = message.choices.find(choice => choice.value === '1')?.label ?? tr('Ne', 'No');
      return await showMessage(tr('Rozhodnutí', 'Decision'), message, [{ value: 'yes', label: yes }, { value: 'no', label: no }]) === 'yes';
    },
    async place(service) {
      const texts = await source.mapTexts(map.id).catch(() => [] as string[]);
      return placeService(source, tr('Obchodník', 'Merchant'), service, texts);
    },
    recruit: id => recruitMember(source, game, id),
    hasMember: memberPresent,
    equipped: id => equippedCount(game, id),
    activeMember: id => partyLeader(game)?.id === id,
    activeId: () => partyLeader(game)?.id,
    encounter: (group, background) => fight(source, group, background || (world ? combatBackgroundAt(world, {
      x: Math.floor(game.location?.x ?? 0) + 1, y: Math.floor(game.location?.z ?? 0) + 1,
    }) : map.combatBackground)),
    confiscate: (id, count) => confiscateEquipment(game, id, count),
    resource: (key, delta) => delta === undefined || alterResources(game, key, delta) ? partyTotal(game, key) : undefined,
    changeCharacter: data => changeCharacter(source, data),
    item: id => source.item(id),
    async chest(id, looted) {
      const loot = looted ? undefined : await source.loot(id);
      if (!loot || (!loot.packets.length && !loot.gold && !loot.rations)) {
        await showMessage(CHEST_TITLE, tr('Truhla je prázdná.', 'The chest is empty.'));
        return;
      }
      const labels = await Promise.all(loot.packets.map(async ({ item, count }) =>
        `${(await source.item(item)).name} × ${count}`));
      if (loot.gold) labels.push(goldLabel(loot.gold));
      if (loot.rations) labels.push(`${tr('Zásoby', 'Rations')} × ${loot.rations}`);
      if (!await canTake(source, game, loot)) {
        await showMessage(CHEST_TITLE, labels.join('\n') + tr('\n\nDružina nemá dost místa na celý obsah.', '\n\nThe party does not have enough room for all of it.'));
        return;
      }
      if (await showMessage(CHEST_TITLE, labels.join('\n'), [{ value: 'take', label: tr('Vzít obsah', 'Take all') }]) === 'take') {
        return loot;
      }
    },
    actionSets: () => partyActionSets(source),
    async openChest({ id, junkpile, keep, text, act }) {
      if (!game.party?.length || !world) return 'closed';
      const contents = await chestContents(source, game, id);
      const palette = world.palette;
      // CHEST.C Open_chest_ModInit: the opening text appears in a window over the open chest.
      const intro = text === undefined ? undefined
        : async () => { await showMessage(MAP_TEXT_TITLE, readMapText(await source.mapTexts(map.id), text)); };
      // CHEST.C Take_item_from_chest / Put_item_in_chest: the action's value is the item, its extra the item type
      // (the service deck's niche, map 150, rewards the pistol this way).
      const chestAct = async (kind: 'take' | 'store', item: number, move: () => Promise<void>) => {
        const type = kind === 'store' ? STORE_ITEM_IN_CHEST_ACTION
          : junkpile ? TAKE_ITEM_FROM_JUNKPILE_ACTION : TAKE_ITEM_FROM_CHEST_ACTION;
        const { type: itemType } = await source.item(item);
        const ok = await act(type, itemType, item, async () => {
          await move();
          (game.events.chests ??= new Map()).set(id, contents);
          return true;
        });
        // An ACTION chain flushes a cloned EventProgress, detaching `contents` from `game.events.chests`.
        (game.events.chests ??= new Map()).set(id, contents);
        return ok;
      };
      const result = await showParty(source, game, palette, undefined, inventoryActions(source, map.flags),
        { kind: 'chest', contents, junkpile, intro, act: chestAct });
      if (keep) (game.events.chests ??= new Map()).set(id, contents);
      else game.events.chests?.delete(id);
      void showInventory();
      return result;
    },
    pickup: (loot, progress) => canTake(source, game, loot, progress),
    pickupAnimation(at) {
      const point = scene?.pickupPoint(at.x, at.y, at.npc);
      return loot => showPickup(source, loot, point).catch(error => reportDiagnostic(`Animace sebrání: ${String(error)}`));
    },
    async useEquipped(at, id, consume) {
      const packet = itemPacketAt(game, at);
      if (!packet?.count || packet.item !== id) return false;
      if (consume) await changePacket(source, game, at, packet.count > 1 ? { ...packet, count: packet.count - 1 } : undefined);
      return true;
    },
    visible: async () => fullLight || partyCanSee(source, game, (map.flags & ~3) | (mapLightState ?? lightState(map.flags))),
    async trap(data) {
      const { success, lucky } = await springTrap(source, game, data);
      const text = await source.systemText(720).catch(() => undefined) ?? '{SUBJ}{NAME} měl štěstí a unikl pasti!';
      for (const name of lucky) await showMessage(tr('Past', 'Trap'), text.replace(/\{SUBJ\}\{NAME\}/g, name));
      return success;
    },
    dismiss: (member, mode, returnSlot) => dismissFromParty(source, member, mode, returnSlot),
    activate(member) {
      const party = game.party ?? [];
      const actor = party.find(other => other.id === member);
      if (!actor || (actor.stats?.conditions ?? 0) & 0x211) return false;
      setPartyLeader(game, actor);
      return true;
    },
    face(direction) {
      if (!scene) return;
      const pose = scene.getPose();
      scene.restorePose({ ...pose, yaw: -direction * Math.PI / 2 });
      updatePose(pose.x, pose.z, -direction * Math.PI / 2);
    },
    npcPose: slot => scene?.npcPose(slot),
    is2D: () => world?.kind === '2d',
    async lock({ kind, percentage, key, trap, text, opened }) {
      // DOOR.C Do_Door, CHEST.C Closed_chest: the inventory with the door or closed chest and its lock button.
      if (!game.party?.length || !world) return;
      const palette = world.palette;
      const intro = text === undefined ? undefined
        : async () => { await showMessage(MAP_TEXT_TITLE, readMapText(await source.mapTexts(map.id), text)); };
      const openedText = opened === undefined ? undefined
        : async () => { await showMessage(MAP_TEXT_TITLE, readMapText(await source.mapTexts(map.id), opened)); };
      const screen: LockScreen = { kind: 'lock', chest: kind === 'chest', percentage, key, trap, intro, opened: openedText,
        sound: sample => void audio.play({ sample, volume: 100, variability: 0, frequency: 0 }) };
      await showParty(source, game, palette, undefined, inventoryActions(source, map.flags), screen);
      void showInventory();
      // Set_permanent_message_nr: the result goes to the status line; only the map's opening text gets a window.
      if (screen.message) setStatus(screen.message);
      return screen.result;
    },
    wipe: wipeScreen,
    lightState(state) {
      if (state !== undefined && world) {
        mapLightState = state & 3;
        void applyLight(true);
      }
      return mapLightState ?? (world ? lightState(world.map.flags) : 0);
    },
    music(number) {
      mapMusic = number === 255 ? undefined : number;
      playMapMusic();
    },
    located(effect, x, y) {
      const at = { x: x + .5, y: y + .5 };
      if (effect) {
        located.add(effect, at.x, at.y);
        if (locatedSounds.length < 64) locatedSounds.push({ ...effect, ...at });
      } else {
        located.removeAt(at.x, at.y);
        locatedSounds = locatedSounds.filter(sound => sound.x !== at.x || sound.y !== at.y);
      }
    },
    async pause(ticks) {
      if (ticks) await new Promise(resolve => setTimeout(resolve, ticks * 1000 / 60));
      else await waitForPlayer();
    },
    async playAnimation(animation) {
      if (!world) return;
      let x = animation.x, y = animation.y;
      if (animation.relative && world.kind === '2d') {
        const pose = currentSpawn();
        x += Math.round(180 + (animation.tile.x - pose.x) * 16);
        y += Math.round(96 + (animation.tile.y - pose.y) * 16);
      }
      const player = new Cinematic(source, element('cinematic-frame'), element('cinematic-fade'), element('cinematic-next'),
        world.palette, message => reportDiagnostic(`Mapa ${map.id}, animace ${animation.id}: ${message}`));
      try {
        await player.start(animation.id, Math.max(0, x), Math.max(0, y), animation.mode);
        await player.play(undefined, animation.repetitions);
      } finally {
        player.close();
      }
    },
    async waitHours(hours) {
      // EVENTS.C Wait_event: Wait_x_hours; the hourly chains are left out while this chain is still running.
      await passHours(source, map, hours, false);
    },
    waiting: () => waitingHours,
    async ending() {
      await showMessage(tr('Konec', 'The End'), tr('Tímto příběh Albionu končí. Děkujeme za hraní.', 'This is the end of the story of Albion. Thank you for playing.'));
      showTitle();
    },
    async unlock(key, inventory, description) {
      const prompt = description === undefined ? undefined : readMapText(await source.mapTexts(map.id), description);
      if (!inventory.size) {
        await showMessage(LOCKED_DOOR_TITLE, prompt ?? tr('V inventáři nemáš žádný klíč.', 'You have no key in your inventory.'));
        return;
      }
      const choices = await Promise.all([...inventory.keys()].map(async id =>
        ({ value: String(id), label: (await source.item(id)).name })));
      const selected = await showMessage(LOCKED_DOOR_TITLE, prompt ?? tr('Vyber předmět z inventáře.', 'Choose an item from the inventory.'), choices);
      if (!selected) return;
      if (Number(selected) !== key) {
        await showMessage(LOCKED_DOOR_TITLE, tr('Tento předmět zámek neotevře.', 'This item does not open the lock.'));
        return;
      }
      return source.item(key);
    },
    async exit(mapId, destination) {
      if (!await openMap(mapId, { destination })) throw new Error(status.textContent ?? tr(`Mapu ${mapId} nelze otevřít.`, `Map ${mapId} cannot be opened.`));
    },
    async cloneMap(from, to) {
      const original = [...game.permanentChanges.values()].filter(change => change.mapId === from);
      for (const [key, change] of game.permanentChanges) if (change.mapId === to) game.permanentChanges.delete(key);
      for (const change of original) {
        game.permanentChanges.set(`${to}:${change.x}:${change.y}:${change.kind}`, { ...change, mapId: to });
      }
    },
    change: changes => changeMap(source, map.id, changes),
    sound: effect => { void audio.play(effect); },
  };
}

function triggerEvent(position: Spawn, trigger: number, x = position.x, y = position.y, npc?: number) {
  if (!world || !installation || loading || runningEvent || partyDefeated()) return false;
  const { map } = world;
  const source = installation;
  const start = eventState.find(map, x, y, trigger);
  if (start === undefined) return false;
  void runActivity(() => eventState.run(map, start, position,
    mapEffects(source, map, world?.kind === '3d' && trigger === EXAMINE), { x, y, trigger, npc }), trigger !== NPC_STEP);
  return true;
}

/** The main menu at program start once the game data are there; the web launcher before that. */
function showTitle() {
  if (installation) void mainMenu('start');
  else showLauncher();
}

/** The web launcher: choosing the game folder, the helper pages and the port's settings ("Konec hry" leads here). */
function showLauncher() {
  closeContextMenu();
  // MAINMENU.C: the main menu is silent.
  music.stop();
  gameScreen.hidden = true;
  titleScreen.hidden = false;
  updateControls();
  void refreshContinue();
  void applyLauncherPicture();
  newButton.focus({ preventScroll: true });
}

function showGame() {
  titleScreen.hidden = true;
  gameScreen.hidden = false;
  updateControls();
  playMapMusic();
  focusView();
}

let latestSave: number | undefined;
async function refreshContinue() {
  latestSave = undefined;
  continueButton.disabled = true;
  const source = installation;
  if (!source) return;
  const edition = await source.edition().catch(() => undefined);
  const saves = edition ? await listSaves(edition).catch(() => []) : [];
  if (source !== installation) return;
  latestSave = saves.filter(save => save.compatible).sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))[0]?.slot;
  continueButton.disabled = latestSave === undefined || loading;
}

function dialogChoice(dialog: HTMLDialogElement) {
  dialog.returnValue = '';
  return new Promise<string>(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
    dialog.showModal();
  });
}

/** A saved game's line in the list: its typed name, for older saves the place and the time. */
/** Where a game stands, for the save windows: the campaign's chapter (the default name of a new save, at most the 40
 *  characters of MAX_SAVED_GAME_NAME_LENGTH) and the segment's heading with the day and hour (the restore window). */
function placeLabels(mapId: number, segment: number | undefined, day?: number, hour?: number) {
  const story = storyPlace(segment, mapId);
  const dayLabel = day && `${tr('den', 'day')} ${day}`;
  const time = [dayLabel, hour !== undefined && `${hour}:00`].filter(Boolean).join(', ');
  const place = story?.heading ?? MAP_NAMES.get(mapId) ?? tr(`Mapa ${mapId}`, `Map ${mapId}`);
  return {
    name: [story?.chapter ?? place, dayLabel].filter(Boolean).join(', ').slice(0, 40),
    // The DOS font has no middle dot; the dash it has (the English font may not, so a hyphen there).
    line: [place, time].filter(Boolean).join(tr(' – ', ' - ')),
  };
}

function saveName(save: SaveInfo) {
  return save.name || placeLabels(save.mapId, save.storySegment, save.day, save.hour).name;
}

/** MAINMENU.C Main_menu_Load_game / Main_menu_Save_game. Loading lists only the saved games (or says text 717 that
 *  there are none), each with a second line for the part of the game; saving shows ten slots, and one more after the
 *  last used one once those run out (up to 99, MAX_SAVED_GAMES − 1). The name is typed in INPUT.C's window: for an
 *  empty slot text 714 with the part of the game filled in, for a used one text 713 (overwrite?) with its name to
 *  keep or change; nothing is saved without a name. Slot 100 holds the game left with "Konec hry" (Temporary saved
 *  game) and is not listed. */
/** When the position was saved and at which difficulty. */
function saveDetail(save: SaveInfo) {
  const difficulty = DIFFICULTIES.find(entry => entry.id === (save.difficulty ?? DEFAULT_DIFFICULTY))!.name;
  return [save.savedAt ? new Date(save.savedAt).toLocaleString(locale) : undefined, `${tr('obtížnost', 'difficulty')}: ${difficulty}`].filter(Boolean).join(' · ');
}

async function chooseSave(mode: 'save' | 'load', host: HTMLElement): Promise<{ slot: number; name?: string } | { importDos: true } | undefined> {
  if (!installation) return;
  const source = installation;
  const edition = await source.edition();
  const allSaves = await listSaves(edition);
  const quickSave = allSaves.find(save => save.slot === QUICK_SAVE_SLOT);
  const autoSaveInfo = allSaves.find(save => save.slot === AUTO_SAVE_SLOT);
  const saves = new Map(allSaves.filter(save => save.slot >= 1 && save.slot < AUTO_SAVE_SLOT).map(save => [save.slot, save]));
  const text = (id: number, fallback: string) => systemMessage(source, id, fallback);
  const rows: SaveRow[] = [];
  if (mode === 'load') {
    if (quickSave) {
      rows.push({
        slot: QUICK_SAVE_SLOT,
        label: 'QS',
        quick: true,
        name: `${tr('Rychlé uložení', 'Quick save')}: ${saveName(quickSave)}`,
        blocked: !quickSave.compatible,
        place: placeLabels(quickSave.mapId, quickSave.storySegment, quickSave.day, quickSave.hour).line,
        detail: quickSave.compatible ? saveDetail(quickSave) : tr('jiná instalace nebo verze', 'different installation or version'),
      });
    }
    if (autoSaveInfo) {
      rows.push({
        slot: AUTO_SAVE_SLOT,
        label: 'AS',
        quick: true,
        name: `${tr('Automatické uložení', 'Auto-save')}: ${saveName(autoSaveInfo)}`,
        blocked: !autoSaveInfo.compatible,
        place: placeLabels(autoSaveInfo.mapId, autoSaveInfo.storySegment, autoSaveInfo.day, autoSaveInfo.hour).line,
        detail: autoSaveInfo.compatible ? saveDetail(autoSaveInfo) : tr('jiná instalace nebo verze', 'different installation or version'),
      });
    }
    for (const save of [...saves.values()].sort((a, b) => a.slot - b.slot)) {
      rows.push({ slot: save.slot, name: saveName(save), blocked: !save.compatible,
        place: placeLabels(save.mapId, save.storySegment, save.day, save.hour).line,
        detail: save.compatible ? saveDetail(save) : tr('jiná instalace nebo verze', 'different installation or version') });
    }
    if (!rows.length) {
      // Text 717, and the port's import of a DOS save, which may be the game to go on with.
      const choice = await showMessage(tr('Obnovit hru', 'Load game'), await text(717, 'Nejsou žádné uložené hry!'),
        [{ value: 'import', label: IMPORT_DOS_LABEL }]);
      return choice === 'import' ? { importDos: true as const } : undefined;
    }
  } else {
    const count = Math.min(AUTO_SAVE_SLOT - 1, Math.max(10, Math.max(0, ...saves.keys()) + 1));
    for (let slot = 1; slot <= count; slot++) {
      const save = saves.get(slot);
      rows.push({ slot, name: save && saveName(save), detail: save && saveDetail(save) });
    }
  }
  const [question, empty] = await Promise.all([
    mode === 'load' ? text(711, 'Kterou uloženou hru chceš obnovit?') : text(712, 'Kam chceš hru uložit?'), text(716, 'Prázdné')]);
  const slot = await saveWindow(host, rows, question.replace(/\{[^}]*\}/g, ''), empty.replace(/\{[^}]*\}/g, ''),
    mode === 'load' ? IMPORT_DOS_LABEL : undefined);
  if (slot === undefined) return;
  if (slot === 'extra') return { importDos: true as const };
  if (mode === 'load') return { slot };
  const old = saves.get(slot);
  const prompt = old ? await text(713, 'Přepsat tuto uloženou hru?') : await text(714, 'Zadej jméno uložené hry:');
  const here = placeLabels(world?.map.id ?? 0, game.events.storySegment, game.events.day, game.events.hour).name;
  const name = await inputStringWindow(host, prompt.replace(/\{[^}]*\}/g, '').trim(), old ? saveName(old) : here);
  return name ? { slot, name } : undefined;
}

const IMPORT_DOS_LABEL = tr('Importovat DOS save', 'Import DOS save');

function pickDosSave() {
  const input = element<HTMLInputElement>('dos-save-file');
  input.value = '';
  input.click();
}

/** The browser's file window for a DOS save (SAVES/SAVE.0xx); undefined when it is cancelled. */
function chooseDosSaveFile() {
  return new Promise<File | undefined>(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.addEventListener('change', () => resolve(input.files?.[0]), { once: true });
    input.addEventListener('cancel', () => resolve(undefined), { once: true });
    input.click();
  });
}

async function importDos(file: File) {
  if (!installation || loading || runningEvent) return;
  endTestLocation();
  const source = installation;
  loading = true;
  updateControls();
  try {
    const { importDosSave } = await import('./dos-save.ts');
    const { name, state } = await importDosSave(source, new Uint8Array(await file.arrayBuffer()));
    showGame();
    if (await openMap(state.location!.mapId, { restored: state })) {
      setStatus(tr(`Načtena DOS pozice „${name || file.name}“. Ulož ji do webové pozice.`,
        `DOS save "${name || file.name}" loaded. Save it to a web slot.`));
      focusView();
    } else if (!world) showTitle();
  } catch (error) {
    setStatus(`${tr('DOS save nelze načíst', 'Cannot load the DOS save')}: ${error instanceof Error ? error.message : String(error)}`, true);
  } finally {
    loading = false;
    updateControls();
  }
}

async function handleSave(load: boolean, slot: number, quiet = false, name?: string) {
  if (!installation || loading || runningEvent) return;
  if (load) endTestLocation();
  const source = installation;
  loading = true;
  updateControls();
  try {
    const edition = await source.edition();
    if (load) {
      const restored = await loadGame(slot, edition);
      showGame();
      if (await openMap(restored.location!.mapId, { restored })) {
        if (slot === QUICK_SAVE_SLOT) setStatus(tr('Rychlé uložení načteno (F7 / F9).', 'Quick save loaded (F7 / F9).'));
        focusView();
      } else if (!world) showTitle();
    } else if (world && scene) {
      game.location = { mapId: world.map.id, ...scene.getPose() };
      game.events.locatedSounds = locatedSounds.length ? locatedSounds.map(sound => ({ ...sound })) : undefined;
      game.events.mapMusic = mapMusic;
      game.events.lightState = mapLightState;
      await arrangeBackpacks(source, game);
      await saveGame(slot, edition, game, name);
      void refreshContinue();
      if (!quiet) {
        setStatus(slot === QUICK_SAVE_SLOT
          ? tr('Rychle uloženo (F6).', 'Quick saved (F6).')
          : tr(`Hra uložena do pozice ${slot}.`, `Game saved to slot ${slot}.`));
      }
    }
  } catch (error) {
    if (load && slot === QUICK_SAVE_SLOT && error instanceof Error && /prázdná|empty/i.test(error.message)) {
      setStatus(tr('Žádné rychlé uložení k načtení (ulož přes F6).', 'No quick save to load (press F6 to save).'), true);
    } else {
      setStatus(error instanceof Error ? error.message : String(error), true);
    }
  } finally {
    loading = false;
    updateControls();
  }
}

async function autoSave(reason?: string) {
  if (!installation || !world || !scene || partyDefeated() || !game.party?.length) return;
  try {
    const edition = await installation.edition();
    const baseName = placeLabels(world.map.id, game.events.storySegment, game.events.day, game.events.hour).name;
    const name = reason ? `${reason} · ${baseName}` : baseName;
    game.location = { mapId: world.map.id, ...scene.getPose() };
    game.events.locatedSounds = locatedSounds.length ? locatedSounds.map(sound => ({ ...sound })) : undefined;
    game.events.mapMusic = mapMusic;
    game.events.lightState = mapLightState;
    await saveGame(AUTO_SAVE_SLOT, edition, game, name);
    void refreshContinue();
  } catch { /* auto-save never interrupts gameplay */ }
}

async function quickSave() {
  if (!installation || !world || !scene || loading || runningEvent || menuOpen || partyDefeated() || !automapCanvas.hidden) return;
  const name = placeLabels(world.map.id, game.events.storySegment, game.events.day, game.events.hour).name;
  await handleSave(false, QUICK_SAVE_SLOT, false, name);
}

async function quickLoad() {
  if (!installation || loading || runningEvent || menuOpen || !automapCanvas.hidden) return;
  await handleSave(true, QUICK_SAVE_SLOT);
}

// The map browser (maps/) links here as ?map=123&x=8&y=4: a fresh game with Tom placed on that square, facing
// yaw=0..2π (linkYaw) or the exit direction dir=0..3 (north, east, south, west).
const startParams = new URLSearchParams(location.search);
let pendingStart = Number(startParams.get('map')) || undefined;

// A test session (?map=…, reference starts) gives every member at least 100 gold (in tenths), so that inns, healers
// and shops can be tried; members who join during the session get it too. A new or loaded game keeps its own gold.
const TEST_GOLD_PER_MEMBER = 1000;

function giveTestGold(state: GameState) {
  for (const member of state.party ?? []) member.gold = Math.max(member.gold, TEST_GOLD_PER_MEMBER);
}

/** PRTLOGIC.C Add_party_member; in a test session the newcomer gets the test gold. */
async function recruitMember(source: Installation, state: GameState, id: number) {
  const joined = await recruit(source, state, id);
  if (joined && testLocation) giveTestGold(state);
  return joined;
}

async function startAtMap(id: number) {
  if (!installation || loading || runningEvent) return;
  const x = Number(startParams.get('x')), y = Number(startParams.get('y'));
  const direction = Number(startParams.get('dir')) || 0;
  const angle = startParams.get('yaw');
  const yaw = angle !== null && angle.trim() !== '' && Number.isFinite(Number(angle)) ? Number(angle) : -direction * Math.PI / 2;
  const destination = x > 0 && y > 0 ? { x, y, yaw } : undefined;
  loading = true;
  updateControls();
  try {
    const fresh = await startOriginalGame(installation);
    giveTestGold(fresh);
    showGame();
    if (await openMap(id, { destination, fresh })) {
      testLocation = true;
      writeTestLocation();
      focusView();
    } else showTitle();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    loading = false;
    updateControls();
  }
}

/** The difficulty of a new game (game-settings/difficulties), from a menu in the middle of the screen. */
async function chooseDifficulty() {
  const items = DIFFICULTIES.map(({ id, name, description }) => ({ value: id, label: name, description }));
  const choice = await contextMenu(innerWidth / 2, innerHeight / 3, tr('Obtížnost', 'Difficulty'), items, { dos: true, center: true });
  return isDifficulty(choice) ? choice : undefined;
}

async function handleNewGame(chosen?: Difficulty) {
  if (!installation || loading || runningEvent) return;
  const difficulty = chosen ?? await chooseDifficulty();
  if (!difficulty) return;
  endTestLocation();
  loading = true;
  updateControls();
  try {
    const fresh = { ...await startOriginalGame(installation), difficulty };
    showGame();
    if (await openMap(300, { destination: TORONTO_START, fresh })) focusView();
    else showTitle();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    loading = false;
    updateControls();
  }
}

function openInventory(memberId?: number) {
  if (!installation || !world || loading || runningEvent || menuOpen || !game.party?.length) return;
  const source = installation;
  const palette = world.palette;
  const actions = inventoryActions(source, world.map.flags);
  void runActivity(async () => {
    await showParty(source, game, palette, memberId, actions);
    await applyLight(true);
    scene3D?.snapShade();
  });
}

async function waitHours() {
  const dialog = document.createElement('dialog');
  dialog.className = 'dos-popup dos-wait';
  const frame = gameScreen.querySelector<HTMLElement>('.game-frame')!.getBoundingClientRect();
  dialog.style.setProperty('--dos-px', `${frame.width / 360}px`);
  dialog.style.setProperty('--wait-center', `${frame.top + frame.height * .4}px`);
  const form = document.createElement('form');
  form.method = 'dialog';
  const question = document.createElement('p');
  question.className = 'dos-wait-question';
  question.textContent = tr('Kolik hodin počkat?', 'How many hours to wait?');
  let value = 1;
  const bar = numberBar(1, 1, 24, next => { value = next; }, { maxButton: true, label: question.textContent });
  const ok = document.createElement('button');
  ok.textContent = 'OK';
  ok.value = 'wait';
  form.append(question, bar, ok);
  dialog.append(form);
  dialog.setAttribute('aria-label', question.textContent);
  dialog.oncontextmenu = event => { event.preventDefault(); dialog.close(); };
  document.body.append(dialog);
  modalOpen++;
  updateControls();
  try {
    const chosen = dialogChoice(dialog);
    bar.focus({ preventScroll: true });
    return await chosen === 'wait' ? value : undefined;
  } finally {
    modalOpen = Math.max(0, modalOpen - 1);
    updateControls();
    dialog.remove();
  }
}

/** SCRIPT.C Wipe: 0 just shows the changed map, 1 wipes it with the slab (USERFACE.C Wipe_out), 2/3 fade it out to
 *  black or white and 4/5 fade it back in from black or white (COLOURS.C, paletteFade). */
async function wipeScreen(type: number) {
  const shade = element('cinematic-fade');
  if (type === 0) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  else if (type === 1) await wipeOut();
  else if (type === 2 || type === 3) await paletteFade(shade, type === 2 ? '#000' : '#fff', false);
  else if (type === 4 || type === 5) await paletteFade(shade, type === 4 ? '#000' : '#fff', true);
}

/** USERFACE.C Wipe_out: the slab covers the screen from the top, the first 8 lines, then a 16-line band each frame;
 *  the next screen update shows the new picture at once. */
async function wipeOut() {
  const frame = gameScreen.querySelector<HTMLElement>('.game-frame');
  if (!frame) return;
  const cover = document.createElement('div');
  cover.className = 'wipe-out';
  cover.setAttribute('aria-hidden', 'true');
  frame.append(cover);
  try {
    for (let covered = 8; covered < 240; covered += 16) {
      cover.style.setProperty('--covered', String(Math.min(240, covered)));
      await new Promise(resolve => setTimeout(resolve, VGA_FRAME_MS));
    }
    cover.style.setProperty('--covered', '240');
    await new Promise(resolve => setTimeout(resolve, VGA_FRAME_MS));
  } finally {
    cover.remove();
  }
}

/** Wait_4_user: until the next click or key. */
function waitForPlayer() {
  return new Promise<void>(resolve => {
    const done = (event: Event) => {
      if (event instanceof KeyboardEvent && event.repeat) return;
      window.removeEventListener('pointerdown', done, true);
      window.removeEventListener('keydown', done, true);
      resolve();
    };
    window.addEventListener('pointerdown', done, true);
    window.addEventListener('keydown', done, true);
  });
}

/** PRTLOGIC.C Kill_party_member, Remove_party_member and EVENTS.C: when the active member can no longer lead, the
 *  player picks another (Select_new_active_member); with nobody able to lead the game is over. */
async function keepLeader() {
  const source = installation;
  const leader = partyLeader(game);
  if (!source || !leader || canLead(leader) || partyDefeated() || gameScreen.hidden) return;
  if (!await chooseLeader(source)) void gameOver(source);
}

/** PRTLOGIC.C Select_new_active_member: the player picks who leads now; undefined when nobody can. */
async function chooseLeader(source: Installation) {
  const host = gameScreen.querySelector<HTMLElement>('.game-frame') ?? document.body;
  const chosen = await selectNewLeader(source, game, host, message => setStatus(message));
  if (chosen) {
    setPartyLeader(game, chosen);
    setStatus('');
    void updateHud();
  }
  return chosen;
}

/** EVENTS.C Remove_member_event: the leaver's items in the after-combat window, a new leader first if needed. */
function dismissFromParty(source: Installation, member: number, mode: number, returnSlot: number) {
  return dismissMember(source, game, member, mode, returnSlot,
    (_, contents) => showLeaverItems(source, game, world?.palette ?? new Uint8Array(768), contents),
    () => chooseLeader(source));
}

/** GAMETIME.C Waiting_flag (MAIN.EXE 0x15cc68): true during Wait_x_hours / rest. */
let waitingHours = false;

/** GAMETIME.C Next_hour once the clock has moved on: the party's hour (lights, poison, tiredness) with its texts,
 *  then the map's EVERY_HOUR chains unless `chains` is false. */
async function passHour(source: Installation, map: World['map'], { waiting = false, chains = true } = {}) {
  const report = await nextHour(source, game, { waiting, spaceship: Boolean(map.flags & 16) });
  if (report.damage.size) void updateHud();
  for (const id of report.texts) {
    await showMessage(tr('Čas', 'Time'), await source.systemText(id).catch(() => undefined) ?? (id === 733 ? 'Všichni jsou vyčerpáni!' : 'Všichni jsou unaveni!'));
  }
  if (chains && world?.map.id === map.id && !partyDefeated()) {
    const previousWaiting = waitingHours;
    waitingHours = waiting;
    try {
      await batchMapChanges(source, () =>
        eventState.globals(map, EVERY_HOUR, currentSpawn, mapEffects(source, map), () => world?.map.id === map.id));
    } finally {
      waitingHours = previousWaiting;
    }
  }
}

/** GAMETIME.C Wait_x_hours: the hours pass one by one, the party counting as waiting; stops if the map changes. */
async function passHours(source: Installation, map: World['map'], hours: number, chains = true) {
  await batchMapChanges(source, async () => {
    for (let hour = 0; hour < hours && world?.map.id === map.id && !partyDefeated(); hour++) {
      advanceTime(game, STEPS_PER_HOUR);
      await passHour(source, map, { waiting: true, chains });
    }
  });
  updateTime();
  await applyLight(true);
  scene3D?.snapShade();
}

/** CAMP.C Enter_Camp: MAKE_CAMP_ACTION without an actor goes through the event chains first (with Mellthas in the
 *  party Sira's set plays scenario 60 once); the camp screen opens unless a chain forbids it. */
async function enterCamp(source: Installation, map: World['map'], camp: () => Promise<unknown>) {
  await eventState.performAction(map, currentSpawn(), mapEffects(source, map),
    { type: MAKE_CAMP_ACTION, extra: 0, value: 0, execute: async () => { await camp(); return true; } });
}

function restOrWait() {
  if (!installation || !world || loading || runningEvent || !game.party?.length || !restLabel()) return;
  const map = world.map;
  const mapType = world.map.flags >> 2 & 3;
  const source = installation;
  void runActivity(async () => {
    // MAP_PUM.C: neither camping nor waiting while a monster is watching (text 601).
    if (scene?.monsterWatching()) {
      await showMessage(restLabel() ?? REST_LABELS.camp, await source.systemText(601).catch(() => undefined) ?? 'Je to zde poněkud nebezpečné!');
      return;
    }
    if (map.id === 300 || mapType === 0) {
      const hours = await waitHours();
      if (hours) await passHours(source, map, hours);
    } else if (mapType !== 3) {
      // MAP_PUM.C: camping is blocked for CAMP_INTERVAL hours (text 603), PUM_Map_Build_camp asks first (text 726).
      if ((game.events.campHours ?? 0) < settings.survival.camp.minHoursBetweenRests) {
        await showMessage(REST_LABELS.camp, await source.systemText(603).catch(() => '') || 'Od posledního odpočinku ještě neuplynulo osm hodin.');
        return;
      }
      const question = await source.systemText(726).catch(() => '') || 'Skutečně odpočívat?';
      if (await showMessage(REST_LABELS.camp, question, [{ value: 'yes', label: tr('Ano', 'Yes') }, { value: 'no', label: tr('Ne', 'No') }]) === 'yes') {
        if (world) await enterCamp(source, map, () => showCamp(source, game, world!.palette,
          { mapType, passHours: hours => passHours(source, map, hours) }));
      }
    }
  });
}

// MAINMENU.C Main_menu_ModInit: one of the pictures 20–27, chosen each time the menu opens.
const TEMPORARY_SAVE = 100;
let menuScreen: HTMLElement | undefined;
let mainMenuShown = false;

/** MAINMENU.C Main_menu_DisInit: the slab, a picture centred over the map lines and the version. */
async function showMenuScreen(source: Installation, frame: HTMLElement) {
  if (!menuScreen) {
    menuScreen = document.createElement('div');
    menuScreen.className = 'main-menu-screen';
    const version = document.createElement('p');
    version.className = 'main-menu-version';
    version.append(tr('Albion – webový port', 'Albion - web port'), document.createElement('br'), 'Copyright 1996 Blue Byte Software GmbH');
    menuScreen.append(version);
  }
  menuScreen.querySelector('canvas')?.remove();
  menuPictureId = 20 + Math.floor(Math.random() * 8);
  const art = await menuPicture(source, menuPictureId);
  if (art) {
    art.className = 'main-menu-picture';
    menuScreen.prepend(art);
  }
  if (menuScreen.parentElement !== frame) frame.append(menuScreen);
  menuScreen.hidden = false;
}

// MAINMENU.C: one of the eight pictures 20–27 behind the main menu; the launcher shows the last one too.
let menuPictureId = 20 + Math.floor(Math.random() * 8);

/** A main menu picture (HD when the pack has it), with its original size in --w and --h. */
async function menuPicture(source: Installation, id: number) {
  const picture = await source.entry('PICTURE', id).then(readPicture).catch(() => undefined);
  if (!picture) return;
  const image = { ...picture.image, key: `PICTURE/${id}` };
  await interfaceHdReady([image.key]);
  const art = hdImageCanvas(image, picture.palette) ?? imageCanvas(picture.image, picture.palette);
  art.style.setProperty('--w', String(picture.image.width));
  art.style.setProperty('--h', String(picture.image.height));
  return art;
}

/** The launcher, and the prompt before the intro, over the main menu's picture. */
async function applyLauncherPicture() {
  const source = installation;
  if (!source) return;
  const id = menuPictureId;
  const art = await menuPicture(source, id);
  if (!art || source !== installation || id !== menuPictureId) return;
  const url = cssImage(art);
  // An original picture keeps its pixels when enlarged, an HD one is smoothed.
  for (const screen of [titleScreen, element('video-screen')]) {
    screen.style.setProperty('--title-picture', url);
    screen.toggleAttribute('data-picture-hd', art.dataset.hd !== undefined);
  }
}

/** MAINMENU.C Main_menu_MainLoop: the main menu (text 700) centred over the map lines, until a choice leaves it.
 *  start: at program start, without saving, the intro and the credits (as in the released game); map: from the
 *  game; over: after a game over, without Continue and saving (Main_menu_PUM_evaluator); combat: over the combat
 *  screen (MAIN_MENU_COMBAT), without saving, the intro and the credits; the choice that leaves the combat is returned
 *  instead of run. */
async function mainMenu(mode: 'start' | 'map' | 'over' | 'combat', combatScreen?: HTMLDialogElement): Promise<(() => unknown) | undefined> {
  const source = installation;
  if (!source || mainMenuShown || (mode === 'map' && (gameScreen.hidden || loading || runningEvent || menuOpen))) return;
  closeContextMenu();
  mainMenuShown = true;
  const wasOpen = menuOpen;
  menuOpen = true;
  titleScreen.hidden = true;
  gameScreen.hidden = false;
  updateControls();
  // Main_menu_ModInit: SOUND_Sound_off.
  music.stop();
  const ids = [64, 415, 416, 700, 702, 703, 704, 705, 706, 707, 708, 709, 710, 715, 741, 742, 743];
  const texts = new Map(await Promise.all(ids.map(async id => [id, (await systemMessage(source, id, '')).replace(/\{[^}]*\}/g, '').trim()] as const)));
  const text = (id: number, fallback: string) => texts.get(id) || fallback;
  // In combat the menu covers the combat screen (a modal dialog above the map).
  const frame = combatScreen ?? gameScreen.querySelector<HTMLElement>('.game-frame')!;
  combatScreen?.toggleAttribute('data-main-menu', true);
  const ask = async (id: number, fallback: string) =>
    await showMessage(text(700, 'Hlavní nabídka'), text(id, fallback), [{ value: 'yes', label: tr('Ano', 'Yes') }, { value: 'no', label: tr('Ne', 'No') }]) === 'yes';
  await showMenuScreen(source, frame);
  await refreshContinue();
  let next: (() => unknown) | undefined;
  try {
    for (;;) {
      const items: (MenuItem | 'separator')[] = [];
      if (mode !== 'over') items.push({ value: 'continue', label: text(703, 'Pokračovat ve hře') }, 'separator');
      items.push({ value: 'new', label: text(702, 'Nová hra') }, { value: 'load', label: text(704, 'Obnovit hru') });
      if (mode === 'map') items.push({ value: 'save', label: text(705, 'Uložit hru') });
      items.push('separator', { value: 'options', label: text(706, 'Možnosti') },
        { value: 'port-settings', label: tr('Nastavení portu', 'Port settings') });
      // Main_menu_PUM_evaluator: no intro or credits at program start (the released game) and in combat.
      if (mode === 'map' || mode === 'over') items.push({ value: 'intro', label: text(707, 'Shlédnout intro') }, { value: 'credits', label: text(708, 'Autoři') });
      items.push('separator', { value: 'end', label: text(709, 'Konec hry') });
      const rect = frame.getBoundingClientRect(), unit = rect.width / 360;
      // The main menu stays until one of its entries is chosen; the game waits meanwhile.
      const choice = await contextMenu(rect.left + rect.width / 2, rect.top + 96 * unit, text(700, 'Hlavní nabídka'), items,
        { dos: true, center: true, modal: true });
      if (choice === undefined) {
        if (mode === 'map' || mode === 'combat') break;
        continue;
      }
      if (choice === 'continue') {
        // Main_menu_Continue_game: at program start the most recently saved game, otherwise a new one.
        if (mode === 'start') {
          const slot = latestSave;
          const difficulty = slot === undefined ? await chooseDifficulty() : undefined;
          if (slot === undefined && !difficulty) continue;
          next = slot !== undefined ? () => handleSave(true, slot) : () => handleNewGame(difficulty);
        }
        break;
      }
      if (choice === 'new') {
        if (await ask(715, 'Opravdu začít novou hru?')) {
          const difficulty = await chooseDifficulty();
          if (difficulty) { next = () => handleNewGame(difficulty); break; }
        }
      } else if (choice === 'load') {
        const chosen = await chooseSave('load', frame);
        if (chosen && 'importDos' in chosen) {
          // The menu stays while the file window is open; a cancelled one goes back to it.
          const file = await chooseDosSaveFile();
          if (file) { next = () => importDos(file); break; }
        } else if (chosen) { next = () => handleSave(true, chosen.slot); break; }
      } else if (choice === 'save') {
        const chosen = await chooseSave('save', frame);
        if (chosen && 'slot' in chosen && chosen.name) {
          await handleSave(false, chosen.slot, false, chosen.name);
          await refreshContinue();
        }
      } else if (choice === 'options') {
        // Only a game in progress has a difficulty to change.
        await optionsWindow(frame, text, mode === 'map' || mode === 'combat' ? difficultyOption() : undefined);
      } else if (choice === 'port-settings') {
        await dialogChoice(settingsDialog);
        if (element<HTMLDialogElement>('cheat-dialog').open) break;
      } else if (choice === 'intro' || choice === 'credits') {
        await playVideo(choice);
      } else if (choice === 'end') {
        if (!await ask(710, 'Opravdu skončit?')) continue;
        // Main_menu_End_game: the game in progress is kept as the "Temporary saved game" for Continue.
        if (mode === 'map' && world && scene) await handleSave(false, TEMPORARY_SAVE, true, 'Temporary saved game');
        next = showLauncher;
        break;
      }
    }
  } finally {
    if (menuScreen) menuScreen.hidden = true;
    combatScreen?.removeAttribute('data-main-menu');
    mainMenuShown = false;
    menuOpen = mode === 'combat' ? wasOpen : false;
    updateControls();
    if (mode === 'map' && !next) {
      playMapMusic();
      focusView();
    }
  }
  if (mode === 'combat') return next;
  if (next) await next();
  else if (mode !== 'map') await mainMenu(mode);
}

async function withMenu(x: number, y: number, title: string, items: (MenuItem | 'separator')[], options?: { dos?: boolean }) {
  menuOpen = true;
  updateControls();
  try {
    return await contextMenu(x, y, title, items, options);
  } finally {
    menuOpen = false;
    updateControls();
  }
}

const MENU_TRIGGERS: Record<string, Interaction> = { examine: EXAMINE, manipulate: MANIPULATE, speak: SPEAK, item: USE_ITEM, take: TAKE };
// MAP_PUM.C Map_PUMEs: the square's actions in their order, with system text numbers for the labels.
const MAP_ACTIONS = [
  { value: 'speak', trigger: SPEAK, text: 6, label: 'Mluvit s', hint: 'T' },
  { value: 'examine', trigger: EXAMINE, text: 7, label: 'Prozkoumat', hint: 'F' },
  { value: 'manipulate', trigger: MANIPULATE, text: 8, label: 'Zacházet s', hint: 'R' },
  { value: 'item', trigger: USE_ITEM, text: 9, label: 'Použít předmět', hint: 'U' },
  { value: 'take', trigger: TAKE, text: 74, label: 'Vzít', hint: 'G' },
];
const NPC_TYPE_MONSTER = 2, NPC_TYPE_OBJECT = 3;

/** MAP_PUM.C Map_PUM_evaluator: which actions the square offers, and whether a person stands there. */
function squareActions(map: World['map'], squares: { x: number; y: number }[]) {
  for (const { x, y } of squares) {
    const npc = world?.kind === '2d' ? scene2D?.selectedNpc(x, y) : scene?.npcAt(x, y);
    if (!npc) continue;
    // A person with an event offers its own trigger modes; one without can always be spoken to.
    if (map.events.blocks[npc.event]) return { triggers: npc.triggers, person: npc.type !== NPC_TYPE_OBJECT && npc.type !== NPC_TYPE_MONSTER };
    if (npc.type !== NPC_TYPE_MONSTER && npc.type !== NPC_TYPE_OBJECT) return { triggers: SPEAK, person: true };
  }
  return { triggers: squares.reduce((all, { x, y }) => all | eventState.triggersAt(map, x, y), 0), person: false };
}

async function runAutomap(source: Installation, current: Extract<World, { kind: '3d' }>, flags = 0) {
  const at = currentSpawn();
  exploreAutomap(current, game.events, at);
  automapButton.disabled = false;
  const previous = status.textContent;
  const destination = await openAutomap(automapCanvas, automapButton, source, current, game.events, at, label => {
    status.toggleAttribute('data-map-label', Boolean(label));
    status.textContent = label ?? previous;
  }, {
    flags,
    npcPosition: slot => scene?.npcPose(slot)
      ?? npcPosition(current.map.npcs.find(npc => npc.slot === slot)!, game.events.hour ?? 8, 0),
  });
  if (destination) await openMap(current.map.id, { destination });
}

function showAutomap(flags = 0) {
  if (gameScreen.hidden || loading || runningEvent || menuOpen || partyDefeated()
    || !scene || world?.kind !== '3d' || !installation) return;
  const current = world, source = installation;
  void runActivity(() => runAutomap(source, current, flags));
}

async function mapMenu(event: MouseEvent) {
  event.preventDefault();
  if (gameScreen.hidden || loading || runningEvent || menuOpen || partyDefeated() || !scene || !world || !installation) {
    scene2D?.select();
    setSelectingSquare(false);
    return;
  }
  setSelectingSquare(true);
  try {
    await squareMenu(event);
  } finally {
    setSelectingSquare(false);
  }
}

// 3D_MAP.C Select_M3_MainLoop with 3D_SEL.C Interpret_3D_identification_data: while the right button is held over the
// 3D window, the pointer shows whether the square under it has an action, and the help line why it is out of reach.
let selectionCursors: { action: string; none: string } | undefined;
const SELECTION_TEXTS: Record<string, [number, string]> = {
  examine: [532, 'Příliš daleko!'], speak: [533, 'Příliš daleko na rozhovor!'], touch: [534, 'Příliš daleko na manipulaci!'],
  blocked: [535, 'Cesta je zablokována!'],
};

/** 3D_MOVE.C Check_if_line_in_3D_map_is_blocked: a square between the selected one and the party (neither of them)
 *  the party could not walk on (Movement_check_3D). */
function lineBlocked3D(current: World3D, x: number, y: number, toX: number, toY: number) {
  let dx = toX - x, dy = toY - y;
  if (!dx && !dy) return false;
  const signX = Math.sign(dx), signY = Math.sign(dy);
  dx = Math.abs(dx);
  dy = Math.abs(dy);
  const major = Math.max(dx, dy), minor = Math.min(dx, dy);
  let rest = Math.floor(major / 2);
  for (let i = 0; i < major - 1; i++) {
    rest += minor;
    if (rest > major) {
      rest -= major;
      if (dx > dy) y += signY; else x += signX;
    }
    if (dx > dy) x += signX; else y += signY;
    if (isBlocked(current, x - 1, y - 1)) return true;
  }
  return false;
}

function selectionState(picked?: { x: number; y: number; distance: number }) {
  if (!picked || !world || world.kind !== '3d') return 'none';
  const { triggers } = squareActions(world.map, [picked]);
  let state = 'none';
  if (triggers & EXAMINE) state = picked.distance > 8 ? 'examine' : 'action';
  if (state !== 'examine' && triggers & SPEAK) state = picked.distance > 6 ? 'speak' : 'action';
  if (state !== 'examine' && state !== 'speak' && triggers & (MANIPULATE | USE_ITEM | TAKE)) {
    const at = currentSpawn();
    state = picked.distance > 4 ? 'touch' : lineBlocked3D(world, picked.x, picked.y, at.x, at.y) ? 'blocked' : 'action';
  }
  return state;
}

async function showSelection3D(clientX?: number, clientY?: number) {
  if (!scene3D || scene !== scene3D) return;
  const line = element('hud-help');
  if (clientX === undefined || clientY === undefined) {
    scene3D.setSelectionCursor();
    line.textContent = '';
    return;
  }
  const state = selectionState(scene3D.pickTile(clientX, clientY));
  scene3D.setSelectionCursor(state === 'none' ? selectionCursors?.none : selectionCursors?.action);
  const text = SELECTION_TEXTS[state];
  line.textContent = text ? await systemMessage(installation!, text[0], text[1]).then(value => value.replace(/\{[^}]*\}/g, '').trim()) : '';
}

function setSelectingSquare(selecting: boolean) {
  if (selectingSquare === selecting) return;
  selectingSquare = selecting;
  updateControls();
}

async function squareMenu(event: MouseEvent) {
  if (!scene || !world || !installation) return;
  const current = world;
  const selected2D = scene === scene2D ? scene2D.tileAt(event.clientX, event.clientY) : undefined;
  const selected3D = scene3D === scene ? scene3D.pickTile(event.clientX, event.clientY) : undefined;
  const selected = selected2D ?? selected3D;
  scene2D?.select(selected2D);
  const position = currentSpawn();
  const source = installation;
  const { triggers, person } = squareActions(current.map, selected ? [selected] : []);
  const text = (id: number, fallback: string) => source.systemText(id).then(value => value?.replace(/\{[^}]*\}/g, '').trim() || fallback,
    () => fallback);
  const rest = restLabel();
  const [title, mainMenuText, automapText, restText, ...labels] = await Promise.all([text(person ? 513 : 14, person ? 'Osoba' : 'Prostředí'),
    text(696, 'Hlavní nabídka'), text(130, 'Mapa'),
    rest === REST_LABELS.wait ? text(723, 'čekat') : text(12, 'Odpočinek'),
    ...MAP_ACTIONS.map(action => text(action.text, action.label))]);
  if (world !== current || loading || runningEvent || menuOpen) {
    scene2D?.select();
    return;
  }
  const actions: MenuItem[] = MAP_ACTIONS.flatMap((action, index) => {
    if (!(triggers & action.trigger)) return [];
    const range = action.trigger === EXAMINE ? 8 : action.trigger === SPEAK ? 6 : 4;
    const blocked = selected3D && selected3D.distance > range ? tr('Cíl je příliš daleko.', 'The target is too far away.') : undefined;
    return [{ value: action.value, label: labels[index], blocked }];
  });
  // Outside the map's squares the menu offers only the main menu.
  const choice = await withMenu(event.clientX, event.clientY, title, !selected ? [{ value: 'menu', label: mainMenuText, tone: 'gold' }] : [
    ...actions,
    ...(actions.length ? ['separator' as const] : []),
    ...(current.kind === '2d' ? [{ value: 'inventory', label: tr('Inventář', 'Inventory'), disabled: !game.party?.length }]
      : [{ value: 'automap', label: automapText, tone: 'gold' as const }]),
    // System text 723 is lowercase ("čekat").
    ...(rest ? [{ value: 'rest', label: restText.charAt(0).toLocaleUpperCase(language) + restText.slice(1), tone: 'gold' as const }] : []),
    { value: 'menu', label: mainMenuText, tone: 'gold' },
  ], { dos: true });
  scene2D?.select();
  focusView();
  if (choice && MENU_TRIGGERS[choice]) interact(currentSpawn(), MENU_TRIGGERS[choice], selected);
  else if (choice === 'inventory') openInventory();
  else if (choice === 'automap') showAutomap();
  else if (choice === 'rest') restOrWait();
  else if (choice === 'menu') void mainMenu('map');
}

async function memberMenu(id: number, x: number, y: number) {
  const party = game.party;
  const member = party?.find(actor => actor.id === id);
  if (!party || !member || loading || runningEvent || menuOpen) return;
  const down = Boolean((member.stats?.conditions ?? 0) & 0x211);
  const magical = Boolean(member.stats?.spells && Object.keys(member.stats.spells).length);
  const text = async (id: number, fallback: string) =>
    (await installation?.systemText(id).catch(() => '') || fallback).replace(/\{[^}]*\}/g, '').trim();
  // STATAREA.C Party_member_PUMEs: character screen, magic, make leader and talk; absent entries are left out.
  const [screenLabel, magicLabel, leaderLabel, talkLabel, cannotLead, cannotTalk] = await Promise.all([
    text(70, 'Obrazovka charakteru'), text(10, 'Použít magii'), text(4, 'Udělat vůdcem'), text(5, 'Mluvit s...'),
    text(542, 'Tato postava nemůže vést družinu.'), text(512, 'S touto postavou nelze mluvit.')]);
  const choice = await withMenu(x, y, member.name, [
    { value: 'inventory', label: screenLabel },
    ...(magical && !down ? [{ value: 'magic', label: magicLabel, disabled: !world }] : []),
    ...(partyLeader(game) !== member ? [{ value: 'leader', label: leaderLabel, blocked: down ? cannotLead : undefined }] : []),
    ...(member.id !== 1 ? [{ value: 'talk', label: talkLabel, blocked: down ? cannotTalk : undefined }] : []),
  ], { dos: true });
  if (choice === 'inventory') openInventory(id);
  else if (choice === 'talk' && installation) {
    const source = installation;
    void runActivity(() => talkTo(source, member.id, true));
  }
  else if (choice === 'magic' && installation) {
    const source = installation;
    void runActivity(() => castMenu(source, member));
  } else if (choice === 'leader') void runActivity(async () => {
    setPartyLeader(game, member);
    setStatus(tr(`${member.name} vede družinu.`, `${member.name} now leads the party.`));
  });
  else focusView();
}

function readSetting(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeSetting(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Settings stay for this session only. */ }
}

function applyDebug(enabled: boolean) {
  debugPanel.hidden = !enabled;
  debugToggle.checked = enabled;
  document.body.classList.toggle('debugging', enabled);
}

async function applySlab(source: Installation) {
  const [slab, palette] = await Promise.all([source.slab(), source.palette(1)]);
  await interfaceHdReady([slab.key]);
  if (source !== installation) return;
  document.documentElement.style.setProperty('--slab', cssImage(hdImageCanvas(slab, palette) ?? imageCanvas(slab, palette)));
  interfacePalette = palette;
  updateCursors();
}

function updateCursors() {
  if (!interfacePalette) return;
  const scale = Math.max(1, Math.min(5, Math.round(Math.min(innerWidth / 360, innerHeight / 240))));
  document.documentElement.style.setProperty('--dos-cursor', dosCursor('normal', interfacePalette, scale));
  document.documentElement.style.setProperty('--dos-cursor-gold', dosCursor('gold', interfacePalette, scale));
  // The mouse symbol the pointer becomes while a text waits for a click (DIALOGUE.C).
  document.documentElement.style.setProperty('--dos-cursor-click', dosCursor('click', interfacePalette, scale));
  selectionCursors = { action: dosCursor('action3d', interfacePalette, scale), none: dosCursor('noAction3d', interfacePalette, scale) };
  // 2D_MAP.C Mice_2D: arrows around the leader in the 2D map.
  const palette = interfacePalette;
  if (scene2D) scene2D.cursors = (['upLeft', 'up', 'upRight', 'left', 'normal', 'right', 'downLeft', 'down', 'downRight'] as const)
    .map(name => dosCursor(name, palette, scale));
  // 3D_MOVE.C Mice_3D: FORWARDLEFT, FORWARD, FORWARDRIGHT / TURNLEFT, FORWARD, TURNRIGHT / LEFT3D, POP_UP, RIGHT3D /
  // TURN180LEFT, BACKWARD, TURN180RIGHT, and the normal pointer outside the window and in its corners.
  if (scene3D) {
    scene3D.cursors = (['forwardLeft', 'forward', 'forwardRight', 'turnLeft', 'forward', 'turnRight', 'left3d', 'gold', 'right3d',
      'turn180Left', 'backward', 'turn180Right', 'normal'] as const).map(name => dosCursor(name, palette, scale));
    scene3D.cornerSymbols = (['left90', 'lookUp', 'right90', 'left180', 'lookDown', 'right180'] as const)
      .map(name => interfaceArtHd(name, palette));
  }
}

window.addEventListener('resize', updateCursors);

async function useInstallation(source: Installation, message: string) {
  installation = source;
  audio.setInstallation(source);
  music.setInstallation(source);
  diagnostics.clear();
  element('diagnostic-list').replaceChildren();
  element('diagnostics').hidden = true;
  game = newGame();
  eventState = new MapEventState(game.events);
  dropZone.hidden = true;
  delete titleScreen.dataset.needsData;
  importButton.hidden = true;
  importZipButton.hidden = true;
  setStatus(message);
  updateControls();
  applySlab(source).catch(() => undefined);
  // The main menu's picture and the windows already use the HD pack.
  await openHd(source);
  void applyLauncherPicture();
  await loadTextVariables(source);
  await refreshContinue();
  if (pendingStart) {
    const id = pendingStart;
    pendingStart = undefined;
    await startAtMap(id);
  } else if (!titleScreen.hidden) {
    // MAIN.C: the intro first, then the main menu.
    await introShown;
    if (!titleScreen.hidden) void mainMenu('start');
  }
}

importButton.addEventListener('click', () => {
  audio.unlock();
  directory.click();
});
importZipButton.addEventListener('click', () => {
  audio.unlock();
  zipFileInput.click();
});
// MAINMENU.C Exit_Options_object: the volumes and 3D_MAP.C Set_3D_window_size (120–360 × 64–192, centred).
onOptions(current => {
  music.setVolume(current.music / 127);
  audio.setVolume(current.sound / 127);
  const width = 120 + Math.floor(240 * current.window3D / 100), height = 64 + Math.floor(128 * current.window3D / 100);
  canvas.style.width = `${width / 3.6}%`;
  canvas.style.height = `${height / 1.92}%`;
  canvas.style.placeSelf = 'center';
});
const musicEngineSelect = element<HTMLSelectElement>('music-engine');
const savedEngine = readSetting('albion-music-engine');
if (savedEngine === 'auto' || savedEngine === 'opl' || savedEngine === 'wavetable') musicEngineSelect.value = savedEngine;
music.setEngine(musicEngineSelect.value as 'auto' | 'opl' | 'wavetable');
musicEngineSelect.addEventListener('change', () => {
  const val = musicEngineSelect.value as 'auto' | 'opl' | 'wavetable';
  writeSetting('albion-music-engine', val);
  music.setEngine(val);
});
const sb16Filter = element<HTMLInputElement>('sb16-filter');
sb16Filter.checked = readSetting('albion-sb16-filter') !== '0';
music.setSb16Filter(sb16Filter.checked);
sb16Filter.addEventListener('change', () => {
  writeSetting('albion-sb16-filter', sb16Filter.checked ? '1' : '0');
  music.setSb16Filter(sb16Filter.checked);
});
const ambientVolume = element<HTMLInputElement>('ambient-volume');
const savedAmbient = readSetting('albion-ambient-volume');
if (savedAmbient !== null) ambientVolume.value = savedAmbient;
music.setAmbientScale(Number(ambientVolume.value) / 100);
ambientVolume.addEventListener('input', () => {
  writeSetting('albion-ambient-volume', ambientVolume.value);
  music.setAmbientScale(Number(ambientVolume.value) / 100);
});
const skipIntro = element<HTMLInputElement>('skip-intro');
/** The intro at program start (played or skipped); the main menu waits for it. */
let introShown: Promise<void> = Promise.resolve();
skipIntro.checked = readSetting('albion-skip-intro') === '1';
skipIntro.addEventListener('change', () => writeSetting('albion-skip-intro', skipIntro.checked ? '1' : '0'));
// HD textures (hd.ts): the pack tools/export-hd.mjs makes in hd/, on with ?hd=1 or the setting.
const hdToggle = element<HTMLInputElement>('hd-textures');
hdToggle.checked = hdRequested();
let hdPack: HdPack | undefined;
let hdOpening: Promise<HdPack | undefined> | undefined;

/** HD mode: opens the pack (once) and turns the HD interface images on; false without HD mode or pack. */
async function openHd(source: Installation, warn = false) {
  if (!hdToggle.checked) return false;
  if (warn && !hdPack) hdOpening = undefined;
  hdOpening ??= HdPack.open();
  const first = !hdPack;
  hdPack = await hdOpening;
  if (!hdPack) {
    if (warn) {
      setStatus(tr('HD balíček nenalezen. Vytvořte ho příkazem node tools/export-hd.mjs.',
        'HD pack not found. Create it with the command node tools/export-hd.mjs.'), true);
    }
    return false;
  }
  setInterfaceHd(hdPack, source);
  if (first) void applySlab(source);
  return true;
}

/** Loads the HD images of a world (its surfaces or tiles and figures) before it is shown, and turns the HD
 *  interface images on; without HD mode or pack it does nothing. */
async function prepareHd(source: Installation, current: World, warn = false) {
  if (!await openHd(source, warn)) return;
  await hdPack!.preload(source, current.kind === '2d' ? MapScene2D.hdKeys(current)
    : [...current.floors.values(), ...current.walls.values(), ...current.objects.values(), ...current.background ? [current.background] : []]
      .map(surface => surface.key));
}

hdToggle.addEventListener('change', async () => {
  rememberHd(hdToggle.checked);
  if (!hdToggle.checked) setInterfaceHd(undefined);
  if (hdToggle.checked && installation && world) await prepareHd(installation, world, true);
  else if (hdToggle.checked && installation) await openHd(installation, true);
  if (installation) void applySlab(installation);
  scene3D?.setHd(hdToggle.checked ? hdPack : undefined);
  scene2D?.setHd(hdToggle.checked ? hdPack : undefined);
  void updateHud();
});
const hdPortraitSelect = element<HTMLSelectElement>('hd-portrait-style');
hdPortraitSelect.value = hdPortraitStyle();
hdPortraitSelect.addEventListener('change', () => {
  setHdPortraitStyle(hdPortraitSelect.value as HdPortraitStyle);
  portraitCache.clear();
  void updateHud();
});
const fontSelect = element<HTMLSelectElement>('font-family');
const FONT_CHOICES = new Set(['dos', 'georgia', 'sans', 'humanist', 'mono']);
const applyFontChoice = (choice: string) => {
  const mapped = choice === 'serif' ? 'georgia' : choice;
  const valid = FONT_CHOICES.has(mapped) ? mapped : 'dos';
  if (valid === 'dos') delete document.documentElement.dataset.font;
  else document.documentElement.dataset.font = valid;
  fontSelect.value = valid;
};
applyFontChoice(readSetting('albion-font') ?? 'dos');
fontSelect.addEventListener('change', () => {
  applyFontChoice(fontSelect.value);
  writeSetting('albion-font', fontSelect.value);
});
const fillScreenToggle = element<HTMLInputElement>('fill-screen');
fillScreenToggle.checked = readSetting('albion-fill-screen') === '1';
gameScreen.toggleAttribute('data-fill', fillScreenToggle.checked);
fillScreenToggle.addEventListener('change', () => {
  writeSetting('albion-fill-screen', fillScreenToggle.checked ? '1' : '0');
  gameScreen.toggleAttribute('data-fill', fillScreenToggle.checked);
});
function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  else void document.documentElement.requestFullscreen?.().catch(() => {});
}
element('fullscreen-button').addEventListener('click', toggleFullscreen);
const mouseLookToggle = element<HTMLInputElement>('mouse-look');
mouseLookToggle.checked = readSetting('albion-mouse-look') === '1';
mouseLookToggle.addEventListener('change', () => {
  writeSetting('albion-mouse-look', mouseLookToggle.checked ? '1' : '0');
  scene3D?.setMouseLook(mouseLookToggle.checked);
});
const longView = element<HTMLInputElement>('long-view');
longView.checked = readSetting('albion-long-view') !== '0';
longView.addEventListener('change', () => {
  writeSetting('albion-long-view', longView.checked ? '1' : '0');
  scene3D?.setLongView(longView.checked);
});
const wideView = element<HTMLInputElement>('wide-view');
wideView.checked = readSetting('albion-wide-view') === '1';
wideView.addEventListener('change', () => {
  writeSetting('albion-wide-view', wideView.checked ? '1' : '0');
  scene3D?.setWideView(wideView.checked);
});

/** MAIN.C Show_video: a full-screen video from videos/, skipped by a click or a key. With a prompt it waits for a
 *  click to start, because browsers play sound only after a user gesture. */
function playVideo(name: 'intro' | 'ending' | 'credits', prompt = false) {
  const screen = element('video-screen'), video = element<HTMLVideoElement>('video');
  const promptBox = element('video-prompt'), hint = element('video-hint');
  return new Promise<void>(resolve => {
    let playing = false;
    const finish = () => {
      window.removeEventListener('keydown', key, true);
      screen.removeEventListener('click', click);
      video.removeEventListener('ended', finish);
      video.removeEventListener('error', finish);
      video.pause();
      video.removeAttribute('src');
      video.load();
      screen.hidden = true;
      if (!titleScreen.hidden) newButton.focus({ preventScroll: true });
      resolve();
    };
    const start = () => {
      playing = true;
      screen.removeAttribute('data-prompt');
      promptBox.hidden = true;
      hint.hidden = false;
      void video.play().catch(finish);
    };
    const click = (event: MouseEvent) => {
      if (event.target === element('video-start')) start();
      else if (event.target === element('video-skip') || playing) finish();
    };
    const key = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (playing || event.code === 'Escape') finish();
      else if (event.code === 'Enter' || event.code === 'Space') start();
    };
    video.addEventListener('ended', finish);
    video.addEventListener('error', finish);
    window.addEventListener('keydown', key, true);
    screen.addEventListener('click', click);
    video.src = `./videos/${name}.mp4`;
    promptBox.hidden = !prompt;
    hint.hidden = prompt;
    // Until the player starts the video, the prompt stands over the main menu's picture instead of black.
    screen.toggleAttribute('data-prompt', prompt);
    screen.hidden = false;
    if (prompt) element('video-start').focus({ preventScroll: true });
    else start();
  });
}
element('view-intro').addEventListener('click', () => { void playVideo('intro'); });
element('view-ending').addEventListener('click', () => { void playVideo('ending'); });

soundToggle.addEventListener('change', () => {
  audio.setMuted(!soundToggle.checked);
  writeSetting('albion-sound', soundToggle.checked ? '1' : '0');
});
const fullLightToggle = element<HTMLInputElement>('full-light');
function setFullLight(enabled: boolean, remember = true) {
  fullLight = enabled;
  fullLightToggle.checked = enabled;
  scene3D?.setFarView(enabled);
  if (remember) writeSetting('albion-full-light', enabled ? '1' : '0');
  void applyLight(true).then(() => scene3D?.snapShade());
}
fullLightToggle.addEventListener('change', () => setFullLight(fullLightToggle.checked));
debugToggle.addEventListener('change', () => {
  applyDebug(debugToggle.checked);
  writeSetting('albion-debug', debugToggle.checked ? '1' : '0');
});
const combatSpeed = element<HTMLSelectElement>('combat-speed');
combatSpeed.value = readSetting('albion-combat-speed') ?? 'normal';
combatSpeed.addEventListener('change', () => writeSetting('albion-combat-speed', combatSpeed.value));
newButton.addEventListener('click', () => { audio.unlock(); void handleNewGame(); });
continueButton.addEventListener('click', () => {
  audio.unlock();
  if (latestSave !== undefined) void handleSave(true, latestSave);
});
openLoadButton.addEventListener('click', async () => {
  audio.unlock();
  const chosen = await chooseSave('load', document.body).catch(error => { setStatus(String(error), true); return undefined; });
  if (chosen && 'importDos' in chosen) pickDosSave();
  else if (chosen) void handleSave(true, chosen.slot);
});
element<HTMLInputElement>('dos-save-file').addEventListener('change', event => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (file) void importDos(file);
});
settingsButton.addEventListener('click', () => { void dialogChoice(settingsDialog); });
element('export-dos-save').addEventListener('click', async () => {
  if (!installation || !world || !scene || !game.party?.length) {
    setStatus(tr('Nejdřív načti nebo spusť hru, kterou chceš exportovat.', 'Start or load a game first before exporting.'), true);
    return;
  }
  try {
    game.location = { mapId: world.map.id, ...scene.getPose() };
    game.events.mapMusic = mapMusic;
    game.events.lightState = mapLightState;
    await arrangeBackpacks(installation, game);
    const label = placeLabels(world.map.id, game.events.storySegment, game.events.day, game.events.hour).name;
    const { exportDosSave } = await import('./dos-save.ts');
    const bytes = await exportDosSave(installation, game, label);
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'SAVE.001';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(tr('Exportován binární DOS save (SAVE.001).', 'Exported binary DOS save (SAVE.001).'));
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});
element('export-saves').addEventListener('click', async () => {
  try {
    const { count, json } = await exportSavesJson();
    if (!count) { setStatus(tr('Žádné uložené pozice k exportu.', 'No saved games to export.'), true); return; }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `albion-saves-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setStatus(tr(`Exportováno ${count} uložených pozic.`, `Exported ${count} saved games.`));
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});
const importSavesInput = element<HTMLInputElement>('import-saves-file');
element('import-saves').addEventListener('click', () => { importSavesInput.value = ''; importSavesInput.click(); });
importSavesInput.addEventListener('change', async () => {
  const file = importSavesInput.files?.[0];
  if (!file) return;
  try {
    const count = await importSavesJson(await file.text());
    await refreshContinue();
    setStatus(tr(`Importováno ${count} uložených pozic.`, `Imported ${count} saved games.`));
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});
// The language (lang.ts) changes the installation too, so the page loads again; a game in progress would be lost.
const languageSelect = element<HTMLSelectElement>('language-select');
languageSelect.append(...LANGUAGES.map(({ id, name }) => {
  const option = new Option(name, id, id === language, id === language);
  option.lang = id;
  return option;
}));
languageSelect.addEventListener('change', () => {
  const next = languageSelect.value as Language;
  if (game.party?.length && !gameScreen.hidden && !confirm(tr(
    'Hra se v jiném jazyce načte znovu. Neuložený postup se ztratí. Pokračovat?',
    'The game reloads in the other language. Unsaved progress will be lost. Continue?'))) {
    languageSelect.value = language;
    return;
  }
  switchLanguage(next);
});
const languageButton = element<HTMLButtonElement>('switch-language');
const otherLanguage = LANGUAGES.find(({ id }) => id !== language)!;
languageButton.textContent = otherLanguage.name;
languageButton.lang = otherLanguage.id;
languageButton.addEventListener('click', () => switchLanguage(otherLanguage.id));
element('import-dos-save').addEventListener('click', () => { audio.unlock(); pickDosSave(); });
element('game-menu-button').addEventListener('click', () => { void mainMenu('map'); });
automapButton.addEventListener('click', () => showAutomap());
partyButton.addEventListener('click', () => openInventory());
// Browsers start audio only after a user gesture.
window.addEventListener('pointerdown', () => music.unlock());
window.addEventListener('keydown', () => music.unlock());
for (const view of [canvas, canvas2D]) {
  view.addEventListener('pointerdown', () => audio.unlock());
  view.addEventListener('keydown', event => { if (!event.repeat) audio.unlock(); });
}
// Right_2D_object / Right_3D_object: pressing the right button stops the map (Select_M2 / Select_M3), in 2D holding
// it moves the highlight; releasing it opens the action menu for the square under the pointer. The browser's own
// context menu event comes on pressing on some systems and on releasing on others, so it only is suppressed.
let mapSelectionPointer: number | undefined;
for (const view of [canvas, canvas2D]) {
  view.addEventListener('contextmenu', event => event.preventDefault());
  view.addEventListener('pointerdown', event => {
    if (event.button !== 2 || !scene || (view === canvas2D) !== (scene === scene2D) || gameScreen.hidden || loading
      || runningEvent || menuOpen || partyDefeated()) return;
    view.setPointerCapture(event.pointerId);
    mapSelectionPointer = event.pointerId;
    setSelectingSquare(true);
    if (view === canvas2D) scene2D?.select(scene2D.tileAt(event.clientX, event.clientY));
    else void showSelection3D(event.clientX, event.clientY);
  });
  view.addEventListener('pointermove', event => {
    if (event.pointerId !== mapSelectionPointer || !(event.buttons & 2)) return;
    if (view === canvas2D) scene2D?.select(scene2D.tileAt(event.clientX, event.clientY));
    else void showSelection3D(event.clientX, event.clientY);
  });
  view.addEventListener('pointerup', event => {
    if (event.button !== 2 || event.pointerId !== mapSelectionPointer) return;
    mapSelectionPointer = undefined;
    void showSelection3D();
    void mapMenu(event);
  });
  view.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== mapSelectionPointer) return;
    mapSelectionPointer = undefined;
    scene2D?.select();
    void showSelection3D();
    setSelectingSquare(false);
  });
}
window.addEventListener('keydown', event => {
  // Always suppress browser-default F7 (Caret Browsing) / F9 even on key-repeat or while a dialog is open.
  if (!event.altKey && !event.ctrlKey && !event.metaKey
      && (event.code === 'F7' || event.key === 'F7' || event.code === 'F9')) {
    event.preventDefault();
  }
  if (gameScreen.hidden || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (document.querySelector('dialog[open]') || !element('context-menu').hidden) return;
  if (event.code === 'Escape') {
    event.preventDefault();
    // A modal opened during this keydown would be closed again by the browser's own Escape handling.
    setTimeout(() => { void mainMenu('map'); });
  } else if (event.code === 'KeyI' && !event.defaultPrevented) {
    event.preventDefault();
    openInventory();
  } else if (event.code === 'KeyJ' && !event.defaultPrevented) {
    event.preventDefault();
    void openJournal();
  } else if (event.code === 'Tab' && !event.shiftKey && !event.defaultPrevented && world?.kind === '3d' && event.target === canvas) {
    event.preventDefault();
    showAutomap();
  } else if (event.code === 'F6' && !event.defaultPrevented) {
    event.preventDefault();
    void quickSave();
  } else if (event.code === 'F7' || event.key === 'F7' || event.code === 'F9') {
    event.preventDefault();
    void quickLoad();
  } else if (event.code === 'F11' && !event.defaultPrevented) {
    event.preventDefault();
    toggleFullscreen();
  } else if (event.code === 'F1' && !event.defaultPrevented) {
    event.preventDefault();
    void dialogChoice(settingsDialog);
  } else if (event.code === 'KeyM' && !event.defaultPrevented) {
    event.preventDefault();
    soundToggle.checked = !soundToggle.checked;
    soundToggle.dispatchEvent(new Event('change'));
    setStatus(soundToggle.checked ? tr('Zvuk a hudba zapnuty.', 'Audio and music on.') : tr('Zvuk a hudba ztlumeny.', 'Audio and music muted.'));
  } else if (/^Digit[1-6]$/.test(event.code) && !event.defaultPrevented && !loading && !runningEvent && !menuOpen && automapCanvas.hidden) {
    const member = game.party?.[Number(event.code.slice(5)) - 1];
    if (member && setPartyLeader(game, member)) {
      event.preventDefault();
      void updateHud();
      setStatus(tr(`${member.name} vede družinu.`, `${member.name} now leads the party.`));
    }
  } else if (event.code === 'KeyL' && !event.defaultPrevented && debugToggle.checked) {
    event.preventDefault();
    setFullLight(!fullLight);
    setStatus(fullLight ? tr('Plné světlo zapnuto.', 'Full light on.') : tr('Plné světlo vypnuto.', 'Full light off.'));
  }
});
window.addEventListener('keydown', event => {
  if (event.ctrlKey && event.shiftKey && event.code === 'KeyD' && !event.repeat) {
    event.preventDefault();
    openCheatConsole();
  }
});
async function importPickedFiles(files: File[]) {
  if (!files.length) return;
  let source: Installation;
  try {
    source = new Installation(files);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
    return;
  }
  dataSource = 'picked';
  dataSourceNote = '';
  void useInstallation(source, tr('Data hry načtena.', 'Game data loaded.'));
  // Kept in the browser for the next visit (stored-data.ts); the game does not wait for it.
  if (!servedData) {
    storeDataFiles(files).then(() => { dataSource = 'browser'; return showDataSource(); })
      .catch(error => {
        console.warn(error);
        dataSourceNote = tr('Data se nepodařilo uložit do prohlížeče (možná chybí místo), příště bude potřeba složku vybrat znovu.',
          'The data could not be stored in the browser (perhaps there is no space left); next time the folder will have to be chosen again.');
        void showDataSource();
      });
  }
}

directory.addEventListener('change', () => {
  const files = Array.from(directory.files ?? []);
  directory.value = '';
  void importPickedFiles(files);
});
zipFileInput.addEventListener('change', async () => {
  const file = zipFileInput.files?.[0];
  zipFileInput.value = '';
  if (!file) return;
  setStatus(tr('Rozbaluji .zip archiv…', 'Extracting .zip archive…'));
  try {
    const files = await extractZipFiles(file, (done, total) => {
      setStatus(tr(`Rozbaluji .zip archiv (${done}/${total})…`, `Extracting .zip archive (${done}/${total})…`));
    });
    await importPickedFiles(files);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});

let dragDepth = 0;
const setDropActive = (active: boolean) => { titleScreen.classList.toggle('drop-active', active); };
window.addEventListener('dragenter', event => {
  if (titleScreen.hidden) return;
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  setDropActive(true);
});
window.addEventListener('dragover', event => {
  if (titleScreen.hidden) return;
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', event => {
  if (titleScreen.hidden) return;
  if (!event.dataTransfer?.types?.includes('Files')) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setDropActive(false);
});
window.addEventListener('drop', async event => {
  if (titleScreen.hidden) return;
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  dragDepth = 0;
  setDropActive(false);
  audio.unlock();
  setStatus(tr('Načítám přetažené soubory…', 'Reading dropped files…'));
  try {
    const files = await collectDroppedFiles(event.dataTransfer, (done, total) => {
      setStatus(tr(`Rozbaluji .zip archiv (${done}/${total})…`, `Extracting .zip archive (${done}/${total})…`));
    });
    await importPickedFiles(files);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  }
});

// Where the game data come from, in the port settings: the server, the browser or a folder picked this time.
let dataSource: 'server' | 'browser' | 'picked' | undefined;
let servedData = false;
let dataSourceNote = '';
async function showDataSource() {
  const label = element('data-source');
  const forget = element<HTMLButtonElement>('forget-data');
  const info = await storedDataInfo().catch(() => undefined);
  const size = info && `${(info.bytes / 1048576).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`;
  label.textContent = dataSourceNote || (dataSource === 'server' ? tr('Data hry se načítají ze serveru.', 'The game data are loaded from the server.')
    : dataSource === 'browser' && info ? tr(`Data hry jsou uložená v prohlížeči (${info.files} souborů, ${size}`
      + `${info.persisted ? '' : ', prohlížeč je může při nedostatku místa smazat'}).`,
    `The game data are stored in the browser (${info.files} file${info.files === 1 ? '' : 's'}, ${size}`
      + `${info.persisted ? '' : ', the browser may delete them when it runs out of space'}).`)
      : dataSource === 'picked' ? tr('Data hry se čtou z vybrané složky.', 'The game data are read from the chosen folder.')
        : tr('Data hry nejsou načtená.', 'The game data are not loaded.'));
  forget.hidden = !info;
  element('pick-data').hidden = servedData;
}
element('pick-data').addEventListener('click', () => {
  audio.unlock();
  directory.click();
});
element('forget-data').addEventListener('click', async () => {
  await forgetDataFiles().catch(() => undefined);
  dataSourceNote = dataSource === 'server' ? '' : tr('Data hry jsou z prohlížeče smazaná. Příště bude potřeba složku hry vybrat znovu.',
    'The game data have been deleted from the browser. Next time the game folder will have to be chosen again.');
  await showDataSource();
});
mapSelect.addEventListener('change', () => {
  if (gameScreen.hidden) showGame();
  void openMap(Number(mapSelect.value));
});
reset.addEventListener('click', () => {
  scene?.reset();
  if (scene) {
    const { x, z, yaw } = scene.getPose();
    updatePose(x, z, yaw);
  }
  focusView();
});
surfaceSelect.addEventListener('change', () => { frame = 0; showTexture(); });
nextFrame.addEventListener('click', () => {
  const surface = surfaces[Number(surfaceSelect.value)];
  if (!surface) return;
  frame = (frame + 1) % surface.frames.length;
  showTexture();
});
let minimapFrame = 0;
const minimapResize = new ResizeObserver(() => {
  cancelAnimationFrame(minimapFrame);
  minimapFrame = requestAnimationFrame(() => drawMinimap(Boolean(scene)));
});
minimapResize.observe(minimap.parentElement!);
let clockElapsed = 0, clockLast = performance.now(), clockMapId: number | undefined;
const clock = window.setInterval(() => {
  const now = performance.now();
  const dt = Math.min(200, Math.max(0, now - clockLast));
  clockLast = now;
  if (document.hidden || gameScreen.hidden || menuOpen || modalOpen > 0 || selectingSquare || loading || runningEvent || !world || !scene
    || !game.party?.length || partyDefeated()) return;
  if (clockMapId !== world.map.id) {
    clockMapId = world.map.id;
    clockElapsed = 0;
  }
  const step = stepMs(world.kind, world.kind === '2d' ? bigGuy(world) : true);
  clockElapsed += dt;
  if (clockElapsed < step) return;
  clockElapsed -= step;
  const hours = advanceTime(game, 1);
  updateTime();
  void applyLight();
  const { map } = world;
  const source = installation!;
  const everyStep = eventState.globalStarts(map, EVERY_STEP).length;
  const standing = hasStepEvents(map, currentSpawn());
  if (hours || everyStep || standing) {
    void runActivity(async () => {
      // GAMETIME.C Next_step: Next_hour on the hour, the EVERY_STEP chains, then the events of the square the party
      // stands on (Execute_normal_map_events) once more.
      if (hours) await passHour(source, map);
      const current = () => world?.map.id === map.id;
      if (everyStep && current()) await batchMapChanges(source, () =>
        eventState.globals(world!.map, EVERY_STEP, currentSpawn, mapEffects(source, map), current));
      if (current() && !partyDefeated() && hasStepEvents(world!.map, currentSpawn())) {
        await runStepEvents(source, world!.map, currentSpawn());
      }
    }, false);
  }
}, 50);
applyDebug(readSetting('albion-debug') === '1' || startParams.has('debug'));
// A link from the map browser decides for this session only; otherwise the saved setting applies.
setFullLight(startParams.has('light') ? startParams.get('light') !== '0' : readSetting('albion-full-light') === '1',
  !startParams.has('light'));
soundToggle.checked = readSetting('albion-sound') !== '0';
// MAIN.C: the intro plays at start unless the player skips it.
if (!skipIntro.checked && !pendingStart) introShown = playVideo('intro', true);
audio.setMuted(!soundToggle.checked);
updateControls();
// The data the server gives (dev server, game-data/ next to index.html), else those kept from a picked folder, else a picker.
(async () => {
  const served = await servedDataFiles();
  if (served) {
    servedData = true;
    dataSource = 'server';
    void showDataSource();
    return useInstallation(new Installation(served), '');
  }
  const stored = await storedDataFiles();
  if (stored) {
    try {
      const source = new Installation(stored);
      dataSource = 'browser';
      void showDataSource();
      return await useInstallation(source, tr('Data hry načtena z prohlížeče.', 'Game data loaded from the browser.'));
    } catch (error) {
      console.warn(error);
    }
  }
  void showDataSource();
  titleScreen.dataset.needsData = 'true';
  dropZone.hidden = false;
  importButton.hidden = false;
  importZipButton.hidden = false;
  setStatus('');
})().catch(error => {
  titleScreen.dataset.needsData = 'true';
  dropZone.hidden = false;
  importButton.hidden = false;
  importZipButton.hidden = false;
  setStatus(error instanceof Error ? error.message : String(error), true);
});
if (import.meta.env.DEV) {
  // Console helpers: albion.go(268, 31, 9, 0) checks a place without walking there, albion.pose() the exact view.
  Object.assign(window, { albion: {
    /** The exact view pose: x and z in squares from the map corner, yaw in radians. */
    pose: () => scene?.getPose(),
    /** Why the view may not react: loading, a running event chain or an open menu. */
    busy: () => ({ loading, runningEvent, menuOpen }),
    /** A message in the status line, as the game shows one (it empties after STATUS_MS). */
    status: (message: string) => setStatus(message),
    /** The 2D view's scroll and the leader's box in map pixels, as drawn in the last frame. */
    view2D: () => scene2D && { view: { ...scene2D['view'] }, party: { ...scene2D['partyBox'] } },
    /** A merchant's screen (MERCHDT number, price in percent) without walking to the shop. */
    shop(id: number, price = 100) {
      if (!installation || !world) return;
      const source = installation;
      const { palette, map } = world;
      return runActivity(() => showMerchant(source, game, 'Obchod', id, price, palette, {}, inventoryActions(source, map.flags)));
    },
    /** The item window of the place services; resolves to the chosen item's place. */
    pickItem(text = 'Který předmět opravit?') {
      if (!installation || !game.party?.length) return;
      return selectItem(installation, game, world?.palette ?? new Uint8Array(768), partyLeader(game)!.id, text,
        at => at.body ? undefined : 'Tento předmět nebyl zničen!');
    },
    go(mapId: number, x: number, y: number, yaw = 0) {
      if (gameScreen.hidden) showGame();
      return openMap(mapId, { destination: { x, y, yaw } });
    },
    /** A conversation with an NPC (NPCCHAR number) on the current map, e.g. albion.talk(104) for Sebai-Li Wrinn. */
    talk(id: number) {
      if (!installation || !world) return;
      const source = installation;
      return runActivity(() => talkTo(source, id));
    },
    async recruit(id: number) {
      if (!installation || !await recruitMember(installation, game, id)) return false;
      await refreshRoster();
      return true;
    },
    /** A temporary spell on a member (0 attack, 1 defence, 2 anti-magic) for checking the inventory, e.g. as a
     *  Magic shield of strength 3 leaves it: albion.temporarySpell(1, 1, 3, 1). */
    temporarySpell(memberId: number, type: number, strength: number, hours: number) {
      const all = game.temporarySpells ??= new Map<number, { type: number; strength: number; steps: number }[]>();
      const spells = all.get(memberId)?.filter(spell => spell.type !== type) ?? [];
      all.set(memberId, [...spells, { type, strength, steps: hours * STEPS_PER_HOUR }]);
    },
  } });
}
const cheatToggle = element<HTMLInputElement>('cheat-mode');
const openCheatBtn = element<HTMLButtonElement>('open-cheat-console');
const hudCheatBtn = element<HTMLButtonElement>('cheat-hud-button');
const cheatNoclipToggle = element<HTMLInputElement>('cheat-noclip');
const applyNoclip = (on: boolean) => {
  cheatNoclipToggle.checked = on;
  scene3D?.setNoclip(on);
  scene2D?.setNoclip(on);
  hudCheatBtn.textContent = on ? tr('Cheat (Zdi)', 'Cheat (Noclip)') : 'Cheat';
};
cheatNoclipToggle.addEventListener('change', () => {
  const on = cheatNoclipToggle.checked;
  applyNoclip(on);
  element('cheat-status').textContent = on
    ? tr('Procházení zdí zapnuto (dočasně pro toto sezení).', 'Walk through walls enabled (temporary for this session).')
    : tr('Procházení zdí vypnuto.', 'Walk through walls disabled.');
});
const applyCheatMode = (on: boolean) => {
  document.body.dataset.cheat = on ? '1' : '0';
  openCheatBtn.hidden = !on;
  hudCheatBtn.hidden = !on;
  if (openCheatBtn.parentElement) openCheatBtn.parentElement.hidden = !on;
  if (!on && cheatNoclipToggle.checked) applyNoclip(false);
  writeSetting('albion-cheat-mode', on ? '1' : '0');
};
cheatToggle.checked = readSetting('albion-cheat-mode') === '1';
applyCheatMode(cheatToggle.checked);
cheatToggle.addEventListener('change', () => applyCheatMode(cheatToggle.checked));

function openCheatConsole() {
  if (!cheatToggle.checked) { cheatToggle.checked = true; applyCheatMode(true); }
  const dialog = element<HTMLDialogElement>('cheat-dialog');
  const spawn = currentSpawn();
  if (world) {
    element<HTMLInputElement>('cheat-map').value = String(world.map.id);
    element<HTMLInputElement>('cheat-x').value = String(spawn.x);
    element<HTMLInputElement>('cheat-y').value = String(spawn.y);
  }
  element('cheat-status').textContent = '';
  closeContextMenu();
  if (settingsDialog.open) settingsDialog.close();
  if (!dialog.open) dialog.showModal();
}
openCheatBtn.addEventListener('click', openCheatConsole);
hudCheatBtn.addEventListener('click', openCheatConsole);
element('cheat-teleport').addEventListener('click', async () => {
  if (!installation) return;
  const mapId = Math.max(1, Math.min(512, Number(element<HTMLInputElement>('cheat-map').value) || 300));
  const x = Math.max(1, Math.min(255, Number(element<HTMLInputElement>('cheat-x').value) || 1));
  const y = Math.max(1, Math.min(255, Number(element<HTMLInputElement>('cheat-y').value) || 1));
  element<HTMLDialogElement>('cheat-dialog').close();
  if (gameScreen.hidden) showGame();
  await openMap(mapId, { destination: { x, y, yaw: 0 } });
  setStatus(tr(`Teleport na mapu ${mapId} (${x}, ${y}).`, `Teleported to map ${mapId} (${x}, ${y}).`));
});
element('cheat-add-item').addEventListener('click', async () => {
  if (!installation) return;
  const id = Math.max(1, Math.min(999, Number(element<HTMLInputElement>('cheat-item-id').value) || 1));
  const count = Math.max(1, Math.min(99, Number(element<HTMLInputElement>('cheat-item-count').value) || 1));
  try {
    const item = await installation.item(id);
    game.events.inventory.set(id, (game.events.inventory.get(id) ?? 0) + count);
    await arrangeBackpacks(installation, game);
    void showInventory();
    element('cheat-status').textContent = tr(`Přidáno: ${count}× ${item.name} (#${id}).`, `Added: ${count}× ${item.name} (#${id}).`);
  } catch {
    element('cheat-status').textContent = tr(`Předmět #${id} neexistuje.`, `Item #${id} does not exist.`);
  }
});
element('cheat-heal').addEventListener('click', async () => {
  for (const member of game.party ?? []) {
    if (!member.stats) continue;
    const eff = installation ? await effectiveStats(installation, member) : member.stats;
    member.stats.health.value = Math.max(member.stats.health.max, eff?.health.max ?? 0);
    member.stats.magic.value = Math.max(member.stats.magic.max, eff?.magic.max ?? 0);
    member.stats.conditions = 0;
  }
  settleHudHealth();
  void updateHud();
  element('cheat-status').textContent = tr('Celá družina uzdravena, vyléčena a mana doplněna.', 'Entire party healed, cured, and mana restored.');
});
element('cheat-gold').addEventListener('click', () => {
  alterResources(game, 'gold', 1000); // 100.0 gold (stored in tenths)
  void updateHud();
  element('cheat-status').textContent = tr('Přidáno 100.0 zlata.', 'Added 100.0 gold.');
});
element('cheat-food').addEventListener('click', () => {
  alterResources(game, 'rations', 20);
  void updateHud();
  element('cheat-status').textContent = tr('Přidáno 20 jídla.', 'Added 20 rations.');
});
element('cheat-reveal-map').addEventListener('click', () => {
  if (!world || world.kind !== '3d') {
    element('cheat-status').textContent = tr('Odhalení automapy platí jen pro 3D mapu.', 'Automap reveal only applies to a 3D map.');
    return;
  }
  const size = world.map.width * world.map.height;
  const tiles = (game.events.automaps ??= new Map()).get(world.map.id) ?? new Uint8Array(size);
  tiles.fill(1);
  game.events.automaps.set(world.map.id, tiles);
  element('cheat-status').textContent = tr(`Celá 3D automapa mapy ${world.map.id} odhalena.`, `Full 3D automap of map ${world.map.id} revealed.`);
});

const inputExtrasHost = {
  gameScreen,
  viewport: gameScreen.querySelector<HTMLElement>('.viewport')!,
  canvases: [canvas, canvas2D],
  is3D: () => world?.kind === '3d',
  onAction(code: string) {
    if (code === 'KeyR') interact(currentSpawn(), MANIPULATE);
    else if (code === 'KeyF') interact(currentSpawn(), EXAMINE);
    else if (code === 'KeyI') openInventory();
    else if (code === 'KeyJ') void openJournal();
    else if (code === 'Tab' && world?.kind === '3d') showAutomap();
    else if (code === 'Escape') {
      const openDialog = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
      if (openDialog) openDialog.close();
      else void mainMenu('map');
    }
  },
  onSwitchLeader(delta: -1 | 1) {
    if (!game.party?.length || loading || runningEvent || menuOpen) return;
    const current = partyLeader(game);
    const idx = Math.max(0, game.party.findIndex(m => m === current));
    const next = game.party[(idx + delta + game.party.length) % game.party.length];
    if (next && setPartyLeader(game, next)) {
      void updateHud();
      setStatus(tr(`${next.name} vede družinu.`, `${next.name} now leads the party.`));
    }
  },
  onContextMenu(target: HTMLCanvasElement, clientX: number, clientY: number) {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY, button: 2 }));
  },
};
const stopGamepad = startGamepadController(inputExtrasHost);
const touchUi = setupTouchControls(inputExtrasHost);
const touchModeSelect = element<HTMLSelectElement>('touch-controls-mode');
const savedTouch = readSetting('albion-touch-controls');
if (savedTouch === 'auto' || savedTouch === 'on' || savedTouch === 'off') touchModeSelect.value = savedTouch;
touchUi.setVisible(touchModeSelect.value as 'auto' | 'on' | 'off');
touchModeSelect.addEventListener('change', () => {
  const mode = touchModeSelect.value as 'auto' | 'on' | 'off';
  writeSetting('albion-touch-controls', mode);
  touchUi.setVisible(mode);
});
declare const __ALBION_BUILD_ID__: string | undefined;

if (location.protocol.startsWith('http') && !import.meta.env.DEV) {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(reg => reg.update().catch(() => {}))
      .catch(() => {});
  }
  const currentBuild = typeof __ALBION_BUILD_ID__ === 'string' ? __ALBION_BUILD_ID__ : '';
  if (currentBuild) {
    const cleanUrl = new URL(location.href);
    if (cleanUrl.searchParams.has('_v')) {
      cleanUrl.searchParams.delete('_v');
      history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    }
    const reloadKey = 'albion-reloaded-build';
    fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' })
      .then(res => (res.ok ? res.json() as Promise<{ build?: string }> : undefined))
      .then(async info => {
        const latest = info?.build;
        if (!latest || latest === currentBuild) return;
        if (sessionStorage.getItem(reloadKey) === latest) return;
        sessionStorage.setItem(reloadKey, latest);
        if ('caches' in window) {
          const keys = await caches.keys().catch(() => []);
          await Promise.all(keys.map(key => caches.delete(key).catch(() => false)));
        }
        const freshUrl = new URL(location.href);
        freshUrl.searchParams.set('_v', latest);
        location.replace(freshUrl.toString());
      })
      .catch(() => {});
  }
}
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopGamepad();
    minimapResize.disconnect();
    cancelAnimationFrame(minimapFrame);
    clearInterval(clock);
    scene3D?.dispose();
    scene2D?.dispose();
    audio.dispose();
  });
}
