# infra/persist/（バックアップ用の S3）の落ちるテスト。場面は docs/scenarios-terraform.md の P1〜P6。
# AWS の代わりの偽物（mock_provider）で動かす。AWS には何もしない。
#
# 実装側との約束（この名前で作る）
#   変数  bucket_name（既定値なし）／出力  bucket_name
#   資源  aws_s3_bucket.backup
#         aws_s3_bucket_versioning.backup
#         aws_s3_bucket_server_side_encryption_configuration.backup
#         aws_s3_bucket_public_access_block.backup
#         aws_s3_bucket_lifecycle_configuration.backup
#         aws_s3_bucket_policy.backup（policy は jsonencode で書く。aws_iam_policy_document の json は偽物では中身が読めない）
#
# command = apply にしている理由：資源の arn などは plan では「あとで決まる」になり、
# jsonencode したポリシーの中身が読めないため。偽物の provider なので、本物の AWS には何も作られない。

mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn = "arn:aws:s3:::cookshare-backup-test"
    }
  }
}

variables {
  bucket_name       = "cookshare-backup-test"
  photo_bucket_name = "cookshare-photos-test"
}

# P1：バージョン管理が Enabled（バケット本体も存在する）
run "P1_versioning_enabled" {
  command = apply

  assert {
    condition     = aws_s3_bucket.backup.bucket == var.bucket_name
    error_message = "バックアップ用バケットの名前が変数 bucket_name と違う（aws_s3_bucket.backup がない、または名前が別）"
  }

  assert {
    condition     = aws_s3_bucket_versioning.backup.bucket == aws_s3_bucket.backup.id
    error_message = "バージョン管理の設定が、バックアップ用バケットに付いていない"
  }

  assert {
    condition     = length(aws_s3_bucket_versioning.backup.versioning_configuration) == 1 && one(aws_s3_bucket_versioning.backup.versioning_configuration).status == "Enabled"
    error_message = "バージョン管理が Enabled になっていない（Suspended・Disabled だと、古い版が残らずデータが戻せない）"
  }
}

# P1：暗号化あり
run "P1_encryption" {
  command = apply

  assert {
    condition     = length(aws_s3_bucket_server_side_encryption_configuration.backup.rule) >= 1
    error_message = "暗号化の設定（rule）がない"
  }

  assert {
    condition     = alltrue([for r in aws_s3_bucket_server_side_encryption_configuration.backup.rule : length(r.apply_server_side_encryption_by_default) == 1 && contains(["AES256", "aws:kms"], one(r.apply_server_side_encryption_by_default).sse_algorithm)])
    error_message = "暗号化のアルゴリズムが AES256 か aws:kms ではない"
  }
}

# P1：公開ブロック 4 つとも true
run "P1_public_access_block" {
  command = apply

  assert {
    condition     = aws_s3_bucket_public_access_block.backup.bucket == aws_s3_bucket.backup.id
    error_message = "公開ブロックが、バックアップ用バケットに付いていない"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.backup.block_public_acls == true && aws_s3_bucket_public_access_block.backup.block_public_policy == true && aws_s3_bucket_public_access_block.backup.ignore_public_acls == true && aws_s3_bucket_public_access_block.backup.restrict_public_buckets == true
    error_message = "公開ブロックの 4 つ（block_public_acls・block_public_policy・ignore_public_acls・restrict_public_buckets）が全部 true ではない"
  }
}

# P2：古い版だけを 14 日で消す。今の版を消す expiration は書かない
run "P2_noncurrent_expiration_14_days" {
  command = apply

  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.backup.bucket == aws_s3_bucket.backup.id && length(aws_s3_bucket_lifecycle_configuration.backup.rule) >= 1
    error_message = "ライフサイクルの設定（rule）が、バックアップ用バケットにない"
  }

  assert {
    condition     = alltrue([for r in aws_s3_bucket_lifecycle_configuration.backup.rule : r.status == "Enabled"])
    error_message = "ライフサイクルの rule に、Enabled でないものがある（消す設定が効かない）"
  }

  assert {
    condition     = contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.backup.rule : [for n in r.noncurrent_version_expiration : n.noncurrent_days]]), 14)
    error_message = "古い版（noncurrent_version_expiration）を 14 日で消す設定がない"
  }

  assert {
    condition     = alltrue(flatten([for r in aws_s3_bucket_lifecycle_configuration.backup.rule : [for n in r.noncurrent_version_expiration : n.noncurrent_days == 14]]))
    error_message = "古い版を消す日数が 14 日以外の rule がある"
  }
}

