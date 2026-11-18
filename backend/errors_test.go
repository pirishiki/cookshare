package main

// エラーの形（E）の API テスト。

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestE01_MethodNotAllowed(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	cases := []struct{ method, path string }{
		{"GET", "/api/auth/login"},
		{"GET", "/api/auth/register"},
		{"GET", "/api/auth/refresh"},
		{"GET", "/api/auth/logout"},
		{"PUT", "/api/auth/login"},
		{"DELETE", "/api/auth/register"},
		{"POST", "/api/auth/me"},
		{"PUT", "/api/auth/me"},
		{"PUT", "/api/recipes"},
		{"DELETE", "/api/recipes"},
		{"PATCH", "/api/recipes"},
		{"POST", "/api/recipes/1"},
		{"PATCH", "/api/recipes/1"},
		// PUT・DELETE /api/recipes/1 は、編集・削除の道になった（2026-11-09。確かめは editdelete_*_test.go）
	}
	for _, c := range cases {
		t.Run(c.method+" "+c.path, func(t *testing.T) {
			// 札を付ける（札のないことと取りちがえないため）
			assertErr(t, e.call(c.method, c.path, nil, s.access), 405, "method_not_allowed")
		})
	}
	// 405 のとき何も起きていない
	if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 0 {
		t.Errorf("recipes = %d 件", got)
	}
}

