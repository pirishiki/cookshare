#!/usr/bin/env bash
# shellcheck disable=SC2034
# （CTX は lib.sh の fail が読む。ここから見ると「使われていない」ように見えるだけ）
# backup.sh（SQLite を S3 へ取る）のテスト。場面は docs/scenarios-restore.md の B1〜B37（B10〜B17 は 6 節、B18・B19 は 7 節、B20〜B24 は 8 節で追加。
# ここにあるのは B24 まで。9 節の「動かす EC2 の札」の B30〜B37 は test_active.sh）。
# 1 つの場面＝1 つの関数 test_B<番号>_...。run.sh から source される（lib.sh が先に読まれている）。

# 印をつけて、本物の DB（レシピ入り）を置く
prep_backup() {
  : > "$FAKE_STATE_DIR/.restore-done"
  make_db "$FAKE_DB" "手元版"
}

# 「上げなかった」ときの共通の期待：失敗の終了コード・上げていない・backup ok を書かない・一時ファイルが残らない
assert_backup_refused() {
  assert_rc_nonzero
  assert_eq "$(count_uploads)" "0" "S3 に上がったファイルの数"
  assert_no_backup_ok
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

# 「上げなかった」うえに、失敗の知らせ（backup failed の行）がログにちょうど 1 行あり、標準出力か標準エラーにも出ている
assert_backup_failed_line() {
  assert_eq "$(count_in_file 'backup failed' "$RUN_LOG")" "1" "backup.log の「backup failed」の行数（アラームが数える 1 行）"
  local shown
  shown="$(cat "$RUN_OUT" "$RUN_ERR" 2>/dev/null | grep -c -F 'backup failed' || true)"
  if [ "${shown:-0}" -lt 1 ]; then
    fail "「backup failed」の行が標準出力にも標準エラーにも出ていない"
  fi
}

# 上がったファイルの --metadata の検査（6.1「アップロードに --metadata snapshot-at=…,users=… を付ける」）
#   第 1 引数＝上がったものの番号（1 から）・第 2 引数＝期待する利用者の数・第 3・4 引数＝この実行の前後の時刻（UTC の秒）
assert_upload_metadata() { # n 利用者の数 開始秒 終了秒
  local n=$1 users=$2 t0=$3 t1=$4 snap got
  assert_eq "$(upload_meta_value "$n" users)" "$users" "上げたメタデータ users（DB の利用者の数）"
  snap="$(upload_meta_value "$n" snapshot-at)"
  if ! [[ "$snap" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|\+00:00)$ ]]; then
    fail "メタデータ snapshot-at が ISO 8601 の UTC の形でない: [$snap]"
    return 0
  fi
  got="$(iso_to_epoch "$snap")"
  if [ -z "$got" ] || [ "$got" -lt $((t0 - 5)) ] || [ "$got" -gt $((t1 + 5)) ]; then
    fail "snapshot-at が、実行した時刻（UTC）の前後 5 秒に入っていない: [$snap]（実行 $t0〜$t1 の秒）"
  fi
}

assert_no_backup_ok() {
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "0" "backup.log に backup ok が書かれている"
  assert_eq "$(count_in_file 'backup ok' "$RUN_OUT")" "0" "標準出力に backup ok が出ている"
}

# 上がったファイルが「元の DB と同じ中身」であること
assert_uploaded_matches() { # 元の DB
  local up
  up="$(last_upload)"
  if [ -z "$up" ]; then
    fail "S3 に何も上がっていない"
    return 0
  fi
  assert_integrity_ok "$up" "上がったファイル"
  assert_has_all_tables "$up" "上がったファイル"
  assert_same_content "$1" "$up" "上がったファイルの中身が元の DB とちがう"
  assert_eq "$(db_sql "$up" "SELECT group_concat(title) FROM (SELECT title FROM recipes ORDER BY id);")" \
    "$(db_sql "$1" "SELECT group_concat(title) FROM (SELECT title FROM recipes ORDER BY id);")" "上がったファイルのレシピ"
}

