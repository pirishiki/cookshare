#!/usr/bin/env bash
# 1 時間ごとの「取る」（timer から呼ばれる。サーバーと同じユーザーで動かす）。
# 決まりは docs/infrastructure.md の 4.1 と、docs/scenarios-restore.md（5・5.1 節、6 節、6 節を上書きする 7 節、
# 7 節を上書きする 8 節、動かす EC2 の札の 9 節）。
#
# 流れ
#   戻し完了の印がなければ、何も上げずに終わる（空の DB を上げて、良い版を押し流さないため。aws も curl も呼ばない＝B35）
#   flock を「待って」取る（待たずに諦めると、止めてから 1 回取る手順が、走っている timer の分に合流しただけで終わる）
#   ロックを取ったあとで、印を見直す（待っている間に印が消えることがある）
#   自分の EC2 の ID を取る（COOKSHARE_INSTANCE_ID、空なら IMDSv2。分からなければ上げない）
#   空きを確かめる → 本物の DB を -readonly で確かめる → VACUUM INTO で一時ファイルに写す → 写しを確かめる
#   → 前回の版の利用者の数と比べる（減っていれば上げない）
#   → 動かす EC2 の札（SSM の $ACTIVE_PARAM）を読み、自分の ID と同じときだけ（9 節）→ S3 に 1 回だけ上げる
#   上がったら「backup ok」を 1 行書く。成功しても失敗しても一時ファイルは消す
#
# 札（9 節）の組み合わせ（印があり、ロックも取れたあと）
#   自分の ID が分からない          … 上げない（backup failed）
#   札が自分の ID と同じ            … 上げる（前後の空白・タブ・改行だけ取って比べる。大文字小文字は区別する）
#   札が別の ID・空                 … 上げない（backup failed。古い EC2 が新しい EC2 のデータを上書きしないため）
#   札がない（ParameterNotFound）   … 上げない（backup failed。理由は「札がない」）
#   札を読めない（権限・通信・返事が読めない）… 上げない（backup failed。理由は「読めない」。「札がない」と混ぜない）
# 失敗のときは「backup failed: <理由>」を出して終了コード 1。
set -euo pipefail
# 関数の中で失敗したときも ERR の trap が働くようにする（set -euo と同じ行に書くと S2 の検査が読めないので別の行）
set -E

# ---------------------------------------------------------------------------
# 設定（環境変数。既定値は本番の値）
# ---------------------------------------------------------------------------
BUCKET="${COOKSHARE_BACKUP_BUCKET:-}"
KEY="${COOKSHARE_BACKUP_KEY:-backups/cookshare.db}"
STATE_DIR="${COOKSHARE_STATE_DIR:-/var/lib/cookshare}"
DB="${COOKSHARE_DB:-$STATE_DIR/cookshare.db}"
LOG_FILE="${COOKSHARE_LOG:-/var/log/cookshare/backup.log}"
# 動かす EC2 の札（9 節）。値は EC2 の ID。自分の ID は COOKSHARE_INSTANCE_ID、空なら IMDSv2 で取る
ACTIVE_PARAM="${COOKSHARE_ACTIVE_PARAM:-/cookshare/active-instance}"
SELF_ID="${COOKSHARE_INSTANCE_ID:-}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-2}"
# aws が詰まっても無期限に待たない（oneshot の unit が止まったままになる）。通常の API と、DB の転送で分ける（秒）
AWS_TIMEOUT="${COOKSHARE_AWS_TIMEOUT:-60}"
AWS_COPY_TIMEOUT="${COOKSHARE_AWS_COPY_TIMEOUT:-300}"
# ロックを待つ上限（秒）。前の backup や restore が終わるまで待つが、永久には待たない（backup のロックは 1 つだけ）。
# 既定値での最長は「待ち 300 ＋ aws 1 回ごとの上限（timeout の -k 10 秒つき）の合計：head-object・札の 2 回が 60＋10、
# アップロード 300＋10 ＋ IMDS（curl --max-time 5 を 2 回）10 ＝ 760 秒」（ほかに写しの時間）で、
# unit の TimeoutStartSec（backup 20 分＝1200 秒）より十分短い（札を足す前は 680 秒）
# （待ちの途中で systemd に殺されると、trap が動かず失敗の行が出ない。docs/scenarios-restore.md の 7.1・8.1。
# この不等式は scripts/test の R31b が、script と infra/app/user_data.sh.tftpl の値から計算して確かめる）
LOCK_WAIT="${COOKSHARE_LOCK_WAIT:-300}"

