#!/usr/bin/env bash
# shellcheck disable=SC2034
# （CTX は lib.sh の fail が読む。ここから見ると「使われていない」ように見えるだけ）
# restore.sh（バックアップを S3 から戻す）のテスト。場面は docs/scenarios-restore.md の R1〜R34（R9c・R9d・R20〜R28 は 6 節、R2 の変更・R29〜R34 は 7 節で追加）。
# 1 つの場面＝1 つの関数 test_R<番号>_...。run.sh から source される（lib.sh が先に読まれている）。
# script 本体がまだなければ、どのテストも need_script で「script がない」として FAIL になる。

# ---------------------------------------------------------------------------
# この中だけで使う道具
# ---------------------------------------------------------------------------

# S3 に置く「正常なバックアップ」を作る（偽の aws がダウンロードで返すファイル）
prep_object() {
  make_db "$FAKE_OBJECT" "S3版"
}

# 戻しが「止まった」ときの共通の期待（DB の有無は見ない版）：失敗の終了コード・印なし・restore failed が 1 行・restore ok なし
assert_restore_failed() {
  assert_rc_nonzero
  assert_absent "$FAKE_STATE_DIR/.restore-done" "止まるときは印を作ってはいけない"
  assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "1" "restore.log の「restore failed」の行数（アラームが数える 1 行）"
  local shown
  shown="$(cat "$RUN_OUT" "$RUN_ERR" 2>/dev/null | grep -c -F 'restore failed' || true)"
  if [ "${shown:-0}" -lt 1 ]; then
    fail "「restore failed」の行が標準出力にも標準エラーにも出ていない"
  fi
  assert_eq "$(count_in_file 'restore ok' "$RUN_LOG")" "0" "止まったのに restore ok が書かれている"
}

# 止まったうえに、本物の DB の場所に何も置かれていない（ほとんどの「止まる」場面の期待）
assert_restore_stopped() {
  assert_restore_failed
  assert_no_db
}

# 「空の DB で始める」（最初のデプロイ）の共通の期待（R2・6 節で変更）：0 バイトの DB を置き、印を作って終わる
assert_empty_start() {
  assert_rc 0
  assert_exists "$FAKE_STATE_DIR/.restore-done" "印を作って終わる"
  # サーバーの unit は DB のファイルがあるときだけ起動する。サーバーが表を作るので、中身は 0 バイト
  assert_exists "$FAKE_DB" "0 バイトの DB を置く"
  if [ -e "$FAKE_DB" ]; then
    assert_eq "$(stat -c %s "$FAKE_DB")" "0" "置いた DB の大きさ（0 バイト）"
    assert_eq "$(stat -c %U "$FAKE_DB")" "$COOKSHARE_SERVICE_USER" "0 バイトの DB の持ち主"
    assert_eq "$(stat -c %a "$FAKE_DB")" "600" "0 バイトの DB の権限"
  fi
  assert_absent "$FAKE_DB-wal" "-wal がある"
  assert_absent "$FAKE_DB-shm" "-shm がある"
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "最後に pending が消えている"
  # empty start の前に、バケットのバージョン管理を確かめる
  if [ "$(count_events VERSIONING)" -lt 1 ]; then fail "get-bucket-versioning を呼んでいない"; fi
  # 7 節で変更：empty start でも JWT_SECRET を回す（前の環境の鍵が SSM に残っていても、前のアクセストークンが使えないように）。
  # put-parameter がちょうど 1 回で、印より前（assert_put_once_before_marker）。値はログ・出力・引数に出ない
  assert_put_once_before_marker
  assert_secret_not_leaked
  assert_events DOWNLOAD 0
  assert_file_has "$RUN_LOG" "restore ok (empty start)" "restore.log に「restore ok (empty start)」"
  assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "0" "restore failed が書かれている"
}

# 新しい JWT_SECRET の値が、restore.log・標準出力・標準エラー・aws の引数のどこにも出ていない（R15・R2）
assert_secret_not_leaked() {
  local secret
  secret="$(last_secret)"
  if [ -z "$secret" ]; then
    fail "偽の aws が受け取った鍵の値が空（file:// で渡されていない）"
    return 0
  fi
  if [ "${#secret}" -lt 16 ]; then
    fail "鍵が短すぎる（${#secret} 文字。漏れの検査が意味をなさない）"
    return 0
  fi
  assert_file_lacks "$RUN_LOG" "$secret" "秘密が restore.log に出ている"
  assert_file_lacks "$RUN_OUT" "$secret" "秘密が標準出力に出ている"
  assert_file_lacks "$RUN_ERR" "$secret" "秘密が標準エラーに出ている"
  assert_file_lacks "$FAKE_DIR/calls.log" "$secret" "秘密が aws の引数に出ている"
}

# 正常に戻せたときの共通の期待。第 1 引数＝本物の DB のパス
assert_restore_success() {
  local db=$1
  assert_rc 0
  assert_exists "$db" "DB が本物の場所に置かれている"
  [ -e "$db" ] || return 0
  assert_integrity_ok "$db" "戻した DB"
  assert_has_all_tables "$db" "戻した DB"
  # 中身がバックアップと同じ（refresh_tokens の revoked 以外）
  assert_same_content "$FAKE_OBJECT" "$db" "戻した DB の中身がバックアップとちがう"
  assert_eq "$(db_sql "$db" "SELECT group_concat(title) FROM (SELECT title FROM recipes ORDER BY id);")" \
    "$(db_sql "$FAKE_OBJECT" "SELECT group_concat(title) FROM (SELECT title FROM recipes ORDER BY id);")" "レシピの題名"
  # 持ち主・権限
  assert_eq "$(stat -c %U "$db")" "$COOKSHARE_SERVICE_USER" "DB の持ち主（サーバーのユーザー）"
  assert_eq "$(stat -c %a "$db")" "600" "DB の権限"
  # 古い -wal・-shm が残らない
  assert_absent "$db-wal" "-wal が残っている"
  assert_absent "$db-shm" "-shm が残っている"
  # 全員ログアウト（行は消さず revoked = 1）
  assert_all_revoked "$db" "$(db_sql "$FAKE_OBJECT" 'SELECT count(*) FROM refresh_tokens;')"
  # 印・ログ
  assert_exists "$FAKE_STATE_DIR/.restore-done" "最後に印ができている"
  # 成功したあとは pending が消えている（印のあとに消す。残ると 4.4 で印だけを消したとき「途中の跡」と誤認される）
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "成功したのに pending が残っている"
  assert_eq "$(count_in_file 'restore ok' "$RUN_LOG")" "1" "restore.log の「restore ok」の行数"
  assert_file_lacks "$RUN_LOG" "(empty start)" "ふつうの成功なのに empty start と書かれている"
  assert_file_lacks "$RUN_LOG" "restore failed" "成功なのに restore failed が書かれている"
  assert_file_has "$RUN_OUT" "restore ok" "標準出力にも同じ行（restore ok）が出る"
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/restore-tmp" "restore-tmp/ に一時ファイルが残っている"
}

# 周回のあいだに、印・pending・本物の DB（と -wal・-shm）を片づけて「何もない状態」に戻す
reset_restore_state() {
  rm -f -- "$FAKE_STATE_DIR/.restore-done" "$FAKE_STATE_DIR/.restore-pending" "$FAKE_DB" "$FAKE_DB-wal" "$FAKE_DB-shm"
}

