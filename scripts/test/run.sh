#!/usr/bin/env bash
# restore.sh・backup.sh のテスト（と、go test -race を分ける scripts/race-groups.sh のテスト G1〜G12。docs/scenarios-race-groups.md）を全部動かす入口（docs/scenarios-restore.md の場面 R1〜R60・B1〜B39・S1〜S3。枠組みの自己テストは T0。9 節の札の場面 R50〜R59・B30〜B39 は test_active.sh。死活の見張り〔infra/app/user_data.sh.tftpl の cookshare-health〕の H1〜H6 と、CloudFront を通した見張りの HE1〜HE6 は test_health.sh＝docs/scenarios-terraform.md の見張りの状態の表と「CloudFront を通した見張り」）。
# 場面の一覧は、関数名の前置き（test_T0・test_R・test_B・test_S・test_G）で自動で拾う。新しい場面は test_*.sh に test_R… / test_B… の関数を足し、下の EXPECTED_TESTS を同じ数だけ増やす（新しいファイルなら TEST_FILES と source の行にも足す）。確かめは assert_* か checked で数える（何も確かめないテストは FAIL）。
#   Linux（CI の ubuntu・Docker の amazonlinux）で動かす：bash scripts/test/run.sh
#   手元の Windows では Git Bash から：bash scripts/test/docker-run.sh（Docker の中でこの run.sh を動かす）
# 終了コード：0＝全部 PASS で、最後まで走った／1＝FAIL がある・テストが走らないまま終わりそう（件数や名前が合わない・最後まで来ない・
#             読み込めない・前置きに合わない・同じ名前・部品の自己確認の失敗。guard.sh の冒頭）・
#             COOKSHARE_TEST_REQUIRE_NO_SKIP=1 のときは SKIP があっても 1／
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

# テストが走らないまま緑にならないための部品（guard.sh）。先に、部品そのものを確かめる
# shellcheck source=./guard.sh
. "$TEST_DIR/guard.sh" || { echo "テストのファイルを読み込めません：guard.sh" >&2; exit 1; }
GUARD_DIR="$(mktemp -d)" || exit 1
guard_selftest "$GUARD_DIR"
guard_rc=$?
rm -rf -- "$GUARD_DIR" # 自己確認が失敗しても、作った一時フォルダは消してから止める（O2）
[ "$guard_rc" -eq 0 ] || exit 1

# テスト全体の後片づけ。どの終わり方（テストの中の exit・読み込み中の exit も）でも、終わりの trap が呼ぶ
SUITE_ROOT=""
# shellcheck disable=SC2329  # 終わりの trap（guard_on_exit）から、GUARD_ON_EXIT_HOOK の名前で呼ばれる
cleanup_suite() {
  # lib.sh を読む前に終わったときは、まだ部品がないので、呼ばない
  if declare -F stop_holder >/dev/null; then
    stop_holder
    stop_lock_holder
    remove_sqliterc
  fi
  if [ -n "${SUITE_ROOT:-}" ] && [ -d "$SUITE_ROOT" ]; then
    rm -rf -- "$SUITE_ROOT"
  fi
}
# ここから先は、いちばん最後の「GUARD_FINISHED=1」まで来ずに終了コード 0 で終わったら、1 にする（S2。テストの中の exit 0 など）
GUARD_ON_EXIT_HOOK=cleanup_suite
guard_install_exit_trap

# 動かすテストの件数（PASS＋FAIL＋SKIP）。**ちょうど**で比べる。テストを足したり減らしたりしたら、この数を直す
EXPECTED_TESTS=147
# run.sh が拾うテストの名前の前置き（この順に動かす。H は死活の見張り＝test_health.sh。4-1 の見直しの M1）
TEST_PREFIXES=(test_T0 test_R test_B test_S test_G test_H)
# 読み込むテストのファイル（この順に読む）。フォルダの test_*.sh は、全部ここに書く（下で突き合わせる）
TEST_FILES=(test_selftest.sh test_restore.sh test_backup.sh test_active.sh test_common.sh test_race_groups.sh test_health.sh)

# フォルダにあるのに一覧にないテストのファイルを止める（読み込み忘れで、そのファイルのテストが全部黙って走らない。S3）
guard_same_names "$(cd "$TEST_DIR" && printf '%s\n' test_*.sh)" "$(printf '%s\n' "${TEST_FILES[@]}")" \
  "フォルダの test_*.sh" "run.sh の TEST_FILES" || exit 1

