package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// 第 3 段階 3-1「作ってみた」（サーバー）。決まりの本体は docs/api-design-stage3.md（1・2・3・8・9 節）。
// ここには数と文言だけを置く（数と文言の本体は 8 節。backend/limits_docs_test.go が設計書と突き合わせる）。
//   - 記録する POST /api/recipes/{id}/cooks（番号札つき）・読む GET /api/recipes/{id}/cooks/mine・消す DELETE /api/cooks/{id}
//   - あとからコツを付ける・置きかえる PUT /api/cooks/{id}/tip（3-1 の画面の PR で足した。成功は 204）。消す DELETE は tips.go（3-2 の PR ①）
//   - 詳細（GET /api/recipes/{id}）の返事の最上段に cookers・failReasons（作者だけ）・myLast（本人だけ）

var (
	maxCooksPerHour = 30 // 「作ってみた」を 1 人が 1 時間に記録できる数（write_log で数える。削除しても減らない）
	maxTipsPerHour  = 20 // コツを 1 人が 1 時間に書ける数
)

const (
	limitWriteRate = "write_rate"

	textCookRate = "短い間に、たくさん記録されました。1 時間に「作ってみた」を記録できるのは 30 件までです。しばらくしてから、もう一度記録してください"
	textTipRate  = "短い間に、たくさんのコツが書かれました。1 時間に書けるコツは 20 件までです。しばらくしてから、もう一度書いてください"
	textTipEmpty = "コツを入れてください" // PUT /api/cooks/{id}/tip の空（画面の cooksScenes.ts の TIP_EMPTY・fakeApi.ts の MSG.cookTipEmpty と同じ）
	textTipShape = "コツの形がちがいます" // PUT /api/cooks/{id}/tip の body が文字でない・ない（fakeApi.ts の MSG.cookTipShape と同じ）
	// 記録の 404（レシピがない・番号札の記録が消された。画面にはどちらか分からないので両方を言う。画面の cookText.ts の COOK_GONE と同じ）
	textCookGone = "このレシピか、前の記録は削除されています"

	maxCookNoteRunes = 500
	maxTipRunes      = 200
	maxCooksMine     = 50

	cookGood = "good"
	cookFail = "fail"

	writeKindCook = "cook"
	writeKindTip  = "tip"
)

// 失敗の理由のコード（この順で返す）
var cookReasonCodes = []string{"taste", "moisture", "heat", "other"}

// writeLogQuery は、post_log の postRateQuery と同じ形で、kind ごとに数える（?3 利用者・?4 kind）
const writeLogQuery = `WITH w AS (
	SELECT created_at, ROW_NUMBER() OVER (ORDER BY created_at) AS rn, COUNT(*) OVER () AS n
	  FROM write_log WHERE user_id = ?3 AND kind = ?4 AND created_at > ?1)
	SELECT n, created_at FROM w WHERE rn = max(n - ?2 + 1, 1)`

// cookJSON は、記録 1 件の返事。note は本人にだけ返す（本人の道でしか note 付きにしない）
type cookJSON struct {
	ID        int64    `json:"id"`
	RecipeID  int64    `json:"recipeId"`
	Result    string   `json:"result"`
	Reasons   []string `json:"reasons"`
	CreatedAt string   `json:"createdAt"`
	Note      string   `json:"note,omitempty"`
}

// cookRequest は、読んで整えた本文
type cookRequest struct {
	result  string
	reasons []string
	note    string
	tip     string
}

// splitReasons は、保存した理由（カンマ区切り）を、配列（空なら [] ）にする
func splitReasons(s string) []string {
	if s == "" {
		return []string{}
	}
	return strings.Split(s, ",")
}

