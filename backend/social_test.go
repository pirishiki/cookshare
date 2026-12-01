package main

// 3-4（お気に入り・コメント）の場面のうち、全マスの表（social_matrix_test.go）に入らないもの：
// docs/scenarios-stage3.md の 4 節の CM6〜CM15・FV1・FV5・FV6。決まりの本体は docs/api-design-stage3.md の 6・8・9 節。

import (
	"database/sql"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func (s *soWorld) list(t *testing.T, token string, recipe int64, query string) (items []map[string]any, next any) {
	t.Helper()
	return tipListOf(t, s.call("GET", fmt.Sprintf("/api/recipes/%d/comments%s", recipe, query), nil, token))
}

func (s *soWorld) text(body string) map[string]any { return map[string]any{"body": body} }

// newSoHookWorld は、トランザクションの前の差しこみ口を使える soWorld
func newSoHookWorld(t *testing.T) (*soWorld, *App) {
	t.Helper()
	e, app := newCkHookEnv(t)
	noRates(t)
	swapVar(t, &maxCommentsPerHour, 1<<30)
	return &soWorld{ckEnv: e, w: e.signup(t, 2), x: e.signup(t, 3)}, app
}

func (s *soWorld) rows(t *testing.T) string {
	t.Helper()
	return fmt.Sprintf("コメント %d・番号札 %d・write_log %d",
		s.count(t, "SELECT COUNT(*) FROM comments"), s.count(t, "SELECT COUNT(*) FROM comment_keys"),
		s.count(t, "SELECT COUNT(*) FROM write_log WHERE kind = 'comment'"))
}

// CM6：25 件の読み進めは 20 件＋5 件・新しい順。ほかのレシピのコメントは混ざらない
func TestSocial_CM6_Paging(t *testing.T) {
	s := newSoWorld(t)
	other := s.newRecipe(t)
	var ids []int64
	for i := 0; i < 25; i++ {
		ids = append(ids, s.mustComment(t, s.w.access, s.r, nextKey()))
		s.mustComment(t, s.w.access, other, nextKey())
	}
	first, next := s.list(t, "", s.r, "")
	if len(first) != 20 || asInt(next) != ids[5] {
		t.Fatalf("1 ページ目 = %d 件・next %v、期待 20 件・next %d", len(first), next, ids[5])
	}
	second, next2 := s.list(t, "", s.r, fmt.Sprintf("?before=%d", asInt(next)))
	if len(second) != 5 || next2 != nil {
		t.Fatalf("2 ページ目 = %d 件・next %v、期待 5 件・null", len(second), next2)
	}
	for i, it := range append(first, second...) {
		if want := ids[24-i]; asInt(it["id"]) != want {
			t.Fatalf("%d 番目の id = %v、期待 %d（新しい順）", i+1, it["id"], want)
		}
	}
	// ちょうど 20 件で終わるときは next は null
	s.exec(t, "DELETE FROM comments WHERE id IN (?, ?, ?, ?, ?)", ids[0], ids[1], ids[2], ids[3], ids[4])
	if items, n := s.list(t, "", s.r, ""); len(items) != 20 || n != nil {
		t.Errorf("ちょうど 20 件：%d 件・next %v", len(items), n)
	}
	// コメントのないレシピは [] と null
	if items, n := s.list(t, "", s.newRecipe(t), ""); len(items) != 0 || n != nil {
		t.Errorf("0 件：items %v・next %v", items, n)
	}
	rec := s.call("GET", fmt.Sprintf("/api/recipes/%d/comments", s.newRecipe(t)), nil, "")
	if !strings.Contains(rec.Body.String(), `"items":[]`) {
		t.Errorf("0 件の items が [] でない：%s", rec.Body.String())
	}
}

// CM7：同じ番号札の 2 本が重なる。1 本目を保存のトランザクションの前で止め、2 本目が番号札の鍵で待ちに入った合図のあとで 1 本目を進める
// → コメントは 1 件・1 本目は 201・2 本目は 200 で同じコメント
func TestSocial_CM7_ConcurrentSameKey(t *testing.T) {
	s, app := newSoHookWorld(t)
	reached, waiting, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var hookOnce, waitOnce sync.Once
	app.beforeTxHook = func(op string) {
		if op == "comment" {
			hookOnce.Do(func() { close(reached); <-release })
		}
	}
	app.idemWaitHook = func() { waitOnce.Do(func() { close(waiting) }) }
	key := nextKey()
	recs := make([]*httptest.ResponseRecorder, 2)
	done := []chan struct{}{make(chan struct{}), make(chan struct{})}
	send := func(i int) {
		defer close(done[i])
		recs[i] = s.comment(s.w.access, s.r, s.text("同時"), key)
	}
	// 合図が来ないまま止まらないように、待ちには時間の上限を付ける（来なければ失敗にする）
	await := func(ch chan struct{}, what string) {
		t.Helper()
		select {
		case <-ch:
		case <-time.After(10 * time.Second):
			t.Fatalf("合図が来ない：%s", what)
		}
	}
	go send(0)
	await(reached, "1 本目が保存の前に来る")
	go send(1)
	await(waiting, "2 本目が番号札の鍵で待つ")
	close(release)
	await(done[0], "1 本目の返事")
	await(done[1], "2 本目の返事")
	if recs[0].Code != 201 || recs[1].Code != 200 {
		t.Fatalf("状態 = %d・%d、期待 201・200（%s / %s）", recs[0].Code, recs[1].Code, recs[0].Body.String(), recs[1].Body.String())
	}
	if a, b := okMap(t, recs[0], 201)["id"], okMap(t, recs[1], 200)["id"]; a != b {
		t.Errorf("2 本の返事の id がちがう：%v と %v", a, b)
	}
	if got, want := s.rows(t), "コメント 1・番号札 1・write_log 1"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
}

// CM5・CM8：999 件のレシピに 2 人が同時 → 1 本が 201・もう 1 本が 429。1,000 件を超えない
func TestSocial_CM8_ConcurrentAtCap(t *testing.T) {
	s, app := newSoHookWorld(t)
	if maxCommentsPerRecipe != 1000 {
		t.Fatalf("レシピのコメントの上限 = %d、期待 1000", maxCommentsPerRecipe)
	}
	s.exec(t, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 999)
		INSERT INTO comments (recipe_id, user_id, body, created_at) SELECT ?, ?, 'c' || i, ? FROM n`, s.r, s.o.id, formatTS(s.clock.Now()))
	var arrived sync.WaitGroup
	arrived.Add(2)
	app.beforeTxHook = func(op string) {
		if op == "comment" {
			arrived.Done()
			both := make(chan struct{})
			go func() { arrived.Wait(); close(both) }()
			select {
			case <-both:
			case <-time.After(10 * time.Second): // 2 本そろわなければ、固まらずに先へ進む（下の確かめが落ちる）
				t.Error("2 本が保存の前にそろわない")
			}
		}
	}
	tokens := []string{s.w.access, s.x.access}
	recs := make([]*httptest.ResponseRecorder, 2)
	var wg sync.WaitGroup
	for i := range recs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			recs[i] = s.comment(tokens[i], s.r, s.text("最後の 1 件"), "")
		}(i)
	}
	wg.Wait()
	ng := recs[0]
	if ng.Code == 201 {
		ng = recs[1]
	}
	if recs[0].Code+recs[1].Code != 201+429 {
		t.Fatalf("状態 = %d・%d、期待 201 と 429", recs[0].Code, recs[1].Code)
	}
	assertLimit(t, ng, "collection_limit", textCommentLimit, retryNone)
	if n := s.count(t, "SELECT COUNT(*) FROM comments WHERE recipe_id = ?", s.r); n != 1000 {
		t.Errorf("コメント = %d 件、期待 1000", n)
	}
}

// CM9：保存の直前にレシピが削除された → 404。何も残らない（外部キーの失敗を 500 にしない）
func TestSocial_CM9_RecipeDeletedBeforeSave(t *testing.T) {
	s, app := newSoHookWorld(t)
	fired := false
	var once sync.Once
	app.beforeTxHook = func(op string) {
		if op == "comment" {
			once.Do(func() { fired = true; assertStatus(t, s.deleteRecipe(s.o.access, s.r), 204) })
		}
	}
	rec := s.comment(s.w.access, s.r, s.text("間に合わない"), nextKey())
	if !fired {
		t.Fatal(`書く道が runBeforeTxHook("comment") を呼んでいない`)
	}
	assertErr(t, rec, 404, "not_found")
	if d := decodeMap(t, rec)["detail"]; d != textCommentGone {
		t.Errorf("detail = %v、期待 %s", d, textCommentGone)
	}
	if got, want := s.rows(t), "コメント 0・番号札 0・write_log 0"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
}

// CM10：保存の最後の書き込み（write_log）が失敗 → 500。コメントも番号札も残らない。直ったあと同じ番号札で 201
func TestSocial_CM10_AtomicOnFailure(t *testing.T) {
	s := newSoWorld(t)
	s.exec(t, "CREATE TRIGGER fail_write_log BEFORE INSERT ON write_log BEGIN SELECT RAISE(ABORT, 'テストの失敗'); END")
	key := nextKey()
	assertErr(t, s.comment(s.w.access, s.r, s.text("失敗する"), key), 500, "server_error")
	if got, want := s.rows(t), "コメント 0・番号札 0・write_log 0"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
	s.exec(t, "DROP TRIGGER fail_write_log")
	okMap(t, s.comment(s.w.access, s.r, s.text("直った"), key), 201)
	if got, want := s.rows(t), "コメント 1・番号札 1・write_log 1"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
}

// CM11：Cleanup は comment_keys を消さない。1 時間より古い write_log は消す。何日たっても同じ番号札は同じコメント・消したコメントは生き返らない
func TestSocial_CM11_CleanupKeepsKeys(t *testing.T) {
	s := newSoWorld(t)
	kept, gone := nextKey(), nextKey()
	id := s.mustComment(t, s.w.access, s.r, kept)
	del := s.mustComment(t, s.w.access, s.r, gone)
	assertStatus(t, s.call("DELETE", fmt.Sprintf("/api/comments/%d", del), nil, s.w.access), 204)
	later := s.clock.Now().Add(400 * 24 * time.Hour)
	for i := 0; i < 2; i++ {
		if err := s.store.Cleanup(later); err != nil {
			t.Fatal(err)
		}
	}
	if got, want := s.rows(t), "コメント 1・番号札 2・write_log 0"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
	// 400 日後の掃除で、期限切れのログインの札の行も消える（そのログインから作ったアクセストークンは 401。4-1 の見直しの F5）ので、
	// ログインし直してから、同じ番号札を送る
	w := s.loginSession(t, s.w)
	if got := asInt(okMap(t, s.comment(w.access, s.r, s.text("ちがう本文"), kept), 200)["id"]); got != id {
		t.Errorf("同じ番号札の id = %d、期待 %d", got, id)
	}
	assertErr(t, s.comment(w.access, s.r, s.text("ちがう本文"), gone), 404, "not_found")
}

// CM12：前後の空白は取る・途中の改行は保つ・500 字ちょうど（絵文字も 1 字）は通る・501 字は 400・本文の形ごとの文言
func TestSocial_CM12_BodyRules(t *testing.T) {
	s := newSoWorld(t)
	got := okMap(t, s.comment(s.w.access, s.r, s.text(" 　一行目\n二行目\n "), nextKey()), 201)["body"]
	if got != "一行目\n二行目" {
		t.Errorf("body = %q", got)
	}
	long := strings.Repeat("🍳", 500)
	if b := okMap(t, s.comment(s.w.access, s.r, s.text(long), nextKey()), 201)["body"]; b != long {
		t.Errorf("500 字ちょうどが変わった")
	}
	for name, c := range map[string]struct {
		body any
		msg  string
	}{
		"501 字":   {s.text(long + "あ"), textCommentLong},
		"キーがない":   {map[string]any{}, textCommentEmpty},
		"null":    {`{"body":null}`, textCommentEmpty},
		"空":       {s.text(""), textCommentEmpty},
		"見えない字だけ": {s.text(string(rune(0x200B)) + string(rune(0x3164))), textCommentEmpty},
		"数":       {`{"body":1}`, textCommentShape},
		"配列":      {`{"body":["a"]}`, textCommentShape},
		"U+0000":  {`{"body":"a\u0000b"}`, textBadChars},
	} {
		t.Run(name, func(t *testing.T) {
			before := s.rows(t)
			key := nextKey()
			rec := s.comment(s.w.access, s.r, c.body, key)
			if rec.Code == 400 && decodeMap(t, rec)["fields"] == nil {
				// 本文全体が読めない形（今までの道と同じ判定）の場合は、fields がない
				t.Fatalf("fields がない：%s", rec.Body.String())
			}
			assertFieldErr(t, rec, "body", c.msg)
			if s.rows(t) != before {
				t.Errorf("400 なのに増えた")
			}
			okMap(t, s.comment(s.w.access, s.r, s.text("直した"), key), 201) // 400 の番号札は記録しない
		})
	}
}

// CM12 の続き：対でないサロゲートは、今までの道と同じく、本文全体が読めない扱い（400・fields なし）
func TestSocial_CM12_LoneSurrogate(t *testing.T) {
	s := newSoWorld(t)
	before := s.rows(t)
	rec := s.comment(s.w.access, s.r, `{"body":"a\ud800b"}`, nextKey())
	if f := assertErr(t, rec, 400, "invalid"); len(f) != 0 || decodeMap(t, rec)["detail"] != msgReadFail {
		t.Errorf("返事 = %s", rec.Body.String())
	}
	if s.rows(t) != before {
		t.Errorf("400 なのに増えた")
	}
}

// CM13：時計が戻ってから書いても、あとから書いたものが先頭（番号の順）
func TestSocial_CM13_ClockGoesBack(t *testing.T) {
	s := newSoWorld(t)
	first := s.mustComment(t, s.w.access, s.r, nextKey())
	s.clock.Advance(-24 * time.Hour)
	second := s.mustComment(t, s.w.access, s.r, nextKey())
	items, _ := s.list(t, "", s.r, "")
	if len(items) != 2 || asInt(items[0]["id"]) != second || asInt(items[1]["id"]) != first {
		t.Errorf("並び = %v、期待 [%d %d]", items, second, first)
	}
}

// CM14：1 時間に 30 件。消しても減らない。Retry-After はいちばん古い 1 件が外れるまで。cook とは別に数える
func TestSocial_CM14_WriteRate(t *testing.T) {
	s := newSoWorld(t)
	swapVar(t, &maxCommentsPerHour, 30)
	swapVar(t, &maxCooksPerHour, 1)
	okMap(t, s.cook(s.w.access, s.r, map[string]any{"result": "good"}, nextKey()), 201)
	for i := 0; i < 30; i++ {
		id := s.mustComment(t, s.w.access, s.r, nextKey())
		assertStatus(t, s.call("DELETE", fmt.Sprintf("/api/comments/%d", id), nil, s.w.access), 204)
		s.clock.Advance(time.Second) // 札の期限（15 分）が切れない長さで進める
	}
	assertLimit(t, s.comment(s.w.access, s.r, s.text("31 件目"), nextKey()), "write_rate", textCommentRate, 3600-30)
	okMap(t, s.comment(s.x.access, s.r, s.text("別の人"), nextKey()), 201)
	s.clock.Advance((3600 - 30) * time.Second) // いちばん古い 1 件が、ちょうど 1 時間前になる
	s.w = s.loginSession(t, s.w)               // 時計を 1 時間進めたので、札は取り直す
	okMap(t, s.comment(s.w.access, s.r, s.text("また書ける"), nextKey()), 201)
}

// CM1・CM15：1 件の形は 5 つだけ。201 の本文は一覧の 1 行と同じ。表示名は今の値
func TestSocial_CM15_ItemShape(t *testing.T) {
	s := newSoWorld(t)
	created := okMap(t, s.comment(s.w.access, s.r, s.text("形の確かめ"), nextKey()), 201)
	items, _ := s.list(t, s.w.access, s.r, "")
	if len(items) != 1 || string(mustJSON(created)) != string(mustJSON(items[0])) {
		t.Fatalf("201 の本文と一覧の 1 行がちがう：%s と %s", mustJSON(created), mustJSON(items))
	}
	if got, want := soKeys(created), "author,body,createdAt,id,mine"; got != want {
		t.Errorf("キー = %s、期待 %s", got, want)
	}
	author, _ := created["author"].(map[string]any)
	if got, want := soKeys(author), "displayName,id"; got != want {
		t.Errorf("author のキー = %s、期待 %s", got, want)
	}
	if asInt(author["id"]) != s.w.id || created["mine"] != true {
		t.Errorf("author.id %v・mine %v", author["id"], created["mine"])
	}
	assertISOUTC(t, created["createdAt"], "createdAt")
	s.exec(t, "UPDATE users SET display_name = '新しい名前' WHERE id = ?", s.w.id)
	items, _ = s.list(t, "", s.r, "")
	if got := dig(items[0], "author", "displayName"); got != "新しい名前" {
		t.Errorf("表示名 = %v、期待 今の値", got)
	}
}

func soKeys(m map[string]any) string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

// コメントの道の形：メソッドちがいは 405（Allow）。番号として読めない id はメソッドによらず 404。ほかの下の道は 404
func TestSocial_Routes(t *testing.T) {
	s := newSoWorld(t)
	for _, c := range []struct {
		method, path string
		status       int
		allow        string
	}{
		{"PUT", fmt.Sprintf("/api/recipes/%d/comments", s.r), 405, "GET, POST"},
		{"DELETE", fmt.Sprintf("/api/recipes/%d/comments", s.r), 405, "GET, POST"},
		{"GET", "/api/comments/1", 405, "DELETE"},
		{"PUT", "/api/comments/1", 405, "DELETE"},
		{"PUT", "/api/recipes/abc/comments", 404, ""},
		{"GET", "/api/comments/abc", 404, ""},
		{"DELETE", "/api/comments", 404, ""},
		{"DELETE", "/api/comments/1/extra", 404, ""},
		{"GET", fmt.Sprintf("/api/recipes/%d/comments/1", s.r), 404, ""},
		{"GET", fmt.Sprintf("/api/recipes/%d/favorite", s.r), 405, "PUT, DELETE"},
		{"GET", "/api/recipes/abc/favorite", 404, ""},
		{"POST", "/api/me/favorites", 405, "GET"},
	} {
		rec := s.call(c.method, c.path, nil, s.w.access)
		code := "not_found"
		if c.status == 405 {
			code = "method_not_allowed"
		}
		assertErr(t, rec, c.status, code)
		if got := rec.Header().Get("Allow"); got != c.allow {
			t.Errorf("%s %s の Allow = %q、期待 %q", c.method, c.path, got, c.allow)
		}
	}
}

// FV1・FV5：詳細の favorites は誰にでも・favoritedByMe はログイン中だけ。同時の 2 本の PUT は 1 行
func TestSocial_FV1_FV5_Detail(t *testing.T) {
	s := newSoWorld(t)
	check := func(token string, count int64, mine any) {
		t.Helper()
		m := okMap(t, s.call("GET", fmt.Sprintf("/api/recipes/%d", s.r), nil, token), 200)
		if asInt(m["favorites"]) != count {
			t.Errorf("favorites = %v、期待 %d", m["favorites"], count)
		}
		got, has := m["favoritedByMe"]
		if mine == nil && has {
			t.Errorf("ログインなしなのに favoritedByMe がある")
		}
		if mine != nil && got != mine {
			t.Errorf("favoritedByMe = %v、期待 %v", got, mine)
		}
	}
	check("", 0, nil)
	check(s.w.access, 0, false)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if rec := s.call("PUT", fmt.Sprintf("/api/recipes/%d/favorite", s.r), nil, s.w.access); rec.Code != 204 {
				t.Errorf("同時の PUT = %d %s", rec.Code, rec.Body.String())
			}
		}()
	}
	wg.Wait()
	check("", 1, nil)
	check(s.w.access, 1, true)
	check(s.x.access, 1, false)
	assertStatus(t, s.call("PUT", fmt.Sprintf("/api/recipes/%d/favorite", s.r), nil, s.x.access), 204)
	check(s.x.access, 2, true)
	assertStatus(t, s.call("DELETE", fmt.Sprintf("/api/recipes/%d/favorite", s.r), nil, s.w.access), 204)
	check(s.w.access, 1, false)
}

// FV6：レシピの一覧と、定番・作りたい・お気に入りの一覧のカードに favorites（そのつど数える）。favoritedByMe はない
func TestSocial_FV6_Cards(t *testing.T) {
	s := newSoWorld(t)
	second := s.newRecipe(t)
	for _, u := range []session{s.w, s.x} {
		assertStatus(t, s.call("PUT", fmt.Sprintf("/api/recipes/%d/favorite", s.r), nil, u.access), 204)
	}
	for _, m := range []string{"staple", "want"} {
		for _, id := range []int64{s.r, second} {
			assertStatus(t, s.call("PUT", fmt.Sprintf("/api/recipes/%d/%s", id, m), nil, s.w.access), 204)
		}
	}
	want := map[int64]int64{s.r: 2, second: 0}
	for _, path := range []string{"/api/recipes", "/api/recipes?sort=updated", "/api/recipes?sort=arranged", "/api/me/staples", "/api/me/wants", "/api/me/favorites"} {
		m := okMap(t, s.call("GET", path, nil, s.w.access), 200)
		arr, _ := m["items"].([]any)
		wantLen := 2
		if path == "/api/me/favorites" {
			wantLen = 1
		}
		if len(arr) != wantLen {
			t.Fatalf("%s：%d 件、期待 %d", path, len(arr), wantLen)
		}
		for _, raw := range arr {
			it := raw.(map[string]any)
			got, has := it["favorites"]
			if !has || asInt(got) != want[asInt(it["id"])] {
				t.Errorf("%s：レシピ %v の favorites = %v、期待 %d", path, it["id"], got, want[asInt(it["id"])])
			}
			if _, has := it["favoritedByMe"]; has {
				t.Errorf("%s：一覧に favoritedByMe がある", path)
			}
		}
	}
}

// FV6 の速さ：カードの数の問い合わせ・コメントの一覧・レシピの削除の CASCADE が使う索引がある（表を全部読まない・並べ直さない）
func TestSocial_QueryPlans(t *testing.T) {
	s := newSoWorld(t)
	plan := func(query string, args ...any) string {
		t.Helper()
		rows, err := s.store.DB().Query("EXPLAIN QUERY PLAN "+query, args...)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var a, b, c int
			var d string
			if err := rows.Scan(&a, &b, &c, &d); err != nil {
				t.Fatal(err)
			}
			out = append(out, d)
		}
		return strings.Join(out, "\n")
	}
	card := plan("SELECT " + recipeCardColumns + " FROM recipes r JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT 21")
	if !strings.Contains(card, "favorites_recipe_id") {
		t.Errorf("お気に入りの数が索引を使っていない：\n%s", card)
	}
	list := plan(commentListQuery, 1, 100, 21)
	if !strings.Contains(list, "comments_recipe_id") || strings.Contains(list, "TEMP B-TREE") || strings.Contains(list, "SCAN c") {
		t.Errorf("コメントの一覧の計画：\n%s", list)
	}
	arranged := plan(arrangedListQuery, 0, 0, 0, 21)
	if !strings.Contains(arranged, "favorites_recipe_id") {
		t.Errorf("アレンジが多い順の、お気に入りの数が索引を使っていない：\n%s", arranged)
	}
	// レシピの削除の CASCADE が引く形（recipe_id で絞る）も、索引で引く
	for table, index := range map[string]string{"favorites": "favorites_recipe_id", "comments": "comments_recipe_id"} {
		if p := plan("DELETE FROM "+table+" WHERE recipe_id = ?", 1); !strings.Contains(p, index) {
			t.Errorf("%s を recipe_id で消す計画が %s を使っていない：\n%s", table, index, p)
		}
	}
	mine := plan(fmt.Sprintf(markedListQuery, "favorites"), 1, 0, "", 0, 21)
	if !strings.Contains(mine, "favorites_user_created") || strings.Contains(mine, "TEMP B-TREE") {
		t.Errorf("お気に入りの一覧の計画：\n%s", mine)
	}
}

// アクセスログの道の名前（番号は {id}）。読めない番号・ちがう下の道は routeUnmatch
func TestSocial_RouteOfNames(t *testing.T) {
	for path, want := range map[string]string{
		"/api/me/favorites":         "/api/me/favorites",
		"/api/recipes/5/favorite":   "/api/recipes/{id}/favorite",
		"/api/recipes/5/comments":   "/api/recipes/{id}/comments",
		"/api/comments/7":           "/api/comments/{id}",
		"/api/me/favorites/":        routeUnmatch,
		"/api/recipes/abc/favorite": routeUnmatch,
		"/api/recipes/5/favorites":  routeUnmatch,
		"/api/recipes/0/comments":   routeUnmatch,
		"/api/recipes/5/comments/1": routeUnmatch,
		"/api/comments/abc":         routeUnmatch,
		"/api/comments/7/x":         routeUnmatch,
		"/api/comments":             routeUnmatch,
	} {
		if got := routeOf(path); got != want {
			t.Errorf("routeOf(%q) = %q、期待 %q", path, got, want)
		}
	}
}

// FV8（GL8）：第 3 段階の表がない DB を開くと 3 つの表と索引が足される（2 回開いても同じ）。移行の最後で失敗したら 1 つも残らない
func TestSocial_FV8_Migration(t *testing.T) {
	tables := []string{"favorites", "comments", "comment_keys"}
	indexes := []string{"favorites_recipe_id", "favorites_user_created", "comments_recipe_id"}
	has := func(t *testing.T, db *sql.DB, kind, name string) int {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = ? AND name = ?", kind, name).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	t.Run("足される", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path)
		for round := 1; round <= 2; round++ {
			s, err := OpenStore(fileDSN(path))
			if err != nil {
				t.Fatal(err)
			}
			for _, n := range tables {
				if has(t, s.DB(), "table", n) != 1 {
					t.Errorf("%d 回目：表 %s がない", round, n)
				}
			}
			for _, n := range indexes {
				if has(t, s.DB(), "index", n) != 1 {
					t.Errorf("%d 回目：索引 %s がない", round, n)
				}
			}
			s.Close()
		}
	})
	t.Run("失敗したら残らない", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path, `CREATE TABLE write_log_user_kind_created (x INTEGER)`) // 移行の最後の索引と同じ名前の表
		if s, err := OpenStore(fileDSN(path)); err == nil {
			s.Close()
			t.Fatal("失敗するはずの移行が成功した")
		}
		db, err := sql.Open("sqlite", fileDSN(path))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		for _, n := range tables {
			if has(t, db, "table", n) != 0 {
				t.Errorf("失敗したのに表 %s が残った", n)
			}
		}
	})
}
