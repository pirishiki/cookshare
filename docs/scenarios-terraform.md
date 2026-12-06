# 場面の一覧：Terraform（PR⑩）

[infrastructure.md](infrastructure.md) の 3 節・4 節・5.4 節を、確かめられる形にした一覧。**ここで決めた場面ごとに、落ちるテストを先に作る**（設計書と checklist-before-writing.md（D 節。あわせて checklist-details.md の「インフラ設計」「本物の AWS」「Terraform の lifecycle」の行）だけを見た別の担当が `.tftest.hcl` を書く）。この表は、ユーザーと合わせてから確定する。

**テストの方法**：`terraform test`（Terraform の標準のテスト）。`mock_provider "aws"` で AWS の代わりの偽物を使い、`command = apply`（偽の provider なので何も作られない。plan だと arn などが「あとで決まる」になり中身が読めないため）で「作る設計図の中身」だけを確かめる。AWS には何もしない。確かめられないもの（`lifecycle` の `prevent_destroy`・`ignore_changes`・`depends_on`）は、設計図のファイルを読む検査（`grep` の script）で補う（表の「方法」の列）。本物の AWS での動きは 1-5。

作るもの：`infra/persist/`（バックアップ用と写真用の S3）、`infra/app/`（それ以外すべて）、`infra/.tflint.hcl`、`.gitignore` への追加、CI の `terraform test`。

## 1. 置き場所・秘密（台帳の事故を防ぐ）

| # | 場面 | 期待 | 方法 |
| --- | --- | --- | --- |
| T1 | `*.tfstate`・`*.tfstate.*`・`.terraform/`・`*.tfvars`（`*.tfvars.example` は除く）が Git に入りそうになる | `.gitignore` が止める（`git check-ignore` で 4 つとも ignored） | script |
| T2 | 設計図に秘密を書いてしまう | `.tf` に `jwt`・`secret` の値・パスワード・アクセスキー（`AKIA`）が書かれていない。SSM のパラメータを `resource` で作らない（D5）。例外は、秘密でない `String` の `edge_url`（CloudFront の URL。値はもともと CloudFront の資源として tfstate にある。2026-11-29、4-1 の R2・「CloudFront を通した見張り」）だけで、名前と型を検査が確かめる | script（grep） |
| T3 | 変数の既定値に、本物のメールアドレス・アカウント番号が入る | 既定値なし（必須の変数）にする。例は `terraform.tfvars.example` に | script |
| T4 | provider の場所を間違えて他のリージョンに作る | provider は `ap-southeast-2` の 1 つだけ。**us-east-1 の provider を作らない**（CloudFront は世界共通でリージョン指定なし） | test＋script |

## 2. persist（バックアップ用 S3。データが黙って消えない）

| # | 場面 | 期待 | 方法 |
| --- | --- | --- | --- |
| P1 | バケットの中身 | バージョン管理 `Enabled`。暗号化あり。公開ブロック 4 つとも true | test |
| P2 | 古い版の自動削除 | `noncurrent_version_expiration` が 14 日。**`expiration` ブロックは 1 つも書かない**（今の版を消さない。**削除マーカーも掃除しない**：古い版が消えたあとに削除マーカーまで消えると「消された」跡がなくなり、戻しが最初のデプロイと取り違える。PR⑩ レビュー #3 で変更）。分割アップロードのかけらは 7 日で消す | test＋script（バックアップ用での `expired_object_delete_marker` の禁止） |
| P3 | destroy | `prevent_destroy = true`（バケット本体と、バージョン管理の部品の 2 つ。PR⑩ レビュー #9） | script |
| P4 | 安全でない通信 | バケットポリシーが `aws:SecureTransport=false` を Deny | test |
| P5 | バケット名 | 変数で受ける（既定値なし）。**output で名前を出す**（app が同じ名前を `data` で探すため。名前は 1 か所の決め） | test |
| P6 | 作り直し・2 回 apply | バージョン管理を `Suspended` にする設定が入っていない・時刻や乱数を使わない（test＋script）。**「2 回目の plan が No changes」は偽の provider では確かめられない**ので、1-5 で `terraform plan` を 2 回動かして確かめる（infrastructure.md 3.1。PR⑩ レビュー #12 で、見かけ倒しだったテストの名前と文を直した） | test＋script＋1-5 |
| P7 | アプリの destroy と persist | persist の設計図が app の資源を参照しない（逆向きの依存なし） | script |

### 写真（3-5。2026-11-27）

決まりの本体は [infrastructure.md](infrastructure.md) の 3 節と [photo-design.md](photo-design.md) の 6 節。本物の AWS でしか分からないことは、infrastructure.md の 3.1 節の写真の行。

