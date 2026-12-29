import { Node } from './dom.mjs';

// 選択の端・文字ごとの矩形・画面外へのスクロールを再現する、小さな DOM Range。
// PDF の位置と文字は fixture だけから作る（ブラウザも外部通信も使わない）。
export function markerDOM(dom) {
  const { document, window, $ } = dom;
  window.innerWidth = 844; window.innerHeight = 390;
  const root = $('pdf-pages');
  const texts = node => node.nodeType === 3 ? [node] : node.children.flatMap(texts);
  const length = node => texts(node).reduce((sum, t) => sum + t.data.length, 0);
  function extent(node) {
    const all = texts(root), own = texts(node);
    if (!own.length) return [0, 0];
    const first = all.indexOf(own[0]);
    const start = all.slice(0, first).reduce((sum, t) => sum + t.data.length, 0);
    return [start, start + length(node)];
  }
  const offset = (node, n) => extent(node)[0] + (node.nodeType === 3 ? n : node.children.slice(0, n).reduce((sum, child) => sum + length(child), 0));
  class Range {
    constructor() { this.selectNodeContents(root); }
    selectNodeContents(node) { this.startContainer = node; this.startOffset = 0; this.endContainer = node; this.endOffset = node.nodeType === 3 ? node.data.length : node.children.length; }
    setStart(node, n) { this.startContainer = node; this.startOffset = n; }
    setEnd(node, n) { this.endContainer = node; this.endOffset = n; }
    get start() { return offset(this.startContainer, this.startOffset); }
    get end() { return offset(this.endContainer, this.endOffset); }
    get collapsed() { return this.start === this.end; }
    intersectsNode(node) { const [a, b] = extent(node); return this.start < b && this.end > a; }
    toString() { return texts(root).map(t => t.data).join('').slice(this.start, this.end); }
    getClientRects() {
      return texts(root).filter(t => this.intersectsNode(t)).map(t => {
        const [a] = extent(t), box = t.textRect();
        const start = Math.max(0, this.start - a), end = Math.min(t.data.length, this.end - a);
        return { ...box, left: box.left + box.width * start / t.data.length, width: box.width * (end - start) / t.data.length };
      });
    }
    getBoundingClientRect() {
      const rects = this.getClientRects();
      const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top));
      return { left, top, width: Math.max(...rects.map(r => r.left + r.width)) - left, height: Math.max(...rects.map(r => r.top + r.height)) - top };
    }
  }
  document.createRange = () => new Range();
  document.createTextNode = text => { const node = new Node('#text', document); node.nodeType = 3; node.data = text; node._text = text; return node; };
  document.createTreeWalker = node => { const list = texts(node); let i = 0; return { nextNode: () => list[i++] || null }; };
  const selection = {
    range: null,
    get rangeCount() { return this.range ? 1 : 0; },
    get isCollapsed() { return !this.range || this.range.collapsed; },
    getRangeAt: () => selection.range,
    removeAllRanges() { this.range = null; },
  };
  document.getSelection = () => selection;
  async function select(first, firstOffset, last = first, lastOffset = last.data.length) {
    const range = new Range(); range.setStart(first, firstOffset); range.setEnd(last, lastOffset);
    selection.range = range;
    await document.emit('selectionchange');
    return range;
  }
  return { ...dom, selection, select, texts };
}

export function textLibrary({ pages = 5, content = number => [
  { str: `Page ${number} first sentence. `, rect: [40, 100, 230, 14] },
  { str: `Page ${number} second sentence.`, rect: [40, 120, 230, 14] },
], pauseText } = {}) {
  const created = [], cancelled = [], updated = [], rendered = [];
  function viewport(scale) { return { scale, width: 612 * scale, height: 792 * scale, clone: ({ scale: next }) => viewport(next) }; }
  class TextLayer {
    constructor({ textContentSource, container, viewport }) { Object.assign(this, { content: textContentSource, container, viewport }); }
    async render() {
      created.push(this);
      if (pauseText) await pauseText(this);
      if (this.cancelled) throw new Error('cancelled');
      for (const item of this.content.items) {
        const span = this.container.ownerDocument.createElement('span');
        const node = this.container.ownerDocument.createTextNode(item.str);
        node.textRect = () => {
          const page = this.container.parent.getBoundingClientRect();
          const [x, y, w, h] = item.rect;
          return { left: page.left + page.width * x / 612, top: page.top + page.height * y / 792, width: page.width * w / 612, height: page.height * h / 792 };
        };
        span.append(node); this.container.append(span);
      }
    }
    update({ viewport }) { this.viewport = viewport; updated.push(this); }
    cancel() { this.cancelled = true; cancelled.push(this); }
  }
  const doc = { numPages: pages, getPage: async number => ({
    getViewport: ({ scale }) => viewport(scale),
    getTextContent: async () => ({ items: content(number) }),
    render() { rendered.push(number); return { promise: Promise.resolve(), cancel() {} }; }, cleanup() {},
  }) };
  return { TextLayer, getDocument: () => ({ promise: Promise.resolve(doc), destroy: async () => {} }), created, cancelled, updated, rendered };
}
