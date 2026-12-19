import { Binary, decodeCzech, type Installation } from './assets.ts';
import type { LocatedEffect, LocatedSounds } from './audio.ts';
import type { Spawn } from './events.ts';
import { tr } from './lang.ts';
import { TICK_MS, TICK_MS_2D_BIG } from './party.ts';
import type { EventProgress } from './state.ts';

const PATH_LENGTH = 1152;

export interface MapNpc {
  slot: number;
  id: number;
  event: number;
  graphic: number;
  type: number;
  simple: boolean;
  activates: boolean;
  movement: number;
  travelMode: number;
  soundSet?: number;
  triggers: number;
  path: Uint8Array;
}

export function readNpcSlots(reader: Binary, flags: number) {
  const count = flags & 0x4000 ? 96 : 32;
  const modern = Boolean(flags & 0x2000);
  return Array.from({ length: count }, (_, slot): MapNpc => {
    const id = reader.u8();
    const soundOrTravelMode = reader.u8();
    const event = reader.u16();
    const graphic = reader.u16();
    const data = reader.u16();
    const triggers = reader.u16();
    return {
      slot, id, event, graphic, triggers, type: data & (modern ? 7 : 3),
      simple: Boolean(data & 0x10), activates: modern && Boolean(data & 8),
      movement: modern ? data >> 8 & 255 : data >> 2 & 3,
      travelMode: modern ? Number(Boolean(data & 0x40)) : soundOrTravelMode,
      soundSet: modern ? soundOrTravelMode : 0,
      path: new Uint8Array(),
    };
  }).filter(npc => npc.id !== 0);
}

export function readNpcPaths(reader: Binary, end: number, npcs: MapNpc[]) {
  for (const npc of npcs) {
    const size = npc.movement === 0 || npc.movement === 4 ? PATH_LENGTH * 2 : 2;
    if (reader.offset + size > end) reader.fail('chybí souřadnice NPC');
    npc.path = reader.bytes(size);
  }
}

export function npcKey(mapId: number, slot: number) { return `${mapId}:${slot}`; }

// NPCS.H movement types.
export const ABS_PATH_MOVEMENT = 0;
export const RANDOM_MOVEMENT = 1;
// NPCS.C Choose_next_random_NPC_path: course changes in eighths of a turn, mostly small ones.
const COURSE_CHANGES = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 5, 5, 6, 6, 6, 7, 7, 7];
const COMPASS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
type Wanderer = { slot: number; x: number; y: number; fromX: number; fromY: number; direction: number; left: number;
  steppedAt: number; stepMs: number; chase?: ChaseState };
// NPCS.H NPC_CHASE_STATE_T: a chasing NPC waits until it first sees the party, hunts it, steps aside twice when blocked,
// backs off when frustrated and wanders once it loses sight.
type ChaseState = 'waiting' | 'hunting' | 'wandering' | 'evading1' | 'evading2' | 'frustrated';

export const CHASING_MOVEMENT = 3;
export const REL_PATH_MOVEMENT = 4;
// NPCS.C speeds of free-moving 3D NPCs in 3D units per original tick, applied as speed × ticks / 5.
// In MAIN.EXE v1.38 both normal (0x3fabe, 0x41f94) and chasing (0x41d03) use 30 (0x1e); 051195/NPCS.C had 42.
const NORMAL_3D_NPC_SPEED = 30;
const CHASING_3D_NPC_SPEED = 30;
// MAIN.EXE 0x109e1 (AIL_set_timer_frequency 60 Hz) and 0x89834 (PIT divisor 0x4DAE = 19886 -> 60.001 Hz).
export const ORIGINAL_TICKS_PER_SECOND = 60;
// CONTROL.C default Update_duration / 2D MIN_2D_DISPLAY_TICKS: 3 ticks at 60 Hz = 50 ms per frame.
const FRAME_TICKS = 3;
const FRAME_MS = FRAME_TICKS * 1000 / ORIGINAL_TICKS_PER_SECOND;
// NPCS.H MONSTER_DELAY_TIME: clock steps monsters stand still after a fight.
export const MONSTER_DELAY_STEPS = 15;
export const MONSTER_NPC = 2, OBJECT_NPC = 3;
// NPCS.H chase states.
const WAITING = 0, HUNTING = 1, WANDERING = 2, EVADING_1 = 3, EVADING_2 = 4, FRUSTRATED = 5;
type Mover = { npc: MapNpc; key: string; x: number; y: number; dx: number; dy: number;
  state: number; length: number; direction: number; speed: number };

