package main

// 前の形の DB を開いたときの移行（4 列・2 つの索引・deleted_recipes）と、戻し・古い版との行き来の落ちるテスト。
// 場面は docs/scenarios-arrange.md の MG1〜MG8。決まりは docs/api-design-arrange.md 8 節。
// 「前の形」の作り方は、editdelete_migrate_test.go の makeOldDB（updated_at・version もない、いちばん古い形）を使う。
// 前の形から開くので、4 列の移行と、ひとつ前の移行の両方が通ることも確かめる。

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

var newRecipeColumns = []string{"parent_recipe_id", "root_recipe_id", "generation", "base_snapshot"}

// assertArrangeSchema は、4 列・2 つの索引・deleted_recipes が、1 つずつあることを確かめる。
func assertArrangeSchema(t *testing.T, e *testEnv, label string) {
	t.Helper()
	for _, col := range newRecipeColumns {
		if n := e.count(t, "SELECT COUNT(*) FROM pragma_table_info('recipes') WHERE name = ?", col); n != 1 {
			t.Errorf("%s：recipes の列 %s が %d 個、期待 1", label, col, n)
		}
	}
	// 世代の既定は 0（前の版が列を書かずに INSERT しても通る）
	if got := e.queryString(t, "SELECT IFNULL(dflt_value, 'NULL') FROM pragma_table_info('recipes') WHERE name = 'generation'"); got != "0" {
		t.Errorf("%s：generation の既定値 = %s、期待 0", label, got)
	}
	if got := strings.Join(e.strings1(t, "SELECT name FROM pragma_index_info('recipes_root_id') ORDER BY seqno"), ","); got != "root_recipe_id,generation,id" {
		t.Errorf("%s：索引 recipes_root_id の列 = %q、期待 root_recipe_id,generation,id", label, got)
	}
	if got := strings.Join(e.strings1(t, "SELECT name FROM pragma_index_info('recipes_parent_id') ORDER BY seqno"), ","); got != "parent_recipe_id,id" {
		t.Errorf("%s：索引 recipes_parent_id の列 = %q、期待 parent_recipe_id,id", label, got)
	}
	if got := strings.Join(e.strings1(t, "SELECT name FROM pragma_table_info('deleted_recipes') ORDER BY name"), ","); got != "generation,id,root_recipe_id" {
		t.Errorf("%s：deleted_recipes の列 = %q、期待 generation,id,root_recipe_id", label, got)
	}
}

// MG1：前の形の DB（4 列なし）を開く。列と索引が足され、既存の行は元のレシピになる。詳細は 200
func TestArrange_MG1_OldDatabaseGetsNewColumns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z'), (2, 1, '二', '2026-11-01T00:00:02Z')`,
		`INSERT INTO recipe_ingredients (recipe_id, position, name, amount) VALUES (1, 0, '塩', '少々')`)
	e := openTestEnvAt(t, path)
	assertArrangeSchema(t, e, "移行後")
	for _, id := range []int64{1, 2} {
		if got := e.arrCols(t, id); got != "NULL:NULL:0" {
			t.Errorf("既存の行 %d の 親:元:世代 = %s、期待 NULL:NULL:0", id, got)
		}
		if got := e.queryString(t, "SELECT IFNULL(base_snapshot, 'NULL') FROM recipes WHERE id = ?", id); got != "NULL" {
			t.Errorf("既存の行 %d の base_snapshot = %s、期待 NULL", id, got)
		}
		arr := arrOf(t, e.getRecipe(t, id)) // 詳細は 200
		if asInt(arr["rootRecipeId"]) != id || asInt(arr["generation"]) != 0 || arr["parentDeleted"] != false {
			t.Errorf("既存の行 %d の arrange = %v、期待 元のレシピ", id, arr)
		}
	}
	// 移行後の DB で、アレンジができる（アプリの道を通して）。
	// 前の形の表には recipe_steps がない（移行で作られる）ので、手順を 1 つ足してから親にする
	// （手順が 0 個の親は、画面と同じ形の本文〔親の中身・parentCopy〕が「手順を1つ以上」「写しが正しくない」の 400 になる）
	e.exec(t, "INSERT INTO recipe_steps (recipe_id, position, body) VALUES (1, 0, '混ぜる')")
	b := e.signup(t, 9)
	r := e.arrangeFrom(t, b.access, 1, nil)
	if asInt(arrOf(t, r)["rootRecipeId"]) != 1 {
		t.Errorf("移行した行からアレンジした子の arrange = %v", r["arrange"])
	}
}

// MG2：2 回目の起動・2 プロセスが同時に開いても、どちらも成功し、列が 2 重にならない
func TestArrange_MG2_SecondAndConcurrentOpen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ {
		openTestEnvAt(t, path).store.Close()
	}
	const n = 4
	errs := make([]error, n)
	stores := make([]*Store, n)
	var start, wg sync.WaitGroup
	start.Add(1)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			start.Wait()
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
	assertArrangeSchema(t, openTestEnvAt(t, path), "複数回・同時に開いたあと")
}

