package main

// 前の形で作られた DB を開いたときの移行（store.go の migrate）のテスト。
// 前の形：recipes に updated_at・version がない、idempotency_keys の recipe_id が recipes につながっている（消すと番号札も消える）

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// oldSchema は、編集・削除を入れる前（2026-11-09 より前）の表の作り方のうち、形が変わった 2 つの表と、つながる表
const oldSchema = `
CREATE TABLE users (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	email          TEXT NOT NULL UNIQUE,
	password_hash  TEXT NOT NULL,
	username       TEXT NOT NULL,
	username_lower TEXT NOT NULL UNIQUE,
	display_name   TEXT NOT NULL,
	created_at     TEXT NOT NULL
);
CREATE TABLE recipes (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	title           TEXT NOT NULL,
	description     TEXT NOT NULL DEFAULT '',
	cooking_minutes INTEGER,
	servings        INTEGER,
	created_at      TEXT NOT NULL
);
CREATE TABLE recipe_ingredients (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	position  INTEGER NOT NULL,
	name      TEXT NOT NULL,
	amount    TEXT NOT NULL DEFAULT '',
	UNIQUE (recipe_id, position)
);
CREATE TABLE idempotency_keys (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key        TEXT NOT NULL,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
);
`

// openTestEnvAt は、newTestEnv と同じものを、決まった場所の DB で作る（移行したあとの DB を、道を通して確かめるため）
func openTestEnvAt(t *testing.T, path string) *testEnv {
	t.Helper()
	store, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.DB().Close() })
	clock := newFakeClock()
	return &testEnv{store: store, clock: clock, h: NewHandler(store, clock, testJWTSecret)}
}

