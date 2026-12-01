package main

// レシピの投稿（C）と一覧・詳細（V）の API テスト。

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"
)

// recipeCase は、レシピ投稿の 1 行ぶんの場面。over で validRecipe の一部を差しかえる。
type recipeCase struct {
	name   string
	over   map[string]any
	status int    // 201 か 400
	field  string // 400 のときの欄
	check  func(t *testing.T, e *testEnv, recipe map[string]any)
}

// runRecipeCases は、表の行を 1 行ずつ t.Run で確かめる（1 つの環境・1 人のユーザーを共有）。
func runRecipeCases(t *testing.T, cases []recipeCase) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	created := 0
	for _, c := range cases {
		if c.status == 201 {
			created++
		}
		t.Run(c.name, func(t *testing.T) {
			rec := e.postRecipe(s.access, withOver(validRecipe(), c.over), "")
			if c.status == 201 {
				m := okMap(t, rec, 201)
				r, _ := m["recipe"].(map[string]any)
				if r == nil {
					t.Fatalf("recipe がない: %v", m)
				}
				if c.check != nil {
					c.check(t, e, r)
				}
				return
			}
			assertFieldErr(t, rec, c.field, "")
		})
	}
	// 失敗した行では、レシピ・材料・手順が 1 つも残っていない
	if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != created {
		t.Errorf("recipes = %d 件、期待 %d（成功した行の数）", got, created)
	}
}

// ingredientsOf / stepsOf は、recipe の材料・手順を取り出す。
func ingredientsOf(t *testing.T, r map[string]any) [][2]string {
	t.Helper()
	arr, ok := r["ingredients"].([]any)
	if !ok {
		t.Fatalf("ingredients が配列でない: %v", r["ingredients"])
	}
	out := make([][2]string, 0, len(arr))
	for _, a := range arr {
		o, _ := a.(map[string]any)
		n, _ := o["name"].(string)
		am, _ := o["amount"].(string)
		out = append(out, [2]string{n, am})
	}
	return out
}

func stepsOf(t *testing.T, r map[string]any) []string {
	t.Helper()
	arr, ok := r["steps"].([]any)
	if !ok {
		t.Fatalf("steps が配列でない: %v", r["steps"])
	}
	out := make([]string, 0, len(arr))
	for _, a := range arr {
		s, _ := a.(string)
		out = append(out, s)
	}
	return out
}

// ---------------------------------------------------------------------------
// C: 投稿
// ---------------------------------------------------------------------------

