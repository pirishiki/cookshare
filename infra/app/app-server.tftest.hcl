# infra/app/ の落ちるテスト その 2：サーバー（EC2・門番・IAM）
# 場面は docs/scenarios-terraform.md の E1〜E6・E8〜E11（E4・E7・E13 の lifecycle／depends_on／grep は scripts/test/infra-static.sh）。
#
# 資源の名前の約束（この名前で作る。app-edge.tftest.hcl の先頭の約束にも従う）
#   aws_instance.app                                  EC2（user_data は文字列そのまま。base64 にしない）
#   aws_security_group.app                            EC2 の門番。ルールは中に書かず、下の別資源で足す
#   aws_vpc_security_group_ingress_rule.from_vpc_origin  入る：CloudFront の VPC オリジン専用の門番から TCP 8080 だけ
#   aws_vpc_security_group_egress_rule.https             出る：TCP 443 だけ
#   aws_iam_role.app／aws_iam_instance_profile.app／aws_iam_role_policy.app（権限は 1 つの inline policy に全部まとめる）
#   VPC オリジン専用の門番（CloudFront-VPCOrigins-Service-SG）は data "aws_security_group" か "aws_security_groups" で引く
# IAM のポリシーは jsonencode で書く（aws_iam_policy_document の json は、偽物の provider では中身が読めず、このテストが検査できない）
# 入力の変数名：persist_bucket_name・alert_email・ami_id（既定値なし）
#
# command = apply にしている理由：arn・id が plan では「あとで決まる」になり、jsonencode したポリシーの中身が読めないため。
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

# E1：EC2 の型と CPU クレジット
run "E1_instance_type_and_credits" {
  command = apply

  assert {
    condition     = aws_instance.app.instance_type == "t4g.micro"
    error_message = "EC2 の型が t4g.micro ではない"
  }

  assert {
    condition     = length(aws_instance.app.credit_specification) == 1 && one(aws_instance.app.credit_specification).cpu_credits == "standard"
    error_message = "credit_specification.cpu_credits が standard ではない（t4g の既定 unlimited だと、負荷が続くと追加料金がかかる）"
  }
}

# E2：IMDSv2 必須・公開 IP あり（キーペアなしは infra-static.sh。偽物の provider は key_name に適当な値を入れてしまい、ここでは見分けられない）
run "E2_metadata_keypair_public_ip" {
  command = apply

  assert {
    condition     = length(aws_instance.app.metadata_options) == 1 && one(aws_instance.app.metadata_options).http_tokens == "required"
    error_message = "metadata_options.http_tokens が required（IMDSv2 必須）ではない"
  }

  assert {
    condition     = one(aws_instance.app.metadata_options).http_put_response_hop_limit == 1 && one(aws_instance.app.metadata_options).http_endpoint == "enabled"
    error_message = "metadata_options の http_put_response_hop_limit が 1（コンテナなし。外へ中継させない）・http_endpoint が enabled になっていない（設計書 3.3 に「書いた」とある値）"
  }

  assert {
    condition     = aws_instance.app.associate_public_ip_address == true
    error_message = "公開 IP がない（SSM・CloudWatch・S3 へ出る出口が要る。NAT は作らない決め）"
  }
}

# E3：ルートディスク gp3 8GB・暗号化
run "E3_root_disk" {
  command = apply

  assert {
    condition     = length(aws_instance.app.root_block_device) == 1
    error_message = "root_block_device がない"
  }

  assert {
    condition     = one(aws_instance.app.root_block_device).volume_type == "gp3" && one(aws_instance.app.root_block_device).volume_size == 8
    error_message = "ルートディスクが gp3・8GB ではない"
  }

  assert {
    condition     = one(aws_instance.app.root_block_device).encrypted == true
    error_message = "ルートディスクが暗号化されていない"
  }
}

# E4：AMI は変数で受けた ID を使う（data "aws_ami" で「最新」を引かない・ignore_changes は infra-static.sh）
run "E4_ami_fixed_by_variable" {
  command = apply

  assert {
    condition     = aws_instance.app.ami == var.ami_id && var.ami_id == "ami-0123456789abcdef0"
    error_message = "EC2 の ami が、変数 ami_id の値になっていない"
  }
}

