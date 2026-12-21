import { rgba, type Installation } from './assets.ts';
import type { ScriptCinematic } from './campaign-script.ts';
import { Flic } from './flic.ts';
import { interfaceHdOn } from './hd.ts';
import { readPicture } from './picture.ts';
import { PixelArtUpscaler } from './upscale-gl.ts';

const WIDTH = 360, HEIGHT = 240, MAP_HEIGHT = 192;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const repaint = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
/** One VGA frame (Switch_screens waits for the 70 Hz vertical retrace). */
export const VGA_FRAME_MS = 1000 / 70;

/**
 * COLOURS.C Fade_to_black / _white and Fade_from_black / _white: Recolour_palette mixes every colour with black or white
 * in steps of 10 %, three frames each; out 10 % … 100 % (10 steps, 0.43 s), back in 100 % … 0 % (11 steps, 0.47 s).
 * Measured in a recording of the released game (grafika/konec.mp4): 0.40–0.47 s to and from black. A shade over the
 * picture with the step as its opacity mixes the same way.
 */
export async function paletteFade(shade: HTMLElement, colour: string, entering: boolean) {
  shade.style.backgroundColor = colour;
  const steps = entering ? [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0] : [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  for (const step of steps) {
    shade.style.opacity = String(step / 100);
    await wait(3 * VGA_FRAME_MS);
  }
}

export class Cinematic implements ScriptCinematic {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer = document.createElement('canvas');
  private readonly pictures = new Map<number, Promise<ReturnType<typeof readPicture>>>();
  private palette: Uint8Array;
  private animation?: { flic: Flic; x: number; y: number; mode: number; backdrop?: ImageData };
  /** HD mode: every picture upscaled on the GPU onto a canvas over the original one, which stays hidden. */
  private hd?: PixelArtUpscaler;

  constructor(private source: Installation, private canvas: HTMLCanvasElement, private shade: HTMLElement,
    private next: HTMLButtonElement, palette: Uint8Array, private diagnostic: (message: string) => void) {
    this.ctx = canvas.getContext('2d')!;
    this.palette = palette;
    if (interfaceHdOn()) {
      try {
        this.hd = new PixelArtUpscaler();
        this.hd.canvas.className = 'cinematic-hd';
        this.hd.canvas.setAttribute('aria-hidden', 'true');
        this.hd.canvas.hidden = true;
        canvas.after(this.hd.canvas);
        canvas.style.visibility = 'hidden';
      } catch {
        this.hd = undefined;
      }
    }
  }

  /** Shows what the original canvas holds now, upscaled in HD mode. */
  private present() {
    if (!this.hd) return;
    this.hd.canvas.hidden = this.canvas.hidden;
    if (!this.canvas.hidden) this.hd.render(this.canvas);
  }

  picture(id: number) {
    let result = this.pictures.get(id);
    if (!result) {
      result = this.source.entry('PICTURE', id).then(readPicture);
      this.pictures.set(id, result);
    }
    return result;
  }

  /** SCRIPT.C load_pal: replaces the active palette for subsequent fill_screen and FLIC frames. */
  async loadPalette(id: number) {
    try {
      this.palette = await this.source.palette(id);
    } catch (error) {
      this.diagnostic(`Paleta ${id}: ${String(error)}`);
    }
  }

  async background(picture?: number, color?: number, x = 0, y = 0) {
    this.ctx.clearRect(0, 0, WIDTH, HEIGHT);
    this.canvas.hidden = picture === undefined && color === undefined;
    if (picture !== undefined) {
      try {
        const { image, palette } = await this.picture(picture);
        this.palette = palette;
        this.ctx.fillStyle = '#000';
        this.ctx.fillRect(0, 0, WIDTH, y + image.height <= MAP_HEIGHT ? MAP_HEIGHT : HEIGHT);
        this.ctx.putImageData(new ImageData(rgba(image.frames[0], palette), image.width, image.height), x, y);
      } catch (error) {
        this.canvas.hidden = true;
        this.diagnostic(`Obrázek ${picture}: ${String(error)}`);
      }
    } else if (color !== undefined) {
      // SCRIPT.C Fill_screen_script_command_handler: clears the 360 × 192 map area, leaving the status bar below.
      const [r, g, b] = this.palette.subarray(color * 3, color * 3 + 3);
      this.ctx.fillStyle = color === 0 ? '#000' : `rgb(${r} ${g} ${b})`;
      this.ctx.fillRect(0, 0, WIDTH, MAP_HEIGHT);
    }
    this.present();
  }

  async start(id: number, x: number, y: number, mode: number) {
    this.stop();
    try {
      const bytes = await this.source.flic(id);
      const full = (mode & 0x7f) === 3;
      const backdrop = full ? undefined : this.ctx.getImageData(0, 0, WIDTH, HEIGHT);
      this.animation = { flic: new Flic(bytes, this.palette), x, y, mode, backdrop };
    } catch (error) {
      this.diagnostic(`Animace ${id}: ${String(error)}`);
    }
  }

  async play(frames?: number, repetitions = 1) {
    const animation = this.animation;
    if (!animation) return;
    const { flic, x, y, mode, backdrop } = animation;
    const full = (mode & 0x7f) === 3;
    const width = Math.min(flic.width, WIDTH - x);
    const height = Math.min(flic.height, (full ? HEIGHT : MAP_HEIGHT) - y);
    if (width <= 0 || height <= 0) return;
    // OUTSIDE_MAP_PLAY_MODE covers only the animation's own area; the status area below a 360 × 192 one stays visible.
    if (full) this.ctx.clearRect(0, 0, WIDTH, HEIGHT);
    const base = backdrop ?? this.ctx.getImageData(0, 0, WIDTH, HEIGHT);
    this.layer.width = flic.width;
    this.layer.height = flic.height;
    const layer = this.layer.getContext('2d')!;
    let deadline = performance.now();
    try {
      for (let frame = 0; frame < (frames ?? flic.frames * repetitions); frame++) {
        flic.next(!(mode & 0x80));
        this.palette = flic.palette;
        if (full) {
          this.ctx.fillStyle = '#000';
          this.ctx.fillRect(x, y, width, height);
        } else this.ctx.putImageData(base, 0, 0);
        const pixels = new ImageData(rgba(flic.pixels, flic.palette, full ? undefined : 0), flic.width, flic.height);
        layer.putImageData(pixels, 0, 0);
        this.ctx.drawImage(this.layer, 0, 0, width, height, x, y, width, height);
        this.canvas.hidden = false;
        this.present();
        deadline += flic.frameMs;
        // Give each decoded frame a paint, compensating for timer and drawing overhead without dropping frames.
        await wait(Math.max(0, deadline - performance.now() - 8));
        await repaint();
      }
    } catch (error) {
      this.stop();
      this.diagnostic(String(error));
    }
  }

  stop() { this.animation = undefined; }

  async pause(ticks: number) {
    if (ticks > 0) {
      await wait(ticks * 1000 / 60);
      return;
    }
    // SCRIPT.C Pause 0 -> Wait_4_user: wait for any click or key without an extra web button.
    const host = this.canvas.parentElement;
    host?.toggleAttribute('data-waiting', true);
    await new Promise<void>(resolve => {
      const done = (event: Event) => {
        if (event instanceof KeyboardEvent) {
          if (event.repeat || !['Enter', ' ', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.stopPropagation();
        }
        if (event instanceof PointerEvent && event.button !== 0) return;
        event.preventDefault();
        window.removeEventListener('pointerup', done, true);
        window.removeEventListener('keydown', done, true);
        resolve();
      };
      window.addEventListener('pointerup', done, true);
      window.addEventListener('keydown', done, true);
    });
    host?.toggleAttribute('data-waiting', false);
  }

  async fade(color: 'black' | 'white', entering: boolean) {
    await paletteFade(this.shade, color, entering);
  }

  close() {
    this.stop();
    this.canvas.hidden = true;
    this.canvas.style.visibility = '';
    this.hd?.canvas.remove();
    this.hd?.dispose();
    this.hd = undefined;
    this.next.hidden = true;
    this.shade.style.opacity = '0';
  }
}
