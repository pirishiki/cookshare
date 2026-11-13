#!/usr/bin/env bash
# restore.sh・backup.sh のテストを全部動かす入口（docs/scenarios-restore.md の場面 R1〜R34・B1〜B19・S1〜S3。枠組みの自己テストは T0）。
# 場面の一覧は、関数名の前置き（test_T0・test_R・test_B・test_S）で自動で拾う。新しい場面は test_*.sh に test_R… / test_B… の関数を足すだけでよい。
#   Linux（CI の ubuntu・Docker の amazonlinux）で動かす：bash scripts/test/run.sh
#   手元の Windows では Git Bash から：bash scripts/test/docker-run.sh（Docker の中でこの run.sh を動かす）
# 終了コード：0＝全部 PASS／1＝FAIL がある／2＝必要な道具がなくてテストを飛ばした（黙って通さない）
# 本物の AWS にはつながない（テストは偽の aws を PATH の先頭に置く）。
# ShellCheck に「source で読むファイルは、この script と同じフォルダにある」と教える
# （どのフォルダから ShellCheck を動かしても、読み込んだ先まで調べられるように）
# shellcheck source-path=SCRIPTDIR
set -u

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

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
. "$TEST_DIR/lib.sh"
# shellcheck source=./test_selftest.sh
. "$TEST_DIR/test_selftest.sh"
# shellcheck source=./test_restore.sh
. "$TEST_DIR/test_restore.sh"
# shellcheck source=./test_backup.sh
. "$TEST_DIR/test_backup.sh"
# shellcheck source=./test_common.sh
. "$TEST_DIR/test_common.sh"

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

# 順番：枠組みの自己テスト → 戻す(R) → 取る(B) → 共通(S)
for prefix in test_T0 test_R test_B test_S; do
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
  echo "（SKIP は確かめていません。ShellCheck などの道具を入れて動かし直してください）"
fi
echo "================================================================"

if [ "$FAIL_N" -gt 0 ]; then
  exit 1
fi
exit 0
