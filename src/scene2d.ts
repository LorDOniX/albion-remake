import type { IndexedImage } from './assets.ts';
import type { HdPack } from './hd.ts';
import { IndexedRenderer, type AtlasEntry, type Near } from './indexed-gl.ts';
import { INTERACTION_KEYS, type Interaction, type Spawn } from './events.ts';
import { animationTick, cyclePalette } from './lighting.ts';
import { NpcClock, OBJECT_NPC, type MapNpc } from './npcs.ts';
import { TICK_MS_2D_BIG, TICK_MS_2D_SMALL } from './party.ts';
import type { EventProgress, ViewPose } from './state.ts';
import { bigGuy, canNpcStep2D, MOVE_DIRECTIONS, OFFSETS8, SLEEPING1_STATE, SLEEPING2_STATE, STANDING_STATE, targetView,
  tileState2D, tryMove2D } from './movement2d.ts';
import { ADD_NEXT_ICON, canStep2D, collision2D, npcSpriteKey, overlayAt, TILE_DIRECTIONS, TILE_SIZE, TILE_SOLID, underlayAt, type World2D } from './tiles.ts';

// One frame of the 2D main loop (MIN_2D_DISPLAY_TICKS 3 at 60 ticks; measured 20 frames a second in DOS).
const FRAME_MS = 50;
const KEYS = new Set(['KeyW', 'ArrowUp', 'KeyD', 'ArrowRight', 'KeyS', 'ArrowDown', 'KeyA', 'ArrowLeft']);
const WALK = [1, 0, 1, 2];
// Start on a stride frame and return to standing (1) on every odd phase so every 16 px tile step finishes on frame 1.
const PARTY_WALK = [2, 1, 0, 1];
// 2D_PATH.C keeps the walking distance at 150% of the resting distance, measured along the path in pixels.
const TRAIL_HISTORY = 256;
type TrailSegment = {
  start: number; end: number;
  fromX: number; fromZ: number; x: number; z: number; yaw: number; state: number;
};
type TrailMember = { distance: number; stride: number; walking: boolean };
// Display_2D_party: frames of seated (SITTING_NL..SITTING_W = 1..6) and sleeping states (7, 12).
const SEATED_FRAMES: Record<number, number | undefined> = {
  1: 12, 2: 12, 3: 13, 4: 14, 5: 14, 6: 15,
  [SLEEPING1_STATE]: 16,
  [SLEEPING2_STATE]: 16,
};
const ICON_INVISIBLE = 1 << 21;
// Get_2D_mouse_state zones 0–8 around the party leader.
const MOUSE_DIRECTIONS = [7, 0, 1, 6, undefined, 2, 5, 4, 3];

function positionOnTrail(segment: TrailSegment, fraction: number) {
  return {
    x: segment.fromX + (segment.x - segment.fromX) * fraction,
    z: segment.fromZ + (segment.z - segment.fromZ) * fraction,
    yaw: segment.yaw,
    state: segment.state,
  };
}

// GRAPHICS.C Select_2D_cursor: the 18 × 18 corner frame around a selected square, in the common colours 194–218.
const SELECT_2D_CURSOR = Uint8Array.from(atob(
  'AADa2tra2gAAAADa2tra2gAAANrGw8LDxQAAAADFxMPCxtoA2sfDAAAAAAAAAAAAAAAAw8ba2sQAAAAAAAAAAAAAAAAAAMPa2sUA' +
  'AAAAAAAAAAAAAAAAAMTa2sYAAAAAAAAAAAAAAAAAAMXa2scAAAAAAAAAAAAAAAAAAMbaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2scAAAAAAAAAAAAAAAAAAMLa2sYAAAAAAAAA' +
  'AAAAAAAAAMTa2sUAAAAAAAAAAAAAAAAAAMPa2sQAAAAAAAAAAAAAAAAAAMLa2sfEAAAAAAAAAAAAAAAAwsXaANrGw8LDxAAAAADGxcTDxtoAAADa2tra2gAAAADa2tra2gAA'), char => char.charCodeAt(0));
// COLOURS.C Update_palette: Recolour_tables[7] moves every colour 30 % towards white (here blended, without the
// nearest palette colour).
const SELECT_LIGHTEN: [number, number, number, number] = [1, 1, 1, 0.3];
const BACKGROUND: [number, number, number] = [0x10, 0x12, 0x16];
/** The figures' and the selection's keys in the renderer's atlas; tiles are u<id> (underlay) and o<id> (overlay). */
const PARTY_KEY = 'party', CURSOR_KEY = 'cursor';
const followerKey = (index: number) => `follower:${index}`;
const npcKey = (key: string) => `npc:${key}`;

export class MapScene2D {
  private renderer: IndexedRenderer;
  private world?: World2D;
  private noclip = false;
  /** HD pack (hd.ts) for the images it has, drawn at the screen's resolution. */
  private hd?: HdPack;
  private trail: TrailSegment[] = [];
  private trailMembers: TrailMember[] = [];
  private lastTrailTick?: number;
  private scriptedNpcs = new Map<number, { x: number; y: number; fromX: number; fromY: number; since: number }>();
  private npcs: NpcClock;
  private pose: ViewPose = { x: 0.5, z: 0.5, yaw: 0, pitch: 0 };
  private start?: Spawn;
  private keys = new Set<string>();
  // The pose already holds the new square; the step animates from the previous one.
  private step?: { segment: TrailSegment; since: number };
  private turnedAt = -Infinity;
  private state = STANDING_STATE;
  // Movement_2D Slide_direction and Reverse_slide of the party.
  private slide?: number;
  private reverseSlide?: number;
  private mouse?: { id: number; x: number; y: number };
  private selection?: { x: number; y: number };
  private partyBox = { left: 0, top: 0, width: 0, height: 0 };
  // The map palette as the light leaves it (lighting.ts); the world keeps the day palette.
  private palette?: Uint8Array;
  // Colour cycling (COLOURS.C): the current step; the renderer's palette carries the cycled colours.
  private cycleStep = 0;
  private shown?: Uint8Array;
  private paused = false;
  private menuOpen = false;
  private pausedAt = 0;
  private scriptView?: { partyVisible: boolean; camera?: { x: number; y: number } };
  private view = { left: 0, top: 0 };
  /** The size of the view in map pixels; the canvas holds it at the renderer's pixel scale. */
  private viewSize = { width: 1, height: 1 };
  private animationFrame: number;

