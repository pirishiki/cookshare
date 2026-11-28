package main

import (
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"
)

// 第 3 段階 3-3 の PR ①（サーバー）：マイ記録のリベンジ待ち・もう気にしない・定番・作りたい。
// 決まりの本体は docs/api-design-stage3.md の 5 節「マイ記録（3-3）：リベンジ待ち・定番・作りたい」（返事の形・並び・判定の順）と
// 8 節（上限の数と文言）・9 節（削除したとき）。ここに決まりを書き写さない。
//   - GET /api/me/revenge-waiting?before=      リベンジ待ち（保存せず、読むたびに組み立てる）
//   - PUT・DELETE /api/cooks/{id}/dismiss       「もう気にしない」（dismissed_at を入れる・戻す）
//   - GET /api/me/staples・/api/me/wants        自分の定番・作りたい
//   - PUT・DELETE /api/recipes/{id}/staple・want  付ける・外す
// 3-4 のお気に入り（favorite。GET /api/me/favorites・PUT・DELETE /api/recipes/{id}/favorite）も、この同じ部品を使う（markFavorite）
// 付ける・外す・dismiss は、満杯（L1）・速さの上限で断らない（行は 1 人 200 件までの上限の中でしか増えない。8 節）。write_log にも足さない。

// maxMarksPerUser は、1 人が持てる定番・作りたいの数（8 節の表。定番と作りたいは別々に数える）。
// package 変数にしてあるのは、ほかの上限と同じく、テストが小さい値に差しかえられるようにするため
var maxMarksPerUser = 200

// 上限（collection_limit）の返事の code と detail（8 節の「`collection_limit` の返事の文言」の表。backend/mine_misc_test.go が設計書と突き合わせる）
const (
	limitCollection = "collection_limit"

	textWantLimit   = "作りたいに入れられるレシピは 200 件までです。いらないものを外してから、もう一度入れてください"
	textStapleLimit = "定番にできるレシピは 200 件までです。いらないものを外してから、もう一度入れてください"
)

// markKind は、定番・作りたい・お気に入りの違い。決まりは同じなので、同じ関数に流す
type markKind struct {
	table string // 表の名前。一覧の道（/api/me/<table>）の名前でもある
	op    string // runBeforeTxHook の名前（PUT の、数えて入れるトランザクションの前で呼ぶ）。道の末尾（/staple・/want）でもある
	route string // アクセスログの道の名前
	text  string // 上限に当たったときの detail
	what  string // ログの文
	max   *int   // 1 人が持てる数（テストが差しかえられるよう、変数を指す）
}

var (
	markStaple = &markKind{table: "staples", op: "staple", route: "/api/recipes/{id}/staple", text: textStapleLimit, what: "定番", max: &maxMarksPerUser}
	markWant   = &markKind{table: "wants", op: "want", route: "/api/recipes/{id}/want", text: textWantLimit, what: "作りたい", max: &maxMarksPerUser}
	// お気に入り（3-4）。付ける・外す・一覧の決まりは定番・作りたいと同じで、上限の数と文言だけがちがう（6 節・8 節）
	markFavorite = &markKind{table: "favorites", op: "favorite", route: "/api/recipes/{id}/favorite", text: textFavoriteLimit, what: "お気に入り", max: &maxFavoritesPerUser}
)

// recipeMarkRoute は、/api/recipes/{id}/staple・/api/recipes/{id}/want の道か調べる。この形でなければ ok=false。
// 形は合うが番号として読めないときは id=0（メソッドによらず「ない道」にするため ok=true で返す。ただし札の確認は番号の形より先。5 節の「判定の順」）
func recipeMarkRoute(path string) (k *markKind, id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/recipes/")
	if !found {
		return nil, 0, false
	}
	for _, c := range []*markKind{markStaple, markWant, markFavorite} {
		idPart, hit := strings.CutSuffix(rest, "/"+c.op)
		if !hit {
			continue
		}
		n, valid := parseRecipeID(idPart)
		if !valid {
			return c, 0, true
		}
		return c, n, true
	}
	return nil, 0, false
}

