# infra/app/ の落ちるテスト その 3：起動のしくみ（user_data・systemd の unit・logrotate・CloudWatch エージェントの設定）
# 場面は docs/scenarios-terraform.md の U1〜U11（U12 の heredoc の区切り・順番 U2 と set -x・秘密の grep は scripts/test/infra-static.sh も受け持つ）。
#
# user_data は文字列なので、書いてあるべき行が入っているかを正規表現で見る。
# 実装側との約束
#   aws_instance.app.user_data に、全部の中身を平文の文字列で入れる（base64・gzip にしない。templatefile で作ってよい）
#   systemd の unit・logrotate は、次の形で user_data の中に書き出す（heredoc。区切りの語は大文字の英字と _ だけ）
#       cat > /etc/systemd/system/cookshare-restore.service <<'EOF'
#       ...
#       EOF
#     書き出す名前は、/etc/systemd/system/ の下の
#       cookshare-restore.service／cookshare.service／cookshare-backup.service／cookshare-backup.timer／
#       cookshare-alert@.service（PR⑩ レビュー #1 で追加）
#     と、/etc/logrotate.d/cookshare。script は /usr/local/sbin/cookshare-write-env・/usr/local/sbin/cookshare-alert
#   サーバーの実行ユーザーは cookshare.service の User=。cookshare-backup.service も同じ User=
#   CloudWatch エージェントの設定（JSON）も user_data の中に書く
#
# command = apply にしている理由：資源の arn などが plan では「あとで決まる」になり、user_data が読めなくなることがあるため。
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

# U1：set -x を使わない。JWT_SECRET の値が user_data にない（root が /run/cookshare.env に書く）
run "U1_no_set_x_and_no_secret_value" {
  command = apply

  assert {
    condition     = startswith(aws_instance.app.user_data, "#!")
    error_message = "user_data が #! で始まっていない（空、または script ではない。「ない」の確かめが空振りになるのを防ぐ）"
  }

  assert {
    condition     = !can(regex("set[ \t]+-[a-zA-Z]*x|set[ \t]+-o[ \t]+xtrace|#![^\n]*[ \t]-[a-zA-Z]*x", aws_instance.app.user_data))
    error_message = "user_data に set -x（bash -x）がある。秘密が出力に出る"
  }

  assert {
    condition     = !can(regex("JWT_SECRET=['\"]?[A-Za-z0-9+/_=-]{16,}", aws_instance.app.user_data))
    error_message = "user_data に JWT_SECRET の値が直接書かれている"
  }

  assert {
    condition     = strcontains(aws_instance.app.user_data, "/run/cookshare.env") && can(regex("(chmod|install)[^\n]*0?600", aws_instance.app.user_data))
    error_message = "秘密は /run/cookshare.env に権限 0600 で書く決め。その行がない"
  }
}

# U2：順番（行番号の比較は infra-static.sh）。ここでは 5 つの手順の文がそろっていること
run "U2_steps_are_all_present" {
  command = apply

  assert {
    condition     = can(regex("(dnf|yum)[^\n]*install[^\n]*sqlite", aws_instance.app.user_data)) && can(regex("(dnf|yum)[^\n]*install[^\n]*amazon-cloudwatch-agent", aws_instance.app.user_data))
    error_message = "① sqlite3・CloudWatch エージェントを入れる行がない"
  }

  assert {
    condition     = can(regex("(systemctl|amazon-cloudwatch-agent-ctl)[^\n]*(start|enable|fetch-config)[^\n]*|(start|enable|fetch-config)[^\n]*amazon-cloudwatch-agent", aws_instance.app.user_data)) && can(regex("amazon-cloudwatch-agent-ctl|systemctl[^\n]*amazon-cloudwatch-agent", aws_instance.app.user_data))
    error_message = "② CloudWatch エージェントを動かす行がない"
  }

  assert {
    condition     = can(regex("aws s3 cp[^\n]*programs/", aws_instance.app.user_data))
    error_message = "③ プログラムを S3 の programs/ から取る行（aws s3 cp）がない"
  }

  assert {
    condition     = can(regex("get-parameter[^\n]*cookshare/jwt-secret|cookshare/jwt-secret[^\n]*get-parameter", aws_instance.app.user_data)) && can(regex("put-parameter", aws_instance.app.user_data)) && strcontains(aws_instance.app.user_data, "ParameterAlreadyExists")
    error_message = "④ JWT_SECRET を用意する行（get-parameter → なければ put-parameter・ParameterAlreadyExists は成功扱い）がない"
  }

  assert {
    condition     = !can(regex("put-parameter[^\n]*--overwrite", aws_instance.app.user_data))
    error_message = "user_data の put-parameter に --overwrite がある。最初の作成は上書きしない決め（D5。上書きは戻しの script だけ）"
  }

  assert {
    condition     = can(regex("systemctl enable[^\n]*cookshare", aws_instance.app.user_data))
    error_message = "⑤ unit を有効にする行（systemctl enable ... cookshare...）がない"
  }
}

