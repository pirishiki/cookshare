package main

// レシピの編集（PUT /api/recipes/{id}）の API テスト。場面 E1〜E15。
// 決まりは docs/api-design-minimum.md の 2 節・3.1 節・5 節と docs/scenarios-edit-delete.md の 3.1 節。

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// editSetup は、2 人のユーザーと、1 人目のレシピ（材料 3 行・手順 5 個、version 1）を用意する。
func editSetup(t *testing.T) (e *testEnv, a, b session, id int64) {
	t.Helper()
	e = newTestEnv(t)
	a = e.signup(t, 1)
	b = e.signup(t, 2)
	r := e.mustRecipe(t, a.access, withOver(validRecipe(), map[string]any{
		"ingredients": ingN(3), "steps": stepsN(5),
	}))
	return e, a, b, asInt(r["id"])
}

// ---------------------------------------------------------------------------
// E1: 全項目の書きかえ
// ---------------------------------------------------------------------------

func TestE01_Edit_ReplacesAllFields(t *testing.T) {
	e, a, _, id := editSetup(t)
	before := e.getRecipe(t, id)
	if asInt(before["version"]) != 1 {
		t.Fatalf("作ったときの version = %v、期待 1", before["version"])
	}
	if before["updatedAt"] != before["createdAt"] {
		t.Errorf("作ったときの updatedAt(%v) は createdAt(%v) と同じのはず", before["updatedAt"], before["createdAt"])
	}

	e.clock.Advance(time.Minute)
	// 並びが「五十音順・入れた順」のどちらでもないように、わざと逆順にする
	body := editBody(1, map[string]any{
		"title":          "カレー",
		"description":    "辛口",
		"ingredients":    []map[string]any{ing("ん", "1"), ing("あ", "2"), ing("カレー粉", "大さじ2")},
		"steps":          []string{"炒める", "煮込む", "混ぜる"},
		"cookingMinutes": 45,
		"servings":       4,
	})
	r := e.mustPut(t, a.access, id, body)

	if asInt(r["id"]) != id {
		t.Errorf("id = %v、期待 %d", r["id"], id)
	}
	if r["title"] != "カレー" || r["description"] != "辛口" {
		t.Errorf("title/description が新しくない: %v / %v", r["title"], r["description"])
	}
	if asInt(r["cookingMinutes"]) != 45 || asInt(r["servings"]) != 4 {
		t.Errorf("cookingMinutes/servings = %v / %v", r["cookingMinutes"], r["servings"])
	}
	if got := fmt.Sprint(ingredientsOf(t, r)); got != "[[ん 1] [あ 2] [カレー粉 大さじ2]]" {
		t.Errorf("材料 = %s（入れた順のはず）", got)
	}
	if got := fmt.Sprint(stepsOf(t, r)); got != "[炒める 煮込む 混ぜる]" {
		t.Errorf("手順 = %s", got)
	}
	if asInt(r["version"]) != 2 {
		t.Errorf("version = %v、期待 2", r["version"])
	}
	if r["createdAt"] != before["createdAt"] {
		t.Errorf("createdAt が変わった: %v → %v", before["createdAt"], r["createdAt"])
	}
	assertISOUTC(t, r["updatedAt"], "updatedAt")
	if want := e.clock.Now().UTC().Format(time.RFC3339); r["updatedAt"] != want {
		t.Errorf("updatedAt = %v、期待 %s（編集した「いま」）", r["updatedAt"], want)
	}
	if asInt(dig(r, "author", "id")) != a.id {
		t.Errorf("author.id が変わった: %v", dig(r, "author", "id"))
	}
	// 詳細を読み直しても同じ
	if got, want := fmt.Sprint(e.getRecipe(t, id)), fmt.Sprint(r); got != want {
		t.Errorf("編集の返事と、読み直した詳細がちがう:\n返事: %s\n詳細: %s", want, got)
	}
	// DB でも、材料・手順の並び（position）が新しい順
	if got := fmt.Sprint(e.strings1(t, "SELECT name FROM recipe_ingredients WHERE recipe_id = ? ORDER BY position", id)); got != "[ん あ カレー粉]" {
		t.Errorf("DB の材料の並び = %s", got)
	}
	if got := fmt.Sprint(e.strings1(t, "SELECT position FROM recipe_steps WHERE recipe_id = ? ORDER BY position", id)); got != "[0 1 2]" {
		t.Errorf("DB の手順の position = %s、期待 0 から順", got)
	}
	if v := e.versionOf(t, id); v != 2 {
		t.Errorf("DB の version = %d、期待 2", v)
	}

	// もう一度（version 2 を送る）編集すると 3 になる
	e.clock.Advance(time.Minute)
	r2 := e.mustPut(t, a.access, id, editBody(2, map[string]any{"title": "カレー 2 回目"}))
	if asInt(r2["version"]) != 3 || r2["title"] != "カレー 2 回目" {
		t.Errorf("2 回目の編集: version=%v title=%v", r2["version"], r2["title"])
	}
}

