# 場面の一覧：構造化ログ（1-3.5）

作成：2026-11-13。状態：**ユーザーと合わせ済み（2026-11-13）**。要件定義書 8 節の「ログ」の決定（1 回目のデプロイの前に入れる）を、テストにできる形にしたもの。この一覧のあと、設計書だけを見たサブエージェントが落ちるテストを書く。★ は仮に決めたもの。

## 1. 範囲と決まり

- Go 標準の `log/slog` で、**標準出力に JSON 1 行 = 1 件**で出す。アプリ自身はファイルに保存しない（EC2 では systemd が標準出力を `/var/log/cookshare/app.log` に追記し、CloudWatch エージェントがそのファイルを読んで CloudWatch Logs に送る。2026-11-13 に決定。[infrastructure.md](infrastructure.md) D6）。
- 既存の `log.Printf`（handler.go・main.go・cleanup.go の 11 か所）を**すべて** slog に置きかえる。`log.Printf` はコードに残さない。
- 1 回の**（handler まで届いた）**リクエストにつき、終わったときに**アクセスログを必ず 1 行**出す（例外は 2.7 節）。フィールド：
  `time`・`level`・`msg`（`"request"`）・`request_id`・`method`・`path`・`route`・`status`・`duration_ms`・`user_id`（ログイン済みのときだけ）。
- `route` は集計しやすいように番号を型にした形（`/api/recipes/{id}`）。道に当てはまらないときは `"unmatched"`。`/api/healthz` は `"healthz"`（画面の有無によらない）。**画面ありのとき**（`NewHandlerWithWeb`。本番の形）は、`/api` ちょうど・`/api/` で始まる道は今までどおりで、それ以外は `/assets` の下が `"assets"`、ほかは全部 `"web"`（200・404・405 のどれでも。[scenarios-web.md](scenarios-web.md) の W15・A2）。画面なし（`NewHandler`・開発の `COOKSHARE_DEV_NO_WEB=1`）では、`/api` 以外の道も `"unmatched"` のまま。
- `user_id` は数字の利用者番号。札の確認が成功した場所（`requireUser`）で、リクエストごとのログの入れ物に書きこむ（ログの層で札を読み直さない）。メールアドレスは出さない。
- `path` は `r.URL.Path` だけ（`?` 以降は出さない）。**200 文字で切る**。レシピの番号はそのまま出す。存在しない道もそのまま出す（200 文字で切る）。
- 重さ：2xx・3xx・4xx は INFO、5xx と panic は ERROR。DEBUG は、断った理由の行だけ（2.9 節。環境変数で出すと決めたときだけ出る）。
- `request_id` はサーバーが毎回作る（16 進 16 文字）。クライアントの `X-Request-Id` は**信用しない・使わない**。返事のヘッダー `X-Request-Id` に同じ id を入れる。
- アクセスログ以外の行（DB の不調・panic・書き出しの失敗など）にも、同じ `request_id` を付ける。

## 2. 場面（バックエンドのテスト）

ログは、テストから差しかえられる出力先に出す（本番は標準出力）。

### 2.1 アクセスログ（L）

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| L1 | 成功のリクエスト（登録・一覧・詳細など） | ちょうど 1 行。`method`・`path`・`route`・`status`・`duration_ms`（0 以上の整数）・`request_id` がそろう。1 行が 1 件の JSON として読める |
| L2 | 400／401／403／404／405／409／415 になるリクエスト | どれも 1 行出る。`status` が返事と同じ。レベルは INFO |
| L3 | 想定外の失敗（panic）を起こさせる | 返事は 500。アクセスログ 1 行（`status` 500・ERROR）とエラーの行が出て、**同じ `request_id`** |
| L4 | 5xx を返すリクエスト（DB の不調など） | アクセスログは ERROR。エラーの行と同じ `request_id` |
| L5 | 相手が途中で切断する | アクセスログは 1 行出る（出ないで消えない） |
| L6 | 100 本を同時に送る | 100 行。`request_id` は全部ちがう。行が途中で混ざらず、全部 JSON として読める |
| L7 | ログインしてから、札つきで操作する | その行に `user_id`（数字）が入る。札なし・失敗の行には入らない |