MARKER="$STATE_DIR/.restore-done"
TMP_DIR="$STATE_DIR/backup-tmp"
# 上げる DB に必ずある表（restore.sh と同じ一覧。8 節の C-2）。backend/store.go が作る表（schema と migrate）は、ここか ADDED_LATER_TABLES の、
# ちょうどどちらか 1 つに書く。表を足すときは ADDED_LATER_TABLES に足す（手順は docs/infrastructure.md の 4.5）。
# 「必須の名前がすべてある」で確かめ、数の「ちょうど」では比べない
REQUIRED_TABLES=(users refresh_tokens revoked_tokens login_attempts recipes recipe_ingredients recipe_steps idempotency_keys)
# shellcheck disable=SC2034  # 確かめには使わない。表の分け方の一覧として、テストが読む
ADDED_LATER_TABLES=(deleted_recipes post_log cooks cook_keys tips write_log tip_thanks revenge_links wants staples photos photo_keys favorites comments comment_keys follows)

# ---------------------------------------------------------------------------
# ログ
# ---------------------------------------------------------------------------
FAILURE_LOGGED=0
ERR_INFO=""

# 1 行を、標準出力（$2 が err なら標準エラー）とログファイルに出す。
# ログのファイルに書けなかったとき（ディレクトリがない・権限・ディスク満杯）は、失敗の行を
# logger（あれば）にも出す。logger の行は journal に残るだけで、CloudWatch には届かない（エージェントが送るのはログのファイルだけ）。
# アラームは鳴らないので、人が journalctl で理由を読むための控え（知らせは、3 時間 backup ok がないことで届く＝backup-missing）。
log_line() { # 文 [err]
  local line wrote=1
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $1"
  if [ "${2:-}" = err ]; then
    printf '%s\n' "$line" >&2
  else
    printf '%s\n' "$line"
  fi
  # ディレクトリの有無を先に見ずに、書いてみて成否で決める（書けない理由は何でもよい）
  { printf '%s\n' "$line" >> "$LOG_FILE"; } 2>/dev/null || wrote=0
  if [ "$wrote" -eq 0 ] && [ "${2:-}" = err ] && command -v logger >/dev/null 2>&1; then
    logger -t cookshare-backup -- "$line" >/dev/null 2>&1 || true
  fi
}

# 失敗。「backup failed」の行は 1 行だけ。DB の中身は書かない（理由は固定の文と、sqlite3 の短いエラーだけ）
die() {
  if [ "$FAILURE_LOGGED" -eq 0 ]; then
    FAILURE_LOGGED=1
    log_line "backup failed: $(printf '%s' "$*" | tr '\n' ' ')" err
  fi
  exit 1
}

# ---------------------------------------------------------------------------
# 後始末（成功しても失敗しても、今回の一時ファイルを消す）
# ---------------------------------------------------------------------------
SNAPSHOT=""
ERR_FILE=""
cleanup() {
  local rc=$?
  if [ -n "$SNAPSHOT" ]; then
    rm -f -- "$SNAPSHOT" "$SNAPSHOT-journal" "$SNAPSHOT-wal" "$SNAPSHOT-shm"
  fi
  if [ -n "$ERR_FILE" ]; then rm -f -- "$ERR_FILE"; fi
  # die を通らずに止まった（想定外のエラー）ときも、黙らずに 1 行出す
  if [ "$rc" -ne 0 ] && [ "$FAILURE_LOGGED" -eq 0 ]; then
    FAILURE_LOGGED=1
    log_line "backup failed: 想定外のエラー（終了コード $rc。$ERR_INFO）" err
  fi
  return 0
}

