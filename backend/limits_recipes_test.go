package main

// L2（1 人 200 件）と、二重・同時・順番（POST /api/recipes）の落ちるテスト。
// 場面は docs/scenarios-limits.md の LM1〜LM7・LM29〜LM32・LM34〜LM36。決まりの本体は docs/api-design-limits.md（2・3・4・5 節）。
// 「ない」を確かめる場面（断ったとき post_log・番号札の行・レシピが増えない）には、必ず「ある」の対（通ったときは増える）を付けてある。
// 200 件の準備は SQL で直接足す（fillRecipes。post_log を増やさず、L2 の「いま在る数」だけを作る）。

import (
	"fmt"
	"net/http/httptest"
	"testing"
)

// 数の本体は limits.go の変数（既定の値は docs/api-design-limits.md 2 節の表）。
// ほかのテストが既定の数を前提にしているので、ここで既定の数と、post_log の形を確かめる。
func TestLimits_DefaultNumbersAndPostLogShape(t *testing.T) {
	if int64(maxRecipesPerUser) != 200 {
		t.Errorf("maxRecipesPerUser = %d、期待 200", maxRecipesPerUser)
	}
	if int64(maxPostsPerHour) != 30 {
		t.Errorf("maxPostsPerHour = %d、期待 30", maxPostsPerHour)
	}
	if int64(maxSignupsPerHour) != 20 {
		t.Errorf("maxSignupsPerHour = %d、期待 20", maxSignupsPerHour)
	}
	if int64(maxDBBytes) != 1<<30 {
		t.Errorf("maxDBBytes = %d、期待 %d（1 GiB）", maxDBBytes, int64(1)<<30)
	}
	// 列と (user_id, created_at) の索引（5 節）
	assertPostLogShape(t, newTestEnv(t), "新しい DB")
}

// LM1：A が 199 件在る。1 件投稿 → 201。200 件になる（「ある」の側：post_log・番号札・レシピがそれぞれ 1 増える）
func TestLimits_LM1_199Then201(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 199)
	before := e.lim(t)
	key := nextKey()
	r := recipeOf(t, okMap(t, e.postRecipe(a.access, validRecipe(), key), 201))
	if got := e.recipesOf(t, a.id); got != 200 {
		t.Errorf("A のレシピ = %d 件、期待 200", got)
	}
	if got, want := e.lim(t), before.plus(1, 1, 1, 0); got != want {
		t.Errorf("保存したあとの件数 = %+v、期待 %+v（recipes・post_log・番号札が 1 ずつ増える）", got, want)
	}
	if got := e.queryString(t, "SELECT created_at FROM post_log WHERE user_id = ?", a.id); got != formatTS(e.clock.Now()) {
		t.Errorf("post_log.created_at = %s、期待 %s（clock の今）", got, formatTS(e.clock.Now()))
	}
	_ = r
}

// LM2：A が 200 件在る。投稿 → 429 recipe_limit。レシピは 200 件のまま・post_log は増えない・番号札の行も作らない
// （「ある」の対は LM1：通ったときは 3 つとも増える）
func TestLimits_LM2_200Then429(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 200)
	before := e.lim(t)
	key := nextKey()
	rec := e.postRecipe(a.access, validRecipe(), key)
	assertLimit(t, rec, "recipe_limit", limMsgRecipeLimit, retryNone)
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, key); got != 0 {
		t.Errorf("断ったのに番号札の行が %d 行できた", got)
	}
	if got := e.recipesOf(t, a.id); got != 200 {
		t.Errorf("A のレシピ = %d 件、期待 200", got)
	}
	// 対：199 件にすれば同じ入力が通る（上の 429 が「数」で決まっていることの確かめ）
	e.exec(t, "DELETE FROM recipes WHERE user_id = ? AND id = (SELECT MIN(id) FROM recipes WHERE user_id = ?)", a.id, a.id)
	okMap(t, e.postRecipe(a.access, validRecipe(), key), 201)
	if got := e.postLogOf(t, a.id); got != 1 {
		t.Errorf("通ったあとの post_log = %d 行、期待 1", got)
	}
}

