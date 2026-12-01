package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"
)

// 第 3 段階 3-4（サーバー）：お気に入りとコメント。
// 決まりの本体は docs/api-design-stage3.md の 6 節（道・返事の形・判定の順・文言）と 8 節（上限の数と文言）・9 節（削除したとき）。
// ここに決まりを書き写さない。数と文言が設計書と同じことは backend/social_docs_test.go が確かめる。
// お気に入りの付ける・外す・一覧は、定番・作りたいと同じ部品（mine.go の markFavorite）。このファイルはコメントと、お気に入りの数

// 上限の数（8 節）。package 変数にしてあるのは、ほかの上限と同じく、テストが小さい値に差しかえられるようにするため
var (
	maxFavoritesPerUser  = 1000
	maxCommentsPerRecipe = 1000
	maxCommentsPerHour   = 30
)

const (
	maxCommentRunes  = 500
	writeKindComment = "comment"

	textFavoriteLimit = "お気に入りに入れられるレシピは 1,000 件までです。いらないものを外してから、もう一度入れてください"
	textCommentLimit  = "このレシピのコメントは 1,000 件までです。いまは新しいコメントを書けません"
	textCommentRate   = "短い間に、たくさんのコメントが書かれました。1 時間に書けるコメントは 30 件までです。しばらくしてから、もう一度書いてください"

	textCommentEmpty = "コメントを入れてください"
	textCommentShape = "コメントの形がちがいます"
	textCommentLong  = "コメントは500文字以内で入力してください"
	textCommentOther = "自分のコメントだけ消せます"
	textCommentGone  = "このレシピか、前のコメントは削除されています"

	routeRecipeComments = "/api/recipes/{id}/comments" // アクセスログの道の名前
	routeComment        = "/api/comments/{id}"
)

// countFavorites は、そのレシピをお気に入りにしている人の数（保存せず、そのつど数える。索引 favorites_recipe_id）
func countFavorites(q queryer, recipeID int64) (int64, error) {
	var n int64
	err := q.QueryRow("SELECT COUNT(*) FROM favorites WHERE recipe_id = ?", recipeID).Scan(&n)
	return n, err
}

// ---------------------------------------------------------------------------
// 道
// ---------------------------------------------------------------------------

// recipeCommentsID は、/api/recipes/{id}/comments の道か調べる。この形でなければ ok=false。形は合うが番号として読めないときは id=0
func recipeCommentsID(path string) (id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/recipes/")
	if !found {
		return 0, false
	}
	idPart, hit := strings.CutSuffix(rest, "/comments")
	if !hit {
		return 0, false
	}
	n, valid := parseRecipeID(idPart)
	if !valid {
		return 0, true
	}
	return n, true
}

// commentItemID は、/api/comments/{id} の番号を読む。形がちがう・番号として読めないときは ok=false
func commentItemID(path string) (int64, bool) {
	rest, found := strings.CutPrefix(path, "/api/comments/")
	if !found {
		return 0, false
	}
	return parseRecipeID(rest)
}

// handleRecipeCommentsRoute は、/api/recipes/{id}/comments を振り分ける。番号として読めないものは、メソッドによらず 404
func (a *App) handleRecipeCommentsRoute(w http.ResponseWriter, r *http.Request, id int64) {
	if id == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	switch r.Method {
	case http.MethodGet:
		a.listComments(w, r, id)
	case http.MethodPost:
		a.createComment(w, r, id)
	default:
		methodNotAllowed(w, "GET, POST")
	}
}

// handleCommentRoute は、/api/comments/ の下を振り分ける。/api/comments/{id} の DELETE だけがある
func (a *App) handleCommentRoute(w http.ResponseWriter, r *http.Request) {
	id, ok := commentItemID(r.URL.Path)
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	if r.Method != http.MethodDelete {
		methodNotAllowed(w, http.MethodDelete)
		return
	}
	a.deleteComment(w, r, id)
}

// ---------------------------------------------------------------------------
// コメントの形
// ---------------------------------------------------------------------------

// commentJSON は、コメント 1 件の返事（5 つだけ。メール・ユーザー名は返さない）
type commentJSON struct {
	ID        int64         `json:"id"`
	Author    tipAuthorJSON `json:"author"`
	Body      string        `json:"body"`
	CreatedAt string        `json:"createdAt"`
	Mine      bool          `json:"mine"`
}

