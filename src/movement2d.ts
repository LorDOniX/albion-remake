/*
 * Party movement on 2D maps, ported from 2D_COLL.C (Make_2D_move, Try_2D_move and friends). A move first turns the
 * party on the spot, then steps, slides along an obstacle or jumps onto a chair. Big guys (the human-scale icon sets)
 * stand on two squares, X and X + 1. Pure functions over the map, shared by the scene and the test campaign.
 */
import { overlayAt, TILE_DIRECTIONS, underlayAt, type World2D } from './tiles.ts';

export const STANDING_STATE = 0;
export const SLEEPING1_STATE = 7;
export const SLEEPING2_STATE = 12;
const SITTING_NL_STATE = 1, SITTING_NR_STATE = 2, SITTING_E_STATE = 3, SITTING_SL_STATE = 4, SITTING_SR_STATE = 5;
const SITTING_W_STATE = 6;
const SEATED = new Set([SITTING_NL_STATE, SITTING_NR_STATE, SITTING_E_STATE, SITTING_SL_STATE, SITTING_SR_STATE,
  SITTING_W_STATE, SLEEPING1_STATE, SLEEPING2_STATE]);

export interface PartyPathSample { x: number; z: number; yaw: number; state: number }

/** 2D_PATH.C Party_path circular buffer: discrete 1-pixel trail so followers trace sharp corners faithfully. */
export class PartyPathRing {
  readonly capacity: number;
  private entries: PartyPathSample[];
  private head = 0;
  private count = 0;

  constructor(capacity = 512) {
    this.capacity = capacity;
    this.entries = new Array<PartyPathSample>(capacity);
  }

  reset(sample: PartyPathSample) {
    this.head = 0;
    this.count = 1;
    this.entries[0] = { ...sample };
  }

  push(sample: PartyPathSample) {
    if (!this.count) { this.reset(sample); return; }
    const last = this.entries[this.head];
    if (last.x === sample.x && last.z === sample.z && last.yaw === sample.yaw && last.state === sample.state) return;
    this.head = (this.head + 1) % this.capacity;
    this.entries[this.head] = { ...sample };
    if (this.count < this.capacity) this.count++;
  }

  /** Appends intermediate 1-pixel samples between the previous head and `target` along the leader's path. */
  recordMove(target: PartyPathSample, pixelsPerTile = 16) {
    if (!this.count) { this.reset(target); return; }
    const last = this.entries[this.head];
    const distPx = Math.hypot(target.x - last.x, target.z - last.z) * pixelsPerTile;
    const steps = Math.max(1, Math.round(distPx));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.push({
        x: last.x + (target.x - last.x) * t,
        z: last.z + (target.z - last.z) * t,
        yaw: target.yaw,
        state: i === steps ? target.state : STANDING_STATE,
      });
    }
  }

  /** Reads the sample `pixelsBehind` entries behind the leader (clamped to recorded history). */
  at(pixelsBehind: number): PartyPathSample {
    const clamped = Math.max(0, Math.min(this.count - 1, Math.round(pixelsBehind)));
    const idx = (this.head - clamped + this.capacity) % this.capacity;
    return this.entries[idx];
  }
}
const NORTH = 0, EAST = 1, SOUTH = 2, WEST = 3;
const EAST8 = 2, WEST8 = 6;
const UNDERLAY_PRIORITY = 1 << 1;
const ICON_HEIGHT = 0x60, ICON_HEIGHT_B = 5;
const BLOCKED_DIRECTIONS_B = 7;
const BLOCKED_TRAVELMODES_B = 11;
const STATE = 0x07800000, STATE_B = 23;
// Eight directions clockwise from north; Directions[dY + 1][dX + 1], 8 = no movement.
export const OFFSETS8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]] as const;
export const MOVE_DIRECTIONS = [[7, 0, 1], [6, 8, 2], [5, 4, 3]];
const DIRECTION_PAIRS = [[NORTH, NORTH], [NORTH, EAST], [EAST, EAST], [SOUTH, EAST], [SOUTH, SOUTH], [SOUTH, WEST],
  [WEST, WEST], [NORTH, WEST]];
const TARGET_VIEWS = [NORTH, NORTH, EAST, SOUTH, SOUTH, SOUTH, WEST, NORTH];

/** Movement_2D of the party: position of the left foot, view direction, state and the last slides. */
export interface Move2D {
  x: number;
  y: number;
  view: number;
  state: number;
  slide?: number;
  reverseSlide?: number;
}

