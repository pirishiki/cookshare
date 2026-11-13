output "cloudfront_url" {
  description = "CookShare の入口（CloudFront の既定のアドレス）"
  value       = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "programs_bucket_name" {
  description = "プログラム用 S3 の名前。Go の実行ファイルと scripts/restore.sh・backup.sh を programs/ の下に置く（5.2・5.4）"
  value       = aws_s3_bucket.programs.bucket
}

output "instance_id" {
  description = "EC2 の ID（Session Manager・Run Command で使う）"
  value       = aws_instance.app.id
}
