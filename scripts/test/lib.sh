#!/usr/bin/env bash
# shellcheck disable=SC2034
# （他のファイルから source して使う変数が多いので、「使われていない変数」の警告は切る）
#
# restore.sh・backup.sh のテストの共通の道具。単独では動かさず、run.sh から source して使う。
# 決まりは docs/scenarios-restore.md（特に 5 節＝script と偽の aws の約束）。
#
# 作りの要点
#   - テストごとに mktemp -d で作業場（$T）を作る。STATE_DIR・ログ・偽の S3・偽の bin はその下
#   - 偽の aws は PATH の先頭に置く bash script。5 節の 4 つの呼び方だけに答え、それ以外は「約束外」として 99 で落とす
#   - 偽の S3 の状態は FAKE_* の環境変数で切りかえる。本物の AWS には絶対につながない

LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$LIB_DIR/../.." && pwd)"
# 検査する script。TEST_RESTORE_SH・TEST_BACKUP_SH で差しかえられる（テストの道具そのものの確認用。普段は使わない）
RESTORE_SH="${TEST_RESTORE_SH:-$REPO_ROOT/scripts/restore.sh}"
BACKUP_SH="${TEST_BACKUP_SH:-$REPO_ROOT/scripts/backup.sh}"
STORE_GO="$REPO_ROOT/backend/store.go"
BASH_BIN="$(command -v bash)"
ORIG_PATH="$PATH"

# アプリの表 24 こ（C2）。backend/store.go の CREATE TABLE と同じ（deleted_recipes・post_log・cooks・cook_keys・tips・write_log・tip_thanks・revenge_links・wants・staples・photos・photo_keys・favorites・comments・comment_keys・follows は migrate が作る）。
# 増えたら ここ・APP_SCHEMA・script の ADDED_LATER_TABLES を直す（infrastructure.md 4.5）
# （S3 のテストが store.go と照らして、足し忘れを見つける）
APP_TABLES=(users refresh_tokens revoked_tokens login_attempts recipes recipe_ingredients recipe_steps idempotency_keys deleted_recipes post_log cooks cook_keys tips write_log tip_thanks revenge_links wants staples photos photo_keys favorites comments comment_keys follows)
# 中身を比べる表（refresh_tokens は revoked が変わるので別に比べる）
PLAIN_TABLES=(users revoked_tokens login_attempts recipes recipe_ingredients recipe_steps idempotency_keys deleted_recipes post_log cooks cook_keys tips write_log tip_thanks revenge_links wants staples photos photo_keys favorites comments comment_keys follows)

# 戻した DB の持ち主（C4）。root（Docker）で動くときは nobody にして、持ち主を変える処理が本当に効いたかを見る
if [ "$(id -u)" = 0 ] && id nobody >/dev/null 2>&1; then
  SVC_USER=nobody
else
  SVC_USER="$(id -un)"
fi

