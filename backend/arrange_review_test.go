package main

// PR 前レビュー（2-1〜2-3）の指摘を直すための落ちるテスト。
// 番号は指摘の番号（1＝削除の記録をトリガーで書く、3＝親がいるときの parentCopy は形だけ見る、4＝同時の先後を hook で固定、
// 5＝元の番号が NULL の行で家系図が ERROR を出さない、6＝changed は NFC にそろえて比べる、7＝409 の parent の壊れた行で ERROR）。

import (
	"database/sql"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
)

// ---------------------------------------------------------------------------
// 1：削除の記録は、どの道の削除でも残る（今の版の削除の道だけでなく、古い版のバイナリ・CASCADE・手作業の DELETE）
// ---------------------------------------------------------------------------

// rawDeleteRecipe は、古い版のバイナリ（削除の記録を知らない）と同じ削除をする：材料・手順・レシピの行を直接消す
func (e *testEnv) rawDeleteRecipe(t *testing.T, id int64) {
	t.Helper()
	e.exec(t, "DELETE FROM recipe_ingredients WHERE recipe_id = ?", id)
	e.exec(t, "DELETE FROM recipe_steps WHERE recipe_id = ?", id)
	e.exec(t, "DELETE FROM recipes WHERE id = ?", id)
}

// MG8（直した形）：古い版のバイナリが、世代 10 の子を削除する。記録は残り、その番号を親にした 11 世代目は 400
func TestArrangeReview1_OldBinaryDeleteOfDeepChildIsRecorded(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	ids := e.chain(t, a.access, 10)
	deep := ids[10]
	detail := e.getRecipe(t, deep)
	e.rawDeleteRecipe(t, deep)
	if got := e.deletedRecord(t, deep); got != fmt.Sprintf("%d:10", ids[0]) {
		t.Fatalf("古い版の削除の記録 = %q、期待 %d:10（元の番号:世代）", got, ids[0])
	}
	before := e.counts(t)
	assertFieldErr(t, e.postRecipe(b.access, arrangeBody(detail, nil), nextKey()), "parentRecipeId", msgParentTooDeep)
	if got := e.counts(t); got != before {
		t.Errorf("400 なのに DB が変わった")
	}
	// 対：世代 9 の子を古い版が消したら、その番号を親にした子は世代 10・本当の元の家族に付く
	d9 := e.getRecipe(t, ids[9])
	e.rawDeleteRecipe(t, ids[9])
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(d9, nil), nextKey()), 201))
	if got := e.arrCols(t, asInt(r["id"])); got != wantCols(ids[9], ids[0], 10) {
		t.Errorf("子の 親:元:世代 = %s、期待 %s", got, wantCols(ids[9], ids[0], 10))
	}
}

// 利用者の削除の CASCADE（ON DELETE CASCADE）で消えたレシピも、記録が残る
func TestArrangeReview1_CascadeDeleteIsRecorded(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	u := e.signup(t, 2)
	b := e.signup(t, 3)
	root := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	child := asInt(e.arrangeFrom(t, u.access, root, nil)["id"])
	detail := e.getRecipe(t, child)
	e.exec(t, "DELETE FROM users WHERE id = ?", u.id) // u のレシピは CASCADE で消える
	if n := e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", child); n != 0 {
		t.Fatalf("（準備）CASCADE でレシピが消えていない")
	}
	if got := e.deletedRecord(t, child); got != fmt.Sprintf("%d:1", root) {
		t.Fatalf("CASCADE で消えたレシピの記録 = %q、期待 %d:1", got, root)
	}
	r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(detail, nil), nextKey()), 201))
	if got := e.arrCols(t, asInt(r["id"])); got != wantCols(child, root, 2) {
		t.Errorf("子の 親:元:世代 = %s、期待 %s（本当の家族に付く）", got, wantCols(child, root, 2))
	}
}

// 手作業の DELETE（元のレシピ）でも記録が残る。元の番号は自分
func TestArrangeReview1_ManualDeleteOfRootIsRecorded(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	root := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	e.rawDeleteRecipe(t, root)
	if got := e.deletedRecord(t, root); got != fmt.Sprintf("%d:0", root) {
		t.Errorf("手作業の削除の記録 = %q、期待 %d:0", got, root)
	}
}

// 今の版の削除の道も、記録は 1 行（二重にしない）。記録の書き込みが失敗したらレシピも消えない（AR37 と同じ）
func TestArrangeReview1_ApiDeleteWritesOneRecord(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.chain(t, a.access, 1)
	e.mustDelete(t, a.access, ids[1])
	if n := e.count(t, "SELECT COUNT(*) FROM deleted_recipes"); n != 1 {
		t.Errorf("記録が %d 行、期待 1", n)
	}
	if got := e.deletedRecord(t, ids[1]); got != fmt.Sprintf("%d:1", ids[0]) {
		t.Errorf("記録 = %q", got)
	}
}