// Idempotency-Key は編集では使わない（あっても無視）。同じキーで 2 回編集しても、2 回とも通る。
func TestE01_Edit_IgnoresIdempotencyKey(t *testing.T) {
	e, a, _, id := editSetup(t)
	r1 := okMap(t, e.putRecipe(a.access, id, editBody(1, map[string]any{"title": "一回目"}), "Idempotency-Key", "same"), 200)
	if asInt(dig(r1, "recipe", "version")) != 2 {
		t.Fatalf("1 回目の version = %v", dig(r1, "recipe", "version"))
	}
	r2 := okMap(t, e.putRecipe(a.access, id, editBody(2, map[string]any{"title": "二回目"}), "Idempotency-Key", "same"), 200)
	if dig(r2, "recipe", "title") != "二回目" || asInt(dig(r2, "recipe", "version")) != 3 {
		t.Errorf("同じ Idempotency-Key の 2 回目の編集が無視された: %v", r2)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys"); n != 0 {
		t.Errorf("編集で idempotency_keys に %d 行できた", n)
	}
}

// ---------------------------------------------------------------------------
// E2: 材料・手順を減らす → 古い行は残らない
// ---------------------------------------------------------------------------

func TestE02_Edit_OldRowsAreGone(t *testing.T) {
	e, a, _, id := editSetup(t)
	other := asInt(e.mustRecipe(t, a.access, withOver(validRecipe(), map[string]any{"ingredients": ingN(4), "steps": stepsN(6)}))["id"])
	otherBefore := e.recipeState(t, other)

	if i, s := e.rowsOf(t, id); i != 3 || s != 5 {
		t.Fatalf("準備: 材料 %d 行・手順 %d 行（期待 3・5）", i, s)
	}
	r := e.mustPut(t, a.access, id, editBody(1, map[string]any{
		"ingredients": []map[string]any{ing("塩", "少々")}, "steps": []string{"焼く", "盛る"},
	}))
	if len(ingredientsOf(t, r)) != 1 || len(stepsOf(t, r)) != 2 {
		t.Errorf("返事の材料・手順の数が新しくない: %v", r)
	}
	if i, s := e.rowsOf(t, id); i != 1 || s != 2 {
		t.Errorf("DB の材料 %d 行・手順 %d 行、期待 1・2（古い行が残っている）", i, s)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients"); got != 1+4 {
		t.Errorf("recipe_ingredients 全体 = %d 行、期待 5", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipe_steps"); got != 2+6 {
		t.Errorf("recipe_steps 全体 = %d 行、期待 8", got)
	}
	if got := e.recipeState(t, other); got != otherBefore {
		t.Errorf("ほかのレシピが変わった:\n前: %s\n後: %s", otherBefore, got)
	}
	// 増やす方向でも、置きかわる
	e.mustPut(t, a.access, id, editBody(2, map[string]any{"ingredients": ingN(30), "steps": stepsN(20)}))
	if i, s := e.rowsOf(t, id); i != 30 || s != 20 {
		t.Errorf("増やしたあと DB の材料 %d 行・手順 %d 行、期待 30・20", i, s)
	}
}

// ---------------------------------------------------------------------------
// E3: 任意の欄を空にして送る
// ---------------------------------------------------------------------------

func TestE03_Edit_OptionalFieldsBecomeEmpty(t *testing.T) {
	cases := map[string]map[string]any{
		"欄ごと送らない":     {"description": omit{}, "cookingMinutes": omit{}, "servings": omit{}},
		"空の文字と null": {"description": "", "cookingMinutes": nil, "servings": nil},
		"空白だけの説明":     {"description": "  \n " + zwsp, "cookingMinutes": omit{}, "servings": omit{}},
	}
	for name, over := range cases {
		t.Run(name, func(t *testing.T) {
			e, a, _, id := editSetup(t) // 作ったときは 3 つとも入っている
			if e.getRecipe(t, id)["description"] == "" {
				t.Fatal("準備: 説明が入っていない")
			}
			r := e.mustPut(t, a.access, id, editBody(1, over))
			if r["description"] != "" {
				t.Errorf("description = %#v、期待 \"\"", r["description"])
			}
			if v, ok := r["cookingMinutes"]; !ok || v != nil {
				t.Errorf("cookingMinutes = %#v、期待 null（キーはある）", v)
			}
			if v, ok := r["servings"]; !ok || v != nil {
				t.Errorf("servings = %#v、期待 null（キーはある）", v)
			}
			got := e.getRecipe(t, id)
			if got["description"] != "" || got["cookingMinutes"] != nil || got["servings"] != nil {
				t.Errorf("読み直した詳細が空に戻っていない: %v", got)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// E4: 投稿と同じ入力のまちがい → 400、何も変わらない
// ---------------------------------------------------------------------------

func TestE04_Edit_InvalidInputChangesNothing(t *testing.T) {
	cases := []struct {
		name  string
		over  map[string]any
		field string
	}{
		{"空白だけのタイトル", map[string]any{"title": "  \t "}, "title"},
		{"見えない字だけのタイトル", map[string]any{"title": zwsp + wj + string(rune(0xFEFF))}, "title"},
		{"101 字のタイトル", map[string]any{"title": rep("あ", 101)}, "title"},
		{"制御文字のタイトル", map[string]any{"title": "a\x01b"}, "title"},
		{"向きを変える字のタイトル", map[string]any{"title": "a" + rlo + "b"}, "title"},
		{"1001 字の説明", map[string]any{"description": rep("あ", 1001)}, "description"},
		{"材料が 31 行", map[string]any{"ingredients": ingN(31)}, "ingredients"},
		{"材料が 0 行", map[string]any{"ingredients": []map[string]any{}}, "ingredients"},
		{"材料が全部空の行", map[string]any{"ingredients": []map[string]any{ing("", ""), ing(" ", "")}}, "ingredients"},
		{"名前が空で量だけある行", map[string]any{"ingredients": []map[string]any{ing("", "少々")}}, "ingredients"},
		{"手順が 21 個", map[string]any{"steps": stepsN(21)}, "steps"},
		{"手順が全部空", map[string]any{"steps": []string{"", "  "}}, "steps"},
		{"501 字の手順", map[string]any{"steps": []string{rep("あ", 501)}}, "steps"},
		{"調理時間が 0", map[string]any{"cookingMinutes": 0}, "cookingMinutes"},
		{"調理時間が 1441", map[string]any{"cookingMinutes": 1441}, "cookingMinutes"},
		{"人数分が 101", map[string]any{"servings": 101}, "servings"},
	}
	e, a, _, id := editSetup(t)
	before := e.recipeState(t, id)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e.clock.Advance(time.Minute) // 変わってしまうなら updated_at も変わるように
			a = e.loginSession(t, a)     // 進めた時間の合計が札の期限（15 分）をこえるので、取り直す
			assertFieldErr(t, e.putRecipe(a.access, id, editBody(1, c.over)), c.field, "")
			if got := e.recipeState(t, id); got != before {
				t.Errorf("400 なのに DB が変わった:\n前: %s\n後: %s", before, got)
			}
			if v := e.versionOf(t, id); v != 1 {
				t.Errorf("version = %d、期待 1（+1 されない）", v)
			}
		})
	}
	// 複数の欄が同時にまちがい → fields に全部入る
	fields := assertErr(t, e.putRecipe(a.access, id, editBody(1, map[string]any{"title": "", "steps": []string{}})), 400, "invalid")
	if fields["title"] == "" || fields["steps"] == "" {
		t.Errorf("fields に title と steps の両方が入るはず: %v", fields)
	}
	if got := e.recipeState(t, id); got != before {
		t.Errorf("400 なのに DB が変わった")
	}
}

// 投稿と同じ「前後を取る・空の行を取りのぞく」が編集でも効く（同じ部品を通っているか）
func TestE04_Edit_TrimsAndDropsEmptyRowsLikePosting(t *testing.T) {
	e, a, _, id := editSetup(t)
	r := e.mustPut(t, a.access, id, editBody(1, map[string]any{
		"title":       zwsp + " 新しい題 " + zwsp,
		"description": "\n  説明  \n",
		"ingredients": []map[string]any{ing(" 塩 ", " 少々 "), ing("", ""), ing(" ", "  ")},
		"steps":       []string{"焼く", "", "   ", "盛る"},
	}))
	if r["title"] != "新しい題" || r["description"] != "説明" {
		t.Errorf("前後が取られていない: title=%q description=%q", r["title"], r["description"])
	}
	if got := fmt.Sprint(ingredientsOf(t, r)); got != "[[塩 少々]]" {
		t.Errorf("材料 = %s", got)
	}
	if got := fmt.Sprint(stepsOf(t, r)); got != "[焼く 盛る]" {
		t.Errorf("手順 = %s", got)
	}
	if got := fmt.Sprint(e.strings1(t, "SELECT position FROM recipe_steps WHERE recipe_id = ? ORDER BY position", id)); got != "[0 1]" {
		t.Errorf("手順の position = %s、期待 取りのぞいたあとの順で 0 から", got)
	}
	// 絵文字・日本語・改行はそのまま残る
	r2 := e.mustPut(t, a.access, id, editBody(2, map[string]any{
		"title": "🍛カレー" + family + englandFlag, "steps": []string{"1 行目\n2 行目\t字下げ"},
	}))
	if r2["title"] != "🍛カレー"+family+englandFlag {
		t.Errorf("絵文字が壊れた: %q", r2["title"])
	}
	if got := stepsOf(t, r2); len(got) != 1 || got[0] != "1 行目\n2 行目\t字下げ" {
		t.Errorf("手順の途中の改行・タブが消えた: %q", got)
	}
}

// ---------------------------------------------------------------------------
// E5: 他人のレシピ → 403
// ---------------------------------------------------------------------------

func TestE05_Edit_OthersRecipeIs403(t *testing.T) {
	e, _, b, id := editSetup(t)
	before := e.recipeState(t, id)
	e.clock.Advance(time.Minute)
	assertErr(t, e.putRecipe(b.access, id, editBody(1, map[string]any{"title": "乗っ取り"})), 403, "forbidden")
	if got := e.recipeState(t, id); got != before {
		t.Errorf("403 なのに DB が変わった:\n前: %s\n後: %s", before, got)
	}
	// 古い version でも、他人は 409 でなく 403（本人かの確認が先）
	assertErr(t, e.putRecipe(b.access, id, editBody(99, nil)), 403, "forbidden")
	if got := e.recipeState(t, id); got != before {
		t.Errorf("403 なのに DB が変わった")
	}
}

// ---------------------------------------------------------------------------
// E6: 札なし／ログアウト済みの札 → 401
// ---------------------------------------------------------------------------

func TestE06_Edit_NoTokenOrLoggedOutIs401(t *testing.T) {
	e, a, _, id := editSetup(t)
	before := e.recipeState(t, id)
	assertErr(t, e.putRecipe("", id, editBody(1, nil)), 401, "unauthorized")
	assertErr(t, e.putRecipe("でたらめな札", id, editBody(1, nil)), 401, "unauthorized")

	// ログアウトしたあとは、同じ札でも 401
	assertStatus(t, e.logout(a.access, a.refresh), 204)
	assertErr(t, e.putRecipe(a.access, id, editBody(1, nil)), 401, "unauthorized")
	if got := e.recipeState(t, id); got != before {
		t.Errorf("401 なのに DB が変わった")
	}
}

// ---------------------------------------------------------------------------
// E7: ない id／削除済みの id → 404
// ---------------------------------------------------------------------------

func TestE07_Edit_MissingOrDeletedIs404(t *testing.T) {
	e, a, _, id := editSetup(t)
	assertErr(t, e.putRecipe(a.access, id+1000, editBody(1, nil)), 404, "not_found")
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
		t.Errorf("ない id への編集でレシピが %d 件になった", n)
	}
	e.mustDelete(t, a.access, id)
	assertErr(t, e.putRecipe(a.access, id, editBody(1, nil)), 404, "not_found")
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("削除済みの id への編集で、消したレシピが %d 件生き返った", n)
	}
	e.assertNoOrphans(t)
	if i, s := e.rowsOf(t, id); i != 0 || s != 0 {
		t.Errorf("削除済みの id の編集で、材料 %d 行・手順 %d 行ができた", i, s)
	}
}

// ---------------------------------------------------------------------------
// E8: version を送らない／整数でない → 400（fields.version）
// ---------------------------------------------------------------------------

func TestE08_Edit_BadVersionIs400(t *testing.T) {
	cases := []struct {
		name string
		over map[string]any
	}{
		{"送らない", map[string]any{"version": omit{}}},
		{"文字", map[string]any{"version": "1"}},
		{"小数", map[string]any{"version": 1.5}},
		{"0", map[string]any{"version": 0}},
		{"負の数", map[string]any{"version": -1}},
		{"null", map[string]any{"version": nil}},
		{"真偽", map[string]any{"version": true}},
		{"配列", map[string]any{"version": []int{1}}},
		{"オブジェクト", map[string]any{"version": map[string]any{"v": 1}}},
	}
	e, a, _, id := editSetup(t)
	before := e.recipeState(t, id)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e.clock.Advance(time.Minute)
			assertFieldErr(t, e.putRecipe(a.access, id, editBody(1, c.over)), "version", "")
			if got := e.recipeState(t, id); got != before {
				t.Errorf("400 なのに DB が変わった")
			}
		})
	}
}

