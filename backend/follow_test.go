package main

// 第 3 段階 3-6（フォロー・サーバー）の「落ちるテスト」：scenarios-stage3.md の 5 節 FL1〜FL20。
// 決まりの本体は docs/api-design-stage3.md の 7 節「フォロー」（判定の順・返事の形・人の一覧・F1〜F14）・2 節の follows の行・8 節の上限と文言・
// 9 節・12 節・14 節の 3-6。ここに決まりを書き写さない（数と文言だけ、設計書と同じ文字で持つ。コードとの突き合わせは follow_docs_test.go）。
// 全マスの表（FO・FX・FU・FR）は follow_matrix_test.go。
//
// 本番のコードの名前は 1 つも使わない（HTTP 越し・SQL・go/parser だけ）。まだ無い名前でコンパイルが止まらないように。
// 実装が作るもの：
//   - 表 follows（follower_id・followee_id・created_at。主キー (follower_id, followee_id)。CHECK (follower_id <> followee_id)。
//     2 つの列とも users(id) ON DELETE CASCADE）と索引 follows_followee_created・follows_follower_created
//   - PUT／DELETE /api/users/{id}/follow、GET /api/users/{id}、GET /api/users/{id}/followers・/following
//   - トランザクションの前の差しこみ口（runBeforeTxHook）の名前：PUT ＝ "follow"、DELETE ＝ "follow-delete"
//     （札の確認のあと・保存のトランザクションの前で呼ぶ。決めた：なるほどの "thanks"・"thanks-delete" に合わせた。
//     選ばなかった案：PUT・DELETE とも "follow" の 1 つの名前。割り込みの FX で、どちらの操作の差しこみ口かを見分けたいので分けた）
//   - 今の 5 か所（定番 "staple"・作りたい "want"・お気に入り "favorite"・コメント "comment"・作ってみた "cook"）の保存も、
//     同じトランザクションの中で呼ぶ人がいるかを確かめ、いなければ 401（F8。FL11）
// 「状態を持つ」か：はい（同時の付け外し・500 人の上限の数え・途中で消える人）。FL1・FL11・FL12・FL13・FL17 が同時・割り込みの場面。

