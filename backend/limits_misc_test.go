package main

// 上限の「返事の形」（LM37）・ログ（LM38）・古い DB の移行と戻し（LM39〜LM42）の落ちるテスト。
// 場面は docs/scenarios-limits.md。返事とログの決まりの本体は docs/api-design-limits.md の 3 節・10 節、
// 移行・戻しは scenarios-limits.md の LM39〜LM42 と docs/infrastructure.md 4.5。
// 移行・戻しの書き方は、arrange_migrate_test.go（makeOldDB・openTestEnvAt・MG3・MG5）に合わせてある。

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

// ---------------------------------------------------------------------------
// LM37：429 の返事の本文
// ---------------------------------------------------------------------------

// LM37：429 の返事の本文は code・detail だけ（fields なし）。Content-Type は JSON。detail は 3 節の表のとおり。
// Retry-After は post_rate・signup_rate だけに付き、storage_full・recipe_limit には付かない（assertLimit が全部確かめる）
func TestLimits_LM37_ResponseShape(t *testing.T) {
	t.Run("storage_full（投稿）", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		newFakeStorage(t, 1000, 1000)
		assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)
	})
	t.Run("storage_full（登録）", func(t *testing.T) {
		e := newTestEnv(t)
		newFakeStorage(t, 1000, 1000)
		assertLimit(t, e.register(defaultReg(1)), "storage_full", limMsgStorageFull, retryNone)
	})
	t.Run("recipe_limit", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		e.fillRecipes(t, a.id, 200)
		assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
	})
	t.Run("post_rate", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		e.fillPostLog(t, a.id, 30, e.clock.Now())
		assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600)
	})
	t.Run("signup_rate", func(t *testing.T) {
		e := newTestEnv(t)
		registerMany(t, e, 20)
		assertLimit(t, e.register(defaultReg(21)), "signup_rate", limMsgSignupRate, 3600)
	})
}

// ---------------------------------------------------------------------------
// LM38：429 のログ
// ---------------------------------------------------------------------------

// LM38：429 のログ。ERROR は storage_full だけ（返すたびに 1 行）。ほかの 3 つは INFO（ERROR・WARN は出ない。INFO の行は 1 行以上）。
// アクセスログ（msg が "request"）の行は、status 429・INFO。パスワード・メール・札はログに入らない。
// 「ある」の対：storage_full の ERROR 行は出る（ほかの 3 つで「出ない」ことの確かめが、ログが取れていない状態ですり抜けない）。
// ログの形は logging_test.go の道具（lgEnv・lgLines・lgOthers・lgNoLeak）に合わせる。INFO の行の欄の名前は設計書で決まっていないので比べない
func TestLimits_LM38_Logs(t *testing.T) {
	type trigger struct {
		name      string
		wantError bool
		// 準備のあと、ログを空にしてから 429 を 1 回起こす。守りたい文字（メール・パスワード・札）の一覧も返す
		run func(t *testing.T, e *testEnv, buf *lgBuf) (marks []string)
	}
	cases := []trigger{
		{"storage_full（投稿）", true, func(t *testing.T, e *testEnv, buf *lgBuf) []string {
			a := e.signup(t, 1)
			newFakeStorage(t, 5000123, 7654321)
			buf.Reset()
			assertLimit(t, e.attempt(a.access), "storage_full", limMsgStorageFull, retryNone)
			return append(append([]string{a.email, a.password}, lgTokenParts(a.access)...), lgTokenParts(a.refresh)...)
		}},
		{"storage_full（登録）", true, func(t *testing.T, e *testEnv, buf *lgBuf) []string {
			newFakeStorage(t, 5000123, 7654321)
			buf.Reset()
			body := withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
			assertLimit(t, e.register(body), "storage_full", limMsgStorageFull, retryNone)
			return []string{lgMarkEmail, lgMarkPw}
		}},
		{"recipe_limit", false, func(t *testing.T, e *testEnv, buf *lgBuf) []string {
			a := e.signup(t, 1)
			e.fillRecipes(t, a.id, 200)
			buf.Reset()
			assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
			return append(append([]string{a.email, a.password}, lgTokenParts(a.access)...), lgTokenParts(a.refresh)...)
		}},
		{"post_rate", false, func(t *testing.T, e *testEnv, buf *lgBuf) []string {
			a := e.signup(t, 1)
			e.fillPostLog(t, a.id, 30, e.clock.Now())
			buf.Reset()
			assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600)
			return append(append([]string{a.email, a.password}, lgTokenParts(a.access)...), lgTokenParts(a.refresh)...)
		}},
		{"signup_rate", false, func(t *testing.T, e *testEnv, buf *lgBuf) []string {
			registerMany(t, e, 20)
			buf.Reset()
			body := withOver(defaultReg(21), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
			assertLimit(t, e.register(body), "signup_rate", limMsgSignupRate, 3600)
			return []string{lgMarkEmail, lgMarkPw}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e, buf := lgEnv(t)
			marks := c.run(t, e, buf)
			lines := lgLines(t, buf)
			acc := lgAccess(lines)
			if len(acc) != 1 {
				t.Fatalf("アクセスログが %d 行（期待 1 行）: %s", len(acc), buf.String())
			}
			lgCheckAccess(t, acc[0], "POST", 429)
			others := lgOthers(lines)
			var errs, warns, infos int
			for _, o := range others {
				switch o["level"] {
				case "ERROR":
					errs++
				case "WARN":
					warns++
				case "INFO":
					infos++
				}
			}
			if c.wantError {
				if errs != 1 {
					t.Errorf("ERROR が %d 行、期待 1 行（storage_full を返すたびに 1 行）: %s", errs, buf.String())
				}
			} else {
				if errs != 0 || warns != 0 {
					t.Errorf("ERROR %d 行・WARN %d 行、期待 0（INFO だけ）: %s", errs, warns, buf.String())
				}
				if infos == 0 {
					t.Errorf("INFO の行（どの上限か）が出ていない: %s", buf.String())
				}
			}
			lgNoLeak(t, buf, marks...)
		})
	}
}