const commentCols = `SELECT c.id, c.user_id, u.display_name, c.body, c.created_at
  FROM comments c JOIN users u ON u.id = c.user_id`

// commentListQuery は、レシピ（?1）のコメントの、番号が ?2 より小さいものを新しい順（番号の大きい順。時計が戻っても入れかわらない）に ?3 件。
// 索引 comments_recipe_id (recipe_id, id) を後ろからたどる（並べ直さない）
const commentListQuery = commentCols + `
 WHERE c.recipe_id = ?1 AND c.id < ?2
 ORDER BY c.id DESC
 LIMIT ?3`

// scanComment は、1 行を読んで、見ている人（viewer。0＝ログインなし）の mine を付ける
func scanComment(row interface{ Scan(...any) error }, viewer int64) (commentJSON, error) {
	var c commentJSON
	err := row.Scan(&c.ID, &c.Author.ID, &c.Author.DisplayName, &c.Body, &c.CreatedAt)
	c.Mine = viewer != 0 && c.Author.ID == viewer
	return c, err
}

// readCommentBody は、本文を読んで確かめる。msg が空でなければ fields.body の理由。本文がオブジェクトでなければ ok=false
func readCommentBody(raw []byte) (body, msg string, ok bool) {
	trimmed := bytes.TrimSpace(raw)
	var obj map[string]json.RawMessage
	// trimmed は先頭の { の確認だけに使う。読むのは元の本文（bytes.TrimSpace は全角の空白なども取るので、
	// 取ったあとを読むと、JSON でない本文が通る。ほかの本文の読み手と同じ）
	if len(trimmed) == 0 || trimmed[0] != '{' || !decodeStrict(raw, &obj) {
		return "", "", false
	}
	v, has := obj["body"]
	if !has || string(bytes.TrimSpace(v)) == "null" {
		return "", textCommentEmpty, true
	}
	var s string
	if json.Unmarshal(v, &s) != nil {
		return "", textCommentShape, true
	}
	t := cleanText(s)
	switch {
	case hasBadText(s):
		return "", textBadChars, true
	case t == "":
		return "", textCommentEmpty, true
	case utf8.RuneCountInString(t) > maxCommentRunes:
		return "", textCommentLong, true
	}
	return t, "", true
}

// ---------------------------------------------------------------------------
// 書く
// ---------------------------------------------------------------------------

// commentOutcome は、書いた結果。どれにも当てはまらず existing が偽なら、新しく保存した
type commentOutcome struct {
	comment     commentJSON
	existing    bool      // 同じ番号札のコメントが先に済んでいた
	gone        bool      // existing で、そのコメントが消えていた（生き返らせない＝404）
	keyConflict bool      // existing で、そのコメントが別のレシピのものだった（409）
	noRecipe    bool      // レシピがない（404）
	limit       *limitHit // 上限で断った（何も保存していない）
}

