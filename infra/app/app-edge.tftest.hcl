# infra/app/ の落ちるテスト その 1：入口と通路（CloudFront・VPC オリジン・ログ用 S3・プログラム用 S3）
# 場面は docs/scenarios-terraform.md の A1〜A8・E12・E13・T4（テストできる部分）。
# 実装側との約束は、この先頭と app-server.tftest.hcl・app-boot.tftest.hcl・app-monitor.tftest.hcl の先頭に書いてある。
#
# 変数（すべて既定値なし。下の variables で与える）
#   persist_bucket_name … infra/persist が作ったバックアップ用バケットの名前（data "aws_s3_bucket" で探す）
#   alert_email         … 失敗の知らせの送り先
#   ami_id              … EC2 の AMI（ID で固定）
#
# 資源の名前の約束（この名前で作る）
#   aws_cloudfront_distribution.main            入口。ordered_cache_behavior に /api/* と /assets/*
#   aws_cloudfront_vpc_origin.app               VPC オリジン（EC2 を指す）
#   aws_instance.app                            EC2
#   aws_subnet.public                           公開サブネット（ap-southeast-2a）
#   aws_s3_bucket.cloudfront_logs（＋ _ownership_controls・_lifecycle_configuration・_public_access_block・
#       _server_side_encryption_configuration・_policy の .cloudfront_logs）
#   aws_s3_bucket.programs（＋ _public_access_block・_server_side_encryption_configuration・_policy・_lifecycle_configuration の .programs）
#   data.aws_s3_bucket.backup                   バックアップ用バケットを名前で探す（resource では作らない）
# CloudFront の「管理されたポリシー」は、次の ID を直接書く（偽物の provider では名前引きの data が区別できないため）
#   CachingDisabled                4135ea2d-6df8-44a3-9df3-4b5a84be39ad
#   CachingOptimized               658327ea-f89d-4fab-a63d-7e88639e58f6
#   AllViewerExceptHostHeader      b689b0a8-53d0-40ab-baf2-68738e2966ac
#   Managed-SecurityHeadersPolicy  67f7725c-6f97-4210-82d7-5512b31e9d03
#
# command = apply にしている理由：資源の arn・id は plan では「あとで決まる」になり、中身が読めないため。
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