// ---------------------------------------------------------------------------
// E9: 古い version → 409。最新の詳細が入り、何も変わらない
// ---------------------------------------------------------------------------

func TestE09_Edit_StaleVersionIs409(t *testing.T) {
	e, a, _, id := editSetup(t)
	// 別の画面（A）が先に編集した
	e.clock.Advance(time.Minute)
	e.mustPut(t, a.access, id, editBody(1, map[string]any{"title": "先に保存された題", "ingredients": ingN(2)}))
	before := e.recipeState(t, id)
	current := e.getRecipe(t, id)

	for _, stale := range []int{1, 3, 99} { // 古い version と、先の（未来の）version もちがえば 409
		t.Run(fmt.Sprintf("version=%d（いまは 2）", stale), func(t *testing.T) {
			e.clock.Advance(time.Minute)
			rec := e.putRecipe(a.access, id, editBody(stale, map[string]any{"title": "後から来た題", "ingredients": ingN(3), "steps": []string{"x"}}))
			r := assertConflict(t, rec)
			if got, want := fmt.Sprint(r), fmt.Sprint(current); got != want {
				t.Errorf("409 の recipe が、いまの詳細とちがう:\n409: %s\n詳細: %s", got, want)
			}
			if r["title"] != "先に保存された題" || asInt(r["version"]) != 2 {
				t.Errorf("409 の recipe = title %v・version %v、期待 先に保存された題・2", r["title"], r["version"])
			}
			if got := e.recipeState(t, id); got != before {
				t.Errorf("409 なのに DB が変わった（version も +1 されない）:\n前: %s\n後: %s", before, got)
			}
			if v := e.versionOf(t, id); v != 2 {
				t.Errorf("version = %d、期待 2", v)
			}
		})
	}

	// 409 のあと、いまの version(2) を読み直して送れば通る
	r := e.mustPut(t, a.access, id, editBody(2, map[string]any{"title": "読み直して保存"}))
	if asInt(r["version"]) != 3 {
		t.Errorf("version = %v、期待 3", r["version"])
	}
}

