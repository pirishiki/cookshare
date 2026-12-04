# CookShare

レシピを投稿し、ほかの人がアレンジして作ると**家系図**で枝が伸びていく、レシピ共有 Web アプリ。上級提出課題として作る（学習目的）。

**特徴**

- 自分のレシピが誰かにアレンジされ、**家系図**で広がっていくのが見える
- 親と子の**材料の差分**を色で見分けられる
- 失敗も、ワンタップで記録できる。元の投稿者へのヒントになる

## 動いているところ

完成した全部を AWS に出して、画面を通して動かしたときの動画です（2 回目のデプロイ）。

- 日付：2026年12月4日
- 範囲：完成した全部（下の「機能の一覧」の全部）
- URL：https://d2xynk296rmax3.cloudfront.net （確かめたあとに片づけた〔destroy した〕ので、今は開けない）
- 入っていたデータ：1 回目のデプロイのバックアップから戻したデータ（肉じゃがなど）と、動画の中で作ったもの。ログインに使った人は `cookshare@example.com` と、動画の中で登録した `ben`（どちらもテスト用）

https://github.com/user-attachments/assets/4aaf49e5-16e3-4306-9648-2da78d0660be

動画の中身（7 分 26 秒。音はなし）：ログイン → 一覧 → レシピを投稿（目玉焼きトースト）→ 写真を足す → ログアウト → 別の人（ben）を登録 → 「アレンジして作る」でチーズ目玉焼きトーストを投稿 → アレンジ元との比べ（差分）→ 作ってみた「😅 ちょっと失敗」（気になったところ・自分だけのメモ）→ マイ記録の「リベンジ待ち」→ リベンジ版を作る → 比べ → 作ってみた「😋 おいしかった」→ マイ記録の「物語」→ 元のレシピをお気に入り → コメント → 作者をフォロー → ログアウト → 最初の人でログイン → 家系図（3 件）。

- 入力しているところ・写真を選ぶところ・登録のところは早送り（画面の左下に「早送り ×4」「早送り ×8」と出る）。迷って止まっていた所は切った。
- ブラウザのツールバーの右側、入力の候補に出たこのアプリと関係のないアドレス、写真を選ぶ窓は、ぼかしてある。
- **動画を撮ったあとに直した見た目が 2 つある**（動画には直す前の形が映っている）：①押したボタンに印が 2 つ重なる（「✓ ♡ お気に入り」「フォロー ✓ フォロー中」）→ 緑で塗って印は 1 つに。②直したのに赤い「材料を1行以上入れてください」が残る → 直したらその場で消える。下の「動画のあとに直した見た目」に、前と後の画像を並べた。

### 動画のあとに直した見た目（前と後）

「直す前」は、上の動画から切り出したコマ。「直したあと」は、手元の本物の Chrome で撮ったもの（通しの確認 `e2e/scenarios.mjs` の場面 R1 が、動きを確かめてから撮る）。

| | 直す前（動画） | 直したあと |
| --- | --- | --- |
| ① 押したボタンの印 | <img src="docs/images/before-pressed.png" alt="直す前：押したお気に入りのボタンに、チェックとハートの 2 つの印が重なっている" width="380"> | <img src="docs/images/after-pressed.png" alt="直したあと：押したお気に入りのボタンは緑で塗られ、印は塗りのハート 1 つ" width="380"> |
| ② 直したあとの赤い理由 | <img src="docs/images/before-error.png" alt="直す前：材料を 4 行入れたのに、赤い「材料を1行以上入れてください」が残っている" width="380"> | <img src="docs/images/after-error.png" alt="直したあと：材料を入れると、赤い理由がその場で消えている" width="380"> |

### スマホの幅で見たところ

スマホの幅（360px）での画面。左から、レシピの詳細・アレンジ元との比べ（差分。上下に並ぶ）・家系図・暗い色の詳細。手元の本物の Chrome で撮ったもの（同じ `e2e/scenarios.mjs` の場面 R2。レシピと人〔owner・maker〕はテスト用）。

