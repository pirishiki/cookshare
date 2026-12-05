# 場面の一覧：戻し・バックアップの script（PR⑨）

[infrastructure.md](infrastructure.md) の 4.1（取る）・4.2（戻す）・3.2 を、テストできる形にした一覧。**ここで決めた場面ごとに、落ちるテストを先に作る**（設計書だけを見た別の担当が書く）。この表は、ユーザーと合わせてから確定する。

作るもの：

| script | 役目 |
| --- | --- |
| `scripts/restore.sh` | 4.2 の「戻す」。`cookshare-restore.service`（起動のたびに動く oneshot）から呼ばれる |
| `scripts/backup.sh` | 4.1 の「取る」。timer から呼ばれる |

## 0. 決めたこと（レビューのとき見直せるように書く）

| # | 決めること | 決定（おすすめ） | 理由 |
| --- | --- | --- | --- |
| C1 | 戻したあとの「全員ログアウト」の SQL | **script の中で、一時ファイルに対して `UPDATE refresh_tokens SET revoked = 1`**。Go の側は変えない。**JWT_SECRET の作り直し（4.2 の 6）が、手元に残っているアクセストークンを全部使えなくする**ので、2 つで全員がログアウトされる | `refresh_tokens` は `token_hash`・`revoked` の列を持つ表（`backend/store.go`）。アクセストークンは署名だけで確かめるので、鍵を変えるのが確実 |
| C2 | 「アプリの表がそろっている」の中身 | 表 **8 つ**（`users`・`refresh_tokens`・`revoked_tokens`・`login_attempts`・`recipes`・`recipe_ingredients`・`recipe_steps`・`idempotency_keys`）が全部ある。**【8 節で変更】**script の「必須の表」（`REQUIRED_TABLES`）の名前が全部あるか、で見る（数の「ちょうど」では比べない）。あとから足す表は `ADDED_LATER_TABLES` に入れ、必須にしない（**2026-11-16 にアレンジの削除の記録 `deleted_recipes`、2026-11-19 に投稿の速さの上限の記録 `post_log` を足した**。第 3 段階 3-1 で `cooks`・`cook_keys`・`tips`・`write_log`、3-2 の PR ①（2026-11-21）で `tip_thanks`、PR ②（2026-11-22）で `revenge_links`、3-3 の ①（2026-11-24）で `wants`・`staples` を足した。必須は上の 8 つのまま、アプリの表は 18） | `backend/store.go` が作る表（`schema` と `migrate`）と同じ。増えたら script とテストも直す（テストで `store.go` の表の一覧と照らして、足し忘れを検知する。8.1 の C-2） |
| C3 | 設計書 4.2 の 3 にある「`user_version` が期待どおり」 | **確かめない（設計書から外す）** | アプリは `PRAGMA user_version` を使っておらず、いつも 0 で、確かめても何も守れない |
| C4 | テストの動かし方 | **偽の `aws` コマンド（PATH の先頭に置く）＋本物の `sqlite3`・`flock`** を、Linux（Docker か CI）で動かす。この PC には `sqlite3`・`flock` がないので、手元では Docker で動かす。見つからなければテストは「飛ばした」と出す（黙って通さない） | AWS には何も作らずに確かめられる。CI（ubuntu）でも同じものが動く |
| C5 | 秘密の扱い | JWT_SECRET の値は、ログ・標準出力・`aws` コマンドの引数に出さない（`file://` で渡す）。偽の `aws` は引数と標準入力を記録するので、テストで「出ていない」を確かめられる | ログは CloudWatch に送られる。引数は `ps` で見える |
| C6 | 止まったときの出し方 | 終了コードは 0 以外。`restore.log` には `restore failed: <理由>` を 1 行（アラームの数える行）。成功は `restore ok`（空の DB で始めるときは `restore ok (empty start)`）。バックアップの成功は `backup ok` | infrastructure.md の 3 節「失敗の知らせ」 |

## 1. 戻す（`restore.sh`）

偽の S3 の状態は、「版が無い」「版がある」「今の版が削除マーカー」「一覧が失敗する」などをテストごとに作る。

| # | 場面 | 期待 |
| --- | --- | --- |
| R1 | 印（`.restore-done`）がある | 何もしない。`aws` を 1 回も呼ばない。DB も印も変わらない。終了コード 0 |
| R2 | 印も DB もなく、版も削除マーカーも **1 つもない**（最初のデプロイ） | **【6 節で変更】** バケットのバージョン管理が有効（R20）のときだけ、**0 バイトの DB** を置き（持ち主・0600。サーバーが表を作る。サーバーの unit は DB があるときだけ起動する）、印を作って終わる。**【7 節で再変更】** JWT_SECRET も `put-parameter --overwrite` で作り直す（ちょうど 1 回・印より前。前の環境の鍵が SSM に残っていても、前のアクセストークンが使えないように）。`restore ok (empty start)`。pending（6 節）は最後に消える |
| R3 | 印も DB もなく、正常な版がある | DB が本物の場所に置かれ、中身（レシピ・利用者）がバックアップと同じ。持ち主＝サーバーのユーザー・権限 0600。古い `-wal`・`-shm` は残らない。`refresh_tokens` が全部 `revoked = 1`。`put-parameter --overwrite` が **ちょうど 1 回**。**最後に**印ができる。`restore ok` |
| R4a | 一覧が失敗する（権限がない） | 止まる。印なし・DB なし。`restore failed` の行。「ない」とは別の理由の文 |
| R4b | 一覧が失敗する（バケット名の間違い＝`NoSuchBucket`） | 同上（R4a と同じく止まる。空の DB で始めない） |
| R4c | 一覧が失敗する（通信エラー） | 同上 |
| R5 | 版や削除マーカーはあるが、今の版がない（削除マーカーが最新） | 止まる。印なし。空の DB で始めない。理由の文に「4.4 の手順」が出る |
| R6 | ダウンロードが途中で失敗する | 止まる。本物の DB の場所には何も置かない。印なし。一時ファイルが後に残らない |
| R7a | 取ってきたファイルが SQLite ではない（途中で切れている・文字化け） | 止まる。本物の DB の場所に置かない。印なし |
| R7b | `integrity_check` が `ok` でない | 止まる。同上 |
| R8 | `integrity_check` は `ok` だが、アプリの表が欠けている（空の SQLite など） | 止まる。同上（空の DB を本物にしない） |
| R9 | 印なし・DB あり・**`.restore-pending` あり**（名前の付けかえのあと、印の前に止まった跡。**【6 節で変更】pending がないときは R9c**） | ダウンロードしない。`refresh_tokens` の無効化と JWT_SECRET の作り直しをやり直し、印を作る。DB の中身（レシピ）は変わらない。**【8 節で変更】**pending の指紋が今の DB と同じときだけ。無効化は「書きかえず、全員ログアウト済みを確かめる」に変えた。`restore warning` の行を 1 行出す |
| R10 | R9 を 2 回続けて動かす | 2 回目も同じ結果（害がない）。2 回目は印があるので R1 になる |
| R11 | JWT_SECRET の作り直し（`put-parameter`）が失敗する | 止まる。**印を作らない**（サーバーが古い鍵のまま起動しないように）。`restore failed` |
| R12 | 名前を付けかえる直前に止められた（途中で強制終了） | 本物の DB の場所に何もない。印なし。次の起動で最初からやり直せて R3 と同じ結果になる |
| R13 | 前回の失敗で、`restore-tmp/` に古いファイルが残っている | 掃除してからやり直す。古い中身が本物にならない |
| R14 | 本物の場所に古い `cookshare.db-wal`・`-shm` だけが残っている（DB はない） | 消してから置く。R3 と同じ結果（古い WAL が新しい DB に混ざらない） |
| R15 | 秘密を出さない | R3 の動きで、JWT_SECRET の値が `restore.log`・標準出力・標準エラー・`aws` の引数のどこにも出ない |
| R16 | 必要な設定（バケット名・場所など）の環境変数が足りない | 何もせずに止まる（`aws` を呼ばない）。`restore failed` |
| R17 | `sqlite3` コマンドがない | 止まる。`restore failed`（黙って空の DB で始めない） |

## 2. 取る（`backup.sh`）