test_B1_no_marker() {
  describe "B1: 印（.restore-done）がなければ、何も上げずに終わる（aws を呼ばない・backup ok は書かない・終了コード 0）"
  new_ws
  need_script backup || return 0
  make_db "$FAKE_DB" "手元版"
  run_script backup
  assert_rc 0
  assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数"
  assert_no_backup_ok
  assert_absent "$FAKE_STATE_DIR/.restore-done" "backup が印を作ってはいけない"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

test_B2_normal_with_wal() {
  describe "B2: 動いているサーバーが開いている正常な DB(WAL あり)を、1 回だけ上げる。上がった中身は元と同じ(WAL のぶんも)・--metadata（users・snapshot-at）が付く・backup ok・一時ファイルなし・本物は変わらない"
  new_ws
  need_script backup || return 0
  prep_backup
  start_holder "$FAKE_DB"
  write_wal_only_row "$FAKE_DB" "WAL-ONLY-RECIPE"
  local dump_before t0 t1
  dump_before="$(sqlite3 -batch "$FAKE_DB" .dump)"
  # 時刻のゾーンを JST（+9）にして動かす：snapshot-at が「UTC」でなく手元の時刻だと、9 時間ずれて見つかる
  export RUN_TZ="JST-9"
  t0="$(date -u +%s)"
  run_script backup
  t1="$(date -u +%s)"
  assert_rc 0
  assert_events UPLOAD 1
  assert_events HEAD 1
  # 上げるときの --metadata：users＝DB の利用者の数、snapshot-at＝ISO 8601 の UTC
  assert_upload_metadata 1 "$(db_sql "$FAKE_DB" 'SELECT count(*) FROM users;')" "$t0" "$t1"
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数（1 回だけ）"
  assert_uploaded_matches "$FAKE_DB"
  local up
  up="$(last_upload)"
  if [ -n "$up" ]; then
    assert_eq "$(db_sql "$up" "SELECT count(*) FROM recipes WHERE title='WAL-ONLY-RECIPE';")" "1" "WAL にだけあった書き込みが上がったファイルに入っている"
  fi
  # 一時ファイルは backup-tmp/ の下に作られ、あとに残らない
  assert_file_has "$FAKE_DIR/events.log" "UPLOAD $FAKE_STATE_DIR/backup-tmp/" "上げる元のファイルは backup-tmp/ の下"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  assert_file_has "$RUN_OUT" "backup ok" "標準出力にも同じ行（backup ok）が出る"
  # 本物の DB は変わらない（中身の dump が同じ。動いているサーバーの接続はそのまま使える）
  assert_eq "$(sqlite3 -batch "$FAKE_DB" .dump)" "$dump_before" "本物の DB の中身が変わった"
  assert_events LIST 0
  assert_events PUT 0
  stop_holder
}

test_B2b_custom_settings() {
  describe "B2b: 環境変数（キー・DB の場所・地域）を変えても、その通りに上がる"
  new_ws
  need_script backup || return 0
  mkdir -p "$T/dbdir"
  export COOKSHARE_BACKUP_KEY="custom/dir/my.db"
  export COOKSHARE_DB="$T/dbdir/app.db"
  export FAKE_DB="$T/dbdir/app.db"
  export AWS_DEFAULT_REGION="ap-southeast-4"
  : > "$FAKE_STATE_DIR/.restore-done"
  make_db "$FAKE_DB" "手元版"
  run_script backup
  assert_rc 0
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  assert_uploaded_matches "$FAKE_DB"
  assert_eq "$(sort -u "$FAKE_DIR/regions.log" | tr '\n' ' ' | sed 's/ $//')" "region=ap-southeast-4" "aws に渡った AWS_DEFAULT_REGION"
}

test_B3_live_db_corrupt() {
  describe "B3: 本物の DB が壊れている(integrity_check が ok でない)なら上げない。失敗の終了コード・backup ok なし・一時ファイルなし"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  make_corrupt_db "$FAKE_DB"
  run_script backup
  assert_backup_refused
}

test_B4_tables_missing() {
  describe "B4: 必須の表（script の REQUIRED_TABLES）が欠けている(空の SQLite・1 つ足りない)なら上げない(良い版を空の DB で押し流さない)。理由に足りない表の名前が出る（8 節の C-2）"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  local variant t required
  required="$(script_table_list "$BACKUP_SH" REQUIRED_TABLES)"
  if [ -z "$required" ]; then fail "backup.sh に REQUIRED_TABLES=(...) の一覧がない（8 節の C-2）"; return 0; fi
  # shellcheck disable=SC2086  # 空白で区切った一覧を、1 つずつに分けたい
  for variant in empty_sqlite $required; do
    CTX="$variant"
    rm -f -- "$FAKE_DB"
    if [ "$variant" = empty_sqlite ]; then
      make_empty_sqlite "$FAKE_DB"
    else
      make_db_without_table "$FAKE_DB" "$variant"
    fi
    t="$(integrity_of "$FAKE_DB")"
    if [ "$t" != "ok" ]; then fail "（テストの準備の失敗）integrity_check が ok でない: $t"; fi
    run_script backup
    assert_backup_refused
    if [ "$variant" != empty_sqlite ]; then
      assert_file_has "$RUN_LOG" "$variant" "backup failed の理由に、足りない表の名前がない"
    fi
  done
}

test_B5_upload_fails() {
  describe "B5: S3 へ上げる(aws s3 cp)が失敗したら、失敗の終了コード・backup ok なし・一時ファイルなし"
  new_ws
  need_script backup || return 0
  prep_backup
  export FAKE_UL_MODE=fail
  run_script backup
  assert_rc_nonzero
  assert_events UPLOAD 1
  assert_eq "$(count_uploads)" "0" "失敗したのに S3 に上がっている"
  assert_no_backup_ok
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

test_B6_db_missing() {
  describe "B6: DB のファイルがなければ、失敗の終了コードで終わり、何も上げない(本物の場所に空のファイルも -wal・-shm も作らない。-readonly で開く)"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  run_script backup
  assert_backup_refused
  assert_no_db
}

test_B7_concurrent() {
  describe "B7: 2 つ同時に動かしたら、後から来たほうは前のが終わるまで待ち、そのあとで自分の写しを作って上げる（2 回とも上がる。後の写しが後に上がり、その間に足した行を含む）"
  new_ws
  need_script backup || return 0
  prep_backup
  # 1 つ目：S3 へ上げる途中で止まる（偽の aws が合図を待つ）。この間ずっと backup の鍵を持っているはず
  export FAKE_UL_BLOCK=1
  run_script_bg backup first
  local pid1=$BG_PID
  if ! wait_for_file "$FAKE_DIR/upload-started"; then
    fail "1 つ目がアップロードまで進まない"
    : > "$FAKE_DIR/upload-release"
    wait "$pid1" 2>/dev/null || true
    return 0
  fi
  # 1 つ目が写したあとに、DB に行（レシピと利用者）を足す。「2 つ目は自分の写しを新しく作る」ことの目印
  sqlite3 -batch "$FAKE_DB" ".timeout 5000" \
    "INSERT INTO recipes(user_id,title,description,created_at,updated_at,version) VALUES (1,'B7-AFTER-FIRST','','2026-11-07T00:00:00Z','2026-11-07T00:00:00Z',1);" \
    "INSERT INTO users(email,password_hash,username,username_lower,display_name,created_at) VALUES ('carol.b7@example.test','h','carol','carol','キャロル','2026-11-07T00:00:00Z');" > /dev/null
  # 2 つ目：1 つ目が止まっている間に動かす（鍵を待つはず）。ログは 1 つ目と同じファイルに続ける
  export FAKE_UL_BLOCK=0
  KEEP_LOG=1 run_script_bg backup second
  local pid2=$BG_PID
  local rc=0
  wait_for_lock_waiter "$FAKE_STATE_DIR/.backup.lock" "$pid2" || rc=$?
  if [ "$rc" -eq 2 ]; then
    fail "2 つ目が、1 つ目が鍵を持っているのに待たずに終わった（待たずに諦める作りでは、止めてから 1 回取るのが走っている分に合流して終わる）"
  else
    # 待っている間：プロセスは生きていて、aws が増えない（1 つ目の head-object・アップロードの 2 回で止まったまま）
    assert_waiting "$pid2" "2 つ目が鍵を待っている間"
    assert_eq "$(count_uploads)" "0" "2 つ目が待っている間（1 つ目はまだ上げ終わっていない）に上がったファイルの数"
  fi
  # 1 つ目が写した時刻を読み、それより後の「秒」になるのを待ってから進める（2 つ目の snapshot-at が確実に後になる）
  local snap1
  snap1="$(cut -d, -f1 < "$FAKE_DIR/inflight-meta" | sed 's/^snapshot-at=//')"
  if [ -z "$snap1" ] || ! wait_until_after "$snap1"; then
    fail "（テストの準備の失敗）1 つ目の snapshot-at を読めない・秒をまたげない: [$snap1]"
  fi
  : > "$FAKE_DIR/upload-release"
  finish_bg "$pid1"
  assert_eq "$RC" "0" "1 つ目の終了コード"
  finish_bg "$pid2"
  assert_eq "$RC" "0" "2 つ目の終了コード（待ったあと、自分の写しを上げる）"
  assert_events UPLOAD 2
  assert_eq "$(count_uploads)" "2" "上がったファイルの数（2 回とも上がる）"
  if [ "$(count_uploads)" -ge 2 ]; then
    # 1 つ目の中身には、あとから足した行がない（写したのは足す前）。2 つ目（最後に上がったもの）にはある
    assert_eq "$(db_sql "$(nth_upload 1)" "SELECT count(*) FROM recipes WHERE title='B7-AFTER-FIRST';")" "0" "1 つ目の中身に、あとから足した行が入っている（写しを使い回している？）"
    assert_eq "$(db_sql "$(nth_upload 2)" "SELECT count(*) FROM recipes WHERE title='B7-AFTER-FIRST';")" "1" "最後に上がった中身に、1 つ目のあとに足した行がない（2 つ目が自分の写しを作っていない）"
    assert_uploaded_matches "$FAKE_DB"
    # 2 つ目の snapshot-at は 1 つ目より後（SQLite の julianday で、Z・小数秒の書き方によらず比べる）
    local s1 s2
    s1="$(upload_meta_value 1 snapshot-at)"
    s2="$(upload_meta_value 2 snapshot-at)"
    assert_eq "$(db_sql :memory: "SELECT julianday('$s2') > julianday('$s1');")" "1" "2 つ目の snapshot-at（$s2）が 1 つ目（$s1）より後でない"
    # 2 つ目の users は、足した利用者を含む（1 つ目は 2、2 つ目は 3）
    assert_eq "$(upload_meta_value 1 users)" "2" "1 つ目のメタデータ users"
    assert_eq "$(upload_meta_value 2 users)" "3" "2 つ目のメタデータ users"
  fi
  assert_eq "$(count_in_file 'backup ok' "$T/log/backup.log")" "2" "backup.log の「backup ok」の行数（2 回とも）"
  assert_eq "$(count_in_file 'backup failed' "$T/log/backup.log")" "0" "backup failed が書かれている"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

test_B8_stale_backup_tmp() {
  describe "B8: 前回の失敗で backup-tmp/ に古いファイルが残っていても影響しない(今回の分は成功し、今回の一時ファイルは消える)"
  new_ws
  need_script backup || return 0
  prep_backup
  mkdir -p "$FAKE_STATE_DIR/backup-tmp"
  local f
  for f in cookshare.db backup.db cookshare-backup.db snapshot.db tmp.db; do
    printf '古い残り物(DB ではない)\n' > "$FAKE_STATE_DIR/backup-tmp/$f"
  done
  run_script backup
  assert_rc 0
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  assert_uploaded_matches "$FAKE_DB"
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  # 今回の一時ファイルは消える（古い 5 つ以外のものが残っていない）
  local extra
  extra="$(find "$FAKE_STATE_DIR/backup-tmp" -mindepth 1 -maxdepth 1 \
    ! -name cookshare.db ! -name backup.db ! -name cookshare-backup.db ! -name snapshot.db ! -name tmp.db -printf '%f ')"
  assert_eq "$extra" "" "今回の一時ファイルが backup-tmp/ に残っている"
  # 上げた元のファイルが古い残り物ではないこと
  assert_file_lacks "$FAKE_DIR/events.log" "UPLOAD $FAKE_STATE_DIR/backup-tmp/cookshare.db" "古い残り物をそのまま上げた(cookshare.db)"
}

test_B9_no_db_contents_in_logs() {
  describe "B9: backup ok の行・ログ・標準出力・標準エラー・aws の引数に、DB の中身(メール・パスワードのハッシュ)が出ない"
  new_ws
  need_script backup || return 0
  prep_backup
  run_script backup
  assert_rc 0
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  local f s
  for f in "$RUN_LOG" "$RUN_OUT" "$RUN_ERR" "$FAKE_DIR/calls.log"; do
    for s in "alice.leaktest" "bob.leaktest" "LEAKTESTHASH" "example.com"; do
      assert_file_lacks "$f" "$s" "DB の中身（$s）が出ている"
    done
  done
}

# ---------------------------------------------------------------------------
# 6 節で足した場面：B10〜B17（docs/scenarios-restore.md の 6.1・6.2）
# ---------------------------------------------------------------------------

test_B10_no_previous_version() {
  describe "B10: 前回なし（head-object が 404 Not Found で終了コード 254）なら、上げる（最初のバックアップ）。head-object は上げる前に呼ぶ"
  new_ws
  need_script backup || return 0
  prep_backup
  export FAKE_HEAD_MODE=notfound
  run_script backup
  assert_rc 0
  assert_events HEAD 1
  assert_events UPLOAD 1
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  assert_uploaded_matches "$FAKE_DB"
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  # 比べるための head-object は、上げる前（上げたあとに見ても意味がない）
  local h u
  h="$(event_line HEAD)"
  u="$(event_line UPLOAD)"
  if [ "$h" -eq 0 ] || [ "$u" -eq 0 ] || [ "$h" -ge "$u" ]; then
    fail "head-object が上げる前に呼ばれていない（HEAD の行 $h・UPLOAD の行 $u）"
  fi
}

test_B11_head_object_fails() {
  describe "B11: head-object が 404 以外（権限・通信）で失敗したら、上げない。backup failed の行が 1 行・backup ok なし（「前回なし」と混ぜない）"
  new_ws
  need_script backup || return 0
  prep_backup
  local mode
  for mode in fail_denied fail_network; do
    CTX="$mode"
    reset_fake_logs
    export FAKE_HEAD_MODE=$mode
    run_script backup
    assert_backup_refused
    assert_backup_failed_line
    assert_events HEAD 1
    assert_events UPLOAD 0
  done
}

test_B12_user_count_drop() {
  describe "B12: 前回 users=3 のとき、今の DB が 0・2 件なら上げずに止まる（backup failed）。3・4 件は上がる。前回に users がなければ 0 件でも上がる（比べない）"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  local n mode
  for n in 0 2 3 4; do
    CTX="前回 users=3・今 $n 件"
    reset_uploads
    reset_fake_logs
    make_db "$FAKE_DB" "手元版"
    set_user_count "$FAKE_DB" "$n"
    export FAKE_HEAD_MODE=prev FAKE_PREV_USERS=3
    run_script backup
    if [ "$n" -lt 3 ]; then
      # 利用者が減っている＝印があるのに DB が消えて、サーバーが作り直した DB かもしれない。良い版を押し流さない
      assert_backup_refused
      assert_backup_failed_line
      assert_events UPLOAD 0
    else
      assert_rc 0
      assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数（同じか多ければ上げる）"
      assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
      assert_eq "$(upload_meta_value 1 users)" "$n" "上げたメタデータ users"
    fi
  done
  # 前回のメタデータに users がない（メタデータが空・メタデータ自体がない）：比べないので、0 件でも上がる
  for mode in prev_nousers prev_nometadata; do
    CTX="前回に users なし（$mode）・今 0 件"
    reset_uploads
    reset_fake_logs
    make_db "$FAKE_DB" "手元版"
    set_user_count "$FAKE_DB" 0
    export FAKE_HEAD_MODE=$mode
    run_script backup
    assert_rc 0
    assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数（比べないので上げる）"
    assert_eq "$(upload_meta_value 1 users)" "0" "上げたメタデータ users"
  done
}

test_B13_empty_app_db_does_not_overwrite() {
  describe "B13: 印があり、DB がアプリの表（APP_TABLES の全部）だけの空の SQLite で、前回 users=3 なら、B12 により止まる（空の DB が良い版を押し流さない）"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  make_empty_app_db "$FAKE_DB"
  # 準備の確認：表は 9 つそろい（B4 の「表が欠けている」ではない）、integrity_check は ok、利用者は 0 件
  assert_has_all_tables "$FAKE_DB" "（準備）空の DB"
  assert_integrity_ok "$FAKE_DB" "（準備）空の DB"
  assert_eq "$(db_sql "$FAKE_DB" 'SELECT count(*) FROM users;')" "0" "（準備）利用者の数"
  export FAKE_HEAD_MODE=prev FAKE_PREV_USERS=3
  run_script backup
  assert_backup_refused
  assert_backup_failed_line
}

test_B14_disk_space_check() {
  describe "B14: 空き（df -Pk の Available）が DB の大きさ×1.2 に足りなければ、写さない・上げない（backup failed）。×1.2 以上あれば上がる"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  make_db "$FAKE_DB" "手元版"
  add_filler "$FAKE_DB"
  local size
  size="$(stat -c %s "$FAKE_DB")"
  if [ "$size" -lt 100000 ]; then
    fail "（テストの準備の失敗）DB が小さすぎて、境目を見られない: $size バイト"
    return 0
  fi
  local variant
  # low＝ほぼ空きなし／×1.1＝足りない（×1.0 の確かめなら通ってしまう）／×1.3＝足りる
  for variant in low x1.1 x1.3; do
    CTX="$variant（DB は $size バイト）"
    reset_uploads
    reset_fake_logs
    case "$variant" in
      low) export FAKE_DF_MODE=low ;;
      x1.1) export FAKE_DF_MODE=avail FAKE_DF_AVAIL_KB=$((size * 110 / 100 / 1024)) ;;
      x1.3) export FAKE_DF_MODE=avail FAKE_DF_AVAIL_KB=$((size * 130 / 100 / 1024)) ;;
    esac
    run_script backup
    if [ "$variant" = x1.3 ]; then
      assert_rc 0
      assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数（空きが足りる）"
      assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
    else
      assert_backup_refused
      assert_backup_failed_line
      assert_events UPLOAD 0
    fi
    # df は STATE_DIR に対して -Pk で呼ぶ（偽の df が約束外の呼び方を見つけたら run_script が FAIL にする）
    if [ ! -s "$FAKE_DIR/df.log" ]; then fail "df を呼んでいない（空きを確かめていない）"; fi
  done
}

