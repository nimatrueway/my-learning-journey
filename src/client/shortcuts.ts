import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';
import {TOGGLE_THEME_EVENT, TOGGLE_TOC_EVENT} from './events';
import {SYNC_APPLIED_EVENT} from './progressSync';
import {anchorOffset, captureAnchor, parseAnchor, type ReadingAnchor} from './readingAnchor';
import {resetScrollHistory, scrollBack, scrollForward} from './scrollHistory';

const ZEN_STORAGE_KEY = 'zen-mode';
const STATUS_STORAGE_KEY = 'reading-status';
const SCROLL_STORAGE_PREFIX = 'reading-scroll:';
const COMPLETION_STORAGE_PREFIX = 'reading-complete:';
const PROGRESS_STORAGE_PREFIX = 'reading-progress:';
const COMPLETION_THRESHOLD = 24;
const LAYOUT_SETTLE_MS = 5000;
const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

let activeScrollKey: string | null = null;
let pendingScrollSave: number | null = null;
let lastScrollHistoryPath: string | null = null;
let stopSettling: (() => void) | null = null;
// Where the reader is in the text, so a reflow can bring them back to it.
let viewAnchor: ReadingAnchor | null = null;
let contentWidth = 0;
let reflowObserver: ResizeObserver | null = null;

const getScrollKey = (): string | null => {
  if (!window.location.pathname.includes('/courses/')) return null;
  return `${SCROLL_STORAGE_PREFIX}${window.location.pathname}${window.location.search}`;
};

const normalizePath = (path: string): string => path.replace(/\/+$/, '');

const getCompletionKey = (path = window.location.pathname): string | null => {
  if (!path.includes('/courses/')) return null;
  return `${COMPLETION_STORAGE_PREFIX}${normalizePath(path)}`;
};

const getProgressKey = (path = window.location.pathname): string | null => {
  if (!path.includes('/courses/')) return null;
  return `${PROGRESS_STORAGE_PREFIX}${normalizePath(path)}`;
};

const readPageProgress = (path: string): number => {
  try {
    const stored = localStorage.getItem(getProgressKey(path) ?? '');
    if (stored !== null) return Math.max(0, Math.min(100, Number(stored) || 0));
    return localStorage.getItem(getCompletionKey(path) ?? '') === '1' ? 100 : 0;
  } catch {
    return 0;
  }
};

const decorateCompletedLinks = () => {
  document.querySelectorAll('.theme-doc-sidebar-menu .menu__link--completed').forEach((link) => {
    link.classList.remove('menu__link--completed');
  });
  document.querySelectorAll('.theme-doc-sidebar-menu .menu__page-progress').forEach((indicator) => {
    indicator.remove();
  });
  document
    .querySelectorAll<HTMLAnchorElement>('.theme-doc-sidebar-menu a.menu__link[href]:not(.menu__link--sublist)')
    .forEach((link) => {
      const progress = readPageProgress(new URL(link.href, window.location.origin).pathname);
      link.classList.toggle('menu__link--completed', progress === 100);
      if (progress <= 0 || progress >= 100) return;

      const indicator = document.createElement('span');
      indicator.className = 'menu__page-progress';
      indicator.title = 'Reading progress';
      indicator.setAttribute('role', 'progressbar');
      indicator.setAttribute('aria-label', `${progress}% read`);
      indicator.setAttribute('aria-valuemin', '0');
      indicator.setAttribute('aria-valuemax', '100');
      indicator.setAttribute('aria-valuenow', String(progress));
      const track = document.createElement('span');
      track.className = 'menu__progress-track';
      track.setAttribute('aria-hidden', 'true');
      const fill = document.createElement('span');
      fill.className = 'menu__progress-fill';
      fill.style.width = `${progress}%`;
      track.appendChild(fill);
      indicator.appendChild(track);
      link.appendChild(indicator);
    });
};

