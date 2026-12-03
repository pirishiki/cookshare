# 見守り：ロググループ・失敗の知らせ（docs/infrastructure.md の 3 節「CloudWatch Logs」「失敗の知らせ」、D6）

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0017（自分の KMS キーで暗号化しない）：CloudWatch Logs は標準で暗号化されている。
#     自分のキーは月 1 USD と、キーのポリシーに CloudWatch Logs を足す手間がかかる
#trivy:ignore:AVD-AWS-0017
resource "aws_cloudwatch_log_group" "app" {
  name              = "/cookshare/app"
  retention_in_days = 30
}

# 数える行は「script が書いた行」だけにする：行の頭が日時（2026-11-14T...）で始まり、決まった言葉を含む行。
# アプリのログは JSON（行の頭が「{」）なので数えない。利用者が URL に「backup ok」と書いて送っても
# （アクセスログの path に入る）、バックアップの知らせが黙らないように
locals {
  # 日時の縛りと言葉を 1 つの正規表現（%…%）にまとめる。引用符つきの言葉と %…% は 1 つの pattern に並べられない（1-5 で test-metric-filter が断った）
  script_line_prefix = "%^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ ]* "
  metric_namespace   = "CookShare"
}

# backup.sh が S3 に上げられたときに書く「backup ok」の行を数える
resource "aws_cloudwatch_log_metric_filter" "backup_ok" {
  name           = "cookshare-backup-ok"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "${local.script_line_prefix}backup ok%"

  metric_transformation {
    name      = "BackupOk"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# restore.sh（と user_data の止まり）が書く「restore failed」の行を数える
resource "aws_cloudwatch_log_metric_filter" "restore_failed" {
  name           = "cookshare-restore-failed"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "${local.script_line_prefix}restore failed%"

  metric_transformation {
    name      = "RestoreFailed"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# サーバー（と戻し）の unit が起動を諦めて failed になったとき、OnFailure の知らせの unit が書く「server failed」の行を数える
# （PR⑩ レビュー #1。それまでは、サーバーが落ち続けて止まっても誰にも知らせが届かなかった）
resource "aws_cloudwatch_log_metric_filter" "server_failed" {
  name           = "cookshare-server-failed"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "${local.script_line_prefix}server failed%"

  metric_transformation {
    name      = "ServerFailed"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# 死活の見張りが、CloudFront を通した /api/healthz が続けて返らない（・URL を読めない）ときに書く「edge failed」の行を数える
# （回数は、その EC2 で 1 回でも返ったあとは 5 回・まだなら 30 回。数はここに写さず、下の本体を見る）
# （4-1 全体の見直しのインフラの R2。決まりは docs/scenarios-terraform.md の「CloudFront を通した見張り」）
resource "aws_cloudwatch_log_metric_filter" "edge_failed" {
  name           = "cookshare-edge-failed"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "${local.script_line_prefix}edge failed%"

  metric_transformation {
    name      = "EdgeFailed"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# backup.sh が上げられなかったときの「backup failed」の行を数える。作り直しが途中で止まると、新しい EC2 の backup ok で
# backup_missing が黙り、古い EC2（利用者の書き込みを受けている）の失敗だけが出るので、これで知らせる（docs/infrastructure.md の 5.3 の 3b）
resource "aws_cloudwatch_log_metric_filter" "backup_failed" {
  name           = "cookshare-backup-failed"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "${local.script_line_prefix}backup failed%"

  metric_transformation {
    name      = "BackupFailed"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# アプリの掃除が「DB にある写真が置き場にありません」を出した行（JSON のログ）を数える。msg の欄がちょうどこの文の行だけ
# （利用者が URL に同じ言葉を書いても、path の欄なので数えない）。文は backend/photos.go の photoMissingMessage と同じ
resource "aws_cloudwatch_log_metric_filter" "photo_missing" {
  name           = "cookshare-photo-missing"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.msg = \"DB にある写真が置き場にありません\" }"

  metric_transformation {
    name      = "PhotoMissing"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# アプリの掃除が、一覧・DB・戻しの印を読めずに途中でやめた行を数える。続くと孤児が残り、「写真が置き場にない」も数えられない。
# 文は backend/photos.go の photoSweepAbortedMessage と同じ（サーバーを止めて打ち切った回は、別の文なので数えない）
resource "aws_cloudwatch_log_metric_filter" "photo_sweep_aborted" {
  name           = "cookshare-photo-sweep-aborted"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.msg = \"写真の掃除をやめた\" }"

  metric_transformation {
    name      = "PhotoSweepAborted"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# アプリの掃除が、DB にない写真（孤児）を消せなかった行を数える。続くと、利用者が消した・替えた写真が残り、URL を知っていれば読める。
# 文は backend/photos.go の photoDeleteFailedMessage と同じ（サーバーを止めて打ち切った回は、別の文なので数えない）
resource "aws_cloudwatch_log_metric_filter" "photo_delete_failed" {
  name           = "cookshare-photo-delete-failed"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.msg = \"写真の掃除で、消せない孤児があった\" }"

  metric_transformation {
    name      = "PhotoDeleteFailed"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# 写真を置き場に置けなかった回（ERROR）を数える（4-1 全体の見直しのインフラの R3。決まりは docs/photo-design.md の 4 節「置けなかった回の知らせ」。
# 文は backend/photos.go の photoPutFailedMessage と同じ。TestPhotos_PutFailed_AlarmFilterMatchesMessage が突き合わせる）
resource "aws_cloudwatch_log_metric_filter" "photo_put_failed" {
  name           = "cookshare-photo-put-failed"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.msg = \"写真を置き場に置けない\" }"

  metric_transformation {
    name      = "PhotoPutFailed"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# 知らせの先。メールアドレスは変数（Git に入れない）。購読の確認メールはユーザーが承認する
# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0095（SNS の暗号化なし）：AWS 管理のキー（aws/sns）で暗号化すると、そのキーのポリシーが
#     CloudWatch のアラームに使わせないため、アラームの知らせが黙って届かなくなる。
#     自分のキーは月 1 USD とキーのポリシーの手間がかかる。中身は失敗の知らせだけで、秘密は入らない
#trivy:ignore:AVD-AWS-0095
resource "aws_sns_topic" "alerts" {
  name = "cookshare-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# バックアップが 3 時間 1 件も成功しなかったら鳴る。データなし（script が動かない・ログが届かない）も「ない」と扱う。
# バックアップが失敗し続けると、先に backup_failed が鳴り、3 時間後にこれも鳴る（1 つの出来事で 2 通）。複合アラームで 1 通にする案は
# 無料枠の外（月 0.5 ドルほど）なので取らず、2 通目の説明に「同じ出来事」と書く（2026-12-01、4-1 のインフラの小さい S1・ユーザー決定 B）
resource "aws_cloudwatch_metric_alarm" "backup_missing" {
  alarm_name          = "cookshare-backup-missing"
  alarm_description   = "CookShare: backup ok が 3 時間 1 件もない（バックアップが止まっている）。先に cookshare-backup-failed のメールが届いていれば、同じ出来事（失敗が 3 時間続いた）の 2 通目なので、そちらの直し方で足りる。setup.log の最後が setup: ok でなければ、最初の起動の準備が途中で止まった（再起動で user_data は流れ直さない）＝docs/infrastructure.md の 5.4。そうでなければ backup.log を見る"
  namespace           = local.metric_namespace
  metric_name         = "BackupOk"
  statistic           = "Sum"
  period              = 10800
  evaluation_periods  = 1
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# 戻し（と最初の起動の準備）の失敗は、1 件でもすぐ鳴る。データなし＝失敗なし
resource "aws_cloudwatch_metric_alarm" "restore_failed" {
  alarm_name          = "cookshare-restore-failed"
  alarm_description   = "CookShare: restore failed の行が出た（サーバーは起動していない。Session Manager で restore.log・setup.log を見る。回復の手順は docs/infrastructure.md の 5.4・4.4）"
  namespace           = local.metric_namespace
  metric_name         = "RestoreFailed"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# サーバー（と戻し）の unit が起動を諦めたら、1 件でもすぐ鳴る。データなし＝失敗なし
resource "aws_cloudwatch_metric_alarm" "server_failed" {
  alarm_name          = "cookshare-server-failed"
  alarm_description   = "CookShare: server failed の行が出た（サーバーか戻しの unit が起動を諦めた。Session Manager で journalctl -u cookshare と app.log・restore.log を見る。回復の手順は docs/infrastructure.md の 5.4）"
  namespace           = local.metric_namespace
  metric_name         = "ServerFailed"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "edge_failed" {
  alarm_name          = "cookshare-edge-failed"
  alarm_description   = "CookShare: edge failed の行が出た（EC2 の中では動いているのに、CloudFront を通すと /api/healthz が 5 分〔その EC2 でまだ 1 回も返っていない間は 30 分〕返らない、か CloudFront の URL を SSM から読めない。回復の手順は docs/infrastructure.md の 5.4）"
  namespace           = local.metric_namespace
  metric_name         = "EdgeFailed"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# 次の 2 つは毎時くり返し出る行なので、2 時間の中に 1 件以上で鳴らす（続く間は鳴ったままで、メールは鳴り始めの 1 通）
resource "aws_cloudwatch_metric_alarm" "backup_failed" {
  alarm_name          = "cookshare-backup-failed"
  alarm_description   = "CookShare: backup failed の行が出た。EC2 の作り直しの途中なら、terraform apply をやり直す前に docs/infrastructure.md の 5.3 の 3b（古い EC2 の状態で分ける表）を読む。それ以外は backup.log を見る"
  namespace           = local.metric_namespace
  metric_name         = "BackupFailed"
  statistic           = "Sum"
  period              = 7200
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "photo_missing" {
  alarm_name          = "cookshare-photo-missing"
  alarm_description   = "CookShare: DB にある写真が置き場にない。消されてから 7 日で戻せなくなる。docs/infrastructure.md の 4.7"
  namespace           = local.metric_namespace
  metric_name         = "PhotoMissing"
  statistic           = "Sum"
  period              = 7200
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# 1 回で鳴らす（2026-11-27 にユーザーが決定）。一時的な失敗 1 回でもメールが来て、次の 2 時間に出なければ OK に戻る
resource "aws_cloudwatch_metric_alarm" "photo_sweep_aborted" {
  alarm_name          = "cookshare-photo-sweep-aborted"
  alarm_description   = "CookShare: 写真の掃除が途中でやめた。app.log の「写真の掃除をやめた」の reason と err を見る。続く間は、写真が消えても気づけない。reason が「消す孤児が多すぎる」なら、空の DB・古い版から始めていないか調べ、消してよいときだけ印 .photo-sweep-allow を置く。reason が「戻しの印が時計より新しい」なら、時計を確かめてから印の時刻を直す。docs/photo-design.md の 4 節「掃除の歯止め」"
  namespace           = local.metric_namespace
  metric_name         = "PhotoSweepAborted"
  statistic           = "Sum"
  period              = 7200
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# 1 回で鳴らす（2026-11-27 にユーザーが決定）。一時的な失敗 1 回でもメールが来て、次の 2 時間に出なければ OK に戻る
resource "aws_cloudwatch_metric_alarm" "photo_delete_failed" {
  alarm_name          = "cookshare-photo-delete-failed"
  alarm_description   = "CookShare: 写真の掃除で、消せない孤児があった。app.log の同じ行の failed と err を見る。続く間は、利用者が消した・替えた写真が残り、URL を知っていれば読める。docs/photo-design.md の 4 節"
  namespace           = local.metric_namespace
  metric_name         = "PhotoDeleteFailed"
  statistic           = "Sum"
  period              = 7200
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# 1 回でも鳴らす（利用者が少ないと、2・3 回失敗してあきらめられたとき、回数の条件では知らせが出ないため）
resource "aws_cloudwatch_metric_alarm" "photo_put_failed" {
  alarm_name          = "cookshare-photo-put-failed"
  alarm_description   = "CookShare: 写真を置き場（S3）に置けなかった（利用者には 502）。app.log の同じ行の err を見る（キーは伏せてある）。EC2 のロールの PhotosWriteDelete・S3 の状態を見る。docs/photo-design.md の 4 節"
  namespace           = local.metric_namespace
  metric_name         = "PhotoPutFailed"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}