test_B15_marker_removed_while_waiting() {
  describe "B15: backup が鍵待ちの間に印が消されたら、鍵を取ったあとで印を見直して、何も上げずに終わる（backup ok なし・aws を呼ばない）"
  new_ws
  need_script backup || return 0
  prep_backup
  # 別のプロセスが backup の鍵を持っている（走っている別の backup のつもり）
  start_lock_holder "$FAKE_STATE_DIR/.backup.lock"
  run_script_bg backup waiting
  local pid=$BG_PID rc=0
  wait_for_lock_waiter "$FAKE_STATE_DIR/.backup.lock" "$pid" || rc=$?
  if [ "$rc" -eq 2 ]; then
    fail "鍵が持たれているのに、待たずに終わった"
  else
    assert_waiting "$pid" "鍵を待っている間"
  fi
  # 待っている間に印が消される（4.4 の手作業：印を消して restore をやり直す）
  rm -f -- "$FAKE_STATE_DIR/.restore-done"
  stop_lock_holder
  finish_bg "$pid"
  if [ "$RC" -eq 124 ] || [ "$RC" -eq 137 ]; then
    fail "鍵が離れたのに終わらなかった（時間切れで止められた。終了コード $RC）"
  fi
  assert_eq "$(count_uploads)" "0" "S3 に上がったファイルの数（印が消えたので何も上げない）"
  assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数"
  assert_no_backup_ok
  assert_absent "$FAKE_STATE_DIR/.restore-done" "backup が印を作ってはいけない"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

test_B16_sqliterc_in_home() {
  describe "B16: 実行ユーザーの home に .sqliterc（.headers on・.mode box）があっても、B2 と同じ結果になる（sqlite3 の出力の形に影響されない。Docker でだけ動かす）"
  new_ws
  need_script backup || return 0
  prep_backup
  local t0 t1 rc=0
  # .sqliterc は script を動かすあいだだけ置く（テスト自身の sqlite3 の出力まで変わらないように）
  install_sqliterc || rc=$?
  if [ "$rc" -eq 1 ]; then skip "$SQLITERC_WHY。B16 は飛ばした"; return 0; fi
  if [ "$rc" -ne 0 ]; then fail "$SQLITERC_WHY"; return 0; fi
  t0="$(date -u +%s)"
  run_script backup
  t1="$(date -u +%s)"
  remove_sqliterc
  assert_rc 0
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  assert_uploaded_matches "$FAKE_DB"
  assert_upload_metadata 1 "$(db_sql "$FAKE_DB" 'SELECT count(*) FROM users;')" "$t0" "$t1"
  assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

# ---------------------------------------------------------------------------
# 7 節で足した場面：B18・B19（docs/scenarios-restore.md の 7.1・7.2）
# ---------------------------------------------------------------------------

test_B18_prev_users_too_many_digits() {
  describe "B18: 前回のメタデータの users が 16 桁以上の数字（20 桁など）なら、数として比べずに止まる（backup failed・上げない）。15 桁までは数字として比べる"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  local prev variant
  # 20 桁（bash の [ -lt ] が桁あふれでエラーになり、比べが黙って外れる形）・16 桁（15 桁の上限のすぐ外）は止まる
  for prev in 12345678901234567890 0000000000000002; do
    CTX="前回 users=$prev（${#prev} 桁）"
    reset_uploads
    reset_fake_logs
    make_db "$FAKE_DB" "手元版"
    export FAKE_HEAD_MODE=prev FAKE_PREV_USERS=$prev
    run_script backup
    assert_backup_refused
    assert_backup_failed_line
    assert_events UPLOAD 0
  done
  # 15 桁（上限ちょうど）は数字として扱う。先頭に 0 が付いていても 10 進数として比べ、今の DB（2 件）より多くなければ上がる
  for variant in 000000000000002 000000000000009; do
    CTX="前回 users=$variant（15 桁）"
    reset_uploads
    reset_fake_logs
    make_db "$FAKE_DB" "手元版"
    export FAKE_HEAD_MODE=prev FAKE_PREV_USERS=$variant
    run_script backup
    if [ "$variant" = 000000000000002 ]; then
      # 前回 2 件・今 2 件＝同じなので上げる
      assert_rc 0
      assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数（15 桁・同じ件数なので上げる）"
      assert_eq "$(count_in_file 'backup ok' "$RUN_LOG")" "1" "backup.log の「backup ok」の行数"
    else
      # 前回 9 件・今 2 件＝減っているので、数字として比べたうえで止まる（08・09 を 8 進数と読む誤りも、ここで見つかる）
      assert_backup_refused
      assert_backup_failed_line
      assert_events UPLOAD 0
    fi
  done
}

test_B19_lock_wait_expires() {
  describe "B19: COOKSHARE_LOCK_WAIT=1 で別のプロセスが鍵（.backup.lock）を持ったままなら、1 秒ほどで止まる（backup failed・上げない・DB を触らない）。backup ok なし"
  new_ws
  need_script backup || return 0
  prep_backup
  export COOKSHARE_LOCK_WAIT=1
  local sha_before t0 t1
  sha_before="$(sha_of "$FAKE_DB")"
  start_lock_holder "$FAKE_STATE_DIR/.backup.lock"
  t0="$(mono_ms)"
  run_script backup
  t1="$(mono_ms)"
  stop_lock_holder
  assert_rc 1
  assert_backup_refused
  assert_backup_failed_line
  assert_eq "$(total_aws_calls)" "0" "ロックを取れなかったのに aws が呼ばれた"
  assert_eq "$(sha_of "$FAKE_DB")" "$sha_before" "ロックを取れなかったのに DB が変わった"
  # 「DB を触らない」：-wal・-shm も作られていない（開いて写していない）
  assert_absent "$FAKE_DB-wal" "ロックを取れなかったのに -wal ができている"
  assert_absent "$FAKE_DB-shm" "ロックを取れなかったのに -shm ができている"
  assert_exists "$FAKE_STATE_DIR/.restore-done" "印が消えている"
  if [ $((t1 - t0)) -gt 20000 ]; then fail "COOKSHARE_LOCK_WAIT=1 なのに $((t1 - t0)) ミリ秒かかった"; fi
}

test_B17_upload_reason_in_failed_line() {
  describe "B17: アップロードが標準エラーに固有の一文を出して失敗したら、backup failed の行（1 行）にその一文が含まれる"
  new_ws
  need_script backup || return 0
  prep_backup
  local reason="REASON-B17-upload-4c1e8d" line
  export FAKE_UL_MODE=fail FAKE_ERR_LINE="$reason"
  run_script backup
  assert_rc_nonzero
  assert_eq "$(count_uploads)" "0" "失敗したのに S3 に上がっている"
  assert_no_backup_ok
  assert_backup_failed_line
  line="$(grep -F 'backup failed' "$RUN_LOG" | head -n 1 || true)"
  case "$line" in
    *"$reason"*) ;;
    *) fail "backup failed の行に、aws の失敗の理由（標準エラーの先頭 1 行）が入っていない: [$line]" ;;
  esac
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/backup-tmp" "backup-tmp/ に一時ファイルが残っている"
}

