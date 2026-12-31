import { cutText, NOTE_LIMIT, RECT_LIMIT, TEXT_LIMIT, MARKER_COLORS } from './markers.mjs';

export const SHORT_SELECTION = '選ぶ範囲を短くしてください';
const round = n => Math.round(n * 10000) / 10000;
const clamp = n => Math.max(0, Math.min(1, n));

// 小さな span に分かれた同じ行をまとめる。段と段の間はつながない。
export function normalizeMarkerRects(rects, page) {
  if (!page.width || !page.height) return [];
  const boxes = Array.from(rects).filter(r => r.width > 0 && r.height > 0).map(r => {
    const x = Math.max(page.left, r.left), y = Math.max(page.top, r.top);
    const right = Math.min(page.left + page.width, r.left + r.width);
    const bottom = Math.min(page.top + page.height, r.top + r.height);
    return { x, y, right, bottom };
  }).filter(r => r.right > r.x && r.bottom > r.y).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const r of boxes) {
    const h = r.bottom - r.y;
    const line = lines.find(l => Math.abs(l.y - r.y) <= Math.min(h, l.bottom - l.y) * 0.25
      && Math.abs(l.bottom - r.bottom) <= Math.min(h, l.bottom - l.y) * 0.25
      && r.x <= l.right + h * 0.3 && r.right >= l.x - h * 0.3);
    if (line) { line.x = Math.min(line.x, r.x); line.y = Math.min(line.y, r.y); line.right = Math.max(line.right, r.right); line.bottom = Math.max(line.bottom, r.bottom); }
    else lines.push({ ...r });
  }
  return lines.map(r => [round(clamp((r.x - page.left) / page.width)), round(clamp((r.y - page.top) / page.height)),
    round(clamp((r.right - r.x) / page.width)), round(clamp((r.bottom - r.y) / page.height))]).filter(r => r[2] > 0 && r[3] > 0);
}

export function selectedPages(selection, rows) {
  if (!selection?.rangeCount || selection.isCollapsed) return [];
  const selected = selection.getRangeAt(0);
  const result = [];
  rows.forEach((row, index) => {
    const layer = row.textElement;
    if (!layer || !selected.intersectsNode(layer)) return;
    const range = layer.ownerDocument.createRange();
    range.selectNodeContents(layer);
    if (layer.contains(selected.startContainer)) range.setStart(selected.startContainer, selected.startOffset);
    if (layer.contains(selected.endContainer)) range.setEnd(selected.endContainer, selected.endOffset);
    // 要素全体の矩形を含めず、選ばれた文字ノードだけの矩形を取る。
    const walker = layer.ownerDocument.createTreeWalker(layer, 4);
    const rects = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      const part = layer.ownerDocument.createRange();
      part.selectNodeContents(node);
      if (node === range.startContainer) part.setStart(node, range.startOffset);
      if (node === range.endContainer) part.setEnd(node, range.endOffset);
      if (!part.collapsed) rects.push(...part.getClientRects());
    }
    const normalized = normalizeMarkerRects(rects, row.element.getBoundingClientRect());
    if (normalized.length) result.push({ page: index + 1, rects: normalized, text: cutText(range.toString(), TEXT_LIMIT) });
  });
  return result;
}