func TestC01_CreateRecipe_OK(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	m := okMap(t, e.postRecipe(s.access, validRecipe(), ""), 201)
	r, _ := m["recipe"].(map[string]any)
	if r == nil {
		t.Fatalf("recipe がない: %v", m)
	}
	if asInt(r["id"]) <= 0 {
		t.Errorf("id = %v", r["id"])
	}
	if r["title"] != "肉じゃが" || r["description"] != "ほくほくの定番" {
		t.Errorf("title / description がちがう: %v / %v", r["title"], r["description"])
	}
	// 材料・手順は入れた順
	wantIng := [][2]string{{"鶏もも肉", "300g"}, {"玉ねぎ", "1個"}}
	if got := ingredientsOf(t, r); fmt.Sprint(got) != fmt.Sprint(wantIng) {
		t.Errorf("ingredients = %v、期待 %v", got, wantIng)
	}
	if got := stepsOf(t, r); fmt.Sprint(got) != fmt.Sprint([]string{"切る", "煮る"}) {
		t.Errorf("steps = %v", got)
	}
	if asInt(r["cookingMinutes"]) != 30 || asInt(r["servings"]) != 2 {
		t.Errorf("cookingMinutes / servings = %v / %v", r["cookingMinutes"], r["servings"])
	}
	// 投稿者は自分
	if asInt(dig(r, "author", "id")) != s.id || dig(r, "author", "username") != s.username || dig(r, "author", "displayName") != "ユーザー1" {
		t.Errorf("author = %v", r["author"])
	}
	assertISOUTC(t, r["createdAt"], "createdAt")

	// DB：1 件ずつ分けて保存され、position が 0 から
	id := asInt(r["id"])
	if got := e.queryString(t, "SELECT CAST(user_id AS TEXT) FROM recipes WHERE id = ?", id); got != fmt.Sprint(s.id) {
		t.Errorf("recipes.user_id = %s、期待 %d", got, s.id)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id = ?", id); got != 2 {
		t.Errorf("recipe_ingredients = %d 行、期待 2", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipe_steps WHERE recipe_id = ?", id); got != 2 {
		t.Errorf("recipe_steps = %d 行、期待 2", got)
	}
	if got := e.queryString(t, "SELECT name FROM recipe_ingredients WHERE recipe_id = ? AND position = 0", id); got != "鶏もも肉" {
		t.Errorf("position 0 の材料 = %q", got)
	}
	if got := e.queryString(t, "SELECT body FROM recipe_steps WHERE recipe_id = ? AND position = 1", id); got != "煮る" {
		t.Errorf("position 1 の手順 = %q", got)
	}
	// 任意の欄を書かなかったとき
	t.Run("任意の欄なし：description は空文字、あとの 2 つは null", func(t *testing.T) {
		body := withOver(validRecipe(), map[string]any{"description": omit{}, "cookingMinutes": omit{}, "servings": omit{}})
		r := e.mustRecipe(t, s.access, body)
		if r["description"] != "" {
			t.Errorf("description = %#v、期待 空文字", r["description"])
		}
		for _, k := range []string{"cookingMinutes", "servings"} {
			v, present := r[k]
			if !present || v != nil {
				t.Errorf("%s = %#v（present=%v）、期待 null", k, v, present)
			}
		}
	})
}

func TestC01_OrderIsInputOrderNotSorted(t *testing.T) {
	// 名前順・id 順などで並べ直されていないことを、わざと逆順・不ぞろいで入れて確かめる
	e := newTestEnv(t)
	s := e.signup(t, 1)
	var ings []map[string]any
	var steps []string
	var wantNames []string
	for i := 12; i >= 1; i-- {
		name := fmt.Sprintf("材料%02d", i)
		ings = append(ings, ing(name, fmt.Sprintf("%dg", i)))
		steps = append(steps, fmt.Sprintf("手順%02d", i))
		wantNames = append(wantNames, name)
	}
	body := withOver(validRecipe(), map[string]any{"ingredients": ings, "steps": steps})
	r := e.mustRecipe(t, s.access, body)
	for i, got := range ingredientsOf(t, r) {
		if got[0] != wantNames[i] {
			t.Fatalf("材料の %d 番目 = %q、期待 %q", i, got[0], wantNames[i])
		}
	}
	for i, got := range stepsOf(t, r) {
		if got != steps[i] {
			t.Fatalf("手順の %d 番目 = %q、期待 %q", i, got, steps[i])
		}
	}
	// 詳細を読み直しても同じ順
	d := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", asInt(r["id"])), nil, ""), 200)
	dr, _ := d["recipe"].(map[string]any)
	for i, got := range ingredientsOf(t, dr) {
		if got[0] != wantNames[i] {
			t.Fatalf("詳細の材料の %d 番目 = %q、期待 %q", i, got[0], wantNames[i])
		}
	}
	for i, got := range stepsOf(t, dr) {
		if got != steps[i] {
			t.Fatalf("詳細の手順の %d 番目 = %q、期待 %q", i, got, steps[i])
		}
	}
	// position は 0 から連番
	rows, err := e.store.DB().Query("SELECT position FROM recipe_steps WHERE recipe_id = ? ORDER BY id", asInt(r["id"]))
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := 0
	for rows.Next() {
		var p int
		if err := rows.Scan(&p); err != nil {
			t.Fatal(err)
		}
		if p != want {
			t.Errorf("position = %d、期待 %d", p, want)
		}
		want++
	}
}

func TestC02_NoTokenNotSaved(t *testing.T) {
	e := newTestEnv(t)
	e.signup(t, 1)
	assertErr(t, e.postRecipe("", validRecipe(), ""), 401, "unauthorized")
	assertErr(t, e.postRecipe("garbage", validRecipe(), ""), 401, "unauthorized")
	for _, table := range []string{"recipes", "recipe_ingredients", "recipe_steps"} {
		if got := e.count(t, "SELECT COUNT(*) FROM "+table); got != 0 {
			t.Errorf("%s に %d 行できている", table, got)
		}
	}
}

func TestC03_TitleRules(t *testing.T) {
	runRecipeCases(t, []recipeCase{
		{name: "キーなし", over: map[string]any{"title": omit{}}, status: 400, field: "title"},
		{name: "空", over: map[string]any{"title": ""}, status: 400, field: "title"},
		{name: "空白だけ", over: map[string]any{"title": " 　\n "}, status: 400, field: "title"},
		{name: "101 字", over: map[string]any{"title": rep("あ", 101)}, status: 400, field: "title"},
		{name: "絵文字 101 個（コードポイントで数える）", over: map[string]any{"title": rep("🍲", 101)}, status: 400, field: "title"},
		{name: "文字でない（数）", over: map[string]any{"title": 123}, status: 400, field: "title"},
		{name: "100 字ちょうどは通る", over: map[string]any{"title": rep("あ", 100)}, status: 201},
		{name: "絵文字 100 個は通る", over: map[string]any{"title": rep("🍲", 100)}, status: 201},
		{
			name: "前後の空白は取って保存", over: map[string]any{"title": "  　前後の空白\n "}, status: 201,
			check: func(t *testing.T, e *testEnv, r map[string]any) {
				if r["title"] != "前後の空白" {
					t.Errorf("title = %q、期待 前後の空白", r["title"])
				}
			},
		},
	})
}

func TestC03_DescriptionLimit(t *testing.T) {
	runRecipeCases(t, []recipeCase{
		{name: "1001 字", over: map[string]any{"description": rep("あ", 1001)}, status: 400, field: "description"},
		{name: "1000 字ちょうどは通る", over: map[string]any{"description": rep("あ", 1000)}, status: 201},
		{name: "空は通る", over: map[string]any{"description": ""}, status: 201},
	})
}

func TestC04_IngredientRules(t *testing.T) {
	runRecipeCases(t, []recipeCase{
		{name: "キーなし", over: map[string]any{"ingredients": omit{}}, status: 400, field: "ingredients"},
		{name: "0 行", over: map[string]any{"ingredients": []map[string]any{}}, status: 400, field: "ingredients"},
		{name: "null", over: map[string]any{"ingredients": nil}, status: 400, field: "ingredients"},
		{name: "31 行", over: map[string]any{"ingredients": ingN(31)}, status: 400, field: "ingredients"},
		{name: "名前が空（量は入っている）", over: map[string]any{"ingredients": []map[string]any{ing("", "300g")}}, status: 400, field: "ingredients"},
		{name: "名前が 51 字", over: map[string]any{"ingredients": []map[string]any{ing(rep("あ", 51), "1")}}, status: 400, field: "ingredients"},
		{name: "量が 31 字", over: map[string]any{"ingredients": []map[string]any{ing("塩", rep("あ", 31))}}, status: 400, field: "ingredients"},
		{name: "2 行目だけ名前が空", over: map[string]any{"ingredients": []map[string]any{ing("塩", "少々"), ing("", "1個")}}, status: 400, field: "ingredients"},
		{name: "配列でない", over: map[string]any{"ingredients": "塩"}, status: 400, field: "ingredients"},
		{name: "30 行ちょうどは通る", over: map[string]any{"ingredients": ingN(30)}, status: 201},
		{name: "量が空は通る", over: map[string]any{"ingredients": []map[string]any{ing("塩", "")}}, status: 201},
		{name: "名前 50 字・量 30 字ちょうどは通る", over: map[string]any{"ingredients": []map[string]any{ing(rep("あ", 50), rep("い", 30))}}, status: 201},
		{name: "量のキーなしは通る（空と同じ）", over: map[string]any{"ingredients": []map[string]any{{"name": "塩"}}}, status: 201},
	})
}

func TestC05_StepRules(t *testing.T) {
	runRecipeCases(t, []recipeCase{
		{name: "キーなし", over: map[string]any{"steps": omit{}}, status: 400, field: "steps"},
		{name: "0 個", over: map[string]any{"steps": []string{}}, status: 400, field: "steps"},
		{name: "null", over: map[string]any{"steps": nil}, status: 400, field: "steps"},
		{name: "21 個", over: map[string]any{"steps": stepsN(21)}, status: 400, field: "steps"},
		{name: "全部が空（1 個だけ）", over: map[string]any{"steps": []string{""}}, status: 400, field: "steps"},
		{name: "全部が空（空白だけの個もふくむ）", over: map[string]any{"steps": []string{"", " 　\n"}}, status: 400, field: "steps"},
		{
			name: "一部だけ空なら取りのぞいて通る", over: map[string]any{"steps": []string{"切る", "", " 　 ", "煮る"}}, status: 201,
			check: func(t *testing.T, e *testEnv, r map[string]any) {
				if got := stepsOf(t, r); fmt.Sprint(got) != fmt.Sprint([]string{"切る", "煮る"}) {
					t.Errorf("steps = %v、期待 [切る 煮る]", got)
				}
			},
		},
		{name: "501 字", over: map[string]any{"steps": []string{rep("あ", 501)}}, status: 400, field: "steps"},
		{name: "2 個目が 501 字", over: map[string]any{"steps": []string{"切る", rep("あ", 501)}}, status: 400, field: "steps"},
		{name: "文字でない要素", over: map[string]any{"steps": []any{"切る", 5}}, status: 400, field: "steps"},
		{name: "20 個ちょうどは通る", over: map[string]any{"steps": stepsN(20)}, status: 201},
		{name: "500 字ちょうどは通る", over: map[string]any{"steps": []string{rep("あ", 500)}}, status: 201},
		{name: "絵文字 500 個は通る（コードポイントで数える）", over: map[string]any{"steps": []string{rep("🍲", 500)}}, status: 201},
		{name: "絵文字 501 個はだめ", over: map[string]any{"steps": []string{rep("🍲", 501)}}, status: 400, field: "steps"},
	})
}

func TestC06_MinutesAndServings(t *testing.T) {
	runRecipeCases(t, []recipeCase{
		{name: "調理時間 0", over: map[string]any{"cookingMinutes": 0}, status: 400, field: "cookingMinutes"},
		{name: "調理時間 -1", over: map[string]any{"cookingMinutes": -1}, status: 400, field: "cookingMinutes"},
		{name: "調理時間 1441", over: map[string]any{"cookingMinutes": 1441}, status: 400, field: "cookingMinutes"},
		{name: "調理時間 1.5（整数でない）", over: map[string]any{"cookingMinutes": 1.5}, status: 400, field: "cookingMinutes"},
		{name: "調理時間が文字", over: map[string]any{"cookingMinutes": "30"}, status: 400, field: "cookingMinutes"},
		{name: "何人分 0", over: map[string]any{"servings": 0}, status: 400, field: "servings"},
		{name: "何人分 101", over: map[string]any{"servings": 101}, status: 400, field: "servings"},
		{name: "何人分 1.5", over: map[string]any{"servings": 1.5}, status: 400, field: "servings"},
		{name: "何人分が文字", over: map[string]any{"servings": "2"}, status: 400, field: "servings"},
		{
			name: "調理時間 1・何人分 1 は通る", over: map[string]any{"cookingMinutes": 1, "servings": 1}, status: 201,
			check: func(t *testing.T, e *testEnv, r map[string]any) {
				if asInt(r["cookingMinutes"]) != 1 || asInt(r["servings"]) != 1 {
					t.Errorf("cookingMinutes / servings = %v / %v", r["cookingMinutes"], r["servings"])
				}
			},
		},
		{name: "調理時間 1440・何人分 100 は通る", over: map[string]any{"cookingMinutes": 1440, "servings": 100}, status: 201},
		{name: "null は「書かなかった」と同じで通る", over: map[string]any{"cookingMinutes": nil, "servings": nil}, status: 201},
	})
}

func TestC07_EmptyRowsAreDropped(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	t.Run("全部が空の材料行は取りのぞいて保存", func(t *testing.T) {
		body := withOver(validRecipe(), map[string]any{"ingredients": []map[string]any{
			ing("", ""), ing("塩", "少々"), {}, ing("", ""), ing("砂糖", "大さじ1"), ing("", ""),
		}})
		r := e.mustRecipe(t, s.access, body)
		want := [][2]string{{"塩", "少々"}, {"砂糖", "大さじ1"}}
		if got := ingredientsOf(t, r); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("ingredients = %v、期待 %v", got, want)
		}
		id := asInt(r["id"])
		if got := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id = ?", id); got != 2 {
			t.Errorf("recipe_ingredients = %d 行、期待 2", got)
		}
		// 取りのぞいたあとの並びが 0, 1 と続いている
		if got := e.queryString(t, "SELECT name FROM recipe_ingredients WHERE recipe_id = ? AND position = 1", id); got != "砂糖" {
			t.Errorf("position 1 の材料 = %q", got)
		}
	})
	t.Run("取りのぞいて 0 行になったら 400", func(t *testing.T) {
		before := e.count(t, "SELECT COUNT(*) FROM recipes")
		body := withOver(validRecipe(), map[string]any{"ingredients": []map[string]any{ing("", ""), {}, ing("", "")}})
		assertFieldErr(t, e.postRecipe(s.access, body, ""), "ingredients", "")
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != before {
			t.Errorf("レシピが増えた")
		}
	})
	t.Run("手順 [切る, 空] は 201 で、保存されるのは [切る] だけ（position は 0 から）", func(t *testing.T) {
		body := withOver(validRecipe(), map[string]any{"steps": []string{"", "切る", "  ", "煮る", ""}})
		r := e.mustRecipe(t, s.access, body)
		if got := stepsOf(t, r); fmt.Sprint(got) != fmt.Sprint([]string{"切る", "煮る"}) {
			t.Errorf("steps = %v", got)
		}
		id := asInt(r["id"])
		if got := e.count(t, "SELECT COUNT(*) FROM recipe_steps WHERE recipe_id = ?", id); got != 2 {
			t.Errorf("recipe_steps = %d 行、期待 2", got)
		}
		if got := e.queryString(t, "SELECT body FROM recipe_steps WHERE recipe_id = ? AND position = 0", id); got != "切る" {
			t.Errorf("position 0 の手順 = %q", got)
		}
		if got := e.queryString(t, "SELECT body FROM recipe_steps WHERE recipe_id = ? AND position = 1", id); got != "煮る" {
			t.Errorf("position 1 の手順 = %q", got)
		}
	})
	t.Run("手順が全部空なら、取りのぞいて 0 個になり 400", func(t *testing.T) {
		body := withOver(validRecipe(), map[string]any{"steps": []string{"", ""}})
		assertFieldErr(t, e.postRecipe(s.access, body, ""), "steps", "")
	})
}

