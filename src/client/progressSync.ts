import ExecutionEnvironment from '@docusaurus/ExecutionEnvironment';
import {download, GitHubError, upload, verifyConnection, type Config} from './gistTransport';
import {LEGACY_ID, type Device} from './progressMerge';
import {
  acceptDownload, devices, exclusive, getLibrary, getStorageError, initializeLibrary, pendingUpload,
  refreshLibrary, selectGist, subscribeLibrary, updateLibrary, type Library,
} from './progressStore';
import {flushReading} from './readingSession';

const CONFIG_KEY = 'progress-sync:config';
const PAUSE_MS = 3_000;
const INTERVAL_MS = 30_000;
const FOLLOW_UP_MS = 5_000;
const WRITE_INTERVAL_MS = 10_000;

export type SyncStatus = {
  connected: boolean;
  login: string | null;
  gistId: string | null;
  busy: boolean;
  offline: boolean;
  pending: boolean;
  checkedAt: number | null;
  uploadedAt: number | null;
  error: string | null;
  retryAt: number | null;
  devices: Device[];
};

export const SERVER_SYNC_STATUS: SyncStatus = {
  connected: false, login: null, gistId: null, busy: false, offline: false, pending: false,
  checkedAt: null, uploadedAt: null, error: null, retryAt: null, devices: [],
};
let status = SERVER_SYNC_STATUS;
let config: Config | null = null;
let controller: AbortController | null = null;
let connecting = false;
let pendingSince: number | undefined;
let lastEdit = 0;
let revision = 0;
let timer: number | undefined;
let followUp: number | undefined;
let queue = Promise.resolve();
const listeners = new Set<() => void>();

export const getSyncStatus = (): SyncStatus => status;
export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function syncLabel(sync: SyncStatus): string {
  if (!sync.connected) return 'Off';
  if (sync.offline) return 'Offline';
  if (sync.busy) return 'Syncing…';
  if (sync.error) return 'Sync failed';
  if (sync.pending) return 'Saved locally';
  return sync.checkedAt ? 'Synced' : 'Waiting to sync';
}

function readConfig(): Config | null {
  try {
    const value = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? 'null') as Config | null;
    return value?.token && value.login && /^[a-f0-9]{20,40}$/i.test(value.gistId) ? value : null;
  } catch {
    return null;
  }
}

/** A single timer covers quiet periods, continuous reading and persisted retry deadlines. */
function publish() {
  const state = getLibrary();
  const {sync, mine} = state;
  const pending = pendingUpload(state);
  if (!pending) pendingSince = undefined;
  if (pending && (pendingSince === undefined || revision !== mine.revision)) {
    lastEdit = Date.now();
    pendingSince ??= lastEdit;
  }
  revision = mine.revision;
  status = {
    connected: !!config, login: config?.login ?? null, gistId: config?.gistId ?? null,
    busy: !!controller || connecting, pending, offline: navigator.onLine === false,
    checkedAt: sync.checkedAt, uploadedAt: sync.uploadedAt,
    error: getStorageError() ?? (config && sync.failure?.message) ?? null,
    retryAt: sync.failure?.retryAt ?? null,
    devices: devices(state).filter(device => device.deviceId !== LEGACY_ID),
  };
  listeners.forEach(listener => listener());
  window.clearTimeout(timer);
  if (!config || status.busy || status.offline || getStorageError()) return;
  if (sync.failure) {
    if (sync.failure.retryAt !== null) {
      timer = window.setTimeout(() => requestSync('retry'), Math.max(0, sync.failure.retryAt - Date.now()));
    }
  } else {
    const check = document.hidden || !sync.checkedAt ? Infinity : sync.checkedAt + INTERVAL_MS;
    const due = pendingSince === undefined ? Infinity : Math.min(lastEdit + PAUSE_MS, pendingSince + INTERVAL_MS);
    const save = Math.max(due, (sync.uploadedAt ?? 0) + WRITE_INTERVAL_MS);
    const next = Math.min(check, save);
    if (Number.isFinite(next)) {
      timer = window.setTimeout(() => requestSync(save <= check ? 'save' : 'poll'), Math.max(0, next - Date.now()));
    }
  }
}

type Reason = 'check' | 'poll' | 'save' | 'flush' | 'manual' | 'retry';

