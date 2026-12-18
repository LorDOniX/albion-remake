// Which part of the campaign the party is in, for the saved games: the segments of the campaign table
// (docs/ALBION-POKRYTI-KAMPANE.md, as the story page reads it) with the maps of their routes, in the order of the journey.
// The original game names no places; the save list uses the segment's heading and the save name its chapter.
import campaign from '../docs/ALBION-POKRYTI-KAMPANE.md?raw';
import { language, tr } from './lang.ts';
import { parseStory, routeMaps } from './story-data.ts';

const SEGMENTS = parseStory(campaign).chapters.flatMap(chapter => chapter.segments.map(segment =>
  ({ chapter: tr(chapter.title, chapter.en), heading: segment.heading, maps: new Set(routeMaps(segment.route)) })));

/** The furthest segment reached after arriving on a map: it stays while its route holds the map, else moves on to the
 *  next segment that holds it. Going back to a map only an earlier segment knows keeps the segment reached. */
export function advanceStory(reached: number | undefined, mapId: number) {
  if (reached !== undefined && SEGMENTS[reached]?.maps.has(mapId)) return reached;
  const next = SEGMENTS.findIndex((segment, index) => index > (reached ?? -1) && segment.maps.has(mapId));
  return next >= 0 ? next : reached;
}

/** The chapter and the segment's heading for a segment reached, or the first segment holding the map. The headings
 *  exist only in the Czech notes, so the English game has none and names the map instead (main.ts placeLabels). */
export function storyPlace(reached: number | undefined, mapId: number): { chapter: string; heading?: string } | undefined {
  const segment = SEGMENTS[reached ?? -1] ?? SEGMENTS.find(entry => entry.maps.has(mapId));
  return segment && { chapter: segment.chapter, heading: language === 'en' ? undefined : segment.heading };
}
