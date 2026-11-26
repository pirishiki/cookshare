# 既定値は付けない（本物の値は terraform.tfvars に書く。Git に入れない。例は terraform.tfvars.example）

variable "bucket_name" {
  description = "バックアップ用 S3 バケットの名前（世界で 1 つの名前。infra/app の persist_bucket_name にも同じ名前を書く）"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.bucket_name))
    error_message = "S3 のバケット名は、小文字の英数字・「.」・「-」で 3〜63 字にしてください。"
  }
}

variable "photo_bucket_name" {
  description = "写真用 S3 バケットの名前（世界で 1 つの名前。バックアップ用とは別の名前。infra/app の persist_photo_bucket_name にも同じ名前を書く）"
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.photo_bucket_name))
    error_message = "写真用の S3 のバケット名は、小文字の英数字・「-」で 3〜63 字にしてください（「.」は使わない）。"
  }
}