// LM3：LM2 のあと A が 1 件削除→199 件→投稿 → 201（削除で数が戻る）
func TestLimits_LM3_DeleteRestoresRoom(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	own := asInt(e.mustRecipe(t, a.access, validRecipe())["id"]) // API で作った 1 件（これだけ削除する）
	e.fillRecipes(t, a.id, 199)                                  // 合計 200 件
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
	e.mustDelete(t, a.access, own)
	if got := e.recipesOf(t, a.id); got != 199 {
		t.Fatalf("削除後の A のレシピ = %d 件、期待 199", got)
	}
	okMap(t, e.attempt(a.access), 201)
	if got := e.recipesOf(t, a.id); got != 200 {
		t.Errorf("投稿後の A のレシピ = %d 件、期待 200", got)
	}
}

// LM4：A が 200 件・B が 0 件。B が投稿 → 201（数は人ごと）。A はまだ 429（対）
func TestLimits_LM4_PerUser(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	e.fillRecipes(t, a.id, 200)
	okMap(t, e.attempt(b.access), 201)
	if got := e.recipesOf(t, b.id); got != 1 {
		t.Errorf("B のレシピ = %d 件、期待 1", got)
	}
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
}

// LM5：A が 200 件。編集（PUT）・削除・読み出しは上限で断らない（編集 200・削除 204・読み出し 200）。
// 対：同じ 200 件の A の投稿は 429。削除で 199 件になったあとの投稿は 201
func TestLimits_LM5_NonPostRoutesPass(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	e.fillRecipes(t, a.id, 199)
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone) // 200 件で上限が効いている

	detail := e.getRecipe(t, id)                                                             // 読み出し 200
	e.mustPut(t, a.access, id, editBody(detail["version"], map[string]any{"title": "編集した"})) // 編集 200
	if got := e.getRecipe(t, id)["title"]; got != "編集した" {
		t.Errorf("編集が反映されていない: title = %v", got)
	}
	okMap(t, e.call("GET", "/api/recipes", nil, ""), 200) // 一覧の読み出し
	e.mustDelete(t, a.access, id)                         // 削除 204

	okMap(t, e.attempt(a.access), 201) // 199 件に減ったので通る
}

// LM6：A が 199 件。同時に 2 本（番号札がちがう）投稿 → 片方 201・もう片方 429 recipe_limit。最後は 200 件
// 2 本が、トランザクションの前（beforeTxHook の "create"）にそろってから先へ進む（合図で重ねる。数えて作るが 1 つのトランザクション）
func TestLimits_LM6_ConcurrentLastSlot(t *testing.T) {
	e, app := hookEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 199)
	ov := newLimOverlap(2)
	app.beforeTxHook = func(op string) {
		if op == "create" {
			ov.arrive()
		}
	}
	recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder { return e.attempt(a.access) })
	app.beforeTxHook = nil
	if got := ov.arrived(); got != 2 {
		t.Logf("hook に着いたのは %d 本（2 本そろわなかった。先頭で 1 本ずつにする作りなら、これでもよい）", got)
	}
	if got := statusCounts(recs); got[201] != 1 || got[429] != 1 {
		t.Fatalf("状態番号の数 = %v、期待 201 が 1 本・429 が 1 本", got)
	}
	assertLimit(t, pickStatus(t, recs, 429), "recipe_limit", limMsgRecipeLimit, retryNone)
	if got := e.recipesOf(t, a.id); got != 200 {
		t.Errorf("最後の A のレシピ = %d 件、期待 200（201 件になっていない）", got)
	}
	if got := e.postLogOf(t, a.id); got != 1 {
		t.Errorf("post_log = %d 行、期待 1（通った 1 本ぶんだけ）", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ?", a.id); got != 1 {
		t.Errorf("番号札の行 = %d、期待 1（断った側は記録しない）", got)
	}
}