# store.go が作る表（schema と、migrate が作る deleted_recipes・post_log・第 3 段階の表）と同じ形（テスト用の本物そっくりの DB を作る）
APP_SCHEMA="
CREATE TABLE IF NOT EXISTS users (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	email          TEXT NOT NULL UNIQUE,
	password_hash  TEXT NOT NULL,
	username       TEXT NOT NULL,
	username_lower TEXT NOT NULL UNIQUE,
	display_name   TEXT NOT NULL,
	created_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	revoked    INTEGER NOT NULL DEFAULT 0,
	expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revoked_tokens (
	jti        TEXT PRIMARY KEY,
	expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
	email        TEXT PRIMARY KEY,
	failed_count INTEGER NOT NULL,
	locked_until TEXT,
	updated_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recipes (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	title           TEXT NOT NULL,
	description     TEXT NOT NULL DEFAULT '',
	cooking_minutes INTEGER,
	servings        INTEGER,
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL DEFAULT '',
	version         INTEGER NOT NULL DEFAULT 1,
	parent_recipe_id INTEGER,
	root_recipe_id   INTEGER,
	generation       INTEGER NOT NULL DEFAULT 0,
	base_snapshot    TEXT
);
CREATE TABLE IF NOT EXISTS recipe_ingredients (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	position  INTEGER NOT NULL,
	name      TEXT NOT NULL,
	amount    TEXT NOT NULL DEFAULT '',
	UNIQUE (recipe_id, position)
);
CREATE TABLE IF NOT EXISTS recipe_steps (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	position  INTEGER NOT NULL,
	body      TEXT NOT NULL,
	UNIQUE (recipe_id, position)
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key        TEXT NOT NULL,
	recipe_id  INTEGER NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS deleted_recipes (
	id             INTEGER PRIMARY KEY,
	root_recipe_id INTEGER NOT NULL,
	generation     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS post_log (
	user_id    INTEGER NOT NULL,
	created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cooks (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id    INTEGER NOT NULL,
	recipe_title TEXT NOT NULL,
	result       TEXT NOT NULL CHECK (result IN ('good', 'fail')),
	reasons      TEXT NOT NULL DEFAULT '',
	note         TEXT NOT NULL DEFAULT '',
	dismissed_at TEXT,
	created_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cook_keys (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key     TEXT NOT NULL,
	cook_id INTEGER NOT NULL,
	PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS tips (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	cook_id    INTEGER NOT NULL UNIQUE REFERENCES cooks(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	body       TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS write_log (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id    INTEGER NOT NULL,
	kind       TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tip_thanks (
	tip_id  INTEGER NOT NULL REFERENCES tips(id) ON DELETE CASCADE,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	PRIMARY KEY (tip_id, user_id)
);
CREATE TABLE IF NOT EXISTS revenge_links (
	recipe_id INTEGER PRIMARY KEY,
	cook_id   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wants (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, recipe_id)
);
CREATE TABLE IF NOT EXISTS staples (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, recipe_id)
);
CREATE TABLE IF NOT EXISTS favorites (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, recipe_id)
);
CREATE TABLE IF NOT EXISTS comments (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	body       TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comment_keys (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key        TEXT NOT NULL,
	comment_id INTEGER NOT NULL,
	PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS follows (
	follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at  TEXT NOT NULL,
	PRIMARY KEY (follower_id, followee_id),
	CHECK (follower_id <> followee_id)
);
CREATE TABLE IF NOT EXISTS photos (
	id           INTEGER PRIMARY KEY,
	user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id    INTEGER NOT NULL UNIQUE REFERENCES recipes(id) ON DELETE CASCADE,
	key          TEXT NOT NULL,
	bytes        INTEGER NOT NULL,
	width        INTEGER NOT NULL,
	height       INTEGER NOT NULL,
	content_type TEXT NOT NULL,
	created_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS photo_keys (
	key        TEXT NOT NULL,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL,
	photo_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
);
"

# ---------------------------------------------------------------------------
# 結果の数え方
# ---------------------------------------------------------------------------
PASS_N=0
FAIL_N=0
SKIP_N=0
FAILED_NAMES=()
SKIPPED_NAMES=()
CUR_FAILS=0
CUR_SKIP=0
CUR_CHECKS=0  # そのテストで確かめた回数（assert_* と fail と checked が数える。0 のまま終わったら FAIL）
RAN_NAMES=()  # 動かしたテストの名前（run.sh が、定義した名前と 1 つずつ突き合わせる）
CTX=""
T=""
HOLDER_FD=""
HOLDER_PID=""

# テストが「何を確かめるか」を日本語で 1 行出す
describe() {
  printf '  確かめること: %s\n' "$1"
}

# 期待が満たされなかったとき。理由つきで FAIL を出し、そのテストの失敗として数える（テストは続ける）
fail() {
  CUR_CHECKS=$((CUR_CHECKS + 1))
  CUR_FAILS=$((CUR_FAILS + 1))
  if [ -n "$CTX" ]; then
    printf '    FAIL: [%s] %s\n' "$CTX" "$1"
  else
    printf '    FAIL: %s\n' "$1"
  fi
}

# 確かめを 1 回したしるし。assert_* が呼ぶ。if と fail で自分で確かめるテストは、確かめる所で呼ぶ
# （何も確かめないテストが PASS にならないように。run_test が、PASS のときに 1 回以上あるかを見る）
checked() {
  CUR_CHECKS=$((CUR_CHECKS + 1))
}

# 道具が足りないなどで確かめられないとき
skip() {
  CUR_SKIP=1
  printf '    SKIP: %s\n' "$1"
}

# 1 つのテスト関数を動かして、PASS/FAIL/SKIP を数える
run_test() {
  local fn=$1
  CUR_FAILS=0
  CUR_SKIP=0
  CUR_CHECKS=0
  CTX=""
  RAN_NAMES+=("$fn")
  printf '[%s]\n' "$fn"
  "$fn"
  teardown_ws
  # 失敗も SKIP もないのに、確かめが 1 回もない＝何も確かめていない。PASS にしない
  if [ "$CUR_FAILS" -eq 0 ] && [ "$CUR_SKIP" -eq 0 ] && [ "$CUR_CHECKS" -eq 0 ]; then
    fail "何も確かめていない（assert_* も checked も呼んでいない）"
  fi
  if [ "$CUR_FAILS" -gt 0 ]; then
    FAIL_N=$((FAIL_N + 1))
    FAILED_NAMES+=("$fn")
    printf '  => FAIL（食いちがい %s 件）\n' "$CUR_FAILS"
  elif [ "$CUR_SKIP" -eq 1 ]; then
    SKIP_N=$((SKIP_N + 1))
    SKIPPED_NAMES+=("$fn")
    printf '  => SKIP（飛ばした）\n'
  else
    PASS_N=$((PASS_N + 1))
    printf '  => PASS\n'
  fi
}

# ---------------------------------------------------------------------------
# 作業場（テストごと）
# ---------------------------------------------------------------------------

# 環境変数を既定に戻す。前のテストの FAKE_*・COOKSHARE_*・AWS_* を引きずらない
reset_env() {
  local v
  while IFS= read -r v; do
    [ -n "$v" ] && unset "$v"
  done < <(compgen -e | grep -E '^(FAKE_|COOKSHARE_|AWS_)' || true)

  # 偽の aws が使う（script からも見えるが、害はない）
  export FAKE_DIR="$T/fake"
  export FAKE_STATE_DIR="$T/state"
  export FAKE_DB="$T/state/cookshare.db"
  export FAKE_OBJECT="$T/fake/object.db"
  export FAKE_PIDFILE="$T/script.pid"
  export FAKE_LIST_MODE=ok FAKE_DL_MODE=ok FAKE_UL_MODE=ok FAKE_PUT_MODE=ok
  # バケットのバージョン管理は有効（enabled）・前回のバックアップは「いままでの上げたもの」しだい（auto）・ディスクの空きは十分（ok）
  export FAKE_VERSIONING=enabled FAKE_HEAD_MODE=auto FAKE_DF_MODE=ok
  # 9 節（動かす EC2 の札）：自分の EC2 の ID は決まった値（COOKSHARE_INSTANCE_ID）にして、偽の aws の札（ssm get-parameter）も
  # 既定でその値を返す（＝既存の場面は、札が自分と同じで通る）。札を書く（put-parameter）も既定で成功。
  # IMDS（偽の curl）は既定で失敗にする（COOKSHARE_INSTANCE_ID があるときは、IMDS を呼ばないはず）
  export FAKE_SELF_ID="i-0abcdef0123456789"
  export FAKE_ACTIVE_GET_MODE=ok FAKE_ACTIVE_PUT_MODE=ok FAKE_IMDS_MODE=fail
  # script を動かすときだけ差しかえる環境（TZ）。空なら今のまま
  unset RUN_TZ

  # script への入力（5 節の環境変数）。キー・DB・SSM の名前・地域は既定値を使う（unset のまま）
  export COOKSHARE_BACKUP_BUCKET="test-backup-bucket"
  export COOKSHARE_STATE_DIR="$T/state"
  export COOKSHARE_SERVICE_USER="$SVC_USER"
  export COOKSHARE_INSTANCE_ID="$FAKE_SELF_ID"

  # 万一、偽でない aws が呼ばれても、本物の認証情報を使わないように、ダミーを入れる（PATH の先頭は必ず偽の aws）
  export AWS_ACCESS_KEY_ID="AKIAFAKEFAKEFAKEFAKE"
  export AWS_SECRET_ACCESS_KEY="fakefakefakefakefakefakefakefakefakefake"
  export AWS_CONFIG_FILE="$T/no-aws-config"
  export AWS_SHARED_CREDENTIALS_FILE="$T/no-aws-credentials"
  export AWS_EC2_METADATA_DISABLED=true

  RUN_PATH="$T/bin:$ORIG_PATH"
}

new_ws() {
  T="$(mktemp -d "$SUITE_ROOT/t.XXXXXX")"
  mkdir -p "$T/state" "$T/log" "$T/out" "$T/bin" "$T/fake/uploads" "$T/fake/upload-meta"
  : > "$T/fake/df.log"
  : > "$T/fake/logger.log"
  : > "$T/fake/calls.log"
  : > "$T/fake/events.log"
  : > "$T/fake/regions.log"
  : > "$T/fake/stdin.log"
  : > "$T/fake/unexpected.log"
  : > "$T/fake/put-state.log"
  : > "$T/fake/secret-paths.log"
  : > "$T/fake/secret-modes.log"
  : > "$T/fake/sqlite3.log"
  : > "$T/fake/sqlite3-db.log"
  : > "$T/fake/active-put.log"
  : > "$T/fake/active-put-state.log"
  : > "$T/fake/curl.log"
  reset_env
  install_fake_aws
  install_fake_curl
  install_fake_df
  install_fake_logger
  CTX=""
}

teardown_ws() {
  stop_holder
  stop_lock_holder
  remove_sqliterc
  # 自分が mktemp -d で作った作業場だけを消す（変数が空・外の場所なら何もしない）
  if [ -n "$T" ] && [[ "$T" == "$SUITE_ROOT"/t.* ]]; then
    rm -rf -- "$T"
  fi
  T=""
}

# ---------------------------------------------------------------------------
# 偽の aws（5 節の 4 つの呼び方に答える）
# ---------------------------------------------------------------------------
install_fake_aws() {
  cat > "$T/bin/aws" <<'FAKE_AWS_EOF'
#!/usr/bin/env bash
# 偽の aws（テスト専用）。本物の AWS にはつながない。
# 呼ばれた引数・標準入力・地域を記録し、docs/scenarios-restore.md の 5 節の呼び方だけに答える。
# 状態は FAKE_* の環境変数で切りかえる。
set -u
: "${FAKE_DIR:?FAKE_DIR が未設定}"

# --- 記録（引数・地域・標準入力） ---
printf 'aws %s\n' "$*" >> "$FAKE_DIR/calls.log"
printf 'region=%s\n' "${AWS_DEFAULT_REGION-<unset>}" >> "$FAKE_DIR/regions.log"
if [ ! -t 0 ]; then cat >> "$FAKE_DIR/stdin.log"; fi

event() { printf '%s\n' "$*" >> "$FAKE_DIR/events.log"; }

# 失敗の理由を標準エラーに 1 行出す。FAKE_ERR_LINE があれば、いつもの文の代わりにその 1 行だけを出す
# （「aws が失敗した理由（標準エラーの先頭 1 行）が restore failed／backup failed の行に入る」を確かめるため）
errmsg() { printf '%s\n' "${FAKE_ERR_LINE:-$1}" >&2; }

# 約束外の呼び方（5 節にない形・--query など）。テスト側がこれを見つけて FAIL にする
unexpected() {
  printf '%s\n' "$*" >> "$FAKE_DIR/unexpected.log"
  echo "fake aws: 約束外の呼び方: $*" >&2
  exit 99
}

# 強制終了の再現：呼び出し元の script（pid はテストが記録）と自分を SIGKILL で落とす（trap も走らない）
kill_script() {
  local p
  p="$(cat "${FAKE_PIDFILE:-/nonexistent}" 2>/dev/null || true)"
  if [ -n "$p" ]; then kill -9 "$p" 2>/dev/null || true; fi
  kill -9 $$
}

# 合図（ファイルができる）を待つ。最大 約 15 秒（止まったままにならないように）
wait_for() {
  local i=0
  while [ ! -e "$1" ]; do
    i=$((i + 1))
    if [ "$i" -gt 300 ]; then return 1; fi
    sleep 0.05
  done
  return 0
}

EXP_BUCKET="${COOKSHARE_BACKUP_BUCKET-}"
EXP_KEY="${COOKSHARE_BACKUP_KEY:-backups/cookshare.db}"
if [ -z "$EXP_BUCKET" ]; then unexpected "バケット名が空のまま aws が呼ばれた"; fi

# --- 版の JSON の部品 ---
ver() { printf '{"Key":"%s","VersionId":"%s","IsLatest":%s,"Size":100,"StorageClass":"STANDARD","LastModified":"2026-11-13T00:00:00+00:00"}' "$1" "$2" "$3"; }
dm() { printf '{"Key":"%s","VersionId":"%s","IsLatest":%s,"LastModified":"2026-11-13T00:00:00+00:00"}' "$1" "$2" "$3"; }

do_list() {
  local bucket="" prefix="" output="" maxkeys="" nopage=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --bucket) [ $# -ge 2 ] || unexpected "list: --bucket の値がない"; bucket=$2; shift 2 ;;
      --prefix) [ $# -ge 2 ] || unexpected "list: --prefix の値がない"; prefix=$2; shift 2 ;;
      --output) [ $# -ge 2 ] || unexpected "list: --output の値がない"; output=$2; shift 2 ;;
      --max-keys) [ $# -ge 2 ] || unexpected "list: --max-keys の値がない"; maxkeys=$2; shift 2 ;;
      --no-paginate) nopage=1; shift ;;
      *) unexpected "list-object-versions に約束外の引数: $1" ;;
    esac
  done
  [ "$bucket" = "$EXP_BUCKET" ] || unexpected "list: バケットが違う: [$bucket]"
  # prefix なし＝「バケットが完全に空か」の確かめ（空の DB で始める前。1 件だけ・ページを続けない）
  if [ -z "$prefix" ]; then
    [ "$maxkeys" = 1 ] && [ "$nopage" = 1 ] && [ "$output" = "json" ] || unexpected "list（全体）: --no-paginate --max-keys 1 --output json でない"
    do_list_all
    return
  fi
  [ -z "$maxkeys" ] && [ "$nopage" = 0 ] || unexpected "list（キー）: 版を数える一覧を 1 件で打ち切ってはいけない"
  [ "$prefix" = "$EXP_KEY" ] || unexpected "list: prefix が違う: [$prefix]"
  [ "$output" = "json" ] || unexpected "list: --output json がない: [$output]"
  event LIST
  local k=$EXP_KEY
  case "${FAKE_LIST_MODE:-ok}" in
    ok)
      printf '{"Versions":[%s,%s]}\n' "$(ver "$k" v2 true)" "$(ver "$k" v1 false)" ;;
    ok_with_other_keys)
      printf '{"Versions":[%s,%s,%s],"DeleteMarkers":[%s]}\n' \
        "$(ver "$k.old" o1 true)" "$(ver "$k" v2 true)" "$(ver "$k" v1 false)" "$(dm "$k.old" om1 false)" ;;
    marker_latest)
      printf '{"Versions":[%s],"DeleteMarkers":[%s]}\n' "$(ver "$k" v1 false)" "$(dm "$k" m1 true)" ;;
    marker_only)
      printf '{"DeleteMarkers":[%s]}\n' "$(dm "$k" m1 true)" ;;
    marker_latest_other_version)
      printf '{"Versions":[%s,%s],"DeleteMarkers":[%s]}\n' "$(ver "$k.old" o1 true)" "$(ver "$k" v1 false)" "$(dm "$k" m1 true)" ;;
    other_key_versions)
      printf '{"Versions":[%s]}\n' "$(ver "$k.old" o1 true)" ;;
    other_key_markers)
      printf '{"DeleteMarkers":[%s]}\n' "$(dm "$k.old" om1 true)" ;;
    hang)
      # 一覧が返らないまま止まる（R32）。合図のファイル（list-hang-started）を作り、list-release が来るまで待つ
      # （テストは release を作らない。wait_for の上限＝約 15 秒で自分でも終わるので、止まったままにならない）
      : > "$FAKE_DIR/list-hang-started"
      wait_for "$FAKE_DIR/list-release" || true
      exit 1 ;;
    none_empty) : ;;
    none_braces) echo '{}' ;;
    none_empty_lists) echo '{"Versions":[],"DeleteMarkers":[]}' ;;
    broken_json) printf '{"Versions":[{"Key":"%s","VersionId":"v1","IsLa' "$k" ;;
    broken_text) echo 'これは JSON ではない {{{' ;;
    fail_denied)
      errmsg "An error occurred (AccessDenied) when calling the ListObjectVersions operation: Access Denied"; exit 254 ;;
    fail_nosuchbucket)
      errmsg "An error occurred (NoSuchBucket) when calling the ListObjectVersions operation: The specified bucket does not exist"; exit 254 ;;
    fail_network)
      errmsg "Could not connect to the endpoint URL: \"https://s3.ap-southeast-2.amazonaws.com/\""; exit 255 ;;
    *) unexpected "FAKE_LIST_MODE が知らない値: ${FAKE_LIST_MODE:-}" ;;
  esac
}

# バケット全体の返事（FAKE_LIST_ALL_MODE。既定は空）
do_list_all() {
  event LIST_ALL
  case "${FAKE_LIST_ALL_MODE:-none_empty}" in
    none_empty) : ;;
    none_braces) echo '{}' ;;
    none_meta) printf '{"Name":"%s","MaxKeys":1,"IsTruncated":false}\n' "$EXP_BUCKET" ;;
    none_truncated) printf '{"IsTruncated":true}\n' ;; # 0 件なのに続きがある（空とは言えない）
    one_version) printf '{"Versions":[%s],"IsTruncated":true}\n' "$(ver photos/abc.jpg p1 true)" ;;
    one_marker) printf '{"DeleteMarkers":[%s]}\n' "$(dm photos/abc.jpg pm1 true)" ;;
    broken_json) printf '{"Versions":[{"Key":"x","Versi' ;;
    not_object) echo '[]' ;;
    fail_denied) errmsg "An error occurred (AccessDenied) when calling the ListObjectVersions operation: Access Denied"; exit 254 ;;
    *) unexpected "FAKE_LIST_ALL_MODE が知らない値: ${FAKE_LIST_ALL_MODE:-}" ;;
  esac
}

