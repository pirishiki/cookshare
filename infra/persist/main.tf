# バックアップ用の S3（docs/infrastructure.md の 3 節「S3（バックアップ用・別の Terraform）」と 4 節）。
# infra/app とは別の台帳にして、アプリを destroy しても残す。ここには S3 の部品だけを置き、app の部品を参照しない。

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0089（このバケットへのアクセスのログを取らない）：中身は backups/cookshare.db の 1 つで、読み書きするのは EC2 のロールとユーザー自身だけ。
#     ログ用のバケットがもう 1 つ要り、費用と片づけが増えるため取らない（7 節「作らないもの」と同じ考え）
#trivy:ignore:AVD-AWS-0089
resource "aws_s3_bucket" "backup" {
  bucket = var.bucket_name

  # 役割の目印。infra/app が plan のときにこのタグで探し、app に書いた名前の入れちがえを止める（キーと値は app/storage.tf と同じ）
  tags = { "cookshare:role" = "backup" }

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

# ---------------------------------------------------------------- 写真用（photos/）
# 決まりは docs/photo-design.md の 6 節と docs/infrastructure.md の 3 節「S3（写真用・別の Terraform）」。
# DB のバックアップが写真のキーを指すので、バックアップ用と同じく app を destroy しても残す。
# バケットポリシーはここに作らない：CloudFront にだけ読ませる文には配信の番号が要るので、infra/app が付ける
# （1 つのバケットにポリシーは 1 つだけ。「HTTP を断る」文も app 側の同じポリシーに入れる）
# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0089（アクセスのログなし）：読むのは CloudFront だけで、CloudFront のログを取っている。ログ用のバケットが増えるため取らない
#trivy:ignore:AVD-AWS-0089
resource "aws_s3_bucket" "photos" {
  bucket = var.photo_bucket_name

  tags = { "cookshare:role" = "photos" } # 役割の目印（上のバックアップ用と同じ使い方）

  # 利用者の写真は、手元のビルドからは作り直せない。destroy は止める（消すかどうかはユーザーが手で決める。5.1）
  lifecycle {
    prevent_destroy = true

    precondition {
      condition     = var.photo_bucket_name != var.bucket_name
      error_message = "photo_bucket_name が bucket_name と同じです。写真用には別の名前を書いてください。"
    }
  }
}

# バージョン管理あり：サーバーの掃除は「自分の DB にない、24 時間より古い物」を消す。DB が古いサーバー
# （作り直しが途中で止まった・古い版へ手で戻した）が動くと、使っている写真まで消すので、消した写真を 7 日は戻せるようにする
resource "aws_s3_bucket_versioning" "photos" {
  bucket = aws_s3_bucket.photos.id

  versioning_configuration {
    status = "Enabled"
  }

  # この部品だけを消すと、AWS 側は Suspended になり、消した写真が戻せなくなる。destroy は止める
  lifecycle {
    prevent_destroy = true
  }
}

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0132（自分の KMS キーなし）：SSE-S3 で保存時の暗号化はある。自分のキーは月 1 USD と、CloudFront が読むための鍵の権限が要る
#trivy:ignore:AVD-AWS-0132
resource "aws_s3_bucket_server_side_encryption_configuration" "photos" {
  bucket = aws_s3_bucket.photos.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "photos" {
  bucket = aws_s3_bucket.photos.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# 消した写真（古い版）は、消されてから 7 日で完全に消す（2026-11-27 にユーザーが決定。DB の古い版の 14 日より短い）。
# 今の版を日数で消す設定（days・date）は書かない（使っている写真が消える）。
# バックアップ用とちがい、中身がなくなった削除の印は片づける（写真には「版が 1 つもない＝最初のデプロイ」の判定がない）
resource "aws_s3_bucket_lifecycle_configuration" "photos" {
  bucket = aws_s3_bucket.photos.id

  rule {
    id     = "expire-deleted-photos"
    status = "Enabled"

    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 7
    }

    expiration {
      expired_object_delete_marker = true
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.photos]
}
