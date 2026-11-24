package main

// 第 3 段階 3-3 の ①（サーバー）の「落ちるテスト」：リベンジ待ち（GET /api/me/revenge-waiting）と
// 「もう気にしない」（PUT／DELETE /api/cooks/{id}/dismiss）。
// 場面は docs/scenarios-stage3.md の 3.1 節 MR1〜MR4・MR8〜MR10・MR16〜MR19・MR23・MR24
// （定番・作りたいの分は mine_collections_test.go、表・ログ・速さ・文言は mine_misc_test.go）。
// 決まりの本体は docs/api-design-stage3.md の 5 節「リベンジ待ちの決まり」・8 節・9 節（細部はそこのとおり。ここに書き写さない）。
// 本番のコードは使わず、HTTP 越し（NewHandler）と SQL だけで確かめる（まだ無い Go の名前は 1 つも使わない）。
// 実装が作るもの：GET /api/me/revenge-waiting・PUT／DELETE /api/cooks/{id}/dismiss（列 cooks.dismissed_at は 2 節の表にすでにある）。
// 「状態を持つ」か：いいえ（理由は scenarios-stage3.md の 3.1 節の冒頭。付ける・外すは 1.2 節の 2 状態×2 操作で全部）。
// 「ない」を確かめる所には「ある」の対（同じ状態で正しい操作・外したあとの復帰）を付けている。