| # | 場面 | 期待 | 方法 |
| --- | --- | --- | --- |
| PH1 | 写真用バケットの中身 | 名前は変数（バックアップ用と別）。バージョン管理 `Enabled`・SSE-S3・公開ブロック 4 つ・output | test |
| PH2 | 消した写真の残し方 | 古い版は 7 日で消す（数で残さない）。今の版を日数で消さない。削除の印は片づける。分割アップロードのかけらは 7 日 | test |
| PH3 | app が写真用を探す | 変数の名前で `data` を引く | test |
| PH4 | 名前の取りちがえ | バックアップ用と同じ名前は plan で止まる | test |
| PH5 | EC2 の権限 | `photos/*` の Put・Delete と、`photos/*` の一覧だけ。Delete はほかに付かない | test |
| PH6 | CloudFront | `/photos/*` だけが S3（OAC）。GET・HEAD・HTTPS・安全のヘッダー・オリジンリクエストポリシーなし。ほかの道はアプリ | test |
| PH7 | バケットポリシー | この配信にだけ `photos/*` の GetObject。HTTP は断る。ほかの許可なし | test |
| PH8 | サーバーの設定 | unit に置き場の S3 の 2 つの環境変数。`COOKSHARE_PHOTO_DIR` は付けない | test |
| PH9 | test で見られないもの | 写真用の `prevent_destroy`（2 つ）・persist のポリシーはバックアップ用だけ・削除の印の片づけは写真用の 1 行だけ | script |
| PH10 | 写真用の名前に app 自身のバケット | プログラム用・ログ用の名前は plan で止まる（destroy で写真が消えるため） | test |
| PH11 | 写真用の名前の形 | 「.」は断る。persist でバックアップ用と同じ名前は plan で止まる | test |
| PH12 | バケットの役割の目印 | persist がタグを付け（persist のテストは P13）、app は役割のタグで探した中にないバケット（入れちがえ・タグなし）を plan で止める。決まりは infrastructure.md の 3.3 節の「バケットの役割の目印」 | test（本物の AWS では未確認） |

## 3. app：入口と通路（CloudFront・門番）

| # | 場面 | 期待 | 方法 |
| --- | --- | --- | --- |
| A1 | `/api/*` の `allowed_methods` | 7 つ全部（GET・HEAD・OPTIONS・PUT・POST・PATCH・DELETE）。`cached_methods` は GET・HEAD。**既定の 2 つだけにならない** | test |
| A2 | `/api/*` のキャッシュ | `CachingDisabled` ＋ `AllViewerExceptHostHeader`（`Authorization` が EC2 まで届く） | test |
| A3 | `/assets/*` | 長くキャッシュ（`CachingOptimized` 相当）。既定の振る舞いは `CachingDisabled`（最小 TTL 0。`index.html` が古いまま残らない） | test |
| A4 | HTTP でのアクセス | `viewer_protocol_policy = redirect-to-https`（3 つの振る舞いすべて） | test |
| A5 | 安全のヘッダー | `Managed-SecurityHeadersPolicy` を付ける | test |
| A6 | 独自ドメイン・証明書 | 作らない（既定のアドレス）。WAF・Lambda@Edge も作らない | test（資源の種類で数える） |
| A7 | VPC オリジン | EC2 を指す・ポート 8080・`http-only`（VPC の中の通路） | test |
| A8 | CloudFront のログ | ログ用 S3 へ。**14 日で自動削除**。ACL を有効（`BucketOwnerPreferred`）。`force_destroy = true`。SecureTransport を断る | test |
| A9 | 待ち時間 | `origin_read_timeout` の既定（30 秒）に任せたことを、設計書の「既定値に任せた所」に書いてある（アプリの時間切れ 30 秒との関係は 1-5 で確かめる） | 文書 |

## 4. app：サーバー（EC2・門番・IAM）

