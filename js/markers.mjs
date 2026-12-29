export const MARKER_COLORS = ['yellow', 'blue', 'red'];
export const NOTE_LIMIT = 200;
export const TEXT_LIMIT = 2000;
export const RECT_LIMIT = 60;
export const cutText = (text, limit) => Array.from(text).slice(0, limit).join('');
const nonempty = value => typeof value === 'string' && value.trim() !== '';

// §3 の欄だけを残す。端末と Apps Script で同じ入力を受け付ける。
export function shapeMarkerEvent(e) {
  if (!e || !nonempty(e.mid) || !nonempty(e.id) || !['add', 'edit', 'remove'].includes(e.action)
    || typeof e.at !== 'string' || !e.at.endsWith('+09:00') || !Number.isFinite(Date.parse(e.at))) return null;
  const row = { mid: e.mid, action: e.action, id: e.id };
  if (e.action === 'add') {
    if (!['original', 'translation'].includes(e.side) || !Number.isInteger(e.page) || e.page < 1
      || !Array.isArray(e.rects) || !e.rects.length || e.rects.length > RECT_LIMIT
      || !e.rects.every(rect => Array.isArray(rect) && rect.length === 4 && rect.every(n => Number.isFinite(n) && n >= 0 && n <= 1))
      || typeof e.text !== 'string' || Array.from(e.text).length > TEXT_LIMIT) return null;
    Object.assign(row, { side: e.side, page: e.page });
  }
  if (e.action !== 'remove') {
    if (!MARKER_COLORS.includes(e.color) || typeof e.note !== 'string' || Array.from(e.note).length > NOTE_LIMIT) return null;
    row.color = e.color;
  }
  if (e.action === 'add') Object.assign(row, { rects: e.rects.map(rect => [...rect]), text: e.text });
  if (e.action !== 'remove') row.note = e.note;
  row.at = e.at;
  return row;
}
export const markerEventKey = e => JSON.stringify([e.mid, e.action, e.at]);
const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const order = { add: 0, edit: 1, remove: 2 };
export function mergeMarkerEvents(...sources) {
  const unique = new Map();
  for (const e of sources.flat()) {
    const row = shapeMarkerEvent(e);
    if (!row) continue;
    const key = markerEventKey(row);
    // 同じ識別子に異なる内容があっても、到着順によって結果を変えない。
    if (!unique.has(key) || lexical(JSON.stringify(row), JSON.stringify(unique.get(key))) < 0) unique.set(key, row);
  }
  return [...unique.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)
    || order[a.action] - order[b.action] || lexical(JSON.stringify(a), JSON.stringify(b)));
}
export function markersFromEvents(events) {
  const marks = new Map();
  const removed = new Set();
  for (const e of mergeMarkerEvents(events)) {
    if (e.action === 'remove') removed.add(e.mid);
    else if (e.action === 'add' && !marks.has(e.mid)) marks.set(e.mid, { ...e });
    else if (e.action === 'edit' && marks.has(e.mid) && marks.get(e.mid).id === e.id) {
      Object.assign(marks.get(e.mid), { color: e.color, note: e.note, at: e.at });
    }
  }
  return [...marks.values()].filter(mark => !removed.has(mark.mid));
}

export function createMarkers(store, drive, { demo = false, onChange = () => {}, onError = () => {}, now = Date.now, uuid = () => crypto.randomUUID() } = {}) {
  const state = store.state.markers;
  const scope = () => demo ? 'demo' : store.state.settings.path;
  let running;
  const events = () => mergeMarkerEvents(state.events.filter(entry => entry.path === scope()).map(entry => entry.event),
    state.pending.filter(entry => entry.path === scope()).map(entry => entry.event));
  const list = (id, side) => markersFromEvents(events()).filter(mark => mark.id === id && (!side || mark.side === side));
  function record(action, data) {
    // 手元で見た記録より後にする（端末の時計の小さなずれでも編集を失わない）。
    const time = events().filter(e => e.mid === data.mid).reduce((latest, e) => Math.max(latest, Date.parse(e.at) + 1), Math.max(now(), state.lastAt + 1));
    const event = shapeMarkerEvent({ ...data, action, at: new Date(time + 9 * 3600_000).toISOString().replace('Z', '+09:00') });
    if (!event) return false;
    const entry = { path: scope(), event };
    state.events.push(entry);
    if (!demo) state.pending.push(entry);
    state.lastAt = time;
    if (!store.save()) {
      state.events.pop();
      if (!demo) state.pending.pop();
      onError('端末に保存できなかったため、マーカーの変更を取り消しました。');
      return false;
    }
    onChange();
    return event;
  }
  function add(id, side, selection, color = 'yellow', note = '') {
    return record('add', { mid: uuid(), id, side, ...selection, color, note: cutText(note, NOTE_LIMIT), text: cutText(selection.text, TEXT_LIMIT) });
  }
  function edit(mark, color, note) { return record('edit', { mid: mark.mid, id: mark.id, color, note: cutText(note, NOTE_LIMIT) }); }
  function remove(mark) { return record('remove', { mid: mark.mid, id: mark.id }); }
  async function load(id) {
    if (demo) return;
    const path = scope();
    try {
      const remote = (await drive.markerLog()).filter(e => e.id === id);
      const merged = mergeMarkerEvents(state.events.filter(entry => entry.path === path && entry.event.id === id).map(entry => entry.event), remote);
      const previous = state.events;
      state.events = [...previous.filter(entry => entry.path !== path || entry.event.id !== id), ...merged.map(event => ({ path, event }))];
      store.save();
      onChange();
    } catch { /* 古い Apps Script・通信なしでも、端末の記録と PDF は残す。 */ }
  }
  async function send() {
    onError('');
    while (state.pending.length) {
      const entry = state.pending[0];
      try {
        await drive.appendMarker(entry.event);
        state.pending.shift();
        if (!store.save()) {
          state.pending.unshift(entry);
          throw new Error('送信済みのマーカーを端末に保存できません。次回、送り直します（同じ記録は二重になりません）。');
        }
        onChange();
      } catch (error) {
        onError(error.status === 401 ? 'マーカーは端末に残っています。設定で合言葉を入れ直してください。'
          : 'マーカーは端末に残っています。通信と Apps Script のバージョンを確認して再試行してください。', error);
        break;
      }
    }
  }
  function flush() {
    if (demo || (!state.pending.length && !running)) return Promise.resolve();
    if (!running) running = send().finally(() => { running = null; });
    return running;
  }
  function seedDemo() {
    if (!demo || state.demoSeeded) return;
    const previous = state.events;
    const at = '2026-12-27T10:00:00+09:00';
    state.events = [...previous, ...[
      { mid: 'demo-marker-yellow', color: 'yellow', rects: [[0.0654, 0.5087, 0.4479, 0.0152]], text: 'Sample line 01: Scroll, pinch, and restore this page.', note: '' },
      { mid: 'demo-marker-blue', color: 'blue', rects: [[0.0654, 0.5315, 0.4479, 0.0152]], text: 'Sample line 02: Scroll, pinch, and restore this page.', note: 'この文の書き方を読み返す（架空のメモ）' },
    ].map(mark => ({ path: 'demo', event: shapeMarkerEvent({ ...mark, action: 'add', id: 'demo-translation-long', side: 'translation', page: 1, at }) }))];
    state.demoSeeded = true;
    if (!store.save()) { state.events = previous; state.demoSeeded = false; }
  }
  return { add, edit, remove, list, load, flush, seedDemo, pendingCount: () => demo ? 0 : state.pending.length };
}