# E5：門番（入る）。VPC オリジン専用の門番からの TCP 8080 だけ。0.0.0.0/0 なし・22 なし
run "E5_ingress_only_from_vpc_origin_sg" {
  command = apply

  assert {
    condition     = aws_vpc_security_group_ingress_rule.from_vpc_origin.security_group_id == aws_security_group.app.id
    error_message = "入るルールが、EC2 の門番（aws_security_group.app）に付いていない"
  }

  assert {
    condition     = aws_vpc_security_group_ingress_rule.from_vpc_origin.referenced_security_group_id == "sg-0aaaabbbbccccdddd"
    error_message = "入るルールの相手が、引いてきた CloudFront の VPC オリジン専用の門番（CloudFront-VPCOrigins-Service-SG）になっていない"
  }

  assert {
    condition     = aws_vpc_security_group_ingress_rule.from_vpc_origin.from_port == 8080 && aws_vpc_security_group_ingress_rule.from_vpc_origin.to_port == 8080 && aws_vpc_security_group_ingress_rule.from_vpc_origin.ip_protocol == "tcp"
    error_message = "入るルールが TCP 8080（from_port・to_port とも 8080）だけではない（22 などを開けていないか）"
  }

  assert {
    condition     = aws_vpc_security_group_ingress_rule.from_vpc_origin.cidr_ipv4 == null && aws_vpc_security_group_ingress_rule.from_vpc_origin.cidr_ipv6 == null && aws_vpc_security_group_ingress_rule.from_vpc_origin.prefix_list_id == null
    error_message = "入るルールに cidr（0.0.0.0/0 など）やプレフィックスリストが入っている。VPC オリジン専用の門番からだけ通す決め"
  }

  assert {
    condition     = contains(aws_instance.app.vpc_security_group_ids, aws_security_group.app.id)
    error_message = "EC2 に、この門番（aws_security_group.app）が付いていない"
  }
}

# E6：門番（出る）。443 だけ。80・全開（-1）なし
run "E6_egress_https_only" {
  command = apply

  assert {
    condition     = aws_vpc_security_group_egress_rule.https.security_group_id == aws_security_group.app.id
    error_message = "出るルールが、EC2 の門番に付いていない"
  }

  assert {
    condition     = aws_vpc_security_group_egress_rule.https.from_port == 443 && aws_vpc_security_group_egress_rule.https.to_port == 443 && aws_vpc_security_group_egress_rule.https.ip_protocol == "tcp"
    error_message = "出るルールが TCP 443 だけではない（80 や全開 -1 になっていないか）"
  }
}

# IAM の土台：ロール・インスタンスプロファイル・ポリシーが EC2 までつながっている（以降の「ない」の確かめが空振りにならないように）
run "E8_E11_iam_is_attached_to_instance" {
  command = apply

  assert {
    condition     = aws_iam_role_policy.app.role == aws_iam_role.app.id
    error_message = "ポリシー（aws_iam_role_policy.app）が EC2 用のロール（aws_iam_role.app）に付いていない"
  }

  assert {
    condition     = aws_iam_instance_profile.app.role == aws_iam_role.app.name && aws_instance.app.iam_instance_profile == aws_iam_instance_profile.app.name
    error_message = "ロールがインスタンスプロファイル経由で EC2 に付いていない"
  }

  assert {
    condition     = length(flatten([jsondecode(aws_iam_role_policy.app.policy).Statement])) >= 4 && alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Effect == "Allow"])
    error_message = "ポリシーの Statement が少なすぎる、または Allow 以外がある"
  }
}

# E8：IAM（SSM エージェント）。自作の最小の権限。ssm: の権限は UpdateInstanceInformation とパラメータの Get・Put だけ
run "E8_iam_ssm_agent_minimum" {
  command = apply

  assert {
    condition     = contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "ssm:UpdateInstanceInformation") && contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "ssmmessages:*") && contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "ec2messages:*")
    error_message = "SSM エージェントに要る権限（ssm:UpdateInstanceInformation・ssmmessages:*・ec2messages:*）が足りない"
  }

  assert {
    condition     = alltrue([for a in flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]) : contains(["ssm:UpdateInstanceInformation", "ssm:GetParameter", "ssm:PutParameter"], a) if startswith(a, "ssm:")])
    error_message = "ssm: の権限に、UpdateInstanceInformation・GetParameter・PutParameter 以外のものがある（管理ポリシー相当の全パラメータ読み取りなど）"
  }

  assert {
    condition     = alltrue([for a in flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]) : contains(["ssmmessages:*", "ec2messages:*"], a) if startswith(a, "ssmmessages:") || startswith(a, "ec2messages:")])
    error_message = "ssmmessages:・ec2messages: の権限が、設計書の ssmmessages:*・ec2messages:* 以外になっている"
  }
}

