# API・データ設計：動く最小の形

最終更新: 2026-11-06。場面の一覧（[scenarios-minimum.md](scenarios-minimum.md)）のテストを書く・作るときの約束。ここに書いてあることだけを、テストと実装の「入口」にする。

## 1. 共通

- 返事はすべて JSON（`Content-Type: application/json; charset=utf-8`）。日本語・絵文字はそのまま入れる。
- 日時は UTC の文字（`2026-11-06T06:07:31Z`）。
- 札は `Authorization: Bearer <アクセストークン>` で送る。
- handler まで届いた返事には、成功・失敗を問わず、ヘッダー `X-Request-Id`（サーバーが作る 16 進 16 文字）が付く。画面で困ったとき、この id を伝えてもらえば、サーバーのログ（[scenarios-logging.md](scenarios-logging.md)）から探せる。クライアントが送ってきた `X-Request-Id` は使わない。
- `/api` の返事には、成功・失敗を問わず `Cache-Control: no-store` が付く（札や個人の中身を、ブラウザにも CloudFront にも残させない。[scenarios-web.md](scenarios-web.md) の W16）。
- **エラーの返事の形**：`{"code": "...", "detail": "人が読む日本語の文", "fields": {"欄の名前": "理由"}}`。`fields` は、欄ごとの理由があるときだけ入れる（なければ入れない）。
  - `code`：`invalid`（400）・`conflict`（409）・`bad_credentials`（401）・`too_many`（429）・`unauthorized`（401）・`forbidden`（403）・`not_found`（404）・`method_not_allowed`（405）・`unsupported_media_type`（415）・`server_error`（500）・`unavailable`（503。`/api/healthz` で DB を読めないときだけ）
  - `detail` は、日本語の決まった文にする。英語の内部の文や、相手が送った値をそのまま返さない。
- 欄ごとの文言（`fields` の値）は、SNS の機能定義書 4 節（`SNSliketwitter/docs/features/authentication.md`）と同じ。パスワードの確認用の欄はなく、「パスワードが一致しません」は使わない。
- 状態番号：入力のまちがい 400、札がだめ 401、重なり 409、ない 404、方法がちがう 405、JSON でない形 415、試しすぎ 429、想定外 500、healthz で DB を読めない 503。**返事を書き出し始めたあとの想定外**は、500 の JSON を足さず、接続ごと切る（相手には通信の失敗として届く。200 の本文にエラーの JSON が続いて、成功と取りちがえないため）。

## 2. 道（エンドポイント）

