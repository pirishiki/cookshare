package main

// 画面の全マスの表（frontend/src/new-revenge-matrix.test.ts）の「返らない」の主張のうち、返事の欄（fields）についての主張を、本物のサーバーで確かめる。
// 偽のサーバー（frontend/src/testing/fakeApi.ts の createRecipe）は revengeOf・親の一致を確かめない（その返事はテストが仕込む）ので、偽のサーバーで流しても確かめにならない。
// 画面の describeNeverProofs（frontend/src/testing/neverProofs.ts）が、このテストの名前と、見ている欄の名前があることを確かめる。
// 2026-11-27 にユーザーが決定（「ありえない」の除きすぎが 3-4 で 2 回続いたため、除く理由の「返らない」を流して確かめる）。

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

// fieldsOfRec は、返事の fields の名前（JSON でない・fields がないときは空）
func fieldsOfRec(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var m map[string]any
	if json.Unmarshal(body, &m) != nil {
		return nil
	}
	f, _ := m["fields"].(map[string]any)
	return f
}

// neverBodies は、revengeOf を送らない投稿のいろいろな形（親なし・親あり・ない親・壊れた写し・壊れた本文・同じ札の送り直し）
func neverBodies(t *testing.T, e *rvEnv) map[string]map[string]any {
	t.Helper()
	parent := e.getRecipe(t, e.r)
	return map[string]map[string]any{
		"親なしの正しい投稿":  validRecipe(),
		"親ありの正しい投稿":  arrangeBody(parent, nil),
		"作られたことがない親": arrangeBody(parent, map[string]any{"parentRecipeId": 999999}),
		"写しが親とちがう":   arrangeBody(parent, map[string]any{"parentCopy": map[string]any{"title": "ちがう"}}),
		"題が型ちがい":     withOver(validRecipe(), map[string]any{"title": 1}),
		"親ありで題が空":    arrangeBody(parent, map[string]any{"title": ""}),
	}
}

// 「アレンジ版として投稿する」のあと（revengeOf を外して送る）・revenge を使わない開き方：fields.revengeOf の 400・404 は返らない
func TestNever_RecipePostWithoutRevengeOf(t *testing.T) {
	const road = "POST /api/recipes" // 画面の確かめ（goTestProblems）が、この道のテストかを見る
	t.Logf("道：%s", road)
	e := newRvEnv(t)
	n := 0
	for name, body := range neverBodies(t, e) {
		if _, has := body["revengeOf"]; has {
			t.Fatalf("%s：revengeOf を送らない形のはずが、入っている", name)
		}
		key := nextKey()
		for i := 0; i < 2; i++ { // 1 回目と、同じ札の送り直し（済みの札の 200 の道も通す）
			rec := e.postRecipe(e.a.access, body, key)
			n++
			if _, bad := fieldsOfRec(t, rec.Body.Bytes())["revengeOf"]; bad {
				t.Errorf("%s：revengeOf を送らないのに fields.revengeOf が返った：%d %s", name, rec.Code, rec.Body.String())
			}
		}
	}
	if n != 12 {
		t.Errorf("流した要求 = %d、期待 12（形 6 × 1 回目・送り直し）", n)
	}
	// 対（ある）：revengeOf を送れば、記録がないときに fields.revengeOf の 404 が返る（確かめの形が、欄を読めている）
	rec := e.postRecipe(e.a.access, e.revengeBody(t, e.r, 999999, nil), nextKey())
	if _, ok := fieldsOfRec(t, rec.Body.Bytes())["revengeOf"]; !ok || rec.Code != 404 {
		t.Errorf("対：revengeOf を送ったのに fields.revengeOf の 404 でない：%d %s", rec.Code, rec.Body.String())
	}
}

// もう気にしない（PUT）・戻す（DELETE）は、速さ・満杯の上限で断らない：429 は返らない（画面の mine-dismiss-matrix.test.ts の「もう気にしないの 429」）。
// 速さの上限を外さないまま（noRates を呼ばない）、続けて 120 回送り、満杯にしてからも送る
func TestNever_DismissNo429(t *testing.T) {
	const putRoad, delRoad = "PUT /api/cooks/{id}/dismiss", "DELETE /api/cooks/{id}/dismiss"
	t.Logf("道：%s・%s", putRoad, delRoad)
	e := &rvEnv{ckEnv: newCkEnv(t)}
	e.a = e.signup(t, 2)
	cook := e.failCook(t, e.a.access, e.r)
	check := func(what string, rec interface{ Result() *http.Response }) {
		t.Helper()
		if code := rec.Result().StatusCode; code != 204 {
			t.Fatalf("%s：状態 %d、期待 204（429 は返らない）", what, code)
		}
	}
	for i := 0; i < 60; i++ {
		check(putRoad, e.mrDismiss(e.a.access, cook))
		check(delRoad, e.mrUndismiss(e.a.access, cook))
	}
	newFakeStorage(t, 100, 100)
	// 対（ある）：同じ満杯で、記録の書き足しは 429（満杯の作りが効いている）
	assertLimit(t, e.cook(e.a.access, e.r, map[string]any{"result": "fail"}, nextKey()), "storage_full", limMsgStorageFull, retryNone)
	check(putRoad+"（満杯）", e.mrDismiss(e.a.access, cook))
	check(delRoad+"（満杯）", e.mrUndismiss(e.a.access, cook))
}