func TestC08_AuthorComesFromToken(t *testing.T) {
	e := newTestEnv(t)
	me := e.signup(t, 1)
	victim := e.signup(t, 2)
	// 送る内容に「誰が」を入れて、他人の名前にしようとする（いろいろな書き方で）
	body := withOver(validRecipe(), map[string]any{
		"userId":    victim.id,
		"user_id":   victim.id,
		"authorId":  victim.id,
		"author":    map[string]any{"id": victim.id, "username": victim.username, "displayName": "なりすまし"},
		"id":        99999,
		"createdAt": "2000-01-01T00:00:00Z",
	})
	r := e.mustRecipe(t, me.access, body)
	if asInt(dig(r, "author", "id")) != me.id || dig(r, "author", "username") != me.username {
		t.Errorf("author が札の持ち主になっていない: %v", r["author"])
	}
	id := asInt(r["id"])
	if id == 99999 {
		t.Errorf("送られた id がそのまま使われた")
	}
	if got := e.queryString(t, "SELECT CAST(user_id AS TEXT) FROM recipes WHERE id = ?", id); got != fmt.Sprint(me.id) {
		t.Errorf("DB の user_id = %s、期待 %d", got, me.id)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipes WHERE user_id = ?", victim.id); got != 0 {
		t.Errorf("他人の名前でレシピができた")
	}
	if r["createdAt"] == "2000-01-01T00:00:00Z" {
		t.Errorf("送られた createdAt がそのまま使われた")
	}
}

