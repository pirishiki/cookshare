package main

// アレンジの投稿（POST /api/recipes に parentRecipeId・parentVersion・parentCopy を足したもの）の落ちるテスト。
// 場面は docs/scenarios-arrange.md の ST1〜ST13（状態の組み合わせ表）・AR1〜AR40。道は docs/api-design-arrange.md 2・3 節。
// 実装がまだ無いので、どれも「実行時に」落ちる（HTTP の入口だけを使う）。

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// AR1〜AR7：正しいアレンジ
// ---------------------------------------------------------------------------

// AR1・ST12：他人のレシピを親に、正しい parentVersion つきで投稿する
func TestArrange_AR1_ST12_ArrangeOthersRecipe(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	over := map[string]any{
		"title":       "鶏肉の肉じゃが",
		"ingredients": []map[string]any{ing("鶏もも肉", "300g"), ing("カレー粉", "小さじ2")},
		"steps":       []string{"切る", "炒める", "煮る"},
	}
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, over), nextKey()), 201))
	arr := arrOf(t, r)
	if asInt(arr["parentRecipeId"]) != pid {
		t.Errorf("arrange.parentRecipeId = %v、期待 %d", arr["parentRecipeId"], pid)
	}
	if arr["parentDeleted"] != false {
		t.Errorf("arrange.parentDeleted = %v、期待 false", arr["parentDeleted"])
	}
	if arr["parentTitle"] != parent["title"] {
		t.Errorf("arrange.parentTitle = %v、期待 %v", arr["parentTitle"], parent["title"])
	}
	if asInt(arr["rootRecipeId"]) != pid || asInt(arr["generation"]) != 1 {
		t.Errorf("rootRecipeId=%v generation=%v、期待 %d と 1", arr["rootRecipeId"], arr["generation"], pid)
	}
	if arr["rootDeleted"] != false {
		t.Errorf("arrange.rootDeleted = %v、期待 false", arr["rootDeleted"])
	}
	// 子は元（親）でないので、家族の数は null
	for _, k := range []string{"familySize", "familyAuthorCount"} {
		if v, has := arr[k]; !has || v != nil {
			t.Errorf("子の arrange.%s = %v（キーあり=%v）、期待 null", k, v, has)
		}
	}
	// 子の author は投稿した人（b）
	if asInt(dig(r, "author", "id")) != b.id {
		t.Errorf("author.id = %v、期待 %d", dig(r, "author", "id"), b.id)
	}
	cid := asInt(r["id"])
	if got := e.arrCols(t, cid); got != wantCols(pid, pid, 1) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s", got, wantCols(pid, pid, 1))
	}
	// 写しは、子が変えた内容ではなく、親の材料・手順と同じ順・同じ文字
	e.assertSnapshotOf(t, cid, parent)
	// 親は変わらない
	if got := e.getRecipe(t, pid); asInt(got["version"]) != 1 || got["title"] != parent["title"] {
		t.Errorf("アレンジしたら親が変わった: %v", got)
	}
	_ = a
}

// AR2：子をさらに親にして投稿（孫）。元の番号は、子の番号ではなく、いちばん元の番号
func TestArrange_AR2_Grandchild(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	child := e.arrangeFrom(t, b.access, pid, map[string]any{
		"ingredients": []map[string]any{ing("鶏もも肉", "300g")},
		"steps":       []string{"焼く"},
	})
	cid := asInt(child["id"])
	grand := e.arrangeFrom(t, b.access, cid, nil)
	gid := asInt(grand["id"])
	arr := arrOf(t, grand)
	if asInt(arr["generation"]) != 2 || asInt(arr["rootRecipeId"]) != pid || asInt(arr["parentRecipeId"]) != cid {
		t.Errorf("孫の arrange = %v、期待 世代 2・元 %d・親 %d", arr, pid, cid)
	}
	if got := e.arrCols(t, gid); got != wantCols(cid, pid, 2) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s", got, wantCols(cid, pid, 2))
	}
	// 孫の写しは、子の材料・手順（元のレシピのものではない）
	e.assertSnapshotOf(t, gid, e.getRecipe(t, cid))
}

// AR3・ST13：parentRecipeId なしの投稿（今までどおり）。DB の 3 列は NULL、世代 0
func TestArrange_AR3_ST13_PlainPostHasNoParent(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	r := e.mustRecipe(t, a.access, validRecipe())
	id := asInt(r["id"])
	if got := e.queryString(t, `SELECT IFNULL(CAST(parent_recipe_id AS TEXT), 'NULL') || '|' || IFNULL(CAST(root_recipe_id AS TEXT), 'NULL') || '|' || IFNULL(base_snapshot, 'NULL') || '|' || CAST(generation AS TEXT) FROM recipes WHERE id = ?`, id); got != "NULL|NULL|NULL|0" {
		t.Errorf("元のレシピの DB の 親|元|写し|世代 = %s、期待 NULL|NULL|NULL|0", got)
	}
	arr := arrOf(t, e.getRecipe(t, id))
	if asInt(arr["rootRecipeId"]) != id {
		t.Errorf("元のレシピの arrange.rootRecipeId = %v、期待 自分の番号 %d（null にしない）", arr["rootRecipeId"], id)
	}
	if v, has := arr["parentRecipeId"]; !has || v != nil {
		t.Errorf("元のレシピの arrange.parentRecipeId = %v（キーあり=%v）、期待 null", v, has)
	}
	if asInt(arr["generation"]) != 0 {
		t.Errorf("generation = %v、期待 0", arr["generation"])
	}
}

// AR4：本文に baseSnapshot・rootRecipeId・generation・parent・id・author などを足しても無視される
func TestArrange_AR4_ClientColumnsIgnored(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	body := arrangeBody(parent, map[string]any{
		"baseSnapshot":     map[string]any{"ingredients": []map[string]any{ing("偽", "偽")}, "steps": []string{"偽"}},
		"base_snapshot":    `{"ingredients":[],"steps":[]}`,
		"rootRecipeId":     9999,
		"root_recipe_id":   9999,
		"generation":       7,
		"parent":           map[string]any{"id": 1},
		"parent_recipe_id": 5,
		"id":               9999,
		"author":           map[string]any{"id": 1, "username": "x", "displayName": "x"},
	})
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, body, nextKey()), 201))
	cid := asInt(r["id"])
	if cid == 9999 {
		t.Errorf("本文の id が使われた")
	}
	if asInt(dig(r, "author", "id")) != b.id {
		t.Errorf("author が本文のものになった: %v", r["author"])
	}
	if got := e.arrCols(t, cid); got != wantCols(pid, pid, 1) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s（本文の値が使われた）", got, wantCols(pid, pid, 1))
	}
	e.assertSnapshotOf(t, cid, parent)
}

// AR5・AR6・AR7：親と同じ内容でも止めない／同じ人が同じ親を別の番号札で 2 回／自分のレシピのアレンジ
func TestArrange_AR5_AR6_AR7_SameContentTwiceAndOwn(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	t.Run("AR5 親と同じ内容", func(t *testing.T) {
		r := e.arrangeFrom(t, b.access, pid, nil)
		if asInt(arrOf(t, r)["generation"]) != 1 {
			t.Errorf("同じ内容のアレンジが作れていない: %v", r)
		}
		d := e.mustDiff(t, asInt(r["id"]))
		if d["same"] != true {
			t.Errorf("親と同じ内容なのに diff.same = %v、期待 true", d["same"])
		}
	})
	t.Run("AR6 同じ人が同じ親を別の番号札で 2 回", func(t *testing.T) {
		r1 := e.arrangeFrom(t, b.access, pid, nil)
		r2 := e.arrangeFrom(t, b.access, pid, nil)
		if asInt(r1["id"]) == asInt(r2["id"]) {
			t.Errorf("別の番号札なのに同じレシピが返った: %v", r1["id"])
		}
	})
	t.Run("AR7 自分のレシピをアレンジ（親の本人でも他人でも返事の形は同じ）", func(t *testing.T) {
		r := e.arrangeFrom(t, a.access, pid, nil)
		if asInt(arrOf(t, r)["parentRecipeId"]) != pid || asInt(dig(r, "author", "id")) != a.id {
			t.Errorf("自分のレシピのアレンジ: %v", r)
		}
	})
}

