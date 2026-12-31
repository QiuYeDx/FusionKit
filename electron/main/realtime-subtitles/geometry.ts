import type { Rectangle } from 'electron';
import type { OverlayPlace, OverlayStyle } from '../../../src/realtime-subtitles/contract';

/** Where the subtitle window and its panel lie (design §9). Plain arithmetic, so that no screen is needed to test it. */
export const OVERLAY_SIZE = Object.freeze({ minWidth: 320, minHeight: 84, width: 960, height: 168, gap: 48, lost: 150, snap: 12 });
export const RESIZE_EDGES = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
export type ResizeEdge = (typeof RESIZE_EDGES)[number];
const limit = (value: number, low: number, high: number) => Math.round(Math.min(high, Math.max(low, value)));

/** At the bottom of a screen, in the middle. */
export function defaultBounds(area: Rectangle): Rectangle {
  const width = Math.min(OVERLAY_SIZE.width, Math.round(area.width * 0.8)), height = Math.min(OVERLAY_SIZE.height, area.height);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + area.height - height - OVERLAY_SIZE.gap), width, height };
}
/** The area the middle of a window is in, or is nearest to; `areas` is never empty. */
export function nearestArea(bounds: Rectangle, areas: readonly Rectangle[]): { area: Rectangle; away: number } {
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  const away = (one: Rectangle) => Math.hypot(Math.max(one.x - x, 0, x - one.x - one.width), Math.max(one.y - y, 0, y - one.y - one.height));
  const area = areas.reduce((nearest, one) => away(one) < away(nearest) ? one : nearest);
  return { area, away: away(area) };
}
/** Whole inside the screen it is mostly on; the first area is where the user is. */
export function fitBounds(bounds: Rectangle | null, areas: readonly Rectangle[]): Rectangle {
  if (!bounds) return defaultBounds(areas[0]);
  const { area, away } = nearestArea(bounds, areas);
  // Dragged over an edge it comes back to it; far from every screen, the one it was on is gone.
  if (away > OVERLAY_SIZE.lost) return defaultBounds(areas[0]);
  const width = Math.min(area.width, Math.max(OVERLAY_SIZE.minWidth, bounds.width)), height = Math.min(area.height, Math.max(OVERLAY_SIZE.minHeight, bounds.height));
  return { x: limit(bounds.x, area.x, area.x + area.width - width), y: limit(bounds.y, area.y, area.y + area.height - height), width: Math.round(width), height: Math.round(height) };
}
/** One of the places of the panel. The size stays, but for the full width. */
export function placeBounds(bounds: Rectangle, area: Rectangle, place: OverlayPlace): Rectangle {
  const width = place === 'wide' ? area.width : Math.min(bounds.width, area.width), x = Math.round(area.x + (area.width - width) / 2);
  const y = place === 'wide' ? bounds.y : place === 'top' ? area.y + OVERLAY_SIZE.gap : place === 'middle' ? area.y + (area.height - bounds.height) / 2 : area.y + area.height - bounds.height - OVERLAY_SIZE.gap;
  return { x, y: limit(y, area.y, area.y + area.height - bounds.height), width, height: bounds.height };
}
/** Near the middle or an edge of its screen, a dragged window goes there. */
export function snapBounds(bounds: Rectangle, area: Rectangle): Rectangle {
  const snap = (value: number, places: number[]) => places.find(place => Math.abs(place - value) <= OVERLAY_SIZE.snap) ?? value;
  return { ...bounds,
    x: Math.round(snap(bounds.x, [area.x + (area.width - bounds.width) / 2, area.x, area.x + area.width - bounds.width])),
    y: Math.round(snap(bounds.y, [area.y, area.y + area.height - bounds.height])) };
}
/** The edge that is held follows the pointer; the one across from it stays. */
export function resizeBounds(bounds: Rectangle, edge: ResizeEdge, right: number, down: number): Rectangle {
  const { minWidth, minHeight } = OVERLAY_SIZE;
  const width = Math.max(minWidth, bounds.width + (edge.includes('e') ? right : edge.includes('w') ? -right : 0));
  const height = Math.max(minHeight, bounds.height + (edge.includes('s') ? down : edge.includes('n') ? -down : 0));
  return { x: edge.includes('w') ? bounds.x + bounds.width - width : bounds.x, y: edge.includes('n') ? bounds.y + bounds.height - height : bounds.y, width, height };
}
/** The height of the text of a style, in the page's own measures: two lines a sentence, and one more for a long one. */
const textHeight = ({ fontSize, sourceSize, sentences }: OverlayStyle) => 24 + sentences * fontSize * (1.35 + 1.4 * sourceSize / 100 + 0.3) + fontSize * 1.35;
/** What a height for one style is for another. Not rounded nor limited, so that a slider moved there and back ends where it began. */
export const scaleHeight = (height: number, before: OverlayStyle, after: OverlayStyle) => height * textHeight(after) / textHeight(before);
/** With larger text or more sentences the window grows as much, away from the edge of the screen it is near. */
export function growBounds(bounds: Rectangle, area: Rectangle, wanted: number): Rectangle {
  const height = limit(wanted, OVERLAY_SIZE.minHeight, Math.floor(area.height * 0.7));
  const low = bounds.y + bounds.height / 2 > area.y + area.height / 2;
  return { ...bounds, height, y: limit(low ? bounds.y + bounds.height - height : bounds.y, area.y, area.y + area.height - height) };
}
/** The panel over the subtitles, or under them, or beside them where neither has room. */
export function panelPlace(bounds: Rectangle, size: { width: number; height: number }, area: Rectangle, gap = 10): { x: number; y: number } {
  const x = limit(bounds.x + bounds.width - size.width, area.x, area.x + area.width - size.width);
  const above = bounds.y - gap - size.height, below = bounds.y + bounds.height + gap;
  if (above >= area.y) return { x, y: Math.round(above) };
  if (below + size.height <= area.y + area.height) return { x, y: Math.round(below) };
  const left = bounds.x - gap - size.width, right = bounds.x + bounds.width + gap;
  if (right + size.width <= area.x + area.width || left >= area.x) return { x: Math.round(right + size.width <= area.x + area.width ? right : left), y: limit(bounds.y, area.y, area.y + area.height - size.height) };
  // Over the subtitles, but as little as can be.
  return { x, y: above - area.y > area.y + area.height - below - size.height ? area.y : area.y + area.height - size.height };
}