| # | 場面 | 期待 | 方法 |
| --- | --- | --- | --- |
| E1 | EC2 の型 | `t4g.micro`。`credit_specification.cpu_credits = "standard"` | test |
| E2 | メタデータ | `http_tokens = "required"`（IMDSv2）・`http_endpoint = "enabled"`・`http_put_response_hop_limit = 1`（書いて固定する。PR⑩ レビュー #8）。キーペアなし。公開 IP はある | test |
| E3 | ディスク | ルート gp3 8GB・暗号化 | test |
| E4 | AMI | ID で固定（変数で受ける。既定値なし。「最新」を引く `data "aws_ami"` を使わない）。`ignore_changes = [ami, user_data]` | test＋script |
| E5 | 門番（入る） | **CloudFront の VPC オリジン専用の門番からの TCP 8080 だけ**。`0.0.0.0/0` からの入るルールがない。22 を開けない | test |
| E6 | 門番（出る） | 443 だけ。**80・全開（`-1`）がない** | test |
| E7 | 作る順番 | VPC オリジン → 門番の ID を引く → EC2 側のルール。`depends_on` が入っている | script |
| E8 | IAM：SSM | `AmazonSSMManagedInstanceCore` を**使わない**。`ssm:UpdateInstanceInformation`・`ssmmessages:*`・`ec2messages:*` のみ | test |
| E9 | IAM：S3 | `programs/*` は `GetObject` だけ。`backups/*` は `GetObject`・`PutObject`。`ListBucket`・`ListBucketVersions` は `s3:prefix` の条件で絞る（バケットごとに分ける：バックアップ用は **`StringLikeIfExists`** で `backups/*`（`head-object` は `s3:prefix` を送らないので、`StringLike` だと 403 になり最初のバックアップが止まる）、プログラム用は **`StringLike`** で `programs/*`。どの文にも `ListBucketVersions` と条件がある）。バックアップ用バケットだけ `GetBucketVersioning`。**`GetObjectVersion`・`DeleteObject*`・`s3:*` がない** | test |
| E10 | IAM：SSM パラメータ | パラメータの権限は `/cookshare/jwt-secret` と、**PR⑪ で足した札 `/cookshare/active-instance`（E10b）**の `GetParameter`・`PutParameter` だけ。`DeleteParameter` なし。KMS の権限なし。リソースは名前までそのままの ARN（`*` なし）。jwt-secret の ARN が入っている（Statement は 1 つにまとめても分けてもよい。いまは jwt-secret と札で 2 つ） | test |
| E10b | IAM：動かす EC2 の札（PR⑪・[scenarios-restore.md](scenarios-restore.md) の 9 節） | `arn:aws:ssm:<地域>:<アカウント>:parameter/cookshare/active-instance`（名前までそのまま・`*` なし）に `GetParameter`・`PutParameter` の 2 つだけ（restore が書き、backup が読む）。`DeleteParameter` なし（上書きで書く。片づけ（infrastructure.md の 5.1）で手で消す）。ARN は jwt-secret と同じ書き方（名前は `main.tf` の local `active_param_name`） | test＋script |
| E11 | IAM：ログ | ロググループ `/cookshare/app` の ARN と、その `:*` つき（ログストリーム）の 2 つちょうどへの `CreateLogStream`・`PutLogEvents`・`DescribeLogStreams`（PR⑩ レビュー #14）。**`Resource: "*"`・FullAccess がない** | test |
| E12 | S3（プログラム用） | 暗号化・公開しない・SecureTransport を断る。`force_destroy = true`（片づけで消える）。分割アップロードのかけらを 7 日で消す（ログ用も。`expiration` は書かない。PR⑩ レビュー #8） | test |
| E13 | バックアップ用 S3 の探し方 | `data "aws_s3_bucket"` で名前を引く。**`resource "aws_s3_bucket"` が app にはバックアップ用として存在しない** | test＋script |

## 5. app：起動のしくみ（user_data と unit）

user_data は文字列なので、`test` では「書いてあるべき文」が入っているかを数える（`strcontains`）。順番は script で行番号を比べる。

| # | 場面 | 期待 |
| --- | --- | --- |
| U1 | `set -x` を使わない（秘密が出る） | user_data に `set -x` がない。`JWT_SECRET` の値が user_data にない（`/run/cookshare.env` に root が書く） |
| U2 | 順番 | ① sqlite3・CloudWatch エージェントを入れる ② エージェントを先に動かす ③ プログラムを S3 から取る ④ JWT_SECRET を用意 ⑤ unit を有効にする（行番号の順） |
| U3 | `cookshare-restore` | oneshot・**起動のたびに動く**・`TimeoutStartSec=17min`（PR⑪ で札の `put-parameter` と IMDS の `curl` を足し、15min から延ばした。見積もりは [scenarios-restore.md](scenarios-restore.md) の 8.1）・出力は journal（`StandardOutput` にファイルを使わない） |
| U4 | `cookshare` | `Requires`・`After=cookshare-restore`・**印の `ConditionPathExists`**・`ExecStartPre` で env を書く・`Restart=on-failure`・専用ユーザー・`StandardOutput=append:/var/log/cookshare/app.log`。**DB の `ConditionPathExists` は使わない**（DB がないと黙って起動しないので、U11 の確かめで失敗にして知らせる。PR⑩ レビュー #1 で変更） |
| U5 | `cookshare` の環境変数 | `AWS_DEFAULT_REGION=ap-southeast-2`・`COOKSHARE_DB=/var/lib/cookshare/cookshare.db`・`COOKSHARE_ADDR=:8080`。**`COOKSHARE_DEV_NO_WEB` がない**。`JWT_SECRET` が unit にない |
| U6 | バックアップの timer | 1 時間ごと・印が条件・`cookshare-backup` は `TimeoutStartSec=20min`・`Type=oneshot` |
| U7 | 場所の持ち主 | `/var/lib/cookshare`・`/var/log/cookshare` をサーバーのユーザーが書ける（root で作ったまま放置しない） |
| U8 | logrotate | 4 つのログ（app・restore・setup・backup）を回す（ディスクが満杯にならない）。**`app.log` だけ `copytruncate`**（systemd が追記で開いたまま）。ほかの 3 つは `create`（script が 1 行ごとに開き直すので、写して空にする間の行が消えない）。持ち主は書く人：restore・setup は root、backup はサーバーのユーザー（PR⑩ レビュー #11） |
| U9 | 送るログ | CloudWatch エージェントが **`app.log`・`restore.log`・`backup.log`・`setup.log` の 4 つ**を読む（backup.log がないと `backup ok` が届かずアラームが鳴り続ける。setup.log がないと最初の起動の失敗が届かない。PR⑩ レビュー #5）。ログのグループは `/cookshare/app`・30 日 |
| U10 | user_data の場所 | 最初の `aws` より前に `export AWS_DEFAULT_REGION=ap-southeast-2`（PR⑩ レビュー #10） |
| U11 | サーバー（と戻し）が起動を諦めた | `cookshare.service` と `cookshare-restore.service` に `OnFailure=cookshare-alert@%n.service`。知らせの unit（root・oneshot）が、日時で始まる `server failed: <unit>` の行を `restore.log` に書き、書けないときは journal（`logger`）にも出す。印があるのに DB がないときは、起動の前の確かめ（`cookshare-write-env`）が失敗にする（下の組み合わせ表。PR⑩ レビュー #1・ユーザー決定） |
| U12 | heredoc の区切り | user_data の heredoc は `<<'WORD'`（引用つき。unit・script の中の `$…` が user_data を流すときに展開されない。PR⑩ レビュー #13）。中の script は `scripts/test/tftpl-shellcheck.sh` で ShellCheck にかける（再レビュー #6） |
| U13 | 死活の見張り | `cookshare-health.timer`（1 分ごと）→ `cookshare-health.service`（root・oneshot・印があるときだけ）→ `curl --max-time 10` で `/api/healthz`。3 回続けて返らなければ（自動で動く設定のまま `inactive`・`deactivating` は 30 回）、日時で始まる `server failed: health check` を `restore.log` に（書けなければ `logger`）。下の見張りの状態表のとおり（PR⑩ 再レビュー #1 B・ユーザー決定） |
| U14 | 諦める条件の前提 | `StartLimitIntervalSec=10min`・`StartLimitBurst=5` は `[Unit]` に置く。1 周期（起動の前の確かめ 最大 25 秒＋`RestartSec=5s`＋落ちるまで）が 120 秒未満なら、10 分の間に 5 回で必ず諦めて failed（`OnFailure`）。120 秒以上動いてから落ちるのを繰り返すときは諦めない（その間は見張りが見る。healthz が返る時間があると 3 回続かないこともある＝下の表の最後の行）（再レビュー #1 A・#3） |

