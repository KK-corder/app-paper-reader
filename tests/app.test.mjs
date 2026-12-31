import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startApp } from '../js/app.mjs';
import { appsScript, SCRIPT_URL, TEST_KEY } from './support/apps-script.mjs';
import { makeDOM } from './support/dom.mjs';
import { readingDrive, savedSession } from './support/reading-drive.mjs';

class Viewer {
  constructor(scroller, pages, callbacks) { this.callbacks = callbacks; this.zoom = 1; this.calls = []; }
  close() { this.zoom = 1; }
  schedule() {}
  relayout(zoom) { this.zoom = zoom; }
  async open(source, page) { this.calls.push({ source, page }); this.callbacks.onReady(12); this.callbacks.onPage(page, 12); }
}

const rowText = row => row.children.find(n => n.className === 'texts paper-text');
const rowTitle = row => rowText(row).children.find(n => n.className === 't2 paper-title-en')?.textContent
  || rowText(row).children[0].children[0].textContent;

const fixture = JSON.parse(await readFile(new URL('../demo/papers.json', import.meta.url)));
function fakeFetch(request, options) {
  if (this !== undefined) throw new TypeError('fetch must be called without this');
  const url = String(request);
  assert.equal(options.cache, 'no-store');
  assert.ok(!url.startsWith('https://'), 'demo must never access Google or another external service');
  if (url.endsWith('papers.json')) return Promise.resolve({ ok: true, json: async () => structuredClone(fixture) });
  assert.equal(options.method, 'HEAD');
  return Promise.resolve({ ok: !url.includes('missing-demo'), status: url.includes('missing-demo') ? 404 : 200 });
}

test('demo flow: list, filters, open, tabs, DOI, copy, split limits, sheet, persistence, absent PDF/summary', async () => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  const { $, settings, document, window } = dom;
  assert.equal($('list-view').hidden, false);
  assert.equal($('paper-list').children.length, 8);
  assert.match($('paper-list').children[0].textContent, /Previously Read Paper/);
  assert.match($('paper-list').children[3].textContent, /PDF なし/);
  assert.match($('paper-list').children[5].textContent, /PDF なし/);
  $('filter').value = '光の模'; await $('filter').emit('input');
  assert.equal($('paper-list').children.length, 1);
  $('filter').value = '積み木'; await $('filter').emit('input');
  assert.equal($('paper-list').children.length, 1);
  await $('paper-list').children[0].emit('click');
  assert.equal($('reader-view').hidden, false);
  assert.equal($('page-counter').textContent, '1 / 12');
  assert.equal($('summary-content').children[0].children[0].textContent, '新規性と貢献（一言）');
  assert.ok($('summary-content').textContent.includes('\n'));
  await $('details-tab').emit('click');
  assert.equal($('details-content').hidden, false);
  assert.equal($('summary-content').hidden, true);
  assert.deepEqual($('details-content').descendants('dt').map(n => n.textContent), ['題', '和題', '著者', '年', '会場', 'Type', 'DOI', 'タグ', 'Importance', 'Read Status', 'BibTeX']);
  const doi = $('details-content').descendants('a')[0];
  assert.equal(doi.href, 'https://doi.org/10.0000/fictional-reader-demo');
  assert.equal(doi.target, '_blank');
  await $('details-content').descendants('button')[0].emit('click');
  assert.equal(window.navigator.clipboard.text, fixture.papers[2].bibtex);
  assert.match($('details-content').textContent, /コピーしました/);
  $('reader-layout').clientWidth = 844;
  await $('splitter').emit('pointerdown', { pointerId: 1 });
  await $('splitter').emit('pointermove', { clientX: 900 });
  assert.equal(app.store.state.panelWidth, 75);
  await $('splitter').emit('pointermove', { clientX: 0 });
  assert.equal(app.store.state.panelWidth, 25);
  await $('splitter').emit('pointermove', { clientX: 506.4 });
  await $('splitter').emit('pointerup');
  assert.equal(app.store.state.panelWidth, 60);
  await $('sheet-toggle').emit('click');
  assert.equal($('reader-layout').classList.contains('sheet-open'), true);
  await $('sheet-close').emit('click');
  assert.equal($('reader-layout').classList.contains('sheet-open'), false);
  app.viewer.callbacks.onPage(7, 12);
  await $('back-list').emit('click');
  await $('paper-list').children[0].emit('click');
  assert.equal(app.viewer.calls.at(-1).page, 7);
  assert.equal($('reader-layout').style['--pdf-width'], '60%');
  app.dispose();
  const reloaded = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reloaded, Viewer, fetcher: fakeFetch });
  await reloaded.$('paper-list').children.find(row => row.textContent.includes('Imaginary Light Blocks')).emit('click');
  assert.equal(app.viewer.calls.at(-1).page, 7);
  assert.equal(app.store.state.panelWidth, 60);
  await app.openPaper({ ...fixture.papers[3], pdf: null });
  assert.equal(reloaded.$('pdf-status').textContent, 'PDF なし');
  assert.match(reloaded.$('summary-content').textContent, /架空/);
  await app.openPaper(fixture.papers[4]);
  assert.equal(reloaded.$('summary-content').textContent, '要約なし');
  assert.ok(reloaded.$('details-content').descendants('dd').filter(n => n.textContent === '—').length >= 5);
  assert.equal(reloaded.$('details-content').descendants('pre')[0].textContent, '—');
  await app.openPaper(fixture.papers[5]);
  assert.equal(reloaded.$('pdf-status').textContent, 'PDF なし');
  app.dispose();
  assert.equal(document.head.children.length, 0);
  assert.equal(settings.length, 2);
});