// 登録の 409 には recipe は入らない（編集の 409 だけ）
func TestE09_RegisterConflictHasNoRecipe(t *testing.T) {
	e := newTestEnv(t)
	e.signup(t, 1)
	rec := e.register(defaultReg(1))
	fields := assertErr(t, rec, 409, "conflict") // assertErr は決まりにないキー（recipe など）があると失敗にする
	if len(fields) == 0 {
		t.Errorf("登録の 409 に fields がない")
	}
	if strings.Contains(rec.Body.String(), `"recipe"`) {
		t.Errorf("登録の 409 に recipe が入っている: %s", rec.Body.String())
	}
}

// ---------------------------------------------------------------------------
// E10: 同じ version の編集を同時に送る → 200 が 1 つ、409 が 1 つ
// ---------------------------------------------------------------------------

func TestE10_Edit_ConcurrentSameVersion(t *testing.T) {
	t.Run("2 本同時（5 回くりかえす）", func(t *testing.T) {
		e, a, _, _ := editSetup(t)
		for round := 0; round < 5; round++ {
			id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
			bodies := []map[string]any{
				editBody(1, map[string]any{"title": "A の編集", "ingredients": ingN(1), "steps": stepsN(1)}),
				editBody(1, map[string]any{"title": "B の編集", "ingredients": ingN(3), "steps": stepsN(3)}),
			}
			recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder { return e.putRecipe(a.access, id, bodies[i]) })
			win := -1
			for i, rec := range recs {
				switch rec.Code {
				case 200:
					if win >= 0 {
						t.Fatalf("round %d: 200 が 2 つある（後の人が前の編集を消した）", round)
					}
					win = i
				case 409:
				default:
					t.Fatalf("round %d: 状態番号 %d（200 か 409 のはず）本文: %s", round, rec.Code, rec.Body.String())
				}
			}
			if win < 0 {
				t.Fatalf("round %d: 200 が 1 つもない", round)
			}
			lose := 1 - win
			loser := assertConflict(t, recs[lose])
			wantTitle := bodies[win]["title"]
			if loser["title"] != wantTitle || asInt(loser["version"]) != 2 {
				t.Errorf("round %d: 409 の recipe = %v・version %v、期待 勝った人の内容（%v・2）", round, loser["title"], loser["version"], wantTitle)
			}
			got := e.getRecipe(t, id)
			if got["title"] != wantTitle || asInt(got["version"]) != 2 {
				t.Errorf("round %d: 最終の title=%v version=%v、期待 %v・2", round, got["title"], got["version"], wantTitle)
			}
			wantRows := len(bodies[win]["steps"].([]string))
			if i, s := e.rowsOf(t, id); i != wantRows || s != wantRows {
				t.Errorf("round %d: 材料 %d 行・手順 %d 行、期待 %d・%d（勝った人の内容だけ）", round, i, s, wantRows, wantRows)
			}
		}
		e.assertNoOrphans(t)
	})
	t.Run("10 本同時", func(t *testing.T) {
		e, a, _, id := editSetup(t)
		recs := runConcurrent(10, func(i int) *httptest.ResponseRecorder {
			return e.putRecipe(a.access, id, editBody(1, map[string]any{"title": fmt.Sprintf("編集%d", i)}))
		})
		c := statusCount(recs)
		if c[200] != 1 || c[409] != 9 {
			t.Errorf("状態番号の数 = %v、期待 200 が 1・409 が 9", c)
		}
		if v := e.versionOf(t, id); v != 2 {
			t.Errorf("version = %d、期待 2（成功は 1 回だけ）", v)
		}
	})
}