| # | 場面 | 期待 |
| --- | --- | --- |
| B1 | 印がない | 何も上げずに終わる（`aws` を呼ばない）。`backup ok` は書かない |
| B2 | 正常な DB（動いているサーバーが開いている・WAL あり） | 一時ファイルを作って `VACUUM INTO` → 確かめる → `backups/cookshare.db` に **1 回だけ** 上げる。上がった中身が元の DB と同じ。`backup ok` の行。一時ファイルが後に残らない。**本物の DB は変わらない** |
| B3 | 本物の DB が壊れている（`integrity_check` が `ok` でない） | 上げない。失敗の終了コード。`backup ok` は書かない。一時ファイルが残らない |
| B4 | アプリの表が欠けている（空の SQLite） | 上げない（良い版を空の DB で押し流さない）。B3 と同じ |
| B5 | 上げる（`aws s3 cp`）が失敗する | 失敗の終了コード。`backup ok` は書かない。一時ファイルが残らない |
| B6 | DB のファイルがない | 失敗の終了コード。上げない |
| B7 | 2 つ同時に動かす（`flock`） | **【6 節で変更】** 後から来たほうは、前のが終わるまで**待つ**（`flock -w`）。前のが終わったあとで**自分の写しを作って**上げる（2 回とも上がる。後の写しが後に上がる＝最後に上がった中身は、前のが上がったあとに DB に足した行を含む） |
| B8 | 前回の失敗で、`backup-tmp/` に古いファイルが残っている | 毎回ちがう名前なので影響しない。今回の分は成功し、今回の一時ファイルは消える |
| B9 | 秘密を出さない | `backup ok` の行・ログに、DB の中身（メール・パスワードのハッシュ）が出ない |

## 3. 両方に共通

| # | 場面 | 期待 |
| --- | --- | --- |
| S1 | ShellCheck | 2 つの script とも、指摘なしで通る（CI の必須チェックにも入れる） |
| S2 | script の途中のエラー | `set -euo pipefail` で、黙って先へ進まない |
| S3 | 表の一覧の食いちがい | script の表の一覧（必須 8 つ＋あとから足した表）が `backend/store.go` の `CREATE TABLE` の一覧と一致する（テストで照らす）。**【8 節で変更】**store.go の表が、script の `REQUIRED_TABLES` と `ADDED_LATER_TABLES` の、ちょうどどちらか 1 つに入っている（2 つの script で同じ）。Go の `TestScriptTableListsMatchStore` も、サーバーが実際に作る表と照らす |

## 4. 1-5（本物の EC2）で確かめること

ここでは偽の S3 で確かめきれないもの。動かして確かめるまでは「動く」と言わない（infrastructure.md の 3.1・8）。

- `s3:prefix` の条件が `list-object-versions` で効く（「ない」と「権限がない」が区別できる）
- `flock` 中に `systemctl start` を重ねたときの動き
- 実際の `PutParameter --overwrite` と `file://` での値の渡し方
- Amazon Linux 2023 に `sqlite3` が最初から入っているか
- **【9 節】**IMDSv2（`curl`・`--max-time 5`）で ID が取れる・札の `put-parameter --type String --overwrite` が、まだない札を作れる・`get-parameter` の「ない」が終了コード 254 と `ParameterNotFound` になる・作り直しで古い EC2 の backup が止まる（infrastructure.md の 3.1 の表）

## 5. script と偽の `aws` の約束（テストと実装がかみ合うように決める）

**環境変数**（テストは全部これで差しかえる。既定値は本番の値）：

| 名前 | 既定 | 使いみち |
| --- | --- | --- |
| `COOKSHARE_BACKUP_BUCKET` | なし（**必須**。なければ R16） | バックアップ用の S3 バケット名 |
| `COOKSHARE_BACKUP_KEY` | `backups/cookshare.db` | S3 のキー |
| `COOKSHARE_STATE_DIR` | `/var/lib/cookshare` | 印 `.restore-done`・`restore-tmp/`・`backup-tmp/` の親 |
| `COOKSHARE_DB` | `$COOKSHARE_STATE_DIR/cookshare.db` | 本物の DB |
| `COOKSHARE_SERVICE_USER` | `cookshare` | 戻した DB の持ち主（テストでは自分のユーザー名を入れる） |
| `COOKSHARE_SECRET_PARAM` | `/cookshare/jwt-secret` | SSM のパラメータ名 |
| `COOKSHARE_LOG` | `/var/log/cookshare/restore.log`（backup は `backup.log`） | script のログの出し先。標準出力にも同じ行を出す |
| `AWS_DEFAULT_REGION` | `ap-southeast-2` | 呼び出しにそのまま渡る |

**`aws` の呼び方**（script はこの形だけを使う。偽の `aws` はこの形に答える。`--query` は使わない）：

| 目的 | 呼び方 |
| --- | --- |
| 版を調べる | `aws s3api list-object-versions --bucket "$B" --prefix "$K" --output json`（実物の返事は、**何もないとき空の出力か `{}`** のこともある。どちらも「1 つもない」。`Versions`・`DeleteMarkers` の各要素の `Key` が `$K` と**完全に同じ**ものだけを数える。接頭辞が同じだけの別のキーは数えない＝R18。今の版＝`IsLatest` が true の `Versions` の要素） |
| ダウンロード | `aws s3 cp "s3://$B/$K" "$出力先"` |
| アップロード | `aws s3 cp "$元" "s3://$B/$K"` |
| 鍵の作り直し | `aws ssm put-parameter --name "$P" --type SecureString --overwrite --value "file://$ファイル"`（ファイルは権限 0600 で作り、使い終わったら消す） |

JSON は、`sqlite3` の JSON 関数（`json_each` など）で読む（`jq` や Python を前提にしない）。

**ほかの約束**：印は `$COOKSHARE_STATE_DIR/.restore-done`。一時の置き場は `restore-tmp/`・`backup-tmp/`（`/tmp` は使わない）。終了コードは、成功と「印があって何もしない」と「印がなくて何も上げない（B1）」が 0、止まる・失敗が 1 以上。

追加の場面：

| # | 場面 | 期待 |
| --- | --- | --- |
| R18 | 接頭辞が同じだけの別のキー（`backups/cookshare.db.old`）だけがある | 自分のキーの版は 1 つもないので、R2 と同じ（最初のデプロイ） |
| R19 | 一覧の返事が空の出力のとき・`{}` のとき | どちらも R2 と同じ。壊れた JSON（読めない文字列）のときは**止まる**（「ない」と混ぜない） |

### 5.1 テストを書いたときに出たあいまいな点の決め（2026-11-13）

| # | 決め |
| --- | --- |
| A1 | `flock` の鍵ファイルは `$COOKSHARE_STATE_DIR/.backup.lock`（非 root の CI でも書ける場所）。restore と backup は別々に動くので、restore 用に `.restore.lock` も同じ場所に置いて、restore の 2 つ同時も防ぐ |
| A2 | ログの行は、前に時刻が付いてもよい（`restore failed`・`restore ok`・`backup ok` の文字が行に含まれればよい）。失敗の行は `restore.log` にちょうど 1 行で、標準出力か標準エラーにも出す。成功の行は標準出力にも出す |
| A3 | ログのディレクトリは、script が作らない（unit 側が用意する）。なければ標準出力・標準エラーだけに出して、失敗の理由を隠さない |
| A4 | 「S3 の版がある・今の版がない」と「読めない」の文面は決めない（テストは見ない）。どちらも `restore failed` の行が 1 行で、ダウンロードも `put-parameter` もしない |
| A5 | R12 は、ダウンロード直後（確かめる・名前を付けかえる前）の強制終了で確かめる |
| A6 | R15（鍵は毎回ちがう）・B6（本物の場所に空の DB を作らない）は、仕様に足す |

## 6. Opus の最初のレビュー（2026-11-13）で直すこと

レビューの指摘（review-findings/cookshare.md の PR⑨）を、場面と約束に直したもの。**上の表のうち【6 節で変更】とあるものは、この節が正。**

### 6.1 約束の追加・変更