import (
	"database/sql"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// 設計書 7 節・8 節の文言（本体は設計書。コードとの突き合わせは follow_docs_test.go）
const (
	flMsgLimit   = "フォローできるのは 500 人までです。いらないフォローを外してから、もう一度フォローしてください"
	flMsgSelf    = "自分自身はフォローできません"
	flHookPut    = "follow"
	flHookDelete = "follow-delete"
	flMaxFollows = 500
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

// flEnv は、A（呼ぶ人）・B・C（ほかの人）がいる環境。トランザクションの前の差しこみ口（beforeTxHook）を使える。速さの上限は外してある
type flEnv struct {
	*testEnv
	app     *App
	a, b, c session
}

func newFlEnv(t *testing.T) *flEnv {
	t.Helper()
	base, app := hookEnv(t)
	noRates(t)
	return &flEnv{testEnv: base, app: app, a: base.signup(t, 1), b: base.signup(t, 2), c: base.signup(t, 3)}
}

func (e *flEnv) follow(method, token string, target int64) *httptest.ResponseRecorder {
	return e.call(method, fmt.Sprintf("/api/users/%d/follow", target), nil, token)
}

func (e *flEnv) user(token string, id int64) *httptest.ResponseRecorder {
	return e.call("GET", fmt.Sprintf("/api/users/%d", id), nil, token)
}

// callRaw は、httptest.NewRequest が受けつけない ? の値（%zz など）を、そのまま入れて送る
func (e *flEnv) callRaw(method, path, raw, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	req.URL.RawQuery = raw
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

// people は、人の一覧（kind は followers か following）の 1 ページ
func (e *flEnv) people(kind, token string, id int64, raw string) *httptest.ResponseRecorder {
	return e.callRaw("GET", fmt.Sprintf("/api/users/%d/%s", id, kind), raw, token)
}

// counts は、ユーザーの返事の followers・following（API で読む。数のそのつど数える決まりを SQL の数と比べるのは各テスト）
func (e *flEnv) counts(t *testing.T, token string, id int64) (followers, following int64) {
	t.Helper()
	m := okMap(t, e.user(token, id), 200)
	return asInt(m["followers"]), asInt(m["following"])
}

func (e *flEnv) rowsBetween(t *testing.T, follower, followee int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM follows WHERE follower_id = ? AND followee_id = ?", follower, followee)
}

func (e *flEnv) followsTotal(t *testing.T) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM follows")
}

func (e *flEnv) followsOf(t *testing.T, follower int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM follows WHERE follower_id = ?", follower)
}

func (e *flEnv) seedFollow(t *testing.T, follower, followee int64, at string) {
	t.Helper()
	e.exec(t, "INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)", follower, followee, at)
}

// newUsersOn は、SQL で直接、n 人の利用者を足して、その番号（つながった昇順）を返す（登録の速さの上限・bcrypt を通さない。札は持たない）
func newUsersOn(t *testing.T, e *testEnv, n int) []int64 {
	t.Helper()
	var start int64
	if err := e.store.DB().QueryRow("SELECT COALESCE(MAX(id), 0) FROM users").Scan(&start); err != nil {
		t.Fatal(err)
	}
	e.exec(t, `WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ?)
		INSERT INTO users (id, email, password_hash, username, username_lower, display_name, created_at)
		SELECT ? + n, 'u' || (? + n) || '@example.test', 'x', 'u' || (? + n), 'u' || (? + n), 'ユーザー' || (? + n), ? FROM s`,
		n, start, start, start, start, start, formatTS(e.clock.Now()))
	ids := make([]int64, n)
	for i := range ids {
		ids[i] = start + 1 + int64(i)
	}
	return ids
}

// seedRange は、follower が ids（つながった番号）の全員をフォローしている行を、1 つの文で足す
func seedRange(t *testing.T, e *testEnv, follower int64, ids []int64, at string) {
	t.Helper()
	e.exec(t, "INSERT INTO follows (follower_id, followee_id, created_at) SELECT ?, id, ? FROM users WHERE id >= ? AND id <= ?",
		follower, at, ids[0], ids[len(ids)-1])
}

type flUserRow struct {
	id                                                    int64
	email, hash, username, lower, display, createdAtValue string
	// tokens は、その人のログインの札の行（アクセストークンは作ったログインの札の行を見るので、戻すときに一緒に戻す。
	// 4-1 の見直しの F5 で、札の確認が refresh_tokens の行を見るようになった）
	tokens []flTokenRow
}

type flTokenRow struct {
	id, revoked     int64
	hash, expiresAt string
}

// userRow・dropUser・reviveUser は testEnv に置く（フォローの表のほか、3-4 の全マスの表〔social_matrix_test.go〕の「本人が途中で消えた」も使う）
func (e *testEnv) userRow(t *testing.T, id int64) flUserRow {
	t.Helper()
	u := flUserRow{id: id}
	err := e.store.DB().QueryRow("SELECT email, password_hash, username, username_lower, display_name, created_at FROM users WHERE id = ?", id).
		Scan(&u.email, &u.hash, &u.username, &u.lower, &u.display, &u.createdAtValue)
	if err != nil {
		t.Fatalf("利用者 %d を読めない: %v", id, err)
	}
	rows, err := e.store.DB().Query("SELECT id, token_hash, revoked, expires_at FROM refresh_tokens WHERE user_id = ?", id)
	if err != nil {
		t.Fatalf("利用者 %d の札を読めない: %v", id, err)
	}
	defer rows.Close()
	for rows.Next() {
		var r flTokenRow
		if err := rows.Scan(&r.id, &r.hash, &r.revoked, &r.expiresAt); err != nil {
			t.Fatalf("利用者 %d の札を読めない: %v", id, err)
		}
		u.tokens = append(u.tokens, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("利用者 %d の札を読めない: %v", id, err)
	}
	return u
}

// dropUser は、利用者を（手で）消す。外部キーの ON DELETE CASCADE で、その人の行も消える
func (e *testEnv) dropUser(t *testing.T, id int64) {
	t.Helper()
	e.exec(t, "DELETE FROM users WHERE id = ?", id)
}

// reviveUser は、消した利用者を同じ番号・同じ中身で戻す。ログインの札の行も同じ番号で戻す（アクセストークンは、
// 人の番号と、作ったログインの札の行の番号で引くので、また使える）
func (e *testEnv) reviveUser(t *testing.T, u flUserRow) {
	t.Helper()
	e.exec(t, "INSERT OR IGNORE INTO users (id, email, password_hash, username, username_lower, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		u.id, u.email, u.hash, u.username, u.lower, u.display, u.createdAtValue)
	for _, r := range u.tokens {
		e.exec(t, "INSERT OR IGNORE INTO refresh_tokens (id, user_id, token_hash, revoked, expires_at) VALUES (?, ?, ?, ?, ?)",
			r.id, u.id, r.hash, r.revoked, r.expiresAt)
	}
}

func flNoBody(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
}

func flIDs(items []map[string]any) []int64 {
	out := make([]int64, len(items))
	for i, it := range items {
		out[i] = asInt(it["id"])
	}
	return out
}

// readPeople は、人の一覧を、nextBefore をそのまま ?before= に使って最後まで読む（ページごとの件数・目印・全部の行も返す）
func (e *flEnv) readPeople(t *testing.T, kind, token string, id int64) (ids []int64, sizes []int, nexts []string, rows []map[string]any) {
	t.Helper()
	raw := ""
	for page := 0; page < 10; page++ {
		items, next := tipListOf(t, e.people(kind, token, id, raw))
		sizes = append(sizes, len(items))
		ids = append(ids, flIDs(items)...)
		rows = append(rows, items...)
		if next == nil {
			return ids, sizes, nexts, rows
		}
		s, ok := next.(string)
		if !ok {
			t.Fatalf("nextBefore が文字でない（`<フォローした秒>-<番号>` の文字のはず）: %#v", next)
		}
		nexts = append(nexts, s)
		raw = "before=" + s
	}
	t.Fatalf("10 ページ読んでも終わらない")
	return nil, nil, nil, nil
}

// assertPersonShape は、人の一覧の 1 行が {id, displayName, followedAt} だけで、followedAt が UTC の日時であること
func assertPersonShape(t *testing.T, row map[string]any) {
	t.Helper()
	if got := keysOf(row); got != "displayName,followedAt,id" {
		t.Errorf("人の一覧の 1 行の欄 = %s、期待 displayName,followedAt,id（メール・ユーザー名・followedByMe を返さない）", got)
	}
	assertISOUTC(t, row["followedAt"], "followedAt")
}

// ---------------------------------------------------------------------------
// FL1：同時の同じ PUT
// ---------------------------------------------------------------------------

// FL1：A が B を PUT で 2 回・2 つのタブから同時に（2 本が、保存のトランザクションの前にそろってから先へ進む）→ 2 本とも 204・行は 1 行。
// B の followers は 1・A の following は 1
func TestFollow_FL1_ConcurrentSamePutIsOneRow(t *testing.T) {
	e := newFlEnv(t)
	ov := newLimOverlap(2)
	e.app.beforeTxHook = func(op string) {
		if op == flHookPut {
			ov.arrive()
		}
	}
	recs := runConcurrent(2, func(int) *httptest.ResponseRecorder { return e.follow("PUT", e.a.access, e.b.id) })
	for i, r := range recs {
		if r.Code != 204 {
			t.Fatalf("%d 本目の PUT の状態 = %d、期待 204（%s）", i+1, r.Code, r.Body.String())
		}
	}
	if ov.arrived() != 2 {
		t.Fatalf("PUT が runBeforeTxHook(%q) を呼んでいない／2 本がそろわない（着いた本数 %d）", flHookPut, ov.arrived())
	}
	if n := e.rowsBetween(t, e.a.id, e.b.id); n != 1 {
		t.Errorf("A→B の行 = %d、期待 1", n)
	}
	if followers, _ := e.counts(t, e.a.access, e.b.id); followers != 1 {
		t.Errorf("B の followers = %d、期待 1", followers)
	}
	if _, following := e.counts(t, e.a.access, e.a.id); following != 1 {
		t.Errorf("A の following = %d、期待 1", following)
	}
}

// ---------------------------------------------------------------------------
// FL2・FL9：自分自身
// ---------------------------------------------------------------------------

func flAssertSelf400(t *testing.T, rec *httptest.ResponseRecorder, what string) {
	t.Helper()
	if fields := assertErr(t, rec, 400, "invalid"); fields != nil {
		t.Errorf("%s：自分自身の 400 に fields が付いている（本文を持たない道なので fields なし。F12）: %s", what, rec.Body.String())
	}
	if d := decodeMap(t, rec)["detail"]; d != flMsgSelf {
		t.Errorf("%s：detail = %v、期待 %q", what, d, flMsgSelf)
	}
}

// FL2：A が自分を PUT → 400（invalid・detail・fields なし）。行は入らない。データベースの CHECK でも守る（API を通さず INSERT しても失敗する）。
// 「ある」の対：A→B の INSERT は通る
func TestFollow_FL2_SelfPutIs400AndCheckConstraint(t *testing.T) {
	e := newFlEnv(t)
	flAssertSelf400(t, e.follow("PUT", e.a.access, e.a.id), "PUT")
	if n := e.followsTotal(t); n != 0 {
		t.Errorf("自分自身を PUT したのに行が %d 行できた", n)
	}
	if _, err := e.store.DB().Exec("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)", e.a.id, e.b.id, "2026-11-01T00:00:00Z"); err != nil {
		t.Fatalf("（準備の失敗）A→B の INSERT が通らない: %v", err)
	}
	if _, err := e.store.DB().Exec("INSERT INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)", e.a.id, e.a.id, "2026-11-01T00:00:00Z"); err == nil {
		t.Errorf("自分自身の行が INSERT できた（CHECK (follower_id <> followee_id) がない）")
	}
}

// FL9：A が自分を DELETE → 400（PUT と同じ。7 節の判定の順の 4）。「ある」の対：ほかの人への DELETE は 204
func TestFollow_FL9_SelfDeleteIs400(t *testing.T) {
	e := newFlEnv(t)
	flAssertSelf400(t, e.follow("DELETE", e.a.access, e.a.id), "DELETE")
	flNoBody(t, e.follow("DELETE", e.a.access, e.b.id))
}

// ---------------------------------------------------------------------------
// FL3・FL4・FL17：いない人・外す
// ---------------------------------------------------------------------------

// FL3：存在しない利用者を PUT → 404。「ある」の対：いる人への PUT は 204 で行が 1 行できる
func TestFollow_FL3_MissingUserPutIs404(t *testing.T) {
	e := newFlEnv(t)
	assertErr(t, e.follow("PUT", e.a.access, 999999), 404, "not_found")
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id))
	if n := e.followsTotal(t); n != 1 || e.rowsBetween(t, e.a.id, e.b.id) != 1 {
		t.Errorf("行の合計 = %d（A→B %d）、期待 1・1（いない人には行ができず、いる人には 1 行）", n, e.rowsBetween(t, e.a.id, e.b.id))
	}
}

// FL4：A が B を DELETE を 2 回（フォローしていない状態で 1 回目）→ 2 回とも 204・数は変わらない。
// 「ある」の対：付けてから DELETE すると数が 1 → 0
func TestFollow_FL4_DeleteTwiceIs204Both(t *testing.T) {
	e := newFlEnv(t)
	flNoBody(t, e.follow("DELETE", e.a.access, e.b.id))
	flNoBody(t, e.follow("DELETE", e.a.access, e.b.id))
	if followers, _ := e.counts(t, e.a.access, e.b.id); followers != 0 {
		t.Errorf("DELETE だけで B の followers = %d、期待 0", followers)
	}
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id))
	if followers, _ := e.counts(t, e.a.access, e.b.id); followers != 1 {
		t.Fatalf("PUT のあとの followers = %d、期待 1", followers)
	}
	flNoBody(t, e.follow("DELETE", e.a.access, e.b.id))
	flNoBody(t, e.follow("DELETE", e.a.access, e.b.id))
	if followers, _ := e.counts(t, e.a.access, e.b.id); followers != 0 {
		t.Errorf("DELETE のあとの followers = %d、期待 0", followers)
	}
}

