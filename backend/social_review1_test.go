package main

// 3-4 のレビュー 1 回目（2026-11-27）で、実装を壊しても通った所（推奨 1）と、足りなかった場面（推奨 2）

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// 1 レシピの上限は、そのレシピのコメントだけを数える（ほかのレシピのコメントは数えない）
func TestSocial_CapCountsOnlyThatRecipe(t *testing.T) {
	s := newSoWorld(t)
	swapVar(t, &maxCommentsPerRecipe, 3)
	other := s.newRecipe(t)
	for i := 0; i < 3; i++ {
		s.mustComment(t, s.w.access, other, nextKey())
	}
	s.mustComment(t, s.w.access, s.r, nextKey())
	s.mustComment(t, s.w.access, s.r, nextKey())
	s.mustComment(t, s.w.access, s.r, nextKey()) // 上限ちょうど − 1 のレシピには書ける
	assertLimit(t, s.comment(s.w.access, s.r, s.text("4 件目"), nextKey()), "collection_limit", textCommentLimit, retryNone)
}

// beforeNthRow は、n 回目の QueryRow の直前に do を呼ぶ queryer（問い合わせの間に別の人の削除が入る形を作る）
type beforeNthRow struct {
	queryer
	n, calls int
	do       func()
}

func (q *beforeNthRow) QueryRow(query string, args ...any) *sql.Row {
	q.calls++
	if q.calls == q.n {
		q.do()
	}
	return q.queryer.QueryRow(query, args...)
}

// 番号札の確認（トランザクションの外）で、レシピの番号を読んだあと・中身を読む前に消されても、500 でなく「消えた」扱い
func TestSocial_DoneCommentDeletedWhileChecking(t *testing.T) {
	s := newSoWorld(t)
	key := nextKey()
	id := s.mustComment(t, s.w.access, s.r, key)
	q := &beforeNthRow{queryer: s.store.db, n: 3, do: func() { s.exec(t, "DELETE FROM comments WHERE id = ?", id) }}
	out, done, err := findDoneComment(q, s.w.id, s.r, key)
	if q.calls != 3 {
		t.Fatalf("（準備の失敗）QueryRow は %d 回", q.calls)
	}
	if err != nil || !done || !out.gone {
		t.Fatalf("out %+v・done %v・err %v、期待 gone", out, done, err)
	}
}

// 保存のトランザクションの中でも、番号札を確かめる（番号札の鍵に頼らない二重の守り）
func TestSocial_InsertChecksKeyInTransaction(t *testing.T) {
	s, app := newSoHookWorld(t)
	key := nextKey()
	first, err := app.insertComment(s.w.id, key, s.r, "一")
	if err != nil || first.existing {
		t.Fatalf("1 回目：%+v・%v", first, err)
	}
	second, err := app.insertComment(s.w.id, key, s.r, "二")
	if err != nil || !second.existing || second.comment.ID != first.comment.ID {
		t.Fatalf("2 回目：%+v・%v", second, err)
	}
	if got, want := s.rows(t), "コメント 1・番号札 1・write_log 1"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
}

func soAwait(t *testing.T, ch chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(10 * time.Second):
		t.Fatalf("合図が来ない：%s", what)
	}
}

// 番号札の鍵を待っている間に相手が切断したら、何も保存しない
func TestSocial_DisconnectWhileWaitingForKey(t *testing.T) {
	s, app := newSoHookWorld(t)
	key := nextKey()
	slot := app.idemSlot(s.w.id, key)
	slot <- struct{}{} // 同じ番号札の 1 本目が処理中のつもり
	defer func() { <-slot }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	waited := false
	app.idemWaitHook = func() { waited = true; cancel() }
	r := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/recipes/%d/comments", s.r), strings.NewReader(`{"body":"切れる"}`)).WithContext(ctx)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+s.w.access)
	r.Header.Set("Idempotency-Key", key)
	done := make(chan struct{})
	go func() { defer close(done); s.h.ServeHTTP(httptest.NewRecorder(), r) }()
	soAwait(t, done, "切断のあと、処理が終わる")
	if !waited {
		t.Fatal("（準備の失敗）鍵の待ちに入っていない")
	}
	if got, want := s.rows(t), "コメント 0・番号札 0・write_log 0"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
}

