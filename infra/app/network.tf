# VPC（公開サブネット 1 つ・インターネットゲートウェイあり・NAT なし）と門番（docs/infrastructure.md の 3 節）

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0178（VPC の通信の記録 Flow Logs を取らない）：EC2 は 1 台で、入口は CloudFront だけ（CloudFront のログは S3 に取る。D7）。
#     Flow Logs は保存の費用がかかり、このアプリの調べものには CloudFront とアプリのログで足りる
#trivy:ignore:AVD-AWS-0178
resource "aws_vpc" "main" {
  cidr_block = "10.0.0.0/16"

  # VPC オリジンが EC2 の私的な名前（private DNS）で届くように、名前の解決と名前の付与を有効にする
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = "cookshare" }
}

# VPC の「既定の門番」から、AWS が最初に付ける「全部通す」ルールを外す（使わない門番が開いたまま残らないように）
resource "aws_default_security_group" "default" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "cookshare-default-unused" }
}

# VPC オリジンに必要。EC2 が SSM・CloudWatch・S3 へ出る出口にもなる（NAT は作らない。D1）
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "cookshare" }
}

# 公開サブネット。公開アドレスは EC2 の側で付ける（このサブネットで作るものに自動では付けない）
resource "aws_subnet" "public" {
  vpc_id            = aws_vpc.main.id
  cidr_block        = "10.0.1.0/24"
  availability_zone = "ap-southeast-2a"

  tags = { Name = "cookshare-public" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }

  tags = { Name = "cookshare-public" }
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

# EC2 の門番。ルールは中に書かず、下の別の部品で 1 つずつ足す。
# 中に書かないとき、AWS が最初に付ける「出る：全部通す」は Terraform が外す（出るのは下の 443 だけになる）
resource "aws_security_group" "app" {
  name        = "cookshare-app"
  description = "CookShare EC2: in 8080 only from CloudFront VPC origin, out 443 only"
  vpc_id      = aws_vpc.main.id

  tags = { Name = "cookshare-app" }
}

# CloudFront の VPC オリジン専用の門番（AWS が VPC オリジンを作ったときに、この VPC に作る）を名前で引く。
# VPC オリジンを作ったあとでないと存在しないので、depends_on で順番を決める（E7。5.4 の「2 段階」をこれで 1 回の apply にする）
data "aws_security_group" "vpc_origin" {
  name   = "CloudFront-VPCOrigins-Service-SG"
  vpc_id = aws_vpc.main.id

  depends_on = [aws_cloudfront_vpc_origin.app]
}

# 入る：VPC オリジン専用の門番からの TCP 8080 だけ（Go のサーバー）。SSH（22）は開けない
resource "aws_vpc_security_group_ingress_rule" "from_vpc_origin" {
  security_group_id            = aws_security_group.app.id
  description                  = "CookShare server from CloudFront VPC origin"
  referenced_security_group_id = data.aws_security_group.vpc_origin.id
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
}

# 出る：HTTPS（443）だけ。SSM・CloudWatch Logs・S3・dnf の置き場所へ出る（VPC の DNS・時刻の通信は門番の外で通る）
# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0104（出る先が 0.0.0.0/0）：AWS の API（SSM・CloudWatch・S3）の宛先は固定の IP の一覧にできず、
#     VPC エンドポイントは 1 日約 0.7〜1.0 USD かかる（D1 の B 案）。ポートは 443 だけに絞っている
#trivy:ignore:AVD-AWS-0104
resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.app.id
  description       = "HTTPS to AWS APIs and package repositories"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
