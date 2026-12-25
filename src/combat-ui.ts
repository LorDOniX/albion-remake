import './combat.css';
import { indexedImage, rgba, type IndexedImage, type Installation, type SpriteFrame } from './assets.ts';
import type { SoundEffect } from './audio.ts';
import { ANIMATION_LABELS, COMBAT_FRAME_MS as FRAME_MS, COMBAT_PALETTES as PALETTES, monsterFrame } from './combat-art.ts';
import { cssImage, hdImageCanvas, interfaceHdReady, shownSize } from './hd.ts';
import { ANIMATION, COLUMNS, ROWS, type Action, type CastOption, type Combat, type CombatEvent, type CombatResult, type Fighter } from './combat.ts';
import { PARTY_Z, placeTraps, playProjectile, playSpell, playTrap, project, SPELL_GRAPHICS, SpellStage, squareDepth, squareX, UPDATE_MS,
  VIEW_HEIGHT, VIEW_WIDTH, type SpellBody, type SpellTarget, type SpellView } from './combat-spells.ts';
import { COMBAT_ACTION_ICONS, COMBAT_PAIN_ICON } from './combat-action-icons.ts';
import { partyLeader, setPartyLeader } from './party.ts';
import { partySlot, selectPartyMember, selectSpell, showParty } from './party-ui.ts';
import { castStrength, COMBAT_AREA } from './magic.ts';
import { options } from './options.ts';
import type { GameState } from './state.ts';
import { closeContextMenu, contextMenu, type MenuItem } from './ui.ts';
import { capitalizeCzech } from './dialogue.ts';
import { tr } from './lang.ts';

const NIGHT_BACKGROUNDS: Record<number, number> = { 3: 17, 12: 18, 14: 13, 15: 19 };
const ACTION_LABELS = { wait: tr('Vyčkat', 'Wait'), flee: tr('Ustoupit', 'Flee'), move: tr('Přesun', 'Move'),
  melee: tr('Útok zblízka', 'Close-range attack'), ranged: tr('Střelba', 'Long-range attack'), cast: tr('Kouzlo', 'Spell') };
