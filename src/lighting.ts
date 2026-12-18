/*
 * Light and darkness of maps, ported from MAP.C (day and night palettes), 2D_MAP.C (2D light state) and 3D_MAP.C
 * (3D shade factor). A map is always light, always dark (lit only by the light spell and carried light) or changes
 * with the hour between a night and a day palette. COLOURS.C cycles colour ranges of some palettes with the map's
 * animation period. Pure functions; the scenes apply the results.
 */
export const ALWAYS_LIGHT = 0;
export const ALWAYS_DARK = 1;
export const CHANGING_LIGHT = 2;

// MAP.C Second_map_palette_nrs: the night palette of a changing-light map, by its own palette (0 = the same).
const SECOND_PALETTES = [
  47, 47, 55, 48, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 49, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 49, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  49, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];
// MAP.C Get_target_map_blending_percentage: below 100 black to night, above 100 night to day.
const BLENDING = [50, 50, 50, 50, 75, 100, 125, 150, 175, 200, 200, 200,
  200, 200, 200, 200, 200, 175, 150, 125, 100, 75, 50, 50];
// 3D_MAP.C: the 3D engine's shade factor runs up to 4096 − 3000.
const MAX_SHADE_FACTOR = 4096 - 3000;
const ISKAI_RACE = 1;
// COLOURS.C Cycle_colours: the colour ranges (first, count) each palette moves forward.
const MAP_2D = [[153, 7], [176, 5], [181, 11]];
const SHADED_3D = [[176, 4], [180, 12]];
const CYCLES = new Map<number, number[][]>([
  [1, MAP_2D], [2, MAP_2D], [47, MAP_2D],
  [3, [[64, 4], [68, 12]]], [55, [[64, 4], [68, 12]]],
  [6, [[176, 5], [181, 11]]],
  [14, SHADED_3D], [25, SHADED_3D], [49, SHADED_3D], [51, SHADED_3D],
  [15, [[88, 8]]],
  [26, [[180, 4], [184, 4], [188, 4]]],
  [31, [[16, 64]]],
]);
// MAP.C Update_map_stuff counts system ticks at 60 a second; a period of 150 or more stops animation.
const TICKS_PER_SECOND = 60;

/** The light state of a map from its header flags (MAP.H LIGHT_STATUS). */
export function lightState(flags: number) {
  return flags & 3;
}

/** The second palette loaded for a changing-light map. */
export function nightPalette(paletteId: number) {
  return SECOND_PALETTES[paletteId - 1] || paletteId;
}

/** The day/night blending percentage of the hour. */
export function dayBlending(hour: number) {
  return BLENDING[((Math.floor(hour) % 24) + 24) % 24];
}

/** COLOURS.C Blend_palette over the map colours 1–191: 0 % is the source, 100 % the target. */
export function blendPalette(base: Uint8Array, source: Uint8Array, target: Uint8Array, percent: number) {
  const palette = base.slice();
  for (let i = 3; i < 192 * 3; i++) palette[i] = Math.trunc((source[i] - target[i]) * (100 - percent) / 100) + target[i];
  return palette;
}

/** 2D_MAP.C Get_target_2D_light_state: light spell or carried light, an Iskai leader sees 25 % more. */
export function lightStrength(spell: number, carried: number, leaderRace?: number) {
  const strength = Math.min(Math.max(spell, carried), 100);
  return leaderRace === ISKAI_RACE ? Math.min(strength + 25, 100) : strength;
}

/** The map palette as Blend_map_palette and Set_2D_light_state leave it. */
export function mapPalette(state: number, day: Uint8Array, night: Uint8Array, blending: number, strength: number, is3D: boolean) {
  const black = new Uint8Array(day.length);
  if (state === CHANGING_LIGHT) {
    return blending < 100 ? blendPalette(day, black, night, blending) : blendPalette(day, night, day, blending - 100);
  }
  // In 3D, darkness comes from the shade factor instead of the palette.
  if (state === ALWAYS_DARK && !is3D) return blendPalette(day, black, day, strength);
  return day;
}

