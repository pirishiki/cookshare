#!/usr/bin/env bash
# restore.sh・backup.sh のテスト（と、go test -race を分ける scripts/race-groups.sh のテスト G1〜G12。docs/scenarios-race-groups.md）を全部動かす入口（docs/scenarios-restore.md の場面 R1〜R60・B1〜B39・S1〜S3。枠組みの自己テストは T0。9 節の札の場面 R50〜R59・B30〜B39 は test_active.sh）。
# 場面の一覧は、関数名の前置き（test_T0・test_R・test_B・test_S・test_G）で自動で拾う。新しい場面は test_*.sh に test_R… / test_B… の関数を足すだけでよい。
#   Linux（CI の ubuntu・Docker の amazonlinux）で動かす：bash scripts/test/run.sh
#   手元の Windows では Git Bash から：bash scripts/test/docker-run.sh（Docker の中でこの run.sh を動かす）
# 終了コード：0＝全部 PASS／1＝FAIL がある（COOKSHARE_TEST_REQUIRE_NO_SKIP=1 のときは SKIP があっても 1）／
#             2＝必要な道具がなくてテストを飛ばした（黙って通さない）
# 本物の AWS にはつながない（テストは偽の aws を PATH の先頭に置く）。
# ShellCheck に「source で読むファイルは、この script と同じフォルダにある」と教える
# （どのフォルダから ShellCheck を動かしても、読み込んだ先まで調べられるように）
# shellcheck source-path=SCRIPTDIR
set -u

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 「SKIP があれば失敗」の指定は、最初に読んでおく（テストごとの reset_env が COOKSHARE_* を全部消すため）
REQUIRE_NO_SKIP="${COOKSHARE_TEST_REQUIRE_NO_SKIP:-0}"

# --- 必要な道具の確認。足りなければ「飛ばした」と大きく出して終了コード 2 ---
missing=()
for c in bash sqlite3 flock timeout mkfifo stat mktemp sha256sum dd tr; do
  if ! command -v "$c" >/dev/null 2>&1; then
    missing+=("$c")
  fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo
  echo "################################################################"
  echo "#  SKIP（飛ばした）：テストを 1 件も動かしていません"
  echo "#  見つからない道具: ${missing[*]}"
  echo "#  Linux（Docker・CI）で動かしてください: bash scripts/test/docker-run.sh"
  echo "################################################################"
  echo
  exit 2
fi

# shellcheck source=./lib.sh
. "$TEST_DIR/lib.sh" || { echo "テストのファイルを読み込めません：lib.sh" >&2; exit 1; }
# shellcheck source=./test_selftest.sh
. "$TEST_DIR/test_selftest.sh" || { echo "テストのファイルを読み込めません：test_selftest.sh" >&2; exit 1; }
# shellcheck source=./test_restore.sh
. "$TEST_DIR/test_restore.sh" || { echo "テストのファイルを読み込めません：test_restore.sh" >&2; exit 1; }
# shellcheck source=./test_backup.sh
. "$TEST_DIR/test_backup.sh" || { echo "テストのファイルを読み込めません：test_backup.sh" >&2; exit 1; }
# shellcheck source=./test_active.sh
. "$TEST_DIR/test_active.sh" || { echo "テストのファイルを読み込めません：test_active.sh" >&2; exit 1; }
# shellcheck source=./test_common.sh
. "$TEST_DIR/test_common.sh" || { echo "テストのファイルを読み込めません：test_common.sh" >&2; exit 1; }
# shellcheck source=./test_race_groups.sh
. "$TEST_DIR/test_race_groups.sh" || { echo "テストのファイルを読み込めません：test_race_groups.sh" >&2; exit 1; }

# テスト全体の作業場（終わったら、自分が作ったこの 1 か所だけを消す）
SUITE_ROOT="$(mktemp -d)"
# shellcheck disable=SC2329  # trap から呼ばれる
cleanup_suite() {
  stop_holder
  stop_lock_holder
  remove_sqliterc
  if [ -n "${SUITE_ROOT:-}" ] && [ -d "$SUITE_ROOT" ]; then
    rm -rf -- "$SUITE_ROOT"
  fi
}
trap cleanup_suite EXIT

echo "== restore.sh / backup.sh のテスト（偽の aws・本物の sqlite3 / flock）"
echo "   script: $RESTORE_SH"
echo "           $BACKUP_SH"
echo

# 順番：枠組みの自己テスト → 戻す(R) → 取る(B) → 共通(S) → go test -race の分け方(G。docs/scenarios-race-groups.md)
for prefix in test_T0 test_R test_B test_S test_G; do
  while IFS= read -r fn; do
    run_test "$fn"
  done < <(compgen -A function "$prefix" | sort -V)
done

echo
echo "================================================================"
echo "結果: PASS $PASS_N / FAIL $FAIL_N / SKIP $SKIP_N"
if [ "$FAIL_N" -gt 0 ]; then
  echo "FAIL したテスト:"
  printf '  %s\n' "${FAILED_NAMES[@]}"
fi
if [ "$SKIP_N" -gt 0 ]; then
  echo "SKIP したテスト:"
  printf '  %s\n' "${SKIPPED_NAMES[@]}"
  echo "（SKIP は確かめていません。ShellCheck などの道具を入れる・root で動かすなどして、動かし直してください）"
fi
echo "================================================================"

if [ "$FAIL_N" -gt 0 ]; then
  exit 1
fi
# CI（root で動かす）では、SKIP が 1 つでもあれば失敗にする（root が要るテストが SKIP のまま緑にならないように）。
# 手元の Docker では S1（ShellCheck が画像にない）が SKIP になるので、この指定はしない
if [ "$REQUIRE_NO_SKIP" = 1 ] && [ "$SKIP_N" -gt 0 ]; then
  echo "::error::SKIP が ${SKIP_N} 件あります（COOKSHARE_TEST_REQUIRE_NO_SKIP=1 では、全部動かす決まり）: ${SKIPPED_NAMES[*]}"
  exit 1
fi
exit 0
