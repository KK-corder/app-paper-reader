import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startApp } from '../js/app.mjs';
import { demoFeedDates, japanDay } from '../js/feed.mjs';
import { renderFeed } from '../js/feed-view.mjs';
import { SCRIPT_URL, TEST_KEY } from './support/apps-script.mjs';
import { makeDOM, eventually } from './support/dom.mjs';
import { feedDrive } from './support/feed-drive.mjs';
import { savedSession } from './support/reading-drive.mjs';

const fixture = JSON.parse(await readFile(new URL('../demo/papers.json', import.meta.url)));
const pdfBytes = await readFile(new URL('../demo/reader-demo.pdf', import.meta.url));
const file = new Blob([pdfBytes], { type: 'application/pdf' });
class Viewer {
  constructor(scroller, pages, callbacks) { this.callbacks = callbacks; this.zoom = 1; this.calls = []; }
  close() {}
  schedule() {}
  async open(source, page) { this.calls.push({ source, page }); this.callbacks.onReady(); this.callbacks.onPage(page, 12); }
}
function demoFetch(input, options) {
  assert.equal(this, undefined);
  const url = String(input);
  assert.ok(url.startsWith('file:'), 'demo requests must only read bundled fixtures');
  assert.equal(options.cache, 'no-store');
  return Promise.resolve(url.endsWith('papers.json') ? { ok: true, json: async () => structuredClone(fixture) }
    : { ok: !url.includes('missing-demo'), status: url.includes('missing-demo') ? 404 : 200 });
}
// 今日の論文は一覧の行。押すと読む画面が開き、PDF を入れる・見送るは読む画面の PDF の場所（#feed-actions）にある
const all = node => node.children.flatMap(child => [child, ...all(child)]);
const has = cls => node => node.className.split(' ').includes(cls);
const todayRows = dom => all(dom.$('feed-list')).filter(has('feed-today'));
const waiting = dom => all(dom.$('feed-list')).filter(has('feed-waiting'));
const waitingToggle = dom => all(dom.$('feed-list')).find(has('feed-waiting-toggle'));
const title = row => row.descendants('span').find(node => node.className.startsWith('t1')).textContent;
const button = (node, label) => node.descendants('button').find(child => child.textContent === label);
async function openToday(dom, index = 0) {
  if (!dom.$('reader-view').hidden) await dom.$('back-list').emit('click');
  await todayRows(dom)[index].click();
  return dom.$('feed-actions');
}
async function openWaiting(dom, index = 0) {
  if (!dom.$('reader-view').hidden) await dom.$('back-list').emit('click');
  if (!waiting(dom).length) await waitingToggle(dom).click();
  await waiting(dom)[index].click();
  return dom.$('feed-actions');
}
const card = dom => dom.$('feed-actions');
async function choose(node, selected = file) {
  const input = node.descendants('input')[0];
  assert.equal(input.accept, 'application/pdf');
  assert.equal(input.type, 'file');
  input.files = [selected];
  await input.emit('change');
  assert.equal(input.value, '', 'same file must be selectable again');
}
// 読んでいる PDF を Apps Script のどの ID で取りに行くか
async function sourceId(dom) {
  await dom.app.viewer.calls.at(-1).source.load(() => {}, new AbortController().signal).catch(() => {});
  const request = dom.server.requests.at(-1);
  assert.equal(request.op, 'file');
  return request.id;
}
function libraryForDrive() {
  return { papers: [], generated: new Date().toISOString(), feed: [{ ...fixture.feed[0], served: japanDay(), oa_pdf: 'https://example.invalid/fictional.pdf' }] };
}
async function realApp(t, server = feedDrive(libraryForDrive()), saved = savedSession()) {
  const dom = makeDOM('');
  dom.storage.set('paper-reader-v1', JSON.stringify(saved));
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  t.after(() => app.dispose());
  return { ...dom, app, server };
}