// FL17：いない人の GET（ユーザー・人の一覧）・PUT・DELETE は 404。保存の直前に相手が消える（PUT）も 404 で行は残らない。
// 「ある」の対：いる人は 200・204
func TestFollow_FL17_MissingTargetIs404(t *testing.T) {
	e := newFlEnv(t)
	for _, c := range []struct{ method, path string }{
		{"GET", "/api/users/999999"}, {"GET", "/api/users/999999/followers"}, {"GET", "/api/users/999999/following"},
		{"PUT", "/api/users/999999/follow"}, {"DELETE", "/api/users/999999/follow"},
	} {
		assertErr(t, e.call(c.method, c.path, nil, e.a.access), 404, "not_found")
	}
	assertStatus(t, e.user(e.a.access, e.b.id), 200)
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id))
	flNoBody(t, e.follow("DELETE", e.a.access, e.b.id))

	// 保存の直前（札の確認のあと・トランザクションの前）に B が消える
	var fired atomic.Bool
	e.app.beforeTxHook = func(op string) {
		if op == flHookPut && fired.CompareAndSwap(false, true) {
			e.dropUser(t, e.b.id)
		}
	}
	rec := e.follow("PUT", e.a.access, e.b.id)
	if !fired.Load() {
		t.Fatalf("PUT が runBeforeTxHook(%q) を呼んでいない", flHookPut)
	}
	assertErr(t, rec, 404, "not_found") // 外部キーの失敗を 500 にしない
	if n := e.followsTotal(t); n != 0 {
		t.Errorf("相手が消えたのに行が %d 行残った", n)
	}
}

// ---------------------------------------------------------------------------
// FL5・FL14：ユーザーを読む
// ---------------------------------------------------------------------------

// FL5：GET /api/users/{id} の欄は id・displayName・followers・following と、ログイン中だけ followedByMe。メール・ユーザー名を返さない（返事の全文を調べる）。
// followedByMe は自分から見た値
func TestFollow_FL5_UserFieldsAndFollowedByMe(t *testing.T) {
	e := newFlEnv(t)
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id)) // A→B
	flNoBody(t, e.follow("PUT", e.c.access, e.b.id)) // C→B
	flNoBody(t, e.follow("PUT", e.b.access, e.a.id)) // B→A
	display := e.queryString(t, "SELECT display_name FROM users WHERE id = ?", e.b.id)

	rec := e.user(e.a.access, e.b.id)
	m := okMap(t, rec, 200)
	if got := keysOf(m); got != "displayName,followedByMe,followers,following,id" {
		t.Errorf("A から見た B の欄 = %s、期待 displayName,followedByMe,followers,following,id", got)
	}
	if asInt(m["id"]) != e.b.id || m["displayName"] != display {
		t.Errorf("id・displayName = %v・%v、期待 %d・%s", m["id"], m["displayName"], e.b.id, display)
	}
	if asInt(m["followers"]) != 2 || asInt(m["following"]) != 1 || m["followedByMe"] != true {
		t.Errorf("B の followers・following・followedByMe = %v・%v・%v、期待 2・1・true", m["followers"], m["following"], m["followedByMe"])
	}
	for _, secret := range []string{e.b.email, e.b.username, "@example.com", "email", "username"} {
		if secret != "" && strings.Contains(rec.Body.String(), secret) {
			t.Errorf("返事の全文に「%s」が含まれる（メール・ユーザー名は返さない）: %s", secret, rec.Body.String())
		}
	}
	// B が B を見る（自分自身）：followedByMe は false
	if m := okMap(t, e.user(e.b.access, e.b.id), 200); m["followedByMe"] != false || asInt(m["followers"]) != 2 {
		t.Errorf("B が B を見た followedByMe・followers = %v・%v、期待 false・2", m["followedByMe"], m["followers"])
	}
	// C が A を見る：C は A をフォローしていない
	if m := okMap(t, e.user(e.c.access, e.a.id), 200); m["followedByMe"] != false || asInt(m["followers"]) != 1 || asInt(m["following"]) != 1 {
		t.Errorf("C が A を見た followedByMe・followers・following = %v・%v・%v、期待 false・1・1", m["followedByMe"], m["followers"], m["following"])
	}
	// ログインなし：followedByMe のキーごと出さない
	if got := keysOf(okMap(t, e.user("", e.b.id), 200)); got != "displayName,followers,following,id" {
		t.Errorf("ログインなしの欄 = %s、期待 displayName,followers,following,id", got)
	}
}

// FL14：札なしで GET ユーザー・followers・following → 200（followedByMe のキーはない）。正しくない札は 401。
// ログイン中は followedByMe が自分から見た値・自分自身を見たときは false
func TestFollow_FL14_ReadWithoutTokenAndBadToken(t *testing.T) {
	e := newFlEnv(t)
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id))
	for _, path := range []string{"/api/users/%d", "/api/users/%d/followers", "/api/users/%d/following"} {
		target := fmt.Sprintf(path, e.b.id)
		rec := e.call("GET", target, nil, "")
		m := okMap(t, rec, 200)
		if _, has := m["followedByMe"]; has {
			t.Errorf("%s：ログインなしなのに followedByMe がある", target)
		}
		assertErr(t, e.call("GET", target, nil, "bad-token"), 401, "unauthorized")
	}
	if m := okMap(t, e.user(e.a.access, e.b.id), 200); m["followedByMe"] != true {
		t.Errorf("A から見た B の followedByMe = %v、期待 true", m["followedByMe"])
	}
	if m := okMap(t, e.user(e.a.access, e.a.id), 200); m["followedByMe"] != false {
		t.Errorf("A が A を見た followedByMe = %v、期待 false（自分自身）", m["followedByMe"])
	}
	// 人の一覧には followedByMe を付けない（ログイン中も）
	items, _ := tipListOf(t, e.people("followers", e.a.access, e.b.id, ""))
	if len(items) != 1 {
		t.Fatalf("B の followers の一覧 = %v、期待 A の 1 件", items)
	}
	assertPersonShape(t, items[0])
}