import (
	"fmt"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

func (e *rvEnv) mrWaiting(token, query string) *httptest.ResponseRecorder {
	return e.call("GET", "/api/me/revenge-waiting"+query, nil, token)
}

func (e *rvEnv) mrDismiss(token string, cook int64) *httptest.ResponseRecorder {
	return e.call("PUT", fmt.Sprintf("/api/cooks/%d/dismiss", cook), nil, token)
}

func (e *rvEnv) mrUndismiss(token string, cook int64) *httptest.ResponseRecorder {
	return e.call("DELETE", fmt.Sprintf("/api/cooks/%d/dismiss", cook), nil, token)
}

// mrDismissedAt は、記録の dismissed_at（外していなければ空の文字）
func (e *rvEnv) mrDismissedAt(t *testing.T, cook int64) string {
	t.Helper()
	return e.queryString(t, "SELECT coalesce(dismissed_at, '') FROM cooks WHERE id = ?", cook)
}

// mrWaitingCookIDs は、リベンジ待ちの 1 ページ目の cook.id を、返ってきた並びのまま返す
func (e *rvEnv) mrWaitingCookIDs(t *testing.T, token string) []int64 {
	t.Helper()
	var ids []int64
	for _, it := range storyItems(t, e.mrWaiting(token, "")) {
		ids = append(ids, asInt(dig(it, "cook", "id")))
	}
	return ids
}

// mrReasons は、reasons（配列）を並びによらない形（昇順）の文字の並びにする。配列でなければテストを止める
func mrReasons(t *testing.T, v any) []string {
	t.Helper()
	arr, ok := v.([]any)
	if !ok {
		t.Fatalf("reasons が配列でない（空でも [] と書く）: %#v", v)
	}
	out := []string{}
	for _, x := range arr {
		out = append(out, fmt.Sprint(x))
	}
	sort.Strings(out)
	return out
}

// mrWaitWant は、リベンジ待ち 1 件の期待（欄ごとの値）
type mrWaitWant struct {
	recipeID   int64
	title      string
	deleted    bool
	canRevenge bool
	cookID     int64
	reasons    []string
	note       string // 空なら note のキーがないはず
	createdAt  string // 空なら「UTC の日時の文字」だけ確かめる
}

// assertWaitRow は、リベンジ待ち 1 件の欄の名前（ちょうどこの 3 つ・入れ子の中も）と値を確かめる（api-design-stage3.md の 5 節）
func assertWaitRow(t *testing.T, i int, row map[string]any, w mrWaitWant) {
	t.Helper()
	if got := keysOf(row); got != "canRevenge,cook,recipe" {
		t.Errorf("%d 件目の欄 = %s、期待 canRevenge・cook・recipe だけ", i+1, got)
	}
	rc, _ := row["recipe"].(map[string]any)
	ck, _ := row["cook"].(map[string]any)
	if rc == nil || ck == nil {
		t.Errorf("%d 件目：recipe・cook のどちらかがオブジェクトでない: %v", i+1, row)
		return
	}
	if got := keysOf(rc); got != "deleted,id,title" {
		t.Errorf("%d 件目の recipe の欄 = %s、期待 deleted・id・title だけ", i+1, got)
	}
	wantCook := "createdAt,id,reasons"
	if w.note != "" {
		wantCook = "createdAt,id,note,reasons"
	}
	if got := keysOf(ck); got != wantCook {
		t.Errorf("%d 件目の cook の欄 = %s、期待 %s（note は付けていないときキーを出さない）", i+1, got, wantCook)
	}
	if asInt(rc["id"]) != w.recipeID || rc["title"] != w.title || rc["deleted"] != w.deleted {
		t.Errorf("%d 件目の recipe = %v、期待 id=%d title=%q deleted=%v", i+1, rc, w.recipeID, w.title, w.deleted)
	}
	if row["canRevenge"] != w.canRevenge {
		t.Errorf("%d 件目の canRevenge = %v、期待 %v（レシピが残っていれば true、消えていれば false）", i+1, row["canRevenge"], w.canRevenge)
	}
	wantReasons := append([]string{}, w.reasons...)
	sort.Strings(wantReasons)
	if got := mrReasons(t, ck["reasons"]); strings.Join(got, ",") != strings.Join(wantReasons, ",") {
		t.Errorf("%d 件目の cook.reasons = %v、期待 %v", i+1, got, wantReasons)
	}
	if asInt(ck["id"]) != w.cookID {
		t.Errorf("%d 件目の cook.id = %v、期待 %d", i+1, ck["id"], w.cookID)
	}
	if w.createdAt != "" {
		if ck["createdAt"] != w.createdAt {
			t.Errorf("%d 件目の cook.createdAt = %v、期待 %s", i+1, ck["createdAt"], w.createdAt)
		}
	} else {
		assertISOUTC(t, ck["createdAt"], "cook.createdAt")
	}
	if w.note != "" && ck["note"] != w.note {
		t.Errorf("%d 件目の cook.note = %v、期待 %q", i+1, ck["note"], w.note)
	}
}

func idsEqual(got, want []int64) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------------------
// MR1：レシピごとに最新の失敗の 1 件・期限なし
// ---------------------------------------------------------------------------

// MR1：A が R に fail を 3 回（c1・c2・c3。c3 は時計を 2 時間戻して記録）→ R は 1 行で、最新（番号が最大）の c3 の note・理由。
// 別のレシピ r2 の失敗も別の行（cook.id の大きい順）。B の失敗は A の一覧に出ない。期限はない（1 年後でも出る）
func TestMine_MR1_LatestFailPerRecipeAndNoExpiry(t *testing.T) {
	e := newRvEnv(t)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	_, c1 := e.cookAtID(t, e.a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste"}, "note": "1回目"}, time.Minute)
	_, c2 := e.cookAtID(t, e.a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"moisture"}, "note": "2回目"}, time.Minute)
	// c3 は日時が c1・c2 より古い（時計を戻す）。最新かどうかは日時でなく番号（cooks.id）で決まる
	at3, c3 := e.cookAtID(t, e.a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste", "heat"}, "note": "塩が多かった"}, -2*time.Hour)
	if !(c1 < c2 && c2 < c3) {
		t.Fatalf("前提：記録の番号が c1 < c2 < c3 のはず（%d・%d・%d）", c1, c2, c3)
	}
	cB1 := e.failCook(t, e.b.access, e.r, map[string]any{"note": "Bのひみつのメモ"})
	cB2 := e.failCook(t, e.b.access, r2, map[string]any{"note": "Bのひみつのメモ2"})

	rec := e.mrWaiting(e.a.access, "")
	items, next := storyPage(t, rec)
	if len(items) != 1 || next != nil {
		t.Fatalf("A のリベンジ待ち = %d 件・nextBefore = %v、期待 1 件（R の最新の c3 だけ）と null: %s", len(items), next, rec.Body.String())
	}
	assertWaitRow(t, 0, items[0], mrWaitWant{recipeID: e.r, title: rvTitle, canRevenge: true, cookID: c3,
		reasons: []string{"taste", "heat"}, note: "塩が多かった", createdAt: at3})
	for _, leak := range []string{"Bのひみつ", "1回目", "2回目", "@example.com", e.a.username, e.b.username, "password"} {
		if strings.Contains(rec.Body.String(), leak) {
			t.Errorf("返事に %q が出た（ほかの人の情報・古い記録のメモは返さない）: %s", leak, rec.Body.String())
		}
	}

	// 別のレシピ r2 の失敗（note なし・理由なし）は別の行。cook.id の大きい順
	at4, c4 := e.cookAtID(t, e.a.access, r2, map[string]any{"result": "fail"}, time.Minute)
	items = storyItems(t, e.mrWaiting(e.a.access, ""))
	if len(items) != 2 {
		t.Fatalf("A のリベンジ待ち = %d 件、期待 2（R と r2）", len(items))
	}
	assertWaitRow(t, 0, items[0], mrWaitWant{recipeID: r2, title: rvTitle, canRevenge: true, cookID: c4, createdAt: at4})
	assertWaitRow(t, 1, items[1], mrWaitWant{recipeID: e.r, title: rvTitle, canRevenge: true, cookID: c3,
		reasons: []string{"taste", "heat"}, note: "塩が多かった", createdAt: at3})

	// B には B の失敗だけ（A の失敗・A の note は出ない）
	bItems := storyItems(t, e.mrWaiting(e.b.access, ""))
	if got := e.mrWaitingCookIDs(t, e.b.access); !idsEqual(got, []int64{cB2, cB1}) {
		t.Errorf("B のリベンジ待ちの cook.id = %v、期待 %v（B の分だけ）: %v", got, []int64{cB2, cB1}, bItems)
	}

	// 期限はない：1 年たっても出る（札は 15 分で切れるのでログインし直す）
	e.clock.Advance(366 * 24 * time.Hour)
	e.a = e.loginSession(t, e.a)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c4, c3}) {
		t.Errorf("1 年後の A のリベンジ待ちの cook.id = %v、期待 %v（期限はない）", got, []int64{c4, c3})
	}
}