| メソッド | パス | 札 | 内容 |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | 不要 | 登録。201 `{"user": ユーザー}`（札は返さない） |
| POST | `/api/auth/login` | 不要 | ログイン。200 `{"accessToken", "refreshToken", "user"}`。合わない 401（`bad_credentials`）、試しすぎ 429（`too_many`）。パスワードを確かめたあと札を出す前に利用者が消えたときも 401（`bad_credentials`。決まりの本体は api-design-stage3.md の 14 節の 3-6〔G17〕） |
| POST | `/api/auth/refresh` | 不要 | 取り直し。送る `{"refreshToken"}`。200 `{"accessToken"}`。だめなら 401（`unauthorized`、`detail`＝「もう一度ログインしてください」）。欄がない・`null`・空の文字（`""`）は 400（`fields.refreshToken`）。**空白だけの文字・文字でない値（数〔1e999 のように範囲外の大きな数もふくむ〕・配列・`{}`・`true`）・形のちがう文字（NUL を含むなど）は「使えない札」として 401**。本文の中の壊れた字（UTF-8 として読めない並び・対でないサロゲート）は、本文全体が 400 |
| POST | `/api/auth/logout` | あってもなくてもよい | ログアウト。送る `{"refreshToken"}`。204（中身なし）。知らない・期限切れ・すでに使えない札・空白だけの札・**文字でない値（数〔1e999 のように範囲外の大きな数もふくむ〕・配列・`{}`・`true`）や形のちがう文字（NUL を含むなど）の札**でも 204（「使えない札」として扱い、保存は何も変わらず、ほかの人の札も生きている）。欄がない・`null`・空の文字は 400。本文の中の壊れた字（UTF-8 として読めない並び・対でないサロゲート）は、本文全体が 400。有効なアクセストークンがついていれば、その札の `jti` も使えなくする |
| GET | `/api/auth/me` | 必要 | 自分の情報。200 `{"user": ユーザー}` |
| POST | `/api/recipes` | 必要 | レシピの投稿。ヘッダー `Idempotency-Key`（任意。画面は必ずつける）。最初は 201 `{"recipe": 詳細}`。同じ人が同じキーで送り直したときは、作り直さず、最初のレシピを 200 で返す（**返す内容は「いまの内容」**。最初のあとに編集されていれば、編集後の内容）。消されていれば 404 |
| GET | `/api/recipes` | 不要 | 一覧。`?sort=created`（既定）・`?sort=updated`・`?sort=arranged`（アレンジが多い順。api-design-arrange.md 9 節）、`?before=<目印>`（任意）。200 `{"items": [一覧の 1 件], "nextBefore": <目印か null>}`。`sort` が上の 3 つ以外（空・大文字を含む）は 400（`fields.sort`） |
| GET | `/api/recipes/{id}` | 不要 | 詳細。200 `{"recipe": 詳細}`。ない・数字でない・桁あふれの id は 404（`not_found`） |
| PUT | `/api/recipes/{id}` | 必要 | 編集（全項目を置きかえる）。本人だけ（他人は 403）。200 `{"recipe": 詳細}`。読んだ `version` が古ければ 409（下の「編集と削除」） |
| DELETE | `/api/recipes/{id}` | 必要 | 削除。本人だけ（他人は 403）。204。すでにない・消えている id は 404 |
| GET・HEAD | `/api/healthz` | 不要 | 生きているかの確認。DB のアプリの表を 1 件読むだけ（書き込まない）。読めれば 200 `{"status":"ok"}`、読めなければ 503（`unavailable`）。ほかのメソッドは 405（`Allow: GET, HEAD`）。[scenarios-web.md](scenarios-web.md) の H1〜H4 |

- 道にないメソッド（例：`GET /api/auth/login`）は 405、ない道は 404。`/api/recipes/` のあとが**番号として読めない**もの（`abc`・空・`-1`・`+5`・`0`・`5/extra`・桁あふれ）は、**メソッドによらず 404**。番号として読めるもの（あってもなくても）に GET・PUT・DELETE 以外を送ると 405（`Allow: GET, PUT, DELETE`）。
- 本文が JSON でない形（`Content-Type` が `application/json` でない）は 415。壊れた JSON・上限（**レシピの投稿は 128KB**。アレンジの写しが付くため＝api-design-arrange.md 3 節。ほかの道は 64KB）を超える本文は 400（`detail`＝「送られてきた内容を読み取れませんでした」）。
- **`?before` の箇条（`?` の値の 400 の決まり）**：`?before` が数字でない・0 以下・UTF-8 として読めない（`%FF` など）は 400。**UTF-8 として読めない・壊れた `%` の値（`before` でも `sort` でも）は、`fields` なしの 400**（返事の `detail` は「送られてきた内容を読み取れませんでした」）。形のまちがい（数字でない・0 以下・`sort` の知らない値）は `fields.before`・`fields.sort` つきの 400。**`sort` を先に見る**ので、`sort` が知らない値で `before` が壊れているとき（`sort=foo&before=%FF`）は `fields.sort` つき。このアプリが読まない値（`?x=%FF`）は無視する。**この「`?` の値の 400」の決まりの本体はこの行だけ。ほかの文書（`sort=arranged` の箇条・scenarios-minimum.md E4・scenarios-arrange.md SR12）は、ここを参照するだけにして、`fields` の有無や `detail` の文言を書き写さない。**
- **2 回押しの番号札**：同じ人・同じ `Idempotency-Key` なら、**内容が別でも**、最初のレシピを 200 で返す（内容は見ない。**返すのは「いまの内容」**で、編集されていれば編集後。消されていれば作り直さず 404。[scenarios-edit-delete.md](scenarios-edit-delete.md) の D8）。400 などで保存できなかった投稿は、キーを使い切らない（直して同じキーで送れる）。同時に送ったときは、201 が 1 つで、残りは 200。
  - **番号札の確認は、本文を読む前**（ログインの確認のすぐあと）に行う。最初の投稿が済んでいれば、2 回目の本文が壊れた JSON・上限超え（128KB）・型のちがい・`Content-Type` のちがい（415 になるはずのもの）でも、400・415 ではなく 200（最初の内容）を返す。
  - **処理の順番**（鍵を持つ時間を、DB の処理だけの短い間にするため）：①鍵なしで、済んでいるか確かめる（済んでいれば 200）②本文を読む（まちがいは、まだ返さず覚えておく。読むのが遅い相手に、鍵を持たせたままにしない）③鍵を取る④鍵の中でもう一度確かめる（済んでいれば 200。済んでいなければ、覚えておいたまちがいを返す）⑤確認・保存。
  - **同じ人・同じ番号札の処理は、1 本ずつ順番**（鍵は決まった数をハッシュで割りふる。別の人が、たまたま同じ鍵に当たっても、待つのは DB の処理の間だけ）。最初の投稿が処理中なら、2 本目は待って、終わった結果を見てから返す。鍵を待っている間に相手が切断したら、何も保存せずやめる（本文を読み終えたあとに待つので、切断に気づける。ただし上限（128KB）を超えた本文は最後まで読まないので、そのときは気づけず、鍵が空くまで待つ）。
  - **番号札の決まり**：前後の空白は取る。空（ヘッダーなし・空白だけ）は「番号札なし」。**1〜255 バイト**（文字数ではない）。UTF-8 として読めない字・制御文字（NUL をふくむ）・向きを変える字が入っていたら 400（`fields.idempotencyKey`）。