# E9：IAM（S3）。programs/* は GetObject だけ。backups/* は GetObject・PutObject。List 系は prefix で絞る
run "E9_iam_s3_programs_and_backups" {
  command = apply

  assert {
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if anytrue([for r in flatten([try(s.Resource, [])]) : endswith(r, "/programs/*")])]) >= 1
    error_message = "programs/* への権限の Statement がない"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : toset(flatten([s.Action])) == toset(["s3:GetObject"]) if anytrue([for r in flatten([try(s.Resource, [])]) : endswith(r, "/programs/*")])])
    error_message = "programs/* への権限が s3:GetObject だけではない（読むだけの決め）"
  }

  assert {
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if contains(flatten([try(s.Resource, [])]), "arn:aws:s3:::cookshare-backup-test/backups/*")]) >= 1
    error_message = "バックアップ用バケットの backups/* への権限の Statement がない（Resource は data で引いたバケットの arn から作る）"
  }

  assert {
    condition     = toset(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action if contains(flatten([try(s.Resource, [])]), "arn:aws:s3:::cookshare-backup-test/backups/*")])) == toset(["s3:GetObject", "s3:PutObject"])
    error_message = "backups/* への権限が s3:GetObject と s3:PutObject の 2 つだけではない"
  }
}

run "E9_iam_s3_list_and_versioning" {
  command = apply

  assert {
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if contains(flatten([s.Action]), "s3:ListBucket")]) >= 1
    error_message = "s3:ListBucket の Statement がない（head-object が 403 になる）"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : contains(flatten([s.Action]), "s3:ListBucketVersions") && can(regex("\"StringLike(IfExists)?\"", jsonencode(s.Condition))) && can(regex("\"s3:prefix\"", jsonencode(s.Condition))) if contains(flatten([s.Action]), "s3:ListBucket") && !contains(flatten([s.Resource]), "arn:aws:s3:::cookshare-photos-test")])
    error_message = "s3:ListBucket の Statement に、ListBucketVersions がない、または s3:prefix の StringLike の条件がない"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : alltrue([for r in flatten([s.Resource]) : r != "*" && !strcontains(replace(r, "arn:aws:s3:::", ""), "/")]) if contains(flatten([s.Action]), "s3:ListBucket")])
    error_message = "s3:ListBucket の Resource が「*」か、バケットの arn（/ を含まない）ではない"
  }

  assert {
    condition     = strcontains(join(" ", [for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : jsonencode(s.Condition) if contains(flatten([s.Action]), "s3:ListBucket")]), "backups/*") && strcontains(join(" ", [for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : jsonencode(s.Condition) if contains(flatten([s.Action]), "s3:ListBucket")]), "programs/*")
    error_message = "ListBucket の s3:prefix の条件に、backups/* と programs/* の両方が入っていない"
  }

  assert {
    condition     = anytrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : contains(flatten([s.Resource]), "arn:aws:s3:::cookshare-backup-test") if contains(flatten([s.Action]), "s3:ListBucket")])
    error_message = "ListBucket の対象に、バックアップ用バケットそのものの arn がない"
  }

  assert {
    # バックアップ用（空の DB で始める前の確かめ）と写真用（掃除の前の確かめ。4-1 の R4）の 2 つ
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if contains(flatten([s.Action]), "s3:GetBucketVersioning")]) == 2
    error_message = "s3:GetBucketVersioning の Statement がちょうど 2 つ（バックアップ用・写真用）ない"
  }

  assert {
    condition     = toset(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : flatten([s.Resource]) if contains(flatten([s.Action]), "s3:GetBucketVersioning")])) == toset(["arn:aws:s3:::cookshare-backup-test", "arn:aws:s3:::cookshare-photos-test"]) && alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : length(flatten([s.Resource])) == 1 && toset(flatten([s.Action])) == toset(["s3:GetBucketVersioning"]) if contains(flatten([s.Action]), "s3:GetBucketVersioning")])
    error_message = "s3:GetBucketVersioning の対象が、バックアップ用・写真用のバケットそのもの（1 つずつ・ほかの権限と混ぜない）ではない"
  }
}

