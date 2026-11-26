#!/usr/bin/env bash
# backend の Go ファイルが、全部 gofmt 済みかを確かめる（リポジトリの直下で：bash scripts/check-gofmt.sh）。
# 手元の precheck（scripts/precheck.sh）と CI の backend の job が、同じこの台本を呼ぶ（検査が 2 か所でずれないように）。
# Windows で取り出したファイルは改行が CRLF になるが、Git の中身は LF（.gitattributes・autocrlf）。
# gofmt は CRLF を差分と見るので、CR を除いてから比べる（Linux の CI では CR がないので、そのまま比べるのと同じ）。
# 整える：各ファイルを gofmt -w する（CRLF のファイルは、CR を除いて整えたあと、元の改行に戻す必要がある。手で直すより、この台本の出す一覧を見て個別に直す）
set -uo pipefail

cd "$(dirname "$0")/.."
bad=()
while IFS= read -r f; do
  if [ -n "$(tr -d '\r' < "$f" | gofmt -l)" ]; then
    bad+=("$f")
  fi
done < <(find backend -name '*.go' | sort)

if [ "${#bad[@]}" -gt 0 ]; then
  echo "gofmt で整っていない Go ファイル（${#bad[@]} 件）："
  printf '  %s\n' "${bad[@]}"
  exit 1
fi
echo "OK: backend の Go ファイルは全部 gofmt 済みです"
