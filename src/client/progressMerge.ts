import {validPosition, type ReadingPoint} from './readingAnchor';

export type Clock = Record<string, number>;

export type Bookmark = ReadingPoint & {
  deviceId: string;
  /** Revisions accepted on this page, including the writer's own revision. */
  seen: Clock;
  generation: number;
  furthestProgress: number;
  completed: boolean;
  lastReadAt: number;
  title: string;
  imported?: boolean;
};

export type RecentModule = {
  key: string;
  course: string;
  module: string;
  page: string;
  href: string;
  accessedAt: number;
};

/** Only the owner writes this file. Each page keeps its last reading action on this device. */
export type Device = {
  version: 2;
  deviceId: string;
  name: string;
  revision: number;
  pages: Record<string, Bookmark>;
  recent: RecentModule[];
};

export type PageProgress = {
  generation: number;
  seen: Clock;
  /** All independent positions, with the suggested resume position first. */
  choices: Bookmark[];
  furthestProgress: number;
  completed: boolean;
};

export type ReadingEdit = ReadingPoint & {
  path: string;
  title: string;
  lastReadAt: number;
  generation: number;
  accepted: Clock;
  /** Highest text position in this batch, even if the reader has already scrolled back. */
  peak?: number;
  action: 'read' | 'reset' | 'complete';
  recent?: RecentModule;
};

