#!/usr/bin/env bash
# go test -race を 3 つのグループに分けて動かす（CI の backend-race-groups job が、グループごとに 1 回ずつ呼ぶ）。
#
# なぜ分けるか：サーバーのテストは 1 つのパッケージで、-race を付けると約 8 分かかり、PR のたびに待つ。
# 重い 5 つ（2026-11-22 に CI で測った：SR21 が約 233 秒・壊れた入力の一括が約 85 秒・RV34 が約 44 秒・
# 全マスの表が約 26 秒・全コードポイントの突き合わせが約 11 秒。そのあとに足した分は、下の日付つきの行）を別の job に出し、同時に動かして待ち時間を短くする。
# 2026-12-02（PR #49）：写真の全マスの表（TestPhotosMatrix_AllCells）も heavy に足した（4-1 でマスが増え、rest が 10 分を超えたため）。
# 2026-12-06：DEBUG のログの一括（TestDG6_SweepEveryFourHundredHasOneRefused）も heavy に足した（壊れた入力の一括と同じマスをもう 1 回流す。-race では測っていない）。
#
# 使い方：bash scripts/race-groups.sh slow|heavy|rest
#   slow  … SLOW_TESTS だけ
#   heavy … HEAVY_TESTS だけ
#   rest  … 上の 2 つを除いた全部（新しく足したテストは、ここに自動で入る＝どの job にも入らない漏れが起きない）
#
# 決まりの本体：重いテストの名前の一覧は、この 2 つの配列だけに書く（ほかに書き写さない）。
# 名前の書きまちがい・消したテストの名前の残り・script の配線のまちがいは、普通の go test の
# backend/race_groups_test.go が止める（悪い例で落ちることも、そのテストが確かめる）。
# 手元（Windows）では -race が動かない（gcc が要る）ので、本物の実行は CI の Linux で行う。
# 手元で「グループの分け方・PASS の確かめ」の流れだけ試すときは、RACE_FLAG= を空にする（例：RACE_FLAG= bash scripts/race-groups.sh heavy）。
# 空にすると -race が付かないので、データ競合の検査にはならない。CI（環境変数 CI がある所）では RACE_FLAG を設定すると失敗にする。
set -euo pipefail
# bash 4.3 以上が要る（declare -n・空の配列を set -u で展開する形）。CI の ubuntu・amazonlinux・Git Bash は 5.x

# 名前は空白で区切り、配列ごとに 1 行で書く（複数行に分けない。G1〜G12 のテストの読み取り〔lib.sh の script_table_list〕が 1 行だけを読むため）。
# 配列は 1 回だけ定義し、+= で足さない。これらは backend/race_groups_test.go が止める
SLOW_TESTS=(TestSR21_SameOrderAsSlowQuery)
HEAVY_TESTS=(TestBrokenSweep_AllCells TestRevenge_RV34_StoriesPlanHasNoFullScan TestTipsMatrix_AllCells TestValidateCodepoints_GoMatchesGolden TestPhotosMatrix_AllCells TestDG6_SweepEveryFourHundredHasOneRefused)

group="${1:-}"
cd "$(dirname "$0")/../backend"

# go test の時間の上限。Go の決まり（10 分）のままだと、rest が CI の機械の速さの揺れ（3 分ほど）で切れた
# （2026-12-02、PR #49：写真の全マスの表を足した rest が 10 分を超えた。写真の表は heavy に移した。3 回目の CI では、機械が遅く、
# 写真の表が -race だけで 670 秒・rest も 14 分を超えたので、ユーザー決定「上限をさらに上げる」で 28 分にした）。
# CI の job の上限（ci.yml の backend-race-groups の timeout-minutes＝35）より短くして、切れたときは go test が
# 動いていたテストの名前を出して止まるようにする（job の上限で切れると、名前が出ない）
GO_TIMEOUT=28m

# -race を付けるか。RACE_FLAG が未設定なら付ける（CI はこちら）。空にすると付けない（手元で流れだけ試すとき）
race_args=()
if [ -n "${CI:-}" ] && [ "${RACE_FLAG+set}" = "set" ]; then
  # CI で -race が黙って外れたまま緑になるのを防ぐ
  echo "::error::CI では RACE_FLAG を設定しない（データ競合の検査が外れてしまう）" >&2
  exit 2
fi
if [ -n "${RACE_FLAG--race}" ]; then
  race_args=("${RACE_FLAG--race}")
else
  echo "注意：-race なしで動かします（RACE_FLAG が空）。データ競合の検査にはなりません" >&2
fi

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
  local log rc=0
  log="$(mktemp)"
  # tee でログに残しつつ、go test の失敗はそのまま失敗にする（pipefail）。失敗しても後始末まで進むよう、終了コードを持ち回る
  go test "${race_args[@]}" -count=1 -timeout "$GO_TIMEOUT" -v -run "$(join_regex "$@")" ./... | tee "$log" || rc=$?
  if [ "$rc" -eq 0 ]; then
    assert_all_passed "$log" "$@" || rc=$?
  fi
  rm -f "$log"
  return "$rc"
}

# 名前の一覧は、グループの名前から配列を引く（slow なら SLOW_TESTS・heavy なら HEAVY_TESTS）。
# 行ごとに手で書くと、slow と heavy の取りちがいで、どの job にも入らないテストが出る
case "$group" in
  slow | heavy)
    declare -n tests="${group^^}_TESTS"
    run_named "${tests[@]}"
    ;;
  rest)
    go test "${race_args[@]}" -count=1 -timeout "$GO_TIMEOUT" -skip "$(join_regex "${SLOW_TESTS[@]}" "${HEAVY_TESTS[@]}")" ./...
    ;;
  *)
    echo "使い方：bash scripts/race-groups.sh slow|heavy|rest" >&2
    exit 2
    ;;
esac
