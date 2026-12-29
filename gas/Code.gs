// 論文リーダーの Apps Script（本人の Google アカウントで動くウェブアプリ）。
// アプリから合言葉つきで頼まれたことだけを、survey/ の中だけでする。
// できること: papers.json・feed_log.json・marker_log.json を読む／4 つの記録に追記する／survey の中の PDF・図を読む／PDF を survey 直下に新しく作る。
// 設定はスクリプト プロパティだけ（コードに入れない）: SURVEY_FOLDER_ID（survey/ のフォルダ ID）・READER_SECRET（32 文字以上の合言葉）。
// ログに合言葉・論文の中身・コメント・マーカーを書かない。
// 手順書: docs/setup-apps-script.md

var LOGS = ['reading_log.json', 'feed_log.json', 'comment_log.json', 'marker_log.json'];
var COMMENT_LIMIT = 1000;
var PDF_LIMIT = 30 * 1024 * 1024;

function doPost(e) {
  return reply_(handle_(e && e.postData ? e.postData.contents : ''));
}

function doGet() {
  // 中身は POST でだけ返す（合言葉を URL に載せないため）
  return reply_({ ok: false, error: 'post-only' });
}

function reply_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

// 長さと全部の文字を比べる（途中で打ち切らない）
function sameSecret_(a, b) {
  a = String(a || ''); b = String(b || '');
  var diff = a.length ^ b.length;
  var n = Math.max(a.length, b.length);
  for (var i = 0; i < n; i++) diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
  return diff === 0 && a.length > 0;
}

function handle_(raw) {
  var req;
  try { req = JSON.parse(raw); } catch (err) { return { ok: false, error: 'bad-request' }; }
  if (!req || typeof req !== 'object') return { ok: false, error: 'bad-request' };
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('READER_SECRET');
  if (!secret || secret.length < 32) return { ok: false, error: 'not-configured' };
  if (!sameSecret_(req.key, secret)) return { ok: false, error: 'bad-key' };
  var surveyId = props.getProperty('SURVEY_FOLDER_ID');
  if (!surveyId) return { ok: false, error: 'not-configured' };
  try {
    var folders = folders_(surveyId);
    switch (req.op) {
      case 'library': return { ok: true, data: readJson_(folders.reader, 'papers.json', true) };
      case 'feedLog': {
        var log = readJson_(folders.reader, 'feed_log.json', false);
        if (log === null) return { ok: true, events: [] };
        if (!log || !Array.isArray(log.events) || !log.events.every(validFeedEvent_)) return { ok: false, error: 'corrupt-log' };
        return { ok: true, events: log.events };
      }
      case 'markerLog': {
        var markers = readJson_(folders.reader, 'marker_log.json', false);
        if (markers === null) return { ok: true, events: [] };
        if (!markers || !Array.isArray(markers.events) || !markers.events.every(function (e) { return shapeEvent_('marker_log.json', e) !== null; })) return { ok: false, error: 'corrupt-log' };
        return { ok: true, events: markers.events.map(function (e) { return shapeEvent_('marker_log.json', e); }) };
      }
      case 'append': return withLock_(function () { return append_(folders.reader, req.name, req.event); });
      case 'findPdf': return { ok: true, id: findPdf_(folders, req.name) };
      case 'file': return readFile_(folders, req.id);
      case 'putPdf': return withLock_(function () { return putPdf_(folders.survey, req.name, req.data); });
      default: return { ok: false, error: 'bad-request' };
    }
  } catch (err) {
    // 中身は書かず、種類だけ返す
    return { ok: false, error: err && err.code ? err.code : 'failed' };
  }
}

function fail_(code) { var e = new Error(code); e.code = code; return e; }

function folders_(surveyId) {
  var survey = DriveApp.getFolderById(surveyId);
  var reader = child_(survey.getFoldersByName('_reader'));
  if (!reader) throw fail_('no-reader');
  var figures = child_(reader.getFoldersByName('figures'));
  return { survey: survey, reader: reader, figures: figures };
}

function child_(iter) {
  while (iter.hasNext()) { var x = iter.next(); if (!x.isTrashed || !x.isTrashed()) return x; }
  return null;
}

function readJson_(folder, name, required) {
  var file = child_(folder.getFilesByName(name));
  if (!file) { if (required) throw fail_('not-found'); return null; }
  var text = file.getBlob().getDataAsString('UTF-8');
  try { return JSON.parse(text); } catch (err) { throw fail_('corrupt-log'); }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy' };
  try { return fn(); } finally { lock.releaseLock(); }
}

function isJapanTime_(s) { return typeof s === 'string' && /\+09:00$/.test(s) && !isNaN(Date.parse(s)); }
function str_(s) { return typeof s === 'string' && s.trim() !== ''; }

function validFeedEvent_(e) {
  return !!(e && str_(e.key) && ['pdf', 'skip', 'unskip'].indexOf(e.action) >= 0 && isJapanTime_(e.at)
    && (e.action !== 'pdf' || (str_(e.name) && str_(e.drive_id))));
}

