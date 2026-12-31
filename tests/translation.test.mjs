import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startApp } from '../js/app.mjs';
import { PdfViewer } from '../js/pdf-viewer.mjs';
import { makeDOM, eventually } from './support/dom.mjs';
import { appsScript, savedKey, SCRIPT_URL } from './support/apps-script.mjs';

// 実際の PDF パーサーと PdfViewer を使い、canvas 描画だけを置き換える。
globalThis.DOMMatrix ||= class {};
globalThis.ResizeObserver = class { observe() {} };
globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
globalThis.cancelAnimationFrame = clearTimeout;
const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const fixture = JSON.parse(await readFile(new URL('../demo/papers.json', import.meta.url)));
const long = fixture.papers.find(p => p.id === 'demo-translation-long');
const short = fixture.papers.find(p => p.id === 'demo-translation-short');
const bytes = name => readFile(new URL(`../demo/${name}`, import.meta.url));
const parsedLibrary = { getDocument(options) {
  const task = pdfjs.getDocument({ ...options, useSystemFonts: true });
  return { destroy: () => task.destroy(), set onProgress(value) { task.onProgress = value; },
    promise: task.promise.then(doc => {
      const getPage = doc.getPage.bind(doc);
      doc.getPage = async number => {
        const page = await getPage(number);
        page.render = () => ({ promise: Promise.resolve(), cancel() {} });
        return page;
      };
      return doc;
    }),
  };
} };
class Viewer extends PdfViewer {
  constructor(scroller, pages, callbacks) { super(scroller, pages, { ...callbacks, getLibrary: async () => parsedLibrary }); }
  open(source, ...rest) {
    if (source.url) { const url = source.url; source = { load: async () => new Uint8Array(await readFile(new URL(url))) }; }
    return super.open(source, ...rest);
  }
}
async function demo(t, storage = new Map(), data = fixture) {
  const dom = makeDOM('?demo=1', storage);
  const fetcher = async (input, options) => {
    const url = new URL(input);
    assert.equal(url.protocol, 'file:');
    if (url.pathname.endsWith('papers.json')) return { ok: true, json: async () => structuredClone(data) };
    assert.equal(options.method, 'HEAD');
    try { await readFile(url); return { ok: true }; } catch { return { ok: false, status: 404 }; }
  };
  const app = await startApp({ ...dom, Viewer, fetcher });
  t.after(() => app.dispose());
  return { ...dom, app };
}
async function page(h, number) {
  h.$('pdf-scroll').scrollTop = number === 1 ? 0 : h.app.viewer.tops[number - 1];
  await h.$('pdf-scroll').emit('scroll');
  await eventually(() => h.$('page-counter').textContent.startsWith(`${number} /`));
}
const translated = h => h.$('pdf-translation').getAttribute('aria-pressed') === 'true';
const record = h => JSON.stringify(h.app.store.state);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

for (const [paper, originalPage, expected] of [[long, 1, 1], [long, 2, 2], [long, 3, 3], [short, 3, 2]]) {
  test(`first translation: ${paper.id}, original ${originalPage} -> translation ${expected}`, async t => {
    const h = await demo(t);
    await h.app.openPaper(paper);
    assert.equal(h.$('pdf-language').hidden, false);
    assert.equal(h.app.viewer.doc.numPages, 3);
    await page(h, originalPage);
    await h.$('pdf-translation').click();
    assert.equal(translated(h), true);
    assert.equal(h.app.store.translationPage(`demo:${paper.id}`), expected);
    assert.equal(h.app.viewer.doc.numPages, paper === long ? 4 : 2);
    await h.$('pdf-original').click();
    assert.equal(h.app.store.page(`demo:${paper.id}`), originalPage);
    assert.match(h.$('page-counter').textContent, new RegExp(`^${originalPage} /`));
  });
}

test('independent pages, close/reopen, restart from list, reset, and a paper without translation', async t => {
  let h = await demo(t);
  await h.app.openPaper(long);
  await page(h, 2);
  await h.$('pdf-translation').click();
  await page(h, 4);
  await h.$('pdf-original').click();
  assert.equal(h.$('page-counter').textContent, '2 / 3');
  await h.$('pdf-translation').click();
  assert.equal(h.$('page-counter').textContent, '4 / 4');
  await h.$('back-list').click();
  assert.match(h.$('paper-list').textContent, /訳あり/);
  await h.app.openPaper(long);
  assert.equal(h.$('page-counter').textContent, '4 / 4');
  h.app.dispose();
  h = await demo(t, h.storage);
  assert.equal(h.$('list-view').hidden, false);
  assert.doesNotMatch(h.$('paper-list').textContent, /訳あり/);
  await h.app.openPaper(long);
  assert.equal(h.$('page-counter').textContent, '4 / 4');
  await h.settings[0].click();
  await h.$('clear-reading').click();
  assert.deepEqual(h.app.store.state.translations, {});
  await h.app.openPaper(long);
  assert.equal(h.$('page-counter').textContent, '1 / 3');
  assert.equal(translated(h), false);
  await h.app.openPaper(fixture.papers[0]);
  assert.equal(h.$('pdf-language').hidden, true);
  assert.deepEqual([...h.storage.keys()], ['paper-reader-v1']);
});