test('without the Apps Script URL or the key, the start screen says what to do and nothing is sent; settings clear works', async () => {
  const dom = makeDOM('');
  let app = await startApp({ ...dom, Viewer, scriptUrl: '', fetcher: () => { throw new Error('unexpected network'); } });
  const { $ } = dom;
  assert.equal($('start-view').hidden, false);
  assert.equal($('start-message').textContent, '設定の途中です');
  await dom.settings[0].emit('click');
  assert.equal($('connection-state').textContent, '設定の途中です');
  app.store.setPage('paper', 7);
  app.store.state.panelWidth = 70;
  await $('clear-reading').emit('click');
  assert.equal(app.store.page('paper'), 1);
  assert.equal(app.store.state.panelWidth, 50);
  assert.deepEqual([...dom.storage.keys()], ['paper-reader-v1']);
  app.dispose();
  const nokey = makeDOM('');
  app = await startApp({ ...nokey, Viewer, scriptUrl: SCRIPT_URL, fetcher: () => { throw new Error('unexpected network'); } });
  assert.equal(nokey.$('start-view').hidden, false);
  assert.equal(nokey.$('start-message').textContent, '設定で合言葉を入れ直してください');
  assert.equal(nokey.document.head.children.length, 0, 'no Google sign-in script');
  app.dispose();
});

test('opening the key link once saves the key, removes it from the URL and history, and loads without any sign-in', async () => {
  const dom = makeDOM('');
  dom.window.location.hash = '#key=' + encodeURIComponent(TEST_KEY);
  const replaced = [];
  dom.window.history.replaceState = (...args) => replaced.push(args[2]);
  const server = readingDrive(realLibrary());
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  assert.deepEqual(replaced, ['/PaperReader/']);
  assert.equal(app.store.state.key, TEST_KEY);
  assert.equal(dom.$('list-view').hidden, false);
  assert.equal(dom.$('paper-list').children.length, 1);
  assert.deepEqual(server.requests.map(r => r.op).sort(), ['feedLog', 'library']);
  await dom.$('paper-list').children[0].emit('click');
  const bytes = await app.viewer.calls[0].source.load(() => {}, new AbortController().signal).catch(error => error);
  assert.equal(bytes.status, 404, 'the PDF is fetched through the Apps Script by its Drive ID');
  assert.equal(server.requests.at(-1).op, 'file');
  assert.equal(server.requests.at(-1).id, 'pdf-id');
  await dom.settings[0].emit('click');
  assert.match(dom.$('connection-state').textContent, /合言葉は保存済み/);
  assert.ok(!JSON.stringify([...dom.storage.values()]).includes('accessToken'));
  app.dispose();
});

for (const fragment of [
  'test-secret-AAAAAAAAAAAAAAAAA+BBBB/CC==',
  'test-secret-AAAAAAAAAAAAAAAAA%2BBBBB%2FCC%3D%3D',
  '%20%20test-secret-AAAAAAAAAAAAAAAAA+BBBB/CC==%20%20',
]) {
  test(`key link preserves base64 symbols and trims surrounding spaces: ${fragment}`, async () => {
    const secret = 'test-secret-AAAAAAAAAAAAAAAAA+BBBB/CC==';
    const dom = makeDOM('');
    dom.window.location.hash = '#other=a+b&key=' + fragment;
    const replaced = [];
    dom.window.history.replaceState = (...args) => {
      replaced.push(args[2]);
      dom.window.location.hash = new URL(args[2], dom.window.location.origin).hash;
    };
    const server = appsScript({ library: realLibrary(), secret });
    const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
    try {
      assert.equal(app.store.state.key, secret);
      assert.equal(JSON.parse(dom.storage.get('paper-reader-v1')).key, secret);
      assert.deepEqual(replaced, ['/PaperReader/']);
      assert.equal(dom.window.location.hash, '');
      assert.equal(dom.$('list-view').hidden, false);
      assert.equal(dom.$('paper-list').children.length, 1);
      assert.ok(server.requests.every(r => r.key === secret));
    } finally { app.dispose(); }
  });
}

