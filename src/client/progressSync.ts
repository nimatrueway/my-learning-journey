/**
 * Syncs reading progress across devices through a private GitHub Gist.
 * Each synced localStorage key carries a timestamp; the newest value wins per key.
 * When pulling after a page load, on returning to the tab or on reading again after a minute away,
 * the remote copy wins conflicts, so stale progress on a device that was idle doesn't overwrite newer reading elsewhere.
 */
import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';

export const SYNC_APPLIED_EVENT = 'reading-sync-applied';

const CONFIG_KEY = 'progress-sync:config';
const STATE_KEY = 'progress-sync:state';
export const GIST_FILE = 'my-learning-journey-progress.json';
const API = 'https://api.github.com';
const SYNCED_PREFIXES = ['reading-progress:', 'reading-complete:', 'reading-scroll:'];
const RECENT_MODULES_KEY = 'recent-modules';
const MAX_RECENT_MODULES = 10;
const IDLE_MS = 120_000;
// After this long without reading here, another device may have moved on; catch up before going on.
const AWAY_MS = 60_000;

type Entry = {v: string | null; t: number};
type Entries = Record<string, Entry>;
type Config = {token: string; gistId: string; login: string};
type LocalState = {entries: Entries; etag: string | null; remote: Entries};

export type SyncStatus = {
  connected: boolean;
  login: string | null;
  gistId: string | null;
  busy: boolean;
  lastSyncedAt: number | null;
  error: string | null;
};

let status: SyncStatus = {connected: false, login: null, gistId: null, busy: false, lastSyncedAt: null, error: null};
const listeners = new Set<() => void>();
let idleTimer: number | null = null;
let lastActivityAt = 0;
let running: Promise<void> | null = null;
let rerun: 'pull' | 'push' | null = null;

const setStatus = (next: Partial<SyncStatus>) => {
  status = {...status, ...next};
  listeners.forEach((listener) => listener());
};

export const getSyncStatus = (): SyncStatus => status;
export const subscribeSyncStatus = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const readJson = <T>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

const writeJson = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable; sync state lasts only for this page.
  }
};

const readConfig = (): Config | null => {
  const config = readJson<Config>(CONFIG_KEY);
  return config?.token && config.gistId ? config : null;
};

const readState = (): LocalState => {
  const state = readJson<LocalState>(STATE_KEY);
  return {entries: state?.entries ?? {}, etag: state?.etag ?? null, remote: state?.remote ?? {}};
};

const isSyncedKey = (key: string): boolean =>
  key === RECENT_MODULES_KEY || SYNCED_PREFIXES.some((prefix) => key.startsWith(prefix));

const readLocalValues = (): Record<string, string> => {
  const values: Record<string, string> = {};
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && isSyncedKey(key)) values[key] = localStorage.getItem(key) ?? '';
    }
  } catch {
    // Storage unavailable.
  }
  return values;
};

/** Stamps keys whose local value changed since the last sync. */
const stampLocalChanges = (entries: Entries, now: number): {entries: Entries; changed: boolean} => {
  const values = readLocalValues();
  const next: Entries = {...entries};
  let changed = false;
  for (const key of new Set([...Object.keys(values), ...Object.keys(entries)])) {
    const value = key in values ? values[key] : null;
    if ((entries[key]?.v ?? null) !== value) {
      next[key] = {v: value, t: now};
      changed = true;
    }
  }
  return {entries: next, changed};
};

type RecentModule = {key: string; accessedAt: number};

const mergeRecentModules = (a: string | null, b: string | null): string | null => {
  const parse = (raw: string | null): RecentModule[] => {
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((item): item is RecentModule => typeof item?.key === 'string' && typeof item?.accessedAt === 'number')
        : [];
    } catch {
      return [];
    }
  };
  const newest = new Map<string, RecentModule>();
  for (const item of [...parse(a), ...parse(b)]) {
    const existing = newest.get(item.key);
    if (!existing || item.accessedAt > existing.accessedAt) newest.set(item.key, item);
  }
  if (newest.size === 0) return a ?? b;
  return JSON.stringify(
    Array.from(newest.values())
      .sort((x, y) => y.accessedAt - x.accessedAt)
      .slice(0, MAX_RECENT_MODULES),
  );
};

/**
 * Merges remote entries into local ones. `localChanged` lists keys edited locally since the last sync;
 * with `remoteWins`, remote changes beat those local edits instead of comparing timestamps.
 */
const mergeEntries = (local: Entries, previousRemote: Entries, remote: Entries, remoteWins: boolean): Entries => {
  const merged: Entries = {...local};
  for (const [key, remoteEntry] of Object.entries(remote)) {
    const localEntry = local[key];
    if (key === RECENT_MODULES_KEY) {
      const v = mergeRecentModules(localEntry?.v ?? null, remoteEntry.v);
      merged[key] = {v, t: Math.max(localEntry?.t ?? 0, remoteEntry.t)};
      continue;
    }
    if (!localEntry) {
      merged[key] = remoteEntry;
      continue;
    }
    const remoteChanged = remoteEntry.t !== previousRemote[key]?.t;
    if (remoteWins && remoteChanged) merged[key] = remoteEntry;
    else if (remoteEntry.t > localEntry.t) merged[key] = remoteEntry;
  }
  return merged;
};

