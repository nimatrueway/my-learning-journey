/**
 * A reading position stored as a place in the text instead of a pixel offset.
 * Text wraps differently on a phone and a laptop, so the same paragraph sits at a
 * different pixel offset on each; an anchor lands on the same paragraph everywhere.
 */
export type ReadingAnchor = {
  /** Id of the closest heading above the position; null before the first heading. */
  heading: string | null;
  /** Which block (paragraph, list, code block, …) after that heading; the heading itself is 0. */
  block: number;
  /** How far into that block the top of the viewport is, from 0 to 1. */
  fraction: number;
};

export type ReadingPoint = {
  /** Zero for the top. Other numbers are pixel bookmarks imported from older browsers. */
  position: ReadingAnchor | number;
  /** Position in the document's text, independent of line wrapping. 100 means the end. */
  percent: number;
};

type Block = {element: Element; heading: string | null; block: number};

const contentBlocks = (): Block[] => {
  const container = document.querySelector('.theme-doc-markdown');
  if (!container) return [];
  let heading: string | null = null;
  let start = 0;
  return Array.from(container.children, (element, index) => {
    if (/^H[1-6]$/.test(element.tagName) && element.id) {
      heading = element.id;
      start = index;
    }
    return {element, heading, block: index - start};
  });
};

/** Where the top of the viewport is in the text, or null when no text has scrolled past it yet. */
export const captureAnchor = (blocks = contentBlocks()): ReadingAnchor | null => {
  let anchor: ReadingAnchor | null = null;
  for (const {element, heading, block} of blocks) {
    const {top, height} = element.getBoundingClientRect();
    if (height === 0) continue;
    if (top > 0) break;
    anchor = {heading, block, fraction: Math.round(Math.min(1, -top / height) * 1000) / 1000};
  }
  return anchor;
};

/** Weight long paragraphs more than headings. The same anchor has the same rank on every screen. */
export function capturePoint(): ReadingPoint {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  const blocks = contentBlocks();
  const position = captureAnchor(blocks) ?? 0;
  if (max > 0 && window.scrollY > 0 && max - window.scrollY <= 24) return {position, percent: 100};
  if (!position) return {position: 0, percent: 0};
  let before = 0;
  let total = 0;
  for (const {element, heading, block} of blocks) {
    const length = Math.max(1, element.textContent?.length ?? 0);
    if (heading === position.heading && block === position.block) before = total + position.fraction * length;
    total += length;
  }
  return {position, percent: Math.min(99.999, (100 * before) / Math.max(1, total))};
}

/** The scroll offset that puts the anchor back at the top of the viewport in this device's layout. */
export const anchorOffset = (anchor: ReadingAnchor): number | null => {
  const section = contentBlocks().filter((item) => item.heading === anchor.heading);
  if (section.length === 0) return null;
  const match = section.find((item) => item.block === anchor.block);
  // The section got shorter since the position was saved; use its end.
  const {element} = match ?? section[section.length - 1];
  const fraction = match ? anchor.fraction : 1;
  const {top, height} = element.getBoundingClientRect();
  return Math.max(0, Math.round(top + window.scrollY + fraction * height));
};

export function pointOffset({position, percent}: ReadingPoint): number {
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  if (percent === 100) return max;
  const y = typeof position === 'number' ? position : anchorOffset(position);
  return Math.min(max, y ?? Math.round((percent / 100) * max));
}

export function validPosition(value: unknown): value is ReadingAnchor | number {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0;
  if (typeof value !== 'object' || value === null) return false;
  const {heading, block, fraction} = value as Partial<ReadingAnchor>;
  return (heading === null || typeof heading === 'string') && typeof block === 'number' &&
    Number.isSafeInteger(block) && block >= 0 && typeof fraction === 'number' && fraction >= 0 && fraction <= 1;
}