// ---------------------------------------------------------------------------
// MR2：もう気にしない（dismiss）
// ---------------------------------------------------------------------------

// MR2：c3 を dismiss → R が消える（c1・c2 も戻らない）。cooks は残り cooks/mine に出る。2 回 PUT しても同じ（204・dismissed_at は変わらない）。
// DELETE で c3 が戻る。外れていない記録への DELETE も 204 で何も起きない
func TestMine_MR2_DismissHidesRecipeAndOlderFailsStayHidden(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	c2 := e.failCook(t, e.a.access, e.r)
	c3 := e.failCook(t, e.a.access, e.r, map[string]any{"note": "メモ3"})
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c3}) {
		t.Fatalf("前提：dismiss の前のリベンジ待ち = %v、期待 [%d]", got, c3)
	}
	rec := e.mrDismiss(e.a.access, c3)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
	if got := storyItems(t, e.mrWaiting(e.a.access, "")); len(got) != 0 {
		t.Fatalf("c3 を外したあとのリベンジ待ち = %d 件、期待 0（c1・c2 も戻らない）: %v", len(got), got)
	}
	if e.cooks(t) != 3 {
		t.Errorf("記録が %d 件、期待 3（dismiss は記録を消さない）", e.cooks(t))
	}
	mine := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, e.a.access), 200)
	if arr, _ := mine["cooks"].([]any); len(arr) != 3 {
		t.Errorf("cooks/mine = %d 件、期待 3（外した記録も出る）: %v", len(arr), mine)
	}
	first := e.mrDismissedAt(t, c3)
	if first == "" || e.mrDismissedAt(t, c1) != "" || e.mrDismissedAt(t, c2) != "" {
		t.Errorf("dismissed_at：c3=%q c1=%q c2=%q、期待 c3 だけ入る", first, e.mrDismissedAt(t, c1), e.mrDismissedAt(t, c2))
	}
	// 2 回目の PUT：204・何も起きない（日時を書きかえない）
	e.clock.Advance(10 * time.Minute)
	e.a = e.loginSession(t, e.a)
	assertStatus(t, e.mrDismiss(e.a.access, c3), 204)
	if got := e.mrDismissedAt(t, c3); got != first {
		t.Errorf("2 回目の PUT で dismissed_at が %q → %q に変わった（何も起きないはず）", first, got)
	}
	// DELETE：c3 が戻る（c1・c2 ではない）
	assertStatus(t, e.mrUndismiss(e.a.access, c3), 204)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c3}) {
		t.Errorf("DELETE で戻したあとのリベンジ待ち = %v、期待 [%d]", got, c3)
	}
	if e.mrDismissedAt(t, c3) != "" {
		t.Errorf("DELETE のあとも dismissed_at が残っている")
	}
	// 外れていない記録への DELETE：204・何も起きない
	assertStatus(t, e.mrUndismiss(e.a.access, c3), 204)
	assertStatus(t, e.mrUndismiss(e.a.access, c1), 204)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c3}) || e.mrDismissedAt(t, c1) != "" {
		t.Errorf("外れていない記録への DELETE で状態が変わった（リベンジ待ち %v）", got)
	}
}

