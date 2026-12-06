# インフラ設計書

CookShare を AWS に置くときの設計。順番表の **1-4**。1-5（1 回目のデプロイ）は 2026-11-15 に本物の AWS で済ませ、片づけた（結果は 3.1.1）。2 回目（2026-12-03〜04。完成した全部）・3 回目（2026-12-06。2 回目のデプロイのあとの直しの確かめ）・4 回目（2026-12-07。版を上げた部品と、ログを DEBUG に切りかえる手順の確かめ）も済ませ、片づけた（結果は 9 節の 7・8・9）。（Terraform の設計図 `infra/persist/`・`infra/app/` は PR⑩ で書いた。書くときに決めたことと「既定値に任せた所」は 3.3 節）。**2 節の D1〜D8 は 2026-11-13 に「おすすめ」で決定。** その後の Opus のレビュー（33 件）を受けて、バックアップの戻し方・秘密の作り方・ログの集め方・CloudFront の設定などを直した（同じ日）。この設計をもとに Terraform（テラフォーム。インフラをコードで書く道具）を書く。作ったあとの確認は 1-5（1 回目のデプロイ）。D1 だけは 3.1 節の確認の結果で選び直すことがある。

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
S3（写真用）：photos/　　　　　　　　　　　　　 … バックアップ用と同じ別の Terraform。読むのは CloudFront の /photos/*、置く・消すのは EC2
SSM Parameter Store：/cookshare/jwt-secret（SecureString）… EC2 が作る（なければ作る。バックアップから戻すたびに作り直す）
SSM Parameter Store：/cookshare/active-instance（String）… 動かす EC2 の ID の札。戻しが書き、バックアップが読む（4.1 の 4・4.2 の 7。PR⑪）
```

- **入口は CloudFront だけ。** EC2 の門番（セキュリティグループ）は、CloudFront の VPC オリジン専用の門番からの通信だけを通す。EC2 には公開アドレスがあるが、入る道は開けていないので、外から直接たたいても届かない（公開アドレスは、EC2 から SSM・CloudWatch・S3 へ出る出口に使う）。
- **SSH（遠隔ログイン）は使わない。** 入るときは Session Manager（セッションマネージャー。鍵もポートの開放も要らない）。
- **画面もサーバーが配る。** プロセスは 1 つ。nginx は置かない。画面は Go のまま。**写真だけは S3 から配る**（CloudFront の `/photos/*`。3-5）。
- **WAF・複数台・RDS は作らない**（理由は 7 節）。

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
| 起動のしくみ | `user_data` は秘密を出力しない（`set -x` を使わない）。順番は、① `sqlite3`・CloudWatch エージェントを入れる ② **CloudWatch エージェントを先に動かす**（戻しの失敗の理由をログに残すため。戻しのログは `/var/log/cookshare/restore.log`。起動の命令は 2 分で打ち切り、`restore failed: setup:` の行になる。外へ出る命令はどれも時間切れつき＝`scripts/test/infra-static.sh` の U14。2026-12-01、4-1 のインフラの小さい S7）③ プログラムを S3 から取る（取り消せない「戻し」より前に、置き忘れで止まるのを防ぐ）④ JWT_SECRET を用意（D5）⑤ unit を有効にする：`cookshare-restore`（**起動のたびに動く oneshot**。`user_data` は最初の 1 回しか動かないので、戻しは unit が受け持つ。4.2）／`cookshare`（戻しが終わり「印」ができてからだけ起動。`Requires`・`After`・`ConditionPathExists`）／バックアップの timer（同じ印が条件）。サーバーは専用の一般ユーザーで動かす。環境変数は `AWS_DEFAULT_REGION=ap-southeast-2`（`aws` コマンドが場所を迷わないように）、`COOKSHARE_DB=/var/lib/cookshare/cookshare.db`、`COOKSHARE_ADDR=:8080`。`JWT_SECRET` は unit ファイルに書かず、起動の直前に root が SSM から取って `/run/cookshare.env`（権限 0600、root 所有）に書き、`EnvironmentFile` で渡す。`Restart=on-failure` を付ける。**【PR⑨ のレビューで追加】**`cookshare.service` は、印**と DB のファイル**の両方があるときだけ起動する（DB が消えても、サーバーが空の DB を作らない。empty start では restore が 0 バイトの DB を置く）。**【PR⑩ のレビューで変更】**印は `ConditionPathExists`（印がないのは戻しの失敗＝もう知らせてある、か手作業の途中）。DB は `ConditionPathExists` にしない（黙って起動しないため）。起動の前の確かめ（`ExecStartPre`）で失敗にし、`OnFailure` で `server failed` を知らせる（組み合わせ表は [scenarios-terraform.md](scenarios-terraform.md) の U11）。`/run/cookshare.env`（新しい JWT_SECRET）は、`cookshare.service` の **`ExecStartPre`**（`After=cookshare-restore`）で書く（restore より前に書かれて古い鍵のまま起動すると、戻す前のアクセストークンが使えたままになる）。`cookshare-restore`・`cookshare-backup` の出力は journal へ（script が自分でログのファイルに書くので、同じファイルに append すると各行が 2 回出る）。`TimeoutStartSec` を付ける（**restore 17 分・backup 20 分**。「ロックを待つ上限の合計（既定 300 秒。restore は 2 つのロックでこの 300 秒を分け合う）＋ `aws` 1 回ごとの上限（`timeout -k` の 10 秒つき）の合計 ＋ IMDS の `curl`（`--max-time 5` を 2 回）＋ 余裕 60 秒」以上にする。既定値で restore は 924＋60 ≦ 1020 秒（IMDS の curl は `--retry 2 --retry-delay 1` つきで 2 回 34 秒を含む）、backup は 760＋60 ≦ 1200 秒（**PR⑪ で「動かす EC2 の札」の `put-parameter`・`get-parameter` と IMDS を足したので、restore を 15 分から 17 分に延ばした**。前は restore 820＋60 ≦ 900・backup 680＋60 ≦ 1200。式と数え方は scenarios-restore.md の 8.1。script と unit の値から計算して確かめるテスト R31b がある）。短いと、待ちの途中で systemd に殺され、失敗の行が出ないまま止まる。aws が詰まって止まり続けないようにもなる）。**`COOKSHARE_DEV_NO_WEB` は付けない**（開発用の印。本番で付けないので、画面のファイルが入っていない実行ファイルを置きまちがえたときは、起動を断る（終了コード 1）。画面が出ないまま「healthz は 200」で動き続けない。scenarios-web.md の B2） |
| IAM ロール（EC2 用） | **`AmazonSSMManagedInstanceCore` は使わず**、自作の最小の権限にする（管理ポリシーには SSM の全パラメータの読み取りが入っているため）：SSM エージェントに要る最小（`ssm:UpdateInstanceInformation`・`ssmmessages:*`・`ec2messages:*`）／S3：`programs/*` の読み（`GetObject`）、`backups/*` の読み書き（`GetObject`・`PutObject`）、**`s3:ListBucket` と `s3:ListBucketVersions`（バケットの ARN に対して、`s3:prefix` の条件で `backups/*` と `programs/*` に絞る。バックアップ用は `StringLikeIfExists`（`head-object` は prefix を送らないため））**、**`s3:GetBucketVersioning`（バックアップ用バケットだけ。空の DB で始める前に、バージョン管理が有効かを確かめるため）**。`head-object` は、存在しないキーを 404 で返してもらうために `s3:ListBucket` が要る（足りないと 403 になり、最初のバックアップが `backup failed` で止まる。`StringLikeIfExists` にしたので 403 にならない見込み＝1-5 で確かめる）。**古い版を読む権限（`GetObjectVersion`）は付けない**（最新が壊れたときの戻しはユーザーの手作業。4.4）／SSM：`/cookshare/jwt-secret` と `/cookshare/active-instance`（動かす EC2 の札。PR⑪）の `GetParameter`・`PutParameter`（ARN は 2 つとも名前までそのまま。`*` にしない。`DeleteParameter` は付けない。4.2 は上書きで作り直す）。SecureString は AWS 管理のキー（aws/ssm）で暗号化するので KMS の権限は足さない（自分のキーを使うなら `kms:Decrypt`・`Encrypt` が要る）／写真用 S3（3-5）：`photos/*` への `PutObject`・`DeleteObject` と、`s3:ListBucket`（`s3:prefix` は `photos/*`）だけ。読む権限と `DeleteObjectVersion` は付けない（消しても削除の印が付くだけで、戻せる）／CloudWatch Logs：ロググループ `/cookshare/app` の ARN と、その `:*` つき（ログストリーム）の 2 つへの `logs:CreateLogStream`・`PutLogEvents`・`DescribeLogStreams`（`DescribeLogStreams` はロググループそのものの ARN で判定されることがあるため。PR⑩ レビュー #14）。`*` と FullAccess は使わない。**SSM の Run Command（5.2）で足りない権限が出ることがある（`ssm:GetDocument` など。未確認）ので、1-5 で「Session Manager で入れる・Run Command が通る・管理対象に出る」を確かめ、足りないものだけを足す** |
| S3（バックアップ用・別の Terraform） | 公開しない・暗号化・**バージョン管理あり**。キーは `backups/cookshare.db` の 1 つ。**古い版だけを 14 日で消す**（`noncurrent_version_expiration`。今の版は消えない）。`prevent_destroy`。`aws:SecureTransport = false` を断るバケットポリシー |
| S3（プログラム用） | 公開しない・暗号化。`programs/`。アプリ側の Terraform で作る（片づけで消える）。SecureTransport を断るポリシー |
| S3（写真用・別の Terraform） | **この行が、写真の置き場の残し方の決まりの本体**。公開しない・SSE-S3・`prevent_destroy`（バケットとバージョン管理）。**バージョン管理あり。消された写真（古い版）は、消されてから 7 日で完全に消す**（2026-11-27 にユーザーが決定。サーバーの掃除は「自分の DB にない、置いてから 24 時間より古い写真」を消すので、DB が古いサーバーが動くと使っている写真まで消すため。DB の古い版は 14 日。写真の削除と差しかえは、その場で置き場から消すので、**7 日より前の版へ DB を戻すと、一部の写真が戻らないことがある**）。今の版は日数で消さない。中身がなくなった削除の印は片づける。S3 の削除は期限ちょうどではなく、少し遅れることがある。CloudFront にだけ読ませるバケットポリシー（HTTP を断る文も）は、配信の番号が要るので `infra/app` が付ける。戻し方は 4.7 |
| S3（CloudFront ログ用） | 公開しない・暗号化。CloudFront の旧式の標準ログは ACL で書き込むので、Object Ownership は `BucketOwnerPreferred`（ACL を有効）。14 日で自動削除。`force_destroy = true`。新しい形式（v2）の S3 宛ては ACL が要らないが、設定の API を us-east-1 で呼ぶ必要があるかもしれない（未確認）ので、リージョンの決まりを守れる旧式にする |
| CloudFront | 入口。HTTPS のみ（HTTP は HTTPS に移す）。**`/api/*`：`allowed_methods` は 7 つ全部**（GET・HEAD・OPTIONS・PUT・POST・PATCH・DELETE。既定の GET・HEAD だけだと、登録・ログイン・投稿・編集・削除が全部断られる）。キャッシュしない・`Authorization` を EC2 に渡す（`CachingDisabled`＋`AllViewerExceptHostHeader`）。**`/assets/*`**（ファイル名に印がつく）：長くキャッシュ。**既定の振る舞い**（`index.html`・`manifest.json` ほか）：`CachingDisabled`（最小 TTL 0）。Go のサーバーは、`/api` の返事（成功もエラーも）に `Cache-Control: no-store`、`/assets/*` の成功に `public, max-age=31536000, immutable`、それ以外（画面・画面側の 404・405）に `no-cache` を付ける（scenarios-web.md の W16）。AWS が用意した安全のヘッダー（`Managed-SecurityHeadersPolicy`。`nosniff` もこれで付く）を付ける。**`/photos/*`（3-5）**：写真用 S3 から OAC で配る。GET・HEAD だけ・`CachingOptimized`・オリジンリクエストポリシーなし（`Authorization` などを S3 に渡さない）。**生きているかの確認は `/api/healthz`**（`/api/*` にあるのでキャッシュされない） |
| CloudWatch Logs | `/cookshare/app`、30 日（D6）。ap-southeast-2。EC2 より**先に**作る |
| 失敗の知らせ | バックアップが成功したら、アプリの外のスクリプトが `backup ok` の行をログに書く。その行の数を数えるメトリクスフィルターと、**3 時間 1 件もなかったら鳴るアラーム**（データなしも「ない」と扱う）→ SNS → ユーザーのメール（購読の確認メールを承認する）。**バックアップが失敗し続けると、先に `backup failed` のアラーム、3 時間後にこのアラームと、1 つの出来事で 2 通届く**（複合アラームで 1 通にする案は無料枠の外なので取らない。2 通目の説明に「同じ出来事」と書く。2026-12-01、4-1 のインフラの小さい S1・ユーザー決定 B）。**戻しの失敗は別に、すぐ鳴らす**：戻しの script は、止まるとき `restore failed` の行を書く（`restore.log`）。その行が 1 件でもあれば鳴るアラーム（同じ SNS へ）。**【PR⑩】**最初の起動の準備（`user_data`）が止まったときも、同じ `restore failed: setup: …` の行を `setup.log` に書く（サーバーが起動しないのは同じなので、同じアラームで知らせる）。`backup ok` は `backup.log` に出るので、CloudWatch エージェントは `app.log`・`restore.log`・`backup.log`・`setup.log` の 4 つを送る。数えるのは「行の頭が日時の行」だけ（3.3 節）。**【PR⑩ のレビューで追加・ユーザー決定】サーバーが起動を諦めたときも知らせる**：`cookshare.service`・`cookshare-restore.service` が failed になると、`OnFailure` の unit が `server failed: <unit>` の行を `restore.log` に書き（書けなければ journal にも）、それを数えるアラームがすぐ鳴る（同じ SNS）。**【2026-11-27・ユーザー決定】あと 4 つ**：`backup failed` の行（作り直しが途中で止まると `backup ok` のアラームが黙るため。5.3 の 3b）と、掃除の「DB にある写真が置き場にありません」の行（アプリの JSON のログの `msg` の欄で数える。消された写真は 7 日で戻せなくなる。4.7）と、掃除を途中でやめた「写真の掃除をやめた」の行（同じく `msg` の欄。決まりは photo-design.md の 4 節の「掃除をやめた回の知らせ」）と、掃除の「写真の掃除で、消せない孤児があった」の行（同じく `msg` の欄。決まりは photo-design.md の 4 節の「消せなかった回の知らせ」）を、2 時間の中に 1 件でもあれば鳴らす（毎時くり返す行なので、鳴り続ける間のメールは鳴り始めの 1 通。通常の作り直しの途中でも `backup failed` が鳴ることがある）。**【再レビューで追加・ユーザー決定】死活の見張り**：1 分ごとに `/api/healthz` を見て、3 回続けて返らなければ `server failed: health check` を書く（人が止めている間は見ない。3.3）。アラームは 1-5 で鳴らして確かめる。**【2026-11-29、4-1 全体の見直しの R2】CloudFront を通した道の知らせ**：同じ見張りが、自分の healthz が返った回にだけ CloudFront の URL を通した `/api/healthz` も見て、続けて返らなければ（回数は、その EC2 で 1 回でも返ったあとは 5 回・まだなら 30 回。本体の「CloudFront を通した見張り」の表）`edge failed: health check` を書き、それを数えるアラーム `cookshare-edge-failed` がすぐ鳴る（同じ SNS。決まりの本体は scenarios-terraform.md の「CloudFront を通した見張り」。CloudFront のメトリクスのアラームは us-east-1 にしか作れないので使わない）。**【2026-11-29、4-1 全体の見直しの R3】写真を置き場に置けなかった回**：アプリの「写真を置き場に置けない」（ERROR・`msg` の欄）を数え、アラーム `cookshare-photo-put-failed` が 5 分に 1 件で鳴る（決まりの本体は photo-design.md の 4 節の「置けなかった回の知らせ」） |
| Terraform | `cookshare/infra/app/`（アプリ）と `cookshare/infra/persist/`（バックアップ用と写真用の S3）の 2 つに分ける。状態（tfstate）は手元に置いて Git に入れない（SNS と同じ）。`infra-check` の道具（fmt・validate・TFLint・Trivy・ShellCheck）は、cookshare にも足す（3.2 節）。Trivy が出す指摘（ログ用 S3 の KMS なし・バージョン管理なし など）は、「わざと」とする理由を書いて止める |

### 3.1 1-5 の最初に確かめること（確かめる前の表。結果は 3.1.1）

公式の説明では、VPC オリジンの EC2 は「私的なサブネット」に置くことになっている。公開サブネットに置いて公開アドレスを持たせた形が動くかは、公式文書にはっきり書いていない（既存の公開の EC2 を VPC オリジンに移す手順は書いてある）。**だから、最初に EC2 1 台＋VPC オリジンだけを小さく作って、`curl` で届くかを確かめる。**

| 結果 | 次の手 |
| --- | --- |
| 動く | この設計のまま進める |
| 動かない | D1 の A か B を、費用と安全をユーザーと比べて選び直す |

そのほか 1-5 で確かめること（結果は 3.1.1。済んだものとまだのものがある）：

| 確かめること | 見るところ |
| --- | --- |
| 書き込み系のメソッド（POST・PUT・DELETE）が EC2 まで届く | 登録・投稿・編集・削除が通る |
| `Authorization` が EC2 まで届く／30 秒の待ち時間で足りるか | ログイン後の操作 |
| `index.html` が古いまま残らない／`/api/healthz` が古い 200 を返さない | サーバーを止めて `curl` |
| CloudWatch エージェントがログのファイルを読んで送る／ログが来る | CloudWatch Logs の画面 |
| バックアップが毎時間取れて、S3 の版が増える／失敗したらアラームが鳴る | S3・アラーム。わざと失敗させる |
| **EC2 を作り直したとき、バックアップから DB が戻り、全員がログアウトされる**（4 節） | 作り直す前後で同じレシピが読める |
| **バックアップが読めない・壊れているとき、サーバーが空の DB で起動せず止まる**（4 節）／「ない」と「読めない」が区別できる（オブジェクトがないとき・権限を外したとき・バケット名を間違えたときの 3 通り）／戻しの途中で EC2 を止めても、次の起動で続きからやり直せて、サーバーが空の DB を作らない／止まったとき `restore failed` のアラームが鳴る | 権限を外す・ファイルを壊す・戻しの途中で止めて試す |
| **戻す前に取ったアクセストークンが、戻した後に 401 になる**（鍵の作り直しがサーバーに届く）／止めてから取る手順で、`snapshot-at` が止めた時刻より新しい（timer のバックアップが走っている最中に試す）／印があるのに DB を消したとき、サーバーが起動しない（空の DB を作らない）／4.4 の手順どおりに（timer を止める→DB を退避→印を消す→restore）別の版へ戻せる | 実際に試す |
| 4.4 の 3：`aws s3api copy-object` で、同じキーへ `--copy-source` に `versionId` を付けたコピーができ、新しい今の版になる（メタデータ `snapshot-at`・`users` も一緒にコピーされる）／そのあとの restore がその版を取る | 古い版を 1 つ選んで実際に試す（`list-object-versions` で今の版が変わったこと・`head-object` のメタデータ） |
| `ListBucket` の条件（`s3:prefix`）が `list-object-versions` で効く／`PutParameter` だけで上書きできる／SSM エージェントの最小権限で Run Command が通る／ロググループの ARN の書き方で書き込める | 実際に動かして、`AccessDenied` が出ないこと |
| **【済み 2026-11-15・設計を直した（5.3 の 4）】**作り直したあとの VPC オリジンと門番の付けかえ／片づけの順番で消せる（EC2 側の入るルール → VPC オリジン → その門番 → VPC の順に消えるか。途中で止まったら `terraform destroy -refresh=false`。5.1） | `terraform destroy` が通る |
| **【済み 2026-11-15・書き方を直した】（1-5 の最初）** `aws logs test-metric-filter` で、3 つのパターン（`backup ok`・`restore failed`・`server failed`）が、script の行（頭が日時）に一致し、アクセスログの JSON の行（path に同じ言葉）と日時のない行に一致しない（3.3 節） | 3 つのパターン × 一致する行・しない行 |
| `terraform plan` を 2 回続けて、2 回目が No changes（persist・app とも。偽の provider のテストでは確かめられない） | plan の出力 |
| **【PR⑪】動かす EC2 の札**：restore が IMDSv2 で自分の ID を取り、`/cookshare/active-instance`（String）に書ける（IAM の `PutParameter` で新しく作れる）／backup が `GetParameter` で読み、自分の ID なら `backup ok`／EC2 を作り直したとき、古い EC2 の backup が `backup failed:`（札が別の EC2）になり、S3 の最新の版が新しい EC2 のものだけになる／札を手で消すと `backup failed:`（札がない） | `aws ssm get-parameter`・`backup.log`・`list-object-versions`（偽の aws・curl のテストでは確かめられない） |
| 死活の見張り：サーバーを殺して 3 分で `server failed: health check` が 1 回だけ届く・`systemctl stop cookshare` で止めている間は鳴らない・戻すと次の失敗でまた 1 回届く／戻しのふつうの失敗で知らせが 1 通だけ（`systemctl show -p Result` が `exit-code`）／AL2023 に `curl` があり、`systemctl is-active` が再起動待ちを `activating` と返す | わざと止める・殺す |
| `OnFailure` が、サーバーが 5 回で諦めたとき・印があって DB がないとき・戻しの unit が強制終了したときに動き、`server failed` のアラームが鳴る | わざと DB を退避・実行ファイルを壊して試す |
| logrotate の `create`（restore・setup・backup）のあとも CloudWatch エージェントが新しいファイルを追う／回した直後の行が失われない | 手で `logrotate -f /etc/logrotate.d/cookshare` |
| メモリ使用量／追加の費用（VPC オリジンの料金は、公式の料金表で 0 を確かめる）／CloudFront の無料枠が有料プランでも使えるか | Billing の画面 |
| `sqlite3` コマンドが入っているか／`/tmp` が tmpfs か | 起動のログ（`/tmp` は使わない設計） |
| **3.3 節の表で「1-5」と書いた行**（Terraform を書くときに既定値に任せた所・決めたことのうち、本物の AWS でしか確かめられないもの） | 3.3 節の表の「確かめ方」 |
| **写真（3-5。次のデプロイで確かめる）**：付けた写真が `/photos/…` で 200（`nosniff` と `Cache-Control: immutable` が付く）／同じ物を S3 の URL で直接開くと断られる／替える・消すが通る／掃除の一覧が `AccessDenied` にならない／消した写真が 4.7 の手順で戻る | `curl`・アプリのログ（掃除の行）・`aws s3api list-object-versions` |
| EC2 をインスタンスごと止めた状態から、5.3 の 2 の作り直しが通る（5.3 の 1 の「命令を打てないとき」・4.4 の「EC2 が壊れていて」） | 止めてから `terraform plan`・`apply` |
| **知らせの 4 つ（2026-11-27）**：`backup failed` の行で鳴る／写真を 1 枚わざと消すと、次の掃除で「写真が置き場にない」のアラームが鳴る／写真の一覧を読めなくすると「掃除をやめた」のアラームが鳴り、サーバーを止めただけでは鳴らない／写真の削除の権限を外すと「消せない孤児」のアラームが鳴る／4.7.1 で行を消してから、アラームが `OK` に戻るまでの時間（データがまばらだと、2 時間より前の点も見て、戻りが遅れるかもしれない）（JSON のフィルターの書き方は本物で確かめていない） | `aws logs test-metric-filter`・届いたメール |

### 3.1.1 1-5 の結果（2026-11-15・本物の AWS で試した。シドニー）

| 確かめたこと | 結果 |
| --- | --- |
| 公開サブネットの EC2 ＋ VPC オリジン（最初の小さな実験） | **動いた**。GET・POST・DELETE が EC2 まで届き、`Authorization` も届いた。D1 は今の設計のまま |
| 登録・ログイン・投稿・編集・削除（本物の CloudFront 経由） | 通った（201・200・200・204）。画面（index.html）の `Cache-Control: no-cache`、API の `no-store` も付いた |
| 最初の起動・戻し・サーバー・timer | 動いた。最初は `restore ok (empty start)`。SSM は最小権限で Online、Run Command も通った |
| ログ（4 つのファイルが CloudWatch に届く）・logrotate のあとも追う | 届いた。logrotate を手で回したあとに書いた行も届いた |
| メトリクスフィルター | **直した**：引用符つきの言葉と `%…%` は 1 つの pattern に並べられない。1 つの正規表現にした（`test-metric-filter` で確認） |
| CloudFront の管理ポリシー ID | **直した**：1 つ写しまちがい。4 つとも `aws cloudfront get-…-policy` で名前を確かめた |
| 最初のバックアップ（前の版がない）／毎時の timer／`snapshot-at`・`users` のメタデータ | 通った。`head-object` は 404 で返り（403 でない）、`backup ok` が出た。17:00 の timer も自動で 1 件取れた |
| EC2 を作り直して、DB が戻る・全員ログアウト | **戻った**（レシピ 2 件）。作り直し前のアクセストークンは 401、新しくログインは 200 |
| 作り直したときの VPC オリジンの付けかえ | **直した**：使用中の VPC オリジンは更新できない（409）。名前に EC2 の ID・`create_before_destroy`・`replace_triggered_by`（5.3 の 4。指すのは `aws_instance.app.id`＝作り直したときだけ。資源全体を指すと、EC2 のその場の更新でも作り直し、同じ名前の VPC オリジンを先に作ろうとする。2026-12-01、4-1 のインフラの小さい S2。**`.id` にしてからの apply は本物では確かめていない**）。回復は `-replace=aws_cloudfront_vpc_origin.app` |
| 戻しの失敗：バケット名の間違い・認証エラー | `restore failed`（終了コード 1）で止まり、空の DB も印も作られず、サーバーは起動しない。**`restore failed` のアラームのメールが届いた** |
| 戻しの失敗：最新の版が壊れている | `file is not a database` で拒否。unit は failed、DB・印なし、サーバーは起動しない |
| 4.4（別の版へ戻す：timer 停止→`copy-object` で良い版を最新に→DB を退避→印を消す→restore） | 戻せた（`restore ok`・サーバー active・レシピが戻った） |
| サーバーが起動を諦めた（実行ファイルの権限を外す） | `server failed: cookshare.service` が 1 行出て、**アラームのメールが届いた**。見張りは「知らせ済み」の印で、同じ出来事の 2 通目を出さない |
| 死活の見張り（active なのに応答がない：`SIGSTOP`） | `server failed: health check` が約 2.5 分後に **1 回だけ**。再開で応答が戻り、印も消えた。`curl` は AL2023 に入っている |
| メモリ | 910MB 中 約 200MB 使用（t4g.micro で足りる） |
| `plan` を 2 回続けて 2 回目が No changes（persist・app とも） | 通った |

**本物の AWS を Windows の Git Bash から触るときの注意**（1-5 で引っかかった）：(1) `aws` に `/aws/service/…`・`/cookshare/…` のように **/ で始まる引数**を渡すと、Git Bash が `C:/Program Files/Git/…` に書き換える。`MSYS_NO_PATHCONV=1` を付ける（ただし `curl` のファイル指定には付けない。読めなくなる）。(2) Windows の `curl` は、日本語を **UTF-8 でない文字コード**で送る（そのまま書くと 400）。日本語を含む本文は UTF-8 のファイルにして `--data-binary @ファイル` で送る。(3) `aws --query` の中のバッククォートは、ダブルクォートの中に書くとエラーになる。シングルクォートで書く。