// readCookRequest は、本文を読んで確かめる。まちがいは fields で返す（本文がオブジェクトでなければ ok=false）
func readCookRequest(body []byte) (req cookRequest, fields map[string]string, ok bool) {
	trimmed := bytes.TrimSpace(body)
	var obj map[string]json.RawMessage
	if len(trimmed) == 0 || trimmed[0] != '{' || !decodeStrict(body, &obj) {
		return req, nil, false
	}
	fields = map[string]string{}

	var result string
	if raw, has := obj["result"]; !has || json.Unmarshal(raw, &result) != nil || (result != cookGood && result != cookFail) {
		fields["result"] = "結果は「おいしかった」か「ちょっと失敗」から選んでください"
	}
	req.result = result

	if raw, has := obj["reasons"]; has && string(bytes.TrimSpace(raw)) != "null" {
		var list []string
		seen := map[string]bool{}
		switch {
		case json.Unmarshal(raw, &list) != nil:
			fields["reasons"] = "理由の形がちがいます"
		case result == cookGood && len(list) > 0:
			fields["reasons"] = "うまくいった記録には、失敗の理由を付けられません"
		default:
			for _, c := range list {
				if !containsString(cookReasonCodes, c) || seen[c] {
					fields["reasons"] = "理由は、味・水分・火加減・その他から、重ならないように選んでください"
					break
				}
				seen[c] = true
			}
		}
		if _, bad := fields["reasons"]; !bad {
			// 並びは決まった順にそろえる（同じ理由の組が、送った順で別の文字にならない）
			for _, c := range cookReasonCodes {
				if seen[c] {
					req.reasons = append(req.reasons, c)
				}
			}
		}
	}

	req.note = readOptionalText(obj, "note", "メモ", maxCookNoteRunes, result == cookGood, "うまくいった記録には、メモを付けられません", fields)
	req.tip = readOptionalText(obj, "tip", "コツ", maxTipRunes, result == cookFail, "失敗の記録には、コツを付けられません", fields)
	return req, fields, true
}

// readOptionalText は、省略できる文字の欄を読む。空・空白・見えない字だけは「付けない」。
// notAllowed のとき（good にメモ、fail にコツ）は、中身があれば断る
func readOptionalText(obj map[string]json.RawMessage, name, label string, max int, notAllowed bool, notAllowedMsg string, fields map[string]string) string {
	raw, has := obj[name]
	if !has || string(bytes.TrimSpace(raw)) == "null" {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		fields[name] = label + "の形がちがいます"
		return ""
	}
	t := cleanText(s)
	switch {
	case hasBadText(s):
		fields[name] = textBadChars
	case t == "":
		return ""
	case notAllowed:
		fields[name] = notAllowedMsg
	case utf8.RuneCountInString(t) > max:
		fields[name] = label + "は" + strconv.Itoa(max) + "文字以内で入力してください"
	default:
		return t
	}
	return ""
}