/** The result of Make_2D_move: the new position after the step, the animated part of it and whether it succeeded. */
export interface Moved2D extends Move2D {
  dx: number;
  dy: number;
  success: boolean;
}

interface Work extends Move2D {
  direction: number;
  dx: number;
  dy: number;
  slid: boolean;
  dontSuck: boolean;
}

interface Context {
  world: World2D;
  big: boolean;
  npcAt: (x: number, y: number) => boolean;
}

/** Big_guy_list in 2D_MAP.C: icon sets 1, 2 and 4 use small figures, the others big ones. */
// NPCS.C Get_target_VD: the view direction towards a square, by the sign of dY and dX (NORTH, EAST, SOUTH, WEST).
const TURN_VIEW_DIRECTIONS = [
  [[0, 0, 0], [3, 0, 1], [2, 2, 2]], // |dX| <= |dY|
  [[3, 0, 1], [3, 0, 1], [3, 2, 1]], // |dX| > |dY|
];

/** NPCS.C Get_target_VD: the next view direction when turning towards a square; a half turn goes through a side. */
export function targetView(fromX: number, fromY: number, toX: number, toY: number, view: number) {
  const dx = toX - fromX, dy = toY - fromY;
  let target = TURN_VIEW_DIRECTIONS[Math.abs(dx) <= Math.abs(dy) ? 0 : 1][Math.sign(dy) + 1][Math.sign(dx) + 1];
  if (target !== view && Math.abs(target - view) === 2) {
    if (target === 0 || target === 2) target = dx > 0 ? 1 : 3;
    else target = dy > 0 ? 2 : 0;
  }
  return target;
}

export function bigGuy(world: World2D) {
  return ![1, 2, 4].includes(world.map.layoutId);
}

/** 2D_MAP.C / NPCS.C: the sitting/sleeping state of a 2D map square (bits 23–26 of Get_location_status). */
export function tileState2D(world: World2D, x: number, y: number) {
  return stateAt({ world, big: bigGuy(world), npcAt: () => false }, x, y);
}

/** 2D_COLL.C Movement_check_2D for wandering/chasing NPCs: big guys need both (x, y) and (x + 1, y) open,
 *  plus no wall between them when moving vertically, and neither foot may step onto a seat. */
export function canNpcStep2D(world: World2D, fx: number, fy: number, tx: number, ty: number) {
  const dx = tx - fx, dy = ty - fy;
  if (!dx && !dy) return true;
  const c: Context = { world, big: bigGuy(world), npcAt: () => false };
  if (!c.big) return doCheck(c, fx, fy, dx, dy);
  if (!doCheck(c, fx, fy, dx, dy) || !doCheck(c, fx + 1, fy, dx, dy)) return false;
  return !dy || extraVertical(c, tx, ty);
}

/** Make_2D_move for the party on a 2D map; `npcAt` tells where NPCs stand (Check_2D_NPC_collision). */
export function tryMove2D(world: World2D, move: Move2D, direction: number, npcAt: (x: number, y: number) => boolean): Moved2D {
  const work: Work = { ...move, direction, dx: 0, dy: 0, slid: false, dontSuck: false };
  const success = tryMove({ world, big: bigGuy(world), npcAt }, work);
  const { x, y, view, state, slide, reverseSlide, dx, dy } = work;
  return { x: x + dx, y: y + dy, view, state, slide, reverseSlide, dx, dy, success };
}

/** Get_location_status: the overlay's flags unless the underlay has priority, nothing outside the map. */
function status({ world }: Context, x: number, y: number) {
  const { map, tiles } = world;
  if (x < 1 || x > map.width || y < 1 || y > map.height) return 0;
  const offset = ((y - 1) * map.width + x - 1) * 3;
  const under = underlayAt(map.cells, offset), over = overlayAt(map.cells, offset);
  const overStatus = over > 1 ? tiles.get(over)?.flags ?? 0 : 0;
  if (over > 1 && !(overStatus & UNDERLAY_PRIORITY)) return overStatus;
  return under > 1 ? tiles.get(under)?.flags ?? 0 : 0;
}

const stateAt = (c: Context, x: number, y: number) => (status(c, x, y) & STATE) >>> STATE_B;
const blocked = (value: number, direction4: number) => Boolean(value & (1 << (BLOCKED_DIRECTIONS_B + direction4)));

