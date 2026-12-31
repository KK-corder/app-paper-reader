import { APPS_SCRIPT_URL } from '../config.js';
import { clamp, errorMessage, normalizeLibrary, normalizeFilters, normalizeSort, selectPapers, tagCounts } from './core.mjs';
import { createStore } from './storage.mjs';
import { Drive, KEY_MESSAGE } from './drive.mjs';
import { createReading } from './reading.mjs';
import { createComments, COMMENT_LIMIT, commentLength } from './comments.mjs';
import { createFeed, demoFeedDates, feedPaper, japanDay, manualUploadMessage, validatePdf } from './feed.mjs';
import { renderFeed, renderFeedActions } from './feed-view.mjs';
import { createFigureLoader, observeFigures } from './figures.mjs';
import { createMarkers } from './markers.mjs';
import { createMarkerView } from './marker-view.mjs';
import { PdfViewer } from './pdf-viewer.mjs';

export function element(document, tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function renderPaperRow(document, paper, noPdf, hasTranslation = false) {
  const el = (tag, text, cls) => element(document, tag, text, cls);
  const row = el('button', undefined, 'cell paper-row');
  row.type = 'button';
  row.setAttribute('data-paper-id', paper.id);
  const frame = el('span', undefined, 'thumb paper-figure');
  frame.setAttribute('aria-hidden', 'true');
  frame.append(el('span', [...paper.title_jp.trim()][0] || '図なし'));
  const text = el('span', undefined, 'texts paper-text');
  const heading = el('span', undefined, 'paper-heading');
  heading.append(el('span', paper.title_jp || paper.title || '—', 't1 paper-title'));
  // 札は対応が要る・選ぶ手がかりになる例外だけ（PDF なし・訳あり）。未読は札にしない。
  const status = el('span', undefined, 'paper-status');
  if (noPdf) status.append(el('span', 'PDF なし', 'badge no-pdf'));
  if (hasTranslation) status.append(el('span', '訳あり', 'badge has-translation'));
  if (status.children.length) heading.append(status);
  text.append(heading);
  if (paper.title_jp && paper.title) text.append(el('span', paper.title, 't2 paper-title-en'));
  const meta = el('span', undefined, 't2 paper-authors');
  if (paper.importance) meta.append(el('span', paper.importance, 'stars'));
  if (paper.read_status && paper.read_status !== '未読') meta.append(el('span', paper.read_status, 'read-state'));
  if (paper.authors) meta.append(el('span', paper.authors));
  if (meta.children.length) text.append(meta);
  if (paper.comment) {
    const comment = el('span', undefined, 't2 paper-comment');
    comment.append(el('small', 'コメント'), el('span', paper.comment));
    text.append(comment);
  }
  const chev = el('span', '›', 'chev');
  chev.setAttribute('aria-hidden', 'true');
  row.append(frame, text, chev);
  return { row, frame };
}

// 読み込み中の仮の行（出てくる行と同じ形）
export function skeletonRows(document, count, cls = 'paper-row') {
  return Array.from({ length: count }, () => {
    const row = element(document, 'div', undefined, `cell ${cls} skel-row`);
    row.setAttribute('aria-hidden', 'true');
    const text = element(document, 'span', undefined, 'texts');
    text.append(element(document, 'span', undefined, 'skel t1'), element(document, 'span', undefined, 'skel t2'));
    row.append(element(document, 'span', undefined, 'thumb paper-figure skel'), text);
    return row;
  });
}

export function shortTime(value) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return value || '—';
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function renderInformation(document, paper, summary, details, clipboard) {
  const el = (tag, text, cls) => element(document, tag, text, cls);
  summary.replaceChildren();
  details.replaceChildren();
  if (!paper.summary.length) summary.append(el('p', '要約なし'));
  for (const section of paper.summary) {
    const block = el('section', undefined, 'summary-section');
    block.append(el('h2', section.heading), el('p', section.text));
    summary.append(block);
  }
  const dl = el('dl');
  let readStatusNode;
  const fields = paper.feedKey ? [['題', paper.title], ['著者', paper.authors], ['掲載先', paper.venue], ['年', paper.year], ['DOI', paper.doi]].filter(([, value]) => value !== '' && value !== null) : [['題', paper.title], ['和題', paper.title_jp], ['著者', paper.authors], ['年', paper.year], ['会場', paper.venue], ['Type', paper.type], ['DOI', paper.doi], ['タグ', paper.tags.join('・')], ['Importance', paper.importance], ['Read Status', paper.read_status]];
  for (const [name, value] of fields) {
    const dd = el('dd');
    if (name === 'DOI' && value) {
      const link = el('a', value);
      link.href = `https://doi.org/${encodeURI(value).replace(/[?#]/g, encodeURIComponent)}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      dd.append(link);
    } else dd.textContent = value === null || value === '' ? '—' : String(value);
    if (name === 'Read Status') readStatusNode = dd;
    dl.append(el('dt', name), dd);
  }
  if (paper.feedKey) { details.append(dl); return; }
  dl.append(el('dt', 'BibTeX'));
  const bibtex = el('dd');
  bibtex.append(el('pre', paper.bibtex || '—'));
  const copy = el('button', 'BibTeX をコピー', 'link-btn copy-btn');
  copy.type = 'button';
  copy.disabled = !paper.bibtex;
  const message = el('span', '', 'copy-message');
  message.setAttribute('role', 'status');
  copy.addEventListener('click', async () => {
    try { await clipboard.writeText(paper.bibtex); message.textContent = 'コピーしました'; }
    catch { message.textContent = 'コピーできませんでした。本文を選択してコピーしてください。'; }
  });
  bibtex.append(copy, message);
  dl.append(bibtex);
  details.append(dl);
  return readStatusNode;
}

// 合言葉つきのリンク（#key=…）を 1 回開くと、合言葉を端末に保存し、URL から消す（履歴にも残さない）
export function takeKey(location, history, store) {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (!params.has('key')) return false;
  // 合言葉だけはフォームの空白変換をせず、URL に直接入れた + を保つ。
  const key = new URLSearchParams(location.hash.replace(/^#/, '').replace(/\+/g, '%2B')).get('key').trim();
  history.replaceState(null, '', location.pathname + location.search);
  if (!key) return false;
  store.state.key = key;
  store.save();
  return true;
}

export function snapshotLabel(at) {
  return `${shortTime(at)} の内容`;
}

export async function startApp({ window, document, fetcher = fetch, Viewer = PdfViewer, scriptUrl = APPS_SCRIPT_URL }) {
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => element(document, tag, text, cls);
  const demo = new URLSearchParams(window.location.search).get('demo') === '1';
  // 知らせは画面の下に数秒だけ出す（ui.js の toast と同じ動き）。残す必要がある状態は上の帯（banner）
  let toastTimer;
  const notify = message => {
    $('notice').textContent = message;
    $('notice').classList.toggle('show', !!message);
    clearTimeout(toastTimer);
    if (!message) return;
    toastTimer = setTimeout(() => $('notice').classList.toggle('show', false), Math.min(9000, 2800 + message.length * 60));
    toastTimer?.unref?.();
  };
  const keyBanner = visible => { $('key-banner').hidden = !visible; bannerUI(); };
  function bannerUI() {
    const failing = [readingError, feedError, commentError, markerError].some(Boolean);
    $('sync-banner').hidden = demo || !failing || !$('key-banner').hidden;
  }
  let storage;
  try { storage = window.localStorage; } catch { storage = { getItem: () => null, setItem: () => { throw new Error(); } }; }
  const store = createStore(storage, notify);
  let view = 'start';
  let previousView = 'start';
  let library = { papers: [], feed: [], generated: '' };
  let activePaper = null;
  let readStatusNode;
  let epoch = 0;
  let listingController;
  let pdfController;
  let translationController;
  let activeSide = 'original';
  let translationSource = null;
  let readingError = '';
  let commentError = '';
  let feedError = '';
  let markerError = '';
  let markerView;
  let uploading = false;
  let waitingExpanded = false;
  let waitingOpen = false;
  let filtersOpen = false;
  let activeFeedKey = null;
  let listScrollTop = 0;
  const feedMessages = new Map();
  const demoPdfs = new Map();
  const pdfAvailability = new Map();
  const translationAvailability = new Map();
  const pageKey = id => `${demo ? 'demo:' : ''}${id}`;

  function show(name) {
    if (view === 'list') listScrollTop = $('library-scroll').scrollTop;
    if (view === 'reader' && name !== 'reader') markerView?.closeEditor();
    view = name;
    for (const candidate of ['start', 'list', 'reader', 'settings']) $(`${candidate}-view`).hidden = candidate !== name;
    if (name === 'reader') viewer.schedule();
    if (name === 'list') $('library-scroll').scrollTop = listScrollTop;
    else figures.disconnect();
    drawFeedActions();
  }
  const pdfLoading = on => $('pdf-panel').classList.toggle('loading', on);
  function startUI(message) { $('start-message').textContent = message; }
  // 合言葉がない・違うと言われた。控え・表示中の論文はそのまま残す
  function keyProblem() {
    if (demo) return;
    keyBanner(true);
    if (view === 'settings') settingsUI();
  }
  const drive = new Drive(store, { url: scriptUrl, onBadKey: keyProblem, fetcher });
  // 訳の失敗は、原文の接続表示や PDF の有無に波及させない。
  const translationDrive = new Drive(store, { url: scriptUrl, fetcher });
  const figureLoader = createFigureLoader(async (figure, signal) => {
    if (!demo) return drive.figureBlob(figure, signal);
    const response = await fetcher(new URL(`../demo/figures/${encodeURIComponent(figure.name)}`, import.meta.url), { cache: 'no-store', signal });
    if (!response.ok) throw new Error('図を読み込めませんでした。');
    return response.blob();
  });
  const figures = observeFigures({ Observer: window.IntersectionObserver, root: $('library-scroll'), loader: figureLoader, document });
  const reading = createReading(store, drive, { demo,
    onChange: () => { drawList(); if (activePaper) drawReading(); readingUI(); },
    onError: (message, error) => {
      if (!message && $('notice').textContent === readingError) notify('');
      readingError = message;
      readingUI();
      if (message) notify(message);
      if (error?.status === 401) keyBanner(true);
    },
  });

  const feed = createFeed(store, drive, { demo,
    onChange: () => { drawFeed(); readingUI(); },
    onError: (message, error) => {
      if (!message && $('notice').textContent === feedError) notify('');
      feedError = message;
      readingUI();
      if (message) notify(message);
      if (error?.status === 401) keyBanner(true);
    },
  });
  const comments = createComments(store, drive, { demo,
    onChange: () => { drawList(); readingUI(); },
    onError: (message, error) => {
      if (!message && $('notice').textContent === commentError) notify('');
      commentError = message;
      readingUI();
      if (message) notify(message);
      if (error?.status === 401) keyBanner(true);
    },
  });
  const markers = createMarkers(store, drive, { demo,
    onChange: () => { markerView?.draw(); readingUI(); },
    onError: (message, error) => {
      if (!message && $('notice').textContent === markerError) notify('');
      markerError = message;
      readingUI();
      if (message) notify(message);
      if (error?.status === 401) keyProblem();
    },
  });
  markers.seedDemo();
  const flushRecords = () => Promise.all([reading.flush(), feed.flush(), comments.flush(), markers.flush()]);

  function drawFeed() {
    renderFeed(document, $('feed-list'), (library.feed || []).map(item => feed.item(item, library.generated)), {
      today: japanDay(), days: feed.days(), onOpen: openFeed,
      onRow: (row, frame, item) => {
        const figure = library.papers.find(paper => paper.id === item.notion_id)?.figure;
        if (view === 'list' && figure) figures.observe(row, frame, figure);
      },
      waitingOpen, onToggleOpen: () => { waitingOpen = !waitingOpen; waitingExpanded = false; drawFeed(); },
      waitingExpanded, onToggleWaiting: () => { waitingExpanded = !waitingExpanded; drawFeed(); },
    });
    drawFeedActions();
  }
  function activeFeedItem() {
    const source = activeFeedKey && (library.feed || []).find(row => row.key === activeFeedKey);
    return source ? feed.item(source, library.generated) : null;
  }
  // PDF がまだない今日の論文は、PDF の場所に「取ってくる・入れる・見送る」を出す
  function drawFeedActions() {
    const item = view === 'reader' && activePaper && !activePaper.pdf ? activeFeedItem() : null;
    const show = !!item && !item.pdf;
    $('feed-actions').hidden = !show;
    if (!show) { $('feed-actions').replaceChildren(); return; }
    $('pdf-status').hidden = true;
    renderFeedActions(document, $('feed-actions'), item, {
      onUpload: uploadFeed,
      onSkip: (target, action) => { if (!uploading && feed.record(target.key, action)) return feed.flush(); },
      clipboard: window.navigator.clipboard, messages: feedMessages, busy: uploading,
    });
  }
  async function openFeed(item) {
    const source = library.feed.find(row => row.key === item.key) || item;
    const current = feed.item(source, library.generated);
    const registered = library.papers.find(paper => paper.id === current.notion_id);
    if (registered && current.pdf?.drive_id && current.pdf.drive_id !== registered.pdf?.drive_id) pdfAvailability.delete(registered.id);
    return openPaper(registered ? withFeedSummary(registered, current, current.pdf || registered.pdf) : feedPaper(current), current.key);
  }
  // 一覧にある論文を今日の行から開くときも、今日の論文の「これは何の論文か」「あなたにとっての意味」「アブストラクト」を見せる
  // （行にはもう出していないので、開いた先から消さないため。一覧の要約と同じ見出しは重ねない）
  function withFeedSummary(registered, item, pdf) {
    const have = new Set(registered.summary.map(section => section.heading));
    const extra = feedPaper(item).summary.filter(section => !have.has(section.heading));
    return { ...registered, pdf, summary: [...extra, ...registered.summary] };
  }
  async function uploadFeed(item, file) {
    if (uploading) return;
    uploading = true;
    $('reload').disabled = true;
    feedMessages.set(item.key, { text: 'アップロード中…' });
    drawFeed();
    let uploaded;
    try {
      if (demo) {
        await validatePdf(file);
        uploaded = { name: item.pdf_name, drive_id: `demo:${item.key}` };
        const previous = demoPdfs.get(item.key);
        if (previous) URL.revokeObjectURL(previous);
        demoPdfs.set(item.key, URL.createObjectURL(file));
      } else uploaded = await drive.putFeedPdf(item, file);
    } catch (error) {
      // 大きすぎる PDF などは、本人がドライブの survey へ手で移す
      const manual = [403, 404, 413].includes(error.status);
      const text = manual ? manualUploadMessage(item.pdf_name)
        : error.message === 'PDF ではないようです' ? error.message : 'アップロードできませんでした';
      feedMessages.set(item.key, { text, ...(manual ? { copyName: item.pdf_name } : {}) });
      if (error.status === 401) notify(`${text}。${KEY_MESSAGE}`);
    } finally {
      uploading = false;
      $('reload').disabled = false;
    }
    if (uploaded) {
      feedMessages.delete(item.key);
      const recorded = feed.record(item.key, 'pdf', uploaded);
      const registered = library.papers.find(paper => paper.id === item.notion_id);
      const paper = registered ? withFeedSummary(registered, item, uploaded) : feedPaper({ ...item, pdf: uploaded });
      pdfAvailability.delete(paper.id);
      const sending = recorded ? feed.flush() : Promise.resolve();
      await openPaper(paper, item.key);
      await sending;
    }
    drawFeed();
  }

  function readingUI() {
    bannerUI();
    const count = reading.pendingCount() + feed.pendingCount() + comments.pendingCount();
    $('reading-pending').textContent = count ? `未送信の記録: ${count} 件` : '';
    $('marker-pending').textContent = markers.pendingCount() ? `未送信のマーカー: ${markers.pendingCount()} 件` : '';
    $('reading-error').textContent = [readingError, feedError, commentError, markerError].filter(Boolean).join('\n');
  }
  function drawReading() {
    $('read-toggle').hidden = !!activePaper.feedKey;
    if (activePaper.feedKey) return;
    const paper = reading.paper(activePaper, library.generated);
    $('read-toggle').textContent = paper.read_status === '読了' ? '未読に戻す' : '読了にする';
    if (readStatusNode) readStatusNode.textContent = paper.read_status || '—';
  }
  const viewer = new Viewer($('pdf-scroll'), $('pdf-pages'), {
    onPage: (page, total) => {
      $('page-counter').textContent = `${page} / ${total}`;
      $('zoom-label').textContent = `${Math.round(viewer.zoom * 100)}%`;
      if (activePaper) {
        const key = pageKey(activePaper.id);
        if (activeSide === 'original') store.setPage(key, page);
        store.setSide(key, activeSide, page);
      }
    },
    onProgress: progress => {
      $('pdf-status').hidden = false;
      $('pdf-status').textContent = progress.retry ? '分割読み込みができないため、PDF 全体を読み直しています…' : `PDF を読み込み中… ${progress.total ? `${Math.min(100, Math.round(progress.loaded / progress.total * 100))}%` : progress.loaded ? `${(progress.loaded / 1048576).toFixed(1)} MB` : ''}`;
    },
    onReady: () => { $('pdf-status').hidden = true; pdfLoading(false); },
    onLayout: () => markerView?.draw(),
    onError: error => {
      if (activeSide === 'translation') return translationFailed();
      pdfLoading(false);
      if (error.status === 401) keyProblem();
      if (error.status === 404 && activePaper) { pdfAvailability.set(activePaper.id, null); drawList(); }
      $('pdf-status').textContent = error.status === 404 ? 'PDF なし（見つかりません）' : errorMessage(error);
      $('pdf-status').hidden = false;
    },
    fetcher,
  });

  markerView = createMarkerView({ document, window, viewer, markers, scroller: $('pdf-scroll'), onEditorOpen: () => setSheet(false) });

  const statusButtons = new Map();
  const tagButtons = new Map();
  for (const [status, label] of [['all', 'すべて'], ['unread', '未読'], ['read', '読了']]) {
    const button = el('button', label, 'seg-item');
    button.type = 'button';
    button.addEventListener('click', () => {
      store.state.filters.status = status;
      store.save();
      drawList();
    });
    statusButtons.set(status, button);
    $('status-filters').append(button);
  }
  function rebuildTags() {
    const counts = tagCounts(library.papers);
    const filters = normalizeFilters(store.state.filters, new Set(counts.map(item => item.tag)));
    if (filters.tags.length !== store.state.filters.tags.length) {
      store.state.filters = filters;
      store.save();
    }
    tagButtons.clear();
    $('tag-filters').replaceChildren();
    for (const { tag, count } of counts) {
      const button = el('button', tag + ' ' + count, 'chip small');
      button.type = 'button';
      button.addEventListener('click', () => {
        const tags = store.state.filters.tags;
        store.state.filters.tags = tags.includes(tag) ? tags.filter(value => value !== tag) : [...tags, tag];
        store.save();
        drawList();
      });
      tagButtons.set(tag, button);
      $('tag-filters').append(button);
    }
  }

  function drawList() {
    const scrollTop = view === 'list' ? $('library-scroll').scrollTop : listScrollTop;
    figures.disconnect();
    drawFeed();
    const filters = store.state.filters;
    for (const [status, button] of statusButtons) { button.setAttribute('aria-pressed', String(filters.status === status)); button.classList.toggle('on', filters.status === status); }
    for (const [tag, button] of tagButtons) { button.setAttribute('aria-pressed', String(filters.tags.includes(tag))); button.classList.toggle('on', filters.tags.includes(tag)); }
    $('more-filters').textContent = filters.tags.length ? `タグ ${filters.tags.length}・並び` : 'タグ・並び';
    $('more-filters').setAttribute('aria-expanded', String(filtersOpen));
    $('filter-more').hidden = !filtersOpen;
    $('clear-filters').hidden = !($('filter').value.trim() || filters.status !== 'all' || filters.tags.length);
    $('sort').value = store.state.sort;
    const papers = selectPapers(library.papers.map(paper => comments.paper(reading.paper(paper, library.generated), library.generated)), $('filter').value, filters, store.state.sort);
    $('paper-list').replaceChildren();
    $('paper-list').classList.toggle('loading', false);
    $('count').textContent = `${papers.length} 本 / ${library.papers.length} 本`;
    $('generated').textContent = library.generated ? `書き出し ${shortTime(library.generated)}` : '';
    if (!papers.length) $('paper-list').append(el('p', '該当する論文はありません。', 'cell empty-row'));
    for (const paper of papers) {
      const { row, frame } = renderPaperRow(document, paper, !paper.pdf || pdfAvailability.get(paper.id) === null, translationAvailability.get(paper.id));
      row.addEventListener('click', () => openPaper(library.papers.find(item => item.id === paper.id)));
      $('paper-list').append(row);
      if (view === 'list') figures.observe(row, frame, paper.figure);
    }
    if (view === 'list') $('library-scroll').scrollTop = scrollTop;
  }

  async function resolvePdf(paper, signal) {
    if (!paper.pdf) return null;
    if (pdfAvailability.has(paper.id)) return pdfAvailability.get(paper.id);
    let source;
    if (demo) {
      const demoKey = paper.pdf.drive_id?.startsWith('demo:') ? paper.pdf.drive_id.slice(5) : paper.feedKey;
      if (demoPdfs.has(demoKey)) return demoPdfs.get(demoKey);
      const url = new URL(`../demo/${encodeURIComponent(paper.pdf.drive_id?.startsWith('demo:') ? 'reader-demo.pdf' : paper.pdf.name)}`, import.meta.url).href;
      const response = await fetcher(url, { method: 'HEAD', cache: 'no-store', signal });
      if (!response.ok && response.status !== 404) throw new Error(`PDF の確認に失敗しました（${response.status}）。`);
      source = response.ok ? url : null;
    } else source = await drive.pdfId(paper, signal);
    if (!signal.aborted) pdfAvailability.set(paper.id, source);
    return source;
  }

  function applyLibrary(data, events, at = 0) {
    library = normalizeLibrary(data);
    rebuildTags();
    if (events) feed.mergeRemote(events, store.state.settings.path);
    pdfAvailability.clear();
    $('snapshot-age').textContent = at ? snapshotLabel(at) : '';
    $('snapshot-age').hidden = !at;
    drawList();
  }

  async function loadList() {
    if (uploading) return;
    listingController?.abort();
    listingController = new AbortController();
    const { signal } = listingController;
    if (!demo && !drive.configured()) { startUI('設定の途中です'); show('start'); return; }
    if (!demo && !store.state.key) { keyProblem(); startUI(KEY_MESSAGE); show('start'); return; }
    show('list');
    $('reload').disabled = true;
    // 前回の中身の控えを、通信の前に出す
    const snapshot = !demo && !library.papers.length && !library.generated ? store.state.snapshot : null;
    if (snapshot) {
      try { applyLibrary(snapshot.library, snapshot.feedLog, snapshot.at); } catch { library = { papers: [], feed: [], generated: '' }; }
    }
    $('list-message').textContent = library.papers.length ? '新しい内容を確認中…' : '';
    if (!library.papers.length) {
      $('feed-list').hidden = false;
      const today = element(document, 'div', undefined, 'list with-thumb feed-rows loading');
      today.append(...skeletonRows(document, 2, 'feed-today'));
      $('feed-list').replaceChildren(element(document, 'h2', '今日', 'sec'), today);
      $('paper-list').classList.toggle('loading', true);
      $('paper-list').replaceChildren(...skeletonRows(document, 6));
    }
    try {
      let data;
      let events = null;
      let feedLogError = '';
      if (demo) {
        const response = await fetcher(new URL('../demo/papers.json', import.meta.url), { cache: 'no-store', signal });
        if (!response.ok) throw new Error('デモの一覧を読めません。');
        data = demoFeedDates(await response.json());
      } else {
        [data, events] = await Promise.all([
          drive.library(signal),
          drive.feedLog(signal).catch(error => {
            if (error?.status === 401 || error?.name === 'AbortError') throw error;
            feedLogError = 'PDF を入れた日の記録を読み込めませんでした。通信が戻ったら再読み込みしてください。';
            return null;
          }),
        ]);
      }
      if (signal.aborted) return;
      applyLibrary(data, events);
      if (!demo) {
        keyBanner(false);
        store.saveSnapshot(data, events ?? store.state.snapshot?.feedLog ?? []);
      }
      $('list-message').textContent = '';
      // Bound requests while checking name-only PDFs in a library with many entries.
      let index = 0;
      const check = async () => {
        while (index < library.papers.length && !signal.aborted) {
          const paper = library.papers[index++];
          await resolvePdf(paper, signal).catch(error => { if (error?.status === 401) throw error; });
          if (!signal.aborted) drawList();
        }
      };
      await Promise.all([check(), check(), check()]);
      if (!signal.aborted) $('list-message').textContent = feedLogError;
    } catch (error) {
      if (!signal.aborted) {
        if (error.status === 401) keyProblem();
        $('list-message').textContent = errorMessage(error);
        if ($('paper-list').classList.contains('loading')) drawList();
      }
    } finally { if (!signal.aborted) $('reload').disabled = false; }
  }

  function setTab(tab) {
    if (tab === 'comment' && activePaper?.feedKey) return;
    for (const name of ['summary', 'details', 'comment']) {
      $(`${name}-tab`).setAttribute('aria-pressed', String(name === tab));
      $(`${name}-tab`).classList.toggle('on', name === tab);
      $(`${name}-content`).hidden = name !== tab;
    }
  }
  function commentUI() {
    const length = commentLength($('comment-editor').value);
    $('comment-count').textContent = length > COMMENT_LIMIT ? `${length} 字 / 1000 字までです。短くしてから保存してください。` : `${length} / 1000 字`;
    $('comment-save').disabled = !activePaper || !!activePaper.feedKey || length > COMMENT_LIMIT
      || $('comment-editor').value === (comments.paper(activePaper, library.generated).comment || '');
  }
  function setSheet(open) {
    // マーカーのメモの編集をシートの下に残さない
    if (open) markerView?.closeEditor();
    $('reader-layout').classList.toggle('sheet-open', open);
    $('sheet-toggle').setAttribute('aria-expanded', String(open));
    $('sheet-toggle').setAttribute('aria-label', open ? '情報を閉じる' : '情報を開く');
  }
  function setWidth(value) {
    store.state.panelWidth = clamp(value, 25, 75);
    $('reader-layout').style.setProperty('--pdf-width', `${store.state.panelWidth}%`);
    $('splitter').setAttribute('aria-valuenow', String(Math.round(store.state.panelWidth)));
  }

  async function openPaper(paper, feedKey = paper.feedKey || null) {
    const request = ++epoch;
    activeFeedKey = feedKey;
    pdfController?.abort();
    translationController?.abort();
    translationController = new AbortController();
    const { signal } = translationController;
    markerView.setContext(null);
    activePaper = paper;
    // 印の取得は PDF を待たせない。失敗時も端末の印を残す。
    if (library.papers.some(item => item.id === paper.id)) void markers.load(paper.id);
    activeSide = 'original';
    translationSource = null;
    $('pdf-language').hidden = true;
    $('translation-message').hidden = true;
    const preferredSide = store.side(pageKey(paper.id));
    $('comment-tab').hidden = !!paper.feedKey;
    $('comment-editor').value = paper.feedKey ? '' : comments.paper(paper, library.generated).comment || '';
    $('comment-content').scrollTop = 0;
    commentUI();
    viewer.close();
    show('reader');
    setSheet(false);
    setTab('summary');
    setWidth(store.state.panelWidth);
    $('reader-title').textContent = paper.title || '—';
    $('page-counter').textContent = '— / —';
    $('zoom-label').textContent = '100%';
    readStatusNode = renderInformation(document, reading.paper(paper, library.generated), $('summary-content'), $('details-content'), window.navigator.clipboard);
    drawReading();
    $('summary-content').scrollTop = 0;
    $('details-content').scrollTop = 0;
    if (demo && paper.feedKey && paper.pdf?.drive_id?.startsWith('demo:') && !demoPdfs.has(paper.feedKey)) {
      notify('デモでは選んだ PDF 本体は保存しません。再読み込み後は同梱の架空 PDF を表示します。');
    }
    // 原文の表示を待たせず、訳は論文を開くたびに名前で探し直す。
    await Promise.all([openSide('original'), (async () => {
      let source = null;
      try {
        const name = paper.pdf?.name?.replace(/\.pdf$/i, '.ja.pdf');
        if (name && /\.pdf$/i.test(paper.pdf.name)) {
          if (demo) {
            const url = new URL(`../demo/${encodeURIComponent(name)}`, import.meta.url).href;
            const response = await fetcher(url, { method: 'HEAD', cache: 'no-store', signal });
            source = response.ok ? url : null;
          } else source = await translationDrive.pdfId({ pdf: { name } }, signal);
        }
      } catch { /* 訳を探せなくても原文はそのまま読める。 */ }
      if (request !== epoch || signal.aborted) return;
      translationSource = source;
      translationAvailability.set(paper.id, Boolean(source));
      $('pdf-language').hidden = !source;
      drawList();
      if (source && preferredSide === 'translation') await openSide('translation');
    })()]);
  }

  function translationFailed() {
    $('translation-message').textContent = '訳を開けませんでした';
    $('translation-message').hidden = false;
    return openSide('original', true);
  }

  async function openSide(side, keepMessage = false) {
    if (!activePaper || (side === 'translation' && !translationSource)) return;
    pdfController?.abort();
    pdfController = new AbortController();
    const { signal } = pdfController;
    const paper = activePaper;
    const request = epoch;
    const key = pageKey(paper.id);
    const page = side === 'translation' ? store.translationPage(key) ?? store.page(key) : store.page(key);
    markerView.setContext(null);
    viewer.close();
    activeSide = side;
    markerView.setContext(library.papers.some(item => item.id === paper.id) ? { id: paper.id, side } : null);
    $('pdf-original').setAttribute('aria-pressed', String(side === 'original'));
    $('pdf-translation').setAttribute('aria-pressed', String(side === 'translation'));
    $('pdf-original').classList.toggle('on', side === 'original');
    $('pdf-translation').classList.toggle('on', side === 'translation');
    if (!keepMessage) $('translation-message').hidden = true;
    $('page-counter').textContent = '— / —';
    $('zoom-label').textContent = '100%';
    $('pdf-status').textContent = 'PDF を読み込み中…';
    $('pdf-status').hidden = false;
    pdfLoading(true);
    try {
      const id = side === 'translation' ? translationSource : await resolvePdf(paper, signal);
      if (request !== epoch || signal.aborted) return;
      if (!id) { pdfLoading(false); $('pdf-status').textContent = 'PDF なし'; drawFeedActions(); return; }
      const source = demo ? { url: id } : (side === 'translation' ? translationDrive : drive).pdfSource(id);
      await viewer.open(source, page);
    } catch (error) {
      if (request === epoch && !signal.aborted) {
        if (side === 'translation') return translationFailed();
        pdfLoading(false);
        $('pdf-status').textContent = errorMessage(error); $('pdf-status').hidden = false;
      }
    }
  }

  function settingsUI() {
    readingUI();
    $('connection-state').textContent = demo ? 'デモ（通信なし）' : !drive.configured() ? '設定の途中です'
      : !store.state.key ? `合言葉がまだありません。${KEY_MESSAGE}` : 'Google ドライブの survey につながる設定です（合言葉は保存済み）';
  }

  function openSettings() {
    if (view !== 'settings') previousView = view;
    settingsUI();
    $('settings-message').textContent = '';
    show('settings');
  }

  $('key-banner').addEventListener('click', () => {
    openSettings();
    $('key-input').focus();
  });
  $('sync-banner').addEventListener('click', openSettings);
  $('more-filters').addEventListener('click', () => { filtersOpen = !filtersOpen; drawList(); });
  $('key-save').addEventListener('click', async () => {
    if (demo) return;
    const key = $('key-input').value.trim();
    if (!key) { $('settings-message').textContent = '合言葉を貼ってください'; return; }
    store.state.key = key;
    if (!store.save()) return;
    $('key-input').value = '';
    $('settings-message').textContent = '合言葉を保存しました';
    notify('合言葉を保存しました');
    settingsUI();
    await loadList();
    await flushRecords();
  });

  $('filter').addEventListener('input', drawList);
  $('sort').addEventListener('change', () => {
    store.state.sort = normalizeSort($('sort').value);
    store.save();
    drawList();
  });
  $('comment-editor').addEventListener('input', commentUI);
  $('comment-save').addEventListener('click', () => {
    if (!activePaper || activePaper.feedKey) return;
    if (comments.record(activePaper, $('comment-editor').value, library.generated)) {
      notify('端末に保存しました');
      commentUI();
      return comments.flush();
    }
    commentUI();
  });
  $('clear-filters').addEventListener('click', () => {
    $('filter').value = '';
    store.state.filters = normalizeFilters();
    store.save();
    drawList();
  });
  $('read-toggle').addEventListener('click', () => {
    if (!activePaper || activePaper.feedKey) return;
    const paper = reading.paper(activePaper, library.generated);
    if (reading.record(paper.id, paper.read_status === '読了' ? '未読' : '読了')) return reading.flush();
  });
  $('reload').addEventListener('click', loadList);
  for (const button of document.querySelectorAll('.open-settings')) button.addEventListener('click', openSettings);
  $('settings-back').addEventListener('click', () => { show(previousView); if (previousView === 'list') loadList(); });
  $('back-list').addEventListener('click', () => {
    epoch++;
    pdfController?.abort();
    translationController?.abort();
    viewer.close();
    markerView.setContext(null);
    activePaper = null;
    activeFeedKey = null;
    pdfLoading(false);
    show('list'); drawList();
  });
  $('pdf-original').addEventListener('click', () => activeSide !== 'original' && openSide('original'));
  $('pdf-translation').addEventListener('click', () => activeSide !== 'translation' && openSide('translation'));
  $('sheet-toggle').addEventListener('click', () => setSheet(!$('reader-layout').classList.contains('sheet-open')));
  $('sheet-close').addEventListener('click', () => { setSheet(false); $('sheet-toggle').focus(); });
  // 縦長のシートは、つまみか上の帯を下へ引くと閉じる（ui.js の openSheet と同じ決まり）
  let sheetDrag = null;
  for (const zone of [$('sheet-grab'), $('info-toolbar')]) {
    zone.addEventListener('pointerdown', event => {
      if (!$('reader-layout').classList.contains('sheet-open') || event.target?.closest?.('button')) return;
      // 縦長で開いたまま横長に回すと sheet-open が残る。横長の情報の欄は引いても動かさない
      if (window.matchMedia && !window.matchMedia('(orientation: portrait)').matches) return;
      sheetDrag = { y: event.clientY, t: Date.now(), dy: 0, id: event.pointerId };
      try { zone.setPointerCapture(event.pointerId); } catch { /* なくても動く */ }
    });
    zone.addEventListener('pointermove', event => {
      if (!sheetDrag || event.pointerId !== sheetDrag.id) return;
      sheetDrag.dy = Math.max(0, event.clientY - sheetDrag.y);
      $('info-panel').style.transition = 'none';
      $('info-panel').style.transform = `translateY(${sheetDrag.dy}px)`;
    });
    const end = event => {
      if (!sheetDrag || event.pointerId !== sheetDrag.id) return;
      const { dy, t } = sheetDrag;
      sheetDrag = null;
      $('info-panel').style.transition = '';
      $('info-panel').style.transform = '';
      if (dy > 110 || (dy > 30 && dy / Math.max(1, Date.now() - t) > 0.6)) setSheet(false);
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
  }
  for (const tab of ['summary', 'details', 'comment']) {
    $(`${tab}-tab`).addEventListener('click', () => setTab(tab));
    $(`${tab}-tab`).addEventListener('keydown', event => {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const tabs = activePaper?.feedKey ? ['summary', 'details'] : ['summary', 'details', 'comment'];
        const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        setTab(target); $(`${target}-tab`).focus();
      }
    });
  }
  $('zoom-in').addEventListener('click', () => viewer.relayout(viewer.zoom * 1.25));
  $('zoom-out').addEventListener('click', () => viewer.relayout(viewer.zoom / 1.25));
  let dragging = false;
  $('splitter').addEventListener('pointerdown', event => { dragging = true; $('splitter').setPointerCapture(event.pointerId); event.preventDefault(); });
  $('splitter').addEventListener('pointermove', event => {
    if (!dragging) return;
    const rect = $('reader-layout').getBoundingClientRect();
    setWidth((event.clientX - rect.left) / rect.width * 100);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) $('splitter').addEventListener(type, () => { if (dragging) { dragging = false; store.save(); } });
  $('splitter').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    setWidth(event.key === 'Home' ? 25 : event.key === 'End' ? 75 : store.state.panelWidth + (event.key === 'ArrowRight' ? 2 : -2));
    store.save();
  });
  $('clear-reading').addEventListener('click', () => {
    listingController?.abort();
    epoch++;
    pdfController?.abort(); translationController?.abort(); viewer.close();
    if (activePaper) { activePaper = null; previousView = 'list'; }
    markerView.setContext(null);
    store.clearReading(); pdfAvailability.clear(); setWidth(50); settingsUI();
    $('settings-message').textContent = '読んだページ・パネル幅を消しました。';
  });
  const online = () => flushRecords();
  window.addEventListener('online', online);
  takeKey(window.location, window.history, store);
  $('key-controls').hidden = demo;
  $('demo-badge').hidden = !demo;
  await loadList();
  await flushRecords();
  if ('serviceWorker' in window.navigator) window.navigator.serviceWorker.register('./sw.js').catch(() => notify('アプリの殻を保存できませんでした。通信がある状態で利用してください。'));
  return { store, viewer, markers, markerView, openPaper, loadList, dispose() { clearTimeout(toastTimer); markerView.dispose(); epoch++; figures.disconnect(); figureLoader.clear(); window.removeEventListener('online', online); for (const url of demoPdfs.values()) URL.revokeObjectURL(url); listingController?.abort(); pdfController?.abort(); translationController?.abort(); if (viewer.dispose) viewer.dispose(); else viewer.close(); } };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') startApp({ window, document }).catch(() => {
  const notice = document.getElementById('notice');
  notice.textContent = '起動できませんでした。ページを再読み込みしてください。';
  notice.classList.add('show');
});