// ---------------------------------------------------------------------------
// MR3：同じレシピへの普通の good は成立にしない
// ---------------------------------------------------------------------------

// MR3：fail のあと、同じ R に A が good（リベンジ版ではない）→ R はまだ残る。「ある」の対：fail のない B が good だけ → B のリベンジ待ちは空
func TestMine_MR3_PlainGoodDoesNotClearWaiting(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	e.goodCook(t, e.a.access, e.r)
	e.goodCook(t, e.a.access, e.r)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c1}) {
		t.Errorf("同じレシピへの good のあとのリベンジ待ち = %v、期待 [%d]（成立の条件はリベンジ版の good）", got, c1)
	}
	e.goodCook(t, e.b.access, e.r)
	if got := storyItems(t, e.mrWaiting(e.b.access, "")); len(got) != 0 {
		t.Errorf("good だけの B のリベンジ待ち = %d 件、期待 0（失敗の記録がない）: %v", len(got), got)
	}
}

// ---------------------------------------------------------------------------
// MR4：レシピが削除されたあと
// ---------------------------------------------------------------------------

// MR4：R を O が削除 → R の行が残る（題は recipe_title・deleted true・canRevenge false）。削除の前は canRevenge true（対）。
// 消えたレシピの行も、dismiss で外せる（自分の fail の記録なので 204）
func TestMine_MR4_DeletedRecipeRowRemains(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r, map[string]any{"reasons": []string{"heat"}})
	assertWaitRow(t, 0, storyItems(t, e.mrWaiting(e.a.access, ""))[0],
		mrWaitWant{recipeID: e.r, title: rvTitle, canRevenge: true, cookID: c1, reasons: []string{"heat"}})
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	items := storyItems(t, e.mrWaiting(e.a.access, ""))
	if len(items) != 1 {
		t.Fatalf("レシピが消えたあとのリベンジ待ち = %d 件、期待 1（記録は残るので行も残る）", len(items))
	}
	assertWaitRow(t, 0, items[0], mrWaitWant{recipeID: e.r, title: rvTitle, deleted: true, canRevenge: false, cookID: c1, reasons: []string{"heat"}})
	assertStatus(t, e.mrDismiss(e.a.access, c1), 204)
	if got := storyItems(t, e.mrWaiting(e.a.access, "")); len(got) != 0 {
		t.Errorf("消えたレシピの行を dismiss したあと = %d 件、期待 0", len(got))
	}
}

// ---------------------------------------------------------------------------
// MR8：外し方の順
// ---------------------------------------------------------------------------

