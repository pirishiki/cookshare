# 入口：CloudFront と VPC オリジン（docs/infrastructure.md の 1 節・3 節「CloudFront」、D1・D7）

# CloudFront から EC2 への AWS の中の通路。EC2 は HTTPS を話さないので http-only・ポート 8080（Go のサーバー）
resource "aws_cloudfront_vpc_origin" "app" {
  # 使われている VPC オリジンは、更新も削除もできない（1-5 で CannotUpdateEntityWhileInUse になった）。
  # EC2 を作り直すと arn が変わるので、新しい名前（EC2 の ID 入り）の VPC オリジンを先に作り、
  # CloudFront を付けかえてから古いものを消す
  lifecycle {
    create_before_destroy = true
    replace_triggered_by  = [aws_instance.app.id]
  }

  vpc_origin_endpoint_config {
    name                   = "cookshare-app-${aws_instance.app.id}"
    arn                    = aws_instance.app.arn
    http_port              = 8080
    https_port             = 443
    origin_protocol_policy = "http-only"

    # http-only なので使われないが、書く決まりの欄
    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
}

# CloudFront が S3 を読むときの署名（OAC）。バケットは非公開のまま
resource "aws_cloudfront_origin_access_control" "photos" {
  name                              = "cookshare-photos"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0011（WAF なし）：月の固定費がかかる。ログインの回数制限はアプリにある。公開の前に見直す（7 節）
#trivy:ignore:AVD-AWS-0011
resource "aws_cloudfront_distribution" "main" {
  enabled = true
  comment = "cookshare"

  # 写真の先：S3（リージョンの名前で指す。キー photos/<hex>.<ext> と道 /photos/<hex>.<ext> が同じなので origin_path は付けない）
  origin {
    origin_id                = "photos"
    domain_name              = data.aws_s3_bucket.photos.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.photos.id
  }

  # アプリの先：EC2（VPC オリジン）
  origin {
    origin_id   = "app"
    domain_name = aws_instance.app.private_dns

    vpc_origin_config {
      vpc_origin_id = aws_cloudfront_vpc_origin.app.id
    }
  }

  # 既定の振る舞い（index.html・manifest.json ほか）：キャッシュしない（最小 TTL 0。index.html が古いまま残らない）
  default_cache_behavior {
    target_origin_id           = "app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cf_policy.caching_disabled
    response_headers_policy_id = local.cf_policy.security_headers_response
  }

  # /api/*：登録・ログイン・投稿・編集・削除があるので 7 つ全部を通す（既定の GET・HEAD だけだと全部断られる）。
  # キャッシュしない。Authorization・クエリ文字列・Cookie を EC2 に渡す（Host は渡さない）
  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = "app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cf_policy.caching_disabled
    origin_request_policy_id   = local.cf_policy.all_viewer_except_host
    response_headers_policy_id = local.cf_policy.security_headers_response
  }

  # /assets/*：ファイル名に印が付くので長くキャッシュする。圧縮して配る
  ordered_cache_behavior {
    path_pattern               = "/assets/*"
    target_origin_id           = "app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cf_policy.caching_optimized
    response_headers_policy_id = local.cf_policy.security_headers_response
    compress                   = true
  }

  # /photos/*：S3 から配る。キーはランダムで、替えると別のキーになるので長くキャッシュする（S3 の物に immutable が付いている。P7）。
  # 画像は圧縮しない。Authorization などを S3 に渡さない（オリジンリクエストポリシーを付けない。OAC の署名と重なる）。
  # nosniff は安全のヘッダーのポリシーが付ける
  ordered_cache_behavior {
    path_pattern               = "/photos/*"
    target_origin_id           = "photos"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cf_policy.caching_optimized
    response_headers_policy_id = local.cf_policy.security_headers_response
  }

  # 旧式の標準ログを S3（ap-southeast-2・14 日）へ。Cookie は記録しない
  logging_config {
    bucket          = aws_s3_bucket.cloudfront_logs.bucket_domain_name
    prefix          = "cloudfront/"
    include_cookies = false
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  # 独自ドメインは作らない（既定のアドレス 〇〇.cloudfront.net）
  viewer_certificate {
    cloudfront_default_certificate = true
  }

  # ログ用 S3 の ACL を有効にしてから、ログの設定を付ける
  depends_on = [aws_s3_bucket_ownership_controls.cloudfront_logs]
}

# CloudFront の URL を SSM に書く（死活の見張りが、CloudFront を通した /api/healthz を見るため。
# 決まりは docs/scenarios-terraform.md の「CloudFront を通した見張り」。4-1 全体の見直しのインフラの R2）。
# 秘密ではないので String。EC2 はこの名前だけを知っていて（user_data の edge_param）、値は毎回読む
resource "aws_ssm_parameter" "edge_url" {
  name  = local.edge_param_name
  type  = "String"
  value = "https://${aws_cloudfront_distribution.main.domain_name}"
}