test('second today row skips and uploads only its own paper; the first row keeps its actions', async t => {
  const library = libraryForDrive();
  library.feed.push({ ...fixture.feed[1], served: japanDay() });
  const dom = await realApp(t, feedDrive(library));
  assert.equal(todayRows(dom).length, 2);
  await button(await openToday(dom, 1), '見送る').emit('click');
  assert.ok(button(card(dom), '取り消す'));
  assert.ok(button(await openToday(dom, 0), '見送る'), 'the first paper is not skipped');
  assert.match(todayRows(dom)[1].textContent, /見送り済み/);
  await button(await openToday(dom, 1), '取り消す').emit('click');
  await button(card(dom), 'PDF を入れる').emit('click');
  await choose(card(dom));
  assert.equal(dom.$('reader-title').textContent, fixture.feed[1].title);
  assert.equal(card(dom).hidden, true, 'the PDF opens in place of the actions');
  assert.ok(button(await openToday(dom, 0), 'PDF を入れる'));
  const calls = dom.app.viewer.calls.length;
  await openToday(dom, 1);
  assert.equal(card(dom).hidden, true);
  assert.equal(dom.app.viewer.calls.length, calls + 1, 'a paper with its PDF opens straight into the PDF');
  assert.deepEqual(dom.server.log.events.map(event => [event.key, event.action]),
    ['skip', 'unskip', 'pdf'].map(action => [fixture.feed[1].key, action]));
  assert.equal(dom.server.log.events.at(-1).name, fixture.feed[1].pdf_name);
});

test('generated demo retains a two-paper day and a single-paper day after date shifting', () => {
  const data = demoFeedDates(fixture, Date.parse('2027-01-01T00:30:00+09:00'));
  assert.deepEqual(data.feed.slice(0, 3).map(item => item.served), ['2027-01-01', '2027-01-01', '2026-12-31']);
  const dom = makeDOM();
  const container = dom.$('feed-list');
  renderFeed(dom.document, container, data.feed, { today: '2026-12-31', days: 0 });
  assert.equal(container.descendants('h2')[0].textContent, '今日');
  assert.equal(all(container).filter(has('feed-today')).length, 1);
  assert.equal(all(container).filter(has('feed-label')).length, 0, 'a single paper day has no 行き・帰り label');
});

test('demo shows today rows with summaries, folded PDF waiting (five when opened), reader actions and the abstract, and days independently of filters and search', async t => {
  const dom = makeDOM();
  const app = await startApp({ ...dom, Viewer, fetcher: demoFetch });
  t.after(() => app.dispose());
  assert.equal(todayRows(dom).length, 2);
  assert.match(dom.$('feed-list').textContent, /行き.*帰り/);
  assert.match(todayRows(dom)[0].textContent, new RegExp(fixture.feed[0].ja.split('\n')[0]));
  assert.match(dom.$('feed-list').textContent, /この 7 日で PDF を入れた日 0\/7/);
  assert.equal(waiting(dom).length, 0, 'PDF 待ち is folded at first');
  await waitingToggle(dom).click();
  assert.equal(waitingToggle(dom).getAttribute('aria-expanded'), 'true');
  assert.equal(waiting(dom).length, 5);
  const getPdf = (await openToday(dom)).descendants('a').find(node => node.textContent === 'PDF を取ってくる');
  assert.equal(getPdf.href, 'http://localhost:8080/PaperReader/demo/reader-demo.pdf');
  assert.equal(getPdf.target, '_blank');
  assert.equal(getPdf.rel, 'noopener');
  assert.deepEqual(dom.$('summary-content').descendants('h2').map(n => n.textContent), ['これは何の論文か', 'あなたにとっての意味', 'アブストラクト']);
  assert.match((await openWaiting(dom, 1)).textContent, /学内ネットワーク／VPN/);
  await dom.$('back-list').emit('click');
  const text = dom.$('feed-list').textContent;
  dom.$('filter').value = 'no-matching-paper';
  await dom.$('filter').emit('input');
  await button(dom.$('status-filters'), '読了').emit('click');
  assert.equal(dom.$('count').textContent, '0 本 / 8 本');
  assert.equal(dom.$('feed-list').textContent, text);
});

