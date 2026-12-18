// The story page (story/) reads the campaign table of docs/ALBION-POKRYTI-KAMPANE.md, so the notes stay the only source.
// Here the table becomes chapters of segments, each with the order of maps from its title.

/** A map of a route, or a group of maps the segment visits in any order (e.g. 143–148 on Gratogel). */
export type RouteStep = number | number[];

export interface StorySegment {
  id: string;
  number: string;
  title: string;
  heading: string;
  route: RouteStep[];
  text: string;
  verified: boolean;
}

export interface StoryChapter {
  id: string;
  number: number;
  title: string;
  /** The title in the English game (the save names); the story page and the ids keep the Czech one. */
  en: string;
  segments: StorySegment[];
}

// The original names no chapters; these group the table's segments along the journey. A segment joins the first
// chapter one of whose prefixes starts its title. `en` is the title in the English game.
const CHAPTERS: { title: string; en: string; prefixes: string[] }[] = [
  { title: 'Toronto a havárie', en: 'Toronto and the crash', prefixes: ['Toronto (', 'Odlet z Toronta'] },
  { title: 'Jirinaar a vyšetření vraždy', en: 'Jirinaar and the murder case', prefixes: ['Giria', 'Jirinaar', 'Vyšetření vraždy'] },
  { title: 'Gratogel', en: 'Gratogel', prefixes: ['Gratogel'] },
  { title: 'Maini', en: 'Maini', prefixes: ['Maini'] },
  { title: 'Dji Cantos', en: 'Dji Cantos', prefixes: ['Dji Cantos ('] },
  { title: 'Umajo', en: 'Umajo', prefixes: ['Umajo: Konny'] },
  { title: 'Toronto: zajetí a reaktor', en: 'Toronto: captivity and the reactor', prefixes: ['Toronto: '] },
  { title: 'Kenget Kamulos', en: 'Kenget Kamulos', prefixes: ['Kenget Kamulos'] },
  { title: 'Umajo: testovací sklepení a Semínko', en: 'Umajo: testing cellars and the Seed', prefixes: ['Umajo', 'Dji Cantos, oba svitky'] },
  { title: 'Návrat na Toronto a konec', en: 'Back to Toronto and the end', prefixes: ['Toronto,'] },
];

// Segments whose title lists no maps; the route comes from their text.
const ROUTES = new Map<string, RouteStep[]>([
  ['Jirinaar, Sebainah a Drirr', [110, 113]],
]);

export function slug(text: string) {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Map numbers in parentheses: "(300)", "(165 → 166 → 111)", "(201 → 143–148 → 141)". */
export function parseRoute(title: string): RouteStep[] {
  const route: RouteStep[] = [];
  for (const [, group] of title.matchAll(/\(([\d\s→–-]+)\)/g)) {
    for (const part of group.split('→')) {
      const range = /^\s*(\d+)\s*[–-]\s*(\d+)\s*$/.exec(part);
      if (range) {
        const [from, to] = [Number(range[1]), Number(range[2])];
        route.push(Array.from({ length: to - from + 1 }, (_, i) => from + i));
      } else if (/^\s*\d+\s*$/.test(part)) route.push(Number(part));
    }
  }
  return route;
}

export function routeMaps(route: RouteStep[]) {
  return [...new Set(route.flat())];
}

export function parseStory(markdown: string) {
  const lines = markdown.split('\n');
  const intro = lines.slice(1, lines.findIndex(line => line.startsWith('## '))).join('\n').trim();
  const header = lines.findIndex(line => /^\|\s*Úsek\s*\|/.test(line));
  const rows: { title: string; text: string }[] = [];
  for (let i = header + 2; header >= 0 && i < lines.length && lines[i].startsWith('|'); i++) {
    const cells = lines[i].split('|').slice(1, -1).map(cell => cell.trim());
    if (cells.length >= 2) rows.push({ title: cells[0], text: cells.slice(1).join(' | ') });
  }
  const chapters: StoryChapter[] = CHAPTERS.map((chapter, index) => ({
    id: `kapitola-${index + 1}`, number: index + 1, title: chapter.title, en: chapter.en, segments: [],
  }));
  const others: StoryChapter = { id: `kapitola-${CHAPTERS.length + 1}`, number: CHAPTERS.length + 1, title: 'Další úseky', en: 'Other parts',
    segments: [] };
  const ids = new Set<string>();
  for (const { title, text } of rows) {
    const index = CHAPTERS.findIndex(chapter => chapter.prefixes.some(prefix => title.startsWith(prefix)));
    const chapter = chapters[index] ?? others;
    const heading = title.replace(/\s*\([\d\s→–-]+\)/g, '').trim();
    let id = slug(heading);
    for (let n = 2; ids.has(id); n++) id = `${slug(heading)}-${n}`;
    ids.add(id);
    chapter.segments.push({
      id, title, heading, text, number: `${chapter.number}.${chapter.segments.length + 1}`,
      route: ROUTES.get(title) ?? parseRoute(title),
      verified: /^Ověřen/.test(text),
    });
  }
  if (others.segments.length) chapters.push(others);
  return { intro, chapters: chapters.filter(chapter => chapter.segments.length) };
}