- **空と見なす字（前後から取る）**：空白（Unicode の空白）に加えて、見た目に何も出ない字（U+00AD・U+115F・U+1160・U+180E・U+200B〜U+200F・U+2060〜U+2064・U+3164・U+FEFF・U+FFA0）。タイトル・説明・材料の名前と量・手順・表示名・**メールアドレス**のどれでも、**前後からこれを取る**（途中の字は変えない。旗の絵文字は末尾が書式の字で終わるので、書式の字を全部は取らない）。
- **見えない字だけなら空**：前後を取ったあと、残りが「見えない字」だけなら「空」と同じに扱う。見えない字＝上の字に加えて、書式の字（Unicode の Cf）・表示されない字（Other_Default_Ignorable_Code_Point）・異体字の選択（Variation_Selector）・点字の空白（U+2800）。例：U+061C・U+034F・U+17B4・U+180B〜U+180D・U+FE0F だけ。旗や ZWJ の絵文字は、目に見える字をふくむので空にならない。
- **使えない字（どの文字の欄でも 400。`fields.<欄>` ＝「使えない文字がふくまれています」。メールは「正しいメールアドレスを入力してください」）**：UTF-8 として読めない並び・制御文字（改行・復帰・タブは、説明や手順の途中なら使える）・向きを変える字（U+202A〜U+202E・U+2066〜U+2069）。**メールは、さらに途中に見えない字・空白があっても 400**（見た目が同じで中身がちがうメールを作らせない）。取りのぞく処理と判定は 1 か所にまとめ、全部の文字の欄が通る（ユーザー名は半角英数字と `_` だけ、パスワードは表示しない）。ログインのメールも同じ取り方をする。
- **黙って別の字に化ける本文は、読む前に 400**（2026-11-10）：本文の中に、UTF-8 として読めない並び（U+D800 を UTF-8 で書いた `ED A0 80` など）や、**対になっていないサロゲートの `\u` エスケープ**（`\ud800` だけ・`\ud800a`・`\udc00` だけ）があると、Go の JSON が黙って U+FFFD（�）に置きかえて、入れた字とちがう字で保存してしまう（パスワードなら別の字でも同じパスワードになる）。そのため、本文を読む入口（`decodeStrict`）で断り、`code` ＝ `invalid`・`detail` ＝「送られてきた内容を読み取れませんでした」の 400 にする（どの API の本文も同じ。ログインの本文もふくむ）。対になっている（絵文字など）ものと、バックスラッシュそのものを書いた `\\ud800` は通る。画面でも同じ字を「使えない文字」として止める。
- **空の行は取りのぞく**：手順は空の文字（前後の空白だけのものもふくむ）を、材料は名前も量も空の行を取りのぞく。名前が空で量だけある行は 400（`fields.ingredients`）。取りのぞいて 0 行・0 個は 400。`position` は、取りのぞいたあとの順で 0 から。**`null` の行（`ingredients: [null, …]`・`steps: [null, …]`）は、空の行と同じに取りのぞく**（名前と量が `null` の行も同じ。2026-11-21 にユーザーが決定。失う入力がなく、投稿の本文でも `parentCopy` の中でも同じ扱いにしているため。この決まりの本体はここだけ。確かめ方は docs/scenarios-broken-inputs.md の 4 節）。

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

