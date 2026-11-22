package main

// 家系図 API（GET /api/recipes/{id}/family）の落ちるテスト。場面は docs/scenarios-arrange.md の FM1〜FM13。
// 決まりは docs/api-design-arrange.md 6 節。ログの route（7 節）もここで確かめる。

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// famFix は、元 R（作者 u1）・子 C1 と C2（u2）・孫 G（u3。C1 の子）の家族。
type famFix struct {
	e              *testEnv
	u1, u2, u3     session
	r, c1, c2, g   int64
}

func newFam(t *testing.T) famFix {
	t.Helper()
	e := newTestEnv(t)
	f := famFix{e: e, u1: e.signup(t, 1), u2: e.signup(t, 2), u3: e.signup(t, 3)}
	root := e.recipeWith(t, f.u1.access, []map[string]any{ing("牛肉", "200g"), ing("玉ねぎ", "1個")}, []string{"切る", "煮る"})
	f.r = asInt(root["id"])
	e.clock.Advance(time.Second)
	f.c1 = asInt(e.arrangeFrom(t, f.u2.access, f.r, map[string]any{
		"title": "鶏肉の肉じゃが", "ingredients": []map[string]any{ing("鶏肉", "200g"), ing("玉ねぎ", "1個")}})["id"])
	e.clock.Advance(time.Second)
	f.c2 = asInt(e.arrangeFrom(t, f.u2.access, f.r, nil)["id"])
	e.clock.Advance(time.Second)
	f.g = asInt(e.arrangeFrom(t, f.u3.access, f.c1, map[string]any{
		"ingredients": []map[string]any{ing("鶏肉", "200g"), ing("玉ねぎ", "2個"), ing("胡椒", "少々")},
		"steps":       []string{"切る", "煮る", "盛る"}})["id"])
	return f
}

// changeSig は、changes の 1 つを「kind|from|to」の文字にする。
func changeSig(c any) string {
	o, _ := c.(map[string]any)
	return fmt.Sprintf("%v|%s|%s", o["kind"], diffSide(o["from"]), diffSide(o["to"]))
}

func changesOf(t *testing.T, n map[string]any) []string {
	t.Helper()
	arr, ok := n["changes"].([]any)
	if !ok {
		t.Fatalf("節 %v の changes が配列でない（空でも [] のはず）: %v", n["id"], n["changes"])
	}
	out := make([]string, 0, len(arr))
	for _, c := range arr {
		out = append(out, changeSig(c))
	}
	return out
}

// FM1：子のない元のレシピ。FM10：札なしでも・他人のレシピも読める
func TestArrange_FM1_FM10_SingleRoot(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	f := e.mustFamily(t, id) // 札なしで 200
	for _, k := range []string{"rootId", "rootDeleted", "focusId", "total", "truncated", "nodes"} {
		if _, has := f[k]; !has {
			t.Errorf("family にキー %s がない", k)
		}
	}
	if asInt(f["rootId"]) != id || asInt(f["focusId"]) != id || asInt(f["total"]) != 1 || f["truncated"] != false || f["rootDeleted"] != false {
		t.Errorf("family = %v", f)
	}
	nodes := famNodes(t, f)
	if len(nodes) != 1 {
		t.Fatalf("nodes = %d 件、期待 1", len(nodes))
	}
	n := nodes[0]
	wantKeys := "author,changes,childCount,createdAt,deleted,generation,id,kind,moreChanges,parentId,stepChanges,title"
	if got := strings.Join(sortedKeys(n), ","); got != wantKeys {
		t.Errorf("節のキー = %s、期待 %s", got, wantKeys)
	}
	if v, has := n["parentId"]; !has || v != nil {
		t.Errorf("元の parentId = %v、期待 null", v)
	}
	if n["deleted"] != false || n["title"] != "肉じゃが" || asInt(n["generation"]) != 0 || asInt(n["childCount"]) != 0 {
		t.Errorf("節 = %v", n)
	}
	if asInt(dig(n, "author", "id")) != a.id || dig(n, "author", "displayName") != "ユーザー1" {
		t.Errorf("author = %v", n["author"])
	}
	assertISOUTC(t, n["createdAt"], "createdAt")
	if c := changesOf(t, n); len(c) != 0 {
		t.Errorf("元の changes = %v、期待 空", c)
	}
	if asInt(n["moreChanges"]) != 0 || asInt(n["stepChanges"]) != 0 {
		t.Errorf("moreChanges=%v stepChanges=%v、期待 0・0", n["moreChanges"], n["stepChanges"])
	}
}

