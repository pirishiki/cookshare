#!/usr/bin/env bash
# shellcheck disable=SC2034
# （CTX は lib.sh の fail が読む。ここから見ると「使われていない」ように見えるだけ）
# 「動かす EC2 の札」（SSM の /cookshare/active-instance）のテスト。場面は docs/scenarios-restore.md の 9 節：
#   restore.sh が札を書く R50〜R56・backup.sh が札を読んで自分の ID のときだけ上げる B30〜B37（＋偽の aws・curl の自己テスト T0h）。
#   再レビュー（2026-11-15）の穴：R53b（空の DB で始める経路の札の失敗→直して 2 回目）・R57（IMDS の curl の --retry）・
#   R58／B38（自分の ID の形）・B39（札の返事のおかしい形 5 種類）。
#   引き継ぎの手順（infrastructure.md の 5.3.1）の通し R59（2026-11-27）。
# 1 つの場面＝1 つの関数 test_R<番号>_...／test_B<番号>_...。run.sh から source される（lib.sh・test_restore.sh・test_backup.sh が先に読まれている）。
# 道具：偽の aws の ssm get-parameter・ssm put-parameter（札）と、偽の curl（IMDS）は lib.sh。
#   札を書く記録は events.log の ACTIVE_PUT と active-put.log（書いた値）・active-put-state.log（書いた時点の印・DB）、
#   札を読む記録は ACTIVE_GET。JWT_SECRET の put-parameter（PUT）とは別に数える。IMDS は IMDS_TOKEN・IMDS_ID（curl.log に引数）。

# ---------------------------------------------------------------------------
# この中だけで使う道具
# ---------------------------------------------------------------------------

# 札に、自分の ID（第 1 引数）がちょうど 1 回書かれ、書いた時点で印はまだなく、JWT_SECRET の作り直し（PUT）より後だった
assert_active_written() { # 期待する ID
  assert_events ACTIVE_PUT 1
  assert_eq "$(tr '\n' ' ' < "$FAKE_DIR/active-put.log" | sed 's/ $//')" "$1" "札に書かれた ID"
  assert_eq "$(sed 's/ db=.*//' "$FAKE_DIR/active-put-state.log" | tr '\n' ' ' | sed 's/ $//')" "marker=0" "札を書いた時点で印はまだないはず（書くのは印より前）"
  # JWT_SECRET の作り直しのあとに書く（4.2 の 6 → 7）
  local j a
  j="$(event_line PUT)"
  a="$(event_line ACTIVE_PUT)"
  if [ "$j" -eq 0 ] || [ "$a" -eq 0 ] || [ "$j" -ge "$a" ]; then
    fail "札を書くのが JWT_SECRET の作り直しより後になっていない（PUT の行 $j・ACTIVE_PUT の行 $a）"
  fi
}

# 札を書いたのが、印を作る前だったうえで、印が最後にできている
assert_active_before_marker() {
  assert_exists "$FAKE_STATE_DIR/.restore-done" "最後に印ができている"
}

# IMDS（curl）を 1 回も呼んでいない（COOKSHARE_INSTANCE_ID があるときは、IMDS を使わない）
assert_no_imds() {
  assert_events IMDS_TOKEN 0
  assert_events IMDS_ID 0
  assert_eq "$(count_in_file 'curl' "$FAKE_DIR/curl.log")" "0" "curl を呼んだ回数"
}

# 「restore failed:」（コロンつき）がログにちょうど 1 行
assert_restore_failed_colon() {
  assert_eq "$(count_in_file 'restore failed:' "$RUN_LOG")" "1" "restore.log の「restore failed:」の行数"
}

# 「backup failed:」（コロンつき）がログにちょうど 1 行
assert_backup_failed_colon() {
  assert_eq "$(count_in_file 'backup failed:' "$RUN_LOG")" "1" "backup.log の「backup failed:」の行数"
}

# 札の確かめ（ACTIVE_GET）が S3 に上げる呼び出し（UPLOAD）より前に 1 回だけあった
assert_active_checked_before_upload() {
  assert_events ACTIVE_GET 1
  local g u
  g="$(event_line ACTIVE_GET)"
  u="$(event_line UPLOAD)"
  if [ "$g" -eq 0 ] || [ "$u" -eq 0 ] || [ "$g" -ge "$u" ]; then
    fail "札の確かめが S3 に上げる呼び出しより前でない（ACTIVE_GET の行 $g・UPLOAD の行 $u）"
  fi
}

# 札のちがい・読めない・ID が分からないで「上げなかった」ときの共通の期待：終了コード 1・上げていない・backup ok なし・一時ファイルなし・
# backup failed: が 1 行（標準出力か標準エラーにも出る）
assert_backup_stopped_by_active() {
  assert_rc 1
  assert_backup_refused
  assert_backup_failed_line
  assert_backup_failed_colon
}

# ---------------------------------------------------------------------------
# 偽の道具の自己テスト（枠組みの T0 と同じ位置づけ。T0a〜T0g は test_selftest.sh）
# ---------------------------------------------------------------------------

