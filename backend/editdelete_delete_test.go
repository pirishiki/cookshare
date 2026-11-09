package main

// レシピの削除（DELETE /api/recipes/{id}）の API テスト。場面 D1〜D11。
// 決まりは docs/api-design-minimum.md の 2 節・3.1 節・5 節と docs/scenarios-edit-delete.md の 3.2 節。

import (
	"fmt"
	"net/http/httptest"
	"testing"
)

// deleteSetup は、2 人のユーザーと、1 人目のレシピ 2 つ（材料 3 行・手順 5 個ずつ）を用意する。
func deleteSetup(t *testing.T) (e *testEnv, a, b session, id, keep int64) {
	t.Helper()
	e = newTestEnv(t)
	a = e.signup(t, 1)
	b = e.signup(t, 2)
	body := withOver(validRecipe(), map[string]any{"ingredients": ingN(3), "steps": stepsN(5)})
	id = asInt(e.mustRecipe(t, a.access, body)["id"])
	keep = asInt(e.mustRecipe(t, a.access, body)["id"])
	return
}

// ---------------------------------------------------------------------------
// D1: 自分のレシピを削除
// ---------------------------------------------------------------------------

func TestD01_Delete_OwnRecipe(t *testing.T) {
	e, a, _, id, keep := deleteSetup(t)
	keepState := e.recipeState(t, keep)

	e.mustDelete(t, a.access, id) // 204・本文なし
	assertErr(t, e.call("GET", rid(id), nil, ""), 404, "not_found")

	items, _, _ := e.listItems(t, "")
	if got := itemIDs(items); len(got) != 1 || got[0] != keep {
		t.Errorf("一覧 = %v、期待 [%d]（消したものが一覧に残っている）", got, keep)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", id); n != 0 {
		t.Errorf("recipes に %d 行残っている", n)
	}
	if i, s := e.rowsOf(t, id); i != 0 || s != 0 {
		t.Errorf("材料 %d 行・手順 %d 行が DB に残っている", i, s)
	}
	e.assertNoOrphans(t)
	if got := e.recipeState(t, keep); got != keepState {
		t.Errorf("ほかのレシピが変わった（巻きぞえ）:\n前: %s\n後: %s", keepState, got)
	}
	upd, _, _ := e.listItems(t, "sort=updated")
	if got := itemIDs(upd); len(got) != 1 || got[0] != keep {
		t.Errorf("更新順の一覧 = %v、期待 [%d]", got, keep)
	}
}

// ---------------------------------------------------------------------------
// D2: 他人のレシピ → 403
// ---------------------------------------------------------------------------

func TestD02_Delete_OthersRecipeIs403(t *testing.T) {
	e, _, b, id, _ := deleteSetup(t)
	before := e.recipeState(t, id)
	assertErr(t, e.deleteRecipe(b.access, id), 403, "forbidden")
	if got := e.recipeState(t, id); got != before {
		t.Errorf("403 なのに DB が変わった:\n前: %s\n後: %s", before, got)
	}
	e.getRecipe(t, id) // まだ読める
}

// ---------------------------------------------------------------------------
// D3: 札なし／ログアウト済みの札 → 401
// ---------------------------------------------------------------------------

func TestD03_Delete_NoTokenOrLoggedOutIs401(t *testing.T) {
	e, a, _, id, _ := deleteSetup(t)
	before := e.recipeState(t, id)
	assertErr(t, e.deleteRecipe("", id), 401, "unauthorized")
	assertErr(t, e.deleteRecipe("でたらめな札", id), 401, "unauthorized")
	assertStatus(t, e.logout(a.access, a.refresh), 204)
	assertErr(t, e.deleteRecipe(a.access, id), 401, "unauthorized")
	if got := e.recipeState(t, id); got != before {
		t.Errorf("401 なのに DB が変わった")
	}
}

// ---------------------------------------------------------------------------
// D4: 存在しない id → 404。確認の順番（401 → 404 → 403）
// ---------------------------------------------------------------------------

func TestD04_Delete_MissingIs404(t *testing.T) {
	e, a, b, id, keep := deleteSetup(t)
	missing := id + keep + 1000
	assertErr(t, e.deleteRecipe(a.access, missing), 404, "not_found")
	assertErr(t, e.deleteRecipe(b.access, missing), 404, "not_found") // ない id は、他人でも 403 でなく 404
	assertErr(t, e.deleteRecipe("", missing), 401, "unauthorized")    // 札の確認が先
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 2 {
		t.Errorf("recipes = %d 件、期待 2（ほかのレシピが消えた）", n)
	}
}

// ---------------------------------------------------------------------------
// D5: 同じレシピを 2 回削除
// ---------------------------------------------------------------------------

