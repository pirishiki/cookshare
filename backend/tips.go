package main

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// 第 3 段階 3-2 の PR ①（サーバー）：みんなのコツの一覧・なるほど・コツを消す・届いたこと。
// 決まりの本体は docs/api-design-stage3.md の 4 節（道と返事の形）・8 節（上限）・9 節（削除したとき）。
//   - GET /api/recipes/{id}/tips?before=  コツの一覧（なるほどの多い順・同数は新しい順。札なしでも読める）
//   - PUT・DELETE /api/tips/{id}/thanks   なるほど（1 人 1 回。自分のコツには PUT は 403、DELETE は 204 で何もしない）
//   - DELETE /api/cooks/{id}/tip           コツを消す（本人の記録だけ。コツのない記録・2 回目は 404）
//   - GET /api/me/received?recipe=         届いたこと（自分のレシピに付いた、ほかの人の good の記録。新しい順・50 件。?recipe でそのレシピだけ）
// なるほど・コツを消す・読む道は、上限（L1・速さ）で断らない（8 節：付ける・外す・読む・消す道は断らない）。write_log にも足さない。

const maxReceived = 50 // 届いたことの件数（8 節の「1 回の返事の大きさ」）

// recipeTipsID は、/api/recipes/{id}/tips の道か調べる。この形でなければ ok=false。形は合うが番号として読めないときは id=0
// （/api/recipes/abc/tips。メソッドによらず 404 にするため、ok=true で返す。cookTipID と同じ読み方）
func recipeTipsID(path string) (id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/recipes/")
	if !found {
		return 0, false
	}
	idPart, hit := strings.CutSuffix(rest, "/tips")
	if !hit {
		return 0, false
	}
	n, valid := parseRecipeID(idPart)
	if !valid {
		return 0, true
	}
	return n, true
}

// tipThanksID は、/api/tips/{id}/thanks の道か調べる。この形でなければ ok=false。形は合うが番号として読めないときは id=0
func tipThanksID(path string) (id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/tips/")
	if !found {
		return 0, false
	}
	idPart, hit := strings.CutSuffix(rest, "/thanks")
	if !hit {
		return 0, false
	}
	n, valid := parseRecipeID(idPart)
	if !valid {
		return 0, true
	}
	return n, true
}

// methodNotAllowed は、405 と Allow を返す
func methodNotAllowed(w http.ResponseWriter, allow string) {
	w.Header().Set("Allow", allow)
	writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
}

// handleTipsRoute は、/api/tips/ の下を振り分ける。/api/tips/{id}/thanks（PUT・DELETE）だけがあり、ほかはメソッドによらず 404。
// 番号として読めないものも、メソッドと札のあるなしによらず 404（札の確認より先。ほかの道と同じ）
func (a *App) handleTipsRoute(w http.ResponseWriter, r *http.Request) {
	id, ok := tipThanksID(r.URL.Path)
	if !ok || id == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	switch r.Method {
	case http.MethodPut:
		a.putThanks(w, r, id)
	case http.MethodDelete:
		a.deleteThanks(w, r, id)
	default:
		methodNotAllowed(w, "PUT, DELETE")
	}
}

// ---------------------------------------------------------------------------
// なるほど：PUT／DELETE /api/tips/{id}/thanks
// ---------------------------------------------------------------------------

// thanksOutcome は、なるほどの付け外しの結果
type thanksOutcome int

const (
	thanksDone      thanksOutcome = iota // 204（付いた・外れた・もともとその状態だった・自分のコツへの DELETE）
	thanksNoTip                          // 404（コツがない・消えた）
	thanksOwnTipPut                      // 403（自分のコツに付けようとした）
)

// putThanks は、なるほどを付ける。本文は読まない（付いていても無視する）。
// 判定の順：札（401）→ コツがあるか（404）→ 自分のコツか（403）→ 付ける（付いていれば何もしない）
func (a *App) putThanks(w http.ResponseWriter, r *http.Request, tipID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	out, err := a.changeThanks(tipID, user.ID, true)
	if err != nil {
		serverError(w, "なるほどの保存に失敗", err)
		return
	}
	writeThanksOutcome(w, out)
}