# ---------------------------------------------------------------------------
# 8 節（Sonnet の再々確認 2026-11-14 の積み残し・N-2）で足した場面：B20〜B24
# ---------------------------------------------------------------------------

test_B20_snapshot_at_before_vacuum() {
  describe "B20（8 節の N-2・T1）: メタデータ snapshot-at は VACUUM INTO を始める前の時刻（写したあとの時刻にすると、5.1・5.2 の「止めた時刻より新しい」が、止める前の写しでも通ってしまう）"
  new_ws
  need_script backup || return 0
  prep_backup
  install_fake_sqlite3
  export FAKE_SQLITE_MODE=vacuum_block
  run_script_bg backup b20
  local pid=$BG_PID start snap snap_s
  if ! wait_for_file "$FAKE_DIR/vacuum-started"; then
    fail "（準備）VACUUM INTO まで進まない"
    : > "$FAKE_DIR/vacuum-release"
    wait "$pid" 2>/dev/null || true
    return 0
  fi
  start="$(cat "$FAKE_DIR/vacuum-started")"
  # VACUUM を始めた秒が過ぎてから進める（写したあとに時刻を取る作りなら、snapshot-at が次の秒以降になる）
  local i=0
  while [ "$(date -u +%s)" -le "$start" ] && [ "$i" -lt 100 ]; do i=$((i + 1)); sleep 0.05; done
  : > "$FAKE_DIR/vacuum-release"
  finish_bg "$pid"
  RUN_OUT="$BG_OUT"
  RUN_ERR="$BG_ERR"
  assert_rc 0
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  snap="$(last_upload_meta_value snapshot-at)"
  snap_s="$(iso_to_epoch "$snap")"
  if [ -z "$snap_s" ]; then
    fail "snapshot-at を読めない: [$snap]"
  elif [ "$snap_s" -gt "$start" ]; then
    fail "snapshot-at（$snap＝$snap_s 秒）が、VACUUM INTO を始めた時刻（$start 秒）より後（写したあとの時刻になっている）"
  fi
}