trap 'ERR_INFO="行 $LINENO: $BASH_COMMAND"' ERR
trap cleanup EXIT
# systemd の停止（TERM）などでも EXIT の後始末が走るようにする
trap 'exit 143' TERM INT HUP

# ---------------------------------------------------------------------------
# 部品
# ---------------------------------------------------------------------------

# sqlite3 の呼び出しは全部ここを通す。-init /dev/null で ~/.sqliterc を読ませない
# （.headers on・.mode box などで出力の形が変わると、数字や ok の比べが黙ってずれるため）
sq() {
  sqlite3 -init /dev/null -batch "$@"
}

# SQL の文字列リテラルに入れる値の ' を '' にする
sql_quote() {
  local s=$1
  printf '%s' "${s//\'/\'\'}"
}

# 数字（0 以上の整数）だけか。sqlite3・df が想定外の出力をしたとき、数として比べて黙ってずれないようにする。
# 桁数は 15 桁まで：それより長いと bash の整数（64 ビット）からあふれ、[ -lt ] がエラーになる。
# if の中のエラーは set -e で止まらないので、比べが黙って外れる（7.1）。長すぎるものは数字として扱わない
is_number() {
  [[ "${1:-}" =~ ^[0-9]{1,15}$ ]]
}

# 必須の表の一覧を SQL の VALUES の中身にする（('a'),('b'),...）
required_values() {
  local t out=""
  for t in "${REQUIRED_TABLES[@]}"; do
    out="${out}('${t}'),"
  done
  printf '%s' "${out%,}"
}

# aws を呼ぶ（stdin は /dev/null・timeout つき）。標準出力は AWS_OUT、標準エラーの全文は AWS_ERR_ALL、
# 先頭 1 行は AWS_ERR に入れる。戻り値は aws の終了コード（timeout で止めたときは 124）。
# 標準エラーは捨てずに、失敗の理由として die に渡せるようにする
AWS_OUT=""
AWS_ERR=""
AWS_ERR_ALL=""
run_aws() { # 秒数 aws の引数...
  local secs=$1 rc=0
  shift
  : > "$ERR_FILE"
  AWS_OUT="$(timeout -k 10 "$secs" aws "$@" 2>"$ERR_FILE" < /dev/null)" || rc=$?
  AWS_ERR_ALL="$(head -c 2000 "$ERR_FILE")"
  AWS_ERR="$(printf '%s\n' "$AWS_ERR_ALL" | head -n 1 | cut -c 1-300)"
  if [ "$rc" -eq 124 ] && [ -z "$AWS_ERR" ]; then AWS_ERR="aws が ${secs} 秒で終わらず、時間切れにしました"; fi
  return "$rc"
}

# 失敗の理由（aws の標準エラーの先頭 1 行）を、あれば「: 理由」の形で返す
aws_reason() {
  if [ -n "$AWS_ERR" ]; then printf ': %s' "$AWS_ERR"; fi
}

# 自分の EC2 の ID を SELF_ID に入れる（9 節。restore.sh と同じ決まり）。COOKSHARE_INSTANCE_ID があればそれ、なければ IMDSv2
# （トークンを PUT で取ってから ID を GET。どちらも --max-time 5）。取れない・形がちがうときは上げずに止まる
resolve_self_id() {
  local tok rc=0
  if [ -z "$SELF_ID" ]; then
    command -v curl >/dev/null 2>&1 || die "この EC2 の ID が分かりません（COOKSHARE_INSTANCE_ID が空で、IMDS に聞く curl コマンドが見つかりません）。動かす EC2 の札と比べられないため上げません"
    tok="$(curl -fsS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" --max-time 5 \
      http://169.254.169.254/latest/api/token 2>/dev/null)" || rc=$?
    [ "$rc" -eq 0 ] || die "この EC2 の ID が分かりません（IMDS のトークンを取れませんでした。curl の終了コード $rc）。動かす EC2 の札と比べられないため上げません"
    [ -n "$tok" ] || die "この EC2 の ID が分かりません（IMDS のトークンが空でした）。動かす EC2 の札と比べられないため上げません"
    SELF_ID="$(curl -fsS -H "X-aws-ec2-metadata-token: $tok" --max-time 5 \
      http://169.254.169.254/latest/meta-data/instance-id 2>/dev/null)" || rc=$?
    tok=""
    [ "$rc" -eq 0 ] || die "この EC2 の ID が分かりません（IMDS から instance-id を取れませんでした。curl の終了コード $rc）。動かす EC2 の札と比べられないため上げません"
    [ -n "$SELF_ID" ] || die "この EC2 の ID が分かりません（IMDS の instance-id が空でした）。動かす EC2 の札と比べられないため上げません"
  fi
  [[ "$SELF_ID" =~ ^i-[0-9a-f]{1,32}$ ]] \
    || die "この EC2 の ID の形がちがいます（i- と 16 進数のはず: $(printf '%s' "$SELF_ID" | head -n 1 | cut -c 1-50)）。動かす EC2 の札と比べられないため上げません"
}

