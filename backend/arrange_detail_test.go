package main

// 詳細の arrange 欄（DT1〜DT11）と、親の編集・削除の影響（PE1〜PE6）の落ちるテスト。
// 決まりは docs/api-design-arrange.md 4 節・docs/scenarios-arrange.md の 4.2・4.5 節。

import (
	"fmt"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
)

// arrangeKeys は、詳細の arrange 欄のキー（api-design-arrange.md 4 節）
var arrangeKeys = []string{"childCount", "familyAuthorCount", "familySize", "generation", "parentDeleted", "parentRecipeId", "parentTitle", "rootDeleted", "rootRecipeId"}

// arrangeKeysWithKind は、3-2 の PR ②で kind を足したあとの詳細の arrange 欄のキー（並べた順。docs/api-design-stage3.md の 3 節
// 「`arrange.kind`（詳細）と枝の `kind`（家系図）」）。arrangeKeys は「今までの 9 つ」として revenge_test.go の RV16 が使うので、別に持つ
var arrangeKeysWithKind = []string{"childCount", "familyAuthorCount", "familySize", "generation", "kind", "parentDeleted", "parentRecipeId", "parentTitle", "rootDeleted", "rootRecipeId"}

func sortedKeys(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// DT1・DT11：元のレシピ（子なし・家族 1 件）
func TestArrange_DT1_DT11_RootDetail(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	arr := arrOf(t, e.getRecipe(t, id))
	if got := sortedKeys(arr); strings.Join(got, ",") != strings.Join(arrangeKeysWithKind, ",") {
		t.Errorf("arrange のキー = %v、期待 %v", got, arrangeKeysWithKind)
	}
	if v, has := arr["parentRecipeId"]; !has || v != nil {
		t.Errorf("parentRecipeId = %v（キーあり=%v）、期待 null", v, has)
	}
	if v, has := arr["parentTitle"]; !has || v != nil {
		t.Errorf("parentTitle = %v、期待 null", v)
	}
	if arr["parentDeleted"] != false || arr["rootDeleted"] != false {
		t.Errorf("parentDeleted=%v rootDeleted=%v、期待 どちらも false", arr["parentDeleted"], arr["rootDeleted"])
	}
	if asInt(arr["rootRecipeId"]) != id || asInt(arr["generation"]) != 0 {
		t.Errorf("rootRecipeId=%v generation=%v、期待 %d と 0", arr["rootRecipeId"], arr["generation"], id)
	}
	if asInt(arr["childCount"]) != 0 || asInt(arr["familySize"]) != 1 || asInt(arr["familyAuthorCount"]) != 0 {
		t.Errorf("childCount=%v familySize=%v familyAuthorCount=%v、期待 0・1・0（DT11）", arr["childCount"], arr["familySize"], arr["familyAuthorCount"])
	}
}

// DT2：子の詳細
func TestArrange_DT2_ChildDetail(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	child := e.arrangeFrom(t, b.access, pid, nil)
	arr := arrOf(t, e.getRecipe(t, asInt(child["id"])))
	if arr["parentTitle"] != parent["title"] || asInt(arr["rootRecipeId"]) != pid || asInt(arr["generation"]) != 1 {
		t.Errorf("子の arrange = %v", arr)
	}
	for _, k := range []string{"familySize", "familyAuthorCount"} {
		if v, has := arr[k]; !has || v != nil {
			t.Errorf("子の %s = %v（キーあり=%v）、期待 null", k, v, has)
		}
	}
}

// DT3・PE1：親を編集（タイトルを変える）。子の parentTitle は新しくなり、子の 4 列は変わらない
func TestArrange_DT3_PE1_ParentEdited(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	child := e.arrangeFrom(t, b.access, pid, nil)
	cid := asInt(child["id"])
	colsBefore := e.arrCols(t, cid)
	snapBefore := e.queryString(t, "SELECT base_snapshot FROM recipes WHERE id = ?", cid)
	e.mustPut(t, a.access, pid, editBody(1, map[string]any{
		"title":       "親の新しいタイトル",
		"ingredients": []map[string]any{ing("全部ちがう材料", "1個")},
		"steps":       []string{"全部ちがう手順"},
	}))
	if got := arrOf(t, e.getRecipe(t, cid))["parentTitle"]; got != "親の新しいタイトル" {
		t.Errorf("子の parentTitle = %v、期待 新しいタイトル（いまの親のタイトル）", got)
	}
	if got := e.arrCols(t, cid); got != colsBefore {
		t.Errorf("親の編集で子の 親:元:世代 が %s から %s に変わった", colsBefore, got)
	}
	if got := e.queryString(t, "SELECT base_snapshot FROM recipes WHERE id = ?", cid); got != snapBefore {
		t.Errorf("親の編集で子の base_snapshot が変わった: %s", got)
	}
}

// DT4・PE2・PE3：親を削除。子は残り、詳細は 200。新しいレシピの番号は使い回さない
func TestArrange_DT4_PE2_PE3_ParentDeleted(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	child := e.arrangeFrom(t, b.access, pid, nil)
	cid := asInt(child["id"])
	colsBefore := e.arrCols(t, cid)
	e.mustDelete(t, a.access, pid)
	arr := arrOf(t, e.getRecipe(t, cid)) // 200
	if arr["parentDeleted"] != true {
		t.Errorf("parentDeleted = %v、期待 true", arr["parentDeleted"])
	}
	if v, has := arr["parentTitle"]; !has || v != nil {
		t.Errorf("parentTitle = %v、期待 null", v)
	}
	if asInt(arr["parentRecipeId"]) != pid {
		t.Errorf("parentRecipeId = %v、期待 %d のまま", arr["parentRecipeId"], pid)
	}
	if got := e.arrCols(t, cid); got != colsBefore {
		t.Errorf("親の削除で子の 親:元:世代 が %s から %s に変わった", colsBefore, got)
	}
	// PE3：新しい投稿の番号は、削除した番号より大きい。子ではない
	n := e.mustRecipe(t, a.access, validRecipe())
	if asInt(n["id"]) <= pid {
		t.Errorf("新しい番号 %v が削除した番号 %d 以下（使い回し）", n["id"], pid)
	}
	narr := arrOf(t, e.getRecipe(t, asInt(n["id"])))
	if v := narr["parentRecipeId"]; v != nil {
		t.Errorf("新しいレシピが %v の子に見える", v)
	}
}

// DT5：childCount は、実在する直接の子の数そのもの（足し引きしない）。作る・消す・同じ番号札 2 回・2 つのタブで同時
func TestArrange_DT5_ChildCountIsCounted(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	childCount := func() int64 { return asInt(arrOf(t, e.getRecipe(t, pid))["childCount"]) }
	check := func(t *testing.T, want int64) {
		t.Helper()
		if got := childCount(); got != want {
			t.Errorf("childCount = %d、期待 %d", got, want)
		}
		if n := int64(e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid)); n != want {
			t.Errorf("DB の子の数 = %d、期待 %d", n, want)
		}
	}
	check(t, 0)
	c1 := e.arrangeFrom(t, b.access, pid, nil)
	check(t, 1)
	// 同じ番号札で 2 回（2 回目は 200）：増えない
	body := arrangeBody(parent, nil)
	okMap(t, e.postRecipe(b.access, body, "k-dt5"), 201)
	okMap(t, e.postRecipe(b.access, body, "k-dt5"), 200)
	check(t, 2)
	// 2 つのタブから同時に 6 本
	recs := runConcurrent(6, func(i int) *httptest.ResponseRecorder {
		return e.postRecipe(b.access, body, fmt.Sprintf("k-dt5-tab-%d", i))
	})
	if got := statusCount(recs); got[201] != 6 {
		t.Fatalf("状態番号の数 = %v、期待 201 が 6", got)
	}
	check(t, 8)
	// 子を消す：減る。孫がいる子でも、直接の子の数だけ
	e.arrangeFrom(t, a.access, asInt(c1["id"]), nil) // c1 の孫（pid の直接の子ではない）
	check(t, 8)
	e.mustDelete(t, b.access, asInt(c1["id"]))
	check(t, 7)
}

