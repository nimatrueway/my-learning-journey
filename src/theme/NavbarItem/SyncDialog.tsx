import React, {useEffect, useId, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {connectSync, disconnectSync, syncLabel, syncNow, type SyncStatus} from '@site/src/client/progressSync';
import {GIST_FILE} from '@site/src/client/gistTransport';
import {renameDevice} from '@site/src/client/progressStore';
import {displayPercent, LEGACY_ID} from '@site/src/client/progressMerge';
import {choosePosition, getReaderStatus, SERVER_READER_STATUS, subscribeReader} from '@site/src/client/readingSession';

const NEW_GIST_URL = 'https://gist.github.com/';
const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';
const NEW_CLASSIC_TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=Reading%20progress%20sync';
const GIST_URL_EXAMPLE = 'https://gist.github.com/your-username/1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d';

function HelpToggle({open, label, onClick}: {open: boolean; label: string; onClick: () => void}) {
  return (
    <button type="button" className="syncDialogHelpToggle" aria-expanded={open} aria-label={label} title={label}
      onClick={onClick}>
      ?
    </button>
  );
}

type Props = {sync: SyncStatus; onClose: () => void};

const when = (time: number | null) => time ? new Date(time).toLocaleString() : 'Never';

function DeviceProgress({sync, onClose}: Props) {
  const reader = useSyncExternalStore(subscribeReader, getReaderStatus, () => SERVER_READER_STATUS);
  const mine = sync.devices[0];
  const [name, setName] = useState(mine?.name ?? '');
  if (!mine) return null;
  return (
    <>
      <div role="status" className="syncDialogText">
        <strong>{syncLabel(sync)}</strong>
        {sync.pending && !sync.error && ' · Changes waiting to upload'}
        <div className="syncDialogMuted">Last uploaded: {when(sync.uploadedAt)}<br />Last checked: {when(sync.checkedAt)}</div>
        {sync.error && (
          <div className="syncDialogError">{sync.error} {sync.retryAt ? `Retry scheduled for ${when(sync.retryAt)}.` : ''}</div>
        )}
      </div>
      <form className="syncDialogField" onSubmit={event => {
        event.preventDefault();
        void renameDevice(name);
      }}>
        <label htmlFor="readerDeviceName">This device</label>
        <div className="syncDialogActions">
          <input id="readerDeviceName" type="text" maxLength={40} value={name} required onChange={event => setName(event.target.value)} />
          <button className="button button--secondary" type="submit" disabled={!name.trim() || name.trim() === mine.name}>Rename</button>
        </div>
      </form>
      <div className="syncDialogField">
        <strong>Connected devices</strong>
        {sync.devices.map(device => {
          const last = Object.values(device.pages).sort((a, b) => b.lastReadAt - a.lastReadAt)[0];
          return (
            <div key={device.deviceId} className="syncDeviceRow">
              <span>{device.name}{device === mine && ' (this browser)'}</span>
              <small>{last ? `${last.title} · ${displayPercent(last.percent)}%${last.lastReadAt ? ` · ${when(last.lastReadAt)}` : ''}` : 'No reading yet'}</small>
            </div>
          );
        })}
      </div>
      {reader.choices.length > 1 && (
        <div className="syncDialogField">
          <strong>Saved positions on this page</strong>
          <small>Pick a position to continue there on all devices. Your furthest progress stays saved.</small>
          {reader.choices.map(choice => {
            const device = sync.devices.find(d => d.deviceId === choice.deviceId);
            return (
              <button type="button" className="button button--secondary" key={choice.deviceId} onClick={() => {
                void choosePosition(choice);
                onClose();
              }}>
                {choice.deviceId === LEGACY_ID ? 'Previous bookmark' : device?.name} · {displayPercent(choice.percent)}%
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

export default function SyncDialog({sync, onClose}: Props): React.ReactElement {
  const [gistUrl, setGistUrl] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [help, setHelp] = useState<'gist' | 'token' | null>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  useEffect(() => {
    firstFieldRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await connectSync(token, gistUrl);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not connect.');
    } finally {
      setSaving(false);
    }
  };

  // Portal out of the navbar, whose backdrop blur would otherwise trap the fixed overlay.
  return createPortal(
    <div className="syncDialogBackdrop" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="syncDialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <p id={titleId} className="syncDialogTitle"># sync reading progress</p>
        {sync.connected ? (
          <>
            <p className="syncDialogText">
              Syncing as <strong>{sync.login}</strong> with gist{' '}
              <a href={`${NEW_GIST_URL}${sync.gistId}`} target="_blank" rel="noopener noreferrer">{sync.gistId}</a>.
            </p>
            <DeviceProgress sync={sync} onClose={onClose} />
            <div className="syncDialogActions">
              <button type="button" className="button button--secondary" onClick={() => {
                if (window.confirm('Stop syncing on this device? Progress here and in the gist is kept.')) {
                  disconnectSync();
                  onClose();
                }
              }}>
                Disable sync
              </button>
              <button type="button" className="button button--primary" disabled={sync.busy || sync.offline} onClick={() => void syncNow()}>
                {sync.busy ? 'Syncing…' : 'Sync now'}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)}>
            <p className="syncDialogText syncDialogMuted">
              Use the same secret gist on each device. Each browser saves its bookmarks in a separate file.
            </p>
            <div className="syncDialogField">
              <div className="syncDialogLabel">
                <label htmlFor={`${titleId}-gist`}>Secret gist URL</label>
                <HelpToggle open={help === 'gist'} label="How to create a secret gist"
                  onClick={() => setHelp(help === 'gist' ? null : 'gist')} />
              </div>
              <input id={`${titleId}-gist`} ref={firstFieldRef} type="text" required value={gistUrl}
                placeholder={GIST_URL_EXAMPLE} autoComplete="off" spellCheck={false}
                onChange={(event) => setGistUrl(event.target.value)} />
              <small>The address of a secret gist you own, e.g. <code>{GIST_URL_EXAMPLE}</code></small>
              {help === 'gist' && (
                <div className="syncDialogHelp">
                  <ol>
                    <li>Sign in to GitHub and open <a href={NEW_GIST_URL} target="_blank" rel="noopener noreferrer">gist.github.com</a>.</li>
                    <li>In <em>Filename including extension</em>, type <code>{GIST_FILE}</code>.</li>
                    <li>In the big text box, type <code>{'{}'}</code>. GitHub needs initial content. The site leaves this file intact and adds a file for each device.</li>
                    <li>Click <strong>Create secret gist</strong>. If the green button says <em>Create public gist</em>, use its ▾ arrow to switch it to secret first. Public gists are refused.</li>
                    <li>
                      Copy the address from your browser's address bar. It looks like{' '}
                      <code>https://gist.github.com/&lt;your-username&gt;/&lt;32 letters and digits&gt;</code>.
                      Pasting just the 32-character ID also works.
                    </li>
                    <li>Use this same URL on every device you want to keep in sync.</li>
                  </ol>
                </div>
              )}
            </div>
            <div className="syncDialogField">
              <div className="syncDialogLabel">
                <label htmlFor={`${titleId}-token`}>GitHub API token</label>
                <HelpToggle open={help === 'token'} label="How to create a GitHub token"
                  onClick={() => setHelp(help === 'token' ? null : 'token')} />
              </div>
              <input id={`${titleId}-token`} type="password" required value={token} placeholder="github_pat_11ABC… or ghp_…"
                autoComplete="off" spellCheck={false} onChange={(event) => setToken(event.target.value)} />
              <small>Needs permission to read and write gists. Stored only in this browser.</small>
              {help === 'token' && (
                <div className="syncDialogHelp">
                  <p><strong>Recommended: fine-grained token</strong> (can only touch your gists)</p>
                  <ol>
                    <li>Open <a href={NEW_TOKEN_URL} target="_blank" rel="noopener noreferrer">GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token</a>.</li>
                    <li><em>Token name</em>: something like <code>my-learning-journey-sync</code>.</li>
                    <li><em>Resource owner</em>: your own account, not an organization.</li>
                    <li><em>Expiration</em>: pick how long it lasts. When it expires, sync shows an error; make a new token and enable sync again.</li>
                    <li><em>Repository access</em>: choose <em>Public repositories</em>. No repository access is needed.</li>
                    <li>
                      Under <em>Permissions</em>, open the permission picker, search for <strong>Gists</strong> and select it.
                      In the row that appears, change <em>Access</em> from <em>Read-only</em> to <strong>Read and write</strong>.
                      Add nothing else.
                    </li>
                    <li>Click <strong>Generate token</strong>, then copy it. It starts with <code>github_pat_</code> and is shown only once.</li>
                  </ol>
                  <p><strong>Alternative: classic token</strong></p>
                  <ol>
                    <li>Open <a href={NEW_CLASSIC_TOKEN_URL} target="_blank" rel="noopener noreferrer">GitHub → Developer settings → Tokens (classic) → Generate new token (classic)</a>.</li>
                    <li>
                      Add a note, pick an expiration, and tick <strong>only</strong> the <code>gist</code> scope.
                      GitHub labels it <em>"Create gists"</em>, but it is the read and write permission for gists;
                      classic tokens have no separate read/write option.
                    </li>
                    <li>Click <strong>Generate token</strong> and copy it. It starts with <code>ghp_</code>.</li>
                  </ol>
                  <p>You can paste the same token on each device, or make one per device so you can revoke them separately.</p>
                </div>
              )}
            </div>
            {error && <p className="syncDialogError" role="alert">{error}</p>}
            <div className="syncDialogActions">
              <button type="button" className="button button--secondary" onClick={onClose}>Cancel</button>
              <button type="submit" className="button button--primary" disabled={saving}>
                {saving ? 'Connecting…' : 'Enable sync'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}