test_B21_live_db_opened_readonly() {
  describe "B21（8 節の N-2・T2）: 本物の DB を開く sqlite3 の呼び出しは、すべて -readonly（偽の sqlite3 が、-readonly なしで本物の DB を開いたら落とす）"
  new_ws
  need_script backup || return 0
  prep_backup
  install_fake_sqlite3
  export FAKE_SQLITE_MODE=require_readonly_db
  run_script backup
  assert_rc 0
  assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
  # 「ない」の対：本物の DB を開く呼び出しが実際にあり（確かめと VACUUM INTO の 2 回以上）、すべて -readonly
  local n
  n="$(grep -c -F 'db-call' "$FAKE_DIR/sqlite3-db.log" || true)"
  if [ "${n:-0}" -lt 2 ]; then fail "（準備）本物の DB を開く呼び出しが ${n:-0} 回しか記録されていない"; fi
  assert_file_lacks "$FAKE_DIR/sqlite3-db.log" "readonly=0" "本物の DB を -readonly なしで開いた"
}

# 開いたままの接続があるまま、大きめの書き込みを WAL にだけ入れる（-wal が本体より大きくなる）
_write_wal_filler() { # DB
  sqlite3 -batch "$1" "PRAGMA wal_autocheckpoint=0; CREATE TABLE wal_filler(id INTEGER PRIMARY KEY, v TEXT); WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<12000) INSERT INTO wal_filler(v) SELECT hex(randomblob(40)) || x FROM c;" > /dev/null
}