// ---------------------------------------------------------------------------
// E11: id・author・createdAt・parent_recipe_id・base_snapshot は編集で変わらない
// ---------------------------------------------------------------------------

func TestE11_Edit_ImmutableFieldsIgnored(t *testing.T) {
	e, a, b, id := editSetup(t)
	parent := asInt(e.mustRecipe(t, b.access, validRecipe())["id"])
	// アレンジの列（第 2 段階）。まだなければテストの中で足して、DB に直接値を入れる
	e.ensureColumn(t, "recipes", "parent_recipe_id", "INTEGER")
	e.ensureColumn(t, "recipes", "base_snapshot", "TEXT")
	e.exec(t, "UPDATE recipes SET parent_recipe_id = ?, base_snapshot = ? WHERE id = ?", parent, "元の材料と手順", id)

	const fixed = "SELECT id, user_id, created_at, parent_recipe_id, base_snapshot FROM recipes WHERE id = ?"
	before := e.dump(t, fixed, id)
	beforeDetail := e.getRecipe(t, id)
	recipes := e.count(t, "SELECT COUNT(*) FROM recipes")

	e.clock.Advance(time.Hour)
	a = e.loginSession(t, a) // 札の期限（15 分）をこえたので、取り直す
	body := editBody(1, map[string]any{
		"title":            "ほかの欄を送っても",
		"id":               parent + 1000,
		"author":           map[string]any{"id": b.id, "username": "x", "displayName": "他人"},
		"createdAt":        "2000-01-01T00:00:00Z",
		"updatedAt":        "2000-01-01T00:00:00Z",
		"userId":           b.id,
		"user_id":          b.id,
		"parentRecipeId":   999,
		"parent_recipe_id": 999,
		"baseSnapshot":     "書きかえ",
		"base_snapshot":    "書きかえ",
	})
	r := e.mustPut(t, a.access, id, body)

	if asInt(r["id"]) != id {
		t.Errorf("id が変わった: %v", r["id"])
	}
	if asInt(dig(r, "author", "id")) != a.id || dig(r, "author", "displayName") != beforeDetail["author"].(map[string]any)["displayName"] {
		t.Errorf("author が変わった: %v", r["author"])
	}
	if r["createdAt"] != beforeDetail["createdAt"] {
		t.Errorf("createdAt が変わった: %v → %v", beforeDetail["createdAt"], r["createdAt"])
	}
	if want := e.clock.Now().UTC().Format(time.RFC3339); r["updatedAt"] != want {
		t.Errorf("updatedAt = %v、期待 %s（送られた値でなく「いま」）", r["updatedAt"], want)
	}
	if got := e.dump(t, fixed, id); got != before {
		t.Errorf("編集で変えてはいけない列が変わった:\n前: %s\n後: %s", before, got)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != recipes {
		t.Errorf("レシピが %d 件 → %d 件になった（送られた id で別のレシピができた）", recipes, n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", parent+1000); n != 0 {
		t.Errorf("送られた id のレシピができた")
	}
}

// ---------------------------------------------------------------------------
// E12: 保存の途中で失敗 → 500、元の内容がそのまま残る
// ---------------------------------------------------------------------------

func TestE12_Edit_FailureInTheMiddleKeepsEverything(t *testing.T) {
	cases := []struct{ event, table string }{
		{"INSERT", "recipe_ingredients"}, // 新しい材料の追加で失敗（古い材料を消したあと）
		{"INSERT", "recipe_steps"},       // 新しい手順の追加で失敗（材料を入れ終えたあと）
		{"DELETE", "recipe_ingredients"}, // 古い材料を消す途中で失敗
		{"DELETE", "recipe_steps"},       // 古い手順を消す途中で失敗
		{"UPDATE", "recipes"},            // レシピ本体の更新で失敗
	}
	for _, c := range cases {
		t.Run(c.event+" "+c.table, func(t *testing.T) {
			e, a, _, id := editSetup(t)
			before := e.recipeState(t, id)
			beforeDetail := fmt.Sprint(e.getRecipe(t, id))
			remove := e.failOn(t, c.event, c.table)

			e.clock.Advance(time.Minute)
			assertErr(t, e.putRecipe(a.access, id, editBody(1, map[string]any{
				"title": "失敗するはずの編集", "ingredients": ingN(2), "steps": stepsN(2),
			})), 500, "server_error")

			if got := e.recipeState(t, id); got != before {
				t.Errorf("失敗したのに DB が変わった（材料だけ消えた・一部だけ入った）:\n前: %s\n後: %s", before, got)
			}
			if i, s := e.rowsOf(t, id); i != 3 || s != 5 {
				t.Errorf("材料 %d 行・手順 %d 行、期待 3・5（元のまま）", i, s)
			}
			if got := fmt.Sprint(e.getRecipe(t, id)); got != beforeDetail {
				t.Errorf("詳細が変わった:\n前: %s\n後: %s", beforeDetail, got)
			}

			// 失敗で version を使い切っていない：細工を外せば、同じ version(1) で通る
			remove()
			r := e.mustPut(t, a.access, id, editBody(1, map[string]any{"title": "直った"}))
			if asInt(r["version"]) != 2 {
				t.Errorf("やり直しの version = %v、期待 2", r["version"])
			}
		})
	}
}

// ---------------------------------------------------------------------------
// E13: 編集と削除を同時に送る
// ---------------------------------------------------------------------------

func TestE13_Edit_ConcurrentWithDelete(t *testing.T) {
	noPostRateLimit(t) // 40 回作って消す（投稿の速さの上限の話ではない）
	e := newTestEnv(t)
	a := e.signup(t, 1)
	for round := 0; round < 40; round++ {
		id := asInt(e.mustRecipe(t, a.access, withOver(validRecipe(), map[string]any{"ingredients": ingN(3), "steps": stepsN(3)}))["id"])
		recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
			if i == 0 {
				return e.putRecipe(a.access, id, editBody(1, map[string]any{"title": "編集", "ingredients": ingN(7), "steps": stepsN(6)}))
			}
			return e.deleteRecipe(a.access, id)
		})
		edit, del := recs[0], recs[1]
		// version は読んだとおり（1）なので、衝突の 409 にはならない。200 か 404 だけ
		if edit.Code != 200 && edit.Code != 404 {
			t.Fatalf("round %d: 編集の状態番号 %d（200・404 のどちらか）本文: %s", round, edit.Code, edit.Body.String())
		}
		if del.Code != 204 && del.Code != 404 {
			t.Fatalf("round %d: 削除の状態番号 %d（204 か 404）本文: %s", round, del.Code, del.Body.String())
		}
		// 自分のレシピを自分が消しているので、削除は必ず通る（編集が先でも後でも）
		if del.Code != 204 {
			t.Errorf("round %d: 削除が 204 でない: %d", round, del.Code)
		}
		if del.Code == 204 {
			// 消えたレシピが生き返らない・材料や手順だけ残らない
			if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", id); n != 0 {
				t.Errorf("round %d: 削除が 204 なのにレシピが残っている（編集 %d）", round, edit.Code)
			}
			if i, s := e.rowsOf(t, id); i != 0 || s != 0 {
				t.Errorf("round %d: レシピが消えたのに材料 %d 行・手順 %d 行だけ残った（編集 %d）", round, i, s, edit.Code)
			}
			assertErr(t, e.call("GET", rid(id), nil, ""), 404, "not_found")
		}
	}
	e.assertNoOrphans(t)
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("全部消したのに recipes が %d 件ある", n)
	}
}