test('old saved page is used without translation fields', async t => {
  const h = await demo(t, new Map([['paper-reader-v1', JSON.stringify({ pages: { [`demo:${long.id}`]: 3 } })]]));
  await h.app.openPaper(long);
  assert.equal(h.$('page-counter').textContent, '3 / 3');
  assert.equal(translated(h), false);
});

test('today entry uses the same reader and the badge belongs only to the list row', async t => {
  const data = structuredClone(fixture);
  data.feed[0].notion_id = long.id;
  data.feed[0].pdf = long.pdf;
  const h = await demo(t, new Map(), data);
  const all = node => node.children.flatMap(child => [child, ...all(child)]);
  await all(h.$('feed-list')).find(n => n.className.split(' ').includes('feed-today')).click();
  assert.equal(h.$('pdf-language').hidden, false);
  await h.$('pdf-translation').click();
  assert.equal(h.app.viewer.doc.numPages, 4);
  assert.doesNotMatch(h.$('feed-list').textContent, /訳あり/);
  assert.match(h.$('paper-list').textContent, /訳あり/);
});

async function real(t, { name = 'a.pdf', saved = {}, original = true } = {}) {
  const paper = { ...long, id: 'paper', pdf: { name, drive_id: 'original' } };
  const server = appsScript({ library: { papers: [paper], feed: [], generated: '' } });
  if (original) server.addPdf(name, 'original', await bytes('translation-long.pdf'));
  server.addPdf(name.replace(/\.pdf$/i, '.ja.pdf'), 'translation', await bytes('translation-long.ja.pdf'));
  const dom = makeDOM('', new Map([['paper-reader-v1', JSON.stringify(savedKey(saved))]]));
  const app = await startApp({ ...dom, Viewer, scriptUrl: SCRIPT_URL, fetcher: server.fetcher });
  t.after(() => app.dispose());
  return { ...dom, app, server, paper };
}

for (const name of ['a.PDF', 'a.pdf.pdf']) test(`translation lookup uses only the last suffix and no original ID: ${name}`, async t => {
  const h = await real(t, { name });
  await h.app.openPaper(h.paper);
  assert.deepEqual(h.server.requests.filter(r => r.op === 'findPdf').map(r => r.name), [name.replace(/\.pdf$/i, '.ja.pdf')]);
  await h.$('pdf-translation').click();
  assert.equal(h.app.viewer.doc.numPages, 4);
});

for (const failure of [new TypeError('offline'), 'bad-key']) test(`translation search failure is silent: ${failure}`, async t => {
  const h = await real(t);
  h.server.opFailure.findPdf = failure;
  await h.app.openPaper(h.paper);
  assert.equal(h.app.viewer.doc.numPages, 3);
  assert.equal(h.$('pdf-language').hidden, true);
  assert.equal(h.$('pdf-status').hidden, true);
  assert.equal(h.$('key-banner').hidden, true);
  assert.doesNotMatch(h.$('paper-list').textContent, /PDF なし/);
});

test('missing original stays missing even if translation lookup fails', async t => {
  const h = await real(t, { original: false });
  h.server.opFailure.findPdf = new Error('offline');
  await h.app.openPaper(h.paper);
  assert.match(h.$('pdf-status').textContent, /PDF なし/);
  assert.match(h.$('paper-list').textContent, /PDF なし/);
});

for (const failure of ['too-large', 'corrupt', 'not-pdf', 'not-found', 'bad-key']) test(`unreadable translation (${failure}) returns to original, preserving translation page`, async t => {
  const h = await real(t, { saved: { pages: { paper: 2 }, translations: { paper: { page: 4, side: 'translation' } } } });
  const f = h.server.drive.files.get('translation');
  if (failure === 'corrupt' || failure === 'not-pdf') f.bytes = [...Buffer.from(failure === 'corrupt' ? '%PDF-1.4\n broken' : 'this is not a pdf')];
  else h.server.beforeRead = body => { h.server.opFailure.file = body.id === 'translation' ? failure : null; };
  await h.app.openPaper(h.paper);
  assert.equal(h.$('translation-message').hidden, false);
  assert.equal(h.$('translation-message').textContent, '訳を開けませんでした');
  assert.equal(h.$('page-counter').textContent, '2 / 3');
  assert.equal(translated(h), false);
  assert.equal(h.app.store.translationPage('paper'), 4);
  assert.doesNotMatch(h.$('paper-list').textContent, /PDF なし/);
  assert.equal(h.$('key-banner').hidden, true);
});

