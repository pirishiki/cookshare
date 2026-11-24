package main

// 第 3 段階 3-3 の ①（サーバー）の「落ちるテスト」のうち、道・表・速さ・文言の周り：
//   - MR20：戻し・バックアップの表の一覧に wants・staples があること／表の作り・前の版の DB の移行
//     （scripts/test の R43 系列は shell のテストで、scripts/test/test_restore.sh の R43f。ここは Go から見える「表の一覧」と表の作りだけ。書き方は revenge_misc_test.go の RV31 と同じ）
//   - MR21：アクセスログの道の名前（logging.go の routeOf。書き方は RV33・tips_route_test.go と同じ）。
//     壊れた入力の一括テストの表（backend/broken_inputs_sweep_test.go の bsRoutes・bsUnknownPaths）の足しは、その表のほうにある
//   - MR22：速さ：自分の分だけを引く計画（全表の走査にならない）。書き方は RV34 と同じ（統計 ANALYZE なし。revenge_misc_test.go の planDriver）。
//     測った秒の数は、実装のあとに docs/api-design-stage3.md の 4 節「速さ（測った数）」の箇条へ足す
//   - 文言：8 節「collection_limit の返事の文言」の表（設計書）と、本物のサーバーが返す detail が同じこと。
//     設計書を読む部品は純粋な関数に取り出し、悪い例の表で止まることを確かめる（チェックリスト 共通の手順 3）
// 決まりの本体は docs/api-design-stage3.md の 2 節の表・8 節・12 節・4 節「速さ（測った数）」。

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
)

// ---------------------------------------------------------------------------
// MR20：戻し・バックアップの表の一覧と、表の作り・移行
// ---------------------------------------------------------------------------

var mrNewTables = []string{"wants", "staples"}

// MR20：ADDED_LATER_TABLES（古いバックアップにない表）に wants・staples がある・REQUIRED_TABLES には入れない・
// 番号を進める表（SEQ_TABLES）にも入れない（番号を持たない）。「ある」の対：読み方が合っているか、すでに入っている tip_thanks・cooks で確かめる
func TestMine_MR20_ScriptTableLists(t *testing.T) {
	for _, script := range []string{"restore.sh", "backup.sh"} {
		got := scriptArrays(t, script, "REQUIRED_TABLES", "ADDED_LATER_TABLES")
		if !contains(got["ADDED_LATER_TABLES"], "tip_thanks") || !contains(got["REQUIRED_TABLES"], "users") {
			t.Fatalf("%s：一覧の読み方がおかしい（tip_thanks が ADDED_LATER_TABLES に、users が REQUIRED_TABLES にあるはず）: %v", script, got)
		}
		for _, tb := range mrNewTables {
			if !contains(got["ADDED_LATER_TABLES"], tb) {
				t.Errorf("%s の ADDED_LATER_TABLES に %s がない（足す前の古いバックアップにはない表なので、必須にはしない）: %v", script, tb, got["ADDED_LATER_TABLES"])
			}
			if contains(got["REQUIRED_TABLES"], tb) {
				t.Errorf("%s の REQUIRED_TABLES に %s がある（古いバックアップを戻せなくなる）", script, tb)
			}
		}
	}
	seq := scriptArrays(t, "restore.sh", "SEQ_TABLES")["SEQ_TABLES"]
	if !contains(seq, "cooks") {
		t.Fatalf("SEQ_TABLES の読み方がおかしい（cooks があるはず）: %v", seq)
	}
	for _, tb := range mrNewTables {
		if contains(seq, tb) {
			t.Errorf("SEQ_TABLES に %s がある（番号を持たない表は入れない。主キーが (user_id, recipe_id)）: %v", tb, seq)
		}
	}
}

// 表の作り：主キー (user_id, recipe_id)・列は user_id・recipe_id・created_at だけ・外部キーは users と recipes（どちらも ON DELETE CASCADE）。
// 2 重・ないレシピ・ない利用者は DB が断る（「ある」の対：正しい行は入る）
func TestMine_MR20_SchemaKeys(t *testing.T) {
	for _, tb := range mrNewTables {
		t.Run(tb, func(t *testing.T) {
			e := newRvEnv(t)
			pk := map[string]int{}
			rows, err := e.store.DB().Query("SELECT name, pk FROM pragma_table_info('" + tb + "')")
			if err != nil {
				t.Fatalf("pragma_table_info: %v", err)
			}
			for rows.Next() {
				var name string
				var p int
				if err := rows.Scan(&name, &p); err != nil {
					t.Fatal(err)
				}
				pk[name] = p
			}
			rows.Close()
			if len(pk) == 0 {
				t.Fatalf("表 %s がない（列が 0 個）", tb)
			}
			var cols []string
			for name := range pk {
				cols = append(cols, name)
			}
			sort.Strings(cols)
			if got := strings.Join(cols, ","); got != "created_at,recipe_id,user_id" {
				t.Errorf("列 = %s、期待 created_at,recipe_id,user_id（2 節の表のとおり）", got)
			}
			if pk["user_id"] != 1 || pk["recipe_id"] != 2 || pk["created_at"] != 0 {
				t.Errorf("主キー（pk の並び）= %v、期待 user_id=1・recipe_id=2（created_at は主キーでない）", pk)
			}
			fks := map[string]string{}
			frows, err := e.store.DB().Query(`SELECT "from", "table", on_delete FROM pragma_foreign_key_list('` + tb + `')`)
			if err != nil {
				t.Fatalf("pragma_foreign_key_list: %v", err)
			}
			for frows.Next() {
				var from, table, onDelete string
				if err := frows.Scan(&from, &table, &onDelete); err != nil {
					t.Fatal(err)
				}
				fks[from] = table + "/" + onDelete
			}
			frows.Close()
			if len(fks) != 2 || fks["user_id"] != "users/CASCADE" || fks["recipe_id"] != "recipes/CASCADE" {
				t.Errorf("外部キー = %v、期待 user_id→users/CASCADE・recipe_id→recipes/CASCADE の 2 つだけ", fks)
			}
			ts := formatTS(e.clock.Now())
			e.exec(t, "INSERT INTO "+tb+" (user_id, recipe_id, created_at) VALUES (?, ?, ?)", e.a.id, e.r, ts)
			for name, args := range map[string][]any{"2 重": {e.a.id, e.r, ts}, "ないレシピ": {e.a.id, 999999, ts}, "ない利用者": {999999, e.r, ts}} {
				if _, err := e.store.DB().Exec("INSERT INTO "+tb+" (user_id, recipe_id, created_at) VALUES (?, ?, ?)", args...); err == nil {
					t.Errorf("%s の行を DB が受け入れた", name)
				}
			}
			if n := e.count(t, "SELECT COUNT(*) FROM "+tb); n != 1 {
				t.Errorf("%s = %d 行、期待 1", tb, n)
			}
			// 利用者を（手で）消すと、その人の行も消える（ON DELETE CASCADE。FL6 と同じ形）
			e.exec(t, "DELETE FROM users WHERE id = ?", e.a.id)
			if n := e.count(t, "SELECT COUNT(*) FROM "+tb); n != 0 {
				t.Errorf("利用者を消したのに %s の行が %d 行残った", tb, n)
			}
		})
	}
}