const sameEntries = (a: Entries, b: Entries): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (a[key]?.v !== b[key]?.v || a[key]?.t !== b[key]?.t) return false;
  }
  return true;
};

/** Writes merged values into localStorage; returns the keys whose value changed. */
const applyEntries = (entries: Entries): string[] => {
  const values = readLocalValues();
  const changed: string[] = [];
  try {
    for (const [key, entry] of Object.entries(entries)) {
      const current = key in values ? values[key] : null;
      if (current === entry.v) continue;
      if (entry.v === null) localStorage.removeItem(key);
      else localStorage.setItem(key, entry.v);
      changed.push(key);
    }
  } catch {
    // Storage unavailable.
  }
  return changed;
};

// Tombstones keep deletions syncing; drop them once they are old enough to have reached every device.
const pruneTombstones = (entries: Entries, now: number): Entries =>
  Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => entry.v !== null || now - entry.t < 90 * 24 * 3600 * 1000),
  );

const github = async (token: string, path: string, init: RequestInit = {}): Promise<Response> => {
  const response = await fetch(`${API}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? {'Content-Type': 'application/json'} : {}),
      ...init.headers,
    },
  });
  if (response.status === 401) throw new Error('GitHub rejected the token. Reconnect with a new one.');
  if (response.status === 403 || response.status === 429) {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const when = reset ? ` Try again after ${new Date(reset * 1000).toLocaleTimeString()}.` : '';
    throw new Error(`GitHub rate limit or permission error.${when}`);
  }
  if (response.status === 404) throw new Error('Gist not found, or the token lacks gist access.');
  return response;
};

const parseRemote = (content: string | undefined): Entries => {
  try {
    const parsed = JSON.parse(content ?? '{}') as {entries?: Entries};
    return parsed.entries ?? {};
  } catch {
    return {};
  }
};

const fetchRemote = async (config: Config, etag: string | null): Promise<{entries: Entries; etag: string | null} | null> => {
  const response = await github(config.token, `/gists/${config.gistId}`, {
    headers: etag ? {'If-None-Match': etag} : {},
  });
  if (response.status === 304) return null;
  if (!response.ok) throw new Error(`GitHub error ${response.status}.`);
  const gist = (await response.json()) as {files: Record<string, {content?: string; truncated?: boolean; raw_url?: string}>};
  const file = gist.files[GIST_FILE];
  let content = file?.content;
  if (file?.truncated && file.raw_url) content = await (await fetch(file.raw_url, {cache: 'no-store'})).text();
  return {entries: parseRemote(content), etag: response.headers.get('etag')};
};

const pushRemote = async (config: Config, entries: Entries): Promise<string | null> => {
  const response = await github(config.token, `/gists/${config.gistId}`, {
    method: 'PATCH',
    body: JSON.stringify({files: {[GIST_FILE]: {content: JSON.stringify({version: 1, entries})}}}),
  });
  if (!response.ok) throw new Error(`GitHub error ${response.status}.`);
  return response.headers.get('etag');
};

const notifyApplied = (changedKeys: string[]) => {
  if (changedKeys.length === 0) return;
  window.dispatchEvent(new CustomEvent(SYNC_APPLIED_EVENT, {detail: {keys: changedKeys}}));
  window.dispatchEvent(new Event('reading-progress-updated'));
  if (changedKeys.includes(RECENT_MODULES_KEY)) window.dispatchEvent(new Event('recent-modules-updated'));
};

const runSync = async (mode: 'pull' | 'push'): Promise<void> => {
  const config = readConfig();
  if (!config) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const state = readState();
  let local: Entries | null = null;
  setStatus({busy: true});
  try {
    const fetched = await fetchRemote(config, state.etag);
    const now = Date.now();
    // Look at local changes only once the request is back, so reading done while it was in flight
    // counts as a change here instead of being reverted to the value from before the request.
    local = stampLocalChanges(state.entries, now).entries;
    const remote = fetched?.entries ?? state.remote;
    let etag = fetched?.etag ?? state.etag;
    const merged = pruneTombstones(mergeEntries(local, state.remote, remote, mode === 'pull'), now);
    // Apply before uploading, so the reader jumps to another device's position without waiting on the upload.
    notifyApplied(applyEntries(merged));
    if (!sameEntries(merged, remote)) {
      etag = await pushRemote(config, merged);
    }
    writeJson(STATE_KEY, {entries: merged, etag, remote: merged} satisfies LocalState);
    setStatus({busy: false, lastSyncedAt: Date.now(), error: null});
  } catch (error) {
    writeJson(STATE_KEY, {...state, entries: local ?? stampLocalChanges(state.entries, Date.now()).entries} satisfies LocalState);
    setStatus({busy: false, error: error instanceof Error ? error.message : 'Sync failed.'});
  }
};

/** Runs one sync at a time; a request made during a run is queued, and a queued pull takes priority. */
export function syncNow(mode: 'pull' | 'push' = 'pull'): Promise<void> {
  if (running) {
    rerun = rerun === 'pull' || mode === 'pull' ? 'pull' : 'push';
    return running;
  }
  running = runSync(mode).finally(() => {
    running = null;
    const next = rerun;
    rerun = null;
    if (next) void syncNow(next);
  });
  return running;
}

const hasLocalChanges = (): boolean =>
  Boolean(readConfig()) && stampLocalChanges(readState().entries, Date.now()).changed;

/** Writes to the gist only when reading stops: the tab loses focus or the reader goes idle. */
const pushIfChanged = () => {
  if (idleTimer !== null) window.clearTimeout(idleTimer);
  idleTimer = null;
  if (hasLocalChanges()) void syncNow('push');
};

const checkIdle = () => {
  const idleFor = Date.now() - lastActivityAt;
  if (idleFor >= IDLE_MS) pushIfChanged();
  else idleTimer = window.setTimeout(checkIdle, IDLE_MS - idleFor);
};

/** Pulls what other devices did while this one was away, before reading here goes on. */
const catchUp = () => {
  lastActivityAt = Date.now();
  void syncNow('pull');
};

const markActivity = () => {
  // A window can stay focused while the reader is away, and macOS scrolls background windows
  // without focusing them, so returning to read counts as coming back even without a focus event.
  if (Date.now() - lastActivityAt >= AWAY_MS) catchUp();
  lastActivityAt = Date.now();
  if (idleTimer === null && readConfig()) idleTimer = window.setTimeout(checkIdle, IDLE_MS);
};

/** Accepts a gist URL (gist.github.com/user/<id>, api.github.com/gists/<id>) or a bare gist id. */
export function parseGistId(input: string): string | null {
  const match = input.trim().match(/(?:^|\/)([0-9a-f]{20,40})(?:[/#?.].*)?$/i);
  return match ? match[1] : null;
}

/** Throws a message suitable for showing in the sync form when the gist can't be used. */
async function checkGist(token: string, gistId: string, login: string): Promise<void> {
  const response = await github(token, `/gists/${gistId}`);
  if (!response.ok) throw new Error(`GitHub error ${response.status}.`);
  const gist = (await response.json()) as {public: boolean; owner?: {login: string}};
  if (gist.owner?.login !== login) throw new Error(`That gist belongs to ${gist.owner?.login ?? 'someone else'}, not ${login}.`);
  if (gist.public) throw new Error('That gist is public. Use a secret gist so your reading history stays private.');
}

/** Opts this device into sync. Throws if the token or gist can't be used, so the form can show why. */
export async function connectSync(token: string, gistUrl: string): Promise<void> {
  const trimmed = token.trim();
  const gistId = parseGistId(gistUrl);
  if (!gistId) throw new Error('Paste the gist URL, like https://gist.github.com/you/<id>.');
  if (!trimmed) throw new Error('Paste your GitHub token.');
  setStatus({busy: true, error: null});
  try {
    const user = await github(trimmed, '/user');
    if (!user.ok) throw new Error(`GitHub error ${user.status}.`);
    const {login} = (await user.json()) as {login: string};
    await checkGist(trimmed, gistId, login);
    writeJson(CONFIG_KEY, {token: trimmed, gistId, login} satisfies Config);
    // A fresh device has no sync history: local values start with timestamp 0 so remote progress wins.
    const entries = Object.fromEntries(Object.entries(readLocalValues()).map(([key, v]) => [key, {v, t: 0}]));
    writeJson(STATE_KEY, {entries, etag: null, remote: {}} satisfies LocalState);
    setStatus({connected: true, login, gistId, busy: false, error: null});
  } catch (error) {
    setStatus({busy: false});
    throw error;
  }
  await syncNow('pull');
}

export function disconnectSync(): void {
  try {
    localStorage.removeItem(CONFIG_KEY);
    localStorage.removeItem(STATE_KEY);
  } catch {
    // Storage unavailable.
  }
  setStatus({connected: false, login: null, gistId: null, lastSyncedAt: null, error: null});
}

const init = () => {
  const config = readConfig();
  setStatus({connected: Boolean(config), login: config?.login ?? null, gistId: config?.gistId ?? null});

  for (const type of ['scroll', 'keydown', 'pointerdown', 'wheel', 'touchstart']) {
    window.addEventListener(type, markActivity, {passive: true, capture: true});
  }
  window.addEventListener('blur', pushIfChanged);
  window.addEventListener('focus', catchUp);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUp();
    else pushIfChanged();
  });
  window.addEventListener('online', () => void syncNow('pull'));

  lastActivityAt = Date.now();
  if (config) void syncNow('pull');
};

if (ExecutionEnvironment.canUseDOM) init();