test_T0h_fake_active_param_and_curl() {
  describe "T0h: 偽の aws の札（get-parameter・put-parameter）と偽の curl（IMDS）が、9 節の約束どおりに答え、記録する（約束外は 99）"
  new_ws
  local rc out p="/cookshare/active-instance"
  # 札を読む：成功・ない・別の失敗
  out="$(_aws ssm get-parameter --name "$p" --output json)"
  assert_eq "$out" "$(printf '{"Parameter":{"Name":"%s","Type":"String","Value":"%s","Version":3,"LastModifiedDate":"2026-11-15T00:00:00.000000+00:00","ARN":"arn:aws:ssm:ap-southeast-2:123456789012:parameter%s","DataType":"text"}}' "$p" "$FAKE_SELF_ID" "$p")" "get-parameter の成功の返事"
  export FAKE_ACTIVE_VALUE=$' i-0x \n'
  out="$(_aws ssm get-parameter --name "$p" --output json)"
  case "$out" in *'"Value":" i-0x \n"'*) ;; *) fail "改行が \\n に直されていない: $out" ;; esac
  unset FAKE_ACTIVE_VALUE
  export FAKE_ACTIVE_GET_MODE=notfound
  rc=0
  out="$(_aws ssm get-parameter --name "$p" --output json 2>&1)" || rc=$?
  assert_eq "$rc" "254" "ない（ParameterNotFound）の終了コード"
  case "$out" in *ParameterNotFound*) ;; *) fail "ParameterNotFound が標準エラーに出ていない: $out" ;; esac
  export FAKE_ACTIVE_GET_MODE=fail_denied
  rc=0
  out="$(_aws ssm get-parameter --name "$p" --output json 2>&1)" || rc=$?
  assert_eq "$rc" "254" "権限の失敗の終了コード"
  case "$out" in *ParameterNotFound*) fail "別の失敗なのに ParameterNotFound と出ている" ;; esac
  assert_events ACTIVE_GET 4
  # --query などの約束外は 99
  export FAKE_ACTIVE_GET_MODE=ok
  rc=0
  _aws ssm get-parameter --name "$p" --query Parameter.Value --output json >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "get-parameter の --query は約束外（99）"
  rc=0
  _aws ssm get-parameter --name /ちがう --output json >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "札の名前がちがうのは約束外（99）"
  # 札を書く：記録と、約束外
  : > "$FAKE_STATE_DIR/.restore-done"
  _aws ssm put-parameter --name "$p" --type String --overwrite --value "i-0abc" >/dev/null
  assert_eq "$(cat "$FAKE_DIR/active-put.log")" "i-0abc" "書いた値の記録"
  assert_eq "$(cat "$FAKE_DIR/active-put-state.log")" "marker=1 db=0" "書いた時点の印・DB の記録"
  assert_events ACTIVE_PUT 1
  assert_events PUT 0
  rc=0
  _aws ssm put-parameter --name "$p" --type SecureString --overwrite --value "i-0abc" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "札を SecureString で書くのは約束外（99）"
  rc=0
  _aws ssm put-parameter --name "$p" --type String --value "i-0abc" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "札を --overwrite なしで書くのは約束外（99）"
  export FAKE_ACTIVE_PUT_MODE=fail
  rc=0
  _aws ssm put-parameter --name "$p" --type String --overwrite --value "i-0abc" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "254" "FAKE_ACTIVE_PUT_MODE=fail の終了コード"
  # IMDS：順番（トークン → ID）と引数
  : > "$FAKE_DIR/unexpected.log"
  export FAKE_IMDS_MODE=ok FAKE_IMDS_ID=i-0abc
  local tok
  tok="$(PATH="$RUN_PATH" curl -sS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" --max-time 5 http://169.254.169.254/latest/api/token)"
  assert_eq "$(PATH="$RUN_PATH" curl -sS -H "X-aws-ec2-metadata-token: $tok" --max-time 5 http://169.254.169.254/latest/meta-data/instance-id)" "i-0abc" "IMDS の ID"
  assert_events IMDS_TOKEN 1
  assert_events IMDS_ID 1
  rc=0
  PATH="$RUN_PATH" curl -sS --max-time 5 http://169.254.169.254/latest/meta-data/instance-id >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "トークンなしで ID を取るのは約束外（99）"
  rc=0
  PATH="$RUN_PATH" curl -sS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" http://169.254.169.254/latest/api/token >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "--max-time なしは約束外（99）"
  # 再試行の旗：数字つきなら通り、curl.log に残る。数字でない・値なし・知らない旗は約束外
  : > "$FAKE_DIR/unexpected.log"
  : > "$FAKE_DIR/curl.log"
  tok="$(PATH="$RUN_PATH" curl -sS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" --max-time 5 --retry 2 --retry-delay 1 http://169.254.169.254/latest/api/token)"
  assert_eq "$tok" "AQAFAKEIMDSTOKEN0123456789abcdef==" "--retry 2 --retry-delay 1 つきでもトークンが取れる"
  assert_eq "$(count_in_file '--retry 2 --retry-delay 1' "$FAKE_DIR/curl.log")" "1" "curl.log に再試行の旗が残る"
  assert_eq "$(count_in_file 'unexpected' "$FAKE_DIR/unexpected.log")" "0" "再試行の旗は約束外にならない"
  local flags
  for flags in "--retry x" "--retry" "--retry-delay -1" "--retry-delay" "--retries 2"; do
    rc=0
    # shellcheck disable=SC2086  # 旗を単語に分けて渡したい
    PATH="$RUN_PATH" curl -sS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" --max-time 5 $flags http://169.254.169.254/latest/api/token >/dev/null 2>&1 || rc=$?
    assert_eq "$rc" "99" "約束外の旗（$flags）は 99"
  done
  : > "$FAKE_DIR/unexpected.log"
}

