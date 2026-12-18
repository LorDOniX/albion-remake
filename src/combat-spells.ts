/** COMOBS.C, COMMSUB.C and COMMAGIC/COMMAG*.C: the combat objects (COMOBs) spells are drawn with, a small port of
 *  their behaviours and one script per spell handler. Coordinates are 3D units (the original's values / 100), one
 *  update is 50 ms (Update_Combat_display runs every third tick of the 60 Hz timer) and sizes are percent of the
 *  source graphic. Draw modes stand in for the palette tables: transparent is a half blend, luminance an additive glow. */
import { shownSize } from './hd.ts';

export const VIEW_WIDTH = 360, VIEW_HEIGHT = 192;
// COMOBS.H: projection, camera height, square size and the party's depth.
export const PROJECTION = 148, CAMERA_HEIGHT = 83, SQUARE_WIDTH = 32, SQUARE_DEPTH = 64, PARTY_Z = -110;
export const UPDATE_MS = 50;
const MINIMUM_Z = -110;
// COMOBS.H COMBAT_3D_WIDTH / DEPTH / HEIGHT, halved where the spells use them.
const HALF_WIDTH = 192, HALF_DEPTH = 160, FIELD_HEIGHT = 160;
// COMBAT.C COMBAT_ANIM_DELAY: looping graphics step one frame every third update.
const ANIM_DELAY = 3;
const COLUMNS = 6;
// COMOBS.C Init_COMOB_system: Star_gfx_handles and Spark_gfx_handles.
const STAR = [1, 5, 8];
const SPARK = [2, 3, 4, 6, 7, 9, 10, 11];
const SPARK_TYPES = { blue: [2, 3, 4], orange: [10, 11], all: SPARK };
// COMSHOW.C Projectile_table (22.11.95): graphics flying away from the camera left to right and right to left, then
// towards it, and the speed in units per update; drawn at 150 %.
const PROJECTILE_TABLE = [
  [51, 76, 75, 52, 10], [49, 78, 77, 50, 10], [53, 53, 53, 53, 10], [58, 74, 73, 59, 10], [60, 81, 80, 61, 15],
  [79, 62, 79, 62, 15], [63, 63, 63, 63, 7], [64, 64, 64, 64, 7], [69, 83, 82, 70, 12], [71, 85, 84, 72, 12],
];
/** Every COMBAT_GFX the spell scripts and projectiles load. */
export const SPELL_GRAPHICS = [...new Set([...STAR, ...SPARK, 12, 13, 14, 15, 16, 17, 18, 20, 21, 24, 26, 28, 29, 30,
  31, 32, 33, 34, 35, 36, 37, 40, 43, 44, 54, 55, 56, 57, 65, 66, 67, 68, ...PROJECTILE_TABLE.flatMap(row => row.slice(0, 4))])];

/** COMOBS.C Draw_COMOB: a 3D point on the 360 × 192 view and the zoom at its depth. */
export function project(x: number, y: number, z: number) {
  const proj = z + PROJECTION || 1;
  return { x: VIEW_WIDTH / 2 + Math.trunc(x * PROJECTION / proj),
    y: VIEW_HEIGHT / 2 - Math.trunc((y - CAMERA_HEIGHT) * PROJECTION / proj), scale: PROJECTION / proj };
}

/** COMSHOW.C Convert_tactical_to_3D_coordinates for a monster square (the fourth row a third of a square in front). */
export function squareDepth(cell: number) {
  const row = Math.floor(cell / COLUMNS);
  return row === 3 ? -SQUARE_DEPTH / 3 : -(row - 2) * SQUARE_DEPTH;
}
export const squareX = (cell: number, party = false) => ((cell % COLUMNS - 3) * 2 + 1) * (party ? 8 : SQUARE_WIDTH);

export type DrawMode = 'normal' | 'transparent' | 'luminance' | 'transluminance' | 'silhouette' | 'colouring';
type Behaviour = (comob: Comob) => boolean | void;

export class Comob {
  x = 0; y = 0; z = 0; dx = 0; dy = 0; dz = 0;
  /** Updates left; 0 lives until deleted. */
  life = 0;
  width = 100; height = 100; hotX = 50; hotY = 50;
  frame = 0;
  animated: boolean;
  mode: DrawMode = 'normal';
  /** Silhouette colour, or the colour a colouring COMOB pulls the background towards by `strength`. */
  colour = '#ffffff';
  strength = .5;
  hidden = false;
  deleted = false;
  readonly behaviours: Behaviour[] = [];
  /** Deleted together with this one (halos, trails, connected overlays). */
  readonly attached: Comob[] = [];
  constructor(public frames: readonly HTMLCanvasElement[]) { this.animated = frames.length > 1; }
  get source() { return this.frames[this.frame % Math.max(1, this.frames.length)]; }
  copy() {
    const twin = new Comob(this.frames);
    Object.assign(twin, { x: this.x, y: this.y, z: this.z, dx: this.dx, dy: this.dy, dz: this.dz, life: this.life,
      width: this.width, height: this.height, hotX: this.hotX, hotY: this.hotY, frame: this.frame,
      animated: this.animated, mode: this.mode, colour: this.colour, strength: this.strength, hidden: this.hidden });
    return twin;
  }
}

const tinted = new WeakMap<HTMLCanvasElement, Map<string, HTMLCanvasElement>>();
function tint(source: HTMLCanvasElement, colour: string) {
  let cache = tinted.get(source);
  if (!cache) tinted.set(source, cache = new Map());
  let canvas = cache.get(colour);
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(source, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    cache.set(colour, canvas);
  }
  return canvas;
}

const pixels = new WeakMap<HTMLCanvasElement, ImageData>();
export function imageData(source: HTMLCanvasElement) {
  let data = pixels.get(source);
  if (!data) pixels.set(source, data = source.getContext('2d')!.getImageData(0, 0, source.width, source.height));
  return data;
}

/** The pixels of an image at its original size, also of an HD one (hd.ts), for effects counted in its pixels. */
const logical = new WeakMap<HTMLCanvasElement, ImageData>();
function originalPixels(source: HTMLCanvasElement) {
  const { width, height, scale } = shownSize(source);
  if (scale === 1) return imageData(source);
  let data = logical.get(source);
  if (!data) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source, 0, 0, width, height);
    logical.set(source, data = ctx.getImageData(0, 0, width, height));
  }
  return data;
}

/** The COMOBs in play, updated on the original's clock while the battlefield draws. */
export class SpellStage {
  readonly comobs = new Set<Comob>();
  /** The trap COMOB on each trapped square, kept between rounds. */
  readonly traps = new Map<number, Comob>();
  /** Recolour_palette: the whole view pulled towards a colour by p %. */
  tint?: { r: number; g: number; b: number; p: number };
  /** First_combat_update: the first update of a drawn frame, when emitters spawn. */
  firstUpdate = true;
  msPerUpdate = UPDATE_MS;
  skipping = false;
  /** COMOBS.C Combat_display_detail_level, 1–5 from the options (DEFAULT_COMBAT_DISPLAY_DETAIL_LEVEL 3). */
  detail = 3;
  private updates = 0;
  private clock?: number;
  private waits: { at: number; done: () => void }[] = [];

  add(comob: Comob) { this.comobs.add(comob); return comob; }

  remove(comob: Comob) {
    if (comob.deleted) return;
    comob.deleted = true;
    this.comobs.delete(comob);
    for (const [cell, trap] of this.traps) if (trap === comob) this.traps.delete(cell);
    for (const child of comob.attached) this.remove(child);
  }

  /** update_n_times: resolves after n updates. */
  ticks(n: number) {
    if (this.skipping || n <= 0) return Promise.resolve();
    return new Promise<void>(done => this.waits.push({ at: this.updates + Math.ceil(n), done }));
  }

  advance(now: number) {
    if (this.clock === undefined || this.skipping) { this.clock = now; return; }
    let due = Math.floor((now - this.clock) / this.msPerUpdate);
    if (due <= 0) return;
    // Update_screen runs at most 15 updates per drawn frame.
    if (due > 15) { due = 15; this.clock = now; } else this.clock += due * this.msPerUpdate;
    for (let index = 0; index < due; index++) {
      this.firstUpdate = index === 0;
      this.update();
    }
  }

  private update() {
    for (const comob of [...this.comobs]) {
      if (comob.deleted) continue;
      if (comob.life && --comob.life === 0) { this.remove(comob); continue; }
      comob.x += comob.dx; comob.y += comob.dy; comob.z += comob.dz;
      for (const behaviour of [...comob.behaviours]) {
        if (behaviour(comob) === false) { this.remove(comob); break; }
      }
    }
    if (++this.updates % ANIM_DELAY === 0) {
      for (const comob of this.comobs) if (comob.animated && comob.frames.length > 1) comob.frame = (comob.frame + 1) % comob.frames.length;
    }
    const due = this.waits.filter(wait => wait.at <= this.updates);
    this.waits = this.waits.filter(wait => wait.at > this.updates);
    for (const wait of due) wait.done();
  }

  /** Hurries the running spell: every wait returns at once. */
  skip() {
    this.skipping = true;
    for (const wait of this.waits.splice(0)) wait.done();
  }

  /** After a spell: everything but the traps goes, the palette comes back. */
  end() {
    for (const comob of [...this.comobs]) if (![...this.traps.values()].includes(comob)) this.remove(comob);
    this.tint = undefined;
    this.skipping = false;
    for (const wait of this.waits.splice(0)) wait.done();
  }

  /** Draw_combat_screen: each COMOB with its depth, farther ones first. */
  drawables() {
    return [...this.comobs].filter(comob => !comob.hidden && comob.z >= MINIMUM_Z).map(comob => ({
      z: comob.z, draw: (ctx: CanvasRenderingContext2D) => drawComob(ctx, comob) }));
  }

  drawTint(ctx: CanvasRenderingContext2D) {
    if (!this.tint?.p) return;
    const { r, g, b, p } = this.tint;
    ctx.fillStyle = `rgb(${r} ${g} ${b} / ${Math.min(100, p) / 100})`;
    ctx.fillRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT);
  }
}

function drawComob(ctx: CanvasRenderingContext2D, comob: Comob) {
  const source = comob.source;
  if (!source) return;
  const proj = comob.z + PROJECTION || 1;
  // Sizes are in the original pixels, also for HD images.
  const size = shownSize(source);
  const width = Math.trunc(Math.trunc(size.width * comob.width / 100) * PROJECTION / proj);
  const height = Math.trunc(Math.trunc(size.height * comob.height / 100) * PROJECTION / proj);
  if (width <= 0 || height <= 0) return;
  const at = project(comob.x, comob.y, comob.z);
  const x = at.x - Math.trunc(width * comob.hotX / 100), y = at.y - Math.trunc(height * comob.hotY / 100);
  ctx.save();
  let image = source;
  switch (comob.mode) {
    case 'transparent': ctx.globalAlpha = .5; break;
    case 'luminance': ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = .75; break;
    case 'transluminance': ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = .45; break;
    case 'silhouette': image = tint(source, comob.colour); break;
    case 'colouring': image = tint(source, comob.colour); ctx.globalAlpha = comob.strength; break;
  }
  ctx.drawImage(image, x, y, width, height);
  ctx.restore();
}