do_download() {
  local dest=$1
  event DOWNLOAD
  case "${FAKE_DL_MODE:-ok}" in
    ok)
      if [ ! -f "${FAKE_OBJECT:-}" ]; then
        echo "download failed: An error occurred (404) when calling the HeadObject operation: Key not found" >&2
        exit 1
      fi
      cp -- "$FAKE_OBJECT" "$dest" || exit 1
      if [ "${FAKE_KILL_AT:-}" = download ]; then kill_script; fi
      echo "download: s3://$EXP_BUCKET/$EXP_KEY to $dest"
      ;;
    fail)
      # 途中まで書いてから失敗する（途中のファイルが残る状況）
      head -c 100 "$FAKE_OBJECT" > "$dest" 2>/dev/null
      errmsg "fatal error: Connection was closed before we received a valid response from endpoint URL"
      exit 1
      ;;
    *) unexpected "FAKE_DL_MODE が知らない値: ${FAKE_DL_MODE:-}" ;;
  esac
}

do_upload() {
  local src=$1 meta=$2
  event "UPLOAD $src"
  # 上げようとしているメタデータ（--metadata の値）。上げ終わる前でもテストが読めるように先に書く
  printf '%s' "$meta" > "$FAKE_DIR/inflight-meta"
  if [ ! -f "$src" ]; then
    echo "The user-provided path $src does not exist." >&2
    exit 1
  fi
  # 同時実行のテスト用：上げる途中で止まり、テストの合図（upload-release）が来るまで待つ
  if [ "${FAKE_UL_BLOCK:-0}" = 1 ]; then
    : > "$FAKE_DIR/upload-started"
    wait_for "$FAKE_DIR/upload-release" || { echo "fake aws: 合図が来なかった" >&2; exit 1; }
  fi
  if [ "${FAKE_KILL_AT:-}" = upload ]; then kill_script; fi
  if [ "${FAKE_UL_MODE:-ok}" = fail ]; then
    errmsg "upload failed: $src to s3://$EXP_BUCKET/$EXP_KEY An error occurred (AccessDenied) when calling the PutObject operation: Access Denied"
    exit 1
  fi
  local n
  n="$(find "$FAKE_DIR/uploads" -type f | wc -l)"
  cp -- "$src" "$FAKE_DIR/uploads/up.$((n + 1))"
  # 上がったオブジェクトの Metadata として残す（あとの head-object が返す）。--metadata がなければ空
  printf '%s' "$meta" > "$FAKE_DIR/upload-meta/up.$((n + 1))"
  echo "upload: $src to s3://$EXP_BUCKET/$EXP_KEY"
}

do_cp() {
  local pos=() a meta="" have_meta=0
  while [ $# -gt 0 ]; do
    a=$1
    case "$a" in
      --only-show-errors|--no-progress|--quiet) shift ;;
      --metadata) [ $# -ge 2 ] || unexpected "s3 cp: --metadata の値がない"; meta=$2; have_meta=1; shift 2 ;;
      --metadata=*) meta=${a#--metadata=}; have_meta=1; shift ;;
      --*) unexpected "s3 cp に約束外のオプション: $a" ;;
      *) pos+=("$a"); shift ;;
    esac
  done
  [ "${#pos[@]}" -eq 2 ] || unexpected "s3 cp の引数が 2 つでない: $*"
  # --metadata の値は「キー=値」をカンマでつないだ形（snapshot-at=…,users=…）だけ
  if [ "$have_meta" = 1 ] && ! [[ "$meta" =~ ^[a-z0-9-]+=[^,=]*(,[a-z0-9-]+=[^,=]*)*$ ]]; then
    unexpected "--metadata の値の形が違う: [$meta]"
  fi
  local src=${pos[0]} dst=${pos[1]} want="s3://$EXP_BUCKET/$EXP_KEY"
  if [[ "$src" == s3://* ]]; then
    [ "$src" = "$want" ] || unexpected "ダウンロードの元が違う: [$src]（期待 $want）"
    [[ "$dst" != s3://* ]] || unexpected "s3 から s3 への cp"
    [ "$have_meta" = 0 ] || unexpected "ダウンロードに --metadata が付いている"
    do_download "$dst"
  else
    [ "$dst" = "$want" ] || unexpected "アップロードの先が違う: [$dst]（期待 $want）"
    do_upload "$src" "$meta"
  fi
}

# 「キー=値,キー=値」を JSON の { } にする（Metadata の返事用）
meta_json() { # 生の値
  local raw=$1 out="" kv
  local IFS=,
  for kv in $raw; do
    out+="${out:+,}\"${kv%%=*}\":\"${kv#*=}\""
  done
  printf '{%s}' "$out"
}

# 5 節の追加の呼び方：aws s3api get-bucket-versioning --bucket B --output json
do_versioning() {
  local bucket="" output=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --bucket) [ $# -ge 2 ] || unexpected "get-bucket-versioning: --bucket の値がない"; bucket=$2; shift 2 ;;
      --output) [ $# -ge 2 ] || unexpected "get-bucket-versioning: --output の値がない"; output=$2; shift 2 ;;
      *) unexpected "get-bucket-versioning に約束外の引数: $1" ;;
    esac
  done
  [ "$bucket" = "$EXP_BUCKET" ] || unexpected "get-bucket-versioning: バケットが違う: [$bucket]"
  [ "$output" = "json" ] || unexpected "get-bucket-versioning: --output json がない: [$output]"
  event VERSIONING
  case "${FAKE_VERSIONING:-enabled}" in
    enabled) echo '{"Status":"Enabled"}' ;;
    suspended) echo '{"Status":"Suspended"}' ;;
    braces) echo '{}' ;;
    empty) : ;;
    fail)
      errmsg "An error occurred (AccessDenied) when calling the GetBucketVersioning operation: Access Denied"; exit 254 ;;
    *) unexpected "FAKE_VERSIONING が知らない値: ${FAKE_VERSIONING:-}" ;;
  esac
}

# 5 節の追加の呼び方：aws s3api head-object --bucket B --key K --output json
do_head() {
  local bucket="" key="" output=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --bucket) [ $# -ge 2 ] || unexpected "head-object: --bucket の値がない"; bucket=$2; shift 2 ;;
      --key) [ $# -ge 2 ] || unexpected "head-object: --key の値がない"; key=$2; shift 2 ;;
      --output) [ $# -ge 2 ] || unexpected "head-object: --output の値がない"; output=$2; shift 2 ;;
      *) unexpected "head-object に約束外の引数: $1" ;;
    esac
  done
  [ "$bucket" = "$EXP_BUCKET" ] || unexpected "head-object: バケットが違う: [$bucket]"
  [ "$key" = "$EXP_KEY" ] || unexpected "head-object: キーが違う: [$key]"
  [ "$output" = "json" ] || unexpected "head-object: --output json がない: [$output]"
  event HEAD
  local head_pre='"AcceptRanges":"bytes","LastModified":"2026-11-13T00:00:00+00:00","ContentLength":100,"VersionId":"v1"'
  local mode=${FAKE_HEAD_MODE:-auto} n raw
  if [ "$mode" = auto ]; then
    # いままでに上がったもの（上げ終わったもの）のうち、いちばん新しいもののメタデータ。なければ「前回なし」
    n="$(find "$FAKE_DIR/uploads" -type f | wc -l)"
    if [ "$n" -gt 0 ]; then
      mode=auto_found
    else
      mode=notfound
    fi
  fi
  case "$mode" in
    auto_found)
      raw="$(cat "$FAKE_DIR/upload-meta/up.$n" 2>/dev/null || true)"
      printf '{%s,"Metadata":%s}\n' "$head_pre" "$(meta_json "$raw")" ;;
    notfound)
      echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 254 ;;
    prev)
      printf '{%s,"Metadata":{"snapshot-at":"2026-11-13T00:00:00Z","users":"%s"}}\n' "$head_pre" "${FAKE_PREV_USERS:?FAKE_PREV_USERS が未設定}" ;;
    prev_nousers)
      printf '{%s,"Metadata":{"snapshot-at":"2026-11-13T00:00:00Z"}}\n' "$head_pre" ;;
    prev_nometadata)
      printf '{%s}\n' "$head_pre" ;;
    fail_denied)
      errmsg "An error occurred (403) when calling the HeadObject operation: Forbidden"; exit 254 ;;
    fail_network)
      errmsg "Could not connect to the endpoint URL: \"https://s3.ap-southeast-2.amazonaws.com/backups/cookshare.db\""; exit 255 ;;
    *) unexpected "FAKE_HEAD_MODE が知らない値: ${FAKE_HEAD_MODE:-}" ;;
  esac
}

# 9 節の呼び方：aws ssm put-parameter --name "$P" --type String --overwrite --value "$ID"（札を書く）
do_put_active() { # type overwrite value
  local type=$1 overwrite=$2 value=$3
  [ "$type" = "String" ] || unexpected "札の put: --type String でない: [$type]"
  [ "$overwrite" = 1 ] || unexpected "札の put: --overwrite がない"
  [ -n "$value" ] || unexpected "札の put: --value が空"
  [[ "$value" != file://* ]] || unexpected "札の put: --value が file:// になっている（札は秘密ではなく、ID をそのまま渡す）"
  event ACTIVE_PUT
  printf '%s\n' "$value" >> "$FAKE_DIR/active-put.log"
  # この時点で「印」「DB」があるか（札を書くのは、印を作るより前のはず）
  local m=0 d=0
  if [ -e "${FAKE_STATE_DIR:-/nonexistent}/.restore-done" ]; then m=1; fi
  if [ -e "${FAKE_DB:-/nonexistent}" ]; then d=1; fi
  printf 'marker=%s db=%s\n' "$m" "$d" >> "$FAKE_DIR/active-put-state.log"
  if [ "${FAKE_ACTIVE_PUT_MODE:-ok}" = fail ]; then
    errmsg "An error occurred (AccessDeniedException) when calling the PutParameter operation: not authorized to perform: ssm:PutParameter on active-instance"
    exit 254
  fi
  echo '{"Version": 3, "Tier": "Standard"}'
}

# 9 節の呼び方：aws ssm get-parameter --name "$P" --output json（札を読む）
#   FAKE_ACTIVE_GET_MODE: ok（既定。値は FAKE_ACTIVE_VALUE、なければ FAKE_SELF_ID）／notfound（終了コード 254・ParameterNotFound）／
#                         fail_denied（254・権限）／fail_network（255・通信）
#                         返事の形がおかしい（終了コード 0）：bad_json（JSON でない）／no_value（Parameter はあるが Value がない）／
#                         value_number（Value が数）／value_array（配列）／value_null（null）
#                         （Value が空文字列・空白だけは、ok のまま FAKE_ACTIVE_VALUE="" や $' \t\n' で作る）
do_get_param() {
  local name="" output=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --name) [ $# -ge 2 ] || unexpected "get-parameter: --name の値がない"; name=$2; shift 2 ;;
      --output) [ $# -ge 2 ] || unexpected "get-parameter: --output の値がない"; output=$2; shift 2 ;;
      *) unexpected "get-parameter に約束外の引数: $1" ;;
    esac
  done
  [ "$name" = "${COOKSHARE_ACTIVE_PARAM:-/cookshare/active-instance}" ] || unexpected "get-parameter: --name が違う: [$name]"
  [ "$output" = "json" ] || unexpected "get-parameter: --output json がない: [$output]"
  event ACTIVE_GET
  case "${FAKE_ACTIVE_GET_MODE:-ok}" in
    ok)
      local v=${FAKE_ACTIVE_VALUE-$FAKE_SELF_ID}
      # JSON の文字列にするため、改行・タブ・復帰だけ \n \t \r に直す（空白はそのまま）
      v=${v//$'\n'/\\n}
      v=${v//$'\t'/\\t}
      v=${v//$'\r'/\\r}
      printf '{"Parameter":{"Name":"%s","Type":"String","Value":"%s","Version":3,"LastModifiedDate":"2026-11-15T00:00:00.000000+00:00","ARN":"arn:aws:ssm:ap-southeast-2:123456789012:parameter%s","DataType":"text"}}\n' "$name" "$v" "$name" ;;
    bad_json) echo 'これは JSON ではない {{{' ;;
    no_value) printf '{"Parameter":{"Name":"%s","Type":"String","Version":3}}\n' "$name" ;;
    value_number) printf '{"Parameter":{"Name":"%s","Type":"String","Value":42,"Version":3}}\n' "$name" ;;
    value_array) printf '{"Parameter":{"Name":"%s","Type":"String","Value":["%s"],"Version":3}}\n' "$name" "$FAKE_SELF_ID" ;;
    value_null) printf '{"Parameter":{"Name":"%s","Type":"String","Value":null,"Version":3}}\n' "$name" ;;
    notfound)
      errmsg "An error occurred (ParameterNotFound) when calling the GetParameter operation: "; exit 254 ;;
    fail_denied)
      errmsg "An error occurred (AccessDeniedException) when calling the GetParameter operation: User is not authorized to perform: ssm:GetParameter"; exit 254 ;;
    fail_network)
      errmsg "Could not connect to the endpoint URL: \"https://ssm.ap-southeast-2.amazonaws.com/\""; exit 255 ;;
    *) unexpected "FAKE_ACTIVE_GET_MODE が知らない値: ${FAKE_ACTIVE_GET_MODE:-}" ;;
  esac
}

