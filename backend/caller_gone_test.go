package main

import (
	"fmt"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// 呼ぶ人が途中で消える（F8 の同じ形。分かれ道 G7）：札の確認のあと、保存のトランザクションの前に、呼ぶ人が（手で）消された。
// 決まりの本体は docs/api-design-stage3.md の 7 節「付ける・外す」の判定の順の 4（F8）と、14 節の 3-6。
// FL11（follow_test.go）が、フォローと、今の 5 か所（定番・作りたい・お気に入り・コメント・作ってみた）を見る。
// ここは、同じ形のほかの書く道（差しこみ口 runBeforeTxHook があるもの）：レシピの投稿・編集・削除・記録の削除・
// あとからのコツ・コツを消す・なるほどの付け外し・写真（付ける・消す）と、最初のレビューで足した定番・作りたい・お気に入りを外す・
// もう気にしない（付ける・戻す）・コメントを消す（G14）、ログイン（401 bad_credentials。G17）。
// どれも 401（外部キーの失敗の 500 にも、消えた持ち物の 404 にも、黙った 204 にもしない）。
// 「ある」の対：呼ぶ人がいるままなら、同じ要求が成功する（差しこみ口の名前・要求の形が正しい）

// cgSpot は、確かめる 1 つの道。setup は新しい環境で前の準備をして、送る関数を返す
type cgSpot struct {
	name, hook string
	okStatus   int
	setup      func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder
}

// cgGoodTip は、token の人が recipe に good とコツを記録する（記録の番号とコツの番号を返す）
func cgGoodTip(t *testing.T, e *flEnv, token string, recipe int64) (cook, tip int64) {
	t.Helper()
	m := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", recipe), map[string]any{"result": "good", "tip": "水を少なめに"}, token, "Idempotency-Key", nextKey()), 201)
	cook = asInt(dig(m, "cook", "id"))
	tip = int64(e.count(t, "SELECT id FROM tips WHERE cook_id = ?", cook))
	return cook, tip
}

func cgSpots() []cgSpot {
	return []cgSpot{
		{"レシピの投稿", "create", 201, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			return func() *httptest.ResponseRecorder {
				return e.call("POST", "/api/recipes", validRecipe(), e.a.access, "Idempotency-Key", nextKey())
			}
		}},
		{"レシピの編集", "edit", 200, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			id := asInt(e.mustRecipe(t, e.a.access, validRecipe())["id"])
			body := validRecipe()
			body["version"] = 1
			return func() *httptest.ResponseRecorder {
				return e.call("PUT", fmt.Sprintf("/api/recipes/%d", id), body, e.a.access)
			}
		}},
		{"レシピの削除", "delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			id := asInt(e.mustRecipe(t, e.a.access, validRecipe())["id"])
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/recipes/%d", id), nil, e.a.access)
			}
		}},
		{"記録の削除", "cook-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			cook, _ := cgGoodTip(t, e, e.a.access, recipe)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/cooks/%d", cook), nil, e.a.access)
			}
		}},
		{"あとからのコツ", "tip", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			cook, _ := cgGoodTip(t, e, e.a.access, recipe)
			return func() *httptest.ResponseRecorder {
				return e.call("PUT", fmt.Sprintf("/api/cooks/%d/tip", cook), map[string]any{"body": "火を弱めに"}, e.a.access)
			}
		}},
		{"コツを消す", "tip-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			cook, _ := cgGoodTip(t, e, e.a.access, recipe)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/cooks/%d/tip", cook), nil, e.a.access)
			}
		}},
		{"なるほどを付ける", "thanks", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			_, tip := cgGoodTip(t, e, e.c.access, recipe)
			return func() *httptest.ResponseRecorder {
				return e.call("PUT", fmt.Sprintf("/api/tips/%d/thanks", tip), nil, e.a.access)
			}
		}},
		// 2026-11-29、最初のレビューの R3（分かれ道 G14）：差しこみ口がなく、前は 404（記録・コメントが一緒に消えた）か、黙った 204 だった 4 つの道
		{"定番を外す", "staple-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			assertStatus(t, e.call("PUT", fmt.Sprintf("/api/recipes/%d/staple", recipe), nil, e.a.access), 204)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/recipes/%d/staple", recipe), nil, e.a.access)
			}
		}},
		// 再レビュー 1 回目の小さい 6：同じ removeMark・setDismissed を通る、ほかの名前の道も確かめる（差しこみ口の名前が k.op から作られることもふくめて）
		{"作りたいを外す", "want-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			assertStatus(t, e.call("PUT", fmt.Sprintf("/api/recipes/%d/want", recipe), nil, e.a.access), 204)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/recipes/%d/want", recipe), nil, e.a.access)
			}
		}},
		{"お気に入りを外す", "favorite-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			assertStatus(t, e.call("PUT", fmt.Sprintf("/api/recipes/%d/favorite", recipe), nil, e.a.access), 204)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/recipes/%d/favorite", recipe), nil, e.a.access)
			}
		}},
		{"もう気にしないを戻す", "dismiss", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			m := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", recipe), map[string]any{"result": "fail"}, e.a.access, "Idempotency-Key", nextKey()), 201)
			cook := asInt(dig(m, "cook", "id"))
			assertStatus(t, e.call("PUT", fmt.Sprintf("/api/cooks/%d/dismiss", cook), nil, e.a.access), 204)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/cooks/%d/dismiss", cook), nil, e.a.access)
			}
		}},
		{"もう気にしない", "dismiss", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			m := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", recipe), map[string]any{"result": "fail"}, e.a.access, "Idempotency-Key", nextKey()), 201)
			cook := asInt(dig(m, "cook", "id"))
			return func() *httptest.ResponseRecorder {
				return e.call("PUT", fmt.Sprintf("/api/cooks/%d/dismiss", cook), nil, e.a.access)
			}
		}},
		{"コメントを消す", "comment-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			m := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/comments", recipe), map[string]any{"body": "おいしそう"}, e.a.access, "Idempotency-Key", nextKey()), 201)
			id := asInt(m["id"])
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/comments/%d", id), nil, e.a.access)
			}
		}},
		{"なるほどを外す", "thanks-delete", 204, func(t *testing.T, e *flEnv) func() *httptest.ResponseRecorder {
			recipe := asInt(e.mustRecipe(t, e.c.access, validRecipe())["id"])
			_, tip := cgGoodTip(t, e, e.c.access, recipe)
			assertStatus(t, e.call("PUT", fmt.Sprintf("/api/tips/%d/thanks", tip), nil, e.a.access), 204)
			return func() *httptest.ResponseRecorder {
				return e.call("DELETE", fmt.Sprintf("/api/tips/%d/thanks", tip), nil, e.a.access)
			}
		}},
	}
}

