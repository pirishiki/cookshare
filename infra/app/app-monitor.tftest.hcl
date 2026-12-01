# infra/app/ の落ちるテスト その 4：見守り（ロググループ・メトリクスフィルター・アラーム・SNS）
# 場面は docs/scenarios-terraform.md の M1〜M10・U9（ロググループ）。M4 の「EC2 より先に作る」は infra-static.sh も確かめる。
#
# 資源の名前の約束（この名前で作る）
#   aws_cloudwatch_log_group.app                    name = "/cookshare/app"・retention_in_days = 30
#   aws_cloudwatch_log_metric_filter.backup_ok      pattern に "backup ok"
#   aws_cloudwatch_log_metric_filter.restore_failed pattern に "restore failed"
#   aws_cloudwatch_metric_alarm.backup_missing      3 時間 1 件もないと鳴る（period × evaluation_periods = 10800 秒）
#   aws_cloudwatch_metric_alarm.restore_failed      1 件でも鳴る・1 分
#   aws_cloudwatch_log_metric_filter.server_failed  pattern に "server failed"（PR⑩ レビュー #1 で追加）
#   aws_cloudwatch_metric_alarm.server_failed       1 件でも鳴る・1 分
#   4 つの pattern はどれも、行の頭が日時の縛り %^[0-9]{4}-[0-9]{2}-[0-9]{2}T… で始まる 1 つの正規表現（引用符つきの言葉とは並べられない）
#   aws_sns_topic.alerts／aws_sns_topic_subscription.email（protocol = "email"・endpoint = var.alert_email）
# 入力の変数名：persist_bucket_name・alert_email・ami_id（既定値なし）
#
# command = apply にしている理由：arn・名前の参照が plan では「あとで決まる」になるため。
# 偽物の provider なので、本物の AWS には何も作られない。

mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::cookshare-mock-bucket"
      bucket_domain_name          = "cookshare-mock-bucket.s3.amazonaws.com"
      bucket_regional_domain_name = "cookshare-mock-bucket.s3.ap-southeast-2.amazonaws.com"
    }
  }
  mock_resource "aws_instance" {
    defaults = {
      arn = "arn:aws:ec2:ap-southeast-2:123456789012:instance/i-0123456789abcdef0"
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = {
      arn = "arn:aws:logs:ap-southeast-2:123456789012:log-group:/cookshare/app"
    }
  }
  mock_resource "aws_sns_topic" {
    defaults = {
      arn = "arn:aws:sns:ap-southeast-2:123456789012:cookshare-alerts"
    }
  }
  mock_data "aws_s3_bucket" {
    defaults = {
      id                 = "cookshare-backup-test"
      arn                = "arn:aws:s3:::cookshare-backup-test"
      region             = "ap-southeast-2"
      bucket_region      = "ap-southeast-2"
      bucket_domain_name = "cookshare-backup-test.s3.amazonaws.com"
    }
  }
  # 写真用バケット（data が 2 つになったので、写真のほうは別の値にする。同じ値だと IAM の確かめが混ざる）
  override_data {
    target = data.aws_s3_bucket.photos
    values = {
      id                          = "cookshare-photos-test"
      arn                         = "arn:aws:s3:::cookshare-photos-test"
      bucket_regional_domain_name = "cookshare-photos-test.s3.ap-southeast-2.amazonaws.com"
    }
  }
  override_data {
    target = data.aws_resourcegroupstaggingapi_resources.photos_role
    values = {
      resource_tag_mapping_list = [{ resource_arn = "arn:aws:s3:::cookshare-photos-test" }]
    }
  }
  # 役割の目印（タグ）でバケットを探す返事。偽の data のバックアップ用・写真用の arn に合わせる
  mock_data "aws_resourcegroupstaggingapi_resources" {
    defaults = {
      resource_tag_mapping_list = [{ resource_arn = "arn:aws:s3:::cookshare-backup-test" }]
    }
  }
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
      arn        = "arn:aws:iam::123456789012:user/test"
      user_id    = "AIDATESTTESTTESTTEST"
    }
  }
  mock_data "aws_region" {
    defaults = {
      name   = "ap-southeast-2"
      region = "ap-southeast-2"
    }
  }
  mock_data "aws_availability_zones" {
    defaults = {
      names = ["ap-southeast-2a", "ap-southeast-2b", "ap-southeast-2c"]
    }
  }
  mock_data "aws_security_group" {
    defaults = {
      id = "sg-0aaaabbbbccccdddd"
    }
  }
  mock_data "aws_security_groups" {
    defaults = {
      ids = ["sg-0aaaabbbbccccdddd"]
    }
  }
}

