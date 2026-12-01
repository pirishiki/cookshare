#!/usr/bin/env bash
# Terraform の設計図（infra/persist・infra/app）の「読んで確かめる」検査。
# 場面は docs/scenarios-terraform.md の T1〜T4・P2（削除マーカーの掃除の禁止）・P3・P5〜P7・A6・E4・E5・E7・E8〜E11（禁止の grep）・E13・U1・U2・U12・M4。
# `terraform test`（infra/*/*.tftest.hcl）で確かめられないもの（.gitignore・lifecycle・depends_on・禁止の部品・行の順番）を受け持つ。
#
# 使い方：bash scripts/test/infra-static.sh   （どこから動かしてもよい）
# 終了コード：0＝全部 PASS／1＝FAIL がある
# .tf がまだないときは「ファイルがない」で FAIL にする（落ちるテストを先に作る。検査が黙って消えない）。
# 本物の AWS には何もしない。ファイルを読むだけ（git check-ignore だけ git を使う）。
#
# 前提：.tf は terraform fmt で整えてあること（resource・data・variable の閉じ「}」が行の先頭にある前提で、ブロックを切り出す）
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
INFRA="$ROOT/infra"

PASS=0
FAIL=0

pass() {
  PASS=$((PASS + 1))
  echo "PASS: $1"
}

fail() {
  FAIL=$((FAIL + 1))
  echo "FAIL: $1"
}

# ---------------------------------------------------------------- 道具

# $1 のフォルダの設計図のファイル（.tf・.tftpl・.tpl・.sh・.json）。テストと .terraform は除く
src_files() {
  [ -d "$1" ] || return 0
  find "$1" \( -name .terraform -o -name '*.tftest.hcl' \) -prune -o -type f \
    \( -name '*.tf' -o -name '*.tftpl' -o -name '*.tpl' -o -name '*.sh' -o -name '*.json' \) -print | sort
}

# $1 のフォルダの .tf だけ
tf_files() {
  [ -d "$1" ] || return 0
  find "$1" -name .terraform -prune -o -type f -name '*.tf' -print | sort
}

mapfile -t APP_SRC < <(src_files "$INFRA/app")
mapfile -t PERSIST_SRC < <(src_files "$INFRA/persist")
mapfile -t APP_TF < <(tf_files "$INFRA/app")
mapfile -t PERSIST_TF < <(tf_files "$INFRA/persist")
ALL_TF=("${APP_TF[@]}" "${PERSIST_TF[@]}")
ALL_SRC=("${APP_SRC[@]}" "${PERSIST_SRC[@]}")

# 標準入力の各行の頭に空白を足して、FAIL の下に見やすく出す
indent() {
  local line
  while IFS= read -r line; do
    echo "        $line"
  done
}

# 正規表現 $1 にあたる行の数（$2 以降のファイルの合計）
count_matches() {
  local re="$1"
  shift
  cat "$@" | grep -cE -- "$re"
}

# 行頭が # か // の行（コメント）を除いて、$2 の正規表現にあたる行があれば FAIL。$3 以降が対象のファイル
absent() {
  local label="$1" re="$2"
  shift 2
  if [ "$#" -eq 0 ]; then
    fail "$label（ファイルがない：検査する設計図がまだない）"
    return
  fi
  local hits
  hits="$(grep -nEH -- "$re" "$@" 2>/dev/null | grep -vE ':[0-9]+:[[:space:]]*(#|//)')"
  if [ -n "$hits" ]; then
    fail "$label"
    printf '%s\n' "$hits" | head -n 5 | indent
  else
    pass "$label"
  fi
}

# absent と同じ。ただし大文字・小文字を区別しない（Password・JWT_Secret などの書き方の揺れも見逃さない）
absent_i() {
  local label="$1" re="$2"
  shift 2
  if [ "$#" -eq 0 ]; then
    fail "$label（ファイルがない：検査する設計図がまだない）"
    return
  fi
  local hits
  hits="$(grep -inEH -- "$re" "$@" 2>/dev/null | grep -vE ':[0-9]+:[[:space:]]*(#|//)')"
  if [ -n "$hits" ]; then
    fail "$label"
    printf '%s\n' "$hits" | head -n 5 | indent
  else
    pass "$label"
  fi
}

# $2 の正規表現にあたる行が 1 つでもあれば PASS（コメント行は数えない）
present() {
  local label="$1" re="$2"
  shift 2
  if [ "$#" -eq 0 ]; then
    fail "$label（ファイルがない：検査する設計図がまだない）"
    return
  fi
  if grep -nEH -- "$re" "$@" 2>/dev/null | grep -vqE ':[0-9]+:[[:space:]]*(#|//)'; then
    pass "$label"
  else
    fail "$label（そのような行がない）"
  fi
}

# 文字列 $2 に、正規表現 $3 があれば PASS（複数行は空白でつないで 1 行にしてから見る）
text_has() {
  local label="$1" text="$2" re="$3"
  if [ -z "$text" ]; then
    fail "$label（見る対象のブロックがない）"
    return
  fi
  if printf '%s' "$text" | tr '\n' ' ' | grep -qE -- "$re"; then
    pass "$label"
  else
    fail "$label"
  fi
}