function tryMove(c: Context, m: Work): boolean {
  m.slid = false;
  const current = m.view * 2;
  if (m.slide !== undefined) m.reverseSlide = (m.slide + 2) & 3;
  let difference = Math.abs(m.direction - current);
  let sign = m.direction >= current ? 1 : -1;
  if (difference > 4) {
    difference = 8 - difference;
    sign = -sign;
  }
  let target: number | undefined;
  // An orthogonal move at 90 degrees turns the party; more than 90 degrees needs a turn in between.
  if (difference === 2 && !(m.direction & 1)) target = TARGET_VIEWS[m.direction];
  if (difference > 2) target = TARGET_VIEWS[(current + sign * Math.floor((difference + 1) / 2)) & 7];
  if (target !== undefined) {
    m.slide = m.reverseSlide = undefined;
    if (m.state === STANDING_STATE) {
      m.view = target;
      m.dx = m.dy = 0;
      return true;
    }
    m.view = TARGET_VIEWS[m.direction];
  }
  let result = c.big ? tryBig(c, m) : trySmall(c, m);
  if (!result) m.dx = m.dy = 0;
  if ((m.dx || m.dy) && !m.dontSuck) result = suckingChairs(c, m);
  if (!m.slid) {
    m.slide = undefined;
    if (m.dx || m.dy) m.reverseSlide = undefined;
  }
  return result;
}

/** Try_big_guy_2D_move: both feet must fit; the second foot is the square to the right. */
function tryBig(c: Context, m: Work) {
  const { x, y, view } = m;
  const [dx, dy] = OFFSETS8[m.direction];
  const go = () => { m.dx = dx; m.dy = dy; return true; };
  if (m.direction & 1) {
    const corrX = dx < 0 ? 1 : 0;
    const offsets = [[0, 1], [1, 1], [2, 1], [2, 0]];
    let q = 0;
    offsets.forEach(([ox, oy], i) => {
      const tx = ox * dx + corrX, ty = oy * dy;
      if (!doCheck(c, x, y, tx, ty) || ((i === 1 || i === 2) && c.npcAt(x + tx, y + ty))) q |= 1 << i;
    });
    const vertical = () => extraVertical(c, x + dx, y + dy);
    switch (q) {
      case 0: return vertical() ? go() : false;
      case 10: case 11: case 13: case 14: case 15: return false;
      case 9:
        if (vertical() && (dy < 0
          ? highCheck(c, x + 2 * dx + corrX, y) && lowCheck(c, x + corrX, y - 1, dx, dy)
          : highCheck(c, x + corrX, y + 1) && lowCheck(c, x + 2 * dx + corrX, y, dx, dy))) return go();
        return false;
      case 8:
        if (vertical() && (dy < 0 ? highCheck(c, x + 2 * dx + corrX, y) : lowCheck(c, x + 2 * dx + corrX, y, dx, dy))) {
          return go();
        }
        return trySlide(c, m, dy < 0 ? NORTH : SOUTH);
      case 1:
        if (vertical() && (dy < 0 ? lowCheck(c, x + corrX, y - 1, dx, dy) : highCheck(c, x + corrX, y + 1))) return go();
        return trySlide(c, m, dx < 0 ? WEST : EAST);
      case 2: case 3: case 5: case 6: case 7: return trySlide(c, m, dx < 0 ? WEST : EAST);
      case 12: return trySlide(c, m, dy < 0 ? NORTH : SOUTH);
      case 4: return slidePerpendicular(m, view);
    }
    return true;
  }
  if (view & 1) {
    const corrX = dx > 0 ? 1 : 0;
    let q = 0;
    for (let i = 0; i < 3; i++) {
      if (!doCheck(c, x + corrX, y, dx, i - 1) || (i === 1 && c.npcAt(x + corrX + dx, y + i - 1))) q |= 1 << i;
    }
    switch (q) {
      case 0: case 1: case 4: case 5: return go();
      case 7: return false;
      case 2: case 6: return tryDoubleSlide(c, m, NORTH);
      case 3: return tryDoubleSlide(c, m, SOUTH);
    }
    return true;
  }
  let q = 0;
  for (let i = 0; i < 4; i++) {
    if (!doCheck(c, x, y, i - 1, dy) || !doCheck(c, x + 1, y, i - 2, dy) || (i === 1 && c.npcAt(x + i - 1, y + dy))) {
      q |= 1 << i;
    }
  }
  const vertical = () => extraVertical(c, x + dx, y + dy);
  switch (q) {
    case 0: case 9:
      if (vertical()) return go();
      if (m.slide === EAST) return tryDoubleSlide(c, m, EAST);
      if (m.slide === WEST) return tryDoubleSlide(c, m, WEST);
      return tryDoubleSlide(c, m, x < c.world.map.width / 2 ? WEST : EAST);
    case 1: return vertical() ? go() : tryDoubleSlide(c, m, EAST);
    case 8: return vertical() ? go() : tryDoubleSlide(c, m, WEST);
    case 5: case 6: case 10: case 11: case 13: case 15: return false;
    case 2: case 3: case 7: return tryDoubleSlide(c, m, EAST);
    case 4: case 12: case 14: return tryDoubleSlide(c, m, WEST);
  }
  return true;
}

