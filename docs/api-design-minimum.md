# API・データ設計：動く最小の形

最終更新: 2026-11-06。場面の一覧（[scenarios-minimum.md](scenarios-minimum.md)）のテストを書く・作るときの約束。ここに書いてあることだけを、テストと実装の「入口」にする。

## 1. 共通

- 返事はすべて JSON（`Content-Type: application/json; charset=utf-8`）。日本語・絵文字はそのまま入れる。
- 日時は UTC の文字（`2026-11-06T06:07:31Z`）。
- 札は `Authorization: Bearer <アクセストークン>` で送る。
- **エラーの返事の形**：`{"code": "...", "detail": "人が読む日本語の文", "fields": {"欄の名前": "理由"}}`。`fields` は、欄ごとの理由があるときだけ入れる（なければ入れない）。
  - `code`：`invalid`（400）・`conflict`（409）・`bad_credentials`（401）・`too_many`（429）・`unauthorized`（401）・`forbidden`（403）・`not_found`（404）・`method_not_allowed`（405）・`unsupported_media_type`（415）・`server_error`（500）
  - `detail` は、日本語の決まった文にする。英語の内部の文や、相手が送った値をそのまま返さない。
- 欄ごとの文言（`fields` の値）は、SNS の機能定義書 4 節（`SNSliketwitter/docs/features/authentication.md`）と同じ。パスワードの確認用の欄はなく、「パスワードが一致しません」は使わない。
- 状態番号：入力のまちがい 400、札がだめ 401、重なり 409、ない 404、方法がちがう 405、JSON でない形 415、試しすぎ 429、想定外 500。

## 2. 道（エンドポイント）

| メソッド | パス | 札 | 内容 |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | 不要 | 登録。201 `{"user": ユーザー}`（札は返さない） |
| POST | `/api/auth/login` | 不要 | ログイン。200 `{"accessToken", "refreshToken", "user"}`。合わない 401（`bad_credentials`）、試しすぎ 429（`too_many`） |
| POST | `/api/auth/refresh` | 不要 | 取り直し。送る `{"refreshToken"}`。200 `{"accessToken"}`。だめなら 401（`unauthorized`、`detail`＝「もう一度ログインしてください」）。欄がない・空の文字（`""`）は 400（`fields.refreshToken`）。**空白だけの文字は「使えない札」として 401** |
| POST | `/api/auth/logout` | あってもなくてもよい | ログアウト。送る `{"refreshToken"}`。204（中身なし）。知らない・期限切れ・すでに使えない札・空白だけの札でも 204。欄がない・空の文字は 400。有効なアクセストークンがついていれば、その札の `jti` も使えなくする |
| GET | `/api/auth/me` | 必要 | 自分の情報。200 `{"user": ユーザー}` |
| POST | `/api/recipes` | 必要 | レシピの投稿。ヘッダー `Idempotency-Key`（任意。画面は必ずつける）。最初は 201 `{"recipe": 詳細}`。同じ人が同じキーで送り直したときは、作り直さず、最初と同じ内容を 200 で返す |
| GET | `/api/recipes` | 不要 | 一覧。`?before=<id>`（任意）。200 `{"items": [一覧の 1 件], "nextBefore": <id か null>}` |
| GET | `/api/recipes/{id}` | 不要 | 詳細。200 `{"recipe": 詳細}`。ない・数字でない・桁あふれの id は 404（`not_found`） |