**サーバーの起動の組み合わせ表**（印 × DB × 戻しの成否 × サーバーの成否。PR⑩ レビュー #1）

| 印 | DB | 戻し（restore） | サーバー | 動き | 知らせ |
| --- | --- | --- | --- | --- | --- |
| なし | どちらでも | 失敗（`restore failed` を書いて終了コード 1。Result=`exit-code`） | 起動しない（`Requires` の失敗。サーバーは failed にならない） | 止まったまま | `restore failed`（M2）の 1 通だけ。戻しの unit の `OnFailure` も動くが、知らせの script が Result=`exit-code` を見て書かない（再レビュー #2 で直した。前の版は「二重には鳴らない」と書いていたが、戻しの `OnFailure` で 2 通目が出ていた） |
| なし | どちらでも | 時間切れ・シグナル・core-dump などで failed（Result が `exit-code` 以外） | 起動しない | 止まったまま | 戻しの unit の `OnFailure` → `server failed: cookshare-restore.service`（M5）。時間切れで systemd が TERM を送ったときは、restore.sh の後始末も `restore failed` を書くので 2 通になることがある（どちらが書けたか分からないため、両方を残す） |
| なし | どちらでも | 手作業の途中（4.4 で印を消した・timer を止めた） | 起動しない（印の `ConditionPathExists`。黙ってよい） | 人が作業中 | なし（人がその場にいる） |
| あり | なし | 成功（前の起動まで） | 起動の前の確かめが失敗 → 5 秒ごとに再起動 → 5 回で諦めて failed | 空の DB を作らない | `OnFailure` → `server failed: cookshare.service`（約 30 秒。M5）。見張りの印（notified）も置くので、見張りは 2 通目を書かない |
| あり | あり | 成功 | 起動する | 動く | なし |
| あり | あり | 成功 | 落ち続ける（実行ファイルの置きまちがい・SSM が読めない（20 秒で打ち切り）・DB が開けない） | 1 周期 120 秒未満なら 5 回で諦めて failed | `OnFailure` → `server failed`（M5）。見張りは書かない（notified） |

**見張り（cookshare-health）の状態表**（`systemctl is-active cookshare.service` × healthz × 数えた回数 × notified。再レビュー #1 B）