# 読み込む前に、全部のファイルを調べる（構文エラー・警告があれば止める）
for f in lib.sh "${TEST_FILES[@]}"; do
  guard_loadable "$TEST_DIR/$f" || { echo "テストのファイルを読み込めません：$f" >&2; exit 1; }
done

# 読み込みの終了コードは見ない（最後の命令が偽の正しいファイルで止まるため。壊れたファイル・ないファイルは上の確かめで止まる）
# shellcheck source=./lib.sh
. "$TEST_DIR/lib.sh"
# shellcheck source=./test_selftest.sh
. "$TEST_DIR/test_selftest.sh"
# shellcheck source=./test_restore.sh
. "$TEST_DIR/test_restore.sh"
# shellcheck source=./test_backup.sh
. "$TEST_DIR/test_backup.sh"
# shellcheck source=./test_active.sh
. "$TEST_DIR/test_active.sh"
# shellcheck source=./test_common.sh
. "$TEST_DIR/test_common.sh"
# shellcheck source=./test_race_groups.sh
. "$TEST_DIR/test_race_groups.sh"
# shellcheck source=./test_health.sh
. "$TEST_DIR/test_health.sh"

# 定義したテストを確かめる（S3）：
#   - 字で拾った定義に、同じ名前が 2 つない（あとのほうが前のほうを上書きして、前のほうが黙って消える）
#   - 字で拾った定義と、読み込んだあとの関数（compgen）が同じ（読み込み忘れ・字で拾えない書き方を止める）
#   - 全部の名前が、前置きのどれかで始まる（合わない名前は拾われず、黙って走らない）
DEFINED_STATIC="$(cd "$TEST_DIR" && guard_defined_tests "${TEST_FILES[@]}")"
DEFINED_TESTS="$(compgen -A function test_)"
guard_no_dups "$DEFINED_STATIC" || exit 1
guard_same_names "$DEFINED_STATIC" "$DEFINED_TESTS" "ファイルに書いたテスト" "読み込んだテスト" || exit 1
guard_prefix_ok "$DEFINED_TESTS" "${TEST_PREFIXES[@]}" || exit 1

# テスト全体の作業場（終わったら、自分が作ったこの 1 か所だけを消す。消すのは上の cleanup_suite）
SUITE_ROOT="$(mktemp -d)"

echo "== restore.sh / backup.sh のテスト（偽の aws・本物の sqlite3 / flock）"
echo "   script: $RESTORE_SH"
echo "           $BACKUP_SH"
echo

# 順番：枠組みの自己テスト → 戻す(R) → 取る(B) → 共通(S) → go test -race の分け方(G。docs/scenarios-race-groups.md)
for prefix in "${TEST_PREFIXES[@]}"; do
  while IFS= read -r fn; do
    run_test "$fn"
    # テストが EXIT の trap を上書きすると、そのあとの exit 0 を止められない。上書きしたテストのあとで止める
    case "$(trap -p EXIT)" in
      *guard_on_exit*) ;;
      *) echo "::error::$fn が EXIT の trap を上書きしました（テストが最後まで走ったかを確かめられなくなる）" >&2; exit 1 ;;
    esac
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
# 定義したテストと動いたテストの名前を 1 つずつ突き合わせる（件数だけだと、増えた分と減った分が打ち消す。2 回動いたのも止める）
guard_same_names "$DEFINED_TESTS" "$(printf '%s\n' "${RAN_NAMES[@]}")" "読み込んだテスト" "動いたテスト" || exit 1
if ! guard_count "$PASS_N" "$FAIL_N" "$SKIP_N" "$EXPECTED_TESTS"; then
  echo "テストの件数が合いません：動いたのは $((PASS_N + FAIL_N + SKIP_N)) 件・期待は ${EXPECTED_TESTS} 件（テストが消えていないか確かめる。足し引きしたなら run.sh の EXPECTED_TESTS を直す）" >&2
  exit 1
fi
# CI（root で動かす）では、SKIP が 1 つでもあれば失敗にする（root が要るテストが SKIP のまま緑にならないように）。
# 手元の Docker では S1（ShellCheck が画像にない）が SKIP になるので、この指定はしない
if [ "$REQUIRE_NO_SKIP" = 1 ] && [ "$SKIP_N" -gt 0 ]; then
  echo "::error::SKIP が ${SKIP_N} 件あります（COOKSHARE_TEST_REQUIRE_NO_SKIP=1 では、全部動かす決まり）: ${SKIPPED_NAMES[*]}"
  exit 1
fi
# 最後まで来た印。これより前で終了コード 0 で終わると、終わりの trap が 1 にする
GUARD_FINISHED=1
exit 0