// FM2・FM3：3 世代の木。親が先・generation の小さい順（同じなら id）。どの枝から呼んでも同じ家族
func TestArrange_FM2_FM3_TreeOrderAndSameFromAnyBranch(t *testing.T) {
	f := newFam(t)
	e := f.e
	fam := e.mustFamily(t, f.g)
	nodes := famNodes(t, fam)
	want := []int64{f.r, f.c1, f.c2, f.g}
	if got := nodeIDsOf(nodes); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("nodes の並び = %v、期待 %v（generation の小さい順、同じなら id の小さい順）", got, want)
	}
	parents := map[int64]any{f.r: nil, f.c1: f.r, f.c2: f.r, f.g: f.c1}
	counts := map[int64]int64{f.r: 2, f.c1: 1, f.c2: 0, f.g: 0}
	for _, n := range nodes {
		id := asInt(n["id"])
		if pv, wantNil := parents[id], parents[id] == nil; wantNil {
			if n["parentId"] != nil {
				t.Errorf("節 %d の parentId = %v、期待 null", id, n["parentId"])
			}
		} else if asInt(n["parentId"]) != pv.(int64) {
			t.Errorf("節 %d の parentId = %v、期待 %v", id, n["parentId"], pv)
		}
		if asInt(n["childCount"]) != counts[id] {
			t.Errorf("節 %d の childCount = %v、期待 %d", id, n["childCount"], counts[id])
		}
	}
	if asInt(fam["total"]) != 4 || fam["truncated"] != false {
		t.Errorf("total=%v truncated=%v、期待 4・false", fam["total"], fam["truncated"])
	}
	// FM3：どの枝から呼んでも、rootId も nodes も同じ。focusId だけちがう
	ref, _ := json.Marshal(nodes)
	for _, id := range want {
		got := e.mustFamily(t, id)
		if asInt(got["focusId"]) != id || asInt(got["rootId"]) != f.r || asInt(got["total"]) != 4 {
			t.Errorf("%d から呼んだ family = focusId %v rootId %v total %v", id, got["focusId"], got["rootId"], got["total"])
		}
		if b, _ := json.Marshal(famNodes(t, got)); string(b) != string(ref) {
			t.Errorf("%d から呼んだ nodes が、孫から呼んだものとちがう", id)
		}
	}
}