// ---------------------------------------------------------------------------
// FL6：利用者が（手で）消された
// ---------------------------------------------------------------------------

// FL6：B が（手で）消されたとき、B を指す follows の行も消え、A の following が正しい数になる。A の一覧に B は出ない。
// 「ある」の対：消す前は following 2・一覧に B がいる
func TestFollow_FL6_DeletedUserRowsDisappear(t *testing.T) {
	e := newFlEnv(t)
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id)) // A→B
	flNoBody(t, e.follow("PUT", e.a.access, e.c.id)) // A→C
	flNoBody(t, e.follow("PUT", e.b.access, e.a.id)) // B→A
	if _, following := e.counts(t, e.a.access, e.a.id); following != 2 {
		t.Fatalf("消す前の A の following = %d、期待 2", following)
	}
	e.dropUser(t, e.b.id)
	followers, following := e.counts(t, e.a.access, e.a.id)
	if followers != 0 || following != 1 {
		t.Errorf("B を消したあとの A の followers・following = %d・%d、期待 0・1（B→A も A→B も消える）", followers, following)
	}
	ids, _, _, _ := e.readPeople(t, "following", e.a.access, e.a.id)
	if len(ids) != 1 || ids[0] != e.c.id {
		t.Errorf("A の following の一覧 = %v、期待 [%d]（B は出ない）", ids, e.c.id)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM follows WHERE follower_id = ? OR followee_id = ?", e.b.id, e.b.id); n != 0 {
		t.Errorf("消した B を指す行が %d 行残った（ON DELETE CASCADE）", n)
	}
}

// ---------------------------------------------------------------------------
// FL7・FL12：500 人の上限
// ---------------------------------------------------------------------------

// FL7：フォロー 500 人の A がさらに 1 人 → 429 collection_limit（文言は 8 節）。もうフォローしている人は 204（行は 1 行のまま・日時もそのまま）。
// DELETE は通り、外したあとは付けられる（499 → 500 は通り、また 429）。ほかの人の数は数えない
func TestFollow_FL7_Limit500(t *testing.T) {
	e := newFlEnv(t)
	e.sanityFirst(t)
	ids := newUsersOn(t, e.testEnv, flMaxFollows)
	seedRange(t, e.testEnv, e.a.id, ids, "2026-11-01T00:00:00Z")
	if n := e.followsOf(t, e.a.id); n != flMaxFollows {
		t.Fatalf("（準備の失敗）A のフォロー = %d", n)
	}
	assertLimit(t, e.follow("PUT", e.a.access, e.c.id), "collection_limit", flMsgLimit, retryNone)
	if e.followsOf(t, e.a.id) != flMaxFollows || e.rowsBetween(t, e.a.id, e.c.id) != 0 {
		t.Errorf("429 なのに行が増えた（%d 行）", e.followsOf(t, e.a.id))
	}
	// すでにフォローしている人への PUT は、上限でも 204（2 回押し・別のタブで帯を出さない）。付けた日時も変えない
	flNoBody(t, e.follow("PUT", e.a.access, ids[0]))
	if e.followsOf(t, e.a.id) != flMaxFollows {
		t.Errorf("上限ちょうどでの付け済みの PUT で行が変わった")
	}
	if got := e.queryString(t, "SELECT created_at FROM follows WHERE follower_id = ? AND followee_id = ?", e.a.id, ids[0]); got != "2026-11-01T00:00:00Z" {
		t.Errorf("付け済みの PUT で付けた日時が変わった：%s", got)
	}
	// ほかの人の数は数えない
	flNoBody(t, e.follow("PUT", e.b.access, e.c.id))
	// DELETE は通る。外せば付けられる（499 → 500）。また 500 人なので次は 429
	flNoBody(t, e.follow("DELETE", e.a.access, ids[5]))
	if e.followsOf(t, e.a.id) != flMaxFollows-1 {
		t.Fatalf("外したあとの行 = %d、期待 %d", e.followsOf(t, e.a.id), flMaxFollows-1)
	}
	flNoBody(t, e.follow("PUT", e.a.access, e.c.id))
	if e.followsOf(t, e.a.id) != flMaxFollows {
		t.Errorf("500 人目の行 = %d、期待 %d（500 人目までは付けられる）", e.followsOf(t, e.a.id), flMaxFollows)
	}
	assertLimit(t, e.follow("PUT", e.a.access, e.b.id), "collection_limit", flMsgLimit, retryNone)
	if e.followsOf(t, e.a.id) != flMaxFollows {
		t.Errorf("501 人目が入った（%d 行）", e.followsOf(t, e.a.id))
	}
	// 満杯（L1）でも、付ける・外すは断らない（8 節。上限は 500 人の中でしか増えない）
	newFakeStorage(t, 100, 100)
	flNoBody(t, e.follow("DELETE", e.a.access, e.c.id))
	flNoBody(t, e.follow("PUT", e.a.access, e.c.id))
}

// FL12：499 人の A が、別々の 2 人へ同時に PUT（2 本が、数えて入れるトランザクションの前にそろってから先へ進む）→ 1 本が 204・もう 1 本が 429。500 人を超えない
func TestFollow_FL12_ConcurrentPutAtLimit(t *testing.T) {
	e := newFlEnv(t)
	e.sanityFirst(t)
	ids := newUsersOn(t, e.testEnv, flMaxFollows-1)
	seedRange(t, e.testEnv, e.a.id, ids, "2026-11-01T00:00:00Z")
	targets := []int64{e.b.id, e.c.id}
	ov := newLimOverlap(2)
	e.app.beforeTxHook = func(op string) {
		if op == flHookPut {
			ov.arrive()
		}
	}
	recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder { return e.follow("PUT", e.a.access, targets[i]) })
	if ov.arrived() != 2 {
		t.Fatalf("PUT が runBeforeTxHook(%q) を呼んでいない／2 本がそろわない（着いた本数 %d）", flHookPut, ov.arrived())
	}
	if c := statusCounts(recs); c[204] != 1 || c[429] != 1 {
		t.Fatalf("状態番号 %v、期待 204 が 1・429 が 1", c)
	}
	assertLimit(t, pickStatus(t, recs, 429), "collection_limit", flMsgLimit, retryNone)
	if got := e.followsOf(t, e.a.id); got != flMaxFollows {
		t.Errorf("A のフォロー = %d、期待 %d（500 人を超えない・1 本は入る）", got, flMaxFollows)
	}
}

// ---------------------------------------------------------------------------
// FL8・FL16：人の一覧の読み進めと並び
// ---------------------------------------------------------------------------

