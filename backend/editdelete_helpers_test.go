package main

// レシピの編集（E）・削除（D）・並びかえ（S）のテストが共通で使う道具。
// 決まりは docs/api-design-minimum.md の 2 節・3 節・3.1 節・5 節と docs/scenarios-edit-delete.md。
// 本番のコードは使わず、HTTP 越し（NewHandler）と store.DB() の SQL だけで確かめる。

import (
	"fmt"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// 要求の送り方
// ---------------------------------------------------------------------------

func rid(id int64) string { return "/api/recipes/" + strconv.FormatInt(id, 10) }

// putRecipe は、レシピの編集（PUT）を送る。
func (e *testEnv) putRecipe(token string, id int64, body any, hdr ...string) *httptest.ResponseRecorder {
	return e.call("PUT", rid(id), body, token, hdr...)
}

// deleteRecipe は、レシピの削除（DELETE）を送る。
func (e *testEnv) deleteRecipe(token string, id int64) *httptest.ResponseRecorder {
	return e.call("DELETE", rid(id), nil, token)
}

// editBody は「正しい編集の入力」。validRecipe に version を足し、over で一部を差しかえる（omit{} で欄ごと消す）。
// version に omit{} は渡さず、欄を送らない場面は over の "version": omit{} で作る。
func editBody(version any, over map[string]any) map[string]any {
	base := validRecipe()
	base["version"] = version
	return withOver(base, over)
}

// mustPut は、編集が 200 で通ることを確かめて、recipe の中身を返す。
func (e *testEnv) mustPut(t *testing.T, token string, id int64, body any) map[string]any {
	t.Helper()
	m := okMap(t, e.putRecipe(token, id, body), 200)
	r, ok := m["recipe"].(map[string]any)
	if !ok {
		t.Fatalf("返事に recipe がない: %v", m)
	}
	return r
}

// mustDelete は、削除が 204（中身なし）で通ることを確かめる。
func (e *testEnv) mustDelete(t *testing.T, token string, id int64) {
	t.Helper()
	rec := e.deleteRecipe(token, id)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 なのに本文がある: %s", rec.Body.String())
	}
}

// getRecipe は、詳細を読んで recipe の中身を返す（200 でなければテストを止める）。
func (e *testEnv) getRecipe(t *testing.T, id int64) map[string]any {
	t.Helper()
	m := okMap(t, e.call("GET", rid(id), nil, ""), 200)
	r, ok := m["recipe"].(map[string]any)
	if !ok {
		t.Fatalf("詳細の返事に recipe がない: %v", m)
	}
	return r
}

// listRaw は、一覧を読む。query は "sort=updated&before=..." のような ? のあとの文字。
func (e *testEnv) listRaw(query string) *httptest.ResponseRecorder {
	target := "/api/recipes"
	if query != "" {
		target += "?" + query
	}
	return e.call("GET", target, nil, "")
}

// listItems は、一覧が 200 であることを確かめて、items（そのまま）と nextBefore を返す。
func (e *testEnv) listItems(t *testing.T, query string) (items []map[string]any, next any, m map[string]any) {
	t.Helper()
	m = okMap(t, e.listRaw(query), 200)
	arr, ok := m["items"].([]any)
	if !ok {
		t.Fatalf("items が配列でない: %v", m["items"])
	}
	if _, has := m["nextBefore"]; !has {
		t.Fatalf("nextBefore のキーがない（null でも入れる）: %v", m)
	}
	for _, a := range arr {
		o, _ := a.(map[string]any)
		items = append(items, o)
	}
	return items, m["nextBefore"], m
}

func itemIDs(items []map[string]any) []int64 {
	out := make([]int64, 0, len(items))
	for _, it := range items {
		out = append(out, asInt(it["id"]))
	}
	return out
}

// beforeParam は、返ってきた nextBefore を、次の ?before= にそのまま使える文字にする。
func beforeParam(t *testing.T, next any) string {
	t.Helper()
	switch v := next.(type) {
	case float64:
		return strconv.FormatInt(int64(v), 10)
	case string:
		return v
	}
	t.Fatalf("nextBefore の型が数でも文字でもない: %#v", next)
	return ""
}

// ---------------------------------------------------------------------------
// DB を調べる
// ---------------------------------------------------------------------------

// dump は、問い合わせの結果を全行・全列、1 つの文字にして返す（「何も変わっていない」の比べ用）。
func (e *testEnv) dump(t *testing.T, query string, args ...any) string {
	t.Helper()
	rows, err := e.store.DB().Query(query, args...)
	if err != nil {
		t.Fatalf("DB の取得に失敗: %v（%s）", err, query)
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		t.Fatalf("列の取得に失敗: %v", err)
	}
	var sb strings.Builder
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatalf("行の読み取りに失敗: %v", err)
		}
		for i, c := range cols {
			v := vals[i]
			if b, ok := v.([]byte); ok {
				v = string(b)
			}
			fmt.Fprintf(&sb, "%s=%v|", c, v)
		}
		sb.WriteString("\n")
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("行の読み取りに失敗: %v", err)
	}
	return sb.String()
}