// FM4：changes は、その子と「その子の写し」の比べ。replaced は 1 つ。最大 3 つ、残りは moreChanges。stepChanges
func TestArrange_FM4_Changes(t *testing.T) {
	f := newFam(t)
	nodes := famNodes(t, f.e.mustFamily(t, f.r))
	c1 := nodeByID(nodes, f.c1)
	if got := changesOf(t, c1); fmt.Sprint(got) != fmt.Sprint([]string{"replaced|牛肉/200g|鶏肉/200g"}) {
		t.Errorf("C1 の changes = %v、期待 [replaced 牛肉→鶏肉]（removed の直後の added を 1 つにまとめる）", got)
	}
	if asInt(c1["moreChanges"]) != 0 || asInt(c1["stepChanges"]) != 0 {
		t.Errorf("C1 の moreChanges=%v stepChanges=%v、期待 0・0", c1["moreChanges"], c1["stepChanges"])
	}
	if got := changesOf(t, nodeByID(nodes, f.c2)); len(got) != 0 {
		t.Errorf("変えなかった C2 の changes = %v、期待 空", got)
	}
	// 孫は、孫と「C1 の写し（アレンジした時点の C1）」の比べ。元とは比べない
	g := nodeByID(nodes, f.g)
	if got := changesOf(t, g); fmt.Sprint(got) != fmt.Sprint([]string{"changed|玉ねぎ/1個|玉ねぎ/2個", "added|-|胡椒/少々"}) {
		t.Errorf("G の changes = %v", got)
	}
	if asInt(g["stepChanges"]) != 1 {
		t.Errorf("G の stepChanges = %v、期待 1（手順を 1 つ足した）", g["stepChanges"])
	}
	// removed・added は片側だけ
	added := g["changes"].([]any)[1].(map[string]any)
	if added["from"] != nil || added["to"] == nil {
		t.Errorf("added の from/to = %v/%v、期待 to だけ", added["from"], added["to"])
	}

	t.Run("4 つ以上は 3 つまで・残りは moreChanges（replaced は 1 つと数える）", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		root := asInt(e.recipeWith(t, a.access,
			[]map[string]any{ing("牛肉", "200g"), ing("玉ねぎ", "1個"), ing("醤油", "大さじ1")}, []string{"切る"})["id"])
		c := asInt(e.arrangeFrom(t, b.access, root, map[string]any{"ingredients": []map[string]any{
			ing("鶏肉", "200g"), ing("玉ねぎ", "1個"), ing("醤油", "大さじ2"), ing("砂糖", "大さじ1"), ing("胡椒", "少々")}})["id"])
		n := nodeByID(famNodes(t, e.mustFamily(t, root)), c)
		want := []string{"replaced|牛肉/200g|鶏肉/200g", "changed|醤油/大さじ1|醤油/大さじ2", "added|-|砂糖/大さじ1"}
		if got := changesOf(t, n); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("changes = %v、期待 %v", got, want)
		}
		if asInt(n["moreChanges"]) != 1 {
			t.Errorf("moreChanges = %v、期待 1", n["moreChanges"])
		}
	})
	t.Run("removed だけ・手順を減らした stepChanges", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		root := asInt(e.recipeWith(t, a.access, []map[string]any{ing("牛肉", "200g"), ing("塩", "少々")}, []string{"切る", "煮る"})["id"])
		c := asInt(e.arrangeFrom(t, b.access, root, map[string]any{
			"ingredients": []map[string]any{ing("牛肉", "200g")}, "steps": []string{"切る"}})["id"])
		n := nodeByID(famNodes(t, e.mustFamily(t, c)), c)
		if got := changesOf(t, n); fmt.Sprint(got) != fmt.Sprint([]string{"removed|塩/少々|-"}) {
			t.Errorf("changes = %v", got)
		}
		if asInt(n["stepChanges"]) != 1 {
			t.Errorf("stepChanges = %v、期待 1（減らした手順 1）", n["stepChanges"])
		}
	})
}

// FM5・PE4：途中の子を削除（孫が残る）。場所取りが元の下に付き、孫は場所取りの下
func TestArrange_FM5_PE4_MiddleChildDeleted(t *testing.T) {
	f := newFam(t)
	f.e.mustDelete(t, f.u2.access, f.c1)
	fam := f.e.mustFamily(t, f.g)
	nodes := famNodes(t, fam)
	ph := nodeByID(nodes, f.c1)
	if ph == nil {
		t.Fatalf("削除した C1 の場所取りがない: %v", nodeIDsOf(nodes))
	}
	if ph["deleted"] != true {
		t.Errorf("場所取りの deleted = %v、期待 true", ph["deleted"])
	}
	for _, k := range []string{"title", "author", "createdAt"} {
		if v, has := ph[k]; !has || v != nil {
			t.Errorf("場所取りの %s = %v（キーあり=%v）、期待 null", k, v, has)
		}
	}
	if arr, _ := ph["changes"].([]any); len(arr) != 0 {
		t.Errorf("場所取りの changes = %v、期待 空か null", ph["changes"])
	}
	if asInt(ph["parentId"]) != f.r {
		t.Errorf("場所取りの parentId = %v、期待 元 %d（場所取りの親はいちばん元）", ph["parentId"], f.r)
	}
	if asInt(ph["childCount"]) != 1 {
		t.Errorf("場所取りの childCount = %v、期待 1（実在の子）", ph["childCount"])
	}
	if g := nodeByID(nodes, f.g); g == nil || asInt(g["parentId"]) != f.c1 || g["deleted"] != false {
		t.Errorf("孫の節 = %v、期待 parentId %d（場所取りの下）", g, f.c1)
	}
	if nodeByID(nodes, f.c2) == nil || nodeByID(nodes, f.r) == nil {
		t.Errorf("元・きょうだいが消えた: %v", nodeIDsOf(nodes))
	}
	// 親が先：元 → 場所取り → 孫
	if !(indexOfID(nodes, f.r) < indexOfID(nodes, f.c1) && indexOfID(nodes, f.c1) < indexOfID(nodes, f.g)) {
		t.Errorf("並び = %v、親が子より先になっていない", nodeIDsOf(nodes))
	}
	if asInt(fam["total"]) != 3 || fam["rootDeleted"] != false {
		t.Errorf("total=%v rootDeleted=%v、期待 3（実在だけ）・false", fam["total"], fam["rootDeleted"])
	}
	// 孫の changes は、いなくなった C1 の写しではなく、孫自身の写しと比べるので、削除前と同じ
	if got := changesOf(t, nodeByID(nodes, f.g)); len(got) != 2 {
		t.Errorf("孫の changes = %v、削除の前後で変わらないはず", got)
	}
}