// Life points and spell points after a number.
const LP = tr('Ž', 'LP'), SP = tr('M', 'SP');
const END_PRACTICE = tr('Ukončit cvičný souboj', 'End practice combat');
const USE_MAGIC_ITEM = tr('Použít magický předmět', 'Use magic item');
type Mode = 'select' | 'move' | 'melee' | 'ranged' | 'cast' | 'destination';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function art(image: IndexedImage, palette: Uint8Array, transparent?: number) {
  const hd = hdImageCanvas(image, palette, transparent);
  if (hd) {
    hd.setAttribute('aria-hidden', 'true');
    return hd;
  }
  const canvas = node('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.getContext('2d')!.putImageData(new ImageData(rgba(image.frames[0], palette, transparent), image.width, image.height), 0, 0);
  return canvas;
}

const DAMAGE_LABEL_MS = 2200;
const EFFECT_GFX = { explosion: 43, blood: 46, scratches: 47, slash: 48 };
const NO_CORPSE = (1 << 2) | (1 << 6); // SUPERNATURAL | GHOST
// GAME.H ACTIVE_MASK: unconscious, lamed, fleeing, panicked, asleep or insane members cannot lead the party.
const ACTIVE_MASK = 1 | (1 << 4) | (1 << 5) | (1 << 8) | (1 << 9) | (1 << 10);

type Float = { x: number; y: number; text: string; color: string; start: number };
type Shown = { fighter: Fighter; cell: number; alive: boolean; health: number; corpse?: number;
  anim?: { frames: number[]; start: number; hold?: boolean }; from?: { cell: number; start: number; duration: number };
  flee?: { start: number; duration: number };
  recoil?: number; dropZ?: number; body: SpellBody;
  /** COMSHOW.C Fear/Warniak/Storm_show_init: Oscillate_handler swings of the main COMOB (period in updates, amplitude
   *  in 3D units, starting step). */
  sway?: { axis: 'x' | 'y'; period: number; amplitude: number; phase: number }[] };
const restingBody = (): SpellBody => ({ lift: 0, hidden: false, width: 100, height: 100, transparent: false, alpha: 1 });
// COMSHOW.C Fear_show_init (2) and Storm_show_init (4) swing on both axes, Warniak_show_init (3) only up and down:
// a period of 60–99 updates, 4–6 units of amplitude, a random start.
function swayOf(fighter: Fighter) {
  if (fighter.side !== 'monster' || ![2, 3, 4].includes(fighter.showSet)) return undefined;
  const swing = (axis: 'x' | 'y') => {
    const period = 60 + Math.floor(Math.random() * 40);
    return { axis, period, amplitude: 4 + Math.random() * 2, phase: Math.floor(Math.random() * period) };
  };
  return fighter.showSet === 3 ? [swing('y')] : [swing('y'), swing('x')];
}
// Events a spell or a trap leaves behind for its targets, played when the picture reaches them.
const CONSEQUENCES = new Set<CombatEvent['kind']>(['damage', 'heal', 'status', 'die']);
type EffectPoint = { x: number; y: number; size: number };
type DrawnMonster = { sprite: HTMLCanvasElement; name: string; x: number; y: number; width: number; height: number };

const SPEED_STEPS = [
  { value: 'normal', scale: 1, label: '1×' },
  { value: 'fast', scale: 0.5, label: '2×' },
  { value: 'turbo', scale: 0.25, label: '4×' },
  { value: 'instant', scale: 0, label: '∞' },
] as const;

function combatSpeed() {
  const value = document.querySelector<HTMLSelectElement>('#combat-speed')?.value ?? 'normal';
  return SPEED_STEPS.find(step => step.value === value)?.scale ?? 1;
}

function combatSpeedLabel() {
  const value = document.querySelector<HTMLSelectElement>('#combat-speed')?.value ?? 'normal';
  return SPEED_STEPS.find(step => step.value === value)?.label ?? '1×';
}

function cycleCombatSpeed() {
  const select = document.querySelector<HTMLSelectElement>('#combat-speed');
  if (!select) return;
  const idx = SPEED_STEPS.findIndex(step => step.value === select.value);
  const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
  select.value = next.value;
  select.dispatchEvent(new Event('change'));
}

class Battlefield {
  readonly canvas = node('canvas', '', 'combat-view');
  private ctx = this.canvas.getContext('2d')!;
  private shown = new Map<string, Shown>();
  private drawnMonsters: DrawnMonster[] = [];
  private floats: Float[] = [];
  /** The COMOBs of the spell being cast and the trap COMOBs lying on the field. */
  readonly stage = new SpellStage();
  private effect?: { frames: HTMLCanvasElement[]; from: EffectPoint; to: EffectPoint; start: number; duration: number };
  private waits = new Set<() => void>();
  caption = '';
  speed: number = combatSpeed();
  // STATAREA.C Set_Permanent_text_object: during a round each combat message stays Combat_message_speed updates.
  private said = 0;
  private frame = 0;

  /** Canvas pixels per original pixel: 1, or the HD pack's scale when its images are in use. */
  private resolution: number;

  constructor(private background: HTMLCanvasElement | undefined, private sprites: Map<number, HTMLCanvasElement[]>,
    private effects: Map<number, HTMLCanvasElement[]>, private spellGraphics = new Map<number, HTMLCanvasElement[]>()) {
    this.resolution = [background, ...[...sprites.values()].flat()].reduce((most, canvas) => canvas ? Math.max(most, shownSize(canvas).scale) : most, 1);
    this.canvas.width = VIEW_WIDTH * this.resolution;
    this.canvas.height = VIEW_HEIGHT * this.resolution;
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', tr('Bojiště', 'Battlefield'));
    const loop = (time: number) => {
      this.frame = requestAnimationFrame(loop);
      if (this.canvas.isConnected) this.draw(time);
    };
    this.frame = requestAnimationFrame(loop);
  }

  dispose() { cancelAnimationFrame(this.frame); }

  sync(fighters: Fighter[], living: (fighter: Fighter) => boolean) {
    this.shown = new Map(fighters.map(fighter => {
      const previous = this.shown.get(fighter.key);
      return [fighter.key, { fighter, cell: fighter.cell, alive: living(fighter), health: fighter.character.stats!.health.value,
        corpse: previous?.corpse, dropZ: previous?.dropZ, body: previous?.body.hidden || previous?.corpse !== undefined ? previous.body : restingBody(),
        sway: previous?.sway ?? swayOf(fighter) }];
    }));
  }

  nameAt(clientX: number, clientY: number) {
    const bounds = this.canvas.getBoundingClientRect();
    const x = (clientX - bounds.left) * VIEW_WIDTH / bounds.width;
    const y = (clientY - bounds.top) * VIEW_HEIGHT / bounds.height;
    for (let index = this.drawnMonsters.length - 1; index >= 0; index--) {
      const hit = this.drawnMonsters[index];
      if (x < hit.x || y < hit.y || x >= hit.x + hit.width || y >= hit.y + hit.height) continue;
      const pixelX = Math.floor((x - hit.x) * hit.sprite.width / hit.width);
      const pixelY = Math.floor((y - hit.y) * hit.sprite.height / hit.height);
      if (hit.sprite.getContext('2d')!.getImageData(pixelX, pixelY, 1, 1).data[3]) return hit.name;
    }
  }

  /** COMSHOW.C Convert_tactical_to_3D_coordinates: monsters stand on the floor of their square (the fourth row a third
   *  of a square in front of the third), lowered by their baseline; the party is near the camera. */
  private place(cell: number, fighter?: Fighter) {
    const row = Math.floor(cell / COLUMNS);
    if ((fighter?.side ?? (row >= 3 ? 'party' : 'monster')) === 'party') {
      return { x: project(squareX(cell, true), 0, PARTY_Z).x, y: VIEW_HEIGHT - 10, scale: 1 };
    }
    return project(squareX(cell), -(fighter?.baseline ?? 0), squareDepth(cell));
  }

  /** The place of whoever stands on the square, or of the square itself. */
  private placeCell(cell: number) {
    return this.place(cell, [...this.shown.values()].find(entry => entry.cell === cell && entry.alive)?.fighter);
  }

  private position(entry: Shown, now: number) {
    if (entry.flee && entry.fighter.side === 'monster') {
      // COMSHOW.C Standard_monster_show_flee: Z_3D increases by 50 per update for 20 updates.
      const t = Math.min(1, (now - entry.flee.start) / Math.max(1, entry.flee.duration));
      return project(squareX(entry.cell), -(entry.fighter.baseline ?? 0), squareDepth(entry.cell) + 1000 * t);
    }
    const baseDepth = squareDepth(entry.cell) + (entry.dropZ ?? 0);
    const to = entry.fighter.side === 'monster'
      ? project(squareX(entry.cell), -(entry.fighter.baseline ?? 0), baseDepth)
      : this.place(entry.cell, entry.fighter);
    if (!entry.from) return to;
    const t = Math.min(1, (now - entry.from.start) / Math.max(1, entry.from.duration));
    const from = this.place(entry.from.cell, entry.fighter);
    if (t >= 1) entry.from = undefined;
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, scale: from.scale + (to.scale - from.scale) * t };
  }

  private wait(ms: number) {
    const duration = ms * this.speed;
    if (!duration) return Promise.resolve();
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.waits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, duration);
      this.waits.add(done);
    });
  }

  private animate(entry: Shown | undefined, kind: number, hold = false) {
    const frames = entry?.fighter.animations[kind];
    if (!entry || entry.fighter.side !== 'monster' || !frames?.length) return this.wait(FRAME_MS * 3);
    entry.anim = { frames, start: performance.now(), hold };
    return this.wait(frames.length * FRAME_MS);
  }

  private impact(entry: Shown, size: number): EffectPoint {
    const { x, y, scale } = this.place(entry.cell, entry.fighter);
    if (entry.fighter.side === 'party') return { x, y: VIEW_HEIGHT * .67, size };
    const frames = this.sprites.get(entry.fighter.graphic);
    const idle = entry.fighter.animations[ANIMATION.move]?.[0] ?? 0;
    // Sizes are in original pixels, also for the larger HD frames.
    const sprite = frames?.[idle * 2];
    const height = sprite ? shownSize(sprite).height : 68;
    return { x, y: y - height * scale * entry.fighter.scale.height / 200, size: size * scale };
  }

  private async playEffect(id: number, from: EffectPoint, to = from, ms?: number) {
    const frames = this.effects.get(id);
    if (!frames?.length || !this.speed) return;
    const length = ms ?? frames.length * 65;
    this.effect = { frames, from, to, start: performance.now(), duration: length * this.speed };
    await this.wait(length);
    this.effect = undefined;
  }

  private float(cell: number, text: string, color: string) {
    const { x, y, scale } = this.placeCell(cell);
    this.floats.push({ x, y: y - 60 * scale, text, color, start: performance.now() });
  }

  skip() {
    this.stage.skip();
    this.speed = 0;
    for (const done of this.waits) done();
  }

  async preview(fighter: Fighter, animation: number) {
    const speed = this.speed;
    this.speed = 1;
    this.caption = `${fighter.character.name} · ${ANIMATION_LABELS[animation]}`;
    try {
      await this.animate(this.shown.get(fighter.key), animation);
    } finally {
      this.speed = speed;
      this.caption = '';
    }
  }

  sound?: (effect: SoundEffect) => void;

  /** COMSHOW.C Get_3D_part_coordinates and Get_part_rectangle of a participant as it stands now. */
  private spellTarget(entry: Shown): SpellTarget {
    const { fighter, cell, body } = entry;
    if (fighter.side === 'party') {
      const x = squareX(cell, true);
      return { key: fighter.key, cell, party: true, x, y: 80, z: PARTY_Z + .01, left: x - 25, right: x + 25, top: 105, bottom: 55,
        floor: PARTY_Z, scale: { width: 100, height: 100 } };
    }
    const idle = fighter.animations[ANIMATION.move]?.[0] ?? 0;
    const sprite = this.sprites.get(fighter.graphic)?.[idle * 2];
    const size = sprite && shownSize(sprite);
    const width = (size?.width ?? 64) * fighter.scale.width / 100 * body.width / 100;
    const height = (size?.height ?? 96) * fighter.scale.height / 100 * body.height / 100;
    const x = squareX(cell), floor = squareDepth(cell), bottom = -fighter.baseline + body.lift, top = bottom + height;
    return { key: fighter.key, cell, party: false, x, y: top - height / 4, z: floor - .01, left: x - width / 2, right: x + width / 2,
      top, bottom, floor, sprite, scale: fighter.scale, body };
  }

  /** What the spell scripts see of the battle; consequences are the events the spell left for its targets. */
  private spellView(caster: Shown | undefined, consequences: CombatEvent[], play: (event: CombatEvent) => Promise<void>): SpellView {
    const about = (key: string) => consequences.filter(event =>
      ('target' in event && event.target === key) || (event.kind !== 'cast' && 'actor' in event && event.actor === key));
    const anyone = [...this.shown.values()].find(entry => entry.fighter.side === 'party');
    const fallback = caster ?? anyone;
    return {
      graphic: id => this.spellGraphics.get(id) ?? [],
      target: cell => {
        const entry = [...this.shown.values()].find(entry => entry.cell === cell && entry.alive);
        return entry && this.spellTarget(entry);
      },
      find: key => { const entry = this.shown.get(key); return entry && this.spellTarget(entry); },
      caster: fallback ? this.spellTarget(fallback) : { key: '', cell: 27, party: true, x: 0, y: 80, z: PARTY_Z + .01,
        left: -25, right: 25, top: 105, bottom: 55, floor: PARTY_Z, scale: { width: 100, height: 100 } },
      sound: (sample, volume = 100, variability = 0) => { if (this.speed) this.sound?.({ sample, volume, variability, frequency: 0 }); },
      hit: async key => {
        for (const event of about(key)) {
          consequences.splice(consequences.indexOf(event), 1);
          await play(event);
        }
      },
      resisted: key => about(key).some(event => event.kind === 'status' && Boolean(event.resisted)),
      dies: key => about(key).some(event => event.kind === 'die'),
      moves: key => about(key).some(event => event.kind === 'move'),
    };
  }

  /** TACTICAL.C PUM_Advance_tactical_square: the monsters glide a row closer over eight frames. */
  async advance(moves: { key: string; from: number; to: number }[]) {
    const start = performance.now(), duration = 8 * UPDATE_MS * (this.speed || 1);
    for (const { key, from, to } of moves) {
      const entry = this.shown.get(key);
      if (!entry) continue;
      entry.from = { cell: from, start, duration: this.speed ? duration : 0 };
      entry.cell = to;
    }
    await this.wait(8 * UPDATE_MS);
  }

  /** COMBAT.C Do_monster_appear_animations: monsters with an appear animation play it as the fight begins. */
  appear() {
    for (const entry of this.shown.values()) {
      const frames = entry.fighter.animations[ANIMATION.initial];
      if (entry.fighter.side === 'monster' && entry.alive && frames?.length) void this.animate(entry, ANIMATION.initial);
    }
  }

  /** Puts the trap COMOBs where the battle has traps (after rounds and instant play). */
  placeTraps(traps: ReadonlyMap<number, { spell: number }>) {
    placeTraps(this.stage, this.spellView(undefined, [], async () => undefined), traps);
  }

  async play(events: CombatEvent[], name: (key: string) => string, message: (text: string) => void,
    updateHealth: (fighter: Fighter, health: number, change?: { damage?: number; down?: boolean; left?: boolean }) => void | Promise<void>) {
    const queue = [...events];
    this.stage.detail = options().combatDetail;
    const say = async (text: string) => {
      const left = this.said + options().messageSpeed * UPDATE_MS - performance.now();
      if (text && left > 0 && this.speed) await this.wait(left / this.speed);
      message(text);
      if (text) this.said = performance.now();
    };
    const step = (event: CombatEvent) => this.playEvent(event, name, say, updateHealth);
    while (queue.length) {
      const event = queue.shift()!;
      if (event.kind !== 'cast' && event.kind !== 'trap') { await step(event); continue; }
      // The spell's own consequences follow its event; a teleport's move and the party's flight belong to it too.
      const consequences: CombatEvent[] = [];
      while (queue.length && (CONSEQUENCES.has(queue[0].kind)
        || (event.kind === 'cast' && event.id === 34 && queue[0].kind === 'move' && !consequences.some(other => other.kind === 'move'))
        || (event.kind === 'cast' && event.id === 36 && queue[0].kind === 'flee'))) consequences.push(queue.shift()!);
      const actor = event.kind === 'cast' ? this.shown.get(event.actor) : undefined;
      const view = this.spellView(actor, consequences, step);
      if (!this.speed) this.stage.skipping = true;
      if (event.kind === 'cast') {
        await say(`${name(event.actor)}: ${event.spell}`);
        // COMACTS.C Cast_spell_combat_action: a monster plays its magic animation first; party members show nothing.
        if (actor?.fighter.side === 'monster') await this.animate(actor, ANIMATION.magic);
        const keys = event.cells.map(cell => [...this.shown.values()].find(entry => entry.cell === cell && entry.alive)?.fighter.key)
          .filter((key): key is string => Boolean(key));
        await playSpell(this.stage, view, event.id, keys, event.cells, event.power);
      } else {
        await say(tr(`${name(event.target)} spustil past!`, `${name(event.target)} triggered a trap!`));
        await playTrap(this.stage, view, event.spell, event.target, event.cell, event.removed, 50);
      }
      for (const left of consequences.splice(0)) await step(left);
    }
    await this.wait(FRAME_MS * 4);
  }

  private async playEvent(event: CombatEvent, name: (key: string) => string, message: (text: string) => Promise<void>,
    updateHealth: (fighter: Fighter, health: number, change?: { damage?: number; down?: boolean; left?: boolean }) => void | Promise<void>) {
    {
      const actor = 'actor' in event ? this.shown.get(event.actor) : undefined;
      const target = 'target' in event ? this.shown.get(event.target) : undefined;
      switch (event.kind) {
        case 'move':
          if (actor) {
            actor.from = { cell: event.from, start: performance.now(), duration: 4 * FRAME_MS * this.speed };
            actor.cell = event.to;
            await this.animate(actor, ANIMATION.move);
          }
          break;
        case 'attack':
          await message('');
          if (!actor || !target) break;
          if (actor.fighter.side === 'monster') await this.animate(actor, event.ranged ? ANIMATION.ranged : ANIMATION.melee);
          if (event.ranged) {
            if (!this.speed) this.stage.skipping = true;
            await playProjectile(this.stage, this.spellView(actor, [], async () => undefined), event.projectile ?? 0,
              actor.fighter.key, target.fighter.key);
          } else if (actor.fighter.side === 'party') await this.playEffect(EFFECT_GFX.slash, this.impact(target, 58));
          break;
        case 'miss':
          await message(tr(`${name(event.actor)} minul cíl!`, `${name(event.actor)} misses!`));
          await this.wait(FRAME_MS * 4);
          break;
        case 'damage':
          if (!target) break;
          await message(event.amount ? tr(`${event.critical ? 'Kritický zásah! ' : ''}${name(event.target)} to dostal za ${event.amount}!`,
            `${event.critical ? 'Critical hit! ' : ''}${name(event.target)} receives ${event.amount} damage!`)
            : tr('Nedosaženo žádné poškození!', 'No damage done!'));
          if (!event.amount) { await this.wait(FRAME_MS * 4); break; }
          // COMBAT.C Do_combat_damage: sample 268, quieter and higher when a monster is hurt.
          if (this.speed) this.sound?.(target.fighter.side === 'party' ? { sample: 268, volume: 100, variability: 50, frequency: 0 }
            : { sample: 268, volume: 60, variability: 50, frequency: 15000 });
          target.health = Math.max(0, target.health - event.amount);
          updateHealth(target.fighter, target.health, { damage: event.amount });
          const partyHit = target.fighter.side === 'party';
          if (!partyHit) target.recoil = performance.now();
          await Promise.all([
            partyHit ? this.wait(FRAME_MS * 4) : this.animate(target, ANIMATION.hit),
            this.playEffect(partyHit ? EFFECT_GFX.scratches : EFFECT_GFX.blood,
              this.impact(target, Math.min(86, (partyHit ? 69 : 48) + event.amount))),
          ]);
          break;
        case 'heal':
          if (target) {
            target.health += event.amount;
            updateHealth(target.fighter, target.health);
            this.float(target.cell, `+${event.amount}`, '#7dea6f');
          }
          await this.wait(FRAME_MS * 4);
          break;
        case 'status':
          if (target) this.float(target.cell, event.text, '#9fd8ff');
          await this.wait(FRAME_MS * 4);
          break;
        case 'die':
          if (target) {
            if (target.fighter.side === 'monster' && target.body.hidden) {
              // Dissolved, lifted away or faded by the spell: nothing is left to fall.
            } else if (target.fighter.side === 'monster') {
              target.recoil = performance.now();
              if (target.fighter.showSet === 3 && this.speed) {
                // COMSHOW.C Warniak_show_death: thrown back (Z_3D += 20) and dropped to the ground by gravity.
                target.dropZ = 20;
                const dieAnim = this.animate(target, ANIMATION.die, true);
                let dy = 0;
                const floorLift = -40;
                while (target.body.lift > floorLift && this.speed) {
                  dy -= 16 / 16;
                  target.body.lift = Math.max(floorLift, target.body.lift + dy);
                  await this.wait(UPDATE_MS);
                }
                target.body.lift = floorLift;
                await dieAnim;
              } else {
                await this.animate(target, ANIMATION.die, true);
                if (target.fighter.showSet === 3) { target.dropZ = 20; target.body.lift = -40; }
              }
              if (target.fighter.flags & NO_CORPSE) await this.playEffect(EFFECT_GFX.explosion, this.impact(target, 76));
              else target.corpse = target.fighter.animations[ANIMATION.die]?.at(-1);
              await this.wait(FRAME_MS * 2);
            } else await updateHealth(target.fighter, 0, { down: true });
            target.alive = false;
            target.anim = undefined;
          }
          break;
        case 'flee':
          if (actor) {
            if (actor.fighter.side === 'monster' && this.speed) {
              // COMSHOW.C Standard_monster_show_flee: move animation while receding Z_3D += 50 over 20 updates.
              const duration = 20 * UPDATE_MS * this.speed;
              actor.flee = { start: performance.now(), duration };
              const anim = actor.fighter.animations[ANIMATION.move]?.length ? ANIMATION.move : ANIMATION.retreat;
              await Promise.all([this.animate(actor, anim, true), this.wait(20 * UPDATE_MS)]);
              actor.flee = undefined;
            } else {
              await this.animate(actor, ANIMATION.retreat, true);
            }
            actor.alive = false;
            actor.anim = undefined;
            if (actor.fighter.side === 'party') await updateHealth(actor.fighter, actor.health, { left: true });
          }
          break;
        case 'fail':
          await message(tr(`${name(event.actor)}: akce se nezdařila`, `${name(event.actor)}: the action failed`));
          await this.wait(FRAME_MS * 4);
          break;
      }
    }
  }

  private drawMonster(entry: Shown, now: number) {
    const { ctx } = this;
    const frames = this.sprites.get(entry.fighter.graphic);
    if (!frames?.length) return;
    const idle = entry.fighter.animations[ANIMATION.move]?.[0] ?? 0;
    let logical = entry.corpse ?? idle;
    if (entry.anim) {
      const index = Math.floor((now - entry.anim.start) / Math.max(1, FRAME_MS * this.speed || 1));
      if (index < entry.anim.frames.length) logical = entry.anim.frames[index];
      else if (entry.anim.hold) logical = entry.anim.frames.at(-1)!;
      else entry.anim = undefined;
    }
    const sprite = frames[logical * 2] ?? frames[0];
    const shadow = frames[logical * 2 + 1];
    let { x, y, scale } = this.position(entry, now);
    const { body } = entry;
    for (const swing of entry.alive ? entry.sway ?? [] : []) {
      const offset = swing.amplitude * Math.sin(2 * Math.PI * (swing.phase + now / UPDATE_MS) / swing.period) * scale;
      if (swing.axis === 'x') x += offset; else y -= offset;
    }
    const recoil = this.speed && entry.recoil !== undefined ? Math.max(0, 1 - (now - entry.recoil) / (260 * this.speed)) : 0;
    const baseline = y - 8 * recoil - body.lift * scale;
    // HD frames (hd.ts) are larger; smooth only true HD sprites, keep original pixel sprites crisp.
    const art = shownSize(sprite);
    ctx.imageSmoothingEnabled = art.scale > 1;
    const width = art.width * scale * entry.fighter.scale.width / 100 * body.width / 100;
    const height = art.height * scale * entry.fighter.scale.height / 100 * body.height / 100;
    if (shadow && (body.lift <= 0)) {
      // Monster frames keep a shadow-high empty strip below the feet, so the shadow is centred on that line.
      const shade = shownSize(shadow);
      ctx.globalAlpha = .55;
      ctx.drawImage(shadow, x - shade.width * scale / 2, baseline - shade.height * scale * 1.5,
        shade.width * scale, shade.height * scale);
      ctx.globalAlpha = 1;
    }
    const left = Math.round(x - width / 2), top = Math.round(baseline - height);
    const w = Math.round(width), h = Math.round(height);
    ctx.globalAlpha = (body.transparent ? .5 : 1) * body.alpha;
    // Fear_show_init: the Fear is drawn TRANSLUMINANCE.
    if (entry.fighter.showSet === 2 && entry.alive) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha *= .6; }
    ctx.drawImage(sprite, left, top, w, h);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if (entry.alive) this.drawnMonsters.push({ sprite, name: entry.fighter.character.name, x: left, y: top, width: w, height: h });
  }

  private draw(now: number) {
    const { ctx } = this;
    // The picture is drawn in original pixels; with HD images at their resolution, smoothly scaled.
    ctx.setTransform(this.resolution, 0, 0, this.resolution, 0, 0);
    ctx.imageSmoothingEnabled = this.resolution > 1;
    ctx.save();
    if (this.background) {
      ctx.imageSmoothingEnabled = shownSize(this.background).scale > 1;
      ctx.drawImage(this.background, 0, 0, VIEW_WIDTH, VIEW_HEIGHT);
    } else { ctx.fillStyle = '#1b1712'; ctx.fillRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT); }
    this.stage.msPerUpdate = UPDATE_MS * (this.speed || 1);
    this.stage.advance(now);
    const monsters = [...this.shown.values()].filter(entry => entry.fighter.side === 'monster' && !entry.body.hidden
      && (entry.alive || entry.corpse !== undefined));
    this.drawnMonsters.length = 0;
    // Draw_combat_screen: monsters and spell COMOBs together, the farther ones first.
    const layers = [...monsters.map(entry => ({ z: squareDepth(entry.cell), draw: () => this.drawMonster(entry, now) })),
      ...this.stage.drawables().map(layer => ({ ...layer, draw: () => { ctx.imageSmoothingEnabled = this.resolution > 1; layer.draw(ctx); } }))];
    for (const layer of layers.sort((a, b) => b.z - a.z)) layer.draw();
    this.stage.drawTint(ctx);
    if (this.effect && this.speed) {
      const { from, to, frames, start, duration } = this.effect;
      const t = Math.max(0, Math.min(.999, (now - start) / duration));
      const frame = frames[Math.floor(t * frames.length)];
      const frameInfo = shownSize(frame);
      ctx.imageSmoothingEnabled = frameInfo.scale > 1;
      const size = (from.size + (to.size - from.size) * t) / Math.max(frameInfo.width, frameInfo.height);
      const w = Math.round(frameInfo.width * size), h = Math.round(frameInfo.height * size);
      const x = from.x + (to.x - from.x) * t, y = from.y + (to.y - from.y) * t;
      ctx.drawImage(frame, Math.round(x - w / 2), Math.round(y - h / 2), w, h);
    }
    ctx.restore();
    this.floats = this.floats.filter(float => now - float.start < 1100);
    const uiFont = getComputedStyle(document.documentElement).getPropertyValue('--albion-font').trim() || '"Albion DOS", Arial, sans-serif';
    ctx.font = `bold 11px ${uiFont}`;
    ctx.textAlign = 'center';
    for (const float of this.floats) {
      const t = (now - float.start) / 1100;
      ctx.globalAlpha = 1 - t * t;
      ctx.fillStyle = '#000';
      ctx.fillText(float.text, float.x + 1, float.y - t * 18 + 1);
      ctx.fillStyle = float.color;
      ctx.fillText(float.text, float.x, float.y - t * 18);
    }
    ctx.globalAlpha = 1;
    if (this.caption) {
      ctx.font = `11px ${uiFont}`;
      const width = Math.min(VIEW_WIDTH - 8, ctx.measureText(this.caption).width + 16);
      ctx.fillStyle = '#000a';
      ctx.fillRect((VIEW_WIDTH - width) / 2, 4, width, 16);
      ctx.fillStyle = '#f4d27a';
      ctx.fillText(this.caption, VIEW_WIDTH / 2, 15);
    }
  }
}

