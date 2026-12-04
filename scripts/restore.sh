#!/usr/bin/env bash
# 起動のたびに動く「戻し」（cookshare-restore.service の oneshot から呼ばれる）。
# 決まりは docs/infrastructure.md の 4.2 と、docs/scenarios-restore.md（5・5.1 節、6 節、6 節を上書きする 7 節、
# 7 節を上書きする 8 節、動かす EC2 の札の 9 節）。
#
# 3 つの合図の意味（1 つに決めておく。意味が曖昧だと、手作業で同じ状態を作ったときに黙って別の動きをする）
#   印（M）＝$STATE_DIR/.restore-done … この EC2 の DB は確かめ済みで、サーバーを動かしてよい。必ず最後に作る
#   pending（P）＝$STATE_DIR/.restore-pending … いま restore が DB を置こうとしている（置く前に作り、印のあとに消す）。
#     中身は「sha256=<置く DB の sha256>」の 1 行（8 節）。いまの DB がこの指紋と同じときだけ「自分が置いたもの」とみなす
#   札（A）＝SSM の $ACTIVE_PARAM（既定 /cookshare/active-instance）… いま動かす EC2 の ID。backup は札が自分の ID の
#     ときだけ S3 に上げる（9 節。EC2 の作り直しで残った古い EC2 が、新しい EC2 のデータを古い DB で上書きしないため）。
#     restore は、JWT_SECRET の作り直しのあと・印の前に、自分の ID を書く（通常の戻し・空の DB で始める・再開の 3 つとも）。
#     書けなければ印を作らずに止まる。自分の ID（COOKSHARE_INSTANCE_ID、空なら IMDSv2）は、取り消せない処理
#     （JWT_SECRET の作り直し・DB を置く）より前に取る（R56。取れなければ何も変えずに止まる）
#
# 状態の組み合わせ表（docs/scenarios-restore.md 6.4・8.2・9 節）
#   M あり・P なし                  … 何もしない（aws も curl も呼ばない。札にも触らない＝R54）
#   M あり・P あり                  … P だけを消して終わる（残すと、4.4 で印だけ消したとき「途中の跡」と誤認する）
#   M なし・自分の ID が分からない  … 止まる（下のどの行よりも先。何も変えない＝R56）
#   M なし・D なし・P どちらでも    … 通常の戻し（S3 を調べる。古い -wal・-shm は消す）→ 鍵 → 札 → 印
#   M なし・D あり・P あり・指紋が同じ … DB が確かめて OK なら、鍵の作り直し → 札 → 印。壊れていればダウンロードからやり直す
#   M なし・D あり・P あり・指紋がちがう … 止まる（置いたあとにサーバーが書いた・手で置いた DB。4.4 で退避を忘れた）
#   M なし・D あり・P なし          … 止まる（自分が置いた DB ではない。手作業の途中かもしれない）
#   札を書けない（どの経路でも）    … 止まる（印なし。DB を置いたあとなら pending が残り、次の起動で再開する＝R53）
# 止まるときは「restore failed: <理由>」を 1 行出して終了コード 1。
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
SERVICE_USER="${COOKSHARE_SERVICE_USER:-cookshare}"
SECRET_PARAM="${COOKSHARE_SECRET_PARAM:-/cookshare/jwt-secret}"
# 動かす EC2 の札（9 節）。値は EC2 の ID（秘密ではないので String）
ACTIVE_PARAM="${COOKSHARE_ACTIVE_PARAM:-/cookshare/active-instance}"
# 自分の EC2 の ID。空なら IMDSv2 で取る（本番の unit は渡さない。テストは決まった値を入れる）
SELF_ID="${COOKSHARE_INSTANCE_ID:-}"
LOG_FILE="${COOKSHARE_LOG:-/var/log/cookshare/restore.log}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-ap-southeast-2}"
# aws が詰まっても無期限に待たない（oneshot の unit が止まったままになる）。通常の API と、DB の転送で分ける（秒）
AWS_TIMEOUT="${COOKSHARE_AWS_TIMEOUT:-60}"
AWS_COPY_TIMEOUT="${COOKSHARE_AWS_COPY_TIMEOUT:-300}"
# ロックを待つ上限（秒）。2 つのロック（.restore.lock と .backup.lock）を**合わせて**この時間まで待つ（締切を共有する。
# 1 つ目で使った時間を引いた残りで 2 つ目を待つ）。backup が動いている間は待つが、永久には待たない。
# 既定値での最長は「待ち 300 ＋ aws 1 回ごとの上限（timeout の -k 10 秒つき）の合計：一覧・バージョン管理・鍵・札の 4 回が
# 60＋10、ダウンロードが 300＋10 ＋ IMDS（curl --max-time 5 に --retry 2 --retry-delay 1。1 回の最悪は 5×3＋待ち 2 ＝ 17 秒、
# 2 回で 34 秒）＝ 924 秒」で、unit の TimeoutStartSec
# （restore 17 分＝1020 秒）より短い（924＋60＝984 ≦ 1020。札を足す前は 820 秒・15 分だった）。
# 待ちの途中で systemd に殺されると、trap が動かず失敗の行が出ないため（docs/scenarios-restore.md の 7.1・8.1。
# この不等式は scripts/test の R31b が、script と infra/app/user_data.sh.tftpl の値から計算して確かめる）
LOCK_WAIT="${COOKSHARE_LOCK_WAIT:-300}"
# 起動してからの時間を読むファイル（ロックの締切の計算に使う。下の now_ms）。**本番では設定しない**（/proc/uptime のまま）。
# テストが「読めない・形がちがう」場面を作るために差しかえる（R31e）。読めなければ、鍵を取る前に止まる
UPTIME_FILE="${COOKSHARE_UPTIME_FILE:-/proc/uptime}"