export function createMarkerView({ document, window, viewer, markers, scroller, onEditorOpen = () => {} }) {
  const $ = id => document.getElementById(id);
  const bar = $('marker-toolbar'), editor = $('marker-editor');
  let context = null, editing = null, selections = [];
  const listeners = [];
  const listen = (node, type, fn, options) => { node.addEventListener(type, fn, options); listeners.push(() => node.removeEventListener(type, fn, options)); };
  const selection = () => document.getSelection?.();
  const currentMarks = () => context ? markers.list(context.id, context.side) : [];
  function position(node, rect) {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
    const width = viewport?.width || window.innerWidth || 390, height = viewport?.height || window.innerHeight || 844;
    const box = node.getBoundingClientRect();
    node.style.left = `${Math.max(left + 8, Math.min(rect.left, left + width - box.width - 8))}px`;
    node.style.top = `${Math.max(top + 8, Math.min(rect.top + rect.height + 12, top + height - box.height - 8))}px`;
  }
  function selectionChanged() {
    if (editing) return;
    selections = context ? selectedPages(selection(), viewer.rows || []) : [];
    bar.hidden = !selections.length;
    $('marker-message').textContent = selections.some(s => s.rects.length > RECT_LIMIT) ? SHORT_SELECTION : '';
    if (!bar.hidden) position(bar, selection().getRangeAt(0).getBoundingClientRect());
    viewer.schedule();
  }
  function draw() {
    const marks = currentMarks();
    for (const [index, row] of (viewer.rows || []).entries()) {
      if (!row.markerElement) {
        row.markerElement = document.createElement('div');
        row.markerElement.className = 'marker-layer';
        row.element.append(row.markerElement);
        row.element.addEventListener('click', event => {
          if (!context || (selection()?.rangeCount && !selection().isCollapsed)) return;
          const box = row.element.getBoundingClientRect();
          const x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height;
          const mark = currentMarks().find(m => m.page === index + 1 && m.rects.some(([rx, ry, w, h]) => x >= rx && x <= rx + w && y >= ry && y <= ry + h));
          if (mark) openEditor(mark, { left: event.clientX, top: event.clientY, height: 0 });
        });
      }
      row.markerElement.replaceChildren();
      for (const mark of marks.filter(m => m.page === index + 1)) {
        mark.rects.forEach(([x, y, width, height], i) => {
          const box = document.createElement(i === 0 ? 'button' : 'span');
          box.className = `marker-rect marker-${mark.color}`;
          Object.assign(box.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` });
          if (i === 0) {
            box.type = 'button';
            box.setAttribute('aria-label', mark.note ? `付箋: ${mark.note}` : 'マーカーを編集');
            box.addEventListener('click', event => { if (!event.detail) openEditor(mark, box.getBoundingClientRect()); });
            if (mark.note) { const dot = document.createElement('span'); dot.className = 'marker-dot'; dot.textContent = '●'; box.append(dot); }
          }
          row.markerElement.append(box);
        });
      }
    }
  }
  // 色は 3 つの丸で選び、値は隠した select に持つ（閉じるときに読む）。
  function showColor(color) {
    $('marker-color').value = color;
    for (const name of MARKER_COLORS) {
      const swatch = $(`marker-color-${name}`);
      swatch.setAttribute('aria-pressed', String(name === color));
      swatch.classList.toggle('on', name === color);
    }
  }
  function openEditor(mark, rect) {
    if (!closeEditor()) return;
    // 情報のシートの上に重ねない
    onEditorOpen();
    editing = mark;
    bar.hidden = true;
    editor.hidden = false;
    $('marker-note').value = mark.note;
    showColor(mark.color);
    position(editor, rect);
    $('marker-note').focus();
  }
  function closeEditor() {
    if (editing) {
      const note = cutText($('marker-note').value, NOTE_LIMIT), color = $('marker-color').value;
      if ((note !== editing.note || color !== editing.color) && !markers.edit(editing, color, note)) return false;
      editing = null;
      void markers.flush();
    }
    editor.hidden = true;
    return true;
  }
  function add(color, note = false) {
    if (!context) return;
    // ボタンへのフォーカスで選択が消える前に取った範囲を使う。
    if (!selections.length) return;
    if (selections.some(s => s.rects.length > RECT_LIMIT)) { $('marker-message').textContent = SHORT_SELECTION; return; }
    const anchor = bar.getBoundingClientRect();
    const added = selections.map(part => markers.add(context.id, context.side, part, color)).filter(Boolean);
    if (!added.length) return;
    selection()?.removeAllRanges();
    selections = [];
    bar.hidden = true;
    draw();
    if (note) openEditor(added[0], anchor);
    viewer.schedule();
    return markers.flush();
  }
  listen(bar, 'pointerdown', event => event.preventDefault());
  for (const color of MARKER_COLORS) listen($(`marker-${color}`), 'click', () => add(color));
  listen($('marker-sticky'), 'click', () => add('yellow', true));
  for (const color of MARKER_COLORS) listen($(`marker-color-${color}`), 'click', () => showColor(color));
  listen($('marker-note'), 'input', () => { $('marker-note').value = cutText($('marker-note').value, NOTE_LIMIT); });
  listen($('marker-close'), 'click', closeEditor);
  listen($('marker-remove'), 'click', () => {
    if (!editing || !markers.remove(editing)) return;
    editing = null;
    editor.hidden = true;
    draw();
    return markers.flush();
  });
  listen(document, 'pointerdown', event => {
    if (editing && !editor.contains(event.target)) closeEditor();
  });
  listen(document, 'keydown', event => { if (event.key === 'Escape') { closeEditor(); bar.hidden = true; } });
  listen(document, 'selectionchange', selectionChanged);
  listen(scroller, 'scroll', selectionChanged, { passive: true });
  listen(window, 'resize', selectionChanged);
  function setContext(next) {
    closeEditor();
    context = next;
    selection()?.removeAllRanges();
    selections = [];
    bar.hidden = true;
    draw();
  }
  return { draw, setContext, closeEditor, selectionChanged, dispose() { closeEditor(); listeners.forEach(remove => remove()); } };
}
