package main

// 第 3 段階 3-2 の PR ②：物語を読む GET /api/me/stories の「落ちるテスト」。場面は docs/scenarios-stage3.md の 3 節 RV5〜RV7・RV19〜RV30。
// 決まりの本体は docs/api-design-stage3.md の 3 節「物語を読む」の箇条（欄・並び・成立しない場合・before の形はそこのとおり。ここに書き写さない）。
// 返事の 1 件は、欄の名前と値で確かめる（assertStoryRow。received_test.go の assertReceivedRow と同じ書き方）。
// 本番のコードは使わず、HTTP 越しと SQL だけで確かめる。実装が作るもの：GET /api/me/stories・表 revenge_links。

import (
	"fmt"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

func (e *rvEnv) stories(token, query string) *httptest.ResponseRecorder {
	return e.call("GET", "/api/me/stories"+query, nil, token)
}

// storyPage は、成功の返事を読む。最上段は {items, nextBefore} だけ（空でも items は []・続きがなければ nextBefore は null）
func storyPage(t *testing.T, rec *httptest.ResponseRecorder) (items []map[string]any, next any) {
	t.Helper()
	m := okMap(t, rec, 200)
	if len(m) != 2 {
		t.Errorf("返事の最上段が items・nextBefore の 2 つだけではない: %s", rec.Body.String())
	}
	arr, ok := m["items"].([]any)
	if !ok {
		t.Fatalf("返事に items（配列。空でも null にしない）がない: %s", rec.Body.String())
	}
	nb, has := m["nextBefore"]
	if !has {
		t.Fatalf("返事に nextBefore がない（続きがなければ null）: %s", rec.Body.String())
	}
	for _, x := range arr {
		row, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("items の要素がオブジェクトでない: %v", x)
		}
		items = append(items, row)
	}
	return items, nb
}

func storyItems(t *testing.T, rec *httptest.ResponseRecorder) []map[string]any {
	t.Helper()
	items, _ := storyPage(t, rec)
	return items
}

// cursorString は、nextBefore を文字にそろえる（数でも文字でも、設計書の before=<goodCook.id> と同じ値かを比べるため）
func cursorString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case float64:
		return strconv.FormatInt(int64(x), 10)
	case string:
		return x
	}
	return fmt.Sprint(v)
}

// storyWant は、物語 1 件の期待（欄ごとの値）
type storyWant struct {
	recipeID     int64
	title        string
	deleted      bool
	failID       int64
	reasons      []string
	note         string // 空なら note のキーがないはず
	failAt       string
	goodID       int64
	goodRecipe   int64
	goodAt       string
	diffRecipeID int64 // 0 なら null
}

func keysOf(m map[string]any) string { return strings.Join(sortedKeys(m), ",") }

