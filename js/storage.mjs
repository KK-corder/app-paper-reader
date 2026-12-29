import { DEFAULT_PATH, clamp, normalizeFilters, normalizeSort } from './core.mjs';

export const STORAGE_KEY = 'paper-reader-v1';
const validSnapshot = value => Boolean(value && typeof value === 'object' && value.library && typeof value.library === 'object' && Array.isArray(value.feedLog) && Number.isFinite(value.at));
export function createStore(storage, onError = () => {}) {
  let saved;
  try { saved = JSON.parse(storage.getItem(STORAGE_KEY) || '{}'); } catch { saved = {}; }
  if (!saved || typeof saved !== 'object') saved = {};
  const state = {
    // 合言葉（Apps Script に頼むとき本文に入れる）。前の版の session・pendingLogin・folders は読み込まない
    key: typeof saved.key === 'string' ? saved.key : '',
    // 記録の送り先の区切り。未送信の記録が前の版と同じ区切りで送られるよう、前の値を残す
    settings: { path: typeof saved.settings?.path === 'string' && saved.settings.path.trim() ? saved.settings.path : DEFAULT_PATH },
    // 最後に読めた papers.json と feed_log.json の控え（開いた瞬間に出す）
    snapshot: validSnapshot(saved.snapshot) ? saved.snapshot : null,
    pages: saved.pages && typeof saved.pages === 'object' ? saved.pages : {},
    translations: saved.translations && typeof saved.translations === 'object' ? saved.translations : {},
    panelWidth: clamp(Number(saved.panelWidth) || 50, 25, 75),
    filters: normalizeFilters(saved.filters),
    sort: normalizeSort(saved.sort),
    comments: {
      pending: Array.isArray(saved.comments?.pending) ? saved.comments.pending : [],
      overrides: saved.comments?.overrides && typeof saved.comments.overrides === 'object' ? saved.comments.overrides : {},
      lastAt: Number(saved.comments?.lastAt) || 0,
    },
    markers: {
      events: Array.isArray(saved.markers?.events) ? saved.markers.events : [],
      pending: Array.isArray(saved.markers?.pending) ? saved.markers.pending : [],
      lastAt: Number(saved.markers?.lastAt) || 0,
      demoSeeded: saved.markers?.demoSeeded === true,
    },
    reading: {
      pending: Array.isArray(saved.reading?.pending) ? saved.reading.pending : [],
      overrides: saved.reading?.overrides && typeof saved.reading.overrides === 'object' ? saved.reading.overrides : {},
      lastAt: Number(saved.reading?.lastAt) || 0,
    },
    feed: {
      pending: Array.isArray(saved.feed?.pending) ? saved.feed.pending : [],
      overrides: saved.feed?.overrides && typeof saved.feed.overrides === 'object' ? saved.feed.overrides : {},
      demoEvents: Array.isArray(saved.feed?.demoEvents) ? saved.feed.demoEvents : [],
      lastAt: Number(saved.feed?.lastAt) || 0,
    },
  };
  const write = () => { try { storage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; } catch { return false; } };
  return {
    state,
    save() {
      if (write()) return true;
      // 入りきらないときは控えだけを捨てて、ほかの記録（未送信の読了など）を残す
      if (state.snapshot) { state.snapshot = null; if (write()) return true; }
      onError('端末に保存できません。読了・コメント・マーカーの記録・ページ・合言葉は、閉じると失われます。');
      return false;
    },
    saveSnapshot(library, feedLog, at = Date.now()) {
      const previous = state.snapshot;
      state.snapshot = { library, feedLog: Array.isArray(feedLog) ? feedLog : [], at };
      if (write()) return true;
      state.snapshot = null;
      if (!write()) { state.snapshot = previous; return false; }
      return false;
    },
    clearReading() { state.pages = {}; state.translations = {}; state.panelWidth = 50; this.save(); },
    page(id) { return Math.max(1, Math.floor(Number(state.pages[id]) || 1)); },
    setPage(id, page) { if (state.pages[id] !== page) { state.pages[id] = page; this.save(); } },
    translationPage(id) {
      const page = Number(state.translations[id]?.page);
      return Number.isFinite(page) && page >= 1 ? Math.floor(page) : null;
    },
    side(id) { return state.translations[id]?.side === 'translation' ? 'translation' : 'original'; },
    setSide(id, side, page) {
      const previous = state.translations[id];
      const next = { page: side === 'translation' ? page ?? this.translationPage(id) : this.translationPage(id), side };
      if (previous?.page !== next.page || previous?.side !== next.side) { state.translations[id] = next; this.save(); }
    },
  };
}
