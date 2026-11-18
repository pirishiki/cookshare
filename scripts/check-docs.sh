#!/usr/bin/env bash
# 文書の機械的な食いちがいを確かめる（リポジトリの直下で動かす：bash scripts/check-docs.sh）。
# 確かめること：
#   1. docs/*.md が、すべて README.md の「ドキュメントの一覧」の表に載っている（文書を足したら表に足す決まり）
#   2. README.md と docs/*.md の中の相対リンク（[文字](ファイル.md)）が、実在するファイルを指している
# 直接には確かめられないもの（数の例・同じ決まりの書き残し）は、docs/checklist-before-writing.md の「A 文書」で人が確かめる。
set -euo pipefail

cd "$(dirname "$0")/.."
status=0

# CRLF の行末が混ざっていても同じに読めるよう、CR を取って読む
strip_cr() { tr -d '\r' <"$1"; }

# 1. README の表に載っていない文書
readme_table=$(strip_cr README.md)
for f in docs/*.md; do
  if ! grep -qF "(${f})" <<<"$readme_table"; then
    echo "NG: ${f} が README.md の「ドキュメントの一覧」の表にありません"
    status=1
  fi
done

# 2. 壊れた相対リンク（http・https・メール・ページ内の #見出しだけのリンクは見ない）
for src in README.md docs/*.md; do
  dir=$(dirname "$src")
  # [文字](リンク先) の「リンク先」だけを取り出す
  while IFS= read -r link; do
    target=${link%%#*}   # ページ内の見出し（#…）は外す
    [ -z "$target" ] && continue
    case "$target" in
      http://* | https://* | mailto:*) continue ;;
      ../../*) continue ;; # リポジトリの外（cursor/review-findings。GitHub にはない）
    esac
    # 絵や図で ( ) を含むものは対象外（拡張子 .md のものだけ見る）
    case "$target" in
      *.md) ;;
      *) continue ;;
    esac
    if [ ! -f "${dir}/${target}" ]; then
      echo "NG: ${src} のリンク先 ${target} がありません"
      status=1
    fi
  done < <(strip_cr "$src" | grep -oE '\]\([^) ]+\)' | sed -E 's/^\]\(//; s/\)$//' || true)
done

if [ "$status" -eq 0 ]; then
  echo "OK: 文書の一覧とリンクに食いちがいはありません"
fi
exit "$status"
