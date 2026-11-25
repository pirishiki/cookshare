package main

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"
)

// 作成数・DB の大きさの上限（4 つの上限 L1〜L4）。
// 決まりの本体は docs/api-design-limits.md（数・順番・返事・文言・数え方）。数と文言は、Go のコードではここだけに置く。
// 数は package 変数にしてある（テストが小さい値に差しかえるため。api-design-limits.md の「実装との約束（テストが使う名前）」）

var (
	maxRecipesPerUser       = 200     // L2：1 人が持てるレシピの数（いま在る数）
	maxPostsPerHour         = 30      // L3：1 人が 1 時間に作れる数（post_log で数える。削除しても減らない）
	maxSignupsPerHour       = 20      // L4：全体で 1 時間に登録できる人数（users.created_at で数える）
	maxDBBytes        int64 = 1 << 30 // L1：使っている大きさがこれ以上なら、新しい登録・投稿を断る（1 GiB）

	// dbUsedBytes は、DB の使っている大きさを測る（テストが差しかえる）。
	// トランザクションの中では tx を渡す（接続が 1 本なので、中で db を使うと止まる）
	dbUsedBytes = measureDBUsedBytes
)

// bcryptCalls は、登録でパスワードのハッシュ（bcrypt）を作った回数。
// 上限で断る登録が、遅い bcrypt を呼ばないこと（前確認が先）を、テストが数えて確かめるために使う
var bcryptCalls atomic.Int64

// limitWindow は、L3・L4 の「1 時間」。created_at が「今 − limitWindow」より後の行だけを数える
// （ちょうど 1 時間前の行は数えない＝境目は出ていく側。掃除が消すのも、この境目より古い行だけ）
const limitWindow = time.Hour

// 上限の返事の code と detail（api-design-limits.md の「返事の形（本体）」の表）。画面は detail をそのまま出す
const (
	limitStorageFull = "storage_full"
	limitRecipe      = "recipe_limit"
	limitPostRate    = "post_rate"
	limitSignupRate  = "signup_rate"

	textStorageFull = "いま、保存の場所がいっぱいで、新しい登録・投稿を受け付けられません。運営が対応するまで、しばらくお待ちください"
	textRecipeLimit = "1 人が持てるレシピは 200 件までです。いらないレシピを削除してから、もう一度投稿してください"
	textPostRate    = "短い間に、たくさん投稿されました。1 時間に投稿できるのは 30 件までです。しばらくしてから、もう一度投稿してください"
	textSignupRate  = "いま、登録が混み合っています。しばらくしてから、もう一度登録してください"
)

// limitHit は、上限で断ると決まったときの中身。nil なら上限の中（通してよい）
type limitHit struct {
	code       string
	detail     string
	retryAfter int // 秒。0 なら Retry-After を付けない（storage_full・recipe_limit）

	// storage_full のときだけ、ERROR の行に入れる（使っている大きさ・上限）
	used, max int64
	// storage_full の ERROR の行の文。空なら DB の大きさ（L1）の文。写真の置き場の合計（P11）は別の文にする（運営が、どちらが満杯か分かるように）
	logMsg string
}

// measureDBUsedBytes は、使っている大きさ ＝ (page_count − freelist_count) × page_size を測る。
// 削除で空いたページ（freelist）は、ファイルが縮まなくても「使っていない」に数える。
// 3 つを 1 つの文で読む（同じ時点の値にするため）
func measureDBUsedBytes(q queryer) (int64, error) {
	var pages, free, size int64
	err := q.QueryRow(`SELECT p.page_count, f.freelist_count, s.page_size
		FROM pragma_page_count() p, pragma_freelist_count() f, pragma_page_size() s`).Scan(&pages, &free, &size)
	if err != nil {
		return 0, err
	}
	return (pages - free) * size, nil
}

// checkStorage は L1。測るのに失敗したら err（呼ぶ側は 500。断るのでも通すのでもなく止める。通すと上限が破れる）
func checkStorage(q queryer) (*limitHit, error) {
	used, err := dbUsedBytes(q)
	if err != nil {
		return nil, err
	}
	if used >= maxDBBytes {
		return &limitHit{code: limitStorageFull, detail: textStorageFull, used: used, max: maxDBBytes}, nil
	}
	return nil, nil
}

// checkRecipeCount は L2。保存した数は持たず、そのつど数える（数がずれない）。
// 投稿のトランザクションの中で呼ぶ（数えてから入れるまでの間に、別の投稿が入らない）
func checkRecipeCount(q queryer, userID int64) (*limitHit, error) {
	var n int64
	if err := q.QueryRow("SELECT COUNT(*) FROM recipes WHERE user_id = ?", userID).Scan(&n); err != nil {
		return nil, err
	}
	if n >= int64(maxRecipesPerUser) {
		return &limitHit{code: limitRecipe, detail: textRecipeLimit}, nil
	}
	return nil, nil
}