MARKER="$STATE_DIR/.restore-done"
PENDING="$STATE_DIR/.restore-pending"
TMP_DIR="$STATE_DIR/restore-tmp"
# 戻す DB に必ずある表（8 節の C-2）。backend/store.go が作る表（schema と migrate）は、ここか ADDED_LATER_TABLES の、ちょうどどちらか 1 つに書く。
# 「必須の名前がすべてある」で確かめ、数の「ちょうど」では比べない（知らない表が増えていても戻せる）。
# 表を足すときは、必須には足さず ADDED_LATER_TABLES に足す（足す前に取った古いバックアップには、その表がないため。
# サーバーは起動のときに CREATE TABLE IF NOT EXISTS で作る）。手順は docs/infrastructure.md の 4.5。
# 一致は scripts/test の S3 と backend の TestScriptTableListsMatchStore が確かめる（backup.sh も同じ一覧）
REQUIRED_TABLES=(users refresh_tokens revoked_tokens login_attempts recipes recipe_ingredients recipe_steps idempotency_keys)
# shellcheck disable=SC2034  # 確かめには使わない。表の分け方の一覧として、テストが読む
ADDED_LATER_TABLES=(deleted_recipes post_log cooks cook_keys tips write_log tip_thanks revenge_links wants staples photos photo_keys favorites comments comment_keys follows)

# ---------------------------------------------------------------------------
# ログ
# ---------------------------------------------------------------------------
FAILURE_LOGGED=0
ERR_INFO=""

# 1 行を、標準出力（$2 が err なら標準エラー）とログファイルに出す。
# ログのファイルに書けなかったとき（ディレクトリがない・権限・ディスク満杯。A3）は、失敗の行を
# logger（あれば）にも出す。logger の行は journal に残るだけで、CloudWatch には届かない（エージェントが送るのはログのファイルだけ）。
# アラームは鳴らないので、人が journalctl で理由を読むための控え（ログに書けない間は backup ok も書けないので、知らせは 3 時間後の backup-missing）。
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
    logger -t cookshare-restore -- "$line" >/dev/null 2>&1 || true
  fi
}

# 止まる。「restore failed」の行はログにちょうど 1 行だけ（アラームがこの行を数えるので、二重に書かない）
die() {
  if [ "$FAILURE_LOGGED" -eq 0 ]; then
    FAILURE_LOGGED=1
    # 理由が複数行でも 1 行にする
    log_line "restore failed: $(printf '%s' "$*" | tr '\n' ' ')" err
  fi
  exit 1
}