`description`・`cookingMinutes`・`servings` は書かなくてもよい（返事では、書いていなければ `description` は `""`、あとの 2 つは `null`）。**省略できる欄の `null` は、書かないのと同じ**（2026-11-21 に明文化。コードはもとからそう動いていた）：レシピの `description`・`cookingMinutes`・`servings`・材料の `amount`、作ってみたの `tip`・`note`・`reasons`、アレンジの `parentCopy`。必須の欄（`title`・`ingredients`・`steps`・`result`・`version` など）の `null` は 400。この決まりの本体はここだけ（確かめは `backend/broken_inputs_sweep_test.go` の `TestBrokenSweep_OptionalNullsMeanOmitted`）。

**レシピの詳細（`recipe`）**：`{"id", "title", "description", "ingredients": [{"name", "amount"}], "steps": [文字], "cookingMinutes", "servings", "author": {"id", "username", "displayName"}, "createdAt", "updatedAt", "version"}`。`ingredients`・`steps` は**入れた順**。`version` は整数（作ったとき 1、編集が成功するたびに +1）。`updatedAt` は作ったとき `createdAt` と同じ、編集のたびに「いま」になる。

**一覧の 1 件**：`{"id", "title", "authorDisplayName", "ingredientCount", "createdAt", "updatedAt", "childCount", "isArrangement", "kind", "photo", "favorites"}`（`photo`＝写真。決まりは photo-design.md の 3 節。`favorites`＝お気に入りの数。第 3 段階 3-4 で足した。決まりは api-design-stage3.md の 6 節「お気に入り・コメント（3-4）」。`childCount`＝直接の子の数・`isArrangement`＝アレンジ版か。2-7 で足した。api-design-arrange.md 9 節。`kind`＝アレンジ・リベンジ版の種類。第 3 段階 3-2 の PR ②で足した。決まりは api-design-stage3.md の 3 節「arrange.kind（詳細）と枝の kind（家系図）」の箇条）。手順の全文・`version` は入れない。1 回に **20 件**まで。**続きがなければ `nextBefore` は `null`**（最後のページがちょうど 20 件のときも `null`。サーバーは 21 件読んで、21 件目があるかで決める）。続きは `?before=<nextBefore>`。

- **`sort=created`（既定）**：新しい順（`id` の大きい順）。`nextBefore` は、その回の最後の `id`（数字）。`before` も数字（今までどおり。数字でない・0 以下は 400）。
- **`sort=updated`**：更新順（`updatedAt` の新しい順。同じ秒のときは `id` の大きい順）。`nextBefore` と `before` は「`<更新時刻の秒（UTC のエポック秒）>-<id>`」の文字（例：`1794209590-42`）。この形でないもの・id が 0 以下・桁あふれ・**9999 年を超える秒（253402300800 以上）は 400**（`fields.before`）。続きの読み込みで、飛ばし・重複が出ない（同じ秒のレシピが何件あっても）。
- 読み進める途中で編集が入ると、そのレシピが先頭に動く（2026-11-09 に決定：**飛ばしを認める**）。500 にはならない。
  - まだ読んでいない続きのレシピが編集されると、そのレシピは続きに**出ない**（先頭へ動いたため）。読み終えた分が編集されて先頭へ動いたときは、続きに同じレシピが**もう一度出ることがある**ので、画面が `id` で 1 つにまとめる。
  - 飛ばされたレシピは、先頭から読み直せば 1 番上にある。画面（1-2）は、更新順で読み進めている間に「更新があります。先頭から読み直す」を出せるようにする。