func TestCallerGone_OtherWriteRoutesAre401(t *testing.T) {
	for _, s := range cgSpots() {
		t.Run(s.name, func(t *testing.T) {
			// 対：呼ぶ人がいるままなら成功する
			ok := newFlEnv(t)
			send := s.setup(t, ok)
			if rec := send(); rec.Code != s.okStatus {
				t.Fatalf("（前提の確かめ）A がいるときの状態 = %d、期待 %d（%s）", rec.Code, s.okStatus, rec.Body.String())
			}
			// 札の確認のあと・保存の前に A を消す
			e := newFlEnv(t)
			send = s.setup(t, e)
			// write_log・post_log は外部キーを持たない（消しても減らない速さの記録）ので、準備で書いた行は人を消しても残る。
			// 送る前の数を取り、新しい行が増えないことを比べる
			const writeLogQ = "SELECT COUNT(*) FROM write_log WHERE user_id = ?"
			const postLogQ = "SELECT COUNT(*) FROM post_log WHERE user_id = ?"
			writeBefore, postBefore := e.count(t, writeLogQ, e.a.id), e.count(t, postLogQ, e.a.id)
			var fired atomic.Bool
			e.app.beforeTxHook = func(op string) {
				if op == s.hook && fired.CompareAndSwap(false, true) {
					e.exec(t, "DELETE FROM users WHERE id = ?", e.a.id)
				}
			}
			rec := send()
			e.app.beforeTxHook = nil
			if !fired.Load() {
				t.Fatalf("%s が runBeforeTxHook(%q) を呼んでいない", s.name, s.hook)
			}
			assertErr(t, rec, 401, "unauthorized")
			// A を指す行は 1 行も残らない（消えた人の行を作らない）。
			// 注意（最初のレビューの S4）：外部キーのある表（recipes・cooks・tips・tip_thanks・idempotency_keys）は、人を消すと CASCADE で消え、
			// あとから入れようとしても外部キーで失敗するので、この確かめは実装がまちがっていてもほぼ通る（念のための守り）。
			// 実装のまちがいを捕まえるのは、上の 401 の確かめと、下の write_log・post_log（外部キーがない）の前後の数の比べ
			for _, q := range []string{
				"SELECT COUNT(*) FROM recipes WHERE user_id = ?",
				"SELECT COUNT(*) FROM cooks WHERE user_id = ?",
				"SELECT COUNT(*) FROM tips WHERE user_id = ?",
				"SELECT COUNT(*) FROM tip_thanks WHERE user_id = ?",
				"SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ?",
			} {
				if n := e.count(t, q, e.a.id); n != 0 {
					t.Errorf("A が消えたのに行が残る（%s = %d）", q, n)
				}
			}
			if n := e.count(t, writeLogQ, e.a.id); n != writeBefore {
				t.Errorf("write_log が %d → %d 行（消えた人の記録を足した）", writeBefore, n)
			}
			if n := e.count(t, postLogQ, e.a.id); n != postBefore {
				t.Errorf("post_log が %d → %d 行（消えた人の記録を足した）", postBefore, n)
			}
		})
	}
}