**まだ確かめていないこと**：バックアップ失敗のアラーム（3 時間 1 件もない）／戻しの途中で EC2 を止める（偽の S3 のテストで確認済み）／Billing（費用は日をまたいで反映される）／Android 実機の PWA（**2026-12-05 に追記**：このデプロイのときに、本人が Android の Chrome でホーム画面に追加し、鍋の絵のアイコンが出ていた〔2026-12-05 に本人に確認。この行に書きもれていた〕。開いたあとの画面の細かい記録は残していない）／片づけ（5.1）の通し。**2026-12-06 に追記（この一覧は 1 回目のデプロイの時点のもの）**：片づけ（5.1）の通しは、2 回目・3 回目のデプロイで通した（9 節の 7・8）。Billing は、2026-12-06 に Cost Explorer で読んだ（6 節）。バックアップがないアラーム（`backup_missing`）は、最初の `apply` のあとに鳴って、最初のバックアップで OK に戻る所までを 2 回目・3 回目で見た（動いているバックアップが 3 時間止まって鳴る所は見ていない）。いまの「まだ確かめていないこと」の一覧は、9 節の 8。

### 3.2 コードの側で、先に直しておくこと（1-5 より前。それぞれ落ちるテストを先に作る）

| 内容 | 理由 |
| --- | --- |
| **実装済み（PR⑧）**：Go のサーバーが画面のファイルを配る（`go:embed`。`/api` と `/assets` 以外で拡張子のない道は `index.html` に戻す。拡張子つきで入れ物にないもの（`/favicon.ico` など）と、`/assets` の下で入れ物にないものは 404。`.` で始まる名前の要素を含む道も 404。`/assets/*` の成功に長いキャッシュ、画面の返事に `Cache-Control: no-cache`、API に `no-store`。決まりは [scenarios-web.md](scenarios-web.md)） | それまでの Go のサーバーは `/api` だけだった（D2） |
| **実装済み（PR⑧）**：`/api/healthz`（DB のアプリの表を 1 件読んで 200、読めなければ 503）を足す | 手元・CloudFront から生きているか確かめるため。`/api/*` はキャッシュされない |
| ログをファイルに書く設定は systemd 側（`StandardOutput=append:`）で行うので、アプリは今の標準出力のまま | アプリの変更は不要。scenarios-logging.md の「journald」の記述を直す |
| **実装済み（PR⑧）**：`go build -trimpath` をデプロイの手順と CI に入れる（`scripts/build-linux.sh`。スクリプトの最後で、ビルドした場所のパスが入っていないことと画面が入っていることを `grep -a -c -F` で確かめ、CI の `linux-build` も同じスクリプトを動かす） | panic の記録にソースの絶対パスが入らないように（要件定義書 6 節） |
| **実装済み（PR⑨）**：CI に `infra` の job を足す／`infra-check` のスキルに cookshare を足す | PR のたびに ShellCheck（`git ls-files '*.sh'` 全部）を動かす。`infra/` ができたら、同じ job で fmt・validate（`infra/persist`・`infra/app` それぞれ）・TFLint・Trivy も動く（`infra/` はあるのに 2 つの置き場所がないときは失敗にして、検査が黙って消えないようにしてある）。**PR⑩ で `infra/` を作り、Terraform の部分も動き出した**（同じ job に `terraform test`（persist・app）と `scripts/test/infra-static.sh` を足した）。**必須のチェック（ブランチ保護）にするのは、ユーザーが GitHub の設定で行う**（`infra` を必須に足す）。2026-12-05 に公開するまでは、非公開（GitHub Free）でルールセットが効かなかった（2026-11-23 に確認）。いまの状態は、[要件定義書](requirements.md) の 8 節の「自動チェック（CI）」の行のとおり。スキルは cookshare の場所・`scripts/*.sh` に読みかえる注意を足した |
| **実装済み（PR⑨）**：戻したあと「全員をログアウトさせる」処理と、戻しの script（4.2。`scripts/restore.sh`）・バックアップの script（4.1。`scripts/backup.sh`）、そのテスト（偽の S3 で：ない／読めない／壊れている／途中で止まる／2 回動く ほか。`scripts/test/`、場面は [scenarios-restore.md](scenarios-restore.md)）。全員ログアウトは、一時ファイルの中で `UPDATE refresh_tokens SET revoked = 1` ＋ JWT_SECRET の作り直し（Go は変えない）。unit・timer・IAM は Terraform で作る | 4 節の理由。シェルの script は ShellCheck をかける（CI の `infra`）。本物の S3・EC2 での確かめは 1-5 |

### 3.3 Terraform を書くときに決めたこと・既定値に任せた所（PR⑩）

設計図は `infra/persist/`（バックアップ用と写真用の S3）と `infra/app/`（それ以外。`user_data.sh.tftpl` が最初の起動の手順と unit を書き出す）。場面の一覧は [scenarios-terraform.md](scenarios-terraform.md)。

**設計書があいまいで、書くときに決めたこと**

