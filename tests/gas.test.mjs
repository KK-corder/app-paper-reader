// Apps Script（gas/Code.gs）の決まりを、Google のサービスを作り物に置きかえて確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../gas/Code.gs', import.meta.url), 'utf8');
const SECRET = 'test-secret-0123456789abcdefghijklmnop';

const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
function makeDrive() {
  let n = 0;
  const files = new Map();
  const folder = (id, name, parent) => ({
    id, name, parent, getId: () => id, isTrashed: () => false,
    getFoldersByName: x => iter([...folders.values()].filter(f => f.parent === id && f.name === x)),
    getFilesByName: x => iter([...files.values()].filter(f => f.parent === id && f.name === x)),
    createFile(a, content, mime) {
      const blob = typeof a === 'string' ? { name: a, text: content, bytes: [...Buffer.from(content)], mime } : a;
      const f = file(`new-${++n}`, blob.name, id, blob.bytes ?? [...Buffer.from(blob.text)], blob.mime ?? mime);
      return f;
    },
  });
  const file = (id, name, parent, bytes, mime = 'application/json') => {
    const f = { id, name, parent, bytes, mime, writes: 0,
      getId: () => id, isTrashed: () => false, getSize: () => f.bytes.length,
      getParents: () => iter([folders.get(f.parent)].filter(Boolean)),
      getBlob: () => ({ getDataAsString: () => Buffer.from(f.bytes).toString('utf8'), getBytes: () => f.bytes, getContentType: () => f.mime }),
      setContent: t => { f.bytes = [...Buffer.from(t)]; f.writes++; } };
    files.set(id, f); return f;
  };
  const folders = new Map();
  for (const [id, name, parent] of [['root', 'root', null], ['survey', 'survey', 'root'], ['reader', '_reader', 'survey'], ['figs', 'figures', 'reader'], ['other', 'private', 'root']]) folders.set(id, folder(id, name, parent));
  return { files, folders, file, DriveApp: { getFolderById: id => folders.get(id), getFileById: id => { if (!files.has(id)) throw new Error('none'); return files.get(id); } } };
}

function boot(props = { READER_SECRET: SECRET, SURVEY_FOLDER_ID: 'survey' }, lock = { tryLock: () => true, releaseLock() {} }) {
  const drive = makeDrive();
  const logs = [];
  const context = vm.createContext({
    DriveApp: drive.DriveApp,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null }) },
    LockService: { getScriptLock: () => lock },
    Utilities: {
      base64Encode: b => Buffer.from(b).toString('base64'),
      base64Decode: s => [...Buffer.from(s, 'base64')].map(x => (x > 127 ? x - 256 : x)),
      newBlob: (bytes, mime, name) => ({ bytes: bytes.map(x => x & 0xff), mime, name }),
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    console: { log: (...a) => logs.push(a.join(' ')) },
    Array, JSON, String, Date, Math, Object, Error, isNaN,
  });
  vm.runInContext(SOURCE, context);
  const call = body => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  return { ...drive, call, logs, context };
}

test('合言葉: 違う・空・短い設定・未設定は中身を返さない。GET は何も返さない', () => {
  const app = boot();
  app.file('papers', 'papers.json', 'reader', [...Buffer.from('{"papers":[{"id":"p"}]}')]);
  for (const key of ['', 'test-secret-0123456789abcdefghijklmnoq', SECRET + 'x', SECRET.slice(0, -1), undefined]) {
    assert.deepEqual(app.call({ key, op: 'library' }), { ok: false, error: 'bad-key' }, String(key));
  }
  assert.deepEqual(app.call({ key: SECRET, op: 'library' }), { ok: true, data: { papers: [{ id: 'p' }] } });
  assert.deepEqual(boot({ READER_SECRET: 'short', SURVEY_FOLDER_ID: 'survey' }).call({ key: 'short', op: 'library' }), { ok: false, error: 'not-configured' });
  assert.deepEqual(boot({ READER_SECRET: SECRET }).call({ key: SECRET, op: 'library' }), { ok: false, error: 'not-configured' });
  assert.deepEqual(JSON.parse(app.context.doGet().text), { ok: false, error: 'post-only' });
  assert.deepEqual(app.call({ key: SECRET, op: 'deleteEverything' }), { ok: false, error: 'bad-request' });
});

