#!/usr/bin/env bash
# push の前の全確認を、CI と同じ順で 1 コマンドにしたもの（リポジトリの直下で：bash scripts/precheck.sh [--e2e] [説明文のファイル 画面のテストの件数]）。
# --e2e（最初に書く）：手元の本物の Chrome の通し（e2e/ の npm run e2e。数分かかる。CI にはない）も、最後に走らせる。
#   画面の見た目・写真・通信の道を変えたときは付ける。付けなかったときは、終わりの行に「走らせていない」と出る
# 目的：最後にファイルを直したあとに、手元で確かめられるものを全部走らせる（2026-11-24。設計書に 1 文を足しただけで、
#       文を数える画面のテストが落ち、CI を 1 回分むだにしたため）。**最後の編集のあとに、必ず実行する。**
# 走らせるもの（上から。1 つでも落ちたら、そこで止めて、落ちたものの名前を出す）：
#   1. scripts/check-docs.sh（文書の一覧・リンク・場面の番号の範囲）
#   2. backend：gofmt（scripts/check-gofmt.sh。CI の backend の job も同じ台本）・go vet・go test
#   3. frontend：npm run lint・npm run build・vitest（手元の vitest は環境の問題で --pool=vmThreads を付ける）
#   4. 説明文のファイルと件数を渡したときだけ：scripts/check-pr-body.sh
# 走らせないもの（手元で動かせない・重い）：go test -race（CI のみ）・scripts/test の Docker・infra の検査（infra を変えたときは、infra-check を別に）
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
with_e2e=0
if [ "${1:-}" = "--e2e" ]; then
  with_e2e=1
  shift
fi
# 知らない指定（書きまちがい・順番ちがい）を、説明文のファイル名として黙って受けない
for a in "$@"; do
  case "$a" in
    --*) echo "precheck 失敗：知らない指定 ${a}（--e2e は最初に書く）"; exit 2 ;;
  esac
done
body="${1:-}"
tests="${2:-}"

# Windows の Git Bash では npm・npx が .cmd（standard の名前では動かない）。あれば .cmd を使う
npm_cmd=npm; npx_cmd=npx
command -v npm.cmd >/dev/null 2>&1 && npm_cmd=npm.cmd
command -v npx.cmd >/dev/null 2>&1 && npx_cmd=npx.cmd

failed=()
step() {
  local name="$1"; shift
  echo "=== ${name} ==="
  if "$@"; then
    echo "--- OK: ${name}"
  else
    echo "--- NG: ${name}"
    failed+=("${name}")
    return 1
  fi
}

# 1 つ目が落ちたら、そこで止める（あとの確認は、直してからでよい）
run() {
  step "$@" || { echo; echo "precheck 失敗：${failed[*]}"; exit 1; }
}

run "check-docs" bash scripts/check-docs.sh
run "gofmt" bash scripts/check-gofmt.sh
run "go vet" bash -c 'cd backend && go vet ./...'
run "go test" bash -c 'cd backend && go test -count=1 ./...'
run "npm run lint" bash -c "cd frontend && ${npm_cmd} run lint"
run "npm run build" bash -c "cd frontend && ${npm_cmd} run build"
run "vitest" bash -c "cd frontend && ${npx_cmd} vitest run --pool=vmThreads"
if [ -n "$body" ]; then
  if [ -n "$tests" ]; then
    run "check-pr-body" bash scripts/check-pr-body.sh "$body" --tests "$tests"
  else
    run "check-pr-body" bash scripts/check-pr-body.sh "$body"
  fi
fi

if [ "$with_e2e" -eq 1 ]; then
  run "e2e（本物の Chrome）" bash -c "cd e2e && ${npm_cmd} run e2e"
  e2e_note="e2e も実行"
else
  e2e_note="e2e は走らせていない（--e2e で走る）"
fi

echo
echo "precheck 全部 OK（手元で確かめられる分。${e2e_note}。go test -race・Docker のシェルのテスト・infra は CI で）"
