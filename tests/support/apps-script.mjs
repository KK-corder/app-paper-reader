// 作り物の Apps Script: 本物の gas/Code.gs を、作り物の Google ドライブの上で動かす。
// アプリの通信（POST・text/plain・本文に合言葉）をそのまま受けて、doPost の返事を返す。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../../gas/Code.gs', import.meta.url), 'utf8');
export const SCRIPT_URL = 'https://script.google.com/macros/s/test-deployment/exec';
export const TEST_KEY = 'test-secret-0123456789abcdefghijklmnop';
const WRITES = new Set(['append', 'putPdf']);

const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
const bytesOf = text => [...Buffer.from(text)];

export function fakeDrive() {
  let n = 0;
  const files = new Map();
  const folders = new Map();
  const folder = (id, name, parent) => ({
    id, name, parent, getId: () => id, isTrashed: () => false,
    getFoldersByName: x => iter([...folders.values()].filter(f => f.parent === id && f.name === x)),
    getFilesByName: x => iter([...files.values()].filter(f => f.parent === id && f.name === x)),
    createFile(a, content, mime) {
      const blob = typeof a === 'string' ? { name: a, bytes: bytesOf(content), mime } : a;
      const wanted = /\.pdf$/i.test(blob.name) ? 'uploaded-id' : `${blob.name}-id`;
      const fileId = files.has(wanted) ? `${wanted}-${++n}` : wanted;
      return file(fileId, blob.name, id, blob.bytes, blob.mime ?? mime);
    },
  });
  const file = (id, name, parent, bytes, mime = 'application/json') => {
    const f = { id, name, parent, bytes, mime, writes: 0,
      getId: () => id, isTrashed: () => false, getSize: () => f.bytes.length,
      getParents: () => iter([folders.get(f.parent)].filter(Boolean)),
      getBlob: () => ({ getDataAsString: () => Buffer.from(f.bytes).toString('utf8'), getBytes: () => f.bytes, getContentType: () => f.mime }),
      setContent: t => { f.bytes = bytesOf(t); f.writes++; } };
    files.set(id, f);
    return f;
  };
  for (const [id, name, parent] of [['root', 'root', null], ['survey-id', 'survey', 'root'], ['reader-id', '_reader', 'survey-id'], ['figures-id', 'figures', 'reader-id'], ['private-id', 'private', 'root']]) folders.set(id, folder(id, name, parent));
  const DriveApp = { getFolderById: id => folders.get(id), getFileById: id => { if (!files.has(id)) throw new Error('none'); return files.get(id); } };
  return { files, folders, file, DriveApp };
}

// options: library（papers.json）・logs（{ 'reading_log.json': {events} など }）
export function appsScript({ library = { papers: [], generated: '' }, logs = {}, secret = TEST_KEY } = {}) {
  const drive = fakeDrive();
  const context = vm.createContext({
    DriveApp: drive.DriveApp,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => ({ READER_SECRET: secret, SURVEY_FOLDER_ID: 'survey-id' })[k] ?? null }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      base64Encode: b => Buffer.from(b.map(x => x & 0xff)).toString('base64'),
      base64Decode: s => [...Buffer.from(s, 'base64')].map(x => (x > 127 ? x - 256 : x)),
      newBlob: (bytes, mime, name) => ({ bytes: bytes.map(x => x & 0xff), mime, name }),
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    Array, JSON, String, Date, Math, Object, Error, isNaN,
  });
  vm.runInContext(SOURCE, context);

  const server = {
    drive, requests: [],
    // 失敗の作り方: 数（HTTP の状態）・Error（通信が切れる）・文字列（Apps Script の失敗の種類）
    failure: null, readFailure: null, failOps: null, opFailure: {},
    lostResponse: false, beforeWrite: null, beforeRead: null,
  };
  const reader = name => [...drive.files.values()].find(f => f.parent === 'reader-id' && f.name === name);
  server.readJSON = name => { const f = reader(name); return f ? JSON.parse(Buffer.from(f.bytes).toString()) : null; };
  server.writeText = (name, text) => { const f = reader(name); if (f) f.bytes = bytesOf(text); else drive.file(`${name}-id`, name, 'reader-id', bytesOf(text)); };
  server.writeJSON = (name, value) => {
    if (value === null) { const f = reader(name); if (f) drive.files.delete(f.id); return; }
    server.writeText(name, JSON.stringify(value));
  };
  server.writes = name => reader(name)?.writes ?? 0;
  server.addPdf = (name, id = `pdf-${name}`, text = '%PDF-1.4 fictional') => drive.file(id, name, 'survey-id', bytesOf(text), 'application/pdf');
  server.pdfNames = () => [...drive.files.values()].filter(f => f.parent === 'survey-id').map(f => f.name);
  server.addFigure = (id, bytes = [1, 2, 3], mime = 'image/png') => drive.file(id, `${id}.png`, 'figures-id', bytes, mime);
  server.addPrivate = id => drive.file(id, 'diary.txt', 'private-id', bytesOf('private'), 'text/plain');
  Object.defineProperty(server, 'library', { get: () => server.readJSON('papers.json'), set: value => server.writeJSON('papers.json', value), configurable: true });
  server.library = library;
  for (const [name, value] of Object.entries(logs)) if (value !== null) server.writeJSON(name, value);

  server.fetcher = async function (input, options = {}) {
    if (this !== undefined) throw new TypeError('fetch must be called without this');
    assert.equal(String(input), SCRIPT_URL);
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    assert.deepEqual(options.headers, { 'Content-Type': 'text/plain;charset=utf-8' }, 'no preflight and no credentials in headers');
    assert.ok(!String(input).includes(TEST_KEY), 'the key never goes into the URL');
    const body = JSON.parse(options.body);
    server.requests.push(body);
    const write = WRITES.has(body.op);
    if (write) await server.beforeWrite?.(body); else await server.beforeRead?.(body);
    const failure = server.opFailure[body.op] ?? (write ? server.failure : server.readFailure);
    if (!server.failOps || server.failOps.includes(body.op)) {
      if (failure instanceof Error) throw failure;
      if (typeof failure === 'number') return { ok: false, status: failure, text: async () => '' };
      if (typeof failure === 'string') return respond({ ok: false, error: failure });
    }
    const reply = JSON.parse(context.doPost({ postData: { contents: options.body } }).text);
    if (write && server.lostResponse) { server.lostResponse = false; throw new TypeError('response lost'); }
    return respond(reply);
  };
  const respond = value => ({ ok: true, status: 200, body: null, text: async () => JSON.stringify(value) });
  return server;
}

// 端末に合言葉が保存された状態（前の版の形を足すときは extra に）
export function savedKey(extra = {}) { return { key: TEST_KEY, ...extra }; }