test('the last contents show before the network answers; new contents replace them; a wrong key keeps them and asks for the link', async () => {
  const dom = makeDOM('');
  dom.storage.set('paper-reader-v1', JSON.stringify(savedSession()));
  const library = realLibrary();
  const server = readingDrive(library);
  let app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  assert.equal(dom.$('snapshot-age').hidden, true);
  const saved = app.store.state.snapshot;
  assert.deepEqual(saved.library, library);
  assert.ok(Number.isFinite(saved.at));
  app.dispose();
  // second start: the network waits; the saved contents are already on screen
  const next = makeDOM('', dom.storage);
  const waiting = [];
  server.beforeRead = () => new Promise(resolve => { waiting.push(resolve); });
  library.papers[0] = { ...library.papers[0], title_jp: '新しい和題' };
  const starting = startApp({ ...next, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  while (waiting.length < 2) await new Promise(resolve => setImmediate(resolve));
  assert.equal(next.$('list-view').hidden, false);
  assert.equal(next.$('paper-list').children.length, 1);
  assert.doesNotMatch(next.$('paper-list').textContent, /新しい和題/);
  assert.equal(next.$('snapshot-age').hidden, false);
  assert.match(next.$('snapshot-age').textContent, /^\d+\/\d+ \d+:\d\d の内容$/);
  assert.equal(next.$('list-message').textContent, '新しい内容を確認中…');
  server.beforeRead = () => { server.library = library; };
  server.library = library;
  for (const resolve of waiting) resolve();
  app = await starting;
  assert.match(next.$('paper-list').textContent, /新しい和題/);
  assert.equal(next.$('snapshot-age').hidden, true);
  assert.equal(app.store.state.snapshot.library.papers[0].title_jp, '新しい和題');
  app.dispose();
  // third start with a wrong key: the saved contents stay, the banner asks to reopen the link
  const third = makeDOM('', dom.storage);
  third.storage.set('paper-reader-v1', JSON.stringify({ ...JSON.parse(third.storage.get('paper-reader-v1')), key: 'wrong-key' }));
  app = await startApp({ ...third, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  assert.equal(third.$('list-view').hidden, false);
  assert.match(third.$('paper-list').textContent, /新しい和題/);
  assert.equal(third.$('key-banner').hidden, false);
  assert.equal(third.$('list-message').textContent, '設定で合言葉を入れ直してください');
  assert.equal(app.store.state.snapshot.library.papers[0].title_jp, '新しい和題');
  app.dispose();
});

test('paper strings stay text, not HTML, and clipboard rejection is reported', async () => {
  const dom = makeDOM();
  dom.window.navigator.clipboard.writeText = async () => { throw new Error(); };
  const app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  await app.openPaper({ ...fixture.papers[2], title: '<img src=x onerror=alert(1)>', summary: [{ heading: '<b>heading</b>', text: '<script>bad()</script>\nline 2' }], pdf: null });
  assert.equal(dom.$('reader-title').textContent, '<img src=x onerror=alert(1)>');
  assert.equal(dom.$('summary-content').descendants('script').length, 0);
  assert.match(dom.$('summary-content').textContent, /<script>/);
  await dom.$('details-content').descendants('button')[0].emit('click');
  assert.match(dom.$('details-content').textContent, /コピーできませんでした/);
  app.dispose();
});

test('records left unsent by the old sign-in version are sent through the Apps Script; the old session is never used', async () => {
  const dom = makeDOM('');
  const entry = { path: 'University/01_reaserch/survey', event: { id: 'demo-read', read_status: '読了', at: '2026-12-01T08:00:00+09:00' } };
  dom.storage.set('paper-reader-v1', JSON.stringify({
    key: TEST_KEY,
    session: { accessToken: 'old-sample', expiresAt: Date.now() + 60000 }, pendingLogin: { state: 'x', createdAt: 1 },
    settings: { method: 'popup', path: 'University/01_reaserch/survey' }, folders: { 'University/01_reaserch/survey': { survey: 's', reader: 'r' } },
    reading: { pending: [entry] }, pages: { 'demo-read': 4 },
  }));
  const server = readingDrive(realLibrary());
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  assert.deepEqual(server.log.events, [entry.event]);
  assert.equal(app.store.state.reading.pending.length, 0);
  assert.equal(app.store.page('demo-read'), 4);
  const stored = dom.storage.get('paper-reader-v1');
  assert.ok(!stored.includes('old-sample') && !stored.includes('pendingLogin') && !stored.includes('folders'));
  app.dispose();
});

const detailStatus = dom => dom.$('details-content').descendants('dd')[9].textContent;

test('demo read button updates details and rows without changing the selected ordering, survives app reload, and never writes to Drive', async () => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  await dom.$('paper-list').children[1].emit('click');
  const title = dom.$('reader-title').textContent;
  assert.equal(dom.$('read-toggle').textContent, '読了にする');
  await dom.$('read-toggle').emit('click');
  assert.equal(dom.$('read-toggle').textContent, '未読に戻す');
  assert.equal(detailStatus(dom), '読了');
  assert.equal(rowTitle(dom.$('paper-list').children[1]), title);
  assert.match(dom.$('paper-list').children.find(row => rowTitle(row) === title).textContent, /読了/);
  assert.equal(app.store.state.reading.pending.length, 0);
  assert.equal(app.viewer.calls.length, 1, 'changing read status must not reopen the PDF');
  app.dispose();
  const reloaded = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reloaded, Viewer, fetcher: fakeFetch });
  await reloaded.$('paper-list').children.find(row => rowTitle(row) === title).emit('click');
  assert.equal(reloaded.$('read-toggle').textContent, '未読に戻す');
  assert.equal(detailStatus(reloaded), '読了');
  await reloaded.$('read-toggle').emit('click');
  assert.equal(reloaded.$('read-toggle').textContent, '読了にする');
  assert.equal(detailStatus(reloaded), '未読');
  assert.equal(rowTitle(reloaded.$('paper-list').children[1]), title);
  app.dispose();
});

function realLibrary() {
  return { generated: '2026-01-01T00:00:00+09:00', papers: [{ ...fixture.papers[2], pdf: { name: 'demo.pdf', drive_id: 'pdf-id' } }] };
}

test('a wrong key keeps the read change on the device, shows the banner and pending count; online retries after the link is reopened', async () => {
  const dom = makeDOM('');
  dom.storage.set('paper-reader-v1', JSON.stringify(savedSession()));
  const server = readingDrive(realLibrary());
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  await dom.$('paper-list').children[0].emit('click');
  app.viewer.callbacks.onPage(7, 12);
  server.failure = 'bad-key';
  await dom.$('read-toggle').emit('click');
  assert.equal(detailStatus(dom), '読了');
  assert.equal(dom.$('key-banner').hidden, false);
  assert.match(dom.$('notice').textContent, /読了の記録は端末に残っています。設定で合言葉を入れ直してください/);
  assert.equal(dom.$('reader-view').hidden, false, 'the open paper stays');
  await dom.settings[0].emit('click');
  assert.equal(dom.$('reading-pending').textContent, '未送信の記録: 1 件');
  server.failure = null;
  await dom.window.emit('online');
  assert.equal(dom.$('reading-pending').textContent, '');
  assert.equal(server.log.events.length, 1);
  await dom.$('settings-back').emit('click');
  assert.equal(dom.$('page-counter').textContent, '7 / 12');
  server.failure = new TypeError('offline');
  await dom.$('read-toggle').emit('click');
  assert.equal(app.store.state.reading.pending.length, 1);
  server.failure = null;
  await dom.window.emit('online');
  assert.deepEqual(server.log.events.map(e => e.read_status), ['読了', '未読']);
  app.dispose();
});

test('app startup resends saved pending events; a corrupt log stays untouched and its reason is visible in settings', async () => {
  const dom = makeDOM('');
  const entry = { path: 'University/01_reaserch/survey', event: { id: realLibrary().papers[0].id, read_status: '読了', at: '2026-10-24T20:00:00+09:00' } };
  dom.storage.set('paper-reader-v1', JSON.stringify(savedSession({ reading: { pending: [entry] } })));
  const server = readingDrive(realLibrary(), { events: [] });
  server.invalidJSON = true;
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  await dom.settings[0].emit('click');
  assert.match(dom.$('reading-error').textContent, /壊れているため、上書きせず/);
  assert.equal(dom.$('reading-pending').textContent, '未送信の記録: 1 件');
  assert.equal(server.writes('reading_log.json'), 0);
  server.invalidJSON = false;
  await dom.window.emit('online');
  assert.deepEqual(server.log.events, [entry.event]);
  app.dispose();
});

test('refreshed stale papers.json preserves the override until 24 hours, including list and basic information', async () => {
  const dom = makeDOM('');
  dom.storage.set('paper-reader-v1', JSON.stringify(savedSession()));
  const library = realLibrary();
  const server = readingDrive(library);
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  await dom.$('paper-list').children[0].emit('click');
  const summaryNode = dom.$('summary-content').children[0];
  await dom.$('read-toggle').emit('click');
  assert.equal(dom.$('summary-content').children[0], summaryNode, 'status updates must preserve the reading panel');
  assert.equal(detailStatus(dom), '読了');
  await dom.$('back-list').emit('click');
  library.generated = new Date(Date.parse(server.log.events[0].at) + 1000).toISOString();
  await dom.$('reload').emit('click');
  assert.match(dom.$('paper-list').children[0].textContent, /読了/);
  await dom.$('paper-list').children[0].emit('click');
  assert.equal(detailStatus(dom), '読了');
  assert.equal(dom.$('read-toggle').textContent, '未読に戻す');
  await dom.$('back-list').emit('click');
  library.generated = '2099-01-01T00:00:00+09:00';
  await dom.$('reload').emit('click');
  assert.doesNotMatch(dom.$('paper-list').children[0].textContent, /読了/);
  assert.deepEqual(app.store.state.reading.overrides, {});
  await dom.$('paper-list').children[0].emit('click');
  assert.equal(detailStatus(dom), '未読');
  assert.equal(dom.$('read-toggle').textContent, '読了にする');
  app.dispose();
});

test('demo filters combine status, all selected tags and search; reset, persistence and read button update results', async () => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  let $ = dom.$;
  const status = value => $('status-filters').children.find(button => button.textContent === value);
  const tag = value => $('tag-filters').children.find(button => button.textContent === value);
  const count = value => assert.equal($('count').textContent, value + ' 本 / 8 本');
  count(8);
  assert.equal($('clear-filters').hidden, true);
  assert.equal($('tag-filters').children[0].textContent, '読書UI 3');
  assert.deepEqual($('tag-filters').children.map(button => Number(button.textContent.split(' ').at(-1))), [3, 2, 2, 2, 1, 1]);
  await status('未読').emit('click');
  count(7);
  assert.equal(status('未読').getAttribute('aria-pressed'), 'true');
  await status('読了').emit('click');
  count(1);
  assert.match($('paper-list').textContent, /既読/);
  await status('すべて').emit('click');
  await tag('読書UI 3').emit('click');
  count(3);
  await tag('架空実験 2').emit('click');
  count(2);
  assert.equal(tag('架空実験 2').getAttribute('aria-pressed'), 'true');
  await status('未読').emit('click');
  count(1);
  $('filter').value = '光の模';
  await $('filter').emit('input');
  count(0);
  assert.equal($('paper-list').textContent, '該当する論文はありません。');
  assert.equal($('clear-filters').hidden, false);
  $('filter').value = '読書ui';
  await $('filter').emit('input');
  count(1);
  assert.equal(rowTitle($('paper-list').children[0]), fixture.papers.find(paper => paper.id === 'demo-long').title);
  app.dispose();
  const reloaded = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reloaded, Viewer, fetcher: fakeFetch });
  $ = reloaded.$;
  assert.equal($('filter').value, '');
  assert.deepEqual(app.store.state.filters, { status: 'unread', tags: ['読書UI', '架空実験'] });
  count(1);
  await $('paper-list').children[0].emit('click');
  await $('read-toggle').emit('click');
  await $('back-list').emit('click');
  count(0);
  await $('clear-filters').emit('click');
  count(8);
  assert.equal($('clear-filters').hidden, true);
  assert.deepEqual(app.store.state.filters, { status: 'all', tags: [] });
  await tag('読書UI 3').emit('click');
  await tag('読書UI 3').emit('click');
  count(8);
  $('filter').value = 'missing';
  await $('filter').emit('input');
  assert.equal($('clear-filters').hidden, false);
  await $('clear-filters').emit('click');
  assert.equal($('filter').value, '');
  count(8);
  assert.equal($('clear-filters').hidden, true);
  assert.deepEqual([...dom.storage.keys()], ['paper-reader-v1']);
  app.dispose();
});