  constructor(
    private canvas: HTMLCanvasElement,
    private onPose: (x: number, z: number, yaw: number) => void,
    private onStep: (position: Spawn) => void,
    private onInteract: (position: Spawn, interaction: Interaction) => void,
    progress: () => EventProgress,
    private onNpcStep: (position: Spawn, slot: number) => boolean,
    private onSpecialItems: (palette: Uint8Array, watching: () => boolean, time: number) => void,
  ) {
    this.npcs = new NpcClock(progress);
    this.npcs.walkable = (x, y, toX, toY, chasing, slot) => {
      const world = this.world;
      if (!world) return false;
      const party = this.position();
      const big = bigGuy(world);
      // 2D_COLL.C Check_2D_NPC_collision leaves party collision disabled for chasing NPCs so they can reach the
      // party's square and trigger Check_for_NPC_reaction (e.g. Rainer in Toronto). On big-guy maps, both NPCs
      // and the party span two horizontal squares (x and x + 1).
      const free = (tx: number, ty: number) => {
        if (!chasing && ty === party.y && (big ? Math.abs(tx - party.x) <= 1 : tx === party.x)) return false;
        return !world.map.npcs.some(npc => {
          if (npc.slot === slot || !world.npcSprites.has(npcSpriteKey(npc))) return false;
          const p = this.npcs.position(world.map.id, npc);
          if (!p || Math.round(p.y) !== ty) return false;
          const nx = Math.round(p.x);
          return big ? Math.abs(nx - tx) <= 1 : nx === tx;
        });
      };
      const step = (fx: number, fy: number, tx: number, ty: number) => canNpcStep2D(world, fx, fy, tx, ty) && free(tx, ty);
      // A diagonal step needs a free corner on the way, like Try_2D_move checking both axes.
      return toX === x || toY === y ? step(x, y, toX, toY)
        : (step(x, y, toX, y) && step(toX, y, toX, toY)) || (step(x, y, x, toY) && step(x, toY, toX, toY));
    };
    // NPCS.C Check_line_of_sight in 2D: cities and interiors always in sight, elsewhere up to 10 squares; not in scripts.
    this.npcs.chase2D = {
      party: () => this.position(),
      sees: (x, y) => {
        const world = this.world;
        if (!world || this.scriptView) return false;
        const party = this.position();
        const type = (world.map.flags >> 2) & 3;
        return type === 0 || type === 3 || Math.floor(Math.hypot(x - party.x, y - party.y)) <= 10;
      },
    };
    this.renderer = new IndexedRenderer(canvas);
    canvas.addEventListener('keydown', this.keydown);
    canvas.addEventListener('pointerdown', this.pointerDown);
    canvas.addEventListener('pointermove', this.pointerMove);
    canvas.addEventListener('pointerup', this.pointerUp);
    canvas.addEventListener('pointercancel', this.pointerUp);
    canvas.addEventListener('blur', this.clearInput);
    window.addEventListener('keyup', this.keyup);
    window.addEventListener('blur', this.clearInput);
    this.animationFrame = requestAnimationFrame(this.tick);
  }

  show(world: World2D, spawn?: Spawn) {
    this.scriptView = undefined;
    this.npcs.reset();
    this.refresh(world);
    this.start = spawn ?? this.defaultSpawn(world);
    this.reset();
  }

  refresh(world: World2D) {
    this.world = world;
    this.npcs.stepMs = bigGuy(world) ? TICK_MS_2D_BIG : TICK_MS_2D_SMALL;
    this.palette = undefined;
    this.redraw();
  }

  /** Set_2D_light_state and Blend_map_palette: draw the map with a lit or darkened palette. */
  setPalette(palette: Uint8Array) {
    const current = this.palette ?? this.world?.palette;
    if (!this.world || (current && current.length === palette.length && current.every((value, i) => value === palette[i]))) return;
    this.palette = palette;
    this.renderer.setPalette(this.updateShown());
  }

  /** HD mode: the pack (with the images of this map loaded, see HdPack.preload) or none. */
  setHd(pack: HdPack | undefined, redraw = true) {
    this.hd = pack;
    if (redraw && this.world) this.redraw();
  }