// assertStoryRow は、物語 1 件の欄の名前（ちょうどこの 4 つ・入れ子の中も）と値を確かめる
func assertStoryRow(t *testing.T, i int, row map[string]any, w storyWant) {
	t.Helper()
	if got := keysOf(row); got != "diffRecipeId,failCook,goodCook,recipe" {
		t.Errorf("%d 件目の欄 = %s、期待 diffRecipeId・failCook・goodCook・recipe だけ", i+1, got)
	}
	rc, _ := row["recipe"].(map[string]any)
	fc, _ := row["failCook"].(map[string]any)
	gc, _ := row["goodCook"].(map[string]any)
	if rc == nil || fc == nil || gc == nil {
		t.Errorf("%d 件目：recipe・failCook・goodCook のどれかがオブジェクトでない: %v", i+1, row)
		return
	}
	if got := keysOf(rc); got != "deleted,id,title" {
		t.Errorf("%d 件目の recipe の欄 = %s、期待 deleted・id・title だけ", i+1, got)
	}
	wantFC := "createdAt,id,reasons"
	if w.note != "" {
		wantFC = "createdAt,id,note,reasons"
	}
	if got := keysOf(fc); got != wantFC {
		t.Errorf("%d 件目の failCook の欄 = %s、期待 %s", i+1, got, wantFC)
	}
	if got := keysOf(gc); got != "createdAt,id,recipeId" {
		t.Errorf("%d 件目の goodCook の欄 = %s、期待 createdAt・id・recipeId だけ", i+1, got)
	}
	if asInt(rc["id"]) != w.recipeID || rc["title"] != w.title || rc["deleted"] != w.deleted {
		t.Errorf("%d 件目の recipe = %v、期待 id=%d title=%q deleted=%v", i+1, rc, w.recipeID, w.title, w.deleted)
	}
	var gotReasons []string
	if arr, ok := fc["reasons"].([]any); ok {
		for _, x := range arr {
			gotReasons = append(gotReasons, fmt.Sprint(x))
		}
	} else {
		t.Errorf("%d 件目の failCook.reasons が配列でない: %v", i+1, fc["reasons"])
	}
	sort.Strings(gotReasons)
	wantReasons := append([]string{}, w.reasons...)
	sort.Strings(wantReasons)
	if strings.Join(gotReasons, ",") != strings.Join(wantReasons, ",") {
		t.Errorf("%d 件目の failCook.reasons = %v、期待 %v", i+1, gotReasons, wantReasons)
	}
	if asInt(fc["id"]) != w.failID || fc["createdAt"] != w.failAt || (w.note != "" && fc["note"] != w.note) {
		t.Errorf("%d 件目の failCook = %v、期待 id=%d createdAt=%s note=%q", i+1, fc, w.failID, w.failAt, w.note)
	}
	if asInt(gc["id"]) != w.goodID || asInt(gc["recipeId"]) != w.goodRecipe || gc["createdAt"] != w.goodAt {
		t.Errorf("%d 件目の goodCook = %v、期待 id=%d recipeId=%d createdAt=%s", i+1, gc, w.goodID, w.goodRecipe, w.goodAt)
	}
	d, has := row["diffRecipeId"]
	if !has {
		t.Errorf("%d 件目に diffRecipeId のキーがない（V が消えていれば null）", i+1)
	}
	if w.diffRecipeID == 0 {
		if d != nil {
			t.Errorf("%d 件目の diffRecipeId = %v、期待 null", i+1, d)
		}
	} else if asInt(d) != w.diffRecipeID {
		t.Errorf("%d 件目の diffRecipeId = %v、期待 %d", i+1, d, w.diffRecipeID)
	}
}

// storyScene は、A が R に fail（理由・メモつき）→ リベンジ版 V → V に good、までを行った 1 件ぶんの場面
type storyScene struct {
	failID, v, goodID int64
	failAt, goodAt    string
}

