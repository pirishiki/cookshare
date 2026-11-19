#!/usr/bin/env bash
# テストの枠組み自体（lib.sh・偽の aws・DB を作る関数）のテスト。script がなくても動く。
# ここが FAIL なら、テストの道具のバグ（script のせいではない）。

# 偽の aws を、PATH の先頭に置いた形で直接呼ぶ（script の代わりに）
_aws() {
  PATH="$RUN_PATH" aws "$@" < /dev/null
}

test_T0a_fake_aws_list() {
  describe "T0a: 偽の aws が list-object-versions の各状態に答え、約束外の呼び方は 99 で落とす"
  new_ws
  local out rc k=backups/cookshare.db
  out="$(_aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT count(*) FROM json_each(json_extract('$out','\$.Versions'));")" "2" "ok の Versions の数"
  assert_eq "$(db_sql :memory: "SELECT count(*) FROM json_each(json_extract('$out','\$.Versions')) WHERE json_extract(value,'\$.IsLatest') = 1 AND json_extract(value,'\$.Key') = '$k';")" "1" "ok の今の版"
  export FAKE_LIST_MODE=none_empty
  assert_eq "$(_aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json)" "" "none_empty は空の出力"
  export FAKE_LIST_MODE=none_braces
  assert_eq "$(_aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json)" "{}" "none_braces は {}"
  export FAKE_LIST_MODE=marker_latest
  out="$(_aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_extract(value,'\$.IsLatest') FROM json_each(json_extract('$out','\$.DeleteMarkers'));")" "1" "marker_latest の削除マーカー"
  export FAKE_LIST_MODE=broken_json
  out="$(_aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_valid('$out');")" "0" "broken_json は壊れた JSON"
  local mode want
  for mode in "fail_denied:254" "fail_nosuchbucket:254" "fail_network:255"; do
    export FAKE_LIST_MODE=${mode%%:*}
    want=${mode##*:}
    rc=0
    _aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json >/dev/null 2>&1 || rc=$?
    assert_eq "$rc" "$want" "${mode%%:*} の終了コード"
  done
  # 約束外：--query・知らない呼び方・別のバケット
  export FAKE_LIST_MODE=ok
  rc=0
  _aws s3api list-object-versions --bucket test-backup-bucket --prefix "$k" --output json --query Versions >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "--query は約束外（99）"
  rc=0
  _aws s3 ls >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "s3 ls は約束外（99）"
  rc=0
  _aws s3api list-object-versions --bucket other-bucket --prefix "$k" --output json >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "ちがうバケットは約束外（99）"
  if [ ! -s "$FAKE_DIR/unexpected.log" ]; then fail "約束外の呼び方が unexpected.log に記録されていない"; fi
  assert_eq "$(count_events LIST)" "8" "LIST の記録の数（約束どおりの呼び出しだけ）"
}

test_T0b_fake_aws_cp_and_put() {
  describe "T0b: 偽の aws のダウンロード・アップロード・put-parameter が、記録と置き場の約束どおりに動く"
  new_ws
  local k=backups/cookshare.db rc
  make_db "$FAKE_OBJECT" "S3版"
  _aws s3 cp "s3://test-backup-bucket/$k" "$T/dl.db" >/dev/null
  assert_eq "$(sha_of "$T/dl.db")" "$(sha_of "$FAKE_OBJECT")" "ダウンロードしたファイルの中身"
  export FAKE_DL_MODE=fail
  rc=0
  _aws s3 cp "s3://test-backup-bucket/$k" "$T/dl2.db" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "1" "FAKE_DL_MODE=fail の終了コード"
  assert_eq "$(stat -c %s "$T/dl2.db")" "100" "失敗したときは途中までのファイルが残る"
  export FAKE_DL_MODE=ok
  _aws s3 cp "$T/dl.db" "s3://test-backup-bucket/$k" >/dev/null
  assert_eq "$(count_uploads)" "1" "アップロードの数"
  assert_eq "$(sha_of "$(last_upload)")" "$(sha_of "$T/dl.db")" "アップロードされた中身"
  export FAKE_UL_MODE=fail
  rc=0
  _aws s3 cp "$T/dl.db" "s3://test-backup-bucket/$k" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "1" "FAKE_UL_MODE=fail の終了コード"
  assert_eq "$(count_uploads)" "1" "失敗したアップロードは置き場に増えない"
  # put-parameter：file:// の中身を取る
  (umask 077; printf 'secret-value-123456' > "$T/secret.txt")
  : > "$FAKE_STATE_DIR/.restore-done"
  _aws ssm put-parameter --name /cookshare/jwt-secret --type SecureString --overwrite --value "file://$T/secret.txt" >/dev/null
  assert_eq "$(last_secret)" "secret-value-123456" "put-parameter で受け取った鍵の値"
  assert_eq "$(cat "$FAKE_DIR/secret-modes.log")" "600" "鍵のファイルの権限の記録"
  assert_eq "$(cat "$FAKE_DIR/put-state.log")" "marker=1 db=0" "put した時点の印・DB の記録"
  # 値を引数で渡すのは約束外
  rc=0
  _aws ssm put-parameter --name /cookshare/jwt-secret --type SecureString --overwrite --value "plain-secret" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "値を file:// でなく直接渡すのは約束外（99）"
  assert_eq "$(count_events PUT)" "1" "約束外の put は PUT に数えない"
}

