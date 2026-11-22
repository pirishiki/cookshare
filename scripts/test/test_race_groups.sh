#!/usr/bin/env bash
# shellcheck disable=SC2034
# （RC・RUN_ERR などは lib.sh の assert が読む。ここから見ると「使われていない」ように見えるだけ）
# scripts/race-groups.sh（go test -race を slow・heavy・rest に分けて動かす script）のテスト。場面 G1〜G12 は docs/scenarios-race-groups.md。
# 偽の go（$T/bin/go）を PATH の先頭に置き、受け取った引数を go.log に残して、FAKE_GO_MODE の指定どおりに答えさせる。
# 本物の go test -race はここでは動かさない（-race の実行は CI の backend-race-groups が受け持つ）。
# run.sh から source される（lib.sh が先に読まれている）。

RACE_SH="${TEST_RACE_SH:-$REPO_ROOT/scripts/race-groups.sh}"

# 偽の go。-run の正規表現（^(A|B)$）から名前を取り出し、モードに応じて「--- PASS: 名前 」の行を出す
#   all     … 名前ごとに PASS の行を出して成功（-skip のとき・-run が空のときは「ok」だけ）
#   none    … 何も動かさず「no tests to run」で成功（本物の go test が、-run が何も選ばないときの動き）
#   partial … 最後の名前だけ PASS の行を出さない
#   prefix  … 名前の後ろに 2 を付けた名前（TestX2）の PASS の行を出す
#   fail    … PASS の行を出したあと、FAIL で終了コード 1
install_fake_go() {
  cat > "$T/bin/go" <<'FAKEGO'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_DIR/go.log"
mode="${FAKE_GO_MODE:-all}"
run_re=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-run" ]; then run_re="$a"; fi
  prev="$a"
done
names=()
if [ -n "$run_re" ]; then
  body="${run_re#^(}"
  body="${body%)\$}"
  IFS='|' read -r -a names <<< "$body"
fi
if [ "$mode" = none ]; then
  echo "testing: warning: no tests to run"
  echo "PASS"
  echo "ok  	cookshare"
  exit 0
fi
last=$((${#names[@]} - 1))
for i in "${!names[@]}"; do
  n="${names[$i]}"
  if [ "$mode" = partial ] && [ "$i" -eq "$last" ]; then continue; fi
  if [ "$mode" = prefix ]; then n="${n}2"; fi
  echo "--- PASS: $n (0.01s)"
done
if [ "$mode" = fail ]; then
  echo "FAIL"
  exit 1
fi
echo "ok  	cookshare"
FAKEGO
  chmod +x "$T/bin/go"
}

# 作業場と偽の go を用意し、script に書かれた名前の一覧を読む（空なら、空のまま通る偽の合格になるので FAIL）
setup_race() {
  new_ws
  install_fake_go
  : > "$FAKE_DIR/go.log"
  mkdir -p "$T/tmp"
  read -r -a SLOW_NAMES <<< "$(script_table_list "$RACE_SH" SLOW_TESTS)"
  read -r -a HEAVY_NAMES <<< "$(script_table_list "$RACE_SH" HEAVY_TESTS)"
  if [ "${#SLOW_NAMES[@]}" -eq 0 ] || [ "${#HEAVY_NAMES[@]}" -eq 0 ]; then
    fail "race-groups.sh から名前の一覧を読めない（SLOW_TESTS=(...) と HEAVY_TESTS=(...) を 1 行で書く）"
  fi
}

# script を動かす。第 1 引数以降が script への引数。RUN_ENV に「NAME=値」を入れると、その環境で動かす。
# CI と RACE_FLAG は、動かす側の環境（GitHub Actions の CI=true など）を引きずらないよう、毎回消す
run_race() {
  RUN_OUT="$T/out/out"
  RUN_ERR="$T/out/err"
  : > "$FAKE_DIR/go.log"
  env -u CI -u RACE_FLAG ${RUN_ENV[@]+"${RUN_ENV[@]}"} PATH="$RUN_PATH" TMPDIR="$T/tmp" "$BASH_BIN" "$RACE_SH" "$@" > "$RUN_OUT" 2> "$RUN_ERR"
  RC=$?
  RUN_ENV=()
}
RUN_ENV=()

test_G1_slow_runs_only_slow_names() {
  describe "G1: slow は SLOW_TESTS の名前だけを -run で選び、全部 PASS なら成功（HEAVY の名前は選ばない）"
  setup_race
  export FAKE_GO_MODE=all
  run_race slow
  assert_rc 0
  assert_eq "$(wc -l < "$FAKE_DIR/go.log" | tr -d ' ')" "1" "go を呼んだ回数"
  local n
  for n in "${SLOW_NAMES[@]}"; do
    assert_file_has "$FAKE_DIR/go.log" "$n" "slow の -run に SLOW の名前（$n）が入っている"
  done
  for n in "${HEAVY_NAMES[@]}"; do
    assert_file_lacks "$FAKE_DIR/go.log" "$n" "slow の -run に HEAVY の名前（$n）が入っていない"
  done
}

test_G2_heavy_runs_only_heavy_names() {
  describe "G2: heavy は HEAVY_TESTS の名前だけを -run で選び、全部 PASS なら成功（SLOW の名前は選ばない）"
  setup_race
  export FAKE_GO_MODE=all
  run_race heavy
  assert_rc 0
  local n
  for n in "${HEAVY_NAMES[@]}"; do
    assert_file_has "$FAKE_DIR/go.log" "$n" "heavy の -run に HEAVY の名前（$n）が入っている"
  done
  for n in "${SLOW_NAMES[@]}"; do
    assert_file_lacks "$FAKE_DIR/go.log" "$n" "heavy の -run に SLOW の名前（$n）が入っていない"
  done
}

test_G3_nothing_selected_fails() {
  describe "G3: -run が何も選ばず go test が「テストなし」で成功しても、slow・heavy は失敗にする（名前の書きまちがいで黙って緑にならない）"
  setup_race
  export FAKE_GO_MODE=none
  local g
  for g in slow heavy; do
    CTX="$g"
    run_race "$g"
    assert_rc 1
    assert_file_has "$RUN_ERR" "PASS していない" "$g：どのテストが PASS しなかったかを出す"
  done
  CTX=""
}

test_G4_one_name_missing_fails() {
  describe "G4: 名前の 1 つだけ PASS の行がないとき（heavy の最後の 1 つ）も失敗にし、その名前を出す（最初の名前は責めない）"
  setup_race
  export FAKE_GO_MODE=partial
  run_race heavy
  assert_rc 1
  local last_idx=$((${#HEAVY_NAMES[@]} - 1))
  assert_file_has "$RUN_ERR" "${HEAVY_NAMES[$last_idx]} が PASS していない" "PASS しなかった名前を出す"
  assert_file_lacks "$RUN_ERR" "${HEAVY_NAMES[0]} が PASS していない" "PASS した名前を責めない"
}

test_G5_prefix_name_does_not_count() {
  describe "G5: 名前の後ろに文字が付いた別のテスト（TestX2）の PASS は、TestX の PASS として数えない"
  setup_race
  export FAKE_GO_MODE=prefix
  run_race slow
  assert_rc 1
}

test_G6_go_test_failure_fails() {
  describe "G6: go test が失敗（終了コード 1）したら、PASS の行が出ていても slow・heavy・rest のどれも失敗にする（tee を通しても失敗が消えない）"
  setup_race
  export FAKE_GO_MODE=fail
  local g
  for g in slow heavy rest; do
    CTX="$g"
    run_race "$g"
    assert_rc 1
  done
  CTX=""
}

test_G7_rest_skips_every_named_test() {
  describe "G7: rest は -run を使わず、-skip で SLOW・HEAVY の名前を全部外す（足したテストが rest に自動で入る）"
  setup_race
  export FAKE_GO_MODE=all
  run_race rest
  assert_rc 0
  assert_eq "$(wc -l < "$FAKE_DIR/go.log" | tr -d ' ')" "1" "go を呼んだ回数"
  assert_file_has "$FAKE_DIR/go.log" "-skip" "rest は -skip を使う"
  assert_file_lacks "$FAKE_DIR/go.log" "-run" "rest は -run を使わない（-run だと、足したテストが入らない）"
  local n
  for n in "${SLOW_NAMES[@]}" "${HEAVY_NAMES[@]}"; do
    assert_file_has "$FAKE_DIR/go.log" "$n" "rest の -skip に $n が入っている"
  done
}

test_G8_race_flag_is_given_by_default() {
  describe "G8: 環境変数を何も設定しないとき、3 つのグループとも go test に -race を付ける"
  setup_race
  export FAKE_GO_MODE=all
  local g
  for g in slow heavy rest; do
    CTX="$g"
    run_race "$g"
    assert_rc 0
    assert_file_has "$FAKE_DIR/go.log" "test -race " "$g：-race が付く"
  done
  CTX=""
}

test_G9_empty_race_flag_drops_race_with_notice() {
  describe "G9: RACE_FLAG が空（手元で流れだけ試す）のときは -race を付けず、「注意」を出す（黙って外さない）"
  setup_race
  export FAKE_GO_MODE=all
  RUN_ENV=(RACE_FLAG=)
  run_race heavy
  assert_rc 0
  assert_file_lacks "$FAKE_DIR/go.log" "-race" "-race が付かない"
  assert_file_has "$RUN_ERR" "-race なしで動かします" "注意を出す"
}

test_G10_race_flag_is_refused_on_ci() {
  describe "G10: CI（環境変数 CI がある所）で RACE_FLAG を設定したら、go を呼ばずに終了コード 2。CI だけなら -race 付きで通る（対）"
  setup_race
  export FAKE_GO_MODE=all
  RUN_ENV=(CI=true RACE_FLAG=)
  run_race slow
  assert_rc 2
  assert_file_has "$RUN_ERR" "::error::" "エラーの行を出す"
  assert_eq "$(wc -c < "$FAKE_DIR/go.log" | tr -d ' ')" "0" "go を呼んでいない"
  # 対：CI だけで RACE_FLAG がないときは、普通に -race 付きで動く
  RUN_ENV=(CI=true)
  run_race slow
  assert_rc 0
  assert_file_has "$FAKE_DIR/go.log" "test -race " "CI で -race が付く"
}

test_G11_unknown_group_is_usage_error() {
  describe "G11: 知らないグループ名・引数なしは、使い方を出して終了コード 2（go は呼ばない）"
  setup_race
  export FAKE_GO_MODE=all
  run_race other
  assert_rc 2
  assert_file_has "$RUN_ERR" "使い方" "使い方を出す"
  assert_eq "$(wc -c < "$FAKE_DIR/go.log" | tr -d ' ')" "0" "go を呼んでいない"
  # 引数なしも同じ（使い方・go を呼ばない）
  run_race
  assert_rc 2
  assert_file_has "$RUN_ERR" "使い方" "引数なし：使い方を出す"
  assert_eq "$(wc -c < "$FAKE_DIR/go.log" | tr -d ' ')" "0" "引数なし：go を呼んでいない"
}

test_G12_temp_log_is_removed() {
  describe "G12: 成功しても失敗しても、script が作った一時のログ（mktemp）を残さない"
  setup_race
  local mode
  for mode in all none fail; do
    CTX="$mode"
    export FAKE_GO_MODE=$mode
    run_race heavy
    assert_eq "$(find "$T/tmp" -type f | wc -l | tr -d ' ')" "0" "一時のファイルが残っていない"
  done
  CTX=""
}
