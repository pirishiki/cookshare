# インフラ設計書

CookShare を AWS に置くときの設計。順番表の **1-4**。まだ何も作っていない。**2 節の D1〜D8 は 2026-11-13 に「おすすめ」で決定。** その後の Opus のレビュー（33 件）を受けて、バックアップの戻し方・秘密の作り方・ログの集め方・CloudFront の設定などを直した（同じ日）。この設計をもとに Terraform（テラフォーム。インフラをコードで書く道具）を書く。作ったあとの確認は 1-5（1 回目のデプロイ）。D1 だけは 3.1 節の確認の結果で選び直すことがある。

リージョンは、このプロジェクトのリージョン **ap-southeast-2（シドニー）** だけ。CloudFront（クラウドフロント）は世界共通のサービスなので、リージョンの縛りの外。AWS WAF と CloudWatch Logs を us-east-1 に作ることはしない（棚卸しでは念のため us-east-1 も見る。5 節）。

## 1. 構成

```
利用者（ブラウザ・スマホ）
   │ HTTPS
   ▼
CloudFront（既定のアドレス https://〇〇.cloudfront.net。ドメインは買わない）   ──ログ──▶ S3（CloudFront ログ用・14 日）
   │ VPC オリジン（AWS の中の専用の通路。インターネットを通らない）
   ▼
┌──────────── VPC（ap-southeast-2。自分専用のネットワーク。公開サブネット 1 つ） ────────────┐
│  EC2 t4g.micro × 1（Amazon Linux 2023・Arm。公開 IPv4 はあるが、門番で入口を閉じている）     │
│    Go のサーバー 1 つ（/api と画面のファイルを一緒に配る）                                  │
│    SQLite のファイル（ディスク gp3 8GB・暗号化）                                            │
│    1 時間ごと：VACUUM INTO → 確かめる → S3（バックアップ用）へ                               │
│    ログ：アプリが /var/log/cookshare/app.log に JSON 1 行で書く ──▶ CloudWatch エージェント ──▶ CloudWatch Logs │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
S3（プログラム用）：programs/　　　　　　　　　　 … アプリ側の Terraform で作る（片づけで消える）
S3（バックアップ用）：backups/cookshare.db　　　 … **別の Terraform で作る。アプリを destroy しても残る**
SSM Parameter Store：/cookshare/jwt-secret（SecureString）… EC2 が作る（なければ作る。バックアップから戻すたびに作り直す）
```

- **入口は CloudFront だけ。** EC2 の門番（セキュリティグループ）は、CloudFront の VPC オリジン専用の門番からの通信だけを通す。EC2 には公開アドレスがあるが、入る道は開けていないので、外から直接たたいても届かない（公開アドレスは、EC2 から SSM・CloudWatch・S3 へ出る出口に使う）。
- **SSH（遠隔ログイン）は使わない。** 入るときは Session Manager（セッションマネージャー。鍵もポートの開放も要らない）。
- **画面もサーバーが配る。** プロセスは 1 つ。nginx は置かない。S3 から配る案は、写真を入れる第 3 段階で考え直す（D2）。
- **写真・WAF・複数台・RDS は作らない**（理由は 6 節）。

## 2. 決めること（2026-11-13 に全部「おすすめ」で決定。レビューで中身を直した）

