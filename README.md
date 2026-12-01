# CookShare

レシピを投稿し、ほかの人がアレンジして作ると**家系図**で枝が伸びていく、レシピ共有 Web アプリ。上級提出課題として作る（学習目的）。

**特徴**

- 自分のレシピが誰かにアレンジされ、**家系図**で広がっていくのが見える
- 親と子の**材料の差分**を色で見分けられる
- 失敗も、ワンタップで記録できる。元の投稿者へのヒントになる

## いまの状態

Go ＋ Vue ＋ SQLite で作っています。3 つの段階に分けて作っています。

| 段階 | 中身 | 状態 |
| --- | --- | --- |
| 第 1 段階 | レシピの投稿・編集・削除、画面、AWS への 1 回目のデプロイ | ✅ 済み |
| 第 2 段階 | アレンジ・差分・家系図・一覧の「アレンジが多い順」。作成数・DB の大きさの上限（429）。手元の通しの確認（e2e）も済み | ✅ 済み |
| 第 3 段階 | 「作ってみた」・みんなのコツ・リベンジ版・マイ記録・お気に入り・コメント・フォロー・写真（3-3 は画面まで済み。3-4 お気に入り・コメントと 3-6 フォローは、サーバーと画面まで作った〔PR 前〕。3-5 写真はサーバー・画面・Terraform まで。本物の AWS ではまだ動かしていない） | 🔧 手元では全部作った（3-4・3-6 は PR の前。3-5 の写真は本物の AWS でまだ） |
| 仕上げ | 4-1 全体の見直し（過去のレビューの指摘の型で、全部のコードと文書を洗い直す）・4-2 通しの確認・4-2.5 負荷テスト | 🔧 4-1 の直しの最中（必須は全部直した。推奨・小さいを直している） |
| 2 回目のデプロイ（4-3） | 完成した全部を AWS に出す | ⏳ これから（提出の前） |

### できていること

**サーバー（`backend/`）**

- ユーザー登録・ログイン・ログアウト
- レシピ：投稿・一覧・詳細・編集・削除
  - 一覧の並びかえ（新しい順・更新順・アレンジが多い順）。1 件ごとに、子の数とアレンジ版かの印
- アレンジ：投稿・差分（`/api/recipes/{id}/diff`）・家系図（`/api/recipes/{id}/family`）
- 作ってみた（3-1）：記録・読む・消す・あとからのコツ・詳細の「作った人の数」
- みんなのコツ（3-2）：一覧・なるほど・コツを消す・作者への「届いたこと」
- リベンジ版（3-2）：投稿（`revengeOf`）・詳細／家系図／一覧の印（`kind`）・物語（`GET /api/me/stories`）
- マイ記録（3-3 の①）
  - リベンジ待ち（`GET /api/me/revenge-waiting`）と「もう気にしない」（`PUT`／`DELETE /api/cooks/{id}/dismiss`）
  - 自分の定番と作りたい（`GET /api/me/staples`・`/api/me/wants`、`PUT`／`DELETE /api/recipes/{id}/staple`・`/want`）
  - 詳細に `myWant`・`myStaple`
- お気に入り（3-4）：付ける・外す（`PUT`／`DELETE /api/recipes/{id}/favorite`）・自分の一覧（`GET /api/me/favorites`）・詳細の `favorites`／`favoritedByMe`・一覧のカードの数
- コメント（3-4）：書く・読む（`/api/recipes/{id}/comments`）・自分のコメントを消す（`DELETE /api/comments/{id}`）
- 写真（3-5）：付ける・替える・消す、受け取りの検査と位置情報などの消去、置き場（フォルダ／S3）と掃除、上限
- フォロー（3-6）：ユーザーの情報（`GET /api/users/{id}`）・フォローする・やめる（`PUT`／`DELETE /api/users/{id}/follow`）・フォロワーとフォロー中の一覧（`/followers`・`/following`）
- 構造化ログ（JSON 1 行）・画面のファイルを埋め込んで配る・生きているかの確認（`/api/healthz`）

**画面（`frontend/`）**

