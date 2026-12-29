import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canvasScale, clamp, currentPage, normalizeLibrary, pageLayout, selectPapers, tagCounts, normalizeFilters } from '../js/core.mjs';
import { createStore, STORAGE_KEY } from '../js/storage.mjs';
import { Drive, KEY_MESSAGE, toBase64, fromBase64 } from '../js/drive.mjs';
import { takeKey } from '../js/app.mjs';
import { appsScript, SCRIPT_URL, TEST_KEY } from './support/apps-script.mjs';

const fixture = JSON.parse(readFileSync(new URL('../demo/papers.json', import.meta.url)));
const memory = () => { const values = new Map(); return { values, getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }; };

test('library orders stars descending regardless of read status; filters tags and Japanese titles', () => {
  const { papers } = normalizeLibrary(fixture);
  assert.deepEqual(selectPapers(papers).map(p => p.id), ['demo-read', 'demo-first', 'demo-long', 'demo-no-pdf', 'demo-empty', 'demo-missing', 'demo-translation-long', 'demo-translation-short']);
  assert.deepEqual(selectPapers(papers, '光の模').map(p => p.id), ['demo-first']);
  assert.deepEqual(selectPapers(papers, '積み木').map(p => p.id), ['demo-first']);
  assert.equal(selectPapers(papers, 'EMPTY')[0].id, 'demo-empty');
  assert.equal(selectPapers(papers, '読書ui').length, 3);
  assert.equal(selectPapers(papers, 'not found').length, 0);
  assert.equal(papers[1].summary[1].heading, 'アブストラクト');
});

test('missing pdf, summary, tags and invalid optional values are safe', () => {
  const { papers } = normalizeLibrary({ papers: [{ id: 'empty', pdf: null }, { pdf: { name: '' }, summary: null, tags: null }] });
  assert.equal(papers[0].pdf, null);
  assert.deepEqual(papers[0].summary, []);
  assert.deepEqual(papers[0].tags, []);
  assert.equal(selectPapers(papers).length, 2);
  assert.throws(() => normalizeLibrary({}), /papers/);
});

test('the key link is saved into paper-reader-v1 and removed from the URL; other or empty fragments are ignored', () => {
  const storage = memory();
  const store = createStore(storage);
  let replaced = null;
  const history = { replaceState: (...args) => { replaced = args[2]; } };
  assert.equal(takeKey({ hash: '#key=' + encodeURIComponent(TEST_KEY + '+/='), pathname: '/app-paper-reader/', search: '' }, history, store), true);
  assert.equal(replaced, '/app-paper-reader/');
  assert.equal(store.state.key, TEST_KEY + '+/=');
  assert.equal(createStore(storage).state.key, TEST_KEY + '+/=');
  assert.deepEqual([...storage.values.keys()], [STORAGE_KEY]);
  replaced = null;
  assert.equal(takeKey({ hash: '', pathname: '/app-paper-reader/', search: '' }, history, store), false);
  assert.equal(takeKey({ hash: '#section', pathname: '/app-paper-reader/', search: '' }, history, store), false);
  assert.equal(replaced, null);
  assert.equal(takeKey({ hash: '#key=', pathname: '/app-paper-reader/', search: '?demo=1' }, history, store), false);
  assert.equal(replaced, '/app-paper-reader/?demo=1');
  assert.equal(store.state.key, TEST_KEY + '+/=');
});