| # | 決めること | 決定 | ほかの案と、そのちがい |
| --- | --- | --- | --- |
| D1 | CloudFront から EC2 への通路 | **VPC オリジン**。EC2 は公開サブネットに置くが、門番は CloudFront 専用の門番からだけ通す | **A** 門番で CloudFront の IP 一覧（マネージドプレフィックスリスト）だけ通す：設定は簡単だが、CloudFront から EC2 までの区間が**インターネットを通る HTTP**になる（パスワードや札が平文で流れる）。**B** EC2 を私的なサブネットに置く：SSM・CloudWatch の出口に VPC エンドポイント（有料のものが 3〜4 本。1 本 1 日約 0.24 USD で、合わせて 1 日約 0.7〜1.0 USD）が要る。NAT（1 日約 1.4 USD）よりは安いが、公開アドレス（1 日 0.12 USD）の 6〜8 倍。**D1 は 1-5 の最初に、小さく作って確かめる**（3.1 節） |
| D2 | 画面を配る場所 | **Go のサーバーに同梱**（`go:embed` で画面のビルド結果を実行ファイルに埋め込む） | S3＋CloudFront で配る（SNS と同じ）：キャッシュは強いが部品が増える。写真を入れるとき（3-5）に考え直す |
| D3 | サーバーの入れ方 | 手元の PC で `GOOS=linux GOARCH=arm64 go build -trimpath`（`scripts/build-linux.sh`。画面の埋め込みもする）→ `aws s3 cp` で `programs/` に置く（**ユーザー自身のサインインで置く。CI から置く権限は作らない**）→ EC2 が起動時に取って systemd で動かす。新しい版の出し方は 5.2 節 | EC2 の上でビルド：Go のツールを入れる手間。コンテナ：SQLite と相性が悪い（8.0 節の理由）。CI から自動で置く（GitHub OIDC のロール）：`programs/` に書ける人は EC2 の上で好きなプログラムを動かせるので、権限を足す価値が出るまで作らない |
| D4 | SQLite のバックアップ | **1 時間ごと**に取って S3 へ。**バックアップ用の S3 は別の Terraform で作り、アプリを destroy しても残す**。戻し方・確かめ方は 4 節 | 1 日 1 回：サーバーが壊れたとき最大 1 日ぶん消える。EBS スナップショット：WAL の途中を取るおそれ。**`.db` ファイルだけのコピーはしない** |
| D5 | JWT_SECRET | **Terraform は入れ物を作らない。** EC2 が起動のとき、まず `get-parameter` で調べ、なければ乱数から作って `put-parameter`（`--overwrite` なし）で書く。同時に作られて `ParameterAlreadyExists` になったときだけ成功扱いにして `get` し直す（ほかのエラーは止まる。EC2 を作り直したときは SSM に残っているので、そのまま使う）。バックアップから戻したときだけ、4.2 の 6 で `--overwrite` で作り直す（消さない）。destroy では手で消す（5.1 節） | Terraform で入れ物を作る：値が tfstate（手元の平文のファイル）に書かれる可能性が高い（`ignore_changes` は差分を無視するだけで、読み取りは止めない）。仮の値が Git に載る |
| D6 | アプリのログ | アプリの標準出力 → systemd が `/var/log/cookshare/app.log` に追記 → logrotate → **CloudWatch エージェント（ファイルを読む）**で `/cookshare/app`（ap-southeast-2）へ。**保存 30 日**。アクセスログに相手の IP は**もともと出ない**。**メトリクスは集めない**（ログだけ。集めるとカスタムメトリクスの料金がかかる） | journald から直接：CloudWatch エージェントが journald を直接読めるか確かめられなかった（対応していない可能性が高い）ので使わない。14 日：費用はほぼ同じで、不具合の調べに足りないことがある |
| D7 | 「handler の前に net/http が返す要求」が記録されない例外（要件定義書 6 節） | **CloudFront のアクセスログを S3 に取る**（ap-southeast-2・14 日で自動削除）。形のおかしい要求は CloudFront が先に整えるか断る。EC2 まで来て net/http が断るものは、CloudFront から見える（状態コード 400 など）。**標準ログは「できるかぎり届ける」もので、全部そろう保証はない**ので、「ほぼ残る」と書く | 取らない：例外のまま。CloudFront の標準ログ v2 を CloudWatch Logs に送る：CloudFront が us-east-1 にしか送れないので使わない |
| D8 | 相手の IP | アプリのログには**出さない**（CloudFront を前に置くと、Go に届く接続の相手は CloudFront の通路になり、利用者の IP ではない）。CloudFront のログには利用者の IP が入る。**そのログは 14 日で消す**。CloudFront のログには IP のほか、**クエリ文字列（`?` 以降）と User-Agent も入る**（アプリのログは `?` 以降を出さない決まりなので、ここだけ例外。クエリには個人情報を入れない作りなので許す。README に書く） | CloudFront のログを取らない（D7 と組み合わせ） |

## 3. 部品の一覧