<img src="docs/images/phone-detail.png" alt="スマホの幅のレシピの詳細。作りたい・お気に入りのボタンと、アレンジ元へのリンク・差分を見るボタンが縦に並ぶ" width="200"> <img src="docs/images/phone-diff.png" alt="スマホの幅の差分。足した・減らした・変えたの数と、親と子の材料が上下に並ぶ" width="200"> <img src="docs/images/phone-family.png" alt="スマホの幅の家系図。元のレシピの下に、アレンジしたレシピと、変えた所のまとめが出る" width="200"> <img src="docs/images/phone-detail-dark.png" alt="暗い色のスマホの幅のレシピの詳細" width="200">

## 機能の一覧

使う人から見て、できることの一覧です。道（API）の名前と細かい決まりは、下の「ドキュメントの一覧」の API・データ設計と画面設計に書いています。

**レシピ**

- ユーザー登録・ログイン・ログアウト
- レシピの投稿・編集・削除、一覧と詳細（材料と手順は並べかえられる）
- 一覧の並びかえ（新しい順・更新順・アレンジが多い順）
- 写真を付ける・替える・消す（送る前にブラウザで縮める。位置情報などは、受け取るときに消す）
- 2 人が同じレシピを同時に直したとき、あとから保存した人に知らせる。ちがう所を並べて見せ、「自分の入力で保存する」か「先に保存された内容を使う」かを選べる（入力が黙って消えない）
- 直している間にレシピが削除されていたときも、入力は画面に残り、「新しいレシピとして投稿し直す」を選べる

**アレンジと家系図**

- レシピを「アレンジして作る」（元のレシピをもとに、自分の版を投稿する）
- 元のレシピとの差分：足した・減らした・変えた材料を色で見分ける
- 家系図：元のレシピから、だれが・何を変えてアレンジしたかが枝で見える
- 一覧の「🌱 アレンジ N 件」「🌱 アレンジ版」の印

**作ってみた**

- 「😋 おいしかった」「😅 ちょっと失敗」をワンタップで記録する。失敗のときは、気になったところを選び、自分だけのメモを残せる。記録は、あとから消せる
- みんなのコツ：おいしく作れた人が、コツを一言残せる。ほかの人は「なるほど」を付けられる。自分のコツは消せる
- 作者には、作ってくれた人の数と、失敗の理由のまとめが届く
- リベンジ版：失敗したレシピを、直してもう一度作る。「失敗 → 変えたところ → 成功」が、1 つの物語として残る

**マイ記録**

- 作りたい（📌）・自分の定番（⭐）・リベンジ待ち・物語
- リベンジ待ちは、期限がなく、好きなときに作り直せる。「もう気にしない」で外せる（戻すこともできる）

**人とのつながり**

- お気に入り（♡）と、自分のお気に入りの一覧
- コメント（書く・読む・自分のコメントを消す）
- フォロー：ユーザーの画面、フォローする・やめる、フォロワーとフォロー中の一覧

**使いやすさ**

- スマホの幅（360px）でもパソコンでも使える。暗い色の画面にも対応
- PWA（ホーム画面に追加して、アプリのように開ける。ネットがつながらないときに使う仕組みと、通知はない）
- 通信が切れた・時間切れになったときは、入力を残して「保存できたか分かりません」と知らせる。押し直しても、同じレシピが 2 件にならない
- **確かめた環境**：パソコンの Chrome（Chrome の中で、幅を 360px にしたスマホの大きさも測っている）。Android の実機（Chrome）では、1 回目のデプロイのときに、ホーム画面に追加し、鍋の絵のアイコンが出ることを確かめた。**iPhone（Safari）では確かめていない**（実機がないため）

**動かし続けるための仕組み**