// ---------------------------------------------------------------------------
// ST6・ST7・AR8・AR33c：親が見つからない（404）
// ---------------------------------------------------------------------------

func TestArrange_AR8_ST6_ST7_ParentNotFound(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	seq := e.count(t, "SELECT seq FROM sqlite_sequence WHERE name = 'recipes'")
	before := e.counts(t)
	assertNotFound := func(t *testing.T, rec *httptest.ResponseRecorder) {
		t.Helper()
		fields := assertErr(t, rec, 404, "not_found")
		if fields["parentRecipeId"] != msgParentNotFound {
			t.Errorf("fields.parentRecipeId = %q、期待 %q", fields["parentRecipeId"], msgParentNotFound)
		}
		if got := e.counts(t); got != before {
			t.Errorf("404 なのに DB が変わった。前: %s 後: %s", before, got)
		}
	}
	for _, offset := range []int{1, 1000} {
		unused := int64(seq + offset)
		missing := withOver(parent, map[string]any{"id": unused})
		t.Run(fmt.Sprintf("ST6 一度も使われていない番号（最大+%d）・parentCopy あり", offset), func(t *testing.T) {
			assertNotFound(t, e.postRecipe(b.access, arrangeBody(missing, nil), "k-unused"))
		})
		t.Run(fmt.Sprintf("ST6 一度も使われていない番号（最大+%d）・parentCopy なし", offset), func(t *testing.T) {
			assertNotFound(t, e.postRecipe(b.access, arrangeBody(missing, map[string]any{"parentCopy": omit{}}), "k-unused"))
		})
	}
	t.Run("ST6 番号札を使い切らない：同じ番号札で普通の投稿が 201", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, validRecipe(), "k-unused"), 201)
	})
	t.Run("ST7・AR33c 削除済みの親で parentCopy なし", func(t *testing.T) {
		gone := e.mustRecipe(t, a.access, validRecipe())
		detail := e.getRecipe(t, asInt(gone["id"]))
		e.mustDelete(t, a.access, asInt(gone["id"]))
		before = e.counts(t)
		assertNotFound(t, e.postRecipe(b.access, arrangeBody(detail, map[string]any{"parentCopy": omit{}}), "k-deleted-nocopy"))
		// null は「ない」と同じ
		assertNotFound(t, e.postRecipe(b.access, arrangeBody(detail, map[string]any{"parentCopy": nil}), "k-deleted-nullcopy"))
	})
	t.Run("AR1 との対：同じ形で親が実在すれば 201", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201)
	})
}

// ---------------------------------------------------------------------------
// ST4・AR9〜AR12：parentRecipeId・parentVersion の形
// ---------------------------------------------------------------------------

func TestArrange_AR9_BadParentRecipeID(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	before := e.counts(t)
	cases := []struct{ name, raw string }{
		{"0", `0`},
		{"-1", `-1`},
		{"小数 1.5", `1.5`},
		{"文字 \"7\"", `"7"`},
		{"本物の番号を文字にしたもの", fmt.Sprintf(`"%d"`, pid)},
		{"true", `true`},
		{"空の配列", `[]`},
		{"番号の入った配列", fmt.Sprintf(`[%d]`, pid)},
		{"空のオブジェクト", `{}`},
		{"1e3", `1e3`},
		{"int64 を超える", `9223372036854775808`},
		{"とても大きい", `99999999999999999999999`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			body := rawWith(t, arrangeBody(parent, nil), "parentRecipeId", c.raw)
			rec := e.postRecipe(b.access, body, "k-bad-pid")
			assertFieldErr(t, rec, "parentRecipeId", msgParentBadID)
			if got := e.counts(t); got != before {
				t.Errorf("400 なのに DB が変わった。前: %s 後: %s", before, got)
			}
		})
	}
	t.Run("番号札を使い切らない", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-bad-pid"), 201)
	})
}

// AR10：parentRecipeId が null だけ（parentVersion・parentCopy なし）は、今までどおりの投稿
func TestArrange_AR10_NullParentIsPlainPost(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	body := withOver(validRecipe(), map[string]any{"parentRecipeId": nil})
	r := recipeOf(t, okMap(t, e.postRecipe(a.access, body, nextKey()), 201))
	if got := e.arrCols(t, asInt(r["id"])); got != "NULL:NULL:0" {
		t.Errorf("DB の 親:元:世代 = %s、期待 NULL:NULL:0", got)
	}
}

func TestArrange_AR11_BadParentVersion(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	before := e.counts(t)
	cases := []struct{ name, raw string }{
		{"0", `0`},
		{"-1", `-1`},
		{"小数 1.5", `1.5`},
		{"文字 \"1\"", `"1"`},
		{"true", `true`},
		{"null", `null`},
		{"配列", `[1]`},
		{"int64 を超える", `9223372036854775808`},
	}
	check := func(t *testing.T, body any) {
		t.Helper()
		assertFieldErr(t, e.postRecipe(b.access, body, "k-bad-ver"), "parentVersion", msgParentBadVersion)
		if got := e.counts(t); got != before {
			t.Errorf("400 なのに DB が変わった。前: %s 後: %s", before, got)
		}
	}
	t.Run("欄なし", func(t *testing.T) { check(t, arrangeBody(parent, map[string]any{"parentVersion": omit{}})) })
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) { check(t, rawWith(t, arrangeBody(parent, nil), "parentVersion", c.raw)) })
	}
}