/** What a spell may change about a monster's own sprite (its main COMOB). */
export interface SpellBody { lift: number; hidden: boolean; width: number; height: number; transparent: boolean; alpha: number }

/** COMSHOW.C Get_3D_part_coordinates and Get_part_rectangle for a participant. */
export interface SpellTarget {
  key: string; cell: number; party: boolean;
  x: number; y: number; z: number;
  left: number; right: number; top: number; bottom: number;
  /** The depth of the main COMOB. */
  floor: number;
  sprite?: HTMLCanvasElement; scale: { width: number; height: number }; body?: SpellBody;
}

export interface SpellView {
  graphic(id: number): HTMLCanvasElement[];
  target(cell: number): SpellTarget | undefined;
  find(key: string): SpellTarget | undefined;
  caster: SpellTarget;
  sound(sample: number, volume?: number, variability?: number): void;
  /** The spell's consequences for this participant (damage, death, move, status) play now. */
  hit(key: string): Promise<void>;
  /** Handle_magical_defense gave out: the spell is deflected. */
  resisted(key: string): boolean;
  /** The spell kills this participant. */
  dies(key: string): boolean;
  /** The spell moves this participant (blink). */
  moves(key: string): boolean;
}

type Point = { x: number; y: number; z: number };
const rnd = (min: number, max: number) => min + Math.random() * (max - min);
const rndi = (min: number, max: number) => Math.floor(rnd(min, max + 1));
const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];
const sign = () => (Math.random() < .5 ? -1 : 1);

// ——— Behaviours (COMOBS.C, COMMSUB.C) ———————————————————————————————————————————

/** Bounce_handler: friction, gravity, a second step by the velocity and a bounce off the floor. */
const bounce = (gravity: number, rebound: number, friction: number): Behaviour => comob => {
  const keep = (1000 - friction) / 1000;
  comob.dx *= keep; comob.dy *= keep; comob.dz *= keep;
  comob.dy -= gravity / 100;
  comob.x += comob.dx; comob.y += comob.dy; comob.z += comob.dz;
  if (comob.y <= 0) { comob.y = 0; comob.dy = -comob.dy * rebound / 100; }
};

/** Oscillate_handler: a sine swing on one axis around where the COMOB is. */
function oscillate(axis: 'x' | 'y' | 'z', period: number, amplitude: number, phase = 0): Behaviour {
  let step = phase, previous = amplitude * Math.sin(2 * Math.PI * step / period);
  return comob => {
    const value = amplitude * Math.sin(2 * Math.PI * ++step / period);
    comob[axis] += value - previous;
    previous = value;
  };
}

/** size_handler: the size changes by d % per update after the first; past the limit the COMOB goes. */
function sizeBy(dw: number, dh: number, limitW: number, limitH: number): Behaviour {
  let started = false;
  return comob => {
    if (!started) { started = true; return; }
    comob.width += dw; comob.height += dh;
    const past = (value: number, delta: number, limit: number) => delta < 0 ? value <= limit : delta > 0 && value >= limit;
    if (past(comob.width, dw, limitW) || past(comob.height, dh, limitH)) return false;
  };
}

/** size_II_handler: grows to the maximum, then shrinks and goes at the minimum (size_III: swings forever). */
function sizeUpDown(up: [number, number], max: [number, number], down: [number, number], min: [number, number], forever = false): Behaviour {
  let growing = true;
  return comob => {
    if (growing) {
      comob.width = Math.min(max[0], comob.width + up[0]);
      comob.height = Math.min(max[1], comob.height + up[1]);
      if (comob.width >= max[0] && comob.height >= max[1]) growing = false;
    } else {
      comob.width = Math.max(min[0], comob.width - down[0]);
      comob.height = Math.max(min[1], comob.height - down[1]);
      if (comob.width <= min[0] && comob.height <= min[1]) {
        if (!forever) return false;
        growing = true;
      }
    }
  };
}

/** Animcontrol_handler: the frames played `repeats` times over `duration` updates, then the COMOB goes. */
function animcontrol(duration: number, first = 0, last?: number, repeats = 1): Behaviour {
  let counter = 0;
  return comob => {
    comob.animated = false;
    const count = (last ?? comob.frames.length - 1) - first + 1;
    comob.frame = first + Math.floor(counter * count * repeats / duration) % count;
    if (++counter >= duration) return false;
  };
}

/** Gravity_handler: falls faster each update and goes below a height. */
const gravity = (minY: number, pull: number): Behaviour => comob => {
  comob.dy -= pull / 100;
  if (comob.y < minY) return false;
};

/** Goes once it reaches the floor (the dust handlers). */
const toFloor: Behaviour = comob => { if (comob.y <= 0) return false; };

/** connect_handler: keeps to another COMOB's position with an offset. */
function connect(parent: Comob, offset: Point = { x: 0, y: 0, z: 0 }): Behaviour {
  return comob => {
    if (parent.deleted) return false;
    comob.x = parent.x + offset.x; comob.y = parent.y + offset.y; comob.z = parent.z + offset.z;
  };
}

/** Trail_II_handler: follows its leader one update behind. */
function trail(leader: Comob): Behaviour {
  let last = { x: leader.x, y: leader.y, z: leader.z };
  return comob => {
    if (leader.deleted) return false;
    comob.x = last.x; comob.y = last.y; comob.z = last.z + .01;
    last = { x: leader.x, y: leader.y, z: leader.z };
  };
}

// ——— Spell scripts ————————————————————————————————————————————————————————————

/** Plays a spell's handler; false when the spell has none and nothing is drawn. */
export async function playSpell(stage: SpellStage, view: SpellView, id: number, keys: string[], cells: number[], power: number) {
  const script = new SpellScript(stage, view, Math.max(1, Math.min(100, power || 50)));
  try { return await script.play(id, keys, cells); } finally { stage.end(); }
}

/** A spell trap going off on a square (Handle_C0_Spell_14_trap, Handle_C3_Spell_7_trap, Handle_C3_Spell_9_trap). */
export async function playTrap(stage: SpellStage, view: SpellView, spell: number, key: string, cell: number, removed: boolean, power: number) {
  const script = new SpellScript(stage, view, Math.max(1, Math.min(100, power || 50)));
  try { await script.trap(spell, key, cell, removed); } finally { stage.end(); }
}

/** COMSHOW.C Show_moving_projectile: the projectile flies from the attacker's point to the target's at its speed. */
export async function playProjectile(stage: SpellStage, view: SpellView, type: number, from: string, to: string) {
  const source = view.find(from), target = view.find(to);
  const [toLR, toRL, froLR, froRL, speed] = PROJECTILE_TABLE[type] ?? PROJECTILE_TABLE[0];
  if (!source || !target) return;
  try {
    // Determine_COMOB_flip: right to left on screen when the target projects left of the start; away from or
    // towards the camera by the depth step (dZ >= 0 counts as away).
    const left = project(target.x, target.y, target.z).x < project(source.x, source.y, source.z).x;
    const graphic = target.z >= source.z ? (left ? toRL : toLR) : (left ? froRL : froLR);
    const comob = stage.add(Object.assign(new Comob(view.graphic(graphic)), { x: source.x, y: source.y, z: source.z, width: 150, height: 150 }));
    const distance = Math.hypot(target.x - source.x, target.y - source.y, target.z - source.z);
    const steps = Math.max(1, Math.round(distance / speed));
    comob.dx = (target.x - source.x) / steps; comob.dy = (target.y - source.y) / steps; comob.dz = (target.z - source.z) / steps;
    comob.life = steps;
    await stage.ticks(steps);
  } finally { stage.end(); }
}

/** Puts back the trap COMOBs of the traps still laid (after a round played out instantly). */
export function placeTraps(stage: SpellStage, view: SpellView, traps: ReadonlyMap<number, { spell: number }>) {
  for (const [cell, trap] of stage.traps) if (!traps.has(cell)) stage.remove(trap);
  for (const cell of traps.keys()) if (!stage.traps.has(cell)) new SpellScript(stage, view, 50).trapMarker(cell);
}

class SpellScript {
  constructor(private stage: SpellStage, private view: SpellView, private strength: number) {}

  // ——— COMMSUB.C helpers ———
  private ticks(n: number) { return this.stage.ticks(n); }
  private sound(sample: number, volume = 100, variability = 0) { if (!this.stage.skipping) this.view.sound(sample, volume, variability); }

  /** calc_strength, including its way of counting down when the second value is lower. */
  private calc(min: number, max: number) {
    const s = this.strength;
    return Math.trunc(max >= min ? min + s * (max - min) / 100 : max - s * (min - max) / 100);
  }

  private frames(graphic: number | readonly HTMLCanvasElement[]) {
    return typeof graphic === 'number' ? this.view.graphic(graphic) : graphic;
  }

  /** Gen_COMOB: centred hotspot, size in %, all frames looping. */
  private gen(x: number, y: number, z: number, life: number, size: number, graphic: number | readonly HTMLCanvasElement[], mode: DrawMode = 'normal') {
    const comob = new Comob(this.frames(graphic));
    Object.assign(comob, { x, y, z, life, width: size, height: size, mode });
    return this.stage.add(comob);
  }

  /** calc_delta_xyz: a straight flight at constant speed; returns the number of updates. */
  private toward(comob: Comob, to: Point, speed: number) {
    const distance = Math.hypot(to.x - comob.x, to.y - comob.y, to.z - comob.z);
    const steps = Math.max(1, Math.round(distance / speed));
    comob.dx = (to.x - comob.x) / steps; comob.dy = (to.y - comob.y) / steps; comob.dz = (to.z - comob.z) / steps;
    return steps;
  }

  /** Gen_Sparks: sparks thrown up from a point, bouncing on the floor. */
  private sparks(at: Point, amount: number, speed: number, life: number, size: number, type: keyof typeof SPARK_TYPES) {
    for (let index = 0; index < amount; index++) {
      const spark = this.gen(at.x, at.y, at.z, Math.round(rnd(life, life * 1.5)), rnd(size, size * 1.5), pick(SPARK_TYPES[type]), 'transluminance');
      spark.frame = rndi(0, spark.frames.length - 1);
      const across = () => (Math.random() < .5 ? rnd(-speed, -10) : rnd(10, speed)) / 100;
      spark.dx = across(); spark.dz = across();
      spark.dy = (Math.random() < .5 ? rnd(-speed / 2, 5) : rnd(20, 2 * speed)) / 100;
      spark.behaviours.push(bounce(rnd(10, 14), 60, 0));
    }
  }

  /** Gen_Funken: short-lived glowing sparks that play their frames once. */
  private funken(at: Point, graphic: number, amount: number, towards = -1) {
    for (let index = 0; index < amount; index++) {
      const spark = this.gen(at.x, at.y, at.z, 0, rnd(40, 60), graphic, 'luminance');
      spark.dx = rnd(-2, 2); spark.dy = rnd(-1, 1); spark.dz = towards * rnd(.5, 2);
      spark.behaviours.push(bounce(rnd(10, 15), 240, 120), animcontrol(20));
    }
  }