// parent も revenge も使わない画面（revenge だけの開き方）：親の欄も revengeOf も送らないので、fields.parentRecipeId・parentCopy・revengeOf の返事は返らない
func TestNever_RecipePostWithoutParent(t *testing.T) {
	const road = "POST /api/recipes"
	t.Logf("道：%s", road)
	e := newRvEnv(t)
	bodies := map[string]map[string]any{
		"正しい投稿":  validRecipe(),
		"題が型ちがい": withOver(validRecipe(), map[string]any{"title": 1}),
		"題が空":    withOver(validRecipe(), map[string]any{"title": ""}),
	}
	n := 0
	for name, body := range bodies {
		for _, k := range []string{"parentRecipeId", "parentVersion", "parentCopy", "revengeOf"} {
			if _, has := body[k]; has {
				t.Fatalf("%s：%s を送らない形のはずが、入っている", name, k)
			}
		}
		key := nextKey()
		for i := 0; i < 2; i++ { // 1 回目と、同じ札の送り直し
			rec := e.postRecipe(e.a.access, body, key)
			n++
			f := fieldsOfRec(t, rec.Body.Bytes())
			for _, k := range []string{"parentRecipeId", "parentCopy", "revengeOf"} {
				if _, bad := f[k]; bad {
					t.Errorf("%s：親・revengeOf を送らないのに fields.%s が返った：%d %s", name, k, rec.Code, rec.Body.String())
				}
			}
		}
	}
	if n != 6 {
		t.Errorf("流した要求 = %d、期待 6", n)
	}
	// 対（ある）：作られたことがない親を送れば fields.parentRecipeId の 404 が返る
	rec := e.postRecipe(e.a.access, arrangeBody(e.getRecipe(t, e.r), map[string]any{"parentRecipeId": 999999}), nextKey())
	if _, ok := fieldsOfRec(t, rec.Body.Bytes())["parentRecipeId"]; !ok || rec.Code != 404 {
		t.Errorf("対：ない親を送ったのに fields.parentRecipeId の 404 でない：%d %s", rec.Code, rec.Body.String())
	}
}

// 以下 3 つ（2026-11-28、3-4 の画面の最初のレビュー R2）：画面の表の、条件つきの「返らない」の主張を、本物のサーバーで確かめる。
// 前は偽のサーバーで流すだけで、偽のサーバーが本物とずれても緑になった。画面の行は never.realTest にこの名前を書く
// （frontend/src/testing/neverProofs.ts が、名前・道のメソッドがあることを確かめる）。

// 戻す（DELETE /api/cooks/{id}/dismiss）：生きている記録には 404 を返さない。外したあとで記録が消えたら 404 で、204・429 は返らない（満杯でも）。
// 画面の mine-dismiss-matrix.test.ts の「戻す×生きている記録×404」「戻す×外した記録が戻す前に消された×204・429」
func TestNever_UndismissStatuses(t *testing.T) {
	const road = "DELETE /api/cooks/{id}/dismiss"
	t.Logf("道：%s", road)
	e := newRvEnv(t)
	live := e.failCook(t, e.a.access, e.r)
	if code := e.mrUndismiss(e.a.access, live).Code; code == 404 {
		t.Errorf("外していない生きている記録を戻すと 404（返らないはず）")
	}
	assertStatus(t, e.mrDismiss(e.a.access, live), 204)
	if code := e.mrUndismiss(e.a.access, live).Code; code == 404 {
		t.Errorf("外した生きている記録を戻すと 404（返らないはず）")
	}
	// 画面の対象「生きている記録」は、普通の行のほかに、レシピが消えた記録の行もふくむ（記録はレシピの削除で消えない＝MR4）。
	// レシピが消えた記録の戻すも 404 にならない（2026-11-28、再レビュー 1 回目の F8：前は普通の行だけを流していた）
	other := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	orphan := e.failCook(t, e.a.access, other)
	assertStatus(t, e.mrDismiss(e.a.access, orphan), 204)
	assertStatus(t, e.deleteRecipe(e.o.access, other), 204)
	if code := e.mrUndismiss(e.a.access, orphan).Code; code == 404 {
		t.Errorf("レシピが消えた記録を戻すと 404（記録は生きているので返らないはず）")
	}
	gone := e.failCook(t, e.a.access, e.r)
	assertStatus(t, e.mrDismiss(e.a.access, gone), 204)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", gone), nil, e.a.access), 204) // 記録を消す（本物の道）
	for _, full := range []bool{false, true} {
		if full {
			newFakeStorage(t, 100, 100)
		}
		if code := e.mrUndismiss(e.a.access, gone).Code; code == 204 || code == 429 {
			t.Errorf("消えた記録を戻すと %d（満杯 %v。204・429 は返らないはず）", code, full)
		} else if code != 404 {
			t.Errorf("消えた記録を戻すと %d、期待 404（満杯 %v）", code, full)
		}
	}
}