const updateCurrentPageProgress = () => {
  const completionKey = getCompletionKey();
  const progressKey = getProgressKey();
  if (!completionKey || !progressKey) return;

  const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
  const remaining = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
  const progress =
    remaining <= COMPLETION_THRESHOLD
      ? 100
      : Math.max(0, Math.min(99, Math.round((window.scrollY / Math.max(1, maxScroll)) * 100)));

  try {
    const previous = Number(localStorage.getItem(progressKey));
    localStorage.setItem(progressKey, String(progress));
    if (progress === 100) localStorage.setItem(completionKey, '1');
    else localStorage.removeItem(completionKey);
    decorateCompletedLinks();
    if (previous !== progress) window.dispatchEvent(new Event('reading-progress-updated'));
  } catch {
    // storage unavailable; progress stays session-only
  }
};

const refreshCompletionIndicators = () => {
  window.requestAnimationFrame(() => {
    decorateCompletedLinks();
    updateCurrentPageProgress();
  });
};

const saveScrollPosition = (anchor: ReadingAnchor | null = captureAnchor()) => {
  if (!activeScrollKey) return;
  try {
    // Pixels only when there's no text to anchor to, such as above the first paragraph.
    localStorage.setItem(activeScrollKey, anchor ? JSON.stringify(anchor) : String(window.scrollY));
  } catch {
    // storage unavailable; the browser keeps its session-only behavior
  }
};

/**
 * Text reflows when the content column changes width (window resize, phone rotation, zen mode,
 * hiding the sidebar), which moves every paragraph; scroll back to the text the reader was on.
 * Height-only changes, like a mobile address bar hiding, don't reflow and are left alone.
 * Returns true when the width changed, so the caller doesn't record the position from before the fix.
 */
const keepPositionOnReflow = (): boolean => {
  const width = document.querySelector('.theme-doc-markdown')?.clientWidth ?? 0;
  if (width === contentWidth) return false;
  contentWidth = width;
  const target = viewAnchor ? anchorOffset(viewAnchor) : null;
  if (target !== null && Math.abs(target - window.scrollY) >= 1) window.scrollTo(0, target);
  return true;
};

const watchReflow = () => {
  reflowObserver?.disconnect();
  const content = document.querySelector('.theme-doc-markdown');
  viewAnchor = captureAnchor();
  contentWidth = content?.clientWidth ?? 0;
  if (!content) return;
  reflowObserver = new ResizeObserver(() => keepPositionOnReflow());
  reflowObserver.observe(content);
};

const scheduleScrollSave = () => {
  if (pendingScrollSave !== null) return;
  pendingScrollSave = window.requestAnimationFrame(() => {
    pendingScrollSave = null;
    // A scroll caused by a reflow lands on the wrong text; put the reader back before recording anything.
    if (keepPositionOnReflow()) return;
    viewAnchor = captureAnchor();
    saveScrollPosition(viewAnchor);
    updateCurrentPageProgress();
  });
};

const readStoredScroll = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const storedScrollOffset = (stored: string): number | null => {
  const anchor = parseAnchor(stored);
  if (anchor) return anchorOffset(anchor);
  const pixels = Number(stored);
  return Number.isFinite(pixels) && pixels >= 0 ? pixels : null;
};

/**
 * Applies a restore, then applies it again whenever the content changes height while
 * images, fonts and math load, until the reader scrolls or the time limit passes.
 * A freshly rendered page needs two frames before it can be measured. A position synced from another
 * device is applied at once instead, so a scroll the reader has already started can't cancel it.
 */
const settleRestore = (apply: () => void, immediately: boolean) => {
  let observer: ResizeObserver | null = null;
  let frame = 0;
  const start = () => {
    apply();
    observer = new ResizeObserver(apply);
    observer.observe(document.querySelector('.theme-doc-markdown') ?? document.body);
  };
  const stop = () => {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    observer?.disconnect();
    USER_SCROLL_EVENTS.forEach((type) => window.removeEventListener(type, stop, true));
    if (stopSettling === stop) stopSettling = null;
  };
  const timer = window.setTimeout(stop, LAYOUT_SETTLE_MS);
  USER_SCROLL_EVENTS.forEach((type) => window.addEventListener(type, stop, {capture: true, passive: true}));
  stopSettling = stop;
  if (immediately) start();
  else frame = window.requestAnimationFrame(() => {
    frame = window.requestAnimationFrame(start);
  });
};

