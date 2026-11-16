# CookShare

レシピを投稿し、ほかの人がアレンジして作ると**家系図**で枝が伸びていく、レシピ共有 Web アプリ。上級提出課題として作る（学習目的）。

**特徴**

- 自分のレシピが誰かにアレンジされ、**家系図**で広がっていくのが見える
- 親と子の**材料の差分**を色で見分けられる
- 失敗も、ワンタップで記録できる。元の投稿者へのヒントになる

状態: Go ＋ Vue ＋ SQLite で進めている。**「動く最小の形」のバックエンド（`backend/`）ができた**（ユーザー登録・ログイン・ログアウト、レシピの投稿・一覧・詳細・編集・削除、一覧の並びかえ）。構造化ログ（`log/slog`、JSON 1 行。リクエストごとの id つき）も入れた。画面（Vue のビルド結果）を実行ファイルに埋め込んでサーバーが配る形と、生きているかの確認 `/api/healthz` も入れた。第 2 段階のアレンジのバックエンドもできた（親を指定した投稿・詳細のアレンジの情報・削除の記録・差分 `/api/recipes/{id}/diff`・家系図 `/api/recipes/{id}/family`。画面は、読む画面〔詳細の入口・差分・家系図〕を作り、「アレンジして作る」画面は次の PR⑬ で作る）。サーバーのテストは 1648 件（サブテスト込み。一番上のテストで 328 本。うち 1 本は、`backend/web/` に画面のビルド結果をコピーしていないときだけ動き、コピー済みなら飛ばす）。SQLite を S3 へ取る・戻す script（`scripts/backup.sh`・`scripts/restore.sh`）と、そのテスト（偽の `aws` で 109 件。戻すとき番号を 10 億進めて、戻す前の画面の預かりが別の人のレシピを指さないことも守る。「動かす EC2 の札」で、作り直しの間に古い EC2 が S3 を上書きしないことも守る）もできた（本物の AWS でも動かして確かめた。docs/infrastructure.md の 3.1.1）。AWS の設計図（Terraform。`infra/`）も書いた（偽の provider のテスト 55 件と、読んで確かめる検査 73 件と、user_data の型紙の ShellCheck が通る。1 回目のデプロイは、本物の AWS（シドニー）で動かして確かめた。確かめて見つかった 3 つの不具合（メトリクスフィルターの書き方・CloudFront の policy ID・EC2 作り直しのときの VPC オリジンの付けかえ）は直した）。`frontend/`（Vue）は、登録・ログイン・ヘッダー・一覧・詳細・削除・投稿・編集までできた。第 2 段階の読む画面（詳細の「アレンジ元」「差分を見る」「家系図」の入口・差分・家系図）もできた（画面のテストは 760 件。「アレンジして作る」の本物の画面は PR⑬ までは「準備中です」と出る）（同時編集（409）の画面・先に削除されていたときの「新しいレシピとして投稿し直す」・PWA の manifest とアイコンも入れた）。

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
| 画像の置き場所 | Amazon S3（想定。最初の形には入れない） | - |

### 開発ツール

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| バージョン管理 | Git・GitHub（今は private。提出前に public にする） | Git 2.56.0 |
| コンテナー | Docker（PostgreSQL に切りかえる場合などに使う） | 29.9.2 |
| 自動チェック（CI） | GitHub Actions（`.github/workflows/ci.yml`）。PR のたび・main に入るたびに、サーバーの `go test` と `go test -race`、画面の `npm ci`・ビルド・`npm test`、`scripts/build-linux.sh` で作った linux/arm64 の実行ファイルの確認（ビルドした場所のパスが入っていない・画面が入っている）を動かす。ほかに、`infra`（シェルの台本を ShellCheck で検査。Terraform の設計図 `infra/` に fmt・validate・`terraform test`（偽の provider）・`scripts/test/infra-static.sh`・TFLint・Trivy）と、`scripts-test`（バックアップを取る・戻す script のテスト。偽の `aws` を使い、AWS には何もしない。root で動かし、SKIP が 1 つでもあれば失敗） | Go は `go.mod` と同じ版（1.27.4）、Node 26 |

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