// FM6：元のレシピを削除。先頭が場所取り
func TestArrange_FM6_RootDeleted(t *testing.T) {
	f := newFam(t)
	f.e.mustDelete(t, f.u1.access, f.r)
	fam := f.e.mustFamily(t, f.g)
	if fam["rootDeleted"] != true || asInt(fam["rootId"]) != f.r {
		t.Errorf("rootDeleted=%v rootId=%v、期待 true・%d", fam["rootDeleted"], fam["rootId"], f.r)
	}
	nodes := famNodes(t, fam)
	if len(nodes) == 0 || asInt(nodes[0]["id"]) != f.r || nodes[0]["deleted"] != true || nodes[0]["parentId"] != nil {
		t.Fatalf("先頭の節 = %v、期待 元の場所取り（deleted true・parentId null）", nodes)
	}
	for _, id := range []int64{f.c1, f.c2} {
		if n := nodeByID(nodes, id); n == nil || asInt(n["parentId"]) != f.r {
			t.Errorf("節 %d = %v、期待 parentId %d", id, n, f.r)
		}
	}
	if asInt(fam["total"]) != 3 {
		t.Errorf("total = %v、期待 3", fam["total"])
	}
}

// FM7：家族が 101 件以上。実在 100 件＋focus の先祖。total は本当の件数。truncated。切れた枝は childCount で分かる
func TestArrange_FM7_Over100(t *testing.T) {
	noPostRateLimit(t) // 1 人で 100 件を超えて作る（投稿の速さの上限の話ではない）
	e := newTestEnv(t)
	a := e.signup(t, 1)
	root := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	var kids []int64
	for i := 0; i < 104; i++ {
		kids = append(kids, asInt(e.arrangeFrom(t, a.access, root, nil)["id"]))
	}
	last := kids[len(kids)-1]
	deep := asInt(e.arrangeFrom(t, a.access, last, nil)["id"]) // 世代 2。最初の 100 件には入らない
	const total = 106                                          // 元 1＋子 104＋孫 1

	t.Run("元から呼ぶ：実在がちょうど 100 件", func(t *testing.T) {
		f := e.mustFamily(t, root)
		nodes := famNodes(t, f)
		if asInt(f["total"]) != total || f["truncated"] != true {
			t.Errorf("total=%v truncated=%v、期待 %d・true", f["total"], f["truncated"], total)
		}
		if len(nodes) != 100 {
			t.Errorf("nodes = %d 件、期待 100", len(nodes))
		}
		// generation の小さい順、同じなら id の小さい順で先頭 100 件：元 + 子 99 件
		want := append([]int64{root}, kids[:99]...)
		if got := nodeIDsOf(nodes); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("先頭 100 件の並びが generation・id 順でない（先頭 5 件 %v）", got[:5])
		}
		// 切れた枝：元の childCount（104）が、nodes の中の子（99）より多い
		if asInt(nodes[0]["childCount"]) != 104 {
			t.Errorf("元の childCount = %v、期待 104", nodes[0]["childCount"])
		}
	})
	t.Run("深い枝から呼ぶ：focus と先祖は必ず入る", func(t *testing.T) {
		f := e.mustFamily(t, deep)
		nodes := famNodes(t, f)
		if asInt(f["total"]) != total || f["truncated"] != true {
			t.Errorf("total=%v truncated=%v", f["total"], f["truncated"])
		}
		for _, id := range []int64{deep, last, root} {
			if nodeByID(nodes, id) == nil {
				t.Errorf("節 %d（focus か先祖）が nodes に入っていない", id)
			}
		}
		// 先頭 100 件も入っている。足されるのは focus と先祖だけ（100 件＋最大 11 件）
		for _, id := range kids[:99] {
			if nodeByID(nodes, id) == nil {
				t.Fatalf("先頭 100 件のうち %d が入っていない", id)
			}
		}
		if len(nodes) < 101 || len(nodes) > 111 {
			t.Errorf("nodes = %d 件、期待 101〜111（100 件＋focus と先祖）", len(nodes))
		}
		// 親が先、子があと
		if indexOfID(nodes, last) > indexOfID(nodes, deep) {
			t.Errorf("子 %d が親 %d より先にある", deep, last)
		}
	})
}