- 登録・ログイン・一覧・詳細・削除・投稿・編集
- 同時編集（409）の画面と、「新しいレシピとして投稿し直す」
- PWA（ホーム画面に追加できる）
- アレンジ：詳細の「アレンジ元」・差分・家系図・「アレンジして作る」画面
- 一覧：「アレンジが多い順」のチップと、「🌱 アレンジ N 件」「🌱 アレンジ版」の印
- 詳細の「作ってみた」：😋・😅 と理由・自分だけのメモ・成功の画面のコツ・前回の一言・作者への失敗の理由のまとめ
- 詳細の「みんなのコツ」：なるほど・自分のコツを消す・もっと見る・先頭から読み直す
- 作者の「作ってくれた人」と、一覧／詳細／家系図の「🔁 リベンジ版」の印
- マイ記録（3-3 の②）：詳細の「📌 作りたい」「⭐ 定番にする」、リベンジ待ち・物語・自分の定番・作りたい、「もう気にしない」と戻す、リベンジ版を作る入口
- 写真（3-5）：詳細と一覧のカードの写真、作者の「足す・替える・消す」（送る前にブラウザで縮める）。**本番の置き場（S3・CloudFront）は Terraform を書いただけで、本物の AWS ではまだ動かしていない。手元の開発サーバー（`npm run dev`）では、付けた写真は表示されない**（配る役がない。通しの確認の中だけ、確認の道具が配る）
- お気に入り・コメント（3-4）：詳細の ♡ と数・一覧のカードの数・自分のお気に入り一覧（`/me/favorites`。マイ記録からもリンク）・詳細のコメントの欄（読む・もっと見る・書く・自分のコメントを消す）
- フォロー（3-6）：ユーザーの画面（`/users/:id`）・フォローする／やめる・フォロワーとフォロー中の一覧（`/users/:id/followers`・`/following`）
- 通しの確認（手元の Chrome の e2e。`cd e2e && npm run e2e`。件数は書かない＝下の「テスト」と同じ理由）

**そのほか**

- バックアップ：SQLite を S3 へ取る・戻す script（`scripts/backup.sh`・`scripts/restore.sh`）。本物の AWS でも動かして確かめた
- AWS（`infra/`）：Terraform の設計図。1 回目のデプロイは本物の AWS（シドニー）で確かめ、片づけた（**いまは作っていない**）
- テスト：サーバー（Go）・画面（vitest）・バックアップ script・Terraform の各テスト。**件数は書かない**（書くと、テストを足すたびに文書が古くなる。件数は CI の結果と、手元の `go test`・`npm test` の出力で見る）

### まだのこと