| 内容 | 決め |
| --- | --- |
| `.restore-pending` | `$COOKSHARE_STATE_DIR/.restore-pending`。restore が DB を置く**前**に作り（中身は空。作ったあと `sync`）、**印を作ったあと**に消す。「やり直し（R9）」は pending があるときだけ |
| 印なし・DB あり・pending なし（R9c） | **止まる**（`restore failed`）。ダウンロードも `put-parameter` もしない。DB は変えない。理由の文に「DB（と `-wal`・`-shm`）を退避してから」と出す（4.4）。手作業で同じ状態を作ったときに、「戻した」と黙って言わないため |
| ロック | restore は `.restore.lock` と `.backup.lock` の**両方**を取って動く（backup が動いている間は待つ）。backup はロックを取った**あと**に印を見直す（待っている間に印が消えたら、何も上げない） |
| fsync | 名前の付けかえの前に一時ファイルを、後に STATE_DIR を、印を作ったあとに STATE_DIR を `sync` する（テストでは観察できない。実装の約束） |
| aws の呼び出しの追加 | ① `aws s3api get-bucket-versioning --bucket "$B" --output json`（empty start の前だけ。`{"Status":"Enabled"}` のときだけ許す。`{}`・空の出力・`Suspended`・失敗は止まる）② `aws s3api head-object --bucket "$B" --key "$K" --output json`（backup の上げる前。返事は `{"Metadata":{"users":"3","snapshot-at":"…"}}`。見つからない＝標準エラーに `404` と `Not Found` を含み終了コード 254 → 前回なし。それ以外の失敗は backup が止まる）③ アップロードに `--metadata snapshot-at=<写した UTC 時刻 ISO 8601>,users=<利用者の数>` を付ける。④ すべての `aws` は `timeout` で包む（観察できない） |
| 利用者の数の比べ方（B12） | 今の写しの `SELECT COUNT(*) FROM users` が、前回のメタデータの `users` より**少なければ上げずに止まる**。前回が 404・メタデータに `users` がないときは比べない。**同じか多ければ上げる** |
| 空きの確かめ（B14） | 写す前に `df -Pk "$STATE_DIR"` の空きが、本物の DB の大きさ×1.2 以上なければ `backup failed`（写さない・上げない）。テストは偽の `df` を PATH の先頭に置く |
| sqlite3 の呼び出し | すべて `-init /dev/null` を付ける（`~/.sqliterc` で出力が変わらないように）。backup は本物の DB を `-readonly` で開く |
| ログ | ファイルに書けないとき（権限・ディスク満杯）も、`restore failed`／`backup failed` は標準エラーに出し、`logger -t cookshare-restore`（backup は `cookshare-backup`）にも出す（`logger` があるとき）。aws が失敗した理由は、標準エラーの**先頭 1 行**を `restore failed: …` に足す |
| STATE_DIR | なければ restore が作る。持ち主 `$COOKSHARE_SERVICE_USER`・0755 は、**すでにあるときも**かける（7.1 の R30。root で作られたまま残っていると、サーバーや backup が書けない）。DB と一緒に `-wal`・`-shm` があれば、それにも持ち主・権限（0600）をかける |

### 6.2 追加・変更する場面

| # | 場面 | 期待 |
| --- | --- | --- |
| R9c | 印なし・DB あり・pending なし | 上の表のとおり止まる。`aws` を 1 回も呼ばない。DB・`-wal` は変わらない |
| R9d | 印なし・DB あり（0 バイト・壊れている）・**pending あり** | 自分の置いた途中のものなので、**ダウンロードからやり直し**、R3 と同じ結果になる（pending は最後に消える） |
| R3・R9・R10・R12 の確かめの追加 | 成功したあと pending が**ない**。R12（ダウンロード直後に強制終了）のあとは、DB の名前に何もない（印なし・pending なしでもよい）。R9 の準備では pending を作っておく。R9b（`put-parameter` の中で強制終了）のあとは pending が**ある** | |
| R20 | empty start の前の `get-bucket-versioning` が `{}`・空・`Suspended`・失敗 | 止まる。DB も印も作らない。`restore failed`。`Enabled` のときだけ R2 になる |
| R21 | 別のプロセスが `.backup.lock` を持っている間に restore を動かす | restore は待つ（その間 `aws` を呼ばない・DB を置かない）。ロックが離れたら進んで R3 と同じ結果になる |
| R22 | STATE_DIR がまだない | restore が作る。持ち主が `$COOKSHARE_SERVICE_USER`。R2 または R3 の結果になる |
| R23 | R9（pending あり・再開）のとき、`-wal`・`-shm` が別の持ち主で残っている（root で動かすテストのときだけ。root でなければ SKIP） | 持ち主が `$COOKSHARE_SERVICE_USER`・権限 0600 になる |
| R24 | ログのファイルに書けない（ディレクトリがない・書けない）まま、止まる場面（R4a など） | 標準エラーに `restore failed` が出る。偽の `logger` に同じ行が渡る |
| R25 | 一覧・ダウンロード・`put-parameter` の失敗（標準エラーに固有の一文を出す） | `restore failed` の行に、その一文が含まれる |
| R26 | `HOME` に `.sqliterc`（`.headers on`・`.mode box` など）がある | R3 と同じ結果（出力の形に影響されない） |
| B7 | 上の表のとおり（待つ・2 回上がる・後の写しが後に上がる） | 1 つ目をアップロードの直前で止めておく → DB に行を足す → 2 つ目を動かす（待つ）→ 1 つ目を進める → 最後に上がった中身に、その行がある。2 つ目の `snapshot-at` は 1 つ目より後 |
| B2 の追加 | アップロードに `--metadata snapshot-at=…,users=<数>` が付く | 数が DB の利用者の数と同じ。時刻が ISO 8601 の UTC |
| B10 | 前回なし（`head-object` が 404） | 上げる（最初のバックアップ） |
| B11 | `head-object` が 404 以外で失敗（権限・通信） | 上げない。`backup failed`。`backup ok` なし |
| B12 | 前回 `users=3`・今の DB は 0 件／2 件／3 件／4 件 | 0・2 件は上げずに止まる（`backup failed`）。3・4 件は上がる。前回のメタデータに `users` がないときは、0 件でも上がる（比べない） |
| B13 | 印があるが DB が空の SQLite（アプリの表が全部ある）で、前回 `users=3` | B12 により止まる（空の DB が良い版を押し流さない） |
| B14 | 偽の `df` が空き不足を返す | 写さない・上げない。`backup failed` |
| B15 | backup がロック待ちの間に印が消される | 何も上げない。`backup ok` なし |
| B16 | `HOME` に `.sqliterc` がある | B2 と同じ結果 |
| B17 | アップロードの失敗（標準エラーに固有の一文） | `backup failed` の行にその一文が含まれる |
| B6 の追加 | DB のファイルがない | 本物の場所に空のファイルも作らない（`-readonly`） |

### 6.3 unit・Terraform の側で決めること（このリポジトリの script では直せない。infrastructure.md に書いた）

- `cookshare.service` は、印**と DB のファイル**があるときだけ起動する。empty start では restore が 0 バイトの DB を置く（R2）。**【PR⑩ のレビューで変更】**印は `ConditionPathExists`、DB は起動の前の確かめ（`ExecStartPre`）で失敗にして `OnFailure` で `server failed` を知らせる（黙って起動しない形をやめた。[scenarios-terraform.md](scenarios-terraform.md) の U11）。
- `/run/cookshare.env`（新しい JWT_SECRET）は、`cookshare.service` の `ExecStartPre`（`After=cookshare-restore`）で書く。1-5 で「戻す前に取ったアクセストークンが 401 になる」を確かめる。
- `cookshare-restore`・`cookshare-backup` の `StandardOutput`／`StandardError` は journal にする（同じログのファイルに append しない。script が自分で書くので、二重に出る）。`TimeoutStartSec` を付ける（restore 17 分（**9 節の札で 15 分から延ばした**）・backup 20 分。ロックを待つ上限（既定 300 秒。restore は 2 つのロックで**合わせて** 300 秒＝8.1）＋ `aws` 1 回ごとの上限（`timeout -k` の 10 秒つき）の合計 ＋ IMDS の `curl` ＋ 余裕 60 秒より長く。式は 8.1）。
- IAM に `s3:GetBucketVersioning`（バックアップ用バケット）を足す。`head-object` は、存在しないキーを 404 にするために `s3:ListBucket` も要る（1-5 で確かめる）。

### 6.4 状態の組み合わせ表（restore。印 M・DB D・pending P）

「書かない行は、黙って別の意味で動く」ので、全部の組み合わせを書く。**合図の意味**：M＝この EC2 の DB は確かめ済みで、サーバーを動かしてよい／P＝いま restore が DB を置こうとしている（置く前に作り、印のあとに消す）。