| 部品 | 決まり |
| --- | --- |
| VPC | 公開サブネット 1 つ（ap-southeast-2a）。インターネットゲートウェイあり（VPC オリジンに必要）。**NAT ゲートウェイなし** |
| セキュリティグループ | 入る：CloudFront の VPC オリジン専用の門番（`CloudFront-VPCOrigins-Service-SG`）から TCP 8080 だけ。出る：HTTPS（443）だけ（VPC の DNS・時刻の通信はこの門番の外で通る）。SSH（22）は開けない。**作る順番**：VPC オリジンを先に作る → その門番の ID を引く → EC2 側の「入る」のルールを足す（Terraform は 2 段階の `apply` か `depends_on`）。**片づける順番**：EC2 側のルールを先に消さないと、VPC・サブネットが消せないことがある（1-5 で確かめる） |
| EC2 | t4g.micro（Arm）。AMI は ID で固定し（`ignore_changes = [ami, user_data]`）、新しい AMI が出たときに勝手に作り直さない。ルートディスク gp3 8GB・暗号化。**IMDSv2 必須**（`http_tokens = required`）。キーペアなし。**CPU クレジットは `standard`**（t4g の既定は `unlimited` で、負荷が続くと追加料金がかかる）。メモリ使用量を 1-5 で見る（nano にする前に、SSM・CloudWatch の 2 つのエージェントと一緒に動かして確かめる） |
| 起動のしくみ | `user_data` は秘密を出力しない（`set -x` を使わない）。順番は、① `sqlite3`・CloudWatch エージェントを入れる ② **CloudWatch エージェントを先に動かす**（戻しの失敗の理由をログに残すため。戻しのログは `/var/log/cookshare/restore.log`）③ プログラムを S3 から取る（取り消せない「戻し」より前に、置き忘れで止まるのを防ぐ）④ JWT_SECRET を用意（D5）⑤ unit を有効にする：`cookshare-restore`（**起動のたびに動く oneshot**。`user_data` は最初の 1 回しか動かないので、戻しは unit が受け持つ。4.2）／`cookshare`（戻しが終わり「印」ができてからだけ起動。`Requires`・`After`・`ConditionPathExists`）／バックアップの timer（同じ印が条件）。サーバーは専用の一般ユーザーで動かす。環境変数は `AWS_DEFAULT_REGION=ap-southeast-2`（`aws` コマンドが場所を迷わないように）、`COOKSHARE_DB=/var/lib/cookshare/cookshare.db`、`COOKSHARE_ADDR=:8080`。`JWT_SECRET` は unit ファイルに書かず、起動の直前に root が SSM から取って `/run/cookshare.env`（権限 0600、root 所有）に書き、`EnvironmentFile` で渡す。`Restart=on-failure` を付ける。**`COOKSHARE_DEV_NO_WEB` は付けない**（開発用の印。本番で付けないので、画面のファイルが入っていない実行ファイルを置きまちがえたときは、起動を断る（終了コード 1）。画面が出ないまま「healthz は 200」で動き続けない。scenarios-web.md の B2） |
| IAM ロール（EC2 用） | **`AmazonSSMManagedInstanceCore` は使わず**、自作の最小の権限にする（管理ポリシーには SSM の全パラメータの読み取りが入っているため）：SSM エージェントに要る最小（`ssm:UpdateInstanceInformation`・`ssmmessages:*`・`ec2messages:*`）／S3：`programs/*` の読み（`GetObject`）、`backups/*` の読み書き（`GetObject`・`PutObject`）、**`s3:ListBucket` と `s3:ListBucketVersions`（バケットの ARN に対して、`s3:prefix` の `StringLike` で `backups/*` と `programs/*` に絞る）**。**古い版を読む権限（`GetObjectVersion`）は付けない**（最新が壊れたときの戻しはユーザーの手作業。4.4）／SSM：`/cookshare/jwt-secret` の `GetParameter`・`PutParameter`（`DeleteParameter` は付けない。4.2 は上書きで作り直す）。SecureString は AWS 管理のキー（aws/ssm）で暗号化するので KMS の権限は足さない（自分のキーを使うなら `kms:Decrypt`・`Encrypt` が要る）／CloudWatch Logs：`log-group:/cookshare/app:*` への `logs:CreateLogStream`・`PutLogEvents`・`DescribeLogStreams`。`*` と FullAccess は使わない。**SSM の Run Command（5.2）で足りない権限が出ることがある（`ssm:GetDocument` など。未確認）ので、1-5 で「Session Manager で入れる・Run Command が通る・管理対象に出る」を確かめ、足りないものだけを足す** |
| S3（バックアップ用・別の Terraform） | 公開しない・暗号化・**バージョン管理あり**。キーは `backups/cookshare.db` の 1 つ。**古い版だけを 14 日で消す**（`noncurrent_version_expiration`。今の版は消えない）。`prevent_destroy`。`aws:SecureTransport = false` を断るバケットポリシー |
| S3（プログラム用） | 公開しない・暗号化。`programs/`。アプリ側の Terraform で作る（片づけで消える）。SecureTransport を断るポリシー |
| S3（CloudFront ログ用） | 公開しない・暗号化。CloudFront の旧式の標準ログは ACL で書き込むので、Object Ownership は `BucketOwnerPreferred`（ACL を有効）。14 日で自動削除。`force_destroy = true`。新しい形式（v2）の S3 宛ては ACL が要らないが、設定の API を us-east-1 で呼ぶ必要があるかもしれない（未確認）ので、リージョンの決まりを守れる旧式にする |
| CloudFront | 入口。HTTPS のみ（HTTP は HTTPS に移す）。**`/api/*`：`allowed_methods` は 7 つ全部**（GET・HEAD・OPTIONS・PUT・POST・PATCH・DELETE。既定の GET・HEAD だけだと、登録・ログイン・投稿・編集・削除が全部断られる）。キャッシュしない・`Authorization` を EC2 に渡す（`CachingDisabled`＋`AllViewerExceptHostHeader`）。**`/assets/*`**（ファイル名に印がつく）：長くキャッシュ。**既定の振る舞い**（`index.html`・`manifest.json` ほか）：`CachingDisabled`（最小 TTL 0）。Go のサーバーは、`/api` の返事（成功もエラーも）に `Cache-Control: no-store`、`/assets/*` の成功に `public, max-age=31536000, immutable`、それ以外（画面・画面側の 404・405）に `no-cache` を付ける（scenarios-web.md の W16）。AWS が用意した安全のヘッダー（`Managed-SecurityHeadersPolicy`）を付ける。**生きているかの確認は `/api/healthz`**（`/api/*` にあるのでキャッシュされない） |
| CloudWatch Logs | `/cookshare/app`、30 日（D6）。ap-southeast-2。EC2 より**先に**作る |
| 失敗の知らせ | バックアップが成功したら、アプリの外のスクリプトが `backup ok` の行をログに書く。その行の数を数えるメトリクスフィルターと、**3 時間 1 件もなかったら鳴るアラーム**（データなしも「ない」と扱う）→ SNS → ユーザーのメール（購読の確認メールを承認する）。**戻しの失敗は別に、すぐ鳴らす**：戻しの script は、止まるとき `restore failed` の行を書く（`restore.log`）。その行が 1 件でもあれば鳴るアラーム（同じ SNS へ）。アラームは 1-5 で鳴らして確かめる |
| Terraform | `cookshare/infra/app/`（アプリ）と `cookshare/infra/persist/`（バックアップ用の S3）の 2 つに分ける。状態（tfstate）は手元に置いて Git に入れない（SNS と同じ）。`infra-check` の道具（fmt・validate・TFLint・Trivy・ShellCheck）は、cookshare にも足す（3.2 節）。Trivy が出す指摘（ログ用 S3 の KMS なし・バージョン管理なし など）は、「わざと」とする理由を書いて止める |