- 道にないメソッド（例：`GET /api/auth/login`）は 405、ない道は 404。`/api/recipes/` のあとが**番号として読めない**もの（`abc`・空・`-1`・`+5`・`0`・`5/extra`・桁あふれ）は、**メソッドによらず 404**。番号として読めるもの（あってもなくても）に GET 以外を送ると 405（`Allow: GET`）。
- 本文が JSON でない形（`Content-Type` が `application/json` でない）は 415。壊れた JSON・64KB を超える本文は 400（`detail`＝「送られてきた内容を読み取れませんでした」）。
- `?before` が数字でない・0 以下・UTF-8 として読めない（`%FF` など）は 400。このアプリが読まない値は無視する。
- **2 回押しの番号札**：同じ人・同じ `Idempotency-Key` なら、**内容が別でも**、最初のレシピをそのまま 200 で返す（内容は見ない）。400 などで保存できなかった投稿は、キーを使い切らない（直して同じキーで送れる）。同時に送ったときは、201 が 1 つで、残りは 200。
  - **番号札の確認は、本文を読む前**（ログインの確認のすぐあと）に行う。最初の投稿が済んでいれば、2 回目の本文が壊れた JSON・64KB 超え・型のちがいでも、400 ではなく 200（最初の内容）を返す。
  - **同じ人・同じ番号札の処理は、1 本ずつ順番**（鍵は決まった数をハッシュで割りふる）。最初の投稿が処理中なら、2 本目は待って、終わった結果を見てから返す。待っている間に相手が切断したら、何もせずやめる。
  - **番号札の決まり**：前後の空白は取る。空（ヘッダーなし・空白だけ）は「番号札なし」。**1〜255 バイト**（文字数ではない）。UTF-8 として読めない字・制御文字（NUL をふくむ）・向きを変える字が入っていたら 400（`fields.idempotencyKey`）。
- **空と見なす字（前後から取る）**：空白（Unicode の空白）に加えて、見た目に何も出ない字（U+00AD・U+115F・U+1160・U+180E・U+200B〜U+200F・U+2060〜U+2064・U+3164・U+FEFF・U+FFA0）。タイトル・説明・材料の名前と量・手順・表示名のどれでも、**前後からこれを取る**（途中の字は変えない）。取った結果が空なら「空」と同じに扱う（旗の絵文字は末尾が書式の字で終わるので、書式の字を全部は取らない）。
- **使えない字（どの文字の欄でも 400。`fields.<欄>` ＝「使えない文字がふくまれています」）**：UTF-8 として読めない並び・制御文字（改行・復帰・タブは、途中なら使える）・向きを変える字（U+202A〜U+202E・U+2066〜U+2069）。取りのぞく処理と判定は 1 か所にまとめ、全部の文字欄が通る。
- **空の行は取りのぞく**：手順は空の文字（前後の空白だけのものもふくむ）を、材料は名前も量も空の行を取りのぞく。名前が空で量だけある行は 400（`fields.ingredients`）。取りのぞいて 0 行・0 個は 400。`position` は、取りのぞいたあとの順で 0 から。

## 3. 送るもの・返すもの

**ユーザー**：`{"id", "username", "displayName", "email", "createdAt"}`。パスワード・ハッシュは、どの返事にも入れない。

**登録**：`{"email", "password", "username", "displayName"}`。

**ログイン**：`{"email", "password"}`。

**レシピの投稿**：

```json
{
  "title": "肉じゃが",
  "description": "（任意）",
  "ingredients": [{"name": "鶏もも肉", "amount": "300g"}],
  "steps": ["切る", "煮る"],
  "cookingMinutes": 30,
  "servings": 2
}
```

`description`・`cookingMinutes`・`servings` は書かなくてもよい（返事では、書いていなければ `description` は `""`、あとの 2 つは `null`）。

**レシピの詳細（`recipe`）**：`{"id", "title", "description", "ingredients": [{"name", "amount"}], "steps": [文字], "cookingMinutes", "servings", "author": {"id", "username", "displayName"}, "createdAt"}`。`ingredients`・`steps` は**入れた順**。

**一覧の 1 件**：`{"id", "title", "authorDisplayName", "ingredientCount", "createdAt"}`。手順の全文は入れない。新しい順（`id` の大きい順）、1 回に **20 件**まで。`nextBefore` は、その回の最後の `id`。**続きがなければ `null`**（最後のページがちょうど 20 件のときも `null`。サーバーは 21 件読んで、21 件目があるかで決める）。続きは `?before=<nextBefore>`。