# 文字列 $2 に、正規表現 $3 があれば FAIL（対象が空なら、空振りを防ぐため FAIL）
text_lacks() {
  local label="$1" text="$2" re="$3"
  if [ -z "$text" ]; then
    fail "$label（見る対象のブロックがない）"
    return
  fi
  if printf '%s' "$text" | tr '\n' ' ' | grep -qE -- "$re"; then
    fail "$label"
  else
    pass "$label"
  fi
}

# ブロックを切り出す。$1＝見出し（例：resource "aws_s3_bucket" "backup" {）。$2 以降＝ファイル
block() {
  local hdr="$1"
  shift
  [ "$#" -gt 0 ] || return 0
  awk -v hdr="$hdr" 'index($0, hdr) == 1 { on = 1 } on { print } on && /^}/ { on = 0 }' "$@"
}

# コメントではない行のうち、最初に $2 にあたる行の番号（なければ空）。$1＝ファイル
first_line() {
  grep -nE -- "$2" "$1" | grep -vE '^[0-9]+:[[:space:]]*#' | head -n 1 | cut -d: -f1
}

# ---------------------------------------------------------------- T1：.gitignore
echo "== T1 .gitignore =="
# git が動けなかった（終了コード 128。ほかの git が同時に動いてインデックスを使っていたとき、1 度だけ起きた）ときだけ、
# 1 秒あけて 1 回やり直す。0（ignore される）・1（されない）はそのまま使う（やり直しで「されない」を「される」に変えない）
git_check_ignore() { # パス
  local rc
  git -C "$ROOT" check-ignore -q -- "$1" 2>/dev/null
  rc=$?
  if [ "$rc" -ge 2 ]; then
    sleep 1
    git -C "$ROOT" check-ignore -q -- "$1" 2>/dev/null
    rc=$?
  fi
  return "$rc"
}
for d in app persist; do
  for p in "infra/$d/terraform.tfstate" "infra/$d/terraform.tfstate.backup" "infra/$d/.terraform/providers/x" "infra/$d/terraform.tfvars"; do
    git_check_ignore "$p"
    rc=$?
    if [ "$rc" -eq 0 ]; then
      pass "T1 $p は Git に入らない（ignore される）"
    elif [ "$rc" -eq 1 ]; then
      fail "T1 $p が ignore されない（台帳・本物の値が Git に入りうる）"
    else
      fail "T1 $p：git check-ignore が動かなかった（Git の作業場所ではない？ 終了コード $rc）"
    fi
  done
  git_check_ignore "infra/$d/terraform.tfvars.example"
  rc=$?
  if [ "$rc" -eq 1 ]; then
    pass "T1 infra/$d/terraform.tfvars.example は ignore されない（例は Git に入れる）"
  else
    fail "T1 infra/$d/terraform.tfvars.example が ignore されている、または確かめられない（終了コード $rc）"
  fi
done

# ---------------------------------------------------------------- T2：設計図に秘密を書かない
echo "== T2 秘密 =="
absent "T2 アクセスキー（AKIA...）が設計図にない" 'AKIA[0-9A-Z]{16}' "${ALL_SRC[@]}"
absent "T2 Secrets Manager を resource・data で作らない／SSM のパラメータを data で読まない（D5。値が tfstate に入る）" '^(resource|data)[[:space:]]+"aws_secretsmanager_secret[a-z_]*"|^data[[:space:]]+"aws_ssm_parameter"' "${ALL_TF[@]}"
# SSM のパラメータを resource で作ってよいのは、秘密でない String の edge_url（CloudFront の URL）だけ（2026-11-29、4-1 の見直しの R2。
# 値は CloudFront の資源として、もともと tfstate にある。決まりは docs/scenarios-terraform.md の「CloudFront を通した見張り」）
ssm_others="$(grep -nEH '^resource[[:space:]]+"aws_ssm_parameter"' "${ALL_TF[@]}" 2>/dev/null | grep -vE ':[0-9]+:resource[[:space:]]+"aws_ssm_parameter"[[:space:]]+"edge_url"[[:space:]]*[{]')"
if [ -n "$ssm_others" ]; then
  fail "T2 SSM のパラメータを resource で作るのは edge_url だけ（秘密の値は作らない。D5）"
  printf '%s\n' "$ssm_others" | head -n 5 | indent
else
  pass "T2 SSM のパラメータを resource で作るのは edge_url だけ（秘密の値は作らない。D5）"
