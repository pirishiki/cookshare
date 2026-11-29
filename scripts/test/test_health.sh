#!/usr/bin/env bash
# shellcheck disable=SC2034
# （CTX は lib.sh の fail が読む。ここから見ると「使われていない」ように見えるだけ）
# 死活の見張り（infra/app/user_data.sh.tftpl の cookshare-health）の場面 H1〜H6。決まりの本体は docs/scenarios-terraform.md の
# 「見張りの状態の表」。4-1 全体の見直しのインフラの M1：見張りが inactive を全部「人が止めた」と見なしていたので、
# 戻しの一時的な失敗のあと・5.2 で start を忘れたとき、サーバーが止まったままでも知らせが出なかった。
# 人が止める手順は disable --now（自動で動かない）なので、「自動で動く設定のまま（enabled）止まっている」が 30 分続いたら知らせる。
# run.sh から source される（lib.sh が先に読まれている）。
# 道具：型紙から見張りの script を取り出し、偽の systemctl（is-active・is-enabled の答えを FAKE_* で決める）と
# 偽の curl（FAKE_HEALTH_OK で成否）を PATH の先頭に置いて、1 回ずつ動かす（1 回＝1 分の timer の 1 回）。

TEMPLATE_TFTPL="$TEST_DIR/../../infra/app/user_data.sh.tftpl"

# health_ws は、作業場を作って、見張りの script（HEALTH_SH）と偽の道具を置く
health_ws() {
  HEALTH_WS="$(mktemp -d "$SUITE_ROOT/health.XXXXXX")"
  mkdir -p "$HEALTH_WS/bin"
  HEALTH_SH="$HEALTH_WS/cookshare-health"
  # $${ は Terraform で「$ そのもの」。tftpl-shellcheck.sh と同じ置きかえのあと、heredoc の中身だけを取り出す
  sed -e 's/\$\$[{]/@@DOLLAR_BRACE@@/g' \
    -e 's/\$[{]\([A-Za-z_][A-Za-z0-9_]*\)[}]/TFVAR_\1/g' \
    -e 's/@@DOLLAR_BRACE@@/${/g' "$TEMPLATE_TFTPL" |
    awk '/^cat > \/usr\/local\/sbin\/cookshare-health <<'"'"'SCRIPT'"'"'$/ { on = 1; next }
         on && /^SCRIPT$/ { exit }
         on { print }' > "$HEALTH_SH"
  chmod +x "$HEALTH_SH"
  cat > "$HEALTH_WS/bin/systemctl" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  is-active) printf '%s\n' "${FAKE_ACTIVE:-active}" ;;
  is-enabled) printf '%s\n' "${FAKE_ENABLED:-enabled}" ;;
  *) echo "偽の systemctl：知らない呼び方 $*" >&2; exit 99 ;;
esac
FAKE
  cat > "$HEALTH_WS/bin/curl" <<'FAKE'
#!/usr/bin/env bash
[ "${FAKE_HEALTH_OK:-1}" = 1 ]
FAKE
  chmod +x "$HEALTH_WS/bin/systemctl" "$HEALTH_WS/bin/curl"
  HEALTH_LOG="$HEALTH_WS/restore.log"
  : > "$HEALTH_LOG"
}

# health_run は、見張りを n 回動かす（引数：回数）
health_run() {
  local i
  for ((i = 0; i < $1; i++)); do
    PATH="$HEALTH_WS/bin:$PATH" COOKSHARE_HEALTH_DIR="$HEALTH_WS/state" COOKSHARE_HEALTH_LOG="$HEALTH_LOG" \
      bash "$HEALTH_SH" >/dev/null 2>&1 || fail "見張りが 0 以外で終わった（$((i + 1)) 回目）"
  done
}

health_lines() { count_in_file 'server failed' "$HEALTH_LOG"; }

test_H1_enabled_inactive_notifies_after_30_minutes() {
  describe "H1: 自動で動く設定のまま（enabled）止まっている（inactive）が 30 回続くと 1 行。29 回までは書かない・31 回目は 2 行目を書かない"
  health_ws
  [ -s "$HEALTH_SH" ] || { fail "型紙から見張りの script を取り出せない"; return 0; }
  export FAKE_ACTIVE=inactive FAKE_ENABLED=enabled FAKE_HEALTH_OK=0
  health_run 29
  assert_eq "$(health_lines)" "0" "29 回目までの server failed の行"
  health_run 1
  assert_eq "$(health_lines)" "1" "30 回目の server failed の行"
  health_run 5
  assert_eq "$(health_lines)" "1" "知らせたあと（止まったまま）の server failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK
}

test_H2_deactivating_counts_like_inactive() {
  describe "H2: enabled のまま deactivating が続いても、inactive と同じく 30 回で 1 行"
  health_ws
  export FAKE_ACTIVE=deactivating FAKE_ENABLED=enabled FAKE_HEALTH_OK=0
  health_run 30
  assert_eq "$(health_lines)" "1" "30 回目の server failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK
}

test_H3_disabled_inactive_is_ignored() {
  describe "H3: 人が止めた（disable --now＝disabled のまま inactive）は、何回続いても書かない"
  health_ws
  export FAKE_ACTIVE=inactive FAKE_ENABLED=disabled FAKE_HEALTH_OK=0
  health_run 40
  assert_eq "$(health_lines)" "0" "disabled で止めている間の server failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK
}

test_H4_active_unhealthy_notifies_after_3() {
  describe "H4: 動いている（active）のに healthz が返らないのは、今までどおり 3 回で 1 行"
  health_ws
  export FAKE_ACTIVE=active FAKE_ENABLED=enabled FAKE_HEALTH_OK=0
  health_run 2
  assert_eq "$(health_lines)" "0" "2 回目までの server failed の行"
  health_run 1
  assert_eq "$(health_lines)" "1" "3 回目の server failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK
}

test_H5_recovery_resets_count() {
  describe "H5: 止まったまま 20 回 → 動いて healthz が返る → また止まると、最初から 30 回数える（前の 20 回を足さない）"
  health_ws
  export FAKE_ACTIVE=inactive FAKE_ENABLED=enabled FAKE_HEALTH_OK=0
  health_run 20
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1
  health_run 1
  export FAKE_ACTIVE=inactive FAKE_HEALTH_OK=0
  health_run 29
  assert_eq "$(health_lines)" "0" "動き直したあと 29 回目までの server failed の行"
  health_run 1
  assert_eq "$(health_lines)" "1" "動き直したあと 30 回目の server failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK
}

test_H6_disable_resets_count() {
  describe "H6: enabled のまま止まって 20 回 → 人が disable で止め直す → enable に戻して止まったままでも、最初から 30 回数える"
  health_ws
  export FAKE_ACTIVE=inactive FAKE_ENABLED=enabled FAKE_HEALTH_OK=0
  health_run 20
  export FAKE_ENABLED=disabled
  health_run 1
  export FAKE_ENABLED=enabled
  health_run 29
  assert_eq "$(health_lines)" "0" "disable のあと 29 回目までの server failed の行"
  health_run 1
  assert_eq "$(health_lines)" "1" "disable のあと 30 回目の server failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK
}
