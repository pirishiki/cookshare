# 場面の一覧：画面を配る・生きているかの確認（1-4 の続き・3.2 節の ①②③）

[infrastructure.md](infrastructure.md) 3.2 節のうち、「Go のサーバーが画面のファイルを配る」「`/api/healthz`」「`-trimpath`」の場面。**C1〜C4 は 2026-11-13 に「おすすめ」で決定**（C2 は、より良い案があればという指示で、向きを逆にした）。この文書だけを見たサブエージェントがテストを書く。

## 1. 作りの約束

- 画面のファイル（`frontend/dist`）は、ビルドのとき `backend/web/` にコピーして、`go:embed` で実行ファイルに埋め込む。`backend/web/` の中身は Git に入れない（`.gitkeep` だけ置く）。ビルド手順は `scripts/build-linux.sh`（画面をビルド → コピー → `go build -trimpath`）。
- 振り分けは `serve` の中（今の `default` の枠）。`NewHandler` はそのまま（画面なし。今のテストは変わらない）。新しく `NewHandlerWithWeb(store, clock, secret, web fs.FS)` を足し、`main` はこちらを使う。画面のファイルの入れ物は `fs.FS`（テストは `fstest.MapFS` を渡せる）。
- **テストの入口**（名前は固定。実装はこれに合わせる）：`NewHandlerWithWeb(store *Store, clock Clock, jwtSecret string, web fs.FS) http.Handler`（`web` は `index.html` や `assets/` を直下に持つ入れ物。`nil` は画面なし）。起動の場面（B1〜B3）は、`realMain` が読む**パッケージの変数 `webFiles fs.FS`**（本番は埋め込みから作る。テストは書きかえる。`nil`・`index.html` なしは「画面なし」）と、環境変数 `COOKSHARE_DEV_NO_WEB`・`COOKSHARE_DB`・`COOKSHARE_ADDR`・`JWT_SECRET` で確かめる（既存の `main` まわりのテストの形に合わせる）。B4・B5（ビルドの手順・CI）は Go のテストでは確かめず、実装側が別に作る。
- `/api` で始まる道は、今までどおり API だけが受け持つ。**画面のための道が API の 404 を横取りしない。**

## 2. 場面（W：画面、H：healthz、B：ビルド・起動）

| # | 場面 | 期待 |
| --- | --- | --- |
| W1 | `GET /` | 200・`index.html` の中身・`Content-Type: text/html; charset=utf-8`・`Cache-Control: no-cache` |
| W2 | `GET /assets/<あるファイル>.js` `.css` | 200・正しい `Content-Type`（js・css）・`Cache-Control: public, max-age=31536000, immutable` |
| W3 | `GET /assets/<ないファイル>.js` | **404（`index.html` を返さない）**。返事は API と同じ JSON 形の 404。`Cache-Control: no-cache`（古い版のファイル名で来たとき、JS の場所に HTML が返って画面が壊れるのを防ぐ） |
| W4 | `GET /recipes/12`・`/login`（画面の URL。履歴モード） | 200・`index.html`・`no-cache` |
| W5 | `GET /manifest.json`・`/icon-192.png`（`frontend/public` のファイル） | あればそのファイル（正しい `Content-Type`）・`no-cache` |
| W6 | 拡張子つきで、ないもの（`/favicon.ico`・`/robots.txt`・`/sw.js`） | 404（JSON）。`index.html` を返さない |
| W7 | `GET /index.html` | 200・`index.html`・`no-cache`（転送しない） |
| W8 | `HEAD /`・`HEAD /assets/…` | GET と同じ状態・ヘッダー、本文なし |
| W9 | `POST /`・`PUT /assets/x.js`・`DELETE /login` | 405・`Allow: GET, HEAD`（API と同じ JSON 形） |
| W10 | `/api/xxx`（ない道）・`/api`・`/api/` | **今までどおり 404（JSON）**。`index.html` を返さない |
| W11 | `GET /assets/`・`/assets`（ディレクトリ） | 404。ファイルの一覧を出さない |
| W12 | 道のすり抜け：`/assets/../index.html`・`/..%2f`・`/%2e%2e/`・`/assets/..%2f..%2fgo.mod`・`\`・NUL（`%00`）・`//evil.com` | **埋め込んだファイルの外は読めない**。404 か `index.html`。500 にならない。**3xx（転送）を返さない**（`//evil.com` へ飛ぶ転送が出ない） |
| W13 | `GET /?x=1`・`/recipes/1?utm=a` | `index.html`（クエリは無視） |
| W14 | 画面の入れ物が `nil`（`NewHandler`） | 今までどおり（`/` は 404 JSON）。既存のテストは全部そのまま通る |
| W15 | アクセスログ | 画面・assets・healthz の要求も 1 行出る。`route` は `web`・`assets`・`healthz`（`?` 以降は出さない。`request_id` はヘッダーにも付く）。既存の `route` の決まり（logging の場面）と食いちがわない |
| W16 | `/assets/…` 以外のすべての返事（API・エラー・画面）の `Cache-Control` | API の JSON は `no-store`、画面と 404 は `no-cache`。`/assets/*` の成功だけが長いキャッシュ |
| H1 | `GET /api/healthz`（DB が使える） | 200・`{"status":"ok"}`・`Cache-Control: no-store`・札は要らない |
| H2 | DB が閉じている・読めない | 503・JSON（`{"code":"unavailable",…}`）・`no-store`。**「生きているのに 200」「死んでいるのに 200」にならない** |
| H3 | `POST /api/healthz` | 405・`Allow: GET, HEAD`。`HEAD` は 200 で本文なし |
| H4 | healthz が DB に書き込まない・ロックを長く持たない | 呼んでも DB のデータが変わらない。ほかの要求が遅れない（読み 1 件だけ）。同時に 50 回呼んでも全部 200 |
| B1 | 画面のファイルが入っていない実行ファイルを、**開発用の印 `COOKSHARE_DEV_NO_WEB=1`** つきで起動 | 起動はする（API だけ・`/` は 404）。ログに WARN で「画面のファイルがありません（API だけで動きます）」を 1 回 |
| B2 | 画面のファイルが入っていない実行ファイルを、**印なし**で起動（既定） | **起動を断る**（終了コード 1・ログに ERROR。DB は開く前に断る）。本番で設定を忘れても、画面なしのまま「生きている」状態にならない（安全な側に倒れる）。印は `1` のときだけ有効（`0`・空・`true` は無効＝断る） |
| B3 | `index.html` はあるが `assets/` がない・空など、一部だけ | `index.html` があれば画面ありとして動く（assets は個別に 404）。`index.html` がなければ画面なし（B1・B2） |
| B4 | `scripts/build-linux.sh`：`dist` が古い・ない | 画面のビルドに失敗したら止まる（古い `backend/web/` をそのまま埋め込まない）。コピー前に `backend/web/` を空にする |
| B5 | `go build -trimpath`（`scripts/build-linux.sh` で linux/arm64 を作る。手元でも CI でも同じ） | スクリプトの最後の確かめ（5.1 節）で、できた実行ファイルに、ビルドした場所の絶対パス（`pwd` の値・`C:/Users/`・`/home/`）が入っていない。画面のファイルが入っている（`index.html` から取った `assets/` の JS の名前が入っている）。`grep -a -c -F` で数える |

