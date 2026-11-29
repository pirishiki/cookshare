# infra/app/ の落ちるテスト その 5：写真（3-5）。決まりは docs/photo-design.md の 6 節。場面は docs/scenarios-terraform.md の PH3〜PH8。
#
# 実装側との約束
#   変数 persist_photo_bucket_name（infra/persist の output photo_bucket_name）
#   data.aws_s3_bucket.photos            写真用バケットを名前で探す（resource では作らない）
#   aws_cloudfront_origin_access_control.photos
#   aws_cloudfront_distribution.main     origin_id "photos" と、ordered_cache_behavior の /photos/*
#   aws_s3_bucket_policy.photos          CloudFront に読ませる文と、HTTP を断る文（policy は jsonencode）
#
# 偽物の provider なので、本物の AWS には何も作られない。本物で読めるか（OAC・ポリシー）は 1 回目のデプロイで確かめる。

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
  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      arn = "arn:aws:cloudfront::123456789012:distribution/EMOCKDIST"
    }
  }
  mock_resource "aws_cloudfront_origin_access_control" {
    defaults = {
      id = "EMOCKOAC"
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
  override_data {
    target = data.aws_s3_bucket.photos
    values = {
      id                          = "cookshare-photos-test"
      arn                         = "arn:aws:s3:::cookshare-photos-test"
      bucket_regional_domain_name = "cookshare-photos-test.s3.ap-southeast-2.amazonaws.com"
    }
  }
  # 役割の目印（タグ）でバケットを探す返事。偽の data のバックアップ用・写真用の arn に合わせる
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

# PH3：写真用バケットは、変数の名前で探す
run "PH3_photo_bucket_is_looked_up" {
  command = apply

  assert {
    condition     = data.aws_s3_bucket.photos.bucket == var.persist_photo_bucket_name && data.aws_s3_bucket.photos.bucket != data.aws_s3_bucket.backup.bucket
    error_message = "写真用バケットを、変数 persist_photo_bucket_name の名前で data から引いていない"
  }
}

# PH4：バックアップ用と同じ名前を書いたら、plan で止まる（バックアップ用のポリシーを上書きしないように）
run "PH4_same_name_as_backup_is_rejected" {
  command = plan

  variables {
    persist_photo_bucket_name = "cookshare-backup-test"
  }

  expect_failures = [aws_s3_bucket_policy.photos]
}

# PH5：EC2 のロールは、photos/* に置く・消すと、photos/ の一覧と、バージョン管理の状態を読む（掃除の前の確かめ。4-1 の R4）だけ。
# 読む（GetObject）・古い版を消す権限はない
run "PH5_iam_photos_minimum" {
  command = apply

  assert {
    condition     = join(",", sort(flatten([for s in jsondecode(aws_iam_role_policy.app.policy).Statement : s.Action if anytrue([for r in flatten([s.Resource]) : startswith(r, "arn:aws:s3:::cookshare-photos-test")])]))) == "s3:DeleteObject,s3:GetBucketVersioning,s3:ListBucket,s3:PutObject"
    error_message = "写真用バケットへの権限が、PutObject・DeleteObject・ListBucket・GetBucketVersioning の 4 つだけではない"
  }

  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.app.policy).Statement : s if join(",", sort(flatten([s.Action]))) == "s3:DeleteObject,s3:PutObject" && join(",", flatten([s.Resource])) == "arn:aws:s3:::cookshare-photos-test/photos/*"]) == 1
    error_message = "PutObject・DeleteObject の対象が、写真用バケットの photos/* だけの Statement が 1 つない"
  }

  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.app.policy).Statement : s if join(",", flatten([s.Action])) == "s3:ListBucket" && join(",", flatten([s.Resource])) == "arn:aws:s3:::cookshare-photos-test" && jsonencode(s.Condition) == jsonencode({ StringLike = { "s3:prefix" = ["photos/*"] } })]) == 1
    error_message = "写真の一覧が、写真用バケットに ListBucket だけ・s3:prefix が photos/* の Statement になっていない"
  }

  assert {
    condition     = alltrue([for s in jsondecode(aws_iam_role_policy.app.policy).Statement : join(",", flatten([s.Resource])) == "arn:aws:s3:::cookshare-photos-test/photos/*" if contains(flatten([s.Action]), "s3:DeleteObject")])
    error_message = "DeleteObject が、写真の photos/* 以外にも付いている（バックアップを消せてはいけない）"
  }
}