| 決めたこと | 理由 |
| --- | --- |
| 戻し・バックアップの script（`scripts/restore.sh`・`backup.sh`）も、実行ファイルと一緒にユーザーが `programs/` に置く（キーは `programs/cookshare-linux-arm64`・`programs/restore.sh`・`programs/backup.sh`）。EC2 は最初の起動で 3 つとも取る | user_data は 16 KB までで、script を埋め込むと入らない。Terraform で上げると、CI の検査が `infra/` の外を読む必要が出る。置く人を 1 人（ユーザー）に決める（D3 と同じ） |
| プログラムがまだ置かれていないとき、最初の起動は **最大 40 分**待つ（30 秒ごとに取り直す）。間に合わなければ止まる。40 分は、壁の時計ではなく、起動してからの秒（`/proc/uptime`）で測る（壁の時計は、起動の直後に合わせ直されて飛ぶことがあるため。2026-12-04） | プログラム用 S3 は同じ `apply` で作られるので、EC2 の起動より先に置けない。`apply` の途中（CloudFront を待つ間）に置けば間に合う。置き忘れは戻しより前に止まる（3 節の③） |
| 最初の起動の準備が止まったら、`restore failed: setup: <理由>` を `/var/log/cookshare/setup.log` に書く | 準備が止まるとサーバーも戻しも動かない。戻しの失敗と同じアラームで知らせる（黙って止まらない）。ただし ① のエージェントを入れる前に止まったときは CloudWatch に届かない（EC2 の「システムログ」で見る） |
| アラームが数えるのは「行の頭が日時（`2026-11-14T…`）で、決まった言葉を含む行」だけ（`%^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ ]* backup ok%`。**引用符つきの言葉と正規表現は 1 つの pattern に並べて書けない**ので、1 つの正規表現にまとめる。1-5 で `aws logs test-metric-filter` が断って分かった） | アプリのアクセスログは URL の道（path）をそのまま書く。だれかが `/backup%20ok` を開くと `backup ok` の行ができ、バックアップが止まっていてもアラームが黙る。アプリのログは JSON（頭が `{`）なので、日時で始まる script の行と見分けられる |
| バックアップ用 S3 の削除マーカーは掃除しない（`expired_object_delete_marker` を書かない） | 古い版が 14 日で消えたあとに削除マーカーまで消えると、「消された」跡がなくなり、戻しが「版が 1 つもない＝最初のデプロイ」と取り違えて空の DB で始める。削除マーカーは大きさ 0 |
| 途中で止まった分割アップロードのかけらは 7 日で消す（3 つの S3 すべて） | 見えないまま費用がかかり続けないように。今の版には関係しない |
| `cookshare-backup` の「印がある」の条件は timer ではなく service に付ける | timer に付けると、起動の時点で印がまだない（戻しの途中）とき、その起動の間ずっと timer が動かない |
| `cookshare-restore` は `RemainAfterExit=yes` | サーバーの再起動（`Restart=on-failure`）のたびに戻しを動かさない。4.4 の `systemctl restart cookshare-restore` は、そのまま動く |
| サーバーは `RestartSec=5s`・**10 分に 5 回で諦める**（`[Unit]` に `StartLimitIntervalSec=10min`・`StartLimitBurst=5`）。起動の前の SSM の取得は 20 秒で打ち切る | 既定（0.1 秒・10 秒に 5 回）だと、すぐ諦めて止まる。逆に無限に繰り返すと、ログが増え続け知らせも出ない。**諦めるのは、1 周期（起動の前の確かめ 最大 25 秒＋5 秒＋落ちるまで）が 120 秒未満のときだけ**（10 分の窓に 5 回入る）。今の最長は、すぐ落ちる場合で約 30 秒×5＝約 2 分半で諦める。120 秒以上動いてから落ちるのを繰り返すときは諦めない（その間は見張りが見る。それでも知らせが出ないことがある。PR⑩ 再レビュー #1 A。前は「10 回で諦める」と書いていたが、SSM の時間切れ 60 秒だと 1 周期が 120 秒をこえ、諦めないことがあった） |
| 死活の見張り `cookshare-health`（1 分ごと・root・印があるときだけ）。`curl --max-time 10` で `/api/healthz`、3 回続けて返らなければ `server failed: health check`。`inactive` で自動で動かない設定（人が `disable --now` で止めた）は見ない。`inactive` でも自動で動く設定（`enabled`）のままなら、30 回（30 分）続いたら書く（2026-11-29。4-1 の見直しの M1）。知らせたら返るまで 2 回目を書かない。`OnFailure` で知らせたときも同じ印（`/run/cookshare-health/notified`）を置く | サーバーが動いたまま返事をしない・諦めずに落ち続ける、を知らせる道がなかった（PR⑩ 再レビュー #1 B・ユーザー決定）。打ち切りは healthz の待ちの上限 8 秒より長く（短いと混んでいるだけで数える）。「止めた」と「落ちた」は `inactive` かと `is-enabled` で分ける（人が止める手順は `disable --now` なので、見張りの timer を止める手順は足さない。scenarios-terraform.md の見張りの状態表） |
| 知らせの script は、戻しの unit の Result が `exit-code`（restore.sh が自分で `restore failed` を書いた）なら書かない | 1 つの失敗で 2 通にしない（PR⑩ 再レビュー #2）。時間切れ・シグナルなどのときは書く |
| CloudWatch エージェントは root で動かす（`run_as_user` を書く） | ログのファイルは root（restore・setup）とサーバーのユーザー（backup）が作る。読めないと失敗の行が黙って届かない |
| 門番の「VPC オリジン専用の門番の ID を引く」は `depends_on` で VPC オリジンのあとにする（1 回の `apply`） | 5.4 の「2 段階」を、`apply` 1 回で同じ順番にする |
| VPC の既定の門番から、全部通すルールを外す（`aws_default_security_group`） | 使わない門番が開いたまま残らないように |
| SNS のトピックは暗号化しない | AWS 管理のキー（aws/sns）で暗号化すると、CloudWatch のアラームが送れず、知らせが黙って届かなくなる |
| ログを回す（logrotate）：毎日・50 MB を超えたら・14 世代・圧縮。**`app.log` だけ `copytruncate`**、`restore.log`・`setup.log` は `create 0644 root root`、`backup.log` は `create 0644 cookshare cookshare` | `app.log` は systemd が追記で開いたままなので、名前を変えるだけだと、そのあとの行が古いファイルに書かれ続ける（2026-11-14 にユーザーと決定）。ほかの 3 つは script が 1 行ごとに開き直すので `create` にする（`copytruncate` は写してから空にする間に書いた行が消える。PR⑩ レビュー #11）。`logrotate.timer` が起動の直後に走って戻しの書き込みと重なっても、戻しは 1 行ごとに開き直すので、行は古いファイルか新しいファイルのどちらかに入る（失われない。エージェントが回す前のファイルを最後まで読むかは 3.1 で確かめる） |
| サーバー・戻しの unit が failed になったら `OnFailure=cookshare-alert@%n.service` で `server failed` を書く。印があって DB がないときは `ExecStartPre` の確かめで失敗にする（`AssertPathExists` は使わない） | 起動を諦めても誰にも届かなかった（PR⑩ レビュー #1・ユーザー決定）。`AssertPathExists` は起動の求めが失敗になるだけで unit が failed にならず、`OnFailure` が動かない（と読める）ため |
| バックアップ用のバージョン管理の部品にも `prevent_destroy` | 部品だけ消されると、バケットは残っても新しい版が残らない（PR⑩ レビュー #9） |
| ログの IAM の対象は、ロググループの ARN と `:*` つきの 2 つ | `DescribeLogStreams` はロググループそのものの ARN で判定されることがある（PR⑩ レビュー #14） |
| `persist_bucket_name` は変えない値 | IAM と unit は同じ `data "aws_s3_bucket"` から作るが、unit は user_data の中なので最初の起動でしか書かれない（`ignore_changes`）。変えると IAM だけ変わってずれる。変えるなら 5.3 で作り直す（PR⑩ レビュー #7） |
| 写真用 S3 のバケットポリシーは `infra/app` に書く | CloudFront にだけ読ませる条件（`AWS:SourceArn`）に配信の番号が要る。persist は app を参照しない決め。1 つのバケットにポリシーは 1 つだけなので、HTTP を断る文も同じ所。app を destroy するとポリシーも消える（公開ブロックで非公開のまま） |
| `persist_photo_bucket_name` も変えない値。バックアップ用と同じ名前は plan で止める | 理由は上の行と同じ。同じ名前を書くと、バックアップ用のポリシーを上書きするため |
| **バケットの役割の目印**（2026-11-27 にユーザーが決定。この決まりの本体はここだけ）：`persist` が 2 つのバケットにタグ `cookshare:role`（`backup`・`photos`）を付け、`app` は `plan` のたびにそのタグでバケットを探して（`aws_resourcegroupstaggingapi_resources`）、`persist_bucket_name`・`persist_photo_bucket_name` のバケットがその役割の中にないと止まる。タグを読めないときも `plan` が失敗する | 名前を入れちがえて書くと、写真用が空の間は、起動のときの戻し（4.2 の 1）でも気づけないため。**`persist` を先に `apply` する**（5.4 の順番。タグを付けた直後は検索に出るまで少しかかることがあるので、止まったら少し待って `plan` し直す）。要る権限は、`plan` を打つ自分のサインインの `tag:GetResources`（EC2 の権限は増やさない）。**見られないもの**：`persist` の `terraform.tfvars` に 2 つの名前を逆に書いた場合（作られるバケットの名前が入れかわるだけで、役割と中身は食いちがわない）。**本物の AWS で通った**（2 回目のデプロイ〔2026-12-03〕。`persist` を apply してタグを付けたあと、`app` の plan・apply がこの確かめを通った＝この環境でタグの検索が使え、反映も間に合った。まちがった名前を書いて止まる側は、本物では試していない） |

**既定値に任せた所**（各既定値が CookShare の使い方に合うか。「1-5」の行は 3.1 節の表につなぐ）

| 所 | 既定値 | CookShare に合うか |
| --- | --- | --- |
| CloudFront の `origin_read_timeout` | 30 秒 | アプリの書き出しの上限（`WriteTimeout`）も 30 秒で、ほぼ同じ。重い要求が 30 秒近くかかると、どちらが先に切るかで返事が変わる（**写真の PUT だけは、アプリ側を延ばす**：読み取り 60 秒・書き出し 90 秒。延ばす相手は photo-design.md の P25。CloudFront の 30 秒は「本文を送り終えてから、返事が来るまで」を待つ上限なので、ふだんは置き場に置く時間＋DB で収まる。ただし、同じ番号札の順番待ち・置き場 20 秒・古い写真の削除 10 秒が重なると 30 秒を超えうる。そのときは 504 が届く見込みで、画面は「分からない」として写真を読み直す〔photo-design.md の P25〕。遅い回線で本文を送る時間は、この 30 秒に入らない見込みだが、**本物の CloudFront では確かめていない**）。**1-5**（3.1 の「30 秒の待ち時間で足りるか」） |
| CloudFront の `origin_keepalive_timeout` | 5 秒 | アプリの待ち受けのつなぎっぱなしの上限（`IdleTimeout` は未設定＝`ReadTimeout` の 15 秒）より短いので、CloudFront が先に閉じる。合う |
| CloudFront の `connection_attempts`・`connection_timeout` | 3 回・10 秒 | つながらないときだけ取り直す（送ったあとの取り直しではない）。POST の再送は `Idempotency-Key` で二重にならない見込み。**1-5**（8 節） |
| CloudFront の `price_class`・`http_version`・IPv6 | すべての場所・HTTP/2・IPv6 なし | 無料枠の中なら費用は同じ。合う |
| CloudFront の `default_root_object`・エラーの返事 | なし・EC2 の返事をそのまま渡す | `/` は Go のサーバーが `index.html` を返す。EC2 が止まっているときは CloudFront の英語の 502・504 になり、画面は「結果が分からない失敗」として扱う |
| `/photos/*` のエラーの返事の持ち時間・`CachingOptimized` の持ち時間 | エラーは 10 秒・既定 1 日、最長 1 年（S3 の物の `Cache-Control` に従う） | 写真には `immutable` が付く。戻した直後は、少しの間エラーが残ることがある。本物では**確かめていない** |
| VPC オリジンのポート 8080 の `http-only` | （書いた） | AWS の中の通路だけで使う。CloudFront までは HTTPS。合う |
| EC2 の `http_endpoint`・`http_put_response_hop_limit`（メタデータ） | 有効・1（どちらも書いた。PR⑩ レビュー #8） | IAM の鍵を取るのに要る。コンテナなしなので中継は 1 回で足りる |
| EC2 の CPU クレジット | （`standard` と書いた） | 既定の `unlimited` は追加料金になりうる |
| EC2 のルートディスク `delete_on_termination` | true | EC2 を消すと DB のディスクも消える。バックアップから戻す設計（4 節）なので合う |
| gp3 の IOPS・速さ | 3000・125 MB/s | 十分 |
| EC2 の詳しい監視 | なし（5 分ごとの標準の監視だけ） | 費用なし。合う |
| `cookshare.service` の `TimeoutStartSec`・`TimeoutStopSec` | 90 秒・90 秒 | 起動の前の SSM の取得は最大 25 秒（20 秒＋打ち切りの 5 秒）で収まる。止めるときアプリは最大 10 秒待つので、90 秒で収まる |
| `cookshare-backup.timer` の `AccuracySec`・`Persistent` | 1 分・なし | 止まっていた間の分は取り直さない（次の正時に取る）。3 時間のアラームには間に合う |
| logrotate を動かす頻度 | 1 日 1 回（`logrotate.timer`） | 50 MB の上限も 1 日 1 回しか見ない。このアプリのログの量なら足りる。`logrotate.timer` があるかは **1-5** |
| journald（戻し・バックアップの出力）の上限 | ディスクの 10%（約 800 MB） | 8 GB のディスクで足りる。バックアップの写しは空きを確かめてから取る（4.1） |
| CloudWatch エージェントの送る間隔・新しいファイルの読み始め | 5 秒・ファイルの頭から | あとからできたファイル（`restore.log` など）を頭から送るかは **1-5** |
| S3 の暗号化 | （AES256 と書いた）。Object Ownership はプログラム用・バックアップ用とも既定（ACL なし） | 合う。ログ用だけ ACL を有効にした（D7） |
| アラームの `datapoints_to_alarm` | `evaluation_periods` と同じ（1） | 3 時間ずっと 0 件のときだけ鳴る。合う |
| アラームの最初の状態 | データなし | **最初の `apply` の直後は、`backup_missing` が鳴る**（最初の `backup ok` まで最大約 1 時間。2 回目のデプロイ〔2026-12-03〕でも実際に鳴り、最初のバックアップのあと自分で OK に戻った）。購読を承認する前の知らせは届かない。**`edge_failed` は、最初の `apply` では鳴らないようにした**（CloudFront と URL ができるまでの 10 分あまりを、5 回で知らせていた。2 回目のデプロイで実際に 1 通届いたので、その EC2 で 1 回返るまでは 30 回待つ形に直した。決まりは scenarios-terraform.md の「CloudFront を通した見張り」。**直したあとの版は、3 回目のデプロイ〔2026-12-06〕で、本物の AWS で確かめた**：最初の `apply` の間〔EC2 が動き出してから CloudFront ができるまでの約 10 分〕に `edge_failed` は鳴らず、メールも届かなかった。CloudFront ができた直後の見張りで印 `eok` が付いた。確かめた範囲は 9 節の 8） |
| SNS のトピックのポリシー | 同じアカウントからだけ送れる | CloudWatch のアラームは同じアカウントなので送れる見込み。**1-5**（アラームを鳴らして確かめる） |
| ロググループの暗号化 | CloudWatch Logs の標準の暗号化 | 合う（自分のキーは使わない） |
| メトリクスフィルターの `%…%`（正規表現）の書き方 | ― | **【2026-11-15 確認済み】`^` は行の頭として効く。ただし引用符つきの言葉と並べられなかったので 1 つの正規表現にまとめた。** もとは、1-5 の最初に `aws logs test-metric-filter` で 3 つのパターンを確かめるとしていた（3.1。AWS の credentials が要るので PR⑩ では動かしていない）。日時の縛りが消えたら落ちるテストはある（M6） |
| `ssm:UpdateInstanceInformation` の対象を `instance/*` に絞った | ― | 管理ポリシーは `*`。絞っても管理対象に出るかは **1-5**（3.1 の「SSM エージェントの最小権限」） |
| `ListBucket` の `s3:prefix` の条件と `head-object` | `StringLikeIfExists`（`backups/*`） | `head-object` は `prefix` を付けない要求なので、`StringLike` だと条件が合わず 403 になり、最初のバックアップ（前回の版がない）が止まり続ける。**PR⑩ で `StringLikeIfExists` に直した**（このバケットには `backups/` しか入れない）。1-5 で、前の版がないときの `head-object` が 404 で返る（403 でない）ことを実際に確かめる |
| AL2023 の `dnf` の置き場所に 443 だけで届く・`network-online.target` | ― | **1-5**（最初の起動のログ） |

## 4. バックアップと戻し方（データが黙って消えないために）

### 4.1 取る（1 時間ごとの timer）

1. 専用のディスク上の場所（`/var/lib/cookshare/backup-tmp/`。`/tmp` は使わない）に、毎回ちがう名前のファイルを作る。成功しても失敗しても最後に消す。
2. `sqlite3` で `.timeout 5000` のあと `VACUUM INTO` する（WAL 方式でも、動いているサーバーと同時に取れる）。サーバーと同じユーザーで動かす。本物の DB は **`-readonly` で開く**（DB が消えたとき、空のファイルを作らない）。写す前に、ディスクの空きが DB の大きさ×1.2 以上あるか確かめる（足りないと、写しでサーバーの書き込みが失敗するため。足りなければ失敗）。script の先頭で **`flock` を待って取り**（2 つ同時に動かない。timer と手動が重なったら、後のは前が終わるのを待ってから、**自分の写しを新しく作って**上げる。待たずに諦めると、「止めてから 1 回取る」（5.1・5.2）が、走っている timer のバックアップに合流しただけで終わり、止める前の写しが残る）。**ロックを取ったあとで**、戻し完了の印がなければ何も上げずに終わる（4.2。待っている間に印が消えることがある）。
3. `PRAGMA integrity_check` が `ok` で、**アプリの表がそろっている**ときだけ、S3 の `backups/cookshare.db` に上げる（ほかなら、アップロードせず失敗として終わる）。**上げる前に、前の版のメタデータ（`head-object`）の利用者の数（`users`）と比べ、今の写しのほうが少なければ上げない**（印があるのに DB が消えて、サーバーが空の DB を作ったとき、それが今の版になって良い版を押し流さないため。アプリには利用者を消す機能がない）。**利用者を消す機能（退会など）を足すときは、この比べを同じ変更で直す**（今のままだと、退会で利用者が減った DB が上がらなくなり、`backup failed` が続く。例：比べを「減った数が前回の何割を超えたら止める」にする・退会の数をメタデータに足す。決めるのはその機能を作るとき。要件定義書 6 節）。上げるとき、`--metadata snapshot-at=<写した時刻（UTC）>,users=<利用者の数>` を付ける（5.1・5.2 の確認に使う）。
4. **【1-5 の PR⑪・ユーザー決定】S3 に上げる直前に、SSM の「動かす EC2 の札」（`/cookshare/active-instance`。値は EC2 の ID）を読み、自分の EC2 の ID と同じときだけ上げる。** ちがう・札がない・読めない・自分の ID が分からないときは、上げずに `backup failed:` で止まる（`backup ok` は書かない）。EC2 を作り直すと古い EC2 がしばらく動いたまま残る（5.3 の 2）ので、古い EC2 の毎時のバックアップが、新しい EC2 のデータを古い DB で上書きしないようにするため。場面は [scenarios-restore.md](scenarios-restore.md) の 9 節。**【実装で決まったこと】**自分の ID は写す前に取り（分からなければ写さない）、札は `head-object` の比べのあと・`s3 cp` の直前に 1 回だけ読む。値は前後の空白・タブ・改行だけ取って比べ（大文字小文字は区別）、「札がない」（`ParameterNotFound`）と「読めない」は理由の文を分ける（9.1）。
5. 上げられたら `backup ok` の行をログに書く（3 節の「失敗の知らせ」がこの行を数える）。