run "E9_iam_s3_forbidden" {
  command = apply

  assert {
    condition     = contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "s3:GetObject")
    error_message = "s3:GetObject が 1 つもない（「ない」の確かめが空振りになるのを防ぐ）"
  }

  assert {
    condition     = !contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "s3:GetObjectVersion") && !contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "s3:DeleteObjectVersion")
    error_message = "s3:GetObjectVersion・DeleteObjectVersion のどちらかが付いている（古い版を読む・消す権限は持たせない決め）"
  }

  # DeleteObject は写真の photos/* にだけ（3-5。バックアップ・プログラムは消せない）
  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : join(",", flatten([s.Resource])) == "arn:aws:s3:::cookshare-photos-test/photos/*" if contains(flatten([s.Action]), "s3:DeleteObject")])
    error_message = "s3:DeleteObject が、写真の photos/* 以外にも付いている"
  }

  assert {
    condition     = length([for a in flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]) : a if endswith(a, "*") && !contains(["ssmmessages:*", "ec2messages:*"], a)]) == 0
    error_message = "s3:*・s3:Get*・* など、ワイルドカードの権限がある（ssmmessages:*・ec2messages:* 以外は書き出して使う）"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : !contains(flatten([s.Resource]), "*") if anytrue([for a in flatten([s.Action]) : startswith(a, "s3:")])])
    error_message = "s3: の権限の Resource に「*」がある"
  }
}

# E10：IAM（SSM パラメータ）。/cookshare/jwt-secret（と、PR⑪ で足す /cookshare/active-instance。下の E10b）の Get・Put だけ。
# Delete なし・KMS なし・Resource は名前までそのままの ARN（* なし）。
# Statement を 1 つにまとめても 2 つに分けてもよいので、ここは「ssm:GetParameter のある Statement 全部」を見る
run "E10_iam_ssm_parameter" {
  command = apply

  assert {
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if contains(flatten([s.Action]), "ssm:GetParameter")]) >= 1
    error_message = "ssm:GetParameter の Statement がない"
  }

  assert {
    # CloudFront の URL（/cookshare/edge-url。4-1 の R2）は、見張りが読むだけ（書くのは Terraform）
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : toset(flatten([s.Action])) == (alltrue([for r in flatten([s.Resource]) : endswith(r, ":parameter/cookshare/edge-url")]) ? toset(["ssm:GetParameter"]) : toset(["ssm:GetParameter", "ssm:PutParameter"])) if contains(flatten([s.Action]), "ssm:GetParameter")])
    error_message = "パラメータの権限が、jwt-secret・active-instance は GetParameter・PutParameter の 2 つ、edge-url は GetParameter だけ、になっていない（DeleteParameter を足していないか・edge-url に書く権限を付けていないか）"
  }

  assert {
    condition     = alltrue([for r in flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Resource if contains(flatten([s.Action]), "ssm:GetParameter")]) : endswith(r, ":parameter/cookshare/jwt-secret") || endswith(r, ":parameter/cookshare/active-instance") || endswith(r, ":parameter/cookshare/edge-url")])
    error_message = "パラメータの権限の Resource に、/cookshare/jwt-secret・/cookshare/active-instance・/cookshare/edge-url の ARN 以外がある（* や別のパラメータが入っていないか）"
  }

  assert {
    condition     = contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Resource if contains(flatten([s.Action]), "ssm:GetParameter")]), "arn:aws:ssm:ap-southeast-2:123456789012:parameter/cookshare/jwt-secret")
    error_message = "パラメータの権限に、/cookshare/jwt-secret の ARN（名前までそのまま）がない"
  }

  assert {
    condition     = !contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "ssm:DeleteParameter") && length([for a in flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]) : a if startswith(a, "kms:")]) == 0
    error_message = "DeleteParameter か kms: の権限が付いている（SecureString は AWS 管理のキー aws/ssm で暗号化するので KMS の権限は要らない決め）"
  }
}