variables {
  persist_bucket_name       = "cookshare-backup-test"
  persist_photo_bucket_name = "cookshare-photos-test"
  alert_email               = "alerts@example.invalid"
  ami_id                    = "ami-0123456789abcdef0"
}

# M4・U9：ロググループ /cookshare/app・30 日（EC2 より先に作ることは infra-static.sh）
run "M4_log_group" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_group.app.name == "/cookshare/app"
    error_message = "ロググループの名前が /cookshare/app ではない"
  }

  assert {
    condition     = aws_cloudwatch_log_group.app.retention_in_days == 30
    error_message = "ロググループの保存期間が 30 日ではない（既定は無期限で、費用が増え続ける）"
  }
}

# M1：バックアップが止まったら鳴る。backup ok を数えるフィルター。3 時間 1 件もないとアラーム。データなし＝鳴らす
run "M1_backup_missing_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.backup_ok.log_group_name == aws_cloudwatch_log_group.app.name && strcontains(aws_cloudwatch_log_metric_filter.backup_ok.pattern, "backup ok")
    error_message = "metric filter が、/cookshare/app の「backup ok」の行を数える形になっていない"
  }

  assert {
    condition     = length(aws_cloudwatch_log_metric_filter.backup_ok.metric_transformation) == 1 && one(aws_cloudwatch_log_metric_filter.backup_ok.metric_transformation).value == "1"
    error_message = "metric filter が 1 行につき 1 を数える（value = \"1\"）形になっていない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_missing.metric_name == one(aws_cloudwatch_log_metric_filter.backup_ok.metric_transformation).name && aws_cloudwatch_metric_alarm.backup_missing.namespace == one(aws_cloudwatch_log_metric_filter.backup_ok.metric_transformation).namespace
    error_message = "アラームが見ているメトリクス（名前・namespace）が、backup ok のフィルターが出すものと違う"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_missing.treat_missing_data == "breaching"
    error_message = "backup_missing アラームの treat_missing_data が breaching ではない（データなし＝鳴らす決め。止まったとき黙る）"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_missing.period * aws_cloudwatch_metric_alarm.backup_missing.evaluation_periods == 10800
    error_message = "backup_missing アラームが見る長さ（period × evaluation_periods）が 3 時間（10800 秒）ではない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_missing.datapoints_to_alarm == null || aws_cloudwatch_metric_alarm.backup_missing.datapoints_to_alarm == aws_cloudwatch_metric_alarm.backup_missing.evaluation_periods
    error_message = "datapoints_to_alarm が evaluation_periods より小さい（3 時間のうち 1 時間でも空だと鳴ってしまう。3 時間ずっと 0 件のときだけ鳴らす）"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_missing.statistic == "Sum" && ((aws_cloudwatch_metric_alarm.backup_missing.comparison_operator == "LessThanThreshold" && aws_cloudwatch_metric_alarm.backup_missing.threshold == 1) || (aws_cloudwatch_metric_alarm.backup_missing.comparison_operator == "LessThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.backup_missing.threshold == 0))
    error_message = "backup_missing アラームが「合計が 1 未満（0 件）で鳴る」形（Sum・LessThanThreshold 1 か LessThanOrEqualToThreshold 0）になっていない"
  }

  assert {
    condition     = contains(aws_cloudwatch_metric_alarm.backup_missing.alarm_actions, aws_sns_topic.alerts.arn)
    error_message = "backup_missing アラームの alarm_actions に、SNS（aws_sns_topic.alerts）がない（鳴っても誰にも届かない）"
  }
}

# M2：戻しの失敗。restore failed が 1 件でもあればアラーム。データなし＝鳴らさない。1 分で鳴る
run "M2_restore_failed_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.restore_failed.log_group_name == aws_cloudwatch_log_group.app.name && strcontains(aws_cloudwatch_log_metric_filter.restore_failed.pattern, "restore failed")
    error_message = "metric filter が、/cookshare/app の「restore failed」の行を数える形になっていない"
  }

  assert {
    condition     = length(aws_cloudwatch_log_metric_filter.restore_failed.metric_transformation) == 1 && one(aws_cloudwatch_log_metric_filter.restore_failed.metric_transformation).value == "1"
    error_message = "restore failed のフィルターが 1 行につき 1 を数える形になっていない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.restore_failed.metric_name == one(aws_cloudwatch_log_metric_filter.restore_failed.metric_transformation).name && aws_cloudwatch_metric_alarm.restore_failed.namespace == one(aws_cloudwatch_log_metric_filter.restore_failed.metric_transformation).namespace
    error_message = "restore_failed アラームが見ているメトリクスが、restore failed のフィルターが出すものと違う"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.restore_failed.treat_missing_data == "notBreaching"
    error_message = "restore_failed アラームの treat_missing_data が notBreaching ではない（データなし＝鳴らさない決め。失敗がないのに鳴り続ける）"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.restore_failed.period == 60 && aws_cloudwatch_metric_alarm.restore_failed.evaluation_periods == 1
    error_message = "restore_failed アラームが 1 分（period = 60・evaluation_periods = 1）で鳴る形になっていない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.restore_failed.statistic == "Sum" && ((aws_cloudwatch_metric_alarm.restore_failed.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.restore_failed.threshold == 1) || (aws_cloudwatch_metric_alarm.restore_failed.comparison_operator == "GreaterThanThreshold" && aws_cloudwatch_metric_alarm.restore_failed.threshold == 0))
    error_message = "restore_failed アラームが「合計が 1 以上（1 件でも）で鳴る」形になっていない"
  }

  assert {
    condition     = contains(aws_cloudwatch_metric_alarm.restore_failed.alarm_actions, aws_sns_topic.alerts.arn)
    error_message = "restore_failed アラームの alarm_actions に SNS（aws_sns_topic.alerts）がない（同じ SNS へ送る決め）"
  }
}