// AR12：parentVersion があるのに parentRecipeId がない（null も「ない」）
func TestArrange_AR12_VersionWithoutParent(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	before := e.counts(t)
	base := arrangeBody(parent, map[string]any{"parentCopy": omit{}}) // parentCopy も無いので、欄は parentVersion だけが問題
	for name, over := range map[string]map[string]any{
		"parentRecipeId なし":     {"parentRecipeId": omit{}},
		"parentRecipeId が null": {"parentRecipeId": nil},
	} {
		t.Run(name, func(t *testing.T) {
			body := withOver(base, over)
			assertFieldErr(t, e.postRecipe(b.access, body, "k-ver-only"), "parentVersion", msgParentNoID)
			if got := e.counts(t); got != before {
				t.Errorf("400 なのに DB が変わった。前: %s 後: %s", before, got)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// ST11・AR13・AR14：親が先に更新された（409）
// ---------------------------------------------------------------------------

func TestArrange_AR13_AR14_ST11_ParentVersionConflict(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	// 親を編集して version を 2 にする
	e.mustPut(t, a.access, pid, editBody(1, map[string]any{"title": "親の新しいタイトル"}))
	before := e.counts(t)

	check := func(t *testing.T, body any) map[string]any {
		t.Helper()
		rec := e.postRecipe(b.access, body, "k-conflict")
		assertStatus(t, rec, 409)
		assertJSONHeader(t, rec)
		m := decodeMap(t, rec)
		for k := range m {
			if k != "code" && k != "detail" && k != "parent" {
				t.Errorf("409 の返事に決まりにないキー %q がある（編集の 409 の recipe とは別の名前 parent にする）", k)
			}
		}
		if m["code"] != "conflict" {
			t.Errorf("code = %v、期待 conflict", m["code"])
		}
		if d, _ := m["detail"].(string); !strings.Contains(d, msgParentConflict) {
			t.Errorf("detail = %q、「%s」をふくむはず", d, msgParentConflict)
		}
		p, ok := m["parent"].(map[string]any)
		if !ok {
			t.Fatalf("409 に parent（親のいまの詳細）がない: %v", m)
		}
		if asInt(p["version"]) != 2 || p["title"] != "親の新しいタイトル" {
			t.Errorf("parent がいまの親でない: version=%v title=%v", p["version"], p["title"])
		}
		if got := e.counts(t); got != before {
			t.Errorf("409 なのに DB が変わった。前: %s 後: %s", before, got)
		}
		return p
	}

	t.Run("AR13 古い版（1）で送る（parentCopy があっても 409）", func(t *testing.T) {
		p := check(t, arrangeBody(parent, nil))
		// 409 の parent の版で送り直せば 201（番号札も使い切っていない）
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(p, nil), "k-conflict"), 201))
		e.assertSnapshotOf(t, asInt(r["id"]), p)
	})
	t.Run("AR14 手元の版のほうが大きくても 409", func(t *testing.T) {
		// 親をもう 1 回編集して、まだ送っていない状態にそろえる
		cur := e.getRecipe(t, pid)
		before = e.counts(t)
		check2 := withOver(arrangeBody(cur, nil), map[string]any{"parentVersion": asInt(cur["version"]) + 5})
		rec := e.postRecipe(b.access, check2, "k-conflict-big")
		assertStatus(t, rec, 409)
		if got := e.counts(t); got != before {
			t.Errorf("409 なのに DB が変わった")
		}
	})
}

// ---------------------------------------------------------------------------
// ST10・AR15・AR29：世代の上限
// ---------------------------------------------------------------------------

func TestArrange_AR15_AR29_ST10_GenerationLimit(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.chain(t, a.access, 10) // 世代 0〜10。10 世代目まで作れる
	if len(ids) != 11 {
		t.Fatalf("鎖の長さ = %d、期待 11", len(ids))
	}
	last := ids[10]
	if asInt(arrOf(t, e.getRecipe(t, last))["generation"]) != 10 {
		t.Fatalf("10 世代目の generation が 10 でない")
	}
	before := e.counts(t)
	parent := e.getRecipe(t, last)
	for name, body := range map[string]map[string]any{
		"parentCopy あり": arrangeBody(parent, nil),
		"parentCopy なし": arrangeBody(parent, map[string]any{"parentCopy": omit{}}),
	} {
		t.Run("11 世代目は 400："+name, func(t *testing.T) {
			assertFieldErr(t, e.postRecipe(a.access, body, "k-gen11"), "parentRecipeId", msgParentTooDeep)
			if got := e.counts(t); got != before {
				t.Errorf("400 なのに DB が変わった")
			}
		})
	}
	t.Run("世代の上限に当たっても、その家族の家系図は 200", func(t *testing.T) {
		f := e.mustFamily(t, last)
		if len(famNodes(t, f)) != 11 {
			t.Errorf("nodes = %d 件、期待 11", len(famNodes(t, f)))
		}
	})
	t.Run("バージョンが合わない親と世代の上限が重なったら、世代の 400 が先（3.1 節の順）", func(t *testing.T) {
		stale := withOver(arrangeBody(parent, nil), map[string]any{"parentVersion": 99})
		assertFieldErr(t, e.postRecipe(a.access, stale, "k-gen11-stale"), "parentRecipeId", msgParentTooDeep)
	})
}

// ---------------------------------------------------------------------------
// ST1・ST2・AR16〜AR18：番号札（2 回押し）
// ---------------------------------------------------------------------------

func TestArrange_AR16_AR17_AR18_ST1_ST2_IdempotencyKey(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	other := e.mustRecipe(t, a.access, validRecipe()) // 別の親
	otherDetail := e.getRecipe(t, asInt(other["id"]))

	first := okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-idem"), 201)
	cid := asInt(recipeOf(t, first)["id"])
	children := func() int {
		return e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid)
	}

	t.Run("AR16 同じ番号札で 2 回目は 200（子は 1 件）。内容は 1 回目の子のいま", func(t *testing.T) {
		// 1 回目のあとに子が編集されたら、2 回目の返事は編集後の内容
		e.mustPut(t, b.access, cid, editBody(1, map[string]any{"title": "子の編集後"}))
		m := okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-idem"), 200)
		r := recipeOf(t, m)
		if asInt(r["id"]) != cid || r["title"] != "子の編集後" || asInt(r["version"]) != 2 {
			t.Errorf("200 の内容 = id %v title %v version %v、期待 id %d・編集後・version 2", r["id"], r["title"], r["version"], cid)
		}
		if n := children(); n != 1 {
			t.Errorf("子が %d 件、期待 1", n)
		}
	})
	t.Run("AR17 別の親を指定しても 200（最初の子）", func(t *testing.T) {
		m := okMap(t, e.postRecipe(b.access, arrangeBody(otherDetail, nil), "k-idem"), 200)
		if asInt(recipeOf(t, m)["id"]) != cid {
			t.Errorf("最初の子と別のものが返った: %v", m)
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", asInt(other["id"])); n != 0 {
			t.Errorf("別の親の子が %d 件できた", n)
		}
	})
	t.Run("ST1 本文が壊れていても・親の版が進んでいても 200", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, `{"title":`, "k-idem"), 200)
		okMap(t, e.postRecipe(b.access, withOver(arrangeBody(parent, nil), map[string]any{"parentVersion": 99, "parentRecipeId": 424242}), "k-idem"), 200)
	})
	t.Run("AR18 1 回目のあとに親が削除されても 200", func(t *testing.T) {
		e.mustDelete(t, a.access, pid)
		m := okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-idem"), 200)
		if asInt(recipeOf(t, m)["id"]) != cid {
			t.Errorf("親の削除のあとに別のものが返った: %v", m)
		}
		if n := children(); n != 1 {
			t.Errorf("子が %d 件、期待 1", n)
		}
	})
	t.Run("ST2・AR18 1 回目のあとに子が削除されたら 404（作り直さない）", func(t *testing.T) {
		e.mustDelete(t, b.access, cid)
		before := e.counts(t)
		assertErr(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-idem"), 404, "not_found")
		if got := e.counts(t); got != before {
			t.Errorf("404 なのに DB が変わった")
		}
	})
}

// ---------------------------------------------------------------------------
// AR19〜AR22・AR40：同時に動いたとき
// ---------------------------------------------------------------------------

// AR19：同じ番号札で同時に 40 本（同じ親）。201 が 1 つ、残りは 200、子は 1 件、500 なし
func TestArrange_AR19_SameKeyConcurrent(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	body := arrangeBody(parent, nil)
	recs := runConcurrent(40, func(i int) *httptest.ResponseRecorder {
		return e.postRecipe(b.access, body, "k-race19")
	})
	if got := statusCount(recs); got[201] != 1 || got[200] != 39 {
		t.Errorf("状態番号の数 = %v、期待 201 が 1・200 が 39", got)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid); n != 1 {
		t.Errorf("子が %d 件、期待 1", n)
	}
}

// AR20：別の番号札で同じ親に同時に 2 本。両方 201、子 2 件、childCount が 2
func TestArrange_AR20_DifferentKeysConcurrent(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	body := arrangeBody(parent, nil)
	recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
		return e.postRecipe(b.access, body, fmt.Sprintf("k-race20-%d", i))
	})
	if got := statusCount(recs); got[201] != 2 {
		t.Errorf("状態番号の数 = %v、期待 201 が 2", got)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid); n != 2 {
		t.Errorf("子が %d 件、期待 2", n)
	}
	if got := asInt(arrOf(t, e.getRecipe(t, pid))["childCount"]); got != 2 {
		t.Errorf("childCount = %d、期待 2", got)
	}
}