# ---------------------------------------------------------------------------
# 後始末（成功しても失敗しても、一時ファイル・鍵のファイルを残さない）
# ---------------------------------------------------------------------------
SECRET_FILE=""
HAVE_LOCK=0
cleanup() {
  local rc=$?
  # 鍵のファイルは先に確実に消す
  if [ -n "$SECRET_FILE" ]; then rm -f -- "$SECRET_FILE"; fi
  # restore-tmp/ を消してよいのは、ロックを取れたあとだけ（取る前に消すと、動いている別の restore の作業場を消してしまう）
  if [ "$HAVE_LOCK" -eq 1 ]; then rm -rf -- "${TMP_DIR:?}"; fi
  # die を通らずに止まった（想定外のエラー）ときも、黙らずに 1 行出す
  if [ "$rc" -ne 0 ] && [ "$FAILURE_LOGGED" -eq 0 ]; then
    FAILURE_LOGGED=1
    log_line "restore failed: 想定外のエラー（終了コード $rc。$ERR_INFO）" err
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

# 数字（0 以上の整数）だけか。sqlite3 が想定外の出力をしたとき、数として比べて黙ってずれないようにする。
# 桁数は 15 桁まで：それより長いと bash の整数（64 ビット）からあふれ、[ -eq ] などがエラーになる。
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

# DB の中身の指紋（sha256 の 16 進）。pending に書き、再開のときに今の DB と比べる（8 節の C-1）
db_fingerprint() { # ファイル
  local out
  out="$(sha256sum -- "$1")" || return 1
  out="${out%% *}"
  [[ "$out" =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s' "$out"
}

# 起動してからの時間（ミリ秒）。ロックの締切の計算に使う。読めなければ 1 を返す（$( ) の中で呼ぶので、die は呼ぶ側で）。
# 壁の時計（date）は使わない：EC2 の起動の直後などに時計が合わせ直されると、待っている途中で「今」が飛び、
# 戻れば締切を超えて待ち（unit の TimeoutStartSec に当たって、失敗の行を出せずに止められる）、進めば早く諦める
# （2026-12-04。8.1 の N-1）。/proc/uptime の 1 つ目の欄は「秒.1/100 秒」（例：12345.67）で、時計を合わせ直しても飛ばない。
# 形がちがうものは、数に直さずに失敗にする（桁が多すぎると、計算があふれて締切が過去や遠い未来になる）
now_ms() {
  local u _
  { read -r u _ < "$UPTIME_FILE"; } 2>/dev/null || return 1
  [[ "$u" =~ ^([0-9]{1,12})\.([0-9]{2})$ ]] || return 1
  printf '%s' "$(( 10#${BASH_REMATCH[1]} * 1000 + 10#${BASH_REMATCH[2]} * 10 ))"
}

# aws を呼ぶ（stdin は /dev/null・timeout つき）。標準出力は AWS_OUT、標準エラーの先頭 1 行は AWS_ERR に入れる。
# 戻り値は aws の終了コード（timeout で止めたときは 124）。標準エラーは捨てずに、失敗の理由として die に渡せるようにする
AWS_OUT=""
AWS_ERR=""
run_aws() { # 秒数 aws の引数...
  local secs=$1 rc=0 errf="$TMP_DIR/aws-stderr.$$"
  shift
  : > "$errf"
  AWS_OUT="$(timeout -k 10 "$secs" aws "$@" 2>"$errf" < /dev/null)" || rc=$?
  AWS_ERR="$(head -n 1 "$errf" | cut -c 1-300)"
  if [ "$rc" -eq 124 ] && [ -z "$AWS_ERR" ]; then AWS_ERR="aws が ${secs} 秒で終わらず、時間切れにしました"; fi
  rm -f -- "$errf"
  return "$rc"
}

# 失敗の理由（aws の標準エラーの先頭 1 行）を、あれば「: 理由」の形で返す
aws_reason() {
  if [ -n "$AWS_ERR" ]; then printf ': %s' "$AWS_ERR"; fi
}

# DB のファイルを確かめる：SQLite として開ける・integrity_check が ok・アプリの表が全部ある。
# 問題があれば、理由を 1 行出して 1 を返す（止まるかどうかは呼ぶ側が決める。サブシェルで呼ぶので die はここでは使わない）
db_problem() { # ファイル
  local f=$1 res n
  # 文字化け・途中で切れたファイルは、ここで sqlite3 が失敗する（終了コードで見分ける）
  if ! res="$(sq "$f" "PRAGMA integrity_check;" 2>&1)"; then
    printf 'SQLite として開けませんでした: %s' "$(printf '%s' "$res" | head -n 1 | cut -c 1-200)"
    return 1
  fi
  if [ "$res" != "ok" ]; then
    printf 'integrity_check が ok ではありません: %s' "$(printf '%s' "$res" | head -n 1 | cut -c 1-200)"
    return 1
  fi
  # 足りない必須の表を「数|名前 名前…」の 1 行で返させる（全部あれば「0|」）。空の SQLite は integrity_check が ok になるので、
  # 必須の表の名前で見分ける（空の DB を本物にしない。知らない表が増えていても、数の「ちょうど」では比べない。8 節の C-2）
  if ! res="$(sq "$f" "WITH req(n) AS (VALUES $(required_values)) SELECT count(*) || '|' || coalesce(group_concat(n, ' '), '') FROM req WHERE n NOT IN (SELECT name FROM sqlite_master WHERE type = 'table');" 2>&1)"; then
    printf '表の一覧を読めませんでした: %s' "$(printf '%s' "$res" | head -n 1 | cut -c 1-200)"
    return 1
  fi
  n="${res%%|*}"
  # 数字でない出力を、そのまま数として比べない（「全部ある」を空の出力で決めない）
  if [[ "$res" != *"|"* ]] || ! is_number "$n"; then
    printf '表の確かめの出力の形がちがいます: %s' "$(printf '%s' "$res" | head -n 1 | cut -c 1-100)"
    return 1
  fi
  if [ "$n" != 0 ]; then
    printf 'アプリの必須の表が足りません（足りない表: %s）' "$(printf '%s' "${res#*|}" | cut -c 1-200)"
    return 1
  fi
  return 0
}

# 取ってきた DB を確かめる。問題があれば止まる
check_db() { # ファイル 呼び名
  local why
  why="$(db_problem "$1")" || die "$2 を使えません。$why"
}

# 「全員ログアウト済み」の確かめ：revoked が 1 でない行が 0 件か（読むだけ。更新はしない）。そうでなければ止まる
verify_all_revoked() { # ファイル 呼び名
  local f=$1 left
  left="$(sq "$f" ".timeout 5000" "SELECT count(*) FROM refresh_tokens WHERE revoked <> 1;")" \
    || die "$2 の refresh_tokens の確認に失敗しました"
  is_number "$left" || die "$2 の refresh_tokens の確認の出力が数字ではありません"
  [ "$left" = "0" ] || die "$2 の refresh_tokens に無効にできていない行が $left 行あります（全員ログアウトになっていないため、印を作りません）"
}

# 全員ログアウト（C1）：リフレッシュトークンを消さずに全部無効にする。何度やっても同じ結果
revoke_all_tokens() { # ファイル 呼び名
  sq "$1" ".timeout 5000" "UPDATE refresh_tokens SET revoked = 1;" \
    || die "$2 の refresh_tokens を無効にできませんでした"
  verify_all_revoked "$1" "$2"
}

# 番号の飛ばし（docs/infrastructure.md 4.2。2026-11-16 に決定）：戻す DB の sqlite_sequence の SEQ_TABLES の表（下）を、
# SEQ_JUMP（10 億）進める。戻すと、戻した時点のあとに付いた番号が「使われたことがない」に戻り、新しいレシピ・利用者が
# 同じ番号になりうる。そのままだと、戻す前の画面の預かり（アレンジの親・編集の版 1）が、別の人の無関係なレシピを指してしまう。
# 進めておけば、戻した時点のあとに付いた番号は二度と付かない（10 億にしたのは、作る数の上限（L3・L4）が決まっていて、14 日で作られる最大が約 6,800 万件で
# 10 億より小さいため。根拠は docs/api-design-limits.md の 7 節）。
# 行がない（まだ 1 件もない）ときは作る（UPDATE だけでは何も起きないため）。今の値より、表の最大の番号が大きければ、そちらから進める。
# 64 ビットの上限（9223372036854775807）を超えるなら、置かずに止まる（何回戻しても、黙って桁あふれしない）
SEQ_JUMP=1000000000
SEQ_LIMIT=9223372036854775807
# 進める表（recipes・users のほか、第 3 段階 3-1 で足した cooks・tips と、3-4 で足した comments。docs/api-design-stage3.md の 12 節）。
# cooks・tips・comments は、足す前に取った古いバックアップには表がない。表がなければ「今の最大の番号」は 0 として、同じように 10 億進めた行を書く
# （サーバーが起動のときに表を作ると、番号はこの行の値から始まる。戻す前に付いていた番号を使い回さない）
# 3-2 で足した tip_thanks・revenge_links、3-3 で足した wants・staples は番号を持たない（主キーが (tip_id, user_id)・recipe_id・(user_id, recipe_id)）ので、ここには入れない。
# 3-5 で足した photos は番号を外に出さない（返事は url と縦横だけ。AUTOINCREMENT にしない）、photo_keys は主キーが (user_id, key) なので、どちらも入れない
# 3-4 で足した comments は番号が画面に出るので入れる。favorites・comment_keys は番号を持たないので入れない
SEQ_TABLES=(recipes users cooks tips comments)
bump_sequences() { # ファイル 呼び名
  local f=$1 t cur after exists max_id want_cond="" want_n=0 seq_sql=""
  for t in "${SEQ_TABLES[@]}"; do
    # 表があるか（なければ、最大の番号は 0）。確かめられなければ置かずに止まる
    exists="$(sq "$f" ".timeout 5000" "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = '$t';")" \
      || die "$2 の表（$t）があるかを確かめられませんでした"
    case "$exists" in
      0) max_id="0" ;;
      1) max_id="coalesce((SELECT max(id) FROM $t), 0)" ;;
      *) die "$2 の表（$t）があるかの結果が読めません（$(printf '%s' "$exists" | head -n 1 | cut -c 1-50)）" ;;
    esac
    # 上限との比べは SQLite の中で行う（値は 19 桁になりうるので、15 桁までしか扱わない is_number・bash の計算では比べない）。
    # 足す前に比べる（足してから比べると桁あふれする）
    cur="$(sq "$f" ".timeout 5000" "SELECT CASE WHEN v > $SEQ_LIMIT - $SEQ_JUMP THEN 'over' ELSE 'ok' END
      FROM (SELECT max(coalesce((SELECT seq FROM sqlite_sequence WHERE name = '$t'), 0), $max_id) AS v);")" \
      || die "$2 の番号（sqlite_sequence の $t）を読めませんでした"
    case "$cur" in
      ok)
        # 進めたあとの「あるべき値」＝（今の値と表の最大の番号の大きいほう）＋10 億。更新の前に決めておく。
        # 更新のあとに「10 億以上」だけを見ると、元から 10 億以上の版（一度戻したあとに取ったバックアップ）では、
        # 進んでいなくても通ってしまう。ちょうどこの値かを比べる（上の比べで 64 ビットに収まると分かっている）
        cur="$(sq "$f" ".timeout 5000" "SELECT max(coalesce((SELECT seq FROM sqlite_sequence WHERE name = '$t'), 0), $max_id) + $SEQ_JUMP;")" \
          || die "$2 の番号（sqlite_sequence の $t）を読めませんでした"
        [[ "$cur" =~ ^[0-9]{1,19}$ ]] || die "$2 の番号（sqlite_sequence の $t）の進め先が読めません（$(printf '%s' "$cur" | head -n 1 | cut -c 1-50)）"
        want_cond="$want_cond${want_cond:+ OR }(name = '$t' AND seq = $cur)"
        want_n=$((want_n + 1))
        # 行がなければ作り、あれば「今の値と表の最大の番号の大きいほう」から 10 億進める（UPDATE だけでは、行がないとき何も起きない）
        seq_sql="$seq_sql
INSERT INTO sqlite_sequence (name, seq) SELECT '$t', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = '$t');
UPDATE sqlite_sequence SET seq = max(seq, $max_id) + $SEQ_JUMP WHERE name = '$t';"
        ;;
      over) die "$2 の番号（sqlite_sequence の $t）を $SEQ_JUMP 進めると 64 ビットの上限を超えます。置かずに止まります" ;;
      *) die "$2 の番号（sqlite_sequence の $t）を確かめた結果が読めません（$(printf '%s' "$cur" | head -n 1 | cut -c 1-50)）" ;;
    esac
  done
  # -bail：途中の 1 文が失敗したら、あとの文（COMMIT を含む）を動かさず止まる（一部だけ書かれて確定しない）
  sq -bail "$f" ".timeout 5000" "BEGIN IMMEDIATE;$seq_sql