func TestMigrate_OldDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	// 前の形の DB を作り、行を入れる。いちばん大きい id のレシピ（3）は消しておく（id の続きの番号が 4 から、を守るか見る）
	old, err := sql.Open("sqlite", fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		oldSchema,
		`INSERT INTO users (id, email, password_hash, username, username_lower, display_name, created_at)
		 VALUES (1, 'a@example.com', 'h', 'a_b', 'a_b', 'A', '2026-11-01T00:00:00Z')`,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES
		 (1, 1, '一', '2026-11-01T00:00:01Z'), (2, 1, '二', '2026-11-01T00:00:02Z'), (3, 1, '三', '2026-11-01T00:00:03Z')`,
		`INSERT INTO recipe_ingredients (recipe_id, position, name) VALUES (1, 0, '塩'), (2, 0, '砂糖')`,
		`INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (1, 'k1', 1, '2026-11-01T00:00:01Z'), (1, 'k2', 2, '2026-11-01T00:00:02Z')`,
		`DELETE FROM recipes WHERE id = 3`,
	} {
		if _, err := old.Exec(q); err != nil {
			t.Fatalf("前の形の準備に失敗: %v（%s）", err, q)
		}
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	// 2 回開いても（2 回目は移行済みの形）、壊れない
	for round := 1; round <= 2; round++ {
		s, err := OpenStore(fileDSN(path))
		if err != nil {
			t.Fatalf("%d 回目: 前の形の DB を開けない: %v", round, err)
		}
		db := s.DB()
		get := func(q string, args ...any) string {
			t.Helper()
			var v string
			if err := db.QueryRow(q, args...).Scan(&v); err != nil {
				t.Fatalf("%d 回目: %v（%s）", round, err, q)
			}
			return v
		}
		// すでにあった行は、updated_at＝created_at、version＝1
		if got := get("SELECT group_concat(id || ':' || updated_at || ':' || version, ',') FROM (SELECT * FROM recipes ORDER BY id)"); got != "1:2026-11-01T00:00:01Z:1,2:2026-11-01T00:00:02Z:1" {
			t.Errorf("%d 回目: 移行したレシピ = %s", round, got)
		}
		// 材料・番号札の行はそのまま
		if got := get("SELECT COUNT(*) FROM recipe_ingredients"); got != "2" {
			t.Errorf("%d 回目: 材料の行 = %s、期待 2", round, got)
		}
		if got := get("SELECT group_concat(key || '=' || recipe_id, ',') FROM (SELECT * FROM idempotency_keys ORDER BY key)"); got != "k1=1,k2=2" {
			t.Errorf("%d 回目: 番号札 = %s", round, got)
		}
		// 番号札の表は、もうレシピにつながっていない（ユーザーとのつながりは残る）
		if got := get(`SELECT group_concat("table", ',') FROM pragma_foreign_key_list('idempotency_keys')`); got != "users" {
			t.Errorf("%d 回目: idempotency_keys のつながり = %s、期待 users だけ", round, got)
		}
		// recipes は AUTOINCREMENT のまま（id を使い回さない）
		if got := get("SELECT sql FROM sqlite_master WHERE name = 'recipes'"); !strings.Contains(got, "AUTOINCREMENT") {
			t.Errorf("%d 回目: recipes が AUTOINCREMENT でない: %s", round, got)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
	}

	// 移行したあとの DB で、アプリの道を通して確かめる：新しいレシピの id は、消した 3 より大きい。
	// 消したレシピの番号札の行は残る
	e := openTestEnvAt(t, path)
	a := e.signup(t, 9)
	if id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"]); id <= 3 {
		t.Errorf("移行したあとの新しい id = %d、期待 3 より大きい（使い回し）", id)
	}
	r := e.getRecipe(t, 1)
	if asInt(r["version"]) != 1 || r["updatedAt"] != "2026-11-01T00:00:01Z" {
		t.Errorf("移行したレシピの詳細 version=%v updatedAt=%v", r["version"], r["updatedAt"])
	}
	e.exec(t, "DELETE FROM recipe_ingredients WHERE recipe_id = 1")
	e.exec(t, "DELETE FROM recipes WHERE id = 1")
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE key = 'k1'"); n != 1 {
		t.Errorf("レシピを消したら番号札の行も消えた（つながりが残っている）: %d 行", n)
	}
}

// ---------------------------------------------------------------------------
// ここから：移行まわりの追加テスト
// ---------------------------------------------------------------------------

// makeOldDB は、前の形の DB のファイルを作る（ユーザー 1 人だけ入れる）
func makeOldDB(t *testing.T, path string, extra ...string) {
	t.Helper()
	old, err := sql.Open("sqlite", fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	stmts := append([]string{
		oldSchema,
		`INSERT INTO users (id, email, password_hash, username, username_lower, display_name, created_at)
		 VALUES (1, 'a@example.com', 'h', 'a_b', 'a_b', 'A', '2026-11-01T00:00:00Z')`,
	}, extra...)
	for _, q := range stmts {
		if _, err := old.Exec(q); err != nil {
			t.Fatalf("前の形の準備に失敗: %v（%s）", err, q)
		}
	}
}

// oldBinaryInsert は、前の版のバイナリが投稿のときに流していた INSERT（updated_at・version を書かない。git の HEAD の recipes.go と同じ）
func oldBinaryInsert(t *testing.T, e *testEnv, title, createdAt string) {
	t.Helper()
	e.exec(t, `INSERT INTO recipes (user_id, title, description, cooking_minutes, servings, created_at)
		 VALUES (1, ?, '', NULL, NULL, ?)`, title, createdAt)
}

// 前の版のバイナリが、移行済みの DB に投稿し続けても、更新順の一覧・詳細が壊れない。
// 21 件入れて 2 ページ目まで読む。移行を 2 回目に動かしても（トリガーがない DB でも）直る
func TestMigrate_OldBinaryInsertsAfterMigration(t *testing.T) {
	fill := func(t *testing.T, e *testEnv) {
		for i := 0; i < 21; i++ {
			oldBinaryInsert(t, e, fmt.Sprintf("旧%d", i), fmt.Sprintf("2026-11-02T00:00:%02dZ", i))
		}
	}
	check := func(t *testing.T, e *testEnv) {
		t.Helper()
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE updated_at = ''"); n != 0 {
			t.Fatalf("updated_at が '' の行が %d 件ある", n)
		}
		p1, next, _ := e.listItems(t, "sort=updated")
		if len(p1) != 20 || next == nil {
			t.Fatalf("1 ページ目 = %d 件・next=%v", len(p1), next)
		}
		p2, next2, _ := e.listItems(t, "sort=updated&before="+beforeParam(t, next))
		if len(p2) != 1 || next2 != nil {
			t.Fatalf("2 ページ目 = %d 件・next=%v", len(p2), next2)
		}
		r := e.getRecipe(t, asInt(p1[0]["id"]))
		if r["updatedAt"] == "" || r["updatedAt"] != r["createdAt"] {
			t.Errorf("詳細 updatedAt=%v createdAt=%v、期待 空でなく createdAt と同じ", r["updatedAt"], r["createdAt"])
		}
	}

	t.Run("トリガーが直す（移行のあとに前の版が入れた行）", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path)
		openTestEnvAt(t, path).store.Close() // 1 回目の移行
		e := openTestEnvAt(t, path)
		fill(t, e)
		check(t, e)
	})

	t.Run("新しく作った DB に前の版が投稿しても、直る（前の版へ戻したとき）", func(t *testing.T) {
		e := openTestEnvAt(t, filepath.Join(t.TempDir(), "fresh.db"))
		e.signup(t, 1) // user_id = 1 を作る
		fill(t, e)
		check(t, e)
	})

	t.Run("移行が毎回直す（トリガーがなくても、2 回目の起動で）", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path)
		e := openTestEnvAt(t, path)
		e.exec(t, "DROP TRIGGER IF EXISTS recipes_fix_empty_updated_at") // 前の版の時代の DB を作る
		fill(t, e)
		if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE updated_at = ''"); n != 21 {
			t.Fatalf("準備：'' の行 = %d、期待 21", n)
		}
		e.store.Close()
		check(t, openTestEnvAt(t, path)) // 2 回目の起動
	})
}

// 新しく作った DB と移行した DB で、列・索引・トリガーの名前がそろう
func TestMigrate_FreshAndMigratedHaveSameShape(t *testing.T) {
	oldPath := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, oldPath)
	migrated := openTestEnvAt(t, oldPath)
	fresh := openTestEnvAt(t, filepath.Join(t.TempDir(), "fresh.db"))

	shape := func(e *testEnv) string {
		return e.dump(t, `SELECT type || ':' || name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`) + "\n" +
			// NOT NULL と既定値も比べる（新しい DB だけ updated_at の既定値がなく、前の版に戻すと投稿が全部 500 になった）
			e.dump(t, `SELECT 'recipes.' || name || ':' || type || ':' || "notnull" || ':' || IFNULL(dflt_value, 'NULL') FROM pragma_table_info('recipes') ORDER BY name`) + "\n" +
			e.dump(t, `SELECT 'idem.' || name || ':' || type || ':' || "notnull" || ':' || pk FROM pragma_table_info('idempotency_keys') ORDER BY name`)
	}
	if a, b := shape(fresh), shape(migrated); a != b {
		t.Errorf("新しい DB と移行した DB の形がちがう:\n新しい:\n%s\n移行:\n%s", a, b)
	}
	for name, e := range map[string]*testEnv{"新しい": fresh, "移行": migrated} {
		if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'recipes_updated_id'"); n != 1 {
			t.Errorf("%s DB: 索引 recipes_updated_id の数 = %d、期待 1", name, n)
		}
		if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'recipes_fix_empty_updated_at'"); n != 1 {
			t.Errorf("%s DB: トリガー recipes_fix_empty_updated_at の数 = %d、期待 1", name, n)
		}
	}
}

// 作り直した idempotency_keys でも、(user_id, key) の重複は断られる
func TestMigrate_IdempotencyKeysStayUnique(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
		`INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (1, 'k1', 1, '2026-11-01T00:00:01Z')`)
	e := openTestEnvAt(t, path)
	_, err := e.store.DB().Exec(`INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (1, 'k1', 1, 'x')`)
	if err == nil || !strings.Contains(err.Error(), "UNIQUE constraint failed") {
		t.Errorf("同じ (user_id, key) が断られなかった: %v", err)
	}
	// 別の key・別のユーザーは入る（キーの形が壊れていない）
	e.exec(t, `INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (1, 'k2', 1, 'x')`)
}

// 途中で失敗したら、元の形のまま戻る（updated_at を足したあとで失敗させる）
func TestMigrate_FailureRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	// 作り直しの途中で使う表の名前を先に取っておく → 「CREATE TABLE idempotency_keys_new」が失敗する
	makeOldDB(t, path,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
		`CREATE TABLE idempotency_keys_new (x INTEGER)`)
	if s, err := OpenStore(fileDSN(path)); err == nil {
		s.Close()
		t.Fatal("失敗するはずの移行が成功した")
	}
	db, err := sql.Open("sqlite", fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('recipes') WHERE name IN ('updated_at', 'version')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("失敗したのに recipes に新しい列が残った（%d 列）", n)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name IN ('recipes_updated_id', 'recipes_fix_empty_updated_at')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("失敗したのに索引・トリガーが残った（%d 個）", n)
	}
}

// 2 つのプロセス（Store）が同時に前の形の DB を開いても、両方成功する
func TestMigrate_TwoStoresAtOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
		`INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (1, 'k1', 1, '2026-11-01T00:00:01Z')`)
	const n = 4
	errs := make([]error, n)
	stores := make([]*Store, n)
	var start, wg sync.WaitGroup
	start.Add(1)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			start.Wait() // 全員そろってから開く
			stores[i], errs[i] = OpenStore(fileDSN(path))
		}(i)
	}
	start.Done()
	wg.Wait()
	for i := 0; i < n; i++ {
		if errs[i] != nil {
			t.Errorf("%d 番目の起動が失敗: %v", i, errs[i])
			continue
		}
		stores[i].Close()
	}
	e := openTestEnvAt(t, path)
	if got := e.queryString(t, "SELECT updated_at || ':' || version FROM recipes WHERE id = 1"); got != "2026-11-01T00:00:01Z:1" {
		t.Errorf("移行後のレシピ = %s", got)
	}
}