/** Try_small_guy_2D_move: a diagonal checks both neighbours, a straight move the three squares ahead. */
function trySmall(c: Context, m: Work) {
  const { x, y, view } = m;
  const [dx, dy] = OFFSETS8[m.direction];
  const go = () => { m.dx = dx; m.dy = dy; return true; };
  if (m.direction & 1) {
    let q = 0;
    [[0, 1], [1, 1], [1, 0]].forEach(([ox, oy], i) => {
      if (!doCheck(c, x, y, ox * dx, oy * dy) || (i === 1 && c.npcAt(x + ox * dx, y + oy * dy))) q |= 1 << i;
    });
    switch (q) {
      case 0: return go();
      case 5: case 7: return false;
      case 1: case 3: slide(m, dx < 0 ? WEST : EAST); return true;
      case 4: case 6: slide(m, dy < 0 ? NORTH : SOUTH); return true;
      case 2: return slidePerpendicular(m, view);
    }
    return true;
  }
  const horizontal = Boolean(view & 1);
  let q = 0;
  for (let i = 0; i < 3; i++) {
    const [ox, oy] = horizontal ? [dx, i - 1] : [i - 1, dy];
    if (!doCheck(c, x, y, ox, oy) || (i === 1 && c.npcAt(x + ox, y + oy))) q |= 1 << i;
  }
  switch (q) {
    case 0: case 1: case 4: case 5: return go();
    case 7: return false;
    case 3: return tryDoubleSlide(c, m, horizontal ? SOUTH : EAST);
    case 2: case 6: return tryDoubleSlide(c, m, horizontal ? NORTH : WEST);
  }
  return true;
}

/** Slide perpendicular to the view direction, or along it when that would slide straight back. */
function slidePerpendicular(m: Work, view: number) {
  const perpendicular = ((m.direction - (view * 2 - m.direction)) & 7) / 2;
  slide(m, m.reverseSlide === perpendicular ? view : perpendicular);
  return true;
}

function tryDoubleSlide(c: Context, m: Work, direction4: number) {
  let result = m.reverseSlide !== direction4 && trySlide(c, m, direction4);
  const opposite = (direction4 + 2) & 3;
  if (!result && m.reverseSlide !== opposite) result = trySlide(c, m, opposite);
  return result;
}

function trySlide(c: Context, m: Work, direction4: number) {
  const [dx, dy] = TILE_DIRECTIONS[direction4];
  const result = doubleMovementCheck(c, m.x, m.y, dx, dy);
  if (result) slide(m, direction4);
  return result;
}

/** Slide_2D: sliding the same way twice turns the party that way. */
function slide(m: Work, direction4: number) {
  if (m.slide === direction4) m.view = direction4;
  [m.dx, m.dy] = TILE_DIRECTIONS[direction4];
  m.slid = true;
  m.slide = direction4;
}

function doubleMovementCheck(c: Context, x: number, y: number, dx: number, dy: number) {
  if ((dx || dy) && c.npcAt(x + dx, y + dy)) return false;
  if (!c.big) return doCheck(c, x, y, dx, dy);
  if (!doCheck(c, x, y, dx, dy) || !doCheck(c, x + 1, y, dx, dy)) return false;
  return !dy || extraVertical(c, x + dx, y + dy);
}

/** Extra_vertical_movement_check_2D: no wall between the two squares a big guy lands on. */
function extraVertical(c: Context, x: number, y: number) {
  return !c.big || !(blocked(status(c, x, y), EAST) || blocked(status(c, x + 1, y), WEST));
}