// cookDismissID は、/api/cooks/{id}/dismiss の道か調べる。この形でなければ ok=false。形は合うが番号として読めないときは id=0
func cookDismissID(path string) (id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/cooks/")
	if !found {
		return 0, false
	}
	idPart, hit := strings.CutSuffix(rest, "/dismiss")
	if !hit {
		return 0, false
	}
	n, valid := parseRecipeID(idPart)
	if !valid {
		return 0, true
	}
	return n, true
}

// ---------------------------------------------------------------------------
// 付ける・外す：PUT／DELETE /api/recipes/{id}/staple・want
// ---------------------------------------------------------------------------

// handleMarkRoute は、定番・作りたいの付け外しを振り分ける。
// 判定の順（5 節）：メソッドちがい（405）→ 札（401）→ 番号の形・存在（404）。コツ・なるほどの道（番号の形が先）とは逆
func (a *App) handleMarkRoute(w http.ResponseWriter, r *http.Request, k *markKind, id int64) {
	switch r.Method {
	case http.MethodPut:
		a.putMark(w, r, k, id)
	case http.MethodDelete:
		a.deleteMark(w, r, k, id)
	default:
		// 番号として読めない id は、メソッドによらず 404（コツ・なるほどの道と同じ。405 と 404 に分けない）
		if id == 0 {
			writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
			return
		}
		methodNotAllowed(w, "PUT, DELETE")
	}
}

// markOutcome は、付ける・外すの結果
type markOutcome int

const (
	markDone     markOutcome = iota // 204（付いた・外れた・もともとその状態だった）
	markNoRecipe                    // 404（レシピがない・消えた）
	markLimit                       // 429（上限。新しく付けるときだけ）
)