fi
edge_param_block="$(block 'resource "aws_ssm_parameter" "edge_url" {' "${APP_TF[@]}" | grep -v '^[[:space:]]*#')"
text_has "T2 edge_url は type = \"String\"（秘密を入れる SecureString にしない）" "$edge_param_block" '(^|[[:space:]])type[[:space:]]*=[[:space:]]*"String"'
absent_i "T2 パスワード・秘密の値を文字で直接書かない（大文字・小文字を問わない）" '(password|secret_access_key|secret_key|jwt_secret)[[:space:]]*=[[:space:]]*"[^"$]+"' "${ALL_TF[@]}"
absent "T2 JWT_SECRET= のあとに値が直接ある" "JWT_SECRET=['\"]?[A-Za-z0-9+/_=-]{16,}" "${ALL_SRC[@]}"
absent "T2 乱数で秘密を作る resource（random_password など）がない（値が tfstate に入る）" '^resource[[:space:]]+"random_' "${ALL_TF[@]}"

# ---------------------------------------------------------------- T3：変数に既定値を持たせない
echo "== T3 変数の既定値 =="
if [ "${#ALL_TF[@]}" -eq 0 ]; then
  fail "T3 変数の既定値なし（ファイルがない：検査する設計図がまだない）"
else
  defaults="$(awk '/^variable "/ { name = $2; on = 1 } on && /^[[:space:]]*default[[:space:]]*=/ { print FILENAME ": " name } on && /^}/ { on = 0 }' "${ALL_TF[@]}")"
  if [ -n "$defaults" ]; then
    fail "T3 既定値のある変数がある（必須の変数にする。値は terraform.tfvars に）"
    printf '%s\n' "$defaults" | indent
  else
    pass "T3 すべての変数に既定値がない"
  fi
fi
present "T3/P5 persist に変数 bucket_name がある" '^variable[[:space:]]+"bucket_name"' "${PERSIST_TF[@]}"
for v in persist_bucket_name alert_email ami_id; do
  present "T3 app に変数 $v がある" "^variable[[:space:]]+\"$v\"" "${APP_TF[@]}"
done
for d in app persist; do
  if [ -f "$INFRA/$d/terraform.tfvars.example" ]; then
    pass "T3 infra/$d/terraform.tfvars.example がある"
  else
    fail "T3 infra/$d/terraform.tfvars.example がない（変数の例はここに書く）"
  fi
done
absent "T3 本物らしいメールアドレスが設計図にない" '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z.]{2,}' "${ALL_TF[@]}"
absent "T3 12 桁のアカウント番号が設計図にない（aws_caller_identity で引く）" '(^|[^0-9])[0-9]{12}([^0-9]|$)' "${ALL_TF[@]}"

# ---------------------------------------------------------------- T4：リージョンは ap-southeast-2 の provider 1 つ
echo "== T4 リージョン =="
for d in app persist; do
  if [ "$d" = app ]; then files=("${APP_TF[@]}"); else files=("${PERSIST_TF[@]}"); fi
  if [ "${#files[@]}" -eq 0 ]; then
    fail "T4 infra/$d の provider が ap-southeast-2 の 1 つだけ（ファイルがない：検査する設計図がまだない）"
    continue
  fi
  n="$(count_matches '^provider[[:space:]]+"aws"' "${files[@]}")"
  if [ "$n" = 1 ]; then
    pass "T4 infra/$d の provider \"aws\" は 1 つ"
  else
    fail "T4 infra/$d の provider \"aws\" が $n 個（1 つだけにする）"
  fi
  pblock="$(block 'provider "aws" {' "${files[@]}")"
  text_has "T4 infra/$d の provider のリージョンが ap-southeast-2" "$pblock" 'region[[:space:]]*=[[:space:]]*"ap-southeast-2"'
  text_lacks "T4 infra/$d の provider に alias（別の場所の provider）がない" "$pblock" '(^|[[:space:]])alias[[:space:]]*='
done
absent "T4 us-east-1 が設計図の行（コメント以外）にない" 'us-east-1' "${ALL_TF[@]}"