test_T0c_make_db_and_corrupt() {
  describe "T0c: DB を作る関数がアプリの表（APP_TABLES の 10）と中身を作り、壊した DB・切れた DB・表欠けの DB が意図どおりの状態になる"
  new_ws
  make_db "$T/a.db"
  assert_has_all_tables "$T/a.db" "make_db の DB"
  assert_integrity_ok "$T/a.db" "make_db の DB"
  assert_eq "$(db_sql "$T/a.db" 'SELECT count(*) FROM recipes;')" "2" "レシピの数"
  assert_eq "$(db_sql "$T/a.db" 'SELECT count(*) FROM refresh_tokens WHERE revoked = 0;')" "3" "有効な refresh_tokens の数"
  make_corrupt_db "$T/b.db"
  assert_eq "$([ "$(integrity_of "$T/b.db")" != ok ] && echo bad)" "bad" "壊した DB の integrity_check は ok でない"
  assert_eq "$(db_sql "$T/b.db" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='users';")" "1" "壊した DB でも、先頭の表の一覧は読める（開ける）"
  make_truncated_db "$T/c.db"
  assert_eq "$([ "$(integrity_of "$T/c.db")" != ok ] && echo bad)" "bad" "切れた DB の integrity_check は ok でない"
  make_db_without_table "$T/d.db" idempotency_keys
  assert_eq "$(integrity_of "$T/d.db")" "ok" "表欠けの DB の integrity_check は ok"
  assert_eq "$(db_sql "$T/d.db" "SELECT count(*) FROM sqlite_master WHERE name='idempotency_keys';")" "0" "表が欠けている"
  make_empty_sqlite "$T/e.db"
  assert_eq "$(integrity_of "$T/e.db")" "ok" "空の SQLite の integrity_check は ok"
  assert_eq "$(tables_diff "$T/a.db" "$T/a.db")" "" "同じ DB の差は空"
  make_db "$T/f.db" "別版"
  if [ -z "$(tables_diff "$T/a.db" "$T/f.db")" ]; then fail "中身のちがう DB なのに差が見つからない"; fi
}

test_T0d_wal_holder() {
  describe "T0d: 「サーバーが開いている WAL の DB」を作る道具が、-wal を残したまま保てる"
  new_ws
  make_db "$T/w.db"
  start_holder "$T/w.db"
  write_wal_only_row "$T/w.db" "WAL-ONLY"
  assert_exists "$T/w.db-wal" "-wal"
  assert_eq "$(db_sql "$T/w.db" "SELECT count(*) FROM recipes WHERE title='WAL-ONLY';")" "1" "WAL にだけある行が読める"
  stop_holder
}

