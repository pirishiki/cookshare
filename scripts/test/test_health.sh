#!/usr/bin/env bash
# shellcheck disable=SC2034
# （CTX は lib.sh の fail が読む。ここから見ると「使われていない」ように見えるだけ）
# 死活の見張り（infra/app/user_data.sh.tftpl の cookshare-health）の場面 H1〜H6 と HE1〜HE13（下の方。CloudFront を通した見張り＝R2）。
# 決まりの本体は docs/scenarios-terraform.md の「見張りの状態の表」と「CloudFront を通した見張り」。4-1 全体の見直しのインフラの M1：見張りが inactive を全部「人が止めた」と見なしていたので、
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
  # 偽の curl：自分の healthz（127.0.0.1）は FAKE_HEALTH_OK、それ以外（CloudFront の URL）は FAKE_EDGE_OK で成否。呼ばれた URL を curl.calls に残す
  cat > "$HEALTH_WS/bin/curl" <<'FAKE'
#!/usr/bin/env bash
url="${*: -1}"
printf '%s\n' "$url" >> "$(dirname "$0")/../curl.calls"
case $url in
  http://127.0.0.1:8080/*) [ "${FAKE_HEALTH_OK:-1}" = 1 ] ;;
  *) [ "${FAKE_EDGE_OK:-1}" = 1 ] ;;
esac
FAKE
  # 偽の aws：ssm get-parameter だけ。FAKE_SSM_OK=0 なら失敗。読んだ回数を aws.calls に残す
  cat > "$HEALTH_WS/bin/aws" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$(dirname "$0")/../aws.calls"
[ "$1 $2" = "ssm get-parameter" ] || { echo "偽の aws：知らない呼び方 $*" >&2; exit 99; }
[ "${FAKE_SSM_OK:-1}" = 1 ] || exit 254
printf '%s\n' "${FAKE_EDGE_URL-https://d111.cloudfront.net}"
FAKE
  # 偽の logger：書こうとした文を logger.calls に残す（控えを書けないときの 1 行＝HE13）
  cat > "$HEALTH_WS/bin/logger" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$(dirname "$0")/../logger.calls"
FAKE
  : > "$HEALTH_WS/logger.calls"
  chmod +x "$HEALTH_WS/bin/systemctl" "$HEALTH_WS/bin/curl" "$HEALTH_WS/bin/aws" "$HEALTH_WS/bin/logger"
  : > "$HEALTH_WS/curl.calls"
  : > "$HEALTH_WS/aws.calls"
  HEALTH_LOG="$HEALTH_WS/restore.log"
  : > "$HEALTH_LOG"
}