# M1・M2・M5：数えるのは「行の頭が日時の行」（script が書いた行）だけ。アプリのアクセスログ（JSON。頭が「{」）は数えない。
# 日時の縛りが消えると、利用者が URL に「backup ok」と書いて開くだけで、バックアップのアラームが黙る（PR⑩ レビュー #4）
run "M1_M2_M5_patterns_need_timestamp_at_line_start" {
  command = apply

  assert {
    condition     = alltrue([for p in [aws_cloudwatch_log_metric_filter.backup_ok.pattern, aws_cloudwatch_log_metric_filter.restore_failed.pattern, aws_cloudwatch_log_metric_filter.server_failed.pattern, aws_cloudwatch_log_metric_filter.backup_failed.pattern, aws_cloudwatch_log_metric_filter.edge_failed.pattern] : startswith(p, "%^[0-9]{4}-[0-9]{2}-[0-9]{2}T")])
    error_message = "メトリクスフィルターの pattern が、行の頭が日時であることの縛り（%^[0-9]{4}-[0-9]{2}-[0-9]{2}T…）で始まっていないものがある"
  }

  # 1-5 で本物の AWS に試して分かった（2026-11-15）：引用符つきの言葉（"backup ok"）と正規表現（%…%）は 1 つの pattern に並べて書けない
  # （aws logs test-metric-filter が「Invalid character(s) in term '%'」で断る）。だから、日時の縛りと言葉を 1 つの正規表現（%…%）にまとめる
  assert {
    condition     = alltrue([for p in [aws_cloudwatch_log_metric_filter.backup_ok.pattern, aws_cloudwatch_log_metric_filter.restore_failed.pattern, aws_cloudwatch_log_metric_filter.server_failed.pattern, aws_cloudwatch_log_metric_filter.backup_failed.pattern, aws_cloudwatch_log_metric_filter.edge_failed.pattern] : !strcontains(p, "\"") && endswith(p, "%") && length(regexall("%", p)) == 2])
    error_message = "メトリクスフィルターの pattern は、引用符を含まない 1 つの正規表現（%…%）にしてください（引用符つきの言葉と正規表現は 1 つの pattern に並べられません）"
  }
}

