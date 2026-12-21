import React, {useEffect, useId, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {useColorMode} from '@docusaurus/theme-common';
import {TOGGLE_THEME_EVENT, TOGGLE_TOC_EVENT} from '@site/src/client/events';
import {
  getScrollHistoryState,
  scrollBack,
  scrollForward,
  subscribeScrollHistory,
  type ScrollHistoryState,
} from '@site/src/client/scrollHistory';
import {
  getOfflineReadingState,
  setOfflineReading,
  subscribeOfflineReading,
  type OfflineReadingState,
} from '@site/src/pwa/offlineReading';
import {getSyncStatus, SERVER_SYNC_STATUS, subscribeSyncStatus, syncLabel, type SyncStatus} from '@site/src/client/progressSync';
import {choosePosition, getReaderStatus, SERVER_READER_STATUS, subscribeReader} from '@site/src/client/readingSession';
import {displayPercent, LEGACY_ID, type Bookmark} from '@site/src/client/progressMerge';
import SyncDialog from './SyncDialog';

const SERVER_OFFLINE_STATE: OfflineReadingState = {supported: false, forced: false, preferred: false};
const SERVER_SCROLL_HISTORY: ScrollHistoryState = {back: 0, forward: 0, backPct: null, forwardPct: null};
const GITHUB_URL = 'https://github.com/nimatrueway/my-learning-journey';

type Props = {mobile?: boolean};

const readModes = () => {
  const classes = document.documentElement.classList;
  return {zen: classes.contains('zen-mode'), status: classes.contains('show-reading-status')};
};

function Check({on}: {on: boolean}) {
  return <span className="settingsMenuCheck" aria-hidden="true">{on ? '✓' : ''}</span>;
}

function syncHint(sync: SyncStatus): string {
  if (!sync.connected) return 'Off · uses your own secret GitHub gist';
  const when = sync.checkedAt ? ` · checked ${new Date(sync.checkedAt).toLocaleTimeString()}` : '';
  return `${syncLabel(sync)}${when}`;
}

function PositionNotice({bookmark, sync}: {bookmark: Bookmark; sync: SyncStatus}) {
  const device = sync.devices.find(item => item.deviceId === bookmark.deviceId);
  const name = bookmark.deviceId === LEGACY_ID ? 'Previous bookmark' : device?.name ?? 'Another tab';
  const heading = typeof bookmark.position === 'object' && bookmark.position.heading
    ? document.getElementById(bookmark.position.heading)?.textContent?.replace(/[\u200b#]/g, '').trim() : null;
  return createPortal(
    <aside className="readingPositionNotice" aria-label="Reading position changed">
      <p role="status">
        <strong>Another reading position is available</strong>
        <span>{name} · {heading ? `${heading} · ` : ''}{displayPercent(bookmark.percent)}%</span>
      </p>
      <div className="syncDialogActions">
        <button type="button" className="button button--secondary" onClick={() => void choosePosition()}>Stay here</button>
        <button type="button" className="button button--primary" onClick={() => void choosePosition(bookmark)}>Continue there</button>
      </div>
    </aside>, document.body,
  );
}

export default function SettingsMenu({mobile}: Props): React.ReactElement | null {
  const {colorMode, setColorMode} = useColorMode();
  const [open, setOpen] = useState(false);
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const [modes, setModes] = useState({zen: false, status: false});
  const rootRef = useRef<HTMLLIElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const dark = colorMode === 'dark';
  const offline = useSyncExternalStore(subscribeOfflineReading, getOfflineReadingState, () => SERVER_OFFLINE_STATE);
  const offlineOn = offline.forced || offline.preferred;
  const scrollHistory = useSyncExternalStore(subscribeScrollHistory, getScrollHistoryState, () => SERVER_SCROLL_HISTORY);
  const sync = useSyncExternalStore(subscribeSyncStatus, getSyncStatus, () => SERVER_SYNC_STATUS);
  const reader = useSyncExternalStore(subscribeReader, getReaderStatus, () => SERVER_READER_STATUS);

  useEffect(() => {
    setModes(readModes());
    const observer = new MutationObserver(() => setModes(readModes()));
    observer.observe(document.documentElement, {attributes: true, attributeFilter: ['class']});
    return () => observer.disconnect();
  }, []);

  // The `d` shortcut lives outside React, so it asks this component to switch the theme.
  useEffect(() => {
    const toggle = () => setColorMode(dark ? 'light' : 'dark');
    document.addEventListener(TOGGLE_THEME_EVENT, toggle);
    return () => document.removeEventListener(TOGGLE_THEME_EVENT, toggle);
  }, [dark, setColorMode]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  // The navbar button stays visible on small screens, so the mobile sidebar needs no copy.
  if (mobile) return null;

  return (
    <li className="navbar__item settingsMenu" ref={rootRef}>
      <button ref={triggerRef} type="button" className="settingsMenuTrigger"
        aria-label="Settings" title="Settings" aria-expanded={open} aria-controls={panelId}
        onClick={() => setOpen(value => !value)}>
        ⚙
      </button>
      <div id={panelId} className="settingsMenuPanel" role="group" aria-label="Settings" hidden={!open}>
        <ul>
          <li>
            <button type="button" data-reading-action="zen" aria-pressed={modes.zen}
              onClick={() => setOpen(false)}>
              <Check on={modes.zen} /><span>Zen mode</span><kbd>z</kbd>
            </button>
          </li>
          <li>
            <button type="button" data-reading-action="status" aria-pressed={modes.status}>
              <Check on={modes.status} /><span>Reading status bar</span><kbd>s</kbd>
            </button>
          </li>
          <li>
            <button type="button" onClick={() => {
              setOpen(false);
              document.dispatchEvent(new CustomEvent(TOGGLE_TOC_EVENT));
            }}>
              <Check on={false} /><span>Table of contents</span><kbd>t</kbd>
            </button>
          </li>
          <li>
            <button type="button" disabled={scrollHistory.back === 0} onClick={() => {
              setOpen(false);
              scrollBack();
            }}>
              <Check on={false} />
              <span>
                Previous scroll position
                <small className="settingsMenuHint">
                  {scrollHistory.back === 0
                    ? 'Saved when you jump far while reading'
                    : `Back to ${scrollHistory.backPct}% · ${scrollHistory.back} saved`}
                </small>
              </span>
              <kbd>b</kbd>
            </button>
          </li>
          <li>
            <button type="button" disabled={scrollHistory.forward === 0} onClick={() => {
              setOpen(false);
              scrollForward();
            }}>
              <Check on={false} />
              <span>
                Next scroll position
                <small className="settingsMenuHint">
                  {scrollHistory.forward === 0
                    ? 'Available after going back'
                    : `Forward to ${scrollHistory.forwardPct}% · ${scrollHistory.forward} ahead`}
                </small>
              </span>
              <kbd>f</kbd>
            </button>
          </li>
          <li>
            <button type="button" aria-pressed={dark} onClick={() => setColorMode(dark ? 'light' : 'dark')}>
              <Check on={dark} /><span>Dark theme</span><kbd>d</kbd>
            </button>
          </li>
          {reader.path && !reader.completed && (
            <li>
              <button type="button" onClick={() => {
                setOpen(false);
                void choosePosition(undefined, 'complete');
              }}>
                <Check on={false} /><span>Mark page complete</span>
              </button>
            </li>
          )}
          {reader.path && reader.choices.length > 0 && (
            <li>
              <button type="button" onClick={() => {
                if (window.confirm('Clear this page’s bookmark and progress on all synced devices?')) {
                  setOpen(false);
                  void choosePosition(undefined, 'reset');
                }
              }}>
                <Check on={reader.completed} /><span>Reset page progress</span>
              </button>
            </li>
          )}
          <li>
            <button type="button" data-reading-action="shortcuts" onClick={() => setOpen(false)}>
              <Check on={false} /><span>Keyboard shortcuts</span><kbd>?</kbd>
            </button>
          </li>
          <li>
            <button type="button" aria-pressed={sync.connected} aria-describedby={`${panelId}-sync`} onClick={() => {
              setOpen(false);
              setSyncDialogOpen(true);
            }}>
              <Check on={sync.connected} />
              <span>
                Sync progress across devices
                <small id={`${panelId}-sync`} className="settingsMenuHint">{syncHint(sync)}</small>
              </span>
            </button>
          </li>
          {offline.supported && (
            <li>
              <button type="button" aria-pressed={offlineOn} disabled={offline.forced}
                aria-describedby={`${panelId}-offline`}
                onClick={() => void setOfflineReading(!offline.preferred)}>
                <Check on={offlineOn} />
                <span>
                  Full offline reading
                  <small id={`${panelId}-offline`} className="settingsMenuHint">
                    {offline.forced ? 'Always on in the installed app' : 'Downloads the whole site to this device'}
                  </small>
                </span>
              </button>
            </li>
          )}
          <li className="settingsMenuDivider">
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
              <Check on={false} /><span>GitHub</span><span aria-hidden="true">↗</span>
            </a>
          </li>
        </ul>
      </div>
      {syncDialogOpen && <SyncDialog sync={sync} onClose={() => setSyncDialogOpen(false)} />}
      {reader.offer && !syncDialogOpen && <PositionNotice bookmark={reader.offer} sync={sync} />}
    </li>
  );
}