// AR21：アレンジの投稿（parentCopy つき）と親の削除を同時に。どちらが先でも 201。root が空の行はできない。
// ここは同時に流すだけ（先後はその回しだい）。「投稿が先」「削除が先」を 1 回ずつ確かめるのは、
// arrange_review_test.go の TestArrangeReview4_PostAndParentDeleteOrdered（hook で順を固定する）
func TestArrange_AR21_PostAndDeleteParentConcurrent(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	for round := 0; round < 15; round++ {
		created := e.mustRecipe(t, a.access, validRecipe())
		pid := asInt(created["id"])
		parent := e.getRecipe(t, pid)
		body := arrangeBody(parent, nil)
		key := fmt.Sprintf("k-race21-%d", round)
		recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
			if i == 0 {
				return e.postRecipe(b.access, body, key)
			}
			return e.deleteRecipe(a.access, pid)
		})
		assertStatus(t, recs[0], 201)
		assertStatus(t, recs[1], 204)
		cid := asInt(recipeOf(t, decodeMap(t, recs[0]))["id"])
		if got := e.arrCols(t, cid); got != wantCols(pid, pid, 1) {
			t.Fatalf("%d 回目：DB の 親:元:世代 = %s、期待 %s", round, got, wantCols(pid, pid, 1))
		}
		e.assertSnapshotOf(t, cid, parent) // 投稿が先でも削除が先でも、写しは同じ内容
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id IS NOT NULL AND root_recipe_id IS NULL"); n != 0 {
		t.Errorf("親があるのに元の番号が空の行が %d 件ある", n)
	}
}

// AR22：アレンジの投稿と親の編集を同時に。編集が先なら 409、投稿が先なら 201（写しは編集前）。
// 先後を固定して 1 回ずつ確かめるのは、TestArrangeReview4_PostAndParentEditOrdered
func TestArrange_AR22_PostAndEditParentConcurrent(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	for round := 0; round < 15; round++ {
		created := e.mustRecipe(t, a.access, validRecipe())
		pid := asInt(created["id"])
		parent := e.getRecipe(t, pid)
		body := arrangeBody(parent, nil)
		edit := editBody(1, map[string]any{"ingredients": []map[string]any{ing("書き換え後の材料", "1個")}, "steps": []string{"書き換え後の手順"}})
		recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
			if i == 0 {
				return e.postRecipe(b.access, body, fmt.Sprintf("k-race22-%d", round))
			}
			return e.putRecipe(a.access, pid, edit)
		})
		assertStatus(t, recs[1], 200)
		switch recs[0].Code {
		case 201:
			cid := asInt(recipeOf(t, decodeMap(t, recs[0]))["id"])
			// 投稿が先：写しは編集前の親（書き換え途中の親にならない）
			e.assertSnapshotOf(t, cid, parent)
		case 409:
			if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid); n != 0 {
				t.Fatalf("%d 回目：409 なのに子が %d 件できた", round, n)
			}
		default:
			t.Fatalf("%d 回目：投稿の状態番号 = %d、期待 201 か 409。本文: %s", round, recs[0].Code, recs[0].Body.String())
		}
	}
}

// AR40：同じ番号札で N 本同時＋その間に親を削除。201 が 1 つ、残りは 200、子は 1 件、500 なし
func TestArrange_AR40_SameKeyConcurrentWithParentDelete(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	body := arrangeBody(parent, nil)
	const n = 20
	recs := runConcurrent(n+1, func(i int) *httptest.ResponseRecorder {
		if i == n {
			return e.deleteRecipe(a.access, pid)
		}
		return e.postRecipe(b.access, body, "k-race40")
	})
	assertStatus(t, recs[n], 204)
	if got := statusCount(recs[:n]); got[201] != 1 || got[200] != n-1 {
		t.Errorf("投稿の状態番号の数 = %v、期待 201 が 1・200 が %d", got, n-1)
	}
	if c := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", pid); c != 1 {
		t.Errorf("子が %d 件、期待 1", c)
	}
}

// ---------------------------------------------------------------------------
// AR23・AR24・AR25・AR26：入力のまちがい・札・途中の失敗・本文の形
// ---------------------------------------------------------------------------

// AR23・ST3：入力のまちがい（400）が先。親が存在しなくても 404 にしない。番号札も使い切らない
func TestArrange_AR23_ST3_InputErrorsComeBeforeParentLookup(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	missing := withOver(parent, map[string]any{"id": 999999})
	before := e.counts(t)
	cases := map[string]map[string]any{
		"空白だけのタイトル": {"title": "   "},
		"31 行の材料":   {"ingredients": ingN(31)},
		"制御文字のタイトル": {"title": "a" + string(rune(1)) + "b"},
		"手順が 0 個":   {"steps": []string{}},
	}
	for name, over := range cases {
		t.Run(name, func(t *testing.T) {
			rec := e.postRecipe(b.access, arrangeBody(missing, over), "k-input400")
			fields := assertErr(t, rec, 400, "invalid")
			if _, has := fields["parentRecipeId"]; has {
				t.Errorf("親は調べないはずなのに fields.parentRecipeId がある: %v", fields)
			}
			if got := e.counts(t); got != before {
				t.Errorf("400 なのに DB が変わった")
			}
		})
	}
	t.Run("番号札を使い切らない（直して同じ番号札で送れば 201）", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-input400"), 201)
	})
}

// AR24：札なし・ログアウト済みの札は、親の確認より先に 401
func TestArrange_AR24_Unauthorized(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	before := e.counts(t)
	missing := withOver(parent, map[string]any{"id": 999999})
	t.Run("札なし（親が存在しなくても 401）", func(t *testing.T) {
		assertErr(t, e.postRecipe("", arrangeBody(missing, nil), nextKey()), 401, "unauthorized")
	})
	t.Run("ログアウト済みの札", func(t *testing.T) {
		if rec := e.logout(b.access, b.refresh); rec.Code != 204 {
			t.Fatalf("ログアウト = %d", rec.Code)
		}
		assertErr(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 401, "unauthorized")
	})
	if got := e.counts(t); got != before {
		t.Errorf("401 なのに DB が変わった")
	}
}