- 第 3 段階の残り：写真の本物の AWS での確認（3-5。2 回目のデプロイで）。3-4（お気に入り・コメント）と 3-6（フォロー）は、サーバーと画面を作り、PR を出す前（12-01 のあと）
- 4-1 全体の見直しの残り：C-F5・C-F6 は済み（C-F6 の再レビュー 1 回目の必須＝離れた画面の後始末が新しい画面の直しを消す、は 12-01 に「預かりの受付」〔docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」〕に作り直した。画面に計画でない分かれ道が増えるのは `frontend/src/screen-stash-branches-static.test.ts` が止める。再レビュー 2 回目の必須〔部品の使い回し・作ってみたの部分〕も 12-01 に直した〔部品は道の番号で必ず作り直す・作ってみたは部分ごとに比べる〕。C-F6 の再レビュー 3 回目〔ユーザーの依頼〕の指摘〔必須 1・推奨 5・小さい 6〕も 12-01 に直した。C-F6 の再レビュー 4 回目〔ユーザーの依頼。必須 0・推奨 7・小さい 6〕を受けて、12-01 に作りを見直した：画面に書き手を渡さず、`useStash()` の画面の口の `run` に依頼書〔`frontend/src/stashOps.ts` の `op`〕を渡すときだけ書ける形にし〔ユーザー決定「鍵を渡さない形」〕、離れた画面の後始末は書いた回数〔世代〕でも比べる〔ユーザー決定 A〕。ほかの指摘も全部直した。C-F6 の再レビュー 5 回目〔必須 1・推奨 4・小さい 5〕も 12-01 に直した：import は綴りでなく行き先のファイルで比べる・`CookShare.stash` は中身のない印・storage の名前そのものを止める・中身が変わらない書きこみは世代を進めない〔ユーザー決定〕。C-F6 の再レビュー 6 回目〔必須 1・推奨 5・小さい 5〕も 12-02 に直した：守りの外の口を書き出さない〔テストの書き手は createCookShare の onStash・ログイン後の片づけは受付の中・useStash は setup の中だけ。ユーザー決定〕・import.meta.glob と require を止める・storage の deps は決めたファイルの引数だけ・表になかったマスを表 4〜9 に。C-F6 の再レビュー 7 回目〔必須 1・推奨 2・小さい 4〕も 12-02 に直した：世代は出口 1 か所で進める〔置き場の口を全部包み、ログインの片づけ・上限の押し出しも数える〕・ログイン後の片づけはログインが通ったときに session の受け口で行い、画面からは呼べない・見張りは「うっかり」を止める補助と割り切る〔入れ子の testing・import x = require・import.meta は env だけ・eval は既製の規則。ユーザー決定〕・表 10 を足した。C-F6 の再レビュー 8 回目〔必須 0・推奨 2・小さい 5〕も 12-02 に直した：ログインの受け口の例外でログインを失敗にしない・メモリだけの口は見直さない・覚えていない枠は書く前に 1 回読んで覚える・表 11 と足りなかったログインのテスト）→ 小さい指摘の直し（サーバーの F10・インフラの S2〜S7 は 12-01 に済み。インフラの S1〔1 つの出来事でメール 2 通〕は 2 通目の説明に「同じ出来事」と書く形〔ユーザー決定 B〕で済み。画面の F7〜F11 も 12-02 に済み〔読んでいる間に押せないボタンは文言も「読み込んでいます…」・flash.hide は出し手が必須で札切れは goLogin に一言を渡す・赤と離れた先の結果の一言は上限で捨てない・読み上げの空の判定は cleanText・ログインの読めない返事は「届きませんでした」と言わない〕）→ 手元の全部の確認（`bash scripts/precheck.sh --e2e`）→ 直しの差分の再レビュー（画面の推奨 C-F3・F4 は、11-30 に「変わったものの台帳」〔[docs/change-ledger.md](docs/change-ledger.md)〕に作り直して済み。C-F3・F4 の直しの差分の再レビュー 3 回〔3 回目はユーザーの依頼〕の指摘も全部直した）
- 4-2 通しの確認（第 3 段階のぶんを足して、手元の Chrome で通し直す）
- 4-2.5 負荷テスト（k6〔ケーシックス〕。手元で先に流し、2 回目のデプロイでも短く流す。DB の接続が 1 本なので、同時に大勢が書いたときを確かめる）
- 4-3 2 回目のデプロイ（提出の前）

## 技術スタック

選んだ理由と候補は [docs/requirements.md](docs/requirements.md) の 8 節（**バージョンの表の正は 8.1**。この README の表を直すときは、8.1 も直す）。作り始めるときに、より新しい版が出ていないか確かめる。

### フロントエンド（`frontend/`）

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| 実行環境 | Node.js | 26.13.1 |
| パッケージ管理 | npm | 11.20.0 |
| 画面 | Vue | 3.5.45 |
| 言語 | TypeScript | 6.0.3 |
| ビルドツール | Vite（`@vitejs/plugin-vue`） | 8.3.8（6.0.11） |
| 型チェック | vue-tsc | 3.3.14 |

### バックエンド（`backend/`）

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| 言語 | Go（標準ライブラリの `net/http` で道を振り分ける。フレームワークは使わない） | 1.27.4 |
| API 形式 | REST API（JSON） | - |
| ログイン（認証） | JWT（HS256。標準ライブラリだけで署名を作る・確かめる）＋ bcrypt（`golang.org/x/crypto`） | `golang.org/x/crypto` 0.59.0 |
| DB アクセス | 標準の `database/sql`。SQL は Go のコードに直接書く（`?` で値を差し込む）。増えたら sqlc に移す | - |
| テスト | Go の `testing` ＋ `httptest`（本物の SQLite を一時フォルダーに作る） | - |