- 作りすぎを止める上限：レシピは 1 人 200 件まで・レシピの投稿は 1 人 1 時間に 30 件まで・登録は全体で 1 時間に 20 人まで・DB は 1 GiB まで（超えたら、理由つきで断る。写真・コメント・「作ってみた」などにも、それぞれ別の上限がある）
- バックアップ：SQLite の DB を 1 時間ごとに S3 へ取り、サーバーを作り直したときは最新のバックアップから戻す（`scripts/backup.sh`・`scripts/restore.sh`）
- ログ（JSON 1 行 = 1 件）と、サーバーが生きているかの確認。止まったとき・バックアップが失敗したときは、メールで知らせる
- AWS の設計図（Terraform。`infra/`）：本物の AWS（シドニー）で 2 回デプロイして確かめ、片づけた（下の「インフラ構成」）
- 自動のテスト：サーバー（Go）・画面（vitest）・本物の Chrome で画面を最初から最後まで動かす確認・バックアップの script・Terraform・負荷テスト（下の「自動チェック（CI）」と「テストの考え方」）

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
| バージョン管理 | Git・GitHub（2026-12-05 に public にした） | Git 2.56.0 |
| コンテナー | Docker（PostgreSQL に切りかえる場合などに使う） | 29.9.2 |
| 自動チェック（CI） | GitHub Actions（`.github/workflows/ci.yml`）。中身は下の「自動チェック（CI）」の表 | Go は `go.mod` と同じ版（1.27.4）、Node 26 |
| 負荷テスト | k6〔ケーシックス〕（`scripts/perf/`。手元でだけ流す。CI には載せない） | 2.3.0 |

### 自動チェック（CI）

コードを変えるたびに、GitHub Actions（`.github/workflows/ci.yml`）が自動で確かめます。**PR のときは全部、`main` に入ったときは軽い 3 つだけ**動きます（2026-11-22 から。非公開だったときに、GitHub Actions の無料枠を守るために分けた。2026-12-05 に公開して枠はなくなったが、PR で全部が緑になったものだけが `main` に入るので、分け方は変えていない。この分け方が崩れていないかは、`backend/race_groups_test.go` が確かめます）。`main` には、PR を通さないと入れられず、下の表のうち 8 つ（3 つに分けた backend-race-groups は、まとめ役の backend-race で見る）が緑でないとマージできません（GitHub のルールセット。2026-12-05 から。決まりの本体は [docs/requirements.md](docs/requirements.md) の 8 節の「自動チェック（CI）」の行）。

| job | 何を確かめるか | いつ動くか |
| --- | --- | --- |
| backend | サーバーの `gofmt`（`scripts/check-gofmt.sh`。手元の `scripts/precheck.sh` と同じ台本。整っていないファイルの一覧を出して落ちる）・`go test` | いつも |
| frontend | 画面の `npm ci`・`npm run lint`（テストの品質の検査。[docs/test-quality-lint.md](docs/test-quality-lint.md)）・ビルド・`npm test` | いつも |
| docs | `scripts/check-docs.sh`。文書（`docs/*.md` と `CLAUDE.md`）が、README の一覧表に載っているか・リンク先があるか・コードの枠が閉じているか・「X.md の N 節」の題が参照先にあるか・その題が書かれた N 節の中にあるか（コードのコメントも）・場面の番号の範囲が表と合うか、など。あわせて、負荷テストの道具の部品のテスト（`scripts/perf/lib/` の `pure.test.mjs`・`node-parts.test.mjs`）も動かす。くわしくは script の冒頭の説明 | いつも |
| backend-race（まとめ役）と backend-race-groups（3 つ） | `go test -race`。重いテストを別の job に出して 3 つに分け、同時に動かす（`scripts/race-groups.sh`）。まとめ役が 3 つの結果をまとめる | PR のときだけ |
| linux-build | `scripts/build-linux.sh` で作った linux/arm64 の実行ファイルの確認（ビルドした場所のパスが入っていない・画面が入っている） | PR のときだけ |
| infra | シェルの台本を ShellCheck で検査。Terraform の設計図（`infra/`）に fmt・validate・`terraform test`（偽の provider）・`scripts/test/infra-static.sh`・TFLint・Trivy | PR のときだけ |
| chrome-all | 本物の Chrome の通しの確認（`e2e/`）を全部（手元の `npm run e2e` と同じ。中身は、下の「3. テスト」の「通しの確認」の箇条）。動かす前に、日本語と絵文字のフォントを入れて、入ったかを確かめる（`scripts/check-ci-fonts.mjs`。CI の機械には日本語のフォントがなく、ないと字が □ のまま測ることになるため） | PR のときだけ |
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