# M5：サーバー（と戻し）が起動を諦めた（PR⑩ レビュー #1）。server failed が 1 件でもあれば、すぐ鳴る。データなし＝鳴らさない
run "M5_server_failed_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.server_failed.log_group_name == aws_cloudwatch_log_group.app.name && strcontains(aws_cloudwatch_log_metric_filter.server_failed.pattern, "server failed")
    error_message = "metric filter が、/cookshare/app の「server failed」の行を数える形になっていない"
  }

  assert {
    condition     = length(aws_cloudwatch_log_metric_filter.server_failed.metric_transformation) == 1 && one(aws_cloudwatch_log_metric_filter.server_failed.metric_transformation).value == "1"
    error_message = "server failed のフィルターが 1 行につき 1 を数える形になっていない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.server_failed.metric_name == one(aws_cloudwatch_log_metric_filter.server_failed.metric_transformation).name && aws_cloudwatch_metric_alarm.server_failed.namespace == one(aws_cloudwatch_log_metric_filter.server_failed.metric_transformation).namespace
    error_message = "server_failed アラームが見ているメトリクスが、server failed のフィルターが出すものと違う"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.server_failed.treat_missing_data == "notBreaching" && aws_cloudwatch_metric_alarm.server_failed.period == 60 && aws_cloudwatch_metric_alarm.server_failed.evaluation_periods == 1
    error_message = "server_failed アラームが、データなし＝鳴らさない・1 分で鳴る形になっていない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.server_failed.statistic == "Sum" && aws_cloudwatch_metric_alarm.server_failed.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.server_failed.threshold == 1
    error_message = "server_failed アラームが「合計が 1 以上で鳴る」形になっていない"
  }

  assert {
    condition     = contains(aws_cloudwatch_metric_alarm.server_failed.alarm_actions, aws_sns_topic.alerts.arn)
    error_message = "server_failed アラームの alarm_actions に SNS（aws_sns_topic.alerts）がない"
  }

  assert {
    condition     = strcontains(aws_cloudwatch_metric_alarm.server_failed.alarm_description, "5.4") && strcontains(aws_cloudwatch_metric_alarm.restore_failed.alarm_description, "5.4")
    error_message = "restore_failed・server_failed のアラームの説明に、回復の手順の場所（infrastructure.md の 5.4）が書いていない"
  }
}

