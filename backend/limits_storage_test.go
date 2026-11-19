package main

// L1（DB の大きさ 1 GiB）の落ちるテスト。
// 場面は docs/scenarios-limits.md の LM23〜LM28。決まりの本体は docs/api-design-limits.md（2・3・5・10 節）。
// 大きさの測定は dbUsedBytes（既定は (page_count − freelist_count) × page_size）。LM23・LM24・LM28 は、測定と上限を差しかえて確かめる
// （1 GiB まで本当に入れない）。LM26 だけは、本物の DB に大きなレシピを入れて削除し、freelist_count が増えて測定値が下がることを確かめる。

import (
	"errors"
	"sync/atomic"
	"testing"
)

// LM23：使っている大きさが上限より 1 バイト小さい。投稿・登録 → 201。測定が呼ばれている（常に通る定数ではない）
func TestLimits_LM23_OneByteBelow(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	fs := newFakeStorage(t, 1000, 999)
	before := e.lim(t)
	okMap(t, e.attempt(a.access), 201)
	okMap(t, e.register(defaultReg(2)), 201)
	if got, want := e.lim(t), before.plus(1, 1, 1, 1); got != want {
		t.Errorf("通ったあとの件数 = %+v、期待 %+v", got, want)
	}
	if fs.calls.Load() == 0 {
		t.Errorf("DB の大きさの測定が 1 回も呼ばれていない")
	}
}

// LM24：使っている大きさが上限ちょうど。投稿・登録 → 429 storage_full（上限以上で断る）。ERROR のログが 1 行ずつ（使っている大きさ・上限が入る）。
// 何も保存しない。対は LM23（1 バイト小さければ通る）。上限を超えている場合（used > max）も同じ
func TestLimits_LM24_AtLimitRefuses(t *testing.T) {
	for _, c := range []struct {
		name      string
		max, used int64
	}{
		{"ちょうど", 5000123, 5000123},
		{"超えている", 5000123, 6000456},
	} {
		t.Run(c.name, func(t *testing.T) {
			e, buf := lgEnv(t)
			a := e.signup(t, 1)
			fs := newFakeStorage(t, c.max, c.used)
			before := e.lim(t)

			buf.Reset()
			assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)
			errs := lgLinesWithLevel(lgLines(t, buf), "ERROR")
			if len(errs) != 1 {
				t.Fatalf("投稿の 429 で ERROR が %d 行、期待 1 行: %s", len(errs), buf.String())
			}
			if !lgMentions(errs[0], c.max) || !lgMentions(errs[0], c.used) {
				t.Errorf("ERROR の行に、上限 %d と使っている大きさ %d が入っていない: %v", c.max, c.used, errs[0])
			}

			buf.Reset()
			assertLimit(t, e.register(defaultReg(2)), "storage_full", limMsgStorageFull, retryNone)
			if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) != 1 {
				t.Errorf("登録の 429 で ERROR が %d 行、期待 1 行: %s", len(errs), buf.String())
			}

			if got := e.lim(t); got != before {
				t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
			}
			if fs.calls.Load() == 0 {
				t.Errorf("DB の大きさの測定が 1 回も呼ばれていない")
			}
		})
	}
}

// LM25：満杯のとき、編集・削除・ログイン・読み出しは通る（削除が、満杯から抜ける道）。対：同じ状態で投稿は 429
func TestLimits_LM25_OtherRoutesPassWhenFull(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	newFakeStorage(t, 1000, 1000)
	assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)

	detail := e.getRecipe(t, id) // 読み出し 200
	okMap(t, e.call("GET", "/api/recipes", nil, ""), 200)
	e.mustPut(t, a.access, id, editBody(detail["version"], map[string]any{"title": "満杯でも編集できる"})) // 編集 200
	okMap(t, e.login(a.email, a.password), 200)                                                   // ログイン 200
	e.mustDelete(t, a.access, id)                                                                 // 削除 204
	assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)             // 測定が下がらない限り、満杯のまま
}

