#!/usr/bin/env bash
# 文書の機械的な食いちがいを確かめる（リポジトリの直下で動かす：bash scripts/check-docs.sh）。
# 確かめること（これだけ。数・言い回し・見出しの食いちがいは、docs/checklist-before-writing.md の「A 文書」で人が確かめる）：
#   1. docs/ の下の *.md と直下の CLAUDE.md が、すべて README.md の「ドキュメントの一覧」の表（行頭が「| [」の行）に載っている
#   2. README.md・CLAUDE.md と docs/ の下の *.md の中の相対リンク（[文字](ファイル.md)）が、実在するファイルを指している
#      （コードの枠・`…` の中の例、http・メール、リポジトリの外（../../）、.md 以外は見ない。`#見出し` の有無は見ない）
#      見る書き方は `[文字](ファイル.md)` と `[文字](ファイル.md "タイトル")` だけ（空白入りのファイル名・参照式 `[ref]: x.md`・HTML の <a href> は見ない。使わない決まり）
#   3. コードの枠（```）が、どの文書でも閉じている（閉じていないと、以降のリンクを全部「コード」として読み飛ばしてしまう）
#   4. 行番号で文書の中を指す参照（「○○.md の N 行」「上の N 行」（N は 2 桁以上））がない（行が増えるとずれるので、名前で指す）
set -euo pipefail

cd "$(dirname "$0")/.."
status=0

# CR を取り、コードの枠（```）の中を捨て、`…` の中の例を消して読む（例として書いたリンクを本物と見まちがえない）
# shellcheck disable=SC2016  # awk・sed の式は、シェルに展開させず、そのまま渡すため単引用符にしている
prose() {
  tr -d '\r' <"$1" | awk '/^```/ { skip = !skip; next } !skip' | sed -E 's/`[^`]*`//g'
}

# 直下の CLAUDE.md（作業の決まり。最初に読むもの）も文書として見る（README の表に載っているか・リンク・枠・行番号の参照）。
# 2-7 で足したとき、表に載せ忘れたのに、ここが docs/ の下だけを見ていたため止まらなかった
mapfile -t docs < <({ find docs -name '*.md'; [ -f CLAUDE.md ] && echo CLAUDE.md; } | LC_ALL=C sort)

# 1. README の表に載っていない文書。表の行（行頭が「| [」）だけを見る（本文のリンクだけで OK にしない）
readme_table=$(tr -d '\r' <README.md | grep -a '^| \[' || true)
for f in "${docs[@]}"; do
  # 表のリンクに #見出し が付いていても（`(docs/a.md#sec)`）載っているとみなす
  if ! grep -qaF -e "(${f})" -e "(${f}#" <<<"$readme_table"; then
    echo "NG: ${f} が README.md の「ドキュメントの一覧」の表にありません"
    status=1
  fi
done

# 3. コードの枠（```）が閉じていない文書（行数が奇数）
for src in README.md "${docs[@]}"; do
  fences=$(tr -d '\r' <"$src" | grep -ac '^```' || true)
  if [ $((fences % 2)) -ne 0 ]; then
    echo "NG: ${src} のコードの枠が閉じていません（枠の行が ${fences} 行＝奇数）"
    status=1
  fi
done

# 2. 壊れた相対リンク
for src in README.md "${docs[@]}"; do
  dir=$(dirname "$src")
  # [文字](リンク先) か [文字](リンク先 "タイトル") の、リンク先だけを取り出す
  while IFS= read -r link; do
    target=${link%%#*}   # ページ内の見出し（#…）は外す
    [ -z "$target" ] && continue
    case "$target" in
      http://* | https://* | mailto:*) continue ;;
      ../../*) continue ;; # リポジトリの外（cursor/review-findings。GitHub にはない）
      *.md) ;;
      *) continue ;;       # .md 以外（図・ソース・ディレクトリ）は見ない
    esac
    # 先頭が / のリンクは、リポジトリの直下から数える（GitHub の決まり）
    case "$target" in
      /*) path=".${target}" ;;
      *) path="${dir}/${target}" ;;
    esac
    if [ ! -f "$path" ]; then
      echo "NG: ${src} のリンク先 ${target} がありません"
      status=1
    fi
  done < <(prose "$src" | grep -aoE '\]\([^) ]+( "[^"]*")?\)' | sed -E 's/^\]\(//; s/( "[^"]*")?\)$//' || true)
done

# 4. 行番号で文書の中を指す参照（「○○.md の N 行」「上の N 行」（N は 2 桁以上））。行が増えるとずれる（2-7 で 1 行ずれていた）。
#    箇条・表の行・見出しの「名前」で指す決まり（checklist-before-writing.md の A3）。「ログに 1 行」のような数量の話は見ない
for src in README.md "${docs[@]}"; do
  # 「前の」「後の」は、前の字が区切り（行頭・空白・括弧・読点など）のときだけ見る（「最後の 10 行」「以前の 20 行」を巻き込まない）。
  # 日本語の字は、ロケールによらないよう、[...] ではなく ( | ) で並べる。数字と「行」の間の空白と、範囲（12・13／10〜20）も見る
  # -o：当たった所だけを出す（長い行を途中で切らない）
  if hits=$(prose "$src" | grep -anoE '\.md の ?[0-9]{2,}((・|〜|~|-)[0-9]+)* ?行|(^|[[:space:]]|（|\(|、|，|。|「|『|：|:|\|)(上|下|前|後)の ?[0-9]{2,}((・|〜|~|-)[0-9]+)* ?行'); then
    while IFS= read -r hit; do
      echo "NG: ${src} に行番号の参照があります（箇条・表の行の名前で指す）：${hit}"
      status=1
    done <<<"$hits"
  fi
done

if [ "$status" -eq 0 ]; then
  echo "OK: 文書の一覧とリンクに食いちがいはありません"
fi
exit "$status"
