# TFLint（Terraform の設計図の校正係）の設定（taskmanagement・SNS と同じルール）
# 使い方（CI と同じ）：tflint --init --config=<この場所>/.tflint.hcl（初回だけ。AWS のルールを取ってくる）
#   → infra/persist・infra/app それぞれで tflint --config=<この場所>/.tflint.hcl
# 取ってきたルールの置き場所（.tflint.d/）は Git に入れない

# Terraform の書き方のルール。all＝全部のルールを使う（説明 description の書き忘れなども見る）
plugin "terraform" {
  enabled = true
  preset  = "all"
}

# AWS のルール（使えないインスタンスの大きさ・まちがった値など）。版は固定する（勝手にルールが変わらないように）
plugin "aws" {
  enabled = true
  version = "0.49.0"
  source  = "github.com/terraform-linters/tflint-ruleset-aws"
}