| サーバーの状態 | healthz | 動き | 知らせ |
| --- | --- | --- | --- |
| `inactive`・`deactivating` で、自動で動かない設定（`systemctl is-enabled` が `enabled` 以外＝人が `disable --now` で止めた） | 見ない | 数えた回数を 0 に戻す。notified は残す | なし（人の作業中） |
| `inactive`・`deactivating` で、自動で動く設定のまま（`enabled`。5.2 の一時的な `stop`・起動の順番待ち＝戻しの途中〔最長 17 分〕・戻しの一時的な失敗のあと `restart cookshare-restore` だけで動き出さなかった・5.2 で `start` を忘れた・`reset-failed` のあと） | 見ない（返らない扱い） | 回数 +1 | **30 回目**（30 分）で notified がなければ `server failed: health check`、notified を置く（2026-11-29、4-1 全体の見直しのインフラの M1。前は `inactive` を全部「人が止めた」と見なしたので、止まったまま 502 でもメールが 0 通だった。30 分は、5.2 の止める時間と戻しの時間切れ 17 分より長くした。確かめは `scripts/test/test_health.sh` の H1〜H6） |
| `active` | 返る（10 秒以内に 2xx） | 回数を 0・notified を消す | なし |
| `active` | 返らない（DB が詰まって 503・応答なし） | 回数 +1 | 3 回目で notified がなければ `server failed: health check`、notified を置く |
| `activating`（再起動待ち・起動の前の確かめ） | 見ない（返らない扱い） | 回数 +1 | 同上（諦める前の再起動の繰り返しも、3 分続けば知らせる） |
| `failed`（諦めた） | 見ない（返らない扱い） | 回数 +1 | `OnFailure` が notified を置いていれば書かない。置けていなければ（知らせの unit が動かなかった）3 回目で書く |
| 4 回目以降、まだ返らない | ― | 回数 +1（上限 1000） | 書かない（notified があるので毎分鳴らない） |
| 2 分動いて落ちる、をくり返す（諦めない周期） | 動いている間は返る | 返るたびに 0 に戻る | **知らせが出ないことがある**（アプリのログの再起動の行で見る。1-5 で見る） |

「止めた」と「落ちた」の区別は、`inactive` かどうかと、**自動で動く設定（`is-enabled`）かどうか**で決めた（手順の側で timer を止める案はとらない。2026-11-29 に `is-enabled` を足した＝4-1 全体の見直しのインフラの M1。ユーザーが PR のときに A/B の表で確認した＝A）。人が止める手順は `disable --now`（自動で動かない）なので、見張りの timer を止める手順を足さなくても鳴らない。止め忘れた timer が手作業のあとに残る心配もない。5.2 だけは一時的な `stop`（`enabled` のまま）なので、30 分より長く止めていると知らせが出る（手順の中で知らせが出ても、作業中の人には害がない）。落ちたときは `Restart=on-failure` で `activating` か、諦めて `failed` になる。戻しが一時的に失敗したあと `restart cookshare-restore` だけ打つと、サーバーは `Requires` の失敗で `inactive`（`enabled` のまま）に残る：前はこれを人の操作と見なして黙っていた（M1）。終了コード 0 で自分から止まった場合（だれかが TERM を送った）も、`enabled` のままなら 30 分で知らせる。

**CloudFront を通した見張り**（2026-11-29、4-1 全体の見直しのインフラの R2。この決まりの本体はここだけ）：上の見張りは EC2 の中から `127.0.0.1` を見るだけなので、CloudFront から EC2 までの道（VPC オリジン・セキュリティグループ・CloudFront そのもの）が壊れても知らせが出なかった。CloudFront のメトリクスのアラームは us-east-1 にしか作れない（このプロジェクトでは us-east-1 に置けるのは WAF と CloudWatch Logs だけ）ので、**同じ見張りが、自分の healthz が返った回にだけ、CloudFront の URL を通した `/api/healthz` も見る**（EC2 → インターネット → CloudFront → VPC オリジン → EC2 の道を丸ごと通る。`/api/*` はキャッシュしないので、毎回 EC2 まで届く）。URL は Terraform が SSM パラメータ `/cookshare/edge-url` に書き、見張りは毎回読む（起動の台本に URL を入れると、CloudFront と EC2 が互いを待つ輪になる。毎回読むのは、CloudFront を作り直して URL が変わっても古い URL を見続けないため）。SSM の読みと curl は、それぞれ 10 秒で打ち切る（見張りの unit の `TimeoutStartSec` 45 秒に、自分の healthz の 10 秒と合わせて収まる）。知らせは `edge failed: health check` の行（アラームは infrastructure.md の 3 節の「失敗の知らせ」の行）。

| 自分の healthz | URL（SSM） | CloudFront を通した healthz | 数えた回数（edge） | edge の notified | 動き | 知らせ |
| --- | --- | --- | --- | --- | --- | --- |
| 返らない・見ない（上の表のどの行も） | 読まない | 見ない | 変えない | 変えない | 上の表のとおり | 上の表のとおり（`server failed`。1 つの止まりで 2 通にしない） |
| 返る | 読める | 返る（10 秒以内に 2xx） | 0 に戻す | 消す | ― | なし |
| 返る | 読める | 返らない（道が壊れた・CloudFront の障害・時間切れ） | +1（上限 1000） | ― | 5 回目（5 分）で notified がなければ書いて、notified を置く | `edge failed: health check`（文は「CloudFront を通した /api/healthz が N 回続けて返りません」） |
| 返る | 読めない（SSM の失敗・時間切れ・空） | 見ない（返らない扱い） | +1 | ― | 同上 | 同上（文は「CloudFront の URL（SSM）を N 回続けて読めません」。最後の回の理由で書く） |
| 返る | どちらでも | 6 回目以降も返らない | +1 | ある | 書かない（毎分鳴らない） | なし |
| 人が止めた（`disable --now`）・印がない（戻しの途中・4.4） | 読まない | 見ない | 変えない | 変えない | 見張りが動かない・すぐ終わる | なし |