func (e *rvEnv) scene(t *testing.T) storyScene {
	t.Helper()
	var s storyScene
	s.failAt, s.failID = e.cookAtID(t, e.a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste", "heat"}, "note": "塩が多かった"}, time.Minute)
	s.v = e.mustRevenge(t, e.a.access, e.r, s.failID)
	s.goodAt, s.goodID = e.cookAtID(t, e.a.access, s.v, map[string]any{"result": "good"}, time.Minute)
	return s
}

func (s storyScene) want(title string) storyWant {
	return storyWant{recipeID: 0, title: title, failID: s.failID, reasons: []string{"taste", "heat"}, note: "塩が多かった",
		failAt: s.failAt, goodID: s.goodID, goodRecipe: s.v, goodAt: s.goodAt, diffRecipeID: s.v}
}

const rvTitle = "肉じゃが" // validRecipe() の題

// RV5：リベンジ版 V に A が good → 物語が成立（stories に {R, c1, A の good}）。成立する前は出ない（対）。
// O（元の投稿者）の received にはリベンジの成功は出ない（出るのは O のレシピ R に付いた good だけ）
func TestStories_RV5_FormedByGoodOnRevenge(t *testing.T) {
	e := newRvEnv(t)
	failAt, c1 := e.cookAtID(t, e.a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste", "heat"}, "note": "塩が多かった"}, time.Minute)
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 0 {
		t.Fatalf("V に good を付ける前の物語 = %d 件、期待 0", len(got))
	}
	goodAt, g := e.cookAtID(t, e.a.access, v, map[string]any{"result": "good"}, time.Minute)
	bAt, bGood := e.cookAtID(t, e.b.access, e.r, map[string]any{"result": "good"}, time.Minute) // O のレシピ R への普通の good
	items := storyItems(t, e.stories(e.a.access, ""))
	if len(items) != 1 {
		t.Fatalf("物語 = %d 件、期待 1", len(items))
	}
	assertStoryRow(t, 0, items[0], storyWant{recipeID: e.r, title: rvTitle, failID: c1, reasons: []string{"taste", "heat"}, note: "塩が多かった",
		failAt: failAt, goodID: g, goodRecipe: v, goodAt: goodAt, diffRecipeID: v})
	got := receivedItems(t, e.received(e.o.access))
	if len(got) != 1 {
		t.Fatalf("O の届いたこと = %d 件、期待 1（B の good だけ。リベンジの成功は出さない）: %v", len(got), got)
	}
	assertReceivedRow(t, 0, got[0], recvWant{bGood, e.r, rvTitle, e.b.id, "ユーザー3", bAt})
}

// RV6：最初から good だけ（リベンジなし）→ 物語は成立しない。家系図にも出ない
func TestStories_RV6_GoodOnlyIsNotAStory(t *testing.T) {
	e := newRvEnv(t)
	e.goodCook(t, e.a.access, e.r)
	rec := e.stories(e.a.access, "")
	items, next := storyPage(t, rec)
	if len(items) != 0 || next != nil {
		t.Errorf("物語 = %v・nextBefore = %v、期待 [] と null", items, next)
	}
	if n := len(famNodes(t, e.mustFamily(t, e.r))); n != 1 {
		t.Errorf("家系図の枝 = %d 件、期待 1（R だけ）", n)
	}
	// 「ある」の対：リベンジ版を作って good を付ければ出る
	e.scene(t)
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 {
		t.Errorf("リベンジ版に good を付けたあとの物語 = %d 件、期待 1", len(got))
	}
}

// RV7：リベンジ版 V に B が good → A の物語としては成立しない。B の stories にも出ない。「ある」の対：A が good を付ければ A にだけ出る
func TestStories_RV7_OnlySamePersonsGood(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	e.goodCook(t, e.b.access, v)
	for name, tok := range map[string]string{"A": e.a.access, "B": e.b.access} {
		if got := storyItems(t, e.stories(tok, "")); len(got) != 0 {
			t.Errorf("B の good だけのとき、%s の物語 = %d 件、期待 0", name, len(got))
		}
	}
	g := e.goodCook(t, e.a.access, v)
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 || asInt(dig(got[0], "goodCook", "id")) != g {
		t.Errorf("A が good を付けたあとの A の物語 = %v、期待 A の good（%d）の 1 件", got, g)
	}
	if got := storyItems(t, e.stories(e.b.access, "")); len(got) != 0 {
		t.Errorf("A の物語が B にも出た: %v", got)
	}
}

// RV19：道の形：札なし・正しくない札は 401。ほかのメソッドは 405・Allow: GET。別の道は 404。「ある」の対：GET は 200
func TestStories_RV19_Route(t *testing.T) {
	e := newRvEnv(t)
	assertErr(t, e.stories("", ""), 401, "unauthorized")
	assertErr(t, e.stories("garbage", ""), 401, "unauthorized")
	for _, m := range []string{"POST", "PUT", "DELETE", "PATCH"} {
		rec := e.call(m, "/api/me/stories", nil, e.a.access)
		assertErr(t, rec, 405, "method_not_allowed")
		if got := allowSet(rec); got != "GET" {
			t.Errorf("%s の Allow = %q、期待 GET", m, got)
		}
	}
	for _, p := range []string{"/api/me/stories/", "/api/me/stories/x", "/api/me/Stories", "/api/me/story"} {
		assertErr(t, e.call("GET", p, nil, e.a.access), 404, "not_found")
	}
	storyPage(t, e.stories(e.a.access, ""))
}

// RV20：物語が 0 件・失敗の記録だけ（リベンジ版なし）・リベンジ版はあるが good がない → {items: [], nextBefore: null}（200）。
// 返事の本文でも items は [] と書く（null にしない）
func TestStories_RV20_EmptyShapes(t *testing.T) {
	e := newRvEnv(t)
	check := func(name string) {
		t.Helper()
		rec := e.stories(e.a.access, "")
		items, next := storyPage(t, rec)
		if len(items) != 0 || next != nil {
			t.Errorf("%s：物語 = %v・nextBefore = %v、期待 [] と null", name, items, next)
		}
		if body := strings.ReplaceAll(rec.Body.String(), " ", ""); !strings.Contains(body, `"items":[]`) {
			t.Errorf("%s：items が [] と書かれていない: %s", name, rec.Body.String())
		}
	}
	check("何もない")
	c1 := e.failCook(t, e.a.access, e.r)
	check("失敗の記録だけ")
	e.mustRevenge(t, e.a.access, e.r, c1)
	check("リベンジ版はあるが good がない")
}

// RV21：物語 1 件の欄（名前と値）。メール・ユーザー名・ほかの人の記録の note は返らない。note がない失敗の記録は note のキーがない
func TestStories_RV21_Fields(t *testing.T) {
	e := newRvEnv(t)
	e.failCook(t, e.b.access, e.r, map[string]any{"note": "Bのひみつのメモ"}) // B の失敗の記録（A の物語に出てはいけない）
	s := e.scene(t)
	rec := e.stories(e.a.access, "")
	items := storyItems(t, rec)
	if len(items) != 1 {
		t.Fatalf("物語 = %d 件、期待 1", len(items))
	}
	w := s.want(rvTitle)
	w.recipeID = e.r
	assertStoryRow(t, 0, items[0], w)
	for _, leak := range []string{"Bのひみつのメモ", "@example.com", e.a.username, e.b.username, e.a.password, e.o.username, "password"} {
		if leak != "" && strings.Contains(rec.Body.String(), leak) {
			t.Errorf("返事に %q が出た: %s", leak, rec.Body.String())
		}
	}
	// note のない失敗の記録の物語は、failCook に note のキーがない
	e2 := newRvEnv(t)
	c := e2.failCook(t, e2.a.access, e2.r)
	v := e2.mustRevenge(t, e2.a.access, e2.r, c)
	e2.goodCook(t, e2.a.access, v)
	row := storyItems(t, e2.stories(e2.a.access, ""))[0]
	if fc, _ := row["failCook"].(map[string]any); fc == nil {
		t.Fatal("failCook がない")
	} else if _, has := fc["note"]; has {
		t.Errorf("note を付けていない記録の failCook に note がある: %v", fc)
	}
}

// RV22：同じ V に A が good を 3 回 → 1 件だけ・最初の good。最初を消すと次の good が goodCook になる。3 つ全部消すと物語は消える
func TestStories_RV22_FirstGoodAndDeleteShifts(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	g := []int64{e.goodCook(t, e.a.access, v), e.goodCook(t, e.a.access, v), e.goodCook(t, e.a.access, v)}
	for i := 0; i < 3; i++ {
		items := storyItems(t, e.stories(e.a.access, ""))
		if len(items) != 1 {
			t.Fatalf("good が %d 個残っているときの物語 = %d 件、期待 1（V ごとに 1 件）", 3-i, len(items))
		}
		if got := asInt(dig(items[0], "goodCook", "id")); got != g[i] {
			t.Errorf("good が %d 個残っているとき goodCook.id = %d、期待 最初の %d", 3-i, got, g[i])
		}
		assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", g[i]), nil, e.a.access), 204)
	}
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 0 {
		t.Errorf("good を全部消したあとの物語 = %d 件、期待 0", len(got))
	}
}

// RV23：同じ c1 のリベンジ版 V1・V2 に、A が両方で good → 物語は 2 件（V ごと）。goodCook.id の大きい順
func TestStories_RV23_OnePerRevenge(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v1 := e.mustRevenge(t, e.a.access, e.r, c1)
	v2 := e.mustRevenge(t, e.a.access, e.r, c1)
	g1 := e.goodCook(t, e.a.access, v1)
	g2 := e.goodCook(t, e.a.access, v2)
	items := storyItems(t, e.stories(e.a.access, ""))
	if len(items) != 2 {
		t.Fatalf("物語 = %d 件、期待 2（V ごと）", len(items))
	}
	for i, want := range []struct{ g, v int64 }{{g2, v2}, {g1, v1}} {
		if asInt(dig(items[i], "goodCook", "id")) != want.g || asInt(items[i]["diffRecipeId"]) != want.v || asInt(dig(items[i], "failCook", "id")) != c1 {
			t.Errorf("%d 件目 = %v、期待 goodCook.id=%d diffRecipeId=%d failCook.id=%d", i+1, items[i], want.g, want.v, c1)
		}
	}
}

// RV24：並びは goodCook.id の大きい順。時計が戻って後の good の日時が古くても入れかわらない
func TestStories_RV24_OrderByGoodIDNotTime(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v1 := e.mustRevenge(t, e.a.access, e.r, c1)
	v2 := e.mustRevenge(t, e.a.access, e.r, c1)
	at1, g1 := e.cookAtID(t, e.a.access, v1, map[string]any{"result": "good"}, time.Minute)
	at2, g2 := e.cookAtID(t, e.a.access, v2, map[string]any{"result": "good"}, -2*time.Hour)
	if at2 >= at1 || g2 <= g1 {
		t.Fatalf("前提：後の good のほうが日時が古く（%s と %s）番号が大きい（%d と %d）はず", at2, at1, g2, g1)
	}
	items := storyItems(t, e.stories(e.a.access, ""))
	if len(items) != 2 || asInt(dig(items[0], "goodCook", "id")) != g2 || asInt(dig(items[1], "goodCook", "id")) != g1 {
		t.Errorf("並び = %v、期待 goodCook.id が %d → %d", items, g2, g1)
	}
}

// RV25：失敗の記録 c1 を消す → 物語は消える。V は残り kind は revenge のまま。同じ番号札の送り直しでも c1 は生き返らない
func TestStories_RV25_FailCookDeleted(t *testing.T) {
	e := newRvEnv(t)
	body := map[string]any{"result": "fail", "reasons": []string{"taste"}}
	c1 := asInt(dig(okMap(t, e.cook(e.a.access, e.r, body, "rv25-key"), 201), "cook", "id"))
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	e.goodCook(t, e.a.access, v)
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 {
		t.Fatalf("前提：消す前の物語 = %d 件、期待 1", len(got))
	}
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c1), nil, e.a.access), 204)
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 0 {
		t.Errorf("c1 を消したあとの物語 = %d 件、期待 0", len(got))
	}
	if got := e.detailKind(t, v); got != "revenge" {
		t.Errorf("c1 を消したあとの V の kind = %v、期待 revenge", got)
	}
	assertErr(t, e.cook(e.a.access, e.r, body, "rv25-key"), 404, "not_found")
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 0 {
		t.Errorf("送り直しのあとの物語 = %d 件、期待 0（c1 は生き返らない）", len(got))
	}
}

