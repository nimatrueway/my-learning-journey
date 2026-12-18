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
export const captureAnchor = (): ReadingAnchor | null => {
  let anchor: ReadingAnchor | null = null;
  for (const {element, heading, block} of contentBlocks()) {
    const {top, height} = element.getBoundingClientRect();
    if (height === 0) continue;
    if (top > 0) break;
    anchor = {heading, block, fraction: Math.round(Math.min(1, -top / height) * 1000) / 1000};
  }
  return anchor;
};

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

export const parseAnchor = (raw: string): ReadingAnchor | null => {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const {heading, block, fraction} = value as Partial<ReadingAnchor>;
    if ((heading === null || typeof heading === 'string') && typeof block === 'number' && typeof fraction === 'number') {
      return {heading, block, fraction};
    }
  } catch {
    // Not JSON: a pixel offset saved before anchors existed.
  }
  return null;
};