COMMIT;" || die "$2 の番号（sqlite_sequence）を進められませんでした"
  # 進んだかを確かめる（どの表の行も 1 つだけ・あるべき値とちょうど同じ）。確かめられなければ置かずに止まる
  after="$(sq "$f" ".timeout 5000" "SELECT count(*) FROM sqlite_sequence WHERE $want_cond;")" \
    || die "$2 の番号（sqlite_sequence）を確かめられませんでした"
  [ "$after" = "$want_n" ] || die "$2 の番号（sqlite_sequence）が進んでいません（進んだ行の数: $after）"
}

# 持ち主をサーバーのユーザーに、権限を 0600 にする（サーバーが書けないと、起動を繰り返して失敗する）。
# DB と一緒に -wal・-shm があるときは、それにもかける（root の持ち主のまま残ると、サーバーが開けない）
fix_owner_mode() { # ファイル...
  local f
  for f in "$@"; do
    [ -e "$f" ] || continue
    chown "$SERVICE_USER" "$f" || die "$f の持ち主を $SERVICE_USER にできませんでした"
    chmod 600 "$f" || die "$f の権限を 0600 にできませんでした"
  done
}

# JWT_SECRET を作り直して SSM に上書きする（6）。値はログ・標準出力・aws の引数に出さない
rotate_secret() {
  local secret
  # 乱数は /dev/urandom から（32 バイト＝16 進で 64 文字）
  secret="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  [ "${#secret}" -eq 64 ] || die "JWT_SECRET の乱数を作れませんでした"
  # mktemp は 0600 で作る。値は printf（組み込み）でファイルに書くので、引数にも出ない。末尾の改行は付けない
  SECRET_FILE="$(mktemp "$TMP_DIR/jwt-secret.XXXXXX")" || die "鍵を渡すファイルを作れませんでした"
  chmod 600 "$SECRET_FILE"
  printf '%s' "$secret" > "$SECRET_FILE"
  secret=""
  # file:// で渡す（引数は ps で見えるため）。--overwrite で上書き（消さない＝空白の時間がない）
  run_aws "$AWS_TIMEOUT" ssm put-parameter --name "$SECRET_PARAM" --type SecureString --overwrite \
    --value "file://$SECRET_FILE" \
    || die "JWT_SECRET の作り直し（put-parameter）に失敗しました$(aws_reason)"
  rm -f -- "$SECRET_FILE"
  SECRET_FILE=""
}

# 自分の EC2 の ID を SELF_ID に入れる（9 節）。COOKSHARE_INSTANCE_ID があればそれ、なければ IMDSv2
# （トークンを PUT で取ってから ID を GET。どちらも --max-time 5 --retry 2 --retry-delay 1。起動の直後に 1 回つまずいても、
# サーバーが上がらなくならないように。restore は oneshot で自動の再試行がない）。取れない・形がちがうときは止まる。
# 取り消せない処理（JWT_SECRET の作り直し・DB を置く）より前に呼ぶ（R56）
resolve_self_id() {
  local tok rc=0
  if [ -z "$SELF_ID" ]; then
    command -v curl >/dev/null 2>&1 || die "この EC2 の ID が分かりません（COOKSHARE_INSTANCE_ID が空で、IMDS に聞く curl コマンドが見つかりません）"
    tok="$(curl -fsS -X PUT -H "X-aws-ec2-metadata-token-ttl-seconds: 60" --max-time 5 --retry 2 --retry-delay 1 \
      http://169.254.169.254/latest/api/token 2>/dev/null)" || rc=$?
    [ "$rc" -eq 0 ] || die "この EC2 の ID が分かりません（IMDS のトークンを取れませんでした。curl の終了コード $rc）"
    [ -n "$tok" ] || die "この EC2 の ID が分かりません（IMDS のトークンが空でした）"
    SELF_ID="$(curl -fsS -H "X-aws-ec2-metadata-token: $tok" --max-time 5 --retry 2 --retry-delay 1 \
      http://169.254.169.254/latest/meta-data/instance-id 2>/dev/null)" || rc=$?
    tok=""
    [ "$rc" -eq 0 ] || die "この EC2 の ID が分かりません（IMDS から instance-id を取れませんでした。curl の終了コード $rc）"
    [ -n "$SELF_ID" ] || die "この EC2 の ID が分かりません（IMDS の instance-id が空でした）"
  fi
  # 札に書く値・backup が比べる値なので、EC2 の ID の形（i- と 16 進）だけを許す（HTML の返事などを札に書かない）
  [[ "$SELF_ID" =~ ^i-[0-9a-f]{1,32}$ ]] \
    || die "この EC2 の ID の形がちがいます（i- と 16 進数のはず: $(printf '%s' "$SELF_ID" | head -n 1 | cut -c 1-50)）"
}

# 動かす EC2 の札に自分の ID を書く（9 節・4.2 の 7）。JWT_SECRET の作り直しのあと・印の前に呼ぶ。
# 書けなければ止まる（印を作らない。古い EC2 の backup が、新しい EC2 のデータを古い DB で上書きしうるため）
write_active() {
  run_aws "$AWS_TIMEOUT" ssm put-parameter --name "$ACTIVE_PARAM" --type String --overwrite --value "$SELF_ID" \
    || die "動かす EC2 の札（$ACTIVE_PARAM）に、この EC2 の ID を書けませんでした（put-parameter。印を作らずに止まります）$(aws_reason)"
}

# DB を本物の場所に置く（5。これが戻しの本体）。pending は「置く前」に作る：
# 置いたあとに止まっても、次の起動が「自分が置いた途中のもの」と分かるようにするため。
# pending には置く DB の指紋（sha256）を書く（8 節の C-1）：置いたあとにサーバーが書いた DB や、手で置いた DB を、
# pending が残っていても「自分が置いたもの」と取り違えないため。指紋は中身で決める（rename・別のディスクへの移動・
# chown で変わらない）。pending は一時ファイルに書いてから rename で置く（途中で止まっても、中身が半端な pending を残さない）。
# sync を rename の前後に入れる：電源断のあとで、「名前だけ新しくて中身がない」DB が残らないようにする
place_db() { # 置くファイル
  local fp
  fp="$(db_fingerprint "$1")" || die "置く DB の指紋（sha256）を取れませんでした"
  # 前の途中の DB（R9d：自分が置いた壊れたもの）と、古い -wal・-shm を先に消す（印がないので、DB を使っている者はいない）。
  # pending を書きかえる前に消す：書きかえたあと・置く前に止まっても、「DB なし・pending あり」（R28）になるだけにするため
  # （先に書きかえると、古い DB と新しい指紋が残り、次の起動が R35 で止まってしまう）
  rm -f -- "$DB" "$DB-wal" "$DB-shm" "$DB-journal" || die "前の DB（と -wal・-shm）を消せませんでした"
  printf 'sha256=%s\n' "$fp" > "$TMP_DIR/pending.new" || die "pending を作れませんでした"
  sync
  mv -f -- "$TMP_DIR/pending.new" "$PENDING" || die "pending を作れませんでした"
  sync
  mv -f -- "$1" "$DB" || die "DB の名前の付けかえに失敗しました"
  sync
}

# 印を作る（最後の 1 手）。作る前と作ったあとにディスクへ書き出し、そのあとで pending を消す。
# 順番が逆（pending を先に消す）だと、印を作る前に止まったとき、DB だけが残って「手作業の跡」と区別できなくなる
make_marker() {
  sync
  : > "$MARKER" || die "印を作れませんでした"
  sync
  log_line "$1"
  # 印を作ったあとは、戻しは成功している（サーバーを動かしてよい）。pending を消せなくても失敗にしない
  # （失敗にすると、restore failed と restore ok が両方出て矛盾し、oneshot の失敗でサーバーも起動しなくなる）。
  # 警告の行だけ出す。残った pending は、次の起動の finish_if_marked が消す（R27）
  if ! rm -f -- "$PENDING"; then
    log_line "restore warning: 印は作ってあり戻しは終わっていますが、.restore-pending を消せませんでした。次の起動で消します"
  fi
}

# 印があるとき：pending が残っていれば消して終わる（印のあとに消す前に止まった跡）。
# 残すと、4.4 の手作業で印だけを消したときに「自分が置いた途中のもの」と誤認して、手元の DB を「戻した」ことにしてしまう。
# 印があれば戻しは終わっているので、pending を消せなくても失敗にはしない（make_marker と同じ。警告だけで終了コード 0）
finish_if_marked() {
  if [ -e "$MARKER" ]; then
    if [ -e "$PENDING" ]; then
      if ! rm -f -- "$PENDING"; then
        log_line "restore warning: 印があり戻しは終わっていますが、.restore-pending を消せませんでした。次の起動でもう一度消します"
      fi
    fi
    exit 0
  fi
}

# ---------------------------------------------------------------------------
# 1. 印があれば何もしない（aws も sqlite3 も curl（IMDS）も呼ばない。札にも触らない＝R54）
# ---------------------------------------------------------------------------
finish_if_marked

# ---------------------------------------------------------------------------
# 2. 前提の確認（足りなければ何もせずに止まる）
# ---------------------------------------------------------------------------
[ -n "$BUCKET" ] || die "COOKSHARE_BACKUP_BUCKET が未設定か空です"
[ -n "$STATE_DIR" ] || die "COOKSHARE_STATE_DIR が空です"
# sqlite3 がないと「版がない」の判定も DB の確認もできない。黙って空の DB で始めない
command -v sqlite3 >/dev/null 2>&1 || die "sqlite3 コマンドが見つかりません"
command -v flock >/dev/null 2>&1 || die "flock コマンドが見つかりません"
command -v aws >/dev/null 2>&1 || die "aws コマンドが見つかりません"
command -v timeout >/dev/null 2>&1 || die "timeout コマンドが見つかりません"
command -v sha256sum >/dev/null 2>&1 || die "sha256sum コマンドが見つかりません"
is_number "$LOCK_WAIT" || die "COOKSHARE_LOCK_WAIT が数字ではありません"
is_number "$AWS_TIMEOUT" || die "COOKSHARE_AWS_TIMEOUT が数字ではありません"
is_number "$AWS_COPY_TIMEOUT" || die "COOKSHARE_AWS_COPY_TIMEOUT が数字ではありません"
[ -n "$ACTIVE_PARAM" ] || die "COOKSHARE_ACTIVE_PARAM が空です"
# 自分の EC2 の ID を、取り消せない処理（JWT_SECRET の作り直し・DB を置く）より前に取る（9 節の R56。
# 札を書く段になって分からないと、鍵だけ作り直して止まることになる）
resolve_self_id

# STATE_DIR がなければ作る。持ち主・権限は、すでにあるときも直す（root で作られたまま残っていると、
# サーバーや backup が中に書けない。「なければ作る」だけだと、前の手作業や user_data が root で作った場合に直らない。7.1）
if [ ! -d "$STATE_DIR" ]; then
  mkdir -p -- "$STATE_DIR" || die "$STATE_DIR を作れませんでした"
fi
chown "$SERVICE_USER" "$STATE_DIR" || die "$STATE_DIR の持ち主を $SERVICE_USER にできませんでした"
chmod 755 "$STATE_DIR" || die "$STATE_DIR の権限を 0755 にできませんでした"

# ロック 2 つ（A1・6.1）。restore 同士の二重実行と、動いている backup（古い DB を上げうる）の両方を防ぐ。
# 取る順は restore → backup 固定（backup は自分の 1 つしか取らないので、行き違いの待ち合いは起きない）。
# 鍵のファイルは root で作られうるが、backup（サーバーのユーザー）も同じ鍵を開くので、持ち主を合わせる。
# 待つ時間は 2 つで「合わせて LOCK_WAIT 秒」（締切を共有する。8.1 の N-1）。別々に LOCK_WAIT ずつ待つと、
# 最長が 2 倍になって unit の TimeoutStartSec を超えうる（待ちの途中で systemd に殺され、失敗の行が出ない）
NOW_MS="$(now_ms)" || die "起動してからの時間（ミリ秒）を読めませんでした（$UPTIME_FILE）"
LOCK_DEADLINE_MS=$(( NOW_MS + 10#$LOCK_WAIT * 1000 ))
open_lock() { # fd 鍵ファイル
  local fd=$1 lock=$2 left now
  case "$fd" in
    9) { exec 9>> "$lock"; } 2>/dev/null || die "ロックのファイル $lock を開けませんでした" ;;
    8) { exec 8>> "$lock"; } 2>/dev/null || die "ロックのファイル $lock を開けませんでした" ;;
  esac
  chown "$SERVICE_USER" "$lock" || die "$lock の持ち主を $SERVICE_USER にできませんでした"
  chmod 600 "$lock" || die "$lock の権限を 0600 にできませんでした"
  # 締切までの残り（ミリ秒）。使い切っていれば 0（flock -w 0 は待たずに 1 回だけ試す）
  now="$(now_ms)" || die "起動してからの時間（ミリ秒）を読めませんでした（$UPTIME_FILE）"
  left=$(( LOCK_DEADLINE_MS - now ))
  if [ "$left" -lt 0 ]; then left=0; fi
  flock -w "$((left / 1000)).$(printf '%03d' $((left % 1000)))" "$fd" \
    || die "$lock のロックを取れませんでした（2 つのロックを合わせて ${LOCK_WAIT} 秒待ちました。ほかの restore か backup が動いています）"
}
open_lock 9 "$STATE_DIR/.restore.lock"
open_lock 8 "$STATE_DIR/.backup.lock"
HAVE_LOCK=1

# 待っている間に、先のが戻し終えたかもしれない。ロックを取ったあとで見直す
finish_if_marked

# 前回の失敗や強制終了で残った一時ファイルを掃除して、空の作業場から始める（古い中身が本物にならない）
rm -rf -- "${TMP_DIR:?}"
mkdir -p -- "$TMP_DIR"
chmod 700 "$TMP_DIR"

# ---------------------------------------------------------------------------
# 3. 状態の組み合わせ（6.4。ここに来た時点で印はない）
# ---------------------------------------------------------------------------
if [ -e "$DB" ]; then
  if [ ! -e "$PENDING" ]; then
    # 印なし・DB あり・pending なし：自分が置いた DB ではない（4.4 の手作業の途中・手で置いた DB）。
    # 「戻した」と黙って言わない。DB も aws も触らずに止まる
    die "印も .restore-pending もないのに DB（$DB）があります。この restore が置いた DB ではないため、何もせずに止まります。DB（と -wal・-shm）を別の場所に退避してから、もう一度動かしてください（docs/infrastructure.md の 4.4）"
  fi
  # 印なし・DB あり・pending あり：pending の指紋が今の DB と同じときだけ、自分が置こうとして止まった跡（8 節の C-1）。
  # ちがう＝置いたあとにサーバーが書いた・手で置いた DB（4.4 で退避を忘れ、消し損ねた pending が残っていた など）。
  # 「途中の跡」と取り違えて、選んだ版を戻さないまま「戻した」と言わない。DB も pending も aws も触らずに止まる
  PENDING_LINE="$(head -c 200 -- "$PENDING")" || die ".restore-pending を読めませんでした"
  CUR_FP="$(db_fingerprint "$DB")" || die "DB（$DB）の指紋（sha256）を取れませんでした"
  if [ "$PENDING_LINE" != "sha256=$CUR_FP" ]; then
    die "印がなく .restore-pending はありますが、DB（$DB）は、この restore が置いたものと中身がちがいます（置いたあとにサーバーが書いた・手で置いた DB）。何もせずに止まります。4.4 の手作業の途中なら、DB と -wal・-shm を別の場所に退避し、.restore-pending を消してから、もう一度動かしてください（docs/infrastructure.md の 4.4）"
  fi
  if DB_WHY="$(db_problem "$DB")"; then
    # DB は確かめて OK。ダウンロードせず、鍵の作り直しだけやり直す（何度やっても害がない）。
    # 置いた DB は、置く前に全員ログアウト済みを確かめたもの。ここでは書きかえず（書くと指紋が変わり、このあと止まったとき
    # 次の起動が R35 で止まってしまう）、本物の場所の DB に、読むだけの確かめを別の接続でかける（7.1・8.1）
    verify_all_revoked "$DB" "本物の場所の DB"
    # -wal・-shm が別の持ち主（root）で残っていると、サーバーが開けない。DB と一緒に直す。
    # sqlite3 を使い終わったあとにかける（使っている間に -wal が作り直されうるため）
    fix_owner_mode "$DB" "$DB-wal" "$DB-shm"
    rotate_secret
    # 指紋が同じでも、「置いたあと何も書かれていない DB」を 4.4 で退避し忘れた場合とは区別できない（8.2 の残り）。
    # 人が気づけるように、警告の行を 1 行残す（アラームは鳴らない）
    # 動かす EC2 の札（9 節。鍵のあと・印の前）
    write_active
    log_line "restore warning: 途中で止まった戻しの続きをやり直しました（ダウンロードはしていません）。4.4 の手作業のあとなら、DB と -wal・-shm を退避し .restore-pending を消してから動かしたかを確かめてください（退避していなければ、選んだ版は戻っていません）"
    make_marker "restore ok (resumed after interruption)"
    exit 0
  fi
  # 空・壊れ・途中で切れた DB。自分が置いたものなので捨てて、ダウンロードからやり直す（下の 4 へ。DB は place_db が置き換える）
  log_line "途中の DB は使えないため、ダウンロードからやり直します（$DB_WHY）"
fi

# ---------------------------------------------------------------------------
# 4. S3 を調べる（1）
# ---------------------------------------------------------------------------
LIST_JSON="$TMP_DIR/versions.json"
run_aws "$AWS_TIMEOUT" s3api list-object-versions --bucket "$BUCKET" --prefix "$KEY" --output json \
  || die "S3 の版の一覧を取れませんでした（権限・通信・バケット名を確かめてください）。「ない」とは区別して止まります$(aws_reason)"
LIST_OUT="$AWS_OUT"

# 実物の返事は、何もないとき空の出力か {} のことがある（どちらも「1 つもない」）
if [ -z "${LIST_OUT//[[:space:]]/}" ]; then
  N_ANY=0
  N_LATEST=0
else
  printf '%s' "$LIST_OUT" > "$LIST_JSON"
  QKEY="$(sql_quote "$KEY")"
  # まず JSON として読めるかを見る。読めなければ「ない」と混ぜずに止まる
  # （readfile は BLOB を返すので、TEXT にしてから JSON として読む）
  SHAPE="$(sq :memory: \
    "WITH s(j) AS (SELECT CAST(readfile('$(sql_quote "$LIST_JSON")') AS TEXT)) SELECT CASE WHEN json_valid(j) THEN json_type(j) ELSE 'invalid' END FROM s;")" \
    || die "S3 の版の一覧（JSON）を読めませんでした"
  [ "$SHAPE" = "object" ] || die "S3 の版の一覧が JSON のオブジェクトではありません（$SHAPE）"
  # Versions・DeleteMarkers のうち、Key が自分のキーと「完全に同じ」ものだけを数える（接頭辞が同じだけの別のキーは数えない）
  # 今の版＝IsLatest が true の Versions の要素
  COUNTS="$(sq :memory: \
    "WITH s(j) AS (SELECT CAST(readfile('$(sql_quote "$LIST_JSON")') AS TEXT))
     SELECT
       (SELECT count(*) FROM s, json_each(s.j, '\$.Versions') WHERE json_extract(value, '\$.Key') = '$QKEY')
       + (SELECT count(*) FROM s, json_each(s.j, '\$.DeleteMarkers') WHERE json_extract(value, '\$.Key') = '$QKEY'),
       (SELECT count(*) FROM s, json_each(s.j, '\$.Versions') WHERE json_extract(value, '\$.Key') = '$QKEY' AND json_extract(value, '\$.IsLatest') = 1);")" \
    || die "S3 の版の一覧の中身を読めませんでした"
  IFS='|' read -r N_ANY N_LATEST <<< "$COUNTS"
  # 数字でないものを「0 個」として扱うと、「ない」と混ざって空の DB で始めてしまう
  is_number "${N_ANY:-}" || die "S3 の版の数を数字として読めませんでした（$COUNTS）"
  is_number "${N_LATEST:-}" || die "S3 の版の数を数字として読めませんでした（$COUNTS）"
fi

if [ "$N_ANY" -eq 0 ]; then
  # 版も削除マーカーも 1 つもない＝最初のデプロイ。変数で許すのではなく、バケットの中身から自動で決める。
  # ただしバージョン管理が Enabled のときだけ。無効・停止だと、削除しても削除マーカーが残らず、
  # データが消えた状態が「最初のデプロイ」に見えてしまう（その空の DB を、次のバックアップが今の版にしてしまう）
  run_aws "$AWS_TIMEOUT" s3api get-bucket-versioning --bucket "$BUCKET" --output json \
    || die "バケットのバージョン管理の状態を取れませんでした（s3:GetBucketVersioning の権限・通信を確かめてください）$(aws_reason)"
  VSTATUS="$(sq :memory: "SELECT CASE WHEN json_valid('$(sql_quote "$AWS_OUT")') THEN coalesce(json_extract('$(sql_quote "$AWS_OUT")', '\$.Status'), '') ELSE 'invalid' END;")" \
    || die "バケットのバージョン管理の返事を読めませんでした"
  if [ "$VSTATUS" != "Enabled" ]; then
    die "版が 1 つもありませんが、バケットのバージョン管理が Enabled ではありません（状態: ${VSTATUS:-なし}）。データが消えた状態を「最初のデプロイ」と取り違えないため、空の DB では始めません"
  fi
  # バケットが完全に空かも確かめる。写真用バケットも版の管理が有効なので、バックアップ用と写真用の名前を
  # 入れちがえると、ここまで全部通って空の DB で始まってしまう。このバケットに入るのは backups/ だけなので、
  # 最初のデプロイなら版も削除マーカーも 1 つもない（1 件だけ調べる）。0 件でも「続きがある」（IsTruncated）なら、空とは言えないので数に足す
  run_aws "$AWS_TIMEOUT" s3api list-object-versions --bucket "$BUCKET" --no-paginate --max-keys 1 --output json \
    || die "バケット全体の一覧を取れませんでした（空かを確かめられないので、空の DB では始めません）$(aws_reason)"
  if [ -n "${AWS_OUT//[[:space:]]/}" ]; then
    N_ALL="$(sq :memory: "WITH s(j) AS (SELECT '$(sql_quote "$AWS_OUT")') SELECT CASE WHEN NOT json_valid(j) THEN 'invalid' WHEN json_type(j) <> 'object' THEN 'invalid' ELSE coalesce(json_array_length(j, '\$.Versions'), 0) + coalesce(json_array_length(j, '\$.DeleteMarkers'), 0) + (coalesce(json_extract(j, '\$.IsTruncated'), 0) <> 0) END FROM s;")" \
      || die "バケット全体の一覧を読めませんでした"
    is_number "${N_ALL:-}" || die "バケット全体の一覧を JSON として読めませんでした（空かを確かめられないので、空の DB では始めません）"
    if [ "$N_ALL" -ne 0 ]; then
      die "$KEY の版はありませんが、バケット（$BUCKET）は空ではありません。バックアップ用バケットの名前がまちがっていないかを確かめてください（写真用と入れちがえていないか）。空の DB では始めません"
    fi
  fi
  # 0 バイトの DB を置く（サーバーの unit は DB のファイルがあるときだけ起動する。表はサーバーが作る）。
  # 0 バイトの DB には refresh_tokens の表がないので、置いたあとの「全員ログアウト」の確かめは対象外（7.1）
  EMPTY_DB="$TMP_DIR/empty.db"
  : > "$EMPTY_DB"
  fix_owner_mode "$EMPTY_DB"
  # JWT_SECRET も作り直す（印より前に 1 回）。前の環境の鍵が SSM に残っていても、前の環境で配ったアクセストークンが
  # 新しい環境で使えないようにするため（7.1。通常の戻しと同じ決まり）。失敗したら印を作らずに止まる
  rotate_secret
  place_db "$EMPTY_DB"
  # 動かす EC2 の札（9 節。鍵のあと・印の前）。書けなければ印なしで止まる（次の起動は、置いた 0 バイトの DB と
  # pending から「壊れた途中の DB」としてやり直し、もう一度 empty start になる）
  write_active
  make_marker "restore ok (empty start)"
  exit 0
fi

if [ "$N_LATEST" -eq 0 ]; then
  # 版や削除マーカーはあるのに、今の版がない（削除マーカーが最新）。空の DB で始めない
  die "S3 に $KEY の版はありますが、今の版がありません（削除されています）。docs/infrastructure.md の 4.4 の手順で、戻す版を選んでください"
fi

# ---------------------------------------------------------------------------
# 5. 取ってくる→確かめる→全員ログアウト（2〜4）
#    本物の DB と同じディスク（STATE_DIR の下）に置く。rename が一瞬で終わり、途中の姿が残らないため
# ---------------------------------------------------------------------------
NEW_DB="$TMP_DIR/restore.db"
run_aws "$AWS_COPY_TIMEOUT" s3 cp --only-show-errors "s3://$BUCKET/$KEY" "$NEW_DB" \
  || die "S3 からのダウンロードに失敗しました$(aws_reason)"
[ -f "$NEW_DB" ] || die "ダウンロードしたファイルがありません"

check_db "$NEW_DB" "取ってきた DB"
# 置く前に、-wal・-shm が付かない 1 ファイルの形（journal_mode = DELETE）にしておく（rename するのは本体だけなので）。
# 先に切りかえてから全員ログアウトの更新をかける：WAL のまま更新すると、更新が -wal の中だけに残り、
# 本体だけを置いた DB には入らない（黙って全員ログアウトが効かなくなる）。
# 切りかえが効いたかは、結果（delete）と -wal の有無で確かめる（コマンドが成功しても、DELETE にならないことがある。7.1）
JOURNAL_MODE="$(sq "$NEW_DB" "PRAGMA journal_mode = DELETE;")" \
  || die "取ってきた DB の journal_mode を DELETE にできませんでした"
[ "$JOURNAL_MODE" = "delete" ] \
  || die "取ってきた DB の journal_mode が delete になりませんでした（結果: $(printf '%s' "$JOURNAL_MODE" | head -n 1 | cut -c 1-50)）"
[ ! -e "$NEW_DB-wal" ] || die "取ってきた DB に -wal が残っています（更新が -wal の中だけに残り、置いた DB に入らないおそれがあるため止まります）"
revoke_all_tokens "$NEW_DB" "取ってきた DB"
# 番号を 10 億進める（整合性の確かめのあと・本物に置き換える前。置く前の一時ファイルの上でだけ書く）
bump_sequences "$NEW_DB" "取ってきた DB"
# 更新のあとにも -wal が残っていないこと（残っていれば、更新が本体に入っていない）
[ ! -e "$NEW_DB-wal" ] || die "全員ログアウト・番号の更新のあと、取ってきた DB に -wal が残っています（更新が本体に入っていないおそれがあるため止まります）"
fix_owner_mode "$NEW_DB"

# ---------------------------------------------------------------------------
# 6. 名前を付けかえて置く（5）→ 鍵の作り直し（6）→ 動かす EC2 の札（7）→ 印（8）
#    鍵か札が失敗したら印は作らない（サーバーが古い鍵のまま起動しないように。古い EC2 の backup が上書きしないように）。
#    DB と pending は置いてあるので、次の起動は「印なし・DB あり・pending あり」として、3 からやり直す
# ---------------------------------------------------------------------------
place_db "$NEW_DB"
# 置いたあとの確かめ：本物の場所の DB で「全員ログアウト済み」（revoked が 1 でない行が 0 件）をもう一度確かめる。
# 置く前の確かめをすり抜けて、更新が置いた DB に入っていない場合に、印を作らず止まるため（7.1・R34）
verify_all_revoked "$DB" "置いたあとの DB"
rotate_secret
# 動かす EC2 の札（9 節。鍵のあと・印の前）。書けなければ印なしで止まる（DB と pending は置いてあるので、次の起動は再開になる）
write_active
make_marker "restore ok"
