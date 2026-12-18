// MAINMENU.C Options window: five number bars stored in ALBION.INI, here in localStorage.
export interface OptionBar { key: keyof Options; text: number; fallback: string; min: number; max: number }

export interface Options {
  /** SOUND_Set_MIDI_volume, 0–127. */
  music: number;
  /** SOUND_Set_digital_volume, 0–127. */
  sound: number;
  /** Window_3D_size, 0–100 % of the 3D window. */
  window3D: number;
  /** COMOBS.C Combat_display_detail_level, 1–5 (default 3). */
  combatDetail: number;
  /** STATAREA.C Combat_message_speed, 1–50 updates a combat message stays at least (default 10). */
  messageSpeed: number;
}

// Draw_Options_object: texts 741, 742, 743, 415 and 416 above the bars at y 22, 49, 76, 103 and 130.
export const OPTION_BARS: OptionBar[] = [
  { key: 'music', text: 741, fallback: 'Hlasitost hudby', min: 0, max: 127 },
  { key: 'sound', text: 742, fallback: 'Hlasitost zvuků', min: 0, max: 127 },
  { key: 'window3D', text: 743, fallback: 'Velikost 3D okna', min: 0, max: 100 },
  { key: 'combatDetail', text: 415, fallback: 'Úroveň detailů v boji', min: 1, max: 5 },
  { key: 'messageSpeed', text: 416, fallback: 'Rychlost textů v boji', min: 1, max: 50 },
];

const DEFAULTS: Options = { music: 76, sound: 127, window3D: 100, combatDetail: 3, messageSpeed: 10 };
const STORAGE_KEY = 'albion-options';

function read(): Options {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    const options = { ...DEFAULTS };
    if (stored && typeof stored === 'object') {
      for (const bar of OPTION_BARS) {
        const value = (stored as Record<string, unknown>)[bar.key];
        if (typeof value === 'number' && Number.isFinite(value)) options[bar.key] = Math.max(bar.min, Math.min(bar.max, Math.round(value)));
      }
    } else {
      // The port's earlier music volume (0–100 %).
      const music = Number(localStorage.getItem('albion-music-volume'));
      if (localStorage.getItem('albion-music-volume') !== null && Number.isFinite(music)) options.music = Math.round(music * 127 / 100);
    }
    return options;
  } catch {
    return { ...DEFAULTS };
  }
}

let current = read();
const listeners = new Set<(options: Options) => void>();

export function options(): Readonly<Options> { return current; }

export function setOptions(next: Options) {
  current = { ...next };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* This session only. */ }
  for (const listener of listeners) listener(current);
}

export function onOptions(listener: (options: Options) => void) {
  listeners.add(listener);
  listener(current);
}