test('removed translation restores original and retains page; next lookup updates badge and reuses page', async t => {
  const h = await real(t, { saved: { pages: { paper: 2 }, translations: { paper: { page: 4, side: 'translation' } } } });
  const file = h.server.drive.files.get('translation');
  await h.app.openPaper(h.paper);
  assert.match(h.$('paper-list').textContent, /訳あり/);
  file.name = 'removed.pdf';
  await h.app.openPaper(h.paper);
  assert.equal(h.$('page-counter').textContent, '2 / 3');
  assert.equal(h.app.store.translationPage('paper'), 4);
  assert.equal(h.$('pdf-language').hidden, true);
  assert.doesNotMatch(h.$('paper-list').textContent, /訳あり/);
  file.name = 'a.ja.pdf';
  await h.app.openPaper(h.paper);
  await h.$('pdf-translation').click();
  assert.equal(h.$('page-counter').textContent, '4 / 4');
});

for (const action of ['original', 'close', 'other']) for (const fails of [false, true]) {
  test(`late translation file ${fails ? 'failure' : 'success'} after ${action} cannot change display/storage`, async t => {
    const h = await real(t);
    await h.app.openPaper(h.paper);
    await page(h, 2);
    const gate = deferred();
    let waiting = false;
    let abortedSignal;
    // Delay the actual Apps Script file operation, ignoring abort to model a late response.
    h.server.beforeRead = async body => {
      if (body.op === 'file' && body.id === 'translation') { waiting = true; await gate.promise; }
    };
    const opening = h.$('pdf-translation').click();
    await eventually(() => waiting);
    abortedSignal = h.app.viewer.controller.signal;
    if (action === 'original') await h.$('pdf-original').click();
    if (action === 'close') await h.$('back-list').click();
    if (action === 'other') await h.app.openPaper({ ...h.paper, id: 'other', title: 'Other paper' });
    assert.equal(abortedSignal.aborted, true);
    const saved = record(h);
    const screen = [h.$('page-counter').textContent, h.$('pdf-status').textContent, h.$('reader-title').textContent, h.$('translation-message').hidden];
    if (fails) gate.reject(new Error('late failure')); else gate.resolve();
    await opening;
    assert.equal(record(h), saved);
    assert.deepEqual([h.$('page-counter').textContent, h.$('pdf-status').textContent, h.$('reader-title').textContent, h.$('translation-message').hidden], screen);
  });
}

for (const action of ['close', 'other']) for (const fails of [false, true]) test(`late translation lookup ${fails ? 'failure' : 'success'} after ${action} cannot change the reader`, async t => {
  const h = await real(t);
  const gate = deferred();
  let waiting = false;
  h.server.beforeRead = async body => { if (body.op === 'findPdf') { waiting = true; await gate.promise; } };
  const opening = h.app.openPaper(h.paper);
  await eventually(() => waiting && h.app.viewer.doc);
  if (action === 'close') await h.$('back-list').click();
  else {
    h.server.beforeRead = null;
    await h.app.openPaper({ ...h.paper, id: 'other', title: 'Other paper' });
  }
  const saved = record(h);
  const screen = [h.$('reader-title').textContent, h.$('page-counter').textContent, h.$('pdf-language').hidden];
  if (fails) gate.reject(new Error('late lookup')); else gate.resolve();
  await opening;
  assert.equal(record(h), saved);
  assert.deepEqual([h.$('reader-title').textContent, h.$('page-counter').textContent, h.$('pdf-language').hidden], screen);
  if (action === 'close') {
    assert.equal(h.$('list-view').hidden, false);
    assert.equal(h.app.viewer.doc, null);
  } else assert.equal(h.app.viewer.doc.numPages, 3);
});

test('translation rendering failure falls back to original and resumes rendering', async t => {
  const h = await real(t);
  await h.app.openPaper(h.paper);
  await page(h, 2);
  h.app.viewer.getLibrary = async () => ({ getDocument(options) {
    const task = parsedLibrary.getDocument(options);
    return { destroy: () => task.destroy(), set onProgress(value) { task.onProgress = value; },
      promise: task.promise.then(doc => {
        if (doc.numPages === 4) {
          const getPage = doc.getPage.bind(doc);
          doc.getPage = async number => {
            const page = await getPage(number);
            page.render = () => ({ promise: Promise.reject(new Error('broken translation rendering')), cancel() {} });
            return page;
          };
        }
        return doc;
      }),
    };
  } });
  await h.$('pdf-translation').click();
  await eventually(() => h.$('translation-message').hidden === false && h.app.viewer.doc?.numPages === 3
    && h.app.viewer.rows.some(row => row.canvas));
  assert.equal(h.$('page-counter').textContent, '2 / 3');
  assert.equal(translated(h), false);
  assert.equal(h.$('translation-message').textContent, '訳を開けませんでした');
  assert.doesNotMatch(h.$('paper-list').textContent, /PDF なし/);
});