test_T0e_run_script_plumbing() {
  describe "T0e: script を動かす仕組み(環境変数・ログ・pid・強制終了・標準出力の取り込み)が働く(ダミー script で確かめる)"
  new_ws
  # 本物の script の代わりに、同じ形で呼ばれるダミーを作って、仕組みだけを確かめる
  local saved_restore=$RESTORE_SH
  RESTORE_SH="$T/dummy-restore.sh"
  cat > "$RESTORE_SH" <<'DUMMY'
#!/usr/bin/env bash
set -euo pipefail
echo "dummy: bucket=$COOKSHARE_BACKUP_BUCKET state=$COOKSHARE_STATE_DIR user=$COOKSHARE_SERVICE_USER" | tee -a "$COOKSHARE_LOG"
echo "dummy err" >&2
aws s3api list-object-versions --bucket "$COOKSHARE_BACKUP_BUCKET" --prefix backups/cookshare.db --output json > /dev/null
exit 3
DUMMY
  export FAKE_LIST_MODE=none_empty
  run_script restore
  assert_rc 3
  assert_file_has "$RUN_OUT" "dummy: bucket=test-backup-bucket" "標準出力の取り込み"
  assert_file_has "$RUN_ERR" "dummy err" "標準エラーの取り込み"
  assert_file_has "$RUN_LOG" "dummy: bucket=" "COOKSHARE_LOG への書き込み"
  assert_events LIST 1
  if [ ! -s "$T/script.pid" ]; then fail "script の pid が記録されていない"; fi
  # 偽の aws から、script を SIGKILL で落とす（強制終了の再現）
  cat > "$RESTORE_SH" <<'DUMMY'
#!/usr/bin/env bash
set -euo pipefail
echo "before-kill"
aws s3 cp "s3://$COOKSHARE_BACKUP_BUCKET/backups/cookshare.db" "$COOKSHARE_STATE_DIR/x.db"
echo "after-kill-should-not-print"
DUMMY
  make_db "$FAKE_OBJECT"
  export FAKE_KILL_AT=download
  run_script restore killed
  assert_eq "$RC" "137" "強制終了(SIGKILL)の終了コード"
  assert_file_has "$RUN_OUT" "before-kill" "強制終了の前の出力"
  assert_file_lacks "$RUN_OUT" "after-kill-should-not-print" "強制終了のあとは何も動かない"
  assert_exists "$FAKE_STATE_DIR/x.db" "強制終了の前にダウンロードは終わっている"
  RESTORE_SH=$saved_restore
}