test('library refresh rebuilds tag counts, prunes vanished selections and treats punctuation as text', async () => {
  const dom = makeDOM();
  const special = '<b> tag " & [x]';
  let library = { papers: fixture.papers.map(paper => ({ ...paper, tags: [special, 'stay'], pdf: null })) };
  dom.storage.set('paper-reader-v1', JSON.stringify({ filters: { status: 'unread', tags: ['gone', special] }, pages: { saved: 7 } }));
  const app = await startApp({ ...dom, Viewer, fetcher: async () => ({ ok: true, json: async () => library }) });
  const { $ } = dom;
  assert.deepEqual(app.store.state.filters.tags, [special]);
  assert.equal($('count').textContent, '7 本 / 8 本');
  const chip = $('tag-filters').children.find(button => button.textContent === special + ' 8');
  assert.ok(chip);
  assert.equal(chip.children.length, 0);
  await chip.emit('click');
  assert.deepEqual(app.store.state.filters.tags, []);
  await chip.emit('click');
  library = { papers: [{ ...fixture.papers[2], tags: ['stay'], pdf: null }] };
  await $('reload').emit('click');
  assert.deepEqual($('tag-filters').children.map(button => button.textContent), ['stay 1']);
  assert.deepEqual(app.store.state.filters, { status: 'unread', tags: [] });
  const saved = JSON.parse(dom.storage.get('paper-reader-v1'));
  assert.deepEqual(saved.filters.tags, []);
  assert.equal(saved.pages.saved, 7);
  assert.equal($('count').textContent, '1 本 / 1 本');
  app.dispose();
});