test('demo PDF selection opens its actual Blob and summary, hides read status, and persists Read/days without storing PDF bytes', async t => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: demoFetch });
  t.after(() => app.dispose());
  await choose(await openToday(dom));
  assert.equal(dom.$('reader-view').hidden, false);
  assert.match(app.viewer.calls.at(-1).source.url, /^blob:/);
  const response = await fetch(app.viewer.calls.at(-1).source.url);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array(pdfBytes));
  assert.equal(dom.$('read-toggle').hidden, true);
  await dom.$('read-toggle').emit('click');
  assert.deepEqual(app.store.state.reading.overrides, {});
  assert.deepEqual(dom.$('summary-content').descendants('h2').map(n => n.textContent), ['これは何の論文か', 'あなたにとっての意味', 'アブストラクト']);
  assert.match(dom.$('summary-content').textContent, new RegExp(fixture.feed[0].ja));
  assert.deepEqual(dom.$('details-content').descendants('dt').map(n => n.textContent), ['題', '著者', '掲載先', '年', 'DOI']);
  await dom.$('back-list').emit('click');
  assert.match(dom.$('feed-list').textContent, /日 1\/7/);
  await openToday(dom);
  assert.equal(card(dom).hidden, true, 'with its PDF the row opens the PDF, not the actions');
  assert.equal(app.store.state.feed.pending.length, 0);
  assert.doesNotMatch(dom.storage.get('paper-reader-v1'), /blob:|%PDF-|base64/);
  app.dispose();
  const reloaded = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reloaded, Viewer, fetcher: demoFetch });
  assert.match(reloaded.$('feed-list').textContent, /日 1\/7/);
  await openToday(reloaded);
  assert.equal(card(reloaded).hidden, true);
  assert.match(app.viewer.calls.at(-1).source.url, /demo\/reader-demo.pdf$/);
  assert.match(reloaded.$('notice').textContent, /再読み込み後は同梱の架空 PDF/);
  assert.match(reloaded.$('summary-content').textContent, /これは何の論文か/);
});

test('demo skip removes a waiting row, marks the today row skipped, and unskip restores it without incrementing days, including after restart', async t => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: demoFetch });
  t.after(() => app.dispose());
  await button(await openWaiting(dom, 0), '見送る').emit('click');
  await dom.$('back-list').emit('click');
  assert.equal(waiting(dom).length, 5);
  assert.match(dom.$('feed-list').textContent, /PDF 待ち 12 本/);
  assert.equal(title(waiting(dom).at(-1)), fixture.feed[9].title);
  await button(await openToday(dom), '見送る').emit('click');
  assert.match(card(dom).textContent, /見送り済み取り消す/);
  assert.equal(card(dom).descendants('input').length, 0);
  await dom.$('back-list').emit('click');
  assert.match(todayRows(dom)[0].textContent, /見送り済み/);
  assert.match(dom.$('feed-list').textContent, /日 0\/7/);
  app.dispose();
  const reload = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reload, Viewer, fetcher: demoFetch });
  await waitingToggle(reload).click();
  assert.equal(waiting(reload).length, 5);
  assert.match(todayRows(reload)[0].textContent, /見送り済み/);
  await button(await openToday(reload), '取り消す').emit('click');
  assert.ok(button(card(reload), 'PDF を入れる'));
  assert.match(reload.$('feed-list').textContent, /日 0\/7/);
  while (waitingToggle(reload)) await button(await openWaiting(reload, 0), '見送る').emit('click');
  await reload.$('back-list').emit('click');
  assert.doesNotMatch(reload.$('feed-list').textContent, /PDF 待ち/);
});