### 4.2 戻す（`cookshare-restore.service`。起動のたびに動く oneshot。サーバーより前に動き、サーバーは「戻し完了の印」がないと起動しない）

**印**＝`/var/lib/cookshare/.restore-done`。サーバー（`ConditionPathExists`）とバックアップの timer は、この印がないと動かない。バックアップの script も、印がなければ何も上げない（空の DB を上げて良い版を押し流さないため）。`user_data` は最初の 1 回しか動かないので、戻しは `user_data` ではなく、この unit が毎回の起動で受け持つ。

**どこかで失敗したら止まる。** 止まる＝サーバーも timer も起動しない・EC2 は動いたまま・ログは `restore.log` に出る（CloudWatch エージェントは先に動かしてある）・直すのはユーザーが Session Manager から手で行う。

| 場合 | 動き |
| --- | --- |
| 印がある | 何もしない（再起動のたびに上書きしない） |
| 印がなく、DB のファイルがあり、**`.restore-pending` がある** | 戻しの途中で止まった跡（pending は、自分が DB を置く前に作り、印のあとに消す合図。中身は置く DB の指紋 `sha256=…`）。**今の DB の指紋が pending と同じときだけ**（ちがえば、置いたあとにサーバーが書いた・手で置いた DB なので**止まる**。scenarios-restore.md の 8.2）、DB を確かめて、壊れて（空・途中）いたら、ダウンロードからやり直す。よければ、DB は書きかえずに全員ログアウト済みを確かめ、下の 6（JWT_SECRET の作り直し。何度やっても害がない）をやり直して、印を作る（`restore warning` の行も 1 行出す） |
| 印がなく、DB のファイルがあり、**pending がない** | **止まる**。自分が置いたものではない（4.4 の手作業の途中・手で置いた DB）。「戻した」と黙って言わないため。DB（と `-wal`・`-shm`）を退避してから、もう一度動かす（4.4） |
| 印も DB もない | 下の 1〜 に進む |

1. **S3 を調べる**：`aws s3api list-object-versions --prefix backups/cookshare.db`（`aws s3 ls` や `head-object` ではなく、一覧で調べる。権限の条件が一覧にだけ付くため）。
   - 調べるのに失敗した（権限・通信・`NoSuchBucket`＝バケット名の間違い）→ **止まる**。「ない」と「読めない」を混ぜない。
   - 版も削除マーカーも **1 つもない** → 最初のデプロイとして、空の DB で始めてよい。**ただし、バケットが完全に空で（`--prefix` を付けずに 1 件だけ一覧を取り、版も削除マーカーもなく、「続きがある」〔`IsTruncated`〕でもない。写真用と名前を入れちがえたときに止まるため。2026-11-27）、バケットのバージョン管理が `Enabled` のときだけ**（`get-bucket-versioning`。無効・停止だと、削除しても削除マーカーが残らず、データが消えた状態が「最初」に見えるため。ほかなら止まる）。**JWT_SECRET を作り直し**（下の 6 と同じ。前の環境の鍵が SSM に残っていても、前のアクセストークンが使えないように。印より前に 1 回）、**0 バイトの DB を置き**（サーバーの unit は DB があるときだけ起動する。サーバーが表を作る）、**印を作って終わる。** 変数で許すのではなく、バケットの中身から自動で決める（変数を true のまま残して、あとで空の DB が良い版を押し流す経路をなくすため）。
   - 版や削除マーカーはあるのに、今の版がない（消された）→ **止まる**（ユーザーが 4.4 の手順で決める）。
2. **一時ファイルに取る**：`/var/lib/cookshare/restore-tmp/` にダウンロードする（本物の DB と同じディスクに置く。名前の付けかえ `rename` が一瞬で終わり、途中の姿が残らないため）。
3. **一時ファイルを確かめる**：`PRAGMA integrity_check` が `ok`／アプリの**必須の表**（script の `REQUIRED_TABLES`。いまは `backend/store.go` の `schema` の 8 つ全部）の名前が全部ある（知らない表が増えていてもよい。表を足すときは 4.5）。落ちたら **止まる**（前の版へ戻すのは 4.4 の手作業）。
4. **一時ファイルの中で、全員をログアウトさせる**：リフレッシュトークンを全部無効にする（`UPDATE refresh_tokens SET revoked = 1`。行は消さない。その前に一時ファイルを `journal_mode = DELETE` にし、更新のあと「`revoked` が 1 でない行が 0 件」を確かめる）。アクセストークンは、6 の JWT_SECRET の作り直しで使えなくなる（2 つで全員がログアウトされる。scenarios-restore.md の C1）。理由：バックアップから戻すと、最大 1 時間ぶんの登録・削除・ログアウトが巻き戻る。最後の 1 時間に登録した人 X の番号が空き、次に登録した人 Y が**同じ番号**になると、X の（まだ有効な）札で Y として操作できてしまう。無効にしたはずのトークンの復活も防ぐ。
   - **続けて、一時ファイルの中で番号を 10 億進める**（2026-11-16 にユーザーが決定。PR 前レビューの指摘 2）：`sqlite_sequence` の `recipes`・`users`・`cooks`・`tips`（第 3 段階 3-1 で足した）・`comments`（3-4 で足した。api-design-stage3.md の 12 節）を、「今の値と、表のいちばん大きい番号の大きいほう」＋ 1,000,000,000 にする。足す前に取った古いバックアップには `cooks`・`tips`・`comments` の表がない：その場合は「最大の番号 0」として 10 億の行を書く（サーバーが起動で表を作ると、番号がその行から始まる）。行がない（まだ 1 件もない）ときは行を作ってから進める（`UPDATE` だけでは何も起きないため）。進んだかを、更新の前に決めた「あるべき値」（今の値と最大の番号の大きいほう＋10 億）とちょうど同じかで確かめ（「10 億以上」だけだと、元から 10 億以上の版で進んでいなくても通る）、進まなければ置かずに止まる。64 ビットの上限を超えるなら、置かずに止まる。理由：札を全部無効にしても、**画面の預かり（sessionStorage）は戻しのあとも残る**。戻した時点のあとに付いた番号が新しいレシピ・利用者に使い回されると、ログインし直した人が預かりのまま送ったアレンジ（`parentRecipeId`・`parentVersion`＝1）が**別の人の無関係なレシピの子**になり、編集の預かりは、同じ番号・版 1 の別のレシピを上書きできた。進めておけば、その番号は二度と付かない（預かりのアレンジは「削除済み・記録なし」として扱われ、他人の家族には混ざらない。api-design-arrange.md 3.4 節）。10 億にしたのは、作る数の上限（1 時間あたり・14 日の窓などの上限）が決まっていて、14 日で作られる最大は約 6,800 万件で 10 億より小さいため（根拠は [api-design-limits.md](api-design-limits.md) の 7 節）。0 バイトの DB を置く「最初のデプロイ」（上の 3）は、それより前の番号がないので進めない。テストは scripts/test の R43・R43b・R43c・R43d。
5. **名前を付けかえて置く**（これが戻しの本体）：古い `-wal`・`-shm` を消してから `rename`。持ち主をサーバーのユーザーに、権限を 0600 にする（サーバーが書けないと、起動を繰り返して失敗する）。
6. **JWT_SECRET を作り直す**：乱数を作り、`put-parameter --overwrite` で上書き（消さない。消してから作る間の空白がなく、`ssm:DeleteParameter` の権限も要らない）。
7. **【1-5 の PR⑪】「動かす EC2 の札」を書く**：`put-parameter --overwrite` で `/cookshare/active-instance` に自分の EC2 の ID（`COOKSHARE_INSTANCE_ID`、なければ IMDSv2）を書く。書けなければ止まる（印を作らない）。古い EC2 の backup が上げなくなる合図（4.1 の 4）。最初のデプロイ・再開でも書く。自分の ID は、取り消せない処理の前（最初のほう）に取れるか確かめる。**【実装で決まったこと】**ID は前提の確認の直後（ロック・5・6 より前）に取り、`i-` と 16 進数の形でなければ止まる。札を書くのは、どの経路でも 6 のあと・8 の前（scenarios-restore.md の 9.1）。札と IMDS の分、unit の `TimeoutStartSec` を 15 分から 17 分に延ばした（3 節の起動のしくみ）。
8. **印を作る。** そのあとサーバーが起動し、timer と合わせて動き出す。

途中で止まっても、印がないので次の起動で最初から（または上の手順 2「一時ファイルに取る」から）やり直せる。名前の付けかえ（5）が終わる前に止まったときは、サーバーが空の DB を作ることはない（印がなければサーバーは起動しない）。

### 4.3 失うかもしれないもの（正直に書く）

- サーバーが壊れて作り直したとき、**最後のバックアップから最大 1 時間ぶん**のデータ（登録・投稿・編集・削除）が戻らない。README にも書く。
- 戻した直後、全員が一度ログインし直す。
- 写真は DB のバックアップに入らない（S3 の写真用に別にある）。DB を戻すと、写真と食いちがうことがある（4.7）。
- バックアップの古い版は 14 日で消える。**14 日より前に壊れたものは戻せない。** 最新の版が壊れていたとき、自動で前の版へ戻る仕組みは作らない（サーバーに「古い版を読む」権限を持たせないため）。手で戻す手順は 4.4。
- `integrity_check` は「DB として壊れていない」ことしか見ない。空の DB でも `ok` になるので、3 の「アプリの表がそろっている」で補う。それでも、中身が少ない（途中の状態の）DB は見分けられない。
- 新しい AMI が出ても、勝手に EC2 を作り直さない（`ignore_changes`）。作り直すのは 5.3 節の手順のときだけ。

### 4.4 最新の版が壊れているとき・消されたとき（ユーザーの手作業。自分のサインインで）

**順番が大事**（レビューの再指摘。版を選ぶ前に timer を止めないと、その間に走った backup が、手元の「直したい悪い DB」を最新の版として上げ、選んだ版を押し流す）。

1. **EC2 で、先に** `systemctl disable --now cookshare cookshare-backup.timer`（`stop` だけだと、作業の途中の再起動〔AWS の保守でも起きる〕で、直したい悪い DB のままサーバーとバックアップが動き出す）。動いている backup があれば、`cookshare-backup` が inactive になるのを待つ。
2. `aws s3api list-object-versions --bucket <バックアップ用> --prefix backups/cookshare.db` で版を並べる。
3. 戻したい版を選び、`aws s3api copy-object` で最新の版にする（`--copy-source` に `versionId` を付ける。メタデータも一緒にコピーされる）。
4. **今の DB と `-wal`・`-shm` を別の場所に退避する**（印と pending がないのに DB があると、restore は「自分が置いたものではない」として止まる。退避しないで印だけ消して動かすと、選んだ版は戻らない）。**`.restore-pending` が残っていれば、それも消す**（残ったまま印だけ消すと、元の DB が「途中の跡」と見なされ、選んだ版が戻らない）。**終わったら `ls -la /var/lib/cookshare/` で、`cookshare.db`・`cookshare.db-wal`・`cookshare.db-shm`・`.restore-pending` がどれも無いことを確かめてから 5 に進む**（pending の指紋で、置いたあとにサーバーが書いた DB は restore が止めるが、置いたあと一度も書かれていない DB は見分けられない。scenarios-restore.md の 8.2。restore がそれを「再開」したときは `restore warning` の行が出る）。
5. 印（`.restore-done`）を消す → `systemctl restart cookshare-restore` → 成功したら `systemctl reset-failed cookshare` → `systemctl enable --now cookshare cookshare-backup.timer`（サーバーは 1 で止めて自動起動も切ったので、ここで戻して動かす。DB がなくてサーバーが諦めて failed のまま・再起動の回数の上限にかかったままだと、起動が断られるので、先に `reset-failed` で数を戻す。戻しの unit は failed のままでも `restart` で動き直せるので、`reset-failed` は要らない）。

**4.4 の途中では EC2 を作り直さない**（2026-11-27 にユーザーが決定。手順の途中から別の手順に入ると、作り直しが止まったときの案内が、直したい悪い DB を引き継がせた）。**同じ EC2 で 5 まで終えてから**、作り直したいときは、別の作業として 5.3 を 1 から行う。

**EC2 が壊れていて 1 の命令を打てないとき**：①自分のサインインで EC2 をインスタンスごと止める（5.3 の 1 の「命令を打てないとき」）→ ②止まったのを確かめてから、2・3 で版を選んで最新の版にする → ③古い EC2 をインスタンスごと止めてあるので、5.3 の 2 から作り直す（restore が、選んだ版を戻す）。**順番を変えない**（②を先にすると、まだ動いている backup が、悪い DB を上げて選んだ版を押し流す）。**この道は本物の AWS ではまだ試していない。**

**写真への影響**：古い版の DB で動かすと、その版より後に付けた写真は DB にないので、戻しの 24 時間後から掃除が消す。**24 時間以内に新しい版へ戻し直せば消えない。** ただし、消す数が多い（DB の写真が 0 枚・候補が 10 個以上で全部の 20% を超える）ときは、掃除が止まって「写真の掃除をやめた」のアラームが鳴る（photo-design.md の 4 節「掃除の歯止め」。調べて、消してよいときだけ印 `.photo-sweep-allow` を置く）。消えたあとでも、7 日以内なら 4.7 で戻せる。

### 4.5 アプリの表を足すとき（2026-11-14 に決定。scenarios-restore.md の 8.1 の C-2）

戻し・バックアップの script は、DB に「必須の表」（`REQUIRED_TABLES`）の名前が全部あるかを見る（数の「ちょうど」では比べない）。

1. `backend/store.go` に `CREATE TABLE IF NOT EXISTS <新しい表>` を足す（サーバーは起動のときに、古い DB にもこの表を作る）。置き場所は `schema` か、`migrate`（1 つのトランザクション。移行が途中で失敗したとき表も残さないなら、こちら。2026-11-16 に足した `deleted_recipes`・2026-11-19 に足した `post_log`〔投稿の速さの上限の記録。api-design-limits.md〕はこちら）。**どちらでも、この書き方（`CREATE TABLE IF NOT EXISTS <名前>`）のまま書く**（`scripts/test` の S3 が、この字で store.go から表の一覧を取るため）。
2. **同じ変更で**、`scripts/restore.sh` と `scripts/backup.sh` の **`ADDED_LATER_TABLES` に足す**（`REQUIRED_TABLES` には足さない。足す前に取った古いバックアップには、その表がないので、必須にすると古い版を戻せなくなる）。テストの DB（`scripts/test/lib.sh` の `APP_TABLES`・`APP_SCHEMA`）にも足す。
3. 足し忘れ・2 つの script の食いちがいは、`go test` の `TestScriptTableListsMatchStore`（サーバーが実際に作る表と照らす）と `scripts/test` の S3 が落ちて知らせる。
4. **`AUTOINCREMENT` の表（番号が外に出る表）を足したら、`scripts/restore.sh` の `SEQ_TABLES`（戻すときに番号を 10 億進める表）にも足す**。足さない表は、`backend/seq_tables_test.go` の「進めない表」に理由を書く（足し忘れると、戻したあとに番号が使い回される。同じ test が、どちらにもない表を見つけて落ちる）。
5. 表を消すときは、`REQUIRED_TABLES`・`ADDED_LATER_TABLES` からも消す（同じテストが落ちる）。必須の表を消すと、その表を確かめていた意味（空の DB を見分ける）が減らないかを見る。
6. `programs/restore.sh`・`backup.sh` を置き直す（5.2 の 4）。

### 4.6 DB が上限に達したとき（`storage_full`。2026-11-19）

上限の決まりの本体は [api-design-limits.md](api-design-limits.md)（「決まり（4 つの上限）」の L1 と「運用」の節）。アプリのログに `storage_full` の ERROR が出たら、新しい登録・投稿が断られている（編集・削除・読み出しは通る）。運営が次のどれかを行う：不要な行を消す（削除で空いたページは使っている大きさに数えないので、消せば投稿が通る）・`VACUUM` でファイルを縮める・ディスクを増やす（上限の 1 GiB はコードの定数なので、上限も上げるときはコードを直して 5.2 で出す）。どれも、次の順で行う。

1. `systemctl disable --now cookshare cookshare-backup.timer`（時刻を控える）→ 1 秒以上あける（`sleep 1`）→ `cookshare-backup` が動いていれば inactive になるのを待つ → `systemctl start cookshare-backup`（unit 経由で 1 回取る）→ 5.1 の 2 と同じ確かめ。
2. 上の操作を行う（`VACUUM` は一時的に DB とほぼ同じ大きさの空きを使うので、始める前に空きを確かめる）。
3. `systemctl enable --now cookshare cookshare-backup.timer` → `/api/healthz` を確かめる（コードを直して出すときは、このあと 5.2）。