// findDoneComment は、番号札が済んでいるかを調べる。done が偽なら、まだ使われていない
func findDoneComment(q queryer, userID, recipeID int64, key string) (out commentOutcome, done bool, err error) {
	var commentID int64
	err = q.QueryRow("SELECT comment_id FROM comment_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&commentID)
	if errors.Is(err, sql.ErrNoRows) {
		return out, false, nil
	}
	if err != nil {
		return out, false, err
	}
	out.existing = true
	var inRecipe int64
	err = q.QueryRow("SELECT recipe_id FROM comments WHERE id = ?", commentID).Scan(&inRecipe)
	if errors.Is(err, sql.ErrNoRows) {
		out.gone = true // 消した・レシピごと消えた
		return out, true, nil
	}
	if err != nil {
		return out, false, err
	}
	if inRecipe != recipeID {
		out.keyConflict = true
		return out, true, nil
	}
	out.comment, err = scanComment(q.QueryRow(commentCols+" WHERE c.id = ?", commentID), userID)
	if errors.Is(err, sql.ErrNoRows) {
		// 上の確認のあと、読むまでの間に消された（トランザクションの外から呼んだとき）。500 にせず、消えた扱いにする
		out.gone = true
		return out, true, nil
	}
	return out, err == nil, err
}

func writeCommentOutcome(w http.ResponseWriter, userID int64, out commentOutcome) {
	switch {
	case out.keyConflict:
		writeKeyConflict(w)
	case out.noRecipe, out.gone:
		writeError(w, http.StatusNotFound, "not_found", textCommentGone, nil)
	case out.limit != nil:
		writeLimit(w, "POST "+routeRecipeComments, userID, out.limit)
	case out.existing:
		writeJSON(w, http.StatusOK, out.comment)
	default:
		writeJSON(w, http.StatusCreated, out.comment)
	}
}

// createComment は、番号札の扱いを、作ってみた（createCook）と同じ順にする：
// 鍵なしで確かめる → 本文を読む → 鍵を取る → 鍵の中でもう一度 → 本文のまちがいを返す
func (a *App) createComment(w http.ResponseWriter, r *http.Request, recipeID int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	key, keyMsg := readIdempotencyKey(r)
	if keyMsg != "" {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"idempotencyKey": keyMsg})
		return
	}
	// notDone は、番号札がまだ使われていなければ true。済んでいれば（確認の失敗も）返事を書いて false
	notDone := func() bool {
		out, done, err := findDoneComment(a.store.db, user.ID, recipeID, key)
		if err != nil {
			serverError(w, "コメントの番号札の確認に失敗", err)
			return false
		}
		if done {
			writeCommentOutcome(w, user.ID, out)
			return false
		}
		return true
	}
	if key != "" && !notDone() {
		return
	}
	raw, bodyErr := readBodyPending(w, r)
	if key != "" {
		slot := a.idemSlot(user.ID, key)
		if !a.acquireSlot(r, slot) {
			return // 待っている間に相手が切断した。何も保存しない
		}
		defer func() { <-slot }()
		if !notDone() {
			return
		}
	}
	if bodyErr != nil {
		writeError(w, bodyErr.status, bodyErr.code, bodyErr.detail, nil)
		return
	}
	body, msg, ok := readCommentBody(raw)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	if msg != "" {
		// 400 のときは番号札を記録しない（直して同じ番号札で送れる）
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"body": msg})
		return
	}
	out, err := a.insertComment(user.ID, key, recipeID, body)
	if err != nil {
		serverError(w, "コメントの保存に失敗", err)
		return
	}
	writeCommentOutcome(w, user.ID, out)
}