func TestC09_IdempotencyKey(t *testing.T) {
	t.Run("順番に 2 回送る：2 回目は 200 で同じ内容、レシピは 1 件", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		first := e.postRecipe(s.access, validRecipe(), "key-1")
		m1 := okMap(t, first, 201)
		e.clock.Advance(time.Minute)
		second := e.postRecipe(s.access, validRecipe(), "key-1")
		m2 := okMap(t, second, 200)
		if fmt.Sprint(m1) != fmt.Sprint(m2) {
			t.Errorf("2 回目の内容が最初とちがう:\n1: %v\n2: %v", m1, m2)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 1 {
			t.Errorf("recipes = %d 件、期待 1", got)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients"); got != 2 {
			t.Errorf("recipe_ingredients = %d 行、期待 2", got)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", s.id, "key-1"); got != 1 {
			t.Errorf("idempotency_keys = %d 行、期待 1", got)
		}
	})
	t.Run("同時に 10 回送る（2 回押し）：201 が 1 つ、残りは 200 で同じ id。レシピは 1 件", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		recs := runConcurrent(10, func(i int) *httptest.ResponseRecorder {
			return e.postRecipe(s.access, validRecipe(), "key-race")
		})
		created := 0
		ids := map[int64]bool{}
		for _, rec := range recs {
			switch rec.Code {
			case 201:
				created++
			case 200:
			default:
				t.Errorf("状態番号 %d（201 か 200 のはず）本文: %s", rec.Code, rec.Body.String())
				continue
			}
			ids[asInt(dig(decodeMap(t, rec), "recipe", "id"))] = true
		}
		if created != 1 {
			t.Errorf("201 が %d 件、期待 1", created)
		}
		if len(ids) != 1 {
			t.Errorf("返ったレシピの id が %d 種類ある: %v", len(ids), ids)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 1 {
			t.Errorf("recipes = %d 件、期待 1", got)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM recipe_steps"); got != 2 {
			t.Errorf("recipe_steps = %d 行、期待 2（二重にできていない）", got)
		}
	})
	t.Run("ちがうキーは別のレシピ。キーなしは毎回新しく作る", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		okMap(t, e.postRecipe(s.access, validRecipe(), "k-a"), 201)
		okMap(t, e.postRecipe(s.access, validRecipe(), "k-b"), 201)
		okMap(t, e.postRecipe(s.access, validRecipe(), ""), 201)
		okMap(t, e.postRecipe(s.access, validRecipe(), ""), 201)
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 4 {
			t.Errorf("recipes = %d 件、期待 4", got)
		}
	})
	t.Run("同じキーでも、ちがう人は別のレシピ（キーは人ごと）", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		okMap(t, e.postRecipe(a.access, validRecipe(), "same-key"), 201)
		m := okMap(t, e.postRecipe(b.access, validRecipe(), "same-key"), 201)
		if asInt(dig(m, "recipe", "author", "id")) != b.id {
			t.Errorf("2 人目の投稿者が本人になっていない")
		}
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 2 {
			t.Errorf("recipes = %d 件、期待 2", got)
		}
	})
	t.Run("同じキーで別の内容を送っても、最初のレシピをそのまま 200 で返す（内容は見ない）", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		m1 := okMap(t, e.postRecipe(s.access, validRecipe(), "key-diff"), 201)
		other := withOver(validRecipe(), map[string]any{"title": "別の料理", "steps": []string{"焼く"}})
		m2 := okMap(t, e.postRecipe(s.access, other, "key-diff"), 200)
		if fmt.Sprint(m1) != fmt.Sprint(m2) {
			t.Errorf("最初の内容と同じではない:\n1: %v\n2: %v", m1, m2)
		}
		// 内容を見ないので、2 回目が入力のまちがいの内容でも 200 のまま
		bad := withOver(validRecipe(), map[string]any{"title": ""})
		okMap(t, e.postRecipe(s.access, bad, "key-diff"), 200)
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 1 {
			t.Errorf("recipes = %d 件、期待 1", got)
		}
	})
	t.Run("入力のまちがいで 400 になった投稿は、キーを使い切らない（直して同じキーで送れる）", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		bad := withOver(validRecipe(), map[string]any{"title": ""})
		assertFieldErr(t, e.postRecipe(s.access, bad, "k-retry"), "title", "")
		okMap(t, e.postRecipe(s.access, validRecipe(), "k-retry"), 201)
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 1 {
			t.Errorf("recipes = %d 件、期待 1", got)
		}
	})
}