/** What free 3D movement needs from the map, in NPC coordinates where the tile is round(x). */
export interface Motion3D {
  squareSize: number;
  canStand(x: number, y: number, travelMode: number): boolean;
  /** Whether the party can be seen from this tile (NPCS.C Check_line_of_sight). */
  sees(x: number, y: number): boolean;
  party(): { x: number; y: number };
}

export class NpcClock {
  elapsed = 0;
  private last?: number;
  private positions = new Map<number, string>();
  private wanderers = new Map<number, Wanderer>();
  private movers = new Map<number, Mover>();
  // NPCS.C REL_PATH_MOVEMENT: when each relative path started, from the moment the NPC is switched on.
  private pathStarts = new Map<number, number>();
  // Anchor ABS_PATH_MOVEMENT to Current_step without double-counting hour ticks against elapsed time.
  private absAnchor?: { step: number; elapsed: number };
  private lastGameStep?: number;
  private movedAt = 0;
  private heldUntil = 0;
  private watching = false;
  // Duration of one Current_step (GAMETIME.C): 2666.7 ms in 3D, 400 ms on big-guy 2D maps, 800 ms on small-guy 2D maps.
  stepMs?: number;
  // NPCS.C Turn_towards_NPC: the view direction a standing 2D NPC turned to, kept until it leaves that square.
  private facings = new Map<number, { x: number; y: number; yaw: number }>();
  // NPCSOUND.C: chasing NPCs that just spotted the party (for one-shot Discover sound effects).
  private discoveries = new Set<number>();
  get monsterWatching() { return this.watching; }

  takeDiscoveries() {
    if (!this.discoveries.size) return [];
    const slots = [...this.discoveries];
    this.discoveries.clear();
    return slots;
  }

  isHunting(slot: number) {
    const mover = this.movers.get(slot);
    if (mover) return mover.state !== WAITING && mover.state !== WANDERING;
    const wanderer = this.wanderers.get(slot);
    return Boolean(wanderer?.chase && wanderer.chase !== 'waiting' && wanderer.chase !== 'wandering');
  }

  /** NPCS.C: chasing monsters and objects see the party in cities/interiors, or within 10 tiles elsewhere. */
  seesParty2D(map: { id: number; flags: number; npcs: MapNpc[] }, party: Pick<Spawn, 'x' | 'y'>) {
    const type = (map.flags >> 2) & 3;
    return map.npcs.some(npc => {
      if (npc.movement !== CHASING_MOVEMENT || (npc.type !== MONSTER_NPC && npc.type !== OBJECT_NPC)) return false;
      const at = this.position(map.id, npc);
      return Boolean(at && (type === 0 || type === 3 || Math.floor(Math.hypot(at.x - party.x, at.y - party.y)) <= 10));
    });
  }
  /** Random and chasing movement of 3D NPCs (NPCS.C Do_random_NPC_3D, Do_chasing_NPC_3D). */
  motion3D?: Motion3D;
  /** 2D chasing: where the party stands and whether an NPC on a square sees it (NPCS.C Check_line_of_sight). */
  chase2D?: { party(): { x: number; y: number }; sees(x: number, y: number): boolean };
  /** Whether a wandering NPC may move from one tile to a neighbouring one (walls, party, other NPCs). */
  walkable?: (x: number, y: number, toX: number, toY: number, chasing?: boolean, slot?: number) => boolean;
  constructor(private progress: () => Pick<EventProgress, 'hour' | 'clockStep' | 'disabledNpcs' | 'npcPoses'>,
    private random = Math.random) {}

