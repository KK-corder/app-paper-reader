# PaperReader

iPhone で PDF と要約を並べて論文を読む PWA

Dev 共通ルール: `/Users/kakeru/Dev/_system/rules/dev.md`（Claude は作業指示書と点検、Codex は実装）。Codex は `/Users/kakeru/Dev/_system/rules/codex.md` も読む。
作業開始時に `README.md`・`_TODO.md`・`docs/decisions.md` を読む。

## このプロジェクトのルール

- 依存の追加は、ブリーフに明記されたものだけ。今あるのは `vendor/pdfjs/`（`pdfjs-dist@4.10.38` の legacy の build）だけで、中身を書き換えない。
- Google ドライブで書いてよいのは、`survey/_reader/reading_log.json`・`survey/_reader/feed_log.json`・`survey/_reader/comment_log.json`・`survey/_reader/marker_log.json` の追記、本人が選んだ PDF を `survey/` の直下に新しく作ること（`feed[].pdf_name` の名前で、同名が無いときだけ）だけ。アプリは Google に直接つながず、本人の Apps Script（`gas/Code.gs`）に合言葉つきで頼む。Apps Script は `survey/`（と `_reader/`・`_reader/figures/`）の直下だけを扱い、この範囲をコードで守る（範囲を広げない）。ほかのファイルは読むだけ。合言葉・`SURVEY_FOLDER_ID` をリポジトリに入れない。`reading_log.json` の形は `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261024-論文リーダー-読了の同期要件.md` §3、`feed_log.json` の形は `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261028-論文リーダー-フィード書き出し要件.md` §3 が正（2026-10-28 本人と決定）。`comment_log.json` の形は `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261030-論文リーダー-追加日とコメント要件.md` §3 が正（2026-10-30）。`marker_log.json` の形は `docs/20261227-論文リーダー-マーカーの記録要件.md` §3 が正（2026-12-27）。
- 本人の論文の中身・要約・PDF・`papers.json`・本人のメモを、リポジトリに入れない（公開リポジトリになる予定）。デモのデータは作り物だけ。
- Notion の API を呼ばない。Notion のキーを扱わない（Mac の WorkSpace 側だけが持つ）。
- `papers.json` の形は要件 `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261024-論文リーダー要件.md` §4 が正。`feed` は `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261028-論文リーダー-フィード書き出し要件.md` §2 が正。`papers[]` の `added`・`comment` は `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261030-論文リーダー-追加日とコメント要件.md` §2 が正。`papers[]` の `figure`（Mac が作る `survey/_reader/figures/` の画像。アプリは読むだけ）は `/Users/kakeru/Dev/4_アプリ/PaperReader/docs/20261030-論文リーダー-Figure1要件.md` §2 が正。形を変えたいときは実装を止めて報告する（書き出しは WorkSpace 側が作る）。
- 端末への保存は `localStorage` のキー `paper-reader-v1` だけ。キーの名前を変えない。
- Service Worker はアプリの殻だけをキャッシュし、Google・Apps Script のドメインへの通信をキャッシュしない。変えたら `sw.js` のキャッシュ名を上げる。
- push（= GitHub Pages への公開）は本人の確認を取ってから行う。

## 検証方法

1. `node --test tests/`
2. `vendor/` 以外の JS に `node --check`
3. `git diff --check`
4. `python3 -m http.server 8080`（`Dev/4_アプリ` で起動）→ `http://localhost:8080/PaperReader/?demo=1` で、横長 844×390・縦長 390×844 の両方を操作する（画面の確認は Claude。Codex はブラウザを起動しない）
5. 本番の Apps Script と合言葉つきのリンクは、iPhone の実機で本人が確かめる