# A1：/api/* の allowed_methods は 7 つ全部、cached_methods は GET・HEAD
run "A1_api_allowed_methods" {
  command = apply

  assert {
    condition     = length([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b if b.path_pattern == "/api/*"]) == 1
    error_message = "/api/* の振る舞い（ordered_cache_behavior）がちょうど 1 つない"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : toset(b.allowed_methods) == toset(["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]) if b.path_pattern == "/api/*"])
    error_message = "/api/* の allowed_methods が 7 つ（GET・HEAD・OPTIONS・PUT・POST・PATCH・DELETE）全部ではない（既定の GET・HEAD だけだと登録・投稿・編集・削除が全部 403）"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : toset(b.cached_methods) == toset(["GET", "HEAD"]) if b.path_pattern == "/api/*"])
    error_message = "/api/* の cached_methods が GET・HEAD ではない"
  }
}

# A2：/api/* はキャッシュしない（CachingDisabled）＋ Authorization を EC2 まで渡す（AllViewerExceptHostHeader）
run "A2_api_cache_and_origin_request" {
  command = apply

  assert {
    condition     = length([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b if b.path_pattern == "/api/*"]) == 1
    error_message = "/api/* の振る舞いがない（「ない」の確かめが空振りになるのを防ぐ）"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.cache_policy_id == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" if b.path_pattern == "/api/*"])
    error_message = "/api/* のキャッシュポリシーが CachingDisabled（4135ea2d-6df8-44a3-9df3-4b5a84be39ad）ではない（返事が古いまま残る）"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.origin_request_policy_id == "b689b0a8-53d0-40ab-baf2-68738e2966ac" if b.path_pattern == "/api/*"])
    error_message = "/api/* のオリジンリクエストポリシーが AllViewerExceptHostHeader（b689b0a8-53d0-40ab-baf2-68738e2966ac）ではない（Authorization が EC2 に届かない）"
  }
}

# A3：/assets/* は長くキャッシュ（CachingOptimized）。既定の振る舞いは CachingDisabled（index.html が古いまま残らない）
run "A3_assets_and_default_cache" {
  command = apply

  assert {
    condition     = length([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b if b.path_pattern == "/assets/*"]) == 1
    error_message = "/assets/* の振る舞いがちょうど 1 つない"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.cache_policy_id == "658327ea-f89d-4fab-a63d-7e88639e58f6" if b.path_pattern == "/assets/*"])
    error_message = "/assets/* のキャッシュポリシーが CachingOptimized（658327ea-f89d-4fab-a63d-7e88639e58f6）ではない"
  }

  assert {
    condition     = length(aws_cloudfront_distribution.main.default_cache_behavior) == 1
    error_message = "既定の振る舞い（default_cache_behavior）がちょうど 1 つない"
  }

  assert {
    condition     = one(aws_cloudfront_distribution.main.default_cache_behavior).cache_policy_id == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    error_message = "既定の振る舞いのキャッシュポリシーが CachingDisabled ではない（index.html が古いまま残る）"
  }
}

# A4：HTTP は HTTPS に移す。3 つの振る舞いすべて
run "A4_redirect_to_https" {
  command = apply

  assert {
    condition     = length(aws_cloudfront_distribution.main.ordered_cache_behavior) >= 2
    error_message = "ordered_cache_behavior が 2 つ（/api/*・/assets/*）ない（「全部が」の確かめが空振りになるのを防ぐ）"
  }

  assert {
    condition     = one(aws_cloudfront_distribution.main.default_cache_behavior).viewer_protocol_policy == "redirect-to-https"
    error_message = "既定の振る舞いの viewer_protocol_policy が redirect-to-https ではない"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.viewer_protocol_policy == "redirect-to-https"])
    error_message = "redirect-to-https でない ordered_cache_behavior がある"
  }
}

# A5：安全のヘッダー（Managed-SecurityHeadersPolicy）を 3 つの振る舞いすべてに付ける
run "A5_security_headers_policy" {
  command = apply

  assert {
    condition     = one(aws_cloudfront_distribution.main.default_cache_behavior).response_headers_policy_id == "67f7725c-6f97-4210-82d7-5512b31e9d03"
    error_message = "既定の振る舞いに Managed-SecurityHeadersPolicy（67f7725c-6f97-4210-82d7-5512b31e9d03）が付いていない"
  }

  assert {
    condition     = length(aws_cloudfront_distribution.main.ordered_cache_behavior) >= 2 && alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.response_headers_policy_id == "67f7725c-6f97-4210-82d7-5512b31e9d03"])
    error_message = "Managed-SecurityHeadersPolicy が付いていない ordered_cache_behavior がある"
  }
}

# A6：独自ドメイン・証明書・WAF・Lambda@Edge を作らない（資源の種類の数えは infra-static.sh）
run "A6_no_custom_domain_waf_edge" {
  command = apply

  assert {
    condition     = aws_cloudfront_distribution.main.enabled == true
    error_message = "CloudFront が enabled ではない（「ない」の確かめが空振りになるのを防ぐ）"
  }

  assert {
    condition     = try(length(aws_cloudfront_distribution.main.aliases), 0) == 0
    error_message = "独自ドメイン（aliases）が入っている。既定のアドレス（cloudfront.net）を使う決め"
  }

  assert {
    condition     = length(aws_cloudfront_distribution.main.viewer_certificate) == 1 && one(aws_cloudfront_distribution.main.viewer_certificate).cloudfront_default_certificate == true && one(aws_cloudfront_distribution.main.viewer_certificate).acm_certificate_arn == null
    error_message = "既定の証明書（cloudfront_default_certificate = true）ではない、または ACM の証明書を指している"
  }

  assert {
    condition     = aws_cloudfront_distribution.main.web_acl_id == null || aws_cloudfront_distribution.main.web_acl_id == ""
    error_message = "WAF（web_acl_id）が付いている。作らない決め"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : length(b.lambda_function_association) == 0])
    error_message = "Lambda@Edge（lambda_function_association）が付いている振る舞いがある。使えない決め"
  }

  assert {
    condition     = length(one(aws_cloudfront_distribution.main.default_cache_behavior).lambda_function_association) == 0
    error_message = "既定の振る舞いに Lambda@Edge が付いている"
  }
}

# A7：VPC オリジンは EC2 を指す・ポート 8080・http-only。CloudFront の origin もその VPC オリジンを使う
# 1-5 で本物の AWS に試して分かった（2026-11-15）：CloudFront が使っている VPC オリジンは、更新も削除もできない
# （CannotUpdateEntityWhileInUse）。EC2 を作り直すと arn が変わるので、「更新」ではなく「新しい名前の VPC オリジンを先に作り、
# CloudFront を付けかえてから古いものを消す」形にする。名前に EC2 の ID を入れて、作り直しのたびに別の名前にする
run "A7_vpc_origin_name_follows_instance" {
  command = apply

  assert {
    condition     = strcontains(one(aws_cloudfront_vpc_origin.app.vpc_origin_endpoint_config).name, aws_instance.app.id)
    error_message = "VPC オリジンの名前に EC2 の ID（aws_instance.app.id）が入っていない（作り直しのとき、同じ名前のまま更新しようとして AWS に断られる）"
  }
}

run "A7_vpc_origin" {
  command = apply

  assert {
    condition     = length(aws_cloudfront_vpc_origin.app.vpc_origin_endpoint_config) == 1
    error_message = "VPC オリジンの vpc_origin_endpoint_config がちょうど 1 つない"
  }

  assert {
    condition     = one(aws_cloudfront_vpc_origin.app.vpc_origin_endpoint_config).arn == aws_instance.app.arn
    error_message = "VPC オリジンが EC2（aws_instance.app）を指していない"
  }

  assert {
    condition     = one(aws_cloudfront_vpc_origin.app.vpc_origin_endpoint_config).http_port == 8080
    error_message = "VPC オリジンの http_port が 8080 ではない（Go のサーバーは :8080）"
  }

  assert {
    condition     = one(aws_cloudfront_vpc_origin.app.vpc_origin_endpoint_config).origin_protocol_policy == "http-only"
    error_message = "VPC オリジンの origin_protocol_policy が http-only ではない（EC2 は HTTPS を話さない）"
  }

  assert {
    condition     = length([for o in aws_cloudfront_distribution.main.origin : o if length(o.vpc_origin_config) == 1]) == 1
    error_message = "CloudFront の origin に、VPC オリジンを使うもの（vpc_origin_config）がちょうど 1 つない"
  }

  assert {
    condition     = alltrue([for o in aws_cloudfront_distribution.main.origin : one(o.vpc_origin_config).vpc_origin_id == aws_cloudfront_vpc_origin.app.id if length(o.vpc_origin_config) == 1])
    error_message = "CloudFront の origin が、aws_cloudfront_vpc_origin.app を指していない"
  }

  assert {
    condition     = join(",", sort([for o in aws_cloudfront_distribution.main.origin : o.origin_id])) == "app,photos" && alltrue([for b in aws_cloudfront_distribution.main.ordered_cache_behavior : b.target_origin_id == (b.path_pattern == "/photos/*" ? "photos" : "app")]) && one(aws_cloudfront_distribution.main.default_cache_behavior).target_origin_id == "app" && alltrue([for o in aws_cloudfront_distribution.main.origin : length(o.vpc_origin_config) == (o.origin_id == "app" ? 1 : 0)])
    error_message = "origin がアプリ（VPC オリジン）と写真の 2 つで、/photos/* だけが写真・ほかの道はアプリを向く形になっていない"
  }
}

# A8：CloudFront のログ用 S3（旧式の標準ログ）。ログの送り先・14 日で消える・ACL 有効・force_destroy
run "A8_cloudfront_log_bucket" {
  command = apply

  assert {
    condition     = length(aws_cloudfront_distribution.main.logging_config) == 1 && one(aws_cloudfront_distribution.main.logging_config).bucket == aws_s3_bucket.cloudfront_logs.bucket_domain_name
    error_message = "CloudFront の logging_config が、ログ用 S3（aws_s3_bucket.cloudfront_logs）を指していない"
  }

  assert {
    condition     = aws_s3_bucket.cloudfront_logs.force_destroy == true
    error_message = "ログ用 S3 の force_destroy が true ではない（片づけで消せない）"
  }

  assert {
    condition     = length(aws_s3_bucket_ownership_controls.cloudfront_logs.rule) == 1 && one(aws_s3_bucket_ownership_controls.cloudfront_logs.rule).object_ownership == "BucketOwnerPreferred"
    error_message = "ログ用 S3 の Object Ownership が BucketOwnerPreferred（ACL を有効）ではない（旧式のログが書き込めない）"
  }

  assert {
    condition     = length(aws_s3_bucket_lifecycle_configuration.cloudfront_logs.rule) >= 1 && contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.cloudfront_logs.rule : [for e in r.expiration : e.days]]), 14)
    error_message = "ログ用 S3 に、14 日で自動削除する expiration がない"
  }

  assert {
    condition     = alltrue([for r in aws_s3_bucket_lifecycle_configuration.cloudfront_logs.rule : r.status == "Enabled"])
    error_message = "ログ用 S3 のライフサイクル rule に Enabled でないものがある"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.cloudfront_logs.block_public_acls && aws_s3_bucket_public_access_block.cloudfront_logs.block_public_policy && aws_s3_bucket_public_access_block.cloudfront_logs.ignore_public_acls && aws_s3_bucket_public_access_block.cloudfront_logs.restrict_public_buckets
    error_message = "ログ用 S3 の公開ブロック 4 つが全部 true ではない"
  }

  assert {
    condition     = length(aws_s3_bucket_server_side_encryption_configuration.cloudfront_logs.rule) >= 1
    error_message = "ログ用 S3 に暗号化の設定がない"
  }
}

run "A8_cloudfront_log_bucket_secure_transport" {
  command = apply

  assert {
    condition     = length(flatten([jsondecode(aws_s3_bucket_policy.cloudfront_logs.policy).Statement])) >= 1
    error_message = "ログ用 S3 のバケットポリシーに Statement がない"
  }

  assert {
    condition     = length([for s in flatten([jsondecode(aws_s3_bucket_policy.cloudfront_logs.policy).Statement]) : s if s.Effect == "Deny" && can(regex("\"aws:SecureTransport\":\"?false\"?", jsonencode(s.Condition)))]) >= 1
    error_message = "ログ用 S3 に、SecureTransport=false を断る Deny がない"
  }
}

# E12：プログラム用 S3。暗号化・公開しない・SecureTransport を断る・force_destroy
run "E12_programs_bucket" {
  command = apply

  assert {
    condition     = aws_s3_bucket.programs.force_destroy == true
    error_message = "プログラム用 S3 の force_destroy が true ではない（片づけで消せない）"
  }

  assert {
    condition     = length(aws_s3_bucket_server_side_encryption_configuration.programs.rule) >= 1
    error_message = "プログラム用 S3 に暗号化の設定がない"
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.programs.block_public_acls && aws_s3_bucket_public_access_block.programs.block_public_policy && aws_s3_bucket_public_access_block.programs.ignore_public_acls && aws_s3_bucket_public_access_block.programs.restrict_public_buckets
    error_message = "プログラム用 S3 の公開ブロック 4 つが全部 true ではない"
  }

  assert {
    condition     = length(flatten([jsondecode(aws_s3_bucket_policy.programs.policy).Statement])) >= 1 && length([for s in flatten([jsondecode(aws_s3_bucket_policy.programs.policy).Statement]) : s if s.Effect == "Deny" && can(regex("\"aws:SecureTransport\":\"?false\"?", jsonencode(s.Condition)))]) >= 1
    error_message = "プログラム用 S3 に、SecureTransport=false を断る Deny がない"
  }
}

# E12・A8：途中で止まった分割アップロードのかけらを 7 日で消す（プログラム用・ログ用。バックアップ用は persist の P2）。
# 設計書 3.3 に「3 つの S3 すべて」と書いた決め（PR⑩ レビュー #8）
run "E12_A8_abort_incomplete_multipart" {
  command = apply

  assert {
    condition     = contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.programs.rule : [for a in r.abort_incomplete_multipart_upload : a.days_after_initiation] if r.status == "Enabled"]), 7)
    error_message = "プログラム用 S3 に、分割アップロードのかけらを 7 日で消す設定がない"
  }

  assert {
    condition     = length(flatten([for r in aws_s3_bucket_lifecycle_configuration.programs.rule : r.expiration])) == 0
    error_message = "プログラム用 S3 に expiration がある（置いたプログラムが日数で消えると、EC2 の作り直しで取れない）"
  }

  assert {
    condition     = contains(flatten([for r in aws_s3_bucket_lifecycle_configuration.cloudfront_logs.rule : [for a in r.abort_incomplete_multipart_upload : a.days_after_initiation] if r.status == "Enabled"]), 7)
    error_message = "ログ用 S3 に、分割アップロードのかけらを 7 日で消す設定がない"
  }
}

# E13：バックアップ用 S3 は data で名前を引く（app では作らない）。resource が app にないことは infra-static.sh
run "E13_backup_bucket_is_looked_up" {
  command = apply

  assert {
    condition     = data.aws_s3_bucket.backup.bucket == var.persist_bucket_name
    error_message = "バックアップ用 S3 を、変数 persist_bucket_name の名前で data \"aws_s3_bucket\" から引いていない（名前を間違えたとき plan で止まる決め）"
  }

  assert {
    condition     = aws_s3_bucket.programs.bucket != var.persist_bucket_name && aws_s3_bucket.cloudfront_logs.bucket != var.persist_bucket_name
    error_message = "プログラム用・ログ用の S3 の名前が、バックアップ用の名前と同じ（別の入れ物にする決め）"
  }

  assert {
    condition     = aws_s3_bucket.programs.bucket != aws_s3_bucket.cloudfront_logs.bucket
    error_message = "プログラム用とログ用の S3 の名前が同じ"
  }
}

# T4：場所（リージョン）。公開サブネットは ap-southeast-2a。provider が 1 つ・us-east-1 なしは infra-static.sh
run "T4_subnet_in_sydney" {
  command = apply

  assert {
    condition     = aws_subnet.public.availability_zone == "ap-southeast-2a"
    error_message = "公開サブネット（aws_subnet.public）が ap-southeast-2a にない"
  }
}