// recipeState は、1 つのレシピの DB の状態（レシピの行・材料の行・手順の行を全列）を文字にする。
func (e *testEnv) recipeState(t *testing.T, id int64) string {
	t.Helper()
	return e.dump(t, "SELECT * FROM recipes WHERE id = ?", id) +
		e.dump(t, "SELECT * FROM recipe_ingredients WHERE recipe_id = ? ORDER BY position, id", id) +
		e.dump(t, "SELECT * FROM recipe_steps WHERE recipe_id = ? ORDER BY position, id", id)
}

// strings1 は、1 列の問い合わせを文字の並びで返す。
func (e *testEnv) strings1(t *testing.T, query string, args ...any) []string {
	t.Helper()
	rows, err := e.store.DB().Query(query, args...)
	if err != nil {
		t.Fatalf("DB の取得に失敗: %v（%s）", err, query)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatalf("行の読み取りに失敗: %v", err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("行の読み取りに失敗: %v", err)
	}
	return out
}

func (e *testEnv) versionOf(t *testing.T, id int64) int {
	t.Helper()
	return e.count(t, "SELECT version FROM recipes WHERE id = ?", id)
}

// rowsOf は、1 つのレシピの材料の行数と手順の行数を返す。
func (e *testEnv) rowsOf(t *testing.T, id int64) (ingredients, steps int) {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id = ?", id),
		e.count(t, "SELECT COUNT(*) FROM recipe_steps WHERE recipe_id = ?", id)
}

// assertNoOrphans は、レシピがないのに残っている材料・手順の行が 0 であることを確かめる。
func (e *testEnv) assertNoOrphans(t *testing.T) {
	t.Helper()
	if n := e.count(t, "SELECT COUNT(*) FROM recipe_ingredients WHERE recipe_id NOT IN (SELECT id FROM recipes)"); n != 0 {
		t.Errorf("レシピがないのに材料の行が %d 行残っている", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipe_steps WHERE recipe_id NOT IN (SELECT id FROM recipes)"); n != 0 {
		t.Errorf("レシピがないのに手順の行が %d 行残っている", n)
	}
}

// hasColumn は、表に列があるか。
func (e *testEnv) hasColumn(t *testing.T, table, col string) bool {
	t.Helper()
	rows, err := e.store.DB().Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		t.Fatalf("PRAGMA table_info: %v", err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var dflt any
		if err := rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk); err != nil {
			t.Fatalf("PRAGMA の読み取り: %v", err)
		}
		if name == col {
			return true
		}
	}
	return false
}

// ensureColumn は、列がなければ足す（アレンジの列 parent_recipe_id・base_snapshot は第 2 段階で入る。
// 入っていてもいなくても、「編集・削除で変わらない」を確かめられるようにする）。
func (e *testEnv) ensureColumn(t *testing.T, table, col, typ string) {
	t.Helper()
	if !e.hasColumn(t, table, col) {
		e.exec(t, "ALTER TABLE "+table+" ADD COLUMN "+col+" "+typ)
	}
}

// failOn は、DB のトリガーで「この操作が起きたらエラーにする」を作る（途中で失敗させる細工）。
// event は "INSERT"・"UPDATE"・"DELETE"。返り値の関数でトリガーを外す。
func (e *testEnv) failOn(t *testing.T, event, table string) (remove func()) {
	t.Helper()
	name := "fail_" + strings.ToLower(event) + "_" + table
	e.exec(t, "CREATE TRIGGER "+name+" BEFORE "+event+" ON "+table+" BEGIN SELECT RAISE(ABORT, 'テストが入れた失敗'); END")
	return func() { e.exec(t, "DROP TRIGGER "+name) }
}

// ---------------------------------------------------------------------------
// 返事の確かめ
// ---------------------------------------------------------------------------

const msgConflictHead = "ほかの画面で先に変更されました"

// assertConflict は、編集の 409 の形（code=conflict・detail・いまの詳細 recipe）を確かめて、recipe を返す。
func assertConflict(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	assertStatus(t, rec, 409)
	assertJSONHeader(t, rec)
	m := decodeMap(t, rec)
	for k := range m {
		if k != "code" && k != "detail" && k != "recipe" {
			t.Errorf("409 の返事に決まりにないキー %q がある: %s", k, rec.Body.String())
		}
	}
	if m["code"] != "conflict" {
		t.Errorf("code = %v、期待 conflict", m["code"])
	}
	if d, _ := m["detail"].(string); !strings.Contains(d, msgConflictHead) {
		t.Errorf("detail = %q、「%s」で始まる文のはず", d, msgConflictHead)
	}
	r, ok := m["recipe"].(map[string]any)
	if !ok {
		t.Fatalf("409 の返事に recipe（いまの詳細）がない: %s", rec.Body.String())
	}
	return r
}

// statusCount は、返事の状態番号ごとの数を返す。
func statusCount(recs []*httptest.ResponseRecorder) map[int]int {
	out := map[int]int{}
	for _, r := range recs {
		out[r.Code]++
	}
	return out
}