### 2.2 request_id（R）

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| R1 | 返事のヘッダー `X-Request-Id` | ログの `request_id` と同じ。成功・失敗・404 のどれでも付く |
| R2 | クライアントが `X-Request-Id: attacker` を送る | その値は使わない（ログにも返事にも出ない）。サーバーが作った id になる |
| R3 | 同じ内容のリクエストを 2 回 | id はちがう |

### 2.3 出してはいけないもの（S）

目印になる値（パスワード `Pw-S3cret-xyz`・メール `mark-leak@example.com`・本物の札・`?token=Q-LEAK` のようなクエリ）を送り、**出力されたログ全体**にその文字が含まれないことを確かめる。

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| S1 | 登録・ログインの成功と失敗（パスワードまちがい・ロック・形式の誤り） | パスワード・メール・札がログに出ない |
| S2 | 札つきの操作（投稿・編集・削除）と、札の読みちがい | アクセストークン・リフレッシュトークンが出ない |
| S3 | panic を起こさせる（本文にメール・パスワードを入れて） | エラーの行にも、本文の中身が出ない（panic の値は種類だけ） |
| S4 | `?` 以降（クエリ文字列） | `path` に含まれない。ログのどこにも出ない |
| S5 | DB の不調で 500 | エラー内容は出るが、送られた値（メール・パスワード）は出ない |
| S6 | `Authorization` ヘッダー・本文のバイトそのもの | どの行にも出ない |

### 2.4 path の扱い（P）

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| P1 | `/api/recipes/12` | `path` は `/api/recipes/12`、`route` は `/api/recipes/{id}` |
| P2 | 存在しない道 `/wp-login.php` | 404、`path` はそのまま、`route` は `"unmatched"`（画面なしのとき。画面ありでは画面の道なので `"web"`。`/api/xxx` なら画面ありでも `"unmatched"`） |
| P3 | 1000 文字の道 | `path` は 200 文字まで。1 行の JSON のまま |
| P4 | 改行・引用符・制御文字・壊れた UTF-8 をふくむ道（`%0A` など） | ログが 1 行のまま。JSON として読める（偽の行を作れない） |

### 2.5 置きかえ（M）

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| M1 | 起動・止める合図・待ちきれない停止・DB を閉じられない・掃除の失敗・書き出しの失敗 | 全部 JSON 1 行（`level`・`msg`）。起動の行に待ち受けの場所。標準出力以外（標準エラー）に出ない |
| M2 | ソースに `log.Printf`・`log.Print` が残っていない | 検査で 0 件（テストからソースを grep する） |
| M3 | `JWT_SECRET` が短くて起動できない | ERROR の JSON 1 行を出して終了コード 1。**鍵の値は出さない** |

### 2.6 レビューで足した場面（X）