# 鍵の作り直しの記録の検査：回数・印がまだなかったこと・ファイルの権限と後始末
assert_put_once_before_marker() {
  assert_events PUT 1
  assert_eq "$(sed 's/ db=.*//' "$FAKE_DIR/put-state.log")" "marker=0" "put-parameter を呼んだ時点で印はまだないはず（印は最後）"
  assert_eq "$(tr '\n' ' ' < "$FAKE_DIR/secret-modes.log" | sed 's/ $//')" "600" "鍵を渡すファイルの権限"
  local p
  while IFS= read -r p; do
    [ -n "$p" ] && assert_absent "$p" "使い終わった鍵のファイルが残っている"
  done < "$FAKE_DIR/secret-paths.log"
}

# ---------------------------------------------------------------------------
# R1 〜 R3
# ---------------------------------------------------------------------------

test_R1_marker_exists() {
  describe "R1: 印（.restore-done）があれば何もしない（aws を 1 回も呼ばず、DB も印も変わらず、終了コード 0）"
  new_ws
  need_script restore || return 0
  local case_name
  for case_name in with_db without_db; do
    CTX="$case_name"
    # 印があるあいだは、S3 に良い版があっても触らない
    : > "$FAKE_DIR/calls.log"
    : > "$FAKE_DIR/events.log"
    prep_object
    : > "$FAKE_STATE_DIR/.restore-done"
    if [ "$case_name" = with_db ]; then
      make_db "$FAKE_DB" "手元版"
    fi
    local before_sha="" before_marker after_marker
    if [ "$case_name" = with_db ]; then before_sha="$(sha_of "$FAKE_DB")"; fi
    before_marker="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
    run_script restore
    assert_rc 0
    assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数"
    after_marker="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
    assert_eq "$after_marker" "$before_marker" "印が変わった"
    if [ "$case_name" = with_db ]; then
      assert_eq "$(sha_of "$FAKE_DB")" "$before_sha" "DB が変わった"
    else
      assert_absent "$FAKE_DB" "印があるのに DB が作られた"
    fi
    assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "0" "restore failed が書かれている"
    # 次の周回のために DB と印を片づける
    rm -f -- "$FAKE_DB" "$FAKE_STATE_DIR/.restore-done"
  done
}

test_R2_first_deploy_empty_start() {
  describe "R2（7 節で変更）: 印も DB もなく版が 1 つもない（最初のデプロイ）なら、バージョン管理が Enabled のとき 0 バイトの DB（持ち主・0600）を置いて印を作って終わる。JWT_SECRET も作り直す（put-parameter がちょうど 1 回・印より前・値は出ない）。pending は最後に消える"
  new_ws
  need_script restore || return 0
  export FAKE_LIST_MODE=none_empty
  prep_object
  run_script restore
  assert_empty_start
  assert_events LIST 1
  # 地域の既定（ap-southeast-2）がそのまま aws に渡る
  assert_eq "$(sort -u "$FAKE_DIR/regions.log" | tr '\n' ' ' | sed 's/ $//')" "region=ap-southeast-2" "aws に渡った AWS_DEFAULT_REGION（既定）"
}

test_R3_restore_normal() {
  describe "R3: 正常な版があれば、DB を本物の場所に置き、全員ログアウト・鍵の作り直し(ちょうど1回)・最後に印・restore ok"
  new_ws
  need_script restore || return 0
  prep_object
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_events DOWNLOAD 1
  assert_put_once_before_marker
}

test_R3b_custom_settings() {
  describe "R3b: 環境変数（キー・DB の場所・SSM の名前・地域）を変えても、その通りに動く"
  new_ws
  need_script restore || return 0
  mkdir -p "$T/dbdir"
  export COOKSHARE_BACKUP_KEY="custom/dir/my.db"
  export COOKSHARE_DB="$T/dbdir/app.db"
  export FAKE_DB="$T/dbdir/app.db"
  export COOKSHARE_SECRET_PARAM="/custom/secret-name"
  export AWS_DEFAULT_REGION="ap-southeast-4"
  prep_object
  run_script restore
  assert_restore_success "$T/dbdir/app.db"
  assert_absent "$FAKE_STATE_DIR/cookshare.db" "COOKSHARE_DB を変えたのに既定の場所にも DB がある"
  assert_events PUT 1
  assert_eq "$(sort -u "$FAKE_DIR/regions.log" | tr '\n' ' ' | sed 's/ $//')" "region=ap-southeast-4" "aws に渡った AWS_DEFAULT_REGION"
}

# ---------------------------------------------------------------------------
# R4: 一覧が失敗する（「ない」と「読めない」を混ぜない）
# ---------------------------------------------------------------------------

_r4() { # モード
  new_ws
  need_script restore || return 0
  export FAKE_LIST_MODE=$1
  prep_object
  run_script restore
  assert_restore_stopped
  assert_events DOWNLOAD 0
  assert_events PUT 0
  assert_file_lacks "$RUN_LOG" "empty start" "読めないのに「空の DB で始める」と書かれている"
}

test_R4a_list_denied() {
  describe "R4a: 一覧が権限エラーで失敗したら止まる（印なし・DB なし・restore failed。空の DB で始めない）"
  _r4 fail_denied
}

test_R4b_list_nosuchbucket() {
  describe "R4b: 一覧が NoSuchBucket（バケット名の間違い）で失敗したら止まる（空の DB で始めない）"
  _r4 fail_nosuchbucket
}

test_R4c_list_network() {
  describe "R4c: 一覧が通信エラーで失敗したら止まる（空の DB で始めない）"
  _r4 fail_network
}

# ---------------------------------------------------------------------------
# R5: 削除マーカーが最新
# ---------------------------------------------------------------------------

test_R5_latest_is_delete_marker() {
  describe "R5: 版や削除マーカーはあるのに今の版がない（削除マーカーが最新）なら止まる。理由に「4.4」の手順が出る"
  new_ws
  need_script restore || return 0
  local mode
  for mode in marker_latest marker_only marker_latest_other_version; do
    CTX="$mode"
    : > "$FAKE_DIR/events.log"
    export FAKE_LIST_MODE=$mode
    prep_object
    run_script restore
    assert_restore_stopped
    assert_file_has "$RUN_LOG" "4.4" "理由の文に「4.4」の手順が出ていない"
    assert_events DOWNLOAD 0
    assert_events PUT 0
    assert_file_lacks "$RUN_LOG" "empty start" "消されたのに「空の DB で始める」と書かれている"
  done
}

# ---------------------------------------------------------------------------
# R6 〜 R8: 取ってきたものが使えない
# ---------------------------------------------------------------------------

test_R6_download_fails() {
  describe "R6: ダウンロードが途中で失敗したら止まる（本物の場所に何も置かず、印なし、一時ファイルが残らない）"
  new_ws
  need_script restore || return 0
  export FAKE_DL_MODE=fail
  prep_object
  run_script restore
  assert_restore_stopped
  assert_events DOWNLOAD 1
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/restore-tmp" "restore-tmp/ に一時ファイルが残っている"
}