## 3. 決めること（おすすめあり）

| # | 決めること | おすすめ | ほかの案 |
| --- | --- | --- | --- |
| C1 | 拡張子つきでないファイル（W6）は 404、拡張子なしの道（W4）は `index.html` | この分け方 | すべて `index.html`：`/robots.txt` が HTML で返るなど、混乱のもと |
| C2 | 画面が入っていなければ起動を断る（B2）。**既定で断り、開発のときだけ `COOKSHARE_DEV_NO_WEB=1` で許す**（2026-11-13・「本番だけ REQUIRE を付ける」案より、付け忘れが安全な側に倒れるので変更） | 既定で断る | 本番だけ断る：付け忘れると、画面が出ないのに healthz は 200 になる |
| C3 | 画面のコピー先 | `backend/web/`（Git に入れない） | `frontend` の中に Go のパッケージを置く：ビルドの向きが逆になり、`go test` が画面のビルドを要る形になる |
| C4 | `/api/healthz` の 503 の `code` | `unavailable` | `server_error`：既存の 500 と区別がつかない |

## 4. テストを書くときに出たあいまいな点と、決めたこと（2026-11-13）

| # | あいまいな点 | 決めたこと |
| --- | --- | --- |
| A1 | `/api/healthz` は画面なしの `NewHandler` でも出るか | **出る**（API の道なので、画面の有無によらない。`serve` の `/api/healthz` の枠） |
| A2 | 画面側の 404・405 の `route` | 画面の道（`/`・画面の URL・`/favicon.ico` など）は 200・404・405 とも `web`。`/assets/…` は 200・404 とも `assets`。405 の route は道の種類で決まる（`/assets/…` は `assets`、そのほかの画面の道は `web`） |
| A3 | 画面側の 405 の `Cache-Control` | `no-cache`（API の 405 は今までどおり `no-store`） |
| A4 | 拡張子のない `/assets/nofile` | 404（`/assets/` の下は、ファイルがなければ必ず 404。`index.html` に戻さない） |
| A5 | `/api/xxx` への POST など | 画面の 405 に横取りされず、今までどおり API の 404 |
| A6 | `/apixyz` のように `/api` で始まるだけの道 | 画面の道（`index.html`）。API の道は `/api` ちょうどか `/api/` で始まるものだけ |
| A7 | 入れ物に `index.html` がないとき（ハンドラー単体） | 画面なしと同じ（`nil` と同じ扱い。`/` は 404 JSON）。起動の判定は B1〜B3 |
| A8 | H2 の「読めない」 | healthz は `SELECT 1` ではなく、アプリの表を 1 件読む（表が壊れても 503 になる）。DB を閉じる・表がない、のどちらでも 503 |
| A9 | `COOKSHARE_DEV_NO_WEB` の印の形 | **文字どおり `1` のときだけ有効**（` 1`・`01`・`true`・`yes` は無効＝断る） |