# ---------------------------------------------------------------- P：persist
echo "== P persist =="
backup_block="$(block 'resource "aws_s3_bucket" "backup" {' "${PERSIST_TF[@]}")"
text_has "P3 バックアップ用バケットに prevent_destroy = true" "$backup_block" 'prevent_destroy[[:space:]]*=[[:space:]]*true'
# バージョン管理の部品だけ消されると、バケットは残っても「版が残らない」状態になる（PR⑩ レビュー #9）
versioning_block="$(block 'resource "aws_s3_bucket_versioning" "backup" {' "${PERSIST_TF[@]}")"
text_has "P3 バックアップ用のバージョン管理にも prevent_destroy = true" "$versioning_block" 'prevent_destroy[[:space:]]*=[[:space:]]*true'
# 削除マーカーを掃除すると、「消された」跡がなくなり、戻しが最初のデプロイと取り違える（PR⑩ レビュー #3）
backup_lifecycle="$(block 'resource "aws_s3_bucket_lifecycle_configuration" "backup" {' "${PERSIST_TF[@]}" | grep -v '^[[:space:]]*#')"
text_lacks "P2 バックアップ用で、削除マーカーの掃除（expired_object_delete_marker）を書かない" "$backup_lifecycle" 'expired_object_delete_marker'
# 写真（3-5）：写真用だけは削除の印を片づける。設定全体で 1 行（バックアップ用に別の形で足されないように、数でも縛る）
n="$(cat "${PERSIST_TF[@]}" | grep -vE '^[[:space:]]*(#|//)' | grep -cE 'expired_object_delete_marker')"
if [ "$n" = 1 ]; then pass "P2 削除マーカーの掃除は persist 全体で 1 行（写真用）"; else fail "P2 削除マーカーの掃除が persist に $n 行ある（写真用の 1 行だけ）"; fi
# 写真用バケット：利用者の写真は作り直せないので destroy を止める（terraform test は lifecycle を見られない）
photos_block="$(block 'resource "aws_s3_bucket" "photos" {' "${PERSIST_TF[@]}")"
text_has "PH9 写真用バケットに prevent_destroy = true" "$photos_block" 'prevent_destroy[[:space:]]*=[[:space:]]*true'
photos_versioning="$(block 'resource "aws_s3_bucket_versioning" "photos" {' "${PERSIST_TF[@]}")"
text_has "PH9 写真用のバージョン管理にも prevent_destroy = true" "$photos_versioning" 'prevent_destroy[[:space:]]*=[[:space:]]*true'
# 写真用のポリシーは app 側（1 つのバケットにポリシーは 1 つだけ。2 か所で書くと上書きし合う）
n="$(cat "${PERSIST_TF[@]}" | grep -cE '^resource[[:space:]]+"aws_s3_bucket_policy"')"
if [ "$n" = 1 ]; then pass "PH9 persist のバケットポリシーはバックアップ用の 1 つだけ"; else fail "PH9 persist のバケットポリシーが $n 個（写真用のポリシーは infra/app が付ける）"; fi
present "P5 persist が output \"bucket_name\" を出す" '^output[[:space:]]+"bucket_name"' "${PERSIST_TF[@]}"
absent "P6 バージョン管理を Suspended・Disabled にする設定がない" 'status[[:space:]]*=[[:space:]]*"(Suspended|Disabled)"' "${PERSIST_TF[@]}"
absent "P6 毎回ちがう値を出すもの（timestamp・uuid・random_・plantimestamp）がない（persist と app）" '(timestamp|plantimestamp|uuid|uuidv5)\(|random_' "${ALL_TF[@]}"
if [ "${#PERSIST_TF[@]}" -eq 0 ]; then
  fail "P7 persist は S3 バケットの資源だけ（ファイルがない：検査する設計図がまだない）"
else
  other="$(grep -hoE '^resource[[:space:]]+"[a-z0-9_]+"' "${PERSIST_TF[@]}" | grep -vE '"aws_s3_bucket(_[a-z_]+)?"' || true)"
  if [ -n "$other" ]; then
    fail "P7 persist に S3 バケット以外の資源がある（app の destroy と分けるため、S3 の資源だけにする）"
    printf '%s\n' "$other" | indent
  else
    pass "P7 persist は S3 バケットの資源だけ"
  fi
fi
absent "P7 persist が app を参照しない（module・terraform_remote_state・../app）" '^module[[:space:]]|terraform_remote_state|\.\./app|source[[:space:]]*=[[:space:]]*"\.' "${PERSIST_TF[@]}"
absent "P7 persist が app の資源（CloudFront・EC2・IAM・VPC・ログ）を指さない" 'aws_(cloudfront|instance|iam_|vpc|subnet|security_group|cloudwatch|sns)' "${PERSIST_TF[@]}"

# ---------------------------------------------------------------- A6：作らないもの
echo "== A6 作らないもの =="
absent "A6 証明書・Route 53・WAF・Lambda・RDS・ALB・NAT・StackSet・キーペアの資源が app にない" '^resource[[:space:]]+"(aws_acm_certificate[a-z_]*|aws_route53_[a-z_]+|aws_wafv2_[a-z_]+|aws_waf_[a-z_]+|aws_wafregional_[a-z_]+|aws_lambda_[a-z_]+|aws_db_[a-z_]+|aws_rds_[a-z_]+|aws_lb[a-z_]*|aws_alb[a-z_]*|aws_nat_gateway|aws_cloudformation_stack_set[a-z_]*|aws_key_pair)"' "${APP_TF[@]}"
absent "A6 Lambda@Edge（lambda_function_association）が app にない" 'lambda_function_association' "${APP_TF[@]}"
if [ "${#APP_TF[@]}" -eq 0 ]; then
  fail "A6 EC2 が 1 台だけ（ファイルがない：検査する設計図がまだない）"
else
  n="$(count_matches '^resource[[:space:]]+"aws_instance"' "${APP_TF[@]}")"
  if [ "$n" = 1 ]; then pass "A6 aws_instance は 1 つ"; else fail "A6 aws_instance が $n 個（1 台だけ）"; fi
  absent "A6 aws_instance に count・for_each がない（複数台にしない）" '^[[:space:]]*(count|for_each)[[:space:]]*=' "${APP_TF[@]}"
fi