| M | D（本物の場所の DB） | P | 動き | 場面 |
| --- | --- | --- | --- | --- |
| あり | どちらでも | なし | 何もしない（`aws` を呼ばない） | R1 |
| あり | どちらでも | **あり**（印のあと・消す前に止まった跡） | **P だけを消して**、何もしない（残すと、4.4 で印だけを消したときに「途中の跡」と誤認する） | **R27** |
| なし | なし（`-wal`・`-shm` だけある場合も） | なし | 通常の戻し（S3 を調べる）。古い `-wal`・`-shm` は消す | R2・R3・R14 |
| なし | なし | あり（P を作ったあと・置く前に止まった跡） | 通常の戻し（P はもう一度作る） | **R28** |
| なし | あり（確かめて OK） | あり | 全員ログアウトと鍵の作り直しをやり直して、印を作る。ダウンロードしない。**【8 節で変更】**pending の指紋（sha256）が今の DB と同じときだけ。DB は書きかえず確かめるだけ・警告の行を 1 行 | R9・R10 |
| なし | あり（空・壊れ・途中） | あり | ダウンロードからやり直す（自分が置いたものなので捨てる）。**【8 節で変更】**指紋が同じときだけ | R9d |
| なし | あり | あり・**指紋がちがう**（8 節で追加） | **止まる**（置いたあとにサーバーが書いた・手で置いた DB。DB も pending も変えない） | **R35** |
| なし | あり | **なし** | **止まる**（自分が置いたものではない。DB は変えない） | R9c |

backup は、M なし → 何も上げない（B1）。M あり・D なし → 失敗（B6。空のファイルも作らない）。M あり・D 空 → 前回との件数で止まる（B12・B13）。**ロック**：restore は両方、backup は自分のロックを待って取り、取ったあとで M を見直す（B15）。

追加の場面：

| # | 場面 | 期待 |
| --- | --- | --- |
| R27 | M あり・P あり（印のあとに消す前に止まった跡） | `aws` を呼ばない。P が消える。DB・印は変わらない |
| R28 | M なし・D なし・P あり | R3 と同じ結果（成功したあと P がない） |

### 6.5 実装で決まったこと（2026-11-13・実装担当の報告から）

| 内容 | 決め |
| --- | --- |
| 環境変数の追加（5 節の表の続き） | `COOKSHARE_LOCK_WAIT`（ロックを待つ上限。既定 300 秒。レビューで 600 から短くした）、`COOKSHARE_AWS_TIMEOUT`（`aws` 1 回の上限。既定 60 秒）、`COOKSHARE_AWS_COPY_TIMEOUT`（`aws s3 cp` の上限。既定 300 秒）。**【2026-12-04 に追加】**`COOKSHARE_UPTIME_FILE`（restore だけ。起動してからの時間を読むファイル。既定 `/proc/uptime`。**本番では設定しない**。テストが、読めない・形がちがう場面を作るために差しかえる＝R31e） |
| logger | ログのファイルに書けなかったときの失敗の行だけ出す（書けるときに出すと、journal と二重になるため） |
| 空きの確かめ | 「DB の大きさ」は、DB 本体に `-wal` の大きさを足したもの（WAL の中の行も写しに入るので、安全側。B22）。**【8 節で変更】**空き（KB）≧ 大きさ×12÷10240 の切り上げ、の整数計算（空き×10240 の形は、15 桁の空きで 64 ビットからあふれるため） |
| 前回の `users` が数字でない | 比べずに通さず、backup を止める（安全の確認が黙って外れないように） |
| head-object の 404 判定 | 終了コード 254 かつ標準エラーに `404` と `Not Found` の両方 |
| ロックの持ち主 | restore は `.backup.lock`・`.restore.lock` の持ち主をサーバーのユーザーにし、0600 にする（root のままだと、サーバーのユーザーで動く backup が開けない） |
| restore-tmp の掃除 | ロックを取ったあとだけ（取る前に消すと、動いている別の restore の作業場を消すため） |
| 手元でテストできないもの | `sync`・`timeout` は、テストでは観察できない（実装の約束）。1-5 の本物の EC2 で確かめる |

## 7. 差分の再レビュー（2026-11-13・Sonnet）で直すこと

指摘 8 件（review-findings/cookshare.md の PR⑨ の節に追記）。**この節が正（R2 は上の表を上書きする）。**

### 7.1 約束の変更・追加

| 内容 | 決め |
| --- | --- |
| ロックを待つ上限の既定 | **300 秒**（600 から短くした）。unit の `TimeoutStartSec`（8 節の時点では restore 15 分・backup 20 分。**9 節で restore は 17 分に延ばした。いまは 17 分**）より**短く**する（待ちの途中で systemd に殺されると、失敗の行が出ない）。**【8 節で変更】**restore は 2 つのロックで 300 秒を**分け合う**（前は別々に 300 秒ずつ待ち、最長が約 1020 秒で 15 分を超ええた）。見積もりの式は 8.1 |
| 取ってきた DB の journal_mode | `PRAGMA journal_mode = DELETE` の結果が `delete` でなければ止まる。`restore-tmp` に `-wal` が残っていたら止まる（全員ログアウトの更新が `-wal` の中だけに残り、置いた DB に入らないのを防ぐ） |
| 置いたあとの確かめ | 名前を付けかえたあと、**本物の場所の DB** に「全員ログアウト済み」の確かめ（`revoked` が 1 でない行が 0 件）をもう一度かける。再開（R9）の経路も同じ。empty start（0 バイト）は対象外 |
| STATE_DIR がすでにある | 持ち主・権限（`$COOKSHARE_SERVICE_USER`・0755）を、**あるときも**かける |
| empty start | **JWT_SECRET も作り直す**（`put-parameter --overwrite`。前の環境の鍵が SSM に残っていても、前のアクセストークンが使えないように）。印より**前**に 1 回 |
| `restore ok` のあとの後始末 | 印を作ったあとの pending の削除に失敗しても、`restore ok` のままにして `restore failed` を出さない（警告の行だけ。次の起動で R27 が消す）。終了コード 0 |
| 数字の確かめ | 桁数の上限は 15 桁（それ以上は数字として扱わず、止まる。桁あふれで比べが黙って外れないように） |

### 7.2 追加・変更する場面

| # | 場面 | 期待 |
| --- | --- | --- |
| R2 の変更 | empty start（versioning Enabled・版なし） | 0 バイトの DB・印のほかに、**`put-parameter --overwrite` がちょうど 1 回**（印より前）。値は引数・ログに出ない |
| R29 | 取ってきた DB の `journal_mode` の切りかえが効かない（偽の `sqlite3` が `journal_mode` だけ失敗／`wal` を返す） | 止まる（`restore failed`）。印も DB も作らない |
| R30 | STATE_DIR がすでにあり、持ち主が root（root で動かすテストのときだけ。root でなければ SKIP） | 持ち主が `$COOKSHARE_SERVICE_USER`・0755 になる |
| R31 | `COOKSHARE_LOCK_WAIT=1` で、別のプロセスが鍵を持ったまま | 1 秒ほどで止まる（`restore failed`・終了コード 1・`aws` を呼ばない・DB を置かない）。ロックを取れずに続行しない |
| R32 | `COOKSHARE_AWS_TIMEOUT=1` で、偽の `aws`（一覧）が止まったまま | 止まる（`restore failed`）。印も DB もなし。終了コード 1 |
| R33 | 印を作ったあとの pending の削除が失敗する（`.restore-pending` を消せない状態） | `restore ok` が出る。`restore failed` は出ない。終了コード 0。印はある |
| R34 | 置いたあとの DB に `revoked` が 1 でない行がある（偽の `sqlite3` が UPDATE を黙って捨てる） | 止まる。印を作らない |
| B18 | 前回のメタデータの `users` が 20 桁の数字 | 止まる（`backup failed`）。上げない |
| B19 | `COOKSHARE_LOCK_WAIT=1` で、別のプロセスが鍵を持ったまま | 1 秒ほどで止まる（`backup failed`・上げない・DB を触らない）。`backup ok` なし |

### 7.3 手順 × 自動処理の表（4.4 の「最新の版を選び直す」手順。チェックリストの新しい決まり）