// 前の形の DB（wants・staples がない）を開くと表が足される（2 回開いても同じ）。途中で失敗したら、第 3 段階の表は 1 つも残らない
func TestMine_MR20_Migration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ {
		e := openTestEnvAt(t, path)
		for _, tb := range mrNewTables {
			if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", tb); n != 1 {
				t.Errorf("%d 回目：表 %s が %d 個、期待 1", round, tb, n)
			}
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
			t.Errorf("%d 回目：既存のレシピが %d 件、期待 1", round, n)
		}
		e.store.Close()
	}
	// 失敗：同じ名前の「表」があるので索引を作れない。索引の名前は、移行の最初（cooks_recipe_result）と最後（write_log_user_kind_created）の 2 通り。
	// 3-1 の表も wants・staples も、1 つも残らない（1 つのトランザクション）
	for _, clash := range []string{"cooks_recipe_result", "write_log_user_kind_created"} {
		path2 := filepath.Join(t.TempDir(), "old-"+clash+".db")
		makeOldDB(t, path2,
			`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
			`CREATE TABLE `+clash+` (x INTEGER)`)
		if s, err := OpenStore(fileDSN(path2)); err == nil {
			s.Close()
			t.Fatalf("%s：失敗するはずの移行が成功した", clash)
		}
		raw, err := sql.Open("sqlite", fileDSN(path2))
		if err != nil {
			t.Fatal(err)
		}
		for _, tb := range append(append([]string{}, cookTables...), mrNewTables...) {
			var n int
			if err := raw.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", tb).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n != 0 {
				t.Errorf("%s：失敗したのに表 %s が残った", clash, tb)
			}
		}
		raw.Close()
	}
}

// ---------------------------------------------------------------------------
// MR21：アクセスログの道の名前
// ---------------------------------------------------------------------------

// MR21：新しい 6 つの道の route 名（{id} の形。名前は logging.go の既存の命名に合わせた）。ほかの形（末尾の / ・大文字・複数形のちがい・
// 読めない番号）は routeUnmatch。2 つの道が同じ名前にならない
func TestMine_MR21_RouteOfNames(t *testing.T) {
	cases := []struct{ path, want string }{
		{"/api/me/revenge-waiting", "/api/me/revenge-waiting"},
		{"/api/me/staples", "/api/me/staples"},
		{"/api/me/wants", "/api/me/wants"},
		{"/api/recipes/5/staple", "/api/recipes/{id}/staple"},
		{"/api/recipes/5/want", "/api/recipes/{id}/want"},
		{"/api/cooks/3/dismiss", "/api/cooks/{id}/dismiss"},
		// ほかの形は routeUnmatch
		{"/api/me/revenge-waiting/", routeUnmatch},
		{"/api/me/revenge-waiting/x", routeUnmatch},
		{"/api/me/Revenge-waiting", routeUnmatch},
		{"/api/me/staples/", routeUnmatch},
		{"/api/me/Staples", routeUnmatch},
		{"/api/me/staple", routeUnmatch},
		{"/api/me/wants/", routeUnmatch},
		{"/api/me/Wants", routeUnmatch},
		{"/api/me/want", routeUnmatch},
		{"/api/recipes/abc/staple", routeUnmatch},
		{"/api/recipes/0/staple", routeUnmatch},
		{"/api/recipes/5/staples", routeUnmatch},
		{"/api/recipes/5/staple/", routeUnmatch},
		{"/api/recipes/5/Staple", routeUnmatch},
		{"/api/recipes/abc/want", routeUnmatch},
		{"/api/recipes/0/want", routeUnmatch},
		{"/api/recipes/5/wants", routeUnmatch},
		{"/api/recipes/5/want/", routeUnmatch},
		{"/api/recipes/5/Want", routeUnmatch},
		{"/api/cooks/abc/dismiss", routeUnmatch},
		{"/api/cooks/0/dismiss", routeUnmatch},
		{"/api/cooks/3/dismissed", routeUnmatch},
		{"/api/cooks/3/dismiss/", routeUnmatch},
		{"/api/cooks/3/Dismiss", routeUnmatch},
	}
	for _, c := range cases {
		if got := routeOf(c.path); got != c.want {
			t.Errorf("routeOf(%q) = %q、期待 %q", c.path, got, c.want)
		}
	}
	seen := map[string]string{}
	for _, c := range cases {
		if c.want == routeUnmatch {
			continue
		}
		if p, ok := seen[c.want]; ok && p != c.path {
			t.Errorf("道 %q と %q が同じ名前 %q", p, c.path, c.want)
		}
		seen[c.want] = c.path
	}
}

// 「ある」の対：今までの道の名前は変わらない（新しい道を足して、既存の読み分けを壊していない）
func TestMine_MR21_ExistingRouteNamesUnchanged(t *testing.T) {
	for path, want := range map[string]string{
		"/api/me/stories":      "/api/me/stories",
		"/api/me/received":     "/api/me/received",
		"/api/recipes":         "/api/recipes",
		"/api/recipes/5":       "/api/recipes/{id}",
		"/api/recipes/5/cooks": "/api/recipes/{id}/cooks",
		"/api/recipes/5/tips":  "/api/recipes/{id}/tips",
		"/api/recipes/5/diff":  "/api/recipes/{id}/diff",
		"/api/cooks/3":         "/api/cooks/{id}",
		"/api/cooks/3/tip":     "/api/cooks/{id}/tip",
		"/api/tips/7/thanks":   "/api/tips/{id}/thanks",
	} {
		if got := routeOf(path); got != want {
			t.Errorf("routeOf(%q) = %q、期待 %q", path, got, want)
		}
	}
}

// MR21（HTTP 越し）：アクセスログの route が、新しい道の名前（?before= 付きも・400・401・405 のときも）。unmatched にならない。
// 読めない番号・ちがう下の道は routeUnmatch（404）
func TestMine_MR21_RouteInAccessLog(t *testing.T) {
	buf := lgCapture(t) // NewHandler が差しかえ後のログを取るよう、環境より先に
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	cases := []struct {
		method, target, token string
		status                int
		route                 string
	}{
		{"GET", "/api/me/revenge-waiting", e.a.access, 200, "/api/me/revenge-waiting"},
		{"GET", "/api/me/revenge-waiting?before=99999", e.a.access, 200, "/api/me/revenge-waiting"},
		{"GET", "/api/me/revenge-waiting?before=abc", e.a.access, 400, "/api/me/revenge-waiting"},
		{"GET", "/api/me/revenge-waiting", "", 401, "/api/me/revenge-waiting"},
		{"POST", "/api/me/revenge-waiting", e.a.access, 405, "/api/me/revenge-waiting"},
		{"GET", "/api/me/staples", e.a.access, 200, "/api/me/staples"},
		{"GET", "/api/me/wants", e.a.access, 200, "/api/me/wants"},
		{"GET", "/api/me/wants?before=1-2", e.a.access, 200, "/api/me/wants"},
		{"PUT", fmt.Sprintf("/api/recipes/%d/staple", e.r), e.a.access, 204, "/api/recipes/{id}/staple"},
		{"DELETE", fmt.Sprintf("/api/recipes/%d/staple", e.r), e.a.access, 204, "/api/recipes/{id}/staple"},
		{"PUT", fmt.Sprintf("/api/recipes/%d/want", e.r), e.a.access, 204, "/api/recipes/{id}/want"},
		{"DELETE", fmt.Sprintf("/api/recipes/%d/want", e.r), e.a.access, 204, "/api/recipes/{id}/want"},
		{"GET", fmt.Sprintf("/api/recipes/%d/want", e.r), e.a.access, 405, "/api/recipes/{id}/want"},
		{"PUT", fmt.Sprintf("/api/cooks/%d/dismiss", c1), e.a.access, 204, "/api/cooks/{id}/dismiss"},
		{"DELETE", fmt.Sprintf("/api/cooks/%d/dismiss", c1), e.a.access, 204, "/api/cooks/{id}/dismiss"},
		{"PUT", "/api/recipes/abc/staple", e.a.access, 404, routeUnmatch},
		{"PUT", "/api/cooks/abc/dismiss", e.a.access, 404, routeUnmatch},
		{"GET", "/api/me/staples/", e.a.access, 404, routeUnmatch},
	}
	for _, c := range cases {
		buf.Reset()
		assertStatus(t, e.call(c.method, c.target, nil, c.token), c.status)
		acc := lgAccess(lgLines(t, buf))
		if len(acc) != 1 {
			t.Fatalf("%s %s：アクセスログが %d 行", c.method, c.target, len(acc))
		}
		if acc[0]["route"] != c.route {
			t.Errorf("%s %s：route = %v、期待 %q", c.method, c.target, acc[0]["route"], c.route)
		}
	}
}

// ---------------------------------------------------------------------------
// MR22：速さ（計画）
// ---------------------------------------------------------------------------

// mrSearchesByUser は、計画の 1 行が、user_id で引く形（SEARCH … user_id=）か
func mrSearchesByUser(line string) bool {
	line = strings.TrimSpace(line)
	return strings.HasPrefix(line, "SEARCH") && strings.Contains(line, "user_id=")
}

// 見分ける道具の確かめ（悪い例は止まる・良い例は止まらない。planHasFullScan は RV34 のテストが確かめる）
func TestMine_MR22_PlanPredicates(t *testing.T) {
	for line, want := range map[string]bool{
		"SEARCH c USING INDEX cooks_user_recipe (user_id=? AND result=?)": true,
		"SEARCH s USING INDEX sqlite_autoindex_staples_1 (user_id=?)":     true,
		"SEARCH s USING COVERING INDEX staples_user_created (user_id=?)":  true,
		"SCAN cooks":                                                   false,
		"SCAN s USING INDEX staples_user_created":                      false, // user_id で絞らず索引をなめる形
		"SEARCH r USING INTEGER PRIMARY KEY (rowid=?)":                 false,
		"SEARCH l USING INDEX revenge_links_cook_id (cook_id=?)":       false,
		"USE TEMP B-TREE FOR ORDER BY":                                 false,
	} {
		if got := mrSearchesByUser(line); got != want {
			t.Errorf("mrSearchesByUser(%q) = %v、期待 %v", line, got, want)
		}
	}
}

// mrFullScans は、計画 1 つ（行を " / " でつないだ文字）から、表を全部読む行（SCAN）を返す。
// 「WITH」「副問い合わせ」で作った一時の表（計画に CO-ROUTINE <名前>・MATERIALIZE <名前> と出るもの）の読み出し（SCAN <名前>）は、
// 実の表を読まないので数えない（その中で実の表を全部読んでいれば、その SCAN の行が別に出るので見逃さない）
func mrFullScans(plan string) []string {
	lines := strings.Split(plan, " / ")
	derived := map[string]bool{}
	for _, l := range lines {
		l = strings.TrimSpace(l)
		for _, p := range []string{"CO-ROUTINE ", "MATERIALIZE "} {
			if rest, ok := strings.CutPrefix(l, p); ok {
				if f := strings.Fields(rest); len(f) > 0 {
					derived[f[0]] = true
				}
			}
		}
	}
	var bad []string
	for _, l := range lines {
		if !planHasFullScan(l) {
			continue
		}
		if f := strings.Fields(strings.TrimPrefix(strings.TrimSpace(l), "SCAN ")); len(f) > 0 && derived[f[0]] {
			continue
		}
		bad = append(bad, strings.TrimSpace(l))
	}
	return bad
}

// 見分ける道具の確かめ（悪い例は止まる・良い例は止まらない）
func TestMine_MR22_FullScanDetector(t *testing.T) {
	for name, c := range map[string]struct {
		plan string
		want int
	}{
		"実の表を全部読む":                  {"SCAN cooks", 1},
		"索引をなめる":                    {"SCAN c USING COVERING INDEX cooks_recipe_good_id", 1},
		"引く形だけ":                     {"SEARCH c USING INDEX cooks_user_recipe (user_id=?) / SEARCH r USING INTEGER PRIMARY KEY (rowid=?)", 0},
		"WITH の一時の表の読み出しは数えない":       {"CO-ROUTINE latest / SEARCH cooks USING INDEX cooks_user_recipe (user_id=?) / SCAN latest / SEARCH c USING INTEGER PRIMARY KEY (rowid=?)", 0},
		"MATERIALIZE の読み出しは数えない":     {"MATERIALIZE x / SEARCH cooks USING INDEX cooks_user_recipe (user_id=?) / SCAN x", 0},
		"一時の表があっても、中の実の表の SCAN は数える": {"CO-ROUTINE latest / SCAN cooks / SCAN latest", 1},
		"一時の表でない名前の SCAN は数える":       {"CO-ROUTINE latest / SCAN revenge_links / SCAN latest", 1},
		"定数の行":                      {"SCAN CONSTANT ROW", 0},
	} {
		if got := mrFullScans(c.plan); len(got) != c.want {
			t.Errorf("%s：mrFullScans(%q) = %v、期待 %d 行", name, c.plan, got, c.want)
		}
	}
}

// mrAssertPlans は、控えた計画の全部に、表を全部読む形（SCAN）がなく、user_id で引く行（SEARCH … user_id=）が 1 つ以上あることを確かめる
func mrAssertPlans(t *testing.T, label string, plans *[]string, mu *sync.Mutex) {
	t.Helper()
	mu.Lock()
	got := append([]string{}, *plans...)
	mu.Unlock()
	if len(got) == 0 {
		t.Fatalf("%s：計画が 1 つも取れていない（その SQL を流していない）", label)
	}
	searched := false
	for _, p := range got {
		for _, line := range mrFullScans(p) {
			t.Errorf("%s：表を全部読む計画（%s）: %s", label, line, p)
		}
		for _, line := range strings.Split(p, " / ") {
			if mrSearchesByUser(line) {
				searched = true
			}
		}
	}
	if !searched {
		t.Errorf("%s：自分の行を user_id で引く計画（SEARCH … (user_id=?)）がない: %v", label, got)
	}
}

func mrResetPlans(plans *[]string, mu *sync.Mutex) {
	mu.Lock()
	*plans = nil
	mu.Unlock()
}

// MR22：A の fail の記録 10 万件・revenge_links 3 千行（A の分）・ほかの人の記録と revenge_links 各 10 万行のとき、revenge-waiting の計画に
// 全部読む形（SCAN）がなく、自分の記録を user_id で引いている（1 ページ目も before つきも）。統計（ANALYZE）はとらない（本番と同じ）。
// 結果：R の最新の記録（番号が最大の 1 件）が 1 件だけ出る（古い 10 万件の失敗が出ない）
func TestMine_MR22_WaitingPlanHasNoFullScan(t *testing.T) {
	e, plans, mu := newPlanEnvMatching(t, "cooks")
	noRates(t)
	const big = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
		INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at)
		SELECT ?, ?, 'x', 'fail', 'taste', '', '2026-11-01T00:00:00Z' FROM n`
	e.exec(t, big, e.a.id, e.r)
	e.exec(t, big, e.b.id, e.r)
	e.exec(t, `INSERT INTO revenge_links (recipe_id, cook_id)
		SELECT 1000000 + id, id FROM cooks WHERE user_id = ? AND result = 'fail' LIMIT 3000`, e.a.id)
	e.exec(t, `INSERT INTO revenge_links (recipe_id, cook_id)
		SELECT 5000000 + id, id FROM cooks WHERE user_id = ? AND result = 'fail'`, e.b.id)
	if n := e.links(t); n < 100000 {
		t.Fatalf("（準備の失敗）revenge_links が %d 行", n)
	}
	latest := int64(e.count(t, "SELECT MAX(id) FROM cooks WHERE user_id = ? AND result = 'fail'", e.a.id))
	for _, query := range []string{"", fmt.Sprintf("?before=%d", latest+1)} {
		mrResetPlans(plans, mu)
		items := storyItems(t, e.mrWaiting(e.a.access, query))
		if len(items) != 1 || asInt(dig(items[0], "cook", "id")) != latest {
			t.Fatalf("query=%q：リベンジ待ち = %v、期待 R の最新の 1 件（cook.id=%d）だけ", query, items, latest)
		}
		mrAssertPlans(t, fmt.Sprintf("revenge-waiting query=%q", query), plans, mu)
	}
}

// MR22：A の定番 200・作りたい 200（B は自分のレシピ 10 万件に、定番・作りたいを 10 万行ずつ）のとき、一覧の計画に全部読む形がなく、
// user_id で引いている（1 ページ目も before つきも）。結果は 20 件ずつ（同じ秒なのでレシピの番号の大きい順）
func TestMine_MR22_MarkListPlansHaveNoFullScan(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e, plans, mu := newPlanEnvMatching(t, k.many)
			noRates(t)
			ts := formatTS(e.clock.Now())
			e.fillRecipes(t, e.b.id, 100000)
			e.exec(t, "INSERT INTO "+k.many+" (user_id, recipe_id, created_at) SELECT ?, id, ? FROM recipes WHERE user_id = ?", e.b.id, ts, e.b.id)
			e.exec(t, "INSERT INTO "+k.many+" (user_id, recipe_id, created_at) SELECT ?, id, ? FROM recipes WHERE user_id = ? ORDER BY id LIMIT 200", e.a.id, ts, e.b.id)
			if n := e.mrRows(t, k, e.a.id); n != mrLimit {
				t.Fatalf("（準備の失敗）A の行 = %d", n)
			}
			mrResetPlans(plans, mu)
			items, next := storyPage(t, e.mrList(k, e.a.access, ""))
			if len(items) != 20 || next == nil {
				t.Fatalf("1 ページ目 = %d 件・nextBefore = %v、期待 20 件と目印", len(items), next)
			}
			mrAssertPlans(t, k.many+" 1 ページ目", plans, mu)
			cursor, _ := next.(string)
			mrResetPlans(plans, mu)
			if got := storyItems(t, e.mrList(k, e.a.access, "?before="+cursor)); len(got) != 20 {
				t.Fatalf("2 ページ目 = %d 件、期待 20", len(got))
			}
			mrAssertPlans(t, k.many+" before つき", plans, mu)
		})
	}
}

