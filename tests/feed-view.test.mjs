import test from 'node:test';
import assert from 'node:assert/strict';
import { renderFeed, renderFeedActions } from '../js/feed-view.mjs';
import { japanDay, normalizeFeed } from '../js/feed.mjs';
import { makeDOM } from './support/dom.mjs';

const all = node => node.children.flatMap(child => [child, ...all(child)]);
const rows = (container, cls) => all(container).filter(node => node.className.split(' ').includes(cls));
function draw(items, today = '2026-10-28', options = {}) {
  const dom = makeDOM();
  const container = dom.$('feed-list');
  renderFeed(dom.document, container, normalizeFeed(items), { today, days: 0, ...options });
  return container;
}
const item = (index, served) => ({ key: String(index), title: `架空 ${index}`, served });

for (const count of [0, 1, 2, 3]) {
  test(`today renders ${count} rows in feed order with the expected labels`, () => {
    const today = '2026-10-28';
    const current = Array.from({ length: count }, (_, index) => item(index, today));
    const container = draw([...current, item('past', '2026-10-27')], today, { waitingOpen: true });
    const todayRows = rows(container, 'feed-today');
    assert.deepEqual(todayRows.map(row => row.descendants('span').find(n => n.className.startsWith('t1')).textContent), current.map(i => i.title));
    const labels = count === 0 ? [] : count === 1 ? [''] : ['行き', '帰り', '3本目'].slice(0, count);
    assert.deepEqual(todayRows.map(row => row.descendants('span').find(n => n.className.includes('feed-label'))?.textContent || ''), labels);
    assert.deepEqual(container.descendants('h2').map(node => node.textContent), count ? ['今日'] : []);
    assert.equal(rows(container, 'feed-waiting-toggle')[0].textContent.startsWith('PDF 待ち 1 本'), true);
    assert.equal(rows(container, 'feed-waiting')[0].descendants('span').find(n => n.className === 't1').textContent, '架空 past');
    assert.ok(todayRows.every(row => row.tagName === 'BUTTON' && row.descendants('button').length === 0), 'the whole row opens; no small buttons inside');
  });
}

test('today is found beyond the first item, rows follow feed order, and pressing a row opens that paper', () => {
  const dom = makeDOM();
  const container = dom.$('feed-list');
  const today = '2026-10-28';
  const current = [item('a', today), item('b', today)].map(i => ({ ...i, ja: '一文目。\n二文目。' }));
  const opened = [];
  const options = { today, days: 0, onOpen: value => opened.push(value.key) };
  renderFeed(dom.document, container, [item('future', '2026-10-29'), ...current], options);
  assert.deepEqual(rows(container, 'feed-today').map(row => row.getAttribute('data-current')), ['a', 'b']);
  assert.equal(rows(container, 'feed-line')[0].textContent, '一文目。', 'the second line is the first sentence only');
  renderFeed(dom.document, container, [...current].reverse(), options);
  assert.deepEqual(rows(container, 'feed-today').map(row => row.getAttribute('data-current')), ['b', 'a']);
  rows(container, 'feed-today')[1].click();
  assert.deepEqual(opened, ['a']);
  renderFeed(dom.document, container, [], options);
  assert.equal(container.hidden, true);
});

test('waiting counts zero through six, hides empty heading, and limits newest rows to five', () => {
  for (const count of [0, 1, 4, 5, 6, 13]) {
    const items = Array.from({ length: count }, (_, index) => item(index, `2026-10-${String(index + 1).padStart(2, '0')}`));
    const closed = draw(items);
    assert.equal(rows(closed, 'feed-waiting').length, 0, 'waiting rows stay folded so today and the list fit the first screen');
    assert.equal(rows(closed, 'feed-waiting-toggle').some(node => node.textContent.startsWith(`PDF 待ち ${count} 本`)), count > 0);
    const container = draw(items, '2026-10-28', { waitingOpen: true });
    const waiting = rows(container, 'feed-waiting');
    assert.equal(waiting.length, Math.min(count, 5));
    assert.deepEqual(waiting.map(row => row.descendants('time')[0].textContent), items.map(i => i.served).reverse().slice(0, 5));
    assert.deepEqual(container.descendants('button').filter(node => node.textContent.startsWith('残り ')).map(node => node.textContent), count > 5 ? [`残り ${count - 5} 本を表示`] : []);
  }
});

test('age appears only beyond seven Japanese calendar days, across midnight and year boundary', () => {
  for (const [time, served, expected] of [
    ['2026-10-28T14:59:59Z', '2026-10-21', ''],
    ['2026-10-28T15:00:00Z', '2026-10-21', '8 日前'],
    ['2026-10-28T15:00:00Z', '2026-10-22', ''],
    ['2026-10-28T15:00:00Z', '2026-10-23', ''],
    ['2027-01-01T00:00:00+09:00', '2026-12-24', '8 日前'],
  ]) {
    const container = draw([item(1, served)], japanDay(Date.parse(time)), { waitingOpen: true });
    const ages = container.descendants('small').filter(node => node.textContent.includes('日前'));
    assert.equal(ages.map(node => node.textContent.trim()).join(''), expected);
    assert.equal(container.descendants('time')[0].textContent, served);
  }
});

test('actions in the reader: acquisition link, file input, skip, and the skipped state with undo', () => {
  const dom = makeDOM();
  const box = dom.$('feed-actions');
  const calls = [];
  const options = { onUpload: () => {}, onSkip: (value, action) => calls.push(action), messages: new Map() };
  const [paper] = normalizeFeed([{ ...item('a', '2026-10-28'), doi: '10.0000/x', pdf_name: 'a.pdf' }]);
  renderFeedActions(dom.document, box, paper, options);
  const link = box.descendants('a')[0];
  assert.equal(link.textContent, 'PDF を取ってくる');
  assert.equal(link.href, 'https://doi.org/10.0000/x');
  assert.match(box.textContent, /学内ネットワーク／VPN で開く/);
  assert.equal(box.descendants('input')[0].accept, 'application/pdf');
  box.descendants('button').find(n => n.textContent === '見送る').click();
  renderFeedActions(dom.document, box, { ...paper, skipped: true }, options);
  assert.match(box.textContent, /見送り済み/);
  assert.equal(box.descendants('input').length, 0);
  box.descendants('button').find(n => n.textContent === '取り消す').click();
  assert.deepEqual(calls, ['skip', 'unskip']);
});