func TestC10_FailureLeavesNothing(t *testing.T) {
	// 途中で保存が失敗する状況を、DB 側から表を壊して作る
	cases := []struct {
		name      string
		drop      string
		remaining []string // 壊さなかった表（ここに 1 行も残ってはいけない）
	}{
		{"手順の表がない", "recipe_steps", []string{"recipes", "recipe_ingredients", "idempotency_keys"}},
		{"材料の表がない", "recipe_ingredients", []string{"recipes", "recipe_steps", "idempotency_keys"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newTestEnv(t)
			s := e.signup(t, 1)
			e.exec(t, "DROP TABLE "+c.drop)
			assertErr(t, e.postRecipe(s.access, validRecipe(), "key-fail"), 500, "server_error")
			for _, table := range c.remaining {
				if got := e.count(t, "SELECT COUNT(*) FROM "+table); got != 0 {
					t.Errorf("失敗したのに %s に %d 行残っている（一部だけの保存）", table, got)
				}
			}
		})
	}
}

func TestC11_BrokenOrHugeBody(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	huge := withOver(validRecipe(), map[string]any{"description": rep("あ", 70*1024)}) // 約 210KB。投稿の上限 128KB を超える
	hugeBytes, _ := json.Marshal(huge)
	cases := []struct {
		name string
		body string
	}{
		{"壊れた JSON", `{"title": "肉じゃが", `},
		{"閉じていない", `{`},
		{"JSON でない文字", `これは JSON ではない`},
		{"空の本文", ``},
		{"オブジェクトでなく配列", `[]`},
		{"オブジェクトでなく文字", `"title"`},
		{"null", `null`},
		{"128KB（投稿の上限）を超える本文", string(hugeBytes)},
		{"JSON のあとにゴミ", `{"title":"a"} xxx`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := e.call("POST", "/api/recipes", c.body, s.access)
			assertErr(t, rec, 400, "invalid")
			if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
				t.Errorf("detail = %v、期待 %q", d, msgReadFail)
			}
		})
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 0 {
		t.Errorf("recipes = %d 件、期待 0", got)
	}
	// 登録・ログイン・取り直し・ログアウトでも、壊れた JSON は 400（500 にしない）
	for _, path := range []string{"/api/auth/register", "/api/auth/login", "/api/auth/refresh", "/api/auth/logout"} {
		t.Run("壊れた JSON："+path, func(t *testing.T) {
			rec := e.call("POST", path, `{"email":`, "")
			assertErr(t, rec, 400, "invalid")
		})
	}
}

