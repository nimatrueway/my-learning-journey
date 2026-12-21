import {importLegacy, validDevice, validId, type Device, type LegacyEntries} from './progressMerge';

export type Config = {login: string; gistId: string; token: string};
export type Download = {devices: Device[]; etag: string | null};

// The original shared file stays available for migration and backup. Only device files are patched.
export const GIST_FILE = 'my-learning-journey-progress.json';
const deviceFile = (id: string) => `progress-${id}.json`;

export function parseGistId(input: string): string | null {
  const match = input.trim().match(/(?:^|\/)([0-9a-f]{20,40})(?:[/#?.].*)?$/i);
  return match?.[1].toLowerCase() ?? null;
}

/** No retry time means the reader needs to fix the connection first. */
export class GitHubError extends Error {
  constructor(message: string, readonly retryAt?: number) {
    super(message);
  }
}

async function github(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`https://api.github.com${path}`, {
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
  const {status, headers} = response;
  if (response.ok || status === 304) return response;
  if (status === 401) throw new GitHubError('GitHub rejected the token. Reconnect with a new one.');
  if (status === 404) throw new GitHubError('Gist not found, or the token lacks gist access.');
  if (status === 403 || status === 429) {
    const delay = Number(headers.get('retry-after')) * 1000;
    const reset = headers.get('x-ratelimit-remaining') === '0' ? Number(headers.get('x-ratelimit-reset')) * 1000 : 0;
    const retryAt = Math.max(Date.now() + (delay || (reset ? 1000 : 60_000)), reset);
    throw new GitHubError('GitHub rate limit or permission error.', retryAt);
  }
  throw new Error(`GitHub error ${status}.`);
}

type GistFile = {content?: string; truncated?: boolean; raw_url?: string};
type Gist = {public: boolean; owner?: {login: string}; files: Record<string, GistFile>};

function checkGist(gist: Gist, login: string) {
  if (gist.owner?.login !== login) throw new GitHubError(`This gist belongs to ${gist.owner?.login ?? 'someone else'}.`);
  if (gist.public !== false) throw new GitHubError('Use a secret gist so your reading history stays private.');
}

export async function verifyConnection(token: string, gistUrl: string): Promise<Config> {
  const gistId = parseGistId(gistUrl);
  if (!gistId) throw new Error('Paste the gist URL, like https://gist.github.com/you/<id>.');
  if (!token) throw new Error('Paste your GitHub token.');
  const {login} = await (await github(token, '/user')).json() as {login: string};
  const gist = await (await github(token, `/gists/${gistId}`)).json() as Gist;
  checkGist(gist, login);
  return {token, gistId, login};
}

async function readFile(file: GistFile, signal: AbortSignal): Promise<unknown> {
  let {content} = file;
  if (file.truncated) {
    if (!file.raw_url) throw new Error('GitHub returned an incomplete progress file.');
    const raw = await fetch(file.raw_url, {cache: 'no-store', signal});
    if (!raw.ok) throw new Error(`Could not download progress (HTTP ${raw.status}).`);
    content = await raw.text();
  }
  if (!content) throw new Error('Missing progress file contents.');
  return JSON.parse(content);
}

export async function download(config: Config, etag: string | null, signal: AbortSignal): Promise<Download | null> {
  const response = await github(config.token, `/gists/${config.gistId}`, {
    signal, headers: etag ? {'If-None-Match': etag} : {},
  });
  if (response.status === 304) return null;
  const gist = await response.json() as Gist;
  checkGist(gist, config.login);
  const devices: Device[] = [];
  for (const [name, file] of Object.entries(gist.files)) {
    if (name === GIST_FILE) {
      const old = await readFile(file, signal) as {entries?: LegacyEntries};
      if (old?.entries) devices.push(importLegacy(old.entries));
      continue;
    }
    const id = /^progress-([a-f0-9]{32})\.json$/.exec(name)?.[1];
    if (!id) continue;
    const device = await readFile(file, signal);
    if (!validDevice(device, id)) throw new GitHubError(`Check ${name} in the gist. It contains invalid progress data.`);
    devices.push(device);
  }
  return {devices, etag: response.headers.get('etag')};
}

export async function upload(config: Config, mine: Device, signal: AbortSignal): Promise<void> {
  if (!validId(mine.deviceId)) throw new Error('Missing device ID.');
  const body = JSON.stringify({files: {[deviceFile(mine.deviceId)]: {content: JSON.stringify(mine)}}});
  await github(config.token, `/gists/${config.gistId}`, {
    method: 'PATCH', body, signal,
    keepalive: document.visibilityState === 'hidden' && new Blob([body]).size < 60_000,
  });
}