### 4.7 消えた写真を戻す（写真用 S3。2026-11-27）

写真の掃除や削除で消えた物は、7 日の間は古い版として残る。**順番が大事**（DB が写真を指していないまま戻すと、次の掃除がすぐまた消す。置いてから 24 時間は、戻してからではなく最初に置いた時刻から数えるため）。**この手順は本物の AWS ではまだ試していない。**

1. **3b（作り直しが途中で止まった）の間は、`photo missing` を見てもすぐには戻さない。** 利用者の今の DB は古い EC2 のもので、新しい EC2 の DB は古い写し。新しい EC2 のログの知らせは、**利用者が古い EC2 で消した・替えた写真**のこともあり、戻すと消したはずの写真がよみがえる。どちらの EC2 のログかはログのストリーム名（EC2 の ID）で見分け、古い EC2 が動いている 3b なら先に 5.3.1 を終えてから（そうでない 3b は、5.3 の 3b の表のとおりにしてから）、正しい DB で下の 2 から確かめる（消えてから 7 日の期限があるので、先延ばしにしない）。そのうえで、**正しい DB のサーバーを 1 台だけ動かす。** ほかの EC2 が動いていれば、そちらで `systemctl disable --now cookshare cookshare-backup.timer`。DB が古いままなら、先に 4.4 で直す。
2. DB が指している写真のキーを並べる（EC2 の上で `sudo -u cookshare sqlite3 -readonly /var/lib/cookshare/cookshare.db 'SELECT key FROM photos'`。DB は `cookshare` の持ち物で、`ssm-user` のままでは読めない）。
3. 自分のサインインで `aws s3api list-object-versions --bucket <写真用> --prefix photos/` を実行し、2 のキーのうち、`DeleteMarkers` で `IsLatest` が true のものを探す。同じキーに削除の印が 2 つ以上重なっていることもあるので、4 のあとでもう一度一覧を見て、そのキーの最新が `Versions` のほうになるまで繰り返す。
4. その削除の印だけを消す：`aws s3api delete-object --bucket <写真用> --key <キー> --version-id <削除の印の VersionId>`。**写真の版（`Versions` のほう）の VersionId を指定しない**（完全に消える）。2 にないキー（利用者が消した・替えた写真）の印は消さない。
5. 画面で写真が出ることを確かめる（直前のエラーが少しの間キャッシュに残ることがある）。戻せない写真が残っていれば、4.7.1。

#### 4.7.1 戻せない写真があるとき（行を消して、アラームを OK に戻す。2026-11-27 にユーザーが決定）

DB の行が残っていると、掃除が 1 時間ごとに数え続けて `photo missing` のアラームが ALARM のままになる。**ALARM のままだと、次に別の写真が消えてもメールが来ない**ので、戻せない写真の行は消す。片づくまでの間は、自分で 4.7 の 2・3 の突き合わせをやり直して、新しく消えた写真がないかを見る。**行を消すと、そのレシピは「写真なし」になる**（レシピは残り、作者は写真を付け直せる）。**この手順は本物の AWS ではまだ試していない。**

1. **戻せる写真を先に 4.7 の 1〜5 で戻してから**（借りる：4.7 の手順を最初から行う。止めるのは使わないほうの EC2 で、4.7 の 1 の表の行のとおり。この節は命令を打たない）、残ったキーを 1 つずつ確かめる。次の全部が成り立つキーだけが「戻せない」。1 つでも確かめられないときは**消さない**（「版がない」と「一覧が読めていない」を混ぜない）。
   - 一覧の命令が成功している（エラー・途中で切れた出力は「ない」ではない）。
   - 見ている S3 が正しい：`<写真用>` が、サーバーが実際に使っている名前（EC2 の上で `systemctl show cookshare -p Environment` の `COOKSHARE_PHOTO_BUCKET`。`terraform.tfvars` は、そのあと書きかえても EC2 は変わらないので、照らす相手にしない）と同じで、`aws s3api get-bucket-versioning --bucket <写真用>` が `Enabled`。DB のほかの写真のキーがあれば、それが `Versions` に出る。**どのキーも出ないときは、バケット名とサインイン先を疑う。**
   - `aws s3api list-object-versions --bucket <写真用> --prefix <キー>` に、そのキーの `Versions` が 1 つもない（削除の印だけ、または何もない）。`Versions` があれば、4.7 の 3・4 で戻せる。
2. 消す前に 1 回バックアップを取る：時刻を控える → 1 秒以上あける（`sleep 1`。`backup.log` の時刻も秒までなので、あけないと、前からあった行と見分けられないことがある）→ `systemctl start cookshare-backup`（サーバーは動かしたまま）→ **`backup.log` に、控えた時刻より新しい `backup ok` の行が出たことを確かめてから 3 へ**（印がないと何もせずに終わり、命令は成功に見える。この版が、行の削除を戻せる直前の版）。出なければ、消さずに理由を調べる。
3. キーを 1 つずつ消す（`<キー>` は 1 の `photos/…` をそのまま）：`sudo -u cookshare sqlite3 -cmd '.timeout 5000' /var/lib/cookshare/cookshare.db "DELETE FROM photos WHERE key = '<キー>'; SELECT changes();"`。**`1` と出るのが正しい。** `0` なら何も消えていない（作者がその間に写真を替えた・消した、またはキーの打ちまちがい）ので、4.7 の 2 からやり直す。**`sudo -u cookshare` を外さない**（root で書くと、`-wal`・`-shm` の持ち主が root になり、サーバーが書けなくなることがある）。この文のほかは、書き込まない。
4. 直ったことを確かめる。**アラームが `OK` なだけでは、直った証拠にならない**（データがない時間は `OK` になるので、掃除が毎回途中でやめていても、サーバーが止まっていても `OK` になる）。まず、行を消した時刻より後の掃除の行が `app.log` に出ていること（`msg` が「写真の掃除」か「写真の掃除（戻した直後なので、何も消さない）」。掃除は 1 時間ごと）と、同じ回に「DB にある写真が置き場にありません」「写真の掃除をやめた」「写真の掃除で、消せない孤児があった」の WARN がないことを確かめる。そのあと、アラームは 2 時間ぶんの合計を見るので、**3 時間ほど待ってから** `aws cloudwatch describe-alarms --alarm-names cookshare-photo-missing --query 'MetricAlarms[0].StateValue' --output text` が `OK` になることを確かめる。`ALARM` のままなら、`app.log` の「DB にある写真が置き場にありません」の `missing`（足りない数）を見て、4.7 の 2 からやり直す。

行を消す前の版の DB に戻すと（4.4）、行も戻って、また知らせが出る。その場合は、この手順をもう一度行う。

## 5. 手順

### 5.0 サーバーを止める・動かす段の表（手順を途中でやめるときも、ここを見る）

4.4・4.6・4.7・5.1〜5.4・5.6 で `systemctl` を打つ段の一覧。**命令と順番の本体は各節の本文**で、この表は「その段のあとの状態」と「そこでやめるときにどうするか」の本体。unit は有効（enable）のままだと、止めても **EC2 の再起動（AWS の保守でも起きる）で動き出す**。状態は、各手順が「両方とも稼働・自動」から始まるとして、命令を上から当てはめたもの。`scripts/check-runbook.mjs` が、本文と命令が同じか・状態が計算と合うか・止まっているのに再起動で動き出す所に理由があるか・「戻す」の命令で本当に戻るかを確かめる。**理由と、「戻す」を使ってよい条件が正しいかは、人が見る。** `cookshare-health`（見張り）は、どの手順でも有効なまま。`cookshare-restore`（起動のたびの戻し）は、**5.3.2 の新しい EC2 だけ切り**、5.3.1 の 6 で有効に戻す（`check-runbook.mjs` が確かめる。ほかの手順では有効なまま）。表の「対象」は決まった名前だけを使う。**EC2 の上で打つ命令（`systemctl`・ファイルの退避や削除・ログを読む）は、Session Manager の `ssm-user` のままでは権限が足りないので `sudo` を付ける**（手順の中では省いて書く。5.6 だけは、付けたまま書く＝理由は 5.6）。**DB を `sqlite3` で触る命令だけは、`sudo` ではなく `sudo -u cookshare`**（4.7・4.7.1。root で書くと、サーバーが書けなくなることがある）。`aws` の命令のうち「自分のサインインで」と書いたものは、手元で打つ。

| 手順 | 段 | 対象 | 命令 | あとの cookshare | あとの backup.timer | ここでやめるとき |
| --- | --- | --- | --- | --- | --- | --- |
| 4.4 | 1 | その EC2 | `systemctl disable --now cookshare cookshare-backup.timer` | 停止・自動なし | 停止・自動なし | 戻す：`systemctl enable --now cookshare cookshare-backup.timer`（**3 の `copy-object` より前で、今の DB を使い続けてよいときだけ**。3 のあとに戻すと、悪い DB が上がって選んだ版を押し流すので、戻さず 4・5 へ進む） |
| 4.4 | 5 | その EC2 | `systemctl restart cookshare-restore` / `systemctl enable --now cookshare cookshare-backup.timer` | 稼働・自動 | 稼働・自動 | — |
| 4.6 | 1 | その EC2 | `systemctl disable --now cookshare cookshare-backup.timer` / `systemctl start cookshare-backup` | 停止・自動なし | 停止・自動なし | 戻す：`systemctl enable --now cookshare cookshare-backup.timer`（DB をまだ変えていないとき。2 の操作が途中で失敗して DB が壊れたら、戻さず 4.4） |
| 4.6 | 3 | その EC2 | `systemctl enable --now cookshare cookshare-backup.timer` | 稼働・自動 | 稼働・自動 | — |
| 4.7 | 1 | 使わないほうの EC2 | `systemctl disable --now cookshare cookshare-backup.timer` | 停止・自動なし | 停止・自動なし | 戻さない：2 台で動かすと、DB にない写真を掃除が消す。こちらを使うことにしたら、もう 1 台を止めてから動かす |
| 4.7.1 | 2 | その EC2 | `systemctl start cookshare-backup` | 稼働・自動 | 稼働・自動 | — |
| 5.1 | 1 | その EC2 | `systemctl disable --now cookshare` / `systemctl start cookshare-backup` | 停止・自動なし | 稼働・自動 | 戻す：`systemctl enable --now cookshare`（**4 の `destroy` を始める前だけ**。始めたあとは、4 のとおり終わりまで進める） |
| 5.2 | 2 | その EC2 | `systemctl stop cookshare` / `systemctl start cookshare-backup` / `systemctl start cookshare` | 稼働・自動 | 稼働・自動 | 再起動で動いてよい：同じ EC2 の同じ DB で動くので、データは失われない。途中でやめるときは `start` する（EC2 を作り直す前準備には使わない。5.3 の 1） |
| 5.3 | 1 | 古い EC2 | `systemctl disable --now cookshare cookshare-backup.timer` / `systemctl start cookshare-backup` | 停止・自動なし | 停止・自動なし | 戻す：`systemctl enable --now cookshare cookshare-backup.timer`（**`apply` をまだ始めていないときだけ**。始めたあとに止まったら 3b の表） |
| 5.3.1 | 2 | 新しい EC2 | `systemctl disable --now cookshare cookshare-backup.timer` | 停止・自動なし | 停止・自動なし | 戻さない：動かすと、古い EC2 に付けた写真を掃除が消す。やめるときは 5.3.2 |
| 5.3.1 | 4 | 古い EC2 | `systemctl disable --now cookshare cookshare-backup.timer` | 停止・自動なし | 停止・自動なし | 先へ進む：やめるときは 5.3.2 |
| 5.3.1 | 5 | 古い EC2 | `systemctl start cookshare-backup` | 停止・自動なし | 停止・自動なし | 先へ進む：確かめが通らなければ 5.3.2 |
| 5.3.1 | 6 | 新しい EC2 | `systemctl restart cookshare-restore` / `systemctl enable --now cookshare cookshare-backup.timer` / `systemctl enable cookshare-restore` | 稼働・自動 | 稼働・自動 | — |
| 5.3.2 | 1 | 新しい EC2 | `systemctl disable --now cookshare cookshare-backup.timer cookshare-restore` | 停止・自動なし | 停止・自動なし | 戻さない：CloudFront は古い EC2 を向いていて、こちらは使わない |
| 5.3.2 | 3 | 古い EC2 | `systemctl enable --now cookshare cookshare-backup.timer` | 稼働・自動 | 稼働・自動 | — |
| 5.4 | 段落 | その EC2 | `systemctl reset-failed cookshare` / `systemctl start cookshare` / `systemctl restart cookshare-restore` / `systemctl reset-failed cookshare` / `systemctl start cookshare` | 稼働・自動 | 稼働・自動 | — |
| 5.6 | 2 | その EC2 | `systemctl reset-failed cookshare` / `systemctl restart cookshare` | 稼働・自動 | 稼働・自動 | — |
| 5.6 | 4 | その EC2 | `systemctl reset-failed cookshare` / `systemctl restart cookshare` | 稼働・自動 | 稼働・自動 | — |
| 5.6 | 段落 | その EC2 | `systemctl reset-failed cookshare` / `systemctl start cookshare` / `systemctl reset-failed cookshare` / `systemctl start cookshare` | 稼働・自動 | 稼働・自動 | — |

### 5.1 片づけ（destroy）

1. **サーバーを止める**（`systemctl disable --now cookshare`。再起動で動き出すと、最後のバックアップのあとの書き込みが失われる。止めた時刻を控える）→ **1 秒以上あける**（`sleep 1`。理由は下の 2）→ **`cookshare-backup` が動いていれば、inactive になるのを待つ**（動いている unit に `start` を重ねても、新しくは走らず合流するだけ。止める前の写しが残る）→ バックアップを **unit 経由で** 1 回取る（`systemctl start cookshare-backup`。script を直接動かさない）。
2. S3 の `backups/cookshare.db` の最新の版の**メタデータ `snapshot-at`（写した時刻）が、サーバーを止めた時刻より新しい**こと（版の日時ではなく、写した時刻で見る。**時刻は秒までしか残らないので、1 で 1 秒以上あけてから取る**：あけないと、止めたあとに取った写しが、止めた時刻と同じ秒になることがあり、「より新しい」で確かめられない〔3 回目のデプロイ（2026-12-06）で、実際に同じ秒になった〕。条件を「同じか新しい」にゆるめない＝止める直前の同じ秒に取った古い写しを、通ると見まちがえる。ほかの手順の「止める・時刻を控える → 1 回取る → 確かめる」も、同じ理由で 1 秒以上あける）、大きさ、`users`（利用者の数）が妥当なこと、`integrity_check` が `ok` なのを確かめる。
3. 残したいデータがあれば、手元に落とす（写真は `aws s3 sync s3://<写真用>/photos/ <手元のフォルダ>`）。手元の PC のバックアップは、不要になったらユーザーが消す（メールアドレスとパスワードのハッシュが入っている）。
4. **`infra/app/` だけを** `terraform destroy`（`infra/persist/` の S3 は消さない。バックアップと写真を残すため。写真用のバケットポリシーは app と一緒に消え、公開ブロックで非公開のまま残る）。途中で止まったら、もう一度 `terraform destroy`。消えた部品の読み直しで止まるときは `terraform destroy -refresh=false`（PR⑩ レビュー #15。片づけの順番は 3.1 で確かめる）。
5. **手で消す**：SSM のパラメータ `/cookshare/jwt-secret` と `/cookshare/active-instance`（Terraform の外で作ったので `destroy` では消えない。消す権限はユーザー自身のサインインにある）。**Windows の Git Bash から打つときは、頭に `MSYS_NO_PATHCONV=1` を付ける**（付けないと名前が書きかえられ、消せないのに、数えると 0 に見える。理由は 3.1.1 の「本物の AWS を Windows の Git Bash から触るときの注意」）。消したあと、返事の `DeletedParameters` に 2 つの名前があることを見る。
6. **消えたものを `aws` で数える**（リージョンは ap-southeast-2。**CloudWatch Logs と WAF は us-east-1 も見る**）：EC2・EBS・公開アドレス・VPC・サブネット・インターネットゲートウェイ・VPC オリジンと CloudFront が作った門番・ネットワークインターフェース・IAM のロールとインスタンスプロファイル・CloudFront・S3（プログラム用・ログ用）・CloudWatch のロググループ・アラーム・SNS・SSM。CloudFront は消えるまで十数分かかる。
7. バックアップ用と写真用の S3 を残すか消すかは、ユーザーに聞く。**2 つは一緒に残すか、一緒に消す**（バックアップだけ消して作り直すと、空の DB で始まり、掃除が残った写真を 24 時間後から消す。写真だけ消すと、DB が指す写真がなくなる）。写真を残す費用は、合計の上限の 2 GiB で月 0.05 USD ほど。消すときは、`prevent_destroy` を外すことと、古い版と削除の印も全部消すことが要る。

### 5.2 新しい版を出す（アプリ側。EC2 は作り直さない）