  /** Show_flashstar: a star that pops up and back. */
  private flashstar(x: number, y: number, z: number) {
    const star = this.gen(x, y, z, 0, 10, STAR[0]);
    star.behaviours.push(sizeUpDown([5, 5], [100, 100], [15, 15], [2, 2]));
  }

  /** groundglow: a glow on the floor that plays its frames once. */
  private groundglow(x: number, z: number, size: number, duration: number) {
    const glow = this.gen(x, 0, z, 0, size, 37, 'luminance');
    glow.hotY = 100;
    glow.behaviours.push(animcontrol(duration));
  }

  /** makeflame: a flame that shrinks away. */
  private makeflame(x: number, y: number, z: number, size: number) {
    const flame = this.gen(x, y, z, 0, size, 54, 'luminance');
    flame.hotY = 85;
    flame.behaviours.push(sizeBy(-size / 100, -size / 100, size / 4, size / 4));
  }

  /** flash_handler: the palette pulled towards a colour and back over a number of updates. */
  private flash(duration: number, r: number, g: number, b: number, max: number) {
    const dummy = this.stage.add(new Comob([]));
    let step = 0;
    dummy.behaviours.push(() => {
      step++;
      this.stage.tint = { r, g, b, p: max * (1 - Math.abs(2 * step / duration - 1)) };
      if (step >= duration) { this.stage.tint = undefined; return false; }
    });
  }

  /** Add_halo_to_COMOB_2: larger glowing copies behind a COMOB. */
  private halo(source: Comob, count: number, grow: number, life: number, connected: boolean) {
    const halos: Comob[] = [];
    for (let index = 0; index < count; index++) {
      const copy = source.copy();
      copy.mode = 'transluminance';
      copy.width = source.width + (index + 1) * source.width * grow / 100 / count;
      copy.height = source.height + (index + 1) * source.height * grow / 100 / count;
      copy.z = source.z + index + 1;
      copy.life = life;
      if (connected) {
        copy.dx = copy.dy = copy.dz = 0;
        copy.behaviours.push(connect(source, { x: 0, y: 0, z: index + 1 }));
        source.attached.push(copy);
      }
      halos.push(this.stage.add(copy));
    }
    return halos;
  }

  /** A copy of a monster's sprite at its place, centred, for halos and overlays. */
  private bodyCopy(target: SpellTarget, mode: DrawMode = 'transluminance') {
    const copy = new Comob(target.sprite ? [target.sprite] : []);
    Object.assign(copy, { x: target.x, y: (target.top + target.bottom) / 2, z: target.floor, mode,
      width: target.scale.width, height: target.scale.height });
    copy.animated = false;
    return copy;
  }

  /** Halos around a monster (Add_halo_to_COMOB_2 on its main COMOB); the party gets none. */
  private bodyHalo(target: SpellTarget, count: number, grow: number, life = 0) {
    if (target.party || !target.sprite) return [];
    const halos = this.halo(this.bodyCopy(target), count, grow, life, false);
    for (const halo of halos) halo.life = life;
    return halos;
  }

  /** Test_COMOB_mask: whether the monster's sprite is solid at a 3D point. */
  private solid(target: SpellTarget, x: number, y: number) {
    if (!target.sprite) return true;
    const data = imageData(target.sprite);
    const px = Math.floor((x - target.left) / (target.right - target.left) * data.width);
    const py = Math.floor((target.top - y) / (target.top - target.bottom) * data.height);
    return px >= 0 && py >= 0 && px < data.width && py < data.height && data.data[(py * data.width + px) * 4 + 3] > 0;
  }

  private centre(target: SpellTarget): Point { return { x: target.x, y: target.y, z: target.z }; }

  /** Show_deflect: a ring widening around the target and sparks thrown off it, then a pause. */
  private async deflect(target: SpellTarget) {
    const z = target.z + (target.party ? .01 : -.01);
    const ring = this.gen(target.x, target.y, z, 0, 200, 30, 'transparent');
    ring.behaviours.push(sizeUpDown([20, 2.5], [320, 210], [10, 5], [2, 2]));
    for (const [dx, dy] of [[0, 0], [-10, 0], [10, 0], [0, -10], [0, 10]]) {
      this.funken({ x: target.x + dx, y: target.y + dy, z }, 4, 15, target.party ? 1 : -1);
    }
    await this.ticks(64);
  }

  /** show_samenkorn: the seed flying from the caster, with a halo following it. */
  private async seed(to: Point) {
    const caster = this.view.caster;
    const seed = this.gen(caster.x, caster.y, caster.z, 0, 100, 18);
    const steps = this.toward(seed, to, 5);
    seed.life = steps;
    this.halo(seed, 3, this.calc(20, 80), steps, false);
    this.sound(201);
    await this.ticks(steps);
  }

  /** Party_magic_effect: stars above a party member shedding falling dust. */
  private async partyEffect(target: SpellTarget) {
    if (!target.party) return;
    const stars = [0, -10, 10].map(dx => {
      const star = this.gen(target.x + dx, FIELD_HEIGHT, target.z, 0, 25, STAR[0]);
      star.behaviours.push(() => {
        if (!this.stage.firstUpdate) return;
        for (let index = 0; index < 2; index++) {
          const dust = this.gen(star.x + rnd(-5, 5), 100, star.z + rnd(-5, 5), rndi(40, 59), 100, 2, 'transparent');
          dust.frame = rndi(0, dust.frames.length - 1);
          dust.dy = -rnd(1, 4);
          dust.behaviours.push(toFloor, () => {
            if (!this.stage.firstUpdate || Math.random() >= .25) return;
            const tiny = this.gen(dust.x, dust.y, dust.z, rndi(20, 29), 50, 11);
            tiny.dy = dust.dy;
            tiny.behaviours.push(toFloor);
          });
        }
      });
      return star;
    });
    await this.ticks(96);
    for (const star of stars) this.stage.remove(star);
    await this.ticks(32);
  }

  /** Dissolve: the monster's sprite broken into blobs in the colours of its pixels. */
  private dissolve(target: SpellTarget) {
    if (!target.sprite) return [];
    const data = originalPixels(target.sprite);
    let block = 3;
    while (Math.ceil(data.width / block) * Math.ceil(data.height / block) > 600 * 2.5) block++;
    const blobs: Comob[] = [];
    const unitsX = (target.right - target.left) / data.width, unitsY = (target.top - target.bottom) / data.height;
    for (let by = 0; by < data.height; by += block) {
      for (let bx = 0; bx < data.width; bx += block) {
        let r = 0, g = 0, b = 0, count = 0;
        for (let y = by; y < Math.min(data.height, by + block); y++) {
          for (let x = bx; x < Math.min(data.width, bx + block); x++) {
            const at = (y * data.width + x) * 4;
            if (!data.data[at + 3]) continue;
            r += data.data[at]; g += data.data[at + 1]; b += data.data[at + 2]; count++;
          }
        }
        if (!count) continue;
        const blob = this.gen(target.left + (bx + block / 2) * unitsX, target.top - (by + block / 2) * unitsY, target.floor - .5,
          0, 75 * block / 3, 4, 'silhouette');
        blob.animated = false;
        blob.colour = `rgb(${Math.round(r / count)} ${Math.round(g / count)} ${Math.round(b / count)})`;
        blobs.push(blob);
      }
    }
    return blobs;
  }

  /** The trap COMOB lying on a trapped square. */
  trapMarker(cell: number) {
    const marker = this.gen(squareX(cell), 0, squareDepth(cell), 0, 150, 29);
    this.stage.traps.set(cell, marker);
    return marker;
  }

  private targets(keys: string[]) { return keys.map(key => this.view.find(key)).filter((target): target is SpellTarget => Boolean(target)); }

  /** Everyone the spell touches gets its consequences without any picture (the SPELLS.C handlers and NULL ones). */
  private async hitAll(keys: string[]) { for (const key of keys) await this.view.hit(key); }

  // ——— Dispatch (MAGIC.C Spell_handler_lists) ———
  async play(id: number, keys: string[], cells: number[]) {
    const targets = this.targets(keys);
    switch (id) {
      case 1: await this.lame(targets); break;
      case 4: case 61: case 66: case 103:
        for (const target of id === 103 ? [this.view.caster] : targets) { await this.partyEffect(target); await this.view.hit(target.key); }
        break;
      case 5: await this.showLife(targets); break;
      case 6: await this.freezeOne(targets); break;
      case 7: case 8: await this.freezeMany(targets, id === 8); break;
      case 10: await this.blindOne(targets); break;
      case 11: case 12: await this.blindMany(targets, id === 12 ? 3 : 10); break;
      case 13: await this.sleep(targets); break;
      case 14: for (const cell of cells) await this.thornTrap(cell); break;
      case 15: case 105: for (const cell of cells) await this.removeTrap(cell, id === 15); break;
      case 20: await this.fungify(targets); break;
      case 34: await this.blink(targets); break;
      case 36: await this.flee(); break;
      case 39: await this.megaKiller(targets); break;
      case 40: await this.irritate(targets); break;
      case 62: case 63: case 64: await this.expelGhost(targets); break;
      case 65: case 91: for (const target of targets) await this.fireball(target, id === 91); break;
      case 68: case 69: case 70: await this.scare(targets); break;
      case 92: for (const target of targets) await this.lightning(target); break;
      case 93: await this.fireRain(targets); break;
      case 94: await this.lightningBeam(targets); break;
      case 95: await this.fireHail(targets); break;
      case 96: await this.lightningStorm(targets); break;
      case 97: case 98: case 99: case 100: for (const cell of cells) await this.lightningTrap(cell, id < 99); break;
      case 101: case 102: await this.steal(targets, id === 101); break;
      case 104: await this.kamulosGaze(targets); break;
      case 151: case 152: case 153: case 154: await this.cloud(targets, [68, 66, 67, 65][id - 151]); break;
      // SPELLS.C: these handlers only play Play_sound_effect(38, 80, 100, 50, 0).
      case 9: case 17: case 18: case 19: case 21: case 31: case 32: case 33: case 35: case 41: case 67:
        this.sound(38, 80, 50);
        await this.hitAll(keys);
        return true;
      default:
        await this.hitAll(keys);
        return false;
    }
    // Whatever the script did not reach (targets that vanished in between) still gets its consequences.
    await this.hitAll(keys);
    return true;
  }

  // ——— Class 0 (COMMAG0.C) ———