test('追記: 3 つの記録だけ・形をそろえる・同じ記録は足さない・壊れていたら上書きしない', () => {
  const app = boot();
  const r = { id: 'p1', read_status: '読了', at: '2026-12-08T09:00:00+09:00', extra: 'x' };
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'reading_log.json', event: r }), { ok: true, added: true });
  const log = [...app.files.values()].find(f => f.name === 'reading_log.json');
  assert.equal(log.parent, 'reader');
  assert.deepEqual(JSON.parse(Buffer.from(log.bytes)), { events: [{ id: 'p1', read_status: '読了', at: '2026-12-08T09:00:00+09:00' }] });
  // 返事が消えて同じ記録をもう一度送っても、二重にならない
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'reading_log.json', event: r }), { ok: true, added: false });
  // 前の行・ほかの欄は残る
  log.bytes = [...Buffer.from(JSON.stringify({ events: [{ id: 'old', read_status: '未読', at: '2026-12-01T09:00:00+09:00', note: 'keep' }] }))];
  app.call({ key: SECRET, op: 'append', name: 'reading_log.json', event: r });
  assert.deepEqual(JSON.parse(Buffer.from(log.bytes)).events.map(e => e.id), ['old', 'p1']);
  assert.equal(JSON.parse(Buffer.from(log.bytes)).events[0].note, 'keep');
  // 壊れた記録は上書きしない
  log.bytes = [...Buffer.from('{not json')]; const writes = log.writes;
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'reading_log.json', event: r }), { ok: false, error: 'corrupt-log' });
  assert.equal(log.writes, writes);
  log.bytes = [...Buffer.from('{"rows":[]}')];
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'reading_log.json', event: r }), { ok: false, error: 'corrupt-log' });
  // ほかのファイル・形の違う記録は断る
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'papers.json', event: r }), { ok: false, error: 'not-allowed' });
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'reading_log.json', event: { ...r, at: '2026-12-08T00:00:00Z' } }), { ok: false, error: 'bad-event' });
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'comment_log.json', event: { id: 'p1', comment: 'あ'.repeat(1001), at: r.at } }), { ok: false, error: 'bad-event' });
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'comment_log.json', event: { id: 'p1', comment: 'あ'.repeat(1000), at: r.at } }), { ok: true, added: true });
});

test('フィードの記録: # の付いた key の見送り・PDF を入れる記録がそのまま残る。壊れた行があれば読まない', () => {
  const app = boot();
  const skip = { key: 'abc#2', action: 'skip', at: '2026-12-08T07:50:00+09:00' };
  const pdf = { key: 'abc#2', action: 'pdf', at: '2026-12-08T08:00:00+09:00', name: 'X.pdf', drive_id: 'd1' };
  assert.equal(app.call({ key: SECRET, op: 'append', name: 'feed_log.json', event: skip }).ok, true);
  assert.equal(app.call({ key: SECRET, op: 'append', name: 'feed_log.json', event: pdf }).ok, true);
  assert.deepEqual(app.call({ key: SECRET, op: 'feedLog' }), { ok: true, events: [skip, pdf] });
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'feed_log.json', event: { ...pdf, drive_id: '' } }), { ok: false, error: 'bad-event' });
  const log = [...app.files.values()].find(f => f.name === 'feed_log.json');
  log.bytes = [...Buffer.from(JSON.stringify({ events: [skip, { key: 'x' }] }))];
  assert.deepEqual(app.call({ key: SECRET, op: 'feedLog' }), { ok: false, error: 'corrupt-log' });
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'feed_log.json', event: pdf }), { ok: false, error: 'corrupt-log' });
  assert.deepEqual(boot().call({ key: SECRET, op: 'feedLog' }), { ok: true, events: [] });
});