test('demo four sorts persist across reload, filters/search/reset preserve sort and read toggles do not reorder', async t => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  t.after(() => app.dispose());
  let $ = dom.$;
  const titles = () => $('paper-list').children.map(card => rowTitle(card));
  const title = id => fixture.papers.find(p => p.id === id).title;
  const orders = {
    'stars-desc': ['demo-read', 'demo-first', 'demo-long', 'demo-no-pdf', 'demo-empty', 'demo-missing', 'demo-translation-long', 'demo-translation-short'],
    'stars-asc': ['demo-empty', 'demo-missing', 'demo-translation-long', 'demo-translation-short', 'demo-no-pdf', 'demo-first', 'demo-long', 'demo-read'],
    'added-desc': ['demo-first', 'demo-empty', 'demo-long', 'demo-no-pdf', 'demo-read', 'demo-missing', 'demo-translation-long', 'demo-translation-short'],
    'added-asc': ['demo-translation-long', 'demo-translation-short', 'demo-missing', 'demo-read', 'demo-no-pdf', 'demo-long', 'demo-empty', 'demo-first'],
  };
  for (const [sort, ids] of Object.entries(orders)) {
    $('sort').value = sort;
    await $('sort').emit('change');
    assert.deepEqual(titles(), ids.map(title));
    await $('status-filters').children.find(b => b.textContent === '未読').emit('click');
    $('filter').value = '読書UI';
    await $('filter').emit('input');
    assert.deepEqual(titles(), ids.filter(id => ['demo-long', 'demo-first'].includes(id)).map(title));
    await $('clear-filters').emit('click');
    assert.equal($('sort').value, sort);
    assert.deepEqual(titles(), ids.map(title));
    await $('paper-list').children.find(card => rowTitle(card) === title('demo-first')).emit('click');
    await $('read-toggle').emit('click');
    assert.deepEqual(titles(), ids.map(title));
    await $('read-toggle').emit('click');
    await $('back-list').emit('click');
    app.dispose();
    const reload = makeDOM('?demo=1', dom.storage);
    app = await startApp({ ...reload, Viewer, fetcher: fakeFetch });
    $ = reload.$;
    assert.equal($('sort').value, sort);
    assert.deepEqual(titles(), ids.map(title));
  }
});

