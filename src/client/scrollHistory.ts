import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';
import {READER_JUMP_EVENT} from './events';
import {anchorOffset, captureAnchor, type ReadingAnchor} from './readingAnchor';

/** A move counts as a jump once it lands this far from the last reading pause. */
const JUMP_VIEWPORTS = 1.2;
const MIN_JUMP_PX = 400;
const IDLE_MS = 700;
const HISTORY_LIMIT = 20;

export type ScrollHistoryState = {
  /** How many saved positions sit behind / ahead of the current one. */
  back: number;
  forward: number;
  /** Where the next back / forward lands, as a page percentage. */
  backPct: number | null;
  forwardPct: number | null;
};

// Browser-style history: a list of reading pauses plus a cursor on the current one.
// Pauses are places in the text, so they still point at the same paragraph after the text reflows.
type Pause = {anchor: ReadingAnchor | null; y: number};

let entries: Pause[] = ExecutionEnvironment.canUseDOM ? [{anchor: null, y: 0}] : [];
let index = ExecutionEnvironment.canUseDOM ? 0 : -1;
let idleTimer: number | null = null;
let suppressRecord = false;
let state: ScrollHistoryState = {back: 0, forward: 0, backPct: null, forwardPct: null};
const listeners = new Set<() => void>();

const here = (): Pause => ({anchor: captureAnchor(), y: window.scrollY});
// Pixels only when there was no text to anchor to, such as above the first paragraph.
const offset = (pause: Pause): number => (pause.anchor && anchorOffset(pause.anchor)) ?? pause.y;
const current = (): number => (entries[index] ? offset(entries[index]) : 0);

const pagePercent = (y: number): number => {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  return max > 0 ? Math.max(0, Math.min(100, Math.round((y / max) * 100))) : 0;
};

const publish = () => {
  const back = index;
  const forward = entries.length - 1 - index;
  state = {
    back,
    forward,
    backPct: back > 0 ? pagePercent(offset(entries[index - 1])) : null,
    forwardPct: forward > 0 ? pagePercent(offset(entries[index + 1])) : null,
  };
  listeners.forEach(listener => listener());
};

// Once scrolling settles, remember the pause if we moved a noticeable distance.
// Small reading scrolls accumulate against the same entry, so only big jumps get recorded.
// A new jump truncates any forward entries, just like browser history.
const recordPause = () => {
  idleTimer = null;
  if (suppressRecord) {
    suppressRecord = false;
    return;
  }
  const y = window.scrollY;
  const threshold = Math.max(window.innerHeight * JUMP_VIEWPORTS, MIN_JUMP_PX);
  if (Math.abs(y - current()) < threshold) return;
  entries = entries.slice(0, index + 1);
  entries.push(here());
  if (entries.length > HISTORY_LIMIT) entries.shift();
  index = entries.length - 1;
  publish();
};

const onScroll = () => {
  if (idleTimer !== null) window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(recordPause, IDLE_MS);
};

const jump = (step: number): void => {
  // Settle any jump that is still in flight so the freshest position is saved first.
  if (idleTimer !== null) {
    window.clearTimeout(idleTimer);
    recordPause();
  }
  const next = index + step;
  if (next < 0 || next >= entries.length) return;
  index = next;
  const target = offset(entries[index]);
  // Only suppress when the jump will actually fire scroll events to settle.
  suppressRecord = target !== window.scrollY;
  window.dispatchEvent(new Event(READER_JUMP_EVENT));
  window.scrollTo(0, target);
  publish();
};

/** Return to the previous reading position; repeat to walk further back. */
export const scrollBack = (): void => jump(-1);

/** After going back, move forward again through the recorded positions. */
export const scrollForward = (): void => jump(1);

/** History is per page; call after navigation, and after a programmatic restore has scrolled. */
export const resetScrollHistory = (): void => {
  if (idleTimer !== null) {
    window.clearTimeout(idleTimer);
    idleTimer = null;
  }
  entries = [here()];
  index = 0;
  suppressRecord = false;
  publish();
};

export const getScrollHistoryState = (): ScrollHistoryState => state;

export const subscribeScrollHistory = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

if (ExecutionEnvironment.canUseDOM) {
  window.addEventListener('scroll', onScroll, {passive: true});
}
