import {
  LEGACY_ID, displayPercent, importLegacy, isReadingPage, mergeRecent, pagePath, recordEdit, resolvePage,
  type Bookmark, type Device, type LegacyEntries, type ReadingEdit, type RecentModule,
} from './progressMerge';

const STORE_KEY = 'reading-library:v2';
const DRAFT_KEY = 'reading-draft:v2:';
const CHANNEL = 'reading-library';

export type SyncState = {
  gistId: string | null;
  etag: string | null;
  checkedAt: number | null;
  uploadedAt: number | null;
  /** Only the revision actually acknowledged by GitHub. Later edits remain pending. */
  uploaded: number;
  failure: {message: string; attempts: number; retryAt: number | null} | null;
};

export type Library = {mine: Device; peers: Device[]; sync: SyncState};
type Change = 'local' | 'remote' | 'tab' | 'status';
const listeners = new Set<(source: Change) => void>();
let channel: BroadcastChannel | undefined;
let library: Library;
let serialized: string | null = null;
let storageError: string | null = null;

export const getStorageError = () => storageError;
export const getLibrary = () => library;
export const devices = (state: Library) => [state.mine, ...state.peers];
export const getPage = (path: string, state = library) => resolvePage(devices(state), pagePath(path));
export const pageProgress = (path: string) => library ? displayPercent(getPage(path).furthestProgress) : 0;
export const pendingUpload = (state: Library) => state.mine.revision > state.sync.uploaded;
export const recentReadings = () => library ? mergeRecent(devices(library).flatMap(device => device.recent)) : [];

export function subscribeLibrary(listener: (source: Change) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(source: Change) {
  listeners.forEach(listener => listener(source));
  if (source === 'status') return;
  window.dispatchEvent(new Event('reading-progress-updated'));
  window.dispatchEvent(new Event('recent-modules-updated'));
}

function syncState(gistId: string | null): SyncState {
  return {gistId, etag: null, checkedAt: null, uploadedAt: null, uploaded: 0, failure: null};
}

function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}

function migrate(gistId: string | null): Library {
  const deviceId = randomId();
  const local: LegacyEntries = {};
  let remote: LegacyEntries = {};
  try {
    const previous = JSON.parse(localStorage.getItem('progress-sync:state') ?? '{}');
    if (gistId) remote = previous?.remote ?? {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^(reading-(scroll|progress|complete):|recent-modules$)/.test(key)) continue;
      local[key] = {v: localStorage.getItem(key), t: previous?.entries?.[key]?.t ?? 0};
    }
  } catch { /* Storage may be blocked. Keep the reader functional in memory. */ }
  // Keep the last shared copy for offline startup. Avoid promoting an old copy of
  // that same data to an independent, freshly read position on every device.
  const baseline = importLegacy(remote);
  const mine = importLegacy(local, deviceId);
  for (const [path, b] of Object.entries(mine.pages)) {
    const old = baseline.pages[path];
    if (old && old.percent === b.percent && old.completed === b.completed &&
        JSON.stringify(old.position) === JSON.stringify(b.position)) delete mine.pages[path];
  }
  mine.recent = mine.recent.filter(item => !baseline.recent.some(old => old.key === item.key && old.accessedAt >= item.accessedAt));
  if (!Object.keys(mine.pages).length && !mine.recent.length) mine.revision = 0;
  return {mine, peers: baseline.revision ? [baseline] : [], sync: syncState(gistId)};
}

/** Store writes and network I/O use separate locks. Reading continues during a slow PATCH. */
export async function exclusive<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(`${CHANNEL}:${name}`, work);
  return work();
}

export function refreshLibrary(): void {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw === serialized || !raw) return;
    const saved = JSON.parse(raw) as Library;
    const changed = !library || saved.mine.revision !== library.mine.revision ||
      saved.mine.deviceId !== library.mine.deviceId || JSON.stringify(saved.peers) !== JSON.stringify(library.peers);
    library = saved;
    serialized = raw;
    if (changed) notify('tab');
    else notify('status');
  } catch {
    storageError = 'Could not read this browser’s progress. Check site storage.';
  }
}