# ---------------------------------------------------------------- E4：AMI
echo "== E4 AMI =="
inst_block="$(block 'resource "aws_instance" "app" {' "${APP_TF[@]}")"
absent "E4 「最新の AMI」を引く data（aws_ami・aws_ssm_parameter）がない" '^data[[:space:]]+"(aws_ami|aws_ami_ids|aws_ssm_parameter)"' "${APP_TF[@]}"
text_has "E4 aws_instance.app の ignore_changes に ami が入っている" "$inst_block" 'ignore_changes[[:space:]]*=[[:space:]]*\[[^]]*\bami\b'
text_has "E4 aws_instance.app の ignore_changes に user_data が入っている" "$inst_block" 'ignore_changes[[:space:]]*=[[:space:]]*\[[^]]*\buser_data\b'
text_lacks "E4/状態表 aws_instance.app に create_before_destroy を文字では書かない（VPC オリジンの create_before_destroy から実際には広がる。古い EC2 の上書きは「動かす EC2 の札」で守る。docs/infrastructure.md の 5.3 の 2）" "$inst_block" 'create_before_destroy'
text_lacks "E2 aws_instance.app に key_name（キーペア）がない（SSH は使わない）" "$inst_block" '(^|[[:space:]])key_name[[:space:]]*='
# 1-5（2026-11-15）で分かった：使われている VPC オリジンは更新できない。EC2 の作り直しで、新しい VPC オリジンを先に作る
vpco_block="$(block 'resource "aws_cloudfront_vpc_origin" "app" {' "${APP_TF[@]}" | grep -v '^[[:space:]]*#')"  # コメント行は数えない（コメントに書いただけで通らないように）
text_has "E4b VPC オリジンに create_before_destroy = true（新しいものを先に作り、CloudFront を付けかえてから古いものを消す）" "$vpco_block" 'create_before_destroy[[:space:]]*=[[:space:]]*true'
# 資源全体（aws_instance.app）を指すと、EC2 のその場の更新（タグなど）でも作り直し、名前（EC2 の ID 入り）が重なる。
# ID（作り直したときだけ変わる）を指す（2026-12-01、4-1 のインフラの小さい S2）
text_has "E4b VPC オリジンが EC2 の作り直しで一緒に作り直される（replace_triggered_by に aws_instance.app.id）" "$vpco_block" 'replace_triggered_by[[:space:]]*=[[:space:]]*\[[^]]*aws_instance[.]app[.]id[]]'
absent "E2 aws_key_pair の資源がない" '^resource[[:space:]]+"aws_key_pair"' "${APP_TF[@]}"

# ---------------------------------------------------------------- E5〜E7：門番と作る順番
echo "== E5-E7 門番・順番 =="
absent "E5 inline の ingress・egress ブロック、旧式の aws_security_group_rule を使わない（ルールは別資源 1 つずつ）" '^[[:space:]]*(ingress|egress)[[:space:]]*\{|^resource[[:space:]]+"aws_security_group_rule"' "${APP_TF[@]}"
if [ "${#APP_TF[@]}" -eq 0 ]; then
  fail "E5 入るルールが 1 つだけ（ファイルがない：検査する設計図がまだない）"
  fail "E6 出るルールが 1 つだけ（ファイルがない：検査する設計図がまだない）"
else
  n="$(count_matches '^resource[[:space:]]+"aws_vpc_security_group_ingress_rule"' "${APP_TF[@]}")"
  if [ "$n" = 1 ]; then pass "E5 入るルールは 1 つだけ"; else fail "E5 入るルールが $n 個（VPC オリジン専用の門番からの 8080 の 1 つだけ）"; fi
  n="$(count_matches '^resource[[:space:]]+"aws_vpc_security_group_egress_rule"' "${APP_TF[@]}")"
  if [ "$n" = 1 ]; then pass "E6 出るルールは 1 つだけ"; else fail "E6 出るルールが $n 個（443 の 1 つだけ。80・全開を足さない）"; fi
fi
ingress_block="$(block 'resource "aws_vpc_security_group_ingress_rule" "from_vpc_origin" {' "${APP_TF[@]}")"
text_lacks "E5 入るルールに 0.0.0.0/0・::/0 がない" "$ingress_block" '0\.0\.0\.0/0|::/0'
sg_data="$(block 'data "aws_security_group" ' "${APP_TF[@]}"; block 'data "aws_security_groups" ' "${APP_TF[@]}")"
# 名前は data のブロックの中で確かめる（コメントや別の場所に名前があるだけで通らないように。PR⑩ レビュー #13）
text_has "E5 data \"aws_security_group\" の中で、VPC オリジン専用の門番の名前（CloudFront-VPCOrigins-Service-SG）で探している" "$sg_data" '(name[[:space:]]*=|values[[:space:]]*=[[:space:]]*\[)[[:space:]]*"?CloudFront-VPCOrigins-Service-SG'
if [ -z "$sg_data$ingress_block" ]; then
  fail "E7 門番の ID を引くところ・入るルールに、VPC オリジンのあとにする depends_on がある（ブロックがない）"
elif printf '%s\n%s' "$sg_data" "$ingress_block" | tr '\n' ' ' | grep -qE 'depends_on[[:space:]]*=[[:space:]]*\[[^]]*aws_cloudfront_vpc_origin\.app'; then
  pass "E7 門番の ID を引くところ（または入るルール）に depends_on = [aws_cloudfront_vpc_origin.app] がある"