  private clockStepMs() {
    return this.stepMs ?? (this.motion3D ? TICK_MS : TICK_MS_2D_BIG);
  }

  private wandererPeriod(_npc: Wanderer) {
    // NPCS.C Handle_2D_NPCs: random and chasing 2D NPCs both step once per Current_step (400 ms big, 800 ms small),
    // gliding over Current_substep / SUBSTEPS_PER_STEP; only scripted locked NPCs move at party speed (16 / _2D_scale).
    return this.clockStepMs();
  }

  tick(time: number, paused: boolean) {
    if (!paused && this.last !== undefined) this.elapsed += Math.min(100, time - this.last);
    this.last = time;
    for (const npc of this.wanderers.values()) {
      while (this.elapsed - npc.steppedAt >= npc.stepMs) {
        npc.steppedAt += npc.stepMs;
        if (npc.chase) this.chaseStep(npc);
        else this.wander(npc);
        npc.stepMs = this.wandererPeriod(npc);
      }
    }
    while (this.elapsed - this.movedAt >= FRAME_MS) {
      this.movedAt += FRAME_MS;
      this.watching = false;
      for (const mover of this.movers.values()) this.move3D(mover);
    }
  }

  /** COMBAT.C: monsters stand still for a while after a fight. */
  holdMonsters(ms: number) { this.heldUntil = this.elapsed + ms; }

  reset() {
    this.elapsed = 0;
    this.last = undefined;
    this.positions.clear();
    this.wanderers.clear();
    this.pathStarts.clear();
    this.absAnchor = undefined;
    this.lastGameStep = undefined;
    this.movedAt = 0;
    this.heldUntil = 0;
    this.watching = false;
    this.movers.clear();
    this.facings.clear();
    this.discoveries.clear();
  }

  /** NPCS.C Turn_towards_NPC: a standing NPC looks this way until it walks off its square. */
  face(slot: number, x: number, y: number, yaw: number) {
    this.facings.set(slot, { x, y, yaw });
  }

  private move3D(mover: Mover) {
    if (!this.motion3D || this.progress().disabledNpcs?.has(mover.key)) return;
    if (mover.npc.movement === CHASING_MOVEMENT) this.chase(mover);
    else this.roam(mover);
  }

  /** NPCS.C Handle_non_path_NPC_3D: one frame along the movement vector, sliding along walls. */
  private step(mover: Mover) {
    const { squareSize, canStand } = this.motion3D!;
    const speed = mover.speed * FRAME_TICKS / 5;
    let { dx, dy } = mover;
    const length = Math.hypot(dx, dy);
    if (length > speed) {
      dx = dx * speed / length;
      dy = dy * speed / length;
    }
    const x = mover.x + dx / squareSize, y = mover.y + dy / squareSize;
    const { travelMode } = mover.npc;
    if (!length) dx = dy = 0;
    else if (canStand(x, y, travelMode)) Object.assign(mover, { x, y });
    else if (dx && canStand(x, mover.y, travelMode)) Object.assign(mover, { x, dy: dy = 0 });
    else if (dy && canStand(mover.x, y, travelMode)) Object.assign(mover, { y, dx: dx = 0 });
    else dx = dy = 0;
    mover.dx = dx;
    mover.dy = dy;
  }

  /** NPCS.C Do_random_NPC_3D: straight on, turning 70–110° when blocked or after 200 frames. */
  private roam(mover: Mover) {
    this.step(mover);
    if ((!mover.dx && !mover.dy) || !mover.length) {
      const delta = 70 + Math.floor(this.random() * 40);
      mover.direction = (mover.direction + (Math.floor(this.random() * 4) >= 2 ? delta : 360 - delta)) % 360;
      mover.dx = 100 * Math.cos(mover.direction * Math.PI / 180);
      mover.dy = 100 * Math.sin(mover.direction * Math.PI / 180);
      mover.length = 200;
    }
    mover.length--;
  }