test_R7a_not_sqlite() {
  describe "R7a: 取ってきたファイルが SQLite ではない（文字化け・途中で切れている・空）なら止まる（本物の場所に置かない）"
  new_ws
  need_script restore || return 0
  local variant
  for variant in garbage_text truncated zero_bytes random_binary; do
    CTX="$variant"
    : > "$FAKE_DIR/events.log"
    case "$variant" in
      garbage_text) printf 'これは SQLite のファイルではありません。文字化け \xff\xfe\xfd\n' > "$FAKE_OBJECT" ;;
      truncated) make_truncated_db "$FAKE_OBJECT" ;;
      zero_bytes) : > "$FAKE_OBJECT" ;;
      random_binary) head -c 5000 /dev/urandom > "$FAKE_OBJECT" ;;
    esac
    run_script restore
    assert_restore_stopped
    assert_dir_empty_or_absent "$FAKE_STATE_DIR/restore-tmp" "restore-tmp/ に一時ファイルが残っている"
    rm -f -- "$FAKE_OBJECT"
  done
}

test_R7b_integrity_not_ok() {
  describe "R7b: integrity_check が ok でない（壊れた）DB なら止まる（本物の場所に置かない）"
  new_ws
  need_script restore || return 0
  make_corrupt_db "$FAKE_OBJECT"
  run_script restore
  assert_restore_stopped
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/restore-tmp" "restore-tmp/ に一時ファイルが残っている"
}

test_R8_tables_missing() {
  describe "R8: integrity_check は ok でも、アプリの表が欠けている（空の SQLite・表が 1 つ足りない）なら止まる"
  new_ws
  need_script restore || return 0
  local variant t
  for variant in empty_sqlite "${APP_TABLES[@]}"; do
    CTX="$variant"
    rm -f -- "$FAKE_OBJECT"
    if [ "$variant" = empty_sqlite ]; then
      make_empty_sqlite "$FAKE_OBJECT"
    else
      make_db_without_table "$FAKE_OBJECT" "$variant"
    fi
    # 準備の確認：integrity_check 自体は ok であること（表の欠けだけが理由になる）
    t="$(integrity_of "$FAKE_OBJECT")"
    if [ "$t" != "ok" ]; then fail "（テストの準備の失敗）integrity_check が ok でない: $t"; fi
    : > "$FAKE_DIR/events.log"
    run_script restore
    assert_restore_stopped
  done
}

# ---------------------------------------------------------------------------
# R9 〜 R12: 途中で止まった跡・失敗・強制終了
# ---------------------------------------------------------------------------

# 「DB はあるが印がない」状態を作る（名前の付けかえのあと、印の前に止まった跡）。ここのレシピは「手元版」
# 6 節：restore は DB を置く前に .restore-pending を作る。それが残っている＝「自分が置いた途中のもの」の目印
_prep_half_done() {
  prep_object
  make_db "$FAKE_DB" "手元版"
  : > "$FAKE_STATE_DIR/.restore-pending"
}

test_R9_marker_missing_db_exists() {
  describe "R9: 印なし・DB あり・pending あり（途中で止まった跡）なら、ダウンロードせず、トークン無効化と鍵の作り直しをやり直して印を作る（レシピは変わらない・pending は最後に消える）"
  new_ws
  need_script restore || return 0
  _prep_half_done
  cp -- "$FAKE_DB" "$T/before.db"
  run_script restore
  assert_rc 0
  assert_events DOWNLOAD 0
  assert_put_once_before_marker
  assert_exists "$FAKE_STATE_DIR/.restore-done" "印を作る"
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "成功したあと pending が残っている"
  assert_same_content "$T/before.db" "$FAKE_DB" "DB の中身（レシピなど）が変わった"
  assert_eq "$(db_sql "$FAKE_DB" 'SELECT group_concat(title) FROM (SELECT title FROM recipes ORDER BY id);')" "カレー-手元版,味噌汁-手元版" "レシピが S3 の版に置き換わってはいけない"
  assert_all_revoked "$FAKE_DB" 3
  assert_integrity_ok "$FAKE_DB" "DB"
  assert_eq "$(count_in_file 'restore ok' "$RUN_LOG")" "1" "restore.log の「restore ok」の行数"
  assert_file_lacks "$RUN_LOG" "restore failed" "restore failed が書かれている"
}

test_R9b_killed_at_put_then_rerun() {
  describe "R9b: 鍵の作り直しの直前に強制終了されても（DB だけ置かれた跡）、次の起動で R9 のとおりやり直せる"
  new_ws
  need_script restore || return 0
  prep_object
  export FAKE_KILL_AT=put
  run_script restore
  CTX="1回目（強制終了）"
  assert_rc_nonzero_killed
  assert_absent "$FAKE_STATE_DIR/.restore-done" "強制終了されたのに印がある"
  assert_exists "$FAKE_DB" "（名前の付けかえのあとなので）DB は置かれているはず"
  # 印の前に止まったので、pending が残っている（次の起動が「自分が置いた途中のもの」と分かる目印）
  assert_exists "$FAKE_STATE_DIR/.restore-pending" "put-parameter の中で強制終了されたのに pending がない"
  CTX="2回目"
  unset FAKE_KILL_AT
  : > "$FAKE_DIR/events.log"
  : > "$FAKE_DIR/put-state.log"
  : > "$FAKE_DIR/secret-paths.log"
  : > "$FAKE_DIR/secret-modes.log"
  run_script restore
  assert_rc 0
  assert_events DOWNLOAD 0
  assert_put_once_before_marker
  assert_exists "$FAKE_STATE_DIR/.restore-done" "印を作る"
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "やり直しが終わったあと pending が残っている"
  assert_integrity_ok "$FAKE_DB" "DB"
  assert_all_revoked "$FAKE_DB" 3
}

# kill で止められたこと（シグナルの終了コード）を確かめる
assert_rc_nonzero_killed() {
  if [ "$RC" -eq 0 ]; then
    fail "強制終了のはずが終了コード 0（偽の aws が script を止められなかった）"
  fi
}

test_R10_rerun_after_half_done() {
  describe "R10: R9 を 2 回続けて動かしても害がない（2 回目は印があるので aws を呼ばず、DB も印も変わらない）"
  new_ws
  need_script restore || return 0
  _prep_half_done
  CTX="1回目"
  run_script restore
  assert_rc 0
  assert_exists "$FAKE_STATE_DIR/.restore-done" "1 回目で印ができる"
  local sha1 marker1 calls1
  sha1="$(sha_of "$FAKE_DB")"
  marker1="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
  calls1="$(total_aws_calls)"
  CTX="2回目"
  run_script restore
  assert_rc 0
  assert_eq "$(total_aws_calls)" "$calls1" "2 回目で aws が呼ばれた"
  assert_eq "$(sha_of "$FAKE_DB")" "$sha1" "2 回目で DB が変わった"
  assert_eq "$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")" "$marker1" "2 回目で印が変わった"
  assert_events PUT 1
  assert_all_revoked "$FAKE_DB" 3
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "pending が残っている（1 回目で消えているはず）"
}

test_R11_put_parameter_fails() {
  describe "R11: 鍵の作り直し(put-parameter)が失敗したら止まる。印は作らない（古い鍵のままサーバーが起動しない）・restore failed"
  new_ws
  need_script restore || return 0
  export FAKE_PUT_MODE=fail
  prep_object
  run_script restore
  assert_rc_nonzero
  assert_absent "$FAKE_STATE_DIR/.restore-done" "put-parameter が失敗したのに印がある"
  assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "1" "restore.log の「restore failed」の行数"
  assert_eq "$(count_in_file 'restore ok' "$RUN_LOG")" "0" "失敗したのに restore ok が書かれている"
  if [ "$(count_events PUT)" -lt 1 ]; then fail "put-parameter が呼ばれていない"; fi
  # 失敗しても、鍵を渡したファイルは残さない
  local p
  while IFS= read -r p; do
    [ -n "$p" ] && assert_absent "$p" "失敗したあとも鍵のファイルが残っている"
  done < "$FAKE_DIR/secret-paths.log"
}