  /** The map's tiles in the roles they appear in (underlays opaque, overlays and extra icons with colour 0 see-through),
   *  the party, its followers, the NPCs and the selection frame, packed into the renderer's atlas. */
  private redraw() {
    const world = this.world!;
    const { map, tiles } = world;
    const entries = new Map<string, AtlasEntry>();
    const hd = (image: IndexedImage, suffix = '') => this.hd?.image(image.key && image.key + suffix);
    const tile = (id: number, overlay: boolean) => {
      const surface = tiles.get(id)?.surface;
      if (!surface || entries.has(`${overlay ? 'o' : 'u'}${id}`)) return;
      entries.set(`${overlay ? 'o' : 'u'}${id}`, { image: surface, transparent: overlay, hd: hd(surface, overlay ? 'm' : '') });
    };
    for (let i = 0; i < map.cells.length; i += 3) {
      tile(underlayAt(map.cells, i), false);
      tile(overlayAt(map.cells, i), true);
    }
    for (const [id, { flags }] of tiles) if (flags & ADD_NEXT_ICON) tile(id + 1, true);
    entries.set(PARTY_KEY, { image: world.sprite, transparent: true, hd: hd(world.sprite) });
    world.followers.forEach((sprite, index) => entries.set(followerKey(index), { image: sprite, transparent: true, hd: hd(sprite) }));
    for (const [key, art] of world.npcSprites) entries.set(npcKey(key), { image: art, transparent: true, hd: hd(art) });
    entries.set(CURSOR_KEY, { image: { width: 18, height: 18, frames: [SELECT_2D_CURSOR] }, transparent: true });
    this.renderer.build(entries);
    this.renderer.setPalette(this.updateShown());
  }

  /** The HD images this world's tiles and figures would use (for HdPack.preload). */
  static hdKeys(world: World2D) {
    const keys = [world.sprite.key, ...world.followers.map(sprite => sprite.key), ...[...world.npcSprites.values()].map(art => art.key)];
    for (const { surface } of world.tiles.values()) if (surface?.key) keys.push(surface.key, surface.key + 'm');
    return keys;
  }

  /** The map palette as the light leaves it, with the cycled colours moved on. */
  private updateShown() {
    const world = this.world!;
    return this.shown = cyclePalette(this.palette ?? world.palette, world.map.paletteId, this.cycleStep);
  }

  /** Cycle_colours: only the palette changes. */
  private cycleColours(step: number) {
    if (step === this.cycleStep) return;
    this.cycleStep = step;
    this.renderer.setPalette(this.updateShown());
  }

  npcAt(x: number, y: number) {
    if (!this.world) return;
    const { map, npcSprites } = this.world;
    return map.npcs.find(npc => {
      if (!npcSprites.has(npcSpriteKey(npc))) return false;
      const p = this.npcs.position(map.id, npc);
      return p && Math.round(p.x) === x && Math.round(p.y) === y;
    });
  }

  npcPose(slot: number) {
    const npc = this.world?.map.npcs.find(npc => npc.slot === slot);
    return npc && this.npcs.position(this.world!.map.id, npc);
  }

