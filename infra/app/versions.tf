# Terraform と AWS の通訳さん（provider）の版。版は .terraform.lock.hcl で固定する（Git に入れる）
terraform {
  required_version = ">= 1.16.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.73"
    }
  }
}

# 場所は ap-southeast-2（シドニー）だけ。別の場所の provider は作らない。
# CloudFront は世界共通のサービスなので、この provider のまま作れる（docs/infrastructure.md の冒頭）
provider "aws" {
  region = "ap-southeast-2"

  # 5.1 の棚卸しで、このアプリの部品を見分けやすくする
  default_tags {
    tags = {
      Project = "cookshare"
      Stack   = "app"
    }
  }
}