func TestD05_Delete_TwiceIs204Then404(t *testing.T) {
	e, a, _, id, keep := deleteSetup(t)
	e.mustDelete(t, a.access, id)
	assertErr(t, e.deleteRecipe(a.access, id), 404, "not_found")
	assertErr(t, e.deleteRecipe(a.access, id), 404, "not_found")
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", keep); n != 1 {
		t.Errorf("2 回目以降の削除で、ほかのレシピが消えた")
	}
}

// ---------------------------------------------------------------------------
// D6: 同時に削除
// ---------------------------------------------------------------------------

func TestD06_Delete_Concurrent(t *testing.T) {
	for _, n := range []int{2, 10} {
		t.Run(fmt.Sprintf("%d 本同時", n), func(t *testing.T) {
			e, a, _, id, keep := deleteSetup(t)
			recs := runConcurrent(n, func(i int) *httptest.ResponseRecorder { return e.deleteRecipe(a.access, id) })
			c := statusCount(recs)
			if c[204] != 1 || c[404] != n-1 {
				t.Errorf("状態番号の数 = %v、期待 204 が 1・404 が %d", c, n-1)
			}
			for _, rec := range recs {
				if rec.Code == 404 {
					assertErr(t, rec, 404, "not_found")
				}
			}
			if i, s := e.rowsOf(t, id); i != 0 || s != 0 {
				t.Errorf("材料 %d 行・手順 %d 行が残っている", i, s)
			}
			e.assertNoOrphans(t)
			if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", keep); n != 1 {
				t.Errorf("ほかのレシピが消えた")
			}
		})
	}
}

// ---------------------------------------------------------------------------
// D7: 削除の途中で失敗 → 500、全部残る
// ---------------------------------------------------------------------------

func TestD07_Delete_FailureInTheMiddleKeepsEverything(t *testing.T) {
	cases := []struct{ event, table string }{
		{"DELETE", "recipe_ingredients"},
		{"DELETE", "recipe_steps"},
		{"DELETE", "recipes"}, // 材料・手順を消したあと、レシピ本体を消す所で失敗
	}
	for _, c := range cases {
		t.Run(c.event+" "+c.table, func(t *testing.T) {
			e, a, _, id, _ := deleteSetup(t)
			before := e.recipeState(t, id)
			total := e.dump(t, "SELECT * FROM recipes ORDER BY id")
			remove := e.failOn(t, c.event, c.table)

			assertErr(t, e.deleteRecipe(a.access, id), 500, "server_error")

			if got := e.recipeState(t, id); got != before {
				t.Errorf("失敗したのに DB が変わった（一部だけ消えた）:\n前: %s\n後: %s", before, got)
			}
			if i, s := e.rowsOf(t, id); i != 3 || s != 5 {
				t.Errorf("材料 %d 行・手順 %d 行、期待 3・5", i, s)
			}
			if got := e.dump(t, "SELECT * FROM recipes ORDER BY id"); got != total {
				t.Errorf("recipes の中身が変わった")
			}
			e.getRecipe(t, id) // 詳細がまだ読める
			if items, _, _ := e.listItems(t, ""); len(items) != 2 {
				t.Errorf("一覧 = %d 件、期待 2", len(items))
			}

			// 細工を外せば、あらためて消せる
			remove()
			e.mustDelete(t, a.access, id)
		})
	}
}

// ---------------------------------------------------------------------------
// D8: 消したレシピの Idempotency-Key で投稿を送り直す → 404
// ---------------------------------------------------------------------------

func TestD08_Delete_ReplayOfDeletedPostIs404(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	body := validRecipe()
	id := asInt(okMap(t, e.postRecipe(a.access, body, "key-d8"), 201)["recipe"].(map[string]any)["id"])
	other := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])

	e.mustDelete(t, a.access, id)
	// キーの行は、レシピを消しても消さない
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, "key-d8"); n != 1 {
		t.Fatalf("消したあとの idempotency_keys = %d 行、期待 1（残す）", n)
	}
	recipes := e.count(t, "SELECT COUNT(*) FROM recipes")
	ingredients := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients")

	// 同じ内容でも、別の内容でも、作り直さず 404
	assertErr(t, e.postRecipe(a.access, body, "key-d8"), 404, "not_found")
	assertErr(t, e.postRecipe(a.access, withOver(body, map[string]any{"title": "別の料理"}), "key-d8"), 404, "not_found")
	assertErr(t, e.postRecipe(a.access, `{"title":`, "key-d8"), 404, "not_found") // 番号札の確認は本文を読む前
	// 同時に送っても 1 件も生き返らない
	for _, rec := range runConcurrent(5, func(i int) *httptest.ResponseRecorder { return e.postRecipe(a.access, body, "key-d8") }) {
		assertErr(t, rec, 404, "not_found")
	}

	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != recipes {
		t.Errorf("recipes が %d 件 → %d 件に増えた（消したものが生き返った）", recipes, n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients"); n != ingredients {
		t.Errorf("材料の行が %d → %d に増えた", ingredients, n)
	}
	assertErr(t, e.call("GET", rid(id), nil, ""), 404, "not_found")
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, "key-d8"); n != 1 {
		t.Errorf("idempotency_keys = %d 行、期待 1（変わらない）", n)
	}
	e.getRecipe(t, other)

	// キーを変えれば、新しい投稿として通る。ほかの人の同じキーも、その人の別の投稿
	okMap(t, e.postRecipe(a.access, body, "key-d8-new"), 201)
	okMap(t, e.postRecipe(b.access, body, "key-d8"), 201)
}

