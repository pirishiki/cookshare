package main

// 届いたことの索引 cooks_recipe_good_id（2026-11-22。最初のレビューの R2）。
// 決まりと測った数の本体は docs/api-design-stage3.md の 4 節「速さ（測った数）」。ここでは、索引が前の版の DB にも足され、
// 届いたことの 2 つの問い合わせが、その索引だけで（記録の表を読まずに）レシピごとの good を引くことを、計画（EXPLAIN QUERY PLAN）で確かめる。
// 本番は統計（ANALYZE）をとらないので、統計なしの計画を見る。

import (
	"path/filepath"
	"strings"
	"testing"
)

// 列の並び（recipe_id, result, id, user_id）。並びを変えると「番号の順に索引を読む」ができなくなる
func TestTips_ReceivedIndexColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ { // 前の版の DB に足され、2 回開いても同じ
		e := openTestEnvAt(t, path)
		rows, err := e.store.DB().Query("SELECT name FROM pragma_index_info('cooks_recipe_good_id') ORDER BY seqno")
		if err != nil {
			t.Fatal(err)
		}
		var cols []string
		for rows.Next() {
			var c string
			if err := rows.Scan(&c); err != nil {
				t.Fatal(err)
			}
			cols = append(cols, c)
		}
		rows.Close()
		if got := strings.Join(cols, ","); got != "recipe_id,result,id,user_id" {
			t.Errorf("%d 回目：索引 cooks_recipe_good_id の列 = %q、期待 recipe_id,result,id,user_id", round, got)
		}
		e.store.Close()
	}
}

// 計画：レシピごとの good を索引だけで引く（COVERING INDEX cooks_recipe_good_id）。記録の表を全部読まない（SCAN c・SCAN k がない）。
// 1 つのレシピの問い合わせは、レシピを番号の主キーで引く（recipes を全部読まない）
func TestTips_ReceivedQueryPlans(t *testing.T) {
	e := newCkEnv(t)
	plan := func(q string, args ...any) string {
		t.Helper()
		rows, err := e.store.DB().Query("EXPLAIN QUERY PLAN "+q, args...)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var lines []string
		for rows.Next() {
			var a, b, c int
			var d string
			if err := rows.Scan(&a, &b, &c, &d); err != nil {
				t.Fatal(err)
			}
			lines = append(lines, d)
		}
		return strings.Join(lines, " / ")
	}
	for name, p := range map[string]string{
		"全部":      plan(receivedAllQuery, 1, maxReceived),
		"1 つのレシピ": plan(receivedOneQuery, 1, maxReceived, 1),
	} {
		if !strings.Contains(p, "COVERING INDEX cooks_recipe_good_id") {
			t.Errorf("%s：レシピごとの good を索引 cooks_recipe_good_id だけで引いていない: %s", name, p)
		}
		for _, bad := range []string{"SCAN c", "SCAN k", "SCAN cooks"} {
			if strings.Contains(p, bad) {
				t.Errorf("%s：記録の表を全部読む計画（%s）: %s", name, bad, p)
			}
		}
		t.Logf("%s：%s", name, p)
	}
	if p := plan(receivedOneQuery, 1, maxReceived, 1); !strings.Contains(p, "SEARCH r USING INTEGER PRIMARY KEY") {
		t.Errorf("1 つのレシピ：レシピを番号の主キーで引いていない: %s", p)
	}
	if p := plan(receivedAllQuery, 1, maxReceived); !strings.Contains(p, "SEARCH r USING INDEX recipes_user_id") {
		t.Errorf("全部：自分のレシピを索引 recipes_user_id で引いていない: %s", p)
	}
}
