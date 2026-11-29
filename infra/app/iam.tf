# EC2 用の IAM ロール（docs/infrastructure.md の 3 節「IAM ロール（EC2 用）」）。
# 管理ポリシー（SSM の管理用・FullAccess）は使わず、自作の最小の権限を 1 つの inline policy にまとめる。
# Run Command で足りない権限が出るかもしれないが、1-5 で確かめるまで足さない（3.1）。

resource "aws_iam_role" "app" {
  name        = "cookshare-app"
  description = "CookShare EC2 instance role (minimum permissions)"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "ec2.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_instance_profile" "app" {
  name = "cookshare-app"
  role = aws_iam_role.app.name
}

# IAM の文書は jsonencode で書く（terraform test の偽の provider でも中身を確かめられるように）
# ワイルドカードは ssmmessages:*・ec2messages:* の 2 つだけ（Session Manager・Run Command のエージェントの通路。設計書 3 節）。
# この 2 つは資源の単位で絞れない（AWS の決まり）ので Resource も "*" になる。
# それ以外（S3・SSM のパラメータ・ログ・登録）は、操作も対象も書き出して絞っている
resource "aws_iam_role_policy" "app" {
  name = "cookshare-app"
  role = aws_iam_role.app.id

  lifecycle {
    precondition {
      condition     = contains([for r in data.aws_resourcegroupstaggingapi_resources.backup_role.resource_tag_mapping_list : r.resource_arn], data.aws_s3_bucket.backup.arn)
      error_message = "persist_bucket_name のバケットに、バックアップ用の目印（タグ cookshare:role = backup）がありません。写真用と名前を入れちがえていないかを確かめてください。目印は infra/persist の apply で付きます（付けた直後は、少し待って plan し直す）。"
    }
  }

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      # SSM エージェント：自分の EC2 を「管理対象」として登録する
      {
        Sid      = "SsmAgentRegister"
        Effect   = "Allow"
        Action   = ["ssm:UpdateInstanceInformation"]
        Resource = ["arn:aws:ec2:${local.region}:${local.account_id}:instance/*"]
      },
      # SSM エージェント：Session Manager・Run Command の通路（資源の単位で絞れない）
      {
        Sid      = "SsmAgentChannels"
        Effect   = "Allow"
        Action   = ["ssmmessages:*", "ec2messages:*"]
        Resource = "*"
      },
      # プログラム用：programs/ の下を読むだけ（置くのはユーザー自身のサインイン。D3）
      {
        Sid      = "ProgramsRead"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = ["${aws_s3_bucket.programs.arn}/programs/*"]
      },
      # バックアップ用：backups/ の下の今の版を読み書きする。古い版を読む・消す権限は付けない（4.4 は手作業）
      {
        Sid      = "BackupsReadWrite"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = ["${data.aws_s3_bucket.backup.arn}/backups/*"]
      },
      # 一覧：戻しの list-object-versions（backups/ だけ）。「ない」を 404 で返してもらうのにも要る
      {
        Sid      = "BackupsList"
        Effect   = "Allow"
        Action   = ["s3:ListBucket", "s3:ListBucketVersions"]
        Resource = [data.aws_s3_bucket.backup.arn]
        # StringLikeIfExists：head-object は s3:prefix を送らない。StringLike だと条件が合わず 403 になり、
        # 最初のバックアップ（前の版なし）が止まり続ける。prefix を付けて一覧するときは backups/ に絞られる
        # （このバケットには backups/ しか入れない）。1-5 で head-object が通ることを実際に確かめる
        Condition = {
          StringLikeIfExists = { "s3:prefix" = ["backups/*"] }
        }
      },
      {
        Sid      = "ProgramsList"
        Effect   = "Allow"
        Action   = ["s3:ListBucket", "s3:ListBucketVersions"]
        Resource = [aws_s3_bucket.programs.arn]
        Condition = {
          StringLike = { "s3:prefix" = ["programs/*"] }
        }
      },
      # 写真：photos/ の下に置く・消すだけ。読むのは CloudFront（storage.tf のバケットポリシー）。
      # 古い版を消す権限（DeleteObjectVersion）は付けない（DeleteObject は削除の印を付けるだけで、7 日は戻せる）
      {
        Sid      = "PhotosWriteDelete"
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:DeleteObject"]
        Resource = ["${data.aws_s3_bucket.photos.arn}/photos/*"]
      },
      # 写真の掃除の一覧（ListObjectsV2。prefix は photos/）
      {
        Sid      = "PhotosList"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = [data.aws_s3_bucket.photos.arn]
        Condition = {
          StringLike = { "s3:prefix" = ["photos/*"] }
        }
      },
      # 空の DB で始める前に、バックアップ用のバージョン管理が Enabled かを確かめる（4.2 の 1）
      {
        Sid      = "BackupsVersioningStatus"
        Effect   = "Allow"
        Action   = ["s3:GetBucketVersioning"]
        Resource = [data.aws_s3_bucket.backup.arn]
      },
      # 写真の掃除が消す前に、写真用のバージョン管理が Enabled かを確かめる（4-1 の見直しの R4。docs/photo-design.md の 4 節「掃除の前の版の確かめ」）
      {
        Sid      = "PhotosVersioningStatus"
        Effect   = "Allow"
        Action   = ["s3:GetBucketVersioning"]
        Resource = [data.aws_s3_bucket.photos.arn]
      },
      # JWT_SECRET：読む・作る・上書きする。消す権限は付けない（4.2 は上書きで作り直す）。
      # SecureString は AWS 管理のキー（aws/ssm）で暗号化するので、KMS の権限は足さない
      {
        Sid      = "JwtSecretParameter"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:PutParameter"]
        Resource = ["arn:aws:ssm:${local.region}:${local.account_id}:parameter${local.secret_param_name}"]
      },
      # 動かす EC2 の札（9 節）：restore が自分の EC2 の ID を書き、backup が読んで自分の ID のときだけ上げる。
      # 名前までそのままの ARN（* なし）。消す権限は付けない（上書きで書く。片づけ（5.1）でユーザーが手で消す）
      {
        Sid      = "ActiveInstanceParameter"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:PutParameter"]
        Resource = ["arn:aws:ssm:${local.region}:${local.account_id}:parameter${local.active_param_name}"]
      },
      # CloudFront の URL：死活の見張りが読むだけ（書くのは Terraform。docs/scenarios-terraform.md の「CloudFront を通した見張り」）
      {
        Sid      = "EdgeUrlParameter"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = ["arn:aws:ssm:${local.region}:${local.account_id}:parameter${local.edge_param_name}"]
      },
      # CloudWatch エージェント：/cookshare/app にログを送る（ロググループは Terraform が先に作る。作る権限は付けない）。
      # 対象はロググループそのもの（DescribeLogStreams はこちらで判定されることがある）と、その中のログストリーム（:*）の 2 つ
      {
        Sid      = "AppLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
        Resource = [aws_cloudwatch_log_group.app.arn, "${aws_cloudwatch_log_group.app.arn}:*"]
      },
    ]
  })
}
