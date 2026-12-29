import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarkers, shapeMarkerEvent, mergeMarkerEvents, markersFromEvents } from '../js/markers.mjs';
import { createStore, STORAGE_KEY } from '../js/storage.mjs';
import { Drive } from '../js/drive.mjs';
import { appsScript, SCRIPT_URL, savedKey } from './support/apps-script.mjs';

export const addEvent = (extra = {}) => ({ mid: 'm1', action: 'add', id: 'p1', side: 'original', page: 1, color: 'yellow',
  rects: [[0.1, 0.2, 0.3, 0.02]], text: 'fictional sentence', note: '', at: '2026-12-27T10:00:00+09:00', ...extra });
const editEvent = (extra = {}) => ({ mid: 'm1', action: 'edit', id: 'p1', color: 'blue', note: 'edited', at: '2026-12-27T11:00:00+09:00', ...extra });
const removeEvent = (extra = {}) => ({ mid: 'm1', action: 'remove', id: 'p1', at: '2026-12-27T12:00:00+09:00', ...extra });
function device(server, { storage = new Map([[STORAGE_KEY, JSON.stringify(savedKey())]]), demo = false, ...options } = {}) {
  const store = createStore({ getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) });
  const drive = new Drive(store, { url: SCRIPT_URL, fetcher: server.fetcher });
  const errors = [];
  const markers = createMarkers(store, drive, { demo, onError: error => errors.push(error), ...options });
  return { store, markers, drive, storage, errors };
}
const add = m => m.add('p1', 'original', { page: 1, text: 'fictional sentence', rects: [[0.1, 0.2, 0.3, 0.02]] }, 'yellow');

test('reduction is independent of delivery order: delayed add, duplicate, tombstones and same-time ties', () => {
  assert.deepEqual(markersFromEvents([editEvent(), addEvent()]), [{ ...addEvent(), color: 'blue', note: 'edited', at: editEvent().at }]);
  assert.deepEqual(markersFromEvents([editEvent()]), []);
  assert.equal(mergeMarkerEvents([addEvent()], [structuredClone(addEvent())]).length, 1);
  for (const events of [
    [addEvent(), editEvent(), removeEvent()],
    [editEvent({ at: removeEvent().at }), removeEvent(), addEvent()],
    [addEvent(), removeEvent(), editEvent({ at: '2026-12-27T13:00:00+09:00' })],
    [removeEvent({ at: addEvent().at }), addEvent()],
  ]) {
    assert.deepEqual(markersFromEvents(events), []);
    assert.deepEqual(markersFromEvents(events.reverse()), []);
  }
  assert.equal(markersFromEvents([editEvent({ at: addEvent().at }), addEvent()])[0].note, 'edited');
  const a = addEvent({ note: 'a' }), z = addEvent({ note: 'z' });
  assert.deepEqual(mergeMarkerEvents([a, z]), mergeMarkerEvents([z, a]));
  assert.equal(mergeMarkerEvents([a, z])[0].note, 'a');
});

test('two independent devices round-trip add -> read -> edit -> read -> remove -> read through real GAS', async () => {
  const server = appsScript();
  const a = device(server), b = device(server);
  const mark = add(a.markers);
  assert.match(mark.mid, /^[a-f\d-]{36}$/);
  await a.markers.flush();
  await b.markers.load('p1');
  assert.deepEqual(b.markers.list('p1'), a.markers.list('p1'));
  b.markers.edit(b.markers.list('p1')[0], 'red', '端末Bの架空メモ');
  await b.markers.flush();
  await a.markers.load('p1');
  assert.equal(a.markers.list('p1')[0].note, '端末Bの架空メモ');
  assert.equal(a.markers.list('p1')[0].color, 'red');
  b.markers.remove(b.markers.list('p1')[0]);
  await b.markers.flush();
  await a.markers.load('p1');
  assert.deepEqual(a.markers.list('p1'), []);
  assert.deepEqual(server.readJSON('marker_log.json').events.map(e => e.action), ['add', 'edit', 'remove']);
  assert.equal(server.requests.filter(r => r.op === 'append').length, 3);
  const restored = device(server, { storage: a.storage });
  assert.deepEqual(restored.markers.list('p1'), []);
});