**知らせるまでの回数は、その EC2 で 1 回でも CloudFront を通して返ったかで変える**（2026-12-04、4-3 の 2 回目のデプロイで見つけた。上の表の「5 回目」は、1 回でも返ったあとの数）：

| その EC2 で（印 `eok`） | 知らせるまでの回数 | 理由 |
| --- | --- | --- |
| 1 回も返っていない（印がない） | **30 回（30 分）** | 最初の `terraform apply` では、EC2 が先に動き出し、CloudFront と SSM の URL はあとからできる。5 回だと、まだできていないだけなのに `edge failed` のメールが届く（うその知らせ。実際に 1 通届いた）。**測った時間**（2 回目のデプロイの `apply` の記録）：VPC オリジンができるまで 9 分 12 秒 ＋ ディストリビューションができるまで 3 分 23 秒 ＋ SSM の URL を書くまで 2 秒 ＝ 約 12 分 37 秒。30 回（30 分）は、その約 2.4 倍の余裕で、見張りの「enabled のまま止まっている」と同じ数 |
| 1 回でも返った（印がある） | 5 回（5 分） | 今までどおり。動いていた道が壊れたら、早く知らせる |

印 `eok` は、CloudFront を通した healthz が返った回に置き、消さない（自分の healthz が返らない間・人が止めた間も残る）。**置き場は `/var/lib/cookshare-health`（再起動で消えない所）**：`/run` に置くと、再起動のたびに印が消え、そのあとの道の止まりを 30 分たつまで知らせなくなる（2026-12-04 のレビューの推奨 2。ユーザーが PR のときに A/B の表で確認した＝A）。EC2 を作り直したときは、新しい EC2 に印がないので、1 回返るまで 30 回待つ（本当に道が壊れていても、30 分で知らせる）。

数えた回数と notified は、自分の healthz の分（`fails`・`notified`）とは別のファイル（`efails`・`enotified`）。どちらも `/run`（再起動で消える。再起動のあとは 0 から数え直す）。**回数・印を書けないとき**（円盤がいっぱい・読み取り専用）は、黙って続けず、journal に「見張りの…に書けません」の 1 行を残す（書けないと、知らせが遅れる・出ない・毎分くり返す。自分の healthz の分の `fails`・`notified` も同じ）。確かめは `scripts/test/test_health.sh` の HE1〜HE13（HE7〜HE12 が、上の「その EC2 で」の表と再起動・HE13 が書けないときの 5 つの書き先。SSM と curl は偽物）。**この 1 行は journal にだけ残り、メールにはならない**（journal は CloudWatch に送っていない。円盤がいっぱいのときは、知らせの行そのものもログに書けず journal に落ちるので、同じくメールにならない。前からの作りで、届け方は足さない＝ユーザーが PR のときに A/B の表で確認した）。**EC2 はそのままで CloudFront だけを作り直したとき**は、印があるので 5 回の決まりのままになり、新しい URL が開くまでに 5 分より長くかかると `edge failed` が 1 通届くことがある（作り終わって URL が開けば、次の見張りで自分で消える）。本物の CloudFront・SSM を通した確かめは、4-3 の 2 回目のデプロイで見た（30 回に直す前の版で、道が通ること・うその知らせが 1 通届くことまで）。**30 回に直したあとの版・印の置き場を変えた版は、3 回目のデプロイ（2026-12-06）で、本物の AWS で見た**：最初の `apply` の間（EC2 が動き出してから CloudFront ができるまで）に `edge failed` は出ず、CloudFront ができた直後の見張りで、印 `eok` が `/var/lib/cookshare-health` に付いた（測った時間：VPC オリジン 9 分 11 秒 ＋ ディストリビューション 3 分 12 秒 ＋ SSM の URL 2 秒 ＝ 約 12 分 25 秒。2 回目とほぼ同じ）。**本物の AWS で見ていないのは**：印が付いたあとに道が止まって 5 回で知らせること・EC2 の再起動のあとも印が残ること・書けないときの 1 行（どれも偽の SSM と curl のテスト HE7〜HE13 まで）。

印がないときに `ConditionPathExists` のまま（黙って起動しない）にしたのは、印がない理由が「戻しの失敗（もう知らせてある）」か「人の手作業」の 2 つだけだから。DB がないのは、どちらでもない異常なので、失敗にして知らせる。`AssertPathExists` は使わない：起動の求めが失敗になるだけで、unit は failed にならず `OnFailure` が動かない（と読める）ため、確かめを `ExecStartPre` に入れた。

## 6. app：見守り（アラーム）