最初のレビュー（2026-11-13）の指摘から。

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| X1 | 300,000 文字のおかしなメソッド（トークンに使える字だけ） | 返事は 405。ログは 1 行のまま・短い（`method` は 16 文字まで。決まったメソッド GET/POST/PUT/DELETE/HEAD/OPTIONS/PATCH 以外は `"OTHER"`） |
| X2 | DB を開いた行 | 起動の行（待ち受けの場所。`runServer` が出す）とは**別の行**として、`realMain` が OpenStore に成功したあと INFO で出す。DB のファイルの場所（フィールド `db`）が入る（`COOKSHARE_DB` を忘れたとき、どこに保存されるか分かるように）。`msg` は `"request"` にしない |
| X3 | 200KB の本文を送る（上限を超える。レシピの投稿は 128KB、ほかは 64KB） | 400 のあと、**接続を閉じる印**が付く（返事の `Connection: close`／クライアント側で `resp.Close` が真）。ログを入れる前の動きを保つ |
| X4 | 返事を書き出し始めたあとで panic する | アクセスログは **ERROR** で、`panic: true` の項目が付く（`status` は、書き出し済みの状態番号のままでよい）。エラーの行と同じ `request_id`。**500 の JSON を後ろに足さない**（200 の本文のあとにエラーの JSON が続くと、画面が成功と取りちがえるため）。`http.ErrAbortHandler` を投げて接続ごと切り、相手には通信の失敗として届く（画面からは「結果が分からない失敗」＝[scenarios-uncertain-failure.md](scenarios-uncertain-failure.md)）。書き出す前の panic（L3）は、今までどおり 500 の JSON を返し、`panic: true` が付く |
| X5 | ミドルウェアの外まで panic が漏れる | 行を出したあと `http.ErrAbortHandler` を投げ直す。net/http が `http: panic serving` の行（値と相手の IP つき）を **出さない** |
| X6 | 待ちきれず強制停止する（途中のリクエストあり） | 強制停止の行は **ERROR** で、途中だったリクエストの数 `in_flight`（整数。net/http の Shutdown が待っている**接続**の数＝要求の処理中の接続と、つながったばかりでまだ要求が来ていない新しい接続。handler が終わっても返事を書き出している最中の接続は数える。何も来ない待機中の接続は数えない）が入る。強制停止の行なのに `in_flight` が 0、という矛盾した行を出さない |
| X9 | 待ち受けのほうが先に止まる（Accept の失敗など）。止まらない handler が 1 本ある | 合図を待たずに DB を閉じない。同じ待ち時間（grace）で Shutdown を待ち、待ちきれなければ X6 と同じ強制停止の行（`in_flight` つき）を出してから DB を閉じる。DB を閉じるのは必ず最後 |
| X7 | 止まるとき | 正しく止まった最後に INFO「止まりました」を 1 行出す。待ちきれない停止・DB を閉じられないは、1 つの出来事につき 1 行で、重さは ERROR にそろえる（二重に出さない） |
| X8 | `realMain` が作る `http.Server` の `ErrorLog` | JSON の slog に向く（標準エラーに出ない） |

再レビュー（2026-11-13）の指摘から。

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| X10 | `next` が自分で `http.ErrAbortHandler` を投げる（わざと接続を切る） | panic ではないので、500 の JSON は書き出し前でも書かず、接続を切る。アクセスログは **WARN**・`aborted: true`（`panic` の項目は付けない）。`status` は、何も書き出さずに切ったときは **0**（相手に何も送っていない。200 と書くと事実とちがう）、書き出し済みなら書き出した状態番号のまま。stack つきのエラー行は出さない。漏れる値は `http.ErrAbortHandler` |
| X11 | 新しい接続（つないだだけで何も送らない）を張ったまま止める合図を送り、待ちきれない | 強制停止の行の `in_flight` は 1（新しい接続も数える）。矛盾した「強制停止なのに 0」を出さない |
| X12 | 本物の `db.Close()` が失敗する（`Close` がエラーを返す偽のドライバー）。`closeHook` が nil を返す／別のエラーを返す | どちらでも `Store.Close()` は本物の失敗を返す（`closeHook` は結果を上書きして消さない） |

4-1 全体の見直し（2026-11-29）の指摘から。

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| X13 | 鍵の待ち（ログインのメールごとの鍵・番号札の鍵〔投稿・作ってみた・コメント〕・写真の札ごとの鍵）や healthz の待ちの間に相手が切断し、handler が何も書かずに戻る | アクセスログは **WARN**・`status` は **0**・`client_gone: true`（保存していないのに「200・INFO」で成功に見えないように）。**この決まりの本体はここだけ**。判定は `withAccessLog` の 1 か所で、何も書き出していない・panic でもわざとの中断（X10）でもない・要求の ctx が終わっている、のときだけ（ctx が終わるのは、handler から戻る前は相手の切断だけ）。1 つの出来事は 1 行（healthz は別の WARN を出さない）。書き出したあとに切れたとき・切断していないときは今までどおり（`client_gone` を付けない） |