`npm install` のあと `npm run dev`。<http://localhost:5180> を開く（`/api` は 8080 番のサーバーに転送される）。いまの画面は、登録・ログイン・一覧・詳細・削除・投稿・編集・409 の画面まで。

### 3. テスト

- 画面：`npm test`（全部通る）。
- サーバー：`cd backend` して `go test ./...`。終わりに出る `unlinkat` の失敗（exit 1）は、ウイルス対策ソフトとの競合で、テストの失敗ではない。`go test -race`（データ競合の検査）は gcc が要るので、手元の PC では動かさず、GitHub Actions（Linux）で動かす。
- バックアップ・戻しの script：Git Bash で `bash scripts/test/docker-run.sh`（Docker の中の Amazon Linux で動かす。この PC には `sqlite3`・`flock` がないため）。終了コードは 0＝全部 PASS・1＝FAIL・2＝道具がなくて飛ばした。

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
| [docs/requirements.md](docs/requirements.md) | 要件定義書（目的・核になる機能・ボタン・守る決まり・後回し・技術の候補・未決） |
| [docs/scenarios-minimum.md](docs/scenarios-minimum.md) | 場面の一覧：動く最小の形（登録・ログイン・レシピの投稿・一覧と詳細）と、画面の場面 F1〜F38。テストの観点（ユーザーと合わせて決めた）。テストの種類の表つき |
| [docs/scenarios-logging.md](docs/scenarios-logging.md) | 場面の一覧：構造化ログ（1-3.5）。リクエストごとのアクセスログ・request_id・出してはいけないもの・既存ログの置きかえ（L・R・S・P・M）、レビューで足した場面（X。書き出し後の panic・強制停止・待ち受けが先に止まるとき）、handler の前に net/http が返すものは記録されない例外（2.7 節） |
| [docs/scenarios-uncertain-failure.md](docs/scenarios-uncertain-failure.md) | 場面の一覧：結果が分からない失敗（通信切れ・時間切れ・5xx）のあとの扱い。入力と番号札の預かり・登録のあとの自動ログイン・帯の文言（U1〜U12）、編集の預かり・預かりの一覧・離れる確認（U13〜U16） |
| [docs/scenarios-edit-delete.md](docs/scenarios-edit-delete.md) | 場面の一覧：レシピの編集・削除・並びかえ（1-1）。同時編集（409）・削除済み・2 回押しなど。画面で確かめることも書く（1-2 で確かめる） |
| [docs/scenarios-web.md](docs/scenarios-web.md) | 場面の一覧：Go のサーバーが画面のファイルを配る（`go:embed`。キャッシュの決まり・道のすり抜け・履歴モード）、`/api/healthz`、ビルドと起動（画面がなければ起動を断る・`COOKSHARE_DEV_NO_WEB`・`-trimpath`）（W・H・B）。決めること C1〜C4・あいまいな点 A1〜A9・最初のレビューで足した場面 R1〜R12 とビルドの確かめ（5.1 節）つき |
| [docs/scenarios-restore.md](docs/scenarios-restore.md) | 場面の一覧：バックアップを取る・戻す script（PR⑨）。戻す（R1〜R42：印・最初のデプロイ・「ない」と「読めない」・壊れ・途中で止まる・2 回動く・秘密を出さない・ロック待ちと時間切れ（2 つのロックで締切を共有）・置いたあとの確かめ・pending の指紋）、取る（B1〜B24：印がなければ上げない・壊れた DB を上げない・待って順番に動かす・前回より利用者が減っていたら上げない・ロック待ちの時間切れ・写した時刻・読むだけで開く・空きの確かめ）、共通（S1〜S3）、決めたこと C1〜C6、レビューで直したこと（6・7・8 節）、古い EC2 が S3 を上書きしない「動かす EC2 の札」（9 節。R50〜R56・B30〜B37。PR⑪）|
| [docs/scenarios-terraform.md](docs/scenarios-terraform.md) | 場面の一覧：Terraform（PR⑩）。台帳・秘密を Git に入れない（T1〜T4）・バックアップ用 S3（P1〜P7）・CloudFront と VPC オリジン（A1〜A9）・EC2 と門番と IAM（E1〜E13）・起動のしくみ（U1〜U14。サーバーが起動を諦めたときの知らせ・死活の見張りと、その組み合わせ表）・アラーム（M1〜M6）、apply・destroy・作り直しの状態の組み合わせ表。テストは `infra/*/*.tftest.hcl` と `scripts/test/infra-static.sh` |
| [docs/api-design-minimum.md](docs/api-design-minimum.md) | API・データ設計：動く最小の形（道・送るもの返すもの・札の決まり・表の名前・テストの入口）。編集・削除・並びかえの約束（3.1 節）も含む |
| [docs/api-design-arrange.md](docs/api-design-arrange.md) | API・データ設計：アレンジ（フォーク）・差分・家系図（第 2 段階）。親の写し（`base_snapshot`）・元の番号と世代・投稿の `parentVersion`・`parentCopy`（親が消えたときの写し）、削除の記録（`deleted_recipes`）、詳細の `arrange` 欄、差分と家系図の道、材料の比べ方（名前・量のキー）、移行 |
| [docs/scenarios-arrange.md](docs/scenarios-arrange.md) | 場面の一覧：アレンジ・差分・家系図（第 2 段階）。投稿（AR）・詳細の `arrange`（DT）・差分（DF）・家系図（FM）・親の編集と削除（PE）・移行（MG）・画面（FA）、投稿の状態の組み合わせ表、チェックリストの確認、ユーザーと合わせること A1〜A10 |
| [docs/screen-design-arrange.md](docs/screen-design-arrange.md) | 画面設計書（第 2 段階）：アレンジして作る・差分・家系図・詳細の入口。パソコンとスマホ（360px）の図、409 のときの動き・書いている間に親が削除されたときの動き |
| [docs/checklist-before-writing.md](docs/checklist-before-writing.md) | 書く前のチェックリスト：過去の 4 アプリのレビュー指摘から、CookShare に当てはまる種類を選んだもの。レビューの観点にも使う。PR を書く前の手順つき（毎回最初に全部読み、テスト・実装・レビューの担当にもそのまま渡す）。2026-11-13 にレビュー 12 回分の指摘を反映（2026-11-14 に回 13＝PR⑩ の学びも追記） |
| [docs/frontend-test-contract.md](docs/frontend-test-contract.md) | 画面のテストの約束：実装の入口（createCookShare）・偽のサーバーと道具の置き方・jsdom で確かめられないこと |
| [docs/screen-design.md](docs/screen-design.md) | 画面設計書（1-2）：画面の一覧・URL、パソコンとスマホ（360px）の図、並べかえ・409・登録後のログインなど、ユーザーと合わせて決めた動き。場面は F12〜F40 |
| [docs/recipe-design.md](docs/recipe-design.md) | レシピの設計（案）：材料の比べ方・アレンジの持ち方（親の写し）・派生で直せる範囲、レビュー #7〜#10 の直し方（#7〜#10 は実装済み。D1〜D5 は決定済み。アレンジの API・場面は上の 3 つの第 2 段階の文書） |
| [docs/infrastructure.md](docs/infrastructure.md) | インフラ設計書（1-4）：EC2 + SQLite + CloudFront（VPC オリジン）の構成、決めること D1〜D8（おすすめつき）、部品、費用、片づけの手順、作らないもの、1-5 で確かめること |

