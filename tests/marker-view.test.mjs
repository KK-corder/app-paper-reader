import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startApp } from '../js/app.mjs';
import { PdfViewer } from '../js/pdf-viewer.mjs';
import { normalizeMarkerRects, SHORT_SELECTION } from '../js/marker-view.mjs';
import { makeDOM, eventually } from './support/dom.mjs';
import { markerDOM, textLibrary } from './support/marker-dom.mjs';
import { appsScript, SCRIPT_URL, savedKey } from './support/apps-script.mjs';
import { STORAGE_KEY } from '../js/storage.mjs';

globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = callback => setTimeout(callback, 0);
globalThis.cancelAnimationFrame = clearTimeout;
const library = JSON.parse(readFileSync(new URL('../demo/papers.json', import.meta.url)));
const paper = library.papers.find(p => p.id === 'demo-translation-long');

async function harness(t, { storage = new Map(), lib = textLibrary(), server, demo = true } = {}) {
  const dom = markerDOM(makeDOM(demo ? '?demo=1' : '', storage));
  if (!demo && !storage.size) storage.set(STORAGE_KEY, JSON.stringify(savedKey()));
  class Viewer extends PdfViewer {
    constructor(scroller, pages, callbacks) {
      super(scroller, pages, { ...callbacks, getLibrary: async () => lib, onLayout: () => {
        for (const row of this.rows) row.element.getBoundingClientRect = () => ({
          left: parseFloat(row.element.style.left) - scroller.scrollLeft,
          top: parseFloat(row.element.style.top) - scroller.scrollTop,
          width: parseFloat(row.element.style.width), height: parseFloat(row.element.style.height),
        });
        callbacks.onLayout();
      } });
    }
  }
  const fetcher = demo ? async (input, options) => {
    assert.equal(new URL(input).protocol, 'file:', 'demo must not make remote requests');
    if (String(input).endsWith('papers.json')) return { ok: true, json: async () => structuredClone(library) };
    assert.equal(options.method, 'HEAD');
    return { ok: true };
  } : server.fetcher;
  const app = await startApp({ ...dom, Viewer, fetcher, scriptUrl: SCRIPT_URL });
  t.after(() => app.dispose());
  await app.openPaper(paper);
  await eventually(() => app.viewer.rows[0]?.textReady);
  const h = { ...dom, app, lib };
  h.first = () => h.texts(app.viewer.rows[0].textElement)[0];
  h.marks = side => app.markers.list(paper.id, side || 'original');
  return h;
}
async function highlight(h, color = 'blue') {
  await h.select(h.first(), 5, h.first(), 12);
  assert.equal(h.$('marker-toolbar').hidden, false);
  await h.$(`marker-${color}`).click();
  assert.equal(h.selection.rangeCount, 0);
  return h.marks()[0];
}
async function tapMark(h, mark) {
  const row = h.app.viewer.rows[mark.page - 1], box = row.element.getBoundingClientRect();
  const [x, y, w, hh] = mark.rects[0];
  await row.element.emit('click', { clientX: box.left + (x + w / 2) * box.width, clientY: box.top + (y + hh / 2) * box.height });
  assert.equal(h.$('marker-editor').hidden, false);
}

test('demo translation shows yellow/blue with a memo dot, original is separate; selection toolbar adds blue and clears selection', async t => {
  const h = await harness(t);
  assert.equal(h.app.viewer.rows[0].markerElement.children.length, 0);
  await h.$('pdf-translation').click();
  const marks = h.app.viewer.rows[0].markerElement.children;
  assert.equal(marks.length, 2);
  assert.ok(marks.some(m => m.className.includes('yellow')));
  const blue = marks.find(m => m.className.includes('blue'));
  assert.equal(blue.children[0].textContent, '●');
  await h.$('pdf-original').click();
  await eventually(() => h.app.viewer.rows[0]?.textReady);
  const mark = await highlight(h);
  assert.equal(mark.color, 'blue');
  assert.equal(mark.text, '1 first');
  assert.equal(h.app.viewer.rows[0].markerElement.children.length, 1);
  assert.equal(h.marks('translation').length, 2);
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /id="marker-blue"[^>]*aria-label="青"/);
});

test('tap edits memo and color, 201st Unicode character is clipped, closing persists; reload and clear keep it; remove works', async t => {
  const h = await harness(t);
  const mark = await highlight(h);
  await tapMark(h, mark);
  h.$('marker-note').value = '😀'.repeat(201);
  await h.$('marker-note').emit('input');
  assert.equal(Array.from(h.$('marker-note').value).length, 200);
  h.$('marker-color').value = 'red';
  await h.$('marker-close').click();
  assert.equal(h.marks()[0].color, 'red');
  assert.equal(Array.from(h.marks()[0].note).length, 200);
  const reload = await harness(t, { storage: h.storage });
  assert.deepEqual(reload.marks(), h.marks());
  await reload.$('clear-reading').click();
  assert.deepEqual(reload.marks(), h.marks());
  await reload.app.openPaper(paper);
  await eventually(() => reload.app.viewer.rows[0]?.textReady);
  await tapMark(reload, reload.marks()[0]);
  await reload.$('marker-remove').click();
  assert.equal(reload.marks().length, 0);
  assert.equal(reload.app.viewer.rows[0].markerElement.children.length, 0);
});