### 2.7 net/http が handler の前に返すもの（例外）

形のおかしい要求（400）・ヘッダーが大きすぎる（431）・`ReadHeaderTimeout` の時間切れなどは、net/http が handler に渡す前に返すので、**アクセスログも `X-Request-Id` も付かない**。1 節の「必ず 1 行」は、handler まで届いたリクエストの話。このとりこぼしの扱いは 1-4 で決めた（2026-11-13）：CloudFront のアクセスログを S3 に 14 日取る（[infrastructure.md](infrastructure.md) D7）。

## 2.8 テストから見える形（契約）

既存のテスト（約 900 件）を書きかえないため、いまの呼び方は変えない。

- `NewHandler(store, clock, secret) http.Handler`：そのまま。中で `slog.Default()` を、**呼ばれた時点で**取って使う。テストは `slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))` で出力先を差しかえる（テスト終わりに元へ戻す。ログのテストは `t.Parallel()` を使わない）。
- 起動・停止・掃除・書き出しの行も `slog.Default()` に出す。
- `var logOutput io.Writer = os.Stdout`（パッケージ変数）と、`setupLogging(w io.Writer)`（JSON の handler を作って `slog.SetDefault` する）。`realMain` は最初に `setupLogging(logOutput)` を呼ぶ。M3 のテストは `logOutput` を差しかえて `realMain()` を呼ぶ。
- アクセスログの行は `msg` が `"request"`。ほかの行の `msg` は `"request"` にしない。
- `request_id` は 16 進 16 文字（`^[0-9a-f]{16}$`）。

補足（テストを書いたあとに決めた）：
- 起動の行は `runServer` が出す（待ち受けの場所は `ln.Addr()` から）。`realMain` では出さない。
- 掃除の失敗・書き出しの失敗は WARN か ERROR。待ちきれない停止・DB を閉じられないは ERROR（X7）。**失敗で終わるときは「止まりました」の INFO を出さない**（正しく止まったと読みちがえないため）。
- `newServer(handler http.Handler) *http.Server`：`realMain` が使う `http.Server` の作り（タイムアウトと `ErrorLog` を含む）。`ErrorLog` は slog の WARN に向く（`srv.ErrorLog.Print("x")` で WARN の JSON 1 行が出る）。
- `withAccessLog(logger *slog.Logger, next http.HandlerFunc) http.Handler`：アクセスログの包み（画面ありのときは、`route` の決め方だけを差しかえた `withAccessLogRoute` を使う。中身は同じ）。`next` が値を `panic` したとき、書き出し前なら行を出して 500 の JSON、書き出し後なら行を出して `http.ErrAbortHandler` を投げ直す。`next` 自身が `http.ErrAbortHandler` を投げたとき（X10）は、書き出し前でも 500 を書かず、WARN・`aborted: true` で記録して切る。500 を書く途中でさらに panic したときも、`http.ErrAbortHandler` で切る。X7 の「止まりました」は、失敗のとき `msg` が「止まりました」の行が 0 行であることで確かめる（INFO の行数の差だけで比べない）。`ErrAbortHandler` 以外の値は、net/http の `panic serving` の行（値と相手の IP つき）に出ない。
- `Store.closeHook func() error`：テスト用の足場（本番では nil）。本物の `db.Close()` が失敗したら、hook は呼んでも結果を上書きしない（失敗を消さない）。
- 番号として読めないレシピの道（`/api/recipes/abc`）の `route` も `"unmatched"`。
- `path` の 200 文字は**文字数**（文字の途中で切らない）。
- `JWT_SECRET` が 32 文字未満なら「短い」。M3 の行はちょうど 1 行。