test_B22_disk_space_counts_wal() {
  describe "B22（8 節の N-2・T3）: 空きの確かめは、DB 本体に -wal の大きさを足した量で見る（本体だけなら足りるが、-wal を足すと足りない空きでは止まる）。足りれば上がる"
  new_ws
  need_script backup || return 0
  prep_backup
  start_holder "$FAKE_DB"
  _write_wal_filler "$FAKE_DB"
  local db_size wal_size avail variant
  db_size="$(stat -c %s "$FAKE_DB")"
  wal_size="$(stat -c %s "$FAKE_DB-wal" 2>/dev/null || echo 0)"
  if [ "$wal_size" -le $((db_size * 2)) ]; then
    fail "（テストの準備の失敗）-wal（$wal_size バイト）が本体（$db_size バイト）より十分に大きくない"
    stop_holder
    return 0
  fi
  for variant in db_only_enough with_wal_enough; do
    CTX="$variant（本体 $db_size・-wal $wal_size バイト）"
    reset_uploads
    reset_fake_logs
    case "$variant" in
      # 本体×1.3 ぶんだけ空いている：本体だけ見る作りなら通ってしまう
      db_only_enough) avail=$((db_size * 13 / 10 / 1024 + 1)) ;;
      with_wal_enough) avail=$(((db_size + wal_size) * 13 / 10 / 1024 + 1)) ;;
    esac
    export FAKE_DF_MODE=avail FAKE_DF_AVAIL_KB=$avail
    if [ "$variant" = db_only_enough ] && [ $((avail * 1024 * 10)) -ge $(((db_size + wal_size) * 12)) ]; then
      fail "（テストの準備の失敗）空き ${avail} KB が、-wal を足した量の 1.2 倍以上ある"
    fi
    run_script backup
    if [ "$variant" = db_only_enough ]; then
      assert_backup_refused
      assert_backup_failed_line
      assert_events UPLOAD 0
    else
      assert_rc 0
      assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数（-wal を足しても空きが足りる）"
    fi
  done
  stop_holder
}