# M10：CloudFront を通した道（4-1 全体の見直しのインフラの R2。決まりは docs/scenarios-terraform.md の「CloudFront を通した見張り」）。
# 見張りが書く edge failed が 1 件でもあれば、すぐ鳴る。URL は SSM に Terraform が書き、EC2 は読むだけ
run "M10_edge_failed_alarm_and_url" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.edge_failed.log_group_name == aws_cloudwatch_log_group.app.name && strcontains(aws_cloudwatch_log_metric_filter.edge_failed.pattern, "edge failed")
    error_message = "metric filter が、/cookshare/app の「edge failed」の行を数える形になっていない"
  }

  assert {
    condition     = length(aws_cloudwatch_log_metric_filter.edge_failed.metric_transformation) == 1 && one(aws_cloudwatch_log_metric_filter.edge_failed.metric_transformation).value == "1" && aws_cloudwatch_metric_alarm.edge_failed.metric_name == one(aws_cloudwatch_log_metric_filter.edge_failed.metric_transformation).name && aws_cloudwatch_metric_alarm.edge_failed.namespace == one(aws_cloudwatch_log_metric_filter.edge_failed.metric_transformation).namespace
    error_message = "edge_failed アラームが見ているメトリクスが、edge failed のフィルターが出すもの（1 行につき 1）と違う"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.edge_failed.treat_missing_data == "notBreaching" && aws_cloudwatch_metric_alarm.edge_failed.period == 60 && aws_cloudwatch_metric_alarm.edge_failed.evaluation_periods == 1 && aws_cloudwatch_metric_alarm.edge_failed.statistic == "Sum" && aws_cloudwatch_metric_alarm.edge_failed.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.edge_failed.threshold == 1
    error_message = "edge_failed アラームが、データなし＝鳴らさない・1 分で合計 1 以上で鳴る形になっていない"
  }

  assert {
    condition     = contains(aws_cloudwatch_metric_alarm.edge_failed.alarm_actions, aws_sns_topic.alerts.arn) && strcontains(aws_cloudwatch_metric_alarm.edge_failed.alarm_description, "5.4")
    error_message = "edge_failed アラームの alarm_actions に SNS がない・説明に回復の手順の場所（infrastructure.md の 5.4）がない"
  }

  assert {
    condition     = aws_ssm_parameter.edge_url.name == "/cookshare/edge-url" && aws_ssm_parameter.edge_url.type == "String" && startswith(aws_ssm_parameter.edge_url.value, "https://")
    error_message = "CloudFront の URL の SSM パラメータが、/cookshare/edge-url・String・https:// の形になっていない"
  }

  assert {
    condition     = strcontains(aws_iam_role_policy.app.policy, "parameter/cookshare/edge-url") && strcontains(local.user_data, "--name /cookshare/edge-url")
    error_message = "EC2 のロールに /cookshare/edge-url を読む許可がない、か、見張りがその名前を読んでいない"
  }
}

# M3：知らせの先。SNS → メール。メールアドレスは変数
run "M3_sns_email_subscription" {
  command = apply

  assert {
    condition     = aws_sns_topic_subscription.email.protocol == "email"
    error_message = "SNS の購読の protocol が email ではない"
  }

  assert {
    condition     = aws_sns_topic_subscription.email.endpoint == var.alert_email && var.alert_email == "alerts@example.invalid"
    error_message = "SNS の購読の送り先が、変数 alert_email になっていない（メールアドレスを直接書いていないか）"
  }

  assert {
    condition     = aws_sns_topic_subscription.email.topic_arn == aws_sns_topic.alerts.arn
    error_message = "SNS の購読が、aws_sns_topic.alerts に付いていない"
  }
}

# M6：バックアップの失敗の行は、1 件でも知らせる（作り直しが途中で止まると、新しい EC2 の backup ok で M1 が黙るため。2026-11-27）
run "M6_backup_failed_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.backup_failed.log_group_name == aws_cloudwatch_log_group.app.name && aws_cloudwatch_log_metric_filter.backup_failed.pattern == "%^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ ]* backup failed%" && one(aws_cloudwatch_log_metric_filter.backup_failed.metric_transformation).value == "1"
    error_message = "「backup failed」の行（頭が日時）を 1 行 1 で数えるフィルターがない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_failed.metric_name == one(aws_cloudwatch_log_metric_filter.backup_failed.metric_transformation).name && aws_cloudwatch_metric_alarm.backup_failed.namespace == one(aws_cloudwatch_log_metric_filter.backup_failed.metric_transformation).namespace
    error_message = "アラームが、backup failed のフィルターのメトリクスを見ていない"
  }

  # 毎時の失敗が続く間は鳴ったままにする（1 時間ごとに戻っては鳴ると、メールが毎時届く）ので、見る長さは 2 時間
  assert {
    condition     = aws_cloudwatch_metric_alarm.backup_failed.statistic == "Sum" && aws_cloudwatch_metric_alarm.backup_failed.period == 7200 && aws_cloudwatch_metric_alarm.backup_failed.evaluation_periods == 1 && aws_cloudwatch_metric_alarm.backup_failed.threshold == 1 && aws_cloudwatch_metric_alarm.backup_failed.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.backup_failed.treat_missing_data == "notBreaching" && join(",", tolist(aws_cloudwatch_metric_alarm.backup_failed.alarm_actions)) == aws_sns_topic.alerts.arn
    error_message = "backup failed のアラームが「2 時間に 1 件以上で鳴る・データなしは鳴らさない・SNS へ」ではない"
  }
}