// LM7：A が 200 件。アレンジの投稿（親あり）→ 429 recipe_limit。親の確認より前なので、親が消えていても 429。
// 対：199 件ならアレンジは 201（同じ入力）
func TestLimits_LM7_ArrangeBeforeParentCheck(t *testing.T) {
	e, _, b, parent := arrSetup(t) // a が作者、b がアレンジする人
	e.fillRecipes(t, b.id, 200)
	before := e.lim(t)

	t.Run("親がある", func(t *testing.T) {
		assertLimit(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), "recipe_limit", limMsgRecipeLimit, retryNone)
		if got := e.lim(t); got != before {
			t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
		}
	})
	t.Run("親が消えている（parentCopy も付いている）", func(t *testing.T) {
		e.exec(t, "DELETE FROM recipes WHERE id = ?", asInt(parent["id"]))
		before := e.lim(t)
		assertLimit(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), "recipe_limit", limMsgRecipeLimit, retryNone)
		if got := e.lim(t); got != before {
			t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
		}
	})
	t.Run("対：199 件なら、親が消えていても 201（parentCopy から）。post_log が 1 増える", func(t *testing.T) {
		e.exec(t, "DELETE FROM recipes WHERE user_id = ? AND id = (SELECT MIN(id) FROM recipes WHERE user_id = ?)", b.id, b.id)
		before := e.lim(t)
		okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201)
		if got, want := e.lim(t), before.plus(1, 1, 1, 0); got != want {
			t.Errorf("通ったあとの件数 = %+v、期待 %+v", got, want)
		}
	})
}

// LM29：同じ番号札で 2 回投稿（A は 29 件在る）。最初は 201、2 回目は 200（最初のレシピ）。件数は 30・post_log は 1 行ぶんだけ増える
func TestLimits_LM29_SameKeyTwice(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 29)
	before := e.lim(t)
	key := nextKey()
	m1 := okMap(t, e.postRecipe(a.access, validRecipe(), key), 201)
	m2 := okMap(t, e.postRecipe(a.access, validRecipe(), key), 200)
	if fmt.Sprint(m1) != fmt.Sprint(m2) {
		t.Errorf("2 回目の内容が最初とちがう:\n1: %v\n2: %v", m1, m2)
	}
	if got := e.recipesOf(t, a.id); got != 30 {
		t.Errorf("A のレシピ = %d 件、期待 30", got)
	}
	if got, want := e.lim(t), before.plus(1, 1, 1, 0); got != want {
		t.Errorf("2 回送ったあとの件数 = %+v、期待 %+v（1 回ぶんだけ増える）", got, want)
	}
}

// LM30：A が 200 件で 429 のあと、同じ番号札で、1 件削除してから送り直し → 201（断ったときは番号札を記録していない。普通の新しい投稿）。番号札の行は 1 つ
func TestLimits_LM30_RetryAfterDeleteWithSameKey(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	own := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	e.fillRecipes(t, a.id, 199)
	key := nextKey()
	assertLimit(t, e.postRecipe(a.access, validRecipe(), key), "recipe_limit", limMsgRecipeLimit, retryNone)
	if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, key); got != 0 {
		t.Fatalf("断った時点で番号札の行が %d 行ある、期待 0", got)
	}
	e.mustDelete(t, a.access, own)
	before := e.lim(t)
	okMap(t, e.postRecipe(a.access, validRecipe(), key), 201) // 200 ではなく 201（新しい投稿）
	if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, key); got != 1 {
		t.Errorf("番号札の行 = %d、期待 1", got)
	}
	if got, want := e.lim(t), before.plus(1, 1, 1, 0); got != want {
		t.Errorf("送り直したあとの件数 = %+v、期待 %+v", got, want)
	}
}