// FM8：10 世代の木の一番下から呼ぶ。先祖 10 件が全部入る
func TestArrange_FM8_TenGenerations(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.chain(t, a.access, 10)
	f := e.mustFamily(t, ids[10])
	if got := nodeIDsOf(famNodes(t, f)); fmt.Sprint(got) != fmt.Sprint(ids) {
		t.Errorf("nodes = %v、期待 %v（先祖 10 件と自分）", got, ids)
	}
	if asInt(f["total"]) != 11 || f["truncated"] != false {
		t.Errorf("total=%v truncated=%v", f["total"], f["truncated"])
	}
}

// FM9：存在しない id・番号でない id・メソッド
func TestArrange_FM9_NotFoundAndMethods(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	e.mustFamily(t, id) // 対：実在すれば 200
	for _, target := range []string{
		"/api/recipes/99999/family", "/api/recipes/abc/family", "/api/recipes/99999999999999999999/family",
		"/api/recipes/0/family", "/api/recipes/-1/family",
	} {
		t.Run(target, func(t *testing.T) { assertErr(t, e.call("GET", target, nil, ""), 404, "not_found") })
	}
	for _, m := range []string{"POST", "PUT", "DELETE"} {
		t.Run(m, func(t *testing.T) {
			rec := e.call(m, rid(id)+"/family", map[string]any{}, a.access)
			assertErr(t, rec, 405, "method_not_allowed")
			if got := rec.Header().Get("Allow"); got != "GET" {
				t.Errorf("Allow = %q、期待 GET", got)
			}
		})
	}
	t.Run("削除したレシピの id は 404", func(t *testing.T) {
		gone := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		e.mustDelete(t, a.access, gone)
		assertErr(t, e.familyRec(gone), 404, "not_found")
	})
}

// FM11：件数を 20 件・100 件にして、DB の問い合わせの回数を数える。回数が増えない
func TestArrange_FM11_QueryCountDoesNotGrow(t *testing.T) {
	noPostRateLimit(t) // 件数を増やして問い合わせの回数を比べる（投稿の速さの上限の話ではない）
	measure := func(t *testing.T, n int) int64 {
		t.Helper()
		e, cnt := newCountingEnv(t)
		a := e.signup(t, 1)
		root := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		for i := 0; i < n; i++ {
			e.arrangeFrom(t, a.access, root, map[string]any{"ingredients": one(fmt.Sprintf("材料%d", i), "1個")})
		}
		before := atomic.LoadInt64(cnt)
		f := e.mustFamily(t, root)
		if len(famNodes(t, f)) != n+1 {
			t.Fatalf("nodes = %d 件、期待 %d", len(famNodes(t, f)), n+1)
		}
		return atomic.LoadInt64(cnt) - before
	}
	small := measure(t, 20)
	// 家族 100 件（元 1＋子 99）。子を 100 件にすると家族が 101 件になり、上限 100 件（FM7）で nodes が 100 件に切れるので、
	// 「nodes＝n+1」の確かめが成り立たない
	large := measure(t, 99)
	if small == 0 {
		t.Fatalf("（準備の失敗）問い合わせの数を数えられていない")
	}
	if large != small {
		t.Errorf("家系図の問い合わせの回数が 20 件で %d 回、100 件で %d 回。件数で増えてはいけない（1 件ごとに引き直さない）", small, large)
	}
}