1. 手元で、Git Bash で `bash scripts/build-linux.sh`（PowerShell の `bash` は WSL の入口になるので使わない）（画面のビルド → `backend/web/` にコピー → `GOOS=linux GOARCH=arm64 go build -trimpath`。画面が入っていない実行ファイルは本番で起動しない）→ できた `backend/bin/cookshare-linux-arm64` を `aws s3 cp` で `programs/` へ。
2. SSM の Run Command（または Session Manager）で、EC2 の上で：`systemctl stop cookshare`（時刻を控える）→ 1 秒以上あける（`sleep 1`）→ `cookshare-backup` が動いていれば inactive になるのを待つ → `systemctl start cookshare-backup`（**unit 経由**。バックアップの script は `flock` を待って取り、2 つ同時に動かない）→ S3 の最新の版の `snapshot-at` が、止めた時刻より新しいことを確かめる（5.1 の 2 と同じ）→ 新しいプログラムを取る → `systemctl reset-failed cookshare`（前の版が落ち続けて諦めていたとき、回数の上限で `start` が断られないように。failed でなければ何もしない）→ `systemctl start cookshare` → `/api/healthz` を確かめる。止めている間は、死活の見張り（`cookshare-health`）は、サーバーが `inactive`（`enabled` のまま）なので数えるが、30 分より短ければ鳴らない（`start` を忘れて 30 分たつと `server failed: health check` が鳴る）。
3. 画面だけの変更も、画面を実行ファイルに埋め込むので、同じ手順で出す。
4. **【PR⑪・動いている EC2 に script を置くとき】印がある EC2 では restore は何もしないので、「動かす EC2 の札」（`/cookshare/active-instance`）は書かれない。** PR⑪ より前に作った EC2 に新しい `backup.sh` を置いたり、札を手で消したりしたときは、その EC2 の ID を手で書いてから backup を動かす（書かないと backup は「札がない」で止まり、5.1・5.2・5.3 の、止めたあとの 1 回のバックアップも失敗する。`backup ok` が 3 時間ないアラームも鳴る）：`aws ssm put-parameter --name /cookshare/active-instance --type String --overwrite --value i-…`（自分のサインインで。ID は EC2 の画面か `terraform output instance_id`）。**ほかの EC2 が動いているときに書かない**（その EC2 の backup が止まる）。**【PR⑩】**`scripts/restore.sh`・`backup.sh` を変えたときも、`programs/restore.sh`・`programs/backup.sh` に置き、EC2 の上で取り直す（置き先は `/usr/local/sbin/cookshare-restore`（root・0700）と `/usr/local/bin/cookshare-backup`（0755））。EC2 が script を取るのは最初の起動だけなので、置いただけでは変わらない。
5. **【PR⑩ レビュー #7】**`infra/app/user_data.sh.tftpl`（unit・logrotate・エージェントの設定）や `persist_bucket_name`・`persist_photo_bucket_name` を変えたときは、`apply` しても EC2 は変わらない（`ignore_changes`）。**5.3 で作り直す**（script だけなら 4）。

### 5.3 EC2 を作り直す（AMI の更新・壊れたとき）

1. 止められるなら先に行う（失うのは 0）：`systemctl disable --now cookshare cookshare-backup.timer`（時刻を控え、1 秒以上あける〔`sleep 1`〕。**`stop` と `disable` に分けない**。間の再起動でサーバーが動き出し、そこで受けた書き込みは引き継がれない。`--now` のない `disable` は、動いている unit を止めない）→ `cookshare-backup` が動いていれば inactive になるのを待つ → `systemctl start cookshare-backup`（unit 経由で 1 回取る。`disable` していても `start` はできる）→ 5.1 の 2 と同じ確かめ。**壊れていて命令を打てないとき**は、自分のサインインで EC2 をインスタンスごと止めてから 2 へ（`aws ec2 stop-instances --instance-ids <古い ID>` → `aws ec2 wait instance-stopped --instance-ids <古い ID>`。止めたインスタンスは、起動するまでサーバーもバックアップも動かない。**自分で起動し直さない**。`wait` は 15 秒ごとに 40 回〔10 分〕確かめて、止まりきらなければ `Max attempts exceeded` で終わる〔終了コード 255〕。そのときは **2 へ進まない**〔古い EC2 が動いたまま新しい EC2 を作ると、2 台が書き込む〕：`aws ec2 describe-instances --instance-ids <古い ID> --query 'Reservations[0].Instances[0].State.Name' --output text` が `stopping` なら、もう一度 `wait`。それでも `stopping` のままなら、強制で止める `aws ec2 stop-instances --force --instance-ids <古い ID>`〔書き込み途中のディスクの中身を捨てうるが、この道は最後のバックアップから戻すので失うものは同じ〕→ `wait`。`stopped` と出てから 2 へ。2026-12-01、4-1 のインフラの小さい S6。**この待ちの道は本物では確かめていない**）。最後のバックアップから戻す（最大 1 時間ぶん失う）。**止めたインスタンスがある状態で apply が作り直せることは、本物では確かめていない。**
2. **【1-5 の PR⑪で変更・ユーザー決定】新しい EC2 が先にでき、古い EC2 があとで消える**（VPC オリジンの `create_before_destroy` が依存先の EC2 にも広がる。`terraform_data` で再現して確かめた。VPC オリジンを付けかえるのに必要）。以前は「古い EC2 を先に消す」にして、古い EC2 の timer が、戻した新しい DB のバックアップを古い DB で上書きしないようにしていた。**今は「動かす EC2 の札」（4.1 の 4・4.2 の 7）で守る**：新しい EC2 の restore が札を書いた瞬間から、古い EC2 の backup は上げない。手順の側でも、止められるなら 1 のとおり先に止める（札は、止め忘れの保険）。**【実装で決まったこと】**札が別の EC2 を指している間、古い EC2 の毎時の backup は `backup failed:`（理由に両方の ID）で止まり続ける。古い EC2 は Terraform が消すので、その間の失敗の行は「作り直しの途中」として扱ってよい（`backup ok` を数えるアラームは、新しい EC2 の backup で 3 時間以内に満たされる）。
3. 作り直したあと、4.2 で戻す（JWT_SECRET の SSM は残っているので、②は「ある」と分かって使い、4.2 の 6 で作り直す）。
3b. **【PR⑪・2026-11-27 に直した】作り直しの途中で `apply` が止まったとき**（新しい EC2 ができて restore が札を書いたあと、CloudFront の付けかえなどで失敗した。VPC オリジンはまだ古い EC2 を向いている）：古い EC2 が利用者の書き込みを受け続けるが、札は新しい EC2 を指すので、**古い EC2 の backup は全部 `backup failed`（札がちがう）になり、書き込みが S3 に上がらない**（新しい EC2 の backup は成功し続けるので `backup ok` のアラームは鳴らないが、古い EC2 の失敗で `backup failed` のアラームが鳴る）。**⚠️ すぐに `terraform apply` をやり直さない。先に、古い EC2 の今の状態で分ける**（どの理由で作り直したかではなく、状態で決める）。

| 古い EC2 の状態 | すること |
| --- | --- |
| 作り直しの前に止めて（5.3 の 1。命令を打てないときはインスタンスごと）、**そのあと一度も動かしていない** | 引き継ぐ書き込みはない。原因を直して `apply` をやり直してよい。**5.3.1・5.3.2 は使わない**（使うと、古い EC2 の中身が S3 の最新の版になる。直したい悪い DB のこともある）。この場合は、下の `backup failed` の話は当てはまらない |
| サーバーが動いて、利用者の書き込みを受けている | `apply` せず、**5.3.1 で引き継ぐ**（新しい EC2 の DB は戻した時点の版なので、古い EC2 が消えると、その後の登録・投稿・編集が失われる） |
| どちらか分からない・新しい EC2 ができたあとに動いていて、今は壊れている | `apply` せず、**何も消さずに**相談する |

以下は、古い EC2 が動いている場合の話。**この間は `backup failed` が鳴りっぱなしなので、古い EC2 で別の失敗が起きても、新しいメールは来ない**（たとえばディスクの満杯。サーバーの書き込みも失敗する）。先延ばしにせず、終わるまでは古い EC2 の `df -h /var/lib/cookshare` と `backup.log` の失敗の理由（札がちがう以外が出ていないか）を自分で確かめる。 写真は、新しい EC2 の掃除が、自分の DB にない写真（置いてから 24 時間たった物）を戻しの 24 時間後から消す（5.3.1 の 2 でサーバーを止めると止まる。消えた分は 7 日以内なら 4.7。参照だけ：起きることの説明で、ここでは命令を打たない）。
4. **【1-5 で分かった・2026-11-15】EC2 を作り直すと、CloudFront の VPC オリジンは「更新」できない**（使われている間は更新も削除もできず、`CannotUpdateEntityWhileInUse` で止まる）。だから Terraform は、VPC オリジンの名前に EC2 の ID を入れ、EC2 が作り直されるとき（`replace_triggered_by`）に**新しい VPC オリジンを先に作り（`create_before_destroy`）、CloudFront を付けかえてから古いものを消す**。`terraform apply -replace=aws_instance.app` 1 回で通る見込み（**この 1 回の通しは本物ではまだ試していない**。VPC オリジンだけの `-replace` の回復は通した。2 回目のデプロイ〔2026-12-03〕でも、3 回目のデプロイ〔2026-12-06〕でも、この通しは試していない＝9 節の 8 の「まだ確かめていないこと」。試すのは、長く公開し続けると決めたとき＝[requirements.md](requirements.md) の後回しの表の行「EC2 の作り直しを本物で試す」）（CloudFront の更新に十数分かかる。その間は入口が新しい EC2 に付くまで届かない）。**作り直しの間に `edge failed` のメールが 1 通届くことがある**：新しい EC2 の見張りが CloudFront を通して見ると、付けかえの前は古い EC2 が返事をするので「1 回返った」の印が付き、そのあと付けかえの間に 5 分より長く返らないと知らせる（決まりは scenarios-terraform.md の「CloudFront を通した見張り」）。作り直しが終わって URL が開けば、次の見張りで自分で消える。開かないままなら、5.4 節の「CloudFront を通すと返らないとき」へ（**この届き方は本物では確かめていない**）。EC2 だけを先に作り直して VPC オリジンが取り残されたとき（この形で一度止まった）は、`terraform apply -replace=aws_cloudfront_vpc_origin.app` で回復する。

#### 5.3.1 古い EC2 の書き込みを引き継ぐ（3b になったとき。2026-11-27）

新しい EC2 を、**古い EC2 の今のデータ**で戻し直してから、`apply` を続ける。**始めたら終わりまで続ける**（途中は入口が止まる）。**途中でどちらの EC2 も再起動しない**。S3 と札の順番は `scripts/test` の R59（偽の S3）で確かめた。**本物の AWS では、この手順をまだ通していない**（`systemctl` と CloudFront の確かめは、テストにない）。

0. **先に 2 台の EC2 の ID を控え（古い・新しい）、この手順を使えるかを確かめる。** 次の 3 つがどれも正しくなければ、**何も消さず・`apply` もせずに**止めて相談する（2 台の両方に書き込みがあると、DB は混ぜられない）。
   - CloudFront の状態が `Deployed` で、アプリの配信元（origin_id `app`）の宛先が**古い** EC2 の内部の名前（`aws cloudfront get-distribution --id <配信の ID>` と `aws ec2 describe-instances`）。
   - **古い** EC2 のサーバーが動いて、利用者の書き込みを受けている（古い EC2 で `systemctl is-active cookshare` が `active`）。止まっているなら、5.3 の 3b の表で分ける（この手順は、悪い DB や古い DB を S3 の最新の版にしうる）。
   - 新しい EC2 のアクセスの行に、書き込みが 1 つもない。**回したログも見る**（ログは毎日回すので、`app.log` だけでは前の日の分を見落とす）：`zgrep -hE '"method":"(POST|PUT|PATCH|DELETE)"' /var/log/cookshare/app.log*` が何も出さない。
1. 0 で控えた 2 つの ID を、この後の命令で取りちがえないように並べて書いておく。
2. **新しい EC2** で `systemctl disable --now cookshare cookshare-backup.timer`（`stop` だけだと、再起動で古い DB のサーバーが動き出し、写真を消すことがある）。動いている `cookshare-backup` があれば、inactive になるのを待つ（新しい EC2 の古い中身を、これより後に S3 へ上げない。写真の掃除はサーバーと一緒に止まる）。
3. 札を古い EC2 に戻す：`aws ssm put-parameter --name /cookshare/active-instance --type String --overwrite --value <古い ID>`
4. **古い EC2** で `systemctl disable --now cookshare cookshare-backup.timer`（**ここから入口が止まる**。`disable` は、再起動で動き出さないように）。止めた時刻を控えて 1 秒以上あけ（`sleep 1`）、動いている `cookshare-backup` があれば待つ。
5. **古い EC2** で `systemctl start cookshare-backup`（unit 経由）。5.1 の 2 と同じ確かめ（`snapshot-at` が止めた時刻より新しい・`users`・大きさ・`integrity_check`）。**通らなければ先へ進まない**（5.3.2）。
6. **新しい EC2** で 4.4 の 4・5 を行う（借りる：4.4 の 5 の命令は、この段の本文と 5.0 の表の行に書き写してあり、ここで計算している）：DB と `-wal`・`-shm` を退避し、`.restore-pending` があれば消し、どれもないことを確かめる → `.restore-done` を消す → `systemctl restart cookshare-restore` → 成功したら `systemctl reset-failed cookshare` → `systemctl enable --now cookshare cookshare-backup.timer` → `systemctl enable cookshare-restore`（5.3.2 で切ったあとのやり直しのため。切っていなければ何も変わらない）。restore が札を新しい ID に書きかえる。全員が一度ログインし直し、番号は 10 億進む（4.2）。
7. **新しい EC2** で、5 で上げた中身が入っていることを確かめる（利用者の数と、最後のころのレシピ）。写真が消えていたら 4.7。
8. `terraform plan` で、新しい EC2 が作り直されない（`aws_instance.app must be replaced` がない）ことを確かめて、`terraform apply`。CloudFront の付けかえが終わるまで（十数分）入口は届かない。終わったら `/api/healthz` と画面を確かめる。

| 自動で動くもの | この手順の間 |
| --- | --- |
| 新しい EC2 の 1 時間ごとのバックアップ | 2 で止めて自動起動も切る。6 で戻して動かす。5.3.2 では切ったままにする |
| 古い EC2 の 1 時間ごとのバックアップ | 3 のあとは上がる（同じデータで、害はない。手の実行と重なると鍵の順番待ち）。4 で止める。6 のあとは札がちがうので上がらない |
| 写真の掃除（サーバーの中） | サーバーと一緒に止まる（再起動でも動き出さない）。6 で戻したあとの 24 時間は消さない。足りない写真があれば WARN を出し、アラームが鳴る |
| 死活の見張り | 人が `disable --now` で止めた（inactive・自動で動かない）サーバーは見ない |
| 起動のたびの戻し | 再起動で動く。印があれば何もしない。**印がなければ、戻して札を自分の ID に書く**ので、5.3.2 では新しい EC2 の戻しを切る（6 で有効に戻す）。**6 の途中で再起動しない** |
| 写真用 S3 の古い版の自動削除 | この手順に関係なく進む。3b の間に掃除が消した写真は、**消えた時刻から 7 日**で戻せなくなるので、7 の 4.7 はそれまでに行う |
| アラーム | 3b の間は `backup failed`。4〜8 が長引くと `backup-missing`（3 時間）。6 が失敗すると `restore failed`。途中で再起動しても `server failed` は鳴らない（2・4 で自動起動を切ったので、サーバーは inactive のままで、見張りは見ない）。写真が足りなければ `photo missing` |
| ログを回す（logrotate） | 毎日回る。0 の確かめは回したログも見る |

#### 5.3.2 やめて元に戻す（5.3.1 の途中）

使うのは、5.3.1 が先へ進めないとき（5 の確かめが通らない・6 の `restore` が失敗して直せない・7 の確かめが通らない・8 の `apply` がどうしても通らない）で、**新しい EC2 が利用者の書き込みを受ける前だけ**。CloudFront が新しい EC2 に付けかわったあとは、使わない。

1. **新しい EC2** で `systemctl disable --now cookshare cookshare-backup.timer cookshare-restore`（5.3.1 の 6 で戻したあとなら、ここで自動起動を切り直す。参照だけ：前に通ったかもしれない段の説明で、命令はこの段のもの。有効なままだと、再起動で動き出して、古い EC2 に付けた写真を消す。**`cookshare-restore` も切る**：6 で印を消したあとに失敗してここへ来ると印がないので、有効なままだと、あとの再起動で戻しが走り、札を新しい ID に書いて鍵を作り直す。古い EC2 のバックアップが上がらなくなる）。動いている `cookshare-backup` があれば待つ。
2. 札を古い ID に書く（5.3.1 の 3 と同じ命令）。
3. **古い EC2** で `systemctl enable --now cookshare cookshare-backup.timer` → `/api/healthz` を確かめる。

**戻したあとも、Terraform の側は作り直しの途中のまま。そのまま `terraform apply` をしない**（CloudFront が新しい EC2 に付けかわって、古い EC2 が消え、戻したあとの書き込みが失われる）。やり直すときは、5.3.1 を 0 の確かめから行う。

### 5.4 作る順番（Terraform）