  /** NPCS.C Do_chasing_NPC_3D: hunt the party in sight, step aside when stuck, roam once it is lost. */
  private chase(mover: Mover) {
    const { squareSize, sees, party } = this.motion3D!;
    const held = this.elapsed < this.heldUntil;
    if (!sees(Math.round(mover.x), Math.round(mover.y))) {
      if (mover.state === WAITING) return;
      if (mover.state !== WANDERING) Object.assign(mover, { state: WANDERING, length: 0, speed: NORMAL_3D_NPC_SPEED });
      if (!held) this.roam(mover);
      return;
    }
    // NPCS.C Do_chasing_NPC_3D: the eye lights when a chasing monster or object sees the party.
    if (mover.npc.type === MONSTER_NPC || mover.npc.type === OBJECT_NPC) this.watching = true;
    if (mover.state === WAITING || mover.state === WANDERING) {
      mover.state = HUNTING;
      this.discoveries.add(mover.npc.slot);
    }
    mover.speed = CHASING_3D_NPC_SPEED;
    if (held) return;
    const target = party();
    let dx = (target.x - mover.x) * squareSize, dy = (target.y - mover.y) * squareSize;
    if (mover.state === EVADING_1 || mover.state === EVADING_2 || mover.state === FRUSTRATED) {
      if (!mover.length) mover.state = HUNTING;
      else if (mover.state === EVADING_1) [dx, dy] = [-dy, dx];
      else if (mover.state === EVADING_2) [dx, dy] = [dy, -dx];
      else [dx, dy] = [-dx, -dy];
    } else if (mover.state !== HUNTING) dx = dy = 0;
    Object.assign(mover, { dx, dy });
    this.step(mover);
    if (mover.dx || mover.dy) mover.state = HUNTING;
    else if (mover.state === HUNTING) Object.assign(mover, { state: EVADING_1, length: 25 });
    else if (mover.state === EVADING_1) Object.assign(mover, { state: EVADING_2, length: 25 });
    else if (mover.state === EVADING_2) Object.assign(mover, { state: FRUSTRATED, length: 25 });
  }

  /** NPCS.C Do_chasing_NPC_2D and Try_chasing_NPC_2D_move: one step a tick towards the party while it is in sight. */
  private chaseStep(npc: Wanderer) {
    const sight = this.chase2D;
    if (!sight) return this.wander(npc);
    npc.fromX = npc.x;
    npc.fromY = npc.y;
    const held = this.elapsed < this.heldUntil;
    if (!sight.sees(npc.x, npc.y)) {
      if (npc.chase === 'waiting') return;
      if (npc.chase !== 'wandering') { npc.chase = 'wandering'; npc.left = 0; }
      if (!held) this.wander(npc);
      return;
    }
    if (npc.chase === 'waiting' || npc.chase === 'wandering') {
      npc.chase = 'hunting';
      this.discoveries.add(npc.slot);
    }
    if (held) return;
    const party = sight.party();
    let dx = party.x - npc.x, dy = party.y - npc.y;
    // The step-aside counters only run down in Do_random_NPC_2D, so a blocked hunter keeps evading until it moves.
    switch (npc.chase) {
      case 'evading1': if (npc.left) [dx, dy] = [-dy, dx]; else npc.chase = 'hunting'; break;
      case 'evading2': if (npc.left) [dx, dy] = [dy, -dx]; else npc.chase = 'hunting'; break;
      case 'frustrated': if (npc.left) [dx, dy] = [-dx, -dy]; else npc.chase = 'hunting'; break;
    }
    const sdx = Math.sign(dx), sdy = Math.sign(dy);
    const tryStep = (x: number, y: number) => {
      if (!this.walkable?.(npc.x, npc.y, x, y, true, npc.slot)) return false;
      npc.x = x;
      npc.y = y;
      npc.chase = 'hunting';
      return true;
    };
    // NPCS.C Try_chasing_NPC_2D_move calls Try_2D_move, which slides along an open axis when a diagonal is blocked.
    const moved = (sdx || sdy) && (
      tryStep(npc.x + sdx, npc.y + sdy)
      || (sdx !== 0 && sdy !== 0 && (tryStep(npc.x + sdx, npc.y) || tryStep(npc.x, npc.y + sdy)))
    );
    if (!moved) {
      if (npc.chase === 'hunting') { npc.chase = 'evading1'; npc.left = 16; }
      else if (npc.chase === 'evading1') { npc.chase = 'evading2'; npc.left = 16; }
      else if (npc.chase === 'evading2') { npc.chase = 'frustrated'; npc.left = 32; }
    }
  }