# ---------------------------------------------------------------------------
# R50 〜 R56：restore.sh が札を書く
# ---------------------------------------------------------------------------

test_R50_active_written_normal_restore() {
  describe "R50: 通常の戻し（S3 から戻す）が成功したら、札に自分の ID（COOKSHARE_INSTANCE_ID）がちょうど 1 回書かれる。書くのは JWT_SECRET の作り直しのあと・印より前。JWT_SECRET の作り直しはこれまでどおり。IMDS は使わない"
  new_ws
  need_script restore || return 0
  prep_object
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_put_once_before_marker
  assert_active_written "$FAKE_SELF_ID"
  assert_active_before_marker
  assert_no_imds
  assert_events DOWNLOAD 1
}

test_R51_active_written_empty_start() {
  describe "R51: 最初のデプロイ（空の DB で始める）が成功したら、札に自分の ID が書かれる（印の前）"
  new_ws
  need_script restore || return 0
  export FAKE_LIST_MODE=none_empty
  prep_object
  run_script restore
  assert_empty_start
  assert_active_written "$FAKE_SELF_ID"
  assert_active_before_marker
  assert_no_imds
}

test_R52_active_written_on_resume() {
  describe "R52: 再開（印なし・DB あり・pending あり・指紋が同じ）が成功したら、札に自分の ID が書かれる（印の前）。ダウンロードはしない"
  new_ws
  need_script restore || return 0
  _prep_half_done
  run_script restore
  assert_rc 0
  assert_events DOWNLOAD 0
  assert_put_once_before_marker
  assert_active_written "$FAKE_SELF_ID"
  assert_active_before_marker
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "やり直しが終わったあと pending が残っている"
  assert_no_imds
}

test_R53_active_put_fails() {
  describe "R53: 札を書くのが失敗したら、restore failed: がちょうど 1 行・終了コード 1・印は作らない。DB が置かれたあとでも（pending が残り）、直して動かし直せば再開できる"
  new_ws
  need_script restore || return 0
  local variant
  for variant in normal empty_start; do
    CTX="$variant"
    reset_restore_state
    reset_fake_logs
    export FAKE_ACTIVE_PUT_MODE=fail
    if [ "$variant" = empty_start ]; then export FAKE_LIST_MODE=none_empty; else unset FAKE_LIST_MODE; fi
    prep_object
    run_script restore
    assert_rc 1
    assert_restore_failed
    assert_restore_failed_colon
    assert_events ACTIVE_PUT 1
    # 札を書く前に、鍵の作り直しは済んでいる（取り消せない処理は札の前）。ここでは印だけが決め手
    if [ "$variant" = normal ]; then
      # 次の起動で再開できる：DB は置かれたまま・pending が残っている
      assert_exists "$FAKE_DB" "（札の前に名前の付けかえは済んでいるので）DB は置かれているはず"
      assert_exists "$FAKE_STATE_DIR/.restore-pending" "印がないので、次の起動が再開と分かる pending が残っているはず"
      CTX="normal・直して 2 回目"
      export FAKE_ACTIVE_PUT_MODE=ok
      reset_fake_logs
      run_script restore
      assert_rc 0
      assert_events DOWNLOAD 0
      assert_put_once_before_marker
      assert_active_written "$FAKE_SELF_ID"
      assert_exists "$FAKE_STATE_DIR/.restore-done" "2 回目で印ができる"
      assert_absent "$FAKE_STATE_DIR/.restore-pending" "2 回目のあと pending が残っている"
      assert_integrity_ok "$FAKE_DB" "DB"
      assert_all_revoked "$FAKE_DB" 3
    fi
  done
}

test_R54_marker_exists_no_aws() {
  describe "R54: 印あり・pending なし（ふつうの再起動）は、aws を呼ばない（札にも触らない・IMDS も使わない）。自分の ID が分からない設定でも、終了コード 0（印の確かめが先）"
  new_ws
  need_script restore || return 0
  local variant
  for variant in with_id no_id; do
    CTX="$variant"
    reset_fake_logs
    rm -f -- "$FAKE_STATE_DIR/.restore-pending" "$FAKE_DB"
    prep_object
    : > "$FAKE_STATE_DIR/.restore-done"
    make_db "$FAKE_DB" "手元版"
    if [ "$variant" = no_id ]; then
      export COOKSHARE_INSTANCE_ID="" FAKE_IMDS_MODE=fail
    fi
    local before_marker after_marker before_sha
    before_marker="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
    before_sha="$(sha_of "$FAKE_DB")"
    run_script restore
    assert_rc 0
    assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数（札にも触らない）"
    assert_events ACTIVE_PUT 0
    assert_events ACTIVE_GET 0
    assert_no_imds
    after_marker="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
    assert_eq "$after_marker" "$before_marker" "印が変わった"
    assert_eq "$(sha_of "$FAKE_DB")" "$before_sha" "DB が変わった"
    assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "0" "restore failed が書かれている"
  done
}