| 手順 | 同時に動きうる自動処理 | 重なったとき | 直し |
| --- | --- | --- | --- |
| ① timer を止める前に `copy-object`（旧い順序） | 毎時の backup | 手元の悪い DB が最新の版として上がり、選んだ版が押し流される | **順序を変える**：先に timer と server を止め、`cookshare-backup` が inactive になるのを待つ（4.4 の 1） |
| ② 退避する前に印だけ消して restore | なし（restore 単独） | 「印なし・DB あり・pending なし」で止まる（R9c）。pending が残っていれば、DB が良ければ「再開」に落ちて選んだ版が戻らない | 退避と **pending の削除**を手順に書いた（4.4 の 4） |
| ③ restore の最中 | 毎時の backup の起動 | backup はロックを待つ（restore が両方のロックを持つ）。待ったあと印を見直す（B15） | script で対応済み |
| ④ 5.1 の「止めてから 1 回取る」 | 走っている backup | `systemctl start` が走っている unit に合流するだけ | 「inactive を待つ」を手順に書いた・`snapshot-at` で確かめる（5.1・5.2。時刻は秒までなので、止めて時刻を控えたら 1 秒以上あけてから取る＝infrastructure.md の 5.1 の 2。2026-12-06） |

### 7.4 実装・テストで決めたこと（2026-11-13）

| 内容 | 決め |
| --- | --- |
| journal_mode と全員ログアウトの順 | 取ってきた DB は、先に `PRAGMA journal_mode = DELETE`（結果が `delete`・`-wal` なしを確かめる）→ そのあとで `UPDATE refresh_tokens`（更新のあとも `-wal` なしを確かめる）の順。WAL のまま更新すると、更新が `-wal` の中だけに残る |
| 置いたあとの確かめ | 読むだけの `SELECT count(*) … WHERE revoked <> 1` を、本物の場所の DB に別の接続でかける。**【8 節で変更】**再開（R9）の経路は、本物の場所の DB を**書きかえず**（書くと pending の指紋とずれる）、読むだけの確かめを 1 回かける（置く前に全員ログアウト済みを確かめた DB なので、更新は要らない） |
| 印のあとの pending の削除失敗 | 通常の戻し（`make_marker`）だけでなく、印がある起動（R27 の経路）で pending を消せないときも、警告の行（`restore warning:`）だけで終了コード 0。失敗にすると oneshot が失敗し、`cookshare.service` も起動しなくなるため（同じ形） |
| empty start の順 | `rotate_secret`（put-parameter）→ 0 バイトの DB を置く → 印。鍵の作り直しが失敗したら、DB も印も置かずに止まる |
| 15 桁の数字 | `^[0-9]{1,15}$`。先頭が 0 の数字（`08` など）は 10 進数で比べる（`10#`）。前回の `users` が 16 桁以上なら `backup failed` |
| テストの道具 | 偽の `sqlite3`（`FAKE_SQLITE_MODE`）・偽の `rm`（`FAKE_RM_FAIL_PENDING`）は、使うテストだけが PATH の先頭に置く。R34 の「更新が失われた」は、本物の場所の DB に触る呼び出しの前に `revoked` を 0 に戻して再現する |

### 7.5 ログの行の一覧（C6 の続き。実装で決まった文言）

| 行（含まれる文字） | いつ | 数える側 |
| --- | --- | --- |
| `restore ok` | 戻した・（pending を消す警告つきでも）成功 | — |
| `restore ok (empty start)` | 最初のデプロイで、0 バイトの DB を置いた | — |
| `restore ok (resumed after interruption)` | 途中で止まった跡（pending あり）の続きをやり直した | — |
| `restore failed: <理由>` | 止まった（1 回の実行で 1 行） | **すぐ鳴るアラーム** |
| `backup ok` | 上げられた | 3 時間 1 件もなければ鳴るアラーム |
| `backup skipped` | 印がない・（ロックを待っている間に）印が消えた。上げていない | 数えない（`backup ok` が出ないので、続けばアラーム） |
| `backup failed: <理由>` | 上げずに失敗した | **数える**（`cookshare-backup-failed`。2026-11-27 に足した。`backup ok` が 3 時間出ないアラームも鳴る。決まりは infrastructure.md の 3 節の「失敗の知らせ」の行） |
| `restore warning: …` | 印のあとの pending を消せなかった（R33・R39）／**【8 節】**途中の戻しを再開した（4.4 の手作業のあとなら退避したか確かめる） | 数えない（人が見る） |

## 8. Sonnet の再々確認（2026-11-14）の積み残しの直し

指摘は review-findings/cookshare.md の PR⑨ の節（回 12）。**この節が正（上の表の【8 節で変更】を上書きする）。**

### 8.1 決めたこと

| # | 内容 | 決め |
| --- | --- | --- |
| N-1 | restore のロック待ちの合計 | 2 つのロック（`.restore.lock` → `.backup.lock`）で、**締切を共有する**（始める前に「今＋`COOKSHARE_LOCK_WAIT`」をミリ秒で決め、1 つ目で使った時間を引いた残りで 2 つ目を待つ。残りが 0 なら待たずに 1 回だけ試す）。**「今」は、壁の時計（`date`）ではなく、起動してからの時間（`/proc/uptime`。1/100 秒きざみ）で測る（2026-12-04 に変更。この決まりの本体はここだけ）**：壁の時計は、EC2 の起動の直後などに合わせ直されて飛ぶことがあり、待っている途中で戻ると締切を超えて待ち（`TimeoutStartSec` に当たると、失敗の行を出せずに止められる）、進むと早く諦める。起動してからの時間が読めない・形（「秒.2 桁」。秒は 1〜12 桁）がちがうときは、鍵を取る前に止まる（`restore failed`。黙って壁の時計に切りかえない）。backup はロックが 1 つで、待つ秒数を `flock -w` にそのまま渡すだけ（自分で「今」を読まない）なので、変えていない。見積もりの式：**ロック待ちの合計（300）＋ Σ（aws 1 回ごとの上限＋`timeout -k` の 10 秒）＋ 余裕 60 秒 ≦ `TimeoutStartSec`**。aws の回数は script の中の `run_aws` の行を全部数える（どの経路も一部しか通らないので、上から押さえた値）。restore は 300＋3×(60＋10)＋1×(300＋10)＝820 秒（＋60 ≦ 900）、backup は 300＋1×(60＋10)＋1×(300＋10)＝680 秒（＋60 ≦ 1200。backup のロックは 1 つ）。**【9 節（札）で変更・2026-11-15】**札の `put-parameter`（restore）・`get-parameter`（backup）が `run_aws` に 1 回ずつ増え、IMDS の `curl`（`--max-time 5` を 2 回＝10 秒。`run_aws` ではないので R31b は数えない。式には足す）も増えた。restore は 300＋4×(60＋10)＋1×(300＋10)＋34（IMDS の curl 2 回。再レビューで `--retry 2 --retry-delay 1` を足して 10→34 秒）＝924 秒で、＋60 が 15 分（900）を超えるので、**`TimeoutStartSec` を 17 分（1020）に延ばした**（984 ≦ 1020）。`COOKSHARE_LOCK_WAIT` の既定（300）は変えない。backup は 300＋2×(60＋10)＋1×(300＋10)＋10＝760 秒（＋60 ≦ 1200。変えない）。R31b が script と `infra/app/user_data.sh.tftpl` の値から計算して確かめる（unit が `COOKSHARE_LOCK_WAIT`・`AWS_*` を上書きしたら、R31b が落ちて計算の直しを求める） |
| N-2 | 守られていなかった所 | 下の 8.3 のテストを足し、1 か所ずつ壊して落ちることを確かめた |
| N-3 | CI で root が要るテストが SKIP | CI の `scripts-test` を **root で動かす**（`sudo env COOKSHARE_TEST_REQUIRE_NO_SKIP=1 GITHUB_ACTIONS=true bash scripts/test/run.sh`）。`COOKSHARE_TEST_REQUIRE_NO_SKIP=1` のときは SKIP が 1 つでもあれば終了コード 1（SKIP したテストの名前はログに出る）。R26・B16 の `~/.sqliterc` は、Docker の中か GitHub Actions（使い捨ての作業機）でだけ置く。手元の Docker は S1（ShellCheck が画像にない）が SKIP なので、この指定はしない |
| C-1 | 4.4 で pending を消し忘れたまま DB を退避しないと、「再開」に落ちて `restore ok (resumed …)` になる | pending の中身を「`sha256=<置く DB の sha256>`」の 1 行にする（一時ファイルに書いて rename。置く前に前の DB を消してから書く）。**再開は、今の DB の指紋が pending と同じときだけ**。ちがえば止まる（R35。DB も pending も変えない）。再開の経路は DB を書きかえない（読むだけの確かめ）。再開したときは `restore warning` の行を 1 行出す。指紋は中身で決める（rename・別のディスクへの移動・chown で変わらない）。sha256sum がなければ止まる |
| C-2 | 表が増えたとき、古いバックアップを戻せなくなる | script の表は `REQUIRED_TABLES`（必須。名前が全部あるかを見る。数の「ちょうど」では比べない）と `ADDED_LATER_TABLES`（あとから足した表。必須にしない）の 2 つ。足りないときの理由に表の名前を出す。手順は infrastructure.md の 4.5 |

