package main

// 届いたことを 1 つのレシピに絞る GET /api/me/received?recipe={id}（レシピの詳細の「届いたこと」に使う。2026-11-22 にユーザーが M1 で A に決定）。
// 場面は docs/scenarios-stage3.md の 2.3 節 RC8〜RC10。決まりの本体は docs/api-design-stage3.md の 4 節「届いたこと」の箇条。
// 返す形は ?recipe なしと同じ {items}（そのレシピだけ・新しい順・50 件まで）。

import (
	"fmt"
	"net/http/httptest"
	"testing"
	"time"
)

func (e *ckEnv) receivedOf(token, query string) *httptest.ResponseRecorder {
	return e.call("GET", "/api/me/received"+query, nil, token)
}

// RC8：自分のレシピ 2 つ（R・R2）に good。?recipe=R は R の分だけ、新しい順。?recipe なしは両方。
// 50 件まで（R に 52 件あっても 50 件。R2 の分に押し出されない）
func TestReceived_RC8_FilterByRecipe(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	title := validRecipe()["title"].(string)
	at1, c1 := e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	atX, cX := e.cookAtID(t, b.access, r2, map[string]any{"result": "good"}, time.Minute)
	at2, c2 := e.cookAtID(t, b.access, e.r, map[string]any{"result": "good"}, time.Minute)
	// 失敗・自分の記録は出ない
	e.cookAtID(t, a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"heat"}}, time.Minute)
	e.cookAtID(t, e.o.access, e.r, map[string]any{"result": "good"}, time.Minute)

	got := receivedItems(t, e.receivedOf(e.o.access, fmt.Sprintf("?recipe=%d", e.r)))
	if len(got) != 2 {
		t.Fatalf("?recipe=R の届いたこと = %d 件、期待 2: %v", len(got), got)
	}
	assertReceivedRow(t, 0, got[0], recvWant{c2, e.r, title, b.id, "ユーザー3", at2})
	assertReceivedRow(t, 1, got[1], recvWant{c1, e.r, title, a.id, "ユーザー2", at1})
	got = receivedItems(t, e.receivedOf(e.o.access, fmt.Sprintf("?recipe=%d", r2)))
	if len(got) != 1 {
		t.Fatalf("?recipe=R2 の届いたこと = %d 件、期待 1", len(got))
	}
	assertReceivedRow(t, 0, got[0], recvWant{cX, r2, title, b.id, "ユーザー3", atX})
	// 「ある」の対：?recipe なしは両方のレシピの分
	if all := receivedItems(t, e.received(e.o.access)); len(all) != 3 {
		t.Errorf("?recipe なしの届いたこと = %d 件、期待 3", len(all))
	}
	// 2 つ付いたら最初の値（queryValue の決まり）
	if got := receivedItems(t, e.receivedOf(e.o.access, fmt.Sprintf("?recipe=%d&recipe=%d", r2, e.r))); len(got) != 1 || asInt(got[0]["recipeId"]) != r2 {
		t.Errorf("recipe が 2 つ：最初の値（R2）の分だけのはず: %v", got)
	}
	// ほかの名前の値は無視する
	if got := receivedItems(t, e.receivedOf(e.o.access, fmt.Sprintf("?x=1&recipe=%d", r2))); len(got) != 1 {
		t.Errorf("知らない名前が付くと絞り込みが変わった: %v", got)
	}
	// 50 件まで：R に 52 件。R2 の新しい記録があっても、R の新しい 50 件
	for i := 0; i < 50; i++ {
		e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Second)
	}
	e.cookAtID(t, b.access, r2, map[string]any{"result": "good"}, time.Second)
	got = receivedItems(t, e.receivedOf(e.o.access, fmt.Sprintf("?recipe=%d", e.r)))
	if len(got) != 50 {
		t.Fatalf("?recipe=R が %d 件、期待 50", len(got))
	}
	for i, it := range got {
		if asInt(it["recipeId"]) != e.r {
			t.Errorf("%d 件目がほかのレシピ: %v", i+1, it)
		}
		if i > 0 && asInt(it["cookId"]) >= asInt(got[i-1]["cookId"]) {
			t.Errorf("%d 件目が新しい順でない", i+1)
		}
	}
	for _, it := range got {
		if asInt(it["cookId"]) == c1 {
			t.Errorf("いちばん古い R の記録 %d が 50 件に入った（新しい 50 件のはず）", c1)
		}
	}
}

// RC9：recipe の値の形がちがう → 400 fields.recipe。URL として読めない → 400（fields なし。queryValue の決まり）。札がなければ 401（形の確かめより先）
func TestReceived_RC9_BadRecipeValue(t *testing.T) {
	e := newCkEnv(t)
	for _, bad := range []string{"", "abc", "0", "-1", "+1", "1.5", "1e3", "99999999999999999999", "%201", "1%20", "0x1", "%EF%BC%91", "1-2", "new&recipe=1"} {
		rec := e.receivedOf(e.o.access, "?recipe="+bad)
		assertFieldErr(t, rec, "recipe", "")
	}
	for _, bad := range []string{"%", "%zz", "%00", "%FF", "%ED%A0%80", "%C0%AF"} {
		assertErr(t, e.receivedOf(e.o.access, "?recipe="+bad), 400, "invalid")
	}
	assertErr(t, e.receivedOf("", "?recipe=abc"), 401, "unauthorized")
	assertErr(t, e.receivedOf("garbage", fmt.Sprintf("?recipe=%d", e.r)), 401, "unauthorized")
	// 「ある」の対：正しい形は 200
	if rec := e.receivedOf(e.o.access, fmt.Sprintf("?recipe=%d", e.r)); rec.Code != 200 {
		t.Errorf("正しい recipe が %d", rec.Code)
	}
}

// RC10：自分のレシピでない・ない・消えたレシピは 200 で {items: []}（あるかを教えない。404 にしない）。
// 「ある」の対：同じ記録は、レシピの作者が絞ると出る
func TestReceived_RC10_NotMineIsEmpty(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	rB := asInt(e.mustRecipe(t, b.access, validRecipe())["id"])
	e.cookAtID(t, a.access, rB, map[string]any{"result": "good"}, time.Minute)
	gone := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	e.cookAtID(t, a.access, gone, map[string]any{"result": "good"}, time.Minute)
	assertStatus(t, e.deleteRecipe(e.o.access, gone), 204)
	for name, q := range map[string]string{
		"ほかの人のレシピ": fmt.Sprintf("?recipe=%d", rB),
		"ないレシピ":    "?recipe=999999",
		"消えたレシピ":   fmt.Sprintf("?recipe=%d", gone),
	} {
		rec := e.receivedOf(e.o.access, q)
		if items := receivedItems(t, rec); len(items) != 0 {
			t.Errorf("%s：%v、期待 []", name, items)
		}
	}
	// ほかの人（B）が O のレシピで絞っても空（O のレシピの記録を B に見せない）
	if items := receivedItems(t, e.receivedOf(b.access, fmt.Sprintf("?recipe=%d", e.r))); len(items) != 0 {
		t.Errorf("B が O のレシピで絞った：%v、期待 []", items)
	}
	// 「ある」の対
	if items := receivedItems(t, e.receivedOf(e.o.access, fmt.Sprintf("?recipe=%d", e.r))); len(items) != 1 {
		t.Errorf("O が自分のレシピで絞った：%d 件、期待 1", len(items))
	}
	if items := receivedItems(t, e.receivedOf(b.access, fmt.Sprintf("?recipe=%d", rB))); len(items) != 1 {
		t.Errorf("B が自分のレシピで絞った：%d 件、期待 1", len(items))
	}
}