func containsString(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// cookRoute は、/api/recipes/{id}/cooks・/api/recipes/{id}/cooks/mine の道か調べる。
// どちらの形でもなければ ok=false。形は合うが番号として読めないときは id=0
func cookRoute(path string) (id int64, mine bool, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/recipes/")
	if !found {
		return 0, false, false
	}
	for _, s := range []struct {
		suffix string
		mine   bool
	}{{"/cooks/mine", true}, {"/cooks", false}} {
		if idPart, hit := strings.CutSuffix(rest, s.suffix); hit {
			n, valid := parseRecipeID(idPart)
			if !valid {
				return 0, s.mine, true
			}
			return n, s.mine, true
		}
	}
	return 0, false, false
}

// cookItemID は、/api/cooks/{id} の番号を読む。形がちがう・番号として読めないときは ok=false
func cookItemID(path string) (int64, bool) {
	rest, found := strings.CutPrefix(path, "/api/cooks/")
	if !found {
		return 0, false
	}
	return parseRecipeID(rest)
}

// cookTipID は、/api/cooks/{id}/tip の道か調べる。この形でなければ ok=false。形は合うが番号として読めないときは id=0
// （/api/cooks/abc/tip・/api/cooks/0/tip。メソッドによらず 404 にするため、ok=true で返す）
func cookTipID(path string) (id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/cooks/")
	if !found {
		return 0, false
	}
	idPart, hit := strings.CutSuffix(rest, "/tip")
	if !hit {
		return 0, false
	}
	n, valid := parseRecipeID(idPart)
	if !valid {
		return 0, true
	}
	return n, true
}

// handleCookRoute は、/api/recipes/{id}/cooks(/mine) を振り分ける。番号として読めないものは、メソッドによらず 404
func (a *App) handleCookRoute(w http.ResponseWriter, r *http.Request, id int64, mine bool) {
	if id == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	want := http.MethodPost
	if mine {
		want = http.MethodGet
	}
	if r.Method != want {
		w.Header().Set("Allow", want)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
		return
	}
	if mine {
		a.listMyCooks(w, r, id)
	} else {
		a.createCook(w, r, id)
	}
}

// ---------------------------------------------------------------------------
// 記録する
// ---------------------------------------------------------------------------

// cookOutcome は、記録の保存の結果
type cookOutcome struct {
	cook      cookJSON
	cookers   int64
	firstTime bool
	existing  bool      // 同じ番号札の記録が先に済んでいた
	gone      bool      // existing で、その記録が消されていた（生き返らせない＝404）
	noRecipe  bool      // レシピがない（404）
	limit     *limitHit // 上限で断った（何も保存していない）
	// existing で、その記録が別のレシピのものだった（同じ番号札を別のレシピに使った。409。前の記録を返さない）
	keyConflict bool
}

func (a *App) createCook(w http.ResponseWriter, r *http.Request, recipeID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	// 番号札の扱いは、投稿（createRecipe）と同じ順：鍵なしで確かめる → 本文を読む → 鍵を取る → 鍵の中でもう一度 → 本文のまちがいを返す
	key, keyMsg := readIdempotencyKey(r)
	if keyMsg != "" {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"idempotencyKey": keyMsg})
		return
	}
	if key != "" {
		if !a.replayCookIfDone(w, user.ID, recipeID, key) {
			return
		}
	}
	body, bodyErr := readBodyPending(w, r)
	if key != "" {
		slot := a.idemSlot(user.ID, key)
		if !a.acquireSlot(r, slot) {
			return // 待っている間に相手が切断した。何も保存しない
		}
		defer func() { <-slot }()
		if !a.replayCookIfDone(w, user.ID, recipeID, key) {
			return
		}
	}
	if bodyErr != nil {
		writeError(w, bodyErr.status, bodyErr.code, bodyErr.detail, nil)
		return
	}
	req, fields, ok := readCookRequest(body)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	if len(fields) > 0 {
		// 400 のときは番号札を記録しない（直して同じ番号札で送れる）
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, fields)
		return
	}

	out, err := a.insertCook(user.ID, key, recipeID, req)
	if err != nil {
		serverError(w, "記録の保存に失敗", err)
		return
	}
	switch {
	case out.keyConflict:
		writeKeyConflict(w) // 同じ番号札を別のレシピに使った（前の記録を返さない）
	case out.noRecipe:
		writeError(w, http.StatusNotFound, "not_found", textCookGone, nil)
	case out.limit != nil:
		writeLimit(w, "POST /api/recipes/{id}/cooks", user.ID, out.limit)
	case out.existing && out.gone:
		writeError(w, http.StatusNotFound, "not_found", textCookGone, nil) // 消した記録を番号札で生き返らせない
	case out.existing:
		writeCook(w, http.StatusOK, out)
	default:
		writeCook(w, http.StatusCreated, out)
	}
}

func writeCook(w http.ResponseWriter, status int, out cookOutcome) {
	writeJSON(w, status, map[string]any{"cook": out.cook, "cookers": out.cookers, "firstTime": out.firstTime})
}