// MG3：移行の途中で失敗させる。4 列も索引も deleted_recipes も残らない（前の形のまま）
func TestArrange_MG3_FailureRollsBack(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	// 索引 recipes_parent_id を作る段階（列を足したあと）で、同じ名前の表があるので失敗する
	makeOldDB(t, path,
		`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
		`CREATE TABLE recipes_parent_id (x INTEGER)`)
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
	if err := db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('recipes') WHERE name IN ('parent_recipe_id', 'root_recipe_id', 'generation', 'base_snapshot')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("失敗したのに recipes に新しい列が %d 列残った", n)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name IN ('recipes_root_id', 'deleted_recipes')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("失敗したのに索引・deleted_recipes が %d 個残った", n)
	}
}

// MG4：新しい DB を、前の版のバイナリ（4 列を知らない INSERT）が使う。投稿は通り、詳細は 200（世代は既定の 0）
func TestArrange_MG4_OldBinaryInsertsIntoNewDatabase(t *testing.T) {
	e := newTestEnv(t)
	e.signup(t, 1)
	oldBinaryInsert(t, e, "旧版が入れた", "2026-11-02T00:00:00Z")
	id := int64(e.count(t, "SELECT id FROM recipes WHERE title = '旧版が入れた'"))
	if got := e.arrCols(t, id); got != "NULL:NULL:0" {
		t.Errorf("前の版が入れた行の 親:元:世代 = %s、期待 NULL:NULL:0", got)
	}
	arr := arrOf(t, e.getRecipe(t, id)) // 詳細は 200
	if asInt(arr["rootRecipeId"]) != id || asInt(arr["generation"]) != 0 {
		t.Errorf("arrange = %v、期待 元のレシピ", arr)
	}
	// 新しい版へ戻しても、その行から普通にアレンジできるとは限らない（材料・手順が空）が、削除はできる
	assertArrangeSchema(t, e, "新しい DB")
}

// MG5：戻し・バックアップの script の表の一覧。deleted_recipes は「あとから足した表」に書く
// （必須に書くと、足す前のバックアップを戻せなくなる。docs/infrastructure.md 4.5。書かないと既存の TestScriptTableListsMatchStore が落ちる）
func TestArrange_MG5_ScriptsListDeletedRecipesAsAddedLater(t *testing.T) {
	for _, script := range []string{"restore.sh", "backup.sh"} {
		path := filepath.Join("..", "scripts", script)
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s を読めない: %v", path, err)
		}
		required, ok1 := shellArray(string(raw), "REQUIRED_TABLES")
		later, ok2 := shellArray(string(raw), "ADDED_LATER_TABLES")
		if !ok1 || !ok2 {
			t.Fatalf("%s に REQUIRED_TABLES・ADDED_LATER_TABLES がない", script)
		}
		in := func(list []string, name string) bool {
			for _, s := range list {
				if s == name {
					return true
				}
			}
			return false
		}
		if !in(later, "deleted_recipes") {
			t.Errorf("%s の ADDED_LATER_TABLES に deleted_recipes がない: %v", script, later)
		}
		if in(required, "deleted_recipes") {
			t.Errorf("%s の REQUIRED_TABLES に deleted_recipes がある（古いバックアップを戻せなくなる）", script)
		}
	}
}

// MG6：バックアップから戻したあと。戻した時点のあとに付いた番号は「使われたことがない」に戻る。
// 戻す前に取った札は、JWT_SECRET を作り直すので 401。戻したあとの DB で未使用に戻った番号を親にすると 404
func TestArrange_MG6_AfterRestore(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	r1 := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	r2 := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	r3 := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	r3Detail := e.getRecipe(t, r3)
	// 「戻す」：r2・r3 が付く前の時点（レシピ r1 だけ）に戻す。レシピの行・削除の記録・sqlite_sequence が同じ時点に戻る
	e.exec(t, "DELETE FROM recipe_ingredients WHERE recipe_id IN (?, ?)", r2, r3)
	e.exec(t, "DELETE FROM recipe_steps WHERE recipe_id IN (?, ?)", r2, r3)
	e.exec(t, "DELETE FROM recipes WHERE id IN (?, ?)", r2, r3)
	e.exec(t, "UPDATE sqlite_sequence SET seq = ? WHERE name = 'recipes'", r1)

	t.Run("戻す前に取ったアクセストークンは、JWT_SECRET が変わるので 401", func(t *testing.T) {
		rotated := NewHandler(e.store, e.clock, testJWTSecret+"-rotated-after-restore")
		e2 := &testEnv{store: e.store, clock: e.clock, h: rotated}
		assertErr(t, e2.postRecipe(b.access, arrangeBody(r3Detail, nil), nextKey()), 401, "unauthorized")
	})
	t.Run("ログインし直した人が、未使用に戻った番号を親にすると 404（別のレシピの子にならない）", func(t *testing.T) {
		before := e.counts(t)
		assertErr(t, e.postRecipe(b.access, arrangeBody(r3Detail, nil), nextKey()), 404, "not_found")
		if got := e.counts(t); got != before {
			t.Errorf("404 なのに DB が変わった")
		}
	})
	t.Run("新しいレシピがその番号になっていれば、そのレシピの子になる（それが事実）。壊れない", func(t *testing.T) {
		reused := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		if reused != r2 {
			t.Fatalf("（準備）戻した後の新しい番号 = %d、期待 %d（sqlite_sequence が戻っている）", reused, r2)
		}
		child := e.arrangeFrom(t, b.access, reused, nil)
		if asInt(arrOf(t, child)["parentRecipeId"]) != reused {
			t.Errorf("arrange = %v", child["arrange"])
		}
	})
}

// MG7：deleted_recipes がない DB（古い版で作った DB）を開く。表が足され、既存の行は変わらない
func TestArrange_MG7_AddsDeletedRecipesTable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "mid.db")
	e := openTestEnvAt(t, path)
	a := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	before := e.recipeState(t, id)
	e.exec(t, "DROP TABLE deleted_recipes")
	if err := e.store.Close(); err != nil {
		t.Fatal(err)
	}
	e2 := openTestEnvAt(t, path)
	assertArrangeSchema(t, e2, "deleted_recipes を落としたあと")
	if got := e2.recipeState(t, id); got != before {
		t.Errorf("既存の行が変わった。前: %s 後: %s", before, got)
	}
	e2.getRecipe(t, id) // 詳細は 200
}