do_put() {
  local name="" type="" overwrite=0 value=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --name) [ $# -ge 2 ] || unexpected "put: --name の値がない"; name=$2; shift 2 ;;
      --type) [ $# -ge 2 ] || unexpected "put: --type の値がない"; type=$2; shift 2 ;;
      --overwrite) overwrite=1; shift ;;
      --value) [ $# -ge 2 ] || unexpected "put: --value の値がない"; value=$2; shift 2 ;;
      *) unexpected "put-parameter に約束外の引数: $1" ;;
    esac
  done
  # 9 節：動かす EC2 の札を書く呼び方は、名前で見分ける（JWT_SECRET の作り直しとは別の出来事 ACTIVE_PUT）
  if [ "$name" = "${COOKSHARE_ACTIVE_PARAM:-/cookshare/active-instance}" ]; then
    do_put_active "$type" "$overwrite" "$value"
    return
  fi
  [ "$name" = "${COOKSHARE_SECRET_PARAM:-/cookshare/jwt-secret}" ] || unexpected "put: --name が違う: [$name]"
  [ "$type" = "SecureString" ] || unexpected "put: --type SecureString でない: [$type]"
  [ "$overwrite" = 1 ] || unexpected "put: --overwrite がない"
  [[ "$value" == file://* ]] || unexpected "put: --value が file:// で渡されていない（秘密を引数に出している）"
  local f=${value#file://}
  [ -r "$f" ] || unexpected "put: file:// のファイルが読めない: $f"
  event PUT
  local n
  n="$(grep -c '^PUT' "$FAKE_DIR/events.log" || true)"
  # 渡されたファイルの中身（＝新しい JWT_SECRET）・場所・権限を記録する
  cat "$f" > "$FAKE_DIR/secret.$n"
  printf '%s\n' "$f" >> "$FAKE_DIR/secret-paths.log"
  stat -c %a "$f" >> "$FAKE_DIR/secret-modes.log"
  # この時点で「印」「DB」があるか（印は最後にできるはず）
  local m=0 d=0
  if [ -e "${FAKE_STATE_DIR:-/nonexistent}/.restore-done" ]; then m=1; fi
  if [ -e "${FAKE_DB:-/nonexistent}" ]; then d=1; fi
  printf 'marker=%s db=%s\n' "$m" "$d" >> "$FAKE_DIR/put-state.log"
  if [ "${FAKE_KILL_AT:-}" = put ]; then kill_script; fi
  if [ "${FAKE_PUT_MODE:-ok}" = fail ]; then
    errmsg "An error occurred (AccessDeniedException) when calling the PutParameter operation: not authorized"
    exit 254
  fi
  echo '{"Version": 2, "Tier": "Standard"}'
}

if [ $# -lt 2 ]; then unexpected "引数が足りない: $*"; fi
case "$1 $2" in
  "s3api list-object-versions") do_list "${@:3}" ;;
  "s3api get-bucket-versioning") do_versioning "${@:3}" ;;
  "s3api head-object") do_head "${@:3}" ;;
  "s3 cp") do_cp "${@:3}" ;;
  "ssm put-parameter") do_put "${@:3}" ;;
  "ssm get-parameter") do_get_param "${@:3}" ;;
  *) unexpected "$*" ;;
esac
FAKE_AWS_EOF
  chmod +x "$T/bin/aws"
}

# ---------------------------------------------------------------------------
# 偽の df（PATH の先頭）。約束は `df -Pk "$STATE_DIR"` だけ（docs/scenarios-restore.md の 6.1「空きの確かめ」）
#   FAKE_DF_MODE: ok＝十分（既定）／low＝ほぼ空きなし／avail＝FAKE_DF_AVAIL_KB（KB）だけ空いている
# ---------------------------------------------------------------------------
install_fake_df() {
  cat > "$T/bin/df" <<'FAKE_DF_EOF'
#!/usr/bin/env bash
# 偽の df（テスト専用）
set -u
: "${FAKE_DIR:?FAKE_DIR が未設定}"
printf 'df %s\n' "$*" >> "$FAKE_DIR/df.log"
bad() {
  printf '%s\n' "df: 約束外の呼び方: $*" >> "$FAKE_DIR/unexpected.log"
  echo "fake df: 約束外の呼び方: $*" >&2
  exit 99
}
if [ $# -ne 2 ] || [ "$1" != "-Pk" ]; then bad "$*"; fi
dir=${2%/}
want=${FAKE_STATE_DIR%/}
[ "$dir" = "$want" ] || bad "調べる場所が STATE_DIR でない: [$2]（期待 $FAKE_STATE_DIR）"
case "${FAKE_DF_MODE:-ok}" in
  ok) avail=900000000 ;;
  low) avail=1 ;;
  avail) avail=${FAKE_DF_AVAIL_KB:?FAKE_DF_AVAIL_KB が未設定} ;;
  *) bad "FAKE_DF_MODE が知らない値: ${FAKE_DF_MODE:-}" ;;
esac
echo "Filesystem     1024-blocks      Used Available Capacity Mounted on"
printf 'fakefs         1000000000 %s %s 1%% %s\n' "1000" "$avail" "$2"
FAKE_DF_EOF
  chmod +x "$T/bin/df"
}

# ---------------------------------------------------------------------------
# 偽の curl（PATH の先頭。9 節：自分の EC2 の ID を IMDSv2 で取る）。約束は次の 2 回だけ（順番どおり）：
#   1) curl -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" --max-time 5 http://169.254.169.254/latest/api/token
#   2) curl -H "X-aws-ec2-metadata-token: <1 の返事>" --max-time 5 http://169.254.169.254/latest/meta-data/instance-id
#   （-s・-S・-f など、返事の形を変えないだけの旗は付いていてよい。--retry N・--retry-delay N（N は数字）も、どちらの script でも受けつける。
#     restore には付き、backup には付かないことは、場面 R57 が curl.log の引数で確かめる）
#   FAKE_IMDS_MODE: fail（既定。1 が失敗＝終了コード 7）／ok（ID は FAKE_IMDS_ID、既定 i-0abc）／
#                   empty_token（1 が成功だが空の返事）／fail_id（2 が失敗）／empty_id（2 が成功だが空の返事）
#   呼ばれたことは events.log の IMDS_TOKEN・IMDS_ID と curl.log に残る
# ---------------------------------------------------------------------------
install_fake_curl() {
  cat > "$T/bin/curl" <<'FAKE_CURL_EOF'
#!/usr/bin/env bash
# 偽の curl（テスト専用）。本物のネットワークにはつながない
set -u
: "${FAKE_DIR:?FAKE_DIR が未設定}"
printf 'curl %s\n' "$*" >> "$FAKE_DIR/curl.log"
bad() {
  printf 'curl: 約束外の呼び方: %s\n' "$*" >> "$FAKE_DIR/unexpected.log"
  echo "fake curl: 約束外の呼び方: $*" >&2
  exit 99
}
event() { printf '%s\n' "$*" >> "$FAKE_DIR/events.log"; }
norm() { local h=$1; h=${h//: /:}; printf '%s' "$h"; }
method="" url="" maxtime=""
headers=()
while [ $# -gt 0 ]; do
  case "$1" in
    -X|--request) [ $# -ge 2 ] || bad "$@"; method=$2; shift 2 ;;
    -H|--header) [ $# -ge 2 ] || bad "$@"; headers+=("$(norm "$2")"); shift 2 ;;
    -m|--max-time) [ $# -ge 2 ] || bad "$@"; maxtime=$2; shift 2 ;;
    # 再試行の旗（9 節の再レビュー）。restore だけが付ける約束だが、付いているかどうかは場面（R57）が curl.log で確かめる。値は数字だけ
    --retry|--retry-delay) { [ $# -ge 2 ] && [[ "$2" =~ ^[0-9]+$ ]]; } || bad "$@"; shift 2 ;;
    -s|-S|-f|-sS|-Ss|-fs|-sf|-fsS|-fSs|-sSf|-sfS|-Sfs|-Ssf|--silent|--show-error|--fail) shift ;;
    http://*) url=$1; shift ;;
    *) bad "$1" ;;
  esac
done
has_header() {
  local h want
  want="$(norm "$1")"
  for h in ${headers[@]+"${headers[@]}"}; do
    if [ "$h" = "$want" ]; then return 0; fi
  done
  return 1
}
token="AQAFAKEIMDSTOKEN0123456789abcdef=="
mode="${FAKE_IMDS_MODE:-fail}"
case "$url" in
  http://169.254.169.254/latest/api/token)
    event IMDS_TOKEN
    [ "$method" = PUT ] || bad "トークンは -X PUT で取る: $method"
    has_header "X-aws-ec2-metadata-token-ttl-seconds: 60" || bad "トークンに X-aws-ec2-metadata-token-ttl-seconds: 60 がない"
    [ "$maxtime" = 5 ] || bad "トークンに --max-time 5 がない: [$maxtime]"
    case "$mode" in
      fail) echo "curl: (7) Failed to connect to 169.254.169.254 port 80 (fake)" >&2; exit 7 ;;
      empty_token) exit 0 ;;
      ok|fail_id|empty_id) printf '%s' "$token" ;;
      *) bad "FAKE_IMDS_MODE が知らない値: $mode" ;;
    esac ;;
  http://169.254.169.254/latest/meta-data/instance-id)
    event IMDS_ID
    if [ -n "$method" ] && [ "$method" != GET ]; then bad "ID は GET で取る: $method"; fi
    has_header "X-aws-ec2-metadata-token: $token" || bad "ID に X-aws-ec2-metadata-token（トークンを取ってから）がない"
    [ "$maxtime" = 5 ] || bad "ID に --max-time 5 がない: [$maxtime]"
    case "$mode" in
      ok) printf '%s' "${FAKE_IMDS_ID-i-0abc}" ;;
      fail_id) echo "curl: (22) The requested URL returned error: 401 (fake)" >&2; exit 22 ;;
      empty_id) exit 0 ;;
      *) bad "ID を取る呼び出しがこの FAKE_IMDS_MODE では起きないはず: $mode" ;;
    esac ;;
  *) bad "$url" ;;