// MR8：c1 → c2 を dismiss → c3 を記録 → c3 の行が出る。c3 を dismiss すると R は消え、c2 を DELETE で戻しても c3 が最新なので出ない。
// 「ある」の対：c3 を戻せば出る
func TestMine_MR8_DismissOrder(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	c2 := e.failCook(t, e.a.access, e.r)
	assertStatus(t, e.mrDismiss(e.a.access, c2), 204)
	if got := e.mrWaitingCookIDs(t, e.a.access); len(got) != 0 {
		t.Fatalf("c2 を外したあとのリベンジ待ち = %v、期待 空（c1 も出ない）", got)
	}
	c3 := e.failCook(t, e.a.access, e.r)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c3}) {
		t.Errorf("新しい失敗 c3 のあとのリベンジ待ち = %v、期待 [%d]（前に外した記録に引きずられない）", got, c3)
	}
	assertStatus(t, e.mrDismiss(e.a.access, c3), 204)
	assertStatus(t, e.mrUndismiss(e.a.access, c2), 204) // c2 を戻しても、R の最新は c3（外されている）
	if got := e.mrWaitingCookIDs(t, e.a.access); len(got) != 0 {
		t.Errorf("c3 を外し c2 を戻したあとのリベンジ待ち = %v、期待 空（最新の c3 が外れている）", got)
	}
	assertStatus(t, e.mrUndismiss(e.a.access, c3), 204)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c3}) {
		t.Errorf("c3 を戻したあとのリベンジ待ち = %v、期待 [%d]（c1・c2 ではない）", got, c3)
	}
	_ = c1
}

// ---------------------------------------------------------------------------
// MR9：物語が成立したあとの失敗
// ---------------------------------------------------------------------------

// MR9：c1 → リベンジ版 V → A が V に good（成立）→ c1 は出ない。また失敗 c3 → c3 は出る。stories の物語は消えない。
// 「ある」の対：B が V に good を付けても A の c1 は成立しない（出続ける）
func TestMine_MR9_FailAfterStoryFormedShowsAgain(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	e.goodCook(t, e.b.access, v) // B の good は A の物語にならない
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c1}) {
		t.Fatalf("B が good を付けたあとの A のリベンジ待ち = %v、期待 [%d]（成立していない）", got, c1)
	}
	e.goodCook(t, e.a.access, v) // A の good：物語が成立
	if got := e.mrWaitingCookIDs(t, e.a.access); len(got) != 0 {
		t.Errorf("物語が成立したあとのリベンジ待ち = %v、期待 空", got)
	}
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 {
		t.Fatalf("成立した物語 = %d 件、期待 1", len(got))
	}
	c3 := e.failCook(t, e.a.access, e.r)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c3}) {
		t.Errorf("成立のあとの新しい失敗 c3 のあとのリベンジ待ち = %v、期待 [%d]（成立しているかは記録ごと）", got, c3)
	}
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 || asInt(dig(got[0], "failCook", "id")) != c1 {
		t.Errorf("c3 のあとの stories = %v、期待 c1 の物語 1 件のまま", got)
	}
}

// ---------------------------------------------------------------------------
// MR10：dismiss の相手と判定の順
// ---------------------------------------------------------------------------

// MR10：他人の記録・good の記録・存在しない記録・自分の消した記録 → 404（PUT・DELETE とも）。何も変わらない。
// 判定の順は札（401）→ 番号の形（404）→ 記録（404）。「ある」の対：自分の fail の記録は 204
func TestMine_MR10_DismissTargetsAndOrder(t *testing.T) {
	e := newRvEnv(t)
	own := e.failCook(t, e.a.access, e.r)
	cB := e.failCook(t, e.b.access, e.r)
	cGood := e.goodCook(t, e.a.access, e.r)
	gone := e.failCook(t, e.a.access, e.r)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", gone), nil, e.a.access), 204)
	snap := func() string {
		return e.dump(t, "SELECT id, user_id, result, coalesce(dismissed_at, '') FROM cooks ORDER BY id")
	}
	before := snap()
	targets := map[string]int64{"他人の記録": cB, "good の記録": cGood, "存在しない記録": 999999, "消えた記録": gone}
	for name, id := range targets {
		assertErr(t, e.mrDismiss(e.a.access, id), 404, "not_found")
		assertErr(t, e.mrUndismiss(e.a.access, id), 404, "not_found")
		if got := snap(); got != before {
			t.Errorf("%s：404 なのに記録が変わった\n  %s\n  %s", name, before, got)
		}
	}
	assertErr(t, e.mrDismiss(e.b.access, own), 404, "not_found") // A の記録を B が外そうとする（あるかを教えない）
	if got := snap(); got != before {
		t.Errorf("B が A の記録を外そうとして記録が変わった")
	}
	// 判定の順：札が番号の形より先（札なし・正しくない札は、読めない番号でも 401）。番号の形が記録より先（読めない番号は 404）
	for _, id := range []string{"abc", "0", "-1", "99999999999999999999", "1.5", "%00", "%FF"} {
		for _, m := range []string{"PUT", "DELETE"} {
			assertErr(t, e.call(m, "/api/cooks/"+id+"/dismiss", nil, ""), 401, "unauthorized")
			assertErr(t, e.call(m, "/api/cooks/"+id+"/dismiss", nil, "garbage"), 401, "unauthorized")
			assertErr(t, e.call(m, "/api/cooks/"+id+"/dismiss", nil, e.a.access), 404, "not_found")
		}
	}
	assertErr(t, e.mrDismiss("", own), 401, "unauthorized")
	assertErr(t, e.mrDismiss("garbage", cGood), 401, "unauthorized") // 記録の 404 より先に札
	if got := snap(); got != before {
		t.Errorf("断った要求で記録が変わった")
	}
	// ある の対
	assertStatus(t, e.mrDismiss(e.a.access, own), 204)
	if e.mrDismissedAt(t, own) == "" {
		t.Errorf("自分の fail の記録の dismiss が効いていない")
	}
}