test_R12_killed_before_rename() {
  describe "R12: ダウンロード直後（名前の付けかえの前）に強制終了されても、本物の場所は空・印なし。次の起動で R3 と同じ結果になる"
  new_ws
  need_script restore || return 0
  prep_object
  export FAKE_KILL_AT=download
  run_script restore
  CTX="1回目（強制終了）"
  assert_rc_nonzero_killed
  assert_no_db
  assert_absent "$FAKE_STATE_DIR/.restore-done" "強制終了されたのに印がある"
  assert_events PUT 0
  # 次の起動（強制終了の跡の restore-tmp/ が残っていても最初からやり直せる）
  CTX="2回目"
  unset FAKE_KILL_AT
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_events PUT 1
  assert_put_once_before_marker
}

# ---------------------------------------------------------------------------
# R13, R14: 古い残り物
# ---------------------------------------------------------------------------

test_R13_stale_restore_tmp() {
  describe "R13: 前回の失敗で restore-tmp/ に古いファイルが残っていても、掃除してからやり直す（古い中身が本物にならない）"
  new_ws
  need_script restore || return 0
  prep_object
  mkdir -p "$FAKE_STATE_DIR/restore-tmp"
  # 古い DB（レシピの題名がちがう）と、それらしい名前の残り物
  local f
  for f in cookshare.db restore.db download.db cookshare.db.tmp; do
    make_db "$FAKE_STATE_DIR/restore-tmp/$f" "古い残り"
  done
  printf 'STALE' > "$FAKE_STATE_DIR/restore-tmp/cookshare.db-wal"
  printf 'STALE' > "$FAKE_STATE_DIR/restore-tmp/restore.db-wal"
  printf 'STALE' > "$FAKE_STATE_DIR/restore-tmp/restore.db-shm"
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_eq "$(db_sql "$FAKE_DB" "SELECT count(*) FROM recipes WHERE title LIKE '%古い残り%';")" "0" "古い残りの中身が本物の DB に入った"
  assert_events PUT 1
}

test_R14_stale_wal_shm() {
  describe "R14: 本物の場所に古い -wal・-shm だけが残っていても(DB はない)、消してから置く（古い WAL が新しい DB に混ざらない）"
  new_ws
  need_script restore || return 0
  prep_object
  # 本物そっくりの古い -wal を作る：別の DB を WAL にして書き込み、-wal・-shm をコピーしてくる（DB 本体はコピーしない）
  mkdir -p "$T/old"
  make_db "$T/old/old.db" "古いWAL版"
  start_holder "$T/old/old.db"
  write_wal_only_row "$T/old/old.db" "WAL-OLD-RECIPE"
  cp -- "$T/old/old.db-wal" "$FAKE_DB-wal"
  cp -- "$T/old/old.db-shm" "$FAKE_DB-shm"
  stop_holder
  assert_exists "$FAKE_DB-wal" "（準備）古い -wal"
  assert_absent "$FAKE_DB" "（準備）DB はない"
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_eq "$(db_sql "$FAKE_DB" "SELECT count(*) FROM recipes WHERE title = 'WAL-OLD-RECIPE';")" "0" "古い WAL の中身が新しい DB に混ざった"
  assert_events PUT 1
}

# ---------------------------------------------------------------------------
# R15: 秘密を出さない
# ---------------------------------------------------------------------------

test_R15_secret_not_leaked() {
  describe "R15: 新しい JWT_SECRET の値が、restore.log・標準出力・標準エラー・aws の引数のどこにも出ない"
  new_ws
  need_script restore || return 0
  prep_object
  run_script restore
  assert_rc 0
  local secret
  secret="$(last_secret)"
  if [ -z "$secret" ]; then
    fail "偽の aws が受け取った鍵の値が空（file:// で渡されていない）"
    return 0
  fi
  if [ "${#secret}" -lt 16 ]; then
    fail "鍵が短すぎる（${#secret} 文字。漏れの検査が意味をなさない。16 文字以上にする）"
    return 0
  fi
  assert_file_lacks "$RUN_LOG" "$secret" "秘密が restore.log に出ている"
  assert_file_lacks "$RUN_OUT" "$secret" "秘密が標準出力に出ている"
  assert_file_lacks "$RUN_ERR" "$secret" "秘密が標準エラーに出ている"
  assert_file_lacks "$FAKE_DIR/calls.log" "$secret" "秘密が aws の引数に出ている"
  # 鍵が毎回ちがう（固定の値を入れていない）ことも、2 回戻して見る
  local first=$secret
  rm -f -- "$FAKE_STATE_DIR/.restore-done" "$FAKE_DB"
  run_script restore
  assert_rc 0
  assert_events PUT 2
  if [ "$(last_secret)" = "$first" ]; then
    fail "2 回目の鍵が 1 回目と同じ（固定の値を入れている）"
  fi
}

# ---------------------------------------------------------------------------
# R16, R17: 前提が足りない
# ---------------------------------------------------------------------------

test_R16_missing_settings() {
  describe "R16: 必要な設定（バケット名）の環境変数がない・空なら、何もせずに止まる（aws を呼ばない・restore failed）"
  new_ws
  need_script restore || return 0
  local variant
  for variant in unset empty; do
    CTX="$variant"
    : > "$FAKE_DIR/calls.log"
    : > "$FAKE_DIR/events.log"
    if [ "$variant" = unset ]; then
      unset COOKSHARE_BACKUP_BUCKET
    else
      export COOKSHARE_BACKUP_BUCKET=""
    fi
    prep_object
    run_script restore
    assert_restore_stopped
    assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数"
  done
}

test_R17_no_sqlite3() {
  describe "R17: sqlite3 コマンドがなければ止まる（restore failed。黙って空の DB で始めない）"
  new_ws
  need_script restore || return 0
  build_nosql_path
  RUN_PATH="$T/bin:$NOSQL_DIR"
  if PATH="$RUN_PATH" command -v sqlite3 >/dev/null 2>&1; then
    fail "（テストの準備の失敗）sqlite3 を PATH から外せていない"
    return 0
  fi
  local mode
  # 版が 1 つもない（本来なら空の DB で始める場面）でも、正常な版がある場面でも止まる
  for mode in none_empty none_braces ok; do
    CTX="$mode"
    : > "$FAKE_DIR/events.log"
    export FAKE_LIST_MODE=$mode
    prep_object
    run_script restore
    assert_restore_stopped
    assert_file_lacks "$RUN_LOG" "empty start" "sqlite3 がないのに「空の DB で始める」と書かれている"
  done
}

# ---------------------------------------------------------------------------
# R18, R19: 版の一覧の読み方
# ---------------------------------------------------------------------------