esac
FAKE_CURL_EOF
  chmod +x "$T/bin/curl"
}

# 偽の logger（PATH の先頭）。引数と標準入力を logger.log に 1 行ずつ記録するだけ
install_fake_logger() {
  cat > "$T/bin/logger" <<'FAKE_LOGGER_EOF'
#!/usr/bin/env bash
# 偽の logger（テスト専用）
set -u
: "${FAKE_DIR:?FAKE_DIR が未設定}"
printf '%s\n' "$*" >> "$FAKE_DIR/logger.log"
# 文を標準入力で渡す使い方（echo ... | logger -t tag）にも備える
if [ ! -t 0 ]; then cat >> "$FAKE_DIR/logger.log"; fi
FAKE_LOGGER_EOF
  chmod +x "$T/bin/logger"
}

# ---------------------------------------------------------------------------
# 合図の待ち（sleep で決め打ちせず、ファイルができるのを短い間隔で見る。最大 約 15 秒）
# ---------------------------------------------------------------------------
wait_for_file() {
  local f=$1 i=0
  while [ ! -e "$f" ]; do
    i=$((i + 1))
    if [ "$i" -gt 300 ]; then return 1; fi
    sleep 0.05
  done
  return 0
}

# ---------------------------------------------------------------------------
# script を動かす
# ---------------------------------------------------------------------------

# script がまだない（実装前）ときは、ここで 1 回だけ FAIL にして、そのテストを終える
need_script() {
  local f
  case "$1" in
    restore) f=$RESTORE_SH ;;
    backup) f=$BACKUP_SH ;;
    *) fail "need_script: 知らない名前 $1"; return 1 ;;
  esac
  if [ ! -f "$f" ]; then
    fail "$(basename "$f") がない（まだ実装されていない）: $f"
    return 1
  fi
  return 0
}

# 動かし方の組み立て。ログは COOKSHARE_LOG に、標準出力・標準エラーは別ファイルに取る
# 入力は /dev/null（標準入力で待たない）。timeout は止まったままにならないための保険
_build_cmd() {
  local name=$1 tag=$2 script
  case "$name" in
    restore) script=$RESTORE_SH ;;
    backup) script=$BACKUP_SH ;;
  esac
  RUN_OUT="$T/out/$tag.stdout"
  RUN_ERR="$T/out/$tag.stderr"
  RUN_LOG="${RUN_LOG_OVERRIDE:-$T/log/$name.log}"
  : > "$RUN_OUT"
  : > "$RUN_ERR"
  # 1 回の実行ごとにログを空にする（前の実行の行を数えてしまわないように）。同時実行のテストだけ KEEP_LOG=1 で残す
  if [ "${KEEP_LOG:-0}" != 1 ]; then : > "$RUN_LOG"; fi
  # script にだけ渡す環境の差しかえ（時刻のゾーンを変える場面）
  local extra=()
  if [ -n "${RUN_TZ:-}" ]; then extra+=("TZ=$RUN_TZ"); fi
  # exec する前に自分の pid を記録する（偽の aws が強制終了を再現するときに使う）
  # shellcheck disable=SC2016  # $$ と $FAKE_PIDFILE は、ここではなく起動した bash の中で展開させたい
  RUN_CMD=(timeout -k 5 "${RUN_TIMEOUT:-60}" env "PATH=$RUN_PATH" "COOKSHARE_LOG=$RUN_LOG" "${extra[@]}"
    "$BASH_BIN" -c 'echo $$ > "$FAKE_PIDFILE"; exec "$0" "$1"' "$BASH_BIN" "$script")
}

# 動かして終わるまで待つ。結果は RC・RUN_OUT・RUN_ERR・RUN_LOG
run_script() {
  local name=$1 tag=${2:-$1}
  _build_cmd "$name" "$tag"
  RC=0
  # 外側の { } 2>/dev/null は、強制終了(SIGKILL)されたときに bash が出す「Killed」の表示を画面に出さないため
  { (cd "$T" && "${RUN_CMD[@]}") </dev/null >"$RUN_OUT" 2>"$RUN_ERR" || RC=$?; } 2>/dev/null
  check_unexpected
}

# 裏で動かす（同時実行のテスト用）。BG_PID に pid、出力は tag ごとのファイル
run_script_bg() {
  local name=$1 tag=$2
  _build_cmd "$name" "$tag"
  BG_OUT="$RUN_OUT"
  BG_ERR="$RUN_ERR"
  (cd "$T" && "${RUN_CMD[@]}") </dev/null >"$BG_OUT" 2>"$BG_ERR" &
  BG_PID=$!
}

# 偽の aws が「約束外の呼び方」を見つけていたら FAIL にする
check_unexpected() {
  if [ -s "$FAKE_DIR/unexpected.log" ]; then
    fail "script が 5 節・9 節の約束にない aws・df・curl の呼び方をした: $(tr '\n' ' ' < "$FAKE_DIR/unexpected.log")"
    : > "$FAKE_DIR/unexpected.log"
  fi
}

# ---------------------------------------------------------------------------
# 偽の aws の記録を読む
# ---------------------------------------------------------------------------
count_events() {
  local n
  n="$(grep -c -E "^$1( |\$)" "$FAKE_DIR/events.log" || true)"
  echo "${n:-0}"
}

total_aws_calls() {
  wc -l < "$FAKE_DIR/calls.log" | tr -d ' '
}

# 最後に上がったファイルの場所（なければ空）
last_upload() {
  local n
  n="$(find "$FAKE_DIR/uploads" -type f | wc -l)"
  if [ "$n" -gt 0 ]; then echo "$FAKE_DIR/uploads/up.$n"; fi
}

count_uploads() {
  find "$FAKE_DIR/uploads" -type f | wc -l | tr -d ' '
}

# n 番目（1 から）に上がったファイルの場所
nth_upload() {
  echo "$FAKE_DIR/uploads/up.$1"
}

# n 番目に上がったファイルに付いていた --metadata の値の 1 つ（キーを渡す。なければ空）
upload_meta_value() { # n キー
  local raw kv
  raw="$(cat "$FAKE_DIR/upload-meta/up.$1" 2>/dev/null || true)"
  local IFS=,
  for kv in $raw; do
    if [ "${kv%%=*}" = "$2" ]; then
      printf '%s' "${kv#*=}"
      return 0
    fi
  done
  return 0
}

# 最後に上がったファイルの --metadata の値の 1 つ
last_upload_meta_value() { # キー
  upload_meta_value "$(count_uploads)" "$1"
}

# 偽の S3 の「上がったもの」を空にする（同じテストの中で何度も上げ直すとき）
reset_uploads() {
  find "$FAKE_DIR/uploads" "$FAKE_DIR/upload-meta" -type f -delete
}

# 偽の aws の記録（呼び出し・場面ごとの出来事・鍵の記録）を空にする。繰り返しの周回の頭で使う
reset_fake_logs() {
  : > "$FAKE_DIR/calls.log"
  : > "$FAKE_DIR/events.log"
  : > "$FAKE_DIR/regions.log"
  : > "$FAKE_DIR/put-state.log"
  : > "$FAKE_DIR/secret-paths.log"
  : > "$FAKE_DIR/secret-modes.log"
  : > "$FAKE_DIR/logger.log"
  : > "$FAKE_DIR/df.log"
  : > "$FAKE_DIR/active-put.log"
  : > "$FAKE_DIR/active-put-state.log"
  : > "$FAKE_DIR/curl.log"
}

# events.log の中で、ある出来事が最初に出た行番号（なければ 0）
event_line() { # 種類
  local n
  n="$(grep -n -E "^$1( |\$)" "$FAKE_DIR/events.log" | head -n 1 | cut -d: -f1 || true)"
  echo "${n:-0}"
}

# 時刻の文字列（ISO 8601）を、秒（UTC のエポック）にする。読めなければ空
iso_to_epoch() {
  sqlite3 -batch :memory: "SELECT CAST(strftime('%s', '$1') AS INTEGER);" 2>/dev/null | tr -d '\n'
}

# ---------------------------------------------------------------------------
# 検査の道具
# ---------------------------------------------------------------------------
assert_eq() { # 実際 期待 説明
  checked
  if [ "$1" != "$2" ]; then
    fail "${3:-}（期待: [$2] 実際: [$1]）"
  fi
}

assert_rc() { # 期待する終了コード
  checked
  if [ "$RC" -ne "$1" ]; then
    fail "終了コードが $1 のはずが $RC（stderr の先頭: $(head -c 300 "$RUN_ERR" 2>/dev/null | tr '\n' ' ')）"
  fi
}

assert_rc_nonzero() {
  checked
  if [ "$RC" -eq 0 ]; then
    fail "失敗の終了コード（0 以外）のはずが 0"
  elif [ "$RC" -eq 124 ] || [ "$RC" -eq 137 ]; then
    fail "script が自分では終わらず、時間切れで止められた（終了コード $RC）"
  fi
}

assert_exists() { # パス 説明
  checked
  if [ ! -e "$1" ]; then fail "$2（ない: $1）"; fi
}

assert_absent() { # パス 説明
  checked
  if [ -e "$1" ]; then fail "$2（ある: $1）"; fi
}

# 文字列の数（ファイルがなければ 0）
count_in_file() { # 文字列 ファイル
  local n
  if [ -f "$2" ]; then
    n="$(grep -c -F -- "$1" "$2" || true)"
  else
    n=0
  fi
  echo "${n:-0}"
}

assert_file_has() { # ファイル 文字列 説明
  checked
  if [ "$(count_in_file "$2" "$1")" -eq 0 ]; then
    fail "$3（$(basename "$1") に「$2」がない）"
  fi
}

assert_file_lacks() { # ファイル 文字列 説明
  checked
  if [ "$(count_in_file "$2" "$1")" -ne 0 ]; then
    fail "$3（$(basename "$1") に「$2」がある）"
  fi
}

# ディレクトリがない、または空であること（一時ファイルが残っていない）
assert_dir_empty_or_absent() { # ディレクトリ 説明
  checked
  local left
  if [ -d "$1" ]; then
    left="$(find "$1" -mindepth 1 -maxdepth 1 -printf '%f ')"
    if [ -n "$left" ]; then
      fail "$2（残っている: $left）"
    fi
  fi
}

assert_events() { # 種類 回数
  assert_eq "$(count_events "$1")" "$2" "aws の $1 の回数"
}

# ---------------------------------------------------------------------------
# DB の道具（本物の sqlite3）
# ---------------------------------------------------------------------------
db_sql() { # DB SQL
  sqlite3 -batch "$1" "$2"
}

