package main

// 本文以外の入口（URL のパス・? のあとの値・ヘッダー）に、UTF-8 として読めない並びや
// 対のないサロゲートに当たるバイトが入ったときの動き（PR① のレビューで「別に確かめる」と決めたもの）。
// 保存される値には、黙って別の字になった文字が入らないこと、500 にならないことを確かめる。

import (
	"testing"
)

func TestNonBody_RecipePathWithBrokenBytesIs404(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	for _, path := range []string{
		"/api/recipes/%FF",
		"/api/recipes/1%FF",
		"/api/recipes/%ED%A0%80", // U+D800 を UTF-8 で書いたもの
		"/api/recipes/%C0%AF",    // 長すぎる符号化
		"/api/recipes/1%00",
	} {
		for _, method := range []string{"GET", "PUT", "DELETE"} {
			rec := e.call(method, path, nil, s.access)
			assertErr(t, rec, 404, "not_found")
		}
		// 札なしでも同じ（番号として読めないものは、札の確認より先に 404）
		assertErr(t, e.call("GET", path, nil, ""), 404, "not_found")
	}
}

func TestNonBody_QueryValuesWithBrokenBytesAre400(t *testing.T) {
	e := newTestEnv(t)
	for _, target := range []string{
		"/api/recipes?sort=%FF",
		"/api/recipes?sort=%ED%A0%80",
		"/api/recipes?before=%FF",
		"/api/recipes?before=%ED%A0%80",
	} {
		rec := e.call("GET", target, nil, "")
		assertErr(t, rec, 400, "invalid")
	}
}

func TestNonBody_IdempotencyKeyWithBrokenBytesIs400AndNothingIsSaved(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	body := `{"title":"肉じゃが","ingredients":[{"name":"卵","amount":"1個"}],"steps":["焼く"]}`
	for _, key := range []string{
		"a\xffb",
		"a\xed\xa0\x80b", // U+D800 を UTF-8 で書いたもの
		"\xc0\xaf",
	} {
		rec := e.call("POST", "/api/recipes", body, s.access, "Idempotency-Key", key)
		fields := assertErr(t, rec, 400, "invalid")
		if fields["idempotencyKey"] == "" {
			t.Errorf("key %q：fields.idempotencyKey がない: %s", key, rec.Body.String())
		}
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("断ったのにレシピが %d 件できた", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys"); n != 0 {
		t.Errorf("断ったのに番号札が %d 件できた", n)
	}
}

func TestNonBody_AuthorizationHeaderWithBrokenBytesIs401Not500(t *testing.T) {
	e := newTestEnv(t)
	for _, tok := range []string{"a\xffb", "\xed\xa0\x80", "a.b.\xff"} {
		rec := e.call("GET", "/api/auth/me", nil, tok)
		assertErr(t, rec, 401, "unauthorized")
	}
}