// 写真を消す（DELETE /api/recipes/{id}/photo。最初のレビューの R3）：行を消す前に作者が消えた → 401（前は、行が一緒に消えて黙った 204）
func TestCallerGone_PhotoDeleteIs401(t *testing.T) {
	// 対：作者がいるままなら 204
	ok := newPhEnv(t)
	if rec := ok.putImg(ok.o.access, ok.r, nextKey(), phJPEG(40, 30)); rec.Code != 201 {
		t.Fatalf("（前提）写真を付けられない：%d", rec.Code)
	}
	if rec := ok.del(ok.o.access, ok.r); rec.Code != 204 {
		t.Fatalf("（前提の確かめ）作者がいるときの状態 = %d、期待 204（%s）", rec.Code, rec.Body.String())
	}
	e := newPhEnv(t)
	if rec := e.putImg(e.o.access, e.r, nextKey(), phJPEG(40, 30)); rec.Code != 201 {
		t.Fatalf("（前提）写真を付けられない：%d", rec.Code)
	}
	var fired atomic.Bool
	e.app.beforeTxHook = func(op string) {
		if op == "photo-delete" && fired.CompareAndSwap(false, true) {
			e.exec(t, "DELETE FROM users WHERE id = ?", e.o.id)
		}
	}
	rec := e.del(e.o.access, e.r)
	e.app.beforeTxHook = nil
	if !fired.Load() {
		t.Fatalf("写真の DELETE が runBeforeTxHook(%q) を呼んでいない", "photo-delete")
	}
	assertErr(t, rec, 401, "unauthorized")
}

// ログイン（最初のレビューの R6・分かれ道 G17）：パスワードを確かめたあと、札を出す前に利用者が（手で）消された。
// 利用者を読み直す前（login）・札の行を入れる前（login-token）のどちらでも、401 bad_credentials（前は 500）。札の行は残らない
// cgLoginHooks は、ログインの差しこみ口（網羅の検査 caller_gone_coverage_test.go が、この名前の変数を読む）
var cgLoginHooks = []string{"login", "login-token"}

func TestCallerGone_LoginIs401(t *testing.T) {
	for _, hook := range cgLoginHooks {
		t.Run(hook, func(t *testing.T) {
			// 対：消さなければ 200
			ok := newFlEnv(t)
			if rec := ok.call("POST", "/api/auth/login", map[string]any{"email": ok.a.email, "password": ok.a.password}, ""); rec.Code != 200 {
				t.Fatalf("（前提の確かめ）ログインの状態 = %d、期待 200（%s）", rec.Code, rec.Body.String())
			}
			e := newFlEnv(t)
			var fired atomic.Bool
			e.app.beforeTxHook = func(op string) {
				if op == hook && fired.CompareAndSwap(false, true) {
					e.exec(t, "DELETE FROM users WHERE id = ?", e.a.id)
				}
			}
			rec := e.call("POST", "/api/auth/login", map[string]any{"email": e.a.email, "password": e.a.password}, "")
			e.app.beforeTxHook = nil
			if !fired.Load() {
				t.Fatalf("ログインが runBeforeTxHook(%q) を呼んでいない", hook)
			}
			assertErr(t, rec, 401, "bad_credentials")
			if n := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", e.a.id); n != 0 {
				t.Errorf("消えた人の札の行が %d 行ある", n)
			}
		})
	}
}