# 動かす EC2 の札を読み、自分の ID と同じでなければ止まる（9 節）。S3 に上げる直前に 1 回だけ呼ぶ。
# 「札がない」（終了コード 254 ＋ 標準エラーに ParameterNotFound）と「読めない」（それ以外の失敗・読めない返事）は、
# 理由の文を分ける（head-object の「前回なし」と「取れない」と同じ区別）
check_active() {
  local rc=0 res v
  run_aws "$AWS_TIMEOUT" ssm get-parameter --name "$ACTIVE_PARAM" --output json || rc=$?
  if [ "$rc" -ne 0 ]; then
    if [ "$rc" -eq 254 ] && [[ "$AWS_ERR_ALL" == *ParameterNotFound* ]]; then
      die "動かす EC2 の札がないため上げません（$ACTIVE_PARAM。restore が札を書いていない・札が消されています。この EC2 は $SELF_ID）$(aws_reason)"
    fi
    die "動かす EC2 の札（$ACTIVE_PARAM）を読めないため上げません（権限・通信を確かめてください。「札なし」とは区別して止まります）$(aws_reason)"
  fi
  # 値が文字列のときだけ「v:」を前に付けて返させる（値がない・文字列でない・JSON でないを、空の値と混ぜない）
  res="$(sq :memory: "WITH s(j) AS (SELECT '$(sql_quote "$AWS_OUT")') SELECT CASE WHEN NOT json_valid(j) THEN 'invalid' WHEN json_type(j, '\$.Parameter.Value') = 'text' THEN 'v:' || json_extract(j, '\$.Parameter.Value') ELSE 'novalue' END FROM s;")" \
    || die "動かす EC2 の札（$ACTIVE_PARAM）の返事を読めないため上げません（sqlite3 の JSON 関数が失敗しました）"
  case "$res" in
    v:*) v="${res#v:}" ;;
    *) die "動かす EC2 の札（$ACTIVE_PARAM）の返事を読めないため上げません（返事の形がちがいます: $(printf '%s' "$res" | head -n 1 | cut -c 1-20)）" ;;
  esac
  # 前後の空白・タブ・改行だけを取る（値の途中の空白は取らない。大文字小文字は区別する）
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  if [ -z "$v" ]; then
    die "動かす EC2 の札（$ACTIVE_PARAM）の値が空のため上げません。この EC2 は $SELF_ID です"
  fi
  if [ "$v" != "$SELF_ID" ]; then
    die "動かす EC2 の札（$ACTIVE_PARAM）が別の EC2（$(printf '%s' "$v" | tr '\n' ' ' | cut -c 1-64)）を指しているため上げません。この EC2 は $SELF_ID です（作り直しで残った古い EC2 が、新しい EC2 のデータを古い DB で上書きしないため）"
  fi
}

