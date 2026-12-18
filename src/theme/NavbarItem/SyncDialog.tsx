import React, {useEffect, useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {connectSync, disconnectSync, syncNow, type SyncStatus} from '@site/src/client/progressSync';

const NEW_GIST_URL = 'https://gist.github.com/';
const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

type Props = {sync: SyncStatus; onClose: () => void};

export default function SyncDialog({sync, onClose}: Props): React.ReactElement {
  const [gistUrl, setGistUrl] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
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
            <p className="syncDialogText syncDialogMuted">
              {sync.error
                ?? (sync.lastSyncedAt ? `Last synced at ${new Date(sync.lastSyncedAt).toLocaleTimeString()}.` : 'Not synced yet.')}
            </p>
            <div className="syncDialogActions">
              <button type="button" className="button button--secondary" onClick={() => {
                if (window.confirm('Stop syncing on this device? Progress here and in the gist is kept.')) {
                  disconnectSync();
                  onClose();
                }
              }}>
                Disable sync
              </button>
              <button type="button" className="button button--primary" disabled={sync.busy} onClick={() => void syncNow('pull')}>
                {sync.busy ? 'Syncing…' : 'Sync now'}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)}>
            <p className="syncDialogText syncDialogMuted">
              Keeps your reading progress the same on every device. Use the same gist and token on each one.
            </p>
            <label className="syncDialogField">
              <span>Secret gist URL</span>
              <input ref={firstFieldRef} type="url" required value={gistUrl} placeholder="https://gist.github.com/you/abc123…"
                autoComplete="off" spellCheck={false} onChange={(event) => setGistUrl(event.target.value)} />
              <small>
                <a href={NEW_GIST_URL} target="_blank" rel="noopener noreferrer">Create a secret gist</a> with any file in it.
              </small>
            </label>
            <label className="syncDialogField">
              <span>GitHub API token</span>
              <input type="password" required value={token} placeholder="github_pat_…"
                autoComplete="off" spellCheck={false} onChange={(event) => setToken(event.target.value)} />
              <small>
                <a href={NEW_TOKEN_URL} target="_blank" rel="noopener noreferrer">Fine-grained token</a> with
                Gists read and write, or a classic token with the gist scope. Stored only in this browser.
              </small>
            </label>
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
