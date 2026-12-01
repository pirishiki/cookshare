output "bucket_name" {
  description = "バックアップ用 S3 バケットの名前（infra/app の persist_bucket_name に、この名前を書く）"
  value       = aws_s3_bucket.backup.bucket
}

output "photo_bucket_name" {
  description = "写真用 S3 バケットの名前（infra/app の persist_photo_bucket_name に、この名前を書く）"
  value       = aws_s3_bucket.photos.bucket
}
