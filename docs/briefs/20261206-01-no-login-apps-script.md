# ブリーフ: Google のログインをなくす（Apps Script を間に置く・合言葉つきの URL・前回の中身をすぐ出す）

> 種別: 機能追加・変更。Claude が作成し Codex に渡す実装仕様。WHAT と受け入れ条件を書く。HOW は Codex に委ねる。

- **プロジェクト**: `/Users/kakeru/Dev/4_アプリ/PaperReader`
- **出典**: 本人 2026-11-29「1 日経っただけでもログインが外れてる」、2026-12-05「ログインとその後の読み込みが嫌で開かなくなる」。12/5 に本人が了承した作り: Apps Script を間に置いてログインをなくす・合言葉つきの URL（漏れたときの対策として合言葉を入れる）・前回の中身をすぐ出す（Dev の `TODO.md` と commit `02421c9`）
- **委任設定**: effort=`high` / model=既定（通信の作りを替え、合言葉の扱いを誤ると本人の論文とメモが読まれるため）

## 目的

iPhone のホーム画面からアプリを開いたら、ログインなしで、すぐに一覧（前回の中身）が出て、裏で新しい中身に替わる。読了・コメント・PDF を入れる・見送るは今までどおり Google ドライブに届き、WorkSpace 側（Mac の反映処理）は何も変えずに動き続ける。

## 作りの全体

```
iPhone のアプリ ──(合言葉つき)──▶ Apps Script のウェブアプリ（本人の Google アカウントで動く）──▶ Google ドライブの survey/
```

- Apps Script は本人が自分の Google アカウントに作り、「ウェブアプリ」として公開する（実行するユーザー: 自分／アクセスできるユーザー: 全員）。Codex はそのコードと手順書を書く。公開の操作は本人が行う
- アプリは Google の OAuth を使わない。Apps Script の URL に、合言葉を付けて頼む

## 作るもの（WHAT）

### 1. Apps Script のコード（`gas/Code.gs` など。リポジトリに入れる）

- できることは、今のアプリが Drive にしていることと同じ範囲だけ（`AGENTS.md`「Google ドライブで書いてよいのは」）:
  - 読む: `_reader/papers.json`・`_reader/feed_log.json`・論文の PDF・`_reader/figures/` の図
  - 追記: `_reader/reading_log.json`・`_reader/feed_log.json`・`_reader/comment_log.json`（今の `Drive.appendLog` と同じ形・同じ「同じ記録がもうあれば足さない」・壊れていたら上書きせず止める）
  - 新しく作る: 本人が選んだ PDF を `survey/` の直下に（`feed[].pdf_name` の名前で、同名がないときだけ）
- **扱うのは `survey/` フォルダの中だけ**。`survey/` のフォルダ ID は Apps Script の「スクリプト プロパティ」に本人が入れる（`SURVEY_FOLDER_ID`）。アプリから来たフォルダの名前や ID は信じない。PDF・図を読む頼みでも、そのファイルが `survey/` の中（`survey/` か `_reader/` か `_reader/figures/` の直下）にあることを確かめてから返す
- **合言葉**: スクリプト プロパティ `READER_SECRET` と一致しない頼みには、中身を何も返さず「合言葉が違います」の印だけ返す。比べ方は長さと全部の文字を見る（途中で打ち切らない）
- 同時に 2 つの追記が来ても記録が消えない（`LockService` などで 1 つずつ）
- ログ（Apps Script の実行ログ）に合言葉・論文の中身・コメントを書かない

### 2. アプリの変更