// ---------------------------------------------------------------------------
// LM39〜LM42：古い DB・移行・戻し
// ---------------------------------------------------------------------------

// assertPostLogShape は、post_log が 1 つあり、列が user_id・created_at で、(user_id, created_at) の索引があることを確かめる。
func assertPostLogShape(t *testing.T, e *testEnv, label string) {
	t.Helper()
	if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'post_log'"); n != 1 {
		t.Errorf("%s：post_log の表が %d 個、期待 1", label, n)
		return
	}
	if got := fmt.Sprint(e.strings1(t, "SELECT name FROM pragma_table_info('post_log') ORDER BY name")); got != "[created_at user_id]" {
		t.Errorf("%s：post_log の列 = %s、期待 [created_at user_id]", label, got)
	}
	found := false
	for _, idx := range e.strings1(t, "SELECT name FROM pragma_index_list('post_log')") {
		if fmt.Sprint(e.strings1(t, "SELECT name FROM pragma_index_info(?) ORDER BY seqno", idx)) == "[user_id created_at]" {
			found = true
		}
	}
	if !found {
		t.Errorf("%s：post_log に (user_id, created_at) の索引がない", label)
	}
}

// openOldDBWithLogin は、前の版の DB（post_log がない・recipes だけ nRecipes 件入っている）を、ログインできる利用者 1 人つきで作って開く。
// 利用者 1 は a@example.com / password1（makeOldDB の利用者のパスワードのハッシュを、本物の bcrypt に差しかえる）。
func openOldDBWithLogin(t *testing.T, nRecipes int) (*testEnv, session) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "old.db")
	hash, err := bcrypt.GenerateFromPassword([]byte("password1"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	stmts := []string{fmt.Sprintf("UPDATE users SET password_hash = '%s' WHERE id = 1", hash)}
	if nRecipes > 0 {
		stmts = append(stmts, fmt.Sprintf(`WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < %d)
			INSERT INTO recipes (id, user_id, title, created_at) SELECT n, 1, 'r' || n, '2026-11-01T00:00:00Z' FROM c`, nRecipes))
	}
	makeOldDB(t, path, stmts...)
	e := openTestEnvAt(t, path)
	a := e.loginSession(t, session{id: 1, email: "a@example.com", password: "password1", username: "a_b"})
	return e, a
}

// LM39：前の版の DB（post_log がない）で起動 → 移行が post_log を作る。2 回起動しても同じ（既存の行は変わらない）。
// 途中で失敗したら、表だけ・索引だけが残る中途半端な形にならない（1 つのトランザクション）
func TestLimits_LM39_MigrationCreatesPostLog(t *testing.T) {
	t.Run("作られる・2 回起動しても同じ", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
		for round := 1; round <= 2; round++ {
			e := openTestEnvAt(t, path)
			assertPostLogShape(t, e, fmt.Sprintf("%d 回目の起動のあと", round))
			if n := e.count(t, "SELECT COUNT(*) FROM post_log"); n != 0 {
				t.Errorf("%d 回目：post_log に %d 行ある、期待 0", round, n)
			}
			if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
				t.Errorf("%d 回目：recipes = %d 件、期待 1（移行で消さない）", round, n)
			}
			if err := e.store.Close(); err != nil {
				t.Fatal(err)
			}
		}
	})
	t.Run("同時に開いても、どちらも成功し、表は 1 つ", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		makeOldDB(t, path)
		const n = 4
		recs := runConcurrentErr(n, func(i int) error {
			s, err := OpenStore(fileDSN(path))
			if err == nil {
				err = s.Close()
			}
			return err
		})
		for i, err := range recs {
			if err != nil {
				t.Errorf("%d 番目の起動が失敗: %v", i, err)
			}
		}
		assertPostLogShape(t, openTestEnvAt(t, path), "同時に開いたあと")
	})
	t.Run("途中で失敗したら、表だけ・索引だけの形が残らない", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "old.db")
		// MG3 と同じ細工：アレンジの移行が失敗する（同じ名前の表があるため）。post_log の移行がどの順番で動いても、
		// 失敗のあとの post_log は「表も索引もある」か「どちらもない」のどちらかでなければならない
		makeOldDB(t, path, `CREATE TABLE recipes_parent_id (x INTEGER)`)
		if s, err := OpenStore(fileDSN(path)); err == nil {
			s.Close()
			t.Fatal("失敗するはずの移行が成功した")
		}
		db, err := sql.Open("sqlite", fileDSN(path))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		var tables, indexes int
		if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'post_log'`).Scan(&tables); err != nil {
			t.Fatal(err)
		}
		if err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'post_log' AND name NOT LIKE 'sqlite_autoindex%'`).Scan(&indexes); err != nil {
			t.Fatal(err)
		}
		if tables != indexes {
			t.Errorf("失敗のあと、post_log の表 %d 個・索引 %d 個（中途半端に残った）", tables, indexes)
		}
	})
}

