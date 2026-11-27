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
#   5. Docker のシェルのテスト（scripts/test/docker-run.sh）：main からの変更（コミットしていないもの・新しいファイルもふくむ）に、
#      そのテストが読むもの（scripts/needs-shell-tests.sh が決める）があるときだけ。必要なのに Docker が動いていないときは、
#      落とさずに、終わりの行を「全部 OK」にしないで「確かめていない」と出す（2026-11-27 にユーザーが決定。表の足し忘れが CI まで見つからない形を止める）
# 走らせないもの（手元で動かせない・重い）：go test -race（CI のみ）・infra の検査（infra を変えたときは、infra-check を別に）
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

# Docker のシェルのテストが要るか。main との差が調べられないときは、要る側に倒す（黙って飛ばさない）
changed_files() {
  local base
  base=$(git merge-base main HEAD) || return 1
  git diff --name-only "$base" || return 1
  git ls-files --others --exclude-standard || return 1
}
run "needs-shell-tests の自己確認" bash scripts/needs-shell-tests.sh --selftest
shell_unverified=""
if ! changed=$(changed_files); then
  need_shell=1
elif printf '%s\n' "$changed" | bash scripts/needs-shell-tests.sh; then
  need_shell=1
else
  need_shell=0
fi
if [ "$need_shell" -eq 0 ]; then
  shell_note="Docker のシェルのテストは、読むものを変えていないので走らせていない"
elif ! docker info >/dev/null 2>&1; then
  shell_note="Docker のシェルのテストは確かめていない（Docker が動いていない）"
  shell_unverified="Docker が動いていないので、Docker のシェルのテストを走らせていない"
else
  echo "=== Docker のシェルのテスト ==="
  shell_log=$(mktemp)
  bash scripts/test/docker-run.sh 2>&1 | tee "$shell_log"
  shell_rc=${PIPESTATUS[0]}
  summary=$(grep -a '^結果: PASS' "$shell_log" | tail -n 1)
  skipped=$(grep -ac 'SKIP（飛ばした）' "$shell_log" || true)
  rm -f "$shell_log"
  if [ "$shell_rc" -eq 0 ] && [ -n "$summary" ]; then
    echo "--- OK: Docker のシェルのテスト"
    shell_note="Docker のシェルのテスト ${summary#結果: }（SKIP の分は確かめていない）"
  elif [ "$shell_rc" -eq 2 ] && [ -n "$summary" ] && [ "${skipped:-0}" -gt 0 ]; then
    # 終了コード 2 は、bash の構文エラーでも返る。結果の行と「飛ばした」の行がそろうときだけ、飛ばした扱いにする
    shell_note="Docker のシェルのテストは確かめていない（道具がなく飛ばした。${summary}）"
    shell_unverified="Docker のシェルのテストが、道具がなく飛ばされた"
  else
    echo "--- NG: Docker のシェルのテスト"
    echo
    echo "precheck 失敗：Docker のシェルのテスト（終了コード ${shell_rc}）"
    exit 1
  fi
fi

if [ "$with_e2e" -eq 1 ]; then
  run "e2e（本物の Chrome）" bash -c "cd e2e && ${npm_cmd} run e2e"
  e2e_note="e2e も実行"
else
  e2e_note="e2e は走らせていない（--e2e で走る）"
fi

echo
if [ -n "$shell_unverified" ]; then
  echo "precheck：ほかは OK。ただし確かめていないものがある：${shell_unverified}（${e2e_note}。go test -race・infra は CI で）"
else
  echo "precheck 全部 OK（手元で確かめられる分。${e2e_note}。${shell_note}。go test -race・infra は CI で）"
fi