test('demo authors/comments, edit/save/list/restart/delete, length guard, draft discard and feed tab isolation', async t => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  t.after(() => app.dispose());
  let $ = dom.$;
  const card = id => $('paper-list').children.find(n => rowTitle(n) === fixture.papers.find(p => p.id === id).title);
  const comment = id => rowText(card(id)).children.find(n => n.className === 't2 paper-comment');
  for (const p of fixture.papers) {
    const meta = rowText(card(p.id)).children.find(n => n.className === 't2 paper-authors');
    assert.equal(!!meta?.children.some(n => !n.className && n.textContent === p.authors), !!p.authors);
    assert.equal(!!comment(p.id), !!p.comment);
    if (p.comment) assert.equal(comment(p.id).children[1].textContent, p.comment);
  }
  await card('demo-first').emit('click');
  assert.equal($('comment-editor').value, fixture.papers[2].comment);
  assert.ok($('comment-editor').value.split('\n').length > 3);
  await $('details-tab').emit('keydown', { key: 'ArrowRight' });
  assert.equal($('comment-content').hidden, false);
  assert.equal($('comment-tab').getAttribute('aria-pressed'), 'true');
  assert.equal($('comment-save').disabled, true);
  const saved = '<img src=x>\n架空の編集したコメント';
  $('comment-editor').value = saved;
  await $('comment-editor').emit('input');
  await $('comment-save').emit('click');
  assert.equal($('comment-save').disabled, true);
  assert.equal(comment('demo-first').children[1].textContent, saved);
  assert.equal(comment('demo-first').descendants('img').length, 0);
  const state = structuredClone(app.store.state.comments);
  await $('comment-save').emit('click');
  assert.deepEqual(app.store.state.comments, state);
  $('comment-editor').value = '文'.repeat(1001);
  await $('comment-editor').emit('input');
  assert.equal($('comment-save').disabled, true);
  assert.match($('comment-count').textContent, /1000 字まで/);
  await $('comment-save').emit('click');
  assert.deepEqual(app.store.state.comments, state);
  $('comment-editor').value = '文'.repeat(1000);
  await $('comment-editor').emit('input');
  assert.equal($('comment-save').disabled, false);
  $('comment-editor').value = '保存しない下書き';
  await $('comment-editor').emit('input');
  await $('back-list').emit('click');
  await card('demo-first').emit('click');
  assert.equal($('comment-editor').value, saved);
  assert.equal(app.store.state.comments.pending.length, 0);
  app.dispose();
  const reload = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reload, Viewer, fetcher: fakeFetch });
  $ = reload.$;
  assert.equal(comment('demo-first').children[1].textContent, saved);
  await card('demo-first').emit('click');
  assert.equal($('comment-editor').value, saved);
  $('comment-editor').value = '';
  await $('comment-editor').emit('input');
  await $('comment-save').emit('click');
  await $('back-list').emit('click');
  assert.equal(comment('demo-first'), undefined);
  await card('demo-first').emit('click');
  assert.equal($('comment-editor').value, '');
  const beforeFeed = JSON.stringify(app.store.state.comments);
  await app.openPaper({ ...fixture.papers[2], id: 'feed:example', feedKey: 'example', pdf: null });
  assert.equal($('comment-tab').hidden, true);
  await $('details-tab').emit('keydown', { key: 'ArrowRight' });
  assert.equal($('summary-tab').getAttribute('aria-pressed'), 'true');
  await $('comment-tab').emit('click');
  assert.equal($('comment-content').hidden, true);
  $('comment-editor').value = '禁止';
  await $('comment-save').emit('click');
  assert.equal(JSON.stringify(app.store.state.comments), beforeFeed);
  assert.deepEqual([...dom.storage.keys()], ['paper-reader-v1']);
});

