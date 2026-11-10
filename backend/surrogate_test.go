package main

// 対になっていないサロゲート（\ud800 など）と、UTF-8 として読めない並びの本文は、
// Go の encoding/json が黙って U+FFFD（�）に置きかえてしまうので、置きかえる前に 400 で断る。
// （入れた字とちがう字で保存されない。パスワードなら、別の字を入れても同じパスワードになってしまう）
// 画面（frontend/src/validate.ts）でも防ぐが、画面を通らない送り方（curl など）はここで防ぐ。

import (
	"strings"
	"testing"
)

// 本文の文字列は、JSON の中の \u エスケープをそのまま書くので、Go の raw 文字列（`...`）で書く
func regBody(displayName, password string) string {
	return `{"email":"sur@example.com","password":"` + password + `","username":"sur_1","displayName":"` + displayName + `"}`
}

func TestSurrogate_RegisterRejectsLoneSurrogates(t *testing.T) {
	cases := []struct{ name, display, password string }{
		{"表示名に対のない上位（\\ud800）", `た\ud800`, `abcdefg1`},
		{"表示名に対のない下位（\\udc00）", `た\udc00`, `abcdefg1`},
		{"上位のあとが下位でない（\\ud800a）", `\ud800a`, `abcdefg1`},
		{"上位が 2 つ続く", `\ud800\ud800`, `abcdefg1`},
		{"下位のあとに上位（順番が逆）", `\udc00\ud800`, `abcdefg1`},
		{"パスワードに対のない上位", `たろう`, `abcdefg1\ud800`},
		{"大文字の 16 進（\\uD800）", `た\uD800`, `abcdefg1`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newTestEnv(t)
			rec := e.register(regBody(c.display, c.password))
			assertErr(t, rec, 400, "invalid")
			if n := e.count(t, "SELECT COUNT(*) FROM users"); n != 0 {
				t.Errorf("断ったのにユーザーが %d 人できた", n)
			}
		})
	}
}

func TestSurrogate_RawInvalidUTF8IsRejected(t *testing.T) {
	// ED A0 80 は U+D800 を UTF-8 の形に書いたもの（UTF-8 としては正しくない並び）
	e := newTestEnv(t)
	rec := e.register("{\"email\":\"sur@example.com\",\"password\":\"abcdefg1\",\"username\":\"sur_1\",\"displayName\":\"た\xed\xa0\x80\"}")
	assertErr(t, rec, 400, "invalid")
	rec = e.register("{\"email\":\"sur@example.com\",\"password\":\"abcdefg1\",\"username\":\"sur_1\",\"displayName\":\"\xff\"}")
	assertErr(t, rec, 400, "invalid")
	if n := e.count(t, "SELECT COUNT(*) FROM users"); n != 0 {
		t.Errorf("断ったのにユーザーが %d 人できた", n)
	}
}

func TestSurrogate_ValidPairsAndEscapedBackslashAreAccepted(t *testing.T) {
	// 対になっている（絵文字）／バックスラッシュそのものを書いた `\\ud800`（エスケープではなく、ただの文字）は通る
	cases := []struct{ name, display string }{
		{"対になっている絵文字（\\ud83d\\ude00）", `😀`},
		{"バックスラッシュの文字として書いた \\\\ud800", `\\ud800`},
		{"ふつうの日本語", `たろう`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newTestEnv(t)
			rec := e.register(regBody(c.display, `abcdefg1`))
			assertStatus(t, rec, 201)
		})
	}
}

// バックスラッシュの数え方と、対を飛ばす長さ（i += 11）が、将来の変更で壊れても気づけるようにする
func TestSurrogate_BackslashCountingAndPairSkipping(t *testing.T) {
	reject := []struct{ name, display string }{
		{"バックスラッシュ 3 つのあとの \\ud800（\\\\ は文字、\\ud800 がエスケープ）", `た\\\ud800`},
		{"対のあとに対でない \\ud800 が続く", `😀\ud800`},
		{"上位の次の \\ が別の \\ に潰される（\\ud83d\\\\ude00）", `\ud83d\\ude00`},
		{"本文の最後の字が \\ud800（直後が引用符）", `\ud800`},
	}
	for _, c := range reject {
		t.Run("断る："+c.name, func(t *testing.T) {
			e := newTestEnv(t)
			assertErr(t, e.register(regBody(c.display, `abcdefg1`)), 400, "invalid")
		})
	}
	accept := []struct{ name, display string }{
		{"バックスラッシュ 4 つのあとの ud800（文字として）", `た\\\\ud800`},
		{"対の絵文字が続く", `😀😁`},
		{"下位が大文字の対（\\uD83D\\uDE00）", `😀`},
	}
	for _, c := range accept {
		t.Run("通る："+c.name, func(t *testing.T) {
			e := newTestEnv(t)
			assertStatus(t, e.register(regBody(c.display, `abcdefg1`)), 201)
		})
	}
	// 本文が途中で切れているものは、400（壊れた JSON）
	for _, cut := range []string{`{"email":"a@example.com","password":"abcdefg1","username":"u_1","displayName":"\ud800`, `{"email":"a@example.com","password":"abcdefg1","username":"u_1","displayName":"た\`} {
		e := newTestEnv(t)
		assertErr(t, e.register(cut), 400, "invalid")
	}
}

func TestSurrogate_RecipeBodiesAreRejectedToo(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	body := `{"title":"肉\ud800","ingredients":[{"name":"卵","amount":"1個"}],"steps":["焼く"]}`
	rec := e.call("POST", "/api/recipes", body, s.access)
	assertErr(t, rec, 400, "invalid")
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("断ったのにレシピが %d 件できた", n)
	}
	// 手順や材料の中でも同じ
	body = `{"title":"肉","ingredients":[{"name":"卵","amount":"1個"}],"steps":["焼く\udc00"]}`
	assertErr(t, e.call("POST", "/api/recipes", body, s.access), 400, "invalid")
}

func TestSurrogate_LoginAndRefreshBodiesAreRejectedToo(t *testing.T) {
	e := newTestEnv(t)
	rec := e.call("POST", "/api/auth/login", `{"email":"a@example.com","password":"abc\ud800"}`, "")
	assertErr(t, rec, 400, "invalid")
	rec = e.call("POST", "/api/auth/refresh", `{"refreshToken":"x\ud800"}`, "")
	assertErr(t, rec, 400, "invalid")
	if !strings.Contains(rec.Body.String(), "detail") {
		t.Errorf("理由（detail）がない: %s", rec.Body.String())
	}
}
