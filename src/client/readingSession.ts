import {READER_JUMP_EVENT} from './events';
import {capturePoint, pointOffset, type ReadingPoint} from './readingAnchor';
import {
  includesClock, isReadingPage, pagePath, type Bookmark, type Clock, type ReadingEdit,
} from './progressMerge';
import {getPage, moduleFor, refreshLibrary, saveReading, stageReading, subscribeLibrary} from './progressStore';
import {resetScrollHistory} from './scrollHistory';

const PAUSE_MS = 350;
const IDLE_MS = 60_000;
const LAYOUT_MS = 5_000;

type Session = {
  path: string;
  phase: 'opening' | 'restoring' | 'ready' | 'reading' | 'idle' | 'background';
  /** Only revisions the reader actually resumed from or explicitly selected. */
  accepted: Clock;
  generation: number;
  deepLink: boolean;
  offer: Bookmark | null;
};

type ReaderStatus = {path: string | null; completed: boolean; offer: Bookmark | null; choices: Bookmark[]};
export const SERVER_READER_STATUS: ReaderStatus = {path: null, completed: false, offer: null, choices: []};
let status = SERVER_READER_STATUS;
const listeners = new Set<() => void>();
export const getReaderStatus = () => status;
export function subscribeReader(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let session: Session | null = null;
let view: ReadingPoint | null = null;
let column: Element | null = null;
let width = 0;
let observer: ResizeObserver | null = null;
let settleTimer: number | undefined;
let frame = 0;
let intentUntil = 0;
let lastMove = 0;
let commitTimer: number | undefined;
let pending: {reader: Session; edit: ReadingEdit; startedAt: number} | null = null;
let saving = Promise.resolve();
let resumeCheck: () => void;

function publish() {
  if (!session) status = SERVER_READER_STATUS;
  else {
    const {completed, choices} = getPage(session.path);
    status = {path: session.path, offer: session.offer, completed, choices};
  }
  listeners.forEach(listener => listener());
}

function stopRestore() {
  window.clearTimeout(settleTimer);
  window.cancelAnimationFrame(frame);
  if (session?.phase === 'restoring') session.phase = 'ready';
}

/** Scroll events alone carry no reading intent. Disarm before the browser moves the viewport. */
function align() {
  intentUntil = 0;
  if (!view) return;
  const target = pointOffset(view);
  if (Math.abs(window.scrollY - target) >= 1) window.scrollTo({top: target, behavior: 'instant'});
}

function restore(reader: Session, point: ReadingPoint, opening = false) {
  stopRestore();
  reader.phase = 'restoring';
  view = point;
  const apply = () => {
    align();
    resetScrollHistory();
  };
  // A new route needs two frames to lay out. An existing page can resume immediately.
  if (opening) frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(apply); });
  else apply();
  settleTimer = window.setTimeout(stopRestore, LAYOUT_MS);
}

function reflow(): boolean {
  const next = column?.clientWidth ?? 0;
  if (width === next) return false;
  width = next;
  align();
  return true;
}

function watchColumn() {
  observer?.disconnect();
  column = document.querySelector('.theme-doc-markdown');
  width = column?.clientWidth ?? 0;
  view = capturePoint();
  if (!column) return;
  observer = new ResizeObserver(() => {
    if (!reflow() && session?.phase === 'restoring') align();
  });
  observer.observe(column);
}

/** Reconcile the screen even if another tab already put the download in local storage. */
function reconcile() {
  const reader = session;
  if (!reader || reader.phase === 'background' || document.hidden) return;
  const page = getPage(reader.path);
  const winner = page.choices[0];
  if (winner && (!includesClock(reader.accepted, page.seen) || reader.generation !== page.generation)) {
    const active = reader.phase === 'reading' && Date.now() - lastMove < IDLE_MS;
    if (reader.deepLink || active || reader.offer) {
      // A download is not consent to replace the position currently being read.
      reader.offer = page.choices.find(b => !includesClock(reader.accepted, b.seen)) ?? null;
    } else {
      reader.accepted = page.seen;
      reader.generation = page.generation;
      restore(reader, winner, reader.phase === 'opening');
    }
  }
  if (reader.phase === 'opening') reader.phase = 'ready';
  publish();
}

function editAt(reader: Session, point: ReadingPoint, action: ReadingEdit['action']): ReadingEdit {
  const recent = moduleFor(reader.path);
  return {
    ...point, action, recent, path: reader.path, lastReadAt: Date.now(),
    title: recent?.page ?? document.querySelector('.theme-doc-markdown h1')?.textContent ?? document.title,
    accepted: reader.accepted, generation: reader.generation,
  };
}

/** Only flush previously captured input. Blur, pagehide and network requests never sample the viewport. */
export function flushReading(): Promise<void> {
  window.clearTimeout(commitTimer);
  if (!pending) return saving;
  const {reader, edit} = pending;
  pending = null;
  const clearDraft = stageReading(edit);
  saving = saving.then(async () => {
    // Another batch from this same tab may have been in the store lock.
    if (reader.generation === edit.generation) edit.accepted = reader.accepted;
    await saveReading(edit, bookmark => {
      reader.accepted = bookmark.seen;
      reader.generation = bookmark.generation;
    });
    clearDraft();
    if (session === reader) reconcile();
  });
  return saving;
}