func TestE02_UnsupportedMediaType(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	contentTypes := []string{"text/plain", "application/x-www-form-urlencoded", "application/xml", "multipart/form-data; boundary=x", "-"} // "-" は Content-Type なし
	targets := []struct {
		path  string
		token string
		body  string
	}{
		{"/api/auth/register", "", `{"email":"x@example.com"}`},
		{"/api/auth/login", "", `{"email":"x@example.com","password":"password1"}`},
		{"/api/auth/refresh", "", `{"refreshToken":"x"}`},
		{"/api/auth/logout", "", `{"refreshToken":"x"}`},
		{"/api/recipes", s.access, `{"title":"x"}`},
	}
	for _, tg := range targets {
		for _, ct := range contentTypes {
			t.Run(tg.path+" ["+ct+"]", func(t *testing.T) {
				assertErr(t, e.call("POST", tg.path, tg.body, tg.token, "Content-Type", ct), 415, "unsupported_media_type")
			})
		}
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 0 {
		t.Errorf("415 なのにレシピが保存された")
	}
	// 対照：charset つきの application/json は受け付ける
	t.Run("対照：application/json; charset=utf-8 は通る", func(t *testing.T) {
		rec := e.call("POST", "/api/auth/register", defaultReg(2), "", "Content-Type", "application/json; charset=utf-8")
		okMap(t, rec, 201)
	})
	t.Run("対照：Application/JSON（大文字）も通る", func(t *testing.T) {
		rec := e.call("POST", "/api/auth/register", defaultReg(3), "", "Content-Type", "Application/JSON")
		okMap(t, rec, 201)
	})
}

func TestE03_NotFound(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	for _, c := range []struct{ method, path string }{
		{"GET", "/api/nothing"},
		{"GET", "/api/auth/unknown"},
		{"GET", "/api/users/me"},
		{"GET", "/api/recipes/1/extra"},
		{"GET", "/nothing"},
		{"POST", "/api/nothing"},
	} {
		t.Run(c.method+" "+c.path, func(t *testing.T) {
			assertErr(t, e.call(c.method, c.path, nil, s.access), 404, "not_found")
		})
	}
}

func TestE04_BadUTF8Query(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.mustRecipe(t, s.access, validRecipe())
	// このアプリが読む値（before）が読めないときだけ 400
	for _, target := range []string{
		"/api/recipes?before=%FF",
		"/api/recipes?before=%C3%28",
		"/api/recipes?before=%E3%81", // 3 バイトの途中で切れている
		"/api/recipes?before=%",
		"/api/recipes?before=%zz",
	} {
		t.Run(target, func(t *testing.T) {
			assertErr(t, e.call("GET", target, nil, s.access), 400, "invalid")
		})
	}
	// 読まない値は無視して、通常どおり
	for _, target := range []string{
		"/api/recipes?x=%FF",
		"/api/recipes?q=%FF%FE",
		"/api/recipes/1?x=%FF",
		"/api/auth/me?x=%FF",
	} {
		t.Run("無視："+target, func(t *testing.T) {
			okMap(t, e.call("GET", target, nil, s.access), 200)
		})
	}
	// 対照：正しい UTF-8（日本語）の値は 400 にならない
	t.Run("対照：正しい UTF-8 の値", func(t *testing.T) {
		okMap(t, e.call("GET", "/api/recipes?x=%E3%81%82", nil, ""), 200)
	})
}

// E4（fields の有無と、sort を先に見る順）。scenarios-minimum.md E4・api-design-minimum.md の「`?before` の箇条」
func TestE04_BrokenQueryHasNoFields_SortFirst(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.mustRecipe(t, s.access, validRecipe())
	// 読めない値（before でも sort でも・どの並びでも）は fields なしの 400
	for _, target := range []string{
		"/api/recipes?before=%FF",
		"/api/recipes?sort=%FF",
		"/api/recipes?sort=updated&before=%zz",
		"/api/recipes?sort=arranged&before=%ED%A0%80",
	} {
		t.Run(target, func(t *testing.T) {
			if f := assertErr(t, e.call("GET", target, nil, s.access), 400, "invalid"); len(f) != 0 {
				t.Errorf("fields が付いている: %v（読めない値は fields なし）", f)
			}
		})
	}
	// 対：形のまちがい（読める値）は fields つき。sort を先に見るので、sort が知らない値なら before が壊れていても fields.sort
	t.Run("対：sort の知らない値", func(t *testing.T) {
		assertFieldErr(t, e.call("GET", "/api/recipes?sort=foo", nil, s.access), "sort", "")
	})
	t.Run("sort が知らない値で before が壊れている", func(t *testing.T) {
		assertFieldErr(t, e.call("GET", "/api/recipes?sort=foo&before=%FF", nil, s.access), "sort", "")
	})
	t.Run("対：before の形のまちがい", func(t *testing.T) {
		assertFieldErr(t, e.call("GET", "/api/recipes?before=abc", nil, s.access), "before", "")
	})
}

// errorTrigger は、エラーの返事が出る場面 1 つ。
type errorTrigger struct {
	name   string
	status int
	run    func(t *testing.T, e *testEnv) *httptest.ResponseRecorder
}

// 相手が送った値を、そのまま返事に入れていないかを調べるための目印（この文字が返事に出たらだめ）
const leakMarker = "ZZINJECT"

func TestE05_ErrorShapeIsAlwaysTheSame(t *testing.T) {
	triggers := []errorTrigger{
		{"登録：メールの形がだめ（値に目印）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.register(withOver(defaultReg(1), map[string]any{"email": leakMarker}))
		}},
		{"登録：ユーザー名がだめ（値に目印）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.register(withOver(defaultReg(1), map[string]any{"username": leakMarker + "-x"}))
		}},
		{"登録：表示名がだめ（値に目印）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.register(withOver(defaultReg(1), map[string]any{"displayName": leakMarker + rep("あ", 40)}))
		}},
		{"登録：複数の欄がだめ", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.register(map[string]any{"email": leakMarker, "password": "x", "username": "-", "displayName": ""})
		}},
		{"登録：メールが重なる（値に目印）", 409, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			body := withOver(defaultReg(1), map[string]any{"email": "dup" + leakMarker + "@example.com"})
			e.register(body)
			return e.register(withOver(defaultReg(2), map[string]any{"email": body["email"]}))
		}},
		{"登録：ユーザー名が重なる（値に目印）", 409, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			body := withOver(defaultReg(1), map[string]any{"username": "dup" + leakMarker})
			e.register(body)
			return e.register(withOver(defaultReg(2), map[string]any{"username": body["username"]}))
		}},
		{"ログイン：合わない（メールに目印）", 401, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.login(leakMarker+"@example.com", "password1")
		}},
		{"ログイン：空", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.login("", "")
		}},
		{"ログイン：試しすぎ", 429, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			failLogin(t, e, leakMarker+"@example.com", 5)
			return e.login(leakMarker+"@example.com", "password1")
		}},
		{"取り直し：知らないもの（値に目印）", 401, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.refresh(leakMarker)
		}},
		{"取り直し：欄なし", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("POST", "/api/auth/refresh", map[string]any{}, "")
		}},
		{"札：札なし", 401, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.me("")
		}},
		{"札：札の形でない（値に目印）", 401, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.me(leakMarker)
		}},
		{"札：期限切れ", 401, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			e.clock.Advance(16 * time.Minute)
			return e.me(s.access)
		}},
		{"投稿：入力のまちがい（タイトルに目印）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			return e.postRecipe(s.access, withOver(validRecipe(), map[string]any{"title": rep(leakMarker, 20)}), "")
		}},
		{"投稿：材料の名前が長すぎる（値に目印）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			return e.postRecipe(s.access, withOver(validRecipe(), map[string]any{"ingredients": []map[string]any{ing(rep(leakMarker, 10), "1")}}), "")
		}},
		{"投稿：JSON が壊れている（目印つき）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			return e.call("POST", "/api/recipes", "{"+leakMarker, s.access)
		}},
		{"投稿：JSON のキーの型がちがう（目印つき）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			return e.call("POST", "/api/recipes", `{"title": {"`+leakMarker+`": 1}}`, s.access)
		}},
		{"詳細：ない id", 404, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("GET", "/api/recipes/99999", nil, "")
		}},
		{"詳細：数字でない id（目印）", 404, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("GET", "/api/recipes/"+leakMarker, nil, "")
		}},
		{"一覧：before がだめ（目印）", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("GET", "/api/recipes?before="+leakMarker, nil, "")
		}},
		{"一覧：UTF-8 でない", 400, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("GET", "/api/recipes?before=%FF", nil, "")
		}},
		{"ない URL（目印）", 404, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("GET", "/api/"+leakMarker, nil, "")
		}},
		{"メソッドちがい", 405, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("GET", "/api/auth/login", nil, "")
		}},
		{"JSON でない形（Content-Type に目印）", 415, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			return e.call("POST", "/api/auth/login", `{}`, "", "Content-Type", "text/"+leakMarker)
		}},
		{"想定外：DB が使えない（500）", 500, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			if err := e.store.DB().Close(); err != nil {
				t.Fatal(err)
			}
			return e.me(s.access)
		}},
		{"想定外：表がこわれている（500）", 500, func(t *testing.T, e *testEnv) *httptest.ResponseRecorder {
			s := e.signup(t, 1)
			e.exec(t, "DROP TABLE recipe_steps")
			return e.postRecipe(s.access, validRecipe(), "")
		}},
	}

	// 状態番号 → code の対応（設計書 1 節）
	codeOf := map[int]string{
		400: "invalid", 409: "conflict", 429: "too_many", 404: "not_found",
		405: "method_not_allowed", 415: "unsupported_media_type", 500: "server_error",
	}
	// 英語の内部の文（ライブラリのエラー）が混ざっていないか調べる語
	internal := []string{
		"sql", "constraint", "unique", "no such", "database", "eof", "unexpected", "invalid character",
		"json:", "strconv", "panic", "goroutine", "runtime", "cannot unmarshal", "nil pointer", "error:",
		"parsing", "syntax error", "token is", "signature",
	}

	for _, tr := range triggers {
		t.Run(tr.name, func(t *testing.T) {
			e := newTestEnv(t)
			rec := tr.run(t, e)
			assertStatus(t, rec, tr.status)
			code := codeOf[tr.status]
			if code == "" {
				// 401 は unauthorized か bad_credentials のどちらか
				if m := decodeMap(t, rec); m["code"] != "unauthorized" && m["code"] != "bad_credentials" {
					t.Errorf("code = %v（unauthorized か bad_credentials のはず）", m["code"])
				}
				code = decodeMap(t, rec)["code"].(string)
			}
			fields := assertErr(t, rec, tr.status, code)

			body := rec.Body.String()
			// 相手が送った値を、そのまま返さない
			if strings.Contains(body, leakMarker) {
				t.Errorf("送った値が返事にそのまま入っている: %s", body)
			}
			// 英語の内部の文を返さない
			lower := strings.ToLower(body)
			for _, w := range internal {
				if strings.Contains(lower, w) {
					t.Errorf("内部の文らしき %q が返事に入っている: %s", w, body)
				}
			}
			// detail と fields の値は、日本語の決まった文
			if d := decodeMap(t, rec)["detail"].(string); !hasJapanese(d) {
				t.Errorf("detail が日本語でない: %q", d)
			}
			for k, v := range fields {
				if !hasJapanese(v) {
					t.Errorf("fields.%s が日本語でない: %q", k, v)
				}
			}
			// fields は「欄ごとの理由があるときだけ」：400 の入力まちがい以外では入れない
			if fields != nil && len(fields) == 0 {
				t.Errorf("fields が空のオブジェクト（理由がないなら入れない）")
			}
		})
	}

	// 同じ状態番号なら、同じ場面で文言が毎回同じ（日本語の「決まった文」）
	t.Run("同じ場面の detail は毎回同じ文", func(t *testing.T) {
		e := newTestEnv(t)
		a := decodeMap(t, e.call("GET", "/api/recipes/99999", nil, ""))["detail"]
		b := decodeMap(t, e.call("GET", "/api/recipes/88888", nil, ""))["detail"]
		if a != b {
			t.Errorf("detail が呼ぶたびにちがう: %v / %v", a, b)
		}
	})
}