# M7：DB にある写真が置き場にないという掃除の行（アプリの JSON のログ）を数える。msg の欄で比べる（利用者が URL に同じ言葉を書いても数えない）。
# サーバーの文と同じことは backend の TestPhotos_Missing_AlarmFilterMatchesMessage
run "M7_photo_missing_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.photo_missing.log_group_name == aws_cloudwatch_log_group.app.name && aws_cloudwatch_log_metric_filter.photo_missing.pattern == "{ $.msg = \"DB にある写真が置き場にありません\" }" && one(aws_cloudwatch_log_metric_filter.photo_missing.metric_transformation).value == "1"
    error_message = "写真が足りない行を、msg の欄で数えるフィルターがない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.photo_missing.metric_name == one(aws_cloudwatch_log_metric_filter.photo_missing.metric_transformation).name && aws_cloudwatch_metric_alarm.photo_missing.namespace == one(aws_cloudwatch_log_metric_filter.photo_missing.metric_transformation).namespace && aws_cloudwatch_metric_alarm.photo_missing.statistic == "Sum" && aws_cloudwatch_metric_alarm.photo_missing.period == 7200 && aws_cloudwatch_metric_alarm.photo_missing.evaluation_periods == 1 && aws_cloudwatch_metric_alarm.photo_missing.threshold == 1 && aws_cloudwatch_metric_alarm.photo_missing.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.photo_missing.treat_missing_data == "notBreaching" && join(",", tolist(aws_cloudwatch_metric_alarm.photo_missing.alarm_actions)) == aws_sns_topic.alerts.arn
    error_message = "写真が足りないアラームが「2 時間に 1 件以上で鳴る・データなしは鳴らさない・SNS へ」ではない"
  }
}

# M8：写真の掃除を途中でやめた行で、1 回で鳴る。サーバーの文と同じことは backend の TestPhotos_SweepAborted_AlarmFilterMatchesMessage
run "M8_photo_sweep_aborted_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.photo_sweep_aborted.log_group_name == aws_cloudwatch_log_group.app.name && aws_cloudwatch_log_metric_filter.photo_sweep_aborted.pattern == "{ $.msg = \"写真の掃除をやめた\" }" && one(aws_cloudwatch_log_metric_filter.photo_sweep_aborted.metric_transformation).value == "1"
    error_message = "掃除をやめた行を、msg の欄で数えるフィルターがない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.photo_sweep_aborted.metric_name == one(aws_cloudwatch_log_metric_filter.photo_sweep_aborted.metric_transformation).name && aws_cloudwatch_metric_alarm.photo_sweep_aborted.namespace == one(aws_cloudwatch_log_metric_filter.photo_sweep_aborted.metric_transformation).namespace && aws_cloudwatch_metric_alarm.photo_sweep_aborted.statistic == "Sum" && aws_cloudwatch_metric_alarm.photo_sweep_aborted.period == 7200 && aws_cloudwatch_metric_alarm.photo_sweep_aborted.evaluation_periods == 1 && aws_cloudwatch_metric_alarm.photo_sweep_aborted.threshold == 1 && aws_cloudwatch_metric_alarm.photo_sweep_aborted.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.photo_sweep_aborted.treat_missing_data == "notBreaching" && join(",", tolist(aws_cloudwatch_metric_alarm.photo_sweep_aborted.alarm_actions)) == aws_sns_topic.alerts.arn
    error_message = "掃除をやめたアラームが「1 件で鳴る・データなしは鳴らさない・SNS へ」ではない"
  }
}

