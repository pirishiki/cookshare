#!/usr/bin/env bash
# push の前の全確認を、CI と同じ順で 1 コマンドにしたもの（リポジトリの直下で：bash scripts/precheck.sh [--e2e] [説明文のファイル 画面のテストの件数]）。
# --e2e（最初に書く）：手元の本物の Chrome の通し（e2e/ の npm run e2e。20 分ほどかかる。CI の chrome-all も、PR のたびに同じ全部を動かす）も、最後に走らせる。
#   画面の見た目・写真・通信の道を変えたときは付ける。付けなかったときは、終わりの行に「走らせていない」と出る
# 目的：最後にファイルを直したあとに、手元で確かめられるものを全部走らせる（2026-11-24。設計書に 1 文を足しただけで、
#       文を数える画面のテストが落ち、CI を 1 回分むだにしたため）。**最後の編集のあとに、必ず実行する。**
# 走らせるもの（上から。1 つでも落ちたら、そこで止めて、落ちたものの名前を出す）：
#   1. scripts/check-docs.sh（文書の一覧・リンク・場面の番号の範囲）
#   2. backend：gofmt（scripts/check-gofmt.sh。CI の backend の job も同じ台本）・go vet・go test
#   3. frontend：npm run lint・npm run build・vitest（手元の vitest は環境の問題で --pool=vmThreads を付ける）
#   4. 説明文のファイルと件数を渡したときだけ：scripts/check-pr-body.sh
#   5. Docker のシェルのテスト（scripts/test/docker-run.sh）：**何を変えたかに関係なく、いつも走らせる**。Docker が動いていないときは、
#      落とさずに、終わりの行を「全部 OK」にしないで「確かめていない」と出す（2026-11-27 にユーザーが決定。表の足し忘れが CI まで見つからない形を止める。
#      同じ日に、変えたファイルで走らせるかを選ぶ形はやめた。選ぶ所に、テストが読む文書の漏れ・名前の変更や日本語の名前の漏れ・
#      main に直接コミットすると飛ばす、の 3 つの穴があったため）
#   6. 設計図の terraform test（infra/persist・infra/app。偽の provider で動く。terraform がない・init していないときは「確かめていない」と出す）
#      e2e（--e2e のとき）は、その前に走る
# 走らせないもの（手元で動かせない・重い）：go test -race（CI のみ）・infra のほかの検査（fmt・TFLint・Trivy・ShellCheck。infra を変えたときは、infra-check を別に）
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
# E2E_ONLY（e2e の一部だけを動かす指定。e2e/run.mjs）が付いたままだと、一部だけの通しが「e2e も実行・全部 OK」に見える。
# 全確認では受けず、何も走らせる前に止める（2026-12-02、4-2 の再レビュー 1 回目の必須 1）
if [ "$with_e2e" -eq 1 ] && [ -n "${E2E_ONLY:-}" ]; then
  echo "precheck 失敗：E2E_ONLY=${E2E_ONLY} が付いています（e2e の一部だけを動かす指定）。全確認では使えません。unset E2E_ONLY してから、もう一度実行してください"
  exit 2
fi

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
# 手元（Windows）の go test は 8〜11 分かかり、既定の時間切れ 10 分に当たることがある（2026-11-29、3-6 のテストを足したあと 640 秒で止まった。
# CI の Linux では約 1.5 分）。手元だけ上限を 20 分にする（CI の go test はそのまま。遅いテストを隠すためではなく、止まったのか遅いだけかを分けるため）
run "go test" bash -c 'cd backend && go test -count=1 -timeout 20m ./...'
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

# Docker のシェルのテストはいつも走らせる（走らせるかを選ぶ所を作らない）。走らせられないときは、終わりの行で知らせる
shell_unverified=""
if ! docker info >/dev/null 2>&1; then
  shell_note="Docker のシェルのテストは確かめていない（Docker が動いていない）"
  shell_unverified="Docker が動いていないので、Docker のシェルのテストを走らせていない"
else
  echo "=== Docker のシェルのテスト ==="
  shell_log=$(mktemp)
  bash scripts/test/docker-run.sh 2>&1 | tee "$shell_log"
  shell_rc=${PIPESTATUS[0]}
  summary=$(grep -a '^結果: PASS' "$shell_log" | tail -n 1)
  rm -f "$shell_log"
  # 通すのは「終了コード 0 で、結果の行がある」ときだけ。Docker の中で道具が足りない（run.sh の終了コード 2）のは、
  # テストの画像が壊れているので、失敗にする。テストが消えていないか・最後まで走ったかは、run.sh が確かめる（件数と名前・終わりの印。scripts/test/guard.sh）
  if [ "$shell_rc" -eq 0 ] && [ -n "$summary" ]; then
    echo "--- OK: Docker のシェルのテスト"
    shell_note="Docker のシェルのテスト ${summary#結果: }（SKIP の分は確かめていない）"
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

# 設計図の、偽の provider のテスト（terraform test。AWS には何もしない・台帳にも触らない）。
# 2026-12-04：起動の台本（user_data）が 16 KB の上限を超えたのに、手元では気づけず CI で落ちた（4-3 の PR）。
# terraform が PATH にあり、init 済み（.terraform がある）のフォルダだけ走らせる。走らせられないときは、落とさずに、終わりの行で「確かめていない」と出す
tf_unverified=""
tf_note=""
tf_bin=""
if command -v terraform >/dev/null 2>&1; then
  tf_bin=terraform
else
  # winget で入れた terraform は PATH に入らないことがある（~/.claude の infra-check の 0.5 節と同じ場所）
  for cand in "${LOCALAPPDATA:-}"/Microsoft/WinGet/Packages/Hashicorp.Terraform_*/terraform.exe; do
    if [ -x "$cand" ]; then tf_bin=$cand; fi
  done
fi
for d in infra/persist infra/app; do
  if [ ! -d "$d" ]; then continue; fi
  if [ -z "$tf_bin" ] || [ ! -d "$d/.terraform" ]; then
    tf_unverified="${tf_unverified}${d} の terraform test を走らせていない（terraform がない・init していない）。"
    continue
  fi
  run "terraform test（${d}）" bash -c "cd '$d' && '$tf_bin' test -no-color >/dev/null"
  tf_note="terraform test も実行"
done

echo
if [ -n "$shell_unverified" ] || [ -n "$tf_unverified" ]; then
  echo "precheck：ほかは OK。ただし確かめていないものがある：${shell_unverified}${tf_unverified}（${e2e_note}。go test -race・infra のほかの検査は CI で）"
else
  echo "precheck 全部 OK（手元で確かめられる分。${e2e_note}。${shell_note}。${tf_note}。go test -race・infra のほかの検査〔fmt・TFLint・Trivy・ShellCheck〕は CI で）"
fi
