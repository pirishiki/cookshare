# 入口：CloudFront と VPC オリジン（docs/infrastructure.md の 1 節・3 節「CloudFront」、D1・D7）

# CloudFront から EC2 への AWS の中の通路。EC2 は HTTPS を話さないので http-only・ポート 8080（Go のサーバー）
resource "aws_cloudfront_vpc_origin" "app" {
  # 使われている VPC オリジンは、更新も削除もできない（1-5 で CannotUpdateEntityWhileInUse になった）。
  # EC2 を作り直すと arn が変わるので、新しい名前（EC2 の ID 入り）の VPC オリジンを先に作り、
  # CloudFront を付けかえてから古いものを消す
  lifecycle {
    create_before_destroy = true
    replace_triggered_by  = [aws_instance.app]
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

# Trivy の指摘のうち「わざと」のもの（理由）
#   AVD-AWS-0011（WAF なし）：月の固定費がかかる。ログインの回数制限はアプリにある。公開の前に見直す（7 節）
#trivy:ignore:AVD-AWS-0011
resource "aws_cloudfront_distribution" "main" {
  enabled = true
  comment = "cookshare"

  # 入口の先は EC2 1 つだけ（VPC オリジン）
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