else
  fail "E7 門番の ID を引くところ（または入るルール）に、depends_on = [aws_cloudfront_vpc_origin.app] がない（VPC オリジンのあとに引く順番が保てない）"
fi

# ---------------------------------------------------------------- E8〜E11：IAM の禁止
echo "== E8-E11 IAM の禁止 =="
absent "E8 AmazonSSMManagedInstanceCore を使わない（全パラメータの読み取りが入っている）" 'AmazonSSMManagedInstanceCore' "${APP_SRC[@]}"
absent "E11 FullAccess・AdministratorAccess・PowerUser を使わない" 'FullAccess|AdministratorAccess|PowerUserAccess' "${APP_SRC[@]}"
absent "E8 管理ポリシーのつけかえ（aws_iam_role_policy_attachment・managed_policy_arns）を使わない（権限は自作の 1 つの inline policy）" '^resource[[:space:]]+"aws_iam_(role_policy_attachment|policy_attachment|role_policies_exclusive)"|managed_policy_arns' "${APP_TF[@]}"
absent "E8-E11 IAM のポリシーに aws_iam_policy_document を使わない（jsonencode で書く。terraform test が中身を読めない）" '^data[[:space:]]+"aws_iam_policy_document"' "${APP_TF[@]}"

# 「動かす EC2 の札」（PR⑪・scenarios-restore.md の 9 節）：iam.tf に札の ARN があり、SSM のステートメントが Resource = "*" でない
iam_file="$INFRA/app/iam.tf"
if [ ! -f "$iam_file" ]; then
  fail "E10b iam.tf に札 /cookshare/active-instance の ARN がある（ファイルがない：検査する設計図がまだない）"
  fail "E10b iam.tf の SSM のステートメントが Resource = \"*\" でなく、DeleteParameter もない（ファイルがない：検査する設計図がまだない）"
else
  # 札の名前は locals（main.tf）に置いても iam.tf に直接書いてもよい。ARN は名前までそのまま（* で省かない）
  present "E10b iam.tf に札 /cookshare/active-instance の ARN（…:parameter/cookshare/active-instance、または名前の local を parameter の直後につないだもの）がある" 'parameter(/cookshare/active-instance|\$\{local\.[a-z_]*active[a-z_]*\})' "$iam_file"
  absent "E10b iam.tf の ssm: を許す行（Action・Resource）に、Resource = \"*\" や parameter/* などの * がない" 'ssm:(Get|Put)Parameter[^#]*\*|parameter/[^"]*\*|parameter\*' "$iam_file"
  # ssm:GetParameter・ssm:PutParameter を含むステートメント（{ ... } の中）が Resource = "*" でない
  ssm_stmt="$(awk '/\{[[:space:]]*$/ { buf = ""; on = 1 } on { buf = buf $0 "\n" } /^[[:space:]]*\},?[[:space:]]*$/ { if (on && buf ~ /ssm:(Get|Put)Parameter/) printf "%s", buf; on = 0 }' "$iam_file")"
  text_has "E10b iam.tf に ssm:GetParameter・PutParameter のステートメントがある（検査の対象が空振りしない）" "$ssm_stmt" 'ssm:GetParameter'
  text_lacks "E10b iam.tf の ssm:GetParameter・PutParameter のステートメントに Resource = \"*\" がない" "$ssm_stmt" 'Resource[[:space:]]*=[[:space:]]*(\[[[:space:]]*)?"\*"'
  absent "E10b iam.tf に ssm:DeleteParameter がない（札は上書きで作り直す）" 'ssm:DeleteParameter' "$iam_file"
fi

# ---------------------------------------------------------------- E13：バックアップ用 S3 は data で探す
echo "== E13 バックアップ用 S3 =="
if [ "${#APP_TF[@]}" -eq 0 ]; then
  fail "E13 app の aws_s3_bucket の資源が programs・cloudfront_logs だけ（ファイルがない：検査する設計図がまだない）"
else
  names="$(grep -hoE '^resource[[:space:]]+"aws_s3_bucket"[[:space:]]+"[a-z0-9_]+"' "${APP_TF[@]}" | awk '{print $3}' | tr -d '"' | sort | tr '\n' ' ')"
  if [ "$names" = "cloudfront_logs programs " ]; then
    pass "E13 app の aws_s3_bucket の資源は programs と cloudfront_logs だけ（バックアップ用は作らない）"
  else
    fail "E13 app の aws_s3_bucket の資源が programs・cloudfront_logs だけではない（今：${names:-なし}）"
  fi
fi
data_backup="$(block 'data "aws_s3_bucket" "backup" {' "${APP_TF[@]}")"
text_has "E13 data \"aws_s3_bucket\" \"backup\" が var.persist_bucket_name の名前で探す" "$data_backup" 'bucket[[:space:]]*=[[:space:]]*var\.persist_bucket_name'
absent "E13 app にバックアップ用のバージョン管理の資源・prevent_destroy がない（app は destroy で消せる）" '^resource[[:space:]]+"aws_s3_bucket_versioning"|prevent_destroy' "${APP_TF[@]}"

