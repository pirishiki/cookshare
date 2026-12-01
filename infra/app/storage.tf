# プログラム用 S3 と CloudFront のログ用 S3（docs/infrastructure.md の 3 節）。どちらも app の片づけで消える。
# バックアップ用 S3 は infra/persist が作る（ここでは作らない）。

# ---------------------------------------------------------------- persist のバケットの役割を確かめる
# persist_bucket_name と persist_photo_bucket_name を入れちがえて書くと、写真用が空の間は、起動のときの戻しも気づけない。
# そこで persist が付けた役割のタグ（cookshare:role）でバケットを探し、書いた名前のバケットがその中になければ plan で止める。
# タグを読めないときも plan が失敗する（黙って通らない）。plan を打つユーザー自身のサインインに tag:GetResources が要る（EC2 の権限は増えない）
data "aws_resourcegroupstaggingapi_resources" "backup_role" {
  resource_type_filters = ["s3:bucket"]

  tag_filter {
    key    = "cookshare:role"
    values = ["backup"]
  }
}

data "aws_resourcegroupstaggingapi_resources" "photos_role" {
  resource_type_filters = ["s3:bucket"]

  tag_filter {
    key    = "cookshare:role"
    values = ["photos"]
  }
}

# ---------------------------------------------------------------- プログラム用（programs/）
# ユーザー自身のサインインで、Go の実行ファイルと戻し・バックアップの script を programs/ に置く（D3・5.2・5.4）。
# EC2 は最初の起動で取る（読むだけ）。
# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0089（アクセスのログなし）：置くのはユーザーだけ・読むのは EC2 だけ。ログ用のバケットが増えるため取らない
#   AVD-AWS-0090（バージョン管理なし）：中身は手元のビルドと Git の script からいつでも作り直せる。片づけで消す入れ物
#trivy:ignore:AVD-AWS-0089
#trivy:ignore:AVD-AWS-0090
resource "aws_s3_bucket" "programs" {
  bucket = local.programs_bucket_name

  # 片づけ（5.1）で中身ごと消す
  force_destroy = true
}

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0132（自分の KMS キーなし）：S3 の標準の暗号化（AES256）で足りる。自分のキーは月 1 USD と、EC2 のロールに kms の権限が要る
#trivy:ignore:AVD-AWS-0132
resource "aws_s3_bucket_server_side_encryption_configuration" "programs" {
  bucket = aws_s3_bucket.programs.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "programs" {
  bucket = aws_s3_bucket.programs.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# 途中で止まった分割アップロードのかけらだけを 7 日で消す（置いたプログラムは消さない。expiration は書かない）
resource "aws_s3_bucket_lifecycle_configuration" "programs" {
  bucket = aws_s3_bucket.programs.id

  rule {
    id     = "abort-incomplete-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

resource "aws_s3_bucket_policy" "programs" {
  bucket = aws_s3_bucket.programs.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.programs.arn, "${aws_s3_bucket.programs.arn}/*"]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      }
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.programs]
}

# ---------------------------------------------------------------- 写真用（バケットは persist。ここはポリシーだけ）
# CloudFront（この配信だけ）に photos/* を読ませる。配信の番号が要るので app 側で付ける。
# app を destroy すると、このポリシーも消える（バケットは公開ブロックで非公開のまま。HTTP を断る文は、次の apply で戻る）。
# 公開ブロックは persist が先に付けている。Principal がサービスで SourceArn を絞るので「公開」には当たらない
resource "aws_s3_bucket_policy" "photos" {
  bucket = data.aws_s3_bucket.photos.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowThisCloudFrontRead"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${data.aws_s3_bucket.photos.arn}/photos/*"
        Condition = {
          StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.main.arn }
        }
      },
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [data.aws_s3_bucket.photos.arn, "${data.aws_s3_bucket.photos.arn}/*"]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      }
    ]
  })

  lifecycle {
    precondition {
      condition     = contains([for r in data.aws_resourcegroupstaggingapi_resources.photos_role.resource_tag_mapping_list : r.resource_arn], data.aws_s3_bucket.photos.arn)
      error_message = "persist_photo_bucket_name のバケットに、写真用の目印（タグ cookshare:role = photos）がありません。バックアップ用と名前を入れちがえていないかを確かめてください。目印は infra/persist の apply で付きます（付けた直後は、少し待って plan し直す）。"
    }

    # 同じ名前を書くと、バックアップ用のポリシーを上書きしてしまう
    precondition {
      condition     = var.persist_photo_bucket_name != var.persist_bucket_name
      error_message = "persist_photo_bucket_name が persist_bucket_name と同じです。写真用バケットの名前を書いてください。"
    }

    # app 自身のバケットは destroy で中身ごと消える（force_destroy）。写真を入れてはいけない
    precondition {
      condition     = var.persist_photo_bucket_name != local.programs_bucket_name && var.persist_photo_bucket_name != local.cf_logs_bucket_name
      error_message = "persist_photo_bucket_name が、プログラム用か CloudFront のログ用の名前です。写真用バケットの名前を書いてください。"
    }
  }
}

# ---------------------------------------------------------------- CloudFront のログ用（14 日で消える）
# 旧式の標準ログは ACL で書き込むので、Object Ownership は BucketOwnerPreferred（ACL を有効）にする（D7）。
# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0089（このバケット自身へのアクセスのログなし）：ログのログを取ると、もう 1 つバケットが要る
#   AVD-AWS-0090（バージョン管理なし）：14 日で消すログで、古い版を残す理由がない（3 節の決め）
#trivy:ignore:AVD-AWS-0089
#trivy:ignore:AVD-AWS-0090
resource "aws_s3_bucket" "cloudfront_logs" {
  bucket = local.cf_logs_bucket_name

  # 片づけ（5.1）でログごと消す
  force_destroy = true
}

resource "aws_s3_bucket_ownership_controls" "cloudfront_logs" {
  bucket = aws_s3_bucket.cloudfront_logs.id

  rule {
    object_ownership = "BucketOwnerPreferred"
  }
}

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0132（自分の KMS キーなし）：CloudFront の旧式の標準ログは、自分の KMS キー（SSE-KMS）のバケットに書けない
#trivy:ignore:AVD-AWS-0132
resource "aws_s3_bucket_server_side_encryption_configuration" "cloudfront_logs" {
  bucket = aws_s3_bucket.cloudfront_logs.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# 公開ブロックは 4 つとも有効。CloudFront のログ配達の相手（特定のアカウント）への ACL の許可は「公開」ではないので、止まらない
resource "aws_s3_bucket_public_access_block" "cloudfront_logs" {
  bucket = aws_s3_bucket.cloudfront_logs.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# 利用者の IP・クエリ文字列・User-Agent が入るので、14 日で消す（D8）
resource "aws_s3_bucket_lifecycle_configuration" "cloudfront_logs" {
  bucket = aws_s3_bucket.cloudfront_logs.id

  rule {
    id     = "expire-logs"
    status = "Enabled"

    filter {}

    expiration {
      days = 14
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

resource "aws_s3_bucket_policy" "cloudfront_logs" {
  bucket = aws_s3_bucket.cloudfront_logs.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.cloudfront_logs.arn, "${aws_s3_bucket.cloudfront_logs.arn}/*"]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      }
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.cloudfront_logs]
}