// ---------------------------------------------------------------------------
// MR22：リベンジ待ちが、自分の fail の記録を「全部集計してから」絞らないこと（読む行数の上限）
// ---------------------------------------------------------------------------

// mrWalkBounded は、計画 1 つ（行を " / " でつないだ文字）に、「自分の fail の記録を新しい順に索引でたどる」行があり、
// その読む範囲が番号の両側で区切られている（user_id=? AND id>? AND id<?）か。片側だけ（id<? のみ）は、古いほうへ際限なく読める形なので false
func mrWalkBounded(plan string) bool {
	for _, l := range strings.Split(plan, " / ") {
		l = strings.TrimSpace(l)
		if strings.HasPrefix(l, "SEARCH") && strings.Contains(l, "cooks_user_fail_id") &&
			strings.Contains(l, "user_id=?") && strings.Contains(l, "id>") && strings.Contains(l, "id<") {
			return true
		}
	}
	return false
}

// mrAggregatesAll は、計画 1 つに、自分の記録を全部集める形（GROUP BY の一時の表・レシピごとの最新を先に作る WITH・並べ直しの一時の表）があるか。
// 索引の並びのまま 20 件で止まれる形には、並べ直しの一時の表（USE TEMP B-TREE FOR ORDER BY）は出ない
func mrAggregatesAll(plan string) bool {
	return strings.Contains(plan, "GROUP BY") || strings.Contains(plan, "CO-ROUTINE latest") || strings.Contains(plan, "USE TEMP B-TREE FOR ORDER BY")
}