func TestC12_UnicodeRoundTrip(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	body := map[string]any{
		"title":       "肉じゃが🍲\n特製「家の味」",
		"description": "第一行\n第二行 🎉\n\n空行のあと <b>& \"引用\" 'シングル'",
		"ingredients": []map[string]any{
			ing("じゃがいも🥔", "3個\n（中）"),
			ing("'; DROP TABLE recipes;--", "<script>alert(1)</script>"),
			ing("ｶﾀｶﾅ ＡＢＣ", "１０ｇ"),
		},
		"steps":          []string{"皮をむく🔪\nよく洗う", "煮る 👨‍🍳 弱火で\t20分", "盛りつける ✨"},
		"cookingMinutes": 45,
		"servings":       4,
	}
	r := e.mustRecipe(t, s.access, body)
	check := func(t *testing.T, r map[string]any, where string) {
		t.Helper()
		if r["title"] != body["title"] || r["description"] != body["description"] {
			t.Errorf("%s: title / description が変わった: %q / %q", where, r["title"], r["description"])
		}
		wantIng := body["ingredients"].([]map[string]any)
		gotIng := ingredientsOf(t, r)
		for i, w := range wantIng {
			if gotIng[i][0] != w["name"] || gotIng[i][1] != w["amount"] {
				t.Errorf("%s: 材料 %d が変わった: %q", where, i, gotIng[i])
			}
		}
		for i, w := range body["steps"].([]string) {
			if got := stepsOf(t, r)[i]; got != w {
				t.Errorf("%s: 手順 %d が変わった: %q", where, i, got)
			}
		}
	}
	check(t, r, "投稿の返事")
	// 読み出しても同じ
	d := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", asInt(r["id"])), nil, ""), 200)
	dr, _ := d["recipe"].(map[string]any)
	check(t, dr, "詳細")
	// DB の中身も入れたとおり（SQL として動いていない）
	if got := e.queryString(t, "SELECT name FROM recipe_ingredients WHERE recipe_id = ? AND position = 1", asInt(r["id"])); got != "'; DROP TABLE recipes;--" {
		t.Errorf("DB の材料名 = %q", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 1 {
		t.Errorf("recipes の表が壊れた？ 件数 %d", got)
	}
}

// ---------------------------------------------------------------------------
// V: 一覧・詳細
// ---------------------------------------------------------------------------

func TestV01_List(t *testing.T) {
	noPostRateLimit(t) // 一覧の件数を確かめるために多く作る（投稿の速さの上限の話ではない）
	t.Run("1 件も無いときは [] （null にしない）", func(t *testing.T) {
		e := newTestEnv(t)
		rec := e.call("GET", "/api/recipes", nil, "")
		assertStatus(t, rec, 200)
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
			t.Fatal(err)
		}
		if string(raw["items"]) != "[]" {
			t.Errorf("items = %s、期待 []", raw["items"])
		}
		if string(raw["nextBefore"]) != "null" {
			t.Errorf("nextBefore = %s、期待 null", raw["nextBefore"])
		}
	})
	t.Run("新しい順（id の大きい順）", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		ids := e.seedRecipes(t, s.access, 5, "レシピ")
		got, next, m := e.listPage(t, 0)
		if len(got) != 5 {
			t.Fatalf("items = %d 件、期待 5", len(got))
		}
		for i, id := range got {
			if want := ids[len(ids)-1-i]; id != want {
				t.Errorf("%d 番目の id = %d、期待 %d", i, id, want)
			}
		}
		if next != nil {
			t.Errorf("続きがないのに nextBefore = %v", next)
		}
		items := m["items"].([]any)
		if title := items[0].(map[string]any)["title"]; title != "レシピ5" {
			t.Errorf("先頭の title = %v", title)
		}
	})
	// 最後のページの件数ごとの nextBefore：ちょうど 20 件・40 件でも null、21 件なら 1 ページ目に続きがある
	for _, total := range []int{20, 40, 21} {
		t.Run(fmt.Sprintf("全部で %d 件", total), func(t *testing.T) {
			e := newTestEnv(t)
			s := e.signup(t, 1)
			ids := e.seedRecipes(t, s.access, total, "レシピ")
			p1, next1, _ := e.listPage(t, 0)
			if len(p1) != 20 {
				t.Fatalf("1 ページ目 = %d 件、期待 20", len(p1))
			}
			if total == 20 {
				if next1 != nil {
					t.Errorf("ちょうど 20 件で nextBefore = %v、期待 null", next1)
				}
				return
			}
			if asInt(next1) != p1[19] {
				t.Fatalf("nextBefore = %v、期待 %d", next1, p1[19])
			}
			p2, next2, _ := e.listPage(t, asInt(next1))
			if want := total - 20; len(p2) != want {
				t.Errorf("2 ページ目 = %d 件、期待 %d", len(p2), want)
			}
			if next2 != nil {
				t.Errorf("最後のページ（%d 件）の nextBefore = %v、期待 null", len(p2), next2)
			}
			if total == 21 && (len(p2) != 1 || p2[0] != ids[0]) {
				t.Errorf("21 件目 = %v、期待 [%d]", p2, ids[0])
			}
		})
	}
	t.Run("1 回に 20 件まで", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		ids := e.seedRecipes(t, s.access, 25, "レシピ")
		got, next, _ := e.listPage(t, 0)
		if len(got) != 20 {
			t.Fatalf("items = %d 件、期待 20", len(got))
		}
		if asInt(next) != got[19] || got[19] != ids[5] {
			t.Errorf("nextBefore = %v（最後の id = %d）", next, got[19])
		}
	})
}

