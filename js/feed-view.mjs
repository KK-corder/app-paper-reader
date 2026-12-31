import { acquisitionURL } from './feed.mjs';

function maker(document) {
  return (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
}

// 今日の論文の行の右の小さな字。1 本の日は付けない。
export function feedLabel(index, count) {
  if (count < 2) return '';
  return ['行き', '帰り'][index] || `${index + 1}本目`;
}

// 「これは何の論文か」の最初の文だけを行に出す（全文は読む画面の要約）。
const firstLine = text => text.split('\n').map(line => line.trim()).find(Boolean) || '';

// 一覧の上の「今日」と「PDF 待ち」。行を押すと読む画面が開き、PDF を入れる・見送るはそこでする。
export function renderFeed(document, container, items, { today, days, onOpen = () => {}, onRow, waitingOpen = false, onToggleOpen, waitingExpanded = false, onToggleWaiting }) {
  const el = maker(document);
  const chev = () => { const node = el('span', '›', 'chev'); node.setAttribute('aria-hidden', 'true'); return node; };
  const row = (cls, action) => {
    const node = el('button', undefined, `cell ${cls}`);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  };
  container.hidden = !items.length;
  container.replaceChildren();
  if (!items.length) return;
  const currentItems = items.filter(item => item.served === today);
  const waiting = items.filter(item => item.served !== today && !item.pdf && !item.skipped);
  if (currentItems.length) container.append(el('h2', '今日', 'sec'));
  const list = el('div', undefined, 'list with-thumb feed-rows');
  for (const [index, current] of currentItems.entries()) {
    const node = row('feed-today', () => onOpen(current));
    node.setAttribute('data-current', current.key);
    const frame = el('span', undefined, 'thumb paper-figure');
    frame.setAttribute('aria-hidden', 'true');
    frame.append(el('span', [...current.title.trim()][0] || '—'));
    const texts = el('span', undefined, 'texts');
    texts.append(el('span', current.title || '—', 't1 feed-title'));
    const skipped = current.skipped && !current.pdf;
    const line = skipped ? '見送り済み' : firstLine(current.ja) || [current.venue, current.year, current.authors].filter(value => value !== '' && value !== null).join(' · ');
    if (line) texts.append(el('span', line, `t2 feed-line${skipped ? '' : ' clamp2'}`));
    node.append(frame, texts);
    const label = feedLabel(index, currentItems.length);
    if (label) node.append(el('span', label, 'val feed-label'));
    node.append(chev());
    list.append(node);
    onRow?.(node, frame, current);
  }
  if (waiting.length) {
    const toggle = row('feed-waiting-toggle', () => onToggleOpen?.());
    toggle.setAttribute('aria-expanded', String(waitingOpen));
    toggle.setAttribute('aria-controls', 'feed-waiting-list');
    const texts = el('span', undefined, 'texts');
    texts.append(el('span', `PDF 待ち ${waiting.length} 本`, 't1'));
    toggle.append(texts, chev());
    list.append(toggle);
  }
  container.append(list);
  if (waitingOpen && waiting.length) {
    const rows = el('div', undefined, 'list feed-waiting-list');
    rows.id = 'feed-waiting-list';
    for (const item of waitingExpanded ? waiting : waiting.slice(0, 5)) {
      const node = row('feed-waiting', () => onOpen(item));
      const texts = el('span', undefined, 'texts');
      texts.append(el('span', item.title || '—', 't1'));
      const when = el('span', undefined, 't2');
      when.append(el('time', item.served));
      const age = (Date.parse(today) - Date.parse(item.served)) / 86400_000;
      if (age > 7) when.append(el('small', ` ${age} 日前`));
      texts.append(when);
      node.append(texts, chev());
      rows.append(node);
    }
    if (waiting.length > 5) {
      const more = row('cell-btn feed-more', () => onToggleWaiting?.());
      more.textContent = waitingExpanded ? 'たたむ' : `残り ${waiting.length - 5} 本を表示`;
      more.setAttribute('aria-expanded', String(waitingExpanded));
      rows.append(more);
    }
    container.append(rows);
  }
  container.append(el('p', `この 7 日で PDF を入れた日 ${days}/7`, 'footnote feed-days'));
}

// 読む画面の PDF の場所に出す、PDF がまだない今日の論文の操作（取ってくる・入れる・見送る）。
export function renderFeedActions(document, container, item, { onUpload, onSkip, clipboard, messages = new Map(), busy = false }) {
  const el = maker(document);
  const button = (label, action, cls = 'cell cell-btn') => {
    const node = el('button', label, cls);
    node.type = 'button';
    node.disabled = busy;
    node.addEventListener('click', action);
    return node;
  };
  container.replaceChildren();
  const list = el('div', undefined, 'list');
  if (item.skipped && !item.pdf) {
    container.append(el('h2', '見送り済み', 'feed-actions-title'));
    list.append(button('取り消す', () => onSkip(item, 'unskip')));
    container.append(list);
    return;
  }
  container.append(el('h2', 'PDF がまだありません', 'feed-actions-title'));
  const url = acquisitionURL(item, document.baseURI);
  if (url) {
    const link = el('a', 'PDF を取ってくる', 'cell cell-btn external');
    link.href = url; link.target = '_blank'; link.rel = 'noopener';
    list.append(link);
  }
  let input;
  if (item.pdf_name) {
    input = el('input');
    input.type = 'file'; input.accept = 'application/pdf'; input.hidden = true;
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) await onUpload(item, file);
    });
    list.append(button('PDF を入れる', () => input.click()));
  }
  list.append(button('見送る', () => onSkip(item, 'skip')));
  container.append(list);
  if (input) container.append(input);
  if (url && !item.oa_pdf) container.append(el('p', '学内ネットワーク／VPN で開く', 'footnote'));
  const status = messages.get(item.key);
  if (status) {
    const message = el('p', status.text, 'footnote feed-message');
    message.setAttribute('role', 'status');
    container.append(message);
    if (status.copyName) {
      container.append(button('PDF の名前をコピー', async () => {
        try { await clipboard.writeText(status.copyName); message.textContent = status.text + '（コピーしました）'; }
        catch { message.textContent = status.text + '（コピーできませんでした。名前を選択してコピーしてください）'; }
      }, 'link-btn feed-copy'));
    }
  }
}