test('ファイルを読む: survey・_reader・figures の直下だけ。外のファイルは断る', () => {
  const app = boot();
  app.file('pdf1', 'A.pdf', 'survey', [...Buffer.from('%PDF-1.7 a')], 'application/pdf');
  app.file('fig1', 'f.png', 'figs', [1, 2, 3], 'image/png');
  app.file('secret', 'diary.txt', 'other', [...Buffer.from('mine')], 'text/plain');
  assert.deepEqual(app.call({ key: SECRET, op: 'file', id: 'pdf1' }), { ok: true, mimeType: 'application/pdf', data: Buffer.from('%PDF-1.7 a').toString('base64') });
  assert.equal(app.call({ key: SECRET, op: 'file', id: 'fig1' }).mimeType, 'image/png');
  assert.deepEqual(app.call({ key: SECRET, op: 'file', id: 'secret' }), { ok: false, error: 'not-allowed' });
  assert.deepEqual(app.call({ key: SECRET, op: 'file', id: 'nope' }), { ok: false, error: 'not-found' });
  assert.equal(app.call({ key: SECRET, op: 'findPdf', name: 'A.pdf' }).id, 'pdf1');
  assert.equal(app.call({ key: SECRET, op: 'findPdf', name: '../A.pdf' }).id, null);
});

test('PDF を入れる: survey 直下に、同じ名前がなく、中身が PDF のときだけ作る', () => {
  const app = boot();
  const data = Buffer.from('%PDF-1.4 fictional').toString('base64');
  const made = app.call({ key: SECRET, op: 'putPdf', name: 'New.pdf', data });
  assert.equal(made.ok, true); assert.equal(made.added, true);
  const f = app.files.get(made.id);
  assert.equal(f.parent, 'survey'); assert.equal(Buffer.from(f.bytes).toString(), '%PDF-1.4 fictional');
  assert.deepEqual(app.call({ key: SECRET, op: 'putPdf', name: 'New.pdf', data }), { ok: true, id: made.id, added: false });
  assert.deepEqual(app.call({ key: SECRET, op: 'putPdf', name: 'Bad.pdf', data: Buffer.from('<html>').toString('base64') }), { ok: false, error: 'not-pdf' });
  assert.deepEqual(app.call({ key: SECRET, op: 'putPdf', name: 'sub/x.pdf', data }), { ok: false, error: 'bad-request' });
  assert.deepEqual(app.call({ key: SECRET, op: 'putPdf', name: 'x.txt', data }), { ok: false, error: 'bad-request' });
});

test('合言葉・中身をログに書かない', () => {
  const app = boot();
  app.call({ key: SECRET, op: 'append', name: 'comment_log.json', event: { id: 'p', comment: '秘密のメモ', at: '2026-12-08T09:00:00+09:00' } });
  app.call({ key: 'wrong', op: 'library' });
  assert.ok(!app.logs.some(l => l.includes(SECRET) || l.includes('秘密のメモ')));
  assert.ok(!SOURCE.includes('console.log') && !SOURCE.includes('Logger.log'));
});