// RV26：V を削除 → 物語は残る。diffRecipeId は null・goodCook.recipeId は V の番号のまま。
// recipe（R）は残っていれば今の題、R も消えていれば記録の写しの題と deleted: true
func TestStories_RV26_RevengeDeleted(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	e.mustPut(t, e.o.access, e.r, editBody(1, map[string]any{"title": "新しい題"})) // R の題は、記録のあとで変わる
	g := e.goodCook(t, e.a.access, v)
	assertStatus(t, e.deleteRecipe(e.a.access, v), 204)
	items := storyItems(t, e.stories(e.a.access, ""))
	if len(items) != 1 {
		t.Fatalf("V を消したあとの物語 = %d 件、期待 1（黙って消さない）", len(items))
	}
	if asInt(dig(items[0], "goodCook", "id")) != g || asInt(dig(items[0], "goodCook", "recipeId")) != v {
		t.Errorf("goodCook = %v、期待 id=%d recipeId=%d（V の番号のまま）", items[0]["goodCook"], g, v)
	}
	if d, has := items[0]["diffRecipeId"]; !has || d != nil {
		t.Errorf("diffRecipeId = %v（キーあり=%v）、期待 null", d, has)
	}
	if rc, _ := items[0]["recipe"].(map[string]any); rc == nil || rc["title"] != "新しい題" || rc["deleted"] != false || asInt(rc["id"]) != e.r {
		t.Errorf("R が残っているときの recipe = %v、期待 今の題「新しい題」・deleted false", items[0]["recipe"])
	}
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	items = storyItems(t, e.stories(e.a.access, ""))
	if len(items) != 1 {
		t.Fatalf("R も消したあとの物語 = %d 件、期待 1", len(items))
	}
	if rc, _ := items[0]["recipe"].(map[string]any); rc == nil || rc["title"] != rvTitle || rc["deleted"] != true || asInt(rc["id"]) != e.r {
		t.Errorf("R も消えたときの recipe = %v、期待 記録の写しの題「%s」・deleted true", items[0]["recipe"], rvTitle)
	}
}

