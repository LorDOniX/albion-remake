import { rgba, type SpriteFrame } from './assets.ts';
import { hdImageCanvas } from './hd.ts';
import { tr } from './lang.ts';

export const COMBAT_PALETTES = [23, 24, 27, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 52, 53, 54];
export const COMBAT_FRAME_MS = 110;
export const MAGIC_BURST_MS = 500;
export const MAGIC_BURST_DELAY = 2 * COMBAT_FRAME_MS;
export const MAGIC_SOUND = { sample: 38, volume: 100, variability: 50, frequency: 0 };
export const ANIMATION_LABELS = [tr('Pohyb', 'Move'), tr('Útok zblízka', 'Close-range attack'), tr('Útok na dálku', 'Long-range attack'),
  tr('Kouzlo', 'Spell'), tr('Zásah', 'Hit'), tr('Smrt', 'Death'), tr('Nástup', 'Appear'), tr('Ústup', 'Retreat')];

export function monsterFrame(frame: SpriteFrame, palette: Uint8Array, shadow: boolean) {
  // HD pack (hd.ts): the upscaled frame, a shadow frame as its outline in black.
  const hd = hdImageCanvas({ width: frame.width, height: frame.height, frames: [frame.pixels], key: frame.key }, palette, 0);
  if (hd) {
    if (shadow) {
      const ctx = hd.getContext('2d')!;
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, hd.width, hd.height);
    }
    return hd;
  }
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const pixels = rgba(frame.pixels, palette, 0);
  // MONGFX alternates coloured sprite frames with their shadow masks.
  if (shadow) for (let index = 0; index < pixels.length; index += 4) {
    pixels[index] = pixels[index + 1] = pixels[index + 2] = 0;
  }
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
  return canvas;
}

export function paintMagicBurst(ctx: CanvasRenderingContext2D, x: number, y: number, elapsed: number) {
  if (elapsed < 0 || elapsed >= MAGIC_BURST_MS) return;
  const progress = elapsed / MAGIC_BURST_MS;
  ctx.save();
  ctx.strokeStyle = '#8fd4ff';
  ctx.globalAlpha = 1 - progress;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, 6 + progress * 26, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
