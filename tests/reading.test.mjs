import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, STORAGE_KEY } from '../js/storage.mjs';
import { Drive } from '../js/drive.mjs';
import { createReading } from '../js/reading.mjs';
import { appsScript, savedKey, SCRIPT_URL } from './support/apps-script.mjs';

const LOG = 'reading_log.json';
const writes = server => server.requests.filter(r => r.op === 'append');
function setup(server = appsScript(), saved = savedKey()) {
  const values = new Map([[STORAGE_KEY, JSON.stringify(saved)]]);
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const store = createStore(storage);
  const drive = new Drive(store, { url: SCRIPT_URL, fetcher: server.fetcher });
  const errors = [];
  const reading = createReading(store, drive, { now: () => Date.parse('2026-10-24T20:00:00+09:00'), onError: message => errors.push(message) });
  return { store, storage, values, drive, reading, errors, server };
}

test('creates only reading_log.json through the Apps Script and appends preserving every previous row and extra field', async () => {
  const { reading, server, store } = setup();
  reading.record('paper', '読了');
  const first = structuredClone(store.state.reading.pending[0].event);
  assert.equal(first.at, '2026-10-24T20:00:00.000+09:00');
  await reading.flush();
  assert.deepEqual(server.readJSON(LOG), { events: [first] });
  server.writeJSON(LOG, { ...server.readJSON(LOG), extra: 'preserve' });
  reading.record('paper', '未読');
  const second = structuredClone(store.state.reading.pending[0].event);
  await reading.flush();
  assert.deepEqual(server.readJSON(LOG), { events: [first, second], extra: 'preserve' });
  assert.equal(reading.pendingCount(), 0);
  assert.deepEqual(writes(server).map(r => [r.op, r.name]), [['append', LOG], ['append', LOG]]);
  assert.deepEqual(writes(server)[0].event, first);
});

test('HTTP errors, a wrong key, network errors and a missing key retain queued records across restart; successes alone leave the queue', async () => {
  for (const failure of [500, 'bad-key', new TypeError('offline')]) {
    const { reading, store, storage, server, errors } = setup();
    server.failure = failure;
    reading.record('paper', '読了');
    await reading.flush();
    assert.equal(reading.pendingCount(), 1);
    if (failure === 'bad-key') assert.equal(errors.at(-1), '読了の記録は端末に残っています。合言葉つきのリンクを開き直してください。');
    const reloaded = createStore(storage);
    assert.equal(reloaded.state.reading.pending.length, 1);
    server.failure = null;
    const resumed = createReading(reloaded, new Drive(reloaded, { url: SCRIPT_URL, fetcher: server.fetcher }));
    await resumed.flush();
    assert.equal(resumed.pendingCount(), 0);
    assert.equal(createStore(storage).state.reading.pending.length, 0);
    assert.deepEqual(server.readJSON(LOG).events, [store.state.reading.pending[0].event]);
  }
  const { reading, store, server } = setup();
  store.state.key = '';
  reading.record('paper', '読了');
  await reading.flush();
  assert.equal(reading.pendingCount(), 1);
  assert.equal(server.requests.length, 0);
});

test('serializes rapid taps and taps arriving during resend, with strictly increasing timestamps and no duplicate writes', async () => {
  const { reading, server, store } = setup();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  server.beforeWrite = () => gate;
  reading.record('paper', '読了');
  const sending = reading.flush();
  reading.record('paper', '未読');
  reading.record('paper', '読了');
  assert.equal(reading.flush(), sending);
  const expected = store.state.reading.pending.map(entry => entry.event);
  release();
  await sending;
  assert.deepEqual(server.readJSON(LOG).events, expected);
  assert.equal(writes(server).length, 3);
  assert.deepEqual(expected.map(e => e.read_status), ['読了', '未読', '読了']);
  assert.ok(expected.every((e, i) => !i || Date.parse(e.at) > Date.parse(expected[i - 1].at)));
  assert.equal(reading.pendingCount(), 0);
});

test('resend after a lost successful response finds the identical event instead of appending it twice', async () => {
  const { reading, server } = setup();
  server.lostResponse = true;
  reading.record('paper', '読了');
  await reading.flush();
  assert.equal(reading.pendingCount(), 1);
  assert.equal(server.readJSON(LOG).events.length, 1);
  await reading.flush();
  assert.equal(reading.pendingCount(), 0);
  assert.equal(server.readJSON(LOG).events.length, 1);
  assert.equal(writes(server).length, 2);
});

test('a failure after the first success removes only that success and resumes the rest in order', async () => {
  const { reading, server, store, storage } = setup();
  let writes = 0;
  server.beforeWrite = () => { if (++writes === 2) server.failure = 500; };
  for (const status of ['読了', '未読', '読了']) reading.record('paper', status);
  const events = store.state.reading.pending.map(entry => entry.event);
  await reading.flush();
  assert.deepEqual(server.readJSON(LOG).events, events.slice(0, 1));
  assert.deepEqual(createStore(storage).state.reading.pending.map(entry => entry.event), events.slice(1));
  server.failure = null;
  await reading.flush();
  assert.deepEqual(server.readJSON(LOG).events, events);
  assert.equal(reading.pendingCount(), 0);
});