  private defaultSpawn(world: World2D): Spawn {
    const { width, height } = world.map;
    let best = Infinity;
    let start = { x: 1, y: 1, yaw: 0 };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if ((collision2D(world, x, y) & TILE_SOLID) || !TILE_DIRECTIONS.some((_, d) => canStep2D(world, x, y, d))) continue;
        const score = (x + 0.5 - width / 2) ** 2 + (y + 0.5 - height / 2) ** 2;
        if (score >= best) continue;
        best = score;
        start = { x: x + 1, y: y + 1, yaw: 0 };
      }
    }
    return start;
  }

  reset() {
    if (this.start) this.restorePose({ x: this.start.x - 0.5, z: this.start.y - 0.5, yaw: this.start.yaw, pitch: 0 });
  }

  getPose() { return { ...this.pose }; }

  pickupPoint(x: number, y: number) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + ((x - .5) * TILE_SIZE - this.view.left) * rect.width / this.viewSize.width,
      y: rect.top + ((y - .5) * TILE_SIZE - this.view.top) * rect.height / this.viewSize.height,
    };
  }

  /** 2D_MAP.C Select_M2_ModInit expanded by +1 tile on all four sides: left 3, right 3 (big guy 4), up 3 (big guy 4),
   *  down 2 around the leader's square. */
  canSelectTile({ x, y }: { x: number; y: number }) {
    const world = this.world;
    const map = world?.map;
    if (!world || !map || x < 1 || y < 1 || x > map.width || y > map.height) return false;
    const leader = this.position();
    const big = bigGuy(world);
    return x >= leader.x - 3 && x <= leader.x + (big ? 4 : 3) && y >= leader.y - (big ? 4 : 3) && y <= leader.y + 2;
  }

  /** NPCS.C Search_2D_NPC: the person whose figure covers the square's bottom left pixel, the one most in front
   *  when figures overlap; objects are not found this way, they keep to the square they stand on. */
  selectedNpc(x: number, y: number) {
    if (!this.world) return;
    const { map, npcSprites } = this.world;
    const pointX = (x - 1) * TILE_SIZE, pointY = (y - 1) * TILE_SIZE + TILE_SIZE - 1;
    let found: { npc: MapNpc; bottom: number } | undefined;
    for (const npc of map.npcs) {
      const art = npcSprites.get(npcSpriteKey(npc));
      const p = art && npc.type !== OBJECT_NPC ? this.npcs.position(map.id, npc) : undefined;
      if (!art || !p) continue;
      // Map_to_2D: the figure's left edge on its square, its bottom on the square's last line.
      const left = Math.round((p.x - 1) * TILE_SIZE), bottom = Math.round(p.y * TILE_SIZE) - 1;
      if (pointX < left || pointX >= left + art.width || pointY > bottom || pointY <= bottom - art.height) continue;
      if (!found || bottom > found.bottom) found = { npc, bottom };
    }
    return found?.npc ?? this.npcAt(x, y);
  }

  tileAt(clientX: number, clientY: number) {
    const point = this.canvasPoint(clientX, clientY);
    if (!point || point.x < 0 || point.y < 0 || point.x >= this.viewSize.width || point.y >= this.viewSize.height) return;
    const tile = {
      x: Math.floor((point.x + this.view.left) / TILE_SIZE) + 1,
      y: Math.floor((point.y + this.view.top) / TILE_SIZE) + 1,
    };
    if (this.canSelectTile(tile)) return tile;
  }

  /** Display_M2_selection: highlight a map square, or clear the highlight. */
  select(tile?: { x: number; y: number }) {
    this.selection = tile && this.canSelectTile(tile) ? { ...tile } : undefined;
  }

  setScriptView(view?: { partyVisible: boolean; camera?: { x: number; y: number } }) {
    this.scriptView = view;
  }

  /** SCRIPT.C Party_move: a scripted step of one square is walked (Store_2D_movement), a longer one is a jump. */
  scriptMove(pose: ViewPose) {
    const fromX = this.pose.x, fromZ = this.pose.z;
    const distance = Math.max(Math.abs(pose.x - fromX), Math.abs(pose.z - fromZ));
    if (!distance) {
      this.pose = { ...this.pose, yaw: pose.yaw };
      return;
    }
    if (distance > 1) {
      this.restorePose(pose);
      return;
    }
    this.state = STANDING_STATE;
    this.pose = { ...pose };
    const start = this.trail[0].end;
    const segment = { start, end: start + TILE_SIZE * distance, fromX, fromZ, x: pose.x, z: pose.z, yaw: pose.yaw, state: STANDING_STATE };
    this.step = { segment, since: performance.now() };
    this.trail.unshift(segment);
    while (this.trail.at(-1)!.end < start - TRAIL_HISTORY) this.trail.pop();
  }

  /** Whether the party and scripted NPCs move: also while an event pauses the map, if a script drives it. */
  private live() {
    return !this.paused || Boolean(this.scriptView);
  }

  restorePose(pose: ViewPose) {
    this.pose = { ...pose };
    this.clearInput();
    this.step = undefined;
    this.state = STANDING_STATE;
    this.slide = this.reverseSlide = undefined;
    const [dx, dz] = TILE_DIRECTIONS[this.facing()];
    this.trail = [{ start: -TRAIL_HISTORY, end: 0,
      fromX: pose.x - dx * TRAIL_HISTORY / TILE_SIZE, fromZ: pose.z - dz * TRAIL_HISTORY / TILE_SIZE,
      x: pose.x, z: pose.z, yaw: pose.yaw, state: this.state }];
    this.trailMembers = [];
    this.lastTrailTick = undefined;
  }

  /** NPCS.C Monster_is_watching: a chasing monster or object sees the party. */
  monsterWatching() { return Boolean(this.world && this.npcs.seesParty2D(this.world.map, this.position())); }

  /** MAP.C Before_move: set while the party may not move; called on every attempt. */
  moveBlocked?: () => void;

  /** COMBAT.C: monsters stand still for a while after a fight. */
  holdMonsters(ms: number) { this.npcs.holdMonsters(ms); }

  npcClock() { return this.npcs; }

  /** MAP_PUM.C: an open context menu freezes the map, its animations included; the last frame stays shown. */
  setMenuOpen(open: boolean) {
    this.menuOpen = open;
    if (open) this.clearInput();
  }

  private get halted() { return this.paused || this.menuOpen; }

  /** Events halt movement; held keys stay and an unfinished step resumes afterwards. */
  setPaused(paused: boolean) {
    const now = performance.now();
    if (paused && !this.paused) this.pausedAt = now;
    if (!paused && this.paused) {
      if (this.step && this.step.since < this.pausedAt) this.step.since += now - this.pausedAt;
      this.lastTrailTick = now;
    }
    this.paused = paused;
  }

  private position(): Spawn {
    return { x: Math.floor(this.pose.x) + 1, y: Math.floor(this.pose.z) + 1, yaw: this.pose.yaw };
  }

  private facing() {
    return (Math.round(-this.pose.yaw / (Math.PI / 2)) % 4 + 4) % 4;
  }

  /** NPCS.C Turn_towards_NPC: a standing leader and a standing NPC turn to face each other, a quarter turn per
   *  frame (a half turn goes through a side). */
  async turnTowards(npc: MapNpc) {
    const world = this.world;
    if (!world || npc.type === OBJECT_NPC) return;
    for (let frame = 0; frame < 4 && this.world === world; frame++) {
      const p = this.npcs.position(world.map.id, npc);
      if (!p) return;
      const party = this.position(), x = Math.round(p.x), y = Math.round(p.y);
      const view = this.facing(), npcView = (Math.round(-p.yaw / (Math.PI / 2)) % 4 + 4) % 4;
      const partyTarget = this.state === STANDING_STATE ? targetView(party.x, party.y, x, y, view) : view;
      const npcTarget = p.walking ? npcView : targetView(x, y, party.x, party.y, npcView);
      if (partyTarget === view && npcTarget === npcView) return;
      if (partyTarget !== view) this.turn(partyTarget);
      if (npcTarget !== npcView) this.npcs.face(npc.slot, x, y, -npcTarget * Math.PI / 2);
      await new Promise(resolve => setTimeout(resolve, FRAME_MS));
    }
  }

  private turn(view: number) {
    this.pose.yaw = -view * Math.PI / 2;
    this.onPose(this.pose.x, this.pose.z, this.pose.yaw);
  }

  /** Key_move_2D: left before right and up before down, combined into one of eight directions. */
  private heldDirection() {
    const held = (...codes: string[]) => codes.some(code => this.keys.has(code));
    const dx = held('KeyA', 'ArrowLeft') ? -1 : held('KeyD', 'ArrowRight') ? 1 : 0;
    const dy = held('KeyW', 'ArrowUp') ? -1 : held('KeyS', 'ArrowDown') ? 1 : 0;
    return dx || dy ? MOVE_DIRECTIONS[dy + 1][dx + 1] : this.mouseDirection();
  }

  /** Get_2D_mouse_state: the zone of the held pointer around the leader's sprite. */
  private mouseDirection() {
    const zone = this.mouse && this.mouseZone(this.mouse.x, this.mouse.y);
    return zone === undefined ? undefined : MOUSE_DIRECTIONS[zone];
  }

  /** The zone (0–8, row by row, 4 on the leader) of a screen point around the leader's sprite. */
  private mouseZone(clientX: number, clientY: number) {
    const point = this.canvasPoint(clientX, clientY);
    if (!point) return;
    const { width, height } = this.viewSize;
    if (point.x >= width || point.y >= height) return;
    const { left, top, width: w, height: h } = this.partyBox;
    let zone = 0;
    if (point.x >= Math.max(left, 4)) zone = point.x < Math.min(left + w, width - 3) ? 1 : 2;
    if (point.y >= Math.max(top, 4)) zone += point.y < Math.min(top + h, height - 3) ? 3 : 6;
    return zone;
  }

  /** 2D_MAP.C Mice_2D: the arrow pointing the way the party would walk from the mouse's zone (CSS cursors, zone order). */
  cursors?: string[];

  private canvasPoint(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    return {
      x: (clientX - rect.left) * this.viewSize.width / rect.width,
      y: (clientY - rect.top) * this.viewSize.height / rect.height,
    };
  }

  /** Temporary debug/cheat mode: walk through walls, furniture and NPCs in 2D while staying inside the map. */
  setNoclip(on: boolean) {
    this.noclip = on;
  }

  /** _2D_scale: a big guy walks a square in four frames, a small one in eight. */
  private moveMs() {
    return this.world && bigGuy(this.world) ? 4 * FRAME_MS : 8 * FRAME_MS;
  }

  /** Make_2D_move: the party takes the new square at once and the step is animated; events run after any success. */
  private move(direction: number, now: number, stepSince = now) {
    const world = this.world;
    if (!world || this.halted || this.step || now < this.turnedAt + FRAME_MS) return;
    // MAP.C Before_move: an overweight member keeps the party from moving at all.
    if (this.moveBlocked) { this.moveBlocked(); return; }
    const p = this.position();
    const view = this.facing();
    let moved;
    if (this.noclip) {
      const [ox, oy] = OFFSETS8[direction] ?? [0, 0];
      const nx = Math.max(1, Math.min(world.map.width, p.x + ox));
      const ny = Math.max(1, Math.min(world.map.height, p.y + oy));
      const dx = nx - p.x, dy = ny - p.y;
      moved = {
        x: nx, y: ny, dx, dy,
        view: targetView(p.x, p.y, nx, ny, view),
        state: STANDING_STATE,
        slide: undefined, reverseSlide: undefined,
        success: Boolean(dx || dy),
      };
    } else {
      moved = tryMove2D(world, { x: p.x, y: p.y, view, state: this.state, slide: this.slide,
        reverseSlide: this.reverseSlide }, direction, (x, y) => Boolean(this.npcAt(x, y)));
    }
    this.slide = moved.slide;
    this.reverseSlide = moved.reverseSlide;
    const previous = this.pose;
    const animated = Boolean(moved.dx || moved.dy);
    // Chair steps can relocate the leader instantly. Followers must still traverse that part of the path.
    const fromX = animated ? moved.x - moved.dx - 0.5 : previous.x;
    const fromZ = animated ? moved.y - moved.dy - 0.5 : previous.z;
    const relocated = moved.x !== p.x || moved.y !== p.y;
    if (!relocated && moved.view === view && moved.state === this.state) return;
    this.state = moved.state;
    this.pose = { ...this.pose, x: moved.x - 0.5, z: moved.y - 0.5, yaw: -moved.view * Math.PI / 2 };
    if (relocated) {
      const start = this.trail[0].end;
      const { x, z, yaw } = this.pose;
      const end = start + TILE_SIZE * Math.max(Math.abs(x - fromX), Math.abs(z - fromZ));
      const segment = { start, end, fromX, fromZ, x, z, yaw, state: STANDING_STATE };
      if (animated) this.step = { segment, since: stepSince };
      this.trail.unshift(segment);
      while (this.trail.at(-1)!.end < start - TRAIL_HISTORY) this.trail.pop();
    }
    if (!this.step) this.turnedAt = now;
    this.onPose(this.pose.x, this.pose.z, this.pose.yaw);
    if (moved.success) this.onStep(this.position());
  }

  private keydown = (event: KeyboardEvent) => {
    if (this.halted || event.altKey || event.metaKey || event.ctrlKey) return;
    if (KEYS.has(event.code)) {
      event.preventDefault();
      if (!event.repeat) {
        this.keys.add(event.code);
        const direction = this.heldDirection();
        if (direction !== undefined) this.move(direction, performance.now());
      }
    } else if (INTERACTION_KEYS.has(event.code)) {
      event.preventDefault();
      if (!event.repeat && !this.step) this.onInteract(this.position(), INTERACTION_KEYS.get(event.code)!);
    }
  };

  private keyup = (event: KeyboardEvent) => { this.keys.delete(event.code); };
  private clearInput = () => { this.keys.clear(); this.mouse = undefined; };

  // Move_mouse_M2: while the left button is held the party walks towards the pointer.
  private pointerDown = (event: PointerEvent) => {
    if (this.halted || event.button !== 0) return;
    this.canvas.focus();
    this.canvas.setPointerCapture(event.pointerId);
    this.mouse = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  private pointerMove = (event: PointerEvent) => {
    if (this.mouse?.id === event.pointerId) this.mouse = { id: event.pointerId, x: event.clientX, y: event.clientY };
    const zone = this.halted ? undefined : this.mouseZone(event.clientX, event.clientY);
    this.canvas.style.cursor = zone === undefined ? '' : this.cursors?.[zone] ?? '';
  };

  private pointerUp = (event: PointerEvent) => {
    if (this.mouse?.id === event.pointerId) this.mouse = undefined;
  };

  private tick = (time: number) => {
    this.animationFrame = requestAnimationFrame(this.tick);
    if (!this.world || this.canvas.hidden) {
      this.lastTrailTick = undefined;
      return;
    }
    if (this.menuOpen) {
      this.npcs.tick(time, true);
      this.lastTrailTick = time;
      return;
    }
    this.npcs.tick(time, this.paused);
    if (this.step && this.live() && this.step.since > time) this.step.since = time;
    let finishedAt: number | undefined;
    if (this.step && this.live() && time >= this.step.since + this.moveMs()) {
      finishedAt = this.step.since + this.moveMs();
      this.step = undefined;
    }
    if (!this.step && !this.halted) {
      const direction = this.heldDirection();
      if (direction !== undefined) {
        const since = finishedAt !== undefined ? Math.max(finishedAt, time - this.moveMs() + 1) : time;
        this.move(direction, time, since);
      }
    }
    if (!this.halted) this.npcs.arrivals(this.world.map, this.onNpcStep);
    const world = this.world;
    this.draw(world, time);
    this.onSpecialItems(world.palette, () => !this.scriptView && this.npcs.seesParty2D(world.map, this.position()), time);
  };

  private updateTrail(time: number, leaderDistance: number) {
    const elapsed = Math.max(0, time - (this.lastTrailTick ?? time));
    this.lastTrailTick = time;
    const speed = TILE_SIZE / this.moveMs();
    const distancePerFrame = speed * FRAME_MS;
    // Two DOS frames per animation phase (8 px big, 4 px small): 2 or 4 phases per 16 px tile, ending cleanly on frame 1.
    const strideAlign = 4 * distancePerFrame;
    // 2D_PATH.C: each member follows 4 × _2D_scale pixels behind the one before, walking or not.
    const restingGap = 4 * distancePerFrame;
    const gap = restingGap;
    const followers = this.world?.followers.length ?? 0;
    this.trailMembers.length = Math.min(this.trailMembers.length, followers + 1);
    let predecessor = leaderDistance;
    for (let index = 0; index <= followers; index++) {
      const target = index === 0 ? leaderDistance : predecessor - gap;
      const member = this.trailMembers[index] ??= {
        distance: index === 0 ? target : predecessor - restingGap, stride: 0, walking: false,
      };
      const remaining = target - member.distance;
      const advanced = index === 0 ? remaining : Math.max(0, Math.min(remaining, elapsed * speed));
      member.distance += advanced;
      member.stride += advanced;
      if (this.live() && (index === 0 || elapsed > 0)) {
        member.walking = index === 0
          ? Boolean(this.step)
          : remaining - advanced > 0.001 || (advanced > 0.001 && Boolean(this.step));
      }
      if (!member.walking) member.stride = Math.round(member.stride / strideAlign) * strideAlign;
      predecessor = member.distance;
    }
  }

  private walkFrame(member: TrailMember) {
    const phaseDistance = 2 * TILE_SIZE / this.moveMs() * FRAME_MS;
    return member.walking ? PARTY_WALK[Math.floor(member.stride / phaseDistance) % PARTY_WALK.length] : 1;
  }

  private trailPose(distance: number) {
    const segment = this.trail.find(entry => distance > entry.start) ?? this.trail.at(-1)!;
    const fraction = Math.max(0, Math.min(1, (distance - segment.start) / (segment.end - segment.start)));
    return positionOnTrail(segment, fraction);
  }

  private draw(world: World2D, time: number) {
    const { map, tiles, sprite } = world;
    const { canvas, renderer } = this;
    const scale = Math.max(1, Math.round(canvas.clientWidth / 350));
    const width = Math.ceil(canvas.clientWidth / scale);
    const height = Math.ceil(canvas.clientHeight / scale);
    if (!width || !height) return;
    // The original look at one canvas pixel per map pixel (the page scales it up); HD at the screen's resolution.
    const pixelScale = renderer.hd ? Math.max(1, Math.round(scale * devicePixelRatio)) : 1;
    this.viewSize = { width, height };
    renderer.begin(width, height, pixelScale, BACKGROUND);

    const now = this.live() ? time : this.pausedAt;
    const fraction = this.step ? Math.max(0, Math.min(1 - 1e-6, (now - this.step.since) / this.moveMs())) : 1;
    const segment = this.trail[0];
    const distance = segment.start + (segment.end - segment.start) * fraction;
    this.updateTrail(now, distance);
    // Snap both leader and followers to whole pixels along the same trail distance so followers stay pixel-locked
    // to the camera instead of jittering by ±1 px against it on high-refresh or fractional frames.
    const snapped = Math.round(distance);
    const leader = this.step ? this.trailPose(snapped) : { ...this.pose, state: this.state };
    const x = Math.round(leader.x * TILE_SIZE);
    const y = Math.round(leader.z * TILE_SIZE);
    const origin = (position: number, view: number, size: number) =>
      Math.floor(size <= view ? (size - view) / 2 : Math.max(0, Math.min(size - view, position - Math.floor(view / 2))));
    const left = origin(x + (this.scriptView?.camera?.x ?? 0), width, map.width * TILE_SIZE);
    const top = origin(y + (this.scriptView?.camera?.y ?? 0), height, map.height * TILE_SIZE);
    this.view = { left, top };
    const tick = animationTick(time, map.animationTicks);
    this.cycleColours(tick);
    // 2D_DISPL.C Display_2D_map: the map is drawn square by square, a tile of height k (ICON_HEIGHT) k rows later, and
    // an object right after the square of its bottom line and right edge (Object_2D.Index), objects of one square by
    // their bottom line, then from the left (Compare_2D_objects). Height 3 is drawn over everything.
    const raised: { draw: () => void; position: number; object: boolean; y: number; x: number }[] = [];
    // The frame of a tile shown at (sx, sy) of the view.
    const tileFrame = (id: number, sx: number, sy: number) => {
      const tile = tiles.get(id)!;
      const count = tile.surface!.frames.length;
      const cycle = tile.bounce && count > 1 ? 2 * count - 2 : count;
      const hash = (sy + top) / TILE_SIZE * map.width + (sx + left) / TILE_SIZE;
      const phase = (tick + (tile.flags & 8 ? hash & 7 : 0)) % cycle;
      return phase < count ? phase : cycle - phase;
    };
    // In HD, the tiles of the same layer around a map square, whose HD edges the tile's meet (indexed-gl.ts).
    const near = (col: number, row: number, masked: boolean): Near | undefined => {
      if (!renderer.hd) return undefined;
      const at = (dx: number, dy: number): [string, number] | undefined => {
        const c = col + dx, r = row + dy;
        if (c < 0 || r < 0 || c >= map.width || r >= map.height) return undefined;
        const offset = (r * map.width + c) * 3;
        const id = masked ? overlayAt(map.cells, offset) : underlayAt(map.cells, offset);
        if (!tiles.get(id)?.surface) return undefined;
        return [`${masked ? 'o' : 'u'}${id}`, tileFrame(id, c * TILE_SIZE - left, r * TILE_SIZE - top)];
      };
      return { left: at(-1, 0), right: at(1, 0), up: at(0, -1), down: at(0, 1) };
    };
    const drawTile = (id: number, sx: number, sy: number, masked: boolean, neighbours?: Near) =>
      renderer.draw(`${masked ? 'o' : 'u'}${id}`, tileFrame(id, sx, sy), sx, sy, neighbours);
    for (let row = Math.max(0, Math.floor(top / TILE_SIZE)); row < Math.min(map.height, Math.ceil((top + height) / TILE_SIZE)); row++) {
      for (let col = Math.max(0, Math.floor(left / TILE_SIZE)); col < Math.min(map.width, Math.ceil((left + width) / TILE_SIZE)); col++) {
        const offset = (row * map.width + col) * 3;
        const sx = col * TILE_SIZE - left;
        const sy = row * TILE_SIZE - top;
        const under = underlayAt(map.cells, offset);
        const over = overlayAt(map.cells, offset);
        const underLayer = tiles.get(under)?.layer ?? 0;
        const overLayer = Math.max(underLayer, tiles.get(over)?.layer ?? 0);
        for (const [id, layer, masked] of [[under, underLayer, false], [over, overLayer, true]] as const) {
          const tile = tiles.get(id);
          if (!tile?.surface) continue;
          const neighbours = near(col, row, masked);
          if (!layer) drawTile(id, sx, sy, masked, neighbours);
          else raised.push({ draw: () => drawTile(id, sx, sy, masked, neighbours), object: false, y: 0, x: 0,
            position: layer === 3 ? Number.MAX_SAFE_INTEGER : (row + layer) * map.width + col });
        }
      }
    }
    // Display_extra_icons: the icon after an ADD_NEXT_ICON one (a chair back) covers a seated figure.
    const extraIcons = (objectLeft: number, bottomRow: number, art: IndexedImage) => {
      const right = Math.floor((objectLeft + art.width - 1) / TILE_SIZE);
      for (let row = bottomRow - Math.ceil(art.height / TILE_SIZE) + 1; row <= bottomRow; row++) {
        for (let col = right - Math.ceil(art.width / TILE_SIZE) + 1; col <= right; col++) {
          for (let n = 0; n < 3; n++) {
            const mapRow = row - n;
            if (col < 0 || mapRow < 0 || col >= map.width || mapRow >= map.height) continue;
            const offset = (mapRow * map.width + col) * 3;
            const under = underlayAt(map.cells, offset), over = overlayAt(map.cells, offset);
            const underLayer = tiles.get(under)?.layer ?? 0;
            const overLayer = Math.max(underLayer, tiles.get(over)?.layer ?? 0);
            for (const [id, layer] of [[under, underLayer], [over, overLayer]]) {
              const flags = tiles.get(id)?.flags ?? 0;
              if (layer !== n || !(flags & ADD_NEXT_ICON) || flags & ICON_INVISIBLE || !tiles.get(id + 1)?.surface) continue;
              drawTile(id + 1, col * TILE_SIZE - left, mapRow * TILE_SIZE - top, true);
            }
          }
        }
      }
    };
    // Map_to_2D: a figure stands with its left edge on its square, so a big guy covers that square and the next.
    const actor = (key: string, art: IndexedImage, f: number, sx: number, sy: number, state = STANDING_STATE) => {
      const sleeping = state === SLEEPING1_STATE || state === SLEEPING2_STATE;
      const seated = SEATED_FRAMES[state] !== undefined && art.frames.length > (sleeping ? 16 : 15);
      const objectLeft = Math.round(sx - TILE_SIZE / 2 - (seated && (state === 2 || state === 5) ? TILE_SIZE : 0));
      const frame = seated ? Math.min(art.frames.length - 1, SEATED_FRAMES[state]!) : f;
      // The object's bottom line and right edge in map pixels: while it walks out of a square it stays in that square's
      // turn until its last line has left it.
      const bottom = Math.round(sy + TILE_SIZE / 2) - 1, right = objectLeft + art.width - 1;
      raised.push({
        position: Math.floor(bottom / TILE_SIZE) * map.width + Math.floor(right / TILE_SIZE), object: true, y: bottom, x: objectLeft,
        draw: () => {
          renderer.draw(key, frame, objectLeft - left, Math.round(sy - top + 8 - art.height));
          if (seated) extraIcons(objectLeft, Math.floor(sy / TILE_SIZE), art);
        },
      });
    };
    const frame = this.facing() * 3 + (this.step ? this.walkFrame(this.trailMembers[0]) : 1);
    this.partyBox = { left: x - TILE_SIZE / 2 - left, top: y - top + 8 - sprite.height, width: sprite.width, height: sprite.height };
    if (this.scriptView?.partyVisible !== false) actor(PARTY_KEY, sprite, frame, x, y, this.state);
    for (let i = 0; this.scriptView?.partyVisible !== false && i < world.followers.length; i++) {
      const member = this.trailMembers[i + 1];
      const behind = Math.round(Math.max(0, (this.trailMembers[0]?.distance ?? distance) - member.distance));
      const position = this.trailPose(snapped - behind);
      const facing = (Math.round(-position.yaw / (Math.PI / 2)) % 4 + 4) % 4;
      const art = world.followers[i];
      actor(followerKey(i), art, Math.min(art.frames.length - 1, facing * 3 + this.walkFrame(member)),
        Math.round(position.x * TILE_SIZE), Math.round(position.z * TILE_SIZE), position.state);
    }
    const big = bigGuy(world);
    for (const npc of map.npcs) {
      const p = this.glide(npc.slot, this.npcs.position(map.id, npc), time);
      const key = npcSpriteKey(npc);
      const art = world.npcSprites.get(key);
      if (!p || !art) continue;
      const sx = (p.x - 0.5) * TILE_SIZE;
      const sy = (p.y - 0.5) * TILE_SIZE;
      if (sx + art.width < left || sx - art.width > left + width
          || sy + TILE_SIZE < top || sy - art.height > top + height) continue;
      const d = (Math.round(-p.yaw / (Math.PI / 2)) % 4 + 4) % 4;
      const f = art.frames.length >= 12
        ? d * 3 + (p.walking ? WALK[Math.floor(time / 100) % 4] : 1)
        : Math.floor(time / 160) % art.frames.length;
      const state = big && !p.walking ? tileState2D(world, Math.round(p.x), Math.round(p.y)) : STANDING_STATE;
      actor(npcKey(key), art, f, sx, sy, state);
    }
    raised.sort((a, b) => a.position - b.position || Number(a.object) - Number(b.object) || a.y - b.y || a.x - b.x)
      .forEach(drawable => drawable.draw());
    if (this.selection) this.drawSelection((this.selection.x - 1) * TILE_SIZE - left, (this.selection.y - 1) * TILE_SIZE - top);
    renderer.end(SELECT_LIGHTEN);
  }

  /** SCRIPT.C Move_locked_NPC: a scripted NPC walks a one-square move instead of appearing on the next square. */
  private glide<T extends { x: number; y: number; walking: boolean }>(slot: number, p: T | undefined, time: number): T | undefined {
    if (!p || !('scripted' in p)) {
      this.scriptedNpcs.delete(slot);
      return p;
    }
    let glide = this.scriptedNpcs.get(slot);
    if (!glide || glide.x !== p.x || glide.y !== p.y) {
      const near = glide && Math.max(Math.abs(glide.x - p.x), Math.abs(glide.y - p.y)) <= 1;
      glide = { x: p.x, y: p.y, fromX: near ? glide!.x : p.x, fromY: near ? glide!.y : p.y, since: time };
      this.scriptedNpcs.set(slot, glide);
    }
    const t = Math.min(1, (time - glide.since) / this.moveMs());
    if (t >= 1) return p;
    return { ...p, x: glide.fromX + (p.x - glide.fromX) * t, y: glide.fromY + (p.y - glide.fromY) * t, walking: true };
  }

  /** Display_M2_selection: Put_recoloured_box lightens the square, Select_2D_cursor frames it one pixel wider. */
  private drawSelection(sx: number, sy: number) {
    const left = Math.max(0, sx), top = Math.max(0, sy);
    const width = Math.min(this.viewSize.width, sx + TILE_SIZE) - left, height = Math.min(this.viewSize.height, sy + TILE_SIZE) - top;
    if (width > 0 && height > 0) this.renderer.box(left, top, width, height);
    this.renderer.draw(CURSOR_KEY, 0, sx - 1, sy - 1);
  }

  dispose() {
    cancelAnimationFrame(this.animationFrame);
    this.renderer.dispose();
    this.canvas.removeEventListener('keydown', this.keydown);
    this.canvas.removeEventListener('pointerdown', this.pointerDown);
    this.canvas.removeEventListener('pointermove', this.pointerMove);
    this.canvas.removeEventListener('pointerup', this.pointerUp);
    this.canvas.removeEventListener('pointercancel', this.pointerUp);
    this.canvas.removeEventListener('blur', this.clearInput);
    window.removeEventListener('keyup', this.keyup);
    window.removeEventListener('blur', this.clearInput);
  }
}