// 見分ける道具の確かめ（悪い例は止まる・良い例は止まらない）
func TestMine_MR22_WaitingPlanDetectors(t *testing.T) {
	for name, c := range map[string]struct {
		plan             string
		bounded, aggrAll bool
	}{
		"両側を区切った索引の走査": {"SEARCH c USING INDEX cooks_user_fail_id (user_id=? AND id>? AND id<?) / CORRELATED SCALAR SUBQUERY 1", true, false},
		"片側だけ（際限なく読める）": {"SEARCH c USING INDEX cooks_user_fail_id (user_id=? AND id<?)", false, false},
		"別の索引":          {"SEARCH c USING INDEX cooks_user_recipe (user_id=? AND id>? AND id<?)", false, false},
		"全部読む":          {"SCAN cooks", false, false},
		"GROUP BY の一時の表": {"CO-ROUTINE x / SEARCH cooks USING INDEX cooks_user_recipe (user_id=?) / USE TEMP B-TREE FOR GROUP BY", false, true},
		"WITH latest":   {"CO-ROUTINE latest / SCAN latest", false, true},
		"並べ直しの一時の表":     {"SEARCH c USING INDEX cooks_user_recipe (user_id=?) / USE TEMP B-TREE FOR ORDER BY", false, true},
		"空":             {"", false, false},
	} {
		if got := mrWalkBounded(c.plan); got != c.bounded {
			t.Errorf("%s：mrWalkBounded(%q) = %v、期待 %v", name, c.plan, got, c.bounded)
		}
		if got := mrAggregatesAll(c.plan); got != c.aggrAll {
			t.Errorf("%s：mrAggregatesAll(%q) = %v、期待 %v", name, c.plan, got, c.aggrAll)
		}
	}
}