// LM26：満杯のあと、大きなレシピを削除して freelist_count が増える（ファイルは縮まない）→ 使っている大きさは page_count − freelist_count で下がり、投稿が通る。
// 本物の DB（差しかえなし）で確かめる。大きなレシピを 12 件入れて大きさを測り、それを上限にして満杯にし、全部削除して投稿する
func TestLimits_LM26_DeleteFreesPagesAndLeavesFullState(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	pragma := func(name string) int64 { return int64(e.count(t, "SELECT * FROM pragma_"+name+"()")) }
	used := func() int64 {
		v, err := dbUsedBytes(e.store.DB())
		if err != nil {
			t.Fatalf("dbUsedBytes: %v", err)
		}
		return v
	}
	formula := func() int64 { return (pragma("page_count") - pragma("freelist_count")) * pragma("page_size") }

	base := used()
	if base != formula() {
		t.Fatalf("測定値 = %d、期待 (page_count − freelist_count) × page_size = %d", base, formula())
	}
	var ids []int64
	for i := 0; i < 12; i++ {
		ids = append(ids, asInt(e.mustRecipe(t, a.access, bigRecipe(i+1))["id"]))
	}
	full := used()
	pcFull, freeFull := pragma("page_count"), pragma("freelist_count")
	if full != formula() {
		t.Fatalf("入れたあとの測定値 = %d、期待 %d", full, formula())
	}
	if full-base < 200_000 {
		t.Fatalf("12 件入れたのに測定値が %d バイトしか増えていない（準備の失敗）", full-base)
	}

	swapVar(t, &maxDBBytes, full) // いまの大きさを上限にする＝上限以上で満杯
	before := e.lim(t)
	assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}

	for _, id := range ids { // 削除は満杯でも通る
		e.mustDelete(t, a.access, id)
	}
	pcAfter, freeAfter := pragma("page_count"), pragma("freelist_count")
	if freeAfter <= freeFull {
		t.Errorf("削除のあと freelist_count = %d、期待 %d より大きい", freeAfter, freeFull)
	}
	if pcAfter < pcFull {
		t.Errorf("削除のあと page_count = %d、期待 %d 以上（ファイルは縮まない）", pcAfter, pcFull)
	}
	after := used()
	if after != formula() {
		t.Errorf("削除のあとの測定値 = %d、期待 %d", after, formula())
	}
	if after >= full {
		t.Fatalf("削除のあとの測定値 = %d、期待 %d より小さい（削除で空いたページを数えている）", after, full)
	}
	okMap(t, e.attempt(a.access), 201) // 満杯から抜けて、投稿が通る
}

// LM27：満杯のとき、番号札が済みの送り直し → 200（上限より前の確認。最初のレシピを返す）。対：新しい番号札は 429
func TestLimits_LM27_ReplayBeforeStorageCheck(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	key := nextKey()
	m1 := okMap(t, e.postRecipe(a.access, validRecipe(), key), 201)
	newFakeStorage(t, 1000, 1000)
	before := e.lim(t)
	m2 := okMap(t, e.postRecipe(a.access, validRecipe(), key), 200)
	if asInt(dig(m1, "recipe", "id")) != asInt(dig(m2, "recipe", "id")) {
		t.Errorf("送り直しの id = %v、期待 %v", dig(m2, "recipe", "id"), dig(m1, "recipe", "id"))
	}
	if got := e.lim(t); got != before {
		t.Errorf("送り直しで件数が変わった: 前 %+v 後 %+v", before, got)
	}
	assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)
}

// LM28：大きさの測定が失敗する（DB が壊れている）→ 500。保存しない（「断る」でも「通す」でもなく、止める。通すと上限が破れる）。
// 返事は JSON（英語の text/plain にしない）。対：測定が成功すれば同じ入力が通る
func TestLimits_LM28_MeasureFailureStops(t *testing.T) {
	broken := func(t *testing.T) *atomic.Int64 {
		var calls atomic.Int64
		swapVar(t, &dbUsedBytes, func(q queryer) (int64, error) {
			calls.Add(1)
			return 0, errors.New("database disk image is malformed")
		})
		return &calls
	}
	t.Run("投稿", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		calls := broken(t)
		before := e.lim(t)
		rec := e.attempt(a.access)
		assertStatus(t, rec, 500)
		assertJSONHeader(t, rec)
		if got := e.lim(t); got != before {
			t.Errorf("500 なのに件数が変わった: 前 %+v 後 %+v", before, got)
		}
		if calls.Load() == 0 {
			t.Errorf("測定が呼ばれていない")
		}
	})
	t.Run("登録", func(t *testing.T) {
		e := newTestEnv(t)
		calls := broken(t)
		before := e.lim(t)
		rec := e.register(defaultReg(1))
		assertStatus(t, rec, 500)
		assertJSONHeader(t, rec)
		if got := e.lim(t); got != before {
			t.Errorf("500 なのに件数が変わった: 前 %+v 後 %+v", before, got)
		}
		if calls.Load() == 0 {
			t.Errorf("測定が呼ばれていない")
		}
	})
	t.Run("対：測定が成功すれば通る", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		newFakeStorage(t, 1000, 10)
		okMap(t, e.attempt(a.access), 201)
		okMap(t, e.register(defaultReg(2)), 201)
	})
}