## 2.9 DEBUG の行（DG）

作成：2026-12-06。状態：**ユーザーと合わせ済み（2026-12-06）**。分かれ道は 2026-12-06 にユーザーが決めた（読めない値は起動を止める・400 番台を全部・EC2 は一時の上書き・起動のときの行（DB を開いた行）に `log_level`・止まる行に値の長さ・README の例を CI で実行。6 つとも A）。**DEBUG の行の決まりの本体はここだけ**（README・要件定義書・infrastructure.md は、この節の名前で参照する）。状態を持つ作りではない（預かり・合図・期限がない）ので、全マスの表は作らない。

### 2.9.1 決まり

- 環境変数 `COOKSHARE_LOG_LEVEL` で、出す重さの下限を決める。読める値は **`debug`・`info`・空（未設定）の 3 つだけ**（大文字と小文字は区別しない。前後の空白は取らない＝読めない値）。空と `info` は今までどおり INFO から。`debug` のときだけ DEBUG の行も出す。
  - `warn`・`error` は受けない（読めない値）。INFO のアクセスログが消えると、見張りが動いていた証拠（4 節の `/api/healthz` の行）も消えるため。
- 読めない値のときは、ERROR の行を**ちょうど 1 行**出して終了コード 1（M3 と同じ扱い）。確かめるのは、ログの形を決めた直後・`JWT_SECRET` の確認より前。**入っていた値は行に出さない**（環境変数の名前と、読める値の一覧だけ）。DB のファイルは作らない。
- 起動のとき、DB を開いた INFO の行（X2）に項目 **`log_level`**（`"debug"` か `"info"`。小文字）を足す。
- DEBUG の行は 1 種類だけ：**断った理由の行**。`msg` は **`"refused"`**（ほかの行には使わない）。400 番台（400〜499）の返事を JSON で書くたびに、書き出す前に**ちょうど 1 行**出す。項目：
  - `request_id`（そのリクエストのアクセスログと同じ）・`status`（返事と同じ）・`code`（返事の `code` と同じ）。
  - `fields`：返事に `fields` があるときだけ。**項目の名前だけ**を、名前の順（昇順）に並べた配列。返事に `fields` がないときは、この項目を付けない。
  - **出さないもの**：返事の `detail`・`fields` の値（理由の文）・送られた値・`recipe`／`parent`（409 の返事に入るレシピの中身）。行の項目は、`time`・`level`・`msg` と上の 4 つだけ（ほかの項目を足すときは、先にここへ書く。テストは、ここにない項目が付いたら止まる）。
- 出す場所は `writeJSON` の 1 か所（道ごとに書かない）。400 番台の返事に渡す値は、`code` と項目の名前を答えられる型（`errorBody`・`conflictBody`・`parentConflictBody`）でなければならない。
- アクセスログの重さは変えない（400 番台は INFO のまま）。2xx・3xx・5xx・相手の切断（`status` 0）では、断った理由の行を出さない（5xx は ERROR の行がすでに理由を持つ）。
- ソースの中で DEBUG の重さで出す所は、この 1 か所だけ（足すときは、この節に場面を足してから）。例外は `parseLogLevel`：値 `debug` を slog の DEBUG の重さに読みかえるだけで、行は出さない。

### 2.9.2 場面