async function monsterSprites(source: Installation, combat: Combat, palette: Uint8Array) {
  const sprites = new Map<number, HTMLCanvasElement[]>();
  await Promise.all([...new Set(combat.fighters.filter(fighter => fighter.side === 'monster').map(fighter => fighter.graphic))]
    .filter(Boolean).map(async graphic => {
      const frames = await source.monsterGraphics(graphic).catch(() => [] as SpriteFrame[]);
      await interfaceHdReady(frames.map(frame => frame.key));
      sprites.set(graphic, frames.map((frame, index) => monsterFrame(frame, palette, index % 2 === 1)));
    }));
  return sprites;
}

/** The combat was left through the main menu (a new or loaded game, the end of the game): the encounter and the event
 *  chain around it stop without an outcome. */
export class CombatLeft extends Error {
  constructor() { super('Boj opuštěn hlavní nabídkou.'); this.name = 'CombatLeft'; }
}

export async function playCombat(source: Installation, combat: Combat, backdrop: number, hour: number,
  { game, sound, practice = false, mainMenu, actions }: {
    game: GameState; sound?: (effect: SoundEffect) => void; practice?: boolean;
    /** TACTICAL.C Enter_Main_menu(MAIN_MENU_COMBAT): the game's main menu over the combat screen; true when a choice
     *  there (a new or loaded game, the end) leaves the combat, which then rejects with CombatLeft. */
    mainMenu?: (screen: HTMLDialogElement) => Promise<boolean>;
    /** The event chains of the party's combat actions (EVELOGIC.C Combat_event_set_list): a member's spell
     *  (PART_ATTACKS_MAGIC_ACTION, false forbids it) and a member falling (PART_DIES_ACTION). The original runs them
     *  in the middle of the round; here the spells go before it and the deaths after its animation. */
    actions?: { cast(fighter: Fighter, spell: number): Promise<boolean>; died(fighter: Fighter): Promise<void> };
  }): Promise<CombatResult> {
  if (combat.result) return combat.result;
  const dialog = document.querySelector<HTMLDialogElement>('#combat-screen')!;
  const heading = document.querySelector<HTMLHeadingElement>('#combat-title')!;
  const body = document.querySelector<HTMLElement>('#combat-body')!;
  const dayBackground = backdrop >= 1 && backdrop <= PALETTES.length ? backdrop : 1;
  const night = hour < 4 || hour >= 19;
  const background = (night && NIGHT_BACKGROUNDS[dayBackground]) || dayBackground;
  const [palette, slabPalette, slab] = await Promise.all([
    source.palette(PALETTES[background - 1] ?? PALETTES[0]).catch(() => undefined),
    source.palette(1).catch(() => undefined),
    source.slab().catch(() => undefined),
  ]);
  await interfaceHdReady([`COMBACK/${background}`, ...combat.fighters.map(fighter => `TACTICO/${fighter.icon}`)]);
  const backArt = palette && await source.entry('COMBACK', background).then(bytes =>
    art({ ...indexedImage(bytes, 360, 192, 1, false, 'Bojové pozadí'), key: `COMBACK/${background}` }, palette)).catch(() => undefined);
  const icons = new Map<number, HTMLCanvasElement>();
  const portraits = new Map<number, HTMLCanvasElement>();
  const uiPalette = palette ?? slabPalette;
  const effects = new Map<number, HTMLCanvasElement[]>();
  const spellGraphics = new Map<number, HTMLCanvasElement[]>();
  const loadGraphics = (ids: number[], into: Map<number, HTMLCanvasElement[]>) => Promise.all(ids.map(async id => {
    const frames = await source.combatGraphics(id).catch(() => []);
    await interfaceHdReady(frames.map(frame => frame.key));
    into.set(id, frames.map(frame => art({ width: frame.width, height: frame.height, frames: [frame.pixels], key: frame.key }, uiPalette!, 0)));
  }));
  if (uiPalette) await Promise.all([
    loadGraphics([...Object.values(EFFECT_GFX)], effects),
    loadGraphics(SPELL_GRAPHICS, spellGraphics),
  ]);
  const painIcon = uiPalette && art({ width: 32, height: 32,
    frames: [Uint8Array.from(atob(COMBAT_PAIN_ICON), char => char.charCodeAt(0))] }, slabPalette ?? uiPalette, 0).toDataURL();
  const actionIcons = new Map<string, string>();
  if (uiPalette) for (const [action, bitmap] of Object.entries(COMBAT_ACTION_ICONS)) {
    const pixels = Uint8Array.from(atob(bitmap), char => char.charCodeAt(0));
    actionIcons.set(action, art({ width: 16, height: 16, frames: [pixels] }, uiPalette, 0).toDataURL());
  }
  if (uiPalette) await Promise.all([
    ...[...new Set(combat.fighters.map(fighter => fighter.icon))].map(async id => {
      try { icons.set(id, art({ ...indexedImage(await source.entry('TACTICO', id), 32, 48, 1, false, 'Bojová ikona'), key: `TACTICO/${id}` }, uiPalette, 0)); }
      catch { /* The square keeps its name if the icon is absent. */ }
    }),
    ...combat.party().map(async ({ character, stats }) => {
      if (!stats.portrait) return;
      const portrait = await source.portrait(stats.portrait).catch(() => undefined);
      if (portrait) await interfaceHdReady([portrait.key]);
      if (portrait) portraits.set(character.id, art(portrait, uiPalette, 0));
    }),
  ]);
  // TACTICAL.C Tactical_square_PUMEs and their blocked messages: the system texts of the square menu.
  const texts = new Map(await Promise.all([1, 2, 3, 198, 199, 200, 488, 541, 544, 545, 696, 697, 746, 755].map(async id =>
    [id, capitalizeCzech(((await source.systemText(id).catch(() => undefined)) ?? '').replace(/\{[^}]*\}/g, '').trim())] as const)));
  const text = (id: number, fallback: string) => texts.get(id) || fallback;
  const view = new Battlefield(backArt, palette ? await monsterSprites(source, combat, palette) : new Map(), effects, spellGraphics);
  view.sound = sound;
  const sync = () => view.sync(combat.fighters, fighter => combat.living(fighter));
  const nameOf = (key: string) => combat.fighters.find(fighter => fighter.key === key)?.character.name ?? '';
  sync();
  view.appear();

  let selected = combat.party().find(fighter => combat.living(fighter));
  let mode: Mode = 'select';
  let casting: CastOption | undefined;
  let blinkFrom: number | undefined;
  let feedback = '';
  let replaying = false;
  const lastDamage = new Map<string, number>();
  let damageUntil = 0;
  let previewChoice = '';
  let inventoryOpen = false;
  const scene = node('div', '', 'combat-scene');
  if (slab && slabPalette) dialog.style.setProperty('--combat-slab', cssImage(art(slab, slabPalette)));
  const stage = node('div', '', 'combat-stage');
  const hud = node('div', '', 'combat-hud');
  const members = node('div', '', 'combat-members dos-party');
  members.setAttribute('role', 'group');
  members.setAttribute('aria-label', tr('Družina', 'Party'));
  const hudStatus = node('p', '', 'combat-hud-status');
  hudStatus.setAttribute('role', 'status');
  view.canvas.addEventListener('pointermove', event => {
    if (replaying) return;
    const name = view.nameAt(event.clientX, event.clientY) ?? feedback;
    if (hudStatus.textContent !== name) hudStatus.textContent = name;
  });
  view.canvas.addEventListener('pointerleave', () => { if (!replaying) hudStatus.textContent = feedback; });
  stage.append(view.canvas);
  hud.append(members, hudStatus);
  scene.append(stage, hud);
  const preventCancel = (event: Event) => event.preventDefault();
  dialog.addEventListener('cancel', preventCancel);
  dialog.toggleAttribute('data-practice', practice);
  // Keys during a round and while watching go to the dialog itself.
  dialog.tabIndex = -1;

  return new Promise<CombatResult>((resolve, reject) => {
    let closed = false;
    // Chromium's CloseWatcher force-closes a <dialog> after repeated Escape presses even when `cancel` is prevented;
    // prevent Escape on keydown (on window so focus outside #combat-screen is covered too) AND immediately re-open
    // if the browser ever closes #combat-screen unexpectedly.
    const guardEscape = (event: KeyboardEvent) => {
      if (event.code !== 'Escape' || closed || !dialog.open) return;
      if (document.querySelector('dialog[open]:not(#combat-screen)')) return;
      const menu = document.getElementById('context-menu');
      if (menu && !menu.hidden) return;
      event.preventDefault();
    };
    const reopenIfClosed = () => {
      if (!closed && !dialog.open) {
        dialog.showModal();
        dialog.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', guardEscape, true);
    dialog.addEventListener('close', reopenIfClosed);
    const close = () => {
      closed = true;
      closeContextMenu();
      dialog.onkeydown = null;
      window.removeEventListener('keydown', guardEscape, true);
      dialog.removeEventListener('close', reopenIfClosed);
      dialog.removeEventListener('cancel', preventCancel);
      view.dispose();
      dialog.close();
      dialog.style.removeProperty('--combat-slab');
      dialog.removeAttribute('data-practice');
      body.replaceChildren();
    };
    const finish = () => {
      close();
      resolve(combat.result ?? 'retreat');
    };
    async function openInventory(fighter: Fighter) {
      if (inventoryOpen || combat.result || !uiPalette) return;
      inventoryOpen = body.inert = true;
      closeContextMenu();
      selected = fighter;
      mode = 'select';
      casting = undefined;
      feedback = '';
      const inventory = document.querySelector<HTMLDialogElement>('#party-screen')!;
      const previousSlab = inventory.style.getPropertyValue('--slab');
      const returnFocus = (document.activeElement as HTMLElement | null)?.dataset.combatFocus ?? fighter.key;
      const combatSlab = dialog.style.getPropertyValue('--combat-slab');
      if (combatSlab) inventory.style.setProperty('--slab', combatSlab);
      try {
        const draft = combat.inventoryState(game);
        await showParty(source, draft, uiPalette, fighter.character.id, undefined, undefined, { inCombat: true });
        await combat.applyInventory(source, draft);
      } catch (error) {
        feedback = error instanceof Error ? error.message : String(error);
      } finally {
        if (previousSlab) inventory.style.setProperty('--slab', previousSlab);
        else inventory.style.removeProperty('--slab');
        inventoryOpen = body.inert = false;
        render();
        [...body.querySelectorAll<HTMLButtonElement>('[data-combat-focus]:not(:disabled)')]
          .find(button => button.dataset.combatFocus === returnFocus)?.focus({ preventScroll: true });
      }
    }

    const spellName = (fighter: Fighter, spell: number) => (fighter.spells.find(entry => entry.id === spell)
      ?? fighter.itemSpells.find(entry => entry.spell.id === spell)?.spell)?.name;
    /** TACTICAL.C Help_Tactical_square_object: the name; for a party member also its life points and the spell it
     *  is about to cast. */
    const helpText = (fighter: Fighter) => {
      const name = fighter.character.name;
      if (fighter.side !== 'party') return name;
      const help = `${name} (${fighter.character.stats!.health.value} / ${fighter.stats.health.max})`;
      const order = combat.orders.get(fighter.key);
      const spell = order?.kind === 'cast' ? spellName(fighter, order.spell) : undefined;
      return spell ? `${help} : ${spell}` : help;
    };

    function showName(element: HTMLElement, name: string, preview?: (show: boolean) => void) {
      let hovered = false;
      let keyboardFocused = false;
      const update = () => {
        const show = hovered || keyboardFocused;
        hudStatus.textContent = show ? name : feedback;
        preview?.(show);
      };
      element.addEventListener('pointerenter', () => { hovered = true; update(); });
      element.addEventListener('pointerleave', () => { hovered = false; update(); });
      element.addEventListener('focus', () => {
        keyboardFocused = element.matches(':focus-visible');
        if (keyboardFocused) update();
      });
      element.addEventListener('blur', () => { keyboardFocused = false; update(); });
    }

    /** COMBAT.C Update_control_status and PRTLOGIC.C Select_new_active_member: when the active member falls or flees,
     *  the player picks a new one at once; members who cannot lead lie on red. Nobody able to lead ends the game. */
    async function replaceLeader(fallen: Fighter) {
      if (partyLeader(game)?.id !== fallen.character.id) return;
      const choices = combat.party().flatMap(fighter => {
        const member = game.party?.find(other => other.id === fighter.character.id);
        if (!member) return [];
        const blocked = fighter.left || !combat.living(fighter) || fighter.character.stats!.conditions & ACTIVE_MASK
          ? text(544, 'Tato postava nemůže být aktivní!') : undefined;
        const portrait = portraits.get(fighter.character.id);
        const copy = portrait && portrait.cloneNode() as HTMLCanvasElement;
        copy?.getContext('2d')!.drawImage(portrait!, 0, 0);
        return [{ member, portrait: copy, blocked }];
      });
      if (!choices.some(choice => !choice.blocked)) return;
      const chosen = await selectPartyMember(dialog, choices, text(545, 'Kdo nyní povede partu?'), {
        abort: text(541, 'Musíš si vybrat!'), explain: message => { hudStatus.textContent = message; } });
      hudStatus.textContent = '';
      if (!chosen) return;
      setPartyLeader(game, chosen);
      const key = combat.party().find(fighter => fighter.character.id === chosen.id)?.key;
      for (const slot of members.children) slot.toggleAttribute('data-selected', (slot as HTMLElement).dataset.combatFocus === key);
    }

    function showDamageBadge(element: Element, damage: number | undefined, duration: number) {
      element.querySelector('.combat-damage')?.remove();
      if (!damage || !painIcon || duration <= 0) return;
      const badge = node('span', String(damage), 'combat-damage');
      badge.style.backgroundImage = `url(${painIcon})`;
      badge.style.animationDuration = `${duration}ms`;
      badge.setAttribute('aria-hidden', 'true');
      element.append(badge);
    }

    function render() {
      const previous = (document.activeElement as HTMLElement | null)?.dataset.combatFocus ?? 'first';
      const active = selected;
      const grid = node('div', '', 'combat-grid');
      let previewed: Fighter | undefined;
      const previewAttack = (fighter: Fighter, show: boolean) => {
        if (mode !== 'select' || (!show && previewed !== fighter)) return;
        const order = combat.orders.get(fighter.key);
        const isAttack = order?.kind === 'melee' || order?.kind === 'ranged';
        const target = show && isAttack && combat.valid(fighter, order) ? order.cell : undefined;
        grid.querySelector('[data-attack-preview]')?.removeAttribute('data-attack-preview');
        if (target !== undefined) grid.children[target]?.setAttribute('data-attack-preview', '');
        previewed = target === undefined ? undefined : fighter;
      };
      members.inert = false;
      heading.textContent = combat.result === 'victory' ? tr('Vítězství', 'Victory') : combat.result === 'retreat' ? tr('Ústup', 'Retreat')
          : combat.result === 'ended' ? tr('Boj skončil', 'Combat over')
        : combat.result === 'defeat' ? tr('Družina padla', 'The party has fallen') : tr(`Boj · kolo ${combat.round}`, `Combat · round ${combat.round}`);
      const button = (label: string, key: string, click: (event: MouseEvent) => void, disabled = false, pressed?: boolean) => {
        const element = node('button', label, pressed ? 'primary' : 'quiet');
        element.type = 'button';
        element.dataset.combatFocus = key;
        element.disabled = disabled;
        if (pressed !== undefined) element.setAttribute('aria-pressed', String(pressed));
        element.addEventListener('click', click);
        return element;
      };
      const log = node('div', '', 'combat-log');
      log.setAttribute('role', 'log');
      log.setAttribute('aria-label', tr('Průběh boje', 'Combat log'));
      for (const line of combat.log.slice(-9)) log.append(node('p', line));
      members.replaceChildren(...combat.party().map(fighter => {
        const { character } = fighter;
        const stats = character.stats!;
        const command = combat.orders.get(fighter.key);
        const detail = !combat.living(fighter) ? (fighter.left ? tr('ustoupil/a', 'fled') : tr('bezvědomí', 'unconscious'))
          : command?.kind === 'cast' ? spellName(fighter, command.spell)
          : command ? ACTION_LABELS[command.kind] : tr('bez rozkazu', 'no orders');
        const entry = partySlot(character, portraits.get(character.id), character.id === partyLeader(game)?.id,
          { health: { ...stats.health, max: fighter.stats.health.max },
            magic: { ...stats.magic, max: fighter.stats.magic.max }, conditions: stats.conditions },
          slabPalette ?? uiPalette, Boolean(fighter.frozen || fighter.blinded || fighter.hurry || fighter.berserk
            || fighter.temporary.length));
        // An unconscious member shows no damage.
        const damage = combat.living(fighter) ? lastDamage.get(fighter.key) : undefined;
        const hit = damage ? `${tr('Poslední zásah', 'Last hit')}: ${damage}` : '';
        const description = [character.name, `${stats.health.value} ${LP}`, stats.magic.max ? `${stats.magic.value} ${SP}` : '', detail, hit]
          .filter(Boolean).join(' · ');
        entry.setAttribute('aria-label', description);
        entry.title = description;
        entry.dataset.combatFocus = fighter.key;
        entry.disabled = Boolean(combat.result);
        showName(entry, helpText(fighter), show => previewAttack(fighter, show));
        showDamageBadge(entry, damage, damageUntil - performance.now());
        // A double click opens the inventory, as on the tactical square; a single click does nothing.
        entry.onclick = event => { if (event.detail === 0) void openInventory(fighter); };
        entry.ondblclick = () => void openInventory(fighter);
        if (!combat.result) entry.oncontextmenu = event => {
          event.preventDefault();
          void cellMenu(fighter.cell, event.clientX, event.clientY, fighter);
        };
        return entry;
      }));
      hudStatus.textContent = feedback;
      if (combat.result && !practice) { finish(); return; }
      if (combat.result) {
        const result = practice ? tr('Cvičný souboj skončil.', 'The practice combat is over.')
          : combat.result === 'victory' ? tr('Nepřátelé jsou poraženi. Výsledek boje se zapíše do stavu hry.',
            'The enemies are defeated. The outcome of the combat is written into the game state.')
          : combat.result === 'retreat' ? tr('Družina ustoupila. Zdraví a spotřebovaná magie se neobnoví.',
            'The party retreated. Life points and spent spell points are not restored.')
          : combat.result === 'ended' ? tr('Protivník boj ukončil.', 'The opponent ended the combat.')
          : tr('Družina nemůže pokračovat. Načti uloženou pozici nebo začni novou hru.',
            'The party cannot go on. Load a saved game or start a new game.');
        stage.replaceChildren(view.canvas);
        const done = button(practice ? tr('Zpět k nastavení souboje', 'Back to combat setup') : tr('Pokračovat', 'Continue'), 'finish', finish);
        body.replaceChildren(scene, node('p', result), log, done);
        done.focus();
        return;
      }
      const hasTargets = (kind: 'move' | 'melee' | 'ranged', actor = active) => Boolean(actor
        && Array.from({ length: COLUMNS * ROWS }, (_, cell) => cell).some(cell => combat.valid(actor, { kind, cell })));
      const setOrder = (action: Action, actor = active) => {
        if (!actor || !combat.queue(actor, action)) return;
        feedback = `${actor.character.name}: ${ACTION_LABELS[action.kind]}.`;
        mode = 'select';
        casting = undefined;
        render();
      };
      const castAt = (option: CastOption, cell?: number, destination?: number) =>
        setOrder({ kind: 'cast', spell: option.spell.id, cell, item: option.item, destination });
      const aim = (option: CastOption, cell: number) => {
        if (!combat.needsDestination(option.spell)) castAt(option, cell);
        else {
          casting = option; blinkFrom = cell; mode = 'destination';
          feedback = tr('Vyber volné pole, kam se cíl přesune.', 'Choose a free square to move the target to.');
          render();
        }
      };
      const optionLabel = (option: CastOption, actor = active) => {
        if (option.item !== undefined) {
          const item = actor && combat.magicItem(actor, option.item);
          return `${item?.data.name ?? tr('Předmět', 'Item')}: ${option.spell.name}${item?.charges !== undefined && item.charges !== 255 ? ` · ${item.charges}×` : ''}`;
        }
        const life = actor && combat.lifeCost(actor, option.spell);
        return `${option.spell.name} · ${option.spell.cost} ${SP}${life ? ` (+${life} ${LP})` : ''}`;
      };
      const sameOption = (a?: CastOption, b?: CastOption) => Boolean(a && b && a.spell.id === b.spell.id && a.item === b.item);
      const beginCast = (option: CastOption, actor = active) => {
        if (!combat.spellNeedsCell(option.spell)) {
          setOrder({ kind: 'cast', spell: option.spell.id, item: option.item }, actor);
          return;
        }
        mode = 'cast'; casting = option;
        feedback = combat.needsDestination(option.spell) ? tr('Vyber, koho teleportovat.', 'Choose whom to teleport.')
          : combat.spellRow(option.spell) ? tr('Vyber řadu cílů.', 'Choose a row of targets.') : tr('Vyber cíl kouzla.', 'Choose a target for the spell.');
        render();
      };

      const battlefield = node('div', '', 'combat-field');
      const watch = () => {
        const listeners = new AbortController();
        const back = () => {
          listeners.abort();
          render();
        };
        dialog.addEventListener('cancel', event => { event.preventDefault(); back(); }, { once: true, signal: listeners.signal });
        view.canvas.addEventListener('click', back, { once: true, signal: listeners.signal });
        // TACTICAL.C PUM_View_combat: the battle stays in view until the user clicks or presses a key.
        dialog.addEventListener('keydown', event => { event.preventDefault(); back(); }, { once: true, signal: listeners.signal });
        stage.replaceChildren(view.canvas);
        members.inert = true;
        body.replaceChildren(scene);
        dialog.focus({ preventScroll: true });
      };
      const cellMenu = async (cell: number, x: number, y: number, member?: Fighter) => {
        const fighter = member ?? combat.at(cell);
        const partyMember = fighter?.side === 'party' ? fighter : undefined;
        const actor = partyMember && combat.canOrder(partyMember) ? partyMember : undefined;
        const items: (MenuItem | 'separator')[] = [];
        const options = actor ? combat.castOptions(actor) : [];
        const attack = actor ? combat.attackKind(actor) : 'melee';
        if (actor) {
          items.push(
            { value: 'wait', label: text(746, 'Nicnedělání') },
            { value: 'attack', label: text(1, 'Útok'), blocked: hasTargets(attack, actor) ? undefined : tr('Žádný nepřítel v dosahu.', 'No enemy in range.') },
            { value: 'move', label: text(2, 'Pohyb'), blocked: hasTargets('move', actor) ? undefined : tr('Postava se nemůže přesunout.', 'This character cannot move.') },
          );
          if (combat.showsSpellCommand(actor)) items.push({ value: 'cast', label: text(3, 'Použít magii'),
            blocked: options.some(option => option.item === undefined) ? undefined : tr('Žádné kouzlo nelze seslat.', 'No spell can be cast.') });
          if (combat.hasMagicItems(actor)) items.push({ value: 'item', label: text(199, 'Použít magický předmět'),
            blocked: options.some(option => option.item !== undefined) ? undefined : tr('Žádný magický předmět nelze použít.', 'No magic item can be used.') });
          if (actor.cell >= (ROWS - 1) * COLUMNS) items.push({ value: 'flee', label: text(198, 'Utéct'),
            blocked: combat.valid(actor, { kind: 'flee' }) ? undefined : tr('Postava nemůže utéct.', 'This character cannot flee.') });
        }
        // TACTICAL.C Tactical_square_PUMEs: "Posunout partu" on a party member's square while rows 2–4 are free of monsters.
        const advance = partyMember ? combat.advanceState() : 'absent';
        if (advance !== 'absent') {
          if (items.length) items.push('separator');
          items.push({ value: 'advance', label: text(200, 'Posunout partu'),
            blocked: advance === 'blocked' ? text(755, 'Tato parta už byla posunuta!') : undefined });
        }
        // Tactical squares use the DOS command list. The portrait keeps the inventory shortcut.
        if (member && partyMember) {
          items.push({ value: 'inventory', label: tr('Inventář', 'Inventory'), disabled: !uiPalette });
        }
        if (items.length) items.push('separator');
        items.push({ value: 'watch', label: text(488, 'Pozorovat'), tone: 'gold' },
          { value: 'main', label: text(696, 'Hlavní nabídka'), tone: 'gold' });
        const explain = (reason?: string) => { hudStatus.textContent = reason ?? feedback; };
        // TACTICAL.C Pop_up_Tactical_square_object: a party member's name, otherwise "Boj".
        const title = partyMember?.character.name ?? text(697, 'Boj');
        const choice = await contextMenu(x, y, title, items, { dos: true, explain });
        if (choice === 'advance') {
          // PUM_Advance_tactical_square: the window goes, the monsters come a row closer, the window returns.
          const moves = combat.advance();
          stage.replaceChildren(view.canvas);
          await view.advance(moves);
          view.placeTraps(combat.traps);
          sync();
          render();
        } else if (choice === 'inventory' && partyMember) await openInventory(partyMember);
        else if (choice === 'watch') watch();
        else if (choice === 'main') {
          if (mainMenu) {
            // Continue comes back to the round being planned; anything else ends the combat without a result.
            if (await mainMenu(dialog)) {
              close();
              reject(new CombatLeft());
            }
            return;
          }
          // The practice combat has no game to go back to: its own small menu.
          const action = await contextMenu(x, y, text(696, 'Hlavní nabídka'),
            [{ value: 'resume', label: tr('Zpět do boje', 'Back to combat') }, { value: 'finish', label: END_PRACTICE }], { dos: true });
          if (action === 'finish') finish();
        } else if (actor && choice === 'cast') {
          // MAGIC.C Select_spell, as on the map: every known spell, those that do not work in combat in red.
          const known = actor.character.stats?.spells ?? {};
          const entries = (await Promise.all(Object.entries(known).map(async ([id, raw]) => {
            const spell = await source.spell(Number(id));
            return spell.contexts ? { spell, strength: castStrength(raw), life: combat.lifeCost(actor, spell) } : undefined;
          }))).filter(entry => entry !== undefined).sort((a, b) => a.spell.id - b.spell.id);
          const id = await selectSpell(source, dialog, title, actor.character.stats!.magic.value, entries, COMBAT_AREA,
            line => { hudStatus.textContent = line || feedback; });
          if (id === undefined) return;
          const option = options.find(option => option.item === undefined && option.spell.id === id);
          if (!option) {
            hudStatus.textContent = tr('Toto kouzlo teď nemá cíl.', 'This spell has no target now.');
            return;
          }
          selected = actor;
          beginCast(option, actor);
        } else if (actor && choice === 'item') {
          const available = options.filter(option => (option.item !== undefined) === (choice === 'item'));
          const key = await contextMenu(x, y, title, available.map((option, index) =>
            ({ value: String(index), label: optionLabel(option, actor) })), { dos: true });
          if (key === undefined) return;
          selected = actor;
          beginCast(available[Number(key)], actor);
        } else if (actor && (choice === 'wait' || choice === 'flee')) {
          selected = actor;
          setOrder({ kind: choice }, actor);
        } else if (actor && (choice === 'move' || choice === 'attack')) {
          selected = actor;
          mode = choice === 'move' ? 'move' : attack;
          casting = undefined;
          feedback = choice === 'move' ? tr('Vyber volné pole v dosahu.', 'Choose a free square in range.') : tr('Vyber nepřítele v dosahu.', 'Choose an enemy in range.');
          render();
        }
      };
      grid.dataset.mode = mode;
      grid.setAttribute('role', 'group');
      grid.setAttribute('aria-label', tr('Bojiště: šest sloupců a pět řad', 'Battlefield: six columns and five rows'));
      for (let cell = 0; cell < ROWS * COLUMNS; cell++) {
        const fighter = combat.at(cell);
        const target = active && (mode === 'move' || mode === 'melee' || mode === 'ranged'
          ? combat.valid(active, { kind: mode, cell })
          : mode === 'cast' && casting ? combat.validTarget(active, casting, cell)
            : mode === 'destination' && blinkFrom !== undefined && combat.blinkDestinations(blinkFrom).includes(cell));
        const targetLabel = tr(`Řada ${1 + Math.floor(cell / COLUMNS)}, sloupec ${1 + cell % COLUMNS}`, `Row ${1 + Math.floor(cell / COLUMNS)}, column ${1 + cell % COLUMNS}`);
        const statuses = fighter && [fighter.frozen && tr('zamrzlý', 'frozen'), fighter.blinded && tr('oslepený', 'blinded'), fighter.sleep && tr('spí', 'asleep')].filter(Boolean);
        const label = fighter ? fighter.character.name : tr('volné pole', 'free square');
        // TACTICAL.C Left_Tactical_square_object: a left click only picks a target while selecting; the keyboard
        // opens the square's menu instead of the right button.
        const square = button('', 'cell-' + cell, event => {
          if (target && active) {
            if (mode === 'cast' && casting) aim(casting, cell);
            else if (mode === 'destination' && casting && blinkFrom !== undefined) castAt(casting, blinkFrom, cell);
            else if (mode === 'move' || mode === 'melee' || mode === 'ranged') setOrder({ kind: mode, cell });
          } else if (event.detail === 0 && mode === 'select') {
            const anchor = square.getBoundingClientRect();
            void cellMenu(cell, anchor.right, anchor.top + anchor.height / 3);
          }
        });
        // DLeft_Tactical_square_object: a double click on a party member opens the inventory.
        if (fighter?.side === 'party') square.addEventListener('dblclick', () => { if (mode === 'select') void openInventory(fighter); });
        square.setAttribute('aria-disabled', String(mode !== 'select' && !target));
        square.addEventListener('contextmenu', event => {
          event.preventDefault();
          if (mode !== 'select') {
            mode = 'select'; casting = undefined; blinkFrom = undefined; feedback = ''; render();
            return;
          }
          const anchor = square.getBoundingClientRect();
          void cellMenu(cell, anchor.right, anchor.top + anchor.height / 3);
        });
        square.className = 'combat-cell';
        square.toggleAttribute('data-target', Boolean(target));
        square.toggleAttribute('data-trap', combat.traps.has(cell));
        square.toggleAttribute('data-occupied', Boolean(fighter));
        const order = fighter?.side === 'party' ? combat.orders.get(fighter.key) : undefined;
        const orderLabel = order?.kind === 'cast' && order.item !== undefined ? USE_MAGIC_ITEM
          : order ? ACTION_LABELS[order.kind] : undefined;
        const details = [...(statuses || []), ...(orderLabel ? [orderLabel] : [])];
        square.setAttribute('aria-label', [label, targetLabel, ...details, ...(combat.traps.has(cell) ? [tr('past', 'trap')] : [])].join(' · '));
        if (fighter) {
          showName(square, helpText(fighter), fighter.side === 'party' ? show => previewAttack(fighter, show) : undefined);
          const icon = icons.get(fighter.icon);
          if (icon) {
            const copy = icon.cloneNode() as HTMLCanvasElement;
            copy.getContext('2d')!.drawImage(icon, 0, 0);
            square.append(copy);
          }
          else square.append(node('span', label, 'combat-icon-fallback'));
          const symbol = order && actionIcons.get(order.kind === 'cast' && order.item !== undefined ? 'item' : order.kind);
          if (symbol) {
            const badge = node('img', '', 'combat-action-icon');
            badge.src = symbol;
            badge.alt = '';
            square.append(badge);
          }
          square.title = [label, `${fighter.character.stats!.health.value} ${LP}`, ...details].join(' · ');
          const damage = combat.living(fighter) ? lastDamage.get(fighter.key) : undefined;
          const remaining = damageUntil - performance.now();
          showDamageBadge(square, damage, remaining);
          if (damage && remaining > 0) square.setAttribute('aria-description', `${tr('Poslední zásah', 'Last hit')}: ${damage}`);
        }
        grid.append(square);
      }
      battlefield.append(grid);
      const playRound = async (automatic = false) => {
        closeContextMenu();
        if (automatic) combat.queuePracticeOrders();
        sync();
        lastDamage.clear();
        const round = combat.round;
        if (actions) {
          for (const { fighter, spell } of combat.partyCasts()) {
            if (!await actions.cast(fighter, spell)) combat.cancelOrder(fighter);
          }
        }
        combat.resolveRound();
        for (const event of combat.events) if (event.kind === 'damage') lastDamage.set(event.target, event.amount);
        if (practice) heading.textContent = tr(`Boj · kolo ${round} · průběh`, `Combat · round ${round} · in progress`);
        stage.replaceChildren(view.canvas);
        members.querySelectorAll('.combat-damage').forEach(badge => badge.remove());
        members.inert = true;
        hudStatus.textContent = '';
        body.replaceChildren(scene);
        dialog.scrollTop = 0;
        dialog.focus({ preventScroll: true });
        // A click or a key hurries the round's animation along; holding Shift runs at 4× turbo speed.
        const hurry = new AbortController();
        view.canvas.addEventListener('click', () => view.skip(), { signal: hurry.signal });
        dialog.addEventListener('keydown', event => {
          if (event.key === 'Shift') { view.speed = Math.min(view.speed, 0.25); return; }
          if (event.key !== 'Escape' && event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          view.skip();
        }, { signal: hurry.signal });
        dialog.addEventListener('keyup', event => {
          if (event.key === 'Shift' && view.speed > 0) view.speed = combatSpeed();
        }, { signal: hurry.signal });
        replaying = true;
        await view.play(combat.events, nameOf, text => { hudStatus.textContent = text; }, (fighter, health, change) => {
          if (fighter.side !== 'party') return;
          const slot = [...members.children].find(child => (child as HTMLElement).dataset.combatFocus === fighter.key);
          const fill = slot?.querySelector<HTMLElement>('.dos-vitals .health > span');
          const max = fighter.stats.health.max;
          // STATAREA.C Calculate_bar_sizes: 20 steps, at least one while alive.
          if (fill && max) fill.style.width = `${(health > 0 ? Math.min(Math.max(Math.floor(health * 20 / max), 1), 20) : 0) * 5}%`;
          // An unconscious member shows no damage, only the silhouette.
          if (slot) showDamageBadge(slot, health > 0 && !change?.down ? change?.damage : undefined, DAMAGE_LABEL_MS);
          if (change?.down) {
            const portrait = slot?.querySelector('canvas');
            const silhouette = partySlot(fighter.character, portraits.get(fighter.character.id), false,
              { health: { value: 0, max }, magic: fighter.character.stats!.magic, conditions: 1 }, slabPalette ?? uiPalette)
              .querySelector('canvas');
            if (portrait && silhouette) portrait.replaceWith(silhouette);
          }
          if (change?.down || change?.left) return replaceLeader(fighter);
        });
        hurry.abort();
        replaying = false;
        if (actions) {
          for (const event of combat.events) {
            const fallen = event.kind === 'die' ? combat.party().find(fighter => fighter.key === event.target) : undefined;
            if (fallen) await actions.died(fallen);
          }
        }
        if (combat.result === 'victory') { finish(); return; }
        damageUntil = performance.now() + DAMAGE_LABEL_MS;
        view.speed = combatSpeed();
        sync();
        view.placeTraps(combat.traps);
        if (!selected || !combat.living(selected)) selected = combat.party().find(fighter => combat.living(fighter));
        mode = 'select'; feedback = ''; render();
      };
      const resolveButton = button(tr('Začít kolo!', 'Start round!'), 'round', () => void playRound());
      resolveButton.className = 'combat-start-round';
      const quickBar = node('div', '', 'combat-quick-bar');
      const repeatOrders = () => {
        const count = combat.repeatLastOrders();
        feedback = count
          ? tr(`Zopakovány rozkazy pro ${count} členy.`, `Repeated orders for ${count} member(s).`)
          : tr('Žádné předchozí rozkazy k zopakování.', 'No previous orders to repeat.');
        render();
      };
      const repeatButton = button(tr('Opakovat (R)', 'Repeat (R)'), 'repeat', repeatOrders);
      repeatButton.className = 'combat-quick-btn';
      repeatButton.title = tr('Zopakovat rozkazy z minulého kola (R)', 'Repeat orders from the previous round (R)');
      const autoButton = button(tr('Auto-kolo', 'Auto-round'), 'auto', () => {
        combat.queueAutoOrders();
        void playRound();
      });
      autoButton.className = 'combat-quick-btn';
      autoButton.title = tr('Automaticky zaútočit zbraněmi na nejbližší nepřátele a odehrát kolo', 'Auto-attack nearest foes with weapons and play the round');
      const speedButton = button(`${tr('Rychlost', 'Speed')}: ${combatSpeedLabel()}`, 'speed', () => {
        cycleCombatSpeed();
        view.speed = combatSpeed();
        speedButton.textContent = `${tr('Rychlost', 'Speed')}: ${combatSpeedLabel()}`;
      });
      speedButton.className = 'combat-quick-btn';
      speedButton.title = tr('Přepnout rychlost animací (1× / 2× / 4× / ∞)', 'Cycle animation speed (1× / 2× / 4× / ∞)');
      quickBar.append(repeatButton, autoButton, speedButton);
      const isLocalhost = typeof location !== 'undefined'
        && (location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]');
      if (isLocalhost) {
        const winButton = button(tr('Vyhrát', 'Win'), 'win', () => {
          if (replaying || combat.result) return;
          combat.winInstantly();
          if (combat.result === 'victory') finish();
          else render();
        });
        winButton.className = 'combat-quick-btn';
        winButton.title = tr('Okamžitě zabít všechna monstra a vyhrát boj (pouze localhost)', 'Instantly kill all monsters and win combat (localhost only)');
        quickBar.append(winButton);
      }
      battlefield.append(resolveButton, quickBar);
      // Tactical keyboard shortcuts for planning (1-6 select member, A attack, M move, C spell, W wait, V view, Space round).
      dialog.onkeydown = event => {
        if (replaying || combat.result || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
        if (document.querySelector('dialog[open]:not(#combat-screen)')) return;
        const menu = document.getElementById('context-menu');
        if (menu && !menu.hidden) return;
        if (event.code === 'Escape' && mode !== 'select') {
          event.preventDefault();
          mode = 'select'; casting = undefined; feedback = ''; render();
          return;
        }
        if (/^Digit[1-6]$/.test(event.code)) {
          const member = combat.party()[Number(event.code.slice(5)) - 1];
          if (member && combat.canOrder(member)) {
            event.preventDefault();
            selected = member; mode = 'select'; casting = undefined;
            feedback = `${member.character.name}: ${tr('vybrán/a', 'selected')}.`;
            render();
          }
          return;
        }
        if (event.code === 'KeyV') { event.preventDefault(); watch(); return; }
        if (event.code === 'KeyR') { event.preventDefault(); repeatOrders(); return; }
        if (event.code === 'Space') { event.preventDefault(); void playRound(); return; }
        const actor = selected && combat.canOrder(selected) ? selected : combat.party().find(f => combat.canOrder(f));
        if (!actor) return;
        if (event.code === 'KeyW') {
          event.preventDefault();
          selected = actor; setOrder({ kind: 'wait' }, actor);
        } else if (event.code === 'KeyA') {
          const kind = combat.attackKind(actor);
          if (hasTargets(kind, actor)) {
            event.preventDefault();
            selected = actor; mode = kind; casting = undefined;
            feedback = tr('Vyber nepřítele v dosahu.', 'Choose an enemy in range.');
            render();
          }
        } else if (event.code === 'KeyM') {
          if (hasTargets('move', actor)) {
            event.preventDefault();
            selected = actor; mode = 'move'; casting = undefined;
            feedback = tr('Vyber volné pole v dosahu.', 'Choose a free square in range.');
            render();
          }
        } else if (event.code === 'KeyC' && combat.showsSpellCommand(actor)) {
          event.preventDefault();
          void (async () => {
            const options = combat.castOptions(actor);
            const known = actor.character.stats?.spells ?? {};
            const entries = (await Promise.all(Object.entries(known).map(async ([id, raw]) => {
              const spell = await source.spell(Number(id));
              return spell.contexts ? { spell, strength: castStrength(raw), life: combat.lifeCost(actor, spell) } : undefined;
            }))).filter(entry => entry !== undefined).sort((a, b) => a.spell.id - b.spell.id);
            const id = await selectSpell(source, dialog, actor.character.name, actor.character.stats!.magic.value, entries, COMBAT_AREA,
              line => { hudStatus.textContent = line || feedback; });
            if (id === undefined) return;
            const option = options.find(opt => opt.item === undefined && opt.spell.id === id);
            if (!option) { hudStatus.textContent = tr('Toto kouzlo teď nemá cíl.', 'This spell has no target now.'); return; }
            selected = actor; beginCast(option, actor);
          })();
        }
      };
      stage.replaceChildren(view.canvas, battlefield);
      body.replaceChildren(scene);
      if (practice) {
        heading.textContent = tr(`Boj · kolo ${combat.round} · rozkazy`, `Combat · round ${combat.round} · orders`);
        const tools = node('div', '', 'combat-preview-controls');
        const animations = node('select');
        animations.setAttribute('aria-label', tr('Animace nepřítele', 'Enemy animation'));
        const clips = combat.standing().filter(fighter => fighter.side === 'monster').flatMap(fighter =>
          fighter.animations.flatMap((frames, index) => frames.length && ANIMATION_LABELS[index]
            ? [{ fighter, index, key: `${fighter.key}:${index}` }] : []));
        for (const { fighter, index, key } of clips) {
          animations.add(new Option(`${fighter.character.name} (${fighter.cell + 1}) · ${ANIMATION_LABELS[index]}`, key));
        }
        if (clips.some(clip => clip.key === previewChoice)) animations.value = previewChoice;
        tools.append(button(tr('Automatické kolo', 'Automatic round'), 'auto-round', () => void playRound(true)));
        if (clips.length) tools.append(animations, button(tr('Přehrát animaci', 'Play animation'), 'preview', async () => {
          const clip = clips.find(clip => clip.key === animations.value);
          if (!clip) return;
          previewChoice = clip.key;
          sync();
          stage.replaceChildren(view.canvas);
          members.inert = true;
          body.replaceChildren(scene);
          dialog.scrollTop = 0;
          await view.preview(clip.fighter, clip.index);
          render();
          body.querySelector<HTMLButtonElement>('[data-combat-focus="preview"]')?.focus({ preventScroll: true });
        }));
        tools.append(button(END_PRACTICE, 'finish', finish));
        body.append(tools, log);
      }
      ([...body.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(item => item.dataset.combatFocus === previous)
        ?? resolveButton).focus({ preventScroll: true });
    }

    dialog.showModal();
    render();
  });
}