### データベース・画像

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| データベース | SQLite（`modernc.org/sqlite`。C のコンパイラーが要らない Go 製）。合わなければ PostgreSQL に切りかえる | 1.62.0 |
| 文字をそろえる部品 | `golang.org/x/text`（アレンジの差分で、全角・半角を NFKC でそろえる） | 0.44.0 |
| 画像の置き場所 | Amazon S3（CloudFront から配る） | - |

### 開発ツール

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| バージョン管理 | Git・GitHub（今は private。提出前に public にする） | Git 2.56.0 |
| コンテナー | Docker（PostgreSQL に切りかえる場合などに使う） | 29.9.2 |
| 自動チェック（CI） | GitHub Actions（`.github/workflows/ci.yml`）。中身は下の「自動チェック（CI）」の表 | Go は `go.mod` と同じ版（1.27.4）、Node 26 |

### 自動チェック（CI）

コードを変えるたびに、GitHub Actions（`.github/workflows/ci.yml`）が自動で確かめます。**PR のときは全部、`main` に入ったときは軽い 3 つだけ**動きます（2026-11-22 から。GitHub Actions の無料枠を守るため。この分け方が崩れていないかは、`backend/race_groups_test.go` が確かめます）。

| job | 何を確かめるか | いつ動くか |
| --- | --- | --- |
| backend | サーバーの `gofmt`（`scripts/check-gofmt.sh`。手元の `scripts/precheck.sh` と同じ台本。整っていないファイルの一覧を出して落ちる）・`go test` | いつも |
| frontend | 画面の `npm ci`・`npm run lint`（テストの品質の検査。[docs/test-quality-lint.md](docs/test-quality-lint.md)）・ビルド・`npm test` | いつも |
| docs | `scripts/check-docs.sh`。文書（`docs/*.md` と `CLAUDE.md`）が、README の一覧表に載っているか・リンク先があるか・コードの枠が閉じているか・「X.md の N 節」の題が参照先にあるか・その題が書かれた N 節の中にあるか（コードのコメントも）・場面の番号の範囲が表と合うか、など。くわしくは script の冒頭の説明 | いつも |
| backend-race（まとめ役）と backend-race-groups（3 つ） | `go test -race`。重いテストを別の job に出して 3 つに分け、同時に動かす（`scripts/race-groups.sh`）。まとめ役が 3 つの結果をまとめる | PR のときだけ |
| linux-build | `scripts/build-linux.sh` で作った linux/arm64 の実行ファイルの確認（ビルドした場所のパスが入っていない・画面が入っている） | PR のときだけ |
| infra | シェルの台本を ShellCheck で検査。Terraform の設計図（`infra/`）に fmt・validate・`terraform test`（偽の provider）・`scripts/test/infra-static.sh`・TFLint・Trivy | PR のときだけ |
| scripts-test | バックアップを取る・戻す script のテストと、`go test -race` の分け方の script（`scripts/race-groups.sh`。場面 G1〜G12）のテスト。偽の `aws` を使い、AWS には何もしない。root で動かし、SKIP が 1 つでもあれば失敗 | PR のときだけ |

## 起動方法

手元で動かす（Windows）。**最初の 3 つ（サーバー・画面・テスト）だけで動かせる**。

### 準備

- 環境変数 `JWT_SECRET`（札の署名の鍵。**32 文字以上**。ないと起動しない）を設定する。
- 必要なら `COOKSHARE_DB`（DB のファイル。既定は `cookshare.db`）と `COOKSHARE_ADDR`（既定は `:8080`）で変える。

### 1. サーバー（`backend/`）

```
cd backend
go build -o cookshare.exe .
$env:JWT_SECRET = "32文字以上の長いでたらめな文字を入れる........"
$env:COOKSHARE_DEV_NO_WEB = "1"
./cookshare.exe
```

- `COOKSHARE_DEV_NO_WEB = "1"` は、API だけで動かす開発用の印（文字どおり `1` のときだけ効く。本番では付けない）。理由は下の「画面つきで動かす・本番用のビルド」。
- `go run` は、止めるときに子のプロセスが残ることがあるので、いったん exe にして動かす。

### 2. 画面（`frontend/`）

`npm install` のあと `npm run dev`。<http://localhost:5180> を開く（`/api` は 8080 番のサーバーに転送される）。

### 3. テスト