| 番号 | 場面 | 期待 |
| --- | --- | --- |
| DG1 | 下限が INFO（既定）で、400・401・404・409 になる要求を送る | `msg` が `refused` の行は **0 行**。アクセスログは今までどおり 1 行ずつ |
| DG2 | 下限が DEBUG で、登録にメールとパスワードの形がちがう本文を送る（400） | `refused` の行が**ちょうど 1 行**。`level` は DEBUG、`status` 400、`code` は `invalid`、`fields` は `["email","password"]`（名前の順）。`request_id` はアクセスログと同じ。アクセスログは INFO のまま 1 行で、`refused` の行のほうが先に出る |
| DG3 | DEBUG で、項目のない断り（札なしの 401・他人の 403・ない 404・メソッドちがいの 405・JSON でない 415・大きすぎる本文の 400） | どれも `refused` がちょうど 1 行。`status`・`code` が返事と同じ。`fields` の項目は**付かない** |
| DG4 | DEBUG で、`writeError` を通らない 409（編集の食いちがい・親の食いちがい） | `refused` がちょうど 1 行。`code` は `conflict`。返事に入るレシピのタイトル・材料の目印がログ全体に出ない |
| DG5 | DEBUG で、番号札が別のレシピで使われている 409（`fields` つき） | `fields` は `["idempotencyKey"]` |
| DG6 | DEBUG で、全部の道の壊れた入力の一括（`bsRoutes`）を流す | 400〜499 のアクセスログ 1 行ごとに、同じ `request_id` の `refused` がちょうど 1 行で、`status` が同じ。それ以外の `request_id` には 0 行。**数えた 400 番台が 1 以上**（0 件のまま合格にしない）。返事の本文の `code` と行の `code` が同じ |
| DG7 | DEBUG で、本文に知らないキー（目印 `LeakKeyXyz`）・値に目印を入れて断らせる | `fields` の名前は、サーバーが決めた名前だけ（返事の `fields` のキーと同じ集合）。目印はログ全体に出ない |
| DG8 | DEBUG にして、2.3 節の S1〜S6 を全部流し直す | パスワード・メール・札・クエリ・本文のバイトが、ログ全体に出ない |
| DG9 | DEBUG で、2xx（成功）・204・5xx（DB の不調）・panic の 500・相手の切断（X13） | `refused` は 0 行 |
| DG10 | DEBUG で、100 本を同時に送る（半分が 400 番台） | `refused` は 400 番台の数とちょうど同じ。`request_id` が 1 対 1 で合う。全部の行が JSON として読める |
| DG11 | 400 番台の返事に、`code` を答えられない値（ただの map など）を `writeJSON` に渡す | 下限が INFO でも DEBUG でも、ERROR の行を**ちょうど 1 行**出す（項目 `refused_without_code` が真。作りのまちがいを本番でも見つけるため）。`refused` の行は出さない。返事はそのまま返す。DG6 の一括は、この ERROR の行が 0 行であることも見る |
| DG12 | `COOKSHARE_LOG_LEVEL` が未設定・空・`info`・`INFO` | 起動する。DB を開いた行の `log_level` は `"info"`。400 を送っても `refused` は 0 行 |
| DG13 | `debug`・`DEBUG`・`Debug` | 起動する。`log_level` は `"debug"`。400 を送ると `refused` が 1 行 |
| DG14 | `debg`・` debug`・`debug `・`1`・`true`・`warn`・`error`・`trace`・`İnfo`（小文字にすると `i` になる別の字。純粋な関数の表で見る）・目印入りの 300,000 文字（Windows は、環境変数 1 つが約 32,767 文字までなので 30,000 文字。CI の Linux は 300,000 文字） | 終了コード 1。ERROR がちょうど 1 行（JSON）。入っていた値・目印がログに出ない。DB のファイルができていない。`JWT_SECRET` も短いときでも、行はこの 1 行だけ（先に確かめる） |
| DG15 | DEBUG のとき、ほかの行の重さ | `/api/healthz` の成功は INFO のまま。`http.Server` の `ErrorLog` は WARN のまま。DEBUG の行は `refused` だけ |
| DG16 | ソースに DEBUG で出す所が 1 か所だけ | 構文解析（go/parser）で、`Debug`・`DebugContext`・`slog.LevelDebug` を使う所を数え、決めた場所以外にあれば止まる |
| DG17 | `writeJSON` を通らない返事の出口（`WriteHeader` を直接呼ぶ所） | 構文解析で、直接呼ぶ所を全部拾い、決めた一覧（204・画面のファイルの 200・healthz の HEAD）以外にあれば止まる。`http.Error`・`http.NotFound` を使う所は 0 件（400 番台が `refused` の行なしで出る道を、作れなくする。DG6 の一括は、一括が届く状態しか見ないため） |
| DG18 | DEBUG で、400 番台の返事を書き出す途中で相手が切れる（書き出しに失敗） | `refused` はちょうど 1 行（断ると決めたことは残す）。今までどおり WARN「返事の書き出しに失敗」も 1 行 |
| DG19 | DEBUG で、札の確認のあとに呼ぶ人が消えた 401（`serverError` が 401 にする道） | `refused` がちょうど 1 行（`code` は `unauthorized`）。今までどおりの INFO の行も 1 行 |
| DG20 | DEBUG で、上限いっぱいの材料・手順が全部悪い本文（項目の理由がいちばん多くなる入力） | `refused` の 1 行は 1,000 字以内（項目の名前はサーバーが決めた数しかない。番号つきの名前を足して行が伸びたら止まる） |
| DG21 | 設計書とコードの名前 | この節に書いた `refused`・`COOKSHARE_LOG_LEVEL`・`log_level`・読める値（`debug`・`info`）が、コードの定数と同じ（設計書を読むテスト。片方だけ変えると止まる） |
| DG22 | 読めない値で止まるときの行（DG14）の中身 | 環境変数の名前（項目 `env`）・読める値の一覧（項目 `allowed`。配列）・**入っていた値の長さ（`value_len`。文字数）**が入る。前後の空白のように目に見えないまちがいに気づけるように。値そのものは出さない |
| DG23 | README の「ログを探す手順」に書いた `jq` の例 | テストが README から例の式を取り出し、DEBUG で動かして作った本物のログに 1 つずつ実行する。どの例も 1 行以上を返す（0 行なら止まる）。取り出した例が 0 個でも止まる。CI では `jq` がなければ失敗にする（飛ばして緑にしない） |