test_R55_instance_id_from_imds() {
  describe "R55: COOKSHARE_INSTANCE_ID が空（または未設定）なら、IMDSv2（トークンを取ってから ID を取る。どちらも --max-time 5）で自分の ID を取り、札に書く"
  new_ws
  need_script restore || return 0
  local variant
  for variant in empty unset; do
    CTX="$variant"
    reset_restore_state
    reset_fake_logs
    if [ "$variant" = empty ]; then export COOKSHARE_INSTANCE_ID=""; else unset COOKSHARE_INSTANCE_ID; fi
    export FAKE_IMDS_MODE=ok FAKE_IMDS_ID=i-0abc
    prep_object
    run_script restore
    assert_restore_success "$FAKE_DB"
    assert_put_once_before_marker
    assert_active_written "i-0abc"
    # 順番：トークン → ID（ID の呼び出しにはトークンが要るので、偽の curl が順番のまちがいを約束外で落とす）。ちょうど 1 回ずつ
    assert_events IMDS_TOKEN 1
    assert_events IMDS_ID 1
    local t i
    t="$(event_line IMDS_TOKEN)"
    i="$(event_line IMDS_ID)"
    if [ "$t" -eq 0 ] || [ "$i" -eq 0 ] || [ "$t" -ge "$i" ]; then
      fail "IMDS を、トークン → ID の順に呼んでいない（IMDS_TOKEN の行 $t・IMDS_ID の行 $i）"
    fi
  done
}

test_R56_instance_id_unknown() {
  describe "R56: COOKSHARE_INSTANCE_ID が空で IMDS も取れない（curl が失敗・空の返事）なら、restore failed:（1 行）・印なし。早い段階で分かるので、鍵（JWT_SECRET）の作り直しも・DB を置くこともしない"
  new_ws
  need_script restore || return 0
  local mode
  for mode in fail empty_token fail_id empty_id; do
    CTX="$mode"
    reset_restore_state
    reset_fake_logs
    export COOKSHARE_INSTANCE_ID=""
    export FAKE_IMDS_MODE=$mode
    prep_object
    run_script restore
    assert_rc 1
    assert_restore_failed
    assert_restore_failed_colon
    assert_no_db
    assert_events PUT 0
    assert_events ACTIVE_PUT 0
    assert_absent "$FAKE_STATE_DIR/.restore-pending" "取り消せない処理の前に止まるので、pending も作らないはず"
    if [ "$(count_events IMDS_TOKEN)" -lt 1 ]; then fail "IMDS を使おうとしていない（IMDS_TOKEN が 0 回）"; fi
  done
}

# ---------------------------------------------------------------------------
# B30 〜 B37：backup.sh が札を読んで、自分の ID のときだけ上げる
# ---------------------------------------------------------------------------

test_B30_active_matches() {
  describe "B30: 札が自分の ID と同じなら上げる。backup ok の行。札の確かめは上げる前に 1 回。IMDS は使わない"
  new_ws
  need_script backup || return 0
  prep_backup
  run_script backup
  assert_rc 0
  assert_events UPLOAD 1
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  assert_uploaded_matches "$FAKE_DB"
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  assert_file_has "$RUN_OUT" "backup ok" "標準出力にも同じ行（backup ok）が出る"
  assert_active_checked_before_upload
  assert_no_imds
  assert_events ACTIVE_PUT 0
  assert_events PUT 0
}

test_B31_active_is_other_instance() {
  describe "B31: 札が別の EC2 の ID なら、上げない（S3 への cp なし）・終了コード 1・backup failed: の理由に自分の ID と札の ID・backup ok なし"
  new_ws
  need_script backup || return 0
  prep_backup
  export FAKE_ACTIVE_VALUE="i-0ffffffffffffffff"
  run_script backup
  assert_backup_stopped_by_active
  assert_events UPLOAD 0
  assert_events ACTIVE_GET 1
  assert_file_has "$RUN_LOG" "$FAKE_SELF_ID" "backup failed の理由に、自分の ID がない"
  assert_file_has "$RUN_LOG" "i-0ffffffffffffffff" "backup failed の理由に、札の ID がない"
}

test_B32_active_not_found() {
  describe "B32: 札がない（get-parameter が終了コード 254・ParameterNotFound）なら、上げない・終了コード 1・backup failed: の理由に「札がない」（「読めない」とは書かない）"
  new_ws
  need_script backup || return 0
  prep_backup
  export FAKE_ACTIVE_GET_MODE=notfound
  run_script backup
  assert_backup_stopped_by_active
  assert_events UPLOAD 0
  assert_file_has "$RUN_LOG" "札がない" "backup failed の理由に「札がない」がない"
  assert_file_lacks "$RUN_LOG" "読めない" "札がないのに「読めない」と書かれている（B33 と混ぜない）"
}