// RV27：元のレシピ R を削除（V は残る）→ 物語は残る。recipe.deleted は true・title は記録の写し。diffRecipeId は V のまま（差分は読める）
func TestStories_RV27_ParentDeleted(t *testing.T) {
	e := newRvEnv(t)
	s := e.scene(t)
	e.mustPut(t, e.o.access, e.r, editBody(1, map[string]any{"title": "新しい題"}))
	if rc, _ := storyItems(t, e.stories(e.a.access, ""))[0]["recipe"].(map[string]any); rc == nil || rc["title"] != "新しい題" || rc["deleted"] != false {
		t.Fatalf("前提：R が残っているときの recipe = %v", rc)
	}
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	items := storyItems(t, e.stories(e.a.access, ""))
	if len(items) != 1 {
		t.Fatalf("R を消したあとの物語 = %d 件、期待 1", len(items))
	}
	w := s.want(rvTitle)
	w.recipeID, w.deleted = e.r, true
	assertStoryRow(t, 0, items[0], w)
	assertStatus(t, e.diffRec(s.v), 200) // diffRecipeId の指す差分は、親が消えても読める
}

// RV28：読み進め：A の物語が 45 件 → 20・20・5 件・nextBefore の通りに続きを読むと重複も抜けもない。
// before の形のまちがいは 400（形は fields.before、URL として読めない値は fields なし）。「ある」の対：正しい before は続きが出る
func TestStories_RV28_Paging(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	body := e.revengeBody(t, e.r, c1, nil)
	var goods []int64
	for i := 0; i < 45; i++ {
		v := asInt(recipeOf(t, okMap(t, e.postRecipe(e.a.access, body, fmt.Sprintf("rv28-%d", i)), 201))["id"])
		goods = append(goods, e.goodCook(t, e.a.access, v))
	}
	var seen []int64
	var sizes []int
	query := ""
	for page := 0; page < 5; page++ {
		items, next := storyPage(t, e.stories(e.a.access, query))
		sizes = append(sizes, len(items))
		for _, it := range items {
			seen = append(seen, asInt(dig(it, "goodCook", "id")))
		}
		if next == nil {
			break
		}
		if want := strconv.FormatInt(asInt(dig(items[len(items)-1], "goodCook", "id")), 10); cursorString(next) != want {
			t.Errorf("%d ページ目の nextBefore = %v、期待 最後の goodCook.id の %s", page+1, next, want)
		}
		query = "?before=" + cursorString(next)
	}
	if fmt.Sprint(sizes) != "[20 20 5]" {
		t.Errorf("ページの件数 = %v、期待 [20 20 5]", sizes)
	}
	if len(seen) != 45 {
		t.Fatalf("読めた物語 = %d 件、期待 45", len(seen))
	}
	for i, id := range seen { // goodCook.id の大きい順＝作った順の逆。重複も抜けもない
		if want := goods[44-i]; id != want {
			t.Fatalf("%d 件目の goodCook.id = %d、期待 %d", i+1, id, want)
		}
	}
	// 2 つ付いたら最初の値
	if items := storyItems(t, e.stories(e.a.access, fmt.Sprintf("?before=%d&before=abc", goods[44]))); len(items) != 20 {
		t.Errorf("最初の値が正しいとき = %d 件、期待 20", len(items))
	}
	// NUL（%00）は UTF-8 として読めるので、形のまちがい（fields.before）。2026-11-22 にユーザーが決定（queryValue の決まりのまま）
	for _, bad := range []string{"", "0", "-1", "+5", "1.5", "1e3", "abc", "1-2", "99999999999999999999", "%201", "5%20", "abc&before=5", "%00", "1%00"} {
		assertFieldErr(t, e.stories(e.a.access, "?before="+bad), "before", "")
	}
	// UTF-8 として読めない値（queryValue が読めない）は、fields なしの 400
	for _, bad := range []string{"%", "%zz", "%FF", "%ED%A0%80", "%C0%AF"} {
		if fields := assertErr(t, e.stories(e.a.access, "?before="+bad), 400, "invalid"); len(fields) != 0 {
			t.Errorf("before=%s：fields = %v、期待 なし（URL として読めない値）", bad, fields)
		}
	}
	assertErr(t, e.stories("", "?before=abc"), 401, "unauthorized") // 形より札が先
}

