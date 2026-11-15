package main

// このファイルは、2026-11-08 のレビューの指摘 #7〜#10（投稿の入力の決まりと文書の食いちがい）のテスト。
// 決まりは docs/api-design-minimum.md 2 節と docs/scenarios-minimum.md 3.8 節（H1〜H15）。
// 直す前に落ちることを確かめてから直した。

import (
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

var (
	englandFlag = "\U0001F3F4\U000E0067\U000E0062\U000E0065\U000E006E\U000E0067\U000E007F" // 末尾が「書式の字」（タグ）で終わる旗
	family      = string(rune(0x1F468)) + zwj + string(rune(0x1F469)) + zwj + string(rune(0x1F467)) // ZWJ でつながる絵文字
)

// 見えない字は、ソースに文字そのものを書かず、番号から作る（エディターや道具に消されたり化けたりするため）
var (
	zwsp                 = string(rune(0x200B)) // 幅のない空白
	zwnj                 = string(rune(0x200C))
	zwj                  = string(rune(0x200D))
	lrm                  = string(rune(0x200E))
	wj                   = string(rune(0x2060)) // 見えない結合
	shy                  = string(rune(0x00AD)) // 軟ハイフン
	mvs                  = string(rune(0x180E))
	hangulChoseongFiller = string(rune(0x115F))
	hangulFiller         = string(rune(0x3164))
	halfFiller           = string(rune(0xFFA0))
	rlo                  = string(rune(0x202E)) // 向きを変える字
	rli                  = string(rune(0x2067))
	pdi                  = string(rune(0x2069))
)

// ---------------------------------------------------------------------------
// #7 番号札の確認は、本文を読む前に行う
// ---------------------------------------------------------------------------

func TestReview7_ReplayIgnoresBrokenBody(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	first := okMap(t, e.postRecipe(s.access, validRecipe(), "key-7"), 201)

	bodies := map[string]any{
		"壊れた JSON":      `{"title":`,
		"配列":             `[1,2]`,
		"null":           `null`,
		"128KB（投稿の上限）を超える本文": strings.Repeat("x", 130*1024),
		"空の本文":           "",
		"型のちがう欄":         `{"title":123,"ingredients":"x"}`,
	}
	for name, body := range bodies {
		t.Run(name, func(t *testing.T) {
			m := okMap(t, e.postRecipe(s.access, body, "key-7"), 200)
			if asInt(dig(m, "recipe", "id")) != asInt(dig(first, "recipe", "id")) {
				t.Errorf("最初のレシピと別のものが返った: %v", m)
			}
		})
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
		t.Errorf("recipes = %d 件、期待 1", n)
	}
}

// 同じ人・同じキーの処理は 1 本ずつ。最初の投稿が処理中のあいだは、2 本目は待って、結果を見てから返す
func TestReview7_SecondRequestWaitsForFirstInFlight(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	a := newApp(e.store, e.clock, testJWTSecret)

	slot := a.idemSlot(s.id, "key-wait")
	slot <- struct{}{} // 最初の投稿が処理中の状態にする
	waiting := make(chan struct{})
	a.idemWaitHook = func() { close(waiting) } // 2 本目が、鍵の待ちに入った合図

	rec := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		req := httptest.NewRequest("POST", "/api/recipes", strings.NewReader(`{"title":`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+s.access)
		req.Header.Set("Idempotency-Key", "key-wait")
		w := httptest.NewRecorder()
		a.serve(w, req)
		rec <- w
	}()

	// 2 本目が、本当に鍵の待ちに入るまで待つ（時間の長さに頼らない）
	select {
	case <-waiting:
	case <-time.After(5 * time.Second):
		t.Fatal("2 本目が鍵の待ちに入らない")
	}
	select {
	case <-rec:
		t.Fatal("最初の投稿が処理中なのに、2 本目が待たずに返事をした")
	default:
	}

	// 最初の投稿が済んだことにする（レシピと番号札を入れて、鍵を開ける）
	e.exec(t, "INSERT INTO recipes (user_id, title, created_at, updated_at) VALUES (?, 'first', ?, ?)", s.id, formatTS(e.clock.Now()), formatTS(e.clock.Now()))
	rid := e.count(t, "SELECT id FROM recipes")
	e.exec(t, "INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (?, 'key-wait', ?, ?)",
		s.id, rid, formatTS(e.clock.Now()))
	<-slot

	select {
	case w := <-rec:
		m := okMap(t, w, 200) // 壊れた本文でも、最初の結果をそのまま返す
		if asInt(dig(m, "recipe", "id")) != int64(rid) {
			t.Errorf("最初のレシピが返っていない: %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("鍵を開けても、2 本目が返らない")
	}
}

// ---------------------------------------------------------------------------
// #8 番号札（Idempotency-Key）の決まり
// ---------------------------------------------------------------------------

func TestReview8_IdempotencyKeyRules(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)

	bad := map[string]string{
		"256 バイト":        strings.Repeat("a", 256),
		"日本語 86 字（258 バイト）": strings.Repeat("あ", 86),
		"制御文字":           "ab\x01cd",
		"UTF-8 として読めない":   "ab\xff\xfecd",
		"NUL":            "ab\x00cd",
	}
	for name, key := range bad {
		t.Run("だめ："+name, func(t *testing.T) {
			assertFieldErr(t, e.postRecipe(s.access, validRecipe(), key), "idempotencyKey", "")
		})
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("だめな番号札でレシピが %d 件できた", n)
	}

	t.Run("255 バイトちょうどは通る", func(t *testing.T) {
		okMap(t, e.postRecipe(s.access, validRecipe(), strings.Repeat("a", 255)), 201)
	})
	t.Run("前後の空白は取る（同じ番号札として扱う）", func(t *testing.T) {
		okMap(t, e.postRecipe(s.access, validRecipe(), "  trim-me  "), 201)
		okMap(t, e.postRecipe(s.access, validRecipe(), "trim-me"), 200)
	})
	t.Run("日本語の番号札も通る", func(t *testing.T) {
		okMap(t, e.postRecipe(s.access, validRecipe(), "番号札-1"), 201)
		okMap(t, e.postRecipe(s.access, validRecipe(), "番号札-1"), 200)
	})
}

// ---------------------------------------------------------------------------
// #9 空と見なす字・使えない字
// ---------------------------------------------------------------------------

// 見えない字だけの入力（番号から作る）。前後から取る字(isBlankRune)と、「この字だけなら空」と見なす字(isInvisibleRune)の両方
var invisibleOnly = func() []string {
	codes := []int{
		0x200B, 0x200C, 0x200D, 0x200E, 0x200F, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x00AD, 0x180E,
		0x115F, 0x1160, 0x3164, 0xFFA0, 0xFEFF, // 前後から取る字
		0x061C, 0x2800, 0x034F, 0x17B4, 0x17B5, 0x180B, 0x180C, 0x180D, 0x180F, // 取らないが、これだけなら空
		0xFE00, 0xFE0F, 0xE0020, 0xE007F, 0x1D173, 0x1D17A,
	}
	out := []string{zwsp + " " + wj + zwj, "  " + string(rune(0x2800)) + " "}
	for _, c := range codes {
		out = append(out, string(rune(c)))
	}
	return out
}()

func TestReview9_InvisibleOnlyIsBlank(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	for _, inv := range invisibleOnly {
		t.Run("タイトルが見えない字だけ", func(t *testing.T) {
			assertFieldErr(t, e.postRecipe(s.access, withOver(validRecipe(), map[string]any{"title": inv}), ""), "title", "")
		})
		t.Run("材料：名前が見えない字だけで量がある", func(t *testing.T) {
			ings := []map[string]any{ing("鶏もも肉", "300g"), ing(inv, "1個")}
			assertFieldErr(t, e.postRecipe(s.access, withOver(validRecipe(), map[string]any{"ingredients": ings}), ""), "ingredients", "")
		})
		t.Run("手順が見えない字だけ（全部）", func(t *testing.T) {
			assertFieldErr(t, e.postRecipe(s.access, withOver(validRecipe(), map[string]any{"steps": []string{inv}}), ""), "steps", "")
		})
		t.Run("表示名が見えない字だけ", func(t *testing.T) {
			rec := e.register(withOver(defaultReg(50), map[string]any{"displayName": inv}))
			assertFieldErr(t, rec, "displayName", msgNameEmpty)
		})
	}
	t.Run("見えない字だけの手順の行・材料の行は、空と同じに取りのぞく", func(t *testing.T) {
		in := withOver(validRecipe(), map[string]any{
			"steps":       []string{"切る", zwsp, "煮る"},
			"ingredients": []map[string]any{ing("鶏もも肉", "300g"), ing(zwsp, wj)},
		})
		r := e.mustRecipe(t, s.access, in)
		if got := len(r["steps"].([]any)); got != 2 {
			t.Errorf("手順 = %d 個、期待 2", got)
		}
		if got := len(r["ingredients"].([]any)); got != 1 {
			t.Errorf("材料 = %d 行、期待 1", got)
		}
	})
}

func TestReview9_ForbiddenCharsEverywhere(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	forbidden := map[string]string{
		"制御文字 U+0001":   "a\u0001b",
		"ベル U+0007":      "a\u0007b",
		"削除 U+007F":      "a\u007Fb",
		"向きを変える U+202E": "a" + rlo + "b",
		"向きを変える U+2067": "a" + rli + "b",
		"向きを変える U+2069": "a" + pdi + "b",
	}
	for name, bad := range forbidden {
		t.Run(name, func(t *testing.T) {
			over := func(k string, v any) map[string]any { return withOver(validRecipe(), map[string]any{k: v}) }
			assertFieldErr(t, e.postRecipe(s.access, over("title", bad), ""), "title", textBadChars)
			assertFieldErr(t, e.postRecipe(s.access, over("description", bad), ""), "description", textBadChars)
			assertFieldErr(t, e.postRecipe(s.access, over("steps", []string{bad}), ""), "steps", textBadChars)
			assertFieldErr(t, e.postRecipe(s.access, over("ingredients", []map[string]any{ing(bad, "1")}), ""), "ingredients", textBadChars)
			assertFieldErr(t, e.postRecipe(s.access, over("ingredients", []map[string]any{ing("玉ねぎ", bad)}), ""), "ingredients", textBadChars)
			assertFieldErr(t, e.register(withOver(defaultReg(60), map[string]any{"displayName": bad})), "displayName", textBadChars)
		})
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("使えない字でレシピが %d 件できた", n)
	}
}

func TestReview9_AllowedCharsKeptAsTyped(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	in := withOver(validRecipe(), map[string]any{
		"title":       family + "のカレー" + englandFlag, // 絵文字（ZWJ・旗のタグ）は、そのまま残る
		"description": "1行目\n2行目\t字下げ",             // 改行・タブは、途中なら使える
		"steps":       []string{"切る\n（大きめに）", "煮る"},
	})
	r := e.mustRecipe(t, s.access, in)
	if r["title"] != family+"のカレー"+englandFlag {
		t.Errorf("title = %q、絵文字が変わった", r["title"])
	}
	if r["description"] != "1行目\n2行目\t字下げ" {
		t.Errorf("description = %q", r["description"])
	}
	if r["steps"].([]any)[0] != "切る\n（大きめに）" {
		t.Errorf("steps[0] = %q", r["steps"].([]any)[0])
	}
}

// ---------------------------------------------------------------------------
// #10a 前後の空白は、どの欄でも取る
// ---------------------------------------------------------------------------

func TestReview10a_EdgesTrimmedInEveryField(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	in := map[string]any{
		"title":       zwsp + " 　肉じゃが\n" + wj,
		"description": "\n\n  ほくほく  \n\n",
		"ingredients": []map[string]any{ing(" "+zwsp+"鶏もも肉 ", "\t300g\n")},
		"steps":       []string{"\n切る \n", " 煮る" + zwsp},
	}
	r := e.mustRecipe(t, s.access, in)
	if r["title"] != "肉じゃが" || r["description"] != "ほくほく" {
		t.Errorf("title=%q description=%q。前後の空白・見えない字が残っている", r["title"], r["description"])
	}
	i0 := r["ingredients"].([]any)[0].(map[string]any)
	if i0["name"] != "鶏もも肉" || i0["amount"] != "300g" {
		t.Errorf("材料 = %v", i0)
	}
	st := r["steps"].([]any)
	if st[0] != "切る" || st[1] != "煮る" {
		t.Errorf("手順 = %v", st)
	}
}

// ---------------------------------------------------------------------------
// #10b 空白だけのリフレッシュトークン
// ---------------------------------------------------------------------------

func TestReview10b_WhitespaceOnlyRefreshToken(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	for _, tok := range []string{"   ", " \t\n", "　"} {
		assertErr(t, e.call("POST", "/api/auth/refresh", map[string]any{"refreshToken": tok}, ""), 401, "unauthorized")
		assertStatus(t, e.call("POST", "/api/auth/logout", map[string]any{"refreshToken": tok}, s.access), 204)
	}
	// 空の文字・欄なしは、今までどおり 400
	assertFieldErr(t, e.call("POST", "/api/auth/refresh", map[string]any{"refreshToken": ""}, ""), "refreshToken", "")
	assertFieldErr(t, e.call("POST", "/api/auth/refresh", map[string]any{}, ""), "refreshToken", "")
}

// ---------------------------------------------------------------------------
// #10c /api/recipes/ のあと
// ---------------------------------------------------------------------------

func TestReview10c_RecipePathRouting(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, s.access, validRecipe())["id"])
	idPath := "/api/recipes/" + strconv.FormatInt(id, 10)

	notFound := []string{"/api/recipes/abc", "/api/recipes/", "/api/recipes/-1", "/api/recipes/+5", "/api/recipes/0", idPath + "/extra", "/api/recipes/99999999999999999999"}
	for _, p := range notFound {
		for _, m := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
			t.Run(m+" "+p, func(t *testing.T) {
				assertErr(t, e.call(m, p, nil, s.access), 404, "not_found")
			})
		}
	}
	// 数字の id（あってもなくても）は、GET・PUT・DELETE 以外が 405（編集・削除ができたので、2026-11-09 に PUT・DELETE を外した）
	for _, p := range []string{idPath, "/api/recipes/99999"} {
		for _, m := range []string{"POST", "PATCH"} {
			t.Run(m+" "+p, func(t *testing.T) {
				rec := e.call(m, p, nil, s.access)
				assertErr(t, rec, 405, "method_not_allowed")
				if got := rec.Header().Get("Allow"); got != "GET, PUT, DELETE" {
					t.Errorf("Allow = %q、期待 GET, PUT, DELETE", got)
				}
			})
		}
	}
	okMap(t, e.call("GET", idPath, nil, ""), 200)
	assertErr(t, e.call("GET", "/api/recipes/99999", nil, ""), 404, "not_found")
}