// runConcurrentErr は、n 本の処理を「よーいどん」でいっせいに動かし、それぞれのエラーを返す。
func runConcurrentErr(n int, f func(i int) error) []error {
	out := make([]error, n)
	start := make(chan struct{})
	done := make(chan struct{}, n)
	for i := 0; i < n; i++ {
		go func(i int) {
			<-start
			out[i] = f(i)
			done <- struct{}{}
		}(i)
	}
	close(start)
	for i := 0; i < n; i++ {
		<-done
	}
	return out
}

// LM40：前の版の DB で、レシピが 200 件以上（201 件）在る人が居る → 起動は成功する（消さない）。その人の新しい投稿は 429 recipe_limit。
// 編集・削除は通る。削除で 199 件になれば、投稿が通る（対）
func TestLimits_LM40_OldDBWithOver200Recipes(t *testing.T) {
	e, a := openOldDBWithLogin(t, 201)
	if n := e.recipesOf(t, 1); n != 201 {
		t.Fatalf("起動のあとの利用者 1 のレシピ = %d 件、期待 201（消さない）", n)
	}
	before := e.lim(t)
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
	detail := e.getRecipe(t, 1)
	e.mustPut(t, a.access, 1, editBody(detail["version"], map[string]any{"title": "編集できる"})) // 編集 200
	e.mustDelete(t, a.access, 2)                                                             // 削除 204（200 件になる）
	assertLimit(t, e.attempt(a.access), "recipe_limit", limMsgRecipeLimit, retryNone)        // 200 件ちょうどはまだ断る
	e.mustDelete(t, a.access, 3)                                                             // 199 件
	okMap(t, e.attempt(a.access), 201)
}

// LM41：前の版の DB で、post_log が空（移行直後）→ L3 は 0 件から数える（移行より前の投稿は数えない）。
// 30 件通り、31 件目が post_rate（Retry-After 3,600。30 行とも「いま」）
func TestLimits_LM41_CountsFromZeroAfterMigration(t *testing.T) {
	e, a := openOldDBWithLogin(t, 25) // 移行より前に 25 件作っていた人
	if n := e.count(t, "SELECT COUNT(*) FROM post_log"); n != 0 {
		t.Fatalf("移行直後の post_log = %d 行、期待 0", n)
	}
	e.postN(t, a.access, 30) // 25 + 30 = 55 件（L2 にはかからない）。30 件とも通る
	if n := e.postLogOf(t, 1); n != 30 {
		t.Fatalf("30 件のあとの post_log = %d 行、期待 30", n)
	}
	assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600)
}

// LM42：post_log を含む DB のバックアップ・戻し。
//   - scripts の表の一覧：post_log は ADDED_LATER_TABLES（あとから足した表）に書く。必須に書くと、足す前のバックアップを戻せなくなる
//     （MG5 と同じ理由。書かないと既存の TestScriptTableListsMatchStore が落ちる）
//   - バックアップの写し（VACUUM INTO）に、post_log の行も入る
func TestLimits_LM42_BackupAndRestore(t *testing.T) {
	t.Run("scripts の表の一覧", func(t *testing.T) {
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
			if !in(later, "post_log") {
				t.Errorf("%s の ADDED_LATER_TABLES に post_log がない: %v", script, later)
			}
			if in(required, "post_log") {
				t.Errorf("%s の REQUIRED_TABLES に post_log がある（古いバックアップを戻せなくなる）", script)
			}
		}
	})
	t.Run("バックアップの写しに post_log の行が入る", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		e.postN(t, a.access, 3)
		dst := filepath.Join(t.TempDir(), "backup-copy.db")
		e.exec(t, "VACUUM INTO '"+strings.ReplaceAll(dst, "'", "''")+"'")
		copyDB, err := sql.Open("sqlite", fileDSN(dst))
		if err != nil {
			t.Fatal(err)
		}
		defer copyDB.Close()
		var n int
		if err := copyDB.QueryRow("SELECT COUNT(*) FROM post_log WHERE user_id = ?", a.id).Scan(&n); err != nil {
			t.Fatalf("写しに post_log がない: %v", err)
		}
		if n != 3 {
			t.Errorf("写しの post_log = %d 行、期待 3（元と同じ時点）", n)
		}
	})
}