// MR22：リベンジ待ちの索引 cooks_user_fail_id が、前の版の DB にも足され（2 回開いても同じ）、列の並びが user_id, id, recipe_id, dismissed_at で、
// result='fail' の行だけの部分索引であること（並びを変える・部分索引でなくすと、歩く形が並べ直し・good の行まで読む形になる）
func TestMine_MR22_FailIndexShape(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ {
		e := openTestEnvAt(t, path)
		rows, err := e.store.DB().Query("SELECT name FROM pragma_index_info('cooks_user_fail_id') ORDER BY seqno")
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
		if got := strings.Join(cols, ","); got != "user_id,id,recipe_id,dismissed_at" {
			t.Errorf("%d 回目：索引 cooks_user_fail_id の列 = %q、期待 user_id,id,recipe_id,dismissed_at", round, got)
		}
		if def := e.queryString(t, "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'cooks_user_fail_id'"); !strings.Contains(def, "WHERE result = 'fail'") {
			t.Errorf("%d 回目：索引 cooks_user_fail_id が result='fail' の部分索引でない: %q", round, def)
		}
		e.store.Close()
	}
}

// MR22：窓（waitingWindow）の大きさをどう変えても、リベンジ待ちの結果は同じ（歩く形・全部集計する形・その切りかえ）。
// A の fail の記録 80 件を 9 つのレシピに散らす（古い失敗が多く「最新でない」）・good をはさむ・最新の一部を外す・古い失敗の一部も外す・
// B の記録をまぜる・物語が成立したもの 1 件。期待は、DB の行から Go で作る（レシピごとの最新・外されていない・成立していない・番号の大きい順）。
// 窓は 1・2・3・7・25・1000 件（窓より記録が多い・少ない・ちょうどの場面）で、全ページを読んで、期待と完全に同じ並び・同じ区切りか
func TestMine_MR22_WaitingSameResultForAnyWindow(t *testing.T) {
	e := newRvEnv(t)
	cFormed := e.failCook(t, e.a.access, e.r)
	v := e.mustRevenge(t, e.a.access, e.r, cFormed)
	e.goodCook(t, e.a.access, v) // 物語が成立 → リベンジ待ちから外れる
	for i := 0; i < 200; i++ {
		recipe := 2000 + (i*7)%37 // 37 のレシピに散らす（7 と 37 は互いに素なので、200 件のあいだに 37 全部が出る）
		e.exec(t, `INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at)
			VALUES (?, ?, 'x', 'fail', 'taste', '', '2026-11-01T00:00:00Z')`, e.a.id, recipe)
		if i%5 == 0 { // good をはさむ（fail の最新の判定には数えない）
			e.exec(t, `INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at)
				VALUES (?, ?, 'x', 'good', '', '', '2026-11-01T00:00:00Z')`, e.a.id, recipe)
		}
		if i%4 == 0 { // B の記録をまぜる
			e.exec(t, `INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at)
				VALUES (?, ?, 'x', 'fail', 'taste', '', '2026-11-01T00:00:00Z')`, e.b.id, recipe)
		}
	}
	// 外す：番号が 5 の倍数の fail（最新も古いものも）
	e.exec(t, `UPDATE cooks SET dismissed_at = '2026-11-02T00:00:00Z' WHERE user_id = ? AND result = 'fail' AND id % 5 = 0 AND id <> ?`, e.a.id, cFormed)

	// 期待：DB の行から作る
	type row struct {
		id, recipe int64
		dismissed  bool
	}
	var rows []row
	q, err := e.store.db.Query(`SELECT id, recipe_id, dismissed_at IS NOT NULL FROM cooks WHERE user_id = ? AND result = 'fail' ORDER BY id`, e.a.id)
	if err != nil {
		t.Fatal(err)
	}
	for q.Next() {
		var r row
		if err := q.Scan(&r.id, &r.recipe, &r.dismissed); err != nil {
			t.Fatal(err)
		}
		rows = append(rows, r)
	}
	q.Close()
	latest := map[int64]int64{}
	for _, r := range rows {
		latest[r.recipe] = r.id // 番号の昇順に読むので、最後に入るのが最新
	}
	var want []int64
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		if latest[r.recipe] == r.id && !r.dismissed && r.id != cFormed {
			want = append(want, r.id)
		}
	}
	if len(want) < 22 || len(want) > 37 {
		t.Fatalf("（準備の失敗）期待の件数 = %d（20 件の区切りをまたぐ 22 件以上・レシピの数 37 以下のはず）", len(want))
	}
	for _, w := range []int{1, 2, 3, 7, 25, 1000} {
		swapVar(t, &waitingWindow, w)
		for _, query := range []string{"", fmt.Sprintf("?before=%d", want[2])} {
			expect := want
			if query != "" {
				expect = want[3:] // before は番号より前だけ
			}
			var got []int64
			next := query
			for page := 0; page < 20 && next != "-"; page++ {
				items, nb := storyPage(t, e.mrWaiting(e.a.access, next))
				for _, it := range items {
					got = append(got, asInt(dig(it, "cook", "id")))
				}
				if nb == nil {
					next = "-"
				} else {
					next = "?before=" + cursorString(nb)
				}
			}
			if !idsEqual(got, expect) {
				t.Errorf("窓 %d・query=%q：cook.id = %v、期待 %v", w, query, got, expect)
			}
		}
	}
	// 20 件ずつの区切りも同じ（窓が小さくても、1 ページは 20 件・目印は 20 件目の番号）
	swapVar(t, &waitingWindow, 2)
	if items, nb := storyPage(t, e.mrWaiting(e.a.access, "")); len(items) != 20 || nb == nil || cursorString(nb) != fmt.Sprint(want[19]) {
		t.Errorf("窓 2：%d 件・nextBefore = %v、期待 20 件・%d", len(items), nb, want[19])
	}
}