  /** C0 spell 1: thorns grow around the target from the ground. */
  private async lame(targets: SpellTarget[]) {
    for (const target of targets) {
      await this.seed({ x: target.x, y: 0, z: target.floor });
      this.sparks({ x: target.x, y: 5, z: target.floor }, 50, rnd(150, 200), rnd(30, 40), rnd(50, 75), 'all');
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      const plants = [[34, -5], [35, 5]].map(([graphic, dz]) => {
        const plant = this.gen((target.left + target.right) / 2, Math.min(target.bottom, 0), target.floor + dz, 0, 2, graphic);
        plant.hotY = 100;
        const frame = plant.source && shownSize(plant.source);
        const wide = frame ? (target.right - target.left) * 100 / frame.width : 100;
        const high = frame ? (target.top - target.bottom) * 100 / frame.height : 100;
        return { plant, wide, high };
      });
      await this.ticks(4);
      this.sound(203);
      for (let guard = 0; guard < 120 && plants.some(({ plant, wide, high }) => plant.width < wide || plant.height < high); guard++) {
        for (const { plant, wide, high } of plants) {
          plant.width = Math.min(wide, plant.width + 2);
          plant.height = Math.min(high, plant.height + 4);
        }
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      await this.view.hit(target.key);
      await this.ticks(12);
    }
  }

  /** C0 spell 5: a wall of light sweeps across the field and outlines every monster it passes. */
  private async showLife(targets: SpellTarget[]) {
    const wall = this.gen(0, 0, -50, 0, 100, 56, 'transluminance');
    wall.hotY = 100;
    const frame = wall.source && shownSize(wall.source);
    if (frame) { wall.width = 384 * 100 / frame.width; wall.height = 180 * 100 / frame.height; }
    wall.dz = 2;
    this.sound(208);
    const outlined = new Set<string>();
    const halos: Comob[] = [];
    wall.behaviours.push(() => {
      for (const target of targets) {
        if (outlined.has(target.key) || Math.abs(wall.z - target.floor) > 5) continue;
        outlined.add(target.key);
        halos.push(...this.bodyHalo(target, 3, 10));
      }
    });
    await this.ticks(185);
    this.stage.remove(wall);
    for (const halo of halos) halo.life = 1;
    await this.ticks(4);
  }

  /** The ice crust of C0 spells 6–8: crystals spreading up a monster where its sprite is solid. */
  private async iceCrust(target: SpellTarget, rowsPerUpdate: number) {
    const crystals: Comob[] = [];
    for (let y = target.bottom, step = 0; y < target.top && crystals.length < 400; step++) {
      if (step % 4 === 0) this.sound(209);
      for (let row = 0; row < rowsPerUpdate && y < target.top; row++, y++) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const x = rnd(target.left, target.right);
          if (target.party ? Math.random() >= .75 : !this.solid(target, x, y)) continue;
          const crystal = this.gen(x, y, target.floor - .5, 0, this.calc(20, 30), 26, 'transparent');
          crystal.animated = true;
          crystals.push(crystal);
        }
      }
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    return crystals;
  }

  /** The end of C0 spells 6–8: a flash, the blue tint and the crystals bursting off. */
  private async iceBurst(target: SpellTarget, crystals: Comob[], waitAfterCrust: number, shrink: [number, number], waitAfterBurst: number) {
    await this.ticks(waitAfterCrust);
    this.sound(210);
    const flash = this.gen(target.x, target.y, target.floor - 5, 0, 10, 33, 'luminance');
    flash.behaviours.push(sizeUpDown([25, 25], [100, 100], [5, 5], [2, 2]));
    await this.ticks(4);
    if (!target.party && target.sprite) {
      const ice = this.stage.add(this.bodyCopy(target, 'colouring'));
      ice.colour = 'rgb(160 160 255)';
      ice.z = target.floor - 1;
    }
    for (const crystal of crystals) {
      crystal.dx = rnd(-1.5, 1.5); crystal.dy = rnd(1.5, 2.5); crystal.dz = rnd(-1.5, 1.5);
      const by = rnd(...shrink);
      crystal.behaviours.push(bounce(rnd(10, 20), rnd(10, 20), rnd(3, 6)), sizeBy(-by, -by, 2, 2));
    }
    await this.ticks(waitAfterBurst);
    await this.view.hit(target.key);
  }

  /** C0 spell 6: a seed bursts into ice on one target. */
  private async freezeOne(targets: SpellTarget[]) {
    for (const target of targets) {
      await this.seed({ x: target.x, y: 0, z: target.floor });
      this.sparks({ x: target.x, y: 5, z: target.floor }, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'blue');
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      await this.iceBurst(target, await this.iceCrust(target, 2), 8, [.2, .6], 64);
    }
  }

  /** snow_II_handler: snowflakes drifting down over one row or the whole field. */
  private snow(z: number, perFrame: number, wholeField: boolean) {
    const emitter = this.stage.add(new Comob([]));
    let due = 0;
    emitter.behaviours.push(() => {
      if (!this.stage.firstUpdate) return;
      for (due += perFrame; due >= 1; due--) {
        const flakeZ = wholeField ? rnd(-HALF_DEPTH, HALF_DEPTH) : z + rnd(-1, 1);
        const flake = this.gen(rnd(-HALF_WIDTH, HALF_WIDTH), FIELD_HEIGHT + rnd(-.5, .5), flakeZ, 0, 75, 2, 'transluminance');
        flake.animated = false;
        flake.frame = rndi(0, flake.frames.length - 1);
        const to = { x: Math.max(-HALF_WIDTH, Math.min(HALF_WIDTH, flake.x + rnd(-200, 200))), y: 0, z: flakeZ + rnd(-1, 1) };
        flake.life = this.toward(flake, to, rnd(2, 2.5));
      }
    });
    return emitter;
  }

  /** C0 spells 7 and 8: snow over a row or the field, then ice on every target in turn. */
  private async freezeMany(targets: SpellTarget[], all: boolean) {
    if (!targets.length) return;
    const z = all ? HALF_DEPTH : targets[0].floor;
    await this.seed({ x: 0, y: 0, z });
    this.sparks({ x: 0, y: 5, z }, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'blue');
    await this.ticks(16);
    const snow = this.snow(z, this.calc(25, 75) / 100, all);
    await this.ticks(32);
    for (const target of targets) {
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      await this.iceBurst(target, await this.iceCrust(target, all ? 8 : 3), all ? 4 : 8, [.4, .8], all ? 32 : 64);
    }
    await this.ticks(4);
    this.stage.remove(snow);
    await this.ticks(all ? 80 : 64);
  }

  /** The column of light of C0 spells 10–12, standing on a monster's feet. */
  private beam(target: SpellTarget) {
    const beam = this.gen(target.x, target.bottom, target.floor, 0, 2, 40, 'transluminance');
    beam.hotY = 100;
    beam.height = 30000;
    const frame = beam.source && shownSize(beam.source);
    return { beam, wide: frame ? (target.right - target.left) * 100 / frame.width : 100 };
  }

