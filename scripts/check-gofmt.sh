#!/usr/bin/env bash
# backend の Go ファイルが、全部 gofmt 済みかを確かめる（リポジトリの直下で：bash scripts/check-gofmt.sh）。
# 手元の precheck（scripts/precheck.sh）と CI の backend の job が、同じこの台本を呼ぶ（検査が 2 か所でずれないように）。
# Windows で取り出したファイルは改行が CRLF になることがあるので、CR を除いてから gofmt に渡す。
# 「検査できなかった」（gofmt がない・失敗した・対象が 0 件）は、合格にしない。
# 毎回、先に悪い例の表（selftest）を流して、この検査が止まるべき形で止まることを確かめる。
# 落ちたときは、出た一覧のファイルを 1 つずつ直す。
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1

# check_tree フォルダ：全部整っていて 1 件以上なら 0、そうでなければ一覧を出して 1
check_tree() {
  local dir="$1" f out count=0
  local bad=()
  while IFS= read -r f; do
    count=$((count + 1))
    if ! out="$(tr -d '\r' < "$f" | "${GOFMT:-gofmt}" -l 2>&1)"; then
      bad+=("$f（gofmt が失敗：${out}）")
    elif [ -n "$out" ]; then
      bad+=("$f")
    fi
  done < <(find "$dir" -name '*.go' | sort)

  if [ "$count" -eq 0 ]; then
    echo "検査する Go ファイルが 1 つもありません：${dir}"
    return 1
  fi
  if [ "${#bad[@]}" -gt 0 ]; then
    echo "gofmt で整っていない・検査できない Go ファイル（${#bad[@]} 件）："
    printf '  %s\n' "${bad[@]}"
    return 1
  fi
}

# selftest：悪い例の表。期待とちがえば 1（この検査そのものが壊れている）
selftest() {
  local tmp ng=0
  tmp="$(mktemp -d)" || return 1
  mkdir "$tmp/good" "$tmp/crlf" "$tmp/unformatted" "$tmp/syntax" "$tmp/empty"
  printf 'package a\n\nfunc f() {}\n' > "$tmp/good/a.go"
  printf 'package a\r\n\r\nfunc f() {}\r\n' > "$tmp/crlf/a.go"
  printf 'package a\n\nfunc  f( )  {}\n' > "$tmp/unformatted/a.go"
  printf 'package a\n\nfunc {\n' > "$tmp/syntax/a.go"

  expect() { # expect 期待する終了コード 名前 フォルダ
    local got=0
    check_tree "$3" > /dev/null 2>&1 || got=1
    if [ "$got" != "$1" ]; then
      echo "selftest NG：$2（期待 $1、結果 $got）"
      ng=1
    fi
  }
  expect 0 "整っているファイル" "$tmp/good"
  expect 0 "改行が CRLF の整っているファイル" "$tmp/crlf"
  expect 1 "整っていないファイル" "$tmp/unformatted"
  expect 1 "文法の誤り（gofmt が失敗する）" "$tmp/syntax"
  expect 1 "対象が 0 件" "$tmp/empty"
  expect 1 "フォルダがない" "$tmp/nothing"
  GOFMT="$tmp/no-such-gofmt" expect 1 "gofmt がない" "$tmp/good"

  rm -rf "$tmp"
  return "$ng"
}

selftest || exit 1
check_tree backend || exit 1
echo "OK: backend の Go ファイルは全部 gofmt 済みです"