  /** NPCS.C Do_random_NPC_2D: keep the course for a few tiles, then turn at random; blocked moves pick a new course. */
  private wander(npc: Wanderer) {
    npc.fromX = npc.x;
    npc.fromY = npc.y;
    const tryMove = () => {
      const [dx, dy] = COMPASS[npc.direction];
      const x = npc.x + dx, y = npc.y + dy;
      if (!this.walkable?.(npc.x, npc.y, x, y, false, npc.slot)) return false;
      npc.x = x;
      npc.y = y;
      return true;
    };
    if (!npc.left || !tryMove()) {
      npc.direction = (npc.direction + COURSE_CHANGES[Math.floor(this.random() * COURSE_CHANGES.length)]) % 8;
      npc.left = 1 + Math.floor(this.random() * 7);
      tryMove();
    }
    npc.left--;
  }

  position(mapId: number, npc: MapNpc) {
    const p = this.place(mapId, npc);
    const facing = this.facings.get(npc.slot);
    if (!p || !facing) return p;
    if (p.walking || Math.round(p.x) !== facing.x || Math.round(p.y) !== facing.y) {
      this.facings.delete(npc.slot);
      return p;
    }
    return { ...p, yaw: facing.yaw };
  }

  private place(mapId: number, npc: MapNpc) {
    const { hour, clockStep, disabledNpcs, npcPoses } = this.progress();
    const key = npcKey(mapId, npc.slot);
    if (disabledNpcs?.has(key)) {
      this.pathStarts.delete(npc.slot);
      return;
    }
    const scripted = npcPoses?.get(key);
    if (scripted) return { ...scripted, walking: false, scripted: true };
    if (this.motion3D && (npc.movement === RANDOM_MOVEMENT || npc.movement === CHASING_MOVEMENT)
        && npc.path[0] && npc.path[1]) {
      let mover = this.movers.get(npc.slot);
      if (!mover) {
        mover = { npc, key, x: npc.path[0], y: npc.path[1], dx: 0, dy: 0, state: WAITING, length: 0, direction: 0,
          speed: NORMAL_3D_NPC_SPEED };
        this.movers.set(npc.slot, mover);
      }
      const walking = Boolean(mover.dx || mover.dy);
      return { x: mover.x, y: mover.y, yaw: walking ? Math.atan2(-mover.dx, -mover.dy) : Math.PI, walking };
    }
    if ((npc.movement === RANDOM_MOVEMENT || (npc.movement === CHASING_MOVEMENT && this.chase2D)) && this.walkable
        && npc.path[0] && npc.path[1]) {
      let wanderer = this.wanderers.get(npc.slot);
      if (!wanderer) {
        const [x, y] = npc.path;
        wanderer = { slot: npc.slot, x, y, fromX: x, fromY: y, direction: Math.floor(this.random() * 8), left: 0,
          steppedAt: this.elapsed, stepMs: this.clockStepMs(),
          ...(npc.movement === CHASING_MOVEMENT ? { chase: 'waiting' as const } : {}) };
        this.wanderers.set(npc.slot, wanderer);
      }
      const fraction = Math.min(1, (this.elapsed - wanderer.steppedAt) / wanderer.stepMs);
      const dx = wanderer.x - wanderer.fromX, dy = wanderer.y - wanderer.fromY;
      const walking = (dx !== 0 || dy !== 0) && fraction < 1;
      return {
        x: wanderer.fromX + dx * fraction, y: wanderer.fromY + dy * fraction,
        yaw: dx || dy ? Math.atan2(-dx, -dy) : Math.PI, walking,
      };
    }
    const step = this.clockStepMs();
    // NPCS.C Do_path_NPC_3D: in 3D every path NPC glides from one path entry to the next over the whole step.
    if (npc.movement === REL_PATH_MOVEMENT) {
      const start = this.pathStarts.get(npc.slot) ?? this.pathStarts.set(npc.slot, this.elapsed).get(npc.slot)!;
      return npcPosition(npc, 0, this.elapsed - start, this.motion3D ? 'interpolate' : 'relative2D', step);
    }
    const daySteps = 24 * 48;
    const gameStep = ((Math.floor(hour ?? 8) * 48 + (clockStep ?? 0)) % daySteps + daySteps) % daySteps;
    if (!this.absAnchor) {
      this.absAnchor = { step: gameStep, elapsed: this.elapsed };
      this.lastGameStep = gameStep;
    } else if (gameStep !== this.lastGameStep) {
      const liveStep = Math.floor(this.absAnchor.step + (this.elapsed - this.absAnchor.elapsed) / step) % daySteps;
      const diff = (gameStep - liveStep + daySteps) % daySteps;
      // Re-anchor only on deliberate time jumps (waiting, camping, MODIFY 18), not normal hour rollovers.
      if (diff > 2 && diff < daySteps - 2) this.absAnchor = { step: gameStep, elapsed: this.elapsed };
      this.lastGameStep = gameStep;
    }
    const absElapsed = this.absAnchor.step * step + (this.elapsed - this.absAnchor.elapsed);
    return npcPosition(npc, 0, absElapsed,
      this.motion3D && npc.movement === ABS_PATH_MOVEMENT ? 'interpolate' : undefined, step);
  }