// LM31：同じ番号札・同時に 2 本、A は 199 件 → 片方 201・もう片方 200（最初のレシピ）。件数 200。post_log は 1 行
// （番号札の鍵で 1 本ずつになる。2 本目は鍵を待つので、そろえる合図は置かず、同時に送るだけにする＝既存の「同時に 10 回送る」と同じ形）
func TestLimits_LM31_SameKeyConcurrent(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 199)
	key := nextKey()
	recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder { return e.postRecipe(a.access, validRecipe(), key) })
	if got := statusCounts(recs); got[201] != 1 || got[200] != 1 {
		t.Fatalf("状態番号の数 = %v、期待 201 が 1 本・200 が 1 本", got)
	}
	id1 := asInt(recipeOf(t, decodeMap(t, pickStatus(t, recs, 201)))["id"])
	id2 := asInt(recipeOf(t, decodeMap(t, pickStatus(t, recs, 200)))["id"])
	if id1 != id2 {
		t.Errorf("200 の返事の id = %d、期待 %d（最初のレシピ）", id2, id1)
	}
	if got := e.recipesOf(t, a.id); got != 200 {
		t.Errorf("A のレシピ = %d 件、期待 200", got)
	}
	if got := e.postLogOf(t, a.id); got != 1 {
		t.Errorf("post_log = %d 行、期待 1", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, key); got != 1 {
		t.Errorf("番号札の行 = %d、期待 1", got)
	}
}

// LM32（サーバー側だけ。画面側は画面のテストで）：別のタブで A が 200 件目を投稿した直後、このタブで投稿 → 429 recipe_limit（入力は何も保存されない）
func TestLimits_LM32_OtherTabTookLastSlot(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 199)
	okMap(t, e.postRecipe(a.access, validRecipe(), nextKey()), 201) // 別のタブ
	before := e.lim(t)
	assertLimit(t, e.postRecipe(a.access, validRecipe(), nextKey()), "recipe_limit", limMsgRecipeLimit, retryNone) // このタブ
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
}

// LM34：A が 200 件。壊れた本文（JSON でない）・タイトルが空の投稿 → 400（本文の確認が上限より先）。何も保存しない。
// 対：直した本文は 429（上限が効いている）
func TestLimits_LM34_BadBodyBeforeLimit(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 200)
	before := e.lim(t)
	t.Run("JSON でない", func(t *testing.T) {
		rec := e.postRecipe(a.access, "{これは JSON ではない", nextKey())
		assertStatus(t, rec, 400)
		assertJSONHeader(t, rec)
	})
	t.Run("タイトルが空", func(t *testing.T) {
		assertFieldErr(t, e.postRecipe(a.access, withOver(validRecipe(), map[string]any{"title": ""}), nextKey()), "title", "")
	})
	if got := e.lim(t); got != before {
		t.Errorf("400 なのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
}

// LM35：A が 200 件・満杯。投稿 → 429 storage_full（L1 が L2 より先）。対：満杯でなければ recipe_limit
func TestLimits_LM35_StorageBeforeRecipeLimit(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 200)
	fs := newFakeStorage(t, 1000, 1000) // ちょうど上限＝満杯
	assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)
	if fs.calls.Load() == 0 {
		t.Errorf("DB の大きさの測定が 1 回も呼ばれていない")
	}
	fs.used.Store(999) // 1 バイト足りる
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
}

// LM36：A が 200 件・30 件作った（post_log 30 行）。投稿 → 429 recipe_limit（L2 が L3 より先）。
// 対：199 件なら post_rate（L3 まで進む）
func TestLimits_LM36_RecipeLimitBeforePostRate(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.fillRecipes(t, a.id, 200)
	e.fillPostLog(t, a.id, 30, e.clock.Now())
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
	e.exec(t, "DELETE FROM recipes WHERE user_id = ? AND id = (SELECT MIN(id) FROM recipes WHERE user_id = ?)", a.id, a.id)
	assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600) // 30 行とも「いま」＝いちばん古い行 + 1 時間 − 今 = 3,600
}