test_T0f_fake_versioning_and_head() {
  describe "T0f: 偽の aws の get-bucket-versioning・head-object が各状態に答え、--metadata を記録して後の head-object が返す。約束外は 99"
  new_ws
  local k=backups/cookshare.db b=test-backup-bucket rc mode out
  # get-bucket-versioning の各状態
  for mode in "enabled:{\"Status\":\"Enabled\"}" "suspended:{\"Status\":\"Suspended\"}" "braces:{}" "empty:"; do
    export FAKE_VERSIONING=${mode%%:*}
    assert_eq "$(_aws s3api get-bucket-versioning --bucket "$b" --output json)" "${mode#*:}" "FAKE_VERSIONING=${mode%%:*} の返事"
  done
  export FAKE_VERSIONING=fail
  rc=0
  _aws s3api get-bucket-versioning --bucket "$b" --output json >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "254" "FAKE_VERSIONING=fail の終了コード"
  assert_eq "$(count_events VERSIONING)" "5" "VERSIONING の記録の数"
  rc=0
  _aws s3api get-bucket-versioning --bucket "$b" --output json --query Status >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "get-bucket-versioning に --query は約束外（99）"
  # head-object：前回なし（auto で何も上がっていない）＝404 Not Found・終了コード 254
  rc=0
  out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json 2>&1 >/dev/null)" || rc=$?
  assert_eq "$rc" "254" "前回なしの終了コード"
  case "$out" in
    *"(404)"*"Not Found"*) ;;
    *) fail "前回なしの標準エラーに 404・Not Found がない: [$out]" ;;
  esac
  # 上げた --metadata を、あとの head-object（auto）が返す
  make_db "$T/up.db" "上げる版"
  _aws s3 cp "$T/up.db" "s3://$b/$k" --metadata "snapshot-at=2026-11-13T01:02:03Z,users=7" >/dev/null
  assert_eq "$(upload_meta_value 1 users)" "7" "記録した users"
  assert_eq "$(last_upload_meta_value snapshot-at)" "2026-11-13T01:02:03Z" "記録した snapshot-at"
  out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_extract('$out','\$.Metadata.users');")" "7" "head-object が返す Metadata の users"
  assert_eq "$(db_sql :memory: "SELECT json_extract('$out','\$.Metadata.\"snapshot-at\"');")" "2026-11-13T01:02:03Z" "head-object が返す Metadata の snapshot-at"
  # メタデータなしで上げたら、Metadata は空
  _aws s3 cp "$T/up.db" "s3://$b/$k" >/dev/null
  out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_extract('$out','\$.Metadata.users') IS NULL;")" "1" "メタデータなしのアップロードの Metadata に users がない"
  # 固定の返事の各モード
  export FAKE_HEAD_MODE=prev FAKE_PREV_USERS=3
  out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_extract('$out','\$.Metadata.users');")" "3" "prev の users"
  export FAKE_HEAD_MODE=prev_nousers
  out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_extract('$out','\$.Metadata.users') IS NULL AND json_extract('$out','\$.Metadata') IS NOT NULL;")" "1" "prev_nousers は Metadata があって users がない"
  export FAKE_HEAD_MODE=prev_nometadata
  out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json)"
  assert_eq "$(db_sql :memory: "SELECT json_extract('$out','\$.Metadata') IS NULL;")" "1" "prev_nometadata は Metadata 自体がない"
  export FAKE_HEAD_MODE=notfound
  rc=0
  _aws s3api head-object --bucket "$b" --key "$k" --output json >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "254" "notfound の終了コード"
  for mode in "fail_denied:254" "fail_network:255"; do
    export FAKE_HEAD_MODE=${mode%%:*}
    rc=0
    out="$(_aws s3api head-object --bucket "$b" --key "$k" --output json 2>&1 >/dev/null)" || rc=$?
    assert_eq "$rc" "${mode##*:}" "${mode%%:*} の終了コード"
    case "$out" in
      *"Not Found"*) fail "${mode%%:*} の標準エラーが「Not Found」を含んでいる（404 と区別できない）" ;;
    esac
  done
  # 約束外：--query・別のキー・形のちがう --metadata・ダウンロードへの --metadata
  export FAKE_HEAD_MODE=auto
  rc=0
  _aws s3api head-object --bucket "$b" --key "$k" --output json --query Metadata >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "head-object に --query は約束外（99）"
  rc=0
  _aws s3api head-object --bucket "$b" --key other/key --output json >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "head-object のちがうキーは約束外（99）"
  rc=0
  _aws s3 cp "$T/up.db" "s3://$b/$k" --metadata "bad value" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "形のちがう --metadata は約束外（99）"
  rc=0
  _aws s3 cp "s3://$b/$k" "$T/dl.db" --metadata "users=1" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "ダウンロードに --metadata は約束外（99）"
  # FAKE_ERR_LINE：失敗の標準エラーがその 1 行になる
  export FAKE_UL_MODE=fail FAKE_ERR_LINE="UNIQUE-REASON-LINE"
  out="$(_aws s3 cp "$T/up.db" "s3://$b/$k" 2>&1 >/dev/null || true)"
  assert_eq "$out" "UNIQUE-REASON-LINE" "FAKE_ERR_LINE のとき、アップロード失敗の標準エラー"
  : > "$FAKE_DIR/unexpected.log"
}