// ---------------------------------------------------------------------------
// D9: 親を削除しても、子（parent_recipe_id が親）は残る
// ---------------------------------------------------------------------------

func TestD09_Delete_ParentKeepsChild(t *testing.T) {
	e, a, b, parent, _ := deleteSetup(t)
	child := asInt(e.mustRecipe(t, b.access, validRecipe())["id"])
	// アレンジの列（第 2 段階）。まだなければテストの中で足して、DB に直接入れる
	e.ensureColumn(t, "recipes", "parent_recipe_id", "INTEGER")
	e.exec(t, "UPDATE recipes SET parent_recipe_id = ? WHERE id = ?", parent, child)

	e.mustDelete(t, a.access, parent)

	assertErr(t, e.call("GET", rid(parent), nil, ""), 404, "not_found")
	e.getRecipe(t, child) // 子の詳細は 200
	if got := e.count(t, "SELECT parent_recipe_id FROM recipes WHERE id = ?", child); int64(got) != parent {
		t.Errorf("子の parent_recipe_id = %d、期待 %d（親を消しても変わらない）", got, parent)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", child); n != 1 {
		t.Errorf("子が消えた")
	}
}

// ---------------------------------------------------------------------------
// D10: 削除した id は、あとで別のレシピに使い回さない
// ---------------------------------------------------------------------------

func TestD10_Delete_IDsAreNeverReused(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	// いちばん新しい（id が最大の）レシピを消すたびに、新しい投稿の id が必ず大きくなる
	last := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	for i := 0; i < 3; i++ {
		e.mustDelete(t, a.access, last) // 表が空になることもある
		next := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		if next <= last {
			t.Fatalf("%d 回目: 削除した id %d のあとの新しい id = %d、期待 %d より大きい（使い回し）", i+1, last, next, last)
		}
		last = next
	}
	// 古い id の URL は、新しいレシピに化けずに 404 のまま
	assertErr(t, e.call("GET", rid(1), nil, ""), 404, "not_found")
}

// ---------------------------------------------------------------------------
// D11: 番号でない id → メソッドによらず 404。番号として読めるものに道にないメソッド → 405
// ---------------------------------------------------------------------------

func TestD11_Delete_PathRouting(t *testing.T) {
	e, a, _, id, _ := deleteSetup(t)
	for _, p := range []string{"/api/recipes/abc", "/api/recipes/", "/api/recipes/-1", "/api/recipes/+5", "/api/recipes/0", rid(id) + "/extra", "/api/recipes/99999999999999999999"} {
		for _, m := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
			t.Run(m+" "+p, func(t *testing.T) {
				assertErr(t, e.call(m, p, nil, a.access), 404, "not_found")
			})
		}
	}
	// 札がなくても、番号でない id は 404（札の確認より先。E7）
	for _, p := range []string{"/api/recipes/abc", "/api/recipes/-1", "/api/recipes/0"} {
		for _, m := range []string{"PUT", "DELETE"} {
			t.Run("札なし "+m+" "+p, func(t *testing.T) {
				assertErr(t, e.call(m, p, nil, ""), 404, "not_found")
			})
		}
	}
	// 番号として読めるもの（あってもなくても）に、GET・PUT・DELETE 以外は 405、Allow に 3 つ
	for _, p := range []string{rid(id), "/api/recipes/99999"} {
		for _, m := range []string{"POST", "PATCH"} {
			t.Run(m+" "+p, func(t *testing.T) {
				rec := e.call(m, p, nil, a.access)
				assertErr(t, rec, 405, "method_not_allowed")
				if got := rec.Header().Get("Allow"); got != "GET, PUT, DELETE" {
					t.Errorf("Allow = %q、期待 \"GET, PUT, DELETE\"", got)
				}
			})
		}
	}
	// 番号でない id への DELETE・PUT で、何も消えない
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 2 {
		t.Errorf("recipes = %d 件、期待 2", n)
	}
}