test_B23_prev_users_leading_zero_decimal() {
  describe "B23（8 節の N-2・T4）: 前回の users に先頭の 0 がある（010・008）とき、8 進数ではなく 10 進数として比べる（010 を 8 と読むと、9 件で通ってしまう）"
  new_ws
  need_script backup || return 0
  : > "$FAKE_STATE_DIR/.restore-done"
  local c prev now expect
  # 「前回 今 期待」の組
  for c in "010 9 refuse" "010 10 upload" "008 7 refuse" "008 8 upload"; do
    read -r prev now expect <<< "$c"
    CTX="前回 users=$prev・今 $now 件"
    reset_uploads
    reset_fake_logs
    make_db "$FAKE_DB" "手元版"
    set_user_count "$FAKE_DB" "$now"
    export FAKE_HEAD_MODE=prev FAKE_PREV_USERS=$prev
    run_script backup
    if [ "$expect" = refuse ]; then
      assert_backup_refused
      assert_backup_failed_line
    else
      assert_rc 0
      assert_eq "$(count_uploads)" "1" "S3 に上がったファイルの数"
    fi
  done
}

test_B24_stale_temp_files_removed() {
  describe "B24（8 節の N-2・T8）: 前回の強制終了で残った今回と同じ形の一時ファイル（backup.XXXXXX・その -journal・aws-stderr.<pid>）は、鍵を取ったあとに消える（成功しても、あとで失敗しても）。形のちがうファイルは消さない"
  new_ws
  need_script backup || return 0
  local variant f
  for variant in success upload_fails; do
    CTX="$variant"
    reset_uploads
    reset_fake_logs
    rm -rf -- "$FAKE_STATE_DIR/backup-tmp"
    prep_backup
    mkdir -p "$FAKE_STATE_DIR/backup-tmp"
    for f in backup.Ab12Cd backup.Zz99Yy-journal aws-stderr.4242 keep.me backup.db; do
      printf '古い残り物\n' > "$FAKE_STATE_DIR/backup-tmp/$f"
    done
    if [ "$variant" = upload_fails ]; then export FAKE_UL_MODE=fail; else export FAKE_UL_MODE=ok; fi
    run_script backup
    if [ "$variant" = success ]; then assert_rc 0; else assert_rc_nonzero; fi
    for f in backup.Ab12Cd backup.Zz99Yy-journal aws-stderr.4242; do
      assert_absent "$FAKE_STATE_DIR/backup-tmp/$f" "前回の残りの一時ファイルが消えていない"
    done
    for f in keep.me backup.db; do
      assert_exists "$FAKE_STATE_DIR/backup-tmp/$f" "形のちがうファイルまで消した"
    done
  done
}