test('Drive upload and same-name reuse open the returned ID and append only the permitted feed event', async t => {
  for (const exists of [false, true]) {
    const server = feedDrive(libraryForDrive());
    if (exists) server.pdfs.set(fixture.feed[0].pdf_name, 'existing-id');
    const dom = await realApp(t, server);
    await choose(await openToday(dom));
    const id = exists ? 'existing-id' : 'uploaded-id';
    assert.equal(server.log.events.length, 1);
    assert.deepEqual(server.log.events[0], { key: fixture.feed[0].key, action: 'pdf', at: server.log.events[0].at, name: fixture.feed[0].pdf_name, drive_id: id });
    assert.match(server.log.events[0].at, /\+09:00$/);
    assert.equal(server.requests.filter(r => r.op === 'putPdf').length, 1);
    assert.deepEqual(server.pdfNames(), [fixture.feed[0].pdf_name]);
    assert.equal(await sourceId(dom), id);
    assert.match(dom.$('feed-list').textContent, /日 1\/7/);
    assert.equal(dom.app.store.state.feed.pending.length, 0);
  }
});

test('refused or too-large uploads show manual instructions and copy the exact pdf_name, then allow selecting again', async t => {
  for (const failure of ['not-allowed', 'not-found', 'too-large']) {
    const dom = await realApp(t);
    dom.server.uploadFailure = failure;
    await choose(await openToday(dom));
    assert.match(card(dom).textContent, /アプリから survey に入れられませんでした/);
    assert.ok(card(dom).textContent.includes(`『${fixture.feed[0].pdf_name}』`));
    await button(card(dom), 'PDF の名前をコピー').emit('click');
    assert.equal(dom.window.navigator.clipboard.text, fixture.feed[0].pdf_name);
    assert.equal(dom.app.viewer.calls.length, 0);
    assert.equal(dom.app.store.state.feed.pending.length, 0);
    dom.server.uploadFailure = null;
    await choose(card(dom));
    assert.equal(dom.app.viewer.calls.length, 1);
  }
});

test('bad signature and network failure send no PDF or log, recover by reselection, and a wrong key displays upload failure', async t => {
  const dom = await realApp(t);
  const initial = dom.server.requests.length;
  await choose(await openToday(dom), new Blob(['not a PDF'], { type: 'application/pdf' }));
  assert.match(card(dom).textContent, /PDF ではないようです/);
  assert.equal(dom.server.requests.length, initial);
  dom.server.uploadFailure = new TypeError('offline');
  await choose(card(dom));
  assert.match(card(dom).textContent, /アップロードできませんでした/);
  assert.equal(dom.server.log, null);
  assert.deepEqual(dom.server.pdfNames(), []);
  dom.server.uploadFailure = 'bad-key';
  await choose(card(dom));
  assert.match(dom.$('notice').textContent, /アップロードできませんでした。設定で合言葉を入れ直してください/);
  assert.equal(dom.$('key-banner').hidden, false);
});

test('log-only failure opens the PDF, persists a pending event, counts it in settings, and online retry clears it', async t => {
  const dom = await realApp(t);
  dom.server.logFailure = 500;
  await choose(await openToday(dom));
  assert.equal(dom.$('reader-view').hidden, false);
  assert.equal(dom.app.viewer.calls.length, 1);
  assert.equal(dom.app.store.state.feed.pending.length, 1);
  assert.match(dom.$('feed-list').textContent, /日 1\/7/);
  assert.doesNotMatch(dom.$('feed-list').textContent + card(dom).textContent, /アプリから survey に入れられませんでした/);
  await dom.settings[0].emit('click');
  assert.equal(dom.$('reading-pending').textContent, '未送信の記録: 1 件');
  dom.server.logFailure = null;
  await dom.window.emit('online');
  assert.equal(dom.$('reading-pending').textContent, '');
  assert.equal(dom.app.store.state.feed.pending.length, 0);
  assert.equal(dom.server.log.events.length, 1);
  assert.match(dom.$('feed-list').textContent, /日 1\/7/);
});