### 3.1 1-5 の最初に確かめること（まだ確かめていないもの）

公式の説明では、VPC オリジンの EC2 は「私的なサブネット」に置くことになっている。公開サブネットに置いて公開アドレスを持たせた形が動くかは、公式文書にはっきり書いていない（既存の公開の EC2 を VPC オリジンに移す手順は書いてある）。**だから、最初に EC2 1 台＋VPC オリジンだけを小さく作って、`curl` で届くかを確かめる。**

| 結果 | 次の手 |
| --- | --- |
| 動く | この設計のまま進める |
| 動かない | D1 の A か B を、費用と安全をユーザーと比べて選び直す |

そのほか 1-5 で確かめること（動かして確かめるまでは「動く」と言わない）：

| 確かめること | 見るところ |
| --- | --- |
| 書き込み系のメソッド（POST・PUT・DELETE）が EC2 まで届く | 登録・投稿・編集・削除が通る |
| `Authorization` が EC2 まで届く／30 秒の待ち時間で足りるか | ログイン後の操作 |
| `index.html` が古いまま残らない／`/api/healthz` が古い 200 を返さない | サーバーを止めて `curl` |
| CloudWatch エージェントがログのファイルを読んで送る／ログが来る | CloudWatch Logs の画面 |
| バックアップが毎時間取れて、S3 の版が増える／失敗したらアラームが鳴る | S3・アラーム。わざと失敗させる |
| **EC2 を作り直したとき、バックアップから DB が戻り、全員がログアウトされる**（4 節） | 作り直す前後で同じレシピが読める |
| **バックアップが読めない・壊れているとき、サーバーが空の DB で起動せず止まる**（4 節）／「ない」と「読めない」が区別できる（オブジェクトがないとき・権限を外したとき・バケット名を間違えたときの 3 通り）／戻しの途中で EC2 を止めても、次の起動で続きからやり直せて、サーバーが空の DB を作らない／止まったとき `restore failed` のアラームが鳴る | 権限を外す・ファイルを壊す・戻しの途中で止めて試す |
| `ListBucket` の条件（`s3:prefix`）が `list-object-versions` で効く／`PutParameter` だけで上書きできる／SSM エージェントの最小権限で Run Command が通る／ロググループの ARN の書き方で書き込める | 実際に動かして、`AccessDenied` が出ないこと |
| 作り直したあとの VPC オリジンと門番の付けかえ／片づけの順番で消せる | `terraform destroy` が通る |
| メモリ使用量／追加の費用（VPC オリジンの料金は、公式の料金表で 0 を確かめる）／CloudFront の無料枠が有料プランでも使えるか | Billing の画面 |
| `sqlite3` コマンドが入っているか／`/tmp` が tmpfs か | 起動のログ（`/tmp` は使わない設計） |