// ---------------------------------------------------------------------------
// MR16：道の形
// ---------------------------------------------------------------------------

// MR16：3 つの GET（revenge-waiting・staples・wants）：札なし・正しくない札は 401。POST・PUT・DELETE・PATCH は 405・Allow: GET。
// 別の道は 404。0 件は {items: [], nextBefore: null}（本文でも items は []）。「ある」の対：GET は 200
func TestMine_MR16_ListRoutes(t *testing.T) {
	e := newRvEnv(t)
	for _, p := range []string{"/api/me/revenge-waiting", "/api/me/staples", "/api/me/wants"} {
		assertErr(t, e.call("GET", p, nil, ""), 401, "unauthorized")
		assertErr(t, e.call("GET", p, nil, "garbage"), 401, "unauthorized")
		for _, m := range []string{"POST", "PUT", "DELETE", "PATCH"} {
			rec := e.call(m, p, nil, e.a.access)
			assertErr(t, rec, 405, "method_not_allowed")
			if got := allowSet(rec); got != "GET" {
				t.Errorf("%s %s の Allow = %q、期待 GET", m, p, got)
			}
		}
		last := strings.TrimPrefix(p, "/api/me/")
		for _, bad := range []string{p + "/", p + "/x", "/api/me/" + strings.ToUpper(last), p[:len(p)-1]} {
			assertErr(t, e.call("GET", bad, nil, e.a.access), 404, "not_found")
		}
		rec := e.call("GET", p, nil, e.a.access)
		items, next := storyPage(t, rec)
		if len(items) != 0 || next != nil {
			t.Errorf("%s：0 件のとき items=%v・nextBefore=%v、期待 [] と null", p, items, next)
		}
		if body := strings.ReplaceAll(rec.Body.String(), " ", ""); !strings.Contains(body, `"items":[]`) {
			t.Errorf("%s：items が [] と書かれていない（null にしない）: %s", p, rec.Body.String())
		}
	}
}

// ---------------------------------------------------------------------------
// MR17：before の形（リベンジ待ち）と読み進め
// ---------------------------------------------------------------------------