// AR25：保存の途中で失敗させる。500。子も材料も手順も番号札の行も残らない。番号札も使い切らない
func TestArrange_AR25_FailureInTheMiddle(t *testing.T) {
	for _, table := range []string{"recipe_ingredients", "recipe_steps", "idempotency_keys"} {
		for _, parentGone := range []bool{false, true} {
			name := "親あり：" + table
			if parentGone {
				name = "親が削除済み（parentCopy で保存）：" + table
			}
			t.Run(name, func(t *testing.T) {
				e, a, b, parent := arrSetup(t)
				if parentGone {
					e.mustDelete(t, a.access, asInt(parent["id"]))
				}
				before := e.counts(t)
				remove := e.failOn(t, "INSERT", table)
				assertErr(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-fail"), 500, "server_error")
				if got := e.counts(t); got != before {
					t.Errorf("失敗したのに DB が変わった（一部だけの保存）。前: %s 後: %s", before, got)
				}
				remove()
				// 番号札を使い切っていない：同じ番号札で送り直すと 201（200 ではない）
				r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-fail"), 201))
				pid := asInt(parent["id"])
				if got := e.arrCols(t, asInt(r["id"])); got != wantCols(pid, pid, 1) {
					t.Errorf("送り直した子の DB の 親:元:世代 = %s、期待 %s", got, wantCols(pid, pid, 1))
				}
				e.assertSnapshotOf(t, asInt(r["id"]), parent)
			})
		}
	}
}

// AR26：本文が壊れた JSON・128KB 超え・Content-Type ちがい。親があるかは調べない
func TestArrange_AR26_BadBodyShape(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	before := e.counts(t)
	missing := withOver(parent, map[string]any{"id": 999999})
	valid, _ := json.Marshal(arrangeBody(missing, nil))
	big := `{"title":"x","pad":"` + rep("x", 130*1024) + `"}`
	t.Run("壊れた JSON", func(t *testing.T) {
		rec := e.postRecipe(b.access, `{"title":"x","parentRecipeId":`, "k-shape")
		assertErr(t, rec, 400, "invalid")
		if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
			t.Errorf("detail = %v、期待 %q", d, msgReadFail)
		}
	})
	t.Run("128KB を超える本文", func(t *testing.T) {
		rec := e.postRecipe(b.access, big, "k-shape")
		assertErr(t, rec, 400, "invalid")
		if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
			t.Errorf("detail = %v、期待 %q", d, msgReadFail)
		}
	})
	t.Run("Content-Type が JSON でない（親が存在しなくても 415）", func(t *testing.T) {
		rec := e.call("POST", "/api/recipes", string(valid), b.access, "Content-Type", "text/plain", "Idempotency-Key", "k-shape")
		assertErr(t, rec, 415, "unsupported_media_type")
	})
	if got := e.counts(t); got != before {
		t.Errorf("DB が変わった。前: %s 後: %s", before, got)
	}
}

// ---------------------------------------------------------------------------
// AR27・AR34：文字の往復
// ---------------------------------------------------------------------------

func TestArrange_AR27_AR34_UnicodeRoundTrip(t *testing.T) {
	e, a, b, _ := arrSetup(t)
	uni := e.mustRecipe(t, a.access, map[string]any{
		"title":       "肉じゃが🍲\n特製",
		"description": "第一行\n第二行 🎉",
		"ingredients": []map[string]any{
			ing("じゃがいも🥔", "3個\n（中）"),
			ing("家族"+family, "1"),
			ing("旗"+englandFlag, "少々"),
			ing("ｶﾀｶﾅ ＡＢＣ", "１０ｇ"),
		},
		"steps": []string{"皮をむく🔪\nよく洗う", "煮る " + string(rune(0x1F468)) + zwj + string(rune(0x1F373)) + " 弱火で\t20分"},
	})
	pid := asInt(uni["id"])
	parent := e.getRecipe(t, pid)
	t.Run("AR27 親がいるとき：写しが同じ文字に戻る", func(t *testing.T) {
		r := e.arrangeFrom(t, b.access, pid, nil)
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
	t.Run("AR34 親が削除済み（parentCopy から）：写しが同じ文字に戻る", func(t *testing.T) {
		e.mustDelete(t, a.access, pid)
		// 親はもう読めない（詳細は 404）ので、削除の前に読んだ親の詳細（画面が持っていた内容）で送る
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201))
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
	t.Run("AR27・AR34 対でないサロゲート・壊れた UTF-8 の写しは U+FFFD に化けず 400", func(t *testing.T) {
		other := e.mustRecipe(t, a.access, validRecipe())
		op := e.getRecipe(t, asInt(other["id"]))
		before := e.counts(t)
		for name, raw := range map[string]string{
			"対でないサロゲートの \\u 表記":   `{"ingredients":[{"name":"\ud800","amount":""}],"steps":["切る"]}`,
			"低い側だけのサロゲート":         `{"ingredients":[{"name":"鶏","amount":""}],"steps":["\udc00"]}`,
			"壊れた UTF-8（ED A0 80）": "{\"ingredients\":[{\"name\":\"\xed\xa0\x80\",\"amount\":\"\"}],\"steps\":[\"切る\"]}",
		} {
			body := rawWith(t, arrangeBody(op, nil), "parentCopy", raw)
			rec := e.postRecipe(b.access, body, "k-surrogate")
			assertErr(t, rec, 400, "invalid")
			_ = name
		}
		if got := e.counts(t); got != before {
			t.Errorf("400 なのに DB が変わった")
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE IFNULL(base_snapshot, '') LIKE '%' || char(65533) || '%'"); n != 0 {
			t.Errorf("写しに U+FFFD が入った行が %d 件ある", n)
		}
	})
}

// AR28：編集（PUT）で parentRecipeId・baseSnapshot・rootRecipeId・generation を送っても、DB の 4 列は変わらない
func TestArrange_AR28_EditIgnoresArrangeColumns(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	child := e.arrangeFrom(t, b.access, pid, nil)
	cid := asInt(child["id"])
	colsBefore := e.arrCols(t, cid)
	snapBefore := e.queryString(t, "SELECT base_snapshot FROM recipes WHERE id = ?", cid)
	other := e.mustRecipe(t, b.access, validRecipe())
	body := editBody(1, map[string]any{
		"title":            "編集後",
		"parentRecipeId":   asInt(other["id"]),
		"parent_recipe_id": asInt(other["id"]),
		"baseSnapshot":     map[string]any{"ingredients": []any{}, "steps": []any{}},
		"base_snapshot":    "x",
		"rootRecipeId":     asInt(other["id"]),
		"generation":       5,
	})
	r := e.mustPut(t, b.access, cid, body)
	if r["title"] != "編集後" {
		t.Fatalf("編集が通っていない: %v", r["title"])
	}
	if got := e.arrCols(t, cid); got != colsBefore {
		t.Errorf("編集で 親:元:世代 が %s から %s に変わった", colsBefore, got)
	}
	if got := e.queryString(t, "SELECT base_snapshot FROM recipes WHERE id = ?", cid); got != snapBefore {
		t.Errorf("編集で base_snapshot が変わった: %s", got)
	}
	// 対：親の編集でも、子の 4 列は変わらない（PE1 と同じ形）
	e.mustPut(t, a.access, pid, editBody(1, map[string]any{"title": "親の編集"}))
	if got := e.arrCols(t, cid); got != colsBefore {
		t.Errorf("親の編集で子の 親:元:世代 が変わった: %s", got)
	}
}

// ---------------------------------------------------------------------------
// AR30〜AR33b・AR35〜AR37・AR39：親が消えていたとき（parentCopy・削除の記録。A10）
// ---------------------------------------------------------------------------

// deletedFamily は、元 R・子 C1・孫 G を作り、C1 を削除して、削除前の C1 の詳細を返す。
// 削除の記録は「元 R・世代 1」になるはず。
func deletedFamily(t *testing.T, e *testEnv, a session) (r, c1, g int64, c1Detail map[string]any) {
	t.Helper()
	root := e.recipeWith(t, a.access, []map[string]any{ing("牛肉", "200g"), ing("玉ねぎ", "1個")}, []string{"切る", "煮る"})
	r = asInt(root["id"])
	child := e.arrangeFrom(t, a.access, r, map[string]any{"ingredients": []map[string]any{ing("鶏肉", "200g"), ing("玉ねぎ", "1個")}})
	c1 = asInt(child["id"])
	grand := e.arrangeFrom(t, a.access, c1, nil)
	g = asInt(grand["id"])
	c1Detail = e.getRecipe(t, c1)
	e.mustDelete(t, a.access, c1)
	return
}

// AR30・ST8：親を読んだあと、書いている間に親が削除された。parentCopy つきで 201。世代・元の番号は削除の記録から
func TestArrange_AR30_ST8_ParentDeletedWhileWriting(t *testing.T) {
	e, buf := lgEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	r, c1, _, c1Detail := deletedFamily(t, e, a)
	if got := e.deletedRecord(t, c1); got != fmt.Sprintf("%d:1", r) {
		t.Fatalf("削除の記録 = %q、期待 %d:1（元の番号:世代）", got, r)
	}
	// parentVersion は比べない（わざと合わない値を送る）
	body := arrangeBody(c1Detail, map[string]any{"parentVersion": 99, "steps": []string{"切る", "炒める"}})
	buf.Reset()
	m := okMap(t, e.postRecipe(b.access, body, nextKey()), 201)
	child := recipeOf(t, m)
	arr := arrOf(t, child)
	if arr["parentDeleted"] != true {
		t.Errorf("arrange.parentDeleted = %v、期待 true", arr["parentDeleted"])
	}
	if v, has := arr["parentTitle"]; !has || v != nil {
		t.Errorf("削除済みの親の parentTitle = %v（キーあり=%v）、期待 null", v, has)
	}
	if asInt(arr["parentRecipeId"]) != c1 || asInt(arr["rootRecipeId"]) != r || asInt(arr["generation"]) != 2 {
		t.Errorf("arrange = %v、期待 親 %d・元 %d・世代 2（記録の世代 1 + 1）", arr, c1, r)
	}
	cid := asInt(child["id"])
	if got := e.arrCols(t, cid); got != wantCols(c1, r, 2) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s", got, wantCols(c1, r, 2))
	}
	// 写しは parentCopy の材料・手順（親の中身は消えているので、画面が持っていた内容）
	e.assertSnapshotOf(t, cid, c1Detail)
	// ログに INFO が 1 行（親の番号・子の番号）。アクセスログ以外で、ERROR は出ない
	infos := lgLinesWithLevel(lgLines(t, buf), "INFO")
	found := 0
	for _, l := range infos {
		if lgMentions(l, c1) && lgMentions(l, cid) {
			found++
		}
	}
	if found != 1 {
		t.Errorf("親の番号 %d と子の番号 %d をふくむ INFO の行が %d 行、期待 1。出力: %s", c1, cid, found, buf.String())
	}
	if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) != 0 {
		t.Errorf("正常なアレンジに ERROR の行が出た: %v", errs)
	}
	// 詳細を読み直しても同じ
	if got := arrOf(t, e.getRecipe(t, cid)); got["parentDeleted"] != true {
		t.Errorf("詳細の arrange.parentDeleted = %v、期待 true", got["parentDeleted"])
	}
}