// postRateQuery・signupRateQuery は、「1 時間より前でない行の数」と、「その中で、数が上限より 1 少なくなる時刻を決める行の created_at」を、
// 1 つの文で読む（2 つの文に分けると、その間に別の登録が入って、数と時刻が食いちがう）。
//   - w：数に入る行（created_at が境目より後。時計が戻って今より先の行も数える＝安全側）に、古い順の番号 rn と全体の数 n を付ける
//   - 取り出すのは rn ＝ n − 上限 + 1 の行。その行が数から出ると、数が「上限 − 1」になって次が通る。
//     数がちょうど上限なら rn ＝ 1（いちばん古い行）。上限より多い（時計が戻った・上限を下げた）ときも、正しい時刻になる
//   - 行が 0 件なら、結果も 0 行（呼ぶ側は「数 0」として扱う）
//
// 引数：?1 境目の時刻（今 − 1 時間）・?2 上限・（post_rate だけ）?3 利用者の番号
const (
	postRateQuery = `WITH w AS (
		SELECT created_at, ROW_NUMBER() OVER (ORDER BY created_at) AS rn, COUNT(*) OVER () AS n
		  FROM post_log WHERE user_id = ?3 AND created_at > ?1)
		SELECT n, created_at FROM w WHERE rn = max(n - ?2 + 1, 1)`
	signupRateQuery = `WITH w AS (
		SELECT created_at, ROW_NUMBER() OVER (ORDER BY created_at) AS rn, COUNT(*) OVER () AS n
		  FROM users WHERE created_at > ?1)
		SELECT n, created_at FROM w WHERE rn = max(n - ?2 + 1, 1)`
)

// checkWindow は、L3・L4 の共通の形：1 時間に max 件まで。超えていれば、Retry-After の秒を付けて断る
func checkWindow(q queryer, query string, args []any, max int, now time.Time, code, detail string) (*limitHit, error) {
	all := append([]any{formatTS(now.Add(-limitWindow)), max}, args...)
	var n int64
	var at string
	err := q.QueryRow(query, all...).Scan(&n, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil // 数に入る行が 0 件
	}
	if err != nil {
		return nil, err
	}
	if n < int64(max) {
		return nil, nil
	}
	return &limitHit{code: code, detail: detail, retryAfter: retryAfterSeconds(at, now)}, nil
}

// retryAfterSeconds は、その行が数から出るまでの秒（created_at ＋ 1 時間 − 今）。秒に切り上げ、最小 1。
// 行の時刻が読めない（手で壊した行）ときは、500 にせず 1 時間ぶんを返す（断ることは変わらない。目安の値だけが粗くなる）
func retryAfterSeconds(createdAt string, now time.Time) int {
	t, err := parseTS(createdAt)
	if err != nil {
		return int(limitWindow / time.Second)
	}
	left := t.Add(limitWindow).Sub(now)
	if left <= 0 {
		return 1
	}
	// 切り上げ：0.4 秒 → 1、1.5 秒 → 2、1 秒ちょうど → 1
	secs := int((left + time.Second - 1) / time.Second)
	if secs < 1 {
		secs = 1
	}
	return secs
}

// checkPostLimits は、投稿の上限を L1 → L2 → L3 の順に確かめる（待っても人の力で直らないものを先に言う）。
// 投稿のトランザクションの中で、番号札の確認のあと・親の確認の前に呼ぶ
func checkPostLimits(tx queryer, userID int64, now time.Time) (*limitHit, error) {
	if hit, err := checkStorage(tx); hit != nil || err != nil {
		return hit, err
	}
	if hit, err := checkRecipeCount(tx, userID); hit != nil || err != nil {
		return hit, err
	}
	return checkWindow(tx, postRateQuery, []any{userID}, maxPostsPerHour, now, limitPostRate, textPostRate)
}

// checkSignupLimits は、登録の上限を L1 → L4 の順に確かめる。
// bcrypt の前の「前確認」（q は db）と、トランザクションの中の確認（q は tx）の両方で使う
func checkSignupLimits(q queryer, now time.Time) (*limitHit, error) {
	if hit, err := checkStorage(q); hit != nil || err != nil {
		return hit, err
	}
	return checkWindow(q, signupRateQuery, nil, maxSignupsPerHour, now, limitSignupRate, textSignupRate)
}

// recordPost は、L3 の記録（post_log）に 1 行足す。レシピを保存したのと同じトランザクションの中でだけ呼ぶ
// （断ったとき・番号札が済んでいたときは呼ばない。削除しても、この行は消さない＝作って消すを繰り返しても数が戻らない）
func recordPost(tx *sql.Tx, userID int64, now time.Time) error {
	_, err := tx.Exec("INSERT INTO post_log (user_id, created_at) VALUES (?, ?)", userID, formatTS(now))
	return err
}

// writeLimit は、上限の 429 を返し、ログを 1 行残す（api-design-limits.md の「返事の形（本体）」「運用」の節）。
//   - 本文は {code, detail} だけ（fields は付けない）。Retry-After は post_rate・signup_rate だけ
//   - storage_full は ERROR（運営が気づく材料。使っている大きさ・上限・道）。ほかの 3 つは INFO（limit・user_id）
//   - userID は登録では 0（付けない）。メール・パスワード・札はログに入れない
func writeLimit(w http.ResponseWriter, route string, userID int64, hit *limitHit) {
	logger := reqLogger(w)
	if hit.code == limitStorageFull {
		msg := "DB の大きさが上限に達したため断った"
		if hit.logMsg != "" {
			msg = hit.logMsg
		}
		logger.Error(msg, "limit", hit.code, "used_bytes", hit.used, "max_bytes", hit.max, "route", route)
	} else {
		attrs := []any{"limit", hit.code, "route", route}
		if userID != 0 {
			attrs = append(attrs, "user_id", userID)
		}
		logger.Info("上限のため断った", attrs...)
	}
	if hit.retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(hit.retryAfter))
	}
	writeError(w, http.StatusTooManyRequests, hit.code, hit.detail, nil)
}