- 画面：`npm test`（全部通る）と、`npm run lint`（テストの品質の検査。エラー 0 件）。
- サーバー：`cd backend` して `go test ./...`。終わりに出る `unlinkat` の失敗（exit 1）は、ウイルス対策ソフトとの競合で、テストの失敗ではない。`go test -race`（データ競合の検査）は gcc が要るので、手元の PC では動かさず、GitHub Actions（Linux）で動かす。
- バックアップ・戻しの script：Git Bash で `bash scripts/test/docker-run.sh`（Docker の中の Amazon Linux で動かす。この PC には `sqlite3`・`flock` がないため）。終了コードは 0＝全部 PASS で最後まで走った・1＝FAIL か、テストが走らないまま終わりそう（件数・名前が合わないなど）・2＝道具がなくて飛ばした（意味の本体は scripts/test/run.sh の冒頭）。テストを足したら run.sh の EXPECTED_TESTS も直す。
- PR の説明文（リポジトリの外のファイル。CI は見ない）：`gh pr edit --body-file` の前に、Git Bash で `bash scripts/check-pr-body.sh 説明文のファイル --tests 画面のテストの件数`（古い言葉・SC の範囲・件数・CLAUDE.md 4 節の 1〜8 を確かめる。決まりは CLAUDE.md 4 節の 4）。
- 通しの確認（手元の本物の Chrome）：`cd e2e` して、最初の 1 回だけ `npm install`、あとは `npm run e2e`。サーバー（Go）と画面（Vite）の起動・確認・停止まで全部やる（確認用の DB は使い捨て）。暗い色 → 明るい色の順に、360px・文字 150%/200%・通信切れ（Offline）・全画面の文字のコントラスト 4.5・横スクロールなしを調べる。8080・5180 番が使われていると、何も壊さずに理由を出して終わる。画像は `e2e/out/`。GitHub の CI には載せない（デプロイの前などに手元で 1 回通す）。Go・Chrome が入っている PC で動く。

### 画面つきで動かす・本番用のビルド

- 開発では画面を Vite の別サーバー（上の 2.）で動かすので、実行ファイルに画面のファイルが入っていない。**画面のファイルが入っていないと、サーバーは既定で起動を断る**（本番で入れ忘れたまま動かないように）。
- 画面つきで動かす（EC2 に置くものと同じ形）ときは、Git Bash で `bash scripts/build-linux.sh`（PowerShell の `bash` は WSL の入口になるので使わない）（画面のビルド → `backend/web/` にコピー → linux/arm64 の `go build -trimpath`。できるのは `backend/bin/cookshare-linux-arm64`）。
- 手元の Windows で画面つきの exe を作るときは、手で `frontend` で `npm run build` → `frontend/dist` の中身を `backend/web/` にコピー → `go build` する（`backend/web/` の中身は Git に入れない）。
- 生きているかは `/api/healthz`（DB を 1 件読めれば `{"status":"ok"}`）で確かめる。

### ログについて

- ログは**標準出力に JSON 1 行 = 1 件**で出る（起動・停止の行と、リクエストごとのアクセスログ。パスワード・札・メール・`?` 以降は出さない）。
- EC2 に置くときのビルドは、ソースの絶対パスがエラーの記録に入らないよう `go build -trimpath` にする。
- panic の記録（stack）には、引数の長さ（文字列の文字数など）が数字で出る。
- 詳しくは [docs/scenarios-logging.md](docs/scenarios-logging.md)。

## ドキュメントの一覧

