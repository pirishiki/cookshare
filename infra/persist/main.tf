# バックアップ用の S3（docs/infrastructure.md の 3 節「S3（バックアップ用・別の Terraform）」と 4 節）。
# infra/app とは別の台帳にして、アプリを destroy しても残す。ここには S3 の部品だけを置き、app の部品を参照しない。

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0089（このバケットへのアクセスのログを取らない）：中身は backups/cookshare.db の 1 つで、読み書きするのは EC2 のロールとユーザー自身だけ。
#     ログ用のバケットがもう 1 つ要り、費用と片づけが増えるため取らない（7 節「作らないもの」と同じ考え）
#trivy:ignore:AVD-AWS-0089
resource "aws_s3_bucket" "backup" {
  bucket = var.bucket_name

  # 消すと、最大 14 日ぶんのバックアップがすべて消える。destroy は止める（4 節。消すかどうかはユーザーが手で決める。5.1 の 7）
  lifecycle {
    prevent_destroy = true
  }
}

# バージョン管理あり（Enabled）。戻しの script は「版が 1 つもない」を最初のデプロイと見るので、
# 無効・停止にすると、データが消えた状態が「最初」に見える（4.2 の 1）。Suspended にする設定は書かない
resource "aws_s3_bucket_versioning" "backup" {
  bucket = aws_s3_bucket.backup.id

  versioning_configuration {
    status = "Enabled"
  }

  # この部品だけを消すと、バケットは残っても新しい版が残らなくなる（AWS 側は Suspended になる）。destroy は止める
  lifecycle {
    prevent_destroy = true
  }
}

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0132（自分の KMS キーで暗号化しない）：S3 の標準の暗号化（SSE-S3・AES256）で、保存時の暗号化はある。
#     自分のキーは月 1 USD かかり、EC2 のロールに kms の権限も要る（3 節の IAM は KMS の権限を足さない決め）
#trivy:ignore:AVD-AWS-0132
resource "aws_s3_bucket_server_side_encryption_configuration" "backup" {
  bucket = aws_s3_bucket.backup.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "backup" {
  bucket = aws_s3_bucket.backup.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# 古い版だけを 14 日で消す（今の版を消す expiration は書かない。最新のバックアップは消えない）。
# 削除マーカーの掃除（expired_object_delete_marker）もしない：古い版が消えたあとに削除マーカーまで消えると、
# 「消された」跡がなくなり、戻しの script が「版が 1 つもない＝最初のデプロイ」と取り違えて空の DB で始めるため。
# 削除マーカーは大きさ 0 で、費用はほぼかからない（docs/infrastructure.md の 3.3 に書いた）
resource "aws_s3_bucket_lifecycle_configuration" "backup" {
  bucket = aws_s3_bucket.backup.id

  rule {
    id     = "expire-old-versions"
    status = "Enabled"

    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 14
    }

    # 途中で止まった分割アップロードのかけらを消す（見えないまま費用がかかり続けないように。今の版には関係しない）
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  # バージョン管理が先に有効になってから、古い版の規則を付ける
  depends_on = [aws_s3_bucket_versioning.backup]
}

# 暗号化されていない通信（HTTP）を断る
resource "aws_s3_bucket_policy" "backup" {
  bucket = aws_s3_bucket.backup.id

  # IAM の文書は jsonencode で書く（terraform test の偽の provider でも中身を確かめられるように）
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.backup.arn, "${aws_s3_bucket.backup.arn}/*"]
        Condition = {
          Bool = { "aws:SecureTransport" = "false" }
        }
      }
    ]
  })

  # 公開ブロックを先に付けてから、ポリシーを付ける
  depends_on = [aws_s3_bucket_public_access_block.backup]
}