  /** NPCS.C Check_for_NPC_reaction: every NPC that reaches a new square; the caller decides what that triggers. */
  arrivals(map: { id: number; npcs: MapNpc[] }, visit: (p: Spawn, slot: number) => boolean) {
    for (const npc of map.npcs) {
      const p = this.position(map.id, npc);
      if (!p) {
        this.positions.delete(npc.slot);
        continue;
      }
      // Gliding NPCs (paths, 3D movers, and 2D wanderers/chasers) are on a new square once their position rounds to it (NPC_ON_NEW_MAP_SQUARE).
      const x = Math.round(p.x), y = Math.round(p.y), key = `${x}:${y}`;
      if (this.positions.get(npc.slot) !== key && visit({ x, y, yaw: p.yaw }, npc.slot)) this.positions.set(npc.slot, key);
    }
  }

  /** NPCS.C Check_for_NPC_reaction: a monster within NPC_reaction_radius of the party attacks; 3D_MAP.C sets it to
   *  one and a half squares (two thirds in the October 1995 sources). */
  contacts(map: { id: number; npcs: MapNpc[] }, visit: (npc: MapNpc) => boolean) {
    if (!this.motion3D || this.elapsed < this.heldUntil) return;
    const party = this.motion3D.party();
    for (const npc of map.npcs) {
      if (npc.type !== MONSTER_NPC) continue;
      const p = this.position(map.id, npc);
      if (p && Math.hypot(p.x - party.x, p.y - party.y) <= 3 / 2 && visit(npc)) return;
    }
  }
}