// MR17：before の形のまちがいは 400（形は fields.before、URL として読めない値は fields なし）。札が先（401）。
// 「ある」の対：正しい before は続きが出る（before は cook.id より前だけ。2 つ付いたら最初の値）
func TestMine_MR17_WaitingBeforeShapes(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	for _, bad := range []string{"", "0", "-1", "+5", "1.5", "1e3", "abc", "1-2", "99999999999999999999", "%201", "5%20", "abc&before=5", "%00", "1%00"} {
		assertFieldErr(t, e.mrWaiting(e.a.access, "?before="+bad), "before", "")
	}
	for _, bad := range []string{"%", "%zz", "%FF", "%ED%A0%80", "%C0%AF"} {
		if fields := assertErr(t, e.mrWaiting(e.a.access, "?before="+bad), 400, "invalid"); len(fields) != 0 {
			t.Errorf("before=%s：fields = %v、期待 なし（URL として読めない値）", bad, fields)
		}
	}
	assertErr(t, e.mrWaiting("", "?before=abc"), 401, "unauthorized") // 形より札が先
	if got := storyItems(t, e.mrWaiting(e.a.access, fmt.Sprintf("?before=%d", c1+1))); len(got) != 1 {
		t.Errorf("before=%d（記録の次の番号）= %d 件、期待 1", c1+1, len(got))
	}
	if got := storyItems(t, e.mrWaiting(e.a.access, fmt.Sprintf("?before=%d", c1))); len(got) != 0 {
		t.Errorf("before=%d（記録の番号ちょうど）= %d 件、期待 0（目印より前だけ）", c1, len(got))
	}
	if got := storyItems(t, e.mrWaiting(e.a.access, fmt.Sprintf("?before=%d&before=abc", c1+1))); len(got) != 1 {
		t.Errorf("before が 2 つ付いたとき（最初が正しい）= %d 件、期待 1", len(got))
	}
}

// MR17：リベンジ待ちが 45 レシピ（どのレシピにも失敗が 2 回）→ 20・20・5 件。cook.id の大きい順で、最新の失敗だけ（古いほうは戻らない）。
// nextBefore は最後の cook.id。続きを読むと重複も抜けもない
func TestMine_MR17_WaitingPaging(t *testing.T) {
	e := newRvEnv(t)
	ids := e.seedRecipes(t, e.o.access, 45, "待ち")
	var latest []int64
	for _, id := range ids {
		e.failCook(t, e.a.access, id)
		latest = append(latest, e.failCook(t, e.a.access, id))
	}
	var seen []int64
	var sizes []int
	query := ""
	for page := 0; page < 5; page++ {
		items, next := storyPage(t, e.mrWaiting(e.a.access, query))
		sizes = append(sizes, len(items))
		for _, it := range items {
			seen = append(seen, asInt(dig(it, "cook", "id")))
		}
		if next == nil {
			break
		}
		if want := strconv.FormatInt(asInt(dig(items[len(items)-1], "cook", "id")), 10); cursorString(next) != want {
			t.Errorf("%d ページ目の nextBefore = %v、期待 最後の cook.id の %s", page+1, next, want)
		}
		query = "?before=" + cursorString(next)
	}
	if fmt.Sprint(sizes) != "[20 20 5]" {
		t.Errorf("ページの件数 = %v、期待 [20 20 5]", sizes)
	}
	want := make([]int64, 0, len(latest))
	for i := len(latest) - 1; i >= 0; i-- {
		want = append(want, latest[i])
	}
	if !idsEqual(seen, want) {
		t.Errorf("読めた cook.id = %v、期待 %v（レシピごとに最新の 1 件・番号の大きい順）", seen, want)
	}
}

// ---------------------------------------------------------------------------
// MR18：1 件の欄（ほかの人の情報が返らない）
// ---------------------------------------------------------------------------

// MR18：note なし／ありの行の欄（名前と値）。メール・ユーザー名・ほかの人の記録・note は返らない
func TestMine_MR18_WaitingRowFields(t *testing.T) {
	e := newRvEnv(t)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	e.failCook(t, e.b.access, e.r, map[string]any{"note": "Bのひみつのメモ", "reasons": []string{"other"}})
	c1 := e.failCook(t, e.a.access, e.r, map[string]any{"reasons": []string{"heat", "taste"}})
	c2 := e.failCook(t, e.a.access, r2, map[string]any{"note": "水っぽかった", "reasons": []string{"moisture"}})
	rec := e.mrWaiting(e.a.access, "")
	items := storyItems(t, rec)
	if len(items) != 2 {
		t.Fatalf("リベンジ待ち = %d 件、期待 2: %s", len(items), rec.Body.String())
	}
	assertWaitRow(t, 0, items[0], mrWaitWant{recipeID: r2, title: rvTitle, canRevenge: true, cookID: c2, reasons: []string{"moisture"}, note: "水っぽかった"})
	assertWaitRow(t, 1, items[1], mrWaitWant{recipeID: e.r, title: rvTitle, canRevenge: true, cookID: c1, reasons: []string{"heat", "taste"}})
	for _, leak := range []string{"Bのひみつ", "@example.com", e.a.username, e.b.username, e.o.username, "password", "user_id", "userId"} {
		if strings.Contains(rec.Body.String(), leak) {
			t.Errorf("返事に %q が出た: %s", leak, rec.Body.String())
		}
	}
}

