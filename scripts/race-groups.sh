#!/usr/bin/env bash
# go test -race を 3 つのグループに分けて動かす（CI の backend-race job が、グループごとに 1 回ずつ呼ぶ）。
#
# なぜ分けるか：サーバーのテストは 1 つのパッケージで、-race を付けると約 8 分かかり、PR のたびに待つ。
# 重い 5 つ（2026-11-22 に CI で測った：SR21 が約 233 秒・壊れた入力の一括が約 85 秒・RV34 が約 44 秒・
# 全マスの表が約 26 秒・全コードポイントの突き合わせが約 11 秒）を別の job に出し、同時に動かして待ち時間を短くする。
#
# 使い方：bash scripts/race-groups.sh slow|heavy|rest
#   slow  … SLOW_TESTS だけ
#   heavy … HEAVY_TESTS だけ
#   rest  … 上の 2 つを除いた全部（新しく足したテストは、ここに自動で入る＝どの job にも入らない漏れが起きない）
#
# 決まりの本体：重いテストの名前の一覧は、この 2 つの配列だけに書く（ほかに書き写さない）。
# 名前の書きまちがい・消したテストの名前の残りは、普通の go test の backend/race_groups_test.go が止める。
# 手元（Windows）では -race が動かない（gcc が要る）ので、本物の実行は CI の Linux で行う。
# 手元で「グループの分け方・PASS の確かめ」の流れだけ試すときは、RACE_FLAG= を空にする（例：RACE_FLAG= bash scripts/race-groups.sh heavy）。
# 空にすると -race が付かないので、データ競合の検査にはならない（CI は空にしない）。
set -euo pipefail

# 1 行で書く（race_groups_test.go がこの形を読む）。名前は空白で区切る
SLOW_TESTS=(TestSR21_SameOrderAsSlowQuery)
HEAVY_TESTS=(TestBrokenSweep_AllCells TestRevenge_RV34_StoriesPlanHasNoFullScan TestTipsMatrix_AllCells TestValidateCodepoints_GoMatchesGolden)

group="${1:-}"
cd "$(dirname "$0")/../backend"

# -race を付けるか。RACE_FLAG が未設定なら付ける（CI はこちら）。空にすると付けない（手元で流れだけ試すとき）
race_args=()
if [ -n "${RACE_FLAG--race}" ]; then race_args=("${RACE_FLAG--race}"); fi

# 名前の配列を「^(A|B|C)$」の形にする（-run・-skip は正規表現。^$ で名前の一部だけ合う誤爆を防ぐ）
join_regex() {
  local IFS='|'
  echo "^($*)\$"
}

# 動かしたあと、名前をつけたテストが本当に PASS したかを確かめる。
# -run は、名前が 1 つも合わなくても「テストなし」で成功してしまう（書きまちがいで黙って緑になる）ため
assert_all_passed() {
  local log="$1"
  shift
  local name
  for name in "$@"; do
    if ! grep -q "^--- PASS: ${name} " "$log"; then
      echo "::error::${name} が PASS していない（動かなかった・名前のまちがい・失敗のどれか）" >&2
      return 1
    fi
  done
}

run_named() {
  local log
  log="$(mktemp)"
  # tee でログに残しつつ、go test の失敗はそのまま失敗にする（pipefail）
  go test "${race_args[@]}" -count=1 -v -run "$(join_regex "$@")" ./... | tee "$log"
  assert_all_passed "$log" "$@"
  rm -f "$log"
}

case "$group" in
  slow)  run_named "${SLOW_TESTS[@]}" ;;
  heavy) run_named "${HEAVY_TESTS[@]}" ;;
  rest)  go test "${race_args[@]}" -count=1 -skip "$(join_regex "${SLOW_TESTS[@]}" "${HEAVY_TESTS[@]}")" ./... ;;
  *)
    echo "使い方：bash scripts/race-groups.sh slow|heavy|rest" >&2
    exit 2
    ;;
esac