- この開発サーバーでは、付けた写真は**表示されない**（写真を配る役がない。本番は CloudFront が配る。通しの確認の中だけ、確認の道具が配る）。

### 3. テスト

- テストの**件数は、この README に書かない**（書くと、テストを足すたびに文書が古くなる。件数は CI の結果と、手元の `go test`・`npm test` の出力で見る）。
- 画面：`npm test`（全部通る）と、`npm run lint`（テストの品質の検査。エラー 0 件）。
- サーバー：`cd backend` して `go test ./...`。終わりに出る `unlinkat` の失敗（exit 1）は、ウイルス対策ソフトとの競合で、テストの失敗ではない。`go test -race`（データ競合の検査）は gcc が要るので、手元の PC では動かさず、GitHub Actions（Linux）で動かす。
- バックアップ・戻しの script：Git Bash で `bash scripts/test/docker-run.sh`（Docker の中の Amazon Linux で動かす。この PC には `sqlite3`・`flock` がないため）。終了コードは 0＝全部 PASS で最後まで走った・1＝FAIL か、テストが走らないまま終わりそう（件数・名前が合わないなど）・2＝道具がなくて飛ばした（意味の本体は scripts/test/run.sh の冒頭）。テストを足したら run.sh の EXPECTED_TESTS も直す。
- PR の説明文（リポジトリの外のファイル。CI は見ない）：`gh pr edit --body-file` の前に、Git Bash で `bash scripts/check-pr-body.sh 説明文のファイル --tests 画面のテストの件数`（古い言葉・SC の範囲・件数・CLAUDE.md 4 節の 1〜8 を確かめる。決まりは CLAUDE.md 4 節の 4）。
- 通しの確認（手元の本物の Chrome）：`cd e2e` して、最初の 1 回だけ `npm install`、あとは `npm run e2e`。サーバー（Go）と画面（Vite）の起動・確認・停止まで全部やる（確認用の DB は使い捨て）。暗い色 → 明るい色の順に、360px・文字 150%/200%・通信切れ（Offline）・全画面の文字のコントラスト 4.5・横スクロールなしを調べる。サーバーは、色ごとに空の DB で起動し直す（暗い色の回のデータが、明るい色の回に混ざらない）。場面のファイルは `e2e/scenarios.mjs`（第 1・2 段階と、第 3 段階の詳細・ユーザーの画面）・`e2e/photo-scenarios.mjs`（写真）・`e2e/mine-scenarios.mjs`（マイ記録と、第 3 段階の画面の 1 周）・`e2e/flow-scenario.mjs`（登録の画面から、画面だけでたどる通し 1 本。暗い色で 1 回）。直している間だけ、`E2E_ONLY=flow npm run e2e`（通し 1 本だけ）・`E2E_ONLY=mine npm run e2e`（マイ記録の場面だけ）で一部を動かせる（全部の確かめの代わりにはならない。知らない値は、何も動かさずに理由を出して終わる）。8080・5180 番が使われていると、何も壊さずに理由を出して終わる。画像は `e2e/out/`。GitHub の CI でも、PR のたびに同じ全部を動かす（job `chrome-all`。2026-12-02 から 12-05 までは通し 1 本だけで、2026-12-05 に全部に変えた）。Go・Chrome が入っている PC で動く。
- 負荷テスト（k6〔ケーシックス〕。手元でだけ）：`node scripts/perf/run.mjs`（2 本で約 20 分。サーバーの起動・準備・測定・停止まで全部やる。測る専用の DB は使い捨てで、ふだんの DB には触らない）。道具の確かめだけなら `node scripts/perf/run.mjs smoke`（約 4 分）と `node --test scripts/perf/lib/`。決まりと結果は [docs/performance-test.md](docs/performance-test.md)。

### テストの考え方（何で確かめているか）