### 2.9.3 手元と AWS での使い方（文書に書くもの）

- README の「ログを探す手順」：Git Bash で、exe にして `COOKSHARE_LOG_LEVEL=debug ./cookshare.exe | tee app.log` → `jq` で、断った理由を見る・1 回の操作（`request_id`）で探す・1 人の操作（`user_id`）で探す・重さで探す・いまの設定（`log_level`）を見る。**手元で実際に打って確かめた（2026-12-06）出力から書いた**（PowerShell 5.1 では `jq` の式の二重引用符が消えるので、Git Bash で書く）。`app.log` は `.gitignore` に足した。README の例は、DG23 のテストが毎回実行する。
- AWS：CloudWatch Logs Insights で同じものを探す例を README に書く。EC2 で DEBUG に切りかえる手順は、systemd の一時の上書き（`/run` の下。EC2 の再起動で INFO に戻る）で、[infrastructure.md](infrastructure.md) の 5.6 節に、切りかえ・確かめ・戻しと、アプリの再起動が見張り・バックアップの自動処理と重なったときの表を書いた。4 回目のデプロイ（2026-12-07）で、本物で確かめた（結果は infrastructure.md の 9 節の 9）。
- EC2 の手順の表に必ず入れる場面（手順 × 自動処理。`scripts/check-runbook.mjs` が見る形で書く）：
  - **値を打ちまちがえた**：アプリが起動しない → systemd が 5 秒おきにやり直し、10 分に 5 回で止まる → 知らせのメールが届く。戻し方（上書きを消して起動し直す）を同じ表に書く。手順は、値を手で打たせず、コピーして貼る 1 行にする。
  - **切りかえの再起動が、1 分ごとの見張りと重なる**：数秒の間 `/api/healthz` が返らない。見張りは 3 回続かないと知らせないので、メールは出ない（出たら手順のまちがい）。
  - **切りかえの再起動が、1 時間ごとのバックアップと重なる**・**アプリの再起動で「戻し」（起動のたびの oneshot）がもう一度動くか**：unit を読んで確かめてから書く。
  - **戻し忘れ**：EC2 を再起動すると INFO に戻る。再起動しない間は DEBUG のまま（400 番台 1 回につき 1 行ふえる）。いまの設定は、動いているサーバーの環境変数で確かめる（DB を開いた行の `log_level` は起動のときの 1 行だけで、ログの回しのあとは残っていない。確かめ方の本体は infrastructure.md の 5.6 節の 3）。
  - **切りかえと戻しをくり返す**（手で打った起動し直しも、10 分に 5 回の数えに入る）・**ほかの手順でサーバーを止めている間に打つ**（止めておいたサーバーが動き出す）：レビュー（2026-12-06）で足した。