# U3：cookshare-restore。oneshot・起動のたびに動く・TimeoutStartSec=17min（PR⑪ で札の put-parameter と IMDS を足して 15min から延ばした。
# 見積もりは scenarios-restore.md の 8.1）・出力は journal（ファイルに書かない）
run "U3_restore_unit" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^Type=oneshot$", "(?m)^TimeoutStartSec=17min$", "(?m)^WantedBy=multi-user[.]target$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare-restore[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare-restore.service に、Type=oneshot・TimeoutStartSec=17min・WantedBy=multi-user.target のどれかがない（unit 自体がない場合も）"
  }

  assert {
    condition     = !can(regex("(?m)^(ConditionFirstBoot|ConditionPathExists=!)|^Standard(Output|Error)=(file|append|truncate):", try(regex("(?s)/etc/systemd/system/cookshare-restore[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare-restore.service が最初の 1 回だけ動く条件になっている、または出力をファイルに書いている（毎回の起動で動き、出力は journal へ）"
  }

  assert {
    condition     = can(regex("systemctl enable[^\n]*cookshare-restore", aws_instance.app.user_data))
    error_message = "cookshare-restore を有効にしていない（起動のたびに動かない）"
  }
}

# U4：cookshare。Requires・After・印の ConditionPathExists・ExecStartPre・Restart・専用ユーザー・出力は app.log。
# DB の有無は ConditionPathExists（黙って起動しない）ではなく、起動の前の確かめ（失敗＝知らせ）で見る（U11。PR⑩ レビュー #1 で変更）
run "U4_server_unit" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^Requires=[^\n]*cookshare-restore[.]service", "(?m)^After=[^\n]*cookshare-restore[.]service", "(?m)^ConditionPathExists=/var/lib/cookshare/[.]restore-done$", "(?m)^ExecStartPre=", "(?m)^EnvironmentFile=-?/run/cookshare[.]env$", "(?m)^Restart=on-failure$", "(?m)^User=[a-z_][a-z0-9_-]*$", "(?m)^StandardOutput=append:/var/log/cookshare/app[.]log$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare.service に、Requires/After=cookshare-restore.service・ConditionPathExists（印 .restore-done）・ExecStartPre・EnvironmentFile=/run/cookshare.env・Restart=on-failure・User=・StandardOutput=append:/var/log/cookshare/app.log のどれかがない（unit 自体がない場合も）"
  }

  assert {
    condition     = !can(regex("(?m)^ConditionPathExists=/var/lib/cookshare/cookshare[.]db$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare.service が、DB がないとき ConditionPathExists で黙って起動しない形になっている（印があるのに DB がないのは異常。失敗にして知らせる。U11）"
  }

  assert {
    condition     = !can(regex("(?m)^User=root", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare.service が root で動く設定（User=root）になっている。専用の一般ユーザーで動かす決め"
  }

  assert {
    condition     = can(regex("systemctl enable[^\n]*[ \t]cookshare([.]service)?([ \t\n]|$)", aws_instance.app.user_data))
    error_message = "cookshare（サーバー）を有効にする行がない"
  }
}

# U5：cookshare の環境変数。COOKSHARE_DEV_NO_WEB は付けない。JWT_SECRET は unit に書かない
run "U5_server_environment" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^Environment=[^\n]*AWS_DEFAULT_REGION=ap-southeast-2", "(?m)^Environment=[^\n]*COOKSHARE_DB=/var/lib/cookshare/cookshare[.]db", "(?m)^Environment=[^\n]*COOKSHARE_ADDR=:8080"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare.service の Environment に、AWS_DEFAULT_REGION=ap-southeast-2・COOKSHARE_DB=/var/lib/cookshare/cookshare.db・COOKSHARE_ADDR=:8080 のどれかがない"
  }

  assert {
    condition     = !strcontains(aws_instance.app.user_data, "COOKSHARE_DEV_NO_WEB")
    error_message = "COOKSHARE_DEV_NO_WEB が user_data にある（開発用の印。本番に付けない）"
  }

  assert {
    condition     = !can(regex("(?m)^Environment=[^\n]*JWT_SECRET", aws_instance.app.user_data))
    error_message = "JWT_SECRET を unit の Environment に書いている（EnvironmentFile で渡す決め）"
  }
}

# U6：バックアップの timer と service。1 時間ごと・印が条件・oneshot・TimeoutStartSec=20min・サーバーと同じユーザー
run "U6_backup_timer_and_service" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^(OnCalendar=(hourly|[*]-[*]-[*] [*]:00:00)|OnUnitActiveSec=(1h|60min|3600s?))$", "(?m)^WantedBy=timers[.]target$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare-backup[.]timer[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare-backup.timer が 1 時間ごと（OnCalendar=hourly か OnUnitActiveSec=1h）・WantedBy=timers.target になっていない（timer 自体がない場合も）"
  }

  assert {
    condition     = alltrue([for p in ["(?m)^Type=oneshot$", "(?m)^TimeoutStartSec=20min$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare-backup[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare-backup.service に Type=oneshot か TimeoutStartSec=20min がない（service 自体がない場合も）"
  }

  assert {
    condition     = can(regex("(?m)^ConditionPathExists=/var/lib/cookshare/[.]restore-done$", join("\n", [try(regex("(?s)/etc/systemd/system/cookshare-backup[.]timer[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""), try(regex("(?s)/etc/systemd/system/cookshare-backup[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")])))
    error_message = "バックアップが「戻し完了の印（.restore-done）」を条件にしていない（timer か service に ConditionPathExists が要る）"
  }

  assert {
    condition     = can(regex("systemctl enable[^\n]*cookshare-backup[.]timer", aws_instance.app.user_data))
    error_message = "cookshare-backup.timer を有効にする行がない"
  }

  assert {
    condition     = try(regex("(?m)^User=([a-z_][a-z0-9_-]*)$", try(regex("(?s)/etc/systemd/system/cookshare-backup[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "backup") == try(regex("(?m)^User=([a-z_][a-z0-9_-]*)$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "server")
    error_message = "cookshare-backup.service の User= が、サーバー（cookshare.service）と同じ一般ユーザーになっていない（VACUUM INTO はサーバーと同じユーザーで動かす決め）"
  }
}

# U7：/var/lib/cookshare・/var/log/cookshare をサーバーのユーザーが書ける（root のまま放置しない）
run "U7_state_and_log_dirs_owned_by_server_user" {
  command = apply

  assert {
    condition     = can(regex("(?m)^User=[a-z_][a-z0-9_-]*$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "サーバーのユーザー（cookshare.service の User=）が分からない"
  }

  assert {
    condition     = can(regex(format("(chown|install)[^\n]*%s[^\n]*/var/lib/cookshare", try(regex("(?m)^User=([a-z_][a-z0-9_-]*)$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "NOUSER")), aws_instance.app.user_data))
    error_message = "/var/lib/cookshare の持ち主をサーバーのユーザーにする行（chown か install -d -o）がない（root で作ったままだとサーバーが DB を書けない）"
  }

  assert {
    condition     = can(regex(format("(chown|install)[^\n]*%s[^\n]*/var/log/cookshare", try(regex("(?m)^User=([a-z_][a-z0-9_-]*)$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "NOUSER")), aws_instance.app.user_data))
    error_message = "/var/log/cookshare の持ち主をサーバーのユーザーにする行がない"
  }
}

# U8：logrotate。4 つのログ（app・restore・setup・backup）を回す（ディスクが満杯にならない）。
# app.log だけ copytruncate（systemd が追記で開いたままのため）。ほかの 3 つは script が 1 行ごとに開き直すので create で作り直す。
# 持ち主は書く人に合わせる：restore.log・setup.log は root、backup.log はサーバーのユーザー（PR⑩ レビュー #11 で *.log 1 つから変更）
run "U8_logrotate" {
  command = apply

  assert {
    condition     = can(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data))
    error_message = "/etc/logrotate.d/cookshare を書き出す行がない"
  }

  assert {
    condition     = alltrue([for f in ["app", "restore", "setup", "backup"] : can(regex(format("(?s)/var/log/cookshare/%s[.]log[^{]*[{]([^}]*)[}]", f), try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "logrotate の設定に、app.log・restore.log・setup.log・backup.log のどれかがない"
  }

  assert {
    condition     = !strcontains(try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""), "/var/log/cookshare/*.log")
    error_message = "logrotate に /var/log/cookshare/*.log の 1 つの決まりがある（ファイルごとに回し方を分ける決め。同じファイルを 2 回回さないように）"
  }

  assert {
    condition     = alltrue([for f in ["app", "restore", "setup", "backup"] : can(regex("(?m)^[ \t]*rotate[ \t]+[0-9]+", try(regex(format("(?s)/var/log/cookshare/%s[.]log[^{]*[{]([^}]*)[}]", f), try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], ""))) && can(regex("(?m)^[ \t]*(daily|weekly)", try(regex(format("(?s)/var/log/cookshare/%s[.]log[^{]*[{]([^}]*)[}]", f), try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))])
    error_message = "logrotate の 4 つのログのどれかに、何世代残すか（rotate N）と、いつ回すか（daily・weekly）がない"
  }

  assert {
    condition     = can(regex("(?m)^[ \t]*copytruncate[ \t]*$", try(regex("(?s)/var/log/cookshare/app[.]log[^{]*[{]([^}]*)[}]", try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))
    error_message = "app.log の回し方に copytruncate がない（systemd が追記で開いたままなので、回したあとの行が古いファイルに書かれ続ける）"
  }

  assert {
    condition     = alltrue([for f in ["restore", "setup", "backup"] : !strcontains(try(regex(format("(?s)/var/log/cookshare/%s[.]log[^{]*[{]([^}]*)[}]", f), try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "copytruncate"), "copytruncate")])
    error_message = "restore.log・setup.log・backup.log に copytruncate がある（写してから空にする間の行が消える。この 3 つは create にする決め）"
  }

  assert {
    condition     = alltrue([for f in ["restore", "setup"] : can(regex("(?m)^[ \t]*create[ \t]+0?6[0-4][0-4][ \t]+root[ \t]+root[ \t]*$", try(regex(format("(?s)/var/log/cookshare/%s[.]log[^{]*[{]([^}]*)[}]", f), try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))])
    error_message = "restore.log・setup.log の回し方が「create <権限> root root」になっていない（書くのは root）"
  }

  assert {
    condition     = can(regex(format("(?m)^[ \t]*create[ \t]+0?6[0-4][0-4][ \t]+%s[ \t]+%s[ \t]*$", try(regex("(?m)^User=([a-z_][a-z0-9_-]*)$", try(regex("(?s)/etc/systemd/system/cookshare-backup[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "NOUSER"), try(regex("(?m)^User=([a-z_][a-z0-9_-]*)$", try(regex("(?s)/etc/systemd/system/cookshare-backup[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "NOUSER")), try(regex("(?s)/var/log/cookshare/backup[.]log[^{]*[{]([^}]*)[}]", try(regex("(?s)/etc/logrotate[.]d/cookshare[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))
    error_message = "backup.log の回し方が「create <権限> <バックアップのユーザー> <同じ名前のグループ>」になっていない（root の持ち主で作り直すと、backup が書けず backup ok が出ない）"
  }
}

# U9：CloudWatch エージェントが app.log と restore.log の両方を /cookshare/app へ送る
run "U9_cloudwatch_agent_reads_both_logs" {
  command = apply

  assert {
    condition     = can(regex("\"file_path\"[ \t]*:[ \t]*\"/var/log/cookshare/app[.]log\"", aws_instance.app.user_data))
    error_message = "CloudWatch エージェントの設定が app.log を読む（file_path）ようになっていない"
  }

  assert {
    condition     = can(regex("\"file_path\"[ \t]*:[ \t]*\"/var/log/cookshare/restore[.]log\"", aws_instance.app.user_data))
    error_message = "CloudWatch エージェントの設定が restore.log を読む（file_path）ようになっていない（戻しの失敗が CloudWatch に出ない）"
  }

  assert {
    condition     = can(regex("\"file_path\"[ \t]*:[ \t]*\"/var/log/cookshare/backup[.]log\"", aws_instance.app.user_data))
    error_message = "CloudWatch エージェントの設定が backup.log を読むようになっていない（backup ok の行が届かず、バックアップのアラームが鳴り続ける）"
  }

  assert {
    condition     = can(regex("\"file_path\"[ \t]*:[ \t]*\"/var/log/cookshare/setup[.]log\"", aws_instance.app.user_data))
    error_message = "CloudWatch エージェントの設定が setup.log を読むようになっていない（最初の起動の準備の失敗が届かない）"
  }

  assert {
    condition     = alltrue([for f in ["app", "restore", "backup", "setup"] : can(regex(format("\"file_path\"[ \t]*:[ \t]*\"/var/log/cookshare/%s[.]log\"[^{}]*\"log_group_name\"[ \t]*:[ \t]*\"/cookshare/app\"", f), aws_instance.app.user_data))])
    error_message = "app.log・restore.log・backup.log・setup.log の 4 つの送り先（log_group_name）が、どれも /cookshare/app になっていない"
  }
}

# U10：user_data の中の aws コマンドが場所を迷わない（最初の aws より前に AWS_DEFAULT_REGION を決める）
run "U10_user_data_region" {
  command = apply

  assert {
    condition     = can(regex("(?m)^export AWS_DEFAULT_REGION=ap-southeast-2$", aws_instance.app.user_data))
    error_message = "user_data に export AWS_DEFAULT_REGION=ap-southeast-2 の行がない"
  }

  assert {
    condition     = !can(regex("(?m)^[^#\n]*\\baws (s3|ssm|s3api) ", split("export AWS_DEFAULT_REGION=ap-southeast-2", aws_instance.app.user_data)[0]))
    error_message = "export AWS_DEFAULT_REGION より前に aws コマンドがある"
  }
}

# U11：サーバー（と戻し）が起動を諦めたら知らせる（PR⑩ レビュー #1。ユーザー決定）。
# OnFailure で知らせの unit を動かし、日時で始まる「server failed: <unit>」の行を restore.log に書く（CloudWatch に届く）。
# 印があるのに DB がないときは、起動の前の確かめで失敗にする（黙って起動しないのではなく、知らせる）
run "U11_server_failure_alert" {
  command = apply

  assert {
    condition     = can(regex("(?m)^OnFailure=cookshare-alert@%n[.]service$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare.service に OnFailure=cookshare-alert@%n.service がない（起動を諦めても誰にも知らせが届かない）"
  }

  assert {
    condition     = can(regex("(?m)^OnFailure=cookshare-alert@%n[.]service$", try(regex("(?s)/etc/systemd/system/cookshare-restore[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare-restore.service に OnFailure がない（戻しが強制終了で止まり restore failed の行を書けなかったとき、知らせが出ない）"
  }

  assert {
    condition     = alltrue([for p in ["(?m)^Type=oneshot$", "(?m)^ExecStart=/usr/local/sbin/cookshare-alert %i$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare-alert@[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "知らせの unit（cookshare-alert@.service）が、oneshot で /usr/local/sbin/cookshare-alert %i を動かす形になっていない（unit 自体がない場合も）"
  }

  assert {
    condition     = !can(regex("(?m)^User=", try(regex("(?s)/etc/systemd/system/cookshare-alert@[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "x")))
    error_message = "知らせの unit が一般ユーザーで動く（root の restore.log に書けない）"
  }

  assert {
    condition     = alltrue([for p in ["date -u [+]%Y-%m-%dT%H:%M:%SZ[)] server failed: ", "/var/log/cookshare/restore[.]log", "logger "] : can(regex(p, try(regex("(?s)/usr/local/sbin/cookshare-alert[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "知らせの script が、日時で始まる「server failed: 」の行を restore.log に書き、書けないとき logger（journal）にも出す形になっていない"
  }

  assert {
    condition     = can(regex("/var/lib/cookshare/cookshare[.]db", try(regex("(?s)/usr/local/sbin/cookshare-write-env[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "起動の前の確かめ（cookshare-write-env）が DB の有無を見ていない（印があるのに DB がないとき、失敗として知らせる決め）"
  }
}

# U4・U11 の置き場所（PR⑩ 再レビュー #3）：OnFailure・ConditionPathExists・StartLimit* は [Unit] の中にないと効かない
# （[Service] に書くと systemd は知らない設定として無視する）。unit 全体から探すと、置き場所のまちがいを見逃すので、[Unit]〜[Service] の間だけを見る
run "U4_U11_unit_section_placement" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^ConditionPathExists=/var/lib/cookshare/[.]restore-done$", "(?m)^OnFailure=cookshare-alert@%n[.]service$", "(?m)^StartLimitIntervalSec=10min$", "(?m)^StartLimitBurst=5$"] : can(regex(p, try(regex("(?s)\\[Unit\\]\n(.*?)\n\\[Service\\]", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))])
    error_message = "cookshare.service の [Unit] に、ConditionPathExists（印）・OnFailure・StartLimitIntervalSec=10min・StartLimitBurst=5 のどれかがない（[Service] に置くと効かない）"
  }

  assert {
    condition     = !can(regex("(?m)^(OnFailure|StartLimit[A-Za-z]*|Condition[A-Za-z]*)=", try(regex("(?s)\\[Service\\]\n(.*)", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))
    error_message = "cookshare.service の [Service] 以降に、OnFailure・StartLimit*・Condition* がある（[Unit] の設定。置き場所がちがうと黙って効かない）"
  }

  assert {
    condition     = can(regex("(?m)^OnFailure=cookshare-alert@%n[.]service$", try(regex("(?s)\\[Unit\\]\n(.*?)\n\\[Service\\]", try(regex("(?s)/etc/systemd/system/cookshare-restore[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))
    error_message = "cookshare-restore.service の [Unit] に OnFailure がない"
  }

  assert {
    condition     = can(regex("(?m)^ExecStartPre=\\+/usr/local/sbin/cookshare-write-env$", try(regex("(?s)\\[Service\\]\n(.*)", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], "")))
    error_message = "cookshare.service の [Service] に ExecStartPre=+/usr/local/sbin/cookshare-write-env がない（+ がないとサーバーのユーザーで動き、/run に書けず SSM も読めない）"
  }

  assert {
    condition     = can(regex("if \\[ ! -f /var/lib/cookshare/cookshare[.]db \\]; then\n[^\n]*\n[ \t]*exit 1\n", try(regex("(?s)/usr/local/sbin/cookshare-write-env[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare-write-env の DB の確かめが「if [ ! -f /var/lib/cookshare/cookshare.db ]; then … exit 1」の形になっていない（DB がないのに起動を続ける）"
  }
}

# 諦める条件の前提（PR⑩ 再レビュー #1 A）：StartLimitBurst=5 回 / 10 分で諦めるには、1 周期（起動の前の確かめ＋RestartSec 5 秒＋落ちるまで）が
# 120 秒未満である必要がある。起動の前の確かめの SSM は 20 秒以内（timeout -k 5 20）。RestartSec は 5 秒
run "U4_start_limit_cycle_is_short" {
  command = apply

  assert {
    condition     = can(regex("(?m)^v=[$][(]timeout -k [0-9] (1[0-9]|20) aws ssm get-parameter ", try(regex("(?s)/usr/local/sbin/cookshare-write-env[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare-write-env の SSM の取得の時間切れが 20 秒以下（timeout -k <1 桁> <10〜20> aws ssm get-parameter）になっていない"
  }

  assert {
    condition     = can(regex("(?m)^RestartSec=5s$", try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "cookshare.service の RestartSec が 5s ではない"
  }
}

# U11 の続き（PR⑩ 再レビュー #2）：戻しのふつうの失敗（restore.sh が restore failed を書いて終了コード 1）では、知らせの unit は書かない
# （1 出来事で 2 通にしない）。Result が exit-code 以外（timeout・signal・core-dump・watchdog など＝script が行を書けなかったかもしれない）のときだけ書く。
# サーバーの OnFailure で書いたら、見張り（U13）が同じ止まりで 2 通目を出さないよう、印（/run/cookshare-health/notified）を置く
run "U11_alert_skips_ordinary_restore_failure" {
  command = apply

  assert {
    condition     = alltrue([for p in ["systemctl show -p Result --value \"[$]unit\"", "cookshare-restore[.]service", "exit-code", "/run/cookshare-health/notified"] : can(regex(p, try(regex("(?s)/usr/local/sbin/cookshare-alert[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "知らせの script が、systemctl show -p Result で戻しの失敗の種類を見て exit-code なら書かない形・サーバーのときに見張りの印を置く形になっていない"
  }

  assert {
    condition     = can(regex("(?s)if \\[ \"[$]unit\" = cookshare-restore[.]service \\] && \\[ \"[$]result\" = exit-code \\]; then\n[^\n]*\n[ \t]*exit 0\n", try(regex("(?s)/usr/local/sbin/cookshare-alert[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "知らせの script の分岐が「戻しの unit で Result が exit-code なら書かずに終わる」になっていない（ほかの unit・ほかの Result まで黙らせていないか）"
  }
}

# U13：死活の見張り（PR⑩ 再レビュー #1 B・ユーザー決定）。1 分ごとに /api/healthz を見て、3 回続けて返らなければ server failed: health check を書く。
# 「人が止めた（inactive・deactivating）」は見ない。active で返らない・activating（再起動待ち）・failed は数える。
# 鳴ったあと（notified）は、healthz が返るまで 2 回目を書かない
run "U13_health_watch" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^OnCalendar=minutely$", "(?m)^AccuracySec=[0-9]+s$", "(?m)^WantedBy=timers[.]target$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare-health[.]timer[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare-health.timer が 1 分ごと（OnCalendar=minutely・AccuracySec を秒で）・WantedBy=timers.target になっていない（timer 自体がない場合も）"
  }

  assert {
    condition     = can(regex("(?m)^ConditionPathExists=/var/lib/cookshare/[.]restore-done$", try(regex("(?s)\\[Unit\\]\n(.*?)\n\\[Service\\]", try(regex("(?s)/etc/systemd/system/cookshare-health[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], ""))[0], ""))) && alltrue([for p in ["(?m)^Type=oneshot$", "(?m)^ExecStart=/usr/local/sbin/cookshare-health$", "(?m)^TimeoutStartSec=[0-9]+s$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare-health[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare-health.service が、[Unit] に印の ConditionPathExists・oneshot・ExecStart=/usr/local/sbin/cookshare-health・TimeoutStartSec を持つ形になっていない（印がない間＝戻しの途中・4.4 の作業中は見ない）"
  }

  assert {
    condition     = !can(regex("(?m)^User=", try(regex("(?s)/etc/systemd/system/cookshare-health[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "x")))
    error_message = "見張りの unit が一般ユーザーで動く（root の restore.log に書けない）"
  }

  assert {
    condition     = can(regex("systemctl enable[^\n]*cookshare-health[.]timer", aws_instance.app.user_data)) && can(regex("systemctl start --no-block[^\n]*cookshare-health[.]timer", aws_instance.app.user_data))
    error_message = "cookshare-health.timer を有効にして動かす行がない"
  }

  assert {
    # curl の打ち切りは 10 秒：healthz は本物の要求に待たされると最長 8 秒（backend/web.go の healthzTimeout）待つので、それより長くする
    # （短いと、混んでいるだけで偽の失敗を数える。PR⑧ の healthz の偽の 503 と同じ形）
    # 動き（回数・enabled/disabled の分け方）は scripts/test/test_health.sh の H1〜H6 が本物の script を動かして確かめる。ここは形だけ
    condition     = alltrue([for p in ["curl -fsS --max-time 10 -o /dev/null http://127[.]0[.]0[.]1:8080/api/healthz", "systemctl is-active cookshare[.]service", "inactive[|]deactivating[)]", "systemctl is-enabled cookshare[.]service", "threshold=3 ", "threshold=30 ", "[$][{]COOKSHARE_HEALTH_DIR:-/run/cookshare-health[}]", "date -u [+]%Y-%m-%dT%H:%M:%SZ[)] server failed: health check", "[$][{]COOKSHARE_HEALTH_LOG:-/var/log/cookshare/restore[.]log[}]", "logger ", "notified"] : can(regex(p, try(regex("(?s)/usr/local/sbin/cookshare-health[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))])
    error_message = "見張りの script が、curl（10 秒で打ち切り）で healthz を見る・inactive/deactivating は enabled か（is-enabled）で分ける・動いているのに返らないは 3 回／enabled のまま止まっているは 30 回・/run の下で数える・日時始まりの server failed: health check を restore.log に書く（書けなければ logger）・notified で 2 回目を書かない、の形になっていない"
  }

  assert {
    condition     = can(regex("(?s)if \\[ \"[$]n\" -ge \"[$]threshold\" \\] && \\[ ! -e \"[$]notified\" \\]; then", try(regex("(?s)/usr/local/sbin/cookshare-health[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\n(.*?)\n[ \t]*[A-Z_]+\n", aws_instance.app.user_data)[0], "")))
    error_message = "見張りの script が「決めた回数以上で、まだ知らせていないときだけ書く」形になっていない（毎分鳴り続ける）"
  }
}