test('sticky button makes yellow mark and opens editor; leaving reader saves the memo', async t => {
  const h = await harness(t);
  await h.select(h.first(), 0);
  await h.$('marker-sticky').click();
  assert.equal(h.marks()[0].color, 'yellow');
  assert.equal(h.$('marker-editor').hidden, false);
  h.$('marker-note').value = '架空のメモ';
  await h.$('back-list').click();
  assert.equal(h.marks()[0].note, '架空のメモ');
});

test('normalized rects and page text survive zoom in/out and marker layer survives text/canvas eviction', async t => {
  const h = await harness(t);
  const mark = await highlight(h);
  const normalized = structuredClone(mark.rects);
  const style = () => Object.fromEntries(['left', 'top', 'width', 'height'].map(k => [k, h.app.viewer.rows[0].markerElement.children[0].style[k]]));
  const initial = style();
  for (const control of ['zoom-in', 'zoom-in', 'zoom-out', 'zoom-out']) {
    await h.$(control).click();
    await eventually(() => !h.app.viewer.pumping);
    assert.deepEqual(h.marks()[0].rects, normalized);
    assert.deepEqual(style(), initial);
    const line = h.first().textRect(), row = h.app.viewer.rows[0].element.getBoundingClientRect();
    const selected = { ...line, left: line.left + line.width * 5 / h.first().data.length, width: line.width * 7 / h.first().data.length };
    assert.deepEqual(normalizeMarkerRects([selected], row), normalized);
  }
  assert.ok(h.lib.updated.length >= 4);
  h.$('pdf-scroll').scrollTop = h.app.viewer.tops[4];
  await h.$('pdf-scroll').emit('scroll');
  await eventually(() => h.app.viewer.rows[0].textElement === null);
  assert.equal(h.app.viewer.rows[0].canvas, null);
  assert.equal(h.app.viewer.rows[0].markerElement.children.length, 1);
});

test('cross-page selection pins start outside lazy range, produces one mark and separate text per page', async t => {
  const h = await harness(t);
  const first = h.first();
  await h.select(first, 5);
  const startLayer = h.app.viewer.rows[0].textElement;
  h.$('pdf-scroll').scrollTop = h.app.viewer.tops[1] + 200;
  await h.$('pdf-scroll').emit('scroll');
  await eventually(() => h.app.viewer.rows[1].textReady && h.app.viewer.rows[0].canvas === null);
  assert.equal(h.app.viewer.rows[0].textElement, startLayer);
  const second = h.texts(h.app.viewer.rows[1].textElement)[0];
  await h.select(first, 5, second, 12);
  await h.$('marker-blue').click();
  assert.deepEqual(h.marks().map(m => m.page), [1, 2]);
  assert.equal(h.marks()[0].text, '1 first sentence. Page 1 second sentence.');
  assert.equal(h.marks()[1].text, 'Page 2 first');
  await eventually(() => h.app.viewer.rows[0].textElement === null);
  assert.equal(h.app.viewer.rows[0].markerElement.children.length > 0, true);
});

test('61 fragments on one line merge; 61 separate lines reject all pages with a short-selection message', async t => {
  for (const separate of [false, true]) {
    const lib = textLibrary({ content: () => Array.from({ length: 61 }, (_, i) => ({ str: 'a', rect: separate ? [40, 20 + i * 10, 5, 6] : [40 + i * 5, 100, 5, 12] })) });
    const h = await harness(t, { lib });
    const nodes = h.texts(h.app.viewer.rows[0].textElement);
    await h.select(nodes[0], 0, nodes.at(-1), 1);
    await h.$('marker-blue').click();
    if (separate) {
      assert.equal(h.marks().length, 0);
      assert.equal(h.$('marker-message').textContent, SHORT_SELECTION);
      assert.equal(h.selection.rangeCount, 1);
    } else {
      assert.equal(h.marks().length, 1);
      assert.equal(h.marks()[0].rects.length, 1);
    }
  }
});

test('unregistered feed keeps selectable text but never opens marker toolbar', async t => {
  const h = await harness(t);
  await h.app.openPaper({ ...paper, id: 'feed:fictional', feedKey: 'fictional' });
  await eventually(() => h.app.viewer.rows[0]?.textReady);
  await h.select(h.first(), 0);
  assert.equal(h.$('marker-toolbar').hidden, true);
  assert.ok(h.selection.getRangeAt(0).toString());
  await h.$('marker-blue').click();
  assert.equal(h.app.markers.list('feed:fictional').length, 0);
});

