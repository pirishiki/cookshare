# CookShare

レシピを投稿し、ほかの人がアレンジして作ると**家系図**で枝が伸びていく、レシピ共有 Web アプリ。上級提出課題として作る（学習目的）。

**特徴**

- 自分のレシピが誰かにアレンジされ、**家系図**で広がっていくのが見える
- 親と子の**材料の差分**を色で見分けられる
- 失敗も、ワンタップで記録できる。元の投稿者へのヒントになる

状態: Go ＋ Vue ＋ SQLite で進めている。**「動く最小の形」のバックエンド（`backend/`）ができた**（ユーザー登録・ログイン・ログアウト、レシピの投稿・一覧・詳細）。テスト 457 件（サブテスト込み）がすべて通る。`frontend/`（Vue）は、まだ試しのコード（タイトルを保存して一覧に出すだけ）のまま。

## 技術スタック

選んだ理由と候補は [docs/requirements.md](docs/requirements.md) の 8 節（**バージョンの表の正は 8.1**。この README の表を直すときは、8.1 も直す）。作り始めるときに、より新しい版が出ていないか確かめる。

### フロントエンド（`frontend/`）

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| 実行環境 | Node.js | 24.22.2 |
| パッケージ管理 | npm | 11.19.1 |
| 画面 | Vue | 3.5.45 |
| 言語 | TypeScript | 6.0.3 |
| ビルドツール | Vite（`@vitejs/plugin-vue`） | 8.3.6（6.0.10） |
| 型チェック | vue-tsc | 3.3.14 |

### バックエンド（`backend/`）

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| 言語 | Go（標準ライブラリの `net/http` で道を振り分ける。フレームワークは使わない） | 1.27.3 |
| API 形式 | REST API（JSON） | - |
| ログイン（認証） | JWT（HS256。標準ライブラリだけで署名を作る・確かめる）＋ bcrypt（`golang.org/x/crypto`） | `golang.org/x/crypto` 0.58.0 |
| DB アクセス | 標準の `database/sql`。SQL は Go のコードに直接書く（`?` で値を差し込む）。増えたら sqlc に移す | - |
| テスト | Go の `testing` ＋ `httptest`（本物の SQLite を一時フォルダーに作る） | - |

### データベース・画像

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| データベース | SQLite（`modernc.org/sqlite`。C のコンパイラーが要らない Go 製）。合わなければ PostgreSQL に切りかえる | 1.61.1 |
| 画像の置き場所 | Amazon S3（想定。最初の形には入れない） | - |

### 開発ツール

| 区分 | 技術 | バージョン |
| --- | --- | --- |
| バージョン管理 | Git・GitHub（今は private。提出前に public にする） | Git 2.56.0 |
| コンテナー | Docker（PostgreSQL に切りかえる場合などに使う） | 29.9.2 |

## 起動方法

手元で動かす（Windows）。

1. **サーバー**（`backend/`）：環境変数 `JWT_SECRET`（札の署名の鍵。**32 文字以上**。ないと起動しない）を設定して動かす。`COOKSHARE_DB`（DB のファイル。既定は `cookshare.db`）と `COOKSHARE_ADDR`（既定は `:8080`）で変えられる。
   ```
   cd backend
   go build -o cookshare.exe .
   $env:JWT_SECRET = "32文字以上の長いでたらめな文字を入れる........"
   ./cookshare.exe
   ```
   `go run` は、止めるときに子のプロセスが残ることがあるので、いったん exe にして動かす。
2. **画面**（`frontend/`）：`npm install` のあと `npm run dev`。<http://localhost:5180> を開く（`/api` は 8080 番のサーバーに転送される）。ただし画面は、まだ試しのコード。
3. **テスト**：`cd backend` して `go test ./...`。終わりに出る `unlinkat` の失敗（exit 1）は、ウイルス対策ソフトとの競合で、テストの失敗ではない。

## 文書の一覧

| 文書 | 内容 |
| --- | --- |
| [docs/requirements.md](docs/requirements.md) | 要件定義書（目的・核になる機能・ボタン・守る決まり・後回し・技術の候補・未決） |
| [docs/scenarios-minimum.md](docs/scenarios-minimum.md) | 場面の一覧：動く最小の形（登録・ログイン・レシピの投稿・一覧と詳細）。テストの観点（ユーザーと合わせて決めた）。テストの種類の表つき |
| [docs/api-design-minimum.md](docs/api-design-minimum.md) | API・データ設計：動く最小の形（道・送るもの返すもの・札の決まり・表の名前・テストの入口） |
| [docs/checklist-before-writing.md](docs/checklist-before-writing.md) | 書く前のチェックリスト：過去の 4 アプリのレビュー指摘から、CookShare に当てはまる種類を選んだもの。レビューの観点にも使う |
| [docs/recipe-design.md](docs/recipe-design.md) | レシピの設計（案）：材料の比べ方・アレンジの持ち方（親の写し）・派生で直せる範囲、レビュー #7〜#10 の直し方。ユーザーと決める前 |

文書を足したら、この表にも足す。