# レシピなど入りの DB を作る。第 2 引数は目印（題名などの末尾に付く）。journal は DELETE（1 ファイル）。
# APP_TABLES の表には、どれにも 1 行以上入れる（tables_diff が、空どうしの比べで「同じ」と言わないように。2026-11-22 に第 3 段階の表にも足した）
make_db() { # パス [目印]
  local db=$1 tag=${2:-S3版}
  # 同じ場所に作り直すとき（ループの周回・前の準備の残り）に、INSERT が UNIQUE 違反で大量のエラーを出さないよう、先に消す
  rm -f -- "$db" "$db-wal" "$db-shm" "$db-journal"
  sqlite3 -batch "$db" <<SQL
$APP_SCHEMA
INSERT INTO users(id,email,password_hash,username,username_lower,display_name,created_at) VALUES
 (1,'alice.leaktest@example.com','bcrypt-LEAKTESTHASH-alice','alice','alice','アリス','2026-11-01T00:00:00Z'),
 (2,'bob.leaktest@example.com','bcrypt-LEAKTESTHASH-bob','bob','bob','ボブ','2026-11-02T00:00:00Z');
INSERT INTO recipes(id,user_id,title,description,cooking_minutes,servings,created_at,updated_at,version) VALUES
 (1,1,'カレー-$tag','おいしい',30,4,'2026-11-03T00:00:00Z','2026-11-03T00:00:00Z',1),
 (2,2,'味噌汁-$tag','',10,2,'2026-11-04T00:00:00Z','2026-11-04T00:00:00Z',1);
INSERT INTO recipe_ingredients(recipe_id,position,name,amount) VALUES (1,1,'玉ねぎ','2個'),(1,2,'にんじん','1本'),(2,1,'味噌','大さじ2');
INSERT INTO recipe_steps(recipe_id,position,body) VALUES (1,1,'切る'),(1,2,'煮る'),(2,1,'溶く');
INSERT INTO refresh_tokens(user_id,token_hash,revoked,expires_at) VALUES
 (1,'tok-a-$tag',0,'2099-01-01T00:00:00Z'),(2,'tok-b-$tag',0,'2099-01-01T00:00:00Z'),(1,'tok-c-$tag',0,'2099-01-01T00:00:00Z');
INSERT INTO revoked_tokens(jti,expires_at) VALUES ('jti-1-$tag','2099-01-01T00:00:00Z');
INSERT INTO login_attempts(email,failed_count,locked_until,updated_at) VALUES ('alice.leaktest@example.com',2,NULL,'2026-11-05T00:00:00Z');
INSERT INTO idempotency_keys(user_id,key,recipe_id,created_at) VALUES (1,'key-1',1,'2026-11-06T00:00:00Z');
INSERT INTO deleted_recipes(id,root_recipe_id,generation) VALUES (9,9,0);
INSERT INTO post_log(user_id,created_at) VALUES (1,'2026-11-06T00:00:00Z');
INSERT INTO cooks(id,user_id,recipe_id,recipe_title,result,reasons,note,created_at) VALUES
 (1,2,1,'カレー-$tag','good','','','2026-11-07T00:00:00Z'),(2,2,1,'カレー-$tag','fail','moisture','メモ-$tag','2026-11-07T00:00:01Z');
INSERT INTO cook_keys(user_id,key,cook_id) VALUES (2,'ck-$tag',1);
INSERT INTO tips(id,cook_id,recipe_id,user_id,body,created_at) VALUES (1,1,1,2,'コツ-$tag','2026-11-07T00:00:00Z');
INSERT INTO tip_thanks(tip_id,user_id) VALUES (1,1);
INSERT INTO revenge_links(recipe_id,cook_id) VALUES (2,2);
INSERT INTO wants(user_id,recipe_id,created_at) VALUES (2,1,'2026-11-07T00:00:00Z');
INSERT INTO staples(user_id,recipe_id,created_at) VALUES (1,2,'2026-11-07T00:00:00Z');
INSERT INTO photos(id,user_id,recipe_id,key,bytes,width,height,content_type,created_at) VALUES (1,1,1,'photos/0123456789abcdef0123456789abcdef.jpg',1234,640,480,'image/jpeg','2026-11-07T00:00:00Z');
INSERT INTO photo_keys(key,user_id,recipe_id,photo_json,created_at) VALUES ('pk-$tag',1,1,'{"url":"/photos/0123456789abcdef0123456789abcdef.jpg","width":640,"height":480}','2026-11-07T00:00:00Z');
INSERT INTO favorites(user_id,recipe_id,created_at) VALUES (2,1,'2026-11-07T00:00:00Z');
INSERT INTO comments(id,recipe_id,user_id,body,created_at) VALUES (1,1,2,'コメント-$tag','2026-11-07T00:00:00Z');
INSERT INTO comment_keys(user_id,key,comment_id) VALUES (2,'cm-$tag',1);
INSERT INTO follows(follower_id,followee_id,created_at) VALUES (2,1,'2026-11-07T00:00:00Z');
INSERT INTO write_log(user_id,kind,created_at) VALUES (2,'cook','2026-11-07T00:00:00Z'),(2,'tip','2026-11-07T00:00:00Z');
SQL
}

# アプリの表を 1 つ欠かした DB（第 2 引数の表を DROP する）
make_db_without_table() { # パス 表
  make_db "$1" "表欠け"
  db_sql "$1" "DROP TABLE $2;"
}

# アプリの表が 1 つもない SQLite（integrity_check は ok になる）
make_empty_sqlite() { # パス
  db_sql "$1" "CREATE TABLE unrelated(x INTEGER); INSERT INTO unrelated VALUES (1);"
}

# アプリの表（APP_TABLES の全部）はあるが、中身が 1 行もない DB（サーバーが新しく作った空の DB のつもり。integrity_check は ok）
make_empty_app_db() { # パス
  rm -f -- "$1" "$1-wal" "$1-shm" "$1-journal"
  sqlite3 -batch "$1" "$APP_SCHEMA"
}

# users の行の数を N にする（make_db の DB の利用者を増減する。ほかの表は触らない。外部キーは効かせないので孤児の行が残ってよい）
set_user_count() { # DB N
  sqlite3 -batch "$1" "
DELETE FROM users;
WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < $2)
INSERT INTO users(id,email,password_hash,username,username_lower,display_name,created_at)
  SELECT x, 'u'||x||'@example.test', 'hash-'||x, 'u'||x, 'u'||x, 'ユーザー'||x, '2026-11-01T00:00:00Z' FROM c WHERE $2 > 0;"
}

# DB に大きめの表を足して、ファイルの大きさを 100KB 以上にする（空きの確かめの境目の検査用。journal は DELETE のまま）
add_filler() { # DB
  sqlite3 -batch "$1" "CREATE TABLE filler(id INTEGER PRIMARY KEY, v TEXT); WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<3000) INSERT INTO filler(v) SELECT hex(randomblob(40)) || x FROM c;"
}

# DB のファイルの検査結果（integrity_check の出力。開けないときはその文）
integrity_of() {
  sqlite3 -batch "$1" "PRAGMA integrity_check;" 2>&1 | head -n 3 | tr '\n' ' ' | sed 's/ $//'
}

assert_integrity_ok() { # DB 説明
  assert_eq "$(integrity_of "$1")" "ok" "$2 の integrity_check"
}

# 壊れた DB を作る：大きめの表を足し、終わりのほうのページを 0xFF で塗りつぶす（ヘッダーは無事なので sqlite3 では開ける）
# 準備で壊せなかったら（integrity_check が ok のまま）テストの準備の失敗として FAIL にする
make_corrupt_db() { # パス
  local f=$1 ps pages
  make_db "$f" "壊れ版"
  sqlite3 -batch "$f" "CREATE TABLE filler(id INTEGER PRIMARY KEY, v TEXT); WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<3000) INSERT INTO filler(v) SELECT hex(randomblob(40)) || x FROM c;"
  ps="$(sqlite3 -batch "$f" 'PRAGMA page_size;')"
  pages="$(sqlite3 -batch "$f" 'PRAGMA page_count;')"
  head -c "$ps" /dev/zero | tr '\0' '\377' | dd of="$f" bs="$ps" seek=$((pages - 3)) conv=notrunc status=none
  if [ "$(integrity_of "$f")" = "ok" ]; then
    fail "（テストの準備の失敗）壊したはずの DB の integrity_check が ok のまま"
  fi
}

# 途中で切れた DB（先頭の半分だけ）
make_truncated_db() { # パス
  local f=$1 size
  make_corrupt_db "$f"
  size="$(stat -c %s "$f")"
  head -c $((size / 2)) "$f" > "$f.cut"
  cat "$f.cut" > "$f"
  rm -f -- "$f.cut"
  if [ "$(integrity_of "$f")" = "ok" ]; then
    fail "（テストの準備の失敗）切った DB の integrity_check が ok のまま"
  fi
}

# DB の表の中身を比べる（refresh_tokens 以外は丸ごと、refresh_tokens は revoked 以外）。違う表の名前を出す
tables_diff() { # DB1 DB2
  local t
  for t in "${PLAIN_TABLES[@]}"; do
    if [ "$(db_sql "$1" "SELECT * FROM $t ORDER BY 1,2;")" != "$(db_sql "$2" "SELECT * FROM $t ORDER BY 1,2;")" ]; then
      echo "$t"
      return 0
    fi
  done
  if [ "$(db_sql "$1" 'SELECT id,user_id,token_hash,expires_at FROM refresh_tokens ORDER BY id;')" != \
       "$(db_sql "$2" 'SELECT id,user_id,token_hash,expires_at FROM refresh_tokens ORDER BY id;')" ]; then
    echo "refresh_tokens"
  fi
  return 0
}

assert_same_content() { # DB1 DB2 説明
  checked
  local d
  d="$(tables_diff "$1" "$2")"
  if [ -n "$d" ]; then fail "$3（中身がちがう表: $d）"; fi
}

# refresh_tokens が全部 revoked = 1（行は消えていない）
assert_all_revoked() { # DB 期待する行数
  assert_eq "$(db_sql "$1" 'SELECT count(*) FROM refresh_tokens;')" "$2" "refresh_tokens の行数（消さずに無効にする）"
  assert_eq "$(db_sql "$1" 'SELECT count(*) FROM refresh_tokens WHERE revoked <> 1;')" "0" "revoked = 1 になっていない refresh_tokens の行数"
}

assert_has_all_tables() { # DB 説明
  checked
  local t missing=""
  for t in "${APP_TABLES[@]}"; do
    if [ "$(db_sql "$1" "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='$t';")" != 1 ]; then
      missing="$missing $t"
    fi
  done
  if [ -n "$missing" ]; then fail "$2 に表が足りない:$missing"; fi
}

# 本物の DB の場所に、DB も -wal も -shm もない
assert_no_db() {
  assert_absent "$FAKE_DB" "本物の DB の場所に何かが置かれている"
  assert_absent "$FAKE_DB-wal" "本物の DB の場所に -wal がある"
  assert_absent "$FAKE_DB-shm" "本物の DB の場所に -shm がある"
}

sha_of() {
  sha256sum "$1" | cut -d' ' -f1
}

# 「restore が DB を置こうとしている」合図（pending）を、その DB の中身の指紋つきで作る（8 節の C-1 の約束）。
# 中身は 1 行「sha256=<DB の sha256>」。restore は、pending の指紋と今の DB が一致するときだけ「再開」する
write_pending_for() { # DB
  printf 'sha256=%s\n' "$(sha_of "$1")" > "$FAKE_STATE_DIR/.restore-pending"
}

# script に書かれた表の一覧（REQUIRED_TABLES=(...) などの 1 行）を、空白区切りで返す（なければ空）
script_table_list() { # ファイル 変数名
  sed -n -E "s/^$2=\(([^)]*)\).*/\1/p" "$1" | head -n 1 | tr -s ' ' | sed 's/^ //; s/ $//'
}