// FL8：followers を 25 件読み進める → 20 件＋5 件・フォローした日時の新しい順。20 件ちょうどのときは nextBefore が null（21 件読んで決める）。
// following も同じ。0 件は items が []
func TestFollow_FL8_PagingAndExactlyTwenty(t *testing.T) {
	e := newFlEnv(t)
	e.sanityFirst(t)
	cursor := regexp.MustCompile(`^[0-9]+-[0-9]+$`)
	base := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)

	// followers：B のフォロワー 25 人（番号の小さい順に、フォローした日時が新しくなる）
	fans := newUsersOn(t, e.testEnv, 25)
	for i, id := range fans {
		e.seedFollow(t, id, e.b.id, formatTS(base.Add(time.Duration(i)*time.Second)))
	}
	want := make([]int64, len(fans))
	for i := range fans {
		want[i] = fans[len(fans)-1-i] // 新しい順
	}
	ids, sizes, nexts, rows := e.readPeople(t, "followers", e.a.access, e.b.id)
	if fmt.Sprint(sizes) != "[20 5]" {
		t.Errorf("ページの件数 = %v、期待 [20 5]", sizes)
	}
	if !idsEqual(ids, want) {
		t.Errorf("followers の並び\n 得た %s\n 期待 %s（フォローした日時の新しい順）", int64s(ids), int64s(want))
	}
	if len(nexts) != 1 || !cursor.MatchString(nexts[0]) || !strings.HasSuffix(nexts[0], fmt.Sprintf("-%d", want[19])) {
		t.Errorf("1 ページ目の nextBefore = %v、期待 `<秒>-%d`（最後の行の番号で終わる半角数字 2 つ）", nexts, want[19])
	}
	for _, r := range rows {
		assertPersonShape(t, r)
	}
	if len(rows) > 0 {
		if rows[0]["followedAt"] != formatTS(base.Add(24*time.Second)) {
			t.Errorf("先頭の followedAt = %v、期待 %s", rows[0]["followedAt"], formatTS(base.Add(24*time.Second)))
		}
	}

	// following：A がフォローしている 25 人
	followees := newUsersOn(t, e.testEnv, 25)
	for i, id := range followees {
		e.seedFollow(t, e.a.id, id, formatTS(base.Add(time.Duration(i)*time.Second)))
	}
	ids, sizes, _, _ = e.readPeople(t, "following", "", e.a.id)
	if fmt.Sprint(sizes) != "[20 5]" || ids[0] != followees[24] || ids[24] != followees[0] {
		t.Errorf("following のページ = %v・並び %s、期待 [20 5]・新しい順", sizes, int64s(ids))
	}

	// 20 件ちょうど：1 ページで終わり、nextBefore は null（21 件読んで決める）
	exactly := newUsersOn(t, e.testEnv, 20)
	for i, id := range exactly {
		e.seedFollow(t, id, e.c.id, formatTS(base.Add(time.Duration(i)*time.Second)))
	}
	items, next := tipListOf(t, e.people("followers", "", e.c.id, ""))
	if len(items) != 20 || next != nil {
		t.Errorf("20 件ちょうど：件数 %d・nextBefore %v、期待 20・null", len(items), next)
	}
	// 0 件：items は [] で null にしない
	none := newUsersOn(t, e.testEnv, 1)[0]
	items, next = tipListOf(t, e.people("followers", "", none, ""))
	if len(items) != 0 || next != nil {
		t.Errorf("0 件：件数 %d・nextBefore %v、期待 0・null", len(items), next)
	}
}

// FL16：同じ秒に 3 人が B をフォロー（ページの境目が同じ秒の中にある）・時計が戻ってから 1 人がフォロー。
// 同じ秒は相手の番号の大きい順で、ページをまたいでも重複・抜けなし。時計が戻ったあとの 1 人は、保存した日時の位置に並ぶ（受け入れる。F13）
func TestFollow_FL16_SameSecondAndClockWentBack(t *testing.T) {
	e := newFlEnv(t)
	e.sanityFirst(t)
	s := time.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)
	fans := newUsersOn(t, e.testEnv, 23)
	at := func(i int) time.Time {
		switch {
		case i <= 2:
			return s // 同じ秒の 3 人（番号の小さい順 x1 < x2 < x3）
		case i == 3:
			return s.Add(-10 * time.Second)
		case i == 4:
			return s.Add(-20 * time.Second)
		default:
			return s.Add(time.Duration(i-4) * time.Second) // 新しい 18 人（s+1〜s+18 秒）
		}
	}
	for i, id := range fans {
		e.seedFollow(t, id, e.b.id, formatTS(at(i)))
	}
	// 時計が戻る（秒単位で 1 週間戻す）。そのあとにログインし直した C が B をフォロー
	e.clock.Advance(-7 * 24 * time.Hour)
	e.c = e.loginSession(t, e.c)
	flNoBody(t, e.follow("PUT", e.c.access, e.b.id))
	backAt := formatTS(e.clock.Now())

	// 期待の並び：18 人（新しい順）→ 同じ秒の 3 人（番号の大きい順）→ 10 秒前 → 20 秒前 → 時計が戻ったあとの C
	var want []int64
	for i := 22; i >= 5; i-- {
		want = append(want, fans[i])
	}
	want = append(want, fans[2], fans[1], fans[0], fans[3], fans[4], e.c.id)
	ids, sizes, _, rows := e.readPeople(t, "followers", "", e.b.id)
	if fmt.Sprint(sizes) != "[20 4]" {
		t.Errorf("ページの件数 = %v、期待 [20 4]（1 ページ目は同じ秒の 3 人のうち 2 人まで・2 ページ目は残りの 1 人から）", sizes)
	}
	if !idsEqual(ids, want) {
		t.Errorf("並び（重複・抜けなし）\n 得た %s\n 期待 %s", int64s(ids), int64s(want))
	}
	if len(rows) == 24 && rows[23]["followedAt"] != backAt {
		t.Errorf("時計が戻ったあとの followedAt = %v、期待 %s（保存した日時の位置）", rows[23]["followedAt"], backAt)
	}
}

// ---------------------------------------------------------------------------
// FL10：読めない番号
// ---------------------------------------------------------------------------

// FL10：番号として読めない id（abc・0・-1・桁あふれ・URL として読めない並び）を、4 つの道に、全部のメソッドで・札なし／正しくない札／正しい札で送る
// → 全部 404（札より先。405 と 404 に分けない）。読める番号でメソッドちがいは 405・Allow（/follow は DELETE, PUT、ほかの 3 つは GET）。
// 読める番号なら、メソッドちがいは存在確認・札より先に 405
func TestFollow_FL10_UnreadableIdAndWrongMethod(t *testing.T) {
	e := newFlEnv(t)
	badIDs := []string{"abc", "0", "-1", "+1", "1.5", "99999999999999999999", "%FF", "%00", "%ED%A0%80", "%C0%AF", "1%00", strings.Repeat("9", 5000)}
	tmpls := []string{"/api/users/%s", "/api/users/%s/follow", "/api/users/%s/followers", "/api/users/%s/following"}
	methods := []string{"GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"}
	cells := 0
	for _, tmpl := range tmpls {
		for _, id := range badIDs {
			for _, m := range methods {
				for _, tok := range []string{"", "bad-token", e.a.access} {
					rec := e.call(m, fmt.Sprintf(tmpl, id), nil, tok)
					cells++
					if msg := uiVerdict(m, true, rec.Code, rec.Header().Get("Content-Type"), rec.Body.String()); msg != "" {
						t.Errorf("%s %s（札 %q）：%s", m, fmt.Sprintf(tmpl, id)[:min(60, len(fmt.Sprintf(tmpl, id)))], tok, msg)
					}
				}
			}
		}
	}
	if want := len(tmpls) * len(badIDs) * len(methods) * 3; cells != want {
		t.Errorf("流したマス = %d、期待 %d", cells, want)
	}
	// 読める番号でメソッドちがい：405・Allow（札のあるなし・いる人・いない人のどれでも。メソッドの確認は札・存在確認より先）
	wrong := []struct {
		tmpl, allow string
		methods     []string
	}{
		{"/api/users/%d", "GET", []string{"POST", "PUT", "DELETE", "PATCH"}},
		{"/api/users/%d/followers", "GET", []string{"POST", "PUT", "DELETE", "PATCH"}},
		{"/api/users/%d/following", "GET", []string{"POST", "PUT", "DELETE", "PATCH"}},
		{"/api/users/%d/follow", "DELETE, PUT", []string{"GET", "POST", "PATCH"}},
	}
	for _, w := range wrong {
		for _, id := range []int64{e.b.id, 999999} {
			for _, m := range w.methods {
				for _, tok := range []string{"", e.a.access} {
					rec := e.call(m, fmt.Sprintf(w.tmpl, id), nil, tok)
					assertErr(t, rec, 405, "method_not_allowed")
					if got := rec.Header().Get("Allow"); got != w.allow {
						t.Errorf("%s %s：Allow = %q、期待 %q", m, fmt.Sprintf(w.tmpl, id), got, w.allow)
					}
				}
			}
		}
	}
}