# health_run は、見張りを n 回動かす（引数：回数）
health_run() {
  local i
  for ((i = 0; i < $1; i++)); do
    PATH="$HEALTH_WS/bin:$PATH" COOKSHARE_HEALTH_DIR="$HEALTH_WS/state" COOKSHARE_HEALTH_KEEP="${HEALTH_KEEP:-$HEALTH_WS/keep}" COOKSHARE_HEALTH_LOG="$HEALTH_LOG" \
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

# ---------------------------------------------------------------- CloudFront を通した見張り（HE1〜HE13。4-1 の見直しの R2）
# 決まりの本体は docs/scenarios-terraform.md の「CloudFront を通した見張り」の表

health_edge_lines() { count_in_file 'edge failed' "$HEALTH_LOG"; }

test_HE1_edge_fail_notifies_after_5() {
  describe "HE1: 自分の healthz は返るのに CloudFront を通すと返らないのが 5 回続くと edge failed を 1 行。4 回までは書かない・6 回目以降は書かない。server failed は書かない"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=0
  # 最初に 1 回返しておく（1 回も返っていない間は 30 回まで待つ＝HE7）
  FAKE_EDGE_OK=1 health_run 1
  health_run 4
  assert_eq "$(health_edge_lines)" "0" "4 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "5 回目の edge failed の行"
  health_run 3
  assert_eq "$(health_edge_lines)" "1" "知らせたあとの edge failed の行"
  assert_eq "$(health_lines)" "0" "server failed の行"
  assert_eq "$(grep -c 'CloudFront を通した /api/healthz が 5 回' "$HEALTH_LOG")" "1" "知らせの文（返らない回数）"
  assert_eq "$(grep -c '^https://d111.cloudfront.net/api/healthz$' "$HEALTH_WS/curl.calls")" "9" "CloudFront の URL を見た回数（最初の 1 回＋ 8 回）"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE2_edge_recovery_resets() {
  describe "HE2: CloudFront を通して 4 回返らない → 1 回返る → また 4 回返らなくても書かない（数え直す）。知らせたあと返ると、次の止まりでまた 1 行"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=0
  health_run 4
  FAKE_EDGE_OK=1 health_run 1
  health_run 4
  assert_eq "$(health_edge_lines)" "0" "返ったあと 4 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "返ったあと 5 回目の edge failed の行"
  FAKE_EDGE_OK=1 health_run 1
  health_run 5
  assert_eq "$(health_edge_lines)" "2" "知らせのあと返って、また 5 回の edge failed の行"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE3_local_down_does_not_check_edge() {
  describe "HE3: 自分の healthz が返らない間は、SSM も CloudFront も見ず、edge の回数も変えない（1 つの止まりで 2 通にしない）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=0
  FAKE_EDGE_OK=1 health_run 1 # 最初に 1 回返しておく（HE7）
  health_run 3
  export FAKE_HEALTH_OK=0
  : > "$HEALTH_WS/aws.calls"
  health_run 10
  assert_eq "$(wc -l < "$HEALTH_WS/aws.calls" | tr -d ' ')" "0" "自分が返らない間の SSM の読み"
  assert_eq "$(health_edge_lines)" "0" "自分が返らない間の edge failed の行"
  assert_eq "$(health_lines)" "1" "server failed の行（自分の見張りの分だけ）"
  export FAKE_HEALTH_OK=1
  health_run 1
  assert_eq "$(health_edge_lines)" "0" "戻った 1 回目（edge は前の 3 回＋1＝4 回目）"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "戻った 2 回目（edge の 5 回目）"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE4_ssm_unreadable_counts() {
  describe "HE4: SSM の URL が読めない（失敗・空）は、CloudFront を見ず、返らない扱いで数える。5 回で「URL（SSM）を読めません」の 1 行"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1 FAKE_SSM_OK=0
  FAKE_SSM_OK=1 health_run 1 # 最初に 1 回返しておく（HE7）
  : > "$HEALTH_WS/curl.calls"
  health_run 3
  FAKE_SSM_OK=1 FAKE_EDGE_URL="" health_run 2
  assert_eq "$(health_edge_lines)" "1" "読めない 5 回目の edge failed の行"
  assert_eq "$(grep -c 'CloudFront の URL（SSM）を 5 回' "$HEALTH_LOG")" "1" "知らせの文（読めない回数）"
  assert_eq "$(grep -vc '^http://127.0.0.1:8080/' "$HEALTH_WS/curl.calls")" "0" "URL が読めない間に CloudFront を見た回数"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK FAKE_SSM_OK
}

test_HE5_disabled_skips_edge() {
  describe "HE5: 人が止めた（disabled のまま inactive）間は、SSM も CloudFront も見ず、edge の回数も変えない"
  health_ws
  export FAKE_ACTIVE=active FAKE_ENABLED=enabled FAKE_HEALTH_OK=1 FAKE_EDGE_OK=0
  FAKE_EDGE_OK=1 health_run 1 # 最初に 1 回返しておく（HE7。そうしないと、30 回まで書かないので、下の「0 行」が何も確かめない）
  health_run 4
  export FAKE_ACTIVE=inactive FAKE_ENABLED=disabled FAKE_HEALTH_OK=0
  : > "$HEALTH_WS/aws.calls"
  health_run 10
  assert_eq "$(wc -l < "$HEALTH_WS/aws.calls" | tr -d ' ')" "0" "止めている間の SSM の読み"
  assert_eq "$(health_edge_lines)" "0" "止めている間の edge failed の行"
  # 動かし直して 1 回返らない → 止める前の 4 回＋1＝5 回目で 1 行（止めている間に数えていたら、もっと前に書いている・0 に戻していたら、ここでは書かない）
  export FAKE_ACTIVE=active FAKE_ENABLED=enabled FAKE_HEALTH_OK=1
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "動かし直した 1 回目（edge の 5 回目）の edge failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK FAKE_EDGE_OK
}

# ---- その EC2 で、まだ 1 回も CloudFront を通して返っていない間（HE7〜HE13。2026-12-04、4-3 の 2 回目のデプロイで見つけた。HE10〜HE13 は、その日のレビューで足した）
# 最初の apply では、EC2 が先に動き出し、CloudFront と SSM の URL は 10 分以上あとにできる。その間を 5 回で知らせると、うその知らせになる

test_HE7_before_first_ok_waits_30() {
  describe "HE7: その EC2 で 1 回も返っていない間は、URL が読めない・返らないが 29 回続いても書かない。30 回目で 1 行・31 回目は書かない"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1 FAKE_SSM_OK=0
  health_run 15
  export FAKE_SSM_OK=1 FAKE_EDGE_OK=0
  health_run 14
  assert_eq "$(health_edge_lines)" "0" "29 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "30 回目の edge failed の行"
  assert_eq "$(grep -c 'CloudFront を通した /api/healthz が 30 回' "$HEALTH_LOG")" "1" "知らせの文（返らない回数）"
  health_run 3
  assert_eq "$(health_edge_lines)" "1" "知らせたあとの edge failed の行"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK FAKE_SSM_OK
}

test_HE8_first_apply_no_false_alarm() {
  describe "HE8: 最初の apply の形（URL が 12 回読めない → できて返る）では 1 行も書かない。そのあとの止まりは 5 回で 1 行（4 回までは書かない）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1 FAKE_SSM_OK=0
  health_run 12
  export FAKE_SSM_OK=1
  health_run 1
  assert_eq "$(health_edge_lines)" "0" "URL ができて返るまでの edge failed の行"
  export FAKE_EDGE_OK=0
  health_run 4
  assert_eq "$(health_edge_lines)" "0" "1 回返ったあとの 4 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "1 回返ったあとの 5 回目の edge failed の行"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK FAKE_SSM_OK
}

test_HE9_seen_mark_survives_local_down() {
  describe "HE9: 1 回返った印は、自分の healthz が返らない間・人が止めた間をはさんでも残る（そのあとの止まりは 5 回で 1 行のまま）"
  health_ws
  export FAKE_ACTIVE=active FAKE_ENABLED=enabled FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1
  health_run 1
  export FAKE_HEALTH_OK=0
  health_run 2
  export FAKE_ACTIVE=inactive FAKE_ENABLED=disabled
  health_run 2
  export FAKE_ACTIVE=active FAKE_ENABLED=enabled FAKE_HEALTH_OK=1 FAKE_EDGE_OK=0
  health_run 4
  assert_eq "$(health_edge_lines)" "0" "はさんだあとの 4 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "はさんだあとの 5 回目の edge failed の行"
  unset FAKE_ACTIVE FAKE_ENABLED FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE10_seen_mark_survives_reboot() {
  describe "HE10: 1 回返った印は、EC2 の再起動（/run の中身が全部消える）のあとも残る。再起動のあとの止まりは 5 回で 1 行（30 回まで待たない）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1
  health_run 1
  # 再起動：回数と「知らせた」の印の置き場（本物は /run）が空になる。印の置き場（本物は /var/lib）は残る
  rm -rf -- "$HEALTH_WS/state"
  export FAKE_EDGE_OK=0
  health_run 4
  assert_eq "$(health_edge_lines)" "0" "再起動のあと 4 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "1" "再起動のあと 5 回目の edge failed の行"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE11_before_first_ok_ssm_message_at_30() {
  describe "HE11: 1 回も返っていない間、URL（SSM）が読めないまま 30 回続いたら「URL（SSM）を 30 回続けて読めません」の 1 行（29 回までは書かない）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1 FAKE_SSM_OK=0
  health_run 29
  assert_eq "$(health_edge_lines)" "0" "29 回目までの edge failed の行"
  health_run 1
  assert_eq "$(grep -c 'CloudFront の URL（SSM）を 30 回続けて読めません' "$HEALTH_LOG")" "1" "30 回目の知らせの文"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK FAKE_SSM_OK
}

test_HE12_notified_at_30_then_recover_then_5() {
  describe "HE12: 30 回で知らせた → 返る → また返らない。2 行目は 5 回目に書く（4 回までは書かない。1 回返ったので 5 回の決まりに移る・知らせた印も消える）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=0
  health_run 30
  assert_eq "$(health_edge_lines)" "1" "30 回目の edge failed の行"
  FAKE_EDGE_OK=1 health_run 1
  health_run 4
  assert_eq "$(health_edge_lines)" "1" "返ったあと 4 回目までの edge failed の行"
  health_run 1
  assert_eq "$(health_edge_lines)" "2" "返ったあと 5 回目の edge failed の行"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE13_unwritable_state_is_logged() {
  describe "HE13: 印・回数の置き場に書けないとき、黙って続けず、logger に 1 行残す（見張りは 0 で終わる）。書けるときは logger に何も書かない（対）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1
  health_run 1
  assert_eq "$(wc -l < "$HEALTH_WS/logger.calls" | tr -d ' ')" "0" "書けるときの logger の行"
  # 置き場の親をふつうのファイルにする（root でも、フォルダを作れず・書けない）
  HEALTH_KEEP="$HEALTH_LOG/keep" health_run 1
  assert_eq "$(grep -c '印の置き場.*書けません' "$HEALTH_WS/logger.calls")" "1" "印（eok）を書けないときの logger の行"
  : > "$HEALTH_WS/logger.calls"
  : > "$HEALTH_WS/blocker"
  export FAKE_EDGE_OK=0
  PATH="$HEALTH_WS/bin:$PATH" COOKSHARE_HEALTH_DIR="$HEALTH_WS/blocker/state" COOKSHARE_HEALTH_KEEP="$HEALTH_WS/keep" COOKSHARE_HEALTH_LOG="$HEALTH_LOG" \
    bash "$HEALTH_SH" >/dev/null 2>&1 || fail "見張りが 0 以外で終わった（回数を書けないとき）"
  assert_eq "$(grep -c '回数の置き場.*書けません' "$HEALTH_WS/logger.calls")" "1" "回数（efails）を書けないときの logger の行"
  # 「知らせた」の印だけ書けない形：行き先のないリンクを置く（-e は偽＝まだ知らせていない・書くと失敗する。root でも同じ）
  : > "$HEALTH_WS/logger.calls"
  ln -s "$HEALTH_WS/none/x" "$HEALTH_WS/state/enotified"
  health_run 5
  assert_eq "$(health_edge_lines)" "1" "edge の 5 回目の知らせ（印が書けなくても、知らせは書く）"
  assert_eq "$(grep -c 'state/enotified）に書けません' "$HEALTH_WS/logger.calls")" "1" "edge の「知らせた」の印を書けないときの logger の行"
  # 自分の healthz の分も同じ（notified・fails）
  : > "$HEALTH_WS/logger.calls"
  ln -s "$HEALTH_WS/none/x" "$HEALTH_WS/state/notified"
  export FAKE_HEALTH_OK=0
  health_run 3
  assert_eq "$(health_lines)" "1" "自分の 3 回目の知らせ（印が書けなくても、知らせは書く）"
  assert_eq "$(grep -c 'state/notified）に書けません' "$HEALTH_WS/logger.calls")" "1" "自分の「知らせた」の印を書けないときの logger の行"
  : > "$HEALTH_WS/logger.calls"
  rm -f -- "$HEALTH_WS/state/fails"
  mkdir "$HEALTH_WS/state/fails" # 回数のファイルの名前にフォルダがある：読めず・書けない
  health_run 1
  assert_eq "$(grep -c 'state/fails）に書けません' "$HEALTH_WS/logger.calls")" "1" "自分の回数を書けないときの logger の行"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}

test_HE6_url_change_followed() {
  describe "HE6: SSM の URL が変わったら（CloudFront を作り直した）、次の回から新しい URL を見る（古い URL を控えない）"
  health_ws
  export FAKE_ACTIVE=active FAKE_HEALTH_OK=1 FAKE_EDGE_OK=1
  FAKE_EDGE_URL=https://dold.cloudfront.net health_run 1
  FAKE_EDGE_URL=https://dnew.cloudfront.net health_run 1
  assert_eq "$(grep -c '^https://dnew.cloudfront.net/api/healthz$' "$HEALTH_WS/curl.calls")" "1" "新しい URL を見た回数"
  assert_eq "$(grep -c '^https://dold.cloudfront.net/api/healthz$' "$HEALTH_WS/curl.calls")" "1" "古い URL を見た回数（最初の 1 回だけ）"
  unset FAKE_ACTIVE FAKE_HEALTH_OK FAKE_EDGE_OK
}