- 4 回目のデプロイ（2026-12-07）で確かめた（手元では確かめられない）：DEBUG にして本物の S3 に写真を付けても、AWS の部品が DEBUG の行を出さない（写真を替える 200 のとき、余計な行は 0。出るのは `refused` だけ）。

### 2.9.4 テストから見える形（契約）

- `setupLogging(w io.Writer)` は今までどおり（下限は INFO）。足すもの：`setupLoggingLevel(w io.Writer, level slog.Level)`（下限を決めて `slog.SetDefault` する）。
- `parseLogLevel(s string) (level slog.Level, name string, ok bool)`：環境変数の値を読む純粋な関数。`name` は `"debug"` か `"info"`。読めない値は `ok` が偽。
- 定数：`envLogLevel = "COOKSHARE_LOG_LEVEL"`・`refusedLogMsg = "refused"`。
- `realMain` は、`setupLogging(logOutput)` のすぐあとに `envLogLevel` を読み、読めなければ ERROR を 1 行出して 1 を返す。読めたら `setupLoggingLevel(logOutput, level)` を呼ぶ。
- handler のテストは、`slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))` で DEBUG にする（`NewHandler` は呼ばれた時点の `slog.Default()` を使う＝2.8 節）。
- `writeJSON(w, status, v)` の呼び方は変えない。400 番台のときに `v` から `code` と項目の名前を取り出す。

## 3. 守る決まり

- ログに書いた値は、あとで消せない。迷ったら出さない。
- テストは**ログの文を比べない**（日本語の文は変えやすい）。フィールドの名前と値だけを比べる。
- 時刻は `time` に入るが、テストでは時刻の値を比べない（`duration_ms` と同様に、形だけ）。

## 4. 作らないもの

- CloudWatch Logs に送る仕組み・ログの保存期間：1-4 で決めた（2026-11-13）。CloudWatch エージェントで送り、保存 30 日（[infrastructure.md](infrastructure.md) D6）。
- リクエストの本文・返事の本文のログ：個人の情報が入るので作らない。
- **DEBUG（調べるときの細かい行）のうち、断った理由の行のほか**（SQL の文・処理の途中の値など）：作らない。DEBUG の行は、断った理由の行だけを作った（2026-12-06。決まりの本体は 2.9 節）。
  - 経緯：ログを作ったとき（1-3.5）、4 つの段階〔ERROR・WARN・INFO・DEBUG〕と比べないまま、3 つで作っていた。「DEBUG は使わない」と決めた記録はない。400 番台で断ったとき、アクセスログには `status` しか出ず、断った理由（`code`・どの項目か）が残らなかったので、2026-12-06 に足した。
  - 見張り（`cookshare-health`）が 1 分ごとに呼ぶ `/api/healthz` の成功の行は、DEBUG にせず **INFO のまま出す**（2026-12-06 にユーザーが A で決定）。見張りが動いていた証拠がログに残り、行が途切れた時刻から、止まった時刻が分かるため。読むときは、`route` が `healthz` の行を除く。量は 1 日に約 1,440 行。