test('one storage key persists page 7, split bounds, key and snapshot; clear keeps the key and snapshot; the old login state is dropped', () => {
  const storage = memory();
  storage.setItem(STORAGE_KEY, JSON.stringify({ session: { accessToken: 'old', expiresAt: 9e15 }, pendingLogin: { state: 'x' }, settings: { method: 'popup', path: 'my/survey' }, folders: { 'my/survey': { survey: 'a', reader: 'b' } }, reading: { pending: [{ path: 'my/survey', event: { id: 'p' } }] } }));
  let store = createStore(storage);
  assert.equal(store.state.session, undefined);
  assert.equal(store.state.pendingLogin, undefined);
  assert.equal(store.state.folders, undefined);
  assert.deepEqual(store.state.settings, { path: 'my/survey' });
  assert.equal(store.state.reading.pending.length, 1);
  store.setPage('demo:paper', 7);
  store.state.panelWidth = 73;
  store.state.key = TEST_KEY;
  assert.equal(store.saveSnapshot({ papers: [], generated: 'g' }, [], 1234), true);
  store = createStore(storage);
  assert.equal(store.page('demo:paper'), 7);
  assert.equal(store.state.panelWidth, 73);
  assert.deepEqual(store.state.snapshot, { library: { papers: [], generated: 'g' }, feedLog: [], at: 1234 });
  assert.ok(!storage.getItem(STORAGE_KEY).includes('accessToken'));
  assert.deepEqual([...storage.values.keys()], [STORAGE_KEY]);
  store.clearReading();
  assert.equal(store.page('demo:paper'), 1);
  assert.equal(store.state.panelWidth, 50);
  assert.equal(store.state.key, TEST_KEY);
  assert.equal(store.state.snapshot.at, 1234);
  assert.equal(clamp(90, 25, 75), 75);
  assert.equal(clamp(-5, 25, 75), 25);
  storage.setItem(STORAGE_KEY, JSON.stringify({ snapshot: { library: null, feedLog: [], at: 1 } }));
  assert.equal(createStore(storage).state.snapshot, null);
});

test('a snapshot that does not fit is dropped alone; pending records and the key are kept', () => {
  const values = new Map();
  let quota;
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { if (value.length > quota) throw new Error('quota'); values.set(key, value); } };
  const messages = [];
  const store = createStore(storage, message => messages.push(message));
  quota = JSON.stringify(store.state).length + 230;
  store.state.key = 'k';
  store.state.reading.pending.push({ path: 'p', event: { id: 'paper' } });
  assert.equal(store.saveSnapshot({ papers: [{ id: 'x'.repeat(700) }] }, []), false);
  assert.equal(store.state.snapshot, null);
  const saved = JSON.parse(values.get(STORAGE_KEY));
  assert.equal(saved.key, 'k');
  assert.equal(saved.reading.pending.length, 1);
  assert.equal(saved.snapshot, null);
  // a later save that no longer fits with the snapshot drops only the snapshot
  assert.equal(store.saveSnapshot({ papers: [] }, []), true);
  store.state.reading.pending.push({ path: 'p', event: { id: 'y'.repeat(160) } });
  assert.equal(store.save(), true);
  assert.equal(JSON.parse(values.get(STORAGE_KEY)).reading.pending.length, 2);
  assert.deepEqual(messages, []);
});

test('corrupt or denied storage does not crash and reports failure', () => {
  const messages = [];
  const store = createStore({ getItem: () => '{', setItem: () => { throw new Error(); } }, message => messages.push(message));
  assert.equal(store.page('x'), 1);
  assert.equal(store.save(), false);
  assert.equal(messages.length, 1);
});

test('page geometry restores page 7 at multiple widths and limits canvas memory', () => {
  for (const width of [211, 390, 422, 633]) for (const zoom of [0.5, 1, 4]) {
    const layout = pageLayout(Array.from({ length: 12 }, () => ({ width: 612, height: 792 })), width, zoom);
    assert.equal(currentPage(layout.pages.map(p => p.top), layout.pages[6].top, 280), 7);
    const page = layout.pages[0];
    const ratio = canvasScale(page.width, page.height, 3);
    assert.ok(page.width * page.height * ratio ** 2 <= 4_000_001);
    assert.ok(page.width * ratio <= 8192);
  }
});

