/**
 * The 3D shade tables of 3D_PREP.C: for every shade level, which palette colour a colour turns into on its way to the
 * labyrinth's target colour (Calculate_shade_table), and for a see-through wall which colour the background behind it
 * turns into (Calculate_shade_tables_for_transparent_walls). Colours are matched as FINDCOL.C does, among the colours
 * COLOURS.C Protect_colours leaves free.
 */

// COLOURS.H BLINK, protected on every palette.
const BLINK = 193;
// COLOURS.C Protect_colours: the colours a palette cycles through COLOURS.C Colour_cycle_forward_2D.
const PROTECTED = new Map<number, [number, number][]>([
  [1, [[153, 7], [176, 5], [181, 11]]], [2, [[153, 7], [176, 5], [181, 11]]], [47, [[153, 7], [176, 5], [181, 11]]],
  [6, [[176, 5], [181, 11]]],
  [26, [[180, 12]]],
  [31, [[16, 64]]],
]);
// COLOURS.C Cycle_colours: the palettes that cycle in 3D through the shade table (Colour_cycle_forward_3D).
const TABLE_CYCLES = new Map<number, [number, number][]>([
  [3, [[64, 4], [68, 12]]], [55, [[64, 4], [68, 12]]],
  [14, [[176, 4], [180, 12]]], [25, [[176, 4], [180, 12]]], [49, [[176, 4], [180, 12]]], [51, [[176, 4], [180, 12]]],
  [15, [[88, 8]]],
]);
// 3D_PREP.C MAX_3D_SHADE_LEVELS: levels 0 (as drawn) to 63 (colour 0).
export const SHADE_LEVELS = 64;

type Entry = { r: number; g: number; b: number; index: number };

/** FINDCOL.C Prepare_colour_find and Find_closest_colour: the free colours sorted by green (SORT.C Shellsort), found
 *  by a binary search on green and a search outwards from there by the squared distance. */
export class ColourFinder {
  private readonly sorted: Entry[] = [];

  constructor(palette: Uint8Array, paletteId: number) {
    const blocked = new Set<number>([BLINK]);
    for (const [start, size] of PROTECTED.get(paletteId) ?? []) for (let i = start; i < start + size; i++) blocked.add(i);
    for (let i = 0; i < 256; i++) {
      if (!blocked.has(i)) this.sorted.push({ r: palette[i * 3] ?? 0, g: palette[i * 3 + 1] ?? 0, b: palette[i * 3 + 2] ?? 0, index: i });
    }
    // SORT.C Shellsort with Compare_colours (A.G > B.G); the order of equal greens decides ties as in the original.
    const data = this.sorted, number = data.length;
    const swap = (a: number, b: number) => { const t = data[a]; data[a] = data[b]; data[b] = t; };
    let inc = number;
    while (number > 1 && inc > 1) {
      inc = Math.floor(inc / 2);
      for (let l = 0; l < number - inc; l++) {
        if (data[l].g > data[l + inc].g) {
          swap(l, l + inc);
          for (let ps = l - inc; ps >= 0;) {
            if (data[ps].g > data[ps + inc].g) {
              swap(ps, ps + inc);
              ps -= inc;
            } else ps = -1;
          }
        }
      }
    }
  }

  find(red: number, green: number, blue: number) {
    const s = this.sorted, count = s.length;
    if (!count) return 0;
    let left = 0, right = count - 1, middle = 0;
    for (;;) {
      middle = Math.trunc((left + right) / 2);
      if (green < s[middle].g) {
        if (middle - 1 < left) break;
        right = middle - 1;
      } else {
        if (middle + 1 > right) break;
        left = middle + 1;
      }
      if (green === s[middle].g) {
        right = middle;
        break;
      }
    }
    middle = Math.abs(s[left].g - green) < Math.abs(s[right].g - green) ? left : right;
    const distance = (entry: Entry, greenSquare: number) =>
      greenSquare + (entry.r - red) ** 2 + (entry.b - blue) ** 2;
    let diff = distance(s[middle], (s[middle].g - green) ** 2);
    if (diff) {
      left = middle;
      right = middle;
      for (;;) {
        if (left > 0) {
          left--;
          const greenSquare = (s[left].g - green) ** 2;
          if (greenSquare > diff) left = -1;
          else {
            const leftDiff = distance(s[left], greenSquare);
            if (leftDiff < diff) {
              middle = left;
              if (!leftDiff) break;
              diff = leftDiff;
            }
          }
        }
        if (right < count - 1) {
          right++;
          const greenSquare = (s[right].g - green) ** 2;
          if (greenSquare > diff) right = count;
          else {
            const rightDiff = distance(s[right], greenSquare);
            if (rightDiff < diff) {
              middle = right;
              if (!rightDiff) break;
              diff = rightDiff;
            }
          }
        }
        if (left <= 0 && right >= count - 1) break;
      }
    }
    return s[middle].index;
  }
}

/** C integer interpolation towards a target: ((value - target) * part) / 64 + target, truncated towards zero. */
const towards = (value: number, target: number, part: number) => Math.trunc((value - target) * part / 64) + target;

/**
 * 3D_PREP.C Calculate_shade_table: 64 rows of 256 colour numbers. Level 0 leaves every colour, levels 1–62 move the
 * first `shaded` colours (192, in cities and the wilderness all 256) (64 − level) / 64 of the way back from the target
 * colour and take the closest free palette colour, level 63 turns them into colour 0. The other colours stay as they are.
 */
export function shadeTable(palette: Uint8Array, paletteId: number, target: readonly number[], shaded: number) {
  const finder = new ColourFinder(palette, paletteId);
  const table = new Uint8Array(SHADE_LEVELS * 256);
  for (let level = 0; level < SHADE_LEVELS; level++) {
    for (let j = 0; j < 256; j++) {
      let colour = j;
      if (j < shaded && level === SHADE_LEVELS - 1) colour = 0;
      else if (j < shaded && level > 0) {
        colour = finder.find(towards(palette[j * 3], target[0], 64 - level), towards(palette[j * 3 + 1], target[1], 64 - level),
          towards(palette[j * 3 + 2], target[2], 64 - level));
      }
      table[level * 256 + j] = colour;
    }
  }
  return table;
}

/** 3D_PREP.C Calculate_shade_tables_for_transparent_walls: the background colour halfway to the wall's colour. */
export function transparentTable(palette: Uint8Array, paletteId: number, colour: number) {
  const finder = new ColourFinder(palette, paletteId);
  const target = [0, 1, 2].map(channel => palette[colour * 3 + channel] ?? 0);
  return Uint8Array.from({ length: 256 }, (_, j) =>
    finder.find(towards(palette[j * 3], target[0], 32), towards(palette[j * 3 + 1], target[1], 32), towards(palette[j * 3 + 2], target[2], 32)));
}

/** Whether a palette cycles its colours in 3D through the shade table rather than the palette. */
export function cyclesThroughTable(paletteId: number) {
  return TABLE_CYCLES.has(paletteId);
}

/** 3D_PREP.C Colour_cycle_forward_3D, `step` times: every level but the last moves its cycled entries one on. */
export function cycledShadeTable(table: Uint8Array, paletteId: number, step: number) {
  const ranges = TABLE_CYCLES.get(paletteId);
  if (!ranges || !step) return table;
  const cycled = table.slice();
  for (let level = 0; level < SHADE_LEVELS - 1; level++) {
    for (const [start, size] of ranges) {
      for (let j = 0; j < size; j++) {
        cycled[level * 256 + start + j] = table[level * 256 + start + ((j - step) % size + size) % size];
      }
    }
  }
  return cycled;
}
