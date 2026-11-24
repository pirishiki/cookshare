package main

// 第 3 段階 3-1 の表（cooks・cook_keys・tips・write_log）の移行の落ちるテスト。場面は docs/scenarios-stage3.md の GL8。
// 「前の形」の DB の作り方は、editdelete_migrate_test.go の makeOldDB と、arrange_migrate_test.go の使い方に合わせる。

import (
	"database/sql"
	"path/filepath"
	"testing"
)

var cookTables = []string{"cooks", "cook_keys", "tips", "write_log"}

// GL8：前の形の DB（第 3 段階の表がない）を開くと、4 つの表と索引が足され、既存のレシピは残る。2 回開いても同じ
func TestCooks_GL8_OldDatabaseGetsTables(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ {
		e := openTestEnvAt(t, path)
		for _, tb := range cookTables {
			if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", tb); n != 1 {
				t.Errorf("%d 回目：表 %s が %d 個、期待 1", round, tb, n)
			}
		}
		for _, ix := range []string{"cooks_recipe_result", "cooks_user_recipe", "cooks_user_fail_id", "write_log_user_kind_created"} {
			if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?", ix); n != 1 {
				t.Errorf("%d 回目：索引 %s が %d 個、期待 1", round, ix, n)
			}
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
			t.Errorf("%d 回目：既存のレシピが %d 件、期待 1", round, n)
		}
		e.store.Close()
	}
}

// GL8：移行の途中で失敗させる。cooks など 4 つの表は 1 つも残らない（前の形のまま）
func TestCooks_GL8_FailureRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	// cooks を作ったあとの索引 cooks_recipe_result を作る段階で、同じ名前の表があるので失敗する
	makeOldDB(t, path,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
		`CREATE TABLE cooks_recipe_result (x INTEGER)`)
	if s, err := OpenStore(fileDSN(path)); err == nil {
		s.Close()
		t.Fatal("失敗するはずの移行が成功した")
	}
	db, err := sql.Open("sqlite", fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, tb := range cookTables {
		var n int
		if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, tb).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Errorf("失敗したのに表 %s が残った", tb)
		}
	}
}