### 8.2 状態の組み合わせ表（印 M × DB D × pending P × 4.4 のどの手順まで進んだか）

4.4 の手順（infrastructure.md）：1 止める → 2・3 版を選んで copy-object → 4 DB・`-wal`・`-shm` を退避し pending を消し、`ls` で 3 つとも無いことを確かめる → 5 印を消して restore。

| 4.4 の進み | M | D | P | restore の動き | 場面 |
| --- | --- | --- | --- | --- | --- |
| 1〜3 のあと（印を消す前に restore） | あり | あり | なし | 何もしない（選んだ版は戻らないが、何も変えない。4.4 の 5 で印を消す） | R1 |
| 同上（前の起動で pending を消せなかった） | あり | あり | あり | pending だけを消す | R27・R39 |
| 4 を正しく終えた | なし | なし | なし | 通常の戻し（選んだ版を取る） | R3 |
| 4 で pending だけ消し忘れた（DB は退避した） | なし | なし | あり | 通常の戻し（選んだ版を取る） | R28 |
| 4 で退避を忘れ、pending もない | なし | あり | なし | 止まる（退避を求める） | R9c |
| 4 で退避を忘れ、pending が残っていた（サーバーが書いたあと） | なし | あり（置いたあと中身が変わった） | あり（指紋がちがう） | **止まる**（8 節で直した。前は「再開」で `restore ok`） | R35 |
| 4 で退避を忘れ、pending が残っていた（置いたあと一度もサーバーが書いていない） | なし | あり（置いたときのまま） | あり（指紋が同じ） | 「再開」になり、選んだ版は戻らない（**防げない残り**。`restore warning` の行と、4.4 の 4 の `ls` の確かめで補う） | R9（警告） |
| 戻しの途中で止まった（手作業なし） | なし | あり（置いたときのまま） | あり（指紋が同じ） | 再開（鍵の作り直し → 印） | R9・R9b |

**防げない残り**：最後の行の 1 つ上。pending が残るのは、前の戻しが印のあとに pending を消せなかった（R33）か、戻しの途中で止まった跡のときだけで、どちらもサーバーが一度も DB を書いていない（サーバーは起動のとき DB を WAL に切りかえるので、起動すれば中身が変わる）。このときの DB は「前に S3 から戻した、確かめ済みの版」で、壊れた DB が通るわけではないが、選んだ版にはならない。要件定義書 6 節にも書いた。

### 8.3 足した場面

| # | 場面 | 期待 |
| --- | --- | --- |
| R31b の追加 | 既定値の見積もり（8.1 の式） | restore・backup とも、式の左辺 ≦ tftpl の `TimeoutStartSec` |
| R31c | `COOKSHARE_LOCK_WAIT=6`。1 つ目を 4 秒持たれ、2 つ目は持たれたまま／1 つ目 2 秒・2 つ目 4 秒で離される | 合わせて約 6 秒で止まる（`.backup.lock` の理由・aws なし。別々に待つと約 10 秒）／締切の中なので R3 と同じ結果 |
| R31d（2026-12-04 に追加） | `COOKSHARE_LOCK_WAIT=6`。1 つ目を 2 秒持たれ、2 つ目は持たれたまま。1 つ目を待っている間（始めて 1 秒後）に、壁の時計（`date`）が 3 秒戻る／3 秒進む | どちらも、合わせて約 6 秒で止まる（5 秒以上・8.5 秒未満。`.backup.lock` を合わせて 6 秒待って取れなかった、の理由・aws なし）。壁の時計で測ると、戻ったとき約 9 秒・進んだとき約 3 秒になる |
| R31e（2026-12-04 に追加） | 起動してからの時間のファイル（`COOKSHARE_UPTIME_FILE`）が、ない／空／数字でない／小数点がない／小数が 1 桁／小数が 3 桁／負／桁が多すぎる（20 桁）／秒が 13 桁（読めるのは 12 桁まで）。対：読める形（`12345.67` と、秒が 12 桁の `999999999999.99`） | 9 つとも、鍵を取る前に止まる（`restore failed`・終了コード 1・理由に「起動してからの時間（ミリ秒）を読めませんでした」・aws なし・`.restore.lock` を作らない）／対は R3 と同じ結果（戻せる） |
| R8 の追加・R8b | 必須の表が欠ける／知らない表が増えている | 理由に足りない表の名前が出る／戻せる |
| R9 の追加 | 再開の成功 | `restore warning` の行が 1 行（4.4 の確かめ） |
| R29 の追加 | journal_mode の切りかえが効かない | 全員ログアウトの UPDATE まで進まない（更新の前に止まる） |
| R35 | 印なし・DB あり・pending あり・指紋がちがう（サーバーが書いた／指紋のない pending／DB が壊れている） | 止まる。aws なし・DB と pending は変わらない・理由に退避と pending |
| R37 | 印あり・別のプロセスが `.backup.lock` を持っている／バケット名が空 | 鍵を待たず、すぐ終了コード 0（1 回目の印の確かめ） |
| R38 | 鍵を待っている間に先の restore が印を作った（DB あり／なし／pending を消せない） | 鍵を取ったあとの 2 回目の確かめで終了コード 0。aws なし・DB は変わらない・pending は消す（消せなければ警告だけ） |
| R39 | 印あり・pending あり・pending の削除が失敗（7.4「R27 の経路も警告だけ」） | 警告の行だけ・終了コード 0・`restore failed` なし |
| R40 | `COOKSHARE_LOCK_WAIT`・`AWS_TIMEOUT`・`AWS_COPY_TIMEOUT` が 16 桁／15 桁で先頭 0 | 止まる（aws なし）／10 進数として使える |
| R42 | journal_mode は効いたが、UPDATE のあとに `-wal` が残る | 止まる（印も DB もなし） |
| R43 | （2026-11-16。アレンジの PR 前レビューの指摘 2）戻す DB の `sqlite_sequence`：行あり（最大の番号 2）／行なし・レシピ 0 件／行なしでも表に行がある／2 回戻す（前の戻しのあとに取ったバックアップ） | `recipes`・`users` が 10 億進んでから置かれる（1000000002／1000000000／1000000002／2000000002）。S3 の版の中身は変えない。戻したあとの新しいレシピ・利用者が、戻した時点のあとに付いた番号を使い回さない（画面の預かりが別の人のレシピを指さない。infrastructure.md 4.2 の 4） |
| R43b | 10 億進めると 64 ビットの上限を超える／番号を進める更新が失敗する | どちらも置かずに止まる（印も DB もなし・鍵も作り直さない・理由が restore.log に出る） |
| R43c | （2026-11-17。再レビューの指摘）元から `sqlite_sequence` が 10 億以上の版（一度戻したあとに取ったバックアップ）で、番号を進める更新が成功の顔で進めていない | 置かずに止まる（理由「進んでいません」）。確かめは「10 億以上」でなく「前の値と最大の番号の大きいほう＋10 億」とちょうど同じか。更新は `-bail` で、途中の文が失敗したら COMMIT まで動かさない |
| R43d | （2026-11-19。第 3 段階 3-1）戻す DB の `cooks`・`tips`・`comments` の番号（`comments` は 3-4 で足した）：行がある（最大の番号 5・3・4）／元から 10 億以上（2 回戻す）／表に行があるのに `sqlite_sequence` に行がない／足す前に取った古いバックアップ（`cooks`・`cook_keys`・`tips`・`write_log`・`tip_thanks`・`revenge_links`・`wants`・`staples`・`favorites`・`comments`・`comment_keys` の表がない） | `cooks`・`tips`・`comments` も 10 億進んでから置かれる（行がある版は `cooks` 1000000005・`tips` 1000000003・`comments` 1000000004／2 回目は `cooks` 2000000005／行がない版は `cooks` 1000000007／古いバックアップは 3 つとも 1000000000）。番号を持たない `favorites`・`comment_keys` の番号の行はできない。古いバックアップでも止まらず戻せる（表がないときの最大の番号は 0）。`recipes`・`users` は今までどおり（api-design-stage3.md の 12 節） |
| R43e | （2026-11-22。第 3 段階 3-2 の PR ②。scenarios-stage3.md の RV31）戻す DB の `revenge_links`：表がない古いバックアップ／表に行がある版（`make_db` の 1 行に 1 行を足して 2 行） | 表がなくても止まらず戻せる（戻した DB にも表はなく、サーバーが起動で作る。`cooks` の番号は今までどおり 1000000002）。行がある版は 2 行ともそのまま戻る。`revenge_links` は番号を持たないので、`sqlite_sequence` に行ができない（api-design-stage3.md の 12 節） |
| R43f | （2026-11-24。第 3 段階 3-3 の ①。scenarios-stage3.md の MR20）戻す DB の `wants`・`staples`：表がない古いバックアップ／表に行がある版（`make_db` の 1 行ずつに 1 行ずつを足して、どちらも 2 行） | 表がなくても止まらず戻せる（戻した DB にも表はなく、サーバーが起動で作る。`cooks` の番号は今までどおり 1000000002）。行がある版は 2 行ずつそのまま戻る。`wants`・`staples` は番号を持たない（主キーが `(user_id, recipe_id)`）ので、`sqlite_sequence` に行ができない（api-design-stage3.md の 12 節） |
| R43g | （2026-11-26。第 3 段階 3-5 のサーバー。photo-design.md の 9 節）戻す DB の `photos`・`photo_keys`：表がない古いバックアップ／表に行がある版（`make_db` の 1 行ずつ） | 表がなくても止まらず戻せる（戻した DB にも表はなく、サーバーが起動で作る。`cooks` の番号は今までどおり 1000000002）。行がある版は 1 行ずつそのまま戻る。`photos` は AUTOINCREMENT でなく、`photo_keys` は主キーが `(user_id, key)` なので、どちらも `sqlite_sequence` に行ができない（api-design-stage3.md の 12 節） |
| B4 の追加 | 必須の表が欠ける | 理由に足りない表の名前が出る |
| B20 | VACUUM INTO を始めた秒が過ぎてから写しを終える | `snapshot-at` が VACUUM を始めた時刻以前（写す前に時刻を取る） |
| B21 | 本物の DB を開く sqlite3 の呼び出し | すべて `-readonly`（偽の sqlite3 が、なければ落とす） |
| B22 | 本体×1.3 しか空きがないが、`-wal` を足すと足りない／足りる | 止まる／上がる |
| B23 | 前回 `users` が `010`・`008`（今 9・10・7・8 件） | 10 進数で比べる（010 と 9 件・008 と 7 件は止まる） |
| B24 | `backup-tmp/` に前回の `backup.XXXXXX`・その `-journal`・`aws-stderr.<pid>` と、形のちがうファイル | 成功でも失敗でも前の 3 つは消え、形のちがうファイルは残る |