// ---------------------------------------------------------------------------
// FL11：呼ぶ人が途中で消える
// ---------------------------------------------------------------------------

// FL11：札の確認のあと、保存のトランザクションの前に A が（手で）消された。フォローの PUT・DELETE は 401（外部キーの失敗で 500 にしない。F8）・行は入らない。
// 同じ形を今の 5 か所（定番・作りたい・お気に入りの PUT・コメントの POST・作ってみたの POST）でも 401。
// 「ある」の対：A がいるままなら、同じ要求は成功する（差しこみ口の名前・要求が正しい）
func TestFollow_FL11_CallerDeletedAfterTokenCheckIs401(t *testing.T) {
	e := newFlEnv(t)
	recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
	type spot struct {
		name, hook, table, col string
		okStatus               int
		send                   func() *httptest.ResponseRecorder
	}
	put := func(path string) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder { return e.call("PUT", path, nil, e.a.access) }
	}
	spots := []spot{
		{"フォロー PUT", flHookPut, "follows", "follower_id", 204, func() *httptest.ResponseRecorder { return e.follow("PUT", e.a.access, e.b.id) }},
		{"フォロー DELETE", flHookDelete, "follows", "follower_id", 204, func() *httptest.ResponseRecorder { return e.follow("DELETE", e.a.access, e.b.id) }},
		{"定番 PUT", "staple", "staples", "user_id", 204, put(fmt.Sprintf("/api/recipes/%d/staple", recipe))},
		{"作りたい PUT", "want", "wants", "user_id", 204, put(fmt.Sprintf("/api/recipes/%d/want", recipe))},
		{"お気に入り PUT", "favorite", "favorites", "user_id", 204, put(fmt.Sprintf("/api/recipes/%d/favorite", recipe))},
		{"コメント POST", "comment", "comments", "user_id", 201, func() *httptest.ResponseRecorder {
			return e.call("POST", fmt.Sprintf("/api/recipes/%d/comments", recipe), map[string]any{"body": "おいしそうです"}, e.a.access, "Idempotency-Key", nextKey())
		}},
		{"作ってみた POST", "cook", "cooks", "user_id", 201, func() *httptest.ResponseRecorder {
			return e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", recipe), map[string]any{"result": "good"}, e.a.access, "Idempotency-Key", nextKey())
		}},
	}
	aRow := e.userRow(t, e.a.id)
	for _, s := range spots {
		t.Run(s.name, func(t *testing.T) {
			e.reviveUser(t, aRow)
			// 対：差しこみ口を使わず、A がいるままなら成功する
			e.app.beforeTxHook = nil
			if rec := s.send(); rec.Code != s.okStatus {
				t.Fatalf("（前提の確かめ）A がいるときの状態 = %d、期待 %d（%s）", rec.Code, s.okStatus, rec.Body.String())
			}
			e.exec(t, "DELETE FROM "+s.table+" WHERE "+s.col+" = ?", e.a.id) // 次の確かめで「付け済み」の早い抜けにならないように
			// 札の確認のあと・保存の前に、A を消す
			var fired atomic.Bool
			e.app.beforeTxHook = func(op string) {
				if op == s.hook && fired.CompareAndSwap(false, true) {
					e.dropUser(t, e.a.id)
				}
			}
			rec := s.send()
			e.app.beforeTxHook = nil
			if !fired.Load() {
				t.Fatalf("%s が runBeforeTxHook(%q) を呼んでいない", s.name, s.hook)
			}
			assertErr(t, rec, 401, "unauthorized") // 外部キーの失敗を 500 にしない（F8）
			if n := e.count(t, "SELECT COUNT(*) FROM "+s.table+" WHERE "+s.col+" = ?", e.a.id); n != 0 {
				t.Errorf("A が消えたのに %s に行が %d 行ある", s.table, n)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// FL13：PUT と DELETE の同時
// ---------------------------------------------------------------------------

// FL13：A が B への PUT と DELETE を同時に（2 本が、保存のトランザクションの前にそろってから先へ進む。10 回）→ どちらも 204・行は 0 か 1（あとに保存されたほうの結果）。
// B の followers は行の数と同じ
func TestFollow_FL13_PutAndDeleteTogether(t *testing.T) {
	e := newFlEnv(t)
	for round := 0; round < 10; round++ {
		ov := newLimOverlap(2)
		e.app.beforeTxHook = func(op string) {
			if op == flHookPut || op == flHookDelete {
				ov.arrive()
			}
		}
		recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
			if i == 0 {
				return e.follow("PUT", e.a.access, e.b.id)
			}
			return e.follow("DELETE", e.a.access, e.b.id)
		})
		for i, r := range recs {
			if r.Code != 204 {
				t.Fatalf("%d 回目の %d 本目の状態 = %d、期待 204（%s）", round+1, i+1, r.Code, r.Body.String())
			}
		}
		if ov.arrived() != 2 {
			t.Fatalf("PUT と DELETE が差しこみ口（%q・%q）を呼んでいない／2 本がそろわない（着いた本数 %d）", flHookPut, flHookDelete, ov.arrived())
		}
		rows := e.rowsBetween(t, e.a.id, e.b.id)
		if rows != 0 && rows != 1 {
			t.Fatalf("%d 回目の行 = %d、期待 0 か 1", round+1, rows)
		}
		if followers, _ := e.counts(t, e.a.access, e.b.id); int(followers) != rows {
			t.Errorf("%d 回目：B の followers = %d、行の数 %d と同じはず", round+1, followers, rows)
		}
	}
}

// ---------------------------------------------------------------------------
// FL15：before の形
// ---------------------------------------------------------------------------

// FL15：人の一覧の before：空・0 だけの形・負・符号・小数・桁あふれ・1-2-3・- なし・2 つ付く・URL として読めない値。
// 形は 400 fields.before、読めない値は fields なし。2 つ付いたら最初の値。「ある」の対：正しい before は続きが出る
func TestFollow_FL15_BeforeShapes(t *testing.T) {
	e := newFlEnv(t)
	e.sanityFirst(t)
	base := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	fans := newUsersOn(t, e.testEnv, 25)
	for i, id := range fans {
		e.seedFollow(t, id, e.b.id, formatTS(base.Add(time.Duration(i)*time.Second)))
	}
	for _, kind := range []string{"followers", "following"} {
		target := e.b.id
		if kind == "following" {
			seedRange(t, e.testEnv, e.c.id, fans, formatTS(base))
			target = e.c.id
		}
		for _, raw := range []string{"before=", "before=abc", "before=-1", "before=%2B1-2", "before=1.5-2", "before=99999999999999999999-1", "before=1-99999999999999999999",
			"before=1-2-3", "before=12", "before=-", "before=1-", "before=-2", "before=%201-2", "before=1e3-2", "before=%EF%BC%91-2", "before=abc&before=1-2"} {
			t.Run(kind+"／"+raw, func(t *testing.T) {
				assertFieldErr(t, e.people(kind, e.a.access, target, raw), "before", "")
			})
		}
		// 2 つ付いたら最初の値：最初が正しい形なら、2 つ目がまちがいでも 200
		assertStatus(t, e.people(kind, e.a.access, target, "before=9999999999-9999999999&before=abc"), 200)
		for _, raw := range []string{"before=%zz", "before=%", "before=%FF", "before=%0"} {
			t.Run(kind+"／"+raw, func(t *testing.T) {
				if f := assertErr(t, e.people(kind, e.a.access, target, raw), 400, "invalid"); len(f) != 0 {
					t.Errorf("URL として読めない値なのに fields がある：%v", f)
				}
			})
		}
		// 「ある」の対：正しい before は 200 で、その目印より前の続きが出る
		items, _ := tipListOf(t, e.people(kind, e.a.access, target, "before=9999999999-9999999999"))
		if len(items) != 20 {
			t.Errorf("%s：正しい before の 1 ページ目 = %d 件、期待 20", kind, len(items))
		}
		_, sizes, _, _ := e.readPeople(t, kind, e.a.access, target)
		if fmt.Sprint(sizes) != "[20 5]" {
			t.Errorf("%s：ページ = %v、期待 [20 5]", kind, sizes)
		}
	}
}

// ---------------------------------------------------------------------------
// FL18：移行・バックアップ・戻し
// ---------------------------------------------------------------------------

// FL18：前の版の DB で起動すると、follows と 2 つの索引が 1 つのトランザクションで足される（2 回開いても同じ）。途中で失敗したら 1 つも残らない（GL8）。
// 表の作り（主キー・CHECK・外部キー・索引の列）。バックアップ・戻しの script の表の一覧（ADDED_LATER_TABLES）に follows がある。番号を進める表（SEQ_TABLES）にはない
func TestFollow_FL18_MigrationBackupRestore(t *testing.T) {
	has := func(t *testing.T, db *sql.DB, kind, name string) int {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = ? AND name = ?", kind, name).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	t.Run("足される・表の作り", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path)
		for round := 1; round <= 2; round++ {
			s, err := OpenStore(fileDSN(path))
			if err != nil {
				t.Fatal(err)
			}
			if has(t, s.DB(), "table", "follows") != 1 {
				t.Errorf("%d 回目：表 follows がない", round)
			}
			for _, n := range []string{"follows_followee_created", "follows_follower_created"} {
				if has(t, s.DB(), "index", n) != 1 {
					t.Errorf("%d 回目：索引 %s がない", round, n)
				}
			}
			s.Close()
		}
		s, err := OpenStore(fileDSN(path))
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		db := s.DB()
		cols := func(q string, idx int) []string {
			rs, err := db.Query(q)
			if err != nil {
				t.Fatal(err)
			}
			defer rs.Close()
			var out []string
			c, _ := rs.Columns()
			for rs.Next() {
				vals := make([]any, len(c))
				ptrs := make([]any, len(c))
				for i := range vals {
					ptrs[i] = &vals[i]
				}
				if err := rs.Scan(ptrs...); err != nil {
					t.Fatal(err)
				}
				out = append(out, fmt.Sprint(vals[idx]))
			}
			return out
		}
		if got := strings.Join(cols("PRAGMA index_info(follows_followee_created)", 2), ","); got != "followee_id,created_at,follower_id" {
			t.Errorf("follows_followee_created の列 = %s、期待 followee_id,created_at,follower_id（フォロワーの一覧・数）", got)
		}
		if got := strings.Join(cols("PRAGMA index_info(follows_follower_created)", 2), ","); got != "follower_id,created_at,followee_id" {
			t.Errorf("follows_follower_created の列 = %s、期待 follower_id,created_at,followee_id（フォロー中の一覧）", got)
		}
		// 外部キー：2 つの列とも users(id) ON DELETE CASCADE（PRAGMA foreign_key_list の列：from=3・table=2・on_delete=6）
		fk := map[string]string{}
		rs, err := db.Query("PRAGMA foreign_key_list(follows)")
		if err != nil {
			t.Fatal(err)
		}
		for rs.Next() {
			var id, seq int
			var table, from, to, onUpdate, onDelete, match string
			if err := rs.Scan(&id, &seq, &table, &from, &to, &onUpdate, &onDelete, &match); err != nil {
				t.Fatal(err)
			}
			fk[from] = table + "." + to + " " + onDelete
		}
		rs.Close()
		if fk["follower_id"] != "users.id CASCADE" || fk["followee_id"] != "users.id CASCADE" {
			t.Errorf("外部キー = %v、期待 follower_id・followee_id とも users.id CASCADE", fk)
		}
		var ddl string
		if err := db.QueryRow("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'follows'").Scan(&ddl); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(ddl, "CHECK") || !strings.Contains(ddl, "PRIMARY KEY") {
			t.Errorf("follows の作りに CHECK・PRIMARY KEY がない: %s", ddl)
		}
		if got := strings.Join(cols("PRAGMA table_info(follows)", 1), ","); got != "follower_id,followee_id,created_at" {
			t.Errorf("follows の列 = %s、期待 follower_id,followee_id,created_at", got)
		}
		if strings.Contains(ddl, "AUTOINCREMENT") {
			t.Errorf("follows が AUTOINCREMENT（番号を持たない表）: %s", ddl)
		}
	})
	t.Run("失敗したら残らない", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path, `CREATE TABLE follows_follower_created (x INTEGER)`) // follows の索引と同じ名前の表
		if s, err := OpenStore(fileDSN(path)); err == nil {
			s.Close()
			t.Fatal("失敗するはずの移行が成功した（follows の索引と同じ名前の表があるのに）")
		}
		db, err := sql.Open("sqlite", fileDSN(path))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		for _, n := range []string{"follows", "favorites", "comments", "comment_keys"} {
			if has(t, db, "table", n) != 0 {
				t.Errorf("失敗したのに表 %s が残った（全部の表・索引は 1 つのトランザクション）", n)
			}
		}
	})
	t.Run("script の表の一覧", func(t *testing.T) {
		for _, script := range []string{"restore.sh", "backup.sh"} {
			b, err := os.ReadFile(filepath.Join("..", "scripts", script))
			if err != nil {
				t.Fatal(err)
			}
			later, ok := shellArray(string(b), "ADDED_LATER_TABLES")
			if !ok || !contains(later, "follows") {
				t.Errorf("%s の ADDED_LATER_TABLES に follows がない（%v）", script, later)
			}
			if script == "restore.sh" {
				seq, ok := shellArray(strings.ReplaceAll(string(b), "\r", ""), "SEQ_TABLES")
				if !ok {
					t.Fatalf("restore.sh に SEQ_TABLES がない")
				}
				if contains(seq, "follows") {
					t.Errorf("follows が SEQ_TABLES にある（番号を持たない表なので、番号を進める表に入れない）")
				}
			}
		}
	})
}

