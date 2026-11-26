# 既定値は付けない（本物の値は terraform.tfvars に書く。Git に入れない。例は terraform.tfvars.example）

variable "persist_bucket_name" {
  description = "infra/persist が作ったバックアップ用 S3 バケットの名前（persist の output bucket_name と同じ）。名前で探すので、まちがえると plan で止まる。変えない値：IAM はすぐ変わるが、EC2 の unit に書いた名前は user_data が最初の起動でしか動かないので変わらない（ずれる）。変えるなら EC2 を作り直す（docs/infrastructure.md の 5.3）"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.persist_bucket_name))
    error_message = "S3 のバケット名は、小文字の英数字・「.」・「-」で 3〜63 字にしてください。"
  }
}

variable "persist_photo_bucket_name" {
  description = "infra/persist が作った写真用 S3 バケットの名前（persist の output photo_bucket_name と同じ）。persist_bucket_name と同じく変えない値（unit に書くので、IAM だけ変わるとずれる）"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.persist_photo_bucket_name))
    error_message = "写真用の S3 のバケット名は、小文字の英数字・「-」で 3〜63 字にしてください（「.」は使わない）。"
  }
}

variable "alert_email" {
  description = "失敗の知らせ（バックアップが止まった・戻しに失敗した）を受け取るメールアドレス。apply のあと届く確認のメールを承認する"
  type        = string

  validation {
    condition     = can(regex("^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$", var.alert_email))
    error_message = "メールアドレスの形になっていません。"
  }
}

variable "ami_id" {
  description = "EC2 の AMI の ID（Amazon Linux 2023・arm64）。ID で固定し、新しい AMI が出ても勝手に作り直さない（作り直すのは 5.3 の手順のときだけ）"
  type        = string

  validation {
    condition     = can(regex("^ami-[0-9a-f]{8,17}$", var.ami_id))
    error_message = "AMI の ID（ami- のあとに 16 進の数字）を書いてください。"
  }
}