test('invalid JSON or missing events stops without overwriting any existing log', async () => {
  for (const text of ['{not json', '{"unexpected":"keep"}']) {
    const server = appsScript();
    server.writeText(LOG, text);
    const { reading, errors } = setup(server);
    reading.record('paper', '読了');
    await reading.flush();
    assert.equal(reading.pendingCount(), 1);
    assert.match(errors.at(-1), /壊れているため、上書きせず/);
    assert.equal(server.writes(LOG), 0);
  }
});

test('sent overrides survive newer stale exports and restart until the source status matches', async () => {
  const { reading, store, storage, values } = setup();
  const paper = { id: 'paper', read_status: '未読' };
  store.setPage('paper', 7);
  reading.record('paper', '読了');
  await reading.flush();
  assert.equal(reading.pendingCount(), 0);
  assert.equal(reading.paper(paper, '2026-10-24T20:00:01+09:00').read_status, '読了');
  assert.equal(paper.read_status, '未読');
  const reloadedStore = createStore(storage);
  const reloaded = createReading(reloadedStore, {});
  assert.equal(reloaded.paper(paper, '2026-10-25T19:59:59.999+09:00').read_status, '読了');
  const caughtUp = { ...paper, read_status: '読了' };
  assert.equal(reloaded.paper(caughtUp, '2026-10-24T20:00:02+09:00'), caughtUp);
  assert.deepEqual(reloadedStore.state.reading.overrides, {});
  assert.deepEqual(createStore(storage).state.reading.overrides, {});
  assert.equal(createStore(storage).page('paper'), 7);
  assert.deepEqual([...values.keys()], [STORAGE_KEY]);
});

test('unsent overrides survive two-day-old and matching exports, including after restart', async () => {
  const { reading, storage, server } = setup();
  server.failure = new TypeError('offline');
  reading.record('paper', '読了');
  await reading.flush();
  const store = createStore(storage);
  const resumed = createReading(store, {});
  const expected = structuredClone(store.state.reading);
  for (const read_status of ['未読', '読了']) {
    assert.equal(resumed.paper({ id: 'paper', read_status }, '2026-10-26T20:00:00+09:00').read_status, '読了');
    assert.deepEqual(store.state.reading, expected);
    assert.deepEqual(createStore(storage).state.reading, expected);
  }
});

test('sent mismatched overrides expire at exactly 24 hours and later, and are removed from storage', async () => {
  for (const generated of ['2026-10-25T20:00:00+09:00', '2026-10-26T20:00:00+09:00']) {
    const { reading, store, storage } = setup();
    const paper = { id: 'paper', read_status: '未読' };
    reading.record('paper', '読了');
    await reading.flush();
    assert.equal(reading.paper(paper, generated), paper);
    assert.deepEqual(store.state.reading.overrides, {});
    assert.deepEqual(createStore(storage).state.reading.overrides, {});
  }
});

test('rapid read then unread taps keep the latest override when an intermediate read export arrives', async () => {
  const { reading, store, storage } = setup();
  reading.record('paper', '読了');
  reading.record('paper', '未読');
  const expected = structuredClone(store.state.reading.overrides);
  const intermediate = { id: 'paper', read_status: '読了' };
  assert.equal(reading.paper(intermediate, '2026-10-24T20:00:01+09:00').read_status, '未読');
  await reading.flush();
  assert.equal(reading.paper(intermediate, '2026-10-24T20:00:01+09:00').read_status, '未読');
  assert.deepEqual(createStore(storage).state.reading.overrides, expected);
});

test('pending detection distinguishes the survey path, paper ID and exact tap timestamp', () => {
  for (const change of [
    entry => { entry.path = 'other/survey'; },
    entry => { entry.event.id = 'other-paper'; },
    entry => { entry.event.at = '2026-10-24T19:59:59+09:00'; },
  ]) {
    const { reading, store } = setup();
    reading.record('paper', '読了');
    const unrelated = structuredClone(store.state.reading.pending[0]);
    change(unrelated);
    store.state.reading.pending = [unrelated];
    const paper = { id: 'paper', read_status: '未読' };
    assert.equal(reading.paper(paper, '2026-10-26T20:00:00+09:00'), paper);
    assert.deepEqual(store.state.reading.pending, [unrelated]);
  }
});

test('demo changes never send real pending records and cannot affect real overrides; clear-reading preserves both', async () => {
  const { reading, store, server } = setup();
  reading.record('paper', '読了');
  const demo = createReading(store, {}, { demo: true });
  demo.record('paper', '未読');
  store.clearReading();
  await demo.flush();
  assert.equal(server.requests.length, 0);
  assert.equal(reading.pendingCount(), 1);
  assert.equal(demo.pendingCount(), 0);
  const paper = { id: 'paper', read_status: '未読' };
  assert.equal(reading.paper(paper, '').read_status, '読了');
  assert.equal(demo.paper(paper, '2099-01-01T00:00:00+09:00').read_status, '未読');
});

test('queued records from an older survey path are still sent (the Apps Script decides the folder); failed local saves do not submit a change', async () => {
  const { reading, store, storage, server } = setup();
  reading.record('paper', '読了');
  store.state.settings.path = 'different/survey';
  await reading.flush();
  assert.equal(writes(server).length, 1);
  assert.equal(reading.pendingCount(), 0);
  reading.record('paper', '読了');
  storage.setItem = () => { throw new Error('full'); };
  assert.equal(reading.record('paper', '未読'), false);
  assert.equal(reading.pendingCount(), 1);
  assert.equal(reading.paper({ id: 'paper' }, '').read_status, '読了');
});