test_T0g_fake_df_logger_locks() {
  describe "T0g: 偽の df・logger、鍵を持つ道具と「鍵を待っている」を見つける道具、DB を作り直す道具が約束どおりに動く"
  new_ws
  local rc out
  # 偽の df：既定は十分・low は不足・avail は指定どおり・約束外は 99
  out="$(PATH="$RUN_PATH" df -Pk "$FAKE_STATE_DIR" | awk 'NR==2 {print $4}')"
  assert_eq "$out" "900000000" "df の既定の空き（KB）"
  export FAKE_DF_MODE=low
  assert_eq "$(PATH="$RUN_PATH" df -Pk "$FAKE_STATE_DIR" | awk 'NR==2 {print $4}')" "1" "df low の空き（KB）"
  export FAKE_DF_MODE=avail FAKE_DF_AVAIL_KB=1234
  assert_eq "$(PATH="$RUN_PATH" df -Pk "$FAKE_STATE_DIR" | awk 'NR==2 {print $4}')" "1234" "df avail の空き（KB）"
  rc=0
  PATH="$RUN_PATH" df -k "$FAKE_STATE_DIR" >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "df -Pk 以外の呼び方は約束外（99）"
  rc=0
  PATH="$RUN_PATH" df -Pk /tmp >/dev/null 2>&1 || rc=$?
  assert_eq "$rc" "99" "STATE_DIR 以外を調べる df は約束外（99）"
  assert_eq "$(wc -l < "$FAKE_DIR/df.log" | tr -d ' ')" "5" "df の呼び出しの記録の数"
  : > "$FAKE_DIR/unexpected.log"
  # 偽の logger：引数と標準入力を記録する
  PATH="$RUN_PATH" logger -t cookshare-restore "restore failed: テスト" </dev/null
  echo "stdin-message" | PATH="$RUN_PATH" logger -t cookshare-backup
  assert_file_has "$FAKE_DIR/logger.log" "-t cookshare-restore restore failed: テスト" "logger の引数の記録"
  assert_file_has "$FAKE_DIR/logger.log" "stdin-message" "logger の標準入力の記録"
  # 鍵：持つ → 待つ側が /proc/locks に見える → 離すと待つ側が進む
  local lock="$FAKE_STATE_DIR/.backup.lock" waiter
  start_lock_holder "$lock"
  ( exec 8> "$lock"; flock 8; : > "$T/waiter.passed" ) &
  waiter=$!
  rc=0
  wait_for_lock_waiter "$lock" "$waiter" || rc=$?
  assert_eq "$rc" "0" "鍵を待っているプロセスが /proc/locks に見える（wait_for_lock_waiter）"
  assert_absent "$T/waiter.passed" "鍵を持たれている間に、待つ側が進んだ"
  stop_lock_holder
  wait "$waiter" 2>/dev/null || true
  assert_exists "$T/waiter.passed" "鍵を離したのに、待つ側が進まない"
  # 待つ側がいなければ、見つからずに（先に終わる側が）2 を返す
  ( exit 0 ) &
  waiter=$!
  wait "$waiter" 2>/dev/null || true
  rc=0
  wait_for_lock_waiter "$lock" "$waiter" || rc=$?
  assert_eq "$rc" "2" "待つ側が先に終わっていたとき"
  # DB の道具：同じ場所に作り直しても UNIQUE 違反のエラーが出ない・利用者の数を決める・空のアプリ DB
  out="$(make_db "$T/r.db" "1回目" 2>&1; make_db "$T/r.db" "2回目" 2>&1)"
  assert_eq "$out" "" "make_db を同じ場所に 2 回作っても、エラーを出さない"
  assert_eq "$(db_sql "$T/r.db" "SELECT count(*) FROM recipes;")" "2" "作り直した DB のレシピの数（積み重なっていない）"
  set_user_count "$T/r.db" 4
  assert_eq "$(db_sql "$T/r.db" "SELECT count(*) FROM users;")" "4" "set_user_count 4"
  set_user_count "$T/r.db" 0
  assert_eq "$(db_sql "$T/r.db" "SELECT count(*) FROM users;")" "0" "set_user_count 0"
  make_empty_app_db "$T/e2.db"
  assert_has_all_tables "$T/e2.db" "make_empty_app_db"
  assert_eq "$(db_sql "$T/e2.db" "SELECT count(*) FROM users;")" "0" "空のアプリ DB の利用者の数"
  assert_eq "$(iso_to_epoch '2026-11-13T00:00:00Z')" "1794528000" "iso_to_epoch"
  # .sqliterc を置く道具：置けたら sqlite3 の出力が変わり、外すと元に戻る（置けない環境では何も置かない）
  rc=0
  install_sqliterc || rc=$?
  if [ "$rc" -eq 0 ]; then
    if [ "$(sqlite3 -batch :memory: 'SELECT 1;')" = "1" ]; then fail ".sqliterc を置いたのに sqlite3 の出力が変わらない"; fi
    remove_sqliterc
    assert_eq "$(sqlite3 -batch :memory: 'SELECT 1;')" "1" ".sqliterc を外したあとの sqlite3 の出力"
  else
    assert_eq "$rc" "1" "install_sqliterc が置かなかったときの戻り値（理由: ${SQLITERC_WHY:-}）"
    assert_eq "$SQLITERC_PATH" "" "置かなかったのに記録がある"
  fi
}