// deleteThanks は、なるほどを外す。付いていなくても 204。自分のコツへの DELETE も 204 で何もしない（行はもともとない。2026-11-21 にユーザーが A で決定）
func (a *App) deleteThanks(w http.ResponseWriter, r *http.Request, tipID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	out, err := a.changeThanks(tipID, user.ID, false)
	if err != nil {
		serverError(w, "なるほどの取り消しに失敗", err)
		return
	}
	writeThanksOutcome(w, out)
}

func writeThanksOutcome(w http.ResponseWriter, out thanksOutcome) {
	switch out {
	case thanksNoTip:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case thanksOwnTipPut:
		writeError(w, http.StatusForbidden, "forbidden", textOwnTip, nil)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// textOwnTip は、自分のコツになるほどを付けようとしたとき（403）
const textOwnTip = "自分のコツには「なるほど」を付けられません"

// changeThanks は、コツの確認と付け外しを 1 つのトランザクションで行う。
// 確認と書き込みを分けると、その間にコツが消えたとき、外部キーの失敗（500）になるか、行き先のない行が残るため。
// 接続は 1 本なので、同時のコツ・記録・レシピの削除とは、ここで順番になる（先に消えていれば 404）。
// 同じ人の 2 回目・2 つのタブの同時の PUT は、主キー (tip_id, user_id) の ON CONFLICT DO NOTHING で 1 行のまま（500 にしない）
func (a *App) changeThanks(tipID, userID int64, put bool) (thanksOutcome, error) {
	if put {
		a.runBeforeTxHook("thanks")
	} else {
		a.runBeforeTxHook("thanks-delete")
	}
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	// 呼ぶ人が途中で消えたら 401（付けるのは外部キーの失敗の 500、外すのは何もしない 204 になるため。F8・G7）
	if err := checkCaller(tx, userID); err != nil {
		return 0, err
	}

	var author int64
	err = tx.QueryRow("SELECT user_id FROM tips WHERE id = ?", tipID).Scan(&author)
	if errors.Is(err, sql.ErrNoRows) {
		return thanksNoTip, nil
	}
	if err != nil {
		return 0, err
	}
	if author == userID {
		if put {
			return thanksOwnTipPut, nil
		}
		return thanksDone, nil // 自分のコツへの DELETE：行はもともとない（PUT が 403 なので）。何もしない
	}
	if put {
		_, err = tx.Exec("INSERT INTO tip_thanks (tip_id, user_id) VALUES (?, ?) ON CONFLICT (tip_id, user_id) DO NOTHING", tipID, userID)
	} else {
		_, err = tx.Exec("DELETE FROM tip_thanks WHERE tip_id = ? AND user_id = ?", tipID, userID)
	}
	if err != nil {
		return 0, err
	}
	return thanksDone, tx.Commit()
}

// ---------------------------------------------------------------------------
// コツを消す：DELETE /api/cooks/{id}/tip
// ---------------------------------------------------------------------------

// deleteCookTip は、本人の記録のコツを消す。成功は 204（本文なし）。
// 他人の記録・ない記録・消した記録・コツのない記録（コツなしの good・fail）・消したあとの 2 回目は、どれも 404
// （2026-11-21 にユーザーが A で決定。他人の記録があるかを教えない）。
// そのコツのなるほどは、tip_thanks の ON DELETE CASCADE で同じ文の中で消える（途中で失敗したら、コツもなるほども残る）。
// 記録・write_log は変わらない。消す道なので、満杯・速さの上限でも断らない
func (a *App) deleteCookTip(w http.ResponseWriter, r *http.Request, cookID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	found, err := a.removeCookTip(cookID, user.ID)
	if err != nil {
		serverError(w, "コツの削除に失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// removeCookTip は、本人の記録（cookID・userID）のコツを消す。消す行がなければ found=false。
// 本人の記録かは、DELETE の条件の中の副問い合わせで確かめる（1 つの文なので、確かめてから消すまでの間に別の操作が入らない）
func (a *App) removeCookTip(cookID, userID int64) (found bool, err error) {
	a.runBeforeTxHook("tip-delete")
	tx, err := a.store.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	// 呼ぶ人が途中で消えたら 401（消えた人の記録とコツは一緒に消えているので、確かめないと 404 に見える。F8・G7）
	if err := checkCaller(tx, userID); err != nil {
		return false, err
	}
	res, err := tx.Exec(`DELETE FROM tips WHERE cook_id = ?
		AND EXISTS (SELECT 1 FROM cooks WHERE id = ? AND user_id = ?)`, cookID, cookID, userID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, tx.Commit()
}

// ---------------------------------------------------------------------------
// コツの一覧：GET /api/recipes/{id}/tips?before=<なるほどの数>-<コツの番号>
// ---------------------------------------------------------------------------

type tipAuthorJSON struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"displayName"`
}

// tipItemJSON は、一覧の 1 行（4 節の「一覧」の 6 つと、mine が真の行にだけ cookId。メール・ユーザー名・他人の記録の番号は返さない）。
// CookID は、そのコツの記録の番号（画面が DELETE /api/cooks/{cookId}/tip で自分のコツを消すのに使う。2026-11-22 にユーザーが A で決定）。
// 他人の行ではキーごと出さない（omitempty。番号は 1 以上なので、0 は「出さない」の印になる。null も出さない）
type tipItemJSON struct {
	ID          int64         `json:"id"`
	Author      tipAuthorJSON `json:"author"`
	Body        string        `json:"body"`
	Thanks      int64         `json:"thanks"`
	ThankedByMe bool          `json:"thankedByMe"`
	Mine        bool          `json:"mine"`
	CookID      int64         `json:"cookId,omitempty"`
}

// tipListQuery は、1 つのレシピのコツの 1 ページ（21 件）を読む。
// 並び：なるほどの数の多い順・同数はコツの番号の大きい順（新しい順。番号は AUTOINCREMENT で使い回さず、時計が戻っても入れかわらない）。
// なるほどの数は保存せず、そのつど数える（1 節）。数は 1 つの SELECT の中で数えるので、行ごとに問い合わせを足さない（N+1 にしない）。
// コツごとの数は、主キー (tip_id, user_id) の索引の範囲を数えるだけで、tip_thanks を全部は読まない。
// 目印があれば、（なるほどの数, 番号）が目印より前のものだけ（目印の行そのものは出ない）。
// 引数は番号つき（?1 レシピ・?2 見ている人〈未ログインは 0＝誰とも一致しない〉・?3 目印あり〈0/1〉・?4 目印の数・?5 目印の番号・?6 読む件数）
const tipListQuery = `SELECT id, user_id, display_name, body, n, me, cook_id FROM (
	SELECT t.id AS id, t.user_id AS user_id, u.display_name AS display_name, t.body AS body, t.cook_id AS cook_id,
	       (SELECT COUNT(*) FROM tip_thanks s WHERE s.tip_id = t.id) AS n,
	       EXISTS (SELECT 1 FROM tip_thanks s WHERE s.tip_id = t.id AND s.user_id = ?2) AS me
	  FROM tips t JOIN users u ON u.id = t.user_id
	 WHERE t.recipe_id = ?1)
 WHERE (?3 = 0 OR (n, id) < (?4, ?5))
 ORDER BY n DESC, id DESC
 LIMIT ?6`

// listTips は、コツの一覧。札がなくても読める（mine・thankedByMe は偽）。札が付いているのに正しくないときは 401（詳細と同じ。
// 2026-11-21 にユーザーが A で決定）。判定の順：札（401）→ 目印の形（400）→ レシピがあるか（404）
func (a *App) listTips(w http.ResponseWriter, r *http.Request, recipeID int64) {
	viewer, ok := a.detailViewer(w, r)
	if !ok {
		return
	}
	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	hasBefore, beforeN, beforeID := 0, int64(0), int64(0)
	if found {
		// 目印の形は、アレンジが多い順と同じ「<数>-<番号>」（数は 0 でもよい・番号は 1 以上。api-design-arrange.md の「読み進める」）
		n, id, ok := parseDashCursor(val)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
			return
		}
		hasBefore, beforeN, beforeID = 1, n, id
	}
	items, recipeFound, err := a.readTips(recipeID, viewer, hasBefore, beforeN, beforeID)
	if err != nil {
		serverError(w, "コツの一覧の読み出しに失敗", err)
		return
	}
	if !recipeFound {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	// 21 件目があれば続きがある（ちょうど 20 件で終わるときは null）。目印は、並べたのと同じ問い合わせで数えた値
	var next any
	if len(items) > pageSize {
		items = items[:pageSize]
		last := items[len(items)-1]
		next = fmt.Sprintf("%d-%d", last.Thanks, last.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// readTips は、レシピがあるかの確認と一覧の読み出しを、1 つの読むトランザクションで行う
// （分けると、その間にレシピが消されたとき、404 ではなく「コツ 0 件」の 200 を返してしまう）。中では tx だけを使う（接続は 1 本）。
// この関数を抜けた時点で接続は返っている（接続を持ったまま返事を書かない）
func (a *App) readTips(recipeID, viewer int64, hasBefore int, beforeN, beforeID int64) (items []tipItemJSON, recipeFound bool, err error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return nil, false, stageErr("読み取りの開始", err)
	}
	defer tx.Rollback() //nolint:errcheck // 読み取りだけ。Rollback の失敗は結果に影響しない
	var one int
	err = tx.QueryRow("SELECT 1 FROM recipes WHERE id = ?", recipeID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("レシピの確認：%w", err)
	}
	rows, err := tx.Query(tipListQuery, recipeID, viewer, hasBefore, beforeN, beforeID, pageSize+1)
	if err != nil {
		return nil, false, fmt.Errorf("一覧の問い合わせ：%w", err)
	}
	defer rows.Close()
	items = []tipItemJSON{} // 空でも null にせず []
	for rows.Next() {
		var it tipItemJSON
		var cookID int64
		if err := rows.Scan(&it.ID, &it.Author.ID, &it.Author.DisplayName, &it.Body, &it.Thanks, &it.ThankedByMe, &cookID); err != nil {
			return nil, false, fmt.Errorf("行の読み出し：%w", err)
		}
		it.Mine = viewer != 0 && it.Author.ID == viewer
		// 記録の番号は、本人の行にだけ付ける（他人の記録の番号は返さない。他人の行は 0 のまま＝キーを出さない）
		if it.Mine {
			it.CookID = cookID
		}
		items = append(items, it)
	}
	return items, true, stageErr("途中でエラー", rows.Err())
}

// ---------------------------------------------------------------------------
// 届いたこと：GET /api/me/received
// ---------------------------------------------------------------------------

type receivedCookerJSON struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"displayName"`
}

// receivedItemJSON は、届いたことの 1 件（4 節の「届いたこと」の欄）。失敗の理由・メモ・メールは返さない
type receivedItemJSON struct {
	CookID      int64              `json:"cookId"`
	RecipeID    int64              `json:"recipeId"`
	RecipeTitle string             `json:"recipeTitle"`
	Cooker      receivedCookerJSON `json:"cooker"`
	CreatedAt   string             `json:"createdAt"`
}

// receivedCooksOf は、届いたことの 2 つの問い合わせに共通の形。レシピ r ごとに、ほかの人（?1 でない人）の good を
// 新しい順に ?2 件だけ、索引 cooks_recipe_good_id（recipe_id, result, id, user_id）から引く（レシピの good を全部集めて並べない）。
// そのあと、集めた分（多くてもレシピの数 × ?2 件）を番号の大きい順（新しい順。時計が戻っても入れかわらない）に並べ、?2 件を返す。
// レシピが消えた記録は、レシピとの JOIN で出ない（記録は残るが、届け先のレシピがない）。題は今のレシピの題
const receivedCooksOf = `SELECT c.id, c.recipe_id, r.title, c.user_id, u.display_name, c.created_at
  FROM recipes r
  JOIN cooks c ON c.id IN (` + receivedPerRecipe + `)
  JOIN users u ON u.id = c.user_id`

// receivedPerRecipe は、レシピ r.id の、ほかの人（?1 でない人）の good の、新しい ?2 件の番号（内側の LIMIT。これがないと、
// レシピの good を全部集めてから並べることになり、件数に比例して重くなる。テストの TestTips_ReceivedInnerLimit が行数で確かめる）
const receivedPerRecipe = `SELECT k.id FROM cooks k
                            WHERE k.recipe_id = r.id AND k.result = 'good' AND k.user_id <> ?1
                            ORDER BY k.id DESC LIMIT ?2`

// receivedAllQuery は、自分（?1）のレシピ全部（索引 recipes_user_id で引く）。receivedOneQuery は、1 つのレシピ（?3。番号の主キーで引き、
// 持ち主が自分でなければ 0 件。あるかを教えない）。?3 を「0 なら全部」の 1 つの文にまとめないのは、まとめると番号の主キーを使えず、
// 統計（ANALYZE）があるときに recipes を全部読む計画になることがあるため（2026-11-22 に手元で見た）
const (
	receivedAllQuery = receivedCooksOf + `
 WHERE r.user_id = ?1
 ORDER BY c.id DESC
 LIMIT ?2`
	receivedOneQuery = receivedCooksOf + `
 WHERE r.id = ?3 AND r.user_id = ?1
 ORDER BY c.id DESC
 LIMIT ?2`
)

// listReceived は、届いたこと。既読の状態は持たない（読むだけ。何も書かない）。
// ?recipe={id} があれば、そのレシピの分だけ（レシピの詳細の「届いたこと」用）。判定の順：札（401）→ ? の値が URL として読めない（400）→
// recipe の形（400 fields.recipe。番号の形はレシピの道と同じ parseRecipeID。2 つ付いたら最初の値）→ 読む（自分のレシピでない・ない・消えたは 0 件）
func (a *App) listReceived(w http.ResponseWriter, r *http.Request) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	val, found, ok := queryValue(r.URL.RawQuery, "recipe")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	query, args := receivedAllQuery, []any{user.ID, maxReceived}
	if found {
		id, valid := parseRecipeID(val)
		if !valid {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"recipe": "レシピの番号が正しくありません"})
			return
		}
		query, args = receivedOneQuery, []any{user.ID, maxReceived, id}
	}
	items, err := a.readReceived(query, args...)
	if err != nil {
		serverError(w, "届いたことの読み出しに失敗", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// readReceived は、届いたことを読む。この関数を抜けた時点で接続は返っている（接続を持ったまま返事を書かない）
func (a *App) readReceived(query string, args ...any) ([]receivedItemJSON, error) {
	rows, err := a.store.db.Query(query, args...)
	if err != nil {
		return nil, stageErr("一覧の問い合わせ", err)
	}
	defer rows.Close()
	items := []receivedItemJSON{}
	for rows.Next() {
		var it receivedItemJSON
		if err := rows.Scan(&it.CookID, &it.RecipeID, &it.RecipeTitle, &it.Cooker.ID, &it.Cooker.DisplayName, &it.CreatedAt); err != nil {
			return nil, fmt.Errorf("行の読み出し：%w", err)
		}
		items = append(items, it)
	}
	return items, stageErr("途中でエラー", rows.Err())
}
