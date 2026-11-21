package main

// 第 3 段階 3-2 の PR ①：届いたこと GET /api/me/received（元の投稿者に、開いたとき静かに出る）。場面は docs/scenarios-stage3.md の 2.3 節 RC1〜RC7。
// 決まりの本体は docs/api-design-stage3.md の 4 節「届いたこと」（自分のレシピに付いた、ほかの人の good の記録。新しい順・50 件まで・既読なし・
// 失敗の記録は出さない）。リベンジの成功は PR ② なので、ここでは確かめない。
//
// 返事の形：最上段は {items: [...]}（2026-11-21 にユーザーが A で決定）。1 件の欄は api-design-stage3.md の 4 節「届いたこと」の
// {cookId, recipeId, recipeTitle, cooker: {id, displayName}, createdAt} だけ（assertReceivedRow が欄の名前と値で確かめる）。

import (
	"fmt"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"
)

// recvWant は、届いたことの 1 件の期待（欄ごとの値）
type recvWant struct {
	cook, recipe int64
	title        string
	cooker       int64
	name, at     string
}

// assertReceivedRow は、1 件の欄の名前（ちょうどこの 5 つ・cooker は id と displayName だけ）と値を確かめる
func assertReceivedRow(t *testing.T, i int, row map[string]any, w recvWant) {
	t.Helper()
	var keys []string
	for k := range row {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if got := strings.Join(keys, ","); got != "cookId,cooker,createdAt,recipeId,recipeTitle" {
		t.Errorf("%d 件目の欄 = %s、期待 cookId・cooker・createdAt・recipeId・recipeTitle だけ", i+1, got)
	}
	ck, ok := row["cooker"].(map[string]any)
	if !ok {
		t.Errorf("%d 件目の cooker がオブジェクトでない: %v", i+1, row["cooker"])
		return
	}
	var ckeys []string
	for k := range ck {
		ckeys = append(ckeys, k)
	}
	sort.Strings(ckeys)
	if got := strings.Join(ckeys, ","); got != "displayName,id" {
		t.Errorf("%d 件目の cooker の欄 = %s、期待 displayName・id だけ（メール・ユーザー名を返さない）", i+1, got)
	}
	if asInt(row["cookId"]) != w.cook || asInt(row["recipeId"]) != w.recipe || row["recipeTitle"] != w.title ||
		asInt(ck["id"]) != w.cooker || ck["displayName"] != w.name || row["createdAt"] != w.at {
		t.Errorf("%d 件目 = %v、期待 %+v", i+1, row, w)
	}
}

func (e *ckEnv) received(token string) *httptest.ResponseRecorder {
	return e.call("GET", "/api/me/received", nil, token)
}

// receivedItems は、成功の返事の items を読む（最上段は items だけ）
func receivedItems(t *testing.T, rec *httptest.ResponseRecorder) []map[string]any {
	t.Helper()
	m := okMap(t, rec, 200)
	if len(m) != 1 {
		t.Errorf("返事の最上段が items だけではない（既読・新着の数などを足さない）: %s", rec.Body.String())
	}
	arr, ok := m["items"].([]any)
	if !ok {
		t.Fatalf("返事に items（配列。空でも null にしない）がない: %s", rec.Body.String())
	}
	var out []map[string]any
	for _, x := range arr {
		row, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("items の要素がオブジェクトでない: %v", x)
		}
		out = append(out, row)
	}
	return out
}

// cookAt は、clock を d 進めてから、token の人が recipe に good を記録して、返事の createdAt を返す
func (e *ckEnv) cookAt(t *testing.T, token string, recipe int64, body map[string]any, d time.Duration) string {
	t.Helper()
	at, _ := e.cookAtID(t, token, recipe, body, d)
	return at
}

// cookAtID は、cookAt と同じく記録して、createdAt と記録の番号を返す
func (e *ckEnv) cookAtID(t *testing.T, token string, recipe int64, body map[string]any, d time.Duration) (string, int64) {
	t.Helper()
	e.clock.Advance(d)
	m := okMap(t, e.cook(token, recipe, body, nextKey()), 201)
	at, _ := dig(m, "cook", "createdAt").(string)
	if at == "" {
		t.Fatalf("記録の返事に createdAt がない: %v", m)
	}
	return at, asInt(dig(m, "cook", "id"))
}