# PH6：CloudFront の /photos/* は、OAC で写真用 S3 から配る。札などは S3 に渡さない
run "PH6_cloudfront_photos_behavior" {
  command = apply

  assert {
    condition     = length(aws_cloudfront_distribution.main.origin) == 2 && length([for o in aws_cloudfront_distribution.main.origin : o if o.origin_id == "photos" && o.domain_name == "cookshare-photos-test.s3.ap-southeast-2.amazonaws.com" && o.origin_access_control_id == aws_cloudfront_origin_access_control.photos.id && length(o.vpc_origin_config) == 0 && length(o.custom_origin_config) == 0 && (o.origin_path == null || o.origin_path == "")]) == 1
    error_message = "写真の origin（リージョンの S3 の名前・OAC・origin_path なし）がない、または origin が 2 つではない"
  }

  assert {
    condition     = length([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b if b.path_pattern == "/photos/*" && b.target_origin_id == "photos" && join(",", sort(tolist(b.allowed_methods))) == "GET,HEAD" && join(",", sort(tolist(b.cached_methods))) == "GET,HEAD" && b.viewer_protocol_policy == "redirect-to-https" && b.cache_policy_id == "658327ea-f89d-4fab-a63d-7e88639e58f6" && b.response_headers_policy_id == "67f7725c-6f97-4210-82d7-5512b31e9d03" && (b.origin_request_policy_id == null || b.origin_request_policy_id == "")]) == 1
    error_message = "/photos/* の振る舞い（GET・HEAD だけ・HTTPS・CachingOptimized・安全のヘッダー〔nosniff〕・オリジンリクエストポリシーなし）がちょうど 1 つない"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.target_origin_id == "app" if b.path_pattern != "/photos/*"]) && one(aws_cloudfront_distribution.main.default_cache_behavior).target_origin_id == "app"
    error_message = "写真以外の道（/api/*・/assets/*・既定）が、アプリ以外を向いている"
  }

  assert {
    condition     = aws_cloudfront_origin_access_control.photos.origin_access_control_origin_type == "s3" && aws_cloudfront_origin_access_control.photos.signing_behavior == "always" && aws_cloudfront_origin_access_control.photos.signing_protocol == "sigv4"
    error_message = "OAC が、S3 向け・いつも署名する・sigv4 になっていない"
  }
}

# PH7：バケットポリシーは、この CloudFront にだけ photos/* を読ませる。HTTP は断る。ほかの許可はない
run "PH7_bucket_policy" {
  command = apply

  assert {
    condition     = aws_s3_bucket_policy.photos.bucket == data.aws_s3_bucket.photos.id && length(jsondecode(aws_s3_bucket_policy.photos.policy).Statement) == 2
    error_message = "写真用バケットのポリシーが、写真用バケットに付いた 2 つの文ではない"
  }

  assert {
    condition     = length([for s in jsondecode(aws_s3_bucket_policy.photos.policy).Statement : s if s.Effect == "Allow" && jsonencode(s.Principal) == jsonencode({ Service = "cloudfront.amazonaws.com" }) && join(",", flatten([s.Action])) == "s3:GetObject" && join(",", flatten([s.Resource])) == "arn:aws:s3:::cookshare-photos-test/photos/*" && jsonencode(s.Condition) == jsonencode({ StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.main.arn } })]) == 1
    error_message = "許可が「この CloudFront（AWS:SourceArn）にだけ photos/* の GetObject」になっていない"
  }

  assert {
    condition     = length([for s in jsondecode(aws_s3_bucket_policy.photos.policy).Statement : s if s.Effect == "Allow"]) == 1
    error_message = "許可（Allow）の文が 1 つではない"
  }

  assert {
    condition     = length([for s in jsondecode(aws_s3_bucket_policy.photos.policy).Statement : s if s.Effect == "Deny" && s.Principal == "*" && join(",", flatten([s.Action])) == "s3:*" && join(",", sort(flatten([s.Resource]))) == "arn:aws:s3:::cookshare-photos-test,arn:aws:s3:::cookshare-photos-test/*" && jsonencode(s.Condition) == jsonencode({ Bool = { "aws:SecureTransport" = "false" } })]) == 1
    error_message = "HTTP（SecureTransport=false）を、バケットと中身の両方に断る文がない"
  }
}