export const LEGACY_ID = 'legacy';
export const pagePath = (path: string): string => path.split(/[?#]/, 1)[0].replace(/\/+$/, '');
export function isReadingPage(path: string): boolean {
  const normalized = pagePath(path);
  return /^\/(?!\/)[^\\\s]*$/.test(normalized) && normalized.includes('/courses/');
}
export const displayPercent = (percent: number): number => percent === 100 ? 100 : Math.min(99, Math.round(percent));

export function joinClocks(...clocks: Clock[]): Clock {
  const result: Clock = {};
  for (const clock of clocks) {
    for (const [id, revision] of Object.entries(clock)) result[id] = Math.max(result[id] ?? 0, revision);
  }
  return result;
}

export function includesClock(clock: Clock, other: Clock): boolean {
  return Object.entries(other).every(([id, revision]) => (clock[id] ?? 0) >= revision);
}

/** Reading order is causal. Clocks on the phone and laptop can disagree by hours. */
export function resolvePage(devices: Device[], path: string): PageProgress {
  const all = devices.map(device => device.pages[path]).filter(Boolean);
  // An explicit reset starts a new generation. An old device reconnecting cannot undo it.
  const generation = Math.max(0, ...all.map(b => b.generation));
  const current = all.filter(b => b.generation === generation);
  const choices = current.filter(b => !current.some(other =>
    other !== b && (other.seen[b.deviceId] ?? 0) >= b.seen[b.deviceId],
  ));
  // Keep all concurrent bookmarks. Break ties identically even with a different device order.
  choices.sort((a, b) => Number(!!a.imported) - Number(!!b.imported) || b.percent - a.percent ||
    (a.deviceId < b.deviceId ? -1 : a.deviceId === b.deviceId ? 0 : 1));
  const completed = current.some(b => b.completed);
  return {
    generation,
    seen: joinClocks(...current.map(b => b.seen)),
    choices,
    furthestProgress: completed ? 100 : Math.max(0, ...current.map(b => b.furthestProgress)),
    completed,
  };
}

export function mergeRecent(items: RecentModule[]): RecentModule[] {
  const newest = new Map<string, RecentModule>();
  for (const item of items) {
    const previous = newest.get(item.key);
    if (!previous || previous.accessedAt < item.accessedAt) newest.set(item.key, item);
  }
  return [...newest.values()].sort((a, b) => b.accessedAt - a.accessedAt).slice(0, 10);
}

/** The only operation that advances a bookmark. A fetch, retry or restore never calls this. */
export function recordEdit(mine: Device, page: PageProgress, edit: ReadingEdit): Device {
  const {path, position, percent, accepted, lastReadAt, title} = edit;
  const {deviceId} = mine;
  const previous = mine.pages[path];
  if (edit.generation !== page.generation) return mine;
  // A stale tab must first display or explicitly accept a newer edit by this same browser.
  if (previous && previous.generation === page.generation &&
    previous.seen[deviceId] > (accepted[deviceId] ?? 0)) return mine;
  const reset = edit.action === 'reset';
  const peak = Math.max(percent, edit.peak ?? 0);
  const completed = !reset && (page.completed || peak === 100 || edit.action === 'complete');
  const revision = mine.revision + 1;
  const bookmark: Bookmark = {
    deviceId, title, lastReadAt,
    seen: {...accepted, [deviceId]: revision},
    generation: page.generation + (reset ? 1 : 0),
    position: reset ? 0 : position,
    percent: reset ? 0 : percent,
    furthestProgress: reset ? 0 : completed ? 100 : Math.max(page.furthestProgress, peak),
    completed,
  };
  const recent = edit.recent ? mergeRecent([{...edit.recent, accessedAt: lastReadAt}, ...mine.recent]) : mine.recent;
  return {...mine, revision, pages: {...mine.pages, [path]: bookmark}, recent};
}

// Only accept reading data from a Gist. Never copy arbitrary keys into localStorage.
const counter = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const timestamp = (n: unknown): n is number => counter(n) && n <= 8.64e15;
const percentage = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 100;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const validId = (id: string): boolean => /^[a-f0-9]{32}$/.test(id);

export function validRecent(v: unknown): v is RecentModule {
  return object(v) && typeof v.key === 'string' && typeof v.course === 'string' && typeof v.module === 'string' &&
    typeof v.page === 'string' && typeof v.href === 'string' && isReadingPage(v.href) && timestamp(v.accessedAt);
}

export function validDevice(value: unknown, id: string): value is Device {
  if (!object(value) || value.version !== 2 || value.deviceId !== id || !validId(id) ||
    !counter(value.revision) || typeof value.name !== 'string' || !object(value.pages) ||
    !Array.isArray(value.recent) || !value.recent.every(validRecent)) return false;
  const revision = value.revision;
  return Object.entries(value.pages).every(([path, b]) => isReadingPage(path) && pagePath(path) === path &&
    object(b) && b.deviceId === id && typeof b.title === 'string' && counter(b.generation) && timestamp(b.lastReadAt) &&
    validPosition(b.position) && percentage(b.percent) && percentage(b.furthestProgress) && b.furthestProgress >= b.percent &&
    typeof b.completed === 'boolean' && b.completed === (b.furthestProgress === 100) && object(b.seen) &&
    counter(b.seen[id]) && b.seen[id] > 0 && b.seen[id] <= revision &&
    Object.entries(b.seen).every(([writer, n]) => (writer === LEGACY_ID || validId(writer)) && counter(n)));
}

export type LegacyEntries = Record<string, {v: string | null; t: number}>;

/** Read v1 once as a baseline. Numeric offsets and bookmarks with anchors are both supported. */
export function importLegacy(entries: LegacyEntries, deviceId = LEGACY_ID): Device {
  const pages: Device['pages'] = {};
  const scrollTimes = new Map<string, number>();
  let recent: RecentModule[] = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry || typeof entry.v !== 'string') continue;
    if (key === 'recent-modules') {
      try {
        const items: unknown = JSON.parse(entry.v);
        if (Array.isArray(items)) recent = mergeRecent(items.filter(validRecent));
      } catch { /* Ignore an invalid list without losing the bookmarks. */ }
      continue;
    }
    const match = /^reading-(scroll|progress|complete):(.+)$/.exec(key);
    if (!match || !isReadingPage(match[2])) continue;
    const path = pagePath(match[2]);
    const b = pages[path] ??= {
      deviceId, title: path.slice(path.lastIndexOf('/') + 1), imported: true,
      generation: 0, seen: {[deviceId]: 1}, position: 0, percent: 0, furthestProgress: 0, completed: false, lastReadAt: 0,
    };
    if (match[1] === 'scroll') {
      try {
        const position: unknown = JSON.parse(entry.v);
        if (validPosition(position) && (entry.t ?? 0) >= (scrollTimes.get(path) ?? 0)) {
          b.position = position;
          scrollTimes.set(path, entry.t ?? 0);
        }
      } catch { /* The percentage can still be imported. */ }
    } else if (match[1] === 'progress' && percentage(Number(entry.v))) b.percent = Number(entry.v);
    else if (match[1] === 'complete' && entry.v === '1') b.completed = true;
    b.lastReadAt = Math.max(b.lastReadAt, timestamp(entry.t) ? entry.t : 0);
    // A cached v1 snapshot may predate the last reading on another v1 device.
    if (deviceId === LEGACY_ID) b.seen[deviceId] = Math.max(1, b.lastReadAt);
    b.completed ||= b.percent === 100;
    b.furthestProgress = b.completed ? 100 : b.percent;
  }
  const revision = Object.keys(pages).length || recent.length ? 1 : 0;
  return {version: 2, deviceId, name: `Device ${deviceId.slice(0, 5)}`, revision, pages, recent};
}