function captureRead(reader: Session) {
  const point = capturePoint();
  view = point;
  reader.phase = 'reading';
  const edit = editAt(reader, point, 'read');
  edit.peak = Math.max(point.percent, pending?.edit.peak ?? 0);
  const startedAt = pending?.startedAt ?? edit.lastReadAt;
  pending = {reader, edit, startedAt};
  window.clearTimeout(commitTimer);
  commitTimer = window.setTimeout(flushReading, PAUSE_MS);
  // Checkpoint long gestures locally as well as at the end of a scroll.
  lastMove = edit.lastReadAt;
  if (lastMove - startedAt >= 1000 || point.percent === 100) void flushReading();
}

function onScroll() {
  if (reflow()) return;
  const reader = session;
  if (!reader) {
    if (column) view = capturePoint();
    return;
  }
  if (reader.phase === 'background' || document.hidden || reader.phase === 'restoring') return;
  if (reader.path !== pagePath(window.location.pathname)) return;
  if (Date.now() > intentUntil) {
    view = capturePoint();
    return;
  }
  // Keep momentum scrolling after a touch or wheel gesture. A layout correction disarms this.
  intentUntil = Date.now() + 250;
  captureRead(reader);
}

function intent() {
  if (!session || document.hidden || session.phase === 'background') return;
  if (Date.now() - lastMove > IDLE_MS) {
    lastMove = Date.now();
    resumeCheck();
  }
  stopRestore();
  session.deepLink = false;
  intentUntil = Date.now() + 600;
}

function background() {
  void flushReading();
  stopRestore();
  intentUntil = 0;
  if (session) session.phase = 'background';
}

function foreground() {
  if (document.hidden) return;
  if (session?.phase === 'background') {
    session.phase = 'idle';
    session.deepLink = false;
    session.offer = null;
  }
  refreshLibrary();
  reconcile();
}

export function openReadingPage() {
  const path = pagePath(window.location.pathname);
  if (session?.path === path) {
    if (column !== document.querySelector('.theme-doc-markdown')) {
      const target = view;
      watchColumn();
      if (session.phase === 'restoring' && target) restore(session, target, true);
    }
    return;
  }
  void flushReading();
  stopRestore();
  intentUntil = 0;
  lastMove = Date.now();
  resetScrollHistory();
  watchColumn();
  session = isReadingPage(path) ? {
    path, phase: document.hidden ? 'background' : 'opening', accepted: {}, generation: 0,
    deepLink: !!window.location.hash, offer: null,
  } : null;
  // An explicit section link takes precedence over positions already known at open.
  // Later changes from another device still get offered while reading the section.
  if (session?.deepLink) {
    const page = getPage(path);
    session.accepted = page.seen;
    session.generation = page.generation;
  }
  if (session) reconcile();
  else publish();
}

/** Choosing either side of a conflict explicitly acknowledges all the positions shown. */
export async function choosePosition(bookmark?: Bookmark, action: ReadingEdit['action'] = 'read') {
  const reader = session;
  if (!reader) return;
  await flushReading();
  if (reader !== session) return;
  const page = getPage(reader.path);
  if (bookmark && !page.choices.some(b => b.deviceId === bookmark.deviceId && b.generation === bookmark.generation &&
    b.seen[b.deviceId] === bookmark.seen[bookmark.deviceId])) {
    reconcile();
    return;
  }
  reader.accepted = page.seen;
  reader.generation = page.generation;
  reader.deepLink = false;
  reader.offer = null;
  const point = bookmark ?? capturePoint();
  const edit = editAt(reader, {position: point.position, percent: point.percent}, action);
  pending = {reader, edit, startedAt: edit.lastReadAt};
  if (action === 'reset') restore(reader, {position: 0, percent: 0});
  else if (bookmark) restore(reader, bookmark);
  await flushReading();
}

export function startReadingSession(check: () => void) {
  resumeCheck = check;
  subscribeLibrary(source => { if (source === 'tab' || source === 'remote') reconcile(); });
  window.addEventListener('scroll', onScroll, {passive: true});
  window.addEventListener('scrollend', () => { intentUntil = 0; });
  window.addEventListener('resize', () => { intentUntil = 0; }, {passive: true});
  window.addEventListener('wheel', event => {
    if (!event.ctrlKey && event.deltaY !== 0) intent();
  }, {passive: true});
  window.addEventListener('touchmove', intent, {passive: true});
  window.addEventListener('pointerdown', event => {
    if (event.clientX >= document.documentElement.clientWidth || event.button === 1) intent();
  });
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if ((event.target as Element)?.closest?.('input,textarea,select,button,[contenteditable]')) return;
    if (['ArrowDown', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) intent();
  });
  document.addEventListener('click', event => {
    const link = (event.target as Element)?.closest?.<HTMLAnchorElement>('a[href]');
    if (!link) return;
    if (link.pathname === window.location.pathname && link.hash) intent();
    else void flushReading();
  }, true);
  window.addEventListener(READER_JUMP_EVENT, intent);
  window.addEventListener('blur', background);
  window.addEventListener('pagehide', background);
  window.addEventListener('focus', foreground);
  window.addEventListener('pageshow', foreground);
  document.addEventListener('visibilitychange', () => document.hidden ? background() : foreground());
  openReadingPage();
}