// RV29：別の人 B の物語：B が同じ R に fail → B のリベンジ版 V2 → B の good。A の stories に B の物語は出ず、B の stories に A の物語は出ない
func TestStories_RV29_PerPerson(t *testing.T) {
	e := newRvEnv(t)
	sA := e.scene(t)
	cB := e.failCook(t, e.b.access, e.r)
	v2 := e.mustRevenge(t, e.b.access, e.r, cB)
	gB := e.goodCook(t, e.b.access, v2)
	e.goodCook(t, e.a.access, v2) // A が B のリベンジ版に good を付けても、A の物語は増えない
	a := storyItems(t, e.stories(e.a.access, ""))
	if len(a) != 1 || asInt(dig(a[0], "failCook", "id")) != sA.failID {
		t.Errorf("A の物語 = %v、期待 A 自身の 1 件（failCook.id=%d）", a, sA.failID)
	}
	b := storyItems(t, e.stories(e.b.access, ""))
	if len(b) != 1 || asInt(dig(b[0], "failCook", "id")) != cB || asInt(dig(b[0], "goodCook", "id")) != gB {
		t.Errorf("B の物語 = %v、期待 B 自身の 1 件（failCook.id=%d goodCook.id=%d）", b, cB, gB)
	}
}

// RV30：偽の revenge_links 行（手で書き換えた行）→ stories は 500 にせずその行を飛ばす（成立しない）。
// ERROR を出すのは「V の作者が自分でない」行だけで、飛ばした行ごとに 1 行（ここでは 2 行ちょうど）。cook_id が自分の good・他人の記録・
// ない記録を指す行は、本物の削除（RV25）と見分けられないので、ERROR を出さずに飛ばす（2026-11-22 にユーザーが決定）。
// 詳細・家系図の kind は revenge のまま（行があるため）。「ある」の対：本物の 1 件は出続ける・偽の行がないあいだは ERROR が出ない
func TestStories_RV30_BrokenLinkRowsAreSkipped(t *testing.T) {
	buf := lgCapture(t) // NewHandler が差しかえ後のログを取るよう、環境より先に
	e := newRvEnv(t)
	s := e.scene(t)
	cB := e.failCook(t, e.b.access, e.r)
	w1 := asInt(e.arrangeFrom(t, e.a.access, e.r, nil)["id"]) // cook_id が good の記録
	w2 := asInt(e.arrangeFrom(t, e.a.access, e.r, nil)["id"]) // cook_id が他人（B）の失敗の記録
	w3 := asInt(e.arrangeFrom(t, e.a.access, e.r, nil)["id"]) // cook_id が存在しない記録
	w4 := asInt(e.arrangeFrom(t, e.b.access, e.r, nil)["id"]) // V の作者が A でない（B）
	w5 := asInt(e.arrangeFrom(t, e.b.access, e.r, nil)["id"]) // V の作者が A でない（B）の 2 つ目（ERROR が行ごとに出るかを見る）
	for _, w := range []int64{w1, w2, w3, w4, w5} {
		e.goodCook(t, e.a.access, w) // 「good がない」からの不成立と見分けるため、どれにも A の good を付ける
	}
	buf.Reset()
	if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 {
		t.Fatalf("偽の行を足す前の物語 = %d 件、期待 1", len(got))
	}
	if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) != 0 {
		t.Fatalf("偽の行がないのに ERROR が出た: %v", errs)
	}
	for _, f := range []struct{ recipe, cook int64 }{{w1, s.goodID}, {w2, cB}, {w3, 999999}, {w4, s.failID}, {w5, s.failID}} {
		e.exec(t, "INSERT INTO revenge_links (recipe_id, cook_id) VALUES (?, ?)", f.recipe, f.cook)
	}
	buf.Reset()
	rec := e.stories(e.a.access, "")
	items := storyItems(t, rec)
	if len(items) != 1 || asInt(dig(items[0], "goodCook", "id")) != s.goodID {
		t.Errorf("偽の行があるときの物語 = %v、期待 本物の 1 件だけ", items)
	}
	// ERROR は、V の作者が自分でない行（w4・w5）ごとに 1 行ずつ＝ちょうど 2 行。w1〜w3 には出さない
	if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) != 2 {
		t.Errorf("ERROR = %d 行、期待 2（V の作者が自分でない行ごとに 1 行。cook_id が good・他人・ない記録の行には出さない）: %v", len(errs), errs)
	} else {
		got := map[int64]bool{}
		for _, l := range errs {
			got[asInt(l["recipe_id"])] = true
		}
		if !got[w4] || !got[w5] {
			t.Errorf("ERROR の recipe_id = %v、期待 %d と %d", got, w4, w5)
		}
	}
	for _, w := range []int64{w1, w2, w3, w4, w5} {
		if got := e.detailKind(t, w); got != "revenge" {
			t.Errorf("偽の行があるレシピ %d の詳細の kind = %v、期待 revenge（revenge_links にあるため）", w, got)
		}
		if got := e.nodeKind(t, w, w); got != "revenge" {
			t.Errorf("偽の行があるレシピ %d の家系図の kind = %v、期待 revenge", w, got)
		}
	}
}