### 3.2 コードの側で、先に直しておくこと（1-5 より前。それぞれ落ちるテストを先に作る）

| 内容 | 理由 |
| --- | --- |
| **実装済み（PR⑧）**：Go のサーバーが画面のファイルを配る（`go:embed`。`/api` と `/assets` 以外で拡張子のない道は `index.html` に戻す。拡張子つきで入れ物にないもの（`/favicon.ico` など）と、`/assets` の下で入れ物にないものは 404。`.` で始まる名前の要素を含む道も 404。`/assets/*` の成功に長いキャッシュ、画面の返事に `Cache-Control: no-cache`、API に `no-store`。決まりは [scenarios-web.md](scenarios-web.md)） | それまでの Go のサーバーは `/api` だけだった（D2） |
| **実装済み（PR⑧）**：`/api/healthz`（DB のアプリの表を 1 件読んで 200、読めなければ 503）を足す | 手元・CloudFront から生きているか確かめるため。`/api/*` はキャッシュされない |
| ログをファイルに書く設定は systemd 側（`StandardOutput=append:`）で行うので、アプリは今の標準出力のまま | アプリの変更は不要。scenarios-logging.md の「journald」の記述を直す |
| **実装済み（PR⑧）**：`go build -trimpath` をデプロイの手順と CI に入れる（`scripts/build-linux.sh`。スクリプトの最後で、ビルドした場所のパスが入っていないことと画面が入っていることを `grep -a -c -F` で確かめ、CI の `linux-build` も同じスクリプトを動かす） | panic の記録にソースの絶対パスが入らないように（要件定義書 6 節） |
| CI に `infra` の必須チェックを足す／`infra-check` のスキルに cookshare を足す | Terraform を足したあと、PR のたびに fmt・validate・TFLint・Trivy・ShellCheck を動かす。いまのスキルは taskmanagement と SNS だけが対象 |
| 戻したあと「全員をログアウトさせる」処理（リフレッシュトークンを全部無効にする。SQL は実装のとき、テーブルを読んで決める）と、戻しの script（4.2）・バックアップの script（4.1）のテスト（偽の S3 で：ない／読めない／壊れている／途中で止まる／2 回動く） | 4 節の理由。シェルの script は ShellCheck をかける |

## 4. バックアップと戻し方（データが黙って消えないために）

### 4.1 取る（1 時間ごとの timer）