// ---------------------------------------------------------------------------
// E14: 本文の形（壊れた JSON・64KB 超え・Content-Type ちがい）
// ---------------------------------------------------------------------------

func TestE14_Edit_BadBodyShape(t *testing.T) {
	e, a, _, id := editSetup(t)
	before := e.recipeState(t, id)
	check := func(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		assertErr(t, rec, status, code)
		if got := e.recipeState(t, id); got != before {
			t.Errorf("%d なのに DB が変わった", status)
		}
	}
	t.Run("壊れた JSON", func(t *testing.T) {
		rec := e.putRecipe(a.access, id, `{"title":`)
		check(t, rec, 400, "invalid")
		if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
			t.Errorf("detail = %v、期待 %q", d, msgReadFail)
		}
	})
	t.Run("64KB を超える本文", func(t *testing.T) {
		rec := e.putRecipe(a.access, id, `{"version":1,"title":"`+rep("x", 70000)+`"}`)
		check(t, rec, 400, "invalid")
		if d := decodeMap(t, rec)["detail"]; d != msgReadFail {
			t.Errorf("detail = %v、期待 %q", d, msgReadFail)
		}
	})
	t.Run("JSON でないオブジェクト（配列・null・空の本文）", func(t *testing.T) {
		for _, body := range []string{`[1,2]`, `null`, ``} {
			check(t, e.putRecipe(a.access, id, body), 400, "invalid")
		}
	})
	t.Run("型のちがう欄", func(t *testing.T) {
		check(t, e.putRecipe(a.access, id, `{"version":1,"title":123,"ingredients":"x"}`), 400, "invalid")
	})
	t.Run("Content-Type が JSON でない", func(t *testing.T) {
		for _, ct := range []string{"text/plain", "application/x-www-form-urlencoded", "multipart/form-data"} {
			check(t, e.putRecipe(a.access, id, editBody(1, nil), "Content-Type", ct), 415, "unsupported_media_type")
		}
	})
}