# ---------------------------------------------------------------------------
# 「動いているサーバーが DB を開いている」状態（WAL）を作る
#   DB を WAL にして、読み取りの接続を開いたままにする（最後の接続が閉じると -wal が消えてしまうので、それを防ぐ）
# ---------------------------------------------------------------------------
start_holder() { # DB
  local db=$1
  HOLDER_FIFO="$T/holder.fifo"
  HOLDER_READY="$T/holder.ready"
  rm -f -- "$HOLDER_READY"
  db_sql "$db" "PRAGMA journal_mode=WAL;" > /dev/null
  mkfifo "$HOLDER_FIFO"
  sqlite3 -batch "$db" < "$HOLDER_FIFO" > /dev/null 2>&1 &
  HOLDER_PID=$!
  exec {HOLDER_FD}> "$HOLDER_FIFO"
  # 読み取りの途中（BEGIN のまま）で止めておく。準備ができたら ready ファイルを作らせる（合図）
  printf '%s\n' 'BEGIN;' 'SELECT count(*) FROM recipes;' ".shell touch '$HOLDER_READY'" >&"$HOLDER_FD"
  if ! wait_for_file "$HOLDER_READY"; then
    fail "（テストの準備の失敗）DB を開いたままの接続の合図が来ない"
  fi
}

# 開いたままの接続があるまま、WAL にだけ入る書き込みをする（-wal ができて、中身は本体にまだ入っていない）
write_wal_only_row() { # DB 題名
  sqlite3 -batch "$1" "PRAGMA wal_autocheckpoint=0; INSERT INTO recipes(user_id,title,description,created_at,updated_at,version) VALUES (1,'$2','','2026-11-07T00:00:00Z','2026-11-07T00:00:00Z',1);" > /dev/null
  if [ ! -s "$1-wal" ]; then
    fail "（テストの準備の失敗）$1-wal ができていない"
  fi
}

stop_holder() {
  if [ -n "${HOLDER_FD:-}" ]; then
    exec {HOLDER_FD}>&-
    HOLDER_FD=""
  fi
  if [ -n "${HOLDER_PID:-}" ]; then
    wait "$HOLDER_PID" 2>/dev/null || true
    HOLDER_PID=""
  fi
}

# ---------------------------------------------------------------------------
# sqlite3 だけが見つからない PATH（R17）。ほかの道具は元の PATH から橋渡しする
# ---------------------------------------------------------------------------
build_nosql_path() {
  NOSQL_DIR="$SUITE_ROOT/nosql-bin"
  if [ -d "$NOSQL_DIR" ]; then return 0; fi
  mkdir -p "$NOSQL_DIR"
  local d f b
  local -a dirs
  IFS=: read -r -a dirs <<< "$ORIG_PATH"
  for d in "${dirs[@]}"; do
    [ -d "$d" ] || continue
    for f in "$d"/*; do
      b="$(basename "$f")"
      case "$b" in sqlite3|aws) continue ;; esac
      if [ -x "$f" ] && [ ! -d "$f" ] && [ ! -e "$NOSQL_DIR/$b" ]; then
        ln -s "$f" "$NOSQL_DIR/$b"
      fi
    done
  done
}

# 裏で動かしたもの（run_script_bg）の終わりを待って、RC を決め、約束外の呼び方の確認までを run_script と同じ形にそろえる
finish_bg() { # pid
  RC=0
  wait "$1" || RC=$?
  check_unexpected
}

# 秘密（JWT_SECRET）の値：偽の aws が file:// で受け取ったファイルの中身（最後の改行は除く）
last_secret() {
  local n
  n="$(count_events PUT)"
  if [ "$n" -gt 0 ] && [ -f "$FAKE_DIR/secret.$n" ]; then
    # $(...) が最後の改行を落とす
    cat "$FAKE_DIR/secret.$n"
  fi
}

# ---------------------------------------------------------------------------
# ~/.sqliterc（R26・B16）。sqlite3 は環境変数 HOME ではなく、実行ユーザーの passwd にある home を見る
# （HOME や XDG_CONFIG_HOME を差しかえても読まれないことを Amazon Linux 2023 の sqlite 3.40 で確かめた）。
# なので、本物の home に置くしかない。使い捨ての環境（Docker）でだけ置き、script を動かすあいだだけにする
# （テスト自身の sqlite3 の出力が変わってしまわないように）。
# ---------------------------------------------------------------------------
SQLITERC_PATH=""

# .sqliterc を置く。置けたら 0。置かなかったら理由を SQLITERC_WHY に入れて 1
install_sqliterc() {
  local home
  SQLITERC_WHY=""
  home="$(getent passwd "$(id -un)" | cut -d: -f6)"
  if [ -z "$home" ] || [ ! -d "$home" ]; then SQLITERC_WHY="実行ユーザーの home が見つからない"; return 1; fi
  # 使い捨ての環境＝Docker の中か、GitHub Actions の作業機（job ごとに捨てられる）
  if [ ! -f /.dockerenv ] && [ "${GITHUB_ACTIONS:-}" != true ]; then SQLITERC_WHY="使い捨ての環境（Docker・GitHub Actions）ではないので、本物の $home に .sqliterc を置かない"; return 1; fi
  if [ -e "$home/.sqliterc" ]; then SQLITERC_WHY="$home/.sqliterc がもうある"; return 1; fi
  printf '.headers on\n.mode box\n' > "$home/.sqliterc"
  SQLITERC_PATH="$home/.sqliterc"
  # 準備の確認：置いた .sqliterc が、本当に sqlite3 の出力を変える（変わらないなら、このテストは何も守れない）
  if [ "$(sqlite3 -batch :memory: 'SELECT 1;' 2>/dev/null)" = "1" ]; then
    remove_sqliterc
    SQLITERC_WHY="（テストの準備の失敗）.sqliterc を置いても sqlite3 の出力が変わらない"
    return 2
  fi
  return 0
}

remove_sqliterc() {
  if [ -n "${SQLITERC_PATH:-}" ]; then
    rm -f -- "$SQLITERC_PATH"
    SQLITERC_PATH=""
  fi
}

# ---------------------------------------------------------------------------
# 鍵（flock）まわり。「別のプロセスが鍵を持っている」状態をテスト側で作り、待ちは合図で確かめる
#   鍵ファイルは $COOKSHARE_STATE_DIR/.backup.lock・.restore.lock（docs/scenarios-restore.md の 5.1 A1）
# ---------------------------------------------------------------------------
LOCK_HOLD_PID=""
LOCK_HOLD_RELEASE=""

# 鍵ファイルの flock を、裏のプロセスで持つ。持てたら返る（合図＝ready ファイル）。stop_lock_holder で離す
start_lock_holder() { # 鍵ファイル
  local lock=$1
  local ready="$T/lockholder.ready"
  LOCK_HOLD_RELEASE="$T/lockholder.release"
  rm -f -- "$ready" "$LOCK_HOLD_RELEASE"
  (
    exec 9> "$lock"
    flock 9 || exit 1
    : > "$ready"
    # 離す合図（release ファイル）が来るまで持つ。上限つき（約 60 秒。テストが落ちても居残らないように）。
    # sleep に fd 9 を引き継がせない（引き継ぐと、このプロセスが終わっても鍵が離れない）
    i=0
    while [ ! -e "$LOCK_HOLD_RELEASE" ] && [ "$i" -lt 1200 ]; do
      i=$((i + 1))
      sleep 0.05 9>&-
    done
  ) &
  LOCK_HOLD_PID=$!
  if ! wait_for_file "$ready"; then
    fail "（テストの準備の失敗）鍵 $(basename "$lock") を持てなかった"
  fi
}

# 持っていた鍵を離す（持っていなければ何もしない）
stop_lock_holder() {
  if [ -n "${LOCK_HOLD_PID:-}" ]; then
    if [ -n "$LOCK_HOLD_RELEASE" ]; then : > "$LOCK_HOLD_RELEASE" 2>/dev/null || true; fi
    wait "$LOCK_HOLD_PID" 2>/dev/null || true
    LOCK_HOLD_PID=""
  fi
}

# 起動してからの時間（ミリ秒）。時間を測るテストは、これで測る。壁の時計（date）は使わない：途中で合わせ直されると、
# 測った長さがずれる（2026-12-04：CI で R31c が「4889 ミリ秒で短すぎる」で 1 回落ちた。原因は確かめられていないが、
# 壁の時計のずれなら説明がつく）。/proc/uptime の 1 つ目の欄は「秒.1/100 秒」（例：12345.67）
mono_ms() {
  local u _
  read -r u _ < /proc/uptime
  u=${u/./}
  echo "$((10#$u * 10))"
}

# mono_ms がその値になるまで待つ（上限は約 30 秒）
wait_until_mono_ms() { # ミリ秒
  local i=0
  while [ "$(mono_ms)" -lt "$1" ] && [ "$i" -lt 600 ]; do
    i=$((i + 1))
    sleep 0.05
  done
}

# 壁の時計がずれた形を作る、偽の date を置く。「+%s」で始まる書式（秒・ミリ秒・ナノ秒）には、
# FAKE_DATE_SHIFT_FILE に書いたずれ（ミリ秒。負なら戻る）を足した時刻を返す。ほかの書式（ログの日付など）は本物のまま
make_fake_date() {
  local real
  real="$(PATH="$ORIG_PATH" command -v date)"
  export FAKE_DATE_SHIFT_FILE="$T/fake/date-shift-ms"
  rm -f -- "$FAKE_DATE_SHIFT_FILE"
  cat > "$T/bin/date" <<FAKE_DATE_EOF
#!/usr/bin/env bash
real='$real'
shift_ms=0
if [ -f "\$FAKE_DATE_SHIFT_FILE" ]; then shift_ms="\$(cat "\$FAKE_DATE_SHIFT_FILE")"; fi
case "\${1:-}" in
  +%s) echo "\$(( \$("\$real" +%s) + shift_ms / 1000 ))" ;;
  +%s%3N) echo "\$(( \$("\$real" +%s%3N) + shift_ms ))" ;;
  +%s%N) echo "\$(( \$("\$real" +%s%N) + shift_ms * 1000000 ))" ;;
  *) exec "\$real" "\$@" ;;
esac
FAKE_DATE_EOF
  chmod +x "$T/bin/date"
}

# そのテストの中で新しい FAIL が出ていたら、調べるためのファイルの中身を出す（落ちた理由を、CI の記録だけで読めるように）
dump_if_failed() { # 始めの FAIL の数 ファイル…
  local before=$1 f
  shift
  if [ "$CUR_FAILS" -le "$before" ]; then return 0; fi
  for f in "$@"; do
    printf '    （調べる用）%s の中身:\n' "$(basename "$f")"
    if [ -f "$f" ]; then sed 's/^/      | /' "$f"; else printf '      | （ファイルがない）\n'; fi
  done
}

# pid の子孫（子・孫…）に、名前が flock のプロセスがいるか（いれば 0）。
# flock コマンドは、鍵が取れるまでその行で止まる。鍵を持たれている間にいれば、「鍵を待っている」と見てよい
has_flock_descendant() { # pid
  local s line pid rest ppid comm p c cur="$1" next depth=0
  local -A par=() nm=()
  for s in /proc/[0-9]*/stat; do
    # 一覧を作ったあとに終わったプロセスの stat は、開く所で失敗する。その理由の行（No such file）を出さないように、
    # 開く所ごと { } で囲んで捨てる（read の後ろに 2>/dev/null を書くだけでは、開く所の失敗は捨てられない）
    { read -r line < "$s"; } 2>/dev/null || continue
    pid=${line%% *}
    comm=${line#*(}
    comm=${comm%)*}
    rest=${line#*) }
    ppid=${rest#* }
    ppid=${ppid%% *}
    par[$pid]=$ppid
    nm[$pid]=$comm
  done
  while [ "$depth" -lt 8 ]; do
    next=""
    for p in "${!par[@]}"; do
      for c in $cur; do
        if [ "${par[$p]}" = "$c" ]; then
          if [ "${nm[$p]}" = flock ]; then return 0; fi
          next="$next $p"
        fi
      done
    done
    if [ -z "$next" ]; then return 1; fi
    cur=$next
    depth=$((depth + 1))
  done
  return 1
}

# 誰かがその鍵ファイルの flock を「待っている」のが見えるのを待つ（合図）。次のどちらかが見えたら 0：
#   ・/proc/locks の「-> FLOCK … デバイス:inode」（待っている要求。この環境で出ないこともある）
#   ・待っているはずのプロセス（第 2 引数の pid）の子孫に、止まっている flock コマンドがいる
# そのプロセスが先に終わったら 2（待たずに終わった）。上限（約 5 秒）まで見えなければ 1
# （flock コマンドを使わない待ち方かもしれない。呼び出し側で、生きていて aws が増えないことを確かめる）
wait_for_lock_waiter() { # 鍵ファイル 待っているはずの pid
  local lock=$1 pid=$2 ino i=0
  ino="$(stat -c %i "$lock" 2>/dev/null || true)"
  while [ "$i" -lt 100 ]; do
    if [ -n "$ino" ] && grep -E -q -- "-> .* [0-9a-f]+:[0-9a-f]+:$ino " /proc/locks 2>/dev/null; then return 0; fi
    if has_flock_descendant "$pid"; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then return 2; fi
    i=$((i + 1))
    sleep 0.05
  done
  return 1
}

# aws の呼び出し回数が、観察のあいだ増えず、プロセスも生きたままであること（＝待っている）。観察は約 1 秒
assert_waiting() { # 待っているはずの pid 説明
  local pid=$1 base i=0
  base="$(total_aws_calls)"
  while [ "$i" -lt 20 ]; do
    if ! kill -0 "$pid" 2>/dev/null; then
      fail "$2: 待っているはずのプロセスが終わった"
      return 0
    fi
    if [ "$(total_aws_calls)" != "$base" ]; then
      fail "$2: 待っているあいだに aws が呼ばれた（$base 回 → $(total_aws_calls) 回）"
      return 0
    fi
    i=$((i + 1))
    sleep 0.05
  done
}

# 今の時刻（UTC）が、ある ISO 8601 の時刻より後になるのを待つ（秒の境目をまたぐ。上限つき・約 5 秒）
wait_until_after() { # ISO 8601 の時刻
  local base now i=0
  base="$(iso_to_epoch "$1")"
  if [ -z "$base" ]; then return 1; fi
  while [ "$i" -lt 100 ]; do
    now="$(date -u +%s)"
    if [ "$now" -gt "$base" ]; then return 0; fi
    i=$((i + 1))
    sleep 0.05
  done
  return 1
}

# ---------------------------------------------------------------------------
# 偽の sqlite3（R29・R34 用。必要なテストだけが install_fake_sqlite3 で PATH の先頭に置く）
#   ふだんは本物の sqlite3 にそのまま渡す（exec）。FAKE_SQLITE_MODE で、1 つの壊れ方だけを再現する：
#     journal_fail          … 「PRAGMA journal_mode …」だけがエラーで失敗する（切りかえが効かない）
#     journal_wal           … 「PRAGMA journal_mode …」が何もせず「wal」を返す（DELETE にならなかった）
#     journal_leave_wal     … 「PRAGMA journal_mode …」は本物を動かして「delete」を返すが、そのファイルの -wal を残す
#     lose_update_at_db     … 本物の DB の場所（FAKE_DB）に触る呼び出しの前に、revoked を 0 に戻す
#                             （置いたあとの DB で「全員ログアウト」の更新が失われた状態の再現。
#                              置く前の確かめ（restore-tmp の中）をすり抜けた失敗を、置いたあとの確かめが見つけられるか）
#     update_leave_wal      … 「UPDATE refresh_tokens …」は本物を動かすが、そのあと対象のファイルの -wal を残す
#                             （journal_mode の確かめは通り、更新のあとにだけ -wal が残る形。8 節の R42）
#     vacuum_block          … 「VACUUM INTO …」の直前で、始めた時刻（UTC の秒）を vacuum-started に書き、
#                             vacuum-release ができるまで待つ（写した時刻と VACUUM の前後を比べる。8 節の B20）
#     require_readonly_db   … 本物の DB の場所（FAKE_DB）に触る呼び出しに -readonly がなければ、約束外として 99 で落ちる（B21）
#     seq_fail              … 「UPDATE sqlite_sequence …」（番号を進める更新）だけがエラーで失敗する（R43）
#     seq_noop              … 「UPDATE sqlite_sequence …」が成功するが、足す幅を 0 にして進めない（R43c）
#   呼び出しの引数は sqlite3.log に、本物の DB に触る呼び出しは sqlite3-db.log（readonly=0/1）に残る
# ---------------------------------------------------------------------------
install_fake_sqlite3() {
  local real
  real="$(PATH="$ORIG_PATH" command -v sqlite3)"
  export FAKE_REAL_SQLITE3="$real"
  cat > "$T/bin/sqlite3" <<'FAKE_SQLITE3_EOF'
#!/usr/bin/env bash
# 偽の sqlite3（テスト専用）
set -u
: "${FAKE_DIR:?FAKE_DIR が未設定}"
real="${FAKE_REAL_SQLITE3:?FAKE_REAL_SQLITE3 が未設定}"
printf 'sqlite3 %s\n' "$*" >> "$FAKE_DIR/sqlite3.log"
mode="${FAKE_SQLITE_MODE:-}"
# 引数を見て、「journal_mode の SQL か（その直前の引数＝対象のファイル）」「本物の DB の場所に触るか」を調べる。
# target＝-batch のあとの、- で始まらない最初の引数（開くファイル）
prev="" jm_file="" has_jm=0 touches_db=0 a="" ro=0 has_update=0 has_vacuum=0 has_seq=0 target="" after_batch=0
for a in "$@"; do
  case "$a" in
    *"UPDATE sqlite_sequence"*) has_seq=1 ;;
  esac
  case "$a" in
    *journal_mode*) has_jm=1; jm_file=$prev ;;
    *"UPDATE refresh_tokens"*) has_update=1 ;;
    *"VACUUM INTO"*) has_vacuum=1 ;;
    -readonly) ro=1 ;;
  esac
  if [ "$after_batch" = 1 ] && [ -z "$target" ] && [[ "$a" != -* ]]; then target=$a; fi
  if [ "$a" = -batch ]; then after_batch=1; fi
  if [ -n "${FAKE_DB:-}" ] && [ "$a" = "$FAKE_DB" ]; then touches_db=1; fi
  prev=$a