ドキュメントを足したら、この表にも足す。

## インフラ構成（設計は決定。Terraform の設計図は書き、1 回目のデプロイで本物の AWS に作って確かめた。確認が済んだら片づけ（destroy）して、今は作っていない）

1 回目のデプロイ（1-5）は 2026-11-15 に済ませた（結果は [docs/infrastructure.md](docs/infrastructure.md) の 3.1.1）。Terraform の設計図（`infra/persist/`＝バックアップ用 S3、`infra/app/`＝それ以外）は PR⑩ で書き、偽の provider のテストまで通した（`apply` は 1-5 で実行した）。最初に「動く最小の形」（ログインとレシピ 1 件の投稿・一覧）を EC2 まで出し、**SQLite が EC2 で消えないか・費用**を早めに確かめる（要件定義書 8 節）。Terraform で作り、動くことを確かめて記録を残したら destroy する（家計簿アプリと同じ使い方）。

**決まっていること**

- リージョンは、このプロジェクトのリージョン（ap-southeast-2）だけ。ほかのリージョンには作らない。
- サーバーは EC2 に置く。データベースは SQLite（EC2 のディスクの中のファイル）。DB 専用のサーバー（RDS）は使わない。理由：SQLite はディスクにファイルを書く方式なので、ディスクが残る EC2 が合う（Fargate は入れかわるとディスクが消え、共有ディスクの上では SQLite のロックが不安定。Lambda・App Runner には永続するディスクがない）。費用も小さい：EC2（t4g.micro）+ SQLite は動かしているあいだ **1 日約 0.4 USD（1 か月約 12 USD）**で、Fargate + RDS + ALB（1 日約 2.1 USD）の約 5 分の 1。利用上限の 20 USD で約 50 日動かせる（シドニーの公式価格から計算。データ転送などは入れていない。くわしくは要件定義書 8.0）。
- 逃げ道：EC2 で SQLite が消えないか・費用を確かめて、合わなければ PostgreSQL（RDS）＋ Fargate を考える（2026-11-08 に決定）。
- SQLite のファイルは、サーバーを消すと一緒に消える。残したいときは S3 に退避する（WAL 方式なので、`.db` ファイルだけをコピーせず、`VACUUM INTO` などで取る）。
- 画像は S3（想定）。最初の形には入れない。