// AR35・AR36：削除済みの親で、同じ番号札 2 回目は 200／同じ削除済みの親から別の番号札で 2 件
func TestArrange_AR35_AR36_DeletedParentKeyAndSiblings(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	r, c1, g, c1Detail := deletedFamily(t, e, a)
	body := arrangeBody(c1Detail, nil)
	first := recipeOf(t, okMap(t, e.postRecipe(b.access, body, "k-del-1"), 201))
	t.Run("AR35 同じ番号札で 2 回目は 200（子は 1 件）", func(t *testing.T) {
		again := recipeOf(t, okMap(t, e.postRecipe(b.access, body, "k-del-1"), 200))
		if asInt(again["id"]) != asInt(first["id"]) {
			t.Errorf("別のレシピが返った")
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ? AND user_id = ?", c1, b.id); n != 1 {
			t.Errorf("b の子が %d 件、期待 1", n)
		}
	})
	t.Run("AR36 同じ削除済みの親から別の番号札でもう 1 件。家系図の数が合う", func(t *testing.T) {
		second := recipeOf(t, okMap(t, e.postRecipe(b.access, body, "k-del-2"), 201))
		if asInt(second["id"]) == asInt(first["id"]) {
			t.Fatalf("同じレシピになった")
		}
		f := e.mustFamily(t, r)
		nodes := famNodes(t, f)
		// 実在：元 R・孫 G（C1 の子）・新しい 2 件 = 4 件。C1 は場所取り 1 つ
		if asInt(f["total"]) != 4 {
			t.Errorf("total = %v、期待 4", f["total"])
		}
		placeholders := 0
		for _, n := range nodes {
			if n["deleted"] == true {
				placeholders++
				if asInt(n["id"]) != c1 {
					t.Errorf("場所取りの id = %v、期待 %d", n["id"], c1)
				}
			}
		}
		if placeholders != 1 {
			t.Errorf("場所取りが %d 件、期待 1（子が 3 件いても同じ番号の場所取りは 1 つ）", placeholders)
		}
		for _, id := range []int64{g, asInt(first["id"]), asInt(second["id"])} {
			n := nodeByID(nodes, id)
			if n == nil || asInt(n["parentId"]) != c1 {
				t.Errorf("レシピ %d の節 = %v、期待 parentId %d", id, n, c1)
			}
		}
	})
}

// AR31：親がいるときに、ちがう中身の parentCopy を送っても、読まれず捨てられる
func TestArrange_AR31_ParentCopyIgnoredWhileParentExists(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	fake := map[string]any{"ingredients": []map[string]any{ing("偽の材料", "偽")}, "steps": []string{"偽の手順"}}
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, map[string]any{"parentCopy": fake}), nextKey()), 201))
	cid := asInt(r["id"])
	e.assertSnapshotOf(t, cid, parent) // 写しは親の行から
	if got := e.arrCols(t, cid); got != wantCols(pid, pid, 1) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s", got, wantCols(pid, pid, 1))
	}
	if arrOf(t, r)["parentDeleted"] != false {
		t.Errorf("親がいるのに parentDeleted が真")
	}
}

// parentCopyShapeCases は、parentCopy の「形」のまちがい（オブジェクトでない・欄がない／配列でない・行の型ちがい）。
// 親がいるときも・削除済みのときも 400。api-design-arrange.md 3.2 節
func parentCopyShapeCases() []struct{ name, raw string } {
	okIng := `[{"name":"鶏肉","amount":"1個"}]`
	okSteps := `["切る"]`
	mk := func(ings, steps string) string { return `{"ingredients":` + ings + `,"steps":` + steps + `}` }
	return []struct{ name, raw string }{
		{"文字", `"x"`},
		{"配列", `[]`},
		{"数", `5`},
		{"true", `true`},
		{"空のオブジェクト", `{}`},
		{"steps がない", `{"ingredients":` + okIng + `}`},
		{"ingredients がない", `{"steps":` + okSteps + `}`},
		{"ingredients が配列でない", mk(`"x"`, okSteps)},
		{"steps が配列でない", mk(okIng, `"s"`)},
		{"ingredients が null", mk(`null`, okSteps)},
		{"材料の行が数", mk(`[1]`, okSteps)},
		{"材料の行が配列", mk(`[[]]`, okSteps)},
		{"材料の名前が数", mk(`[{"name":5,"amount":"b"}]`, okSteps)},
		{"手順が数", mk(okIng, `[5]`)},
		{"手順が配列", mk(okIng, `[["s"]]`)},
	}
}