| ドキュメント | 内容 |
| --- | --- |
| [CLAUDE.md](CLAUDE.md) | 作業の決まり（最初に読むもの）：書く前に読むもの（チェックリスト・過去の指摘の型）・担当に頼むときの依頼文・PR の説明文に書くこと |
| [docs/requirements.md](docs/requirements.md) | 要件定義書（目的・核になる機能・ボタン・守る決まり・後回し・技術の候補・未決） |
| [docs/scenarios-minimum.md](docs/scenarios-minimum.md) | 場面の一覧：動く最小の形（登録・ログイン・レシピの投稿・一覧と詳細）と、画面の場面 F1〜F38。テストの観点（ユーザーと合わせて決めた）。テストの種類の表つき |
| [docs/scenarios-logging.md](docs/scenarios-logging.md) | 場面の一覧：構造化ログ。アクセスログ・リクエスト id・ログに出してはいけないもの・書き出し後の panic・強制停止 |
| [docs/scenarios-uncertain-failure.md](docs/scenarios-uncertain-failure.md) | 場面の一覧：結果が分からない失敗（通信切れ・時間切れ・5xx）のあとの扱い。入力と番号札の預かり・登録後の自動ログイン・編集の預かり・離れる確認・タブが隠れたとき・閉じるときの書きかけの預かり（U18〜U22） |
| [docs/scenarios-edit-delete.md](docs/scenarios-edit-delete.md) | 場面の一覧：レシピの編集・削除・並びかえ。同時編集（409）・削除済み・2 回押しなど。画面で確かめることも書く |
| [docs/scenarios-web.md](docs/scenarios-web.md) | 場面の一覧：サーバーが画面のファイルを配る（`go:embed`・キャッシュ・履歴モード）、`/api/healthz`、ビルドと起動 |
| [docs/scenarios-restore.md](docs/scenarios-restore.md) | 場面の一覧：バックアップを取る・戻す script。印・「ない」と「読めない」の区別・壊れた DB を上げない・途中で止まる・2 回動く・古い EC2 が S3 を上書きしない仕組み |
| [docs/scenarios-terraform.md](docs/scenarios-terraform.md) | 場面の一覧：Terraform。秘密を Git に入れない・バックアップ用 S3・CloudFront と VPC オリジン・EC2 と IAM・起動のしくみ・アラーム・apply／destroy／作り直し |
| [docs/api-design-minimum.md](docs/api-design-minimum.md) | API・データ設計：動く最小の形（道・送るもの返すもの・札の決まり・表の名前・テストの入口）。編集・削除・並びかえの約束（3.1 節）も含む |
| [docs/api-design-arrange.md](docs/api-design-arrange.md) | API・データ設計：アレンジ（フォーク）・差分・家系図（第 2 段階）。親の写し（`base_snapshot`）・元の番号と世代・投稿の `parentVersion`・`parentCopy`（親が消えたときの写し）、削除の記録（`deleted_recipes`）、詳細の `arrange` 欄、差分と家系図の道、材料の比べ方（名前・量のキー）、移行 |
| [docs/api-design-limits.md](docs/api-design-limits.md) | API・データ設計：作成数・DB の大きさの上限（登録・投稿）。1 人 200 件・1 人 1 時間 30 件・登録 全体 1 時間 20 人・DB 1 GiB。返事（429 と 4 つの `code`）・判定の順番・数え方（`post_log`）・戻しで進める番号の幅の根拠。上限の決まりの本体 |
| [docs/scenarios-limits.md](docs/scenarios-limits.md) | 場面の一覧：上限（LM1〜LM42、画面の LF1〜LF13）。状態の組み合わせ表・1 人 200 件・投稿の速さ・登録の速さ・DB の大きさ・二重と同時・移行と戻し・画面の場面・手元の Chrome で確かめる一覧 |
| [docs/scenarios-broken-inputs.md](docs/scenarios-broken-inputs.md) | 場面の一覧：壊れた入力の一括テスト（全部の道 × 入れる場所 × 壊れ方）。期待 E1〜E4（5xx にならない・JSON の返事・何も保存しない・ログ）・流さない組み合わせ・設計で受け入れるマス・落ちるのを見た変異 |
| [docs/scenarios-race-groups.md](docs/scenarios-race-groups.md) | 場面の一覧：`go test -race` を slow・heavy・rest に分けて動かす script（`scripts/race-groups.sh`）。場面 G1〜G12（PASS の確かめ・名前の書きまちがい・`-race` の付け外し・CI で `RACE_FLAG` を拒む・後始末）と、2 段の検査の分担 |
| [docs/api-design-stage3.md](docs/api-design-stage3.md) | API・データ設計：第 3 段階（作ってみた・コツ・なるほど・リベンジ版・マイ記録・お気に入り・コメント・フォロー・写真の方針）。表・API・数え方（そのつど数える）・上限（書き足す速さ・持てる数）・削除したとき・戻したとき。第 3 段階の決まりの本体 |
| [docs/scenarios-stage3.md](docs/scenarios-stage3.md) | 場面の一覧：第 3 段階（CK・TP・RC・RV・MR・FV・CM・FL・GL）。状態の組み合わせ表（記録の欄・付ける外す）・なるほど／コツの削除の全マスの表（2.2 節）・手順×自動処理の表 |
| [docs/screen-design-social.md](docs/screen-design-social.md) | 画面設計：お気に入り・コメント（3-4）とユーザー・フォロー（3-6）。全マス表の軸・3-4 の画面の文言の表・おすすめで決めた分 S1〜S37（3-4 の場面は screen-design-stage3.md の SC114〜SC123） |
| [docs/change-ledger.md](docs/change-ledger.md) | 変わったものの台帳（4-1 の C-F3・F4）：送っている間に移った画面の読み込みが古い中身で届くのを防ぐ決まりの本体。鍵・変える道ごとの鍵・映す画面ごとの鍵・合図の出し方と受け方・機械の検査・おすすめで決めた分 LG1〜LG9 |
| [docs/photo-design.md](docs/photo-design.md) | 写真（第 3 段階 3-5）の設計：道・保存の順番と孤児の掃除・画面・S3／CloudFront の Terraform・全マス表の軸・おすすめで決めた分（P の番号） |
| [docs/screen-design-stage3.md](docs/screen-design-stage3.md) | 画面設計：第 3 段階（詳細に置くもの・作ってみたの動き・マイ記録・ユーザーとフォロー・色と印〔リベンジ＝青紫〕・作ってみたの預かりと送り直し・画面の場面 SC1〜SC127） |
| [docs/scenarios-arrange.md](docs/scenarios-arrange.md) | 場面の一覧：アレンジ・差分・家系図（第 2 段階）。投稿・詳細・差分・家系図・親の編集と削除・移行・画面、投稿の状態の組み合わせ表 |
| [docs/screen-design-arrange.md](docs/screen-design-arrange.md) | 画面設計書（第 2 段階）：アレンジして作る・差分・家系図・詳細の入口。パソコンとスマホ（360px）の図、409 のときの動き・書いている間に親が削除されたときの動き |
| [docs/scenarios-validate-codepoints.md](docs/scenarios-validate-codepoints.md) | 画面（`validate.ts`）とサーバー（`validate.go`）の判定を、全コードポイントで突き合わせる検査：共通の正解表・突き合わせる規則・Unicode の版が上がって落ちたときの直し方 |
| [docs/test-quality-lint.md](docs/test-quality-lint.md) | テスト品質の lint：テストが何も確かめずに通る形を機械で止める。止める形（本体）・許し方・効いているかの確かめ・lint で見えない限界 |
| [docs/checklist-before-writing.md](docs/checklist-before-writing.md) | 書く前のチェックリスト：作業の種類（A 文書・B サーバー・C 画面・D インフラ・運用）ごとの短い版。書く前に、その種類の節を読む。レビュー・テストを頼む担当にもそのまま渡す |
| [docs/checklist-details.md](docs/checklist-details.md) | チェックリストの詳しい版（引く用）：過去の指摘の形と、確かめる問い。短い版（書く前に読む）の各項目から引く |
| [docs/frontend-test-contract.md](docs/frontend-test-contract.md) | 画面のテストの約束：実装の入口（createCookShare）・偽のサーバーと道具の置き方・jsdom で確かめられないこと |
| [docs/screen-design.md](docs/screen-design.md) | 画面設計書（第 1 段階）：画面の一覧・URL、パソコンとスマホ（360px）の図、並べかえ・409・登録後のログインなど、ユーザーと合わせて決めた動き。場面は F12〜F41 |
| [docs/recipe-design.md](docs/recipe-design.md) | レシピの設計：材料の比べ方・アレンジの持ち方（親の写し）・派生で直せる範囲 |
| [docs/infrastructure.md](docs/infrastructure.md) | インフラ設計書：EC2 + SQLite + CloudFront（VPC オリジン）の構成、決めたこと、費用、片づけの手順、1 回目のデプロイの結果 |