## 4. 札の決まり

- アクセストークン：HS256 の JWT。`sub`（ユーザーの `id` を**文字にしたもの**。JWT の決まりどおり）・`jti`（札ごとにちがう）・`iat`・`exp`（発行から **15 分**）。時計のずれの許しはなし（`exp` をすぎたらすぐ 401）。HS256 以外（HS384 や `alg=none`）は 401。
- リフレッシュトークン：ランダムな UUID（バージョン 4）の文字。有効期間は発行から **7 日**。ログインのたびに新しく作り、取り直しでは入れかえない。DB には **SHA-256 の 16 進 64 文字**だけを置き、元の文字は置かない。
- ログアウトしたアクセストークンは、`jti` を記録して使えなくする。
- ログインの失敗：同じメールアドレス（小文字にして数える）で **5 回**続けて失敗すると、その 5 回目の失敗の時刻から **1 分**、正しいパスワードでも 429。**ちょうど 1 分たった時刻で通る**（59 秒は 429）。ロック中の試し（429 になった試し）は、回数に数えず、ロックの期間も延ばさない。登録されていないメールも同じように数える。成功すると回数は 0 に戻る。同時に失敗が重なっても、数えるのは 1 行（`login_attempts`）で、500 にならない。
- 札を確かめている途中で DB が失敗したときは、401 でなく **500**。
- **同じメールのログインは、1 本ずつ順番に処理する**（ロックの確認 → パスワードの照合 → 失敗の記録、と、成功時の回数の消去まで）。同時に何十本送っても、照合されるのは 5 回まで（6 回目からは 429）。順番にするための鍵は、メールの値で 64 個に割りふる（でたらめなメールで鍵が増え続けないように）。鍵を待っている間に相手が切断したら、パスワードを照合せずに、そのまま終わる（失敗としても数えない）。
- **期限は、秒の途中なら次の秒に切り上げる**（ロックの終わり・アクセストークンの `exp`・リフレッシュトークンの期限）。切り捨てると、約束より最大 1 秒短くなるため。作成日時（`createdAt` など）は今までどおり秒に切り捨て。

## 5. データ（SQLite の表）

テストが DB の中身を確かめるときに使う、表と列の名前。

| 表 | 列 |
| --- | --- |
| `users` | `id`（自動の番号）・`email`（小文字で保存）・`password_hash`（bcrypt）・`username`・`username_lower`（ユニーク）・`display_name`・`created_at` |
| `refresh_tokens` | `id`・`user_id`・`token_hash`（SHA-256 の 16 進 64 文字）・`revoked`（0 か 1）・`expires_at` |
| `revoked_tokens` | `jti`・`expires_at` |
| `login_attempts` | `email`（小文字）・`failed_count`・`locked_until`（なければ NULL）・`updated_at` |
| `recipes` | `id`・`user_id`・`title`・`description`・`cooking_minutes`・`servings`・`created_at` |
| `recipe_ingredients` | `id`・`recipe_id`・`position`（0 から）・`name`・`amount` |
| `recipe_steps` | `id`・`recipe_id`・`position`（0 から）・`body` |
| `idempotency_keys` | `user_id`・`key`・`recipe_id`・`created_at`（`user_id` と `key` の組でユニーク） |