- **`sort=arranged`**（2-7）：アレンジが多い順。`nextBefore` と `before` は「`<子の数>-<id>`」の文字（例：`3-42`）。この形でないものは 400（上の「`?before` の箇条」の決まり）。数え方・続きの決まりは [api-design-arrange.md](api-design-arrange.md) の 9 節。
- `sort` と `before` の形が合わない（`sort=created` に `1794209590-42` など）は 400。

## 3.1 編集と削除

**編集の送るもの**：レシピの投稿と同じ欄（`title`・`description`・`ingredients`・`steps`・`cookingMinutes`・`servings`）に、`version`（整数。**必須**。読んだ詳細の `version`）を足す。**全項目を置きかえる**（書かなかった任意の欄は、空に戻る）。`id`・`author`・`user_id`・`userId`・`createdAt`・`updatedAt`・`parentRecipeId` など、ほかの欄を送っても無視する（本人以外にはならない・作成日時は変わらない）。`Idempotency-Key` は使わない（あっても無視）。

- **確認の順番**：①id が番号として読めない（404。**札より先**。番号として読めないものは、メソッドと札のあるなしによらず 404 という既存の決まりのため）②札（401）③レシピがない（404）④本人か（403）⑤本文の形・入力の確認（400・415。投稿と同じ。`version` がない・整数でない（`1.0`・文字・桁あふれ）・1 未満は 400、`fields.version`）⑥トランザクションの中で、いまの `version` と比べる（**ちがえば 409。いまより大きい `version` も 409**）⑦置きかえて、`version` を +1、`updatedAt` を更新して、200。**⑥までの失敗では何も変わらない**。
- **409（`conflict`）**：`{"code": "conflict", "detail": "ほかの画面で先に変更されました。…", "recipe": いまの詳細}`。**何も変えない**（`version` も +1 しない）。`recipe` は画面が自分の入力と比べるためのもの。登録の 409 には `recipe` は入らない。
- **同じ `version` の編集を 2 本同時に送る**：200 が 1 つ、409 が 1 つ。後の人が前の人の編集を消さない。
- 材料・手順は、古い行を消して新しい行を入れる。レシピの更新と一緒に 1 つのまとまり（トランザクション）で行う。途中で失敗したら、すべて元のまま。
- 編集と削除が同時になったら、どちらが先でも、「レシピが消えたのに材料だけ残る」「消えたレシピが生き返る」にならない。**編集が先に着いたら、編集は 200、そのあと削除も 204（両方成功）。削除が先に着いたら、削除は 204、編集は 404。** 削除は、自分のレシピを消すだけなので、どの順番でも成功する（409 にはならない）。
- 編集しても、`id`・`user_id`・`created_at` は変えない（アレンジの `parent_recipe_id`・`base_snapshot` を足したあとも、編集で変えない）。

**削除**：レシピと、その材料・手順を 1 つのまとまりで消す。204（中身なし）。2 回目は 404（`not_found`）。同時に 2 本送ったら、204 が 1 つ、404 が 1 つ。途中で失敗したら、すべて残る。レシピの `id` は、消したあとで別のレシピに使い回さない。

**投稿のキーと削除**：`Idempotency-Key` の行は、レシピを消しても消さない（掃除は 7 日のまま）。**消したレシピのキーで投稿を送り直すと、作り直さず 404**（`not_found`）。消したものを黙って生き返らせないため。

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
| `recipes` | `id`（消したあとも使い回さない）・`user_id`・`title`・`description`・`cooking_minutes`・`servings`・`created_at`・`updated_at`（作ったとき `created_at` と同じ）・`version`（作ったとき 1） |
| `recipe_ingredients` | `id`・`recipe_id`・`position`（0 から）・`name`・`amount` |
| `recipe_steps` | `id`・`recipe_id`・`position`（0 から）・`body` |
| `idempotency_keys` | `user_id`・`key`・`recipe_id`・`created_at`（`user_id` と `key` の組でユニーク）。**`recipe_id` はレシピとつなげない**（レシピを消しても行は残り、消したレシピのキーは 404 になる） |