test('comment with a wrong key shows the banner and pending count, online retries, startup sends saved queue and matching export clears the card override', async t => {
  const dom = makeDOM('');
  dom.storage.set('paper-reader-v1', JSON.stringify(savedSession()));
  const library = realLibrary();
  const server = readingDrive(library, null, 'comment_log.json');
  let app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  t.after(() => app.dispose());
  let $ = dom.$;
  await $('paper-list').children[0].emit('click');
  server.failure = 'bad-key';
  $('comment-editor').value = '新しいメモ';
  await $('comment-editor').emit('input');
  await $('comment-save').emit('click');
  assert.match($('paper-list').textContent, /新しいメモ/);
  assert.match($('notice').textContent, /コメントの記録は端末に残っています。設定で合言葉を入れ直して/);
  assert.equal($('key-banner').hidden, false);
  assert.equal($('reading-pending').textContent, '未送信の記録: 1 件');
  app.dispose();
  const reload = makeDOM('', dom.storage);
  server.failure = null;
  app = await startApp({ ...reload, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  $ = reload.$;
  assert.equal($('reading-pending').textContent, '');
  assert.deepEqual(server.log.events.map(e => e.comment), ['新しいメモ']);
  assert.match($('paper-list').textContent, /新しいメモ/);
  await $('paper-list').children[0].emit('click');
  server.failure = new TypeError('offline');
  $('comment-editor').value = '次のメモ';
  await $('comment-editor').emit('input');
  await $('comment-save').emit('click');
  $('comment-editor').value = 'まだ保存しない';
  await $('comment-editor').emit('input');
  server.failure = null;
  await reload.window.emit('online');
  assert.equal($('comment-editor').value, 'まだ保存しない', 'send completion must not discard a newer draft');
  assert.equal($('reading-pending').textContent, '');
  assert.deepEqual(server.log.events.map(e => e.comment), ['新しいメモ', '次のメモ']);
  library.papers[0].comment = '次のメモ';
  await $('back-list').emit('click');
  await $('reload').emit('click');
  assert.deepEqual(app.store.state.comments.overrides, {});
  assert.match($('paper-list').textContent, /次のメモ/);
});

test('key banner opens settings and focuses a masked field; saving trims, persists and reloads without exposing the key', async t => {
  const dom = makeDOM('');
  const server = appsScript({ library: realLibrary() });
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, method, (...args) => logs.push(args));
  const urls = [];
  const history = [];
  dom.window.history.replaceState = (...args) => history.push(args);
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: (url, options) => {
    urls.push(String(url));
    return (0, server.fetcher)(url, options);
  } });
  t.after(() => app.dispose());
  assert.equal(dom.$('key-banner').hidden, false);
  assert.equal(server.requests.length, 0);
  await dom.$('key-banner').click();
  assert.equal(dom.$('settings-view').hidden, false);
  assert.equal(dom.document.activeElement, dom.$('key-input'));
  assert.equal(dom.$('key-controls').hidden, false);
  // Pressing the banner again must not make the settings back button loop.
  await dom.$('key-banner').click();
  await dom.$('settings-back').click();
  assert.equal(dom.$('start-view').hidden, false);
  await dom.$('key-banner').click();
  dom.$('key-input').value = `  ${TEST_KEY}\n`;
  const saving = dom.$('key-save').click();
  assert.equal(dom.$('key-input').value, '', 'cleared before waiting for the network');
  assert.equal(JSON.parse(dom.storage.get('paper-reader-v1')).key, TEST_KEY);
  assert.match(dom.$('connection-state').textContent, /合言葉は保存済み/);
  assert.equal(dom.$('settings-message').textContent, '合言葉を保存しました');
  assert.equal(dom.$('notice').textContent, '合言葉を保存しました');
  await saving;
  assert.ok(server.requests.some(r => r.op === 'library'));
  assert.equal(dom.$('paper-list').children.length, 1);
  assert.equal(dom.$('key-banner').hidden, true);
  await dom.settings[0].click();
  assert.equal(dom.$('key-controls').hidden, false, 'replacement remains available');
  assert.equal(dom.$('key-input').value, '');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const input = html.match(/<input\b[^>]*id="key-input"[^>]*>/)[0];
  for (const attribute of ['type="password"', 'autocomplete="off"', 'autocapitalize="off"', 'spellcheck="false"']) assert.ok(input.includes(attribute));
  assert.match(html, /<button id="key-banner"[^>]*>合言葉を入れてください（設定）<\/button>/);
  const text = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => dom.$(m[1]).textContent).join('\n');
  assert.ok(!text.includes(TEST_KEY));
  assert.ok(!JSON.stringify([urls, history, dom.window.location, logs]).includes(TEST_KEY));
  assert.deepEqual([...dom.storage.keys()], ['paper-reader-v1']);
});