| 種類 | 何をしているか | 例 |
| --- | --- | --- |
| ブラックボックス（中のコードを見ず、入れたものと返事だけで確かめる） | 場面の一覧（設計書）だけを見て、テストを先に書く。実装はそのあと | `docs/scenarios-*.md` の場面の番号が、テストの名前に入っている |
| 境界値（「ここまでは通る・ここからは断る」の境目の両側を確かめる） | 数・長さ・時間の上限は、ちょうどの値と、その 1 つ先を両方流す | タイトル 100 字は 201・101 字は 400（scenarios-minimum.md の C3）／レシピ 199 件の人の投稿は 201・200 件の人の投稿は 429（scenarios-limits.md の LM1・LM2）／ちょうど 1 時間前の記録は数えない（同 LM9）／写真はちょうど 2 MB まで |
| ホワイトボックス（中の分かれ道を見て確かめる）：全マスの表 | 状態を持つ作りは、「出来事 × 結果 × 状況 × 対象」の組み合わせを全部並べ、表にないマスがあるとテストが落ちる | サーバーは `backend/*_matrix_test.go`、画面は `frontend/src/*matrix*.test.ts` |
| ホワイトボックス：全部の道に同じ入力を流す | 道を足したのに検査の表に足し忘れると、テストが落ちる | 壊れた入力（`backend/broken_inputs_sweep_test.go`）・番号として読めない id（`backend/unreadable_id_sweep_test.go`） |
| ホワイトボックス：変異（実装をわざと壊して、テストが落ちるかを見る） | 落ちるのを先に見られなかったテストと、守りの 1 行は、その行を消す・`>=` を `>` に変えるなどして、テストが落ちることを確かめてから元に戻す（人の手で行う。自動の道具は使っていない） | 決まりは CLAUDE.md の 4 節の 2 |
| 本物のブラウザ | 画面だけを操作して、登録から 1 周する。見た目（360px・暗い色のコントラスト・文字 200%）も測る | 上の「通しの確認」 |

- **使っていないもの**：カバレッジ（テストがコードの何 % を通ったかを数える道具）。通った行の数では「境目を確かめたか」「組み合わせを全部見たか」が分からないので、代わりに、上の全マスの表と変異で確かめている。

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
| [docs/performance-test.md](docs/performance-test.md) | 負荷テスト（k6）の設計と結果：人数と時間・操作の割合・合格の目安・429 の数え方・準備の順・場面の一覧（番号は KP-） |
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
| [docs/screen-design-social.md](docs/screen-design-social.md) | 画面設計：お気に入り・コメント（3-4）とユーザー・フォロー（3-6）。全マス表の軸・3-4 の画面の文言の表・A/B で決めた分 S1〜S37（3-4 の場面は screen-design-stage3.md の SC114〜SC123） |
| [docs/change-ledger.md](docs/change-ledger.md) | 変わったものの台帳（4-1 の C-F3・F4）：送っている間に移った画面の読み込みが古い中身で届くのを防ぐ決まりの本体。鍵・変える道ごとの鍵・映す画面ごとの鍵・合図の出し方と受け方・機械の検査・A/B で決めた分 LG1〜LG9 |
| [docs/photo-design.md](docs/photo-design.md) | 写真（第 3 段階 3-5）の設計：道・保存の順番と孤児の掃除・画面・S3／CloudFront の Terraform・全マス表の軸・A/B で決めた分（P の番号） |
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

設計は決定済みです。Terraform の設計図（`infra/persist/`＝バックアップ用と写真用の S3、`infra/app/`＝それ以外）を書き、**1 回目のデプロイを 2026-11-15 に、完成した全部を出す 2 回目のデプロイを 2026-12-03〜04 に、本物の AWS で行って確かめ（結果は [docs/infrastructure.md](docs/infrastructure.md) の 3.1.1 と 9 節の 7）、片づけました（いまは作っていません。バックアップ用と写真用の S3 だけ残しています）**。Terraform で作り、動くことを確かめて記録を残したら destroy する使い方です。2 回目のデプロイで動かしたときの動画は、上の「動いているところ」。本物の AWS でまだ確かめていないこと（写真の掃除〔24 時間あと〕など）は、同じ 9 節の 7 に書いています。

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