ドキュメントを足したら、この表にも足す。

## インフラ構成

設計は決定済みです。Terraform の設計図（`infra/persist/`＝バックアップ用と写真用の S3、`infra/app/`＝それ以外）を書き、**1 回目のデプロイを 2026-11-15 に本物の AWS で行って確かめ（結果は [docs/infrastructure.md](docs/infrastructure.md) の 3.1.1）、片づけました（いまは作っていません）**。Terraform で作り、動くことを確かめて記録を残したら destroy する使い方です。

**決まっていること**

- リージョンは、このプロジェクトのリージョン（ap-southeast-2）だけ。ほかのリージョンには作らない。
- サーバーは EC2 に置く。データベースは SQLite（EC2 のディスクの中のファイル）。DB 専用のサーバー（RDS）は使わない。理由：SQLite はディスクにファイルを書く方式なので、ディスクが残る EC2 が合う（Fargate は入れかわるとディスクが消え、共有ディスクの上では SQLite のロックが不安定。Lambda・App Runner には永続するディスクがない）。費用も小さい：EC2（t4g.micro）+ SQLite は動かしているあいだ **1 日約 0.4 USD（1 か月約 12 USD）**で、Fargate + RDS + ALB（1 日約 2.1 USD）の約 5 分の 1。利用上限の 20 USD で約 50 日動かせる（シドニーの公式価格から計算。データ転送などは入れていない。くわしくは要件定義書 8.0）。
- 逃げ道：EC2 で SQLite が消えないか・費用を確かめて、合わなければ PostgreSQL（RDS）＋ Fargate を考える（2026-11-08 に決定）。
- SQLite のファイルは、サーバーを消すと一緒に消える。残したいときは S3 に退避する（WAL 方式なので、`.db` ファイルだけをコピーせず、`VACUUM INTO` などで取る）。
- 画像は S3 に置き、CloudFront から配る。消した写真は、誤って消えた場合に戻せるように 7 日残る。

