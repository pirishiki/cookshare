# CookShare のアプリ側（docs/infrastructure.md の 1・3・5.4 節）。部品はファイルを分けて書いた：
#   network.tf（VPC・門番）／storage.tf（プログラム用・ログ用 S3）／iam.tf／compute.tf（EC2・起動のしくみ）／
#   edge.tf（VPC オリジン・CloudFront）／monitor.tf（ロググループ・アラーム・SNS）
# バックアップ用 S3 は infra/persist が作る。ここでは名前で探すだけ（作らない・消さない）。

data "aws_caller_identity" "current" {}

# バックアップ用 S3 を名前で探す。名前をまちがえると plan の時点で止まる
# （まちがった名前の空のバケットを新しく作って、戻しが「最初のデプロイ」と取り違える経路をなくす。5.4）
data "aws_s3_bucket" "backup" {
  bucket = var.persist_bucket_name
}

# 写真用 S3 も persist が作る（ここでは名前で探すだけ。作らない・消さない）
data "aws_s3_bucket" "photos" {
  bucket = var.persist_photo_bucket_name
}

locals {
  region     = "ap-southeast-2"
  account_id = data.aws_caller_identity.current.account_id

  # S3 の名前は世界で 1 つなので、アカウント番号を付ける（番号は Git に書かず、ここで引く）
  programs_bucket_name = "cookshare-programs-${local.account_id}"
  cf_logs_bucket_name  = "cookshare-cflogs-${local.account_id}"

  # JWT_SECRET の置き場所（SSM Parameter Store）。Terraform は入れ物を作らない（D5。値が tfstate に入るため）
  secret_param_name = "/cookshare/jwt-secret"

  # 動かす EC2 の札（SSM Parameter Store。値は EC2 の ID。docs/scenarios-restore.md の 9 節）。restore.sh が書き、backup.sh が読む。
  # Terraform は入れ物を作らない（restore が put-parameter --overwrite で作る）。名前は 2 つの script の既定値と同じ
  active_param_name = "/cookshare/active-instance"

  # CloudFront の URL（SSM Parameter Store。秘密ではない）。Terraform が edge.tf で書き、死活の見張りが毎回読む
  # （docs/scenarios-terraform.md の「CloudFront を通した見張り」。起動の台本に URL を入れると CloudFront と EC2 が互いを待つ輪になる）
  edge_param_name = "/cookshare/edge-url"

  # CloudFront の管理されたポリシー（AWS が用意したもの）。ID を直接書く。4 つとも 2026-11-15 に aws cloudfront get-…-policy で名前を確かめた（security_headers は最初の写しまちがいで apply が失敗した）
  cf_policy = {
    caching_disabled          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # CachingDisabled
    caching_optimized         = "658327ea-f89d-4fab-a63d-7e88639e58f6" # CachingOptimized
    all_viewer_except_host    = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # AllViewerExceptHostHeader
    security_headers_response = "67f7725c-6f97-4210-82d7-5512b31e9d03" # Managed-SecurityHeadersPolicy
  }
}