- Google のログイン（`login.mjs`・ログインの画面・設定の「方式」・`config.js` の `CLIENT_ID`）をなくす。`config.js` には Apps Script の URL を置く欄（`APPS_SCRIPT_URL`）を作る。値は本人が公開したあとに Claude が入れるので、空のままでよい（空なら「設定の途中です」と出す）
- **合言葉の受け取り**: 本人が `https://kk-corder.github.io/app-paper-reader/#key=<合言葉>` を 1 回開くと、合言葉を端末に保存し、URL から `#key=…` を消す（履歴にも残さない。今の OAuth の戻りの処理と同じ消し方）。保存先は今の `localStorage` のキー `paper-reader-v1` の中（キーの名前は変えない）
- 合言葉が保存されていない・違うと言われたときは、「合言葉つきのリンクを開き直してください」とだけ出す（どうやって作るかは画面に出さない）
- **前回の中身をすぐ出す**: 最後に読めた `papers.json` と `feed_log.json` の中身を端末に控え、開いた瞬間に控えで一覧・今日の一本を出す。裏で新しい中身を取りに行き、取れたら差し替える。控えを出している間は、いつの中身かを小さく出す（例:「12/6 7:50 の内容」）。控えも `paper-reader-v1` の中に入れる。入りきらない（保存に失敗する）ときは控えだけを捨て、ほかの記録（未送信の読了など）は失わない
- 図・PDF は今までどおり開いたときに取りに行く（控えにしない）。PDF は Apps Script から丸ごと受け取って `pdf-viewer` に渡してよい（範囲を区切った読み込みはなくなってよい）。読み込み中は今と同じく進み具合を出す
- **今の未送信の記録を引き継ぐ**: 更新前に端末にたまっていた未送信の読了・コメント・見送り・PDF の記録（`reading.pending` など）は、更新後に Apps Script 経由で送られる。ログイン状態（`session`・`pendingLogin`）は消してよい
- デモ（`?demo=1`）は今までどおり、通信なしで動く

### 3. 手順書（`docs/setup-apps-script.md`）

本人がそのとおりにやれば動く手順。Apps Script のプロジェクトを作る → コードを貼る → スクリプト プロパティ（`SURVEY_FOLDER_ID`・`READER_SECRET`）を入れる（合言葉は 32 文字以上のでたらめな文字列。作り方も書く）→ ウェブアプリとして公開して URL を Claude に渡す → 合言葉つきのリンクを iPhone で 1 回開く。合言葉を替えたいとき（漏れたとき）の手順と、コードを直したあとの「新しいバージョンとして公開」の手順も書く。Google Cloud の OAuth のクライアントは消してよいこと（消すのは本人）も書く。

## 不可侵（壊してはいけないもの）

- Drive のファイルの形（`papers.json`・`reading_log.json`・`feed_log.json`・`comment_log.json`）と置き場。WorkSpace 側の書き出し・反映処理は変えない
- 書いてよいファイルの範囲（`AGENTS.md`）。Apps Script は本人の全部のドライブを触れる権限で動くので、範囲はコードで守る
- 一覧・並び替え・絞り込み・今日の一本・PDF 待ち・コメント・読了・図・PDF の表示の、見た目と操作
- `localStorage` のキー `paper-reader-v1`（名前を変えない）。ページの位置・絞り込み・並び替えなど今の記録
- Service Worker はアプリの殻だけをキャッシュし、Apps Script・Google のドメインへの通信をキャッシュしない（変えたらキャッシュ名を上げる）
- デモ（`?demo=1`）

## 制約

- **合言葉・`SURVEY_FOLDER_ID`・本人の論文の中身をリポジトリに入れない**（公開リポジトリ）。テストの合言葉は見て分かる作り物（例: `test-secret-…`）にする
- 依存: 追加なし
- 対象環境: iPhone の Safari とホーム画面版。PC の Chrome（確かめ用）
- 範囲外: 思い出ノートのログイン（別のアプリ）・Notion・WorkSpace 側の処理・図や PDF の控え・push（公開は本人の確認のあと Claude が行う）・Apps Script の公開の操作（本人が行う）

## 受け入れ条件（これが観測できたら完了）

- [ ] `node --test tests/` が通る。次を確かめるテストがある:
  - 合言葉の受け取り: `#key=…` から保存され、URL から消える
  - 合言葉が違うという返事のとき、画面に「リンクを開き直して」が出て、控えは消えない
  - 控え: 控えがあれば通信の前に一覧が出る。新しい中身が来たら差し替わる。控えが保存できないとき、未送信の記録は残る
  - 引き継ぎ: 更新前の形の `paper-reader-v1`（`session`・`reading.pending` などが入ったもの）を読み込むと、未送信の記録が Apps Script に送られ、`session` は使われない
  - 追記の頼みの中身が、今の `Drive.appendLog` が書いていたものと同じ形