// parentCopyContentCases は、parentCopy の「中身」のまちがい（行数・字数・使えない字・空の行）。
// 写しを使うとき（親が削除済み）だけ 400。親がいるときは中身を読まずに捨てるので 201（レビューの指摘 3。
// 古い行が親だと、画面がいつも送る写しが今の決まりに合わず、正しい操作が毎回 400 で回り続けるため）
func parentCopyContentCases() []struct{ name, raw string } {
	okIng := `[{"name":"鶏肉","amount":"1個"}]`
	okSteps := `["切る"]`
	mk := func(ings, steps string) string { return `{"ingredients":` + ings + `,"steps":` + steps + `}` }
	jsonOf := func(v any) string { b, _ := json.Marshal(v); return string(b) }
	return []struct{ name, raw string }{
		{"ingredients が空配列", mk(`[]`, okSteps)},
		{"steps が空配列", mk(okIng, `[]`)},
		{"材料が 31 行", mk(jsonOf(ingN(31)), okSteps)},
		{"手順が 21 個", mk(okIng, jsonOf(stepsN(21)))},
		{"名前が 51 文字", mk(jsonOf([]map[string]any{ing(rep("あ", 51), "")}), okSteps)},
		{"量が 31 文字", mk(jsonOf([]map[string]any{ing("鶏肉", rep("い", 31))}), okSteps)},
		{"手順が 501 文字", mk(okIng, jsonOf([]string{rep("う", 501)}))},
		{"名前に制御文字", mk(jsonOf([]map[string]any{ing("a"+string(rune(1)), "")}), okSteps)},
		{"空の行を取りのぞくと材料が 0 件", mk(`[{"name":"","amount":""}]`, okSteps)},
		{"空の手順だけ", mk(okIng, `["  "]`)},
		{"名前が空で量だけある行", mk(`[{"name":"","amount":"x"}]`, okSteps)},
	}
}

// AR32：parentCopy の形。形のまちがいは 400（親がいるときも・削除済みのときも同じ）。中身のまちがいは、削除済みのときだけ 400。
// 500 にならず、何も残さない。null は「ない」。知らない欄は無視して通る
func TestArrange_AR32_ST5_ParentCopyShape(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	gone := e.mustRecipe(t, a.access, validRecipe())
	goneDetail := e.getRecipe(t, asInt(gone["id"]))
	e.mustDelete(t, a.access, asInt(gone["id"]))
	targets := []struct {
		name   string
		parent map[string]any
	}{{"親あり", parent}, {"親が削除済み", goneDetail}}
	for i, tg := range targets {
		cases := parentCopyShapeCases()
		if i == 1 { // 親が削除済み：写しを使うので、中身のまちがいも 400
			cases = append(cases, parentCopyContentCases()...)
		}
		for _, c := range cases {
			t.Run(tg.name+"："+c.name, func(t *testing.T) {
				before := e.counts(t)
				body := rawWith(t, arrangeBody(tg.parent, nil), "parentCopy", c.raw)
				assertFieldErr(t, e.postRecipe(b.access, body, "k-copy-shape"), "parentCopy", msgParentBadCopy)
				if got := e.counts(t); got != before {
					t.Errorf("400 なのに DB が変わった。前: %s 後: %s", before, got)
				}
			})
		}
	}
	extra := `{"ingredients":[{"name":"鶏肉","amount":"1個"}],"steps":["切る"],"unknownField":1,"rootRecipeId":123}`
	t.Run("知らない欄つき・親あり：無視して 201", func(t *testing.T) {
		body := rawWith(t, arrangeBody(parent, nil), "parentCopy", extra)
		okMap(t, e.postRecipe(b.access, body, nextKey()), 201)
	})
	t.Run("知らない欄つき・親が削除済み：無視して 201（写しは知っている欄から）", func(t *testing.T) {
		body := rawWith(t, arrangeBody(goneDetail, nil), "parentCopy", extra)
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, body, nextKey()), 201))
		s := e.snapshotOf(t, asInt(r["id"]))
		if len(s.Ingredients) != 1 || s.Ingredients[0]["name"] != "鶏肉" {
			t.Errorf("写し = %v", s)
		}
	})
	t.Run("null は「ない」：親あり 201", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, arrangeBody(parent, map[string]any{"parentCopy": nil}), nextKey()), 201)
	})
	t.Run("番号札を使い切らない", func(t *testing.T) {
		okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), "k-copy-shape"), 201)
	})
}

// AR32b：parentCopy・本文に rootRecipeId・generation を足して送る（偽の値）。無視される。他人の家族は汚れない
func TestArrange_AR32b_FakeRootInCopyIgnored(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	evil := e.signup(t, 3)
	// 他人の家族 X（元 + 子 1 件）
	x := e.mustRecipe(t, a.access, validRecipe())
	xid := asInt(x["id"])
	e.arrangeFrom(t, b.access, xid, nil)
	famBefore := e.mustFamily(t, xid)
	xBefore := arrOf(t, e.getRecipe(t, xid))
	// 悪い人の家族：元 R・子 C1 を作って C1 を削除する
	r, c1, _, c1Detail := deletedFamily(t, e, evil)
	copyWithFake := map[string]any{
		"ingredients":    c1Detail["ingredients"],
		"steps":          c1Detail["steps"],
		"rootRecipeId":   xid,
		"generation":     0,
		"root_recipe_id": xid,
	}
	body := arrangeBody(c1Detail, map[string]any{"parentCopy": copyWithFake, "rootRecipeId": xid, "generation": 0})
	child := recipeOf(t, okMap(t, e.postRecipe(evil.access, body, nextKey()), 201))
	cid := asInt(child["id"])
	if got := e.arrCols(t, cid); got != wantCols(c1, r, 2) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s（削除の記録の家族に付く）", got, wantCols(c1, r, 2))
	}
	// 他人の家族は変わらない
	xAfter := arrOf(t, e.getRecipe(t, xid))
	for _, k := range []string{"familySize", "familyAuthorCount", "childCount"} {
		if asInt(xAfter[k]) != asInt(xBefore[k]) {
			t.Errorf("他人の家族の %s が %v から %v に変わった", k, xBefore[k], xAfter[k])
		}
	}
	famAfter := e.mustFamily(t, xid)
	if len(famNodes(t, famAfter)) != len(famNodes(t, famBefore)) || asInt(famAfter["total"]) != asInt(famBefore["total"]) {
		t.Errorf("他人の家系図が変わった")
	}
	if nodeByID(famNodes(t, famAfter), cid) != nil {
		t.Errorf("偽の子が他人の家系図に入った")
	}
}

// AR32c：parentCopy があるのに parentRecipeId がない（null も）
func TestArrange_AR32c_CopyWithoutParent(t *testing.T) {
	e, _, b, parent := arrSetup(t)
	before := e.counts(t)
	base := arrangeBody(parent, map[string]any{"parentVersion": omit{}})
	for name, over := range map[string]map[string]any{
		"parentRecipeId なし":     {"parentRecipeId": omit{}},
		"parentRecipeId が null": {"parentRecipeId": nil},
	} {
		t.Run(name, func(t *testing.T) {
			assertFieldErr(t, e.postRecipe(b.access, withOver(base, over), "k-copy-only"), "parentCopy", msgParentNoID)
			if got := e.counts(t); got != before {
				t.Errorf("400 なのに DB が変わった")
			}
		})
	}
}

// AR33・ST9：削除済みの親で、削除の記録の世代が 9／10
func TestArrange_AR33_ST9_DeletedParentGenerationLimit(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.chain(t, a.access, 10)
	g9, g10 := ids[9], ids[10]
	d9 := e.getRecipe(t, g9)
	d10 := e.getRecipe(t, g10)
	e.mustDelete(t, a.access, g10)
	e.mustDelete(t, a.access, g9)
	if got := e.deletedRecord(t, g9); got != fmt.Sprintf("%d:9", ids[0]) {
		t.Fatalf("世代 9 の削除の記録 = %q、期待 %d:9", got, ids[0])
	}
	if got := e.deletedRecord(t, g10); got != fmt.Sprintf("%d:10", ids[0]) {
		t.Fatalf("世代 10 の削除の記録 = %q、期待 %d:10", got, ids[0])
	}
	t.Run("記録の世代が 9：201（子は世代 10）", func(t *testing.T) {
		r := recipeOf(t, okMap(t, e.postRecipe(a.access, arrangeBody(d9, nil), nextKey()), 201))
		if asInt(arrOf(t, r)["generation"]) != 10 {
			t.Errorf("generation = %v、期待 10", arrOf(t, r)["generation"])
		}
	})
	t.Run("記録の世代が 10：400", func(t *testing.T) {
		before := e.counts(t)
		assertFieldErr(t, e.postRecipe(a.access, arrangeBody(d10, nil), "k-del-gen10"), "parentRecipeId", msgParentTooDeep)
		if got := e.counts(t); got != before {
			t.Errorf("400 なのに DB が変わった")
		}
	})
}