// replayCookIfDone は、番号札が済んでいれば、最初の記録を 200 で返す（false＝返事を書いた）。消されていれば 404。
// 記録が別のレシピのものなら、前の記録を返さず 409（writeKeyConflict）
func (a *App) replayCookIfDone(w http.ResponseWriter, userID, recipeID int64, key string) (notDone bool) {
	var cookID int64
	err := a.store.db.QueryRow("SELECT cook_id FROM cook_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&cookID)
	if errors.Is(err, sql.ErrNoRows) {
		return true
	}
	if err != nil {
		serverError(w, "番号札の確認に失敗", err)
		return false
	}
	out, err := a.loadExistingCook(userID, cookID)
	if err != nil {
		serverError(w, "記録の読み出しに失敗", err)
		return false
	}
	if out.gone {
		writeError(w, http.StatusNotFound, "not_found", textCookGone, nil)
		return false
	}
	if out.cook.RecipeID != recipeID {
		writeKeyConflict(w)
		return false
	}
	writeCook(w, http.StatusOK, out)
	return false
}

func (a *App) loadExistingCook(userID, cookID int64) (cookOutcome, error) {
	return loadExistingCookFrom(a.store.db, userID, cookID)
}

func loadExistingCookFrom(q queryer, userID, cookID int64) (cookOutcome, error) {
	c, found, err := loadCook(q, cookID, userID, true)
	if err != nil {
		return cookOutcome{}, err
	}
	if !found {
		return cookOutcome{existing: true, gone: true}, nil
	}
	cookers, err := countCookers(q, c.RecipeID)
	if err != nil {
		return cookOutcome{}, err
	}
	first, err := isFirstGood(q, userID, c)
	if err != nil {
		return cookOutcome{}, err
	}
	return cookOutcome{cook: c, cookers: cookers, firstTime: first, existing: true}, nil
}

// loadCook は、本人（userID）の記録 1 件を読む。withNote なら note も付ける
func loadCook(q queryer, id, userID int64, withNote bool) (cookJSON, bool, error) {
	var c cookJSON
	var reasons, note string
	err := q.QueryRow(`SELECT id, recipe_id, result, reasons, note, created_at FROM cooks WHERE id = ? AND user_id = ?`,
		id, userID).Scan(&c.ID, &c.RecipeID, &c.Result, &reasons, &note, &c.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return cookJSON{}, false, nil
	}
	if err != nil {
		return cookJSON{}, false, err
	}
	c.Reasons = splitReasons(reasons)
	if withNote {
		c.Note = note
	}
	return c, true, nil
}

// countCookers は、そのレシピに good の記録がある人の数（同じ人は何回作っても 1 人。そのつど数える）
func countCookers(q queryer, recipeID int64) (int64, error) {
	var n int64
	err := q.QueryRow("SELECT COUNT(DISTINCT user_id) FROM cooks WHERE recipe_id = ? AND result = 'good'", recipeID).Scan(&n)
	return n, err
}

// isFirstGood は、この記録が、この人の初めての成功か（good で、いまある記録の中に、それより前の good がない）。
// 保存せず、そのつど読む（設計書 3 節）。同じ番号札の送り直し（200）も同じ見方で、前の good を消したあとなら true になりうる
func isFirstGood(q queryer, userID int64, c cookJSON) (bool, error) {
	if c.Result != cookGood {
		return false, nil
	}
	var n int64
	err := q.QueryRow("SELECT COUNT(*) FROM cooks WHERE user_id = ? AND recipe_id = ? AND result = 'good' AND id < ?",
		userID, c.RecipeID, c.ID).Scan(&n)
	return n == 0, err
}

// checkWriteRate は、write_log の kind ごとの速さの上限（8 節）。超えていれば Retry-After つきで断る
func checkWriteRate(q queryer, userID int64, kind string, max int, now time.Time, detail string) (*limitHit, error) {
	return checkWindow(q, writeLogQuery, []any{userID, kind}, max, now, limitWriteRate, detail)
}

// insertCook は、記録（と、付いていればコツ・番号札・write_log）を 1 つのトランザクションで保存する。途中で失敗したら全部なかったことになる。
// 判定の順（8 節）：番号札が済み → レシピがあるか → L1 → 速さ。数えるのは保存と同じトランザクションの中
func (a *App) insertCook(userID int64, key string, recipeID int64, req cookRequest) (cookOutcome, error) {
	a.runBeforeTxHook("cook")
	tx, err := a.store.db.Begin()
	if err != nil {
		return cookOutcome{}, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 札の確認のあとに消えた人は 401（F8）
		return cookOutcome{}, err
	}

	if key != "" {
		var prev int64
		err := tx.QueryRow("SELECT cook_id FROM cook_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&prev)
		if err == nil {
			out, err := loadExistingCookFrom(tx, userID, prev)
			if err == nil && !out.gone && out.cook.RecipeID != recipeID {
				return cookOutcome{keyConflict: true}, nil // 別のレシピの記録の札。何も書かない
			}
			return out, err
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return cookOutcome{}, err
		}
	}

	var title string
	err = tx.QueryRow("SELECT title FROM recipes WHERE id = ?", recipeID).Scan(&title)
	if errors.Is(err, sql.ErrNoRows) {
		return cookOutcome{noRecipe: true}, nil
	}
	if err != nil {
		return cookOutcome{}, err
	}

	nowT := a.clock.Now()
	now := formatTS(nowT)
	if hit, err := checkStorage(tx); err != nil || hit != nil {
		return cookOutcome{limit: hit}, err
	}
	if hit, err := checkWriteRate(tx, userID, writeKindCook, maxCooksPerHour, nowT, textCookRate); err != nil || hit != nil {
		return cookOutcome{limit: hit}, err
	}
	if req.tip != "" {
		if hit, err := checkWriteRate(tx, userID, writeKindTip, maxTipsPerHour, nowT, textTipRate); err != nil || hit != nil {
			return cookOutcome{limit: hit}, err
		}
	}

	res, err := tx.Exec(`INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		userID, recipeID, title, req.result, strings.Join(req.reasons, ","), req.note, now)
	if err != nil {
		return cookOutcome{}, err
	}
	cookID, err := res.LastInsertId()
	if err != nil {
		return cookOutcome{}, err
	}
	if key != "" {
		if _, err := tx.Exec("INSERT INTO cook_keys (user_id, key, cook_id) VALUES (?, ?, ?)", userID, key, cookID); err != nil {
			return cookOutcome{}, err
		}
	}
	if req.tip != "" {
		if _, err := tx.Exec("INSERT INTO tips (cook_id, recipe_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)",
			cookID, recipeID, userID, req.tip, now); err != nil {
			return cookOutcome{}, err
		}
		if _, err := tx.Exec("INSERT INTO write_log (user_id, kind, created_at) VALUES (?, ?, ?)", userID, writeKindTip, now); err != nil {
			return cookOutcome{}, err
		}
	}
	if _, err := tx.Exec("INSERT INTO write_log (user_id, kind, created_at) VALUES (?, ?, ?)", userID, writeKindCook, now); err != nil {
		return cookOutcome{}, err
	}

	// 返す中身は、コミットの前に、同じトランザクションの中で読む
	out, err := loadExistingCookFrom(tx, userID, cookID)
	if err != nil {
		return cookOutcome{}, err
	}
	out.existing = false
	if err := tx.Commit(); err != nil {
		return cookOutcome{}, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// 読む・消す
// ---------------------------------------------------------------------------

// listMyCooks は、自分のこのレシピの記録（新しい順・50 件まで。note つき）。ほかの人の記録を返す道はない
func (a *App) listMyCooks(w http.ResponseWriter, r *http.Request, recipeID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	var one int
	err := a.store.db.QueryRow("SELECT 1 FROM recipes WHERE id = ?", recipeID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	if err != nil {
		serverError(w, "レシピの確認に失敗", err)
		return
	}
	list, err := a.readMyCooks(user.ID, recipeID)
	if err != nil {
		serverError(w, "記録の読み出しに失敗", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cooks": list})
}

// readMyCooks は、自分のこのレシピの記録を読む。この関数を抜けた時点で接続は返っている（接続を持ったまま返事を書かない）
func (a *App) readMyCooks(userID, recipeID int64) ([]cookJSON, error) {
	rows, err := a.store.db.Query(`SELECT id, recipe_id, result, reasons, note, created_at FROM cooks
		WHERE user_id = ? AND recipe_id = ? ORDER BY id DESC LIMIT ?`, userID, recipeID, maxCooksMine)
	if err != nil {
		return nil, stageErr("一覧の問い合わせ", err)
	}
	defer rows.Close()
	list := []cookJSON{}
	for rows.Next() {
		var c cookJSON
		var reasons string
		if err := rows.Scan(&c.ID, &c.RecipeID, &c.Result, &reasons, &c.Note, &c.CreatedAt); err != nil {
			return nil, stageErr("行の読み出し", err)
		}
		c.Reasons = splitReasons(reasons)
		list = append(list, c)
	}
	return list, stageErr("途中でエラー", rows.Err())
}

// deleteCook は、本人の記録を消す。ほかの人の記録・ない記録は 404（あるかを教えない）。
// コツは ON DELETE CASCADE で消え、そのコツのなるほど（tip_thanks）も CASCADE で同じ文の中で消える。番号札（cook_keys）と write_log は消さない（9 節）
func (a *App) deleteCook(w http.ResponseWriter, r *http.Request) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	id, ok := cookItemID(r.URL.Path)
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	a.runBeforeTxHook("cook-delete")
	n, err := a.removeOwnCook(id, user.ID)
	if err != nil {
		serverError(w, "記録の削除に失敗", err) // 呼ぶ人が途中で消えたときは、serverError が 401 にする（F8・G7）
		return
	}
	if n == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// removeOwnCook は、本人の記録を消し、消した行の数を返す（0 なら、ない・他人の記録）。
// 呼ぶ人がまだいるかの確認と削除を、1 つのトランザクションで行う（消えた人の記録は一緒に消えているので、確かめないと 404 に見える。F8・G7）
func (a *App) removeOwnCook(id, userID int64) (int64, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil {
		return 0, err
	}
	res, err := tx.Exec("DELETE FROM cooks WHERE id = ? AND user_id = ?", id, userID)
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	return n, tx.Commit()
}

// ---------------------------------------------------------------------------
// あとからコツを付ける・置きかえる：PUT /api/cooks/{id}/tip {body}（api-design-stage3.md の 4 節・8 節）
// ---------------------------------------------------------------------------

// tipPutOutcome は、コツの置きかえの結果（どれも立っていなければ保存した）
type tipPutOutcome struct {
	notFound bool              // 本人の記録がない・記録のレシピが消えた（404。他人の記録があるかは教えない）
	fields   map[string]string // 400（fail の記録・本文の欄のまちがい）
	limit    *limitHit         // 上限で断った（何も保存していない）
}

// readTipBody は、本文 {body} を読む。本文が JSON のオブジェクトでなければ ok=false。
// 欄のまちがいは fields で返す（長さ・使えない字・「空」の判定は、記録と一緒に付けるコツ〔readOptionalText〕と同じ。
// 長さはコードポイントで数える＝画面の validate.ts の cpLen と同じ）
func readTipBody(body []byte) (tip string, fields map[string]string, ok bool) {
	trimmed := bytes.TrimSpace(body)
	var obj map[string]json.RawMessage
	if len(trimmed) == 0 || trimmed[0] != '{' || !decodeStrict(body, &obj) {
		return "", nil, false
	}
	fields = map[string]string{}
	var s string
	raw, has := obj["body"]
	if !has || string(bytes.TrimSpace(raw)) == "null" || json.Unmarshal(raw, &s) != nil {
		fields["body"] = textTipShape
		return "", fields, true
	}
	t := cleanText(s)
	switch {
	case hasBadText(s):
		fields["body"] = textBadChars
	case t == "":
		// 置きかえで空にはしない（消すのは DELETE /api/cooks/{id}/tip。tips.go）。画面も空では送らない
		fields["body"] = textTipEmpty
	case utf8.RuneCountInString(t) > maxTipRunes:
		fields["body"] = "コツは" + strconv.Itoa(maxTipRunes) + "文字以内で入力してください"
	}
	return t, fields, true
}

func (a *App) putCookTip(w http.ResponseWriter, r *http.Request, cookID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	body, ok := readBody(w, r) // 形式ちがいは 415、大きすぎる・読めないは 400
	if !ok {
		return
	}
	tip, fields, ok := readTipBody(body)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	out, err := a.replaceTip(user.ID, cookID, tip, fields)
	if err != nil {
		serverError(w, "コツの保存に失敗", err)
		return
	}
	switch {
	case out.notFound:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case len(out.fields) > 0:
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, out.fields)
	case out.limit != nil:
		writeLimit(w, "PUT /api/cooks/{id}/tip", user.ID, out.limit)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// replaceTip は、本人の good の記録のコツを、1 つのトランザクションで置きかえる（なければ足す）。
// 判定の順：記録がない・他人の記録（404）→ fail の記録（400 fields.tip）→ 本文の欄（400 fields.body）→
// 記録のレシピが消えた（404。tips の外部キーで 500 にしない）→ L1（storage_full）→ tip の速さ（write_rate）。
// 数えるのは保存と同じトランザクションの中（接続は 1 本なので、2 つのタブの同時の PUT も順番になる。行は cook_id の UNIQUE で 1 つ）。
// 置きかえは同じ行の本文だけを変える（コツの番号・作った日時は変えない＝「なるほど」〔tip_thanks〕が付く先が変わらない）。
// 保存したときだけ write_log に tip を 1 行足す（記録と一緒に付けたコツと同じ kind で数える）
func (a *App) replaceTip(userID, cookID int64, tip string, fields map[string]string) (tipPutOutcome, error) {
	a.runBeforeTxHook("tip")
	tx, err := a.store.db.Begin()
	if err != nil {
		return tipPutOutcome{}, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 消えた人の記録は一緒に消えて 404 に見えるので、先に 401（F8・G7）
		return tipPutOutcome{}, err
	}

	var recipeID int64
	var result string
	err = tx.QueryRow("SELECT recipe_id, result FROM cooks WHERE id = ? AND user_id = ?", cookID, userID).Scan(&recipeID, &result)
	if errors.Is(err, sql.ErrNoRows) {
		return tipPutOutcome{notFound: true}, nil
	}
	if err != nil {
		return tipPutOutcome{}, err
	}
	if result != cookGood {
		return tipPutOutcome{fields: map[string]string{"tip": "失敗の記録には、コツを付けられません"}}, nil
	}
	if len(fields) > 0 {
		return tipPutOutcome{fields: fields}, nil
	}
	var one int
	err = tx.QueryRow("SELECT 1 FROM recipes WHERE id = ?", recipeID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return tipPutOutcome{notFound: true}, nil
	}
	if err != nil {
		return tipPutOutcome{}, err
	}

	nowT := a.clock.Now()
	now := formatTS(nowT)
	if hit, err := checkStorage(tx); err != nil || hit != nil {
		return tipPutOutcome{limit: hit}, err
	}
	if hit, err := checkWriteRate(tx, userID, writeKindTip, maxTipsPerHour, nowT, textTipRate); err != nil || hit != nil {
		return tipPutOutcome{limit: hit}, err
	}
	if _, err := tx.Exec(`INSERT INTO tips (cook_id, recipe_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (cook_id) DO UPDATE SET body = excluded.body`, cookID, recipeID, userID, tip, now); err != nil {
		return tipPutOutcome{}, err
	}
	if _, err := tx.Exec("INSERT INTO write_log (user_id, kind, created_at) VALUES (?, ?, ?)", userID, writeKindTip, now); err != nil {
		return tipPutOutcome{}, err
	}
	return tipPutOutcome{}, tx.Commit()
}

// ---------------------------------------------------------------------------
// 詳細の返事に足すもの
// ---------------------------------------------------------------------------

// detailViewer は、詳細を見ている人の番号（未ログインなら 0）。ok=false は、返事を書いたあと。
//   - Authorization が付いていない：未ログイン（0）。詳細は今までどおり札なしで読める
//   - 札が付いているのに正しくない（期限切れ・ログアウト済み）：401。未ログインと同じ 200 にすると、作者の画面から failReasons・
//     本人の myLast が、理由の知らせなしに消える（札は 15 分で切れる）。画面は 401 で札を取り直して 1 回やり直す
//   - 札の確認中の DB の失敗：500
func (a *App) detailViewer(w http.ResponseWriter, r *http.Request) (int64, bool) {
	viewer, ok, err := a.viewerOf(r)
	if err != nil {
		serverError(w, "札の確認に失敗", err)
		return 0, false
	}
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", textRelogin, nil)
		return 0, false
	}
	return viewer, true
}

// viewerOf は、detailViewer の中身で、返事を書かない形（返事の順番を呼び出し元が決める詳細の道が使う）。
// 札なしは (0, true, nil)。札が正しくなければ (0, false, nil)。確認の失敗は err
func (a *App) viewerOf(r *http.Request) (int64, bool, error) {
	if strings.TrimSpace(r.Header.Get("Authorization")) == "" {
		return 0, true, nil
	}
	user, ok, err := a.authenticate(r)
	if err != nil {
		return 0, false, err
	}
	if !ok {
		return 0, false, nil
	}
	setLogUser(r, user.ID)
	return user.ID, true, nil
}

// cookDetailExtras は、詳細の返事の最上段に足す欄：cookers（全員）・failReasons（作者本人だけ。理由ごとの人の数）・
// myLast（ログイン中の本人の直近の記録。note も含む）。人の名前・ほかの人の一言は返さない。
// q は、レシピの本体と同じ読み取りのトランザクション（loadDetail。中身の時点をそろえる）
func cookDetailExtras(q queryer, recipe recipeJSON, viewer int64) (map[string]any, error) {
	extras := map[string]any{}
	cookers, err := countCookers(q, recipe.ID)
	if err != nil {
		return nil, err
	}
	extras["cookers"] = cookers
	// お気に入りの数（3-4。そのつど数える。ログインなしでも付ける）
	favorites, err := countFavorites(q, recipe.ID)
	if err != nil {
		return nil, err
	}
	extras["favorites"] = favorites
	if viewer == 0 {
		return extras, nil
	}
	if viewer == recipe.Author.ID {
		fr, err := failReasonCounts(q, recipe.ID)
		if err != nil {
			return nil, err
		}
		extras["failReasons"] = fr
	}
	// 自分が作りたい・定番にしているか（3-3。ログイン中だけ。ほかの人が付けたかは返さない。5 節「定番・作りたいの決まり」）
	for _, m := range []struct{ key, table string }{{"myWant", "wants"}, {"myStaple", "staples"}, {"favoritedByMe", "favorites"}} {
		var one int
		err := q.QueryRow("SELECT 1 FROM "+m.table+" WHERE user_id = ? AND recipe_id = ?", viewer, recipe.ID).Scan(&one)
		switch {
		case err == nil:
			extras[m.key] = true
		case errors.Is(err, sql.ErrNoRows):
			extras[m.key] = false
		default:
			return nil, err
		}
	}
	var id int64
	err = q.QueryRow("SELECT id FROM cooks WHERE user_id = ? AND recipe_id = ? ORDER BY id DESC LIMIT 1", viewer, recipe.ID).Scan(&id)
	if err == nil {
		if c, found, err := loadCook(q, id, viewer, true); err != nil {
			return nil, err
		} else if found {
			extras["myLast"] = c
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	return extras, nil
}

// failReasonsSQL は、failReasonCounts の問い合わせ（レシピの失敗の記録を全部読む。索引 cooks_recipe_result で引き、表を全部はなめない。
// 速さと限界は docs/requirements.md の 6 節「全部を読む問い合わせ」。計画は big_queries_test.go が確かめる）
const failReasonsSQL = "SELECT DISTINCT user_id, reasons FROM cooks WHERE recipe_id = ? AND result = 'fail' AND reasons <> ''"

// failReasonCounts は、fail の記録で、その理由を選んだ人の数（同じ人は 1 人）。4 つのキーを必ず返す
func failReasonCounts(q queryer, recipeID int64) (map[string]int64, error) {
	out := map[string]int64{}
	for _, c := range cookReasonCodes {
		out[c] = 0
	}
	rows, err := q.Query(failReasonsSQL, recipeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{} // 「人 × 理由」の重ね数えを防ぐ
	for rows.Next() {
		var uid int64
		var reasons string
		if err := rows.Scan(&uid, &reasons); err != nil {
			return nil, err
		}
		for _, c := range splitReasons(reasons) {
			k := strconv.FormatInt(uid, 10) + "/" + c
			if _, known := out[c]; known && !seen[k] {
				seen[k] = true
				out[c]++
			}
		}
	}
	return out, rows.Err()
}