func TestV02_Paging(t *testing.T) {
	noPostRateLimit(t) // 45 件で続きを確かめる（投稿の速さの上限の話ではない）
	e := newTestEnv(t)
	s := e.signup(t, 1)
	ids := e.seedRecipes(t, s.access, 45, "古い")

	// 新しい順に並べ直した「あるべき id の並び」
	newestFirst := make([]int64, len(ids))
	for i, id := range ids {
		newestFirst[len(ids)-1-i] = id
	}

	p1, next1, _ := e.listPage(t, 0)
	if fmt.Sprint(p1) != fmt.Sprint(newestFirst[0:20]) {
		t.Fatalf("1 ページ目 = %v、期待 %v", p1, newestFirst[0:20])
	}
	if asInt(next1) != p1[19] {
		t.Fatalf("nextBefore = %v、期待 %d（その回の最後の id）", next1, p1[19])
	}

	// 1 ページ目を読んだあと、2 ページ目を読む前に、新しい投稿が 3 件入る
	newer := e.seedRecipes(t, s.access, 3, "途中で投稿")

	p2, next2, _ := e.listPage(t, asInt(next1))
	if fmt.Sprint(p2) != fmt.Sprint(newestFirst[20:40]) {
		t.Fatalf("2 ページ目 = %v、期待 %v（途中の投稿で重ならない・ずれない）", p2, newestFirst[20:40])
	}
	p3, next3, _ := e.listPage(t, asInt(next2))
	if fmt.Sprint(p3) != fmt.Sprint(newestFirst[40:45]) {
		t.Fatalf("3 ページ目 = %v、期待 %v", p3, newestFirst[40:45])
	}
	if next3 != nil {
		t.Errorf("最後のページの nextBefore = %v、期待 null", next3)
	}

	// 重なりも抜けもない
	seen := map[int64]int{}
	for _, p := range [][]int64{p1, p2, p3} {
		for _, id := range p {
			seen[id]++
		}
	}
	for _, id := range ids {
		if seen[id] != 1 {
			t.Errorf("id %d が %d 回出た（1 回のはず）", id, seen[id])
		}
	}
	for _, id := range newer {
		if seen[id] != 0 {
			t.Errorf("途中で投稿された id %d が続きのページに混ざった", id)
		}
	}
	// 途中の投稿は、最初から読み直せば先頭に出る
	fresh, _, _ := e.listPage(t, 0)
	sort.Slice(newer, func(i, j int) bool { return newer[i] > newer[j] })
	if fmt.Sprint(fresh[:3]) != fmt.Sprint(newer) {
		t.Errorf("読み直した先頭 = %v、期待 %v", fresh[:3], newer)
	}
	t.Run("before より小さい id だけが返る", func(t *testing.T) {
		got, _, _ := e.listPage(t, ids[2]) // 古い方から 3 番目の id
		if fmt.Sprint(got) != fmt.Sprint([]int64{ids[1], ids[0]}) {
			t.Errorf("before=%d の結果 = %v", ids[2], got)
		}
	})
}

func TestV03_ListItemShape(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	r1 := e.mustRecipe(t, a.access, withOver(validRecipe(), map[string]any{"title": "Aのレシピ", "ingredients": ingN(3)}))
	r2 := e.mustRecipe(t, b.access, withOver(validRecipe(), map[string]any{"title": "Bのレシピ", "ingredients": ingN(1)}))
	_, _, m := e.listPage(t, 0)
	items := m["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("items = %d 件", len(items))
	}
	first := items[0].(map[string]any) // 新しい順なので B
	second := items[1].(map[string]any)
	// childCount・isArrangement は 2-7 で足した欄（docs/api-design-arrange.md 9 節。どの並びでも入る）
	// favorites は 3-4 で足した欄（docs/api-design-stage3.md の 6 節。お気に入りの数）
	// photo は 3-5 で足した欄（docs/photo-design.md の 3 節。一覧のカードにも出す。写真がなければ null）
	wantKeys := []string{"id", "title", "authorDisplayName", "ingredientCount", "createdAt", "updatedAt", "childCount", "isArrangement", "kind", "photo", "favorites"}
	for _, it := range []map[string]any{first, second} {
		if len(it) != len(wantKeys) {
			t.Errorf("一覧の 1 件のキー = %v、期待 %v だけ（手順の全文は入れない）", it, wantKeys)
		}
		for _, k := range wantKeys {
			if _, ok := it[k]; !ok {
				t.Errorf("一覧の 1 件に %q がない", k)
			}
		}
		assertISOUTC(t, it["createdAt"], "createdAt")
	}
	if asInt(first["id"]) != asInt(r2["id"]) || first["title"] != "Bのレシピ" || first["authorDisplayName"] != "ユーザー2" || asInt(first["ingredientCount"]) != 1 {
		t.Errorf("1 件目 = %v", first)
	}
	if asInt(second["id"]) != asInt(r1["id"]) || second["title"] != "Aのレシピ" || second["authorDisplayName"] != "ユーザー1" || asInt(second["ingredientCount"]) != 3 {
		t.Errorf("2 件目 = %v", second)
	}
}