# integrity_check が ok か（ok でなければ止まる）。$1 のあとに sqlite3 のオプション（-readonly など）を渡せる
check_integrity() { # ファイル 呼び名 [sqlite3 のオプション...]
  local f=$1 label=$2 res
  shift 2
  res="$(sq "$@" "$f" ".timeout 5000" "PRAGMA integrity_check;" 2>&1)" \
    || die "$label を SQLite として開けませんでした: $(printf '%s' "$res" | head -n 1 | cut -c 1-200)"
  if [ "$res" != "ok" ]; then
    die "$label の integrity_check が ok ではありません: $(printf '%s' "$res" | head -n 1 | cut -c 1-200)"
  fi
}

# 必須の表が全部あるか（なければ止まる）。空の SQLite は integrity_check が ok になるので、これで見分ける。
# 足りない表を「数|名前 名前…」の 1 行で返させる（全部あれば「0|」）。数の「ちょうど」では比べない（8 節の C-2）
check_tables() { # ファイル 呼び名
  local res n
  res="$(sq "$1" ".timeout 5000" "WITH req(n) AS (VALUES $(required_values)) SELECT count(*) || '|' || coalesce(group_concat(n, ' '), '') FROM req WHERE n NOT IN (SELECT name FROM sqlite_master WHERE type = 'table');")" \
    || die "$2 の表の一覧を読めませんでした"
  n="${res%%|*}"
  # 「全部ある」を空の出力で決めない（数字と区切りの形を確かめる）
  if [[ "$res" != *"|"* ]] || ! is_number "$n"; then
    die "$2 の表の確かめの出力の形がちがいます"
  fi
  if [ "$n" != 0 ]; then
    die "$2 にアプリの必須の表が足りません（足りない表: $(printf '%s' "${res#*|}" | cut -c 1-200)）。良い版を押し流さないため上げません"
  fi
}

# ---------------------------------------------------------------------------
# 前提の確認
# ---------------------------------------------------------------------------
[ -n "$BUCKET" ] || die "COOKSHARE_BACKUP_BUCKET が未設定か空です"
[ -n "$STATE_DIR" ] || die "COOKSHARE_STATE_DIR が空です"
is_number "$LOCK_WAIT" || die "COOKSHARE_LOCK_WAIT が数字ではありません"
is_number "$AWS_TIMEOUT" || die "COOKSHARE_AWS_TIMEOUT が数字ではありません"
is_number "$AWS_COPY_TIMEOUT" || die "COOKSHARE_AWS_COPY_TIMEOUT が数字ではありません"
[ -n "$ACTIVE_PARAM" ] || die "COOKSHARE_ACTIVE_PARAM が空です"

# 戻し完了の印がなければ、何も上げずに終わる（失敗ではない。backup ok も書かない）。
# ロックを待つ前の早い見切り。ロックを取ったあとでもう一度見る
skip_without_marker() {
  if [ ! -e "$MARKER" ]; then
    log_line "backup skipped: 戻し完了の印（$MARKER）がないため、何も上げません"
    exit 0
  fi
}
skip_without_marker

command -v sqlite3 >/dev/null 2>&1 || die "sqlite3 コマンドが見つかりません"
command -v flock >/dev/null 2>&1 || die "flock コマンドが見つかりません"
command -v aws >/dev/null 2>&1 || die "aws コマンドが見つかりません"
command -v timeout >/dev/null 2>&1 || die "timeout コマンドが見つかりません"
command -v df >/dev/null 2>&1 || die "df コマンドが見つかりません"

# 2 つ同時に動かさない（A1）。-w で「待つ」：待たずに諦めると、「止めてから 1 回取る」手順（5.1・5.2）が、
# 走っている timer の backup に合流しただけで終わり、止める前の写しが残る。
# 待ったあとは、自分の写しを新しく作って上げる（前の写しを使い回さない）
{ exec 9>> "$STATE_DIR/.backup.lock"; } 2>/dev/null || die "ロックのファイル $STATE_DIR/.backup.lock を開けませんでした"
flock -w "$LOCK_WAIT" 9 || die "ロックを ${LOCK_WAIT} 秒待ちましたが取れませんでした（ほかの backup か restore が動いています）"

# 待っている間に、4.4 の手作業で印が消されたかもしれない（古い DB を上げて、選んだ版を押し流さないため）
skip_without_marker

# 自分の EC2 の ID（9 節）。写す前に取る（分からなければ、写しても上げられない）
resolve_self_id

# 本物の DB がなければ失敗（sqlite3 に開かせると空の DB を作ってしまうので、先に自分で見る。-readonly でも二重に守る）
[ -f "$DB" ] || die "DB のファイルがありません"

# ---------------------------------------------------------------------------
# 1. 前回の失敗で残った一時ファイル（毎回ちがう名前）を掃除する
#    flock を持っているので、ほかの backup の一時ファイルを消す心配はない
# ---------------------------------------------------------------------------
mkdir -p -- "$TMP_DIR"
ERR_FILE="$TMP_DIR/aws-stderr.$$"
find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type f \( -name 'backup.??????*' -o -name 'aws-stderr.*' \) -delete

# ---------------------------------------------------------------------------
# 2. 写す前に、ディスクの空きを確かめる。
#    VACUUM INTO の写しで STATE_DIR のディスクが一杯になると、サーバー自身の書き込みが失敗する。
#    写しは DB（と、まだ本体に入っていない -wal）より大きくならないので、その 1.2 倍を目安にする
# ---------------------------------------------------------------------------
DB_SIZE="$(stat -c %s "$DB")" || die "DB の大きさを調べられませんでした"
WAL_SIZE=0
if [ -f "$DB-wal" ]; then WAL_SIZE="$(stat -c %s "$DB-wal")" || die "-wal の大きさを調べられませんでした"; fi
is_number "$DB_SIZE" || die "DB の大きさの出力が数字ではありません"
is_number "$WAL_SIZE" || die "-wal の大きさの出力が数字ではありません"
NEED_BYTES=$((10#$DB_SIZE + 10#$WAL_SIZE))
DF_OUT="$(df -Pk "$STATE_DIR")" || die "ディスクの空きを調べられませんでした（df -Pk $STATE_DIR）"
# df -P の 2 行目の 4 つ目が空き（KB）
AVAIL_KB="$(printf '%s\n' "$DF_OUT" | sed -n '2p' | tr -s ' ' | cut -d' ' -f4)"
is_number "$AVAIL_KB" || die "ディスクの空きを数字として読めませんでした（df の出力: $(printf '%s' "$DF_OUT" | tail -n 1 | cut -c 1-100)）"
# 空き（バイト）≧ 大きさ × 1.2 を、小数を使わず「空き（KB）≧ 大きさ × 12 ÷ 10240 の切り上げ」で比べる
# （空き × 10240 の形にすると、15 桁の空きで 64 ビットからあふれる。10# は先頭 0 を 8 進数と読まないため）
if [ "$((10#$AVAIL_KB))" -lt "$(( (NEED_BYTES * 12 + 10239) / 10240 ))" ]; then
  die "ディスクの空きが足りません（空き ${AVAIL_KB} KB。DB は ${NEED_BYTES} バイトで、写しに 1.2 倍の空きが要ります）。写さず・上げません"
fi

# ---------------------------------------------------------------------------
# 3. 本物の DB を確かめる。
#    壊れた DB を VACUUM INTO すると、壊れたところを飛ばした「見かけは正常な写し」ができうるので、
#    写す前に本物のほうも見る。-readonly：DB が消えていたとき、空のファイルを作らない
# ---------------------------------------------------------------------------
check_integrity "$DB" "本物の DB" -readonly

# ---------------------------------------------------------------------------
# 4. VACUUM INTO で一時ファイルに写す（WAL 方式でも、動いているサーバーと同時に取れる）
#    mktemp が 0600 の空のファイルを作る（VACUUM INTO は、無いか空のファイルにだけ書ける）
# ---------------------------------------------------------------------------
SNAPSHOT="$(mktemp "$TMP_DIR/backup.XXXXXX")" || die "一時ファイルを作れませんでした"
# 写した時刻（UTC・ISO 8601）。手元のタイムゾーンに左右されないよう -u。写す直前に取る
SNAPSHOT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
sq -readonly "$DB" ".timeout 5000" "VACUUM INTO '$(sql_quote "$SNAPSHOT")';" \
  || die "VACUUM INTO に失敗しました"

# ---------------------------------------------------------------------------
# 5. 写しを確かめる。ok で、アプリの表がそろっているときだけ上げる
# ---------------------------------------------------------------------------
check_integrity "$SNAPSHOT" "写した DB"
check_tables "$SNAPSHOT" "写した DB"
USERS="$(sq "$SNAPSHOT" "SELECT count(*) FROM users;")" || die "写した DB の利用者の数を数えられませんでした"
is_number "$USERS" || die "写した DB の利用者の数の出力が数字ではありません"

# ---------------------------------------------------------------------------
# 6. 前回の版と比べる。今の写しの利用者が前回より少なければ上げない。
#    印があるのに DB が消えて、サーバーが空の DB を作ったとき、それが今の版になって良い版を押し流すのを防ぐ
#    （アプリには利用者を消す機能がない）。前回がない（404）・前回に users がないときは比べない
# ---------------------------------------------------------------------------
HEAD_RC=0
run_aws "$AWS_TIMEOUT" s3api head-object --bucket "$BUCKET" --key "$KEY" --output json || HEAD_RC=$?
if [ "$HEAD_RC" -eq 0 ]; then
  HEAD_JSON="$AWS_OUT"
  PREV_USERS="$(sq :memory: "SELECT CASE WHEN json_valid('$(sql_quote "$HEAD_JSON")') THEN coalesce(json_extract('$(sql_quote "$HEAD_JSON")', '\$.Metadata.users'), '') ELSE 'invalid' END;")" \
    || die "前回の版のメタデータを読めませんでした"
  if [ "$PREV_USERS" = "invalid" ]; then
    die "前回の版の head-object の返事が JSON として読めませんでした"
  fi
  if [ -n "$PREV_USERS" ]; then
    # 数字でない users を「比べない」にすると、安全の確認が黙って外れる。止めて人に見てもらう
    is_number "$PREV_USERS" || die "前回の版のメタデータ users が数字ではありません（$(printf '%s' "$PREV_USERS" | cut -c 1-50)）"
    # 10# を付けて 10 進数として比べる（先頭に 0 が付く 08・09 を 8 進数と読んで、エラーや誤った比べにならないように）
    if [ $((10#$USERS)) -lt $((10#$PREV_USERS)) ]; then
      die "今の写しの利用者の数（$USERS）が、前回の版（$PREV_USERS）より少ないため上げません。DB が作り直された・巻き戻されたおそれがあります（良い版を押し流さないため）"
    fi
  fi
elif [ "$HEAD_RC" -eq 254 ] && [[ "$AWS_ERR_ALL" == *404* ]] && [[ "$AWS_ERR_ALL" == *"Not Found"* ]]; then
  # 終了コード 254・標準エラーに 404 と Not Found＝前回の版がない（最初のバックアップ）。権限・通信の失敗とは区別する
  :
else
  die "前回の版のメタデータ（head-object）を取れませんでした。「前回なし」とは区別して上げません$(aws_reason)"
fi

# ---------------------------------------------------------------------------
# 7. 動かす EC2 の札を読み、自分の ID と同じときだけ上げる（9 節。上げる直前に 1 回。
#    早く読むほど、新しい EC2 の restore が札を書いたあとに古い EC2 が上げる窓が広がる）
# ---------------------------------------------------------------------------
check_active

# ---------------------------------------------------------------------------
# 8. S3 に 1 回だけ上げる。上がったら backup ok
#    メタデータ：snapshot-at（写した時刻）と users（次回の比べ用）
# ---------------------------------------------------------------------------
SIZE="$(stat -c %s "$SNAPSHOT")"
run_aws "$AWS_COPY_TIMEOUT" s3 cp --only-show-errors --metadata "snapshot-at=$SNAPSHOT_AT,users=$USERS" \
  "$SNAPSHOT" "s3://$BUCKET/$KEY" \
  || die "S3 へのアップロードに失敗しました$(aws_reason)"
log_line "backup ok (s3://$BUCKET/$KEY, ${SIZE} bytes, users=$USERS)"