test_R18_prefix_only_other_key() {
  describe "R18: 接頭辞が同じだけの別のキー(backups/cookshare.db.old)しかなければ、自分のキーの版は無いので R2 と同じ（最初のデプロイ）"
  new_ws
  need_script restore || return 0
  local mode
  for mode in other_key_versions other_key_markers; do
    CTX="$mode"
    # 前の周回の 0 バイトの DB・印を片づける（残すと「印なし・DB あり・pending なし」＝R9c の止まる場面になってしまう）
    reset_restore_state
    reset_fake_logs
    export FAKE_LIST_MODE=$mode
    prep_object
    run_script restore
    assert_empty_start
  done
  # 別のキーが混ざっていても、自分のキーの正常な版を使う
  CTX="ok_with_other_keys"
  reset_restore_state
  reset_fake_logs
  export FAKE_LIST_MODE=ok_with_other_keys
  prep_object
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_events DOWNLOAD 1
}

test_R19_list_output_shapes() {
  describe "R19: 一覧の返事が空の出力・{}・空の配列なら R2 と同じ。壊れた JSON は「ない」と混ぜずに止まる"
  new_ws
  need_script restore || return 0
  local mode
  for mode in none_empty none_braces none_empty_lists; do
    CTX="$mode"
    reset_restore_state
    reset_fake_logs
    export FAKE_LIST_MODE=$mode
    prep_object
    run_script restore
    assert_empty_start
  done
  for mode in broken_json broken_text; do
    CTX="$mode"
    reset_restore_state
    reset_fake_logs
    export FAKE_LIST_MODE=$mode
    prep_object
    run_script restore
    assert_restore_stopped
    assert_file_lacks "$RUN_LOG" "empty start" "読めない返事を「ない」として空の DB で始めた"
    assert_events DOWNLOAD 0
    assert_events PUT 0
  done
}

# ---------------------------------------------------------------------------
# 6 節で足した場面：R9c・R9d・R20〜R28（docs/scenarios-restore.md の 6.1〜6.4）
# ---------------------------------------------------------------------------

test_R9c_db_without_pending() {
  describe "R9c: 印なし・DB あり・pending なしなら、止まる（自分が置いたものではない）。aws を呼ばず、DB と -wal は変わらず、理由に「退避」が出る"
  new_ws
  need_script restore || return 0
  prep_object
  # 手作業（4.4）で同じ状態を作ったつもり：サーバーが開いている WAL の DB（-wal に、まだ本体に入っていない行がある）
  make_db "$FAKE_DB" "手元版"
  start_holder "$FAKE_DB"
  write_wal_only_row "$FAKE_DB" "WAL-MANUAL-RECIPE"
  local sha_db sha_wal
  sha_db="$(sha_of "$FAKE_DB")"
  sha_wal="$(sha_of "$FAKE_DB-wal")"
  run_script restore
  assert_restore_failed
  assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数（止まるときは S3 にも SSM にも触らない）"
  assert_eq "$(sha_of "$FAKE_DB")" "$sha_db" "DB が変わった"
  assert_eq "$(sha_of "$FAKE_DB-wal")" "$sha_wal" "-wal が変わった"
  # 止まったあとに pending を残すと、次の起動で「途中の跡」と誤認して、手元の DB を「戻した」ことにしてしまう
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "止まったあとに pending ができている"
  assert_file_lacks "$RUN_LOG" "restore ok" "止まったのに restore ok が書かれている"
  # 理由の文に、4.4 の手順（DB と -wal・-shm を退避してから）が出る
  assert_file_has "$RUN_LOG" "退避" "理由の文に「退避」（4.4 の手順）が出ていない"
  stop_holder
}

test_R9d_pending_with_broken_db() {
  describe "R9d: 印なし・DB あり（0 バイト・壊れ・途中で切れ）・pending ありなら、自分が置いた途中のものなので捨てて、ダウンロードからやり直す（R3 と同じ結果・pending は最後に消える）"
  new_ws
  need_script restore || return 0
  local variant
  for variant in zero_bytes corrupt truncated; do
    CTX="$variant"
    reset_restore_state
    reset_fake_logs
    prep_object
    case "$variant" in
      zero_bytes) : > "$FAKE_DB" ;;
      corrupt) make_corrupt_db "$FAKE_DB" ;;
      truncated) make_truncated_db "$FAKE_DB" ;;
    esac
    : > "$FAKE_STATE_DIR/.restore-pending"
    run_script restore
    assert_restore_success "$FAKE_DB"
    assert_events DOWNLOAD 1
    assert_put_once_before_marker
  done
}

test_R20_bucket_versioning_checked() {
  describe "R20: empty start の前の get-bucket-versioning が {}・空・Suspended・失敗なら止まる（DB も印も作らない）。Enabled のときだけ R2 になる"
  new_ws
  need_script restore || return 0
  local mode
  for mode in braces empty suspended fail; do
    CTX="$mode"
    reset_restore_state
    reset_fake_logs
    export FAKE_LIST_MODE=none_empty FAKE_VERSIONING=$mode
    prep_object
    run_script restore
    assert_restore_stopped
    if [ "$(count_events VERSIONING)" -lt 1 ]; then fail "get-bucket-versioning を呼んでいない"; fi
    assert_events DOWNLOAD 0
    assert_events PUT 0
    assert_file_lacks "$RUN_LOG" "empty start" "バージョン管理を確かめられないのに「空の DB で始める」と書かれている"
  done
  CTX="enabled"
  reset_restore_state
  reset_fake_logs
  export FAKE_LIST_MODE=none_empty FAKE_VERSIONING=enabled
  prep_object
  run_script restore
  assert_empty_start
  # 確かめるのは empty start の前だけ：版が 1 つでもあれば、バージョン管理の状態によらず戻せる
  CTX="版があるときは確かめない"
  reset_restore_state
  reset_fake_logs
  export FAKE_LIST_MODE=ok FAKE_VERSIONING=suspended
  prep_object
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_put_once_before_marker
}

test_R21_waits_for_lock() {
  describe "R21: 別のプロセスが鍵（.backup.lock・.restore.lock）を持っている間は、restore は待つ（aws を呼ばず・DB を置かない）。鍵が離れたら進んで R3 と同じ結果になる"
  new_ws
  need_script restore || return 0
  local lockname pid rc
  for lockname in .backup.lock .restore.lock; do
    CTX="持たれている鍵: $lockname"
    reset_restore_state
    reset_fake_logs
    prep_object
    start_lock_holder "$FAKE_STATE_DIR/$lockname"
    run_script_bg restore waiting
    pid=$BG_PID
    rc=0
    wait_for_lock_waiter "$FAKE_STATE_DIR/$lockname" "$pid" || rc=$?
    if [ "$rc" -eq 2 ]; then
      fail "鍵が持たれているのに、待たずに終わった"
    else
      # 鍵を持たれている間：プロセスは生きていて、aws を呼ばず、DB も印もない
      assert_waiting "$pid" "鍵を持たれている間"
      assert_eq "$(total_aws_calls)" "0" "待っている間に呼ばれた aws の回数"
      assert_no_db
      assert_absent "$FAKE_STATE_DIR/.restore-done" "待っている間に印ができている"
    fi
    # 鍵を離す → 進む
    stop_lock_holder
    finish_bg "$pid"
    assert_restore_success "$FAKE_DB"
    assert_put_once_before_marker
  done
}