// ---------------------------------------------------------------------------
// 確認の順番：401 → 404 → 403 → 400/415 → 409
// ---------------------------------------------------------------------------

func TestEditCheckOrder(t *testing.T) {
	e, a, b, id := editSetup(t)
	e.clock.Advance(time.Minute)
	e.mustPut(t, a.access, id, editBody(1, map[string]any{"title": "version を 2 にする"})) // いまは version 2
	before := e.recipeState(t, id)
	missing := id + 1000
	broken := `{"title":`

	t.Run("札なしは、ない id でも・他人のレシピでも・壊れた本文でも 401", func(t *testing.T) {
		assertErr(t, e.putRecipe("", missing, editBody(1, nil)), 401, "unauthorized")
		assertErr(t, e.putRecipe("", id, broken), 401, "unauthorized")
		assertErr(t, e.putRecipe("", id, editBody(1, nil), "Content-Type", "text/plain"), 401, "unauthorized")
	})
	t.Run("ない id は、壊れた本文でも・version がなくても 404", func(t *testing.T) {
		assertErr(t, e.putRecipe(a.access, missing, broken), 404, "not_found")
		assertErr(t, e.putRecipe(a.access, missing, editBody(1, map[string]any{"title": "", "version": omit{}})), 404, "not_found")
		assertErr(t, e.putRecipe(a.access, missing, editBody(1, nil), "Content-Type", "text/plain"), 404, "not_found")
	})
	t.Run("他人のレシピは、壊れた本文・入力のまちがい・version なし・Content-Type ちがい・古い version でも 403", func(t *testing.T) {
		assertErr(t, e.putRecipe(b.access, id, broken), 403, "forbidden")
		assertErr(t, e.putRecipe(b.access, id, rep("x", 70000)), 403, "forbidden")
		assertErr(t, e.putRecipe(b.access, id, editBody(1, map[string]any{"title": ""})), 403, "forbidden")
		assertErr(t, e.putRecipe(b.access, id, editBody(1, map[string]any{"version": omit{}})), 403, "forbidden")
		assertErr(t, e.putRecipe(b.access, id, editBody(1, nil), "Content-Type", "text/plain"), 403, "forbidden")
		assertErr(t, e.putRecipe(b.access, id, editBody(1, nil)), 403, "forbidden")
	})
	t.Run("自分のレシピで、本文がだめ＋古い version は 400／415（409 より先）", func(t *testing.T) {
		assertErr(t, e.putRecipe(a.access, id, broken), 400, "invalid")
		assertFieldErr(t, e.putRecipe(a.access, id, editBody(1, map[string]any{"title": ""})), "title", "")
		assertFieldErr(t, e.putRecipe(a.access, id, editBody(1, map[string]any{"steps": []string{}})), "steps", "")
		assertErr(t, e.putRecipe(a.access, id, editBody(1, nil), "Content-Type", "text/plain"), 415, "unsupported_media_type")
	})
	t.Run("本文が正しくて version だけ古いときに 409", func(t *testing.T) {
		assertConflict(t, e.putRecipe(a.access, id, editBody(1, nil)))
	})
	if got := e.recipeState(t, id); got != before {
		t.Errorf("確認の途中で失敗しただけなのに DB が変わった")
	}
}