| # | 場面 | 期待 | 方法 |
| --- | --- | --- | --- |
| M1 | バックアップが止まった | `backup ok` の数を数えるメトリクスフィルター。**3 時間 1 件もないとアラーム。データなし＝鳴らす**（`treat_missing_data = "breaching"`） | test |
| M2 | 戻しの失敗 | `restore failed` が 1 件でもあればアラーム。データなし＝鳴らさない（`notBreaching`）。1 分で鳴る | test |
| M3 | 知らせの先 | SNS → メール。メールアドレスは変数（既定値なし・Git に入れない）。確認メールの承認はユーザーが行う | test |
| M4 | ロググループ | EC2 より先に作る（`depends_on` または参照）。保存 30 日 | test＋script |
| M5 | サーバー（と戻し）が起動を諦めた・見張りが 3 回続けて healthz を取れなかった | `server failed`（`server failed: health check` も同じ言葉で数える）が 1 件でもあればアラーム（1 分・データなし＝鳴らさない・同じ SNS）。説明文に回復の手順の場所（infrastructure.md 5.4）（PR⑩ レビュー #1・#2） | test |
| M6 | バックアップの失敗の知らせ | `backup failed` の行を数え、2 時間に 1 件で鳴る | test |
| M7 | 写真が足りない知らせ | アプリの JSON の `msg` で数え、2 時間に 1 件で鳴る。文はサーバーと同じ | test（Go・Terraform） |
| M8 | 写真の掃除をやめた知らせ | アプリの JSON の `msg` で数え、1 件で鳴る。文はサーバーと同じ。サーバーを止めて打ち切った回は数えない | test（Go・Terraform） |
| M9 | 写真の孤児を消せなかった知らせ | アプリの JSON の `msg` で数え、1 件で鳴る。文はサーバーと同じ。サーバーを止めて打ち切った回は数えない（打ち切りより前の本物の失敗は数える） | test（Go・Terraform） |
| M10 | アラームを黙らせる行 | script の行を数える 4 つのフィルター（`backup ok`・`restore failed`・`server failed`・`backup failed`）は、どれも**行の頭が日時の行だけ**を数える（pattern は `%^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ ]* <言葉>%` の 1 つの正規表現。引用符つきの言葉と並べるとエラーになる）。アクセスログ（JSON）の path に `backup ok` と書かれても数えない。**2026-11-15 に本物の AWS で `aws logs test-metric-filter` を使い、script の行に合い、JSON・日時なし・行頭に空白の行に合わないことを確かめた**（最初の書き方は AWS に断られ、直した） | test＋1-5 |

## 7. 状態の組み合わせ表：apply・destroy・作り直し（checklist 3.）

| 操作 | persist | app | バックアップ用 S3 | 期待 |
| --- | --- | --- | --- | --- |
| 1 回目の apply | 先に作る | あとから | 空（版なし） | persist → app の順。app は S3 の名前が違えば **plan で止まる** |
| app だけ destroy | 残る | 消える | 残る（版も残る） | persist の台帳・S3 は変わらない。SSM の `/cookshare/jwt-secret` と札 `/cookshare/active-instance` は**残る**（5.1 の 5 で手で消す。札が残っていても、次の EC2 の restore が上書きするので害はない） |
| persist を destroy | 消そうとする | あり／なし | あり | **`prevent_destroy` で止まる**（app が生きていても死んでいても） |
| app を作り直し（EC2 だけ） | 変えない | **新しい EC2 が先にでき、古い EC2 があとで消える**（VPC オリジンの `create_before_destroy` が広がる。1-5 で分かった） | 残る | 古い EC2 の backup は、「動かす EC2 の札」（scenarios-restore.md の 9 節）で上げられない（新しい EC2 の restore が札を書いたあと） |
| AMI の ID を変数で変える | 変えない | **変数を変えても EC2 を作り直さない**（`ignore_changes`） | 残る | plan で変更 0 |
| plan だけ（2 回続けて） | 変更 0 | 変更 0 | 変わらない | 設計図が毎回ちがう値を出さない。**偽の provider では確かめられないので、1-5 で `terraform plan` が No changes になることを確かめる**（infrastructure.md 3.1。PR⑩ レビュー #12） |
| app の apply の途中で止まる | 変えない | 一部だけ作られた | 変わらない | 台帳に残るので、もう一度 apply できる（1-5 では、apply の途中で止まる場面は起きなかったので未確認。VPC オリジンの 409 のあと、もう一度 apply（`-replace`）で回復できたことは確認した） |
| 別の変更の apply に、思わぬ EC2 の作り直しが混ざる（`aws_instance.app must be replaced`） | 変えない | EC2 が消えて作り直される | 残る | **apply の前に plan で確かめる**。あれば、apply の前にすることは infrastructure.md の 5.4 のとおり（PR⑩ レビュー #6） |
| 最初の起動の準備（user_data）が止まった | 変えない | EC2 はあるがサーバーなし | 変わらない | `restore failed: setup:` で知らせる。原因を直して（プログラムを置くなど）から `terraform apply -replace=aws_instance.app`（データはまだない。infrastructure.md 5.4。PR⑩ レビュー #2） |
| `user_data.sh.tftpl`・`persist_bucket_name`・`persist_photo_bucket_name` を変える | 変えない | `ignore_changes` で EC2 は変わらない（unit は古いまま。IAM だけ変わる） | 残る | **5.3 で作り直す**（script だけなら 5.2 の 4。PR⑩ レビュー #7） |
| destroy が途中で止まる | 変えない | 一部だけ消えた | 残る | もう一度 `terraform destroy`。読み直しで止まるときは `terraform destroy -refresh=false`（infrastructure.md 5.1。PR⑩ レビュー #15） |