// 写真（PUT /api/recipes/{id}/photo）：置き場に置いたあと、行を書く前に作者が消えた → 401・今置いた物も残さない
func TestCallerGone_PhotoIs401(t *testing.T) {
	// 対：作者がいるままなら 201
	ok := newPhEnv(t)
	if rec := ok.putImg(ok.o.access, ok.r, nextKey(), phJPEG(40, 30)); rec.Code != 201 {
		t.Fatalf("（前提の確かめ）作者がいるときの状態 = %d、期待 201（%s）", rec.Code, rec.Body.String())
	}
	e := newPhEnv(t)
	var fired atomic.Bool
	e.app.beforeTxHook = func(op string) {
		if op == "photo" && fired.CompareAndSwap(false, true) {
			e.exec(t, "DELETE FROM users WHERE id = ?", e.o.id)
		}
	}
	rec := e.putImg(e.o.access, e.r, nextKey(), phJPEG(40, 30))
	e.app.beforeTxHook = nil
	if !fired.Load() {
		t.Fatalf("写真の PUT が runBeforeTxHook(%q) を呼んでいない", "photo")
	}
	assertErr(t, rec, 401, "unauthorized")
	if n := e.count(t, "SELECT COUNT(*) FROM photos"); n != 0 {
		t.Errorf("作者が消えたのに photos が %d 行", n)
	}
	if objs := e.objects(t); len(objs) != 0 {
		t.Errorf("作者が消えたのに置き場に %d 個残る（今置いた物を消していない）", len(objs))
	}
}

// 前確認（トランザクションの外の持ち主の確認）の前に呼ぶ人が消えた（4-1 全体の見直しのサーバーの F4）。
// 札の確認のあと、前確認の前に作者が（手で）消されると、その人のレシピも CASCADE で消えて「ない（404）」に見えていた。
// 他人のレシピなら「他人の（403）」に見えていた。どちらも 401 にそろえる（G7）。
// 道：レシピの編集（edit-precheck）・写真を付ける・消す（photo-precheck）。
// cgPrecheckHooks は、前確認の差しこみ口（網羅の検査 caller_gone_coverage_test.go が、この名前の変数の文字を読む）
var cgPrecheckHooks = []string{"edit-precheck", "photo-precheck"}

func TestCallerGone_PrecheckIs401(t *testing.T) {
	type road struct {
		name, hook string
		okStatus   int
		// send は、who の札で、recipe へ要求を出す
		send func(e *phEnv, who session, recipe int64) *httptest.ResponseRecorder
	}
	editBody := func() map[string]any { b := validRecipe(); b["version"] = 1; return b }
	roads := []road{
		{"レシピの編集", cgPrecheckHooks[0], 200, func(e *phEnv, who session, recipe int64) *httptest.ResponseRecorder {
			return e.call("PUT", fmt.Sprintf("/api/recipes/%d", recipe), editBody(), who.access)
		}},
		{"写真を付ける", cgPrecheckHooks[1], 201, func(e *phEnv, who session, recipe int64) *httptest.ResponseRecorder {
			return e.putImg(who.access, recipe, nextKey(), phJPEG(40, 30))
		}},
		{"写真を消す", cgPrecheckHooks[1], 204, func(e *phEnv, who session, recipe int64) *httptest.ResponseRecorder {
			return e.del(who.access, recipe)
		}},
	}
	for _, rd := range roads {
		// 自分のレシピ（消えると CASCADE で 404 に見えた）と、他人のレシピ（403 に見えた）
		for _, own := range []bool{true, false} {
			whose := "自分のレシピ"
			if !own {
				whose = "他人のレシピ"
			}
			t.Run(rd.name+"："+whose, func(t *testing.T) {
				// caller は消える人、recipe は own なら caller の、ちがえば o のレシピ
				setup := func(e *phEnv) (caller session, recipe int64) {
					if own {
						return e.o, e.r
					}
					return e.x, e.r
				}
				// 対：消さなければ、自分のレシピは成功・他人のレシピは 403
				ok := newPhEnv(t)
				caller, recipe := setup(ok)
				want := rd.okStatus
				if !own {
					want = 403
				}
				if rec := rd.send(ok, caller, recipe); rec.Code != want {
					t.Fatalf("（前提の確かめ）消さないときの状態 = %d、期待 %d（%s）", rec.Code, want, rec.Body.String())
				}
				e := newPhEnv(t)
				caller, recipe = setup(e)
				var fired atomic.Bool
				e.app.beforeTxHook = func(op string) {
					if op == rd.hook && fired.CompareAndSwap(false, true) {
						e.exec(t, "DELETE FROM users WHERE id = ?", caller.id)
					}
				}
				rec := rd.send(e, caller, recipe)
				e.app.beforeTxHook = nil
				if !fired.Load() {
					t.Fatalf("%s が runBeforeTxHook(%q) を呼んでいない", rd.name, rd.hook)
				}
				assertErr(t, rec, 401, "unauthorized")
			})
		}
	}
}