for (const [name, value] of [
  ['reading_log.json', { read_status: '未読' }],
  ['comment_log.json', { comment: '' }],
]) {
  test(`${name}: invalid existing rows stop writes; previous-version rows remain appendable`, () => {
    const app = boot();
    // 前の版の作り物と同じ形（日本時間・ミリ秒つき）。空コメントは削除の記録。
    const old = { id: 'old', ...value, at: '2026-10-30T21:00:00.000+09:00', note: 'keep' };
    const event = { id: 'new', ...value, at: '2026-12-10T09:00:00+09:00' };
    const call = () => app.call({ key: SECRET, op: 'append', name, event });
    const log = app.file('log', name, 'reader', []);
    const missing = Object.keys(event).map(key => {
      const row = { ...event }; delete row[key]; return row;
    });
    const invalid = [null, ...missing, { ...event, id: 123 }, { ...event, at: 'invalid' },
      { ...event, ...('comment' in value ? { comment: null } : { read_status: 'other' }) }];
    for (const row of invalid) {
      // 同じイベントが先にあっても、後続の壊れた行を見逃さない。
      const bytes = [...Buffer.from(JSON.stringify({ events: [event, row] }))];
      log.bytes = [...bytes];
      assert.deepEqual(call(), { ok: false, error: 'corrupt-log' });
      assert.equal(log.writes, 0);
      assert.deepEqual(log.bytes, bytes);
    }
    log.bytes = [...Buffer.from(JSON.stringify({ events: [old], extra: 'keep' }))];
    assert.deepEqual(call(), { ok: true, added: true });
    assert.deepEqual(JSON.parse(Buffer.from(log.bytes)), { events: [old, event], extra: 'keep' });
    assert.deepEqual(call(), { ok: true, added: false });
    assert.equal(log.writes, 1);
  });
}

test('lock: acquisition failure writes nothing; success, rejection and exception always release it', () => {
  for (const name of ['reading_log.json', 'comment_log.json', 'feed_log.json', 'New.pdf']) {
    let available = false;
    let held = false;
    const trace = [];
    const lock = {
      tryLock(timeout) { assert.equal(timeout, 20000); trace.push('acquire'); held = available; return held; },
      releaseLock() { assert.equal(held, true); trace.push('release'); held = false; },
    };
    const app = boot(undefined, lock);
    const event = { id: 'p', read_status: '読了', comment: '', key: 'feed', action: 'skip', at: '2026-12-10T09:00:00+09:00' };
    const request = name.endsWith('.pdf')
      ? { op: 'putPdf', name, data: Buffer.from('%PDF-1.4 fictional').toString('base64') }
      : { op: 'append', name, event };
    const call = () => app.call({ key: SECRET, ...request });
    assert.deepEqual(call(), { ok: false, error: 'busy' });
    assert.equal(app.files.size, 0);
    assert.deepEqual(trace, ['acquire']);
    available = true;
    const folder = app.folders.get(name.endsWith('.pdf') ? 'survey' : 'reader');
    const create = folder.createFile;
    folder.createFile = (...args) => { assert.equal(held, true); trace.push('write'); return create(...args); };
    trace.length = 0;
    assert.equal(call().ok, true);
    assert.deepEqual(trace, ['acquire', 'write', 'release']);
    assert.equal(held, false);
    trace.length = 0;
    assert.deepEqual(call(), name.endsWith('.pdf')
      ? { ok: true, id: 'new-1', added: false } : { ok: true, added: false });
    assert.deepEqual(trace, ['acquire', 'release']);
    trace.length = 0;
    const invalid = { ...request, event: null, data: null };
    assert.equal(app.call({ key: SECRET, ...invalid }).ok, false);
    assert.deepEqual(trace, ['acquire', 'release']);
    trace.length = 0;
    folder.getFilesByName = () => { assert.equal(held, true); throw new Error('simulated Drive failure'); };
    assert.deepEqual(call(), { ok: false, error: 'failed' });
    assert.deepEqual(trace, ['acquire', 'release']);
    assert.equal(held, false);
  }
});

const markerAdd = { mid: 'm1', action: 'add', id: 'p1', side: 'original', page: 3, color: 'yellow',
  rects: [[0.1234, 0.2345, 0.3456, 0.0123]], text: '', note: '', at: '2026-12-27T10:00:00+09:00' };
const markerEdit = { mid: 'm1', action: 'edit', id: 'p1', color: 'blue', note: '', at: '2026-12-27T11:00:00+09:00' };
const markerRemove = { mid: 'm1', action: 'remove', id: 'p1', at: '2026-12-27T12:00:00+09:00' };