// AR33b：削除の記録がない削除済みの親（記録の表とトリガーができる前の削除）は、元のレシピだった扱い。
// 古い版のバイナリの削除は、トリガーが記録を書くので、ここには入らない（MG8 は arrange_review_test.go）
func TestArrange_AR33b_NoDeleteRecordMeansWasRoot(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	e.mustDelete(t, a.access, pid)
	e.exec(t, "DELETE FROM deleted_recipes WHERE id = ?", pid) // 記録の表ができる前に削除されたときの状態
	if e.deletedRecord(t, pid) != "" {
		t.Fatalf("準備：削除の記録が消えていない")
	}
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201))
	arr := arrOf(t, r)
	if asInt(arr["generation"]) != 1 || asInt(arr["rootRecipeId"]) != pid || arr["parentDeleted"] != true {
		t.Errorf("arrange = %v、期待 世代 1・元 %d・parentDeleted true", arr, pid)
	}
	if got := e.arrCols(t, asInt(r["id"])); got != wantCols(pid, pid, 1) {
		t.Errorf("DB の 親:元:世代 = %s、期待 %s", got, wantCols(pid, pid, 1))
	}
}

// AR37：削除の記録。番号・元の番号・世代だけ。レシピの削除と同じトランザクション
func TestArrange_AR37_DeleteWritesRecord(t *testing.T) {
	t.Run("元・子・孫の削除で、記録に 1 行ずつ（元の番号・世代）", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		ids := e.chain(t, a.access, 2)
		for i := len(ids) - 1; i >= 0; i-- {
			e.mustDelete(t, a.access, ids[i])
			want := fmt.Sprintf("%d:%d", ids[0], i)
			if got := e.deletedRecord(t, ids[i]); got != want {
				t.Errorf("世代 %d の削除の記録 = %q、期待 %q（元を削除したなら元の番号は自分）", i, got, want)
			}
		}
		if n := e.count(t, "SELECT COUNT(*) FROM deleted_recipes"); n != 3 {
			t.Errorf("記録が %d 行、期待 3", n)
		}
	})
	t.Run("中身（タイトル・材料・手順）は記録に入らない：列は id・root_recipe_id・generation だけ", func(t *testing.T) {
		e := newTestEnv(t)
		cols := e.strings1(t, "SELECT name FROM pragma_table_info('deleted_recipes') ORDER BY name")
		if strings.Join(cols, ",") != "generation,id,root_recipe_id" {
			t.Errorf("deleted_recipes の列 = %v、期待 generation,id,root_recipe_id", cols)
		}
	})
	t.Run("記録の書き込みが失敗したら、レシピも消えない（同じトランザクション）", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		r := e.mustRecipe(t, a.access, validRecipe())
		id := asInt(r["id"])
		remove := e.failOn(t, "INSERT", "deleted_recipes")
		assertErr(t, e.deleteRecipe(a.access, id), 500, "server_error")
		remove()
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", id); n != 1 {
			t.Errorf("削除が失敗したのにレシピが消えた")
		}
		if ing, steps := e.rowsOf(t, id); ing == 0 || steps == 0 {
			t.Errorf("削除が失敗したのに材料・手順が消えた")
		}
		e.mustDelete(t, a.access, id) // 対：失敗が直れば消える
		if e.deletedRecord(t, id) == "" {
			t.Errorf("削除したのに記録がない")
		}
	})
	t.Run("レシピの削除が失敗したら、記録も残らない", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		r := e.mustRecipe(t, a.access, validRecipe())
		id := asInt(r["id"])
		remove := e.failOn(t, "DELETE", "recipes")
		assertErr(t, e.deleteRecipe(a.access, id), 500, "server_error")
		remove()
		if e.deletedRecord(t, id) != "" {
			t.Errorf("削除が失敗したのに削除の記録が残った")
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", id); n != 1 {
			t.Errorf("削除が失敗したのにレシピが消えた")
		}
	})
}

// AR38：本文のサイズ。投稿だけ 128KB、編集（PUT）・ほかの道は 64KB のまま
func TestArrange_AR38_BodyLimit128KBOnlyForPost(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	// 上限いっぱいの親：材料 30 行（名前 50 字・量 30 字）・手順 20 個（500 字）の日本語
	ings := make([]map[string]any, 30)
	for i := range ings {
		ings[i] = ing(fmt.Sprintf("%02d", i)+rep("あ", 48), rep("い", 30))
	}
	steps := make([]string, 20)
	for i := range steps {
		steps[i] = fmt.Sprintf("%02d", i) + rep("う", 498)
	}
	big := e.recipeWith(t, a.access, ings, steps)
	pid := asInt(big["id"])
	parent := e.getRecipe(t, pid)
	body := arrangeBody(parent, nil)
	raw, _ := json.Marshal(body)
	if len(raw) <= 64*1024 || len(raw) >= 128*1024 {
		t.Fatalf("（準備の失敗）本文が %d バイト。64KB を超え 128KB 未満のはず", len(raw))
	}
	t.Run("親がいる・64KB を超え 128KB 以内の正しい投稿は 201", func(t *testing.T) {
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, string(raw), nextKey()), 201))
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
	t.Run("親が削除済み（parentCopy を使う）でも 201", func(t *testing.T) {
		e.mustDelete(t, a.access, pid)
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, string(raw), nextKey()), 201))
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
	t.Run("128KB を超える本文は 400", func(t *testing.T) {
		pad := withOver(body, map[string]any{"pad": rep("x", 70*1024)})
		rec := e.postRecipe(b.access, pad, nextKey())
		assertErr(t, rec, 400, "invalid")
		if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
			t.Errorf("detail = %v、期待 %q", d, msgReadFail)
		}
	})
	t.Run("編集（PUT）は 64KB のまま", func(t *testing.T) {
		own := e.mustRecipe(t, b.access, validRecipe())
		pad := withOver(editBody(1, nil), map[string]any{"pad": rep("x", 70*1024)})
		rec := e.putRecipe(b.access, asInt(own["id"]), pad)
		assertErr(t, rec, 400, "invalid")
		if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
			t.Errorf("detail = %v、期待 %q", d, msgReadFail)
		}
	})
	t.Run("ほかの道（登録）も 64KB のまま", func(t *testing.T) {
		rec := e.register(withOver(defaultReg(50), map[string]any{"pad": rep("x", 100*1024)}))
		assertErr(t, rec, 400, "invalid")
	})
}

// AR39：親を編集してから削除したあとに、古い版・古い写しで投稿。201。写しは画面が持っていた古い版
func TestArrange_AR39_StaleCopyAfterEditAndDelete(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	e.mustPut(t, a.access, pid, editBody(1, map[string]any{"ingredients": []map[string]any{ing("新しい材料", "1個")}, "steps": []string{"新しい手順"}}))
	e.mustDelete(t, a.access, pid)
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201)) // parentVersion は古い 1 のまま
	e.assertSnapshotOf(t, asInt(r["id"]), parent)
	if arrOf(t, r)["parentDeleted"] != true {
		t.Errorf("parentDeleted が真でない")
	}
}