**できなかった守り**：再開の経路の「置いたあとの確かめをもう一度」（7.1 の表の「置いたあとの確かめ」の行の、「再開（R9）の経路も同じ」と書いた変更前の書き方）は、再開の経路が DB を書かなくなったので 1 回にまとめた（R34 の再開の場合が守る）。`sync`・`timeout` の動きは今までどおり観察できない（1-5）。

## 9. 古い EC2 が S3 を上書きしない「動かす EC2 の札」（2026-11-15・ユーザー決定の B 案。1-5 の PR⑪ で足す）

**なぜ**：EC2 を作り直すと（5.3）、VPC オリジンの付けかえのために Terraform は**新しい EC2 を先に作り、古い EC2 をあとで消す**形になる（`create_before_destroy` は依存先の EC2 にも広がる。`terraform_data` で 3 通り再現して確かめた）。古い EC2 が動いている間に、その毎時の backup が新しい EC2 のデータのあとに S3 を古い DB で上書きすると、データが黙って巻き戻る。手順（古い EC2 を先に止める）だけに頼らず、script で守る。

**決めたこと**
- SSM に**札** `/cookshare/active-instance`（`String`。秘密ではない）を置く。値は「いま動かす EC2 の ID」（`i-…`）。
- **restore が、自分の EC2 の ID を札に書く**（`put-parameter --overwrite`）。書くのは、JWT_SECRET の作り直しのあと・**印を作る前**。通常の戻し・最初のデプロイ（空の DB で始める）・再開（pending の続き）のどれでも、印を作る前に書く。**書けなければ止まる**（`restore failed:`・印なし）。印があって何もしない（M あり・P なし）ときは aws を呼ばない（今までどおり。札にも触らない）。
- **backup が、S3 に上げる直前に札を読み、自分の EC2 の ID と同じときだけ上げる。** ちがう・札がない・読めない・自分の ID が分からないときは、**上げずに止まる**（`backup failed: …`・終了コード 1）。`backup ok` の行は書かない。
- 自分の EC2 の ID は、環境変数 `COOKSHARE_INSTANCE_ID` があればそれ、なければ IMDSv2（`curl` で `PUT /latest/api/token`（`X-aws-ec2-metadata-token-ttl-seconds: 60`）→ `GET /latest/meta-data/instance-id`（`X-aws-ec2-metadata-token`）。どちらも `--max-time 5`）。取れなければ、restore は `restore failed:`、backup は `backup failed:` で止まる。
- 札の名前は環境変数 `COOKSHARE_ACTIVE_PARAM`（既定 `/cookshare/active-instance`）。
- 札は片づけ（5.1）で JWT_SECRET と一緒に手で消す。古い札が残っていても、新しい EC2 の restore が上書きするので害はない（backup は restore の後でしか動かない）。**印のある EC2 では restore は何もしない（札にも触らない）ので、動いている EC2 に新しい `backup.sh` だけを置くと札が書かれず、backup が「札がない」で止まる。**その EC2 の ID を手で書く手順を infrastructure.md の 5.2 の 4 に書いた（PR⑪ の再レビュー）。作り直し（5.3）の途中で止まったときの直し方は 5.3 の 3b。
- **競合の窓**：古い EC2 の backup が「札を読んだ直後・上げる前」に、新しい EC2 の restore が札を書くと、古い DB が 1 回だけ上がりうる。そのとき新しい EC2 はまだ書き込みを受けていない（restore の直後）ので、新しい EC2 は古い版から始まり、次の backup で上書きする。**失うのは、作り直しのとき失うものと同じ範囲**（最後のバックアップ以降）で、それより増えない。**ただし、古い EC2 の上げ（最大 300 秒かかる）が札の書き込みより前に始まっていて、そのあいだに新しい EC2 が書き込みを受け、手で `start cookshare-backup` した上げがその上げより先に済むと、S3 が一時的に古い版になる**（次の毎時の backup で新しい DB に直る。S3 のバージョン管理で、その間の版も残る）。だから作り直しの直後は、新しい EC2 で手動の backup をしない（毎時の timer に任せる）。S3 の条件つき書き込み（If-Match）は、権限・複雑さが増えるので使わない。

**`aws` の呼び方**（偽の `aws` はこの形に答える。`--query` は使わない）：

| 目的 | 呼び方 |
| --- | --- |
| 札を読む | `aws ssm get-parameter --name "$P" --output json`（成功の返事は `{"Parameter":{"Name":…,"Value":"i-…"}}`。ない場合は終了コード 254 で、標準エラーに `ParameterNotFound`。ほかの失敗は別の文言） |
| 札を書く | `aws ssm put-parameter --name "$P" --type String --overwrite --value "$ID"` |

**場面**