1. 専用のディスク上の場所（`/var/lib/cookshare/backup-tmp/`。`/tmp` は使わない）に、毎回ちがう名前のファイルを作る。成功しても失敗しても最後に消す。
2. `sqlite3` で `.timeout 5000` のあと `VACUUM INTO` する（WAL 方式でも、動いているサーバーと同時に取れる）。サーバーと同じユーザーで動かす。script の先頭で `flock` を取り、2 つ同時に動かない（timer と手動が重なっても、古い取り込みが後から上がって新しい版を上書きしない）。**戻し完了の印がなければ、何も上げずに終わる**（4.2）。
3. `PRAGMA integrity_check` が `ok` で、**アプリの表がそろっている**ときだけ、S3 の `backups/cookshare.db` に上げる（ほかなら、アップロードせず失敗として終わる）。
4. 上げられたら `backup ok` の行をログに書く（3 節の「失敗の知らせ」がこの行を数える）。

### 4.2 戻す（`cookshare-restore.service`。起動のたびに動く oneshot。サーバーより前に動き、サーバーは「戻し完了の印」がないと起動しない）

**印**＝`/var/lib/cookshare/.restore-done`。サーバー（`ConditionPathExists`）とバックアップの timer は、この印がないと動かない。バックアップの script も、印がなければ何も上げない（空の DB を上げて良い版を押し流さないため）。`user_data` は最初の 1 回しか動かないので、戻しは `user_data` ではなく、この unit が毎回の起動で受け持つ。

**どこかで失敗したら止まる。** 止まる＝サーバーも timer も起動しない・EC2 は動いたまま・ログは `restore.log` に出る（CloudWatch エージェントは先に動かしてある）・直すのはユーザーが Session Manager から手で行う。

| 場合 | 動き |
| --- | --- |
| 印がある | 何もしない（再起動のたびに上書きしない） |
| 印がなく、DB のファイルがある | 戻しの途中で止まった跡。下の 4〜5（JWT_SECRET の作り直しとトークンの無効化。何度やっても害がない）をやり直して、印を作る |
| 印も DB もない | 下の 1〜 に進む |

1. **S3 を調べる**：`aws s3api list-object-versions --prefix backups/cookshare.db`（`aws s3 ls` や `head-object` ではなく、一覧で調べる。権限の条件が一覧にだけ付くため）。
   - 調べるのに失敗した（権限・通信・`NoSuchBucket`＝バケット名の間違い）→ **止まる**。「ない」と「読めない」を混ぜない。
   - 版も削除マーカーも **1 つもない** → 最初のデプロイとして、空の DB で始めてよい（サーバーが自分で作る）。**印を作って終わる。** 変数で許すのではなく、バケットの中身から自動で決める（変数を true のまま残して、あとで空の DB が良い版を押し流す経路をなくすため）。
   - 版や削除マーカーはあるのに、今の版がない（消された）→ **止まる**（ユーザーが 4.4 の手順で決める）。
2. **一時ファイルに取る**：`/var/lib/cookshare/restore-tmp/` にダウンロードする（本物の DB と同じディスクに置く。名前の付けかえ `rename` が一瞬で終わり、途中の姿が残らないため）。
3. **一時ファイルを確かめる**：`PRAGMA integrity_check` が `ok`／アプリの表がそろっている／`user_version` が期待どおり。落ちたら **止まる**（前の版へ戻すのは 4.4 の手作業）。
4. **一時ファイルの中で、全員をログアウトさせる**：リフレッシュトークンを全部無効にする（SQL は実装のとき、表を読んで決める）。理由：バックアップから戻すと、最大 1 時間ぶんの登録・削除・ログアウトが巻き戻る。最後の 1 時間に登録した人 X の番号が空き、次に登録した人 Y が**同じ番号**になると、X の（まだ有効な）札で Y として操作できてしまう。無効にしたはずのトークンの復活も防ぐ。
5. **名前を付けかえて置く**（これが戻しの本体）：古い `-wal`・`-shm` を消してから `rename`。持ち主をサーバーのユーザーに、権限を 0600 にする（サーバーが書けないと、起動を繰り返して失敗する）。
6. **JWT_SECRET を作り直す**：乱数を作り、`put-parameter --overwrite` で上書き（消さない。消してから作る間の空白がなく、`ssm:DeleteParameter` の権限も要らない）。
7. **印を作る。** そのあとサーバーが起動し、timer と合わせて動き出す。

途中で止まっても、印がないので次の起動で最初から（または上の表の 2 行目から）やり直せる。名前の付けかえ（5）が終わる前に止まったときは、サーバーが空の DB を作ることはない（印がなければサーバーは起動しない）。

### 4.3 失うかもしれないもの（正直に書く）