## 8. 手順 × 自動処理（checklist 3.）

| 手順 | 重なる自動処理 | どうなるか（設計での答え） |
| --- | --- | --- |
| app の apply で EC2 を作り直す | 古い EC2 の backup timer | 新しい EC2 が先にできる（`create_before_destroy` が VPC オリジン経由で広がる）。古い EC2 の backup は、札（scenarios-restore.md の 9 節）で上げない |
| 5.1 の片づけ（`disable --now cookshare` → 1 回取る → destroy） | 見張りの timer（1 分ごと） | サーバーは `inactive` で自動で動かない設定なので見張らない（鳴らない）。数えた回数は 0 に戻る |
| 5.2 の新しい版（stop → 1 回取る → プログラムを取る → start） | 見張りの timer | 止めている間は `inactive`（`enabled` のまま）で数えるが、30 分より短ければ知らせない（`start` を忘れて 30 分たつと知らせる。M1）。start のあと新しい版が落ち続けたら `activating` か `failed` になり、3 分で知らせる（または `OnFailure`）。`start` が「回数の上限」で断られたら `systemctl reset-failed cookshare` |
| 4.4 の手作業（サーバーと backup の timer を `disable --now` → 退避 → 印を消す → restore） | 見張りの timer | 印を消した間は見張りの service が動かない（`ConditionPathExists`）。サーバーも `inactive`。restore の失敗は M2 |
| 起動の直後（戻しの途中） | 見張りの timer | 印がない（最初の起動）なら見張りの service が動かない。印がある（2 回目からの起動）ときは、サーバーが戻しの終わりを待って `inactive`（`enabled` のまま）で数えるが、戻しの時間切れ 17 分は 30 分より短いので知らせない |
| app の destroy（5.1） | backup timer | 止める→1 回取る→destroy の順は手作業。Terraform は timer を止めない（文書に書いてある） |
| 5.3.2 の「やめて元に戻す」のあとの、新しい EC2 の再起動 | 起動のたびの戻し | 5.3.2 で `cookshare-restore` も切るので動かない（印がないまま動くと、札と鍵を取る） |
| 5.3.1 の引き継ぎ（apply が途中で止まり、古い EC2 が動いている。分け方は infrastructure.md の 5.3 の 3b の表） | backup timer・掃除・見張り・起動のたびの戻し・古い版の自動削除・アラーム | 表は infrastructure.md の 5.3.1 の「自動で動くもの」 |
| 4.7 の写真を戻す | 掃除・古い版の自動削除 | 先に正しい DB のサーバーを 1 台にする（DB が指していない写真は、次の掃除がすぐ消す）。消えてから 7 日まで |
| 4.4・5.3 の手順 | 写真の掃除 | 4.4 は戻しの 24 時間後から、古い版の DB にない写真を消す（4.4 の「写真への影響」）。5.3 は古い EC2 を止めて自動起動も切る |
| 手順の途中の EC2 の再起動（AWS の保守もふくむ） | 有効な unit が自動で動き出す | 止めたままにする所は `disable --now`。段ごとの状態とやめ方は infrastructure.md の 5.0 の表。表と本文の食いちがい・止まっているのに再起動で動き出す所・戻しきれない「戻す」は `scripts/check-runbook.mjs` が止める |
| CloudFront を作る | VPC オリジンの門番の作成 | 門番の ID を引くのは VPC オリジンのあと（E7） |
| app の destroy | VPC オリジンの門番の消去 | EC2 側のルールを先に消さないと VPC が消せないことがある（1-5 で確かめた：`terraform destroy` 1 回で通った。順番は `depends_on` で作る側から決まる） |

## 9. 作らない・やらないこと（要件定義書の「後回し」にも書く）

- 本物の AWS での確認は、1 回目のデプロイ（1-5。2026-11-15）・2 回目（2026-12-03〜04）・3 回目（2026-12-06）・4 回目（2026-12-07）に済ませた（結果は infrastructure.md の 3.1.1 と、9 節の 7・8・9）。
- Terraform の状態（tfstate）の置き場所を S3 にすること（手元のまま。SNS と同じ）。
- GitHub OIDC のロール（CI から apply）。
- us-east-1 の資源。

## 10. CI

`infra` job（PR⑨ で作成済み）に、`terraform test`（persist・app それぞれ）と `scripts/test/infra-static.sh` を足す。`-recursive` の fmt・validate・TFLint・Trivy は PR⑨ のとおり。Trivy の指摘は「わざと」の理由を書いて止める。**CI の最初の実行で落ちたものは、まれでも原因を調べて直す。**