test('blank key input does not overwrite a stored key or trigger loading', async t => {
  for (const saved of [false, true]) {
    const dom = makeDOM('', saved ? new Map([['paper-reader-v1', JSON.stringify(savedSession())]]) : new Map());
    const server = appsScript({ library: realLibrary() });
    const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
    t.after(() => app.dispose());
    await dom.settings[0].click();
    const before = dom.storage.get('paper-reader-v1');
    const requests = server.requests.length;
    for (const value of ['', ' \n\t ']) {
      dom.$('key-input').value = value;
      await dom.$('key-save').click();
      assert.equal(dom.$('settings-message').textContent, '合言葉を貼ってください');
      assert.equal(dom.storage.get('paper-reader-v1'), before);
      assert.equal(server.requests.length, requests);
    }
  }
});

test('a rejected key can be replaced in settings and the library recovers', async t => {
  const dom = makeDOM('');
  const server = appsScript({ library: realLibrary() });
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  t.after(() => app.dispose());
  await dom.$('key-banner').click();
  dom.$('key-input').value = 'fictional-wrong-value';
  await dom.$('key-save').click();
  assert.equal(dom.$('key-banner').hidden, false);
  assert.equal(dom.$('list-message').textContent, '設定で合言葉を入れ直してください');
  await dom.$('key-banner').click();
  assert.equal(dom.document.activeElement, dom.$('key-input'));
  dom.$('key-input').value = TEST_KEY;
  await dom.$('key-save').click();
  assert.equal(dom.$('key-banner').hidden, true);
  assert.equal(dom.$('paper-list').children.length, 1);
});

test('demo hides key controls and ignores attempts to save a key', async t => {
  const dom = makeDOM();
  const app = await startApp({ ...dom, Viewer, fetcher: fakeFetch });
  t.after(() => app.dispose());
  await dom.settings[0].click();
  assert.equal(dom.$('key-controls').hidden, true);
  assert.equal(dom.$('key-banner').hidden, true);
  dom.$('key-input').value = TEST_KEY;
  await dom.$('key-save').click();
  assert.equal(app.store.state.key, '');
});

test('failed local persistence does not report a successful key save or start loading', async t => {
  const dom = makeDOM('');
  dom.window.localStorage.setItem = () => { throw new Error('storage unavailable'); };
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: () => assert.fail('unexpected network') });
  t.after(() => app.dispose());
  await dom.$('key-banner').click();
  dom.$('key-input').value = TEST_KEY;
  await dom.$('key-save').click();
  assert.match(dom.$('notice').textContent, /端末に保存できません/);
  assert.equal(dom.$('settings-message').textContent, '');
});
