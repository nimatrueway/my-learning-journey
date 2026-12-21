import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

// Execute the same client modules as the site, with an isolated browser and clock per device.
const modules = new Map();
function client(globals = {}) {
  const cache = new Map();
  function load(name) {
    if (name === '@docusaurus/ExecutionEnvironment') return {canUseDOM: !!globals.window};
    if (cache.has(name)) return cache.get(name);
    if (!modules.has(name)) {
      const source = readFileSync(new URL(`../src/client/${name}.ts`, import.meta.url), 'utf8');
      const compilerOptions = {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true};
      modules.set(name, ts.transpileModule(source, {compilerOptions}).outputText);
    }
    const exports = {};
    cache.set(name, exports);
    runInNewContext(modules.get(name), {exports, require: load, ...globals}, {filename: name});
    return exports;
  }
  return load;
}

const load = client();
const {importLegacy, recordEdit, resolvePage, validDevice} = load('./progressMerge');
const {acceptDownload} = load('./progressStore');
const {GIST_FILE} = load('./gistTransport');
const path = '/courses/books/homer/the-odyssey';
const other = '/courses/books/homer/the-iliad';
const laptop = () => importLegacy({}, 'a'.repeat(32));
const phone = () => importLegacy({}, 'b'.repeat(32));
const anchor = percent => ({heading: `section-${percent}`, block: 3, fraction: 0.5});
const edit = (percent, page, action = 'read') => ({
  title: 'The Odyssey', path, position: anchor(percent), percent, action,
  generation: page.generation, accepted: page.seen, lastReadAt: 1000,
});
function read(mine, percent, peers = [], action) {
  const page = resolvePage([mine, ...peers], path);
  return recordEdit(mine, page, edit(percent, page, action));
}

test('handoff and intentional rereading preserve the furthest position and completion', () => {
  const first = read(laptop(), 35);
  const next = read(phone(), 100, [first]);
  const reread = read(first, 10, [next]);
  for (const devices of [[reread, next], [next, reread]]) {
    const page = resolvePage(devices, path);
    assert.equal(page.choices.length, 1);
    assert.equal(page.choices[0].percent, 10);
    assert.equal(page.furthestProgress, 100);
    assert.equal(page.completed, true);
  }
  const reset = read(next, 0, [reread], 'reset');
  const stale = read(reread, 88);
  assert.equal(resolvePage([stale, reset], path).furthestProgress, 0);
  assert.equal(resolvePage([read(stale, 12, [reset]), reset], path).furthestProgress, 12);
});

test('simultaneous offline edits are recoverable; explicitly choosing either resolves the conflict', () => {
  const first = read(laptop(), 20);
  const a = read(first, 82);
  const b = read(phone(), 40, [first]);
  const page = resolvePage([b, a], path);
  assert.deepEqual(Array.from(page.choices, item => item.percent), [82, 40]);
  const choice = read(b, 40, [a]);
  const resolved = resolvePage([choice, a], path);
  assert.deepEqual(Array.from(resolved.choices, item => item.percent), [40]);
  assert.equal(resolved.furthestProgress, 82);
});

test('delayed and duplicate device snapshots cannot roll back a newer reading', () => {
  const first = read(laptop(), 35);
  const second = read(phone(), 75, [first]);
  const third = read(first, 25, [second]);
  const late = read(second, 80);
  function* orders(items) {
    if (items.length === 0) yield [];
    for (const [i, item] of items.entries()) {
      for (const rest of orders(items.filter((_, j) => i !== j))) yield [item, ...rest];
    }
  }
  for (const sequence of orders([first, second, third, late, first])) {
    let state = {mine: laptop(), peers: [], sync: {}};
    for (const snapshot of sequence) state = acceptDownload(state, [snapshot], null);
    const page = resolvePage([state.mine, ...state.peers], path);
    assert.deepEqual(Array.from(page.choices, item => item.percent), [80, 25]);
  }
});

test('a stale tab cannot replace its sibling’s later edit on the same device', () => {
  const first = read(laptop(), 35);
  const earlierPage = resolvePage([first], path);
  const later = read(first, 75);
  assert.equal(recordEdit(later, resolvePage([later], path), edit(36, earlierPage)), later);
});