/** Do_check_2D for the party: leave and enter across open edges onto walkable ground that is no seat. */
function doCheck(c: Context, x: number, y: number, dx: number, dy: number) {
  if (!dx && !dy) return true;
  const toX = x + dx, toY = y + dy;
  const { width, height } = c.world.map;
  if (toX < 1 || toX > width || toY < 1 || toY > height) return false;
  const direction = MOVE_DIRECTIONS[Math.sign(dy) + 1][Math.sign(dx) + 1];
  const pair = (value: number, direction8: number) => DIRECTION_PAIRS[direction8].every(d => blocked(value, d));
  if (pair(status(c, x, y), direction)) return false;
  const target = status(c, toX, toY);
  if (SEATED.has((target & STATE) >>> STATE_B)) return false;
  if (pair(target, (direction + 4) & 7)) return false;
  return !(target & (1 << BLOCKED_TRAVELMODES_B));
}

function iconHeight(c: Context, id: number) {
  return id > 1 ? ((c.world.tiles.get(id)?.flags ?? 0) & ICON_HEIGHT) >> ICON_HEIGHT_B : 0;
}

/** Special_2D_high_check: a raised icon the party can pass behind. */
function highCheck(c: Context, x: number, y: number) {
  const { map } = c.world;
  if (x < 1 || x > map.width || y < 1 || y > map.height) return false;
  const offset = ((y - 1) * map.width + x - 1) * 3;
  return Boolean(iconHeight(c, underlayAt(map.cells, offset)) || iconHeight(c, overlayAt(map.cells, offset)));
}

/** Special_2D_low_check: a low overlay whose bottom corner pixel on the passing side is transparent. */
function lowCheck(c: Context, x: number, y: number, dx: number, dy: number) {
  const { map, tiles } = c.world;
  if (x < 1 || x > map.width || y < 1 || y > map.height) return false;
  const offset = ((y - 1) * map.width + x - 1) * 3;
  const under = underlayAt(map.cells, offset), over = overlayAt(map.cells, offset);
  if (over < 2) return false;
  if (iconHeight(c, under) > 1 || iconHeight(c, over) > 1) return false;
  const corner = tiles.get(over)?.bottom;
  const right = dy < 0 ? dx >= 0 : dx < 0;
  return !corner?.[right ? 1 : 0];
}

/** Sucking_chairs_2D: a big guy stepping next to a seat sits down on it, and gets up again sideways. */
function suckingChairs(c: Context, m: Work) {
  let { dx, dy } = m;
  if (!dx && !dy) return true;
  const x = m.x + dx, y = m.y + dy;
  let left = STANDING_STATE, right = STANDING_STATE, result = true;
  if (c.big) {
    const current = m.state;
    left = stateAt(c, x, y);
    right = stateAt(c, x + 1, y);
    const jumpOff = () => {
      const extra: Work = { ...m, x, y, dontSuck: true, direction: dx < 0 ? WEST8 : EAST8, dx: 0, dy: 0 };
      if (tryMove(c, extra)) {
        m.x = x + extra.dx;
        m.y = y + extra.dy;
        left = right = STANDING_STATE;
      } else result = false;
      dx = dy = 0;
    };
    if ((current === SITTING_W_STATE || current === SITTING_E_STATE) && left === STANDING_STATE) jumpOff();
    if (left === SITTING_E_STATE || left === SITTING_W_STATE) {
      m.x = x;
      m.y = y;
      dx = dy = 0;
    }
    if (right === SITTING_E_STATE || right === SITTING_W_STATE) {
      m.x = x + 1;
      m.y = y;
      dx = dy = 0;
      left = right;
    }
    if (left === SITTING_NL_STATE || right === SITTING_NR_STATE || left === SITTING_SL_STATE || right === SITTING_SR_STATE) {
      m.x = x;
      m.y = y;
      dx = dy = 0;
    } else {
      if ([SITTING_NL_STATE, SITTING_NR_STATE, SITTING_SL_STATE, SITTING_SR_STATE].includes(current)
          && (left === STANDING_STATE || right === STANDING_STATE)) jumpOff();
      if ((dx > 0 || dy) && (right === SITTING_NL_STATE || right === SITTING_SL_STATE)) {
        m.x = x + 1;
        m.y = y;
        dx = dy = 0;
        left = right;
        right++;
      }
      if ((dx < 0 || dy) && (left === SITTING_NR_STATE || left === SITTING_SR_STATE)) {
        m.x = x - 1;
        m.y = y;
        dx = dy = 0;
        right = left;
        left--;
      }
    }
  }
  m.state = left;
  m.dx = dx;
  m.dy = dy;
  return result;
}