test('startup combines and retries reading and feed pending records, and remote log failures leave the list usable', async t => {
  const library = libraryForDrive();
  const server = feedDrive(library);
  const at = new Date(Date.now() + 9 * 3600_000).toISOString().replace('Z', '+09:00');
  const saved = savedSession();
  const path = 'University/01_reaserch/survey';
  saved.reading = { pending: [{ path, event: { id: 'fictional', read_status: '読了', at } }] };
  saved.feed = { pending: [{ path, event: { key: 'fictional', action: 'pdf', at, name: 'fictional.pdf', drive_id: 'id' } }] };
  server.logFailure = 500;
  server.logReadFailure = 500;
  const dom = await realApp(t, server, saved);
  assert.equal(dom.$('list-view').hidden, false);
  assert.match(dom.$('list-message').textContent, /記録を読み込めませんでした/);
  assert.ok(button(await openToday(dom), 'PDF を入れる'));
  await dom.settings[0].emit('click');
  assert.equal(dom.$('reading-pending').textContent, '未送信の記録: 2 件');
  server.logFailure = null;
  server.logReadFailure = null;
  await dom.window.emit('online');
  assert.equal(server.log.events.length, 1);
  assert.equal(server.readingLog.events.length, 1);
  assert.equal(dom.$('reading-pending').textContent, '');
});

test('a registered feed opens its normal paper and read toggle; unregistered entries omit empty data and absent acquisition/upload links', async t => {
  const server = feedDrive(libraryForDrive());
  server.library.feed[0].notion_id = 'registered';
  server.library.papers.push({ ...fixture.papers[0], id: 'registered', pdf: null });
  const dom = await realApp(t, server);
  await choose(await openToday(dom));
  assert.equal(dom.$('read-toggle').hidden, false);
  assert.match(dom.$('summary-content').textContent, /新規性と貢献/);
  // 今日の行にはもう出していない「これは何の論文か」「あなたにとっての意味」を、開いた先に出す（同じ見出しのアブストラクトは重ねない）
  assert.match(dom.$('summary-content').textContent, /あなたにとっての意味/);
  assert.ok(dom.$('summary-content').textContent.includes(fixture.feed[0].why));
  assert.ok(dom.$('summary-content').textContent.includes(fixture.feed[0].ja));
  assert.equal(dom.$('summary-content').descendants('h2').filter(n => n.textContent === 'アブストラクト').length, 1);
  assert.equal(await sourceId(dom), 'uploaded-id');
  await dom.$('read-toggle').emit('click');
  assert.equal(server.readingLog.events[0].id, 'registered');
  await dom.$('back-list').emit('click');
  server.library.feed[0] = { key: 'empty', served: japanDay(), title: '<b>fictional</b>' };
  await dom.app.loadList();
  assert.equal(dom.$('feed-list').descendants('b').length, 0);
  assert.match(dom.$('feed-list').textContent, /<b>fictional<\/b>/);
  await openToday(dom);
  assert.equal(card(dom).descendants('a').length, 0);
  assert.equal(card(dom).descendants('input').length, 0);
  assert.ok(button(card(dom), '見送る'));
  assert.equal(dom.$('summary-content').descendants('h2').length, 0);
  assert.deepEqual(dom.$('details-content').descendants('dt').map(n => n.textContent), ['題']);
  await dom.$('back-list').emit('click');
  server.library.feed = [];
  await dom.app.loadList();
  assert.equal(dom.$('feed-list').hidden, true);
  delete server.library.feed;
  await dom.app.loadList();
  assert.equal(dom.$('paper-list').children.length, 1);
  assert.equal(dom.$('feed-list').hidden, true);
});