func (a *App) putMark(w http.ResponseWriter, r *http.Request, k *markKind, recipeID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	if recipeID == 0 { // 番号として読めない（札の確認のあと）
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	out, err := a.addMark(k, user.ID, recipeID)
	if err != nil {
		serverError(w, k.what+"の保存に失敗", err)
		return
	}
	switch out {
	case markNoRecipe:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case markLimit:
		writeLimit(w, "PUT "+k.route, user.ID, &limitHit{code: limitCollection, detail: k.text})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// addMark は、レシピの確認・すでに付いているかの確認・数える・入れるを、1 つのトランザクションで行う。
// 分けると、同時に 2 本来たとき 200 件を超える（数えたあと入れるまでの間に、別の PUT が入る）・確認のあとレシピが消えて外部キーの失敗（500）になる。
// 接続は 1 本なので、同じ人の同時の PUT はここで順番になる（B1）。
// すでに付いているときは、上限に当たっていても 204 のまま何もしない（2 回押し・別のタブで帯が出ない・付けた日時も変えない）
func (a *App) addMark(k *markKind, userID, recipeID int64) (markOutcome, error) {
	a.runBeforeTxHook(k.op) // テスト用の差しこみ口（本番では何もしない）
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 札の確認のあとに消えた人は 401（F8。確かめないと外部キーの失敗で 500）
		return 0, err
	}

	var one int
	err = tx.QueryRow("SELECT 1 FROM recipes WHERE id = ?", recipeID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return markNoRecipe, nil
	}
	if err != nil {
		return 0, err
	}
	err = tx.QueryRow("SELECT 1 FROM "+k.table+" WHERE user_id = ? AND recipe_id = ?", userID, recipeID).Scan(&one)
	if err == nil {
		return markDone, nil // すでに付いている：何もしない
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	// 保存した数は持たず、そのつど数える（主キー (user_id, recipe_id) の索引の範囲を数えるだけ）
	var n int
	if err := tx.QueryRow("SELECT COUNT(*) FROM "+k.table+" WHERE user_id = ?", userID).Scan(&n); err != nil {
		return 0, err
	}
	if n >= *k.max {
		return markLimit, nil
	}
	if _, err := tx.Exec("INSERT INTO "+k.table+" (user_id, recipe_id, created_at) VALUES (?, ?, ?)",
		userID, recipeID, formatTS(a.clock.Now())); err != nil {
		return 0, err
	}
	return markDone, tx.Commit()
}

func (a *App) deleteMark(w http.ResponseWriter, r *http.Request, k *markKind, recipeID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	if recipeID == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	out, err := a.removeMark(k, user.ID, recipeID)
	if err != nil {
		serverError(w, k.what+"の取り消しに失敗", err)
		return
	}
	if out == markNoRecipe {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// removeMark は、レシピがあるかを確かめて、自分の行を消す（付いていなければ何もしない。上限・満杯では断らない）
func (a *App) removeMark(k *markKind, userID, recipeID int64) (markOutcome, error) {
	a.runBeforeTxHook(k.op + "-delete") // テスト用の差しこみ口（本番では何もしない）
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 消えた人の行は一緒に消えていて黙った 204 になるので、先に 401（F8・G14）
		return 0, err
	}
	var one int
	err = tx.QueryRow("SELECT 1 FROM recipes WHERE id = ?", recipeID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return markNoRecipe, nil
	}
	if err != nil {
		return 0, err
	}
	if _, err := tx.Exec("DELETE FROM "+k.table+" WHERE user_id = ? AND recipe_id = ?", userID, recipeID); err != nil {
		return 0, err
	}
	return markDone, tx.Commit()
}

// ---------------------------------------------------------------------------
// 一覧：GET /api/me/staples・/api/me/wants
// ---------------------------------------------------------------------------

// markedItemJSON は、一覧の 1 件：レシピの一覧のカードと同じ欄に、付けた日時 addedAt を足したもの（5 節）
type markedItemJSON struct {
	recipeListItem
	AddedAt string `json:"addedAt"`
}

// markedListQuery は、自分（?1）の定番・作りたいの 1 ページ（%s は表の名前）。並びは付けた日時（秒）の新しい順、同じ秒はレシピの番号の大きい順。
// 目印があれば（付けた日時, レシピの番号）が目印より前のものだけ。created_at は決まった形の文字（UTC・秒まで）なので、文字の大小が時刻の大小と同じ。
// 主キー・並び用の索引 (user_id, created_at, recipe_id) で自分の行だけを引く（表を全部読まない。測った数は api-design-stage3.md の 4 節の「速さ（測った数）」）。
// 引数は番号つき（?1 自分・?2 目印あり〈0/1〉・?3 目印の日時の文字・?4 目印のレシピの番号・?5 読む件数）。
// 列はレシピの一覧のカード（recipeCardColumns）と同じ。作者名は今の表示名
const markedListQuery = `SELECT ` + recipeCardColumns + `, m.created_at
	  FROM %s m
	  JOIN recipes r ON r.id = m.recipe_id
	  JOIN users u ON u.id = r.user_id
	 WHERE m.user_id = ?1 AND (?2 = 0 OR (m.created_at, m.recipe_id) < (?3, ?4))
	 ORDER BY m.created_at DESC, m.recipe_id DESC
	 LIMIT ?5`

// listMarked は、自分の定番・作りたいの一覧。判定の順：札（401）→ ? の値が URL として読めない（400。fields なし）→
// before の形（400 fields.before）→ 読む
func (a *App) listMarked(w http.ResponseWriter, r *http.Request, k *markKind) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	hasBefore, beforeTS, beforeID := 0, "", int64(0)
	if found {
		// 目印の形は「<付けた秒（UTC のエポック秒）>-<レシピ番号>」（更新順と同じ読み方。表せる最後の秒より先・ほかの形は 400）
		sec, id, valid := parseUpdatedCursor(val)
		if !valid {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
			return
		}
		hasBefore, beforeTS, beforeID = 1, formatTS(time.Unix(sec, 0)), id
	}
	items, err := a.readMarked(k, user.ID, hasBefore, beforeTS, beforeID)
	if err != nil {
		serverError(w, k.what+"の一覧の読み出しに失敗", err)
		return
	}
	// 21 件目があれば続きがある。目印は、最後の行の「<付けた秒>-<レシピ番号>」
	var next any
	if len(items) > pageSize {
		items = items[:pageSize]
		last := items[len(items)-1]
		t, err := parseTS(last.AddedAt)
		if err != nil {
			serverError(w, "付けた日時の読み取りに失敗", err)
			return
		}
		next = fmt.Sprintf("%d-%d", t.Unix(), last.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// ---------------------------------------------------------------------------
// もう気にしない：PUT／DELETE /api/cooks/{id}/dismiss
// ---------------------------------------------------------------------------

// handleDismissRoute は、dismiss の付け外しを振り分ける。判定の順：メソッドちがい（405）→ 札（401）→ 番号の形（404）→ 記録（404）
func (a *App) handleDismissRoute(w http.ResponseWriter, r *http.Request, id int64) {
	var put bool
	switch r.Method {
	case http.MethodPut:
		put = true
	case http.MethodDelete:
	default:
		// 番号として読めない id は、メソッドによらず 404（定番・作りたいの道と同じ）
		if id == 0 {
			writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
			return
		}
		methodNotAllowed(w, "PUT, DELETE")
		return
	}
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	if id == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	found, err := a.setDismissed(user.ID, id, put)
	if err != nil {
		serverError(w, "もう気にしないの保存に失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// setDismissed は、本人の fail の記録の dismissed_at を入れる（put）・戻す。記録の確認と書き込みを 1 つのトランザクションで行う
// （確認のあと書くまでの間に記録が消されても、先に消えていれば 404）。他人の記録・good の記録・ない記録・消した記録は found=false
// （他人の記録があるかを教えない）。すでにその状態なら何も書かない（2 回目の PUT で日時を書きかえない）
func (a *App) setDismissed(userID, cookID int64, put bool) (found bool, err error) {
	a.runBeforeTxHook("dismiss") // テスト用の差しこみ口（本番では何もしない）
	tx, err := a.store.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 消えた人の記録は一緒に消えていて 404 に見えるので、先に 401（F8・G14）
		return false, err
	}
	var owner int64
	var result string
	err = tx.QueryRow("SELECT user_id, result FROM cooks WHERE id = ?", cookID).Scan(&owner, &result)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if owner != userID || result != "fail" {
		return false, nil
	}
	if put {
		_, err = tx.Exec("UPDATE cooks SET dismissed_at = ? WHERE id = ? AND dismissed_at IS NULL", formatTS(a.clock.Now()), cookID)
	} else {
		_, err = tx.Exec("UPDATE cooks SET dismissed_at = NULL WHERE id = ? AND dismissed_at IS NOT NULL", cookID)
	}
	if err != nil {
		return false, err
	}
	return true, tx.Commit()
}

// ---------------------------------------------------------------------------
// リベンジ待ち：GET /api/me/revenge-waiting
// ---------------------------------------------------------------------------

// waitingCookJSON は、リベンジ待ちの失敗の記録。note は付けていないときキーを出さない（cooks/mine と同じ）
type waitingCookJSON struct {
	ID        int64    `json:"id"`
	Reasons   []string `json:"reasons"`
	Note      string   `json:"note,omitempty"`
	CreatedAt string   `json:"createdAt"`
}

// waitingJSON は、リベンジ待ち 1 件（5 節の「リベンジ待ちの決まり」の欄）。canRevenge は、レシピが残っていれば true
type waitingJSON struct {
	Recipe     storyRecipeJSON `json:"recipe"`
	Cook       waitingCookJSON `json:"cook"`
	CanRevenge bool            `json:"canRevenge"`
}

// リベンジ待ちの決まり（結果の意味。本体は api-design-stage3.md の 5 節「リベンジ待ちの決まり」）：
//  1. 自分の fail の記録のうち「そのレシピの最新の fail（cooks.id が最大）」だけが候補。**最新かどうかは、before・外し済みに関係なく全部の記録で決める**。
//     before や「外されていない」を先にかけると、最新の失敗が外されたとき・目印より後ろのとき、古い失敗が「最新」として戻ってくる（MR2・MR8・MR17）
//  2. その 1 件が、外されていない（dismissed_at なし）・物語が成立していない（storyFormedExists）ものだけ
//  3. 新しい順（cook.id の大きい順）・before（cook.id より前）・LIMIT
//
// 読み方は 2 通り（結果は同じ。速さだけがちがう。測った数は api-design-stage3.md の 4 節「速さ（測った数）」）：
//   - 歩く形（waitingWalkQuery）：自分の fail の記録を、新しい順に索引でたどり、1 行ずつ「最新か」「外されていないか」「成立していないか」を確かめて、
//     20 件（余裕を持って 21 件）で止まる。**読む行は番号の範囲（窓。waitingWindow 件ぶん）の中だけ**で、全部を集計しない。20 件に届かなければ窓を下へ進める（最大 waitingMaxRounds 枚）。
//     「最新か」は、同じレシピにもっと新しい fail が 1 件でもあるかを、索引で 1 回引いて確かめる（NOT EXISTS）。
//   - 全部集計する形（waitingFullQuery）：レシピごとの最新を全部作ってから絞る。歩く形が窓の中で 20 件に届かず、窓の外にも続きがありうるときだけ使う
//     （同じレシピに fail が何万件も重なって、新しい行がほとんど「最新でない」ときは、歩くより集計のほうが速い）。
//
// 窓の使い方・切りかえは readWaitingPage を見る。
var waitingWindow = 5000 // 歩く形が 1 回に調べる「外されていない fail の記録」の数の上限（テストが小さい数に差しかえて、窓の端の場面を確かめる）

// waitingWindowQuery は、歩く形の窓：自分（?1）の「外されていない」fail の記録のうち、番号が ?2 より小さい新しいほうから ?3 件の数（n）と、
// その中の最小の番号（lo）。外された記録は数えない（歩くとき索引の中の dismissed_at を見るだけで飛ばせて安いので、窓の数に入れない。
// 数に入れると、外した記録が窓の数より多い人が、いつも全部集計する形に落ちる）。
// 索引 cooks_user_fail_id だけで数えられる（表を読まない）。n が ?3 より少なければ、自分の外されていない記録は全部この窓の中（窓の外はない）
const waitingWindowQuery = `SELECT COUNT(*), COALESCE(MIN(id), 0)
	  FROM (SELECT w.id FROM cooks w WHERE w.user_id = ?1 AND w.result = 'fail' AND w.dismissed_at IS NULL AND w.id < ?2 ORDER BY w.id DESC LIMIT ?3)`

// waitingWalkQuery は、自分（?1）のリベンジ待ちを、記録の番号が ?2 より小さく ?4 以上の窓の中から、大きい順に ?3 件読む（歩く形）。
// 索引 cooks_user_fail_id（user_id, id, recipe_id, dismissed_at。result='fail' の行だけ）を、番号の大きい順にたどる（並べ直さない）
const waitingWalkQuery = `SELECT c.id, c.recipe_id, c.recipe_title, c.reasons, c.note, c.created_at, r.title
	  FROM cooks c
	  LEFT JOIN recipes r ON r.id = c.recipe_id
	 WHERE c.user_id = ?1 AND c.result = 'fail' AND c.id < ?2 AND c.id >= ?4
	   AND c.dismissed_at IS NULL
	   AND NOT EXISTS (SELECT 1 FROM cooks k WHERE k.user_id = ?1 AND k.recipe_id = c.recipe_id AND k.result = 'fail' AND k.id > c.id)
	   AND NOT ` + storyFormedExists + `
	 ORDER BY c.id DESC
	 LIMIT ?3`

// waitingFullQuery は、自分（?1）のリベンジ待ちを、記録の番号が ?2 より小さいものから、大きい順に ?3 件読む（全部集計する形）。
// latest＝自分の fail の記録を、レシピごとに最新の 1 件（cooks.id が最大）に絞る。**ここが先**（上の 1）
const waitingFullQuery = `WITH latest AS (
	SELECT MAX(k.id) AS id FROM cooks k WHERE k.user_id = ?1 AND k.result = 'fail' GROUP BY k.recipe_id)
	SELECT c.id, c.recipe_id, c.recipe_title, c.reasons, c.note, c.created_at, r.title
	  FROM latest
	  JOIN cooks c ON c.id = latest.id
	  LEFT JOIN recipes r ON r.id = c.recipe_id
	 WHERE c.dismissed_at IS NULL AND c.id < ?2
	   AND NOT ` + storyFormedExists + `
	 ORDER BY c.id DESC
	 LIMIT ?3`

// readWaiting は、リベンジ待ちの問い合わせ 1 つを流して、行を全部読んで（rows を閉じて）返す。0 件でも nil でなく空の配列（JSON で [] にするため）
func readWaiting(tx *sql.Tx, query string, args ...any) ([]waitingJSON, error) {
	rows, err := tx.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []waitingJSON{}
	for rows.Next() {
		var it waitingJSON
		var reasons string
		var title sql.NullString
		if err := rows.Scan(&it.Cook.ID, &it.Recipe.ID, &it.Recipe.Title, &reasons, &it.Cook.Note, &it.Cook.CreatedAt, &title); err != nil {
			return nil, err
		}
		it.Cook.Reasons = splitReasons(reasons) // 保存した順のまま
		// レシピが残っていれば今の題・リベンジ版を作れる。消えていれば記録の写しの題（scan で入れた recipe_title）のまま・作れない
		if title.Valid {
			it.Recipe.Title = title.String
			it.CanRevenge = true
		} else {
			it.Recipe.Deleted = true
		}
		items = append(items, it)
	}
	return items, rows.Err()
}

// waitingMaxRounds は、歩く形が窓を何枚まで進めるか（1 枚 = waitingWindow 件）。これで 20 件に届かず、まだ続きがありうるときは、全部集計する形に切りかえる
const waitingMaxRounds = 3

// readWaitingPage は、番号が before より小さいリベンジ待ちを、大きい順に limit 件まで読む（呼ぶ側が limit に pageSize+1 を渡して、続きの有無を見る）。
// 歩く形で窓を 1 枚ずつ下へ進め（最大 waitingMaxRounds 枚）、limit 件そろえば止める。そろわず、窓の外にも続きがありうるときだけ、全部集計する形で読み直す。
// どの読み方でも結果は同じ（上の「リベンジ待ちの決まり」）。窓の枚数・大きさは、速さだけを変える
func readWaitingPage(tx *sql.Tx, userID, before int64, limit int) ([]waitingJSON, error) {
	items := []waitingJSON{}
	cursor := before // 次の窓は、番号が cursor より小さいところから
	for round := 0; round < waitingMaxRounds; round++ {
		// 1. 窓を決める：番号が cursor より小さい新しいほうから、外されていない fail の記録を waitingWindow 件（lo は窓の中で最小の番号）。
		//    n が窓の数に届かなければ、自分の外されていない記録はここで全部（窓の外はない）。下限なし（lo=0）で歩く
		var n int
		var lo int64
		if err := tx.QueryRow(waitingWindowQuery, userID, cursor, waitingWindow).Scan(&n, &lo); err != nil {
			return nil, err
		}
		windowFull := n >= waitingWindow
		if !windowFull {
			lo = 0
		}
		// 2. 窓の中を新しい順に歩く。「最新か」は、窓の外も含めた全部の記録で確かめる（NOT EXISTS）ので、窓で区切っても結果は変わらない
		got, err := readWaiting(tx, waitingWalkQuery, userID, cursor, limit-len(items), lo)
		if err != nil {
			return nil, err
		}
		items = append(items, got...)
		// 3. そろった・自分の記録の全部を見終わった：終わり。窓の中で limit 件そろえば、それより古い記録は limit 件のあとなので読まなくてよい
		if len(items) >= limit || !windowFull {
			return items, nil
		}
		cursor = lo // 次の窓へ（この窓の最小の番号より前）
	}
	// 窓を waitingMaxRounds 枚進めても limit 件にならず、まだ古い記録が残りうる：全部集計する形で、最初から読み直す
	return readWaiting(tx, waitingFullQuery, userID, before, limit)
}

// listRevengeWaiting は、自分のリベンジ待ち（20 件ずつ・cook.id の大きい順）。判定の順：札（401）→ ? の値が URL として読めない（400。fields なし）→
// before の形（400 fields.before。物語の before と同じ：半角数字だけで 1 以上）→ 読む
func (a *App) listRevengeWaiting(w http.ResponseWriter, r *http.Request) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	before := int64(math.MaxInt64) // 目印がなければ、いちばん新しいものから
	if found {
		id, valid := parseRecipeID(val)
		if !valid {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
			return
		}
		before = id
	}
	items, err := a.readWaitingSnapshot(user.ID, before, pageSize+1)
	if err != nil {
		serverError(w, "リベンジ待ちの読み出しに失敗", err)
		return
	}
	var next any // 続きがなければ null。あれば数（そのページの最後の cook.id）
	if len(items) > pageSize {
		items = items[:pageSize]
		next = items[len(items)-1].Cook.ID
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// readWaitingSnapshot は、窓の数・歩く形・全部集計する形が同じ時点の DB を見るように、1 つの読み取りのトランザクションで読む
// （途中で別の人が書いても、1 ページの中でずれない）。接続は 1 本なので、tx の中の問い合わせは、前の rows を閉じてから次を流す
// （readWaiting が閉じる）。この関数を抜けた時点で接続は返っている（接続を持ったまま返事を書かない）
func (a *App) readWaitingSnapshot(userID, before int64, limit int) ([]waitingJSON, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck // 読み取りだけ。Rollback の失敗は結果に影響しない
	return readWaitingPage(tx, userID, before, limit)
}

// readMarked は、定番・作りたい・お気に入りの 1 ページ（21 件まで）を読む。この関数を抜けた時点で接続は返っている
// （接続を持ったまま返事を書かない）
func (a *App) readMarked(k *markKind, userID int64, hasBefore int, beforeTS string, beforeID int64) ([]markedItemJSON, error) {
	rows, err := a.store.db.Query(fmt.Sprintf(markedListQuery, k.table), userID, hasBefore, beforeTS, beforeID, pageSize+1)
	if err != nil {
		return nil, stageErr("一覧の問い合わせ", err)
	}
	defer rows.Close()
	items := []markedItemJSON{} // 空でも null にせず []
	for rows.Next() {
		var it markedItemJSON
		var revenge bool
		var ph listPhoto
		if err := rows.Scan(&it.ID, &it.Title, &it.AuthorDisplayName, &it.IngredientCount, &it.CreatedAt, &it.UpdatedAt,
			&it.ChildCount, &it.IsArrangement, &revenge, &it.Favorites, &ph.key, &ph.w, &ph.h, &it.AddedAt); err != nil {
			return nil, fmt.Errorf("行の読み出し：%w", err)
		}
		it.Photo = ph.json() // 一覧のカードと同じ欄（MR18。3-5 の写真も）
		it.Kind = arrangeKind(it.IsArrangement, revenge)
		items = append(items, it)
	}
	return items, stageErr("途中でエラー", rows.Err())
}
