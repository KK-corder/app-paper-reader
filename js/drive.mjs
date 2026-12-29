import { shapeMarkerEvent } from './markers.mjs';
import { COMMENT_LIMIT, commentLength } from './comments.mjs';
import { validatePdf, validFeedEvent } from './feed.mjs';

// Apps Script（gas/Code.gs）が返す失敗の種類を、今までの HTTP の状態に近い数に置きかえる。
// 401 = 合言葉がない・違う（設定で入れ直す）、404 = 見つからない、403 = 範囲の外、413 = 大きすぎる。
const STATUS = { 'no-key': 401, 'bad-key': 401, 'not-found': 404, 'no-reader': 404, 'not-allowed': 403, 'too-large': 413 };
export const PDF_LIMIT = 30 * 1024 * 1024;
export const KEY_MESSAGE = '設定で合言葉を入れ直してください';
const MESSAGES = {
  'no-key': KEY_MESSAGE, 'bad-key': KEY_MESSAGE,
  'not-configured': '設定の途中です（Apps Script の設定が済んでいません）。',
  'not-found': '見つかりません。', 'no-reader': 'survey の中に _reader フォルダが見つかりません。',
  'not-allowed': 'survey フォルダの外のファイルは読めません。',
  'too-large': 'PDF が大きすぎます（30MB まで）。',
  'not-pdf': 'PDF ではないようです',
  'corrupt-log': '記録のファイルが壊れているため、上書きせず送信を止めました。',
  'busy': 'ほかの書き込みが終わらないため、送信できませんでした。少し待ってから再試行します。',
};

export class DriveError extends Error {
  constructor(status, message, code = '') { super(message); this.status = status; this.code = code; }
}
const fail = code => new DriveError(STATUS[code] || 0, MESSAGES[code] || `記録を読み書きできませんでした（${code}）。`, code);

export function toBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
export function fromBase64(data) {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

// 合言葉は URL ではなく本文に入れる（履歴・アクセスのログに残さないため）。
// Content-Type を text/plain にして、事前確認（preflight）を起こさない。
export class Drive {
  constructor(store, { url = '', onBadKey = () => {}, fetcher = fetch } = {}) {
    this.store = store; this.url = url; this.onBadKey = onBadKey; this.fetcher = fetcher; this.uploads = new Map();
  }
  configured() { return Boolean(this.url); }
  async call(op, params = {}, signal, onProgress) {
    if (!this.url) throw fail('not-configured');
    const key = this.store.state.key;
    if (!key) { this.onBadKey(); throw fail('no-key'); }
    const fetcher = this.fetcher;
    const response = await fetcher(this.url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...params, key, op }), cache: 'no-store', redirect: 'follow', signal,
    });
    if (!response.ok) throw new DriveError(response.status, `通信に失敗しました（${response.status}）。`);
    let result;
    try { result = JSON.parse(await readText(response, onProgress)); }
    catch (error) { if (error?.name === 'AbortError') throw error; throw new DriveError(0, '返事を読めませんでした。通信を確認して再試行してください。'); }
    if (!result || typeof result !== 'object') throw new DriveError(0, '返事を読めませんでした。');
    if (!result.ok) {
      if (result.error === 'bad-key') this.onBadKey();
      throw fail(String(result.error || 'failed'));
    }
    return result;
  }
  async library(signal) { return (await this.call('library', {}, signal)).data; }
  async feedLog(signal) {
    const { events } = await this.call('feedLog', {}, signal);
    if (!Array.isArray(events) || !events.every(validFeedEvent)) throw new Error('feed_log.json の記録を読めません。');
    return events;
  }
  async markerLog(signal) {
    const { events } = await this.call('markerLog', {}, signal);
    if (!Array.isArray(events) || !events.every(e => shapeMarkerEvent(e))) throw new Error('marker_log.json の記録を読めません。');
    return events.map(shapeMarkerEvent);
  }
  async appendMarker(event) {
    const row = shapeMarkerEvent(event);
    if (!row) throw new Error('マーカーの記録の形式を確認してください。');
    return this.append('marker_log.json', row);
  }
  async append(name, event) {
    const result = await this.call('append', { name, event });
    return result.added;
  }
  async appendReading(event) {
    if (!event?.id || !['未読', '読了'].includes(event.read_status) || !Number.isFinite(Date.parse(event.at)) || !event.at.endsWith('+09:00')) {
      throw new Error('読了の記録の形式を確認してください。');
    }
    return this.append('reading_log.json', { id: event.id, read_status: event.read_status, at: event.at });
  }
  async appendComment(event) {
    if (typeof event?.id !== 'string' || !event.id || typeof event.comment !== 'string' || commentLength(event.comment) > COMMENT_LIMIT || typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at)) || !event.at.endsWith('+09:00')) {
      throw new Error('コメントの記録の形式を確認してください。');
    }
    return this.append('comment_log.json', { id: event.id, comment: event.comment, at: event.at });
  }
  async appendFeed(event) {
    if (!validFeedEvent(event)) throw new Error('フィードの記録の形式を確認してください。');
    const row = { key: event.key, action: event.action, at: event.at };
    if (event.action === 'pdf') Object.assign(row, { name: event.name, drive_id: event.drive_id });
    return this.append('feed_log.json', row);
  }
  async putFeedPdf(item, file) {
    await validatePdf(file);
    if (typeof item.pdf_name !== 'string' || !item.pdf_name.trim()) throw new Error('PDF の保存名がありません。');
    if (file.size > PDF_LIMIT) throw fail('too-large');
    const key = item.pdf_name;
    if (!this.uploads.has(key)) {
      const upload = this.uploadFeedPdf(item.pdf_name, file).finally(() => this.uploads.delete(key));
      this.uploads.set(key, upload);
    }
    return this.uploads.get(key);
  }
  async uploadFeedPdf(name, file) {
    const data = toBase64(new Uint8Array(await file.arrayBuffer()));
    const result = await this.call('putPdf', { name, data });
    if (typeof result.id !== 'string' || !result.id) throw new Error('アップロードした PDF を確認できませんでした。');
    return { name, drive_id: result.id };
  }
  async pdfId(paper, signal) {
    if (!paper.pdf) return null;
    if (paper.pdf.drive_id) return paper.pdf.drive_id;
    const { id } = await this.call('findPdf', { name: paper.pdf.name }, signal);
    return typeof id === 'string' && id ? id : null;
  }
  async fileBytes(id, signal, onProgress) {
    const result = await this.call('file', { id }, signal, onProgress);
    if (typeof result.data !== 'string') throw new DriveError(0, 'ファイルを読めませんでした。');
    return { bytes: fromBase64(result.data), mimeType: typeof result.mimeType === 'string' ? result.mimeType : '' };
  }
  // PdfViewer に渡す。PDF は丸ごと受け取る（範囲を区切った読み込みはしない）
  pdfSource(id) {
    return { load: async (progress, signal) => (await this.fileBytes(id, signal, progress)).bytes };
  }
  async figureBlob(figure, signal) {
    if (!figure?.drive_id || !this.url || !this.store.state.key) return null;
    const { bytes, mimeType } = await this.fileBytes(figure.drive_id, signal);
    return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
  }
}

// 返事の文字を読みながら、受け取った量を知らせる（base64 なので元の大きさは 3/4）
async function readText(response, onProgress) {
  if (!onProgress || !response.body?.getReader) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    loaded += value.length;
    text += decoder.decode(value, { stream: true });
    onProgress({ loaded: Math.round(loaded * 0.75), total: 0 });
  }
  return text + decoder.decode();
}