- [ ] Apps Script のコードの、合言葉の確かめ・`survey/` の外のファイルを断る・追記の「同じ記録があれば足さない／壊れていたら止める」が、Node で動くテスト（Apps Script の `DriveApp` などを作り物に置きかえたもの）で確かめられている
- [ ] `vendor/` 以外の JS に `node --check`、`git diff --check` が通る
- [ ] `git grep` で、リポジトリのどこにも本物らしい合言葉・フォルダ ID・`CLIENT_ID` の値・`accounts.google.com`・`googleapis.com/drive` が残っていない（手順書の説明文は除く）
- [ ] デモ（`?demo=1`）が 844×390・390×844 で今までどおり動く（画面の確認は Claude）
- [ ] `docs/setup-apps-script.md` がある。`README.md`・`AGENTS.md` の「Drive で書いてよいもの」「スコープ」の行を、新しい作りに合わせて直す（範囲は広げない）

## 検証方法

`AGENTS.md`「検証方法」の 1〜4。本番の Apps Script と iPhone での確認は、本人が Apps Script を公開したあと、本人と Claude が行う（Codex は行わない）。

## エッジ / 落とし穴

- Apps Script のウェブアプリへの `fetch` は、いったん別のドメインへ転送されてから返る。POST は事前確認（preflight）が起きない形（例: `Content-Type: text/plain`）で送る必要がある。GET・POST とも、iPhone の Safari で読める返し方にする
- PDF を Apps Script 経由で受け渡すと、文字列にした分だけ大きくなる。大きすぎる PDF（例: 30MB 超）は、送る前・受け取る前に分かる言葉で断る
- 書き込みの返事が途中で消えても、同じ記録が二重にならない（今の `appendLog` の考え方を Apps Script 側でも守る）
- 今日の一本の `key` には `#` が入ることがある（見送った論文を 30 日あけてまた出すとき `<元の key>#2`。WorkSpace 2026-12-06）。`key` やファイル名を Apps Script の URL に載せるなら必ずエスケープする（生のままだと `#` から先が切れる）。テストに `#2` の付いた `key` の見送り・PDF を入れる記録を含める
- 合言葉を URL に付けて毎回送るなら、クエリではなく本文や見出しに入れる方が履歴やログに残りにくい。どちらにしたかと理由を報告に書く

## 参考

- 今の通信: `js/drive.mjs`（Drive に直接）・`js/login.mjs`（OAuth）
- ファイルの形の正: `AGENTS.md` に挙げた要件のファイル
- Google のログインで分かったこと: `/Users/kakeru/Dev/.claude/skills/mobile-pwa/references/google-oauth.md`

## 追記（2026-12-08 Claude）: Apps Script の側はできた

- `gas/Code.gs`（テスト `tests/gas.test.mjs` 6 件）と手順書 `docs/setup-apps-script.md` は Claude が作った。**残りはアプリの側の「2. アプリの変更」だけ**。Codex は `gas/Code.gs` の決まりを変えずに、アプリをこの通信の形に合わせる（変えたいときは止めて報告）
- 通信の形: `POST <APPS_SCRIPT_URL>`、`Content-Type: text/plain`（事前確認を起こさない）、本文は JSON `{ "key": <合言葉>, "op": ..., ... }`。合言葉は本文に入れる（URL・履歴・ログに残さないため）。返事は JSON
  - `library` → `{ ok, data: papers.json の中身 }`
  - `feedLog` → `{ ok, events }`（ファイルがなければ `[]`）
  - `append` `{ name: 'reading_log.json'|'feed_log.json'|'comment_log.json', event }` → `{ ok, added }`（同じ記録があれば `added: false`。形は Apps Script でもそろえる）
  - `findPdf` `{ name }` → `{ ok, id|null }`（survey 直下）
  - `file` `{ id }` → `{ ok, mimeType, data: base64 }`（survey・_reader・_reader/figures の直下だけ。30MB まで）
  - `putPdf` `{ name, data: base64 }` → `{ ok, id, added }`（survey 直下・同名がないときだけ・先頭が `%PDF-`）
  - 失敗は `{ ok: false, error }`。`bad-key`（合言葉が違う → 画面に「合言葉つきのリンクを開き直してください」）・`not-configured`・`corrupt-log`（上書きせず止めた）・`not-found`・`not-allowed`・`too-large`・`not-pdf`・`busy`・`bad-event`・`bad-request`