test('legacy bookmarks import with normalized paths, old pixels, anchors and completed flags', () => {
  const original = {
    [`reading-scroll:${path}/?a=1`]: {v: '2300', t: 1},
    [`reading-progress:${path}`]: {v: '60', t: 3},
    [`reading-scroll:${path}`]: {v: JSON.stringify(anchor(60)), t: 2},
    [`reading-scroll:${other}`]: {v: '1450', t: 1},
    [`reading-complete:${other}`]: {v: '1', t: 2},
    'theme-ca8': {v: 'dark', t: 9},
  };
  const imported = importLegacy(original, laptop().deviceId);
  assert.equal(validDevice(imported, imported.deviceId), true);
  assert.equal(imported.pages[path].position.heading, 'section-60');
  assert.equal(imported.pages[other].position, 1450);
  assert.equal(imported.pages[other].completed, true);
  assert.equal(Object.keys(imported.pages).length, 2);
  const invalid = structuredClone(imported);
  invalid.pages[path].position.fraction = 12;
  assert.equal(validDevice(invalid, invalid.deviceId), false);
});

function gist() {
  const files = {[GIST_FILE]: {content: '{}'}};
  let rev = 0;
  const uploads = [];
  const gets = [];
  return {
    files, uploads, gets,
    async fetch(url, init) {
      assert.match(url, /^https:\/\/api.github.com\/gists\//);
      if (init.method === 'PATCH') {
        const changes = JSON.parse(init.body).files;
        assert.equal(Object.keys(changes).length, 1);
        const [name] = Object.keys(changes);
        const device = JSON.parse(changes[name].content);
        assert.equal(name, `progress-${device.deviceId}.json`);
        assert.ok(validDevice(device, device.deviceId));
        uploads.push(device);
        if (this.block) await this.block;
        if (this.error) return new Response(null, this.error);
        Object.assign(files, changes);
        rev++;
        return Response.json({}, {headers: {etag: String(rev)}});
      }
      gets.push(init.headers['If-None-Match']);
      if (init.headers['If-None-Match'] === String(rev)) return new Response(null, {status: 304});
      return Response.json({files, owner: {login: 'reader'}, public: false}, {headers: {etag: String(rev)}});
    },
  };
}

const drain = () => new Promise(resolve => setImmediate(resolve));
async function browser(api, id, data = new Map()) {
  let now = 1_000_000;
  const timers = new Map();
  let timerId = 0;
  const window = Object.assign(new EventTarget(), {
    setTimeout(fn, ms) {timers.set(++timerId, {fn, at: now + ms}); return timerId;},
    clearTimeout(key) {timers.delete(key);},
  });
  const document = Object.assign(new EventTarget(), {visibilityState: 'visible', hidden: false});
  const navigator = {onLine: true};
  const localStorage = {
    get length() {return data.size;},
    key: i => [...data.keys()][i], getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
  };
  for (const [key, value] of data) localStorage[key] = value;
  data.set('progress-sync:config', JSON.stringify({token: 'mock', gistId: 'f'.repeat(32), login: 'reader'}));
  const require = client({window, document, navigator, localStorage, Event, AbortController, Blob,
    Date: {now: () => now}, crypto: {getRandomValues: bytes => bytes.fill(id)}, fetch: api.fetch.bind(api)});
  const sync = require('./progressSync');
  const store = require('./progressStore');
  await drain();
  return {
    store, sync, data, navigator,
    async save(percent, pagePath = path) {
      const input = {...edit(percent, store.getPage(pagePath)), path: pagePath, lastReadAt: now};
      await store.saveReading(input, () => {});
    },
    async emit(type) {window.dispatchEvent(new Event(type)); await drain();},
    async tick(ms) {
      const until = now + ms;
      for (let steps = 0; ; steps++) {
        assert.ok(steps < 100, 'unexpected timer loop');
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > until) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
        await drain();
      }
      now = until;
    },
  };
}

test('two writers patch separate files, preserve the backup, and see both books on the next check', async () => {
  const api = gist();
  const backup = JSON.stringify({version: 1, entries: {[`reading-progress:${path}`]: {v: '10', t: 10}}});
  api.files[GIST_FILE].content = backup;
  const [a, b] = await Promise.all([browser(api, 1), browser(api, 2)]);
  assert.equal(a.store.pageProgress(path), 10);
  await Promise.all([a.save(70), b.save(85, other)]);
  await Promise.all([a.emit('blur'), b.emit('blur')]);
  assert.equal(api.uploads.length, 2);
  assert.equal(api.files[GIST_FILE].content, backup);
  assert.equal(Object.keys(api.files).length, 3);
  await Promise.all([a.emit('focus'), b.emit('focus')]);
  assert.equal(a.store.pageProgress(other), 85);
  assert.equal(b.store.pageProgress(path), 70);
  assert.equal(api.uploads.length, 2, 'downloads do not create device edits');
});