# E10b（PR⑪・scenarios-restore.md の 9 節）：「動かす EC2 の札」/cookshare/active-instance の GetParameter・PutParameter を許す。
# ARN は名前までそのまま（* なし）。DeleteParameter は付けない。札の ARN を許す Statement は、Get・Put の 2 つだけ
run "E10b_iam_active_instance_parameter" {
  command = apply

  assert {
    condition     = contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Resource if contains(flatten([s.Action]), "ssm:GetParameter")]), "arn:aws:ssm:ap-southeast-2:123456789012:parameter/cookshare/active-instance")
    error_message = "札 /cookshare/active-instance の ARN（arn:aws:ssm:<地域>:<アカウント>:parameter/cookshare/active-instance。名前までそのまま）に ssm:GetParameter を許していない"
  }

  assert {
    condition     = contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Resource if contains(flatten([s.Action]), "ssm:PutParameter")]), "arn:aws:ssm:ap-southeast-2:123456789012:parameter/cookshare/active-instance")
    error_message = "札 /cookshare/active-instance の ARN に ssm:PutParameter を許していない（restore が札を書く）"
  }

  assert {
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if contains(flatten([s.Resource]), "arn:aws:ssm:ap-southeast-2:123456789012:parameter/cookshare/active-instance")]) >= 1 && alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : toset(flatten([s.Action])) == toset(["ssm:GetParameter", "ssm:PutParameter"]) if contains(flatten([s.Resource]), "arn:aws:ssm:ap-southeast-2:123456789012:parameter/cookshare/active-instance")])
    error_message = "札の ARN を許す Statement の権限が GetParameter・PutParameter の 2 つだけではない（DeleteParameter などを足していないか）"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Effect == "Allow" && alltrue([for r in flatten([s.Resource]) : !strcontains(r, "*")]) if contains(flatten([s.Resource]), "arn:aws:ssm:ap-southeast-2:123456789012:parameter/cookshare/active-instance")])
    error_message = "札の ARN を許す Statement が Allow でない、または Resource に * がまじっている（名前までそのままにする）"
  }

  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : alltrue([for r in flatten([s.Resource]) : !strcontains(r, "*")]) if anytrue([for a in flatten([s.Action]) : startswith(a, "ssm:") && a != "ssm:UpdateInstanceInformation"])])
    error_message = "ssm:（パラメータ）の権限の Resource に * が入っている（札・JWT_SECRET の ARN は名前までそのまま）"
  }

  assert {
    condition     = !contains(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action]), "ssm:DeleteParameter")
    error_message = "ssm:DeleteParameter が付いている（札は上書きで作り直す。消す権限は付けない）"
  }
}

# E11：IAM（ログ）。log-group:/cookshare/app:* への 3 つだけ。Resource に * がない。FullAccess がない（FullAccess は infra-static.sh）
run "E11_iam_logs" {
  command = apply

  assert {
    condition     = length([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s if anytrue([for a in flatten([s.Action]) : startswith(a, "logs:")])]) >= 1
    error_message = "logs: の権限の Statement がない"
  }

  assert {
    condition     = toset(flatten([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : s.Action if anytrue([for a in flatten([s.Action]) : startswith(a, "logs:")])])) == toset(["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"])
    error_message = "logs: の権限が CreateLogStream・PutLogEvents・DescribeLogStreams の 3 つだけではない（CreateLogGroup などを足していないか）"
  }

  # ロググループそのものの ARN（DescribeLogStreams はこちらで判定されることがある）と、:* つき（ログストリーム）の 2 つ（PR⑩ レビュー #14）
  assert {
    condition     = alltrue([for s in flatten([jsondecode(aws_iam_role_policy.app.policy).Statement]) : toset(flatten([s.Resource])) == toset([aws_cloudwatch_log_group.app.arn, "${aws_cloudwatch_log_group.app.arn}:*"]) if anytrue([for a in flatten([s.Action]) : startswith(a, "logs:")])])
    error_message = "logs: の権限の Resource が、ロググループ /cookshare/app の ARN と、その :* つきの 2 つちょうどではない（* や別のグループが入っていないか）"
  }
}
