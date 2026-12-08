// 画面の試験用: 作り物の Apps Script（apps-script.mjs）に、読了などの記録 1 つを扱う取っ手を付けたもの。
// library は渡したものを毎回読み直す（試験の中で generated を書き換えて再読み込みするため）。
import { appsScript, savedKey } from './apps-script.mjs';

export const surveyPath = 'University/01_reaserch/survey';
export const savedSession = savedKey;

export function readingDrive(library = { papers: [], generated: '' }, initialLog = null, logName = 'reading_log.json') {
  const server = appsScript({ library, logs: { [logName]: initialLog } });
  server.beforeRead = () => { server.library = library; };
  let good = null;
  Object.defineProperty(server, 'log', { get: () => server.readJSON(logName), set: value => server.writeJSON(logName, value) });
  // true: 記録のファイルを壊れた JSON にする。false: 元に戻す
  Object.defineProperty(server, 'invalidJSON', { set: value => {
    if (value) { good = server.log; server.writeText(logName, '{not json'); } else if (good !== null) { server.log = good; good = null; }
  } });
  return server;
}