test_B33_active_unreadable() {
  describe "B33: 札を読むのが別の理由（権限・通信）で失敗したら、上げない・終了コード 1・backup failed: の理由に「読めない」（B32 の「札がない」とは文言がちがう）"
  new_ws
  need_script backup || return 0
  local mode
  for mode in fail_denied fail_network; do
    CTX="$mode"
    reset_fake_logs
    reset_uploads
    prep_backup
    export FAKE_ACTIVE_GET_MODE=$mode
    run_script backup
    assert_backup_stopped_by_active
    assert_events UPLOAD 0
    assert_events ACTIVE_GET 1
    assert_file_has "$RUN_LOG" "読めない" "backup failed の理由に「読めない」がない"
    assert_file_lacks "$RUN_LOG" "札がない" "読めないだけなのに「札がない」と書かれている（B32 と混ぜない）"
  done
}

test_B34_own_id_unknown() {
  describe "B34: 自分の ID が分からない（COOKSHARE_INSTANCE_ID が空・IMDS が失敗か空の返事）なら、上げない・終了コード 1・backup failed:"
  new_ws
  need_script backup || return 0
  local mode
  for mode in fail empty_token fail_id empty_id; do
    CTX="$mode"
    reset_fake_logs
    reset_uploads
    prep_backup
    export COOKSHARE_INSTANCE_ID=""
    export FAKE_IMDS_MODE=$mode
    run_script backup
    assert_backup_stopped_by_active
    assert_events UPLOAD 0
    if [ "$(count_events IMDS_TOKEN)" -lt 1 ]; then fail "IMDS を使おうとしていない（IMDS_TOKEN が 0 回）"; fi
  done
  # 逆に、IMDS が ID を返すなら、それで札と比べて上がる（R55 の backup 側）
  CTX="imds_ok"
  reset_fake_logs
  reset_uploads
  prep_backup
  export COOKSHARE_INSTANCE_ID="" FAKE_IMDS_MODE=ok FAKE_IMDS_ID="$FAKE_SELF_ID"
  run_script backup
  assert_rc 0
  assert_events UPLOAD 1
  assert_events IMDS_TOKEN 1
  assert_events IMDS_ID 1
}

test_B35_no_marker_touches_nothing() {
  describe "B35: 印がなければ（今までの「何も上げずに終わる」）、終了コード 0・aws を呼ばない（札も読まない）・backup ok は書かない"
  new_ws
  need_script backup || return 0
  make_db "$FAKE_DB" "手元版"
  run_script backup
  assert_rc 0
  assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数"
  assert_events ACTIVE_GET 0
  assert_no_backup_ok
  assert_absent "$FAKE_STATE_DIR/.restore-done" "backup が印を作ってはいけない"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

test_B36_active_value_whitespace_and_case() {
  describe "B36: 札の値の前後の空白・改行は取って比べる（同じ ID なら上がる）。大文字・小文字は区別する（ちがえば B31 と同じく上げない）"
  new_ws
  need_script backup || return 0
  local v label
  # 前後の空白・改行が付いていても、同じ ID なら上がる
  local -a values=(" $FAKE_SELF_ID" "$FAKE_SELF_ID " "$FAKE_SELF_ID"$'\n' $'\n'"$FAKE_SELF_ID"$'\n' $'\t'"  $FAKE_SELF_ID "$'\n')
  local -a labels=(leading_space trailing_space trailing_newline surrounding_newlines tab_space_newline)
  local i
  for i in "${!values[@]}"; do
    v="${values[$i]}"
    label="${labels[$i]}"
    CTX="$label"
    reset_fake_logs
    reset_uploads
    prep_backup
    export FAKE_ACTIVE_VALUE="$v"
    run_script backup
    assert_rc 0
    assert_events UPLOAD 1
    assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  done
  # 大文字・小文字がちがえば別の ID（上げない）
  CTX="upper_case"
  reset_fake_logs
  reset_uploads
  prep_backup
  export FAKE_ACTIVE_VALUE="I-0ABCDEF0123456789"
  run_script backup
  assert_backup_stopped_by_active
  assert_events UPLOAD 0
  # 中に空白が入っている値（前後ではない）は、別の ID として扱う
  CTX="inner_space"
  reset_fake_logs
  reset_uploads
  prep_backup
  export FAKE_ACTIVE_VALUE="i-0abcdef 0123456789"
  run_script backup
  assert_backup_stopped_by_active
  assert_events UPLOAD 0
}

test_B37_check_before_upload_and_tmp_removed() {
  describe "B37: 札の確かめは、S3 に上げる呼び出しより前に 1 回（偽の aws が順番を記録）。札のちがいで止まったとき、一時ファイル（backup-tmp/）は消える"
  new_ws
  need_script backup || return 0
  local variant
  for variant in match mismatch not_found; do
    CTX="$variant"
    reset_fake_logs
    reset_uploads
    prep_backup
    case "$variant" in
      mismatch) export FAKE_ACTIVE_VALUE="i-0ffffffffffffffff" ;;
      not_found) unset FAKE_ACTIVE_VALUE; export FAKE_ACTIVE_GET_MODE=notfound ;;
      match) unset FAKE_ACTIVE_VALUE; export FAKE_ACTIVE_GET_MODE=ok ;;
    esac
    run_script backup
    if [ "$variant" = match ]; then
      assert_rc 0
      assert_active_checked_before_upload
      assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
    else
      assert_backup_stopped_by_active
      assert_events ACTIVE_GET 1
      assert_events UPLOAD 0
      assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "札で止まったのに backup-tmp/ に一時ファイルが残っている"
    fi
  done
}