test('while upload is pending, duplicate selections cannot start a second upload, and reload waits', async t => {
  const dom = await realApp(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  dom.server.beforeWrite = async body => { if (body.op === 'putPdf') await gate; };
  const originalCard = await openToday(dom);
  const firstInput = originalCard.descendants('input')[0];
  const uploading = choose(originalCard);
  await eventually(() => dom.server.requests.some(r => r.op === 'putPdf'));
  assert.match(card(dom).textContent, /アップロード中/);
  assert.equal(button(card(dom), 'PDF を入れる').disabled, true);
  assert.equal(dom.$('reload').disabled, true);
  firstInput.files = [file];
  await firstInput.emit('change');
  await choose(card(dom));
  release();
  await uploading;
  assert.equal(dom.server.requests.filter(r => r.op === 'putPdf').length, 1);
  assert.equal(dom.server.log.events.length, 1);
});

test('feed direct ID overrides a stale missing-PDF cache for a registered paper after restart', async t => {
  const server = feedDrive(libraryForDrive());
  server.library.feed[0].notion_id = 'registered';
  server.library.papers.push({ ...fixture.papers[0], id: 'registered', pdf: { name: 'old-missing.pdf', drive_id: null } });
  const saved = savedSession();
  const path = 'University/01_reaserch/survey';
  const event = { key: fixture.feed[0].key, action: 'pdf', at: new Date(Date.now() + 9 * 3600_000).toISOString().replace('Z', '+09:00'), name: fixture.feed[0].pdf_name, drive_id: 'fresh-id' };
  saved.feed = { pending: [{ path, event }], overrides: { [JSON.stringify([path, event.key])]: { pdf: event } } };
  const dom = await realApp(t, server, saved);
  assert.match(dom.$('paper-list').textContent, /PDF なし/);
  await openToday(dom);
  assert.equal(card(dom).hidden, true);
  assert.equal(await sourceId(dom), 'fresh-id');
  assert.equal(dom.$('read-toggle').hidden, false);
});

test('after a wrong key, reopening the link retries feed records while the current feed paper and page stay', async t => {
  const dom = await realApp(t);
  dom.server.logFailure = 'bad-key';
  await choose(await openToday(dom));
  dom.app.viewer.callbacks.onPage(7, 12);
  assert.equal(dom.app.store.state.feed.pending.length, 1);
  assert.equal(dom.$('key-banner').hidden, false);
  dom.server.logFailure = null;
  await dom.window.emit('online');
  assert.equal(dom.app.store.state.feed.pending.length, 0);
  assert.equal(dom.app.viewer.calls.at(-1).page, 1);
  assert.equal(dom.$('page-counter').textContent, '7 / 12');
  assert.equal(dom.$('read-toggle').hidden, true);
  assert.match(dom.$('summary-content').textContent, /これは何の論文か/);
  assert.equal(dom.server.log.events.length, 1);
});

test('demo expands, collapses, refills after PDF upload, and forgets expansion on restart', async t => {
  const dom = makeDOM();
  let app = await startApp({ ...dom, Viewer, fetcher: demoFetch });
  t.after(() => app.dispose());
  const list = dom.$('feed-list');
  assert.match(list.textContent, /PDF 待ち 13 本/);
  const saved = dom.storage.get('paper-reader-v1');
  await waitingToggle(dom).click();
  assert.equal(waiting(dom).length, 5);
  await button(list, '残り 8 本を表示').emit('click');
  assert.equal(waiting(dom).length, 13);
  assert.equal(button(list, 'たたむ').getAttribute('aria-expanded'), 'true');
  await button(list, 'たたむ').emit('click');
  assert.equal(waiting(dom).length, 5);
  await waitingToggle(dom).click();
  assert.equal(waiting(dom).length, 0);
  assert.equal(dom.storage.get('paper-reader-v1'), saved);
  await choose(await openWaiting(dom, 0));
  await dom.$('back-list').emit('click');
  assert.match(list.textContent, /PDF 待ち 12 本/);
  assert.equal(waiting(dom).length, 5);
  assert.equal(title(waiting(dom).at(-1)), fixture.feed[9].title);
  await button(list, '残り 7 本を表示').emit('click');
  app.dispose();
  const reload = makeDOM('?demo=1', dom.storage);
  app = await startApp({ ...reload, Viewer, fetcher: demoFetch });
  assert.equal(waiting(reload).length, 0);
  await waitingToggle(reload).click();
  assert.equal(waiting(reload).length, 5);
  assert.ok(button(reload.$('feed-list'), '残り 7 本を表示'));
});