# P2：expiration ブロックが 1 つもない（今の版も、削除マーカーも消さない）。
# 削除マーカーを掃除すると、古い版が消えたあとに「消された」跡がなくなり、戻しが「最初のデプロイ」と取り違えて空の DB で始める
# （2026-11-14 の PR⑩ レビュー #3 で「削除マーカーの掃除だけなら許す」から変更）
run "P2_no_expiration_block" {
  command = apply

  assert {
    condition     = length(aws_s3_bucket_lifecycle_configuration.backup.rule) >= 1
    error_message = "ライフサイクルの rule が 1 つもない（「ない」の確かめが空振りになる）"
  }

  assert {
    condition     = length(flatten([for r in aws_s3_bucket_lifecycle_configuration.backup.rule : r.expiration])) == 0
    error_message = "expiration ブロックがある（今の版を消す・削除マーカーを掃除する設定。最新のバックアップや「消された」跡が消える）"
  }

  assert {
    condition     = contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.backup.rule : [for a in r.abort_incomplete_multipart_upload : a.days_after_initiation]]), 7)
    error_message = "途中で止まった分割アップロードのかけらを 7 日で消す設定（abort_incomplete_multipart_upload）がない"
  }
}

# P4：安全でない通信（SecureTransport=false）を Deny する
run "P4_secure_transport_deny" {
  command = apply

  assert {
    condition     = aws_s3_bucket_policy.backup.bucket == aws_s3_bucket.backup.id
    error_message = "バケットポリシーが、バックアップ用バケットに付いていない"
  }

  assert {
    condition     = length([for s in flatten([jsondecode(aws_s3_bucket_policy.backup.policy).Statement]) : s]) >= 1
    error_message = "バケットポリシーに Statement が 1 つもない"
  }

  assert {
    condition     = length([for s in flatten([jsondecode(aws_s3_bucket_policy.backup.policy).Statement]) : s if s.Effect == "Deny" && can(regex("\"aws:SecureTransport\":\"?false\"?", jsonencode(s.Condition)))]) >= 1
    error_message = "aws:SecureTransport が false の通信を Deny する Statement がない"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_s3_bucket_policy.backup.policy).Statement]) : strcontains(jsonencode(try(s.Resource, "")), "cookshare-backup-test")])
    error_message = "バケットポリシーの Resource が、このバケット（とその中身）を指していない"
  }
}

# P5：バケット名は変数で受ける。output で同じ名前を出す（app が data で探す）
run "P5_bucket_name_output" {
  command = apply

  assert {
    condition     = output.bucket_name == var.bucket_name
    error_message = "output bucket_name が、変数 bucket_name と同じ名前を出していない"
  }

  assert {
    condition     = output.bucket_name == aws_s3_bucket.backup.bucket
    error_message = "output bucket_name が、作ったバケットの名前と違う（名前の決めが 2 か所に分かれている）"
  }
}

# P6：バージョン管理が Enabled のまま（Suspended にする設定が入っていない）。
# 「2 回 apply して変更 0」は、偽の provider では確かめられない（毎回、偽の値で作り直すため）。
# 本物の「No changes」は 1-5 で terraform plan を 2 回動かして確かめる（infrastructure.md 3.1）。
# ここでは、決まった値が設定から出ていること（時刻・乱数を使わないことは scripts/test/infra-static.sh）だけを見る
run "P6_versioning_stays_enabled" {
  command = apply

  assert {
    condition     = one(aws_s3_bucket_versioning.backup.versioning_configuration).status == "Enabled" && output.bucket_name == "cookshare-backup-test"
    error_message = "バージョン管理の状態が Enabled でない、または名前が変数から出ていない"
  }

  assert {
    condition     = contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.backup.rule : [for n in r.noncurrent_version_expiration : n.noncurrent_days]]), 14)
    error_message = "古い版を消す日数が 14 日ではない"
  }
}

# ---- 写真の置き場（3-5。docs/photo-design.md の 6 節・infrastructure.md の 3 節） ----
# 資源  aws_s3_bucket.photos と、同じ名前の _versioning・_server_side_encryption_configuration・
#       _public_access_block・_lifecycle_configuration。変数 photo_bucket_name／出力 photo_bucket_name。
# バケットポリシーはここに作らない（CloudFront の番号が要るので infra/app が付ける。1 つのバケットにポリシーは 1 つだけ。
# ないことは scripts/test/infra-static.sh）

