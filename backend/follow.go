package main

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// 第 3 段階 3-6（サーバー）：フォロー。
// 決まりの本体は docs/api-design-stage3.md の 7 節「フォロー」（判定の順・返事の形・人の一覧・F1〜F14）と、
// 8 節（上限の数と文言）・9 節（利用者が消えたとき）。ここに決まりを書き写さない。
//   - GET /api/users/{id}                         ユーザーを読む（札なしでも読める）
//   - PUT・DELETE /api/users/{id}/follow           付ける・外す（成功は 204。何回押しても同じ）
//   - GET /api/users/{id}/followers・/following    人の一覧（札なしでも読める）
// 数は保存せず、follows をそのつど数える。付ける・外すは、満杯（L1）・速さの上限で断らない（行は 1 人 500 人の上限の中でしか増えない。F14）

// maxFollowsPerUser は、1 人がフォローできる人の数（8 節の表）。package 変数なのは、ほかの上限と同じく、テストが差しかえられるようにするため
var maxFollowsPerUser = 500

// 返事の文言（8 節の「3-6 のフォロー」の表・7 節の自分自身の 400。backend/follow_docs_test.go が設計書と突き合わせる）
const (
	textFollowLimit = "フォローできるのは 500 人までです。いらないフォローを外してから、もう一度フォローしてください"
	textFollowSelf  = "自分自身はフォローできません"
)

// アクセスログの道の名前（分かれ道 G5）
const (
	routeUser          = "/api/users/{id}"
	routeUserFollow    = "/api/users/{id}/follow"
	routeUserFollowers = "/api/users/{id}/followers"
	routeUserFollowing = "/api/users/{id}/following"
)

// userRoute は、/api/users/{id} と、その下の follow・followers・following の道か調べる。この形でなければ ok=false（ない道＝404）。
// 形は合うが番号として読めないときは id=0（メソッドと札のあるなしによらず 404 にするため ok=true で返す。F3）。
// 戻り値の sub は ""（ユーザーを読む）・"follow"・"followers"・"following" のどれか
func userRoute(path string) (id int64, sub string, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/users/")
	if !found {
		return 0, "", false
	}
	idPart, sub, hasSlash := strings.Cut(rest, "/")
	if hasSlash && sub != "follow" && sub != "followers" && sub != "following" {
		return 0, "", false // /api/users/1/ や /api/users/1/x、/api/users/1/follow/ などは、ない道
	}
	n, valid := parseRecipeID(idPart) // 番号の形の決まりは、レシピの番号と同じ（半角数字・1 以上・桁あふれなし）
	if !valid {
		return 0, sub, true
	}
	return n, sub, true
}

// userRouteName は、ログの道の名前（番号として読めない道は ""＝呼び出し元が unmatched にする）
func userRouteName(path string) string {
	id, sub, ok := userRoute(path)
	if !ok || id == 0 {
		return ""
	}
	switch sub {
	case "follow":
		return routeUserFollow
	case "followers":
		return routeUserFollowers
	case "following":
		return routeUserFollowing
	}
	return routeUser
}

// handleUserRoute は、/api/users/ の下を振り分ける。判定の順（7 節）：ない道・番号として読めない（404。メソッドによらず）→
// メソッド（405）→ 札 → それぞれの道
func (a *App) handleUserRoute(w http.ResponseWriter, r *http.Request) {
	id, sub, ok := userRoute(r.URL.Path)
	if !ok || id == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	switch sub {
	case "follow":
		switch r.Method {
		case http.MethodPut:
			a.putFollow(w, r, id)
		case http.MethodDelete:
			a.deleteFollow(w, r, id)
		default:
			methodNotAllowed(w, "DELETE, PUT") // 分かれ道 G1：405 は札の確認より先
		}
	case "followers", "following":
		a.only(w, r, http.MethodGet, func(w http.ResponseWriter, r *http.Request) { a.listFollowPeople(w, r, id, sub) })
	default:
		a.only(w, r, http.MethodGet, func(w http.ResponseWriter, r *http.Request) { a.getUserProfile(w, r, id) })
	}
}

// ---------------------------------------------------------------------------
// ユーザーを読む：GET /api/users/{id}
// ---------------------------------------------------------------------------

// userProfileJSON は、ユーザーの画面の返事。メール・ユーザー名は持たない（F5）。
// FollowedByMe はログイン中だけ付ける（ログインなしはキーごと出さない＝nil。F2）
type userProfileJSON struct {
	ID           int64  `json:"id"`
	DisplayName  string `json:"displayName"`
	Followers    int64  `json:"followers"`
	Following    int64  `json:"following"`
	FollowedByMe *bool  `json:"followedByMe,omitempty"`
}