test('Drive sends one plain POST per request with the key in the body, never in the URL or headers', async () => {
  const server = appsScript({ library: fixture });
  server.addPdf("a'\\b#2.pdf", 'pdf-id');
  const store = createStore(memory());
  store.state.key = TEST_KEY;
  let badKey = 0;
  const drive = new Drive(store, { url: SCRIPT_URL, onBadKey: () => badKey++, fetcher: server.fetcher });
  assert.deepEqual(await drive.library(), fixture);
  assert.equal(await drive.pdfId({ pdf: { drive_id: 'direct', name: 'sample.pdf' } }), 'direct');
  assert.equal(server.requests.length, 1);
  assert.equal(await drive.pdfId({ pdf: { name: "a'\\b#2.pdf" } }), 'pdf-id');
  assert.equal(await drive.pdfId({ pdf: { name: 'missing.pdf' } }), null);
  assert.deepEqual(server.requests.map(r => r.op), ['library', 'findPdf', 'findPdf']);
  assert.ok(server.requests.every(r => r.key === TEST_KEY));
  store.state.key = 'wrong-key';
  await assert.rejects(drive.library(), error => error.status === 401 && error.message === KEY_MESSAGE);
  assert.equal(badKey, 1);
  store.state.key = '';
  const before = server.requests.length;
  await assert.rejects(drive.library(), error => error.status === 401);
  assert.equal(server.requests.length, before);
  assert.equal(badKey, 2);
  await assert.rejects(new Drive(store, { fetcher: server.fetcher }).library(), error => error.code === 'not-configured');
  store.state.key = TEST_KEY;
  server.readFailure = 503;
  await assert.rejects(drive.library(), error => error.status === 503);
  server.readFailure = null;
  const broken = new Drive(store, { url: SCRIPT_URL, fetcher: async () => ({ ok: true, status: 200, text: async () => '<html>sign in</html>' }) });
  await assert.rejects(broken.library(), /返事を読めません/);
});

test('files outside survey are refused; PDFs and figures come back as the same bytes', async () => {
  const server = appsScript();
  server.addPdf('A.pdf', 'pdf-a', '%PDF-1.7 fictional');
  server.addFigure('fig-1', [137, 80, 78, 71, 255, 0]);
  server.addPrivate('diary');
  const store = createStore(memory());
  store.state.key = TEST_KEY;
  const drive = new Drive(store, { url: SCRIPT_URL, fetcher: server.fetcher });
  const progress = [];
  const bytes = await drive.pdfSource('pdf-a').load(value => progress.push(value));
  assert.equal(Buffer.from(bytes).toString(), '%PDF-1.7 fictional');
  const blob = await drive.figureBlob({ name: 'f.png', drive_id: 'fig-1' });
  assert.equal(blob.type, 'image/png');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [137, 80, 78, 71, 255, 0]);
  await assert.rejects(drive.fileBytes('diary'), error => error.status === 403);
  await assert.rejects(drive.fileBytes('nothing'), error => error.status === 404);
  assert.equal(await drive.figureBlob({ name: 'x' }), null);
  store.state.key = '';
  assert.equal(await drive.figureBlob({ name: 'f.png', drive_id: 'fig-1' }), null);
  const all = Uint8Array.from({ length: 70000 }, (_, i) => i % 256);
  assert.deepEqual(fromBase64(toBase64(all)), all);
});

test('Drive calls the fetcher as a plain function, as Safari requires for window.fetch', async () => {
  const store = createStore(memory());
  store.state.key = TEST_KEY;
  const drive = new Drive(store, { url: SCRIPT_URL, fetcher: function () {
    if (this !== undefined) throw new TypeError('Can only call Window.fetch on instances of Window');
    return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data: fixture }) });
  } });
  await drive.library();
});

test('filters preserve star order, count papers once per tag, and include every non-unread status as read', () => {
  const { papers } = normalizeLibrary(fixture);
  assert.deepEqual(selectPapers(papers, '', { status: 'unread', tags: ['読書UI'] }).map(p => p.id), ['demo-first', 'demo-long']);
  assert.deepEqual(selectPapers(papers, '', { tags: ['読書UI', '架空実験'] }).map(p => p.id), ['demo-read', 'demo-long']);
  const statuses = ['未読', '読了', '既読', '', 'その他'].map((read_status, i) => ({ ...papers[0], id: String(i), read_status }));
  assert.deepEqual(selectPapers(statuses, '', { status: 'read' }).map(p => p.id), ['1', '2', '3', '4']);
  assert.deepEqual(tagCounts([{ tags: ['a', 'a', 'b'] }, { tags: ['b'] }]), [{ tag: 'b', count: 2 }, { tag: 'a', count: 1 }]);
  assert.deepEqual(normalizeFilters({ status: 'bad', tags: ['a', 'a', null, 'gone'] }, new Set(['a'])), { status: 'all', tags: ['a'] });
  assert.deepEqual(normalizeFilters(null), { status: 'all', tags: [] });
});