test_R22_state_dir_created() {
  describe "R22: STATE_DIR がまだなければ restore が作る（持ち主が COOKSHARE_SERVICE_USER・0755）。R2 または R3 の結果になる"
  new_ws
  need_script restore || return 0
  local variant sd n=0
  for variant in none_empty ok; do
    n=$((n + 1))
    CTX="$variant"
    sd="$T/newstate$n"
    export COOKSHARE_STATE_DIR="$sd" FAKE_STATE_DIR="$sd" FAKE_DB="$sd/cookshare.db"
    export FAKE_LIST_MODE=$variant
    reset_fake_logs
    prep_object
    assert_absent "$sd" "（テストの準備）STATE_DIR がもうある"
    run_script restore
    if [ "$variant" = none_empty ]; then
      assert_empty_start
    else
      assert_restore_success "$FAKE_DB"
      assert_put_once_before_marker
    fi
    assert_exists "$sd" "STATE_DIR が作られていない"
    if [ -d "$sd" ]; then
      assert_eq "$(stat -c %U "$sd")" "$COOKSHARE_SERVICE_USER" "STATE_DIR の持ち主"
      assert_eq "$(stat -c %a "$sd")" "755" "STATE_DIR の権限"
    fi
  done
}

test_R23_wal_shm_owner_on_resume() {
  describe "R23: R9（pending あり・再開）のとき、別の持ち主で残っていた -wal・-shm も、持ち主が COOKSHARE_SERVICE_USER・権限 0600 になる（root で動かすときだけ）"
  if [ "$(id -u)" != 0 ]; then
    skip "root で動いていないので、別の持ち主（root）の -wal・-shm を作れない。R23 は飛ばした（Docker では root で動く）"
    return 0
  fi
  new_ws
  need_script restore || return 0
  prep_object
  make_db "$FAKE_DB" "手元版"
  # サーバーが開いている WAL の DB：-wal・-shm ができ、root（このテスト）の持ち主・0644 のまま残る
  start_holder "$FAKE_DB"
  write_wal_only_row "$FAKE_DB" "WAL-ONLY-RECIPE"
  chmod 644 "$FAKE_DB-wal" "$FAKE_DB-shm"
  : > "$FAKE_STATE_DIR/.restore-pending"
  if [ "$(stat -c %U "$FAKE_DB-wal")" = "$COOKSHARE_SERVICE_USER" ]; then
    fail "（テストの準備の失敗）-wal の持ち主がもう $COOKSHARE_SERVICE_USER になっている"
  fi
  run_script restore
  assert_rc 0
  assert_exists "$FAKE_STATE_DIR/.restore-done" "印を作る"
  assert_events DOWNLOAD 0
  local f
  for f in "$FAKE_DB" "$FAKE_DB-wal" "$FAKE_DB-shm"; do
    assert_exists "$f" "再開のとき $(basename "$f") が消えた（-wal には本体に入っていない行がある）"
    if [ -e "$f" ]; then
      assert_eq "$(stat -c %U "$f")" "$COOKSHARE_SERVICE_USER" "$(basename "$f") の持ち主"
      assert_eq "$(stat -c %a "$f")" "600" "$(basename "$f") の権限"
    fi
  done
  stop_holder
}

test_R24_log_unwritable() {
  describe "R24: ログのファイルに書けないまま止まる場面（R4a）でも、標準エラーに restore failed が出て、偽の logger（-t cookshare-restore）にも同じ行が渡る"
  new_ws
  need_script restore || return 0
  local variant
  for variant in dir_missing parent_is_file; do
    CTX="$variant"
    reset_restore_state
    reset_fake_logs
    case "$variant" in
      dir_missing) export RUN_LOG_OVERRIDE="$T/no-such-dir/restore.log" ;;
      # root でも書けない形：親がふつうのファイル（Not a directory）
      parent_is_file) : > "$T/not-a-dir"; export RUN_LOG_OVERRIDE="$T/not-a-dir/restore.log" ;;
    esac
    export FAKE_LIST_MODE=fail_denied
    prep_object
    KEEP_LOG=1 run_script restore
    unset RUN_LOG_OVERRIDE
    assert_rc_nonzero
    assert_absent "$FAKE_STATE_DIR/.restore-done" "止まるときは印を作ってはいけない"
    assert_no_db
    assert_file_has "$RUN_ERR" "restore failed" "標準エラーに restore failed が出ていない（ログに書けなくても知らせる）"
    assert_file_has "$FAKE_DIR/logger.log" "restore failed" "logger に restore failed の行が渡っていない"
    assert_file_has "$FAKE_DIR/logger.log" "cookshare-restore" "logger の呼び出しにタグ cookshare-restore がない"
    assert_file_lacks "$RUN_OUT" "restore ok" "止まったのに restore ok が出ている"
  done
}

test_R25_aws_reason_in_failed_line() {
  describe "R25: 一覧・ダウンロード・put-parameter が標準エラーに固有の一文を出して失敗したら、restore failed の行（1 行）にその一文が含まれる"
  new_ws
  need_script restore || return 0
  local which reason line
  for which in list download put; do
    CTX="$which"
    reset_restore_state
    reset_fake_logs
    reason="REASON-R25-$which-7f3a9c"
    export FAKE_ERR_LINE="$reason"
    export FAKE_LIST_MODE=ok FAKE_DL_MODE=ok FAKE_PUT_MODE=ok
    case "$which" in
      list) export FAKE_LIST_MODE=fail_denied ;;
      download) export FAKE_DL_MODE=fail ;;
      put) export FAKE_PUT_MODE=fail ;;
    esac
    prep_object
    run_script restore
    assert_rc_nonzero
    assert_absent "$FAKE_STATE_DIR/.restore-done" "止まるときは印を作ってはいけない"
    assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "1" "restore.log の「restore failed」の行数"
    line="$(grep -F 'restore failed' "$RUN_LOG" | head -n 1 || true)"
    case "$line" in
      *"$reason"*) ;;
      *) fail "restore failed の行に、aws の失敗の理由（標準エラーの先頭 1 行）が入っていない: [$line]" ;;
    esac
  done
}

test_R26_sqliterc_in_home() {
  describe "R26: 実行ユーザーの home に .sqliterc（.headers on・.mode box）があっても、R3 と同じ結果になる（sqlite3 の出力の形に影響されない。Docker でだけ動かす）"
  new_ws
  need_script restore || return 0
  prep_object
  # .sqliterc は script を動かすあいだだけ置く（テスト自身の sqlite3 の出力まで変わらないように）
  local rc=0
  install_sqliterc || rc=$?
  if [ "$rc" -eq 1 ]; then skip "$SQLITERC_WHY。R26 は飛ばした"; return 0; fi
  if [ "$rc" -ne 0 ]; then fail "$SQLITERC_WHY"; return 0; fi
  run_script restore
  remove_sqliterc
  assert_restore_success "$FAKE_DB"
  assert_events DOWNLOAD 1
  assert_put_once_before_marker
}

test_R27_marker_and_pending() {
  describe "R27: 印あり・pending あり（印のあとに消す前に止まった跡）なら、aws を呼ばず、pending だけが消える。DB（あってもなくても）・印は変わらない"
  new_ws
  need_script restore || return 0
  local case_name before_sha before_marker
  for case_name in with_db without_db; do
    CTX="$case_name"
    reset_restore_state
    reset_fake_logs
    prep_object
    : > "$FAKE_STATE_DIR/.restore-done"
    : > "$FAKE_STATE_DIR/.restore-pending"
    before_sha=""
    if [ "$case_name" = with_db ]; then
      make_db "$FAKE_DB" "手元版"
      before_sha="$(sha_of "$FAKE_DB")"
    fi
    before_marker="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
    run_script restore
    assert_rc 0
    assert_eq "$(total_aws_calls)" "0" "aws を呼んだ回数"
    assert_absent "$FAKE_STATE_DIR/.restore-pending" "pending が消えていない（残ると、4.4 で印だけを消したとき途中の跡と誤認される）"
    assert_eq "$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")" "$before_marker" "印が変わった"
    if [ "$case_name" = with_db ]; then
      assert_eq "$(sha_of "$FAKE_DB")" "$before_sha" "DB が変わった"
    else
      assert_absent "$FAKE_DB" "DB が作られた"
    fi
    assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "0" "restore failed が書かれている"
  done
}