1. `infra/persist/`（バックアップ用と写真用の S3。`terraform.tfvars` に `photo_bucket_name` も書く）→ 2. `infra/app/`（`terraform.tfvars` に `persist_photo_bucket_name` も書く。写真用の S3 も名前で探す。バックアップ用の S3 は**決まった名前で探して**使う。`data "aws_s3_bucket"` で名前を引くので、名前を間違えると `plan` の時点で止まる。間違った名前の「空のバケット」を新しく作って、4.2 が最初のデプロイと誤解する経路をなくすため）：ログ用 S3・プログラム用 S3・ロググループ（EC2 より先）→ IAM → VPC → VPC オリジン → 門番のルール（2 段階）→ EC2 → CloudFront → アラーム・SNS。

**【PR⑩】**順番は Terraform が部品のつながり（参照・`depends_on`）から決めるので、`apply` は 1 回でよい。**`infra/app` の `apply` を始めたら、プログラム用 S3（`cookshare-programs-<アカウント番号>`）ができた時点で、`bash scripts/build-linux.sh` でできた `backend/bin/cookshare-linux-arm64` と `scripts/restore.sh`・`scripts/backup.sh` を `programs/` に置く**（EC2 は最大 40 分待つ。3.3 節）。`apply` のあと、SNS の確認のメールを承認する。

**【PR⑩ レビュー #6】2 回目からの `apply` の前に、必ず `terraform plan` で `aws_instance.app must be replaced`（EC2 の作り直し）がないか確かめる。** あれば、先に 5.3 の 1（止めて自動起動も切る → unit で 1 回取る → `snapshot-at` を確かめる）をしてから `apply` する（借りる：5.3 の手順を最初から行い、その 2 の `apply` に進む＝状態は 5.3 の表の行で計算している。しないと、最後のバックアップから最大 1 時間ぶん戻らない）。

**【PR⑩ レビュー #2】最初の起動の準備が止まったとき**（`restore failed: setup: …` のアラーム。`setup.log` に理由。**準備の途中で EC2 が再起動した〔AWS の保守・人の stop/start〕ときは、この行が出ず、3 時間後の `backup-missing` だけが鳴る**：`setup.log` の最後が `setup: ok` でなければ、準備が止まった扱いで、下の作り直しをする。cloud-init は user_data を流し直さないので、待っても直らない。2026-11-29、4-1 全体の見直しのインフラの R7）：原因を直す（プログラムを `programs/` に置く・権限を直す など）→ `terraform apply -replace=aws_instance.app` で EC2 を作り直す。準備が止まった EC2 では戻しもサーバーも動いていないので、失うデータはない（作り直す前に、念のため `cookshare-backup` が一度も `backup ok` を出していないことをアラームで確かめる）。Session Manager で user_data（`/var/lib/cloud/instance/scripts/part-001`）を流し直す方法は、何度流しても同じ結果になるかを本物の EC2 で確かめていないので、手順にしない。

**サーバーか戻しが起動を諦めたとき・見張りが healthz を 3 回続けて取れなかったとき**（`server failed` のアラーム。`server failed: health check` は見張り）：Session Manager で `journalctl -u cookshare -u cookshare-restore -u cookshare-health` と `app.log`・`restore.log` を見る。DB がない（印だけある）なら 4.4（5 の `reset-failed cookshare` を忘れない）、実行ファイルの置きまちがいなら 5.2 の 1・2（借りる：5.2 の手順を最初から行い、2 の終わりで両方が稼働・自動に戻る）、SSM が読めないなら IAM を直してから `systemctl reset-failed cookshare && systemctl start cookshare`。

**戻しが止まったとき（準備〔setup〕以外）**（`restore failed` のアラーム。2026-11-29、4-1 全体の見直しのインフラの R1）：Session Manager で `restore.log` の理由を見る。**版が壊れている・消された**（中身の確かめで止まった）なら 4.4。**一時的な失敗**（S3・SSM・IMDS の通信・権限。直した、または待てば通る）なら、`systemctl restart cookshare-restore` で戻しをやり直し、終わって印（`/var/lib/cookshare/.restore-done`）ができたら、`systemctl reset-failed cookshare && systemctl start cookshare` でサーバーを動かし、`/api/healthz` を確かめる。**戻しをやり直すだけでは、サーバーは動き出さない**（前の起動で戻しが失敗したので、サーバーは `Requires` の失敗で止まったまま）。`start` を忘れると、死活の見張りが 30 分で `server failed: health check` を出す（M1）。EC2 を再起動しても同じ（起動のたびに戻し → サーバーの順に動く）。

**CloudFront を通すと返らないとき**（`edge failed` のアラーム。2026-11-29、4-1 全体の見直しのインフラの R2）：EC2 の中ではサーバーが動いている（自分の healthz は返っている）。①ブラウザで CloudFront の URL（`terraform output` の URL）を開き、本当に見られないかを確かめる ②文が「URL（SSM）を読めません」なら、`aws ssm get-parameter --name /cookshare/edge-url` で値があるか・EC2 のロールの権限（`EdgeUrlParameter`）を見る（値がなければ `infra/app` を `terraform apply` し直すと書き直される） ③文が「返りません」なら、CloudFront の状態（AWS マネジメントコンソールの CloudFront）・VPC オリジンの状態・EC2 のセキュリティグループ（VPC オリジンからの 8080 を通す規則）を見る。直れば、次の見張りで回数と印が消え、次の止まりでまた 1 回届く。

### 5.5 アラームが重なったとき、見る順番（重要度。2026-12-06 にユーザーが決定）

アラームは 9 個で、どれも同じ 1 つの宛先にメールで届く。**届き方は、重要度で分けていない**（受け取る人が 1 人で、届く道がメール 1 本なので、分けても届く先が変わらない。Terraform のアラームはそのまま）。この表は、複数が同時に鳴ったとき・たまっていたときに、**上の行から順に見る**ための順番。アラームの名前は、頭の `cookshare-` を省いて書く。

| 順 | 重要度 | 意味 | アラーム | 対応の目安 |
| --- | --- | --- | --- | --- |
| 1 | Critical | サービスが使えない | `server-failed`・`restore-failed`・`edge-failed` | 気づいたら、すぐ |
| 2 | High | 一部の人・一部の操作が困っている | `photo-put-failed`（写真を付けると 502） | その日のうち |
| 3 | Warning | いまは使えるが、放っておくと悪くなる | `backup-failed`・`backup-missing`・`photo-missing`・`photo-sweep-aborted`・`photo-delete-failed` | 数日のうち（下の期限に注意） |
| ― | Info | 知っておくだけ | なし（成功の行はログに出るだけで、メールは来ない） | ― |

- Warning の中の期限：`photo-missing` は、消されてから 7 日で戻せなくなる（4.7 節）。`backup-failed`・`backup-missing` が続く間は、失うかもしれない登録・投稿が 1 時間より長くなる（4.3 節）。
- 同じ出来事で 2 つ届く組：`backup-failed` のあとに `backup-missing`。先に届いたほうだけ見ればよい。
- 回復の手順は、5.4 節の終わりの段落（アラームごと）と、4 節。

### 5.6 ログを DEBUG に切りかえる・戻す（調べるときだけ。2026-12-06 にユーザーが決定）

400 番台で断った理由（`refused` の行）を見たいときだけ使う。行の決まりの本体は [scenarios-logging.md](scenarios-logging.md) の 2.9 節「DEBUG の行（DG）」。**4 回目のデプロイ（2026-12-07）で、本物の AWS で 1〜4 と、下の表の「値がちがう」「DEBUG のまま EC2 が再起動した」を通した**（結果は 9 節の 9）。

切りかえは、systemd の**一時の上書き**（`/run` の下のファイル）で行う。`/run` は EC2 を再起動すると空になるので、**戻し忘れても、再起動で INFO に戻る**。Terraform と起動の台本（user_data）は変えない（変えると 5.3 の作り直しが要る）。

**この節の命令だけは、`sudo` を付けたまま書く**（5.0 の「手順の中では省いて書く」の例外。2026-12-06 にユーザーが決定）。1 の命令は `|` でつないでいて、`sudo` は後ろの命令ごとに要る。頭に 1 つ足すだけでは後ろ半分が権限なしで止まるので、貼ればそのまま動く形にする（値も `sudo` も手で打たせない）。

**使ってよいのは、サーバーが動いていて、ほかの手順の途中でないときだけ**（`systemctl is-active cookshare` が `active` で、`systemctl is-enabled cookshare` が `enabled`）。ほかの手順でサーバーをわざと止めている間（DB を戻している・片づけ・新しい版を出す・作り直しの途中）に、この節の起動し直しを打つと、止めておいたサーバーが動き出して、途中の DB に書き込まれる。

1. Session Manager で入り、**次の 1 行をコピーして貼る**（値を手で打たない。読めない値だと、サーバーは起動を断る＝下の表の「値がちがう」）：
   `printf '[Service]\nEnvironment=COOKSHARE_LOG_LEVEL=debug\n' | sudo install -D -m 0644 /dev/stdin /run/systemd/system/cookshare.service.d/debug.conf && sudo systemctl daemon-reload`
2. サーバーを起動し直す：`sudo systemctl reset-failed cookshare` → `sudo systemctl restart cookshare`（同じ EC2 の同じ DB で動き直すので、データは変わらない。バックアップは取らなくてよい。送っている途中の要求は最長 10 秒待ち、待ちきれない分は相手に通信の失敗として届く）。`reset-failed` は、起動の回数の数えを 0 に戻す（手で打った起動し直しも「10 分に 5 回」に数えられる。戻さないと、切りかえと戻しを 10 分に 3 回くり返した 6 回目で起動を断られ、サーバーが止まる）。
3. 確かめる：`systemctl is-active cookshare` が `active`、`/api/healthz` が返る、**動いているサーバーの設定**が `COOKSHARE_LOG_LEVEL=debug`：`sudo cat /proc/$(systemctl show -p MainPID --value cookshare)/environ | tr '\0' '\n' | grep COOKSHARE_LOG_LEVEL`（何も出なければ INFO）。起動し直した直後なら、`sudo grep '"log_level"' /var/log/cookshare/app.log | tail -n 1` の行が `"log_level":"debug"` でも分かる（**この行は起動のときの 1 行だけ**。毎日のログの回しのあとは `app.log` から消えるので、日がたったあとの確かめには使わない）。
4. 調べ終わったら戻す：`sudo rm /run/systemd/system/cookshare.service.d/debug.conf && sudo systemctl daemon-reload` → `sudo systemctl reset-failed cookshare` → `sudo systemctl restart cookshare` → 3 と同じ確かめで、`COOKSHARE_LOG_LEVEL` の行が出ない（直後のログの行は `"log_level":"info"`）。

**手順と、自動で動くものが重なったとき**

| 起きること | どうなるか | どうするか |
| --- | --- | --- |
| 値がちがう（1 を手で打って打ちまちがえた・上書きのファイルを書きかえた） | サーバーは ERROR を 1 行出して起動を断る。systemd が 5 秒おきにやり直し、10 分に 5 回で諦める → `server-failed` のメールが届く。DB は変わらない（戻しは EC2 の起動のときだけ動く） | 4 の `rm` と `daemon-reload` → `sudo systemctl reset-failed cookshare` → `sudo systemctl start cookshare` → 3 の確かめ（5.4 節の「サーバーか戻しが起動を諦めたとき」と同じ道） |
| 2・4 の起動し直しが、1 分ごとの見張り（`cookshare-health`）と重なる | 数秒の間 `/api/healthz` が返らず、見張りが 1 回数えることがある。3 回続かないと知らせないので、メールは出ない | 何もしない。メールが出たら、サーバーが起動していない（上の行） |
| 2・4 の起動し直しが、1 時間ごとのバックアップと重なる | バックアップは、動いている DB から `VACUUM INTO` で写すので、サーバーの起動し直しを待たずに取れる（サーバーが止まっていても取れる） | 何もしない |
| サーバーの起動し直しで、起動のたびの戻し（`cookshare-restore`）がもう一度動くか | 動かない（oneshot で `RemainAfterExit=yes`。EC2 の起動のときに 1 回動いたままの扱い） | 何もしない |
| 切りかえと戻しを、短い間に何度もくり返した | 手で打った起動し直しも、起動の回数（10 分に 5 回まで）に数えられる。2・4 の `reset-failed` を飛ばすと、6 回目で起動を断られてサーバーが止まり、`server-failed` のメールが届く | `sudo systemctl reset-failed cookshare` → `sudo systemctl start cookshare` → 3 の確かめ（上の「値がちがう」と同じ道） |
| ほかの手順でサーバーを止めている間に、この節の 2・4 を打った | 止めておいたサーバーが動き出し、途中の DB に書き込まれる | 打たない（この節の最初の「使ってよいのは」）。打ってしまったら、やっていた手順の「止める」段の命令をすぐ打ち直してサーバーを止め、その手順を最初からやり直す（止める命令は手順ごとにちがうので、ここには書かない） |
| 戻し忘れた | EC2 を再起動するまで DEBUG のまま。400 番台 1 回につき 1 行ふえる（保存は 30 日。D6）。いまの設定は、3 の「動いているサーバーの設定」で分かる（起動のときのログの行は、ログの回しのあとは残っていない） | 4 で戻す |
| DEBUG のまま EC2 が再起動した（AWS の保守など） | 上書きのファイルが消え、INFO で起動する。調べている途中なら、行が出なくなる | 続けて調べるなら、1 からやり直す |

## 6. 費用（シドニーの公式価格。要件定義書 8.0 の続き）

| 部品 | 1 時間 | 1 日 |
| --- | --- | --- |
| EC2 t4g.micro | 0.0106 | 0.25 |
| EBS gp3 8GB | 0.001 | 0.03 |
| 公開 IPv4 アドレス | 0.005 | 0.12 |
| 合計（上の 3 つ） | 約 0.017 | **約 0.40** |

CloudFront（月 1 TB・1,000 万リクエストまで無料枠。新しい AWS エクスペリエンスの有料プランでも使えるかは Billing で確かめる）・CloudWatch Logs（取り込み 1GB あたり約 0.5 USD 以上。この規模では数セント）・S3・SNS は小さいので入れていない。VPC オリジンの追加の費用は、私の知る範囲ではなしだが、公式の料金表で確かめる（入れていない）。**実際の額（2 回目は 2026-12-06、3 回目は 2026-12-07 に Cost Explorer で読んだ。どちらもクレジットを引く前。月の合計だけは AWS Settings の請求の画面の数字）**：2 回目のデプロイの日（Cost Explorer の日の区切りは UTC。2 回目に AWS の上で動かしていたのは UTC の 2026-12-03 のうちで、日本時間では 12-03 の夜〜12-04 の未明）は合計 0.0235 USD（UTC の 12-04 の分は 0.00001 USD 未満。EC2 0.0147・公開 IPv4 アドレス 0.0070・EBS 0.0014・S3 0.0004・CloudFront 0.000006。CloudWatch と SNS は 0）。EC2 の額は単価で割ると約 1.4 時間ぶんで、上の表の見積もり（1 時間 約 0.017）と合う。払う額は、アカウントのクレジットから引かれて 0 だった。**3 回目のデプロイ（約 45 分。UTC の 2026-12-05）は合計 約 0.012 USD**（2026-12-07 に Cost Explorer で読んだ。クレジットを引く前。EC2 0.0073・公開 IPv4 アドレス 0.0035・EBS 0.0007・S3 0.0003・CloudFront は 0.000001 未満）。単価で割ると約 41 分ぶんで、これも見積もりと合う。**4 回目のデプロイ（約 1 時間 26 分）は、見積もりで約 0.024 USD**（1.43 時間 × 約 0.017。片づけの当日〔日本時間の 2026-12-07〕に読んだ時点では、Cost Explorer にまだ出ていなかった。数字は 1 日ほど遅れて出る）。**2026 年 12 月の合計は 0.14 USD**（日本時間の 2026-12-07 に AWS Settings の請求の画面〔予算の画面の Cost insights〕で見た数字。同じ日の朝に見たときは 0.13 USD だった。画面の表示はセントの位まで。クレジットを引く前かどうかは、確かめていない）。画面の内訳は、AWSCostExplorer 0.08（58.08%）・AmazonEC2 0.04（28.31%）・AmazonVPC 0.02（12.66%）・AmazonS3・AmazonCloudFront・AWSDataTransfer は 0.00。EC2 と VPC（公開 IPv4 アドレスなど）の行が、デプロイで動かしたものに当たる行で、AWSCostExplorer の行には、下の `aws ce` の命令の料金が入る（0.08 の全部がそうかは、確かめていない）。**4 回目のデプロイの分は、この画面から差し引くと約 0.02 USD になる**（画面の数字がクレジットを引く前なら、の話。画面は回ごとに分けて出さない。EC2 ＋ VPC の 0.06 から、2 回目 0.0235 と 3 回目 約 0.012 を引いた数字。引くほうの 2 つには S3・CloudFront の分〔合わせて 0.001 未満〕も入っていて、画面のほうはセントの位までの表示なので、0.01 ほどの幅がある。見積もりは約 0.024。回ごとの額は、Cost Explorer ではまだ読めていない〔片づけの当日は出ていなかった。そのあとは読んでいない〕。4 回目の分が全部入っているかは、この画面では分からない）。**Cost Explorer を `aws ce` の命令で読むと、1 回につき 0.01 USD かかる**（UTC の 12-05 に 6 回読んで 0.06 USD。デプロイ 1 回の費用より大きい。何度も読み直さず、AWS Settings の請求の画面〔読むのに費用はかからない〕で見る）。**`aws ce` でクレジットを引く前の額を読むときは、記録の種類（`RECORD_TYPE`）の Credit と Refund を除く**（除かないと、クレジットで打ち消されて 0 に見える。2026-12-07 に、これで 3 回目の分を「まだ反映されていない」と読みまちがえた）。AWS Settings の「請求」の画面は、プロジェクトの所有者のサインインでないと出ない（共有された側のサインインでは「プロジェクトなし」と出る）。 利用上限（20 USD）がある場合は、超えるとプロジェクトが止まる（「Access Denied」が急に出たら Billing を見る）。