## 5. 最初のレビュー（Opus・2026-11-13）で足した場面（R1〜R12）

| # | 場面 | 期待 |
| --- | --- | --- |
| R1 | **healthz の待ち時間**：アプリの別の要求が DB の接続を 3 秒より長く（最大 5 秒＝`busy_timeout` まで）使っているとき | healthz は **8 秒まで待つ**。待てば 200（偽の 503・ERROR ログを出さない）。待ちが 8 秒を超えたときだけ 503。「アプリが本物の要求を通せるあいだは healthz も 200」（実際に、別の接続が `BEGIN IMMEDIATE` を 4.5 秒持ち、その間に登録を 1 件送ったまま healthz を呼ぶ） |
| R2 | `Range` つきの要求：範囲外（`bytes=999999-`）・範囲内・複数の範囲・不正な形 | **416 を出さない**。Range は無視して 200 で全体を返す（`Accept-Ranges` も付けない）。Cache-Control は W16 のとおり。本文が text/plain の英語になる返事を出さない |
| R3 | `.` で始まる名前の要素を含む道（`/.gitkeep`・`/.env`・`/assets/.x`・`/a/.b/c`） | 404（JSON）。`index.html` も返さない。`.well-known` は今は配らない（要るようになったとき足す） |
| R4 | healthz の途中で相手が切断した | 何も書かずに戻る（既存の `acquireSlot` と同じ）。ERROR のログを出さない |
| R5 | 末尾に `/` がある画面の URL（`/recipes/12/`・`/login/`） | `index.html`（末尾の `/` を取って扱う）。`/assets/` の下は除く（404）。**拡張子つき＋末尾 `/`（`/favicon.ico/`）は 404**。「拡張子つきで存在しないものは 404」（C1）の決まりなので、`.` を含む画面の URL（`/recipes/1.5` など）も 404 になる。今のレシピの URL は数字の id だけなので困らない。将来、画面の URL に `.` を含む値を使うなら、ここを見直す |
| R6 | `If-None-Match: *`・`If-Modified-Since`・`If-Range` つきの要求 | 304 や 206 を出さず、いつも 200（全体）。Cache-Control は W16 のとおり |
| R7 | Content-Type：`.webmanifest`・`.woff2`・`.map`・`.svg`・`.ico`・`.png`・`.js`・`.css`・`.json` | OS の登録に頼らず、決まった表で返す（js は `text/javascript; charset=utf-8`・css は `text/css; charset=utf-8`・webmanifest は `application/manifest+json`・woff2 は `font/woff2`・map は `application/json`・svg は `image/svg+xml`・ico は `image/x-icon`）。表にない拡張子は `application/octet-stream` |
| R8 | A8：アプリの表（users）がない DB で healthz | 503（`unavailable`） |
| R9 | A9：`COOKSHARE_DEV_NO_WEB` が ` 1`・`01`・`1 `・`true`・`yes` | 断る（終了コード 1） |
| R10 | 本物の埋め込み（`backend/web/` が `.gitkeep` だけ）を、テストの補助（web_default_test.go）を通さずに判定する | 画面なし（`index.html` がない）と判定され、`realMain` は印なしで断る。補助が本番の判定を迂回していないことの確認 |
| R11 | `index.html` が**ディレクトリ**の入れ物・`index.html` が空のファイル | 画面なし（ディレクトリ）／画面あり（空のファイルは 200・空の本文。起動は断らない）。500 にならない |
| R12 | `/assets/*` の長いキャッシュを付けたあとの panic（500）／W8 の `Content-Length`／405 の `route` | 500 は `no-cache`（長いキャッシュを残さない）。HEAD の `Content-Length` は GET と同じ。`PUT /assets/x.js` の 405 の route は `assets`、`POST /` は `web`（A2 を「道の種類で決まる」に直す） |

### 5.1 ビルドの手順（B4・B5）の直し

- `scripts/build-linux.sh` は、最初に出力の実行ファイルを消す（ビルドに失敗したとき、前回の古い版が残らない）。
- **最後に、できた実行ファイルを確かめて、失敗なら止まる**：ビルドした場所の絶対パス（`pwd` の値・`pwd -W` の値・`C:/Users/`・`/home/`）が 0 件／`backend/web/index.html` から取った `assets/` の JS の名前が入っている。`grep -a -c -F` を使い、`strings` に頼らない。手元の Windows で作る本番用の実行ファイルでも、同じ確かめが走る（B5 の文は、CI だけの確かめではなく、この手順の確かめだと書く）。
- CI は、同じ手順（build-linux.sh）を動かすだけにする（確かめの重複をなくす）。
- README・infrastructure.md の `bash scripts/build-linux.sh` は、Git Bash で動かすと書く（PowerShell の `bash` は WSL の入口になる）。