test('filter storage defaults for old data and validates malformed saved choices without changing existing fields', () => {
  const storage = memory();
  storage.setItem(STORAGE_KEY, JSON.stringify({ pages: { paper: 7 }, filters: { status: 'bad', tags: 'bad' } }));
  const store = createStore(storage);
  assert.deepEqual(store.state.filters, { status: 'all', tags: [] });
  store.state.filters = { status: 'read', tags: ['a'] };
  store.save();
  const reloaded = createStore(storage);
  assert.deepEqual(reloaded.state.filters, { status: 'read', tags: ['a'] });
  assert.equal(reloaded.page('paper'), 7);
  assert.deepEqual(createStore(memory()).state.filters, { status: 'all', tags: [] });
});

test('four sort orders resolve star/date/title ties and keep missing or invalid dates last in both directions', () => {
  const rows = [
    { id: 'a', title: 'A', importance: '★★', added: '2026-10-20T00:00:00+09:00', read_status: '未読' },
    { id: 'b', title: 'B', importance: '★★', added: '2026-10-22T00:00:00+09:00', read_status: '読了' },
    { id: 'c', title: 'C', importance: '★', added: '2026-10-22T00:00:00+09:00' },
    { id: 'd', title: 'D', importance: '★★', added: 'bad' },
    { id: 'e', title: 'E', importance: '★★' },
    { id: 'f', title: 'F', importance: '★★', added: '2026-10-21T15:00:00Z' },
  ].map(p => ({ ...p, tags: ['tag'] }));
  const { papers } = normalizeLibrary({ papers: rows });
  const orders = {
    'stars-desc': ['b', 'f', 'a', 'd', 'e', 'c'],
    'stars-asc': ['c', 'b', 'f', 'a', 'd', 'e'],
    'added-desc': ['b', 'c', 'f', 'a', 'd', 'e'],
    'added-asc': ['a', 'b', 'c', 'f', 'd', 'e'],
  };
  for (const [sort, expected] of Object.entries(orders)) {
    assert.deepEqual(selectPapers(papers, '', {}, sort).map(p => p.id), expected);
    assert.deepEqual(selectPapers(papers, 'tag', { tags: ['tag'], status: 'read' }, sort).map(p => p.id), expected.filter(id => id !== 'a'));
  }
  assert.deepEqual(selectPapers(papers, '', {}, 'unknown').map(p => p.id), orders['stars-desc']);
  assert.deepEqual(papers.map(p => p.id), rows.map(p => p.id), 'sorting must not mutate the source');
  assert.equal(papers[4].added, '');
  assert.ok(papers.every(p => p.comment === ''));
});

test('old storage and papers accept missing added/comments; all saved sorts reload and unknown sorts default', () => {
  const storage = memory();
  for (const sort of [undefined, 'unknown', null, 'stars-desc', 'stars-asc', 'added-desc', 'added-asc']) {
    storage.setItem(STORAGE_KEY, JSON.stringify({ sort, pages: { paper: 7 } }));
    const store = createStore(storage);
    const expected = typeof sort === 'string' && sort !== 'unknown' ? sort : 'stars-desc';
    assert.equal(store.state.sort, expected);
    assert.deepEqual(store.state.comments, { pending: [], overrides: {}, lastAt: 0 });
    store.save();
    assert.equal(createStore(storage).state.sort, expected);
    assert.equal(createStore(storage).page('paper'), 7);
  }
  const { papers } = normalizeLibrary({ papers: [{ id: 'old' }, { id: 'invalid', added: null, comment: 42 }] });
  assert.ok(papers.every(p => p.added === '' && p.comment === ''));
});