# ---------------------------------------------------------------------------
# 【再レビュー（2026-11-15）で追加】R53b・R57・R58・B38・B39（9 節の末尾の「追加の場面」）
# ---------------------------------------------------------------------------

# 形のちがう ID と、通る ID（R58・B38 で共有）。形は ^i-[0-9a-f]{1,32}$（9.1）
BAD_ID_LABELS=(html inner_space upper_case no_prefix hex_33 non_hex_char prefix_only)
BAD_ID_VALUES=('<html><body>404 Not Found</body></html>' 'i-0abc def' 'I-0ABC' '0abc1234' 'i-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' 'i-0xyz' 'i-')
GOOD_ID_LABELS=(short seventeen_hex thirty_two_hex)
GOOD_ID_VALUES=('i-0abc' 'i-0123456789abcdef0' 'i-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')

# curl.log の 1 行（"curl 引数…"）に、旗と値が単語としてちょうど入っている
curl_line_has() { # 行 "旗 値"
  case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac
}

test_R53b_empty_start_active_put_fails_then_fixed() {
  describe "R53b: 空の DB で始める経路で札を書くのが失敗したら、restore failed:（1 行）・印なし。直してもう一度動かすと、残った 0 バイトの DB を捨ててやり直し、restore ok (empty start)・札が書かれる・印ができる"
  new_ws
  need_script restore || return 0
  CTX="empty_start・1 回目"
  export FAKE_ACTIVE_PUT_MODE=fail FAKE_LIST_MODE=none_empty
  prep_object
  run_script restore
  assert_rc 1
  assert_restore_failed
  assert_restore_failed_colon
  assert_events ACTIVE_PUT 1
  assert_exists "$FAKE_DB" "札の前に 0 バイトの DB は置かれているはず"
  if [ -e "$FAKE_DB" ]; then assert_eq "$(stat -c %s "$FAKE_DB")" "0" "残った DB の大きさ（0 バイト）"; fi
  CTX="empty_start・直して 2 回目"
  export FAKE_ACTIVE_PUT_MODE=ok
  reset_fake_logs
  run_script restore
  assert_empty_start
  assert_active_written "$FAKE_SELF_ID"
  assert_active_before_marker
  assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "0" "2 回目のログに restore failed がある"
}

test_R57_imds_curl_args() {
  describe "R57: restore の IMDS の curl は 2 回とも --max-time 5・--retry 2・--retry-delay 1 が付く（偽の curl の引数の記録 curl.log で確かめる）。backup の curl には --retry も --retry-delay も付かない（--max-time 5 は付く）"
  new_ws
  need_script restore || return 0
  local line n
  CTX="restore"
  export COOKSHARE_INSTANCE_ID="" FAKE_IMDS_MODE=ok FAKE_IMDS_ID=i-0abc
  prep_object
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_active_written "i-0abc"
  assert_eq "$(count_in_file 'curl ' "$FAKE_DIR/curl.log")" "2" "restore の curl の回数（トークン・ID）"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    curl_line_has "$line" "--max-time 5" || fail "restore の curl に --max-time 5 がない: $line"
    curl_line_has "$line" "--retry 2" || fail "restore の curl に --retry 2 がない: $line"
    curl_line_has "$line" "--retry-delay 1" || fail "restore の curl に --retry-delay 1 がない: $line"
  done < "$FAKE_DIR/curl.log"
  CTX="backup"
  reset_fake_logs
  reset_uploads
  prep_backup
  export COOKSHARE_INSTANCE_ID="" FAKE_IMDS_MODE=ok FAKE_IMDS_ID="$FAKE_SELF_ID"
  run_script backup
  assert_rc 0
  assert_events UPLOAD 1
  n="$(count_in_file 'curl ' "$FAKE_DIR/curl.log")"
  assert_eq "$n" "2" "backup の curl の回数（トークン・ID）"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    curl_line_has "$line" "--max-time 5" || fail "backup の curl に --max-time 5 がない: $line"
    case "$line" in *--retry*) fail "backup の curl に --retry 系の旗が付いている（失敗は 1 時間後の timer がやり直す）: $line" ;; esac
  done < "$FAKE_DIR/curl.log"
}

# 自分の ID を、環境変数か IMDS の返事のどちらかで渡す（第 1 引数 env／imds、第 2 引数 ID）
_set_own_id() {
  if [ "$1" = env ]; then
    export COOKSHARE_INSTANCE_ID="$2"
    export FAKE_IMDS_MODE=fail
  else
    export COOKSHARE_INSTANCE_ID=""
    export FAKE_IMDS_MODE=ok FAKE_IMDS_ID="$2"
  fi
}