- サーバーが壊れて作り直したとき、**最後のバックアップから最大 1 時間ぶん**のデータ（登録・投稿・編集・削除）が戻らない。README にも書く。
- 戻した直後、全員が一度ログインし直す。
- バックアップの古い版は 14 日で消える。**14 日より前に壊れたものは戻せない。** 最新の版が壊れていたとき、自動で前の版へ戻る仕組みは作らない（サーバーに「古い版を読む」権限を持たせないため）。手で戻す手順は 4.4。
- `integrity_check` は「DB として壊れていない」ことしか見ない。空の DB でも `ok` になるので、3 の「アプリの表がそろっている」で補う。それでも、中身が少ない（途中の状態の）DB は見分けられない。
- 新しい AMI が出ても、勝手に EC2 を作り直さない（`ignore_changes`）。作り直すのは 5.3 節の手順のときだけ。

### 4.4 最新の版が壊れているとき・消されたとき（ユーザーの手作業。自分のサインインで）

1. `aws s3api list-object-versions --bucket <バックアップ用> --prefix backups/cookshare.db` で版を並べる。
2. 戻したい版を選び、`aws s3api copy-object` で最新の版にする（`--copy-source` に `versionId` を付ける）。
3. EC2 で `systemctl restart cookshare-restore`（印を消してから）。または EC2 を作り直す（5.3）。

## 5. 手順

### 5.1 片づけ（destroy）

1. **サーバーを止める**（`systemctl stop cookshare`）→ バックアップを **unit 経由で** 1 回取る（`systemctl start cookshare-backup`。script を直接動かさない。timer の途中なら、終わるのを待つ）。
2. S3 の `backups/cookshare.db` の最新の版の日時が、サーバーを止めた時刻より**新しい**こと、大きさ、`integrity_check` が `ok` なのを確かめる。
3. 残したいデータがあれば、手元に落とす。手元の PC のバックアップは、不要になったらユーザーが消す（メールアドレスとパスワードのハッシュが入っている）。
4. **`infra/app/` だけを** `terraform destroy`（`infra/persist/` の S3 は消さない。バックアップを残すため）。
5. **手で消す**：SSM のパラメータ `/cookshare/jwt-secret`（Terraform の外で作ったので `destroy` では消えない。消す権限はユーザー自身のサインインにある）。
6. **消えたものを `aws` で数える**（リージョンは ap-southeast-2。**CloudWatch Logs と WAF は us-east-1 も見る**）：EC2・EBS・公開アドレス・VPC・サブネット・インターネットゲートウェイ・VPC オリジンと CloudFront が作った門番・ネットワークインターフェース・IAM のロールとインスタンスプロファイル・CloudFront・S3（プログラム用・ログ用）・CloudWatch のロググループ・アラーム・SNS・SSM。CloudFront は消えるまで十数分かかる。
7. バックアップ用の S3 を残すか消すかは、ユーザーに聞く（費用はほぼかからない）。

### 5.2 新しい版を出す（アプリ側。EC2 は作り直さない）

1. 手元で、Git Bash で `bash scripts/build-linux.sh`（PowerShell の `bash` は WSL の入口になるので使わない）（画面のビルド → `backend/web/` にコピー → `GOOS=linux GOARCH=arm64 go build -trimpath`。画面が入っていない実行ファイルは本番で起動しない）→ できた `backend/bin/cookshare-linux-arm64` を `aws s3 cp` で `programs/` へ。
2. SSM の Run Command（または Session Manager）で、EC2 の上で：`systemctl stop cookshare` → `systemctl start cookshare-backup`（**unit 経由**。バックアップの script には `flock` を入れ、2 つ同時に動かない）→ S3 の版が新しいことを確かめる → 新しいプログラムを取る → `systemctl start cookshare` → `/api/healthz` を確かめる。
3. 画面だけの変更も、画面を実行ファイルに埋め込むので、同じ手順で出す。

### 5.3 EC2 を作り直す（AMI の更新・壊れたとき）

1. 止められるなら、5.2 の 2 のバックアップまでを先に行う（失うのは 0）。壊れていて止められないときは、最後のバックアップから戻す（最大 1 時間ぶん失う）。
2. **古い EC2 を先に消してから、新しい EC2 を作る**（`create_before_destroy` にしない）。古い EC2 の timer が、戻した新しい DB のバックアップを古い DB で上書きしないように。
3. 作り直したあと、4.2 で戻す（JWT_SECRET の SSM は残っているので、②は「ある」と分かって使い、4.2 の 6 で作り直す）。