/** All triggers use the same merge. Only the writer's own immutable snapshot goes into a PATCH. */
async function synchronize(reason: Reason, connection: Config) {
  refreshLibrary();
  const state = getLibrary();
  const {sync} = state;
  if (connection !== config || sync.gistId !== connection.gistId || navigator.onLine === false || getStorageError()) return;
  if (sync.failure?.retryAt && Date.now() < sync.failure.retryAt) return;
  if (sync.failure?.retryAt === null && reason !== 'manual') return;
  if (reason === 'retry' && !sync.failure) return;
  if ((reason === 'save' || reason === 'flush') && !pendingUpload(state)) return;
  // Another visible tab may have just polled while we waited for the network lock.
  if (reason === 'poll' && (document.hidden || (sync.checkedAt && Date.now() - sync.checkedAt < INTERVAL_MS - 1000))) return;

  const request = new AbortController();
  controller = request;
  const timeout = window.setTimeout(() => request.abort(), 25_000);
  const update = (change: (current: Library) => Library, remote = false) =>
    updateLibrary(remote ? 'remote' : 'status', current =>
      connection === config && current.sync.gistId === connection.gistId ? change(current) : current);
  publish();
  try {
    const result = await download(connection, sync.etag, request.signal);
    const latest = await update(current => result
      ? acceptDownload(current, result.devices, result.etag)
      : {...current, sync: {...current.sync, checkedAt: Date.now()}}, !!result);
    if (connection !== config || latest.sync.gistId !== connection.gistId || getStorageError()) return;
    const sent = latest.mine;
    const shouldSend = pendingUpload(latest) && (reason === 'flush' || reason === 'manual' ||
      !latest.sync.uploadedAt || Date.now() - latest.sync.uploadedAt >= WRITE_INTERVAL_MS);
    if (shouldSend) await upload(connection, sent, request.signal);
    // Keep the GET's ETag. The PATCH may include a concurrent update we haven't read yet.
    await update(current => ({...current, sync: {
      ...current.sync, failure: null,
      ...(shouldSend ? {uploaded: sent.revision, uploadedAt: Date.now()} : {}),
    }}));
  } catch (error) {
    const attempts = (sync.failure?.attempts ?? 0) + 1;
    const delay = Math.min(300_000, 5_000 * 2 ** (attempts - 1));
    const retryAt = error instanceof GitHubError && !error.retryAt ? null
      : Math.max(Date.now() + delay, error instanceof GitHubError ? error.retryAt ?? 0 : 0);
    const message = error instanceof Error ? error.message : 'Could not synchronize reading progress.';
    await update(current => ({...current, sync: {...current.sync, failure: {attempts, retryAt, message}}}));
  } finally {
    window.clearTimeout(timeout);
    controller = null;
    publish();
  }
}

function requestSync(reason: Reason): Promise<void> {
  const connection = config;
  if (!connection) return Promise.resolve();
  // Serialize across tabs as well as within this tab. Never hold the store lock over the network.
  queue = queue.then(() => exclusive('network', () => synchronize(reason, connection)));
  return queue;
}

export async function syncNow() {
  await flushReading();
  await requestSync('manual');
}

export function catchUp() {
  refreshLibrary();
  publish();
  if (!config || status.offline) return;
  if (followUp === undefined || !controller) void requestSync('check');
  // A device we just left might still be uploading when the first GET completes.
  window.clearTimeout(followUp);
  followUp = window.setTimeout(() => {
    followUp = undefined;
    if (document.visibilityState === 'visible') void requestSync('check');
  }, FOLLOW_UP_MS);
}

async function leave() {
  window.clearTimeout(followUp);
  followUp = undefined;
  await flushReading();
  if (pendingUpload(getLibrary())) await requestSync('flush');
}

export async function connectSync(token: string, gistUrl: string): Promise<void> {
  connecting = true;
  publish();
  try {
    const next = await verifyConnection(token.trim(), gistUrl);
    await selectGist(next.gistId);
    localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
    config = next;
  } finally {
    connecting = false;
    publish();
  }
  await syncNow();
}

export function disconnectSync(): void {
  localStorage.removeItem(CONFIG_KEY);
  controller?.abort();
  window.clearTimeout(followUp);
  config = null;
  publish();
}

function init() {
  config = readConfig();
  const ready = initializeLibrary(config?.gistId ?? null);
  subscribeLibrary(publish);
  window.addEventListener('storage', event => {
    if (event.key !== CONFIG_KEY) return;
    controller?.abort();
    config = readConfig();
    void selectGist(config?.gistId ?? null).then(catchUp);
  });
  window.addEventListener('focus', catchUp);
  window.addEventListener('pageshow', event => { if (event.persisted) catchUp(); });
  window.addEventListener('online', catchUp);
  window.addEventListener('offline', publish);
  window.addEventListener('blur', leave);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUp();
    else void leave();
  });
  void ready.then(catchUp);
}

if (ExecutionEnvironment.canUseDOM) init();
