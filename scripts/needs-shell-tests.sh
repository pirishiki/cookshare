#!/usr/bin/env bash
# precheck.sh が「Docker のシェルのテスト（scripts/test）を走らせる必要があるか」を決める部分（2026-11-27 にユーザーが決定）。
# 変わったファイルの名前を 1 行 1 つで標準入力に渡す。必要なら終了コード 0、要らなければ 1。
#   bash scripts/needs-shell-tests.sh --selftest：悪い例の表で、判定が壊れていないかを確かめる（いつも「要らない」になっても緑にならないように）
# 必要になるもの：シェルのテストが読むもの＝backend/store.go（表の一覧）・scripts/ の下・infra の *.tftpl（unit の時間切れの値）
set -euo pipefail

needs() { # 標準入力のファイル名に、当てはまるものが 1 つでもあれば 0
  tr -d '\r' | grep -E '^(backend/store\.go$|scripts/|infra/.*\.tftpl$)' >/dev/null
}

if [ "${1:-}" = "--selftest" ]; then
  ng=0
  expect() { # 期待（yes/no） 名前 入力
    local got=no
    if printf '%s\n' "$3" | needs; then got=yes; fi
    if [ "$got" != "$1" ]; then
      echo "NG: $2（期待 $1・結果 $got）"
      ng=1
    fi
  }
  expect yes "表の定義" "backend/store.go"
  expect yes "戻しの script" "scripts/restore.sh"
  expect yes "テストの道具" "scripts/test/lib.sh"
  expect yes "unit の雛形" "infra/app/user_data.sh.tftpl"
  expect yes "CRLF の行" "$(printf 'scripts/backup.sh\r')"
  expect yes "ほかのファイルに混ざる" "$(printf 'README.md\nbackend/store.go\ndocs/a.md')"
  expect no "何も変えていない" ""
  expect no "ほかの Go" "backend/social.go"
  expect no "テストの store" "backend/store_test.go"
  expect no "名前が似ている" "docs/scripts/memo.md"
  expect no "ほかの infra" "infra/app/main.tf"
  if [ "$ng" -ne 0 ]; then
    echo "needs-shell-tests の自己確認：失敗"
    exit 1
  fi
  echo "needs-shell-tests の自己確認：OK"
  exit 0
fi

needs