  /** Widens the beams with the palette turning pink, holds them and lets them collapse (C0 spells 10–12). */
  private async blindBeams(beams: { beam: Comob; wide: number; target: SpellTarget }[], sparkle: (target: SpellTarget, update: number) => void) {
    this.sound(213);
    let tint = 0;
    for (let guard = 0; guard < 60 && beams.some(({ beam, wide }) => beam.width < wide); guard++) {
      for (const entry of beams) entry.beam.width = Math.min(entry.wide, entry.beam.width + 28);
      tint = Math.min(100, tint + 3);
      this.stage.tint = { r: 220, g: 180, b: 180, p: tint };
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    for (let update = 0; update < 75; update++) {
      for (const { target } of beams) sparkle(target, update);
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    this.sound(214);
    for (let guard = 0; guard < 100 && beams.some(({ beam }) => beam.width > 2); guard++) {
      for (const { beam } of beams) beam.width = Math.max(2, beam.width - 7);
      tint = Math.max(0, tint - 2);
      this.stage.tint = { r: 220, g: 180, b: 180, p: tint };
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    this.stage.tint = undefined;
  }

  /** C0 spell 10: a column of light blinds one target. */
  private async blindOne(targets: SpellTarget[]) {
    for (const target of targets) {
      await this.seed({ x: target.x, y: 0, z: target.floor });
      this.sparks({ x: target.x, y: 5, z: target.floor }, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'blue');
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      const { beam, wide } = this.beam(target);
      await this.blindBeams([{ beam, wide, target }], (spot, update) => {
        if (update % 10 || this.stage.detail < 3) return;
        for (let index = 0; index < 2; index++) this.sparks({ x: rnd(spot.left, spot.right), y: 0, z: spot.floor }, 30, 100, 40, 30, 'blue');
      });
      await this.view.hit(target.key);
      await this.ticks(8);
      this.stage.remove(beam);
    }
  }

  /** C0 spells 11 and 12: the deflections first, then one column of light on each remaining target. */
  private async blindMany(targets: SpellTarget[], sparkles: number) {
    if (!targets.length) return;
    await this.seed({ x: 0, y: 0, z: targets[0].floor });
    this.sparks({ x: 0, y: 5, z: HALF_DEPTH }, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'blue');
    const blinded: SpellTarget[] = [];
    for (const target of targets) {
      if (this.view.resisted(target.key)) await this.deflect(target);
      else blinded.push(target);
      await this.view.hit(target.key);
    }
    if (!blinded.length) return;
    const beams = blinded.map(target => ({ ...this.beam(target), target }));
    await this.blindBeams(beams, (spot, update) => {
      if (update % 5 || this.stage.detail < 5) return;
      this.sparks({ x: spot.left + rnd(10, 20), y: 0, z: spot.floor }, sparkles, 100, 40, 30, 'blue');
      this.sparks({ x: spot.right - rnd(10, 20), y: 0, z: spot.floor }, sparkles, 100, 40, 30, 'blue');
    });
    await this.ticks(8);
  }

  /** Fairy_II_handler: a star shedding dust that drifts to the floor. */
  private fairyDust(star: Comob) {
    star.behaviours.push(() => {
      if (!this.stage.firstUpdate) return;
      const dust = this.gen(star.x + rnd(-10, 10), star.y + rnd(-1, 1), star.z + rnd(-10, 10), rndi(40, 59), 40, 2, 'transluminance');
      dust.dy = -rnd(1, 4);
      dust.behaviours.push(toFloor, () => {
        if (!this.stage.firstUpdate || Math.random() >= .5) return;
        const shade = rndi(60, 160);
        const tiny = this.gen(dust.x + rnd(-20, 20), dust.y + rnd(-10, 10), dust.z, rndi(20, 29), rnd(20, 40), pick([2, 3, 4]), 'silhouette');
        tiny.animated = false;
        tiny.colour = `rgb(${shade} ${shade} ${shade})`;
        tiny.dy = dust.dy;
        tiny.behaviours.push(toFloor);
      });
    });
  }

  /** C0 spell 13: a fairy sweeps over the target shedding sleep dust, the target glowing. */
  private async sleep(targets: SpellTarget[]) {
    for (const target of targets) {
      await this.seed({ x: target.x, y: target.top, z: target.floor });
      this.sparks({ x: target.x, y: target.top, z: target.floor }, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'blue');
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); await this.ticks(24); continue; }
      await this.ticks(16);
      const fairy = this.gen(target.x, target.top, target.floor, 0, 100, STAR[0]);
      fairy.behaviours.push(oscillate('x', 90, (target.right - target.left) / 2));
      this.fairyDust(fairy);
      this.sound(215);
      const halos = this.bodyHalo(target, 3, 20);
      const base = halos.map(halo => ({ width: halo.width, height: halo.height }));
      const every = Math.max(1, this.calc(24, 16));
      for (let update = 0; update < 120; update++) {
        halos.forEach((halo, index) => {
          const grow = update < 25 ? update / 25 : update >= 80 ? Math.max(0, (120 - update) / 40) : 1 + (Math.random() - .5) * .02;
          halo.width = target.scale.width + (base[index].width - target.scale.width) * grow;
          halo.height = target.scale.height + (base[index].height - target.scale.height) * grow;
        });
        if (update % every === 0) {
          for (let attempt = 0; attempt < 8; attempt++) {
            const x = rnd(target.left, target.right), y = rnd(target.bottom, target.top);
            if (!this.solid(target, x, y)) continue;
            this.fairyDust(this.gen(x, y, target.floor - 5, 20, 100, STAR[0]));
            break;
          }
        }
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      for (const halo of halos) halo.life = 1;
      await this.ticks(4);
      this.stage.remove(fairy);
      await this.ticks(48);
      await this.view.hit(target.key);
      await this.ticks(24);
    }
  }

  /** C0 spell 14: a seed flies to the square and a thorn trap lies there. */
  private async thornTrap(cell: number) {
    if (this.stage.traps.has(cell)) return;
    const at = { x: squareX(cell), y: 5, z: squareDepth(cell) };
    await this.seed(at);
    this.sparks(at, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'all');
    this.trapMarker(cell);
    this.sound(216);
    await this.ticks(50);
  }

  /** C0 spell 15 and C3 spell 15: stars and sparks rise from the square while the trap vanishes. */
  private async removeTrap(cell: number, withSounds: boolean) {
    const marker = this.stage.traps.get(cell);
    if (!marker) return;
    if (withSounds) this.sound(221);
    const x = squareX(cell), z = squareDepth(cell);
    const starEvery = Math.max(1, this.calc(8, 2) + 1), sparkEvery = Math.max(1, this.calc(6, 2) + 1);
    for (let update = 1; update <= 96; update++) {
      if (update % starEvery === 0) {
        const star = this.gen(x + rnd(-16, 16), 0, z + rnd(-16, 16), 0, 10, STAR[0]);
        star.behaviours.push(sizeUpDown([5, 5], [100, 100], [15, 15], [2, 2]));
      }
      if (update % sparkEvery === 0) {
        const spark = this.gen(x + rnd(-16, 16), 5, z + rnd(-16, 16), 0, 100, pick(SPARK_TYPES.blue), 'transparent');
        spark.animated = false;
        spark.dy = rnd(.25, .75);
        const by = rnd(1, 2);
        spark.behaviours.push(sizeBy(-by, -by, 5, 5));
      }
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    if (withSounds) this.sound(206);
    this.stage.remove(marker);
    await this.ticks(48);
  }

  /** C0 spell 20: mushrooms overgrow the target, then burst off or bury it as it fades. */
  private async fungify(targets: SpellTarget[]) {
    for (const target of targets) {
      await this.seed({ x: target.x, y: 0, z: target.floor });
      this.sparks({ x: target.x, y: 0, z: target.floor }, 100, rnd(50, 100), rnd(25, 35), rnd(30, 40), 'orange');
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      if (target.party || !target.sprite) { await this.view.hit(target.key); continue; }
      const sprite = shownSize(target.sprite);
      const size = Math.max(15, Math.min(150, sprite.width * sprite.height * 100 / 35000));
      const mushrooms: Comob[] = [];
      const rowStep = 2.5 * size / 100;
      for (let y = target.bottom; y < target.top && mushrooms.length < 200;) {
        for (let row = 0; row < 2 && y < target.top; row++, y += rowStep) {
          for (let attempt = 0; attempt < 2; attempt++) {
            const x = rnd(target.left, target.right);
            if (!this.solid(target, x, y)) continue;
            const graphic = rndi(12, 15);
            const mushroom = this.gen(x, y, target.floor - 1, 0, size, graphic);
            const speed = rnd(2, 3);
            mushroom.behaviours.push(sizeUpDown([speed, speed], [size + 10, size + 10], [speed, speed], [size - 10, size - 10], true));
            const glow = this.gen(x, y, target.floor - .9, 0, size, graphic === 12 || graphic === 14 ? 16 : 17, 'transparent');
            glow.behaviours.push((comob: Comob) => {
              if (mushroom.deleted) return false;
              Object.assign(comob, { x: mushroom.x, y: mushroom.y, z: mushroom.z + .1, width: mushroom.width, height: mushroom.height });
            });
            mushroom.attached.push(glow);
            mushrooms.push(mushroom);
          }
        }
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      this.sound(223);
      if (!this.view.dies(target.key)) {
        await this.ticks(24);
        await this.view.hit(target.key);
        for (const mushroom of mushrooms) {
          mushroom.dx = rnd(-1.5, 1.5); mushroom.dy = rnd(1.5, 2.5); mushroom.dz = rnd(-1.5, 1.5);
          mushroom.life = rndi(5, 50);
          mushroom.behaviours.push(bounce(rnd(15, 20), rnd(50, 60), rnd(3, 6)));
        }
        await this.ticks(64);
      } else {
        await this.ticks(8);
        const body = target.body;
        if (body) {
          body.transparent = true;
          for (let step = 0; step < 32; step++) {
            body.alpha = 1 - step / 32;
            await this.ticks(1);
            if (this.stage.skipping) break;
          }
          await this.ticks(8);
          body.hidden = true;
        }
        await this.view.hit(target.key);
        for (const mushroom of mushrooms) {
          mushroom.dx = rnd(-.3, .3); mushroom.dz = rnd(-.3, .3);
          mushroom.life = rndi(5, 80);
          mushroom.behaviours.push(bounce(rnd(15, 20), rnd(50, 60), rnd(3, 6)));
        }
        await this.ticks(64);
      }
      this.sound(225);
      await this.ticks(48);
    }
  }

  // ——— Class 1 (COMMAG1.C) ———

  /** Stars flashing on the solid parts of a monster, a few tries per drawn frame. */
  private flashstars(target: SpellTarget, tries: number) {
    const emitter = this.stage.add(new Comob([]));
    emitter.behaviours.push(() => {
      if (!this.stage.firstUpdate) return;
      const now = this.view.find(target.key) ?? target;
      for (let attempt = 0; attempt < tries; attempt++) {
        const x = rnd(now.left, now.right), y = rnd(now.bottom, now.top);
        if (Math.random() < .5 && this.solid(now, x, y)) this.flashstar(x, y, now.floor - 5);
      }
    });
    return emitter;
  }

  /** C1 spell 4: the monster fades into glowing copies, shrinks away and reappears on the destination square. */
  private async blink(targets: SpellTarget[]) {
    for (const target of targets) {
      const body = target.body;
      if (target.party || !body) { await this.view.hit(target.key); continue; }
      const stars = this.flashstars(target, 2 + Math.trunc(2 * this.strength / 100));
      this.sound(215);
      await this.ticks(20);
      if (this.view.resisted(target.key)) { this.stage.remove(stars); await this.deflect(target); await this.view.hit(target.key); continue; }
      if (!this.view.moves(target.key)) { this.stage.remove(stars); await this.view.hit(target.key); continue; }
      this.sound(226);
      body.transparent = true;
      const copies: Comob[] = [];
      const follow = (copy: Comob) => {
        copy.behaviours.push(() => {
          const now = this.view.find(target.key);
          if (!now) return;
          Object.assign(copy, { x: now.x, y: (now.top + now.bottom) / 2, z: now.floor - .1,
            width: target.scale.width * body.width / 100, height: target.scale.height * body.height / 100 });
        });
      };
      for (let index = 0; index < 8; index++) {
        const copy = this.stage.add(this.bodyCopy(target));
        follow(copy);
        copies.push(copy);
        await this.ticks(5);
      }
      for (; body.width > 2; await this.ticks(1)) { body.width = Math.max(2, body.width - 4); if (this.stage.skipping) break; }
      for (; body.height > 1; await this.ticks(1)) { body.height = Math.max(1, body.height - 4); if (this.stage.skipping) break; }
      const old = this.gen(target.x, target.y, target.z, 0, 20, STAR[1], 'transluminance');
      old.behaviours.push(sizeUpDown([10, 10], [150, 150], [20, 20], [2, 2]));
      await this.ticks(32);
      await this.view.hit(target.key);
      const moved = this.view.find(target.key) ?? target;
      this.sound(210);
      const arrival = this.gen(moved.x, moved.y, moved.z, 0, 10, STAR[1], 'transluminance');
      arrival.behaviours.push(sizeUpDown([10, 10], [150, 150], [20, 20], [2, 2]));
      await this.ticks(20);
      for (; body.height < 100; await this.ticks(1)) { body.height = Math.min(100, body.height + 4); if (this.stage.skipping) break; }
      for (; body.width < 100; await this.ticks(1)) { body.width = Math.min(100, body.width + 4); if (this.stage.skipping) break; }
      body.width = body.height = 100;
      this.stage.remove(stars);
      await this.ticks(25);
      for (const copy of copies) { this.stage.remove(copy); await this.ticks(5); }
      body.transparent = false;
      await this.ticks(24);
    }
  }

  /** C1 spell 6: stars flash all over the field before the party flees. */
  private async flee() {
    const emitter = this.stage.add(new Comob([]));
    emitter.behaviours.push(() => {
      if (!this.stage.firstUpdate) return;
      for (let index = 0; index < 4; index++) {
        const z = rnd(-HALF_DEPTH, HALF_DEPTH);
        if (z >= MINIMUM_Z) this.flashstar(rnd(-HALF_WIDTH, HALF_WIDTH), rnd(0, FIELD_HEIGHT), z);
      }
    });
    await this.ticks(80);
    this.stage.remove(emitter);
  }

  /** C1 spell 9: a rift opens behind the field and draws the victims in as streams of particles. */
  private async megaKiller(targets: SpellTarget[]) {
    const rift = this.gen(0, 80, 320, 0, 400, 57);
    rift.animated = false;
    rift.width = 1;
    this.halo(rift, 3, 20, 0, true).forEach((halo, index) => halo.behaviours.push(() => {
      halo.width = rift.width * (1 + (index + 1) * .26); halo.height = rift.height * (1 + (index + 1) * .26);
    }));
    this.sound(266);
    for (; rift.width < 500; await this.ticks(1)) { rift.width = Math.min(500, rift.width + 6); if (this.stage.skipping) break; }
    const pulse = sizeUpDown([2, .2], [640, 405], [2, .2], [560, 385], true);
    rift.behaviours.push(pulse);
    for (const target of targets) {
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      if (!this.view.dies(target.key)) { await this.view.hit(target.key); continue; }
      const halos = this.bodyHalo(target, 3, 10);
      await this.ticks(12);
      this.sound(267);
      const blobs = this.dissolve(target);
      if (target.body) target.body.hidden = true;
      for (const halo of halos) halo.life = rndi(1, 3);
      const jitter: Behaviour = blob => { blob.x += rnd(-.25, .25); blob.y += rnd(-.25, .25); blob.z += rnd(-.25, .25); };
      for (const blob of blobs) blob.behaviours.push(jitter);
      await this.ticks(20);
      let longest = 1;
      for (const blob of blobs) {
        blob.behaviours.splice(blob.behaviours.indexOf(jitter), 1);
        blob.life = this.toward(blob, { x: rnd(-25, 25), y: 80 + rnd(-100, 100), z: 320 }, 5);
        longest = Math.max(longest, blob.life);
      }
      await this.ticks(longest);
      await this.view.hit(target.key);
    }
    rift.behaviours.splice(rift.behaviours.indexOf(pulse), 1);
    for (; rift.width > 1; await this.ticks(1)) { rift.width = Math.max(1, rift.width - 6); if (this.stage.skipping) break; }
    this.stage.remove(rift);
  }

  /** C1 spell 10: sparks spiral up around the target. */
  private async irritate(targets: SpellTarget[]) {
    for (const target of targets) {
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      this.sound(215);
      const width = target.right - target.left, height = target.top - target.bottom;
      let longest = 0;
      for (let index = 0; index < 48; index++) {
        const spark = this.gen(target.x, rnd(target.bottom, target.bottom + 5), target.z, 0, 100, pick(SPARK), 'luminance');
        spark.animated = false;
        spark.dy = rnd(1.5, 3);
        spark.life = Math.max(1, Math.round(height / spark.dy));
        longest = Math.max(longest, spark.life);
        const amplitude = rnd(width / 8, width / 3), phase = rnd(0, 45);
        spark.behaviours.push(oscillate('x', 45, amplitude, phase), oscillate('z', 45, amplitude, phase + 11));
        let leader = spark;
        for (let link = 0; link < 2; link++) {
          const copy = spark.copy();
          Object.assign(copy, { mode: 'transparent', width: 80, height: 80, dx: 0, dy: 0, dz: 0 });
          copy.behaviours.push(trail(leader));
          spark.attached.push(this.stage.add(copy));
          leader = copy;
        }
      }
      await this.ticks(longest + 16);
      await this.view.hit(target.key);
    }
  }

  // ——— Class 2 (COMMAG2.C) ———

  /** C2 spells 2–4: a beam of light comes down on a ghost and lifts it away. */
  private async expelGhost(targets: SpellTarget[]) {
    for (const target of targets) {
      const beam = this.gen(target.x, 260, target.floor + .05, 0, 100, 40, 'transluminance');
      beam.hotY = 100;
      beam.height = 50000;
      const frame = beam.source;
      beam.width = frame ? (target.right - target.left) * 100 / frame.width : 100;
      for (; beam.y > target.bottom; await this.ticks(1)) { beam.y = Math.max(target.bottom, beam.y - 10); if (this.stage.skipping) break; }
      const body = target.body;
      if (this.view.resisted(target.key) || !this.view.dies(target.key) || !body) {
        if (this.view.resisted(target.key)) await this.deflect(target);
        this.stage.remove(beam);
        await this.view.hit(target.key);
        continue;
      }
      body.transparent = true;
      for (let x = target.left; x < target.right; x += rnd(.8, 1.6)) {
        const spark = this.gen(x, target.bottom, target.floor - 5, 0, rnd(40, 60), 3, 'luminance');
        spark.dx = rnd(-3, 3); spark.dz = rnd(-3, 3); spark.dy = rnd(.02, 2);
        spark.behaviours.push(animcontrol(rndi(20, 40)), gravity(target.bottom, 5));
      }
      await this.ticks(16);
      for (let lift = 0; target.bottom + lift < 260; await this.ticks(1)) {
        lift += 2.5;
        body.lift = lift;
        beam.y = target.bottom + lift;
        beam.width = Math.max(10, beam.width - 3);
        body.width = Math.max(10, body.width - 3);
        if (beam.y < 110 && this.stage.firstUpdate) {
          for (let index = 0; index < 3; index++) {
            const star = this.gen(rnd(target.left, target.right) * body.width / 100 + target.x * (1 - body.width / 100), beam.y,
              target.floor + rnd(-1, 1), 0, rnd(20, 60), STAR[0], 'transluminance');
            star.hotY = 100;
            star.dy = rnd(3, 4);
            const by = rnd(1, 1.5);
            star.behaviours.push(sizeBy(-by, -by, 2, 2));
          }
        }
        if (this.stage.skipping) break;
      }
      body.hidden = true;
      await this.view.hit(target.key);
      this.stage.remove(beam);
    }
  }

  /** C2 spell 5 and C3 spell 1: a ball of fire swells at the caster, flies and bursts into sparks. */
  private async fireball(target: SpellTarget, big: boolean) {
    const caster = this.view.caster;
    const ring = this.gen(caster.x, caster.y, caster.z, 0, big ? 400 : 375, 20, 'transluminance');
    const ball = this.gen(caster.x, caster.y, caster.z, 0, big ? 40 : 15, 21, 'transluminance');
    const full = big ? 100 : 75;
    this.sound(233);
    for (let guard = 0; guard < 60 && (ball.width < full || ring.width > full); guard++) {
      ball.width = ball.height = Math.min(full, ball.width + 2);
      ring.width = ring.height = Math.max(full, ring.width - 10);
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    ring.hidden = true;
    this.sound(234);
    const steps = this.toward(ball, this.centre(target), 5);
    await this.ticks(steps);
    ball.dx = ball.dy = ball.dz = 0;
    this.stage.remove(ring);
    if (this.view.resisted(target.key)) {
      this.stage.remove(ball);
      await this.deflect(target);
      await this.view.hit(target.key);
      return;
    }
    this.sound(235);
    this.stage.remove(ball);
    this.sparks({ x: ball.x, y: ball.y, z: ball.z }, 75, 100, 100, 40, 'orange');
    await this.view.hit(target.key);
    await this.ticks(32);
  }

  /** C2 spells 8–10: a ghastly face over the target swells, bends and swoops at it. */
  private async scare(targets: SpellTarget[]) {
    for (const target of targets) {
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      const face = this.gen(target.x, target.top, target.z - .02, 0, 100, 28, 'transluminance');
      const frame = face.source;
      const max = frame ? (target.right - target.left) * 80 / frame.width : 100;
      this.sound(230);
      const halos = target.party || !target.sprite ? [] : ['rgb(0 0 0)', 'rgb(50 50 50)', 'rgb(100 100 100)'].map((colour, index) => {
        const halo = this.stage.add(this.bodyCopy(target, 'silhouette'));
        halo.colour = colour;
        halo.z = target.floor + index + 1;
        const limit = target.scale.width * (1 + (index + 1) * .05);
        halo.behaviours.push((comob: Comob) => {
          comob.width = Math.min(limit, comob.width + target.scale.width / 100);
          comob.height = comob.width * target.scale.height / target.scale.width;
        });
        return halo;
      });
      face.width = max * 2 / 3; face.height = max * 2 / 3;
      for (let update = 0; update < 60; update++) {
        const swing = Math.sin(update / 60 * 4 * Math.PI);
        face.width = max * (.625 + .125 * swing);
        face.height = max * (.625 - .125 * swing);
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      this.sound(231);
      const middle = (target.top + target.bottom) / 2;
      const unitsHigh = () => (frame?.height ?? 32) * face.height / 100;
      face.hotY = 0;
      face.y = target.top + unitsHigh() / 2;
      for (let guard = 0; guard < 80 && face.y - unitsHigh() > middle; guard++) { face.height += 8; await this.ticks(1); if (this.stage.skipping) break; }
      face.y -= unitsHigh();
      face.hotY = 100;
      for (let guard = 0; guard < 80 && face.height > face.width; guard++) { face.height -= 8; await this.ticks(1); if (this.stage.skipping) break; }
      face.y += unitsHigh() / 2;
      face.hotY = 50;
      for (let guard = 0; guard < 80; guard++) {
        if (target.party ? face.height > 300 : face.height < 15) break;
        const by = target.party ? 8 : -8;
        face.height = Math.max(1, face.height + by);
        face.width = Math.max(1, face.width + by);
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      this.stage.remove(face);
      for (const halo of halos) halo.behaviours.splice(0, halo.behaviours.length, (comob: Comob) => {
        comob.width = Math.max(target.scale.width, comob.width - 2 * target.scale.width / 100);
        comob.height = comob.width * target.scale.height / target.scale.width;
      });
      await this.ticks(8);
      for (const halo of halos) this.stage.remove(halo);
      await this.view.hit(target.key);
    }
  }

  // ——— Class 3 (COMMAG3.C) ———

  /** C3 spell 2: energy charges circle the target, strike it and fall as glowing balls. */
  private async lightning(target: SpellTarget) {
    const count = this.calc(3, 5), balls = this.calc(3, 8);
    const raise = (target.top - target.bottom) / 3;
    const centre = this.centre(target);
    const charges: Comob[] = [];
    for (let index = 0; index < count; index++) {
      const charge = this.gen(centre.x, centre.y + raise, centre.z, 0, 75, 36);
      charge.hidden = true;
      const phase = index * 90 / count;
      charge.behaviours.push(oscillate('x', 90, 50, phase), oscillate('y', 90, 50, phase + 23));
      let leader = charge;
      for (const size of [75, 57, 39]) {
        const link = this.gen(charge.x, charge.y, charge.z, 0, size, 36, 'transluminance');
        link.behaviours.push(trail(leader));
        charge.attached.push(link);
        leader = link;
      }
      charges.push(charge);
    }
    await this.ticks(2);
    for (const charge of charges) charge.hidden = false;
    await this.ticks(24);
    for (const charge of charges) charge.behaviours.splice(0);
    await this.ticks(3);
    this.sound(234);
    const starts = charges.map(charge => ({ x: charge.x, y: charge.y, z: charge.z }));
    for (let step = 1; step <= 32; step++) {
      const t = (step / 32) ** 2;
      charges.forEach((charge, index) => {
        charge.x = starts[index].x + (centre.x - starts[index].x) * t;
        charge.y = starts[index].y + (centre.y - starts[index].y) * t;
        charge.z = starts[index].z + (centre.z - starts[index].z) * t;
        charge.width = charge.height = 75 - 32 * step / 32;
      });
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    const width = target.right - target.left, height = target.top - target.bottom;
    for (const [dx, dy] of [[0, 0], [-width / 2, 0], [width / 2, 0], [0, height / 2], [0, -height / 2]]) {
      this.funken({ x: centre.x + dx + rnd(-5, 5), y: centre.y + dy + rnd(-5, 5), z: centre.z }, 3, 20);
    }
    this.bodyHalo(target, 3, 20, 5);
    for (const charge of charges) this.stage.remove(charge);
    this.sound(235);
    await this.view.hit(target.key);
    const glows: Comob[] = [];
    for (let index = 0; index < balls; index++) {
      const ball = this.gen(centre.x + rnd(-15, 15), centre.y + raise + rnd(-10, 10), centre.z, 0, 150, 4);
      ball.hotY = 75;
      ball.dy = -ball.y / 20;
      glows.push(ball);
    }
    await this.ticks(20);
    for (const ball of glows) {
      ball.y = 0;
      const angle = rnd(0, 2 * Math.PI);
      ball.dy = 0;
      ball.dx = Math.cos(angle) * 3; ball.dz = Math.sin(angle) * 3;
      ball.life = 32;
      ball.behaviours.push((comob: Comob) => {
        comob.width = comob.height = Math.max(25, comob.width - 1);
        this.groundglow(comob.x, comob.z, 100, 40);
      });
    }
    await this.ticks(32 + 12);
  }

  /** C3 spell 3: a trail of flames runs from target to target under falling embers. */
  private async fireRain(targets: SpellTarget[]) {
    if (!targets.length) return;
    this.sound(260);
    const flameSize = this.calc(40, 100), rowEvery = Math.max(1, this.calc(10, 4));
    let current = this.centre(this.view.caster);
    let snowZ = targets[0].z;
    const embers = this.stage.add(new Comob([]));
    let countdown = 0;
    embers.behaviours.push(() => {
      if (--countdown > 0) return;
      countdown = rowEvery;
      const count = rndi(6, 12);
      for (let index = 0; index < count; index++) {
        const x = -383.8 + (index + .5) * 767.6 / count + rnd(-30, 30);
        const ember = this.gen(x, FIELD_HEIGHT + 30 + rnd(-15, 30), snowZ, 0, 90, SPARK[6], 'transluminance');
        ember.animated = false;
        ember.dy = -rnd(2, 3); ember.dx = rnd(.5, 1);
        ember.behaviours.push(toFloor);
      }
    });
    for (const target of targets) {
      const to = this.centre(target);
      snowZ = to.z;
      const distance = Math.hypot(to.x - current.x, to.y - current.y, to.z - current.z);
      const steps = Math.max(1, Math.round(distance / 12));
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        this.makeflame(current.x + (to.x - current.x) * t, current.y + (to.y - current.y) * t, current.z + (to.z - current.z) * t - 5, flameSize);
        await this.ticks(2);
      }
      current = to;
      await this.view.hit(target.key);
    }
    this.stage.remove(embers);
    await this.ticks(64);
  }

  /** The energy ball of C3 spells 4 and 6, with tinted halos. */
  private energyBall(x: number, y: number, z: number, size: number, halos: number[]) {
    const ball = this.gen(x, y, z, 0, size, 36);
    halos.forEach((grow, index) => {
      const halo = this.gen(x, y, z + .03 + index * .02, 0, size + grow, 36, 'colouring');
      halo.colour = 'rgb(180 180 255)';
      halo.strength = .2 + index * .3;
      halo.behaviours.push(connect(ball, { x: 0, y: 0, z: .03 + index * .02 }));
      ball.attached.push(halo);
    });
    return ball;
  }

  /** The explosion on a target struck by lightning (C3 spells 4 and 6). */
  private async lightningHit(target: SpellTarget) {
    if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); return; }
    const blast = this.gen(target.x, target.y, target.z, 40, (target.top - target.bottom) * 150 / FIELD_HEIGHT, 33, 'transluminance');
    blast.behaviours.push(sizeBy(-16, -2, 2, 2));
    this.flash(8, 160, 160, 255, 50);
    this.sound(235);
    await this.view.hit(target.key);
    this.stage.remove(blast);
  }

  /** C3 spell 4: a lightning bolt walks across the row, striking each target. */
  private async lightningBeam(targets: SpellTarget[]) {
    if (!targets.length) return;
    const size = this.calc(80, 260);
    const z0 = targets[0].z;
    const bolt = this.gen(-HALF_WIDTH, 0, z0, 0, size, 55, 'luminance');
    bolt.hotY = 100;
    bolt.height = 175;
    const ball = this.energyBall(-HALF_WIDTH, FIELD_HEIGHT, z0, size * 1.2, [120, 80, 40]);
    this.sound(239);
    let wobble = 0, drift = 0;
    for (const target of targets) {
      const from = { x: bolt.x, z: bolt.z - wobble };
      const steps = Math.max(1, Math.round(Math.hypot(target.x - from.x, target.z - from.z) / 3));
      for (let step = 1; step <= steps; step++) {
        drift = Math.max(-5, Math.min(5, drift + rnd(-7.5, 7.5)));
        wobble += drift;
        if (Math.abs(wobble) > 10) drift = -drift;
        const t = step / steps;
        bolt.x = ball.x = from.x + (target.x - from.x) * t;
        bolt.z = ball.z = from.z + (target.z - from.z) * t + wobble;
        this.groundglow(bolt.x, bolt.z, 100, 40);
        this.funken({ x: bolt.x, y: 5, z: bolt.z }, SPARK[6], 4);
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      await this.lightningHit(target);
    }
    await this.ticks(12);
    this.stage.remove(bolt);
    this.stage.remove(ball);
  }

  /** C3 spell 5: beams of fire rain down, flames dance on the floor and fireballs bounce through the field. */
  private async fireHail(targets: SpellTarget[]) {
    const count = this.calc(8, 16), flames = this.calc(6, 12);
    const offset = targets[0]?.party ? -HALF_DEPTH : 0;
    this.sound(261);
    const glow = this.stage.add(new Comob([]));
    let level = 30, rising = true;
    glow.behaviours.push(() => {
      level += rising ? 1 : -1;
      if (level >= 40 || level <= 20) rising = !rising;
      this.stage.tint = { r: 160, g: 0, b: 0, p: level };
    });
    const beams = Array.from({ length: count }, () => {
      const beam = this.gen(rnd(-HALF_WIDTH, HALF_WIDTH), FIELD_HEIGHT, rnd(-HALF_DEPTH, HALF_DEPTH) + offset, 0, 75, 43, 'transluminance');
      beam.behaviours.push(animcontrol(20, 0, Math.min(4, beam.frames.length) - 1));
      return { x: beam.x, y: beam.y, z: beam.z };
    });
    await this.ticks(10);
    const dancers = Array.from({ length: flames }, () => {
      const flame = this.gen(rnd(-HALF_WIDTH, HALF_WIDTH), 0, rnd(-HALF_DEPTH, HALF_DEPTH) + offset, 0, 150, 54, 'transluminance');
      flame.hotY = 85;
      flame.height = 50;
      flame.behaviours.push((comob: Comob) => { comob.x += rnd(-2.5, 2.5); comob.z += rnd(-2.5, 2.5); });
      return flame;
    });
    await this.ticks(10);
    const balls = beams.map(at => {
      const ball = this.gen(at.x, at.y, at.z, 0, 75, 21, 'transluminance');
      ball.hotY = 100;
      ball.dx = rnd(-1.5, 1.5); ball.dy = -rnd(2, 2.5); ball.dz = rnd(-1.5, 1.5);
      ball.behaviours.push(bounce(rnd(15, 20), rnd(50, 60), rnd(3, 4)));
      return ball;
    });
    await this.ticks(80);
    for (const target of targets) {
      if (this.view.resisted(target.key)) await this.deflect(target);
      else this.sound(235);
      await this.view.hit(target.key);
    }
    await this.ticks(12);
    this.stage.remove(glow);
    this.stage.tint = undefined;
    this.sound(241);
    for (const comob of [...balls, ...dancers]) this.stage.remove(comob);
  }

  /** C3 spell 6: lightning bolts wander over the field while every target is struck. */
  private async lightningStorm(targets: SpellTarget[]) {
    const count = this.calc(2, 6), size = this.calc(50, 100);
    const z = targets[0]?.party ? PARTY_Z : 0;
    this.sound(239);
    const bolts = Array.from({ length: count }, (_, index) => {
      const bolt = this.gen(0, 0, z, 0, size, 55, 'transluminance');
      bolt.hotY = 100;
      bolt.height = 175;
      const phase = index * 90 / count;
      // Combat_display_detail_level: sparks above 3, the floor glow from 3, the energy ball above 1 and its two halos
      // (120 and 80 larger) at 5.
      const detail = this.stage.detail;
      bolt.behaviours.push(oscillate('x', 90, rnd(25, 75) * 2, phase), oscillate('z', 90, rnd(25, 75), phase + 23), (comob: Comob) => {
        if (!this.stage.firstUpdate) return;
        if (detail > 3) this.funken({ x: comob.x, y: 5, z: comob.z }, SPARK[6], 1);
        if (detail >= 3) this.groundglow(comob.x, comob.z, 100, 20);
      });
      if (detail > 1) {
        const ball = this.energyBall(0, FIELD_HEIGHT, z, rnd(60, 120), detail >= 5 ? [120, 80] : []);
        ball.behaviours.push(connect(bolt, { x: 0, y: FIELD_HEIGHT, z: 0 }));
        bolt.attached.push(ball);
      }
      return bolt;
    });
    for (const target of targets) await this.lightningHit(target);
    await this.ticks(2);
    for (const bolt of bolts) bolt.life = rndi(5, 40);
    await this.ticks(45);
  }

  /** C3 spells 7–10: sparkles circle above the square and a lightning trap or mine settles on it. */
  private async lightningTrap(cell: number, trap: boolean) {
    if (this.stage.traps.has(cell)) return;
    const x = squareX(cell), z = squareDepth(cell);
    const count = this.calc(2, 6);
    this.sound(242);
    for (let index = 0; index < count; index++) {
      const star = this.gen(x, 25, z, 50, 100, STAR[0]);
      const phase = index * 90 / count;
      star.behaviours.push(oscillate('x', 90, 30, phase), oscillate('z', 90, 30, phase + 23), (comob: Comob) => {
        if (this.stage.firstUpdate && Math.random() < .3) this.funken({ x: comob.x, y: comob.y, z: comob.z }, SPARK[1], 1);
      });
      if (trap) this.sound(243);
    }
    await this.ticks(24);
    this.trapMarker(cell);
    await this.ticks(50);
  }

  /** C3 spells 11 and 12: glowing balls stream from the target to the caster while the target glows. */
  private async steal(targets: SpellTarget[], life: boolean) {
    for (const target of targets) {
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      const halos = target.party || !target.sprite ? [] : [30, 20, 10].map((grow, index) => {
        const halo = this.stage.add(this.bodyCopy(target, 'colouring'));
        halo.colour = life ? 'rgb(128 255 128)' : 'rgb(255 128 0)';
        halo.strength = [.2, .5, .8][index];
        halo.width = target.scale.width + grow; halo.height = target.scale.height + grow;
        halo.z = target.floor + (index + 1) * .02;
        return halo;
      });
      if (!life || halos.length) this.sound(206);
      const caster = this.view.caster;
      const count = this.calc(16, 32);
      let longest = 1;
      const balls = Array.from({ length: count }, (_, index) => {
        const ball = this.gen(target.x + rnd(-15, 15), target.y + rnd(-15, 15), target.z + rnd(-2.5, 2.5), 0, rnd(50, 100), life ? 32 : 31, 'transparent');
        const steps = this.toward(ball, { x: caster.x + rnd(-15, 15), y: caster.y + rnd(-15, 15), z: caster.z + rnd(-2.5, 2.5) }, 2.5);
        longest = Math.max(longest, steps);
        const amplitude = rnd(10, 20), phase = index * 90 / count;
        ball.behaviours.push(oscillate('x', 90, amplitude, phase), oscillate('y', 90, amplitude, phase + 23));
        return ball;
      });
      await this.ticks(longest);
      for (const ball of balls) this.stage.remove(ball);
      if (halos.length || !life) await this.ticks(4);
      for (const halo of halos) this.stage.remove(halo);
      await this.view.hit(target.key);
    }
  }

  /** C3 spell 14: the target fills with light and energy, then falls apart into bouncing particles. */
  private async kamulosGaze(targets: SpellTarget[]) {
    for (const target of targets) {
      const count = this.calc(8, 16);
      const centre = this.centre(target);
      const layers: Comob[] = [];
      const pop = (size: number, from: number): Behaviour => comob => {
        if (comob.life !== 1) return;
        const burst = this.gen(comob.x, comob.y, comob.z, 0, size * from / 25, 24, 'luminance');
        burst.behaviours.push(sizeBy(-8, -8, 2, 2));
      };
      for (let update = 0; update < 160; update++) {
        if (update && update % 40 === 0 && target.sprite && !target.party) {
          const layer = this.stage.add(this.bodyCopy(target));
          layer.z = target.floor - .1 * (layers.length + 1);
          layers.push(layer);
        }
        if (update % 4 === 0) {
          for (let index = 0; index < count; index++) {
            const offset = () => sign() * rnd(35, 45);
            const spark = this.gen(centre.x + offset(), centre.y + offset(), centre.z + offset(), 50, 50, SPARK[1], 'transluminance');
            const aim = { x: centre.x + rnd(-5, 5), y: centre.y + rnd(-5, 5), z: centre.z + rnd(-5, 5) };
            const distance = Math.hypot(aim.x - spark.x, aim.y - spark.y, aim.z - spark.z) || 1;
            spark.dx = (aim.x - spark.x) / distance * 1.75; spark.dy = (aim.y - spark.y) / distance * 1.75; spark.dz = (aim.z - spark.z) / distance * 1.75;
            spark.behaviours.push(pop(20, 25));
          }
        }
        await this.ticks(1);
        if (this.stage.skipping) break;
      }
      this.sound(263);
      await this.ticks(40);
      for (const layer of layers) { this.stage.remove(layer); await this.ticks(3); }
      if (this.view.resisted(target.key)) { await this.deflect(target); await this.view.hit(target.key); continue; }
      if (target.party || !target.sprite || !this.view.dies(target.key)) { await this.view.hit(target.key); continue; }
      this.sound(264);
      const blobs = this.dissolve(target);
      if (target.body) target.body.hidden = true;
      this.flash(8, 160, 160, 200, 60);
      const shake: Behaviour = blob => { blob.x += rnd(-.05, .05); blob.y += rnd(-.05, .05); blob.z += rnd(-.05, .05); };
      for (const blob of blobs) blob.behaviours.push(shake);
      await this.ticks(80);
      for (const blob of blobs) {
        blob.behaviours.splice(0);
        blob.dx = rnd(-.3, .3); blob.dz = rnd(-.3, .3);
        blob.life = rndi(96, 180);
        blob.behaviours.push(bounce(rnd(15, 30), rnd(40, 60), rnd(3, 6)), pop(rnd(25, 60), 25));
      }
      await this.view.hit(target.key);
      await this.ticks(180);
    }
  }

  // ——— Class 5, the monsters' spells (COMMAG4.C) ———

  /** C4 spells 1–4: a cloud drifts from the casting monster to the party member. */
  private async cloud(targets: SpellTarget[], graphic: number) {
    const caster = this.view.caster;
    for (const target of targets) {
      const cloud = this.gen(caster.x, caster.y, caster.z, 0, 100, graphic, 'transparent');
      cloud.life = this.toward(cloud, this.centre(target), 3);
      await this.ticks(cloud.life);
      if (this.view.resisted(target.key)) await this.deflect(target);
      await this.view.hit(target.key);
    }
  }

  // ——— Traps going off ———

  async trap(spell: number, key: string, cell: number, removed: boolean) {
    const target = this.view.find(key);
    const marker = this.stage.traps.get(cell);
    if (!target) { if (removed && marker) this.stage.remove(marker); await this.view.hit(key); return; }
    if (spell === 14) await this.thornsStrike(target, cell);
    else if (spell === 97 || spell === 98) await this.trapExplodes(target, cell);
    else if (spell === 99 || spell === 100) await this.mineFires(target, cell);
    else await this.view.hit(key);
    if (removed) { const left = this.stage.traps.get(cell); if (left) this.stage.remove(left); }
  }

  /** Handle_C0_Spell_14_trap: a thorny branch lashes up out of the square. */
  private async thornsStrike(target: SpellTarget, cell: number) {
    const frames = this.view.graphic(44);
    const widest = Math.max(1, ...frames.map(frame => frame.width)), tallest = Math.max(1, ...frames.map(frame => frame.height));
    const victimW = target.party ? 50 : target.right - target.left, victimH = target.party ? 50 : target.top - target.bottom;
    const width = victimW * 80 / widest, height = victimH * 80 / tallest;
    const x = squareX(cell), z = target.floor;
    const OFFSETS = [[0, 1], [0, 3], [7, 3], [16, 3], [25, 3], [26, 3], [27, 3], [29, 3], [29, 3], [29, 3], [27, 3], [13, 3],
      [-2, 3], [-10, 4], [-14, 4], [-7, 4], [0, 4], [3, 4], [0, 2], [0, 2], [0, 0]];
    const branch = this.gen(x, 0, z - .5, 0, 100, frames);
    Object.assign(branch, { width, height, hotY: 100, animated: false });
    const trails = [1, 2, 3].map(index => {
      const copy = this.gen(x, 0, z - .5 + index, 0, 100, frames, 'transluminance');
      Object.assign(copy, { width, height, hotY: 100, animated: false });
      return copy;
    });
    const show = (frame: number, lower: number) => {
      [branch, ...trails].forEach((comob, index) => {
        const f = Math.max(0, frame - index);
        const [ox, oy] = OFFSETS[Math.min(f, OFFSETS.length - 1)];
        comob.frame = Math.min(f, frames.length - 1);
        comob.x = x + ox * width / 100;
        comob.y = oy * height / 100 - lower;
      });
    };
    this.sound(218);
    for (let frame = 0; frame <= 17; frame++) { show(frame, 5); await this.ticks(4); if (this.stage.skipping) break; }
    if (this.view.resisted(target.key)) await this.deflect(target);
    await this.view.hit(target.key);
    this.sound(219);
    for (let frame = 18; frame < frames.length; frame++) { show(frame, 0); await this.ticks(4); if (this.stage.skipping) break; }
    const marker = this.stage.traps.get(cell);
    if (marker) this.stage.remove(marker);
    await this.ticks(10);
    for (const comob of [branch, ...trails]) this.stage.remove(comob);
    await this.ticks(16);
  }

  /** Handle_C3_Spell_7_trap: the lightning trap explodes and throws its victim into the air. */
  private async trapExplodes(target: SpellTarget, cell: number) {
    const at = { x: target.x, y: Math.max(target.bottom, 5), z: target.z };
    const ball = this.gen(at.x, at.y, at.z, 0, 50, 36, 'transluminance');
    const flash = this.gen(at.x, at.y, at.z - .1, 0, 10, 33, 'transluminance');
    for (; ball.width < 200; await this.ticks(1)) { ball.width = ball.height = Math.min(200, ball.width + 5); if (this.stage.skipping) break; }
    this.sound(265);
    flash.width = flash.height = 50;
    for (; flash.width < 100; await this.ticks(1)) { flash.width = flash.height = Math.min(100, flash.width + 15); if (this.stage.skipping) break; }
    const count = this.calc(16, 96);
    for (let index = 0; index < count; index++) {
      const spark = this.gen(at.x, at.y, at.z, rndi(100, 200), 100, SPARK[rndi(0, 2)], 'transluminance');
      spark.frame = rndi(0, spark.frames.length - 1);
      spark.dx = sign() * rnd(.1, 2); spark.dz = sign() * rnd(.1, 2); spark.dy = rnd(3, 6);
      spark.behaviours.push(bounce(rnd(15, 20), rnd(50, 60), rnd(3, 4)));
    }
    const marker = this.stage.traps.get(cell);
    if (marker) this.stage.remove(marker);
    const resisted = this.view.resisted(target.key);
    for (; ball.width > 5; await this.ticks(1)) { ball.width = ball.height = Math.max(5, ball.width - 20); if (this.stage.skipping) break; }
    this.stage.remove(ball);
    if (!resisted) {
      const body = target.party ? undefined : target.body;
      let speed = 30;
      for (let guard = 0; guard < 120; guard++) {
        if (body) {
          body.lift += speed;
          speed -= speed > 0 ? 3 : .25;
          if (body.lift <= 0) { body.lift = 0; }
        }
        flash.width = flash.height = Math.max(5, flash.width - 10);
        await this.ticks(1);
        if (this.stage.skipping || (!body || body.lift === 0) && flash.width <= 5) break;
      }
      if (body) body.lift = 0;
    }
    await this.view.hit(target.key);
    this.stage.remove(flash);
    await this.ticks(24);
  }

  /** Handle_C3_Spell_9_trap: the mine sends a stream of stars up through its victim. */
  private async mineFires(target: SpellTarget, cell: number) {
    const marker = this.stage.traps.get(cell);
    if (this.view.resisted(target.key)) {
      if (marker) this.stage.remove(marker);
      await this.view.hit(target.key);
      return;
    }
    if (marker) marker.mode = 'transluminance';
    const halos = this.bodyHalo(target, 3, 20);
    const stars = this.calc(10, 20);
    const halfWidth = (marker?.source?.width ?? 32) * 1.5 / 2;
    const x = squareX(cell);
    for (let update = 0; update < 96; update++) {
      if (update % 5 === 0) {
        for (const halo of halos) { halo.width += rnd(-2, 2); halo.height += rnd(-2, 2); }
        for (let index = 0; index < stars; index++) {
          const star = this.gen(x + rnd(-halfWidth, halfWidth), rnd(0, 15), target.z + rnd(-2, 2), Math.max(1, Math.round(target.top / 3)),
            rnd(25, 75), pick(STAR), 'transluminance');
          star.dx = rnd(-1.5, 1.5); star.dy = 3;
          const by = rnd(1, 2);
          star.behaviours.push(sizeBy(-by, -by, 2, 2));
        }
      }
      await this.ticks(1);
      if (this.stage.skipping) break;
    }
    for (const halo of halos) halo.life = 1;
    this.sound(206);
    await this.view.hit(target.key);
    await this.ticks(32);
    const left = this.stage.traps.get(cell);
    if (left) this.stage.remove(left);
  }
}