// 同じ番号札を、別のレシピに同時に送る → 先の 1 本が 201・あとの 1 本は 409
func TestSocial_SameKeyTwoRecipesConcurrently(t *testing.T) {
	s, app := newSoHookWorld(t)
	other := s.newRecipe(t)
	reached, waiting, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var hookOnce, waitOnce sync.Once
	app.beforeTxHook = func(op string) {
		if op == "comment" {
			hookOnce.Do(func() { close(reached); <-release })
		}
	}
	app.idemWaitHook = func() { waitOnce.Do(func() { close(waiting) }) }
	key := nextKey()
	var first, second *httptest.ResponseRecorder
	done1, done2 := make(chan struct{}), make(chan struct{})
	go func() { defer close(done1); first = s.comment(s.w.access, s.r, s.text("先"), key) }()
	soAwait(t, reached, "1 本目が保存の前に来る")
	go func() { defer close(done2); second = s.comment(s.w.access, other, s.text("あと"), key) }()
	soAwait(t, waiting, "2 本目が番号札の鍵で待つ")
	close(release)
	soAwait(t, done1, "1 本目の返事")
	soAwait(t, done2, "2 本目の返事")
	assertStatus(t, first, 201)
	assertErr(t, second, 409, "conflict")
	if got, want := s.rows(t), "コメント 1・番号札 1・write_log 1"; got != want {
		t.Errorf("%s、期待 %s", got, want)
	}
}

// 一覧の before の形のまちがいは、どれもちょうど 400 fields.before
func TestSocial_CommentBeforeShapes(t *testing.T) {
	s := newSoWorld(t)
	for _, v := range []string{"", "0", "-1", "%2B5", "1.5", "9223372036854775808", "%201", "1%20", "%EF%BC%91"} {
		rec := s.call("GET", fmt.Sprintf("/api/recipes/%d/comments?before=%s", s.r, v), nil, "")
		if rec.Code != 400 {
			t.Errorf("before=%q：状態 %d、期待 400（%s）", v, rec.Code, rec.Body.String())
			continue
		}
		assertFieldErr(t, rec, "before", "続きの位置が正しくありません")
	}
}

// FV1：2 本の PUT が、両方とも「数えて入れる」トランザクションの前にそろってから進んでも、1 行で両方 204
func TestSocial_FV1_ConcurrentPutGated(t *testing.T) {
	s, app := newSoHookWorld(t)
	var arrived sync.WaitGroup
	arrived.Add(2)
	both := make(chan struct{})
	go func() { arrived.Wait(); close(both) }()
	var gated atomic.Int64
	app.beforeTxHook = func(op string) {
		if op == "favorite" {
			gated.Add(1)
			arrived.Done()
			select {
			case <-both:
			case <-time.After(10 * time.Second):
				t.Error("2 本がトランザクションの前にそろわない")
			}
		}
	}
	codes := make([]int, 2)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			codes[i] = s.call("PUT", fmt.Sprintf("/api/recipes/%d/favorite", s.r), nil, s.w.access).Code
		}(i)
	}
	wg.Wait()
	if got := gated.Load(); got != 2 { // 差しこみ口の名前が変わると、そろえないまま通ってしまう
		t.Fatalf("トランザクションの前の差しこみ口に来たのは %d 回、期待 2 回", got)
	}
	sort.Ints(codes)
	if fmt.Sprint(codes) != "[204 204]" {
		t.Fatalf("状態 = %v", codes)
	}
	if n := s.count(t, "SELECT COUNT(*) FROM favorites"); n != 1 {
		t.Errorf("行 = %d、期待 1", n)
	}
}