写真用の S3（シドニー。2026-11-27 に AWS の公開の価格表〔2026-11-25 版〕で確認）：保存は 1 GB・月 0.025 USD、置く・一覧は 1,000 回で 0.0055 USD。写真の合計の上限 2 GiB をいっぱいまで使うと、保存は月 0.05 USD ほど。**消した写真の古い版は、この上限に数えない**（7 日で消える）。1 人が上限の速さ（1 時間 20 回・1 枚 2 MB）で替え続けると古い版が約 6.7 GB になり、続けると月 0.17 USD ほど（人数ぶん増える）。

## 7. 作らないもの

| もの | 理由 |
| --- | --- |
| AWS WAF | 月の固定費がかかる。ログインの回数制限はアプリにある（5 回でロック）。公開の前に見直す |
| RDS・ALB・NAT・複数台 | SQLite は 1 つのファイルに 1 台で書く方式。費用が約 5 倍（要件定義書 8.0） |
| 独自ドメイン・証明書 | 費用と手間。CloudFront の既定のアドレスで足りる |
| CI から S3 にプログラムを置く権限 | `programs/` に書ける人は EC2 の上で好きなプログラムを動かせる。いまは手元からユーザー自身が置く（D3） |
| 署名つき URL（ブラウザが S3 に直接送る・読む） | 送るのはサーバー経由（検査して位置情報を消す）、読むのは CloudFront（photo-design.md の 3 節・6 節） |
| Lambda@Edge・StackSets・リージョンをまたぐ設定 | このプロジェクトの決まりで使えない |
| バックアップの別リージョン複製 | 同上 |

## 8. 確かめられていないこと（レビューで挙がったもの。1-5（2026-11-15）で確かめた分は 3.1.1。残りは「動く」と言わない）

**2026-12-06 に追記：下の一覧は、設計のレビューのとき（1 回目のデプロイの前）に挙がったものを、そのまま残した記録。** このうち次のものは、そのあとの 4 回のデプロイで、本物の AWS で動いた（結果は 3.1.1 と、9 節の 7・8・9）：VPC オリジンに公開サブネットの EC2 を使えること／`Authorization` が EC2 まで届くこと（CloudFront を通してログインし、押すボタンが動いた）／CloudWatch エージェントがファイルを読んで送ること（ログから数えるアラームが鳴り、OK に戻った）／Amazon Linux 2023 に `sqlite3` が最初から入っていること／SSM の Run Command が通ること／メトリクスフィルターの数が 1 つのロググループに収まること（9 個のアラームの分を作れた）／`head-object` が「前回の版がない」を 404 で返すこと（3.1.1）。**そのほかの項目は、本物で 1 つずつ確かめた記録がないので、「動く」と言わない。**

バケットの役割の目印で、まちがった名前を書いたときに plan が止まること（3.3 節の「バケットの役割の目印」。正しい名前で通る側は、2 回目のデプロイで確かめた）／メトリクスフィルターの数が、この環境の 1 つのロググループの上限に収まること（上限の値は確かめていない）／`s3:prefix` の条件が `list-object-versions` で効くこと（効かないとき「ない」が 403 になる）／`head-object` が「前回の版がない」を 404 で返すこと（`StringLikeIfExists` に直した。3.3 節）／`PutParameter` だけで上書きできること／SSM エージェントの最小権限で Run Command が通ること／`flock` 中に `systemctl start` を重ねたときの動き／VPC オリジンに公開サブネットの EC2 を使えること／`CloudFront-VPCOrigins-Service-SG` の正確な名前と、消える時期・片づけの順番／VPC オリジンの追加料金が 0／`Authorization` が EC2 まで届くこと／CloudFront の旧式の標準ログに ACL が要ること／CloudWatch エージェントがファイルを読んで送ること（これは一般的な使い方）／Amazon Linux 2023 に `sqlite3` が最初から入っているか／CloudFront が時間切れのあと POST を再送するか（`Idempotency-Key` があるので二重の登録は防げる見込み）／シドニーのエンドポイントの単価。

**2026-12-06 に追記（DEBUG のログ）。次の 4 つは、4 回目のデプロイ（2026-12-07）で、本物の AWS で確かめた（結果は 9 節の 9。5.6 節の表のうち、通していない行は 9 節の 8 の一覧）**：5.6 節の手順の 1〜4（一時の上書きで DEBUG になる・`reset-failed` で起動の回数の数えが 0 に戻る・動いているサーバーの環境変数の読み方・戻し・EC2 の再起動で INFO に戻る）／値がちがうときに、10 分に 5 回で諦めて `server-failed` のメールが届くこと／CloudWatch Logs Insights の探し方（README の「ログを探す手順」の 3）／DEBUG にして本物の S3 に写真を付けても、AWS の部品が DEBUG の行を出さないこと。

## 9. 決めたあとの流れ

1. （済）D1〜D8 を決める → 要件定義書 6・8 節・README・場面の一覧を直す。
2. （済）Opus のレビュー → この文書を直す。
3. PR（設計書だけ）を出す。
4. 3.2 節のコードを、落ちるテストを先に作ってから足す（別の PR）。（PR⑧で済）
5. Terraform（`infra/persist/`・`infra/app/`）を書き、`infra-check` の道具をかける（別の PR）。（PR⑩で済。場面は [scenarios-terraform.md](scenarios-terraform.md)。偽の provider のテストまで。AWS には何も作っていない）
6. 1-5：3.1 節の確認 → デプロイ → 手で通して確かめる → 費用を記録 → destroy（5.1 節）。
7. （済）4-3：2 回目のデプロイ（2026-12-03〜04。完成した全部を出した）。**本物の AWS で確かめたこと**：
   - `infra/persist`（写真用の S3 を足す）→ `infra/app`（50 個）の順で作れた。AMI は新しい番号に書きかえた（古い番号は配られなくなっていた。`terraform.tfvars` の `ami_id`）。
   - **1 回目のデプロイの古いバックアップを、設計どおりに戻して起動した**（番号は 10 億足した所から続く。戻した DB で、ログイン・一覧・詳細が開く）。
   - 画面を通して、登録・投稿・**写真**（S3 に 1 枚。CloudFront を通して表示）・作ってみた・コツ・コメント・お気に入り・フォロー・アレンジ・家系図・マイ記録が動いた（デモの動画に撮った）。
   - 負荷テストを本物の EC2 に短く流した（数は performance-test.md の 9.4 節）。
   - 知らせ：SNS の購読の承認・`backup_missing` のメール（最初の 1 時間）が届き、9 個のアラームが全部 OK に戻った。`edge_failed` のうその知らせが 1 通届いた（上の 3.3 節の「アラームの最初の状態」の行のとおり直した）。
   - 片づけ（5.1 節）：サーバーを止める → 最後のバックアップ（写した時刻が、止めた時刻より新しい）→ 手元に落として開けることを確かめる → `infra/app` を destroy（50 個）→ SSM の 2 つを手で消す → 残りを数えて 0。**バックアップ用と写真用の S3 は、2 つとも残した**（ユーザーの決定）。
   - **確かめていないこと**：`edge_failed` を直したあとの版（30 回・印の置き場・書けないときの 1 行）・EC2 の作り直し（5.3 節）・新しい版を出す手順（5.2 節）・写真の掃除（24 時間あと）・CPU クレジットを使い切ったあと。**片づけたあとに入れた画面の直し**（押したボタンの見た目・赤い理由を直したら消す・送っている間に直したあとの理由）と、負荷試験の道具の直し（結果に札を残さない）は、本物の AWS の上では動かしていない（手元のテストと、手元のブラウザの通しまで）。**この一覧は 2 回目のデプロイの時点のもの。そのあと確かめた分と、いまの「まだ確かめていないこと」は、下の 8。**
8. （済）3 回目のデプロイ（2026-12-06。日本時間の夜中。UTC では 2026-12-05 の 16:33〜17:17）。目的は、2 回目のデプロイの動画のあとに直した所を、本物の AWS で短く確かめること。**本物の AWS で確かめたこと**：
   - `infra/persist` は差なし → `infra/app`（50 個）を 1 回の `apply` で作れた（12 分 58 秒。AMI の番号は 2 回目と同じ）。プログラム 3 つは、プログラム用 S3 ができてすぐ（`apply` の開始から 18 秒後）に置いた。
   - **起動の台本（16 KB に収めた版。受け取られた大きさは 16,303 バイト）が、最後（`setup: ok`）まで進んだ。** 鍵（`/cookshare/jwt-secret`）は SSM になかったので、作り直した。
   - **戻し（鍵の待ち時間を、起動してからの時間で測る版）が `restore ok` まで進み、2 回目のデプロイの最後のバックアップで起動した**（利用者 18 人・レシピ 73 件・写真 1 枚。番号は、さらに 10 億進んだ所から続く）。写真の掃除は「戻した直後なので、何も消さない」と出た。
   - **`edge_failed` を直したあとの版**：EC2 が動き出してから CloudFront ができるまでの約 10 分の間（サーバーの起動が 16:36:38Z、`apply` の終わりが 16:46:54Z）、`edge_failed` は鳴らず、メールも届かなかった（SNS の購読は、その前に承認した）。CloudFront ができた直後の見張りで、印 `eok` が `/var/lib/cookshare-health` に付いた。
   - 知らせ：`backup_missing` は最初だけ鳴り、最初のバックアップ（起動から約 25 分後）のあと自分で OK に戻って、9 個のアラームが全部 OK になった。
   - **Android の実機（Chrome・暗い色）**：直しても赤い理由が残らない（ログインの画面で、パスワードを直すと消える）・押したボタンの見た目（「作りたい」「♡」が緑で塗られ、印は 1 つ。もう一度押すと戻る）・リンクの押しやすさ（「← 一覧へ」・作者の名前など。押しまちがいなし）・写真が CloudFront を通して出る。
   - 片づけ（5.1 節）：サーバーを止める → 最後のバックアップ → 手元に落として開ける（`integrity_check` は ok・利用者 18 人）→ `infra/app` を destroy（50 個。12 分 29 秒）→ SSM の 2 つを手で消す → 残りを数えて 0（us-east-1 の CloudWatch Logs・WAF も 0）。**バックアップ用と写真用の S3 は、2 つとも残した**（2 回目と同じ）。**最後のバックアップの写した時刻（`snapshot-at`）は、サーバーを止めた時刻と同じ秒だった**（どちらも 17:02:06Z）。5.1 の 2 の「より新しい」は秒まででは言い切れなかったので、この回は順番で確かめた：EC2 の記録で、止める命令が終わったあとにバックアップを始め、`backup ok` は 17:02:08Z、その前の `backup ok` は 17:00:05Z。**これを受けて、手順に「止めて時刻を控えたら、1 秒以上あけてから取る」を足した**（ユーザーが A で決定。条件は「より新しい」のまま。本体は 5.1 の 2。足したあとの手順は、4 回目のデプロイで本物で通した＝下の 9）。
   - **まだ確かめていないこと**（本物の AWS で。**いまの一覧の本体はここだけ**で、README・要件定義書は、ここを名前で指す。2026-12-06 にユーザーが A で決定）：EC2 の作り直し（5.3 節。長く公開し続けると決めたときに試す＝[requirements.md](requirements.md) の後回しの表の行「EC2 の作り直しを本物で試す」）・新しい版を出す手順（5.2 節）・写真の掃除（24 時間あと）・CPU クレジットを使い切ったあと・`edge_failed` の、印が付いたあとに道が止まって 5 回で知らせること・書けないときの 1 行・起動の台本の「プログラムが置かれるまで待つ」道と「40 分で諦める」道・戻しの台本の「鍵を待つ」道（偽の鍵のテスト R31c〜R31e まで）・負荷試験の道具の直し（結果に札を残さない）・5.6 節の表のうち、4 回目で通した 2 行（「値がちがう」「DEBUG のまま EC2 が再起動した」）以外の行（見張りと重なる・バックアップと重なる・戻しがもう一度動くか・短い間に何度もくり返した・ほかの手順で止めている間に打った・戻し忘れた。設計と unit の設定から書いたもの）・5.1 の 5 に足した `MSYS_NO_PATHCONV=1` の一言（足したあとの文のとおりには、まだ打っていない）。**4 回目のデプロイ（2026-12-07）で確かめて、この一覧から外したもの**：EC2 の再起動のあとも印が残ること・片づけの手順に足した「1 秒以上あける」（5.1 の 2）。実機の「フォロー」「定番」「なるほど」の押した見た目と、投稿・編集・コメントなどの赤い理由は、今回は見ていない（同じ部品・同じ決まりで、手元のブラウザの通しまで）。
9. （済）4 回目のデプロイ（2026-12-07。日本時間の未明。UTC では 2026-12-06 の 16:13〜17:39）。目的は、版を上げた部品と、ログを DEBUG に切りかえる手順（5.6 節）を本物の AWS で確かめることと、README の動画の撮り直し。**本物の AWS で確かめたこと**：
   - `infra/app`（50 個）を 1 回の `apply` で作れた（12 分 23 秒）。起動の台本は `setup: ok`（16:15:47Z）まで進んだ。
   - **版を上げた SQLite の部品で、3 回目のデプロイの最後のバックアップを戻して起動した**（`restore ok` は 16:16:10Z。利用者 18 人・レシピ 73 件）。
   - 負荷テストのレシピ 68 件とその活動を、EC2 の上で手で消した（動画の一覧に並ぶため。ユーザーが A で決定。サーバーを止めて約 3 秒）。**テスト用の人は残した**（消すと、4.1 節の 3 の「利用者の数が前の版より少なければ上げない」で、以後のバックアップが全部止まる）。記録は performance-test.md の 9.4 節の 4。
   - 画面を通して、登録・投稿 3 件・写真 2 枚（本物の S3。CloudFront を通して表示）・作ってみた・コツ・コメント・お気に入り・フォロー・アレンジ・差分・家系図・マイ記録が動いた（README の動画。明るい色・パソコンの幅）。エラーは 0 件。
   - **5.6 節の 1〜3（DEBUG に切りかえる）**：一時の上書きで `COOKSHARE_LOG_LEVEL=debug` になり、400 番台で `refused` の行が出た（`code` と項目の名前だけ。値は出ない）。
   - **CloudWatch Logs Insights**：README の「ログを探す手順」の 3 の 3 つの探し方で、どれも行が出た（1 件・2 件・14 件）。
   - **DEBUG のまま、本物の S3 に写真を付けた**（写真を替える。200）：AWS の部品が出す余計な行は 0。
   - 最初のバックアップ（17:00:03Z。`users=19`）のあと、`backup_missing` は自分で OK に戻った。
   - **5.6 節の 4（戻す）**：上書きのファイルを消して起動し直すと INFO に戻った（17:06:15Z）。
   - **DEBUG のまま EC2 を再起動した**（17:06:39Z）：上書きのファイルが消え、INFO で起動した。見張りの印 `eok` は残り、データはそのまま。CloudFront を通した入口は、約 50 秒で 200 に戻った。
   - **読めない値（`debg`）を入れた**：サーバーは ERROR を 1 行出して起動を断った（値そのものは出さず、長さだけ）。systemd が 5 回やり直して諦め（17:08:08Z〜17:08:36Z）、`server-failed` のアラームが鳴り（17:09:53Z）、**メールが届いた**。5.6 節の表の「値がちがう」の直し方（`rm`・`daemon-reload`・`reset-failed`・`start`）で、`/api/healthz` が 200・INFO に戻った（17:10:21Z）。アラームは 17:15:53Z に OK に戻った。DB は変わらなかった。
   - 片づけ（5.1 節）：サーバーを止める（17:26:23Z）→ **2 秒あけて**最後のバックアップ → **写した時刻（`snapshot-at`）は 17:26:25Z で、止めた時刻より新しい**（5.1 の 2 の「1 秒以上あける」を足した手順が、初めて本物で通った）→ 手元に落として開ける（`integrity_check` は ok・利用者 19 人・レシピ 8 件・写真 3 枚）→ `infra/app` を destroy（50 個。12 分 19 秒）→ SSM の 2 つを手で消す → 残りを数えて 0（us-east-1 の CloudWatch Logs・WAF も 0）。**バックアップ用と写真用の S3 は、2 つとも残した**（ユーザーの決定。前の 3 回と同じ）。
   - **SSM の 2 つを消す命令を、1 回目は `MSYS_NO_PATHCONV=1` なしで打ち、消せていなかった**（3.1.1 に書いてある注意を踏んだ。返事の `InvalidParameters` で気づき、付けて消し直して、名前の一覧で 0 を確かめた）。同じまちがいをしないよう、5.1 の 5 に一言を足した。
   - **確かめていないこと**：上の 8 の「まだ確かめていないこと」の一覧のとおり（本体は 8）。この回の費用を、Cost Explorer で回ごとに分けて読むこと（片づけの当日にはまだ出ていなかった。そのあと、請求の画面から差し引くと約 0.02 USD になった。見積もり・差し引きのしかたと前提・月の合計は 6 節）。
