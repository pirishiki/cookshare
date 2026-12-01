package main

// 4-1 全体の見直しのサーバーの F2：レシピ 1 件（本体・材料・手順・arrange）を、トランザクションの外で
// 別々の問い合わせで読んでいたので、間に編集・削除が入ると、版の混ざった中身（題は古く材料は新しい、
// 材料 0 件の 200 など）を返しえた。詳細（GET）と、番号札の送り直し（POST の 2 回目＝respondExisting）の 2 つの道。
// 決まり：1 件の中身は 1 つの読み取りのトランザクションで読む（家系図・差分の FM13 と同じ。api-design-minimum.md の
// 「詳細は 1 つの読み取りで読む」の箇条）。
//
// 間に入る要求は、本体を読んだ直後の差しこみ口（recipeReadHook）から別の流れで出す。
// 待ちは「その要求が終わった」か「接続の空きを待ち始めた（db.Stats().WaitCount が増えた）」のどちらかの合図で、
// 上限つきで確かめる（固定の sleep で当てない）。

import (
	"fmt"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// dsInterleave は、次に読むレシピの本体のあとに一度だけ act を別の流れで動かし、終わるか接続待ちに入るまで待つ。
// 戻り値は act が終わるのを待つ関数（後片づけ。漏れた流れを残さない）
// hook は、差しこみ口の変数（いまは recipeReadHook だけ）。
func dsInterleave(t *testing.T, e *testEnv, hook *func(), act func()) (waitAct func()) {
	t.Helper()
	// 1 回だけ。sync.Once は使わない（間に入った編集も loadRecipeFrom を通って差しこみ口を呼ぶので、
	// 1 回目が終わるまで 2 回目を待たせる sync.Once だと、編集が止まる）。2 回目以降は何もせず戻る
	var fired atomic.Bool
	done := make(chan struct{})
	started := make(chan struct{})
	*hook = func() {
		if !fired.CompareAndSwap(false, true) {
			return
		}
		func() {
			close(started)
			before := e.store.DB().Stats().WaitCount
			go func() { act(); close(done) }()
			deadline := time.Now().Add(5 * time.Second)
			for time.Now().Before(deadline) {
				select {
				case <-done:
					return // 間に入って終わった（直す前の形）
				default:
				}
				if e.store.DB().Stats().WaitCount > before {
					return // 接続の空きを待ち始めた（読み取りが終わるまで入れない）
				}
				time.Sleep(time.Millisecond)
			}
			t.Errorf("間に入る要求が、終わりも接続待ちもしない")
		}()
	}
	t.Cleanup(func() { *hook = nil })
	return func() {
		t.Helper()
		select {
		case <-started:
		default:
			t.Fatalf("差しこみ口が呼ばれていない（本体を読んでいない）")
		}
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatalf("間に入った要求が終わらない")
		}
	}
}

// dsEditBody は、版 1 のレシピを、題・材料・手順とも別のものに直す本文
func dsEditBody() map[string]any {
	return map[string]any{
		"title":          "新しい題",
		"description":    "直した",
		"ingredients":    []map[string]any{ing("豚肉", "200g")},
		"steps":          []string{"焼く"},
		"cookingMinutes": 10,
		"servings":       1,
		"version":        1,
	}
}

// dsAssertWhole は、返事の recipe が「版 1 のまま全部」か「版 2 に全部」のどちらかか（混ざっていないか）を確かめる
func dsAssertWhole(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	m := okMap(t, rec, 200)
	r := dig(m, "recipe").(map[string]any)
	got := fmt.Sprintf("v%v %v %v %v", r["version"], r["title"], r["ingredients"], r["steps"])
	old := "v1 肉じゃが [map[amount:300g name:鶏もも肉] map[amount:1個 name:玉ねぎ]] [切る 煮る]"
	edited := "v2 新しい題 [map[amount:200g name:豚肉]] [焼く]"
	if got != old && got != edited {
		t.Errorf("版の混ざった中身を返した:\n  返事 %s\n  期待 %s\n  か   %s", got, old, edited)
	}
}

func TestDetailSnapshot_EditBetweenReads(t *testing.T) {
	roads := []struct {
		name string
		read func(e *testEnv, s session, id int64, key string) *httptest.ResponseRecorder
	}{
		{"詳細（GET）", func(e *testEnv, s session, id int64, _ string) *httptest.ResponseRecorder {
			return e.call("GET", fmt.Sprintf("/api/recipes/%d", id), nil, "")
		}},
		{"番号札の送り直し（POST の 2 回目）", func(e *testEnv, s session, _ int64, key string) *httptest.ResponseRecorder {
			return e.postRecipe(s.access, validRecipe(), key)
		}},
	}
	for _, rd := range roads {
		t.Run(rd.name+"：本体を読んだあとに編集", func(t *testing.T) {
			e := newTestEnv(t)
			s := e.signup(t, 1)
			key := nextKey()
			id := asInt(dig(okMap(t, e.postRecipe(s.access, validRecipe(), key), 201), "recipe", "id"))
			wait := dsInterleave(t, e, &recipeReadHook, func() {
				assertStatusNoT(e.call("PUT", fmt.Sprintf("/api/recipes/%d", id), dsEditBody(), s.access), 200)
			})
			rec := rd.read(e, s, id, key)
			wait()
			dsAssertWhole(t, rec)
		})
		t.Run(rd.name+"：本体を読んだあとに削除", func(t *testing.T) {
			e := newTestEnv(t)
			s := e.signup(t, 1)
			key := nextKey()
			id := asInt(dig(okMap(t, e.postRecipe(s.access, validRecipe(), key), 201), "recipe", "id"))
			wait := dsInterleave(t, e, &recipeReadHook, func() {
				assertStatusNoT(e.call("DELETE", fmt.Sprintf("/api/recipes/%d", id), nil, s.access), 204)
			})
			rec := rd.read(e, s, id, key)
			wait()
			// 消される前の全部（200）か、消えた（404）。材料 0 件の 200 は混ざった中身
			if rec.Code == 404 {
				return
			}
			m := okMap(t, rec, 200)
			r := dig(m, "recipe").(map[string]any)
			if ings, _ := r["ingredients"].([]any); len(ings) != 2 {
				t.Errorf("消される途中の中身を返した：材料 %d 行（期待 2 行か 404）: %v", len(ings), r)
			}
			if steps, _ := r["steps"].([]any); len(steps) != 2 {
				t.Errorf("消される途中の中身を返した：手順 %d 個（期待 2 個か 404）: %v", len(steps), r)
			}
		})
	}
}

// assertStatusNoT は、別の流れの中で使う状態番号の確かめ（t を使わず、ちがえば panic で知らせる）
func assertStatusNoT(rec *httptest.ResponseRecorder, want int) {
	if rec.Code != want {
		panic(fmt.Sprintf("間に入った要求の状態番号 = %d、期待 %d: %s", rec.Code, want, rec.Body.String()))
	}
}
