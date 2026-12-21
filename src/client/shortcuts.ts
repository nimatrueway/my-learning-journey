import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';
import {TOGGLE_THEME_EVENT, TOGGLE_TOC_EVENT} from './events';
import {catchUp} from './progressSync';
import {pageProgress} from './progressStore';
import {openReadingPage, startReadingSession} from './readingSession';
import {scrollBack, scrollForward} from './scrollHistory';

const ZEN_STORAGE_KEY = 'zen-mode';
const STATUS_STORAGE_KEY = 'reading-status';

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
      const progress = pageProgress(new URL(link.href, window.location.origin).pathname);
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
  startReadingSession(catchUp);
  window.requestAnimationFrame(decorateCompletedLinks);
  ensureZenExit();
  syncModeButtons();

  window.addEventListener('reading-progress-updated', decorateCompletedLinks);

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
  openReadingPage();
  window.requestAnimationFrame(decorateCompletedLinks);
  if (readStoredZen()) document.documentElement.classList.add('zen-mode');
  if (readStored(STATUS_STORAGE_KEY)) document.documentElement.classList.add('show-reading-status');
  ensureZenExit();
  syncModeButtons();
}