test('old GAS/offline markerLog never hides original PDF; pending count and online retry work in the app', async t => {
  for (const failure of ['bad-request', new TypeError('offline')]) {
    const server = appsScript({ library }); server.addPdf(paper.pdf.name); server.addPdf('translation-long.ja.pdf');
    server.opFailure.markerLog = failure;
    server.failure = failure;
    const h = await harness(t, { demo: false, server });
    await highlight(h);
    assert.equal(h.$('pdf-status').hidden, true);
    assert.equal(h.$('marker-pending').textContent, '未送信のマーカー: 1 件');
    await h.app.openPaper(paper);
    await eventually(() => h.app.viewer.rows[0]?.textReady);
    assert.equal(h.marks().length, 1);
    assert.equal(h.app.viewer.rows[0].markerElement.children.length, 1);
    assert.equal(h.$('pdf-status').hidden, true);
    server.failure = null;
    await h.window.emit('online');
    assert.equal(h.$('marker-pending').textContent, '');
    assert.equal(server.readJSON('marker_log.json').events.length, 1);
  }
});

test('image-only text layer is empty without blocking the PDF; late text layer after close cannot attach', async t => {
  const image = await harness(t, { lib: textLibrary({ content: () => [] }) });
  assert.equal(image.app.viewer.rows[0].textElement.children.length, 0);
  assert.equal(image.$('pdf-status').hidden, true);
  let release;
  const lib = textLibrary({ pauseText: () => new Promise(resolve => { release = resolve; }) });
  const dom = markerDOM(makeDOM());
  const viewer = new PdfViewer(dom.$('pdf-scroll'), dom.$('pdf-pages'), { onPage() {}, onReady() {}, onError: e => assert.fail(e), onProgress() {}, getLibrary: async () => lib });
  await viewer.open({ url: 'fixture.pdf' });
  await eventually(() => release);
  viewer.close();
  release();
  await eventually(() => !viewer.pumping);
  assert.equal(dom.$('pdf-pages').children.length, 0);
  assert.equal(lib.cancelled.length, 1);
  viewer.dispose();
});

test('two app instances show the same location and memo through the shared Apps Script, including removal', async t => {
  const server = appsScript({ library });
  server.addPdf(paper.pdf.name); server.addPdf('translation-long.ja.pdf');
  const a = await harness(t, { demo: false, server });
  const mark = await highlight(a);
  const b = await harness(t, { demo: false, server });
  await eventually(() => b.marks().length === 1);
  assert.deepEqual(b.marks()[0].rects, mark.rects);
  await tapMark(b, b.marks()[0]);
  b.$('marker-note').value = 'Bで保存した架空メモ';
  await b.$('marker-close').click();
  await b.app.markers.flush();
  await a.app.openPaper(paper);
  await eventually(() => a.marks()[0]?.note === 'Bで保存した架空メモ');
  assert.equal(a.app.viewer.rows[0].markerElement.children[0].children[0].textContent, '●');
  await tapMark(b, b.marks()[0]);
  await b.$('marker-remove').click();
  await a.app.openPaper(paper);
  await eventually(() => a.marks().length === 0);
  assert.equal(a.app.viewer.rows[0].markerElement.children.length, 0);
});

test('selection changes move/hide toolbar; text stays lazy and collapsed anchor is retained while scrolling', async t => {
  const h = await harness(t);
  await eventually(() => !h.app.viewer.pumping);
  assert.ok(h.lib.created.length <= 2);
  const first = h.first();
  await h.select(first, 0, first, 5);
  const top = h.$('marker-toolbar').style.top;
  const second = h.texts(h.app.viewer.rows[0].textElement)[1];
  await h.select(second, 0, second, 4);
  assert.notEqual(h.$('marker-toolbar').style.top, top);
  await h.select(first, 5, first, 5);
  assert.equal(h.$('marker-toolbar').hidden, true);
  const layer = h.app.viewer.rows[0].textElement;
  h.$('pdf-scroll').scrollTop = h.app.viewer.tops[3];
  await h.$('pdf-scroll').emit('scroll');
  await eventually(() => h.app.viewer.rows[3].textReady);
  assert.equal(h.app.viewer.rows[0].textElement, layer);
  h.selection.removeAllRanges();
  await h.document.emit('selectionchange');
  await eventually(() => h.app.viewer.rows[0].textElement === null);
  assert.equal(h.$('marker-toolbar').hidden, true);
});

test('cancelled text render is retried when a page leaves and reenters the lazy window', async () => {
  let release;
  let paused = false;
  const lib = textLibrary({ pauseText: () => {
    if (paused) return;
    paused = true;
    return new Promise(resolve => { release = resolve; });
  } });
  const dom = markerDOM(makeDOM());
  const viewer = new PdfViewer(dom.$('pdf-scroll'), dom.$('pdf-pages'), { onPage() {}, onReady() {}, onError: e => assert.fail(e), onProgress() {}, getLibrary: async () => lib });
  try {
    await viewer.open({ url: 'fixture.pdf' });
    await eventually(() => release);
    dom.$('pdf-scroll').scrollTop = viewer.tops[4]; viewer.update();
    assert.equal(viewer.rows[0].textLayer, null);
    dom.$('pdf-scroll').scrollTop = 0; viewer.update();
    release();
    await eventually(() => viewer.rows[0].textReady);
    assert.equal(viewer.rows[0].textElement.children.length, 2);
  } finally { viewer.dispose(); }
});