// DT6・AR7：familyAuthorCount。同じ人は 1 人・元の作者は数えない・孫の作者も数える
func TestArrange_DT6_FamilyAuthorCount(t *testing.T) {
	e := newTestEnv(t)
	owner := e.signup(t, 1)
	ua := e.signup(t, 2)
	ub := e.signup(t, 3)
	root := asInt(e.mustRecipe(t, owner.access, validRecipe())["id"])
	var aKids []int64
	for i := 0; i < 3; i++ {
		aKids = append(aKids, asInt(e.arrangeFrom(t, ua.access, root, nil)["id"]))
	}
	e.arrangeFrom(t, ub.access, aKids[0], nil) // B の孫
	e.arrangeFrom(t, owner.access, root, nil)  // 元の作者自身（AR7）
	arr := arrOf(t, e.getRecipe(t, root))
	if asInt(arr["familySize"]) != 6 {
		t.Errorf("familySize = %v、期待 6（元 1＋A 3＋孫 1＋元の作者 1）", arr["familySize"])
	}
	if asInt(arr["familyAuthorCount"]) != 2 {
		t.Errorf("familyAuthorCount = %v、期待 2（A と B。元の作者は数えない）", arr["familyAuthorCount"])
	}
	if asInt(arr["childCount"]) != 4 {
		t.Errorf("childCount = %v、期待 4（直接の子：A 3＋元の作者 1）", arr["childCount"])
	}
}