// ---------------------------------------------------------------------------
// FL19：一括テストの表・道の名前
// ---------------------------------------------------------------------------

// FL19：壊れた入力の一括テストの bsRoutes に 4 つの道（5 行）がある。routeOf（アクセスログの道の名前）に足してある。
// （ソースとの突き合わせは broken_inputs_sweep_test.go の TestBrokenSweep_RoutesMatchSource。nonRouteLiterals もそこ）
func TestFollow_FL19_SweepTableAndRouteNames(t *testing.T) {
	want := map[string]bool{
		"PUT /api/users/{id}/follow": false, "DELETE /api/users/{id}/follow": false,
		"GET /api/users/{id}": false, "GET /api/users/{id}/followers": false, "GET /api/users/{id}/following": false,
	}
	n := 0
	for _, r := range bsRoutes {
		if strings.HasPrefix(r.tmpl, "/api/users/") {
			n++
			want[r.method+" "+r.tmpl] = true
		}
	}
	for k, found := range want {
		if !found {
			t.Errorf("bsRoutes に「%s」がない（壊れた入力の一括テストに足す）", k)
		}
	}
	if n != 5 {
		t.Errorf("bsRoutes の /api/users/ の行 = %d、期待 5", n)
	}
	for path, wantRoute := range map[string]string{
		"/api/users/5":           "/api/users/{id}",
		"/api/users/5/follow":    "/api/users/{id}/follow",
		"/api/users/5/followers": "/api/users/{id}/followers",
		"/api/users/5/following": "/api/users/{id}/following",
		"/api/users/abc":         routeUnmatch,
		"/api/users/0/follow":    routeUnmatch,
		"/api/users/abc/follow":  routeUnmatch,
		"/api/users/5/":          routeUnmatch,
		"/api/users/5/x":         routeUnmatch,
		"/api/users/5/follow/":   routeUnmatch,
		"/api/users/5/Follow":    routeUnmatch,
		"/api/users/5/follows":   routeUnmatch,
		"/api/users":             routeUnmatch,
		"/api/users/":            routeUnmatch,
	} {
		if got := routeOf(path); got != wantRoute {
			t.Errorf("routeOf(%q) = %q、期待 %q", path, got, wantRoute)
		}
	}
}