### 5.4 作る順番（Terraform）

1. `infra/persist/`（バックアップ用の S3）→ 2. `infra/app/`（バックアップ用の S3 は**決まった名前で探して**使う。`data "aws_s3_bucket"` で名前を引くので、名前を間違えると `plan` の時点で止まる。間違った名前の「空のバケット」を新しく作って、4.2 が最初のデプロイと誤解する経路をなくすため）：ログ用 S3・プログラム用 S3・ロググループ（EC2 より先）→ IAM → VPC → VPC オリジン → 門番のルール（2 段階）→ EC2 → CloudFront → アラーム・SNS。

## 6. 費用（シドニーの公式価格。要件定義書 8.0 の続き）

| 部品 | 1 時間 | 1 日 |
| --- | --- | --- |
| EC2 t4g.micro | 0.0106 | 0.25 |
| EBS gp3 8GB | 0.001 | 0.03 |
| 公開 IPv4 アドレス | 0.005 | 0.12 |
| 合計（上の 3 つ） | 約 0.017 | **約 0.40** |

CloudFront（月 1 TB・1,000 万リクエストまで無料枠。新しい AWS エクスペリエンスの有料プランでも使えるかは Billing で確かめる）・CloudWatch Logs（取り込み 1GB あたり約 0.5 USD 以上。この規模では数セント）・S3・SNS は小さいので入れていない。VPC オリジンの追加の費用は、私の知る範囲ではなしだが、公式の料金表で確かめる（入れていない）。**実際の額は 1-5 で Billing の画面で確かめて、ここに書き足す。** 利用上限（20 USD）がある場合は、超えるとプロジェクトが止まる（「Access Denied」が急に出たら Billing を見る）。

## 7. 作らないもの

| もの | 理由 |
| --- | --- |
| AWS WAF | 月の固定費がかかる。ログインの回数制限はアプリにある（5 回でロック）。公開の前に見直す |
| RDS・ALB・NAT・複数台 | SQLite は 1 つのファイルに 1 台で書く方式。費用が約 5 倍（要件定義書 8.0） |
| 独自ドメイン・証明書 | 費用と手間。CloudFront の既定のアドレスで足りる |
| CI から S3 にプログラムを置く権限 | `programs/` に書ける人は EC2 の上で好きなプログラムを動かせる。いまは手元からユーザー自身が置く（D3） |
| 写真の S3・署名つき URL | 第 3 段階 3-5 |
| Lambda@Edge・StackSets・リージョンをまたぐ設定 | このプロジェクトの決まりで使えない |
| バックアップの別リージョン複製 | 同上 |

## 8. 確かめられていないこと（レビューで挙がったもの。1-5 で確かめるまで「動く」と言わない）

`s3:prefix` の条件が `list-object-versions` で効くこと（効かないとき「ない」が 403 になる）／`PutParameter` だけで上書きできること／SSM エージェントの最小権限で Run Command が通ること／`flock` 中に `systemctl start` を重ねたときの動き／VPC オリジンに公開サブネットの EC2 を使えること／`CloudFront-VPCOrigins-Service-SG` の正確な名前と、消える時期・片づけの順番／VPC オリジンの追加料金が 0／`Authorization` が EC2 まで届くこと／CloudFront の旧式の標準ログに ACL が要ること／CloudWatch エージェントがファイルを読んで送ること（これは一般的な使い方）／Amazon Linux 2023 に `sqlite3` が最初から入っているか／CloudFront が時間切れのあと POST を再送するか（`Idempotency-Key` があるので二重の登録は防げる見込み）／シドニーのエンドポイントの単価。

## 9. 決めたあとの流れ

1. （済）D1〜D8 を決める → 要件定義書 6・8 節・README・場面の一覧を直す。
2. （済）Opus のレビュー → この文書を直す。
3. PR（設計書だけ）を出す。
4. 3.2 節のコードを、落ちるテストを先に作ってから足す（別の PR）。（PR⑧で済）
5. Terraform（`infra/persist/`・`infra/app/`）を書き、`infra-check` の道具をかける（別の PR）。
6. 1-5：3.1 節の確認 → デプロイ → 手で通して確かめる → 費用を記録 → destroy（5.1 節）。
