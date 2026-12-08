// 今日の一本の試験用: 作り物の Apps Script（apps-script.mjs）に、前の試験と同じ名前の取っ手を付けたもの。
import { appsScript } from './apps-script.mjs';

export function feedDrive(library = { papers: [] }) {
  const server = appsScript({ library });
  // 試験の中で server.library を書き換えてから再読み込みするので、読むたびに今の中身を渡す
  let live = library;
  Object.defineProperty(server, 'library', { get: () => live, set: value => { live = value; }, configurable: true });
  server.beforeRead = () => { server.writeJSON('papers.json', live); };
  const prop = (name, get, set) => Object.defineProperty(server, name, { get, set, configurable: true });
  prop('log', () => server.readJSON('feed_log.json'), value => server.writeJSON('feed_log.json', value));
  prop('readingLog', () => server.readJSON('reading_log.json'), value => server.writeJSON('reading_log.json', value));
  prop('uploadFailure', () => server.opFailure.putPdf ?? null, value => { server.opFailure.putPdf = value ?? undefined; });
  prop('logFailure', () => server.opFailure.append ?? null, value => { server.opFailure.append = value ?? undefined; });
  prop('logReadFailure', () => server.opFailure.feedLog ?? null, value => { server.opFailure.feedLog = value ?? undefined; });
  // 名前 → ID（survey の直下の PDF）
  server.pdfs = {
    has: name => server.pdfNames().includes(name),
    get: name => [...server.drive.files.values()].find(f => f.parent === 'survey-id' && f.name === name)?.id,
    set: (name, id) => server.addPdf(name, id),
  };
  return server;
}