- メールアドレス・ユーザー名の重なりは、DB のユニーク制約で守る（調べたあとに同時に先に入れられても、500 にならず 409）。重なりの確認は、メールとユーザー名を **1 回の問い合わせ**で調べる（2 回に分けると、間に別の登録が入って、片方しか返らないことがある）。調べたあとに同時に先に入れられて、ユニーク制約に断られたときは、DB のエラーの文（`users.email`・`users.username_lower`）で重なった欄を決め、もう一度調べて両方の欄を返す（調べ直しに失敗しても、エラーの文から決めた欄は返す）。
- **古い行の掃除**：起動時と 1 時間ごとに、次の行を消す。何回動かしても同じ結果になる。期間は、ログインの期限（リフレッシュトークンの 7 日）に合わせる。

  | 表 | 消す行 |
  | --- | --- |
  | `revoked_tokens` | 期限（`expires_at`）をすぎたもの |
  | `refresh_tokens` | 期限をすぎたもの（取り消し済みも） |
  | `login_attempts` | ロックが明けたもの。ロックされないまま、最後の失敗から **7 日**たったもの（失敗の回数は、7 日で忘れる。掃除がまだ走っていなくても、失敗を数えるときに 7 日たった行は 0 から数え直すので、結果は同じ） |
  | `idempotency_keys` | 作ってから **7 日**たったもの（レシピは消さない）。7 日たった同じ番号札は、新しい投稿として扱う |
- **止めるとき**：終了の合図（Ctrl+C・SIGTERM）を受けたら、新しい接続を断り、送っている途中の返事を最長 **10 秒**待つ。そのあとで掃除を止め、**DB は最後に閉じる**（待ち受けのほうが先に止まったときも、同じ待ち時間を取ってから閉じる）。待ちきれなかったとき・起動に失敗したとき（ポートが使われている、など）は、終了コード 1 で終わる。**待ちきれずに強制終了したときは、まだ動いていた処理が 500 になる・返事が切れることがある**（10 秒たっても終わらない処理を、打ち切るための決まり）。止めている間に 2 回目の Ctrl+C を押したら、すぐ強制終了できる。
- レシピ・材料・手順は、1 つのまとまり（トランザクション）で保存する。途中で失敗したら、どれも残さない。
- **前の形の DB を開いたときの移行**（起動のたびに、1 つのトランザクションで。2 回目以降・2 プロセス同時でも成功する）：`recipes` に `updated_at`・`version` を足す（既存の行は `updated_at`＝`created_at`、`version`＝1）。`idempotency_keys` はレシピとのつながりを外した形に作り直す（行は全部写す）。更新順の索引 `recipes_updated_id (updated_at, id)` を作る。前の版のバイナリが `updated_at` を書かずに投稿した行（空）は、起動のたびに `created_at` で埋め、さらにトリガー `recipes_fix_empty_updated_at`（投稿の直後に空なら埋める）でも直す。
- 一覧・詳細で表を引くとき、1 件ごとに引き直さない（件数が増えても、引く回数が増えない）。

## 6. Go の入口（テストが使うもの）

テストは、次のものだけを入口にする（実装は、これに合わせて作る）。

```go
// 時計。テストでは進められるものを差しかえる
type Clock interface{ Now() time.Time }

// アプリ全体（全部の道）を返す。札の署名の鍵（jwtSecret）を渡す
func NewHandler(store *Store, clock Clock, jwtSecret string) http.Handler

// 画面のファイル（web。index.html・assets/ を直下に持つ）も配るアプリ全体。nil・index.html なしは NewHandler と同じ。
// realMain は、パッケージの変数 webFiles fs.FS（本番は埋め込み）を渡す（scenarios-web.md）
func NewHandlerWithWeb(store *Store, clock Clock, jwtSecret string, web fs.FS) http.Handler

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