// ---------------------------------------------------------------------------
// MR19：題（今の題・記録の写し）
// ---------------------------------------------------------------------------

// MR19：リベンジ待ちの題は、レシピが残っていれば今の題（編集に追いつく）、消えていれば記録した時点の写し
func TestMine_MR19_WaitingTitleFollowsEditThenSnapshot(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	e.mustPut(t, e.o.access, e.r, editBody(1, map[string]any{"title": "新しい題"}))
	assertWaitRow(t, 0, storyItems(t, e.mrWaiting(e.a.access, ""))[0],
		mrWaitWant{recipeID: e.r, title: "新しい題", canRevenge: true, cookID: c1, reasons: []string{"taste"}})
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	assertWaitRow(t, 0, storyItems(t, e.mrWaiting(e.a.access, ""))[0],
		mrWaitWant{recipeID: e.r, title: rvTitle, deleted: true, cookID: c1, reasons: []string{"taste"}})
}

// ---------------------------------------------------------------------------
// MR23：途中で DB が失敗
// ---------------------------------------------------------------------------

// MR23：dismiss の書き込みが失敗 → 500（JSON）。dismissed_at が半端に入らない。外す DELETE が失敗しても、入ったまま。
// 「ある」の対：失敗の元を外すと 204
func TestMine_MR23_DismissWriteFailureLeavesNothing(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	e.exec(t, `CREATE TRIGGER mr23_fail BEFORE UPDATE ON cooks BEGIN SELECT RAISE(ABORT, 'mr23'); END`)
	assertErr(t, e.mrDismiss(e.a.access, c1), 500, "server_error")
	if got := e.mrDismissedAt(t, c1); got != "" {
		t.Errorf("途中で失敗したのに dismissed_at = %q（何も残らないはず）", got)
	}
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c1}) {
		t.Errorf("失敗したのにリベンジ待ちが変わった: %v", got)
	}
	e.exec(t, `DROP TRIGGER mr23_fail`)
	assertStatus(t, e.mrDismiss(e.a.access, c1), 204)
	set := e.mrDismissedAt(t, c1)
	if set == "" {
		t.Fatalf("トリガーを外したのに dismiss が効かない")
	}
	e.exec(t, `CREATE TRIGGER mr23_fail2 BEFORE UPDATE ON cooks BEGIN SELECT RAISE(ABORT, 'mr23'); END`)
	assertErr(t, e.mrUndismiss(e.a.access, c1), 500, "server_error")
	if got := e.mrDismissedAt(t, c1); got != set {
		t.Errorf("DELETE が途中で失敗したのに dismissed_at が %q → %q に変わった", set, got)
	}
}

// ---------------------------------------------------------------------------
// MR24：満杯（L1）のとき
// ---------------------------------------------------------------------------

// MR24：DB が満杯でも、dismiss・外す・リベンジ待ちを読むのは断らない。「ある」の対：同じ満杯で、記録の書き足しは 429 storage_full
func TestMine_MR24_FullStorageDoesNotBlockDismissOrRead(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	newFakeStorage(t, 100, 100)
	assertLimit(t, e.cook(e.a.access, e.r, map[string]any{"result": "fail"}, nextKey()), "storage_full", limMsgStorageFull, retryNone)
	assertStatus(t, e.mrDismiss(e.a.access, c1), 204)
	if got := e.mrWaitingCookIDs(t, e.a.access); len(got) != 0 {
		t.Errorf("満杯のときの dismiss が効かない（リベンジ待ち %v）", got)
	}
	assertStatus(t, e.mrUndismiss(e.a.access, c1), 204)
	if got := e.mrWaitingCookIDs(t, e.a.access); !idsEqual(got, []int64{c1}) {
		t.Errorf("満杯のとき、リベンジ待ちを読めない・戻らない（%v）", got)
	}
}