// ---------------------------------------------------------------------------
// E15: 編集のあとの一覧と詳細
// ---------------------------------------------------------------------------

func TestE15_Edit_ShownInListAndDetail(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.seedRecipes(t, a.access, 3, "元の題") // 古い順 ids[0] < ids[1] < ids[2]、1 秒ずつずらして作る
	oldest := ids[0]
	createdAt := e.getRecipe(t, oldest)["createdAt"]

	e.clock.Advance(time.Hour)
	a = e.loginSession(t, a) // 札の期限（15 分）をこえたので、取り直す
	e.mustPut(t, a.access, oldest, editBody(1, map[string]any{
		"title": "編集した題", "ingredients": ingN(5), "steps": stepsN(2),
	}))

	// 作成順：並びは変わらない（新しい順）。編集したレシピの題と材料の数は新しい
	items, _, _ := e.listItems(t, "")
	if got := itemIDs(items); fmt.Sprint(got) != fmt.Sprint([]int64{ids[2], ids[1], ids[0]}) {
		t.Errorf("作成順の並び = %v、期待 %v（編集で動かない）", got, []int64{ids[2], ids[1], ids[0]})
	}
	last := items[2]
	if last["title"] != "編集した題" || asInt(last["ingredientCount"]) != 5 {
		t.Errorf("一覧の title/ingredientCount = %v / %v、期待 編集した題・5", last["title"], last["ingredientCount"])
	}
	if last["createdAt"] != createdAt {
		t.Errorf("一覧の createdAt が変わった: %v → %v", createdAt, last["createdAt"])
	}
	if want := e.clock.Now().UTC().Format(time.RFC3339); last["updatedAt"] != want {
		t.Errorf("一覧の updatedAt = %v、期待 %s", last["updatedAt"], want)
	}
	// 更新順：編集したレシピが先頭に上がる
	upd, _, _ := e.listItems(t, "sort=updated")
	if got := itemIDs(upd); fmt.Sprint(got) != fmt.Sprint([]int64{oldest, ids[2], ids[1]}) {
		t.Errorf("更新順の並び = %v、期待 %v", got, []int64{oldest, ids[2], ids[1]})
	}
	// 詳細
	d := e.getRecipe(t, oldest)
	if d["title"] != "編集した題" || len(ingredientsOf(t, d)) != 5 || len(stepsOf(t, d)) != 2 || asInt(d["version"]) != 2 {
		t.Errorf("詳細が新しくない: %v", d)
	}
}

// E8（生の文字）：Go の map を通すと 1.0 が 1 になってしまうので、version の部分を JSON の文字のまま差しこむ
func TestE08_Edit_BadVersionRawJSONIs400(t *testing.T) {
	e, a, _, id := editSetup(t)
	before := e.recipeState(t, id)
	// version 以外の欄は正しい本文。末尾の } を外して、version を生の文字で足す
	base, err := json.Marshal(withOver(validRecipe(), nil))
	if err != nil {
		t.Fatal(err)
	}
	prefix := strings.TrimSuffix(string(base), "}")
	for _, raw := range []string{
		`1.0`, `1e0`, `1E0`, `99999999999999999999`, `"1"`, `null`, `0`, `-1`, `true`, `false`, `1.5`, `[1]`, `{}`,
	} {
		t.Run(raw, func(t *testing.T) {
			// 時計は進めない（札の期限が切れて 401 になるのを避ける）
			body := prefix + `,"version":` + raw + `}`
			assertFieldErr(t, e.putRecipe(a.access, id, body), "version", "")
			if got := e.recipeState(t, id); got != before {
				t.Errorf("400 なのに DB が変わった")
			}
		})
	}
}