test_R58_instance_id_shape_restore() {
  describe "R58: 自分の ID の形がちがう（<html>…・空白入り・大文字・i- なし・33 文字以上の 16 進・16 進でない文字・i- だけ）なら、COOKSHARE_INSTANCE_ID でも IMDS の返事でも restore failed:（1 行）・印なし・鍵（JWT_SECRET）も札も書かない。形が合う ID（i-0abc・17 桁・32 桁）は通る"
  new_ws
  need_script restore || return 0
  local i via id
  for via in env imds; do
    for i in "${!BAD_ID_VALUES[@]}"; do
      id="${BAD_ID_VALUES[$i]}"
      CTX="bad・$via・${BAD_ID_LABELS[$i]}"
      reset_restore_state
      reset_fake_logs
      _set_own_id "$via" "$id"
      prep_object
      run_script restore
      assert_rc 1
      assert_restore_failed
      assert_restore_failed_colon
      assert_no_db
      assert_events PUT 0
      assert_events ACTIVE_PUT 0
      assert_events DOWNLOAD 0
      assert_absent "$FAKE_STATE_DIR/.restore-pending" "取り消せない処理の前に止まるので、pending も作らないはず"
      if [ "$via" = env ]; then assert_no_imds; fi
    done
    for i in "${!GOOD_ID_VALUES[@]}"; do
      id="${GOOD_ID_VALUES[$i]}"
      CTX="good・$via・${GOOD_ID_LABELS[$i]}"
      reset_restore_state
      reset_fake_logs
      _set_own_id "$via" "$id"
      prep_object
      run_script restore
      assert_restore_success "$FAKE_DB"
      assert_put_once_before_marker
      assert_active_written "$id"
    done
  done
}

test_B38_instance_id_shape_backup() {
  describe "B38: 自分の ID の形がちがう（R58 と同じ）なら、COOKSHARE_INSTANCE_ID でも IMDS の返事でも、札が同じ値でも上げずに backup failed:（1 行）・終了コード 1。形が合う ID は B30 のとおり上がる"
  new_ws
  need_script backup || return 0
  local i via id
  for via in env imds; do
    for i in "${!BAD_ID_VALUES[@]}"; do
      id="${BAD_ID_VALUES[$i]}"
      CTX="bad・$via・${BAD_ID_LABELS[$i]}"
      reset_fake_logs
      reset_uploads
      prep_backup
      _set_own_id "$via" "$id"
      # 札にも同じ（形のちがう）値を入れておく。形の確かめがなければ「同じ」で上がってしまう
      export FAKE_ACTIVE_VALUE="$id"
      run_script backup
      assert_backup_stopped_by_active
      assert_events UPLOAD 0
    done
    for i in "${!GOOD_ID_VALUES[@]}"; do
      id="${GOOD_ID_VALUES[$i]}"
      CTX="good・$via・${GOOD_ID_LABELS[$i]}"
      reset_fake_logs
      reset_uploads
      prep_backup
      _set_own_id "$via" "$id"
      export FAKE_ACTIVE_VALUE="$id"
      run_script backup
      assert_rc 0
      assert_events UPLOAD 1
      assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
    done
  done
}

test_B39_active_reply_malformed() {
  describe "B39: 札の返事が、(a) JSON でない (b) Value がない (c) Value が文字列でない（数・配列・null） (d) 空文字列 (e) 空白・タブ・改行だけ、のどれでも、上げずに backup failed:・終了コード 1。(a)(b)(c) の理由は「読めない」、(d)(e) は「値が空」。どれも「札がない」とは書かない"
  new_ws
  need_script backup || return 0
  local -a labels=(a_not_json b_no_value c_number c_array c_null d_empty e_blank_only e_tab_newline)
  local -a modes=(bad_json no_value value_number value_array value_null ok ok ok)
  local -a values=(unused unused unused unused unused "" "   " $'\t\n ')
  local i label
  for i in "${!labels[@]}"; do
    label="${labels[$i]}"
    CTX="$label"
    reset_fake_logs
    reset_uploads
    prep_backup
    export FAKE_ACTIVE_GET_MODE="${modes[$i]}"
    if [ "${modes[$i]}" = ok ]; then export FAKE_ACTIVE_VALUE="${values[$i]}"; else unset FAKE_ACTIVE_VALUE; fi
    run_script backup
    assert_backup_stopped_by_active
    assert_events UPLOAD 0
    assert_events ACTIVE_GET 1
    assert_file_lacks "$RUN_LOG" "札がない" "返事がおかしいだけなのに「札がない」と書かれている（B32 と混ぜない）"
    case "$label" in
      d_*|e_*) assert_file_has "$RUN_LOG" "値が空" "backup failed の理由に「値が空」がない" ;;
      *) assert_file_has "$RUN_LOG" "読めない" "backup failed の理由に「読めない」がない"
         assert_file_lacks "$RUN_LOG" "値が空" "返事の形がちがうだけなのに「値が空」と書かれている" ;;
    esac
  done
}

# ---------------------------------------------------------------------------
# 引き継ぎの手順（docs/infrastructure.md の 5.3.1。2026-11-27）
# ---------------------------------------------------------------------------