// 戻す（PUT /api/recipes/{id}/want・staple）：生きているレシピには 404 を返さない。上限の数まで付けてあっても、レシピが消えていれば 404 で、
// 204・429 は返らない（レシピの確認が上限より先）。画面の mine-remove-matrix.test.ts の「戻す×自分の行（普通）×404」「戻す×外したレシピが戻す前に消された×204・429」
func TestNever_MineRestoreStatuses(t *testing.T) {
	const road = "PUT /api/recipes/{id}/want・staple"
	t.Logf("道：%s", road)
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			ids := mrFiller(t, e, mrLimit+3)
			live, gone := ids[mrLimit], ids[mrLimit+1]
			// 上限より少ないときに消えたレシピも 404 で、204 は返らない（2026-11-28、再レビュー 1 回目の F8：前は上限まで付けた状態だけを流していた）
			early := ids[mrLimit+2]
			assertStatus(t, e.deleteRecipe(e.o.access, early), 204)
			if code := e.mrMark(k, "PUT", e.a.access, early).Code; code != 404 {
				t.Errorf("上限より少ないとき、消えたレシピに付けると %d、期待 404（204 は返らないはず）", code)
			}
			for i := 0; i < 2; i++ { // 付ける・もう付いている
				if code := e.mrMark(k, "PUT", e.a.access, live).Code; code == 404 {
					t.Errorf("生きているレシピに付けると 404（%d 回目。返らないはず）", i+1)
				}
			}
			assertStatus(t, e.mrMark(k, "DELETE", e.a.access, live), 204)
			e.mrSeedRows(t, k, e.a.id, ids[:mrLimit], e.clock.Now()) // 上限の数まで付けてある
			assertStatus(t, e.deleteRecipe(e.o.access, gone), 204)
			if code := e.mrMark(k, "PUT", e.a.access, gone).Code; code == 204 || code == 429 {
				t.Errorf("消えたレシピに付けると %d（204・429 は返らないはず）", code)
			} else if code != 404 {
				t.Errorf("消えたレシピに付けると %d、期待 404", code)
			}
			// 対（ある）：同じ上限で、生きているレシピに新しく付けると 429（上限の作りが効いている）
			if code := e.mrMark(k, "PUT", e.a.access, live).Code; code != 429 {
				t.Errorf("対：上限の数まで付けてあるのに、新しく付けると %d、期待 429", code)
			}
		})
	}
}

// なるほど（PUT・DELETE /api/tips/{id}/thanks）：他人の生きているコツには 404 を返さない。コツが消えたら 404 で、204・403 は返らない。
// 画面の tips-matrix.test.ts の「生きているコツへの 404」「消えたコツへの 204・403」（付けていない・付けてあるの両方）
func TestNever_ThanksStatuses(t *testing.T) {
	const putRoad, delRoad = "PUT /api/tips/{id}/thanks", "DELETE /api/tips/{id}/thanks"
	t.Logf("道：%s・%s", putRoad, delRoad)
	e := newRvEnv(t)
	cookA, tipA := e.newTip(t, e.b.access, "付けていないコツ")
	cookB, tipB := e.newTip(t, e.b.access, "付けてあるコツ")
	assertStatus(t, e.thank(e.a.access, tipB), 204)
	for _, tip := range []int64{tipA, tipB} {
		if code := e.thank(e.a.access, tip).Code; code == 404 {
			t.Errorf("%s：生きているコツ %d に 404（返らないはず）", putRoad, tip)
		}
		if code := e.unthank(e.a.access, tip).Code; code == 404 {
			t.Errorf("%s：生きているコツ %d に 404（返らないはず）", delRoad, tip)
		}
	}
	assertStatus(t, e.thank(e.a.access, tipB), 204) // 付けてある状態に戻す
	for _, cook := range []int64{cookA, cookB} {
		assertStatus(t, e.delTip(e.b.access, cook), 204) // 作者がコツを消す
	}
	// レシピごと消えて、コツも消えた形（画面の対象「消えたコツ」の 404recipe）も同じ（2026-11-28、再レビュー 1 回目の F8）
	other := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	_, tipC := e.newTipIn(t, e.b.access, other, "レシピごと消えるコツ")
	assertStatus(t, e.thank(e.a.access, tipC), 204)
	_, tipD := e.newTipIn(t, e.b.access, other, "レシピごと消える、付けていないコツ")
	assertStatus(t, e.deleteRecipe(e.o.access, other), 204)
	for _, tip := range []int64{tipA, tipB, tipC, tipD} {
		for _, m := range []string{"PUT", "DELETE"} {
			var code int
			if m == "PUT" {
				code = e.thank(e.a.access, tip).Code
			} else {
				code = e.unthank(e.a.access, tip).Code
			}
			if code == 204 || code == 403 {
				t.Errorf("%s：消えたコツ %d に %d（204・403 は返らないはず）", m, tip, code)
			} else if code != 404 {
				t.Errorf("%s：消えたコツ %d に %d、期待 404", m, tip, code)
			}
		}
	}
}