test('focus and a five-second follow-up cover a handoff while the other device is uploading', async () => {
  const api = gist();
  const [a, b] = await Promise.all([browser(api, 1), browser(api, 2)]);
  await a.save(70);
  await b.emit('focus');
  await a.tick(3000);
  assert.equal(api.uploads.length, 1);
  assert.equal(b.store.pageProgress(path), 0);
  await b.tick(5000);
  assert.equal(b.store.pageProgress(path), 70);
  await b.tick(30_000);
  assert.ok(api.gets.includes('1'), 'conditional checks continue while visible');
  assert.equal(api.uploads.length, 1);
});

test('continuous reading uploads within 30 seconds and a quiet reader uploads after 3 seconds', async () => {
  const api = gist();
  const a = await browser(api, 1);
  await a.tick(5000);
  for (let i = 1; i <= 30; i++) {await a.save(i); await a.tick(1000);}
  assert.equal(api.uploads.at(-1).pages[path].percent, 30);
  await a.tick(11_000);
  await a.save(45);
  await a.tick(2999);
  assert.equal(api.uploads.length, 1);
  await a.tick(1);
  assert.equal(api.uploads.length, 2);
  assert.equal(a.sync.syncLabel(a.sync.getSyncStatus()), 'Synced');
});

test('offline changes survive a restart, merge with another device and preserve both options', async () => {
  const api = gist();
  const [a, b] = await Promise.all([browser(api, 1), browser(api, 2)]);
  a.navigator.onLine = false;
  await a.emit('offline');
  await a.save(82);
  await a.emit('blur');
  assert.equal(a.sync.syncLabel(a.sync.getSyncStatus()), 'Offline');
  assert.equal(api.uploads.length, 0);
  await b.save(40);
  await b.emit('blur');
  const again = await browser(api, 3, a.data);
  assert.equal(api.uploads.length, 2);
  assert.deepEqual(Array.from(again.store.getPage(path).choices, b => b.percent), [82, 40]);
});

test('reloading before the storage lock is granted recovers the last edit only once', async () => {
  const api = gist();
  const a = await browser(api, 1);
  await a.save(25);
  a.store.stageReading(edit(70, a.store.getPage(path)));
  const interrupted = [...a.data].find(([key]) => key.startsWith('reading-draft:'));
  const b = await browser(api, 2, a.data);
  assert.equal(b.store.pageProgress(path), 70);
  assert.equal(b.store.getLibrary().mine.revision, 2);
  assert.equal(a.data.has(interrupted[0]), false);
  // A second interruption after commit but before cleanup must not mint another revision.
  a.data.set(...interrupted);
  const c = await browser(api, 3, a.data);
  assert.equal(c.store.getLibrary().mine.revision, 2);
  assert.equal(api.uploads.length, 1);
});

test('a failed upload stays pending and retries after backoff with the original reading revision', async () => {
  const api = gist();
  const a = await browser(api, 1);
  api.error = {status: 503};
  await a.save(60);
  await a.emit('blur');
  assert.ok(a.sync.getSyncStatus().pending);
  assert.equal(a.sync.syncLabel(a.sync.getSyncStatus()), 'Sync failed');
  await a.emit('focus');
  await a.tick(4999);
  assert.equal(api.uploads.length, 1);
  api.error = null;
  await a.tick(1);
  assert.deepEqual(api.uploads[0], api.uploads[1]);
  assert.equal(a.sync.getSyncStatus().pending, false);
});

test('retry-after survives reload and a manual sync cannot bypass the deadline', async () => {
  const api = gist();
  const a = await browser(api, 1);
  api.error = {status: 429, headers: {'retry-after': '90'}};
  await a.save(50);
  await a.emit('blur');
  api.error = null;
  const b = await browser(api, 1, a.data);
  await b.sync.syncNow();
  await b.tick(89_999);
  assert.equal(api.uploads.length, 1);
  await b.tick(1);
  assert.equal(api.uploads.length, 2);
  assert.equal(b.sync.getSyncStatus().error, null);
});

test('acknowledging a slow upload does not acknowledge edits made in flight', async () => {
  const api = gist();
  const a = await browser(api, 1);
  let release;
  api.block = new Promise(resolve => { release = resolve; });
  await a.save(35);
  const request = a.sync.syncNow();
  await drain();
  assert.equal(api.uploads[0].pages[path].percent, 35);
  await a.save(70);
  release();
  await request;
  assert.ok(a.sync.getSyncStatus().pending);
  await a.emit('blur');
  assert.equal(api.uploads[1].pages[path].percent, 70);
  assert.equal(a.sync.getSyncStatus().pending, false);
});