# M9：写真の掃除で孤児を消せなかった行で、1 回で鳴る。サーバーの文と同じことは backend の TestPhotos_SweepDelete_AlarmFilterMatchesMessage
run "M9_photo_delete_failed_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.photo_delete_failed.log_group_name == aws_cloudwatch_log_group.app.name && aws_cloudwatch_log_metric_filter.photo_delete_failed.pattern == "{ $.msg = \"写真の掃除で、消せない孤児があった\" }" && one(aws_cloudwatch_log_metric_filter.photo_delete_failed.metric_transformation).value == "1"
    error_message = "孤児を消せなかった行を、msg の欄で数えるフィルターがない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.photo_delete_failed.metric_name == one(aws_cloudwatch_log_metric_filter.photo_delete_failed.metric_transformation).name && aws_cloudwatch_metric_alarm.photo_delete_failed.namespace == one(aws_cloudwatch_log_metric_filter.photo_delete_failed.metric_transformation).namespace && aws_cloudwatch_metric_alarm.photo_delete_failed.statistic == "Sum" && aws_cloudwatch_metric_alarm.photo_delete_failed.period == 7200 && aws_cloudwatch_metric_alarm.photo_delete_failed.evaluation_periods == 1 && aws_cloudwatch_metric_alarm.photo_delete_failed.threshold == 1 && aws_cloudwatch_metric_alarm.photo_delete_failed.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.photo_delete_failed.treat_missing_data == "notBreaching" && join(",", tolist(aws_cloudwatch_metric_alarm.photo_delete_failed.alarm_actions)) == aws_sns_topic.alerts.arn
    error_message = "孤児を消せなかったアラームが「1 件で鳴る・データなしは鳴らさない・SNS へ」ではない"
  }
}

# M11：写真を置き場に置けなかった回（4-1 全体の見直しのインフラの R3。docs/photo-design.md の 4 節「置けなかった回の知らせ」）
run "M11_photo_put_failed_alarm" {
  command = apply

  assert {
    condition     = aws_cloudwatch_log_metric_filter.photo_put_failed.log_group_name == aws_cloudwatch_log_group.app.name && aws_cloudwatch_log_metric_filter.photo_put_failed.pattern == "{ $.msg = \"写真を置き場に置けない\" }" && one(aws_cloudwatch_log_metric_filter.photo_put_failed.metric_transformation).value == "1"
    error_message = "写真を置けなかった行を、msg の欄で数えるフィルターがない"
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.photo_put_failed.metric_name == one(aws_cloudwatch_log_metric_filter.photo_put_failed.metric_transformation).name && aws_cloudwatch_metric_alarm.photo_put_failed.namespace == one(aws_cloudwatch_log_metric_filter.photo_put_failed.metric_transformation).namespace && aws_cloudwatch_metric_alarm.photo_put_failed.statistic == "Sum" && aws_cloudwatch_metric_alarm.photo_put_failed.period == 300 && aws_cloudwatch_metric_alarm.photo_put_failed.evaluation_periods == 1 && aws_cloudwatch_metric_alarm.photo_put_failed.threshold == 1 && aws_cloudwatch_metric_alarm.photo_put_failed.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.photo_put_failed.treat_missing_data == "notBreaching" && join(",", tolist(aws_cloudwatch_metric_alarm.photo_put_failed.alarm_actions)) == aws_sns_topic.alerts.arn
    error_message = "写真を置けなかったアラームが「5 分に 1 件で鳴る・データなしは鳴らさない・SNS へ」ではない"
  }
}