// 追記する 1 件をファイルごとの形にそろえる（今の Drive.appendLog と同じ形）。形が違えば null
function shapeEvent_(name, e) {
  if (!e || typeof e !== 'object') return null;
  if (name === 'marker_log.json') {
    if (!str_(e.mid) || !str_(e.id) || ['add', 'edit', 'remove'].indexOf(e.action) < 0 || !isJapanTime_(e.at)) return null;
    var marker = { mid: e.mid, action: e.action, id: e.id };
    if (e.action === 'add') {
      if (['original', 'translation'].indexOf(e.side) < 0 || !Number.isInteger(e.page) || e.page < 1
        || !Array.isArray(e.rects) || e.rects.length < 1 || e.rects.length > 60
        || !e.rects.every(function (rect) { return Array.isArray(rect) && rect.length === 4 && rect.every(function (n) { return Number.isFinite(n) && n >= 0 && n <= 1; }); })
        || typeof e.text !== 'string' || Array.from(e.text).length > 2000) return null;
      marker.side = e.side; marker.page = e.page;
    }
    if (e.action !== 'remove') {
      if (['yellow', 'blue', 'red'].indexOf(e.color) < 0 || typeof e.note !== 'string' || Array.from(e.note).length > 200) return null;
      marker.color = e.color;
    }
    if (e.action === 'add') { marker.rects = e.rects; marker.text = e.text; }
    if (e.action !== 'remove') marker.note = e.note;
    marker.at = e.at;
    return marker;
  }
  if (name === 'reading_log.json') {
    if (!str_(e.id) || ['未読', '読了'].indexOf(e.read_status) < 0 || !isJapanTime_(e.at)) return null;
    return { id: e.id, read_status: e.read_status, at: e.at };
  }
  if (name === 'comment_log.json') {
    if (!str_(e.id) || typeof e.comment !== 'string' || Array.from(e.comment).length > COMMENT_LIMIT || !isJapanTime_(e.at)) return null;
    return { id: e.id, comment: e.comment, at: e.at };
  }
  if (name === 'feed_log.json') {
    if (!validFeedEvent_(e)) return null;
    var row = { key: e.key, action: e.action, at: e.at };
    if (e.action === 'pdf') { row.name = e.name; row.drive_id = e.drive_id; }
    return row;
  }
  return null;
}

function sameEvent_(a, b) {
  var keys = Object.keys(b);
  for (var i = 0; i < keys.length; i++) if (a[keys[i]] !== b[keys[i]]) return false;
  return true;
}

function append_(reader, name, event) {
  if (LOGS.indexOf(name) < 0) return { ok: false, error: 'not-allowed' };
  var row = shapeEvent_(name, event);
  if (!row) return { ok: false, error: 'bad-event' };
  var file = child_(reader.getFilesByName(name));
  if (!file) {
    reader.createFile(name, JSON.stringify({ events: [row] }), 'application/json');
    return { ok: true, added: true };
  }
  var log;
  try { log = JSON.parse(file.getBlob().getDataAsString('UTF-8')); } catch (err) { return { ok: false, error: 'corrupt-log' }; }
  if (!log || !Array.isArray(log.events) || !log.events.every(function (e) { return shapeEvent_(name, e) !== null; })) return { ok: false, error: 'corrupt-log' };
  // 前の書き込みの返事が途中で消えても、同じ記録を二重にしない
  for (var i = 0; i < log.events.length; i++) if (log.events[i] && (name === 'marker_log.json' ? log.events[i].mid === row.mid && log.events[i].action === row.action && log.events[i].at === row.at : sameEvent_(log.events[i], row))) return { ok: true, added: false };
  log.events.push(row);
  file.setContent(JSON.stringify(log));
  return { ok: true, added: true };
}

function findPdf_(folders, name) {
  if (!str_(name) || name.indexOf('/') >= 0) return null;
  var file = child_(folders.survey.getFilesByName(name));
  return file ? file.getId() : null;
}

// survey・_reader・_reader/figures の直下にあるファイルだけを返す
function inside_(folders, file) {
  var allowed = [folders.survey.getId(), folders.reader.getId()];
  if (folders.figures) allowed.push(folders.figures.getId());
  var parents = file.getParents();
  while (parents.hasNext()) if (allowed.indexOf(parents.next().getId()) >= 0) return true;
  return false;
}

function readFile_(folders, id) {
  if (!str_(id)) return { ok: false, error: 'bad-request' };
  var file;
  try { file = DriveApp.getFileById(id); } catch (err) { return { ok: false, error: 'not-found' }; }
  if (!inside_(folders, file)) return { ok: false, error: 'not-allowed' };
  if (file.getSize() > PDF_LIMIT) return { ok: false, error: 'too-large' };
  var blob = file.getBlob();
  return { ok: true, mimeType: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}

function putPdf_(survey, name, data) {
  if (!str_(name) || name.indexOf('/') >= 0 || !/\.pdf$/i.test(name) || typeof data !== 'string') return { ok: false, error: 'bad-request' };
  var existing = child_(survey.getFilesByName(name));
  if (existing) return { ok: true, id: existing.getId(), added: false };
  var bytes = Utilities.base64Decode(data);
  if (bytes.length > PDF_LIMIT) return { ok: false, error: 'too-large' };
  // 先頭が %PDF- でなければ作らない
  var head = String.fromCharCode.apply(null, bytes.slice(0, 5).map(function (b) { return b & 0xff; }));
  if (head !== '%PDF-') return { ok: false, error: 'not-pdf' };
  var file = survey.createFile(Utilities.newBlob(bytes, 'application/pdf', name));
  return { ok: true, id: file.getId(), added: true };
}

if (typeof module !== 'undefined') module.exports = { handle_: handle_, sameSecret_: sameSecret_ };