// RC1：O のレシピに A・B が good → O の届いたことに、作った人の表示名・レシピの題・日時が、新しい順に並ぶ。
// 同じ人が 2 回記録したら、記録ごとに 1 行。2 回開いても同じ（既読の状態を持たない）
func TestReceived_RC1_NewestFirstAndStateless(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	at1, c1 := e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	at2, c2 := e.cookAtID(t, b.access, e.r, map[string]any{"result": "good", "tip": "水を少なめに"}, time.Minute)
	at3, c3 := e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	title := validRecipe()["title"].(string)
	rec := e.received(e.o.access)
	items := receivedItems(t, rec)
	if len(items) != 3 {
		t.Fatalf("届いたことが %d 件、期待 3（記録ごとに 1 行）: %s", len(items), rec.Body.String())
	}
	want := []recvWant{
		{c3, e.r, title, a.id, "ユーザー2", at3},
		{c2, e.r, title, b.id, "ユーザー3", at2},
		{c1, e.r, title, a.id, "ユーザー2", at1},
	}
	for i, w := range want {
		assertReceivedRow(t, i, items[i], w) // 新しい順
	}
	// 時計が戻っても、並びは記録の番号の順（新しい＝番号が大きい。4 節「届いたこと」）
	e.clock.Advance(-2 * time.Hour)
	at4, c4 := e.cookAtID(t, b.access, e.r, map[string]any{"result": "good"}, 0)
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 4 {
		t.Fatalf("時計が戻ったあとの届いたことが %d 件、期待 4", len(got))
	} else {
		assertReceivedRow(t, 0, got[0], recvWant{c4, e.r, title, b.id, "ユーザー3", at4})
	}
	// 題は今のレシピの題（編集すると新しい題で出る。4 節「届いたこと」）
	e.mustPut(t, e.o.access, e.r, editBody(1, map[string]any{"title": "新しい題"}))
	rec = e.received(e.o.access)
	if got := receivedItems(t, rec); len(got) != 4 || got[3]["recipeTitle"] != "新しい題" {
		t.Errorf("編集のあとの題 = %v、期待 新しい題", got)
	}
	// 2 回開いても同じ（開いたことで変わらない）。1 回目の返事を読み終えたあとの返事と、本文が一致する
	if again := e.received(e.o.access).Body.String(); again != rec.Body.String() {
		t.Errorf("2 回目の返事がちがう（既読の状態を持たない決まり）:\n%s\n%s", rec.Body.String(), again)
	}
}