test_R28_pending_without_db() {
  describe "R28: 印なし・DB なし・pending あり（pending を作ったあと・DB を置く前に止まった跡）なら、R3 と同じ結果（成功したあと pending がない）"
  new_ws
  need_script restore || return 0
  prep_object
  : > "$FAKE_STATE_DIR/.restore-pending"
  run_script restore
  assert_restore_success "$FAKE_DB"
  assert_events DOWNLOAD 1
  assert_put_once_before_marker
}

# ---------------------------------------------------------------------------
# 7 節（差分の再レビュー）で足した場面：R2 の変更（上の assert_empty_start）・R29〜R34
# ---------------------------------------------------------------------------

test_R2b_empty_start_secret_rotation_fails() {
  describe "R2b（7 節）: empty start でも JWT_SECRET の作り直し（put-parameter）が失敗したら止まる。印を作らない・restore failed が 1 行・empty start の成功は書かない"
  new_ws
  need_script restore || return 0
  export FAKE_LIST_MODE=none_empty FAKE_PUT_MODE=fail
  prep_object
  run_script restore
  assert_restore_failed
  if [ "$(count_events PUT)" -lt 1 ]; then fail "empty start なのに put-parameter が呼ばれていない（鍵を作り直していない）"; fi
  assert_events DOWNLOAD 0
  assert_file_lacks "$RUN_LOG" "empty start" "鍵を作り直せないのに「empty start」の成功が書かれている"
  # 失敗しても、鍵を渡したファイルは残さない
  local p
  while IFS= read -r p; do
    [ -n "$p" ] && assert_absent "$p" "失敗したあとも鍵のファイルが残っている"
  done < "$FAKE_DIR/secret-paths.log"
}

test_R29_journal_mode_not_applied() {
  describe "R29: 取ってきた DB の journal_mode の切りかえが効かない（偽の sqlite3 が失敗する・wal を返す・-wal を残す）なら止まる（restore failed）。印も DB も作らない"
  new_ws
  need_script restore || return 0
  install_fake_sqlite3
  local mode
  # 対照：偽の sqlite3 を置いても、何も壊さないときは R3 と同じ結果になる（道具のせいで落ちているのではないことの確認）
  for mode in "" journal_fail journal_wal journal_leave_wal; do
    CTX="${mode:-対照（壊さない）}"
    reset_restore_state
    reset_fake_logs
    : > "$FAKE_DIR/sqlite3.log"
    if [ -n "$mode" ]; then export FAKE_SQLITE_MODE=$mode; else unset FAKE_SQLITE_MODE; fi
    prep_object
    run_script restore
    # 準備の確認：script が偽の sqlite3 を通して journal_mode を呼んでいる（呼んでいないなら、何も確かめられない）
    assert_file_has "$FAKE_DIR/sqlite3.log" "journal_mode" "（準備）script が journal_mode の切りかえを呼んでいない"
    if [ -z "$mode" ]; then
      assert_restore_success "$FAKE_DB"
    else
      assert_restore_stopped
      assert_events PUT 0
      assert_dir_empty_or_absent "$FAKE_STATE_DIR/restore-tmp" "restore-tmp/ に一時ファイルが残っている"
    fi
  done
}

test_R30_state_dir_owner_fixed_when_exists() {
  describe "R30: STATE_DIR がすでにあり、持ち主が root なら、restore が持ち主を COOKSHARE_SERVICE_USER・権限を 0755 にする（root で動かすときだけ）"
  if [ "$(id -u)" != 0 ]; then
    skip "root で動いていないので、持ち主が root の STATE_DIR を作れない。R30 は飛ばした（Docker では root で動く）"
    return 0
  fi
  new_ws
  need_script restore || return 0
  local variant
  for variant in none_empty ok; do
    CTX="$variant"
    reset_restore_state
    reset_fake_logs
    # すでにある STATE_DIR を、root 所有・0700 にする（root で作られたまま、という状態）
    chown root "$FAKE_STATE_DIR"
    chmod 700 "$FAKE_STATE_DIR"
    if [ "$COOKSHARE_SERVICE_USER" = root ] || [ "$(stat -c %U "$FAKE_STATE_DIR")" = "$COOKSHARE_SERVICE_USER" ]; then
      fail "（テストの準備の失敗）STATE_DIR の持ち主がもう $COOKSHARE_SERVICE_USER になっている"
      return 0
    fi
    export FAKE_LIST_MODE=$variant
    prep_object
    run_script restore
    if [ "$variant" = none_empty ]; then
      assert_empty_start
    else
      assert_restore_success "$FAKE_DB"
      assert_put_once_before_marker
    fi
    assert_eq "$(stat -c %U "$FAKE_STATE_DIR")" "$COOKSHARE_SERVICE_USER" "STATE_DIR の持ち主（すでにあったときも直す）"
    assert_eq "$(stat -c %a "$FAKE_STATE_DIR")" "755" "STATE_DIR の権限（すでにあったときも直す）"
  done
}

test_R31_lock_wait_expires() {
  describe "R31: COOKSHARE_LOCK_WAIT=1 で別のプロセスが鍵（.backup.lock・.restore.lock）を持ったままなら、1 秒ほどで止まる（restore failed・終了コード 1・aws を呼ばない・DB を置かない。ロックを取れずに続行しない）"
  new_ws
  need_script restore || return 0
  local lockname t0 t1
  for lockname in .backup.lock .restore.lock; do
    CTX="持たれている鍵: $lockname"
    reset_restore_state
    reset_fake_logs
    export COOKSHARE_LOCK_WAIT=1
    prep_object
    start_lock_holder "$FAKE_STATE_DIR/$lockname"
    t0="$(date +%s)"
    run_script restore
    t1="$(date +%s)"
    stop_lock_holder
    assert_rc 1
    assert_restore_stopped
    assert_eq "$(total_aws_calls)" "0" "ロックを取れなかったのに aws が呼ばれた"
    # 「1 秒ほど」：待ち上限を見ずに長く待っていない（遅い環境でも収まるよう 20 秒を境目にする）
    if [ $((t1 - t0)) -gt 20 ]; then fail "COOKSHARE_LOCK_WAIT=1 なのに $((t1 - t0)) 秒かかった"; fi
  done
}