/** Debug full light (not in the original): the highest shade factor the engine takes, so the fog all but vanishes. */
export const FULL_LIGHT_SHADE = MAX_SHADE_FACTOR - 1;

/** 3D_MAP.C Get_target_shade_factor: how far the party sees, up to the labyrinth's maximum. */
export function targetShadeFactor(state: number, labShadeFactor: number, strength: number) {
  const max = Math.max(0, MAX_SHADE_FACTOR - labShadeFactor);
  if (state !== ALWAYS_DARK) return max;
  // A non-linear curve compressed to 75 % and lifted by 25 %, against the 3D distortion.
  const f = Math.trunc(max * 3 / 4);
  return Math.trunc((Math.trunc(strength * strength / -200) + strength) * Math.trunc(f / 50)) + Math.trunc(max / 4);
}

/** 3D_MAP.C Update_shade_factor: the shade factor moves towards its target by at most 20 a frame. */
export function nextShadeFactor(current: number, target: number) {
  const delta = target - current;
  return Math.abs(delta) < 20 ? target : current + Math.sign(delta) * 20;
}

/** The 3D engine's shading strength (I3DM.Shade_factor): the lower, the farther the party sees. */
export function engineShade(shadeFactor: number) {
  return MAX_SHADE_FACTOR - Math.max(0, Math.min(shadeFactor, MAX_SHADE_FACTOR - 1));
}

// 3D_PREP.C: shade levels 0 (unshaded) to 63 (dark); 3D_MAP.C Shade_offsets of the north, west, south and east sides.
const MAX_SHADE_LEVEL = 63;
const SIDE_SHADE_OFFSETS = [-20, -1, -18, 0];

/** 3DM GetShadeTable with 3D_PREP.C Calculate_shade_function: the shade level at a depth in squares. */
export function shadeLevel(shade: number, depth: number, squareSize: number, start: number, step: number, offset = 0) {
  // The depth in 3DM units (2 per cm) times the shade factor, shifted by ShadeLog 11.
  const index = Math.min(Math.max(Math.floor(shade * depth * squareSize / 1024), 0), 1023);
  const level = index < start ? 0 : step ? Math.min(Math.floor((index - start) / step), MAX_SHADE_LEVEL) : MAX_SHADE_LEVEL;
  return Math.max(level + offset, 0);
}

/** 3D_MAP.C Init_3DM_library: the shade offset of a wall side (0 north, 1 west, 2 south, 3 east). */
export function wallShadeOffset(side: number, deviation: number) {
  return Math.trunc(SIDE_SHADE_OFFSETS[side] * deviation / 100) || 0;
}

/** MAP.C Update_map_stuff: how many animation periods have passed, 0 when the map does not animate. */
export function animationTick(time: number, animationTicks: number) {
  return animationTicks >= 150 ? 0 : Math.floor(time * TICKS_PER_SECOND / (1000 * animationTicks));
}

/** COLOURS.C Colour_cycle_forward, repeated step times: each colour of a range takes the one before it. */
export function cyclePalette(palette: Uint8Array, paletteId: number, step: number) {
  const ranges = CYCLES.get(paletteId);
  if (!ranges || !step) return palette;
  const cycled = palette.slice();
  for (const [start, size] of ranges) {
    for (let j = 0; j < size; j++) {
      const from = start + ((j - step) % size + size) % size;
      cycled.set(palette.subarray(from * 3, from * 3 + 3), (start + j) * 3);
    }
  }
  return cycled;
}

/** Whether an image shows colours the palette cycles. */
export function usesCycledColours(paletteId: number, frames: readonly Uint8Array[]) {
  const ranges = CYCLES.get(paletteId);
  return Boolean(ranges) && frames.some(pixels => pixels.some(index =>
    ranges!.some(([start, size]) => index >= start && index < start + size)));
}