// FM12：壊れた行（親が自分の番号・輪）。固まらない。200。同じレシピは 1 度だけ
func TestArrange_FM12_BrokenRowsDoNotHang(t *testing.T) {
	within := func(t *testing.T, f func()) {
		t.Helper()
		done := make(chan struct{})
		go func() { defer close(done); f() }()
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Fatal("家系図が返らない（輪で固まった）")
		}
	}
	unique := func(t *testing.T, nodes []map[string]any) {
		t.Helper()
		seen := map[int64]bool{}
		for _, id := range nodeIDsOf(nodes) {
			if seen[id] {
				t.Errorf("同じレシピ %d が 2 度出ている", id)
			}
			seen[id] = true
		}
	}
	t.Run("親が自分の番号", func(t *testing.T) {
		e, buf := lgEnv(t)
		a := e.signup(t, 1)
		id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		e.exec(t, "UPDATE recipes SET parent_recipe_id = ?, root_recipe_id = ?, base_snapshot = ? WHERE id = ?", id, id, `{"ingredients":[],"steps":[]}`, id)
		buf.Reset()
		within(t, func() {
			rec := e.familyRec(id)
			assertStatus(t, rec, 200)
			unique(t, famNodes(t, decodeMap(t, rec)["family"].(map[string]any)))
		})
		if len(lgLinesWithLevel(lgLines(t, buf), "ERROR")) < 1 {
			t.Errorf("ERROR のログが出ない。出力: %s", buf.String())
		}
	})
	t.Run("親をたどると輪（元と孫が互いに親）", func(t *testing.T) {
		e, buf := lgEnv(t)
		a := e.signup(t, 1)
		ids := e.chain(t, a.access, 2)
		e.exec(t, "UPDATE recipes SET parent_recipe_id = ?, base_snapshot = ? WHERE id = ?", ids[2], `{"ingredients":[],"steps":[]}`, ids[0])
		buf.Reset()
		for _, id := range ids {
			id := id
			within(t, func() {
				rec := e.familyRec(id)
				assertStatus(t, rec, 200)
				unique(t, famNodes(t, decodeMap(t, rec)["family"].(map[string]any)))
			})
		}
		if len(lgLinesWithLevel(lgLines(t, buf), "ERROR")) < 1 {
			t.Errorf("輪の行があるのに ERROR のログが出ない。出力: %s", buf.String())
		}
	})
}

// FM13：家系図の読み込みと、アレンジの投稿・削除が同時。500 にならない。親のない子の節が、先祖なしで途切れない
func TestArrange_FM13_ReadWhileWriting(t *testing.T) {
	noPostRateLimit(t) // 書きながら読むために多く作る（投稿の速さの上限の話ではない）
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	root := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	for round := 0; round < 5; round++ {
		// 子 4 件と、それぞれの孫 1 件。同時に、子を削除（孫は場所取りの下に残る）・新しい子を投稿・家系図を読む
		var kids []int64
		for i := 0; i < 4; i++ {
			c := asInt(e.arrangeFrom(t, b.access, root, nil)["id"])
			kids = append(kids, c)
			e.arrangeFrom(t, b.access, c, nil)
		}
		rootDetail := e.getRecipe(t, root)
		body := arrangeBody(rootDetail, nil)
		recs := runConcurrent(4+6+12, func(i int) *httptest.ResponseRecorder {
			switch {
			case i < 4:
				return e.deleteRecipe(b.access, kids[i])
			case i < 10:
				return e.postRecipe(b.access, body, fmt.Sprintf("k-fm13-%d-%d", round, i))
			default:
				return e.familyRec(root)
			}
		})
		for i, rec := range recs {
			switch {
			case i < 4:
				assertStatus(t, rec, 204)
			case i < 10:
				assertStatus(t, rec, 201)
			default:
				assertStatus(t, rec, 200)
				f := decodeMap(t, rec)["family"].(map[string]any)
				nodes := famNodes(t, f)
				ids := map[int64]bool{}
				for _, n := range nodes {
					ids[asInt(n["id"])] = true
				}
				for _, n := range nodes {
					if n["parentId"] == nil {
						continue
					}
					if !ids[asInt(n["parentId"])] {
						t.Fatalf("%d 回目：節 %d の parentId %v が nodes の中にない（読んだ瞬間の 1 つの状態になっていない）", round, asInt(n["id"]), n["parentId"])
					}
				}
			}
		}
	}
}

// 7 節：ログの route に /api/recipes/{id}/diff・/family を足す（足さないと unmatched で集計される）
func TestArrange_LogRoutes(t *testing.T) {
	e, buf := lgEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	cid := asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])
	for suffix, route := range map[string]string{"/diff": "/api/recipes/{id}/diff", "/family": "/api/recipes/{id}/family"} {
		t.Run(suffix, func(t *testing.T) {
			rec, line := lgDo(t, e, buf, "GET", rid(cid)+suffix, nil, "")
			assertStatus(t, rec, 200)
			if line["route"] != route {
				t.Errorf("route = %v、期待 %s", line["route"], route)
			}
		})
	}
}