# PH1：バージョン管理が Enabled（掃除が消した写真を、7 日の間は手で戻せる。2026-11-27 にユーザーが決定）
run "PH1_photos_versioning_encryption_private" {
  command = apply

  override_resource {
    target = aws_s3_bucket.photos
    values = {
      id  = "cookshare-photos-test"
      arn = "arn:aws:s3:::cookshare-photos-test"
    }
  }

  assert {
    condition     = aws_s3_bucket.photos.bucket == var.photo_bucket_name && aws_s3_bucket.photos.bucket != aws_s3_bucket.backup.bucket
    error_message = "写真用バケットの名前が変数 photo_bucket_name と違う、またはバックアップ用と同じ"
  }

  assert {
    condition     = aws_s3_bucket_versioning.photos.bucket == aws_s3_bucket.photos.id && one(aws_s3_bucket_versioning.photos.versioning_configuration).status == "Enabled"
    error_message = "写真用バケットのバージョン管理が Enabled ではない（消した写真が戻せない）"
  }

  assert {
    condition     = aws_s3_bucket_server_side_encryption_configuration.photos.bucket == aws_s3_bucket.photos.id && length(aws_s3_bucket_server_side_encryption_configuration.photos.rule) == 1 && alltrue([for r in aws_s3_bucket_server_side_encryption_configuration.photos.rule : one(r.apply_server_side_encryption_by_default).sse_algorithm == "AES256"])
    error_message = "写真用バケットの暗号化が SSE-S3（AES256）ではない（KMS だと CloudFront が読むのに鍵の権限が要る）"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.photos.bucket == aws_s3_bucket.photos.id && aws_s3_bucket_public_access_block.photos.block_public_acls == true && aws_s3_bucket_public_access_block.photos.block_public_policy == true && aws_s3_bucket_public_access_block.photos.ignore_public_acls == true && aws_s3_bucket_public_access_block.photos.restrict_public_buckets == true
    error_message = "写真用バケットの公開ブロックの 4 つが全部 true ではない"
  }

  assert {
    condition     = output.photo_bucket_name == aws_s3_bucket.photos.bucket
    error_message = "output photo_bucket_name が、作った写真用バケットの名前と違う"
  }
}

# PH2：消した写真（古い版）は 7 日で消す。今の版（使っている写真）は日数で消さない。残った削除の印は片づける
run "PH2_photos_lifecycle" {
  command = apply

  assert {
    condition     = aws_s3_bucket_lifecycle_configuration.photos.bucket == aws_s3_bucket.photos.id && length(aws_s3_bucket_lifecycle_configuration.photos.rule) == 1 && alltrue([for r in aws_s3_bucket_lifecycle_configuration.photos.rule : r.status == "Enabled"])
    error_message = "写真用バケットのライフサイクルの rule が、Enabled で 1 つではない"
  }

  assert {
    condition     = join(",", flatten([for r in aws_s3_bucket_lifecycle_configuration.photos.rule : [for n in r.noncurrent_version_expiration : tostring(n.noncurrent_days)]])) == "7"
    error_message = "写真の古い版を 7 日で消す設定になっていない"
  }

  assert {
    condition     = alltrue(flatten([for r in aws_s3_bucket_lifecycle_configuration.photos.rule : [for n in r.noncurrent_version_expiration : try(n.newer_noncurrent_versions == null || n.newer_noncurrent_versions == 0, true)]]))
    error_message = "古い版を数で残す設定がある（消した写真が 7 日を超えて残る）"
  }

  assert {
    condition     = length(flatten([for r in aws_s3_bucket_lifecycle_configuration.photos.rule : r.expiration])) == 1 && alltrue(flatten([for r in aws_s3_bucket_lifecycle_configuration.photos.rule : [for e in r.expiration : e.expired_object_delete_marker == true && try(e.days == null || e.days == 0, true) && try(e.date == null || e.date == "", true)]]))
    error_message = "expiration が「残った削除の印の片づけ」だけになっていない（days・date があると、使っている写真が消える）"
  }

  assert {
    condition     = contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.photos.rule : [for a in r.abort_incomplete_multipart_upload : a.days_after_initiation]]), 7)
    error_message = "途中で止まった分割アップロードのかけらを 7 日で消す設定がない"
  }
}

# PH11：写真用の名前に「.」は使えない・バックアップ用と同じ名前は plan で止まる
run "PH11_dot_in_photo_bucket_name_is_rejected" {
  command = plan

  variables {
    photo_bucket_name = "cookshare.photos"
  }

  expect_failures = [var.photo_bucket_name]
}

run "PH11_same_name_as_backup_is_rejected" {
  command = plan

  variables {
    photo_bucket_name = "cookshare-backup-test"
  }

  expect_failures = [aws_s3_bucket.photos]
}

# P13：役割の目印。infra/app が plan のときにこのタグで探し、名前の入れちがえを止める（app の PH12）
run "P13_role_tags" {
  command = apply

  assert {
    condition     = try(aws_s3_bucket.backup.tags["cookshare:role"], "") == "backup"
    error_message = "バックアップ用バケットに、タグ cookshare:role = backup がない"
  }

  assert {
    condition     = try(aws_s3_bucket.photos.tags["cookshare:role"], "") == "photos"
    error_message = "写真用バケットに、タグ cookshare:role = photos がない"
  }
}