- メールアドレス・ユーザー名の重なりは、DB のユニーク制約で守る（調べたあとに同時に先に入れられても、500 にならず 409）。重なりの確認は、メールとユーザー名を **1 回の問い合わせ**で調べる（2 回に分けると、間に別の登録が入って、片方しか返らないことがある）。調べたあとに同時に先に入れられて、ユニーク制約に断られたときは、DB のエラーの文（`users.email`・`users.username_lower`）で重なった欄を決め、もう一度調べて両方の欄を返す（調べ直しに失敗しても、エラーの文から決めた欄は返す）。
- **古い行の掃除**：起動時と 1 時間ごとに、次の行を消す。何回動かしても同じ結果になる。期間は、ログインの期限（リフレッシュトークンの 7 日）に合わせる。

  | 表 | 消す行 |
  | --- | --- |
  | `revoked_tokens` | 期限（`expires_at`）をすぎたもの |
  | `refresh_tokens` | 期限をすぎたもの（取り消し済みも） |
  | `login_attempts` | ロックが明けたもの。ロックされないまま、最後の失敗から **7 日**たったもの（失敗の回数は、7 日で忘れる。掃除がまだ走っていなくても、失敗を数えるときに 7 日たった行は 0 から数え直すので、結果は同じ） |
  | `idempotency_keys` | 作ってから **7 日**たったもの（レシピは消さない）。7 日たった同じ番号札は、新しい投稿として扱う |
- **止めるとき**：終了の合図（Ctrl+C・SIGTERM）を受けたら、新しい接続を断り、送っている途中の返事を最長 **10 秒**待つ。そのあとで掃除を止め、**DB は最後に閉じる**。待ちきれなかったとき・起動に失敗したとき（ポートが使われている、など）は、終了コード 1 で終わる。**待ちきれずに強制終了したときは、まだ動いていた処理が 500 になる・返事が切れることがある**（10 秒たっても終わらない処理を、打ち切るための決まり）。止めている間に 2 回目の Ctrl+C を押したら、すぐ強制終了できる。
- レシピ・材料・手順は、1 つのまとまり（トランザクション）で保存する。途中で失敗したら、どれも残さない。
- 一覧・詳細で表を引くとき、1 件ごとに引き直さない（件数が増えても、引く回数が増えない）。

## 6. Go の入口（テストが使うもの）

テストは、次のものだけを入口にする（実装は、これに合わせて作る）。

```go
// 時計。テストでは進められるものを差しかえる
type Clock interface{ Now() time.Time }

// アプリ全体（全部の道）を返す。札の署名の鍵（jwtSecret）を渡す
func NewHandler(store *Store, clock Clock, jwtSecret string) http.Handler

// DB を開く（すでにある。表がなければ作る）
func OpenStore(dsn string) (*Store, error)
func fileDSN(path string) string

// テストが DB の中身を確かめるための入口
func (s *Store) DB() *sql.DB

// 古い行の掃除（5 節）。now は「いま」の時刻
func (s *Store) Cleanup(now time.Time) error

// サーバーを動かし、ctx が終わったら途中の返事を最長 grace 待って、掃除を止め、DB を最後に閉じる（5 節）
func runServer(ctx context.Context, srv *http.Server, ln net.Listener, store *Store, clock Clock, grace time.Duration) error
```

入力の確認は、次の純粋な関数（DB も時計も使わない）。戻りの文字列が空なら正しい。

```go
// 前後の空白を取った形を返す
func validateEmail(raw string) (normalized, msg string)
func validatePassword(pw string) (msg string)
func validateUsername(raw string) (normalized, msg string)
func validateDisplayName(raw string) (trimmed, msg string)
```

- `msg` は、欄ごとの文言（SNS の機能定義書 4 節と同じ）。
- `validateEmail` は、前後の空白（半角・全角スペース・改行・タブ）を取りのぞいてから確かめる。小文字にはしない（DB に保存するときに小文字にする）。
- `validateUsername` は、前後の空白を取らない（半角英数字と `_` 以外は、空白もふくめて形のまちがい）。
- `validateDisplayName` は、前後の「空と見なす字」（全角スペース・改行・見えない字もふくむ）を取りのぞいた形を返す。使えない字（制御文字・向きを変える字）は `textBadChars`。
- 札を作る・確かめる部品とパスワードのハッシュは、HTTP 越しの場面（R・L・T・O・RF）で確かめる。