**構成（2026-11-13 に決定。くわしくは [docs/infrastructure.md](docs/infrastructure.md)）**

```
利用者 ──HTTPS──▶ CloudFront ──(AWS の中)──▶ EC2（Go のサーバー 1 つ）── SQLite のファイル
                  （既定のアドレス）                │
                                                    └─ バックアップ ─▶ S3
```

- HTTPS は、CloudFront の既定のアドレス（`https://〇〇.cloudfront.net`）を使う。ドメインは買わない（家計簿アプリと同じ。証明書の取得・更新がいらず、費用もほぼかからない）。
- 画面（Vue のビルド結果）は、Go のサーバーが `/api` と一緒に配る（プロセス 1 つ。nginx は置かない）。ビルドのとき `go:embed` で実行ファイルに埋め込む（実装済み。決まりは [docs/scenarios-web.md](docs/scenarios-web.md)）。S3 に置いて CloudFront で配る案（SNS と同じ）は、画像を入れるときに考え直す。
- EC2 は 1 台。外から直接入れない形にして、CloudFront の VPC オリジン（AWS の中の専用の通路）からだけ届くようにする。NAT ゲートウェイは置かない。入るときは Session Manager（SSH は使わない）。
- SQLite のバックアップは 1 時間ごとに S3 へ（アプリを destroy しても残る別の S3）。サーバーを作り直したときは最新のバックアップから戻すが、**最大 1 時間ぶんの登録・投稿は戻らず、戻した直後は全員がログインし直す**。バックアップが読めない・壊れているときは、空の DB で始めず止まる（バケットに版が 1 つもない最初のデプロイのときだけ、空の DB で始める）。最新の版が壊れていたら、前の版へ戻すのは手作業（14 日より前は戻せない）。
- ログは CloudWatch Logs に 30 日。CloudFront のログ（利用者の IP・クエリ文字列・User-Agent が入る）は S3 に 14 日だけ置く。
- EC2 には公開アドレスがあるが、入る道は開けていない（CloudFront の VPC オリジン専用の門番からだけ通す）。
- destroy の前後の手順は [docs/infrastructure.md](docs/infrastructure.md) の 5 節。

**1-5 で確かめたこと（2026-11-15）**：公開サブネットの EC2 を VPC オリジンにできるか（公式文書に明記がない）は、**できた**（docs/infrastructure.md の 3.1.1）。