test('offline, old script, no key and lost response keep records for a single deduplicated retry', async () => {
  for (const failure of [new TypeError('offline'), 'bad-request', 'no-key', 'lost-response']) {
    const server = appsScript(), h = device(server);
    if (failure === 'no-key') h.store.state.key = '';
    else if (failure === 'lost-response') server.lostResponse = true;
    else server.failure = failure;
    const mark = add(h.markers);
    await Promise.all([h.markers.flush(), h.markers.flush()]);
    assert.equal(h.markers.pendingCount(), 1);
    assert.equal(h.markers.list('p1')[0].mid, mark.mid);
    assert.equal(JSON.parse(h.storage.get(STORAGE_KEY)).markers.pending.length, 1);
    server.failure = null;
    h.store.state.key = savedKey().key;
    await h.markers.flush();
    await h.markers.flush();
    assert.equal(h.markers.pendingCount(), 0);
    assert.equal(server.readJSON('marker_log.json').events.length, 1);
    assert.equal(server.requests.filter(r => r.op === 'append').length, failure === 'no-key' ? 1 : 2);
  }
});

test('failed reads retain local and pending marks; merge caches remote marks across reloads', async () => {
  const server = appsScript(), h = device(server);
  add(h.markers);
  for (const failure of ['bad-request', new TypeError('offline'), 'corrupt-log']) {
    server.opFailure.markerLog = failure;
    await h.markers.load('p1');
    assert.equal(h.markers.list('p1').length, 1);
  }
  server.opFailure.markerLog = null;
  server.writeJSON('marker_log.json', { events: [addEvent({ mid: 'remote', side: 'translation', note: 'remote memo' })] });
  await h.markers.load('p1');
  const reload = device(server, { storage: h.storage });
  assert.equal(reload.markers.list('p1').length, 2);
  assert.equal(reload.markers.list('p1', 'translation')[0].note, 'remote memo');
  assert.equal(reload.markers.pendingCount(), 1);
});

test('old storage retains pages/read state; clearReading preserves markers; demo is isolated and seeded once', async () => {
  const server = appsScript();
  const storage = new Map([[STORAGE_KEY, JSON.stringify({ pages: { p1: 7 }, reading: { pending: [{ event: { id: 'p1' } }] } })]]);
  const h = device(server, { storage, demo: true });
  assert.equal(h.store.page('p1'), 7);
  assert.equal(h.store.state.reading.pending.length, 1);
  h.markers.seedDemo();
  const seeded = h.markers.list('demo-translation-long', 'translation');
  assert.equal(seeded.length, 2);
  assert.equal(seeded.find(m => m.color === 'blue').note.length > 0, true);
  assert.equal(h.markers.list('demo-translation-long', 'original').length, 0);
  h.markers.remove(seeded[0]);
  const mark = add(h.markers);
  h.markers.edit(mark, 'red', 'あ'.repeat(201));
  h.store.clearReading();
  const reload = device(server, { storage, demo: true });
  reload.markers.seedDemo();
  assert.equal(reload.markers.list('demo-translation-long').length, 1);
  assert.equal(reload.markers.list('p1')[0].note.length, 200);
  await reload.markers.flush(); await reload.markers.load('p1');
  assert.deepEqual(server.requests, []);
  assert.equal(device(server, { storage }).markers.list('p1').length, 0);
  assert.deepEqual([...storage.keys()], [STORAGE_KEY]);
});

test('failed local writes roll back marker edits; failed acknowledgement storage retries idempotently', async () => {
  const server = appsScript(), h = device(server);
  const save = h.store.save;
  h.store.save = () => false;
  assert.equal(add(h.markers), false);
  assert.equal(h.markers.pendingCount(), 0);
  assert.equal(h.markers.list('p1').length, 0);
  h.store.save = save;
  add(h.markers);
  h.store.save = () => false;
  await h.markers.flush();
  assert.equal(h.markers.pendingCount(), 1);
  h.store.save = save;
  await h.markers.flush();
  assert.equal(server.readJSON('marker_log.json').events.length, 1);
});

test('text is truncated at 2000 Unicode characters; ignored event fields are stripped', () => {
  const h = device(appsScript(), { demo: true });
  const event = h.markers.add('p1', 'original', { page: 1, text: '😀'.repeat(2001), rects: [[0, 0, 1, 1]] });
  assert.equal(Array.from(event.text).length, 2000);
  assert.deepEqual(shapeMarkerEvent({ ...addEvent(), ...editEvent() }), editEvent());
  assert.deepEqual(shapeMarkerEvent({ ...addEvent(), ...removeEvent() }), removeEvent());
});