// ---------------------------------------------------------------------------
// FL20：速さ
// ---------------------------------------------------------------------------

// FL20：利用者 1 万人・follows 10 万行（1 人が 10 人ずつフォロー・ある人は 5 千人にフォローされる・A は 400 人をフォロー）で、
// ユーザーを読む・人の一覧（1 ページ目・続き）・付ける・外す。どれも 1 回 100 ms の目安の中（5 回のうち最も速い 1 回で測る）で、
// 計画に follows の全部読む形（SCAN）がない（統計 ANALYZE はとらない。本番と同じ）。測った数は設計書の 7 節に書く（実装のあと）。
// -short では人数を 10 分の 1 にして流す（飛ばさない）
func TestFollow_FL20_SpeedAndPlans(t *testing.T) {
	rv, plans, mu := newPlanEnvMatching(t, "follows")
	e := &flEnv{testEnv: rv.testEnv, a: rv.a, b: rv.b, c: rv.o}
	noRates(t)
	e.sanityFirst(t)
	n, heavy := 10000, 5000
	if testing.Short() {
		n, heavy = 1000, 500
	}
	users := newUsersOn(t, e.testEnv, n)
	first := users[0]
	const at = "2026-11-01T00:00:00Z"
	// 1 人が次の 10 人をフォロー（輪）
	e.exec(t, `WITH RECURSIVE s(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
		INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at)
		SELECT ? + (i / 10), ? + (((i / 10) + (i % 10) + 1) % ?), ? FROM s`, n*10-1, first, first, n, at)
	// first は、さらに heavy 人にフォローされる
	e.exec(t, "INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) SELECT id, ?, ? FROM users WHERE id > ? AND id <= ?",
		first, at, first+11, first+int64(heavy)+11)
	seedRange(t, e.testEnv, e.a.id, users[:400], at)
	if rows := e.followsTotal(t); rows < n*10 {
		t.Fatalf("（準備の失敗）follows が %d 行", rows)
	}
	fresh := users[n-1] // A がまだフォローしていない人（400 人の外）

	measure := func(name string, do func() *httptest.ResponseRecorder, wantStatus int) {
		t.Helper()
		best := time.Hour
		for i := 0; i < 5; i++ {
			mu.Lock()
			*plans = nil
			mu.Unlock()
			start := time.Now()
			rec := do()
			d := time.Since(start)
			if rec.Code != wantStatus {
				t.Fatalf("%s：状態 %d、期待 %d（%s）", name, rec.Code, wantStatus, rec.Body.String())
			}
			if d < best {
				best = d
			}
			mu.Lock()
			got := append([]string{}, *plans...)
			mu.Unlock()
			// 計画を取る道具（planDriver）は、問い合わせ（Query）の計画だけを取る。「外す」は follows を DELETE 文（Exec）だけで使い、
			// 主キー (follower_id, followee_id) で 1 行を消すので、計画が取れないのが正しい（全部読む形かは、速さの目安で見る）
			if len(got) == 0 && name != "外す" {
				t.Fatalf("%s：follows を使う SQL の計画が 1 つも取れていない", name)
			}
			for _, p := range got {
				for _, line := range strings.Split(p, " / ") {
					if planHasFullScan(line) {
						t.Errorf("%s：表を全部読む計画（%s）: %s", name, line, p)
					}
				}
			}
		}
		if best > 100*time.Millisecond {
			t.Errorf("%s：最も速い 1 回が %v（100 ms の目安を超えた）", name, best)
		}
		t.Logf("%s：最も速い 1 回 %v", name, best)
	}
	measure("ユーザーを読む（5 千人にフォローされる人）", func() *httptest.ResponseRecorder { return e.user(e.a.access, first) }, 200)
	measure("followers 1 ページ目", func() *httptest.ResponseRecorder { return e.people("followers", e.a.access, first, "") }, 200)
	measure("followers の続き", func() *httptest.ResponseRecorder {
		return e.people("followers", e.a.access, first, "before="+fmt.Sprintf("%d-%d", time.Date(2026, 11, 1, 0, 0, 1, 0, time.UTC).Unix(), first+int64(heavy)))
	}, 200)
	measure("following 1 ページ目（400 人）", func() *httptest.ResponseRecorder { return e.people("following", e.a.access, e.a.id, "") }, 200)
	measure("付ける", func() *httptest.ResponseRecorder {
		e.exec(t, "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", e.a.id, fresh)
		return e.follow("PUT", e.a.access, fresh)
	}, 204)
	measure("外す", func() *httptest.ResponseRecorder { return e.follow("DELETE", e.a.access, fresh) }, 204)
}

// followsTotalOrZero は、follows の行の数。表がまだ無いときは 0（要求の前の「前の数」を取るだけに使う。
// 表がなければ、要求の返事が期待とちがうところで先に落ちる。返事が合っても、要求のあとの数え方（followsTotal）が「表がない」と言って落ちる）
func (e *flEnv) followsTotalOrZero(t *testing.T) int {
	t.Helper()
	if e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'follows'") == 0 {
		return 0
	}
	return e.followsTotal(t)
}

// sanityFirst は、SQL で行を足す準備に入る前に、道が動いていることを HTTP で確かめる（人の一覧が 200 で空・A が C を付けて外す）。
// 表 follows がまだ無いときに、準備の「表がない」ではなく、道がない（404）ことで落ちるように、先に流す
func (e *flEnv) sanityFirst(t *testing.T) {
	t.Helper()
	items, next := tipListOf(t, e.people("followers", "", e.b.id, ""))
	if len(items) != 0 || next != nil {
		t.Fatalf("（前提の確かめ）まだ誰もフォローしていないのに followers が %v・next %v", items, next)
	}
	flNoBody(t, e.follow("PUT", e.a.access, e.c.id))
	flNoBody(t, e.follow("DELETE", e.a.access, e.c.id))
}