# PH8：サーバーの unit に、写真の置き場（S3）を渡す。手元用のフォルダの指定は付けない（両方あると起動しない）
run "PH8_unit_environment" {
  command = apply

  assert {
    condition     = alltrue([for p in ["(?m)^Environment=COOKSHARE_PHOTO_BUCKET=cookshare-photos-test\r?$", "(?m)^Environment=COOKSHARE_PHOTO_REGION=ap-southeast-2\r?$"] : can(regex(p, try(regex("(?s)/etc/systemd/system/cookshare[.]service[^\n]*<<-?[ \t]*['\"]?[A-Z_]+['\"]?\r?\n(.*?)\n[ \t]*[A-Z_]+\r?\n", aws_instance.app.user_data)[0], "")))])
    error_message = "cookshare.service の Environment に、COOKSHARE_PHOTO_BUCKET と COOKSHARE_PHOTO_REGION=ap-southeast-2 がない"
  }

  assert {
    condition     = !strcontains(aws_instance.app.user_data, "COOKSHARE_PHOTO_DIR")
    error_message = "COOKSHARE_PHOTO_DIR が user_data にある（手元用。S3 の指定と両方あると起動しない）"
  }
}

# PH10：写真用の名前に、app 自身のプログラム用・ログ用の名前を書いたら止まる（app の destroy で写真が全部消えるため）
run "PH10_programs_bucket_name_is_rejected" {
  command = plan

  variables {
    persist_photo_bucket_name = "cookshare-programs-123456789012"
  }

  expect_failures = [aws_s3_bucket_policy.photos]
}

run "PH10_logs_bucket_name_is_rejected" {
  command = plan

  variables {
    persist_photo_bucket_name = "cookshare-cflogs-123456789012"
  }

  expect_failures = [aws_s3_bucket_policy.photos]
}

# PH11：写真用の名前に「.」は使えない（S3 の HTTPS の名前と合わないことがある）
run "PH11_dot_in_photo_bucket_name_is_rejected" {
  command = plan

  variables {
    persist_photo_bucket_name = "cookshare.photos"
  }

  expect_failures = [var.persist_photo_bucket_name]
}

# PH12：役割の目印（persist が付けるタグ cookshare:role）で、名前の入れちがえを plan で止める（バケットが空でも）
run "PH12_looks_up_buckets_by_role_tag" {
  command = plan

  assert {
    condition = alltrue([
      for pair in [[data.aws_resourcegroupstaggingapi_resources.backup_role, "backup"], [data.aws_resourcegroupstaggingapi_resources.photos_role, "photos"]] :
      one(pair[0].tag_filter).key == "cookshare:role" && toset(one(pair[0].tag_filter).values) == toset([pair[1]]) && toset(pair[0].resource_type_filters) == toset(["s3:bucket"])
    ])
    error_message = "役割の目印の探し方がちがう（キー cookshare:role・値 backup / photos・種類 s3:bucket）"
  }
}

run "PH12_photo_name_with_backup_role_is_rejected" {
  command = plan

  override_data {
    target = data.aws_resourcegroupstaggingapi_resources.photos_role
    values = {
      resource_tag_mapping_list = [{ resource_arn = "arn:aws:s3:::cookshare-other-bucket" }]
    }
  }

  expect_failures = [aws_s3_bucket_policy.photos]
}

run "PH12_no_bucket_with_photo_role_is_rejected" {
  command = plan

  override_data {
    target = data.aws_resourcegroupstaggingapi_resources.photos_role
    values = {
      resource_tag_mapping_list = []
    }
  }

  expect_failures = [aws_s3_bucket_policy.photos]
}

run "PH12_backup_name_without_backup_role_is_rejected" {
  command = plan

  override_data {
    target = data.aws_resourcegroupstaggingapi_resources.backup_role
    values = {
      resource_tag_mapping_list = [{ resource_arn = "arn:aws:s3:::cookshare-photos-test" }]
    }
  }

  expect_failures = [aws_iam_role_policy.app]
}

run "PH12_no_bucket_with_backup_role_is_rejected" {
  command = plan

  override_data {
    target = data.aws_resourcegroupstaggingapi_resources.backup_role
    values = {
      resource_tag_mapping_list = []
    }
  }

  expect_failures = [aws_iam_role_policy.app]
}