done
if [ "$touches_db" = 1 ]; then printf 'db-call readonly=%s\n' "$ro" >> "$FAKE_DIR/sqlite3-db.log"; fi
case "$mode" in
  update_leave_wal)
    if [ "$has_update" = 1 ] && [ -n "$target" ]; then
      rc=0
      out="$("$real" "$@")" || rc=$?
      : > "$target-wal"
      if [ -n "$out" ]; then printf '%s\n' "$out"; fi
      exit "$rc"
    fi ;;
  vacuum_block)
    if [ "$has_vacuum" = 1 ]; then
      date -u +%s > "$FAKE_DIR/vacuum-started.tmp"
      mv -f "$FAKE_DIR/vacuum-started.tmp" "$FAKE_DIR/vacuum-started"
      i=0
      while [ ! -e "$FAKE_DIR/vacuum-release" ] && [ "$i" -lt 300 ]; do i=$((i + 1)); sleep 0.05; done
    fi ;;
  require_readonly_db)
    if [ "$touches_db" = 1 ] && [ "$ro" != 1 ]; then
      printf '%s\n' "sqlite3: 本物の DB を -readonly なしで開いた: $*" >> "$FAKE_DIR/unexpected.log"
      echo "fake sqlite3: 本物の DB を -readonly なしで開いた" >&2
      exit 99
    fi ;;
esac
case "$mode" in
  journal_fail)
    if [ "$has_jm" = 1 ]; then echo "Error: attempt to write a readonly database (fake)" >&2; exit 1; fi ;;
  journal_wal)
    if [ "$has_jm" = 1 ]; then echo wal; exit 0; fi ;;
  journal_leave_wal)
    if [ "$has_jm" = 1 ]; then
      rc=0
      out="$("$real" "$@")" || rc=$?
      : > "$jm_file-wal"
      printf '%s\n' "$out"
      exit "$rc"
    fi ;;
  lose_update_at_db)
    if [ "$touches_db" = 1 ] && [ -s "$FAKE_DB" ]; then
      # DB に表がなくても（0 バイトでも）エラーを無視するだけ。本物の呼び出しの出力は変えない
      "$real" -batch "$FAKE_DB" "UPDATE refresh_tokens SET revoked = 0 WHERE id = 1;" >/dev/null 2>&1 || true
    fi ;;
  seq_fail)
    if [ "$has_seq" = 1 ]; then echo "Error: disk I/O error (fake)" >&2; exit 1; fi ;;
  seq_noop)
    # 番号を進める更新が「成功の顔（終了コード 0）で、実は進めていない」状態の再現（R43c）：
    # 足す幅（10 億）を 0 に書きかえて本物へ渡す。元の seq が 10 億以上なら、「10 億以上」の確かめは通ってしまう
    if [ "$has_seq" = 1 ]; then
      newargs=()
      for a in "$@"; do newargs+=("${a//+ 1000000000 WHERE/+ 0 WHERE}"); done
      exec "$real" "${newargs[@]}"
    fi ;;
  ""|update_leave_wal|vacuum_block|require_readonly_db) ;;
  *) echo "fake sqlite3: FAKE_SQLITE_MODE が知らない値: $mode" >&2; exit 99 ;;
esac
exec "$real" "$@"
FAKE_SQLITE3_EOF
  chmod +x "$T/bin/sqlite3"
}

# ---------------------------------------------------------------------------
# 偽の rm（R33 用）。FAKE_RM_FAIL_PENDING=1 で、「印（.restore-done）ができたあと」の
# .restore-pending の削除だけが失敗する（root は権限で止められないので、道具で再現する）。それ以外は本物の rm
# ---------------------------------------------------------------------------
install_fake_rm() {
  local real
  real="$(PATH="$ORIG_PATH" command -v rm)"
  export FAKE_REAL_RM="$real"
  cat > "$T/bin/rm" <<'FAKE_RM_EOF'
#!/usr/bin/env bash
# 偽の rm（テスト専用）
set -u
real="${FAKE_REAL_RM:?FAKE_REAL_RM が未設定}"
if [ "${FAKE_RM_FAIL_PENDING:-0}" = 1 ] && [ -e "${FAKE_STATE_DIR:-/nonexistent}/.restore-done" ]; then
  for a in "$@"; do
    case "$a" in
      */.restore-pending)
        echo "rm: cannot remove '$a': Operation not permitted (fake)" >&2
        printf '%s\n' "$a" >> "${FAKE_DIR:?}/rm-failed.log"
        exit 1 ;;
    esac
  done
fi
exec "$real" "$@"
FAKE_RM_EOF
  chmod +x "$T/bin/rm"
}