func TestV04_Detail(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	posted := e.mustRecipe(t, s.access, validRecipe())
	id := asInt(posted["id"])
	m := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", id), nil, ""), 200)
	r, _ := m["recipe"].(map[string]any)
	if r == nil {
		t.Fatalf("recipe がない: %v", m)
	}
	// arrange はアレンジ（第 2 段階）で足した欄（docs/api-design-arrange.md 4 節。中身は arrange_detail_test.go が確かめる）
	// photo は 3-5 で足した欄（docs/photo-design.md の 3 節。写真がなければ null）
	wantKeys := []string{"id", "title", "description", "ingredients", "steps", "cookingMinutes", "servings", "author", "createdAt", "updatedAt", "version", "arrange", "photo"}
	if len(r) != len(wantKeys) {
		t.Errorf("recipe のキー = %v、期待 %v", r, wantKeys)
	}
	for _, k := range wantKeys {
		if _, ok := r[k]; !ok {
			t.Errorf("recipe に %q がない", k)
		}
	}
	if asInt(r["id"]) != id || r["title"] != "肉じゃが" || r["description"] != "ほくほくの定番" {
		t.Errorf("基本の欄がちがう: %v", r)
	}
	if got := ingredientsOf(t, r); fmt.Sprint(got) != fmt.Sprint([][2]string{{"鶏もも肉", "300g"}, {"玉ねぎ", "1個"}}) {
		t.Errorf("ingredients = %v", got)
	}
	if got := stepsOf(t, r); fmt.Sprint(got) != fmt.Sprint([]string{"切る", "煮る"}) {
		t.Errorf("steps = %v", got)
	}
	if asInt(r["cookingMinutes"]) != 30 || asInt(r["servings"]) != 2 {
		t.Errorf("cookingMinutes / servings = %v / %v", r["cookingMinutes"], r["servings"])
	}
	author, _ := r["author"].(map[string]any)
	if len(author) != 3 || asInt(author["id"]) != s.id || author["username"] != s.username || author["displayName"] != "ユーザー1" {
		t.Errorf("author = %v（id・username・displayName の 3 つだけのはず）", author)
	}
	assertISOUTC(t, r["createdAt"], "createdAt")
}

func TestV05_BadIDsAre404(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.mustRecipe(t, s.access, validRecipe())
	for _, id := range []string{
		"99999",                // ない id
		"0",                    // 0
		"-1",                   // 負
		"abc",                  // 数字でない
		"1.5",                  // 小数
		"1e3",                  // 指数
		"1abc",                 // 数字のあとに字
		"99999999999999999999", // 桁あふれ
		"9223372036854775808",  // int64 を 1 つこえる
		"%E2%91%A0",            // 丸数字
		"%D9%A1",               // アラビア数字の 1
		"%20",                  // 空白
	} {
		t.Run(id, func(t *testing.T) {
			assertErr(t, e.call("GET", "/api/recipes/"+id, nil, ""), 404, "not_found")
		})
	}
}

func TestV06_ReadableWithoutLogin(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	r := e.mustRecipe(t, s.access, validRecipe())
	// 札なしで、一覧も詳細も 200
	okMap(t, e.call("GET", "/api/recipes", nil, ""), 200)
	okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", asInt(r["id"])), nil, ""), 200)
	// 投稿・自分の情報は、ログインが要る
	assertErr(t, e.postRecipe("", validRecipe(), ""), 401, "unauthorized")
	assertErr(t, e.me(""), 401, "unauthorized")
}

func TestV07_NoSecretsInResponses(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	r1 := e.mustRecipe(t, a.access, validRecipe())
	e.mustRecipe(t, b.access, validRecipe())
	bodies := map[string]string{
		"一覧": e.call("GET", "/api/recipes", nil, "").Body.String(),
		"詳細": e.call("GET", fmt.Sprintf("/api/recipes/%d", asInt(r1["id"])), nil, "").Body.String(),
		"投稿の返事": func() string {
			return e.postRecipe(a.access, validRecipe(), "").Body.String()
		}(),
	}
	// パスワード・ハッシュ・メールアドレス（自分のも他人のも）が一言も入っていない
	for where, body := range bodies {
		lower := strings.ToLower(body)
		for _, bad := range []string{"password", "hash", "$2a$", "$2b$", "email", "@", a.email, b.email, a.password} {
			if strings.Contains(lower, strings.ToLower(bad)) {
				t.Errorf("%s の返事に %q が入っている: %s", where, bad, body)
			}
		}
	}
}

func TestV08_BadBefore(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.mustRecipe(t, s.access, validRecipe())
	for _, v := range []string{"abc", "-1", "0", "1.5", "1a", "%20", "1e3"} {
		t.Run("before="+v, func(t *testing.T) {
			assertErr(t, e.call("GET", "/api/recipes?before="+v, nil, ""), 400, "invalid")
		})
	}
	t.Run("正しい before は 200", func(t *testing.T) {
		okMap(t, e.call("GET", "/api/recipes?before=1", nil, ""), 200)
	})
}