# ---------------------------------------------------------------- U1・U2：user_data
echo "== U1-U2 user_data =="
ud_file=""
for f in "${APP_SRC[@]}"; do
  if grep -q 'amazon-cloudwatch-agent' "$f" && grep -q 'put-parameter' "$f"; then
    ud_file="$f"
    break
  fi
done
if [ "${#APP_SRC[@]}" -eq 0 ]; then
  fail "U1 user_data に set -x がない（ファイルがない：検査する設計図がまだない）"
else
  absent "U1 設計図のどこにも set -x・bash -x・xtrace がない（秘密が出力に出る）" 'set[[:space:]]+-[a-zA-Z]*x|set[[:space:]]+-o[[:space:]]+xtrace|#![^[:space:]]+[[:space:]]+-[a-zA-Z]*x' "${APP_SRC[@]}"
fi
# heredoc の区切りは '…' で囲む（囲まないと、unit や script の中の $… が user_data を流すときに展開され、中身が黙って変わる。PR⑩ レビュー #13）
mapfile -t TPL_SRC < <(printf '%s\n' "${APP_SRC[@]}" | grep -E '\.(tftpl|tpl|sh)$' || true)
if [ "${#TPL_SRC[@]}" -eq 0 ]; then
  fail "U1 heredoc の区切りが '…' で囲んである（user_data の元のファイルがない）"
else
  absent "U1 heredoc の区切りが '…' で囲んである（<<WORD・<<\"WORD\" を使わない）" '<<-?[[:space:]]*("?[A-Za-z_])' "${TPL_SRC[@]}"
  present "U1 heredoc（<<'WORD'）が user_data にある（「ない」の確かめが空振りにならないように）" "<<-?[[:space:]]*'[A-Z_]+'" "${TPL_SRC[@]}"
fi
if [ -z "$ud_file" ]; then
  fail "U2 user_data の順番（sqlite3・エージェントを入れる → エージェントを動かす → プログラムを取る → 秘密を用意 → unit を有効にする）：user_data の元のファイルが見つからない（amazon-cloudwatch-agent と put-parameter を含むファイル）"
else
  l_inst_sqlite="$(first_line "$ud_file" '(dnf|yum)[^#]*install[^#]*sqlite')"
  l_inst_cw="$(first_line "$ud_file" '(dnf|yum)[^#]*install[^#]*amazon-cloudwatch-agent')"
  l_cw_start="$(first_line "$ud_file" 'amazon-cloudwatch-agent-ctl|systemctl[[:space:]]+(enable|start|restart)[^#]*amazon-cloudwatch-agent')"
  l_s3cp="$(first_line "$ud_file" 'aws s3 cp[^#]*programs/')"
  l_secret="$(first_line "$ud_file" 'put-parameter')"
  l_enable="$(first_line "$ud_file" 'systemctl[[:space:]]+enable[^#]*cookshare')"
  missing=""
  [ -n "$l_inst_sqlite" ] || missing="$missing ①sqlite3 を入れる行"
  [ -n "$l_inst_cw" ] || missing="$missing ①CloudWatch エージェントを入れる行"
  [ -n "$l_cw_start" ] || missing="$missing ②エージェントを動かす行"
  [ -n "$l_s3cp" ] || missing="$missing ③aws s3 cp（programs/）の行"
  [ -n "$l_secret" ] || missing="$missing ④put-parameter の行"
  [ -n "$l_enable" ] || missing="$missing ⑤systemctl enable cookshare の行"
  if [ -n "$missing" ]; then
    fail "U2 user_data に見つからない行：$missing"
  else
    ok=1
    [ "$l_inst_sqlite" -lt "$l_cw_start" ] || ok=0
    [ "$l_inst_cw" -lt "$l_cw_start" ] || ok=0
    [ "$l_cw_start" -lt "$l_s3cp" ] || ok=0
    [ "$l_s3cp" -lt "$l_secret" ] || ok=0
    [ "$l_secret" -lt "$l_enable" ] || ok=0
    if [ "$ok" -eq 1 ]; then
      pass "U2 順番が ①入れる($l_inst_sqlite,$l_inst_cw) < ②エージェント($l_cw_start) < ③プログラム($l_s3cp) < ④秘密($l_secret) < ⑤unit($l_enable)"
    else
      fail "U2 順番がちがう：①sqlite=$l_inst_sqlite cw入れる=$l_inst_cw ②エージェント=$l_cw_start ③プログラム=$l_s3cp ④秘密=$l_secret ⑤unit=$l_enable（行番号。この順に小さくなる決め）"
    fi
  fi
fi

# ---------------------------------------------------------------- U4・U13：諦める条件の置き場所と前提（PR⑩ 再レビュー #1・#3）
echo "== U4 諦める条件 =="
if [ -z "$ud_file" ]; then
  fail "U4 cookshare.service の [Unit] に StartLimitIntervalSec=10min・StartLimitBurst=5（user_data の元のファイルが見つからない）"
