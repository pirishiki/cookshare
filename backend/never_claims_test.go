package main

// 画面の全マスの表（frontend/src/new-revenge-matrix.test.ts）の「返らない」の主張のうち、返事の欄（fields）についての主張を、本物のサーバーで確かめる。
// 偽のサーバー（frontend/src/testing/fakeApi.ts の createRecipe）は revengeOf・親の一致を確かめない（その返事はテストが仕込む）ので、偽のサーバーで流しても確かめにならない。
// 画面の describeNeverProofs（frontend/src/testing/neverProofs.ts）が、このテストの名前と、見ている欄の名前があることを確かめる。
// 2026-11-27 にユーザーが決定（「ありえない」の除きすぎが 3-4 で 2 回続いたため、除く理由の「返らない」を流して確かめる）。

import (
	"encoding/json"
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