// 移行：トリガーは 1 つの移行の中で作る。何回開いても 1 つ。途中で失敗したらトリガーも残らない（MG3 の形）
func TestArrangeReview1_TriggerMigration(t *testing.T) {
	const q = "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'recipes_record_deletion'"
	t.Run("新しい DB・2 回目の起動", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "t.db")
		for i := 0; i < 2; i++ {
			e := openTestEnvAt(t, path)
			if n := e.count(t, q); n != 1 {
				t.Errorf("%d 回目：トリガーが %d 個、期待 1", i+1, n)
			}
			e.store.Close()
		}
	})
	t.Run("移行の途中で失敗したら、トリガーも残らない", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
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
		if err := db.QueryRow(q).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Errorf("失敗したのにトリガーが残った")
		}
	})
}

// ---------------------------------------------------------------------------
// 3：親がいるときは、parentCopy の形だけを見る（中身の決まりは、写しを使うときだけ）
// ---------------------------------------------------------------------------

func TestArrangeReview3_ParentCopyContentIgnoredWhileParentExists(t *testing.T) {
	e, a, b, parent := arrSetup(t)
	pid := asInt(parent["id"])
	for _, c := range parentCopyContentCases() {
		t.Run("親あり："+c.name, func(t *testing.T) {
			body := rawWith(t, arrangeBody(parent, nil), "parentCopy", c.raw)
			r := recipeOf(t, okMap(t, e.postRecipe(b.access, body, nextKey()), 201))
			e.assertSnapshotOf(t, asInt(r["id"]), parent) // 写しは親の行から
		})
	}
	t.Run("古い行（手順 0 個）が親でも、画面と同じ形の本文で 201", func(t *testing.T) {
		old := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		e.exec(t, "DELETE FROM recipe_steps WHERE recipe_id = ?", old)
		od := e.getRecipe(t, old)
		body := arrangeBody(od, map[string]any{"steps": []string{"自分の手順"}}) // parentCopy の steps は親のまま []
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, body, nextKey()), 201))
		s := e.snapshotOf(t, asInt(r["id"]))
		if len(s.Steps) != 0 {
			t.Errorf("写しの手順 = %v、期待 空（親の行のまま）", s.Steps)
		}
	})
	t.Run("古い行（いまは使えない字）が親でも 201", func(t *testing.T) {
		old := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		e.exec(t, "UPDATE recipe_ingredients SET name = ? WHERE recipe_id = ? AND position = 0", "鶏"+string(rune(1)), old)
		od := e.getRecipe(t, old)
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(od, map[string]any{"ingredients": one("鶏", "1")}), nextKey()), 201))
		e.assertSnapshotOf(t, asInt(r["id"]), od)
	})
	_ = pid
}

// ---------------------------------------------------------------------------
// 4：投稿と親の削除・編集の先後を、hook で固定して 1 回ずつ通す
// ---------------------------------------------------------------------------

// hookEnv は、トランザクションの前の hook を差せる環境（newApp を直接使う）
func hookEnv(t *testing.T) (*testEnv, *App) {
	t.Helper()
	base := newTestEnv(t)
	a := newApp(base.store, base.clock, testJWTSecret)
	return &testEnv{store: base.store, clock: base.clock, h: withAccessLog(a.log, a.serve)}, a
}