// DT7：途中の子を削除（その下に孫がいる）。familySize は実在だけ。孫の作者は数える
func TestArrange_DT7_MiddleChildDeleted(t *testing.T) {
	e := newTestEnv(t)
	owner := e.signup(t, 1)
	ua := e.signup(t, 2)
	ub := e.signup(t, 3)
	root := asInt(e.mustRecipe(t, owner.access, validRecipe())["id"])
	c1 := asInt(e.arrangeFrom(t, ua.access, root, nil)["id"])
	g := asInt(e.arrangeFrom(t, ub.access, c1, nil)["id"])
	if arr := arrOf(t, e.getRecipe(t, root)); asInt(arr["familySize"]) != 3 || asInt(arr["familyAuthorCount"]) != 2 {
		t.Fatalf("（準備）削除前の familySize=%v familyAuthorCount=%v、期待 3・2", arr["familySize"], arr["familyAuthorCount"])
	}
	e.mustDelete(t, ua.access, c1)
	arr := arrOf(t, e.getRecipe(t, root))
	if asInt(arr["familySize"]) != 2 {
		t.Errorf("familySize = %v、期待 2（削除した子は数えない・孫は数える）", arr["familySize"])
	}
	if asInt(arr["familyAuthorCount"]) != 1 {
		t.Errorf("familyAuthorCount = %v、期待 1（実在する孫の作者 B だけ）", arr["familyAuthorCount"])
	}
	if asInt(arr["childCount"]) != 0 {
		t.Errorf("childCount = %v、期待 0（直接の子は削除済み）", arr["childCount"])
	}
	garr := arrOf(t, e.getRecipe(t, g))
	if garr["parentDeleted"] != true || asInt(garr["rootRecipeId"]) != root || garr["rootDeleted"] != false {
		t.Errorf("孫の arrange = %v、期待 parentDeleted true・元 %d・rootDeleted false", garr, root)
	}
}

// DT8：元のレシピを削除（子が残る）
func TestArrange_DT8_RootDeleted(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	c := asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])
	g := asInt(e.arrangeFrom(t, b.access, c, nil)["id"])
	e.mustDelete(t, a.access, pid)
	for name, id := range map[string]int64{"子": c, "孫": g} {
		arr := arrOf(t, e.getRecipe(t, id)) // 200
		if arr["rootDeleted"] != true || asInt(arr["rootRecipeId"]) != pid {
			t.Errorf("%s の arrange = %v、期待 rootDeleted true・rootRecipeId %d のまま", name, arr, pid)
		}
	}
	if arrOf(t, e.getRecipe(t, g))["parentDeleted"] != false {
		t.Errorf("孫の親（子）は実在するのに parentDeleted が真")
	}
}

// DT9・DT10：投稿・編集の返事にも arrange が入る／今ある欄は変わらない・一覧の 1 件には入らない
func TestArrange_DT9_DT10_ShapeOfResponses(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	posted := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201))
	cid := asInt(posted["id"])
	put := e.mustPut(t, b.access, cid, editBody(1, map[string]any{"title": "編集後"}))
	got := e.getRecipe(t, cid)
	// photo は 3-5 で足した欄（docs/photo-design.md の 3 節。作成・編集の返事にも付ける＝photos_helpers_test.go の D12）
	wantTop := []string{"arrange", "author", "cookingMinutes", "createdAt", "description", "id", "ingredients", "photo", "servings", "steps", "title", "updatedAt", "version"}
	for name, r := range map[string]map[string]any{"投稿の返事": posted, "編集の返事": put, "詳細": got} {
		if keys := sortedKeys(r); strings.Join(keys, ",") != strings.Join(wantTop, ",") {
			t.Errorf("%s の recipe のキー = %v、期待 %v（今ある欄は変えず arrange だけ足す）", name, keys, wantTop)
		}
		if keys := sortedKeys(arrOf(t, r)); strings.Join(keys, ",") != strings.Join(arrangeKeysWithKind, ",") {
			t.Errorf("%s の arrange のキー = %v、期待 %v", name, keys, arrangeKeysWithKind)
		}
	}
	if asInt(arrOf(t, put)["parentRecipeId"]) != pid || asInt(arrOf(t, put)["generation"]) != 1 {
		t.Errorf("編集の返事の arrange が子のものでない: %v", put["arrange"])
	}
	items, _, _ := e.listItems(t, "")
	if len(items) == 0 {
		t.Fatal("一覧が空")
	}
	for _, it := range items {
		if _, has := it["arrange"]; has {
			t.Errorf("一覧の 1 件に arrange が入っている: %v", it)
		}
	}
}