func (a *App) getUserProfile(w http.ResponseWriter, r *http.Request, id int64) {
	viewer, ok := a.detailViewer(w, r) // 札なしは 0。札が付いているのに正しくないときは 401（F1）
	if !ok {
		return
	}
	p, found, err := a.readUserProfile(viewer, id)
	if err != nil {
		serverError(w, "ユーザーの読み出しに失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// readUserProfile は、その人の表示名と 2 つの数（そのつど数える）と、見ている人から見た followedByMe を、1 つの読むトランザクションで読む。
// 読むだけで、返事は書かない（接続を持ったまま返事を書かない。B1）
func (a *App) readUserProfile(viewer, id int64) (userProfileJSON, bool, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return userProfileJSON{}, false, err
	}
	defer tx.Rollback()
	p := userProfileJSON{ID: id}
	err = tx.QueryRow("SELECT display_name FROM users WHERE id = ?", id).Scan(&p.DisplayName)
	if errors.Is(err, sql.ErrNoRows) {
		return userProfileJSON{}, false, nil
	}
	if err != nil {
		return userProfileJSON{}, false, err
	}
	// フォロワーの数は follows_followee_created の索引、フォロー中の数は主キー (follower_id, followee_id) の範囲を数える
	if err := tx.QueryRow("SELECT COUNT(*) FROM follows WHERE followee_id = ?", id).Scan(&p.Followers); err != nil {
		return userProfileJSON{}, false, err
	}
	if err := tx.QueryRow("SELECT COUNT(*) FROM follows WHERE follower_id = ?", id).Scan(&p.Following); err != nil {
		return userProfileJSON{}, false, err
	}
	if viewer != 0 {
		mine := false
		if viewer != id { // 自分自身を見たときは false（自分自身の行は CHECK で作れない。分かれ道 G2）
			var one int
			err := tx.QueryRow("SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?", viewer, id).Scan(&one)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return userProfileJSON{}, false, err
			}
			mine = err == nil
		}
		p.FollowedByMe = &mine
	}
	return p, true, tx.Commit()
}

// ---------------------------------------------------------------------------
// 付ける・外す：PUT／DELETE /api/users/{id}/follow
// ---------------------------------------------------------------------------

// followOutcome は、付ける・外すの結果
type followOutcome int

const (
	followDone     followOutcome = iota // 204（付いた・外れた・もともとその状態だった）
	followNoTarget                      // 404（相手がいない・途中で消えた）
	followSelf                          // 400（自分自身）
	followLimit                         // 429（上限。新しく付けるときだけ）
)

func (a *App) putFollow(w http.ResponseWriter, r *http.Request, target int64) {
	a.changeFollowRoute(w, r, target, true)
}

func (a *App) deleteFollow(w http.ResponseWriter, r *http.Request, target int64) {
	a.changeFollowRoute(w, r, target, false)
}

// changeFollowRoute は、付ける（put）・外すの返事を書く。札（401）のあと、判定は changeFollow の 1 つのトランザクションの中
func (a *App) changeFollowRoute(w http.ResponseWriter, r *http.Request, target int64, put bool) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	out, err := a.changeFollow(user.ID, target, put)
	if err != nil {
		serverError(w, "フォローの保存に失敗", err) // 呼ぶ人が途中で消えたときは、serverError が 401 にする（F8）
		return
	}
	switch out {
	case followNoTarget:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case followSelf:
		writeError(w, http.StatusBadRequest, "invalid", textFollowSelf, nil) // fields なし（本文のない道で、直す欄がない。F12）
	case followLimit:
		writeLimit(w, "PUT "+routeUserFollow, user.ID, &limitHit{code: limitCollection, detail: textFollowLimit})
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

// changeFollow は、判定と書き込みを 1 つのトランザクションで行う（7 節の判定の順の 4〜6）。
// 相手がいるか → 呼ぶ人がまだいるか（F8）→ 自分自身か → DELETE は行を消す／PUT は付け済みなら何もしない → 数える → 入れる。
// 分けると、同時の 2 本で 500 人を超える（数えたあと入れるまでの間に別の PUT が入る）・確認のあと相手が消えて外部キーの失敗（500）になる。
// 接続は 1 本なので、同じ人の同時の PUT・DELETE は、ここで順番になる（あとに保存されたほうの結果が残る。分かれ道 G3）
func (a *App) changeFollow(me, target int64, put bool) (followOutcome, error) {
	if put {
		a.runBeforeTxHook("follow") // テスト用の差しこみ口（本番では何もしない。分かれ道 G4）
	} else {
		a.runBeforeTxHook("follow-delete")
	}
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	var one int
	err = tx.QueryRow("SELECT 1 FROM users WHERE id = ?", target).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return followNoTarget, nil
	}
	if err != nil {
		return 0, err
	}
	if err := checkCaller(tx, me); err != nil {
		return 0, err
	}
	if me == target {
		return followSelf, nil // PUT・DELETE のどちらも 400（F4）
	}
	if !put {
		if _, err := tx.Exec("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", me, target); err != nil {
			return 0, err
		}
		return followDone, tx.Commit()
	}
	err = tx.QueryRow("SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?", me, target).Scan(&one)
	if err == nil {
		return followDone, nil // すでに付いている：上限に当たっていても何もしない（付けた日時も変えない）
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	var n int
	if err := tx.QueryRow("SELECT COUNT(*) FROM follows WHERE follower_id = ?", me).Scan(&n); err != nil {
		return 0, err
	}
	if n >= maxFollowsPerUser {
		return followLimit, nil
	}
	if _, err := tx.Exec("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)",
		me, target, formatTS(a.clock.Now())); err != nil {
		return 0, err
	}
	return followDone, tx.Commit()
}

// ---------------------------------------------------------------------------
// 人の一覧：GET /api/users/{id}/followers・/following?before=<フォローした秒>-<番号>
// ---------------------------------------------------------------------------

// followPersonJSON は、人の一覧の 1 件（F7。メール・ユーザー名・followedByMe は持たない）
type followPersonJSON struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"displayName"`
	FollowedAt  string `json:"followedAt"`
}

// followPageQuery は、人の一覧の 1 ページ。%[1]s は「その人」の列、%[2]s は「相手（並べる人）」の列。
// followers なら その人＝followee_id・相手＝follower_id、following なら逆。
// 並びはフォローした日時（秒）の新しい順、同じ秒は相手の番号の大きい順（目印があれば、それより前だけ）。
// 2 つの索引 (followee_id, created_at, follower_id)・(follower_id, created_at, followee_id) で、その人の行だけを引く（表を全部読まない）。
// 引数は番号つき（?1 その人・?2 目印あり〈0/1〉・?3 目印の日時の文字・?4 目印の番号・?5 読む件数）
const followPageQuery = `SELECT u.id, u.display_name, f.created_at
	  FROM follows f
	  JOIN users u ON u.id = f.%[2]s
	 WHERE f.%[1]s = ?1 AND (?2 = 0 OR (f.created_at, f.%[2]s) < (?3, ?4))
	 ORDER BY f.created_at DESC, f.%[2]s DESC
	 LIMIT ?5`

// listFollowPeople は、人の一覧。判定の順（7 節）：札（付いているのに正しくない＝401）→ ? の値が URL として読めない（400。fields なし）→
// before の形（400 fields.before）→ その人がいない（404）→ 200
func (a *App) listFollowPeople(w http.ResponseWriter, r *http.Request, id int64, kind string) {
	if _, ok := a.detailViewer(w, r); !ok {
		return
	}
	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	hasBefore, beforeTS, beforeID := 0, "", int64(0)
	if found {
		// 目印の形は、定番・作りたいと同じ「<フォローした秒（UTC のエポック秒）>-<番号>」
		sec, n, valid := parseUpdatedCursor(val)
		if !valid {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
			return
		}
		hasBefore, beforeTS, beforeID = 1, formatTS(time.Unix(sec, 0)), n
	}
	items, userFound, err := a.readFollowPage(id, kind, hasBefore, beforeTS, beforeID)
	if err != nil {
		serverError(w, "人の一覧の読み出しに失敗", err)
		return
	}
	if !userFound {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	// 21 件目があれば続きがある（ちょうど 20 件で終わるときは null）。目印は、最後の行の「<フォローした秒>-<番号>」
	var next any
	if len(items) > pageSize {
		items = items[:pageSize]
		last := items[len(items)-1]
		t, err := parseTS(last.FollowedAt)
		if err != nil {
			serverError(w, "フォローした日時の読み取りに失敗", err)
			return
		}
		next = fmt.Sprintf("%d-%d", t.Unix(), last.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// readFollowPage は、その人がいるかの確認と、1 ページ（pageSize+1 件まで）を、同じ読むトランザクションで読む。
// 読むだけで、返事は書かない（接続を持ったまま返事を書かない。B1）
func (a *App) readFollowPage(id int64, kind string, hasBefore int, beforeTS string, beforeID int64) ([]followPersonJSON, bool, error) {
	self, other := "followee_id", "follower_id" // followers：その人をフォローしている人
	if kind == "following" {
		self, other = "follower_id", "followee_id" // following：その人がフォローしている人
	}
	tx, err := a.store.db.Begin()
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	var one int
	err = tx.QueryRow("SELECT 1 FROM users WHERE id = ?", id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	rows, err := tx.Query(fmt.Sprintf(followPageQuery, self, other), id, hasBefore, beforeTS, beforeID, pageSize+1)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	items := []followPersonJSON{} // 0 件でも [] を返す（null にしない）
	for rows.Next() {
		var p followPersonJSON
		if err := rows.Scan(&p.ID, &p.DisplayName, &p.FollowedAt); err != nil {
			return nil, false, err
		}
		items = append(items, p)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	return items, true, tx.Commit()
}