const restoreScrollPosition = (fromSync = false) => {
  stopSettling?.();
  // Scroll-jump history is per page; same-page hash jumps should be recorded, not reset.
  const path = window.location.pathname + window.location.search;
  if (path !== lastScrollHistoryPath) {
    lastScrollHistoryPath = path;
    resetScrollHistory();
  }
  watchReflow();
  activeScrollKey = getScrollKey();
  if (!activeScrollKey || window.location.hash) return;

  const restoringKey = activeScrollKey;
  const stored = readStoredScroll(restoringKey);
  if (stored === null) return;

  settleRestore(() => {
    if (activeScrollKey !== restoringKey) return;
    const target = storedScrollOffset(stored);
    if (target === null || Math.abs(target - window.scrollY) < 1) return;
    window.scrollTo(0, target);
    // Re-anchor so the restore itself is not recorded as a scroll jump.
    resetScrollHistory();
  }, fromSync);
};

const readStored = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

const readStoredZen = (): boolean => readStored(ZEN_STORAGE_KEY);

const syncModeButtons = () => {
  const states = {
    zen: document.documentElement.classList.contains('zen-mode'),
    status: document.documentElement.classList.contains('show-reading-status'),
  };
  document.querySelectorAll<HTMLButtonElement>('[data-reading-action="zen"], [data-reading-action="status"]').forEach((button) => {
    const action = button.dataset.readingAction as keyof typeof states;
    button.setAttribute('aria-pressed', String(states[action] ?? false));
  });
};

const setStatusBar = (on: boolean) => {
  document.documentElement.classList.toggle('show-reading-status', on);
  try {
    localStorage.setItem(STATUS_STORAGE_KEY, on ? '1' : '0');
  } catch {
    // storage unavailable; status stays session-only
  }
  syncModeButtons();
};

const setZen = (on: boolean) => {
  document.documentElement.classList.toggle('zen-mode', on);
  try {
    localStorage.setItem(ZEN_STORAGE_KEY, on ? '1' : '0');
  } catch {
    // storage unavailable; zen stays session-only
  }
  syncModeButtons();
};

const isZen = () => document.documentElement.classList.contains('zen-mode');

const toggleTheme = () => document.dispatchEvent(new CustomEvent(TOGGLE_THEME_EVENT));

const ensureZenExit = () => {
  if (!document.body || document.getElementById('zen-exit')) return;
  const button = document.createElement('button');
  button.id = 'zen-exit';
  button.type = 'button';
  button.textContent = 'exit zen · z';
  button.addEventListener('click', () => setZen(false));
  document.body.appendChild(button);
};

const ensureGuide = (): HTMLElement | null => {
  let overlay = document.getElementById('kbd-guide');
  if (!overlay && document.body) {
    overlay = document.createElement('div');
    overlay.id = 'kbd-guide';
    overlay.innerHTML = `
      <div class="kbdPanel" role="dialog" aria-label="Keyboard shortcuts">
        <p class="kbdTitle"># keyboard shortcuts</p>
        <div class="kbdRow"><kbd>z</kbd><span>toggle zen mode (hide all chrome)</span></div>
        <div class="kbdRow"><kbd>d</kbd><span>toggle dark / light theme</span></div>
        <div class="kbdRow"><kbd>s</kbd><span>toggle reading status bar</span></div>
        <div class="kbdRow"><kbd>t</kbd><span>table of contents (sections on this page)</span></div>
        <div class="kbdRow"><kbd>b</kbd><span>jump back to previous scroll position</span></div>
        <div class="kbdRow"><kbd>f</kbd><span>jump forward again after going back</span></div>
        <div class="kbdRow"><kbd>?</kbd><span>show this guide</span></div>
        <div class="kbdRow"><kbd>esc</kbd><span>close guide / exit zen</span></div>
      </div>`;
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) overlay!.classList.remove('open');
    });
    document.body.appendChild(overlay);
  }
  return overlay;
};