test('marker shape: add/edit/remove required fields, all bounds, enums, time and stripping', () => {
  const { context } = boot();
  const shape = e => JSON.parse(JSON.stringify(context.shapeEvent_('marker_log.json', e)));
  for (const row of [markerAdd, markerEdit, markerRemove]) {
    assert.deepEqual(shape(row), row);
    for (const field of Object.keys(row)) {
      const missing = { ...row }; delete missing[field];
      assert.equal(shape(missing), null, `${row.action}: missing ${field}`);
    }
  }
  for (const extra of [
    { mid: '' }, { id: '' }, { action: 'other' }, { side: 'other' }, { color: 'green' },
    { page: 0 }, { page: -1 }, { page: 1.2 }, { page: '1' },
    { rects: [] }, { rects: Array(61).fill([0, 0, 0.1, 0.1]) }, { rects: [[0, 0, 1.01, 0.1]] },
    { rects: [[-0.01, 0, 1, 1]] }, { rects: [[0, 0, 1]] }, { rects: [['0', 0, 1, 1]] }, { rects: [[0, 0, NaN, 1]] },
    { text: '字'.repeat(2001) }, { note: '😀'.repeat(201) }, { at: '2026-12-27T10:00:00Z' },
    { at: '2026-12-27T10:00:00+00:00' }, { at: 'garbage+09:00' }, { at: null },
  ]) assert.equal(shape({ ...markerAdd, ...extra }), null, JSON.stringify(extra));
  assert.ok(shape({ ...markerAdd, text: '😀'.repeat(2000), note: '😀'.repeat(200), rects: Array(60).fill([0, 0, 1, 1]) }));
  assert.deepEqual(shape({ ...markerAdd, ...markerEdit, extra: 'discard' }), markerEdit);
  assert.deepEqual(shape({ ...markerAdd, ...markerRemove, extra: 'discard' }), markerRemove);
});

test('markerLog is empty when absent, reads only reader, rejects every malformed row without overwriting', () => {
  const app = boot();
  const read = () => app.call({ key: SECRET, op: 'markerLog' });
  assert.deepEqual(read(), { ok: true, events: [] });
  app.file('outside', 'marker_log.json', 'other', [...Buffer.from(JSON.stringify({ events: [markerAdd] }))]);
  assert.deepEqual(read(), { ok: true, events: [] });
  const file = app.file('markers', 'marker_log.json', 'reader', [...Buffer.from(JSON.stringify({ events: [markerAdd] }))]);
  assert.deepEqual(read(), { ok: true, events: [markerAdd] });
  for (const bad of ['{invalid', '{}', JSON.stringify({ events: [markerAdd, { ...markerEdit, note: null }] })]) {
    file.bytes = [...Buffer.from(bad)];
    assert.deepEqual(read(), { ok: false, error: 'corrupt-log' });
    assert.deepEqual(app.call({ key: SECRET, op: 'append', name: 'marker_log.json', event: markerRemove }), { ok: false, error: 'corrupt-log' });
    assert.equal(file.writes, 0);
  }
  assert.deepEqual(app.logs, []);
});

test('marker append deduplicates lost response by mid/action/at, with rect arrays compared after serialization', () => {
  const app = boot();
  const append = event => app.call({ key: SECRET, op: 'append', name: 'marker_log.json', event });
  assert.deepEqual(append(markerAdd), { ok: true, added: true });
  assert.deepEqual(append(JSON.parse(JSON.stringify(markerAdd))), { ok: true, added: false });
  assert.deepEqual(append({ ...markerAdd, color: 'red' }), { ok: true, added: false });
  assert.deepEqual(append(markerEdit), { ok: true, added: true });
  assert.deepEqual(append(markerRemove), { ok: true, added: true });
  const file = [...app.files.values()].find(f => f.name === 'marker_log.json');
  assert.equal(file.parent, 'reader');
  assert.equal(JSON.parse(Buffer.from(file.bytes)).events.length, 3);
  assert.deepEqual(app.call({ key: SECRET, op: 'append', name: '../marker_log.json', event: markerAdd }), { ok: false, error: 'not-allowed' });
  assert.deepEqual(app.logs, []);
});