else
  # heredoc の cookshare.service の [Unit]〜[Service] の間だけを取り出す（[Service] に書くと systemd は無視する）
  svc_unit="$(awk '
    /cat > \/etc\/systemd\/system\/cookshare\.service <</ { in_unit_file = 1; next }
    in_unit_file && /^UNIT$/ { exit }
    in_unit_file && /^\[Service\]/ { exit }
    in_unit_file { print }
  ' "$ud_file")"
  text_has "U4 cookshare.service の [Unit] に StartLimitIntervalSec=10min" "$svc_unit" '(^|[[:space:]])StartLimitIntervalSec=10min([[:space:]]|$)'
  text_has "U4 cookshare.service の [Unit] に StartLimitBurst=5" "$svc_unit" '(^|[[:space:]])StartLimitBurst=5([[:space:]]|$)'
  text_has "U4 cookshare.service の [Unit] に OnFailure=cookshare-alert@%n.service" "$svc_unit" '(^|[[:space:]])OnFailure=cookshare-alert@%n\.service([[:space:]]|$)'
  # 1 周期を 120 秒未満に保つ前提：起動の前の確かめの SSM の取得は 20 秒以下で打ち切る
  present "U4 cookshare-write-env の SSM の取得は 20 秒以下で打ち切る（timeout -k <1 桁> <10〜20>）" '^v=\$\(timeout -k [0-9] (1[0-9]|20) aws ssm get-parameter ' "$ud_file"
  present "U13 見張りの timer（cookshare-health.timer）を書き出している" "cat > /etc/systemd/system/cookshare-health\\.timer <<'UNIT'" "$ud_file"
  # U15 戻しの印（.restore-done）は、root で動く戻しの unit が作る root の持ち物。文書の直し方で `sudo -u cookshare` を付けて書くと
  # Permission denied で通らない（2026-12-01、C-F6 の再レビュー 3 回目の必須：写真の掃除の直し方に書いていた）
  # 2026-12-01、再レビュー 4 回目の小さい S-4：前は docs の直下の .md と `sudo -u cookshare` の形だけを見ていた。
  # 見る所を docs の下全部・README・本番の script・設計図の雛形に、形を sudo -u・--user・-u=・runuser -u に広げ、「ある」の対（正しい直し方の sudo touch）も見る
  u15_files=()
  while IFS= read -r f; do u15_files+=("$f"); done < <(find "$ROOT/docs" -name '*.md' -type f; printf '%s\n' "$ROOT/README.md"; find "$ROOT/scripts" -maxdepth 1 -name '*.sh' -type f; find "$ROOT/infra" -name '*.tftpl' -type f)
  # わざと：grep の正規表現の中で、文書のコードの囲み「`」を字として探す（展開しない一重の引用符が正しい。2026-12-02、/infra-check でユーザーと決定）
  # shellcheck disable=SC2016
  absent "U15 文書・script の命令で、root の戻しの印に cookshare の人で書かない（sudo -u・--user・runuser -u）" \
    '(sudo[^`]*(-u|--user)[ =]*cookshare|runuser[^`]*-u[ =]*cookshare)[^`]*\.restore-done' "${u15_files[@]}"
  present "U15 対：写真の掃除の直し方は、root の印を sudo touch で作り直す（docs/photo-design.md）" 'sudo touch /var/lib/cookshare/\.restore-done' "$ROOT"/docs/photo-design.md
  # U14 外へ出る命令（aws・dnf・curl・CloudWatch エージェントの起動）には、どれも時間切れを付ける（詰まると、起動の準備が終わらず、
  # 知らせの行も出ない。D3。2026-12-01、4-1 のインフラの小さい S7：エージェントの起動だけ時間切れがなかった）。
  # 許す形：timeout -k <秒> <秒> で包む・curl は --max-time <秒>。コメントの行は見ない
  ud_untimed="$(grep -nEH '(^|[^-[:alnum:]_/.])(aws [a-z0-9-]+ [a-z-]+|dnf [a-z]|curl )|amazon-cloudwatch-agent-ctl ' "$ud_file" \
    | grep -vE ':[0-9]+:[[:space:]]*#' | grep -vE 'timeout -k [0-9]+ [0-9]+ |curl [^|;&]*--max-time [0-9]+' || true)"
  if [ -z "$ud_untimed" ]; then
    pass "U14 user_data の外へ出る命令は、どれも時間切れつき（timeout -k・curl --max-time）"
  else
    fail "U14 user_data の外へ出る命令に、時間切れのないものがある：$ud_untimed"
  fi
fi

# ---------------------------------------------------------------- M4：ロググループは EC2 より先
echo "== M4 ロググループ =="
text_has "M4 aws_instance.app が aws_cloudwatch_log_group.app を参照する（または depends_on）。EC2 より先に作られる" "$inst_block" 'aws_cloudwatch_log_group\.app'

# ---------------------------------------------------------------- まとめ
echo
echo "PASS $PASS / FAIL $FAIL"
if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
exit 0