| # | 場面 | 期待 |
| --- | --- | --- |
| R50 | 通常の戻し（S3 から戻す）が成功 | 札に自分の ID が書かれる。**書く呼び出しは、印を作るより前**（偽の aws が順番を記録）。JWT_SECRET の作り直しもこれまでどおり |
| R51 | 最初のデプロイ（空の DB で始める）が成功 | 札に自分の ID が書かれる（印の前） |
| R52 | 再開（印なし・DB あり・pending あり・指紋が同じ）が成功 | 札に自分の ID が書かれる（印の前） |
| R53 | 札を書くのが失敗する | `restore failed:` が **ちょうど 1 行**・終了コード 1・印は作らない（DB は置かれたあとでも、次の起動で再開できる） |
| R54 | 印あり・pending なし（ふつうの再起動） | aws を呼ばない（札にも触らない）。今までの R のとおり |
| R55 | `COOKSHARE_INSTANCE_ID` が空・偽の `curl`（IMDS）が `i-0abc` を返す | 札に `i-0abc` が書かれる（トークンを取ってから ID を取る順。どちらも `--max-time 5`） |
| R56 | `COOKSHARE_INSTANCE_ID` が空・IMDS が失敗する（偽の `curl` が失敗）・空の返事 | `restore failed:`・印なし・鍵（JWT_SECRET）も作り直さない（早い段階で分かるので、取り消せない処理の前に止まる） |
| B30 | 札が自分の ID と同じ | 上がる。`backup ok` の行 |
| B31 | 札が別の EC2 の ID | **上げない**（S3 への cp なし）・終了コード 1・`backup failed:` の理由に自分の ID と札の ID・`backup ok` なし |
| B32 | 札がない（`ParameterNotFound`） | 上げない・終了コード 1・`backup failed:` の理由に「札がない」 |
| B33 | 札を読むのが別の理由で失敗（権限・通信） | 上げない・終了コード 1・`backup failed:` の理由に「読めない」。B32 と理由の文言がちがう |
| B34 | 自分の ID が分からない（`COOKSHARE_INSTANCE_ID` が空・IMDS 失敗） | 上げない・終了コード 1・`backup failed:` |
| B35 | 印がない（今までの「何も上げずに終わる」） | 終了コード 0・aws なし（札も読まない）。今までのとおり |
| B36 | 札の値の前後に空白・改行が付いている／大文字小文字がちがう | 前後の空白・改行は取って比べる。大文字小文字は区別する（ちがえば B31） |
| B37 | 札の確かめは、S3 に上げる呼び出しより前に 1 回（偽の aws が順番を記録）。札のちがいで止まったとき、一時ファイル（`backup-tmp/`）は消える | 順番が合う・一時ファイルが残らない |

**【再レビュー（2026-11-15）で追加】IMDS の再試行（restore のみ）**：restore の IMDS の 2 回の curl には `--retry 2 --retry-delay 1` を付ける（起動の直後に 1 回つまずいても、サーバーが上がらなくならないように。restore は oneshot で自動の再試行がない）。backup は付けない（失敗しても 1 時間後の timer がやり直す）。1 回の curl の最悪は 5 秒×3 回＋待ち 2 秒＝17 秒、2 回で 34 秒。restore の最悪の見積もりは 300＋280＋310＋34＝924 秒、＋60 で 984 ≦ 1020（17 分）。R31b は curl を数えないので、docs と script のコメントの数字を手でそろえる（`--retry` を足したら、ここの数字も直す）。

追加の場面（再レビューの指摘 3 の穴をふさぐ）：

| # | 場面 | 期待 |
| --- | --- | --- |
| R57 | restore の IMDS の curl の引数 | 2 回とも `--max-time 5`・`--retry 2`・`--retry-delay 1` が付いている（偽の curl の引数の記録で確かめる）。backup の curl には `--retry` が付いていない |
| R58 | IMDS の返事・`COOKSHARE_INSTANCE_ID` の形がちがう（`<html>…`・空白入り・大文字の `I-0ABC`・`i-` なし・33 文字以上の 16 進・`i-` の後が 16 進でない文字） | restore は `restore failed:`（ちょうど 1 行）・印なし・鍵（JWT_SECRET）も作り直さない・札も書かない。形が合う `i-0abc`・`i-` ＋ 17 桁・32 桁の 16 進は通る |
| B38 | `COOKSHARE_INSTANCE_ID` や IMDS の返事が R58 の形ちがい | backup は上げずに `backup failed:`・終了コード 1。形が合うときは B30 のとおり上がる |
| B39 | 札の返事が、(a) JSON でない文字列 (b) `Parameter` はあるが `Value` がない (c) `Value` が文字列でない（数・配列・null）(d) `Value` が空文字列 (e) `Value` が空白・タブ・改行だけ | どれも上げない・終了コード 1・`backup failed:`。(a)(b)(c) の理由は「読めない」（返事の形がちがう）、(d)(e) の理由は「値が空」。どれも「札がない」とは書かない |
| R59 | 作り直しが途中で止まったあとの引き継ぎ（infrastructure.md の 5.3.1。2026-11-27）：古い EC2 と新しい EC2 の 2 台 | 札を戻さないと古い EC2 の backup は上がらない。札を古い ID に戻すと上がる。新しい EC2 は、印があると戻さず、DB を退避せずに印だけ消すと止まる。退避して restore すると、古い EC2 のあとからの書き込みが入り、札は新しい ID。そのあと古い EC2 の backup は上がらない |
| R60 | `backups/cookshare.db` の版は 0 だが、バケットに何かある（版・削除の印）・0 件なのに「続きがある」（`IsTruncated`）・全体の一覧が失敗・読めない返事（2026-11-27。バックアップ用と写真用の名前の入れちがえ） | `restore failed:`・DB と印なし・鍵も札も書かない。完全に空（空の出力・`{}`・版のキーがない返事）なら空の DB で始める。版があるときは全体を調べない |
| R53b | 空の DB で始める経路で、札を書くのが失敗し、**直してもう一度動かす** | 1 回目は R53 のとおり（`restore failed:` 1 行・印なし）。2 回目は、残った 0 バイトの DB を壊れた途中の DB として捨て、もう一度空の DB で始める：`restore ok (empty start)`・札が書かれる・印ができる |

**Terraform の側**（`scenarios-terraform.md` にも書く）：EC2 の IAM に `ssm:GetParameter`・`ssm:PutParameter` を、`parameter/cookshare/active-instance` の ARN だけに（`*` と `DeleteParameter` は付けない）。

### 9.1 実装で決まったこと（2026-11-15）

| 内容 | 決め |
| --- | --- |
| restore が自分の ID を取る時点 | 前提の確認（コマンド・数字の設定）の直後、ロック・STATE_DIR の持ち主の直し・JWT_SECRET の作り直し・DB を置くより前（R56）。印があるとき（R54）は、その前の 1 回目の印の確かめで終わるので、`curl` も呼ばない |
| 札を書く順 | どの経路でも「JWT_SECRET の作り直し → 札 → 印」。通常の戻しは DB を置く → 置いたあとの確かめ → 鍵 → 札 → 印。空の DB で始めるときは 鍵 → 0 バイトの DB → 札 → 印。再開は 確かめ → 鍵 → 札 → 警告の行 → 印。札が書けずに止まったときは、DB と pending が残るので、次の起動は再開（通常の戻し）か、0 バイトの DB を「壊れた途中の DB」として捨ててやり直す（空の DB で始める） |
| 自分の ID の形 | `^i-[0-9a-f]{1,32}$` だけを許す（`COOKSHARE_INSTANCE_ID` も IMDS の返事も同じ）。ちがえば restore は `restore failed:`、backup は `backup failed:`（HTML などの返事を札に書かない・比べない） |
| backup が自分の ID を取る時点 | ロックを取って印を見直したあと、DB を写す前（分からなければ、写さずに止まる）。札を読むのは、`head-object` の比べのあと・`s3 cp` の直前の 1 回 |
| 札の返事の読み方 | `sqlite3` の JSON 関数で `$.Parameter.Value` を読み、文字列のときだけ使う（JSON でない・値がない・文字列でないは「読めない」）。前後の空白・タブ・改行（`[[:space:]]`）だけを取る。取ったあと空なら「値が空」として上げない |
| 理由の文言 | 札がない＝「札がないため上げません（…）」、読めない＝「札（…）を読めないため上げません（…「札なし」とは区別して止まります）」、ちがう＝「札（…）が別の EC2（<札の ID>）を指しているため上げません。この EC2 は <自分の ID> です」 |
| unit の環境変数 | `COOKSHARE_ACTIVE_PARAM`・`COOKSHARE_INSTANCE_ID` は unit に書かない（札の名前は script の既定値と `infra/app/main.tf` の local `active_param_name` が同じ。ID は IMDS で取る） |
| 時間の見積もり | 8.1 の N-1 の【9 節で変更】。restore の `TimeoutStartSec` を 17 分にした |