const toggleGuide = () => ensureGuide()?.classList.toggle('open');

const init = () => {
  // Restore first so persistence survives even if later DOM setup fails.
  if (readStoredZen()) document.documentElement.classList.add('zen-mode');
  if (readStored(STATUS_STORAGE_KEY)) document.documentElement.classList.add('show-reading-status');
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  restoreScrollPosition();
  refreshCompletionIndicators();
  ensureZenExit();
  syncModeButtons();

  window.addEventListener('scroll', scheduleScrollSave, {passive: true});
  window.addEventListener('pagehide', () => saveScrollPosition());
  window.addEventListener(SYNC_APPLIED_EVENT, (event) => {
    const {keys} = (event as CustomEvent<{keys: string[]}>).detail;
    if (activeScrollKey && keys.includes(activeScrollKey)) {
      // Another device moved on in this page; jump to its position.
      lastScrollHistoryPath = null;
      restoreScrollPosition(true);
    }
    refreshCompletionIndicators();
  });

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('a[href]')) {
        saveScrollPosition();
        updateCurrentPageProgress();
      }
    },
    {capture: true},
  );

  // Docusaurus rewrites the html className wholesale during hydration and
  // route changes, wiping the zen class; re-assert it whenever that happens.
  new MutationObserver(() => {
    if (readStoredZen() && !document.documentElement.classList.contains('zen-mode')) {
      document.documentElement.classList.add('zen-mode');
    }
    if (readStored(STATUS_STORAGE_KEY) && !document.documentElement.classList.contains('show-reading-status')) {
      document.documentElement.classList.add('show-reading-status');
    }
    syncModeButtons();
  }).observe(document.documentElement, {attributes: true, attributeFilter: ['class']});

  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const modeButton = target?.closest<HTMLButtonElement>('[data-reading-action]');
    if (modeButton?.dataset.readingAction === 'shortcuts') {
      toggleGuide();
    } else if (modeButton?.dataset.readingAction === 'zen') {
      setZen(!isZen());
    } else if (modeButton?.dataset.readingAction === 'status') {
      setStatusBar(!document.documentElement.classList.contains('show-reading-status'));
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (event.key === 'z') {
      setZen(!isZen());
    } else if (event.key === 'd') {
      toggleTheme();
    } else if (event.key === 's') {
      setStatusBar(!document.documentElement.classList.contains('show-reading-status'));
    } else if (event.key === 't') {
      document.dispatchEvent(new CustomEvent(TOGGLE_TOC_EVENT));
    } else if (event.key === 'b') {
      scrollBack();
    } else if (event.key === 'f') {
      scrollForward();
    } else if (event.key === '?') {
      toggleGuide();
    } else if (event.key === 'Escape') {
      const guide = document.getElementById('kbd-guide');
      if (guide?.classList.contains('open')) {
        guide.classList.remove('open');
      } else if (isZen()) {
        setZen(false);
      }
    }
  });
};

if (ExecutionEnvironment.canUseDOM) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, {once: true});
  } else {
    init();
  }
}

// Re-assert after each route render in case body-level nodes were replaced.
export function onRouteDidUpdate(): void {
  if (!ExecutionEnvironment.canUseDOM) return;
  if (pendingScrollSave !== null) {
    window.cancelAnimationFrame(pendingScrollSave);
    pendingScrollSave = null;
  }
  restoreScrollPosition();
  refreshCompletionIndicators();
  if (readStoredZen()) document.documentElement.classList.add('zen-mode');
  if (readStored(STATUS_STORAGE_KEY)) document.documentElement.classList.add('show-reading-status');
  ensureZenExit();
  syncModeButtons();
}
