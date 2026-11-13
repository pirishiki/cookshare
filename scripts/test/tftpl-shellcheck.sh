#!/usr/bin/env bash
# user_data の型紙（infra/**/*.tftpl）を ShellCheck にかける（PR⑩ 再レビュー #6）。
# 型紙は Terraform の ${名前} が入っていて、そのままでは ShellCheck にかけられない。そこで
#   1. ${名前} を仮の値（TFVAR_名前）に置きかえて、型紙全体を 1 つの bash として検査する
#   2. 中の heredoc（<<'SCRIPT' 〜 SCRIPT）で書き出す script を 1 つずつ取り出して検査する
# Terraform も AWS も使わない（ファイルを読むだけ）。ShellCheck が要る。
#
# 使い方：bash scripts/test/tftpl-shellcheck.sh   （どこから動かしてもよい）
# 終了コード：0＝全部通った／1＝指摘がある・検査するものがない（黙って通さない）
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

command -v shellcheck >/dev/null 2>&1 || { echo "FAIL: shellcheck がない"; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

mapfile -t TPLS < <(find "$ROOT/infra" -name .terraform -prune -o -type f -name '*.tftpl' -print | sort)
if [ "${#TPLS[@]}" -eq 0 ]; then
  echo "FAIL: infra/ に .tftpl が 1 つもない（検査するものがない）"
  exit 1
fi

rc=0
scripts_found=0
for tpl in "${TPLS[@]}"; do
  name="$(basename "$tpl" .tftpl)"
  rendered="$WORK/$name.rendered.sh"

  # %{ … } の命令（if・for）は、この置きかえでは展開できない。使ったら失敗にして、検査が黙って外れないようにする
  if grep -q '%{' "$tpl"; then
    echo "FAIL: $tpl に %{ } の命令がある（この検査では展開できない。検査の作りを直す）"
    rc=1
    continue
  fi

  # $${ は Terraform で「$ そのもの」。いったん印に替えてから ${名前} を仮の値にし、最後に ${ へ戻す
  sed -e 's/\$\$[{]/@@DOLLAR_BRACE@@/g' \
    -e 's/\$[{]\([A-Za-z_][A-Za-z0-9_]*\)[}]/TFVAR_\1/g' \
    -e 's/@@DOLLAR_BRACE@@/${/g' \
    "$tpl" > "$rendered"

  if shellcheck -s bash "$rendered"; then
    echo "PASS: $tpl（型紙全体）"
  else
    echo "FAIL: $tpl（型紙全体）"
    rc=1
  fi

  # heredoc で書き出す script（区切りが SCRIPT のもの）を 1 つずつ取り出す
  awk -v dir="$WORK" -v base="$name" '
    /<<'"'"'SCRIPT'"'"'$/ { n++; file = sprintf("%s/%s.script%d.sh", dir, base, n); on = 1; next }
    on && /^SCRIPT$/ { on = 0; close(file); next }
    on { print > file }
  ' "$rendered"

  for s in "$WORK/$name".script*.sh; do
    [ -e "$s" ] || continue
    scripts_found=$((scripts_found + 1))
    first="$(head -n 1 "$s")"
    if [ "$first" != "#!/bin/bash" ]; then
      echo "FAIL: $tpl の中の script $(basename "$s") が #!/bin/bash で始まらない（$first）"
      rc=1
      continue
    fi
    if shellcheck -s bash "$s"; then
      echo "PASS: $tpl の中の script $(basename "$s")（$(wc -l < "$s") 行）"
    else
      echo "FAIL: $tpl の中の script $(basename "$s")"
      rc=1
    fi
  done
done

if [ "$scripts_found" -eq 0 ]; then
  echo "FAIL: heredoc（<<'SCRIPT'）で書き出す script が 1 つも見つからない（検査が空振りしている）"
  rc=1
fi

exit "$rc"