func TestArrangeReview4_PostAndParentDeleteOrdered(t *testing.T) {
	t.Run("削除が先（投稿のトランザクションの前に削除が入る）：parentCopy から 201・parentDeleted 真", func(t *testing.T) {
		e, app := hookEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		parent := e.getRecipe(t, pid)
		var once sync.Once
		app.beforeTxHook = func(op string) {
			if op == "create" {
				once.Do(func() { assertStatus(t, e.deleteRecipe(a.access, pid), 204) })
			}
		}
		r := recipeOf(t, okMap(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 201))
		if arrOf(t, r)["parentDeleted"] != true {
			t.Errorf("parentDeleted = %v、期待 true（削除が先）", arrOf(t, r)["parentDeleted"])
		}
		if got := e.arrCols(t, asInt(r["id"])); got != wantCols(pid, pid, 1) {
			t.Errorf("親:元:世代 = %s", got)
		}
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
	t.Run("投稿が先（削除のトランザクションの前に投稿が入る）：親の行から 201・parentDeleted 偽", func(t *testing.T) {
		e, app := hookEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		parent := e.getRecipe(t, pid)
		var once sync.Once
		var posted *httptest.ResponseRecorder
		app.beforeTxHook = func(op string) {
			if op == "delete" {
				once.Do(func() { posted = e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()) })
			}
		}
		assertStatus(t, e.deleteRecipe(a.access, pid), 204)
		r := recipeOf(t, okMap(t, posted, 201))
		if arrOf(t, r)["parentDeleted"] != false {
			t.Errorf("parentDeleted = %v、期待 false（投稿が先）", arrOf(t, r)["parentDeleted"])
		}
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
}

func TestArrangeReview4_PostAndParentEditOrdered(t *testing.T) {
	edit := editBody(1, map[string]any{"ingredients": []map[string]any{ing("書き換え後", "1個")}, "steps": []string{"書き換え後"}})
	t.Run("編集が先：409", func(t *testing.T) {
		e, app := hookEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		parent := e.getRecipe(t, pid)
		var once sync.Once
		app.beforeTxHook = func(op string) {
			if op == "create" {
				once.Do(func() { assertStatus(t, e.putRecipe(a.access, pid, edit), 200) })
			}
		}
		assertStatus(t, e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()), 409)
	})
	t.Run("投稿が先：201・写しは編集前", func(t *testing.T) {
		e, app := hookEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		parent := e.getRecipe(t, pid)
		var once sync.Once
		var posted *httptest.ResponseRecorder
		app.beforeTxHook = func(op string) {
			if op == "edit" {
				once.Do(func() { posted = e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()) })
			}
		}
		assertStatus(t, e.putRecipe(a.access, pid, edit), 200)
		r := recipeOf(t, okMap(t, posted, 201))
		e.assertSnapshotOf(t, asInt(r["id"]), parent)
	})
}

// ---------------------------------------------------------------------------
// 5：元の番号が NULL の壊れた行から家系図を呼んでも、輪ではないので ERROR を出さない（詳細と同じ）
// ---------------------------------------------------------------------------

func TestArrangeReview5_RootNullRowFamilyNoError(t *testing.T) {
	e, buf := lgEnv(t)
	a := e.signup(t, 1)
	ids := e.chain(t, a.access, 2) // R → C → G
	e.exec(t, "UPDATE recipes SET root_recipe_id = NULL WHERE id = ?", ids[2])
	buf.Reset()
	f := e.mustFamily(t, ids[2])
	if asInt(f["rootId"]) != ids[1] {
		t.Errorf("rootId = %v、期待 %d（親を元として扱う）", f["rootId"], ids[1])
	}
	if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) != 0 {
		t.Errorf("元の番号が NULL の行で ERROR が出た（輪ではない）: %v", errs)
	}
	// 対：本物の輪では ERROR が出る（FM12 と同じ形）
	e.exec(t, "UPDATE recipes SET root_recipe_id = ? WHERE id = ?", ids[0], ids[2])
	e.exec(t, "UPDATE recipes SET parent_recipe_id = ? WHERE id = ?", ids[2], ids[0])
	buf.Reset()
	e.mustFamily(t, ids[1])
	if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) == 0 {
		t.Errorf("輪なのに ERROR が出ない")
	}
}

// ---------------------------------------------------------------------------
// 6：changed は NFC にそろえた字で比べる（見た目が同じ NFC/NFD のちがいは same）
// ---------------------------------------------------------------------------

func TestArrangeReview6_NFCEqualNamesAreSame(t *testing.T) {
	d := newDF(t)
	decomposed := "カ" + string(rune(0x3099)) + "ーリック" // ガーリック（分解した濁点）
	_, cid := d.pair(t, one(decomposed, "1個"), defaultSteps, one("ガーリック", "1個"), defaultSteps)
	assertRows(t, d.e.mustDiff(t, cid), fmt.Sprintf("same|%s/1個|ガーリック/1個", decomposed))
	// 対：半角カナは NFC では畳まれないので changed のまま
	_, cid2 := d.pair(t, one("ｶﾞｰﾘｯｸ", "1個"), defaultSteps, one("ガーリック", "1個"), defaultSteps)
	assertRows(t, d.e.mustDiff(t, cid2), "changed|ｶﾞｰﾘｯｸ/1個|ガーリック/1個")
}

// ---------------------------------------------------------------------------
// 7：アレンジの 409 で返す parent が壊れた行（親が自分）なら ERROR を 1 行
// ---------------------------------------------------------------------------

func TestArrangeReview7_ConflictParentBrokenRowLogsError(t *testing.T) {
	e, buf := lgEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	parent := e.getRecipe(t, pid)
	e.exec(t, "UPDATE recipes SET parent_recipe_id = ?, root_recipe_id = ?, base_snapshot = ?, version = 2 WHERE id = ?", pid, pid, `{"ingredients":[],"steps":[]}`, pid)
	buf.Reset()
	rec := e.postRecipe(b.access, arrangeBody(parent, nil), nextKey()) // 版 1 で送る → 409
	assertStatus(t, rec, 409)
	n := 0
	for _, l := range lgLinesWithLevel(lgLines(t, buf), "ERROR") {
		if lgMentions(l, pid) {
			n++
		}
	}
	if n != 1 {
		t.Errorf("壊れた親の 409 で、レシピの番号つきの ERROR が %d 行、期待 1。出力: %s", n, buf.String())
	}
}