export function updateLibrary(source: Change, update: (current: Library) => Library): Promise<Library> {
  return exclusive('store', () => {
    refreshLibrary();
    const next = update(library);
    if (next === library && serialized) return library;
    library = next;
    try {
      const raw = JSON.stringify(next);
      localStorage.setItem(STORE_KEY, raw);
      serialized = raw;
      storageError = null;
    } catch {
      storageError = 'Progress is only in memory. Free some browser storage before closing this page.';
    }
    notify(source);
    channel?.postMessage('updated');
    return next;
  });
}

export function initializeLibrary(gistId: string | null): Promise<Library> {
  refreshLibrary();
  library ??= migrate(gistId);
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = refreshLibrary;
  }
  window.addEventListener('storage', event => {
    if (event.key === STORE_KEY) refreshLibrary();
  });
  // Two tabs can open a new profile at the same time. Both adopt the first persisted ID.
  return selectGist(gistId).then(recoverDrafts);
}

export function selectGist(gistId: string | null) {
  return updateLibrary('status', state => {
    if (!gistId || state.sync.gistId === gistId) return state;
    return {...state, peers: [], sync: syncState(gistId)};
  });
}

/** pagehide can terminate a tab before Web Locks grants it a turn. Journal only the
 * intentional edit synchronously; the normal commit or the next startup consumes it. */
export function stageReading(edit: ReadingEdit): () => void {
  const key = `${DRAFT_KEY}${library.mine.deviceId}:${randomId()}`;
  try {
    localStorage.setItem(key, JSON.stringify(edit));
  } catch { /* The regular commit reports storage errors. */ }
  return () => {
    if (!storageError) localStorage.removeItem(key);
  };
}

async function recoverDrafts(state: Library): Promise<Library> {
  if (storageError) return state;
  const prefix = DRAFT_KEY + state.mine.deviceId + ':';
  const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix));
  if (!keys.length) return state;
  const saved = await updateLibrary('tab', current => {
    let next = current;
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      let edit: ReadingEdit;
      try { edit = JSON.parse(raw); } catch { continue; }
      if (!edit?.accepted || typeof edit.path !== 'string' || !isReadingPage(edit.path)) continue;
      // Replaying a draft after a successful commit is harmless: its own revision is stale.
      const mine = recordEdit(next.mine, getPage(edit.path, next), edit);
      next = {...next, mine};
    }
    return next;
  });
  if (!storageError) keys.forEach(key => localStorage.removeItem(key));
  return saved;
}

/** The immutable device snapshot doubles as the durable upload queue, including offline. */
export function saveReading(edit: ReadingEdit, committed: (bookmark: Bookmark) => void): Promise<Library> {
  return updateLibrary('local', state => {
    const mine = recordEdit(state.mine, getPage(edit.path, state), edit);
    if (mine === state.mine) return state;
    committed(mine.pages[edit.path]);
    return {...state, mine};
  });
}

export function renameDevice(name: string): Promise<Library> {
  return updateLibrary('local', state => {
    const label = name.trim().slice(0, 40);
    if (!label || label === state.mine.name) return state;
    return {...state, mine: {...state.mine, name: label, revision: state.mine.revision + 1}};
  });
}

/** Take the newest snapshot from each writer. A delayed download can't roll back another writer. */
export function acceptDownload(state: Library, downloaded: Device[], etag: string | null): Library {
  const peers = new Map(state.peers.map(device => [device.deviceId, device]));
  let mine = state.mine;
  let uploaded = 0;
  for (const device of downloaded) {
    if (device.deviceId === mine.deviceId) {
      uploaded = device.revision;
      if (device.revision > mine.revision) mine = device;
    } else if (device.deviceId === LEGACY_ID || device.revision > (peers.get(device.deviceId)?.revision ?? -1)) {
      peers.set(device.deviceId, device);
    }
  }
  return {mine, peers: [...peers.values()], sync: {...state.sync, etag, uploaded, checkedAt: Date.now()}};
}

// Sidebar labels are supplied by React when the page mounts. Only a reading action
// attaches them to a synced bookmark. Opening a stale tab doesn't bump its last-read time.
let currentModule: RecentModule | undefined;
export const rememberModule = (module: RecentModule) => { currentModule = module; };
export const moduleFor = (path: string) => currentModule?.href === path ? currentModule : undefined;