// MR22：自分の fail の記録が別々のレシピに 6 万件あっても、1 ページ目も before つきも、全部を集計する計画を使わず（計画に GROUP BY がない）、
// 番号の両側を区切った索引の走査で 20 件を読む（前の形は、レシピごとの最新を全レシピぶん作ってから絞り、6 万件で目安の 100 ms を超えた）。
// 結果は、番号の大きい順の 20 件（どれも別々のレシピの最新）で、nextBefore は最後の番号
func TestMine_MR22_WaitingDoesNotAggregateAllRows(t *testing.T) {
	e, plans, mu := newPlanEnvMatching(t, "cooks")
	noRates(t)
	e.exec(t, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60000)
		INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at)
		SELECT ?, 1000000 + i, 'x', 'fail', 'taste', '', '2026-11-01T00:00:00Z' FROM n`, e.a.id)
	top := int64(e.count(t, "SELECT MAX(id) FROM cooks WHERE user_id = ?", e.a.id))
	for _, query := range []string{"", fmt.Sprintf("?before=%d", top-30000)} {
		mrResetPlans(plans, mu)
		items, next := storyPage(t, e.mrWaiting(e.a.access, query))
		if len(items) != 20 || next == nil {
			t.Fatalf("query=%q：%d 件・nextBefore = %v、期待 20 件と目印", query, len(items), next)
		}
		first := top
		if query != "" {
			first = top - 30001
		}
		for i, it := range items {
			if got := asInt(dig(it, "cook", "id")); got != first-int64(i) {
				t.Fatalf("query=%q：%d 件目の cook.id = %d、期待 %d（番号の大きい順）", query, i+1, got, first-int64(i))
			}
		}
		mu.Lock()
		got := append([]string{}, *plans...)
		mu.Unlock()
		bounded := false
		for _, p := range got {
			if mrAggregatesAll(p) {
				t.Errorf("query=%q：自分の記録を全部集計する計画: %s", query, p)
			}
			if mrWalkBounded(p) {
				bounded = true
			}
		}
		if !bounded {
			t.Errorf("query=%q：番号の両側を区切った索引の走査（cooks_user_fail_id (user_id=? AND id>? AND id<?)）がない: %v", query, got)
		}
	}
}

// ---------------------------------------------------------------------------
// 文言：設計書 8 節の表と、本物のサーバーの detail
// ---------------------------------------------------------------------------

const mrLimitTextMarker = "`collection_limit` の返事の文言"

// mrParseDetailTable は、doc の中の marker を含む行より後ろにある最初の表（| 種類 | detail |）を読んで、種類 → detail にする。
// 見出し行と区切り行（| --- | --- |）は数えない。表がなければ ok=false
func mrParseDetailTable(doc, marker string) (map[string]string, bool) {
	lines := strings.Split(strings.ReplaceAll(doc, "\r", ""), "\n")
	start := -1
	for i, ln := range lines {
		if strings.Contains(ln, marker) {
			start = i + 1
			break
		}
	}
	if start < 0 {
		return nil, false
	}
	for start < len(lines) && strings.TrimSpace(lines[start]) == "" {
		start++
	}
	out := map[string]string{}
	rowNo := 0
	for _, ln := range lines[start:] {
		ln = strings.TrimSpace(ln)
		if !strings.HasPrefix(ln, "|") {
			break
		}
		rowNo++
		if rowNo <= 2 { // 見出し行（| 種類 | detail |）と区切り行（| --- | --- |）
			continue
		}
		cells := strings.Split(strings.Trim(ln, "|"), "|")
		if len(cells) != 2 {
			return nil, false
		}
		out[strings.TrimSpace(cells[0])] = strings.TrimSpace(cells[1])
	}
	return out, rowNo > 2
}

// mrCheckLimitTexts は、設計書 doc の「collection_limit の返事の文言」の表が、want（種類 → detail）とちょうど同じか、
// 8 節の「1 人の持てる数」の行が「作りたい N・定番 N」か、文言の数が N と同じかを調べて、食いちがいを文で返す（なければ空）
func mrCheckLimitTexts(doc string, want map[string]string, limit int) []string {
	var problems []string
	table, ok := mrParseDetailTable(doc, mrLimitTextMarker)
	if !ok {
		return []string{"設計書に「" + mrLimitTextMarker + "」の表がない（または読めない）"}
	}
	kinds := make([]string, 0, len(want))
	for k := range want {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	for _, k := range kinds {
		got, has := table[k]
		switch {
		case !has:
			problems = append(problems, "表に「"+k+"」の行がない")
		case got != want[k]:
			problems = append(problems, fmt.Sprintf("「%s」の文言が食いちがう\n  設計書 %s\n  期待   %s", k, got, want[k]))
		}
		if !strings.Contains(want[k], fmt.Sprintf("%d 件までです", limit)) {
			problems = append(problems, fmt.Sprintf("「%s」の期待の文言に「%d 件までです」がない（数が上限と食いちがう）", k, limit))
		}
	}
	if len(table) != len(want) {
		problems = append(problems, fmt.Sprintf("表の行が %d 行、期待 %d 行（ちょうど）", len(table), len(want)))
	}
	if needle := fmt.Sprintf("作りたい %d・定番 %d", limit, limit); !strings.Contains(doc, needle) {
		problems = append(problems, "設計書 8 節の「1 人の持てる数」の行に「"+needle+"」がない")
	}
	return problems
}

// 設計書を読む部品は、悪い例で止まる（良い例は止まらない）
func TestMine_Docs_LimitTextCheckerStopsBadDocs(t *testing.T) {
	want := map[string]string{"作りたい": mrMsgWant, "定番": mrMsgStaple}
	doc := func(rows string, limits string, heading string) string {
		return "# 8. 上限\n\n| 1 人の持てる数 | " + limits + " | 429 |\n\n- **" + heading + "**（説明）：\n\n" +
			"| 種類 | detail |\n| --- | --- |\n" + rows + "\n- 次の箇条\n"
	}
	goodRows := "| 作りたい | " + mrMsgWant + " |\n| 定番 | " + mrMsgStaple + " |\n"
	goodLimits := "お気に入り 1,000・作りたい 200・定番 200・フォロー 500"
	if got := mrCheckLimitTexts(doc(goodRows, goodLimits, mrLimitTextMarker), want, 200); len(got) != 0 {
		t.Fatalf("良い例が止まった: %v", got)
	}
	bads := map[string]string{
		"見出しがない":     doc(goodRows, goodLimits, "ほかの見出し"),
		"定番の行がない":    doc("| 作りたい | "+mrMsgWant+" |\n", goodLimits, mrLimitTextMarker),
		"文言のちがい":     doc("| 作りたい | "+mrMsgWant+" |\n| 定番 | "+strings.Replace(mrMsgStaple, "200 件", "199 件", 1)+" |\n", goodLimits, mrLimitTextMarker),
		"余分な行":       doc(goodRows+"| お気に入り | x |\n", goodLimits, mrLimitTextMarker),
		"上限の行の数がちがう": doc(goodRows, "お気に入り 1,000・作りたい 100・定番 200・フォロー 500", mrLimitTextMarker),
		"表の行が壊れている":  doc("| 作りたい | a | b |\n", goodLimits, mrLimitTextMarker),
	}
	for name, d := range bads {
		if got := mrCheckLimitTexts(d, want, 200); len(got) == 0 {
			t.Errorf("悪い例「%s」が止まらない", name)
		}
	}
	// 期待の文言の数が上限とずれていても止まる（want 側のずれ）
	if got := mrCheckLimitTexts(doc(goodRows, goodLimits, mrLimitTextMarker), want, 300); len(got) == 0 {
		t.Errorf("上限 300 と文言の 200 件のずれが止まらない")
	}
}

// 設計書 8 節の表が、このテストの文言（mrMsgWant・mrMsgStaple）と上限の数 mrLimit とちょうど同じ（設計書と、テストが持つ値のずれを止める）
func TestMine_Docs_LimitTextsMatchDesign(t *testing.T) {
	want := map[string]string{"作りたい": mrMsgWant, "定番": mrMsgStaple}
	for _, p := range mrCheckLimitTexts(readStage3Design(t), want, mrLimit) {
		t.Error(p)
	}
}

// 本物のサーバーの detail が、設計書の表の文言とちょうど同じ（上限ちょうどの 201 件目の PUT）。文言は設計書の表から読む
// （このテストの文字ではなく、設計書そのもの。コードの側が食いちがうと落ちる）
func TestMine_Docs_LimitDetailMatchesDesign(t *testing.T) {
	table, ok := mrParseDetailTable(readStage3Design(t), mrLimitTextMarker)
	if !ok {
		t.Fatalf("設計書に「%s」の表がない", mrLimitTextMarker)
	}
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			text, has := table[k.label]
			if !has {
				t.Fatalf("設計書の表に「%s」の行がない: %v", k.label, table)
			}
			e := newRvEnv(t)
			ids := mrFiller(t, e, mrLimit+1)
			e.mrSeedRows(t, k, e.a.id, ids[:mrLimit], e.clock.Now())
			assertLimit(t, e.mrMark(k, "PUT", e.a.access, ids[mrLimit]), "collection_limit", text, retryNone)
		})
	}
}