export interface NpcSoundSet {
  permanent?: LocatedEffect;
  moving?: LocatedEffect;
  discover?: LocatedEffect;
  hunting?: LocatedEffect;
}

/** NPCSOUND.C NPC_sound_sets (MAIN.EXE 0x13db10, 13 sets): active in the released v1.38 binary. */
export const NPC_SOUND_SETS: readonly NpcSoundSet[] = [
  {}, // 0 Default
  { // 1 Warniak
    moving: { sample: 151, priority: 50, volume: 50, probability: 100, frequency: 0 },
    discover: { sample: 56, priority: 100, volume: 100, probability: 0, frequency: 0 },
  },
  { // 2 Feuerball
    permanent: { sample: 11, priority: 75, volume: 75, probability: 100, frequency: 0 },
  },
  { // 3 Tier
    moving: { sample: 154, priority: 75, volume: 75, probability: 25, frequency: 0 },
    discover: { sample: 56, priority: 100, volume: 100, probability: 0, frequency: 0 },
  },
  { // 4
    permanent: { sample: 151, priority: 100, volume: 50, probability: 100, frequency: 20000 },
  },
  { // 5
    permanent: { sample: 11, priority: 100, volume: 100, probability: 100, frequency: 0 },
  },
  { // 6
    moving: { sample: 150, priority: 50, volume: 50, probability: 100, frequency: 0 },
  },
  {}, // 7
  {}, // 8
  { // 9
    moving: { sample: 23, priority: 100, volume: 50, probability: 100, frequency: 0 },
  },
  {}, // 10
  { // 11
    moving: { sample: 159, priority: 100, volume: 100, probability: 100, frequency: 0 },
  },
  { // 12
    permanent: { sample: 160, priority: 100, volume: 100, probability: 50, frequency: 0 },
  },
];

/** NPCSOUND.C Update_NPC_sounds / Add_NPC_sound_effect / Remove_NPC_sound_effect (MAIN.EXE 0x4332a..0x437c4). */
export class NpcSounds {
  private handles = new Map<number, { permanent?: number; moving?: number; hunting?: number }>();

  reset() { this.handles.clear(); }

  update(map: { id: number; npcs: MapNpc[] }, clock: NpcClock, located: LocatedSounds) {
    const discovered = new Set(clock.takeDiscoveries());
    const present = new Set<number>();
    for (const npc of map.npcs) {
      const set = npc.soundSet && npc.soundSet < NPC_SOUND_SETS.length ? NPC_SOUND_SETS[npc.soundSet] : undefined;
      if (!set) continue;
      const p = clock.position(map.id, npc);
      if (!p) {
        this.clearNpc(npc.slot, located);
        continue;
      }
      present.add(npc.slot);
      const slot = this.handles.get(npc.slot) ?? this.handles.set(npc.slot, {}).get(npc.slot)!;
      const sync = (key: 'permanent' | 'moving' | 'hunting', active: boolean, effect?: LocatedEffect) => {
        if (active && effect) {
          if (slot[key] === undefined) slot[key] = located.add(effect, p.x, p.y);
          else located.move(slot[key]!, p.x, p.y);
        } else if (slot[key] !== undefined) {
          located.remove(slot[key]!);
          slot[key] = undefined;
        }
      };
      sync('permanent', true, set.permanent);
      sync('moving', p.walking, set.moving);
      sync('hunting', npc.movement === CHASING_MOVEMENT && clock.isHunting(npc.slot), set.hunting);
      // Discover has probability 0: plays once and removes itself (MAIN.EXE 0x43657).
      if (discovered.has(npc.slot) && set.discover) located.add(set.discover, p.x, p.y);
    }
    for (const slot of [...this.handles.keys()]) {
      if (!present.has(slot)) this.clearNpc(slot, located);
    }
  }