# 偽の EC2 を切りかえる（引数は old か new）。DB・印の場所と、自分の ID が変わる。S3 と札は 2 台で共通
use_ec2() {
  case $1 in
    old) export FAKE_SELF_ID="i-0aaaaaaaaaaaaaaaa" ;;
    new) export FAKE_SELF_ID="i-0bbbbbbbbbbbbbbbb" ;;
  esac
  mkdir -p "$T/ec2-$1"
  export COOKSHARE_INSTANCE_ID="$FAKE_SELF_ID" COOKSHARE_STATE_DIR="$T/ec2-$1" FAKE_STATE_DIR="$T/ec2-$1" FAKE_DB="$T/ec2-$1/cookshare.db"
}
# 札がちがうので上げなかった（上がった数は、呼んだ側が「増えていない」で確かめる。前の場面で上がった分があるため）
assert_backup_blocked_here() {
  assert_rc 1
  assert_backup_failed_line
  assert_backup_failed_colon
}
OLD_ID="i-0aaaaaaaaaaaaaaaa"
NEW_ID="i-0bbbbbbbbbbbbbbbb"
titles() { db_sql "$1" "SELECT group_concat(title) FROM (SELECT title FROM recipes ORDER BY id);"; }

test_R59_take_over_old_instance_writes() {
  describe "R59: 作り直しが途中で止まった（札は新しい EC2・利用者は古い EC2）ときの引き継ぎ。札を古い ID に戻す→古い EC2 で backup→新しい EC2 の DB を退避して restore し直すと、古い EC2 の書き込みが新しい EC2 に入り、札は新しい ID に戻る。手順を飛ばすと、上がらない・戻らない"
  new_ws
  need_script restore || return 0
  need_script backup || return 0

  # 始まり：古い EC2 が動いていて、新しい EC2 が最後のバックアップから戻した（札は新しい ID になる）
  use_ec2 old
  prep_backup
  cp -- "$FAKE_DB" "$FAKE_OBJECT"
  use_ec2 new
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_active_written "$NEW_ID"

  # そのあと、利用者は古い EC2 に書く
  use_ec2 old
  db_sql "$FAKE_DB" "INSERT INTO recipes(id,user_id,title,description,cooking_minutes,servings,created_at,updated_at,version) VALUES (3,1,'あとから書いた','',5,1,'2026-11-08T00:00:00Z','2026-11-08T00:00:00Z',1);"

  # 新しい EC2 の毎時の backup が先に走る（札が自分なので、古い中身が S3 の最新になる）
  CTX="新しい EC2 の毎時の backup"
  use_ec2 new
  export FAKE_ACTIVE_VALUE="$NEW_ID"
  run_script backup
  assert_rc 0
  assert_eq "$(count_uploads)" "1" "上がった数"

  # 引き継がない場合：古い EC2 の backup は上がらない（この状態で古い EC2 を消すと、あとから書いた分は失われる）
  CTX="札を戻さない"
  use_ec2 old
  reset_fake_logs
  run_script backup
  assert_backup_blocked_here
  assert_eq "$(count_uploads)" "1" "上がった数（増えない）"

  # 手順：札を古い ID に戻して、古い EC2 で backup（前の版より利用者が少なくないので、上がる）
  CTX="札を戻して backup"
  export FAKE_ACTIVE_VALUE="$OLD_ID"
  reset_fake_logs
  run_script backup
  assert_rc 0
  assert_eq "$(count_uploads)" "2" "上がった数"
  assert_uploaded_matches "$FAKE_DB"
  cp -- "$(last_upload)" "$FAKE_OBJECT"
  case "$(titles "$FAKE_OBJECT")" in
    *あとから書いた*) : ;;
    *) fail "S3 の最新の版に、古い EC2 であとから書いたレシピがない" ;;
  esac

  # 飛ばした場合 (1)：印があるまま restore を動かしても、DB は変わらない
  CTX="印を消さない"
  use_ec2 new
  reset_fake_logs
  run_script restore
  assert_rc 0
  assert_events DOWNLOAD 0
  case "$(titles "$FAKE_DB")" in
    *あとから書いた*) fail "印があるのに DB が置きかわった" ;;
  esac

  # 飛ばした場合 (2)：DB を退避せずに印だけ消すと、止まる
  CTX="DB を退避しない"
  rm -f -- "$FAKE_STATE_DIR/.restore-done"
  reset_fake_logs
  run_script restore
  assert_rc_nonzero
  assert_events DOWNLOAD 0
  assert_events ACTIVE_PUT 0

  # 手順：DB と -wal・-shm を退避してから restore
  CTX="退避して restore"
  mkdir -p "$T/aside"
  local f
  for f in "$FAKE_DB" "$FAKE_DB-wal" "$FAKE_DB-shm"; do
    if [ -e "$f" ]; then mv -- "$f" "$T/aside/"; fi
  done
  reset_fake_logs
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_active_written "$NEW_ID"
  assert_eq "$(titles "$FAKE_DB")" "$(titles "$FAKE_OBJECT")" "新しい EC2 のレシピが、古い EC2 の最新と同じ"

  # 引き継いだあと：古い EC2 の backup は、また上がらない（新しい EC2 の版を上書きしない）
  CTX="引き継いだあとの古い EC2"
  use_ec2 old
  export FAKE_ACTIVE_VALUE="$NEW_ID"
  reset_fake_logs
  run_script backup
  assert_backup_blocked_here
  assert_eq "$(count_uploads)" "2" "上がった数（増えない）"
}