// insertComment は、コメント・番号札・write_log を 1 つのトランザクションで保存する。途中で失敗したら全部なかったことになる。
// 判定の順（8 節）：番号札が済み → レシピがあるか → L1 → レシピのコメントの数 → 速さ。
// 数えるのは保存と同じトランザクションの中（接続は 1 本なので、同時の 2 本はここで順番になり、上限を超えない。中では tx だけを使う）
func (a *App) insertComment(userID int64, key string, recipeID int64, body string) (commentOutcome, error) {
	a.runBeforeTxHook("comment")
	tx, err := a.store.db.Begin()
	if err != nil {
		return commentOutcome{}, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 札の確認のあとに消えた人は 401（F8）
		return commentOutcome{}, err
	}

	if key != "" {
		out, done, err := findDoneComment(tx, userID, recipeID, key)
		if err != nil || done {
			return out, err
		}
	}
	var one int
	err = tx.QueryRow("SELECT 1 FROM recipes WHERE id = ?", recipeID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return commentOutcome{noRecipe: true}, nil
	}
	if err != nil {
		return commentOutcome{}, err
	}

	nowT := a.clock.Now()
	now := formatTS(nowT)
	if hit, err := checkStorage(tx); err != nil || hit != nil {
		return commentOutcome{limit: hit}, err
	}
	var n int
	if err := tx.QueryRow("SELECT COUNT(*) FROM comments WHERE recipe_id = ?", recipeID).Scan(&n); err != nil {
		return commentOutcome{}, err
	}
	if n >= maxCommentsPerRecipe {
		return commentOutcome{limit: &limitHit{code: limitCollection, detail: textCommentLimit}}, nil
	}
	if hit, err := checkWriteRate(tx, userID, writeKindComment, maxCommentsPerHour, nowT, textCommentRate); err != nil || hit != nil {
		return commentOutcome{limit: hit}, err
	}

	res, err := tx.Exec("INSERT INTO comments (recipe_id, user_id, body, created_at) VALUES (?, ?, ?, ?)", recipeID, userID, body, now)
	if err != nil {
		return commentOutcome{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return commentOutcome{}, err
	}
	if key != "" {
		if _, err := tx.Exec("INSERT INTO comment_keys (user_id, key, comment_id) VALUES (?, ?, ?)", userID, key, id); err != nil {
			return commentOutcome{}, err
		}
	}
	if _, err := tx.Exec("INSERT INTO write_log (user_id, kind, created_at) VALUES (?, ?, ?)", userID, writeKindComment, now); err != nil {
		return commentOutcome{}, err
	}
	// 返す中身は、コミットの前に、同じトランザクションの中で読む（保存直後に別のタブで消されても 500 にならない）
	c, err := scanComment(tx.QueryRow(commentCols+" WHERE c.id = ?", id), userID)
	if err != nil {
		return commentOutcome{}, err
	}
	if err := tx.Commit(); err != nil {
		return commentOutcome{}, err
	}
	return commentOutcome{comment: c}, nil
}

// ---------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------

// listComments は、コメントの一覧。札がなくても読める（mine は偽）。札が付いているのに正しくないときは 401（コツの一覧と同じ）。
// 判定の順：札（401）→ ? の値が URL として読めない（400）→ before の形（400 fields.before）→ レシピがあるか（404）
func (a *App) listComments(w http.ResponseWriter, r *http.Request, recipeID int64) {
	viewer, ok := a.detailViewer(w, r)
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
	items, found, err := a.readComments(recipeID, before, viewer)
	if err != nil {
		serverError(w, "コメントの一覧の読み出しに失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	var next any // 21 件目があれば続きがある。あれば、そのページの最後の番号
	if len(items) > pageSize {
		items = items[:pageSize]
		next = items[len(items)-1].ID
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// readComments は、レシピがあるかの確認と一覧の読み出しを、1 つの読むトランザクションで行う
// （分けると、間にレシピが消えたとき「0 件」の 200 になる）。found が偽なら、レシピがない。中では tx だけを使う（接続は 1 本）。
// この関数を抜けた時点で接続は返っているので、呼ぶ側は返事を書いてよい（接続を持ったまま書くと、受け取りが遅い相手がいる間、
// ほかの要求が全部待つ。conn_and_body_sweep_test.go が全部の道で確かめる）
func (a *App) readComments(recipeID, before, viewer int64) (items []commentJSON, found bool, err error) {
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
	rows, err := tx.Query(commentListQuery, recipeID, before, pageSize+1)
	if err != nil {
		return nil, false, fmt.Errorf("一覧の問い合わせ：%w", err)
	}
	defer rows.Close()
	items = []commentJSON{} // 空でも null にせず []
	for rows.Next() {
		c, err := scanComment(rows, viewer)
		if err != nil {
			return nil, false, fmt.Errorf("行の読み出し：%w", err)
		}
		items = append(items, c)
	}
	return items, true, stageErr("途中でエラー", rows.Err())
}

// ---------------------------------------------------------------------------
// 消す
// ---------------------------------------------------------------------------

// deleteComment は、自分のコメントを消す（レシピの作者でも、ほかの人のものは 403）。
// 消す道なので、満杯・速さの上限で断らない。write_log・comment_keys は変えない
func (a *App) deleteComment(w http.ResponseWriter, r *http.Request, id int64) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	found, mine, err := a.removeComment(id, user.ID)
	if err != nil {
		serverError(w, "コメントの削除に失敗", err)
		return
	}
	switch {
	case !found:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case !mine:
		writeError(w, http.StatusForbidden, "forbidden", textCommentOther, nil)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// removeComment は、持ち主の確認と削除を 1 つのトランザクションで行う
func (a *App) removeComment(id, userID int64) (found, mine bool, err error) {
	a.runBeforeTxHook("comment-delete") // テスト用の差しこみ口（本番では何もしない）
	tx, err := a.store.db.Begin()
	if err != nil {
		return false, false, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 消えた人のコメントは一緒に消えていて 404 に見えるので、先に 401（F8・G14）
		return false, false, err
	}
	var author int64
	err = tx.QueryRow("SELECT user_id FROM comments WHERE id = ?", id).Scan(&author)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if author != userID {
		return true, false, nil
	}
	if _, err := tx.Exec("DELETE FROM comments WHERE id = ?", id); err != nil {
		return false, false, err
	}
	return true, true, tx.Commit()
}