// RC2：出さないもの：失敗の記録・自分の記録・ほかの人のレシピの記録。「ある」の対：good は出る
func TestReceived_RC2_OnlyOthersGoodOnMyRecipes(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	rB := asInt(e.mustRecipe(t, b.access, validRecipe())["id"])
	e.cookAt(t, a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste"}, "note": "しょっぱかった"}, time.Minute)
	e.cookAt(t, e.o.access, e.r, map[string]any{"result": "good"}, time.Minute) // 自分のレシピに自分の good（CK9）
	atOnB, cOnB := e.cookAtID(t, a.access, rB, map[string]any{"result": "good"}, time.Minute)
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 0 {
		t.Errorf("O の届いたこと = %v、期待 空（失敗・自分の記録・ほかの人のレシピの記録は出さない）", got)
	}
	title := validRecipe()["title"].(string)
	// 対：B のレシピに付いた A の good は B に出る。失敗の記録の本文（note・理由）は、どこにも出ない
	gotB := receivedItems(t, e.received(b.access))
	if len(gotB) != 1 {
		t.Fatalf("B の届いたこと = %v、期待 A の good 1 件", gotB)
	}
	assertReceivedRow(t, 0, gotB[0], recvWant{cOnB, rB, title, a.id, "ユーザー2", atOnB})
	atGood, cGood := e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	rec := e.received(e.o.access)
	gotO := receivedItems(t, rec)
	if len(gotO) != 1 {
		t.Fatalf("O の届いたこと = %v、期待 good 1 件（失敗の記録は出さない）", gotO)
	}
	assertReceivedRow(t, 0, gotO[0], recvWant{cGood, e.r, title, a.id, "ユーザー2", atGood})
	for _, leak := range []string{"しょっぱかった", "taste", "reasons", "note", "@example.com", "password"} {
		if strings.Contains(rec.Body.String(), leak) {
			t.Errorf("返事に %q が出た（失敗の記録・メールを出さない）: %s", leak, rec.Body.String())
		}
	}
}

// RC3：50 件まで（新しい 50 件。古い分は出ない）
func TestReceived_RC3_Limit50(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	var ats []string
	var ids []int64
	for i := 0; i < 52; i++ {
		at, id := e.cookAtID(t, a.access, e.r, map[string]any{"result": "good"}, time.Second)
		ats, ids = append(ats, at), append(ids, id)
	}
	items := receivedItems(t, e.received(e.o.access))
	if len(items) != 50 {
		t.Fatalf("届いたことが %d 件、期待 50", len(items))
	}
	title := validRecipe()["title"].(string)
	// 新しい 50 件（52 番目〜3 番目）が、新しい順に 1 件ずつ。古い 2 件は出ない
	for i, it := range items {
		k := 51 - i
		assertReceivedRow(t, i, it, recvWant{ids[k], e.r, title, a.id, "ユーザー2", ats[k]})
	}
	for _, old := range ids[:2] {
		for _, it := range items {
			if asInt(it["cookId"]) == old {
				t.Errorf("古い 2 件の記録 %d が出ている", old)
			}
		}
	}
}

// RC4：道の形：ログインなし 401・メソッド 405（Allow: GET）・別の道 404。自分の分だけ（別の人は自分のレシピの分だけ）
func TestReceived_RC4_Route(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	e.cookAt(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	assertErr(t, e.received(""), 401, "unauthorized")
	assertErr(t, e.received("garbage"), 401, "unauthorized")
	for _, m := range []string{"POST", "PUT", "DELETE", "PATCH"} {
		rec := e.call(m, "/api/me/received", nil, e.o.access)
		assertErr(t, rec, 405, "method_not_allowed")
		if got := allowSet(rec); got != "GET" {
			t.Errorf("%s の Allow = %q、期待 GET", m, got)
		}
	}
	for _, p := range []string{"/api/me/received/", "/api/me/received/x", "/api/me/Received", "/api/me/receive", "/api/me", "/api/me/"} {
		assertErr(t, e.call("GET", p, nil, e.o.access), 404, "not_found")
	}
	// A 自身（記録した人）には、A の記録は届かない。別の人（O 以外）にも出ない
	if got := receivedItems(t, e.received(a.access)); len(got) != 0 {
		t.Errorf("A の届いたこと = %v、期待 空", got)
	}
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 1 {
		t.Errorf("O の届いたこと = %d 件、期待 1", len(got))
	}
}

// RC5：消えたものは出ない：記録を消した・レシピを消した（記録は残るが、届け先が分からないので出ない）。なるほどは届いたことに出ない（4 節：good の記録だけ）
func TestReceived_RC5_DeletedAndThanks(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	c1, t1 := e.newTip(t, a.access, "コツ")
	assertStatus(t, e.thank(b.access, t1), 204)
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 1 {
		t.Fatalf("O の届いたこと = %d 件、期待 1（なるほどは数えない。A の good の 1 件）", len(got))
	}
	// A 自身にも、自分のコツへのなるほどは「届いたこと」に出ない（設計書の対象は自分のレシピへの good だけ）
	if got := receivedItems(t, e.received(a.access)); len(got) != 0 {
		t.Errorf("A の届いたこと = %v、期待 空", got)
	}
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c1), nil, a.access), 204)
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 0 {
		t.Errorf("記録を消したのに届いたことに残る: %v", got)
	}
	e.cookAt(t, b.access, e.r, map[string]any{"result": "good"}, time.Minute)
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 1 {
		t.Fatalf("O の届いたこと = %d 件、期待 1", len(got))
	}
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	if e.cooks(t) != 1 {
		t.Fatalf("前提：レシピを消しても記録は残る（cooks = %d）", e.cooks(t))
	}
	if got := receivedItems(t, e.received(e.o.access)); len(got) != 0 {
		t.Errorf("レシピを消したのに届いたことに残る: %v", got)
	}
}

// RC6：空のとき items は []（null にしない）。最上段は items だけ
func TestReceived_RC6_EmptyIsArray(t *testing.T) {
	e := newCkEnv(t)
	rec := e.received(e.o.access)
	if !strings.Contains(strings.ReplaceAll(rec.Body.String(), " ", ""), `"items":[]`) {
		t.Errorf("届いたことが空のとき items が [] でない: %s", rec.Body.String())
	}
	if items := receivedItems(t, rec); len(items) != 0 {
		t.Errorf("空のはず: %v", items)
	}
}

// RC7：上限・速さ：書き足す道ではない（write_log を増やさない）。満杯でも読める
func TestReceived_RC7_ReadOnly(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	e.cookAt(t, a.access, e.r, map[string]any{"result": "good"}, time.Minute)
	before := e.writeLogN(t)
	newFakeStorage(t, 100, 100)
	for i := 0; i < 3; i++ {
		receivedItems(t, e.received(e.o.access))
	}
	if e.writeLogN(t) != before {
		t.Errorf("読んだだけで write_log が増えた")
	}
}
