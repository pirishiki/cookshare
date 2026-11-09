package main

import (
	"path/filepath"
	"testing"
)

// 同じ DB を何度開いても、表の作り直しで壊れない（起動のたびに表を作る処理が動く）
func TestOpenStoreIsIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "idem.db")
	for i := 0; i < 3; i++ {
		s, err := OpenStore(fileDSN(path))
		if err != nil {
			t.Fatalf("%d 回目: %v", i+1, err)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

// 表と表のつながり（外部キー）を DB が守る：存在しないユーザーのレシピは入れられない
func TestForeignKeysAreEnforced(t *testing.T) {
	s, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), "fk.db")))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	_, err = s.DB().Exec(
		"INSERT INTO recipes (user_id, title, created_at, updated_at) VALUES (999, 'x', '2026-11-06T00:00:00Z', '2026-11-06T00:00:00Z')")
	if err == nil {
		t.Fatal("存在しないユーザーのレシピが入ってしまった（外部キーが効いていない）")
	}
}

// ユーザーを消すと、そのユーザーの札・レシピ・材料・手順も、いっしょに消える
func TestDeletingUserCascades(t *testing.T) {
	s, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), "cascade.db")))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	db := s.DB()
	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("%v（%s）", err, q)
		}
	}
	mustExec(`INSERT INTO users (id, email, password_hash, username, username_lower, display_name, created_at)
	          VALUES (1, 'a@example.com', 'h', 'a_b', 'a_b', 'A', '2026-11-06T00:00:00Z')`)
	mustExec(`INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (1, 'x', '2026-11-13T00:00:00Z')`)
	mustExec(`INSERT INTO recipes (id, user_id, title, created_at, updated_at) VALUES (1, 1, 't', '2026-11-06T00:00:00Z', '2026-11-06T00:00:00Z')`)
	mustExec(`INSERT INTO recipe_ingredients (recipe_id, position, name) VALUES (1, 0, 'n')`)
	mustExec(`INSERT INTO recipe_steps (recipe_id, position, body) VALUES (1, 0, 'b')`)
	mustExec(`DELETE FROM users WHERE id = 1`)
	for _, table := range []string{"refresh_tokens", "recipes", "recipe_ingredients", "recipe_steps"} {
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Errorf("%s に %d 行が残った", table, n)
		}
	}
}