  private clearNpc(slot: number, located: LocatedSounds) {
    const active = this.handles.get(slot);
    if (!active) return;
    if (active.permanent !== undefined) located.remove(active.permanent);
    if (active.moving !== undefined) located.remove(active.moving);
    if (active.hunting !== undefined) located.remove(active.hunting);
    this.handles.delete(slot);
  }
}

export function npcPosition(npc: MapNpc, hour: number, elapsed: number,
  pathMode?: 'interpolate' | 'relative2D', waypointMs = TICK_MS): (Spawn & { walking: boolean }) | undefined {
  if (!npc.path.length) return;
  const count = npc.path.length / 2;
  const origin = count === 1 || npc.movement === 4 ? 0 : Math.floor(hour) * 48;
  const step = elapsed / waypointMs;
  const turn = count === 1 ? 0 : Math.floor(step + 1e-9);
  const progress = Math.max(0, step - turn);
  const at = ((origin + turn) % count) * 2;
  const next = (at + 2) % npc.path.length;
  const previous = (at + npc.path.length - 2) % npc.path.length;
  const [x, y] = [npc.path[at], npc.path[at + 1]];
  if (!x || !y || x === 255 || y === 255) return;
  const [dx, dy] = [npc.path[next] - x, npc.path[next + 1] - y];
  // NPCS.C Do_path_NPC_3D interpolates even across several tiles. A fireball can trigger
  // an event on any tile it crosses, including one between two path coordinates.
  if (pathMode === 'interpolate' && (dx || dy) && npc.path[next] > 0 && npc.path[next + 1] > 0
      && npc.path[next] < 255 && npc.path[next + 1] < 255) {
    return { x: x + progress * dx, y: y + progress * dy,
      yaw: Math.atan2(-dx, -dy), walking: progress > 0 };
  }
  const walking = (dx !== 0 || dy !== 0) && Math.abs(dx) <= 1 && Math.abs(dy) <= 1
    && npc.path[next] > 0 && npc.path[next + 1] > 0;
  // NPCS.C Do_path_NPC_2D: the NPC moves on from source to target over the whole step (Current_substep), not in a
  // short hop at its end.
  const fraction = walking ? progress : 0;
  let [fx, fy] = walking ? [dx, dy] : [x - npc.path[previous], y - npc.path[previous + 1]];
  if (pathMode === 'relative2D' && !walking) {
    // Do_path_NPC_2D leaves View_direction alone while the NPC waits at the same waypoint.
    fx = fy = 0;
    for (let i = at - 2; i >= 0; i -= 2) {
      const [px, py] = [npc.path[i], npc.path[i + 1]];
      if (!px || !py || px === 255 || py === 255) break;
      if (px === x && py === y) continue;
      fx = x - px;
      fy = y - py;
      break;
    }
  }
  const yaw = (fx || fy) ? Math.atan2(-fx, -fy) : Math.PI;
  return { x: x + fraction * dx, y: y + fraction * dy, yaw, walking: fraction > 0 };
}

/** NPCCHAR, or PRTCHAR for a party member (the same character record): name, portrait and event sets. */
export async function readNpcCharacter(source: Installation, id: number, progress?: Pick<EventProgress, 'npcEventSets'>,
  archive = 'INITIAL/NPCCHAR') {
  const reader = new Binary(await source.entry(archive, id), `${archive.split('/').at(-1)} ${id}`);
  reader.skip(1);
  const sex = reader.u8(), race = reader.u8(), profession = reader.u8();
  reader.skip(6);
  const portrait = reader.u8();
  reader.skip(7);
  const sets = [reader.u16(), reader.u16()].map((original, slot) =>
    progress?.npcEventSets?.get(`${id}:${slot}`) ?? original).filter(Boolean);
  reader.skip(274 - reader.offset);
  const name = decodeCzech(reader.bytes(16)).split('\0')[0] || tr(`Postava ${id}`, `Character ${id}`);
  return { id, name, portrait, sets, sex, race, profession };
}
