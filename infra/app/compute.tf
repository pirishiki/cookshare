# EC2 と起動のしくみ（docs/infrastructure.md の 3 節「EC2」「起動のしくみ」、4 節）

locals {
  # 最初の起動で 1 回だけ動く手順。unit・logrotate・CloudWatch エージェントの設定もこの中に書き出す。
  # 秘密の値は入れない（JWT_SECRET は EC2 の上で SSM から取る）
  user_data = templatefile("${path.module}/user_data.sh.tftpl", {
    programs_bucket = aws_s3_bucket.programs.bucket
    backup_bucket   = data.aws_s3_bucket.backup.bucket
    secret_param    = local.secret_param_name
    edge_param      = local.edge_param_name
    photo_bucket    = data.aws_s3_bucket.photos.bucket
    region          = local.region
  })
}

resource "aws_instance" "app" {
  ami           = var.ami_id
  instance_type = "t4g.micro"

  subnet_id                   = aws_subnet.public.id
  vpc_security_group_ids      = [aws_security_group.app.id]
  associate_public_ip_address = true
  iam_instance_profile        = aws_iam_instance_profile.app.name

  user_data = local.user_data

  # t4g の既定は unlimited（負荷が続くと追加料金）。standard にする
  credit_specification {
    cpu_credits = "standard"
  }

  # IMDSv2 必須
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 8
    encrypted   = true
  }

  tags = { Name = "cookshare-app" }

  # ロググループを先に作る（戻しの失敗の行を、最初の起動から送れるように。M4）
  depends_on = [aws_cloudwatch_log_group.app]

  lifecycle {
    # 新しい AMI の ID を変数に書いても、user_data を直しても、EC2 を勝手に作り直さない（作り直しで最大 1 時間ぶん巻き戻るため。5.3）
    ignore_changes = [ami, user_data]

    # user_data は 16 KB（base64 にする前）まで。超えると apply で断られるので、plan の時点で止める
    precondition {
      condition     = length(base64encode(local.user_data)) <= 21848
      error_message = "user_data が 16 KB を超えています。user_data.sh.tftpl を短くしてください。"
    }
  }
}
