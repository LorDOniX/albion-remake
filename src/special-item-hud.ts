import { indexedImage } from './assets.ts';
import { language, tr } from './lang.ts';
import { STEPS_PER_HOUR } from './party.ts';
import { SPECIAL_ITEM_SYMBOLS } from './special-item-symbols.ts';
import type { EventProgress } from './state.ts';
import { hdArt, interfaceHdOn } from './hd.ts';
import { imageCanvas } from './ui.ts';

const COMPASS = 1 << 0, MONSTER_EYE = 1 << 1, CLOCK = 1 << 3;
const MASK = COMPASS | MONSTER_EYE | CLOCK;
const TURN = Math.PI * 2;
const DIRECTIONS = language === 'en' ? ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']
  : ['sever', 'severovýchod', 'východ', 'jihovýchod', 'jih', 'jihozápad', 'západ', 'severozápad'];

function frames(key: keyof typeof SPECIAL_ITEM_SYMBOLS, palette: Uint8Array) {
  const [width, height, count, encoded] = SPECIAL_ITEM_SYMBOLS[key];
  const pixels = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
  const image = indexedImage(pixels, width, height, count, false, key);
  return Array.from({ length: count }, (_, frame) => hdArt(imageCanvas(image, palette, 0, frame)));
}

/** SPECITEM.C: fixed positions, compass marker animation, eye frames and the clock's own pixel digits. */
export class SpecialItemHud {
  private graphics?: ReturnType<typeof this.loadGraphics>;
  private lastFrame = '';
  private lastLabel = '';

  constructor(private canvas: HTMLCanvasElement) {}

  private loadGraphics(palette: Uint8Array) {
    return {
      // In HD mode the sprites are upscaled 4× (hd.ts hdArt) and the canvas has four times the pixels.
      hd: interfaceHdOn(),
      compass: frames('compass', palette)[0],
      compassBit: frames('compassBit', palette),
      eye: frames('eye', palette),
      clock: frames('clock', palette)[0],
      digits: frames('digits', palette),
    };
  }

  hide() { if (!this.canvas.hidden) this.canvas.hidden = true; }

  draw(progress: EventProgress, palette: Uint8Array, yaw: number | undefined, watching: () => boolean, now: number) {
    const flags = (progress.specialItems ?? 0) & (yaw === undefined ? MONSTER_EYE | CLOCK : MASK);
    if (!flags) { this.hide(); return; }
    if (this.canvas.hidden) this.canvas.hidden = false;
    // These sprites all use the common colours, so changing map palettes does not change the HUD.
    if (this.graphics && this.graphics.hd !== interfaceHdOn()) {
      this.graphics = undefined;
      this.lastFrame = '';
    }
    const graphics = this.graphics ??= this.loadGraphics(palette);
    const direction = flags & COMPASS ? (Math.round(-(yaw ?? 0) * 60 / TURN) % 60 + 60) % 60 : 0;
    const pulse = flags & COMPASS ? Math.floor(now * 18 / 1000) % 8 : 0;
    const eye = Number(Boolean(flags & MONSTER_EYE) && watching());
    const hour = flags & CLOCK ? progress.hour ?? 0 : 0;
    const minute = flags & CLOCK ? Math.floor((progress.clockStep ?? 0) * 60 / STEPS_PER_HOUR) : 0;
    const key = `${flags}:${direction}:${pulse}:${eye}:${hour}:${minute}`;
    if (key === this.lastFrame) return;
    this.lastFrame = key;

    const scale = graphics.compass.width / SPECIAL_ITEM_SYMBOLS.compass[0];
    if (this.canvas.width !== 32 * scale) {
      this.canvas.width = 32 * scale;
      this.canvas.height = 94 * scale;
    }
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // Positions in original pixels; an HD sprite has its own size already.
    const put = (art: HTMLCanvasElement, x: number, y: number) => ctx.drawImage(art, x * scale, y * scale);
    const labels: string[] = [];
    if (flags & COMPASS) {
      const angle = direction * TURN / 60;
      put(graphics.compass, 2, 0);
      put(graphics.compassBit[pulse], 2 + Math.trunc(12 + 11 * Math.sin(angle)), Math.trunc(12 - 11 * Math.cos(angle)));
      labels.push(`${tr('Kompas', 'Compass')}: ${DIRECTIONS[Math.round(direction / 7.5) % 8]}`);
    }
    if (flags & MONSTER_EYE) {
      put(graphics.eye[eye], 0, 35);
      labels.push(eye ? tr('Oko monstra: nepřítel vidí družinu', 'Monster eye: an enemy sees the party') : tr('Oko monstra: klid', 'Monster eye: calm'));
    }
    if (flags & CLOCK) {
      put(graphics.clock, 0, 69);
      const digits = [Math.floor(hour / 10), hour % 10, Math.floor(minute / 10), minute % 10];
      [2, 8, 16, 22].forEach((x, index) => put(graphics.digits[digits[index]], x, 79));
      labels.push(`${tr('Hodiny', 'Clock')}: ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
    }
    const label = labels.join('. ');
    if (label !== this.lastLabel) {
      this.lastLabel = label;
      this.canvas.setAttribute('aria-label', label);
    }
  }
}