// PE4：子を削除。親・きょうだい・孫は残る
func TestArrange_PE4_ChildDeletedKeepsOthers(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	c1 := asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])
	c2 := asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])
	g := asInt(e.arrangeFrom(t, b.access, c1, nil)["id"])
	e.mustDelete(t, b.access, c1)
	for _, id := range []int64{pid, c2, g} {
		e.getRecipe(t, id) // 200
	}
	if asInt(arrOf(t, e.getRecipe(t, pid))["childCount"]) != 1 {
		t.Errorf("親の childCount が 1 でない")
	}
	_ = a
}

// PE5：子を削除しても、同じ番号札で送り直したら 404（作り直さない）
func TestArrange_PE5_ResendAfterChildDeleted(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	body := arrangeBody(parent, nil)
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, body, "k-pe5"), 201))
	e.mustDelete(t, b.access, asInt(r["id"]))
	before := e.counts(t)
	assertErr(t, e.postRecipe(b.access, body, "k-pe5"), 404, "not_found")
	if got := e.counts(t); got != before {
		t.Errorf("404 なのに DB が変わった")
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid); n != 0 {
		t.Errorf("作り直された（子が %d 件）", n)
	}
}

// PE6：子が多数いる親の削除は 204（確認の画面は画面の仕事）。子は全部残る
func TestArrange_PE6_DeleteParentWithManyChildren(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	for i := 0; i < 12; i++ {
		e.arrangeFrom(t, b.access, pid, nil)
	}
	e.mustDelete(t, a.access, pid)
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid); n != 12 {
		t.Errorf("子が %d 件、期待 12 件のまま", n)
	}
	e.assertNoOrphans(t)
}

// 壊れた行（api-design-arrange.md 2.5 節）：詳細は 200
func TestArrange_BrokenRows_DetailStays200(t *testing.T) {
	t.Run("親が自分の番号（輪）：元のレシピとして扱う", func(t *testing.T) {
		e, buf := lgEnv(t)
		a := e.signup(t, 1)
		id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		e.exec(t, "UPDATE recipes SET parent_recipe_id = ?, root_recipe_id = ?, base_snapshot = ? WHERE id = ?", id, id, `{"ingredients":[],"steps":[]}`, id)
		buf.Reset()
		arr := arrOf(t, e.getRecipe(t, id))
		if v := arr["parentRecipeId"]; v != nil {
			t.Errorf("parentRecipeId = %v、期待 null（元のレシピとして扱う）", v)
		}
		assertErr(t, e.diffRec(id), 404, "not_found")
		e.mustFamily(t, id) // 家系図も 200
		// ログに ERROR（設計書は「1 行」とだけ書き、どの道で何回かは決めていない。詳細・差分・家系図を通して 1 行以上）
		if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) < 1 {
			t.Errorf("壊れた行（親が自分の番号）で ERROR の行が出ない。出力: %s", buf.String())
		}
	})
	t.Run("root_recipe_id が NULL なのに parent_recipe_id がある：親の番号で代用", func(t *testing.T) {
		e, _, b, parent := arrSetup(t)
		pid := asInt(parent["id"])
		cid := asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])
		e.exec(t, "UPDATE recipes SET root_recipe_id = NULL WHERE id = ?", cid)
		arr := arrOf(t, e.getRecipe(t, cid))
		if asInt(arr["rootRecipeId"]) != pid {
			t.Errorf("rootRecipeId = %v、期待 親の番号 %d で代用", arr["rootRecipeId"], pid)
		}
		f := e.mustFamily(t, cid)
		if asInt(f["rootId"]) != pid {
			t.Errorf("family.rootId = %v、期待 %d（親を元として扱う）", f["rootId"], pid)
		}
	})
	t.Run("base_snapshot が壊れていても詳細は 200", func(t *testing.T) {
		e, _, b, parent := arrSetup(t)
		cid := asInt(e.arrangeFrom(t, b.access, asInt(parent["id"]), nil)["id"])
		e.exec(t, "UPDATE recipes SET base_snapshot = ? WHERE id = ?", `{"ingredients":`, cid)
		arrOf(t, e.getRecipe(t, cid))
	})
}