test_R31b_env_defaults_match_docs() {
  describe "R31b: 環境変数の既定値（LOCK_WAIT 300・AWS_TIMEOUT 60・AWS_COPY_TIMEOUT 300 など）が、2 つの script と docs/scenarios-restore.md（5 節・6.5・7.1）で食いちがわない"
  local doc="$REPO_ROOT/docs/scenarios-restore.md" f s
  # 両方の script に書かれているはずの既定値
  for f in "$RESTORE_SH" "$BACKUP_SH"; do
    CTX="$(basename "$f")"
    # shellcheck disable=SC2016  # $STATE_DIR は、script に書かれている文字そのものを探すので展開しない
    for s in 'COOKSHARE_LOCK_WAIT:-300' 'COOKSHARE_AWS_TIMEOUT:-60' 'COOKSHARE_AWS_COPY_TIMEOUT:-300' \
      'COOKSHARE_BACKUP_KEY:-backups/cookshare.db' 'COOKSHARE_STATE_DIR:-/var/lib/cookshare' \
      'COOKSHARE_DB:-$STATE_DIR/cookshare.db' 'AWS_DEFAULT_REGION:-ap-southeast-2'; do
      assert_file_has "$f" "$s" "既定値が 5 節・6.5 とちがう"
    done
  done
  CTX="restore.sh"
  for s in 'COOKSHARE_SERVICE_USER:-cookshare' 'COOKSHARE_SECRET_PARAM:-/cookshare/jwt-secret' 'COOKSHARE_LOG:-/var/log/cookshare/restore.log'; do
    assert_file_has "$RESTORE_SH" "$s" "既定値が 5 節とちがう"
  done
  CTX="backup.sh"
  assert_file_has "$BACKUP_SH" 'COOKSHARE_LOG:-/var/log/cookshare/backup.log' "既定値が 5 節とちがう"
  # 文書の側（6.5 の表と 7.1）
  CTX="docs"
  assert_file_has "$doc" 'COOKSHARE_LOCK_WAIT`（ロックを待つ上限。既定 300 秒' "6.5 の LOCK_WAIT の既定"
  # shellcheck disable=SC2016  # 文書に書かれているバッククォートの文字そのものを探す
  assert_file_has "$doc" 'COOKSHARE_AWS_TIMEOUT`（`aws` 1 回の上限。既定 60 秒' "6.5 の AWS_TIMEOUT の既定"
  # shellcheck disable=SC2016  # 同上
  assert_file_has "$doc" 'COOKSHARE_AWS_COPY_TIMEOUT`（`aws s3 cp` の上限。既定 300 秒' "6.5 の AWS_COPY_TIMEOUT の既定"
  assert_file_has "$doc" '**300 秒**（600 から短くした）' "7.1 の LOCK_WAIT の既定"
}

test_R32_aws_timeout() {
  describe "R32: COOKSHARE_AWS_TIMEOUT=1 で、偽の aws（一覧）が止まったままなら、時間切れで止まる（restore failed・終了コード 1・印も DB もなし）"
  new_ws
  need_script restore || return 0
  local t0 t1
  export COOKSHARE_AWS_TIMEOUT=1 FAKE_LIST_MODE=hang
  prep_object
  t0="$(date +%s)"
  run_script restore
  t1="$(date +%s)"
  assert_rc 1
  assert_restore_stopped
  # 準備の確認：偽の aws が本当に止まった（合図が出ている）。止まらなかったのなら、時間切れを確かめていない
  assert_exists "$FAKE_DIR/list-hang-started" "（準備）偽の aws の一覧が止まった合図がない"
  assert_events DOWNLOAD 0
  assert_events PUT 0
  # 偽の aws の自分の待ち上限（約 15 秒）で終わったのではなく、script が時間切れで止めている
  if [ $((t1 - t0)) -gt 12 ]; then fail "COOKSHARE_AWS_TIMEOUT=1 なのに $((t1 - t0)) 秒かかった（script が時間切れで止めていない）"; fi
  assert_dir_empty_or_absent "$FAKE_STATE_DIR/restore-tmp" "restore-tmp/ に一時ファイルが残っている"
}

test_R33_pending_removal_fails_after_marker() {
  describe "R33: 印を作ったあとの pending の削除が失敗しても、restore ok のまま（restore failed を出さない・終了コード 0・印はある）。次の起動は R27 で pending だけが消える"
  new_ws
  need_script restore || return 0
  install_fake_rm
  export FAKE_RM_FAIL_PENDING=1
  prep_object
  run_script restore
  CTX="1回目（pending を消せない）"
  assert_rc 0
  # 準備の確認：pending の削除が本当に失敗した（失敗しなかったのなら、この場面を確かめていない）
  assert_exists "$FAKE_DIR/rm-failed.log" "（準備）偽の rm が pending の削除を失敗させていない"
  assert_exists "$FAKE_STATE_DIR/.restore-done" "印を作ってある"
  assert_exists "$FAKE_STATE_DIR/.restore-pending" "（消せなかったので）pending が残っている"
  assert_eq "$(count_in_file 'restore ok' "$RUN_LOG")" "1" "restore.log の「restore ok」の行数"
  assert_eq "$(count_in_file 'restore failed' "$RUN_LOG")" "0" "restore ok のあとなのに restore failed が書かれている"
  assert_file_lacks "$RUN_OUT" "restore failed" "標準出力に restore failed が出ている"
  assert_file_lacks "$RUN_ERR" "restore failed" "標準エラーに restore failed が出ている"
  assert_exists "$FAKE_DB" "DB が置かれている"
  assert_integrity_ok "$FAKE_DB" "戻した DB"
  assert_same_content "$FAKE_OBJECT" "$FAKE_DB" "戻した DB の中身がバックアップとちがう"
  assert_all_revoked "$FAKE_DB" "$(db_sql "$FAKE_OBJECT" 'SELECT count(*) FROM refresh_tokens;')"
  # 次の起動（R27）：印があるので aws を呼ばず、pending だけが消える
  CTX="2回目（R27）"
  unset FAKE_RM_FAIL_PENDING
  local marker1
  marker1="$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")"
  reset_fake_logs
  run_script restore
  assert_rc 0
  assert_eq "$(total_aws_calls)" "0" "2 回目で aws が呼ばれた"
  assert_absent "$FAKE_STATE_DIR/.restore-pending" "2 回目で pending が消えていない"
  assert_eq "$(stat -c '%i %s %y' "$FAKE_STATE_DIR/.restore-done")" "$marker1" "2 回目で印が変わった"
}

test_R34_not_revoked_after_place() {
  describe "R34: 置いたあとの DB に revoked が 1 でない行があれば（偽の sqlite3 が、本物の場所の DB で更新を失わせる）止まる。印を作らない（ダウンロードの経路も、再開 R9 の経路も）"
  new_ws
  need_script restore || return 0
  install_fake_sqlite3
  # 準備の確認：偽の sqlite3 の lose_update_at_db が、本物の場所の DB で revoked を本当に戻す（戻さないなら、何も確かめられない）
  make_db "$FAKE_DB" "準備"
  db_sql "$FAKE_DB" "UPDATE refresh_tokens SET revoked = 1;"
  FAKE_SQLITE_MODE=lose_update_at_db "$T/bin/sqlite3" -batch "$FAKE_DB" "SELECT 1;" > /dev/null
  assert_eq "$(db_sql "$FAKE_DB" 'SELECT count(*) FROM refresh_tokens WHERE revoked <> 1;')" "1" "（準備）偽の sqlite3 が revoked を戻していない"
  rm -f -- "$FAKE_DB"
  local variant
  for variant in download resume; do
    CTX="$variant"
    reset_restore_state
    reset_fake_logs
    export FAKE_SQLITE_MODE=lose_update_at_db
    if [ "$variant" = download ]; then
      prep_object
    else
      _prep_half_done
    fi
    run_script restore
    assert_restore_failed
    assert_file_lacks "$RUN_LOG" "restore ok" "全員ログアウトを確かめられないのに restore ok が書かれている"
  done
}