**構成（2026-11-13 に決定。くわしくは [docs/infrastructure.md](docs/infrastructure.md)）**

```
利用者 ──HTTPS──▶ CloudFront ──(AWS の中)──▶ EC2（Go のサーバー 1 つ）── SQLite のファイル
                  （既定のアドレス）                │
                                                    └─ バックアップ ─▶ S3
```

- HTTPS は、CloudFront の既定のアドレス（`https://〇〇.cloudfront.net`）を使う。ドメインは買わない（家計簿アプリと同じ。証明書の取得・更新がいらず、費用もほぼかからない）。
- 画面（Vue のビルド結果）は、Go のサーバーが `/api` と一緒に配る（プロセス 1 つ。nginx は置かない）。ビルドのとき `go:embed` で実行ファイルに埋め込む（実装済み。決まりは [docs/scenarios-web.md](docs/scenarios-web.md)）。写真だけは S3 に置いて CloudFront で配る。
- EC2 は 1 台。外から直接入れない形にして、CloudFront の VPC オリジン（AWS の中の専用の通路）からだけ届くようにする。NAT ゲートウェイは置かない。入るときは Session Manager（SSH は使わない）。
- SQLite のバックアップは 1 時間ごとに S3 へ（アプリを destroy しても残る別の S3）。サーバーを作り直したときは最新のバックアップから戻すが、**最大 1 時間ぶんの登録・投稿は戻らず、戻した直後は全員がログインし直す**。バックアップが読めない・壊れているときは、空の DB で始めず止まる（バケットに版が 1 つもない最初のデプロイのときだけ、空の DB で始める）。最新の版が壊れていたら、前の版へ戻すのは手作業（14 日より前は戻せない）。
- ログは CloudWatch Logs に 30 日。CloudFront のログ（利用者の IP・クエリ文字列・User-Agent が入る）は S3 に 14 日だけ置く。
- EC2 には公開アドレスがあるが、入る道は開けていない（CloudFront の VPC オリジン専用の門番からだけ通す）。
- destroy の前後の手順は [docs/infrastructure.md](docs/infrastructure.md) の 5 節。

**1 回目のデプロイで確かめたこと（2026-11-15）**：公開サブネットの EC2 を CloudFront の VPC オリジンにできるか（公式文書に明記がない）は、**できた**（[docs/infrastructure.md](docs/infrastructure.md) の 3.1.1）。
