package main

// 第 3 段階 3-2 の PR ②：リベンジ版のサーバーの周りの「落ちるテスト」。
//   - RV31：戻し・バックアップの表の一覧に revenge_links があること／表の作り・前の版の DB の移行
//     （scripts/test の R43 系列は shell のテストで、実装担当が足す。ここは Go から見える「表の一覧」だけ）
//   - RV33：アクセスログの道の名前（logging.go の routeOf。書き方は tips_route_test.go と同じ）
//   - RV34：速さ：stories が、自分の分だけを引く計画（全表の走査にならない）。書き方は tips_index_test.go の計画の見方に合わせ、
//     本番と同じく統計（ANALYZE）なしで見る。測った秒の数は実装のあとに docs/api-design-stage3.md の 4 節「速さ（測った数）」へ足す
//   - RV32（壊れた入力の一括テスト）は backend/broken_inputs_sweep_test.go の bsRoutes に行を足し、アレンジの投稿の本文（bsArrange）に revengeOf を入れてある
// 決まりの本体は docs/api-design-stage3.md の 2 節の表・12 節「戻したとき」・3 節「物語を読む」の「速さ」の箇条。

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// ---------------------------------------------------------------------------
// RV31：戻し・バックアップの表の一覧
// ---------------------------------------------------------------------------

// scriptArrays は、scripts/restore.sh・backup.sh から、名前の一覧（シェルの配列）を読む
func scriptArrays(t *testing.T, script string, names ...string) map[string][]string {
	t.Helper()
	path := filepath.Join("..", "scripts", script)
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s を読めない: %v", path, err)
	}
	out := map[string][]string{}
	for _, n := range names {
		arr, ok := shellArray(string(body), n)
		if !ok {
			t.Fatalf("%s に %s=(...) がない", script, n)
		}
		out[n] = arr
	}
	return out
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// RV31：ADDED_LATER_TABLES（古いバックアップにない表）に revenge_links がある・REQUIRED_TABLES には入れない・番号を進める表（SEQ_TABLES）にも入れない
// （revenge_links は番号を持たない）。「ある」の対：読み方が合っているか、すでに入っている tip_thanks・cooks で確かめる
func TestRevenge_RV31_ScriptTableLists(t *testing.T) {
	for _, script := range []string{"restore.sh", "backup.sh"} {
		got := scriptArrays(t, script, "REQUIRED_TABLES", "ADDED_LATER_TABLES")
		if !contains(got["ADDED_LATER_TABLES"], "tip_thanks") || !contains(got["REQUIRED_TABLES"], "users") {
			t.Fatalf("%s：一覧の読み方がおかしい（tip_thanks が ADDED_LATER_TABLES に、users が REQUIRED_TABLES にあるはず）: %v", script, got)
		}
		if !contains(got["ADDED_LATER_TABLES"], "revenge_links") {
			t.Errorf("%s の ADDED_LATER_TABLES に revenge_links がない（足す前の古いバックアップにはない表なので、必須にはしない）: %v", script, got["ADDED_LATER_TABLES"])
		}
		if contains(got["REQUIRED_TABLES"], "revenge_links") {
			t.Errorf("%s の REQUIRED_TABLES に revenge_links がある（古いバックアップを戻せなくなる）", script)
		}
	}
	seq := scriptArrays(t, "restore.sh", "SEQ_TABLES")["SEQ_TABLES"]
	if !contains(seq, "cooks") {
		t.Fatalf("SEQ_TABLES の読み方がおかしい（cooks があるはず）: %v", seq)
	}
	if contains(seq, "revenge_links") {
		t.Errorf("SEQ_TABLES に revenge_links がある（番号を持たない表は入れない）: %v", seq)
	}
}

// 表の作り：recipe_id が主キー・cook_id・外部キーなし（レシピ・記録を消しても行を残す。設計書の 2 節の表と 3 節の箇条）。
// 前の版の DB を開くと表ができ、2 回開いても同じ
func TestRevenge_RV31_TableSchemaAndMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ {
		e := openTestEnvAt(t, path)
		if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'revenge_links'"); n != 1 {
			t.Fatalf("%d 回目：表 revenge_links がない（前の版の DB を開いたら作る）", round)
		}
		cols := e.queryString(t, "SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_table_info('revenge_links') ORDER BY name)")
		if cols != "cook_id,recipe_id" {
			t.Errorf("%d 回目：列 = %s、期待 cook_id,recipe_id", round, cols)
		}
		if pk := e.queryString(t, "SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_table_info('revenge_links') WHERE pk > 0)"); pk != "recipe_id" {
			t.Errorf("%d 回目：主キー = %s、期待 recipe_id（1 レシピに 1 行）", round, pk)
		}
		if n := e.count(t, "SELECT COUNT(*) FROM pragma_foreign_key_list('revenge_links')"); n != 0 {
			t.Errorf("%d 回目：外部キーが %d 個ある（レシピ・記録を消しても行を残すため付けない）", round, n)
		}
		// 主キー：同じ recipe_id の 2 行目は DB が断る（「ある」の対：別の recipe_id は入る）
		e.exec(t, "INSERT INTO revenge_links (recipe_id, cook_id) VALUES (10, 1)")
		e.exec(t, "INSERT INTO revenge_links (recipe_id, cook_id) VALUES (11, 1)")
		if _, err := e.store.DB().Exec("INSERT INTO revenge_links (recipe_id, cook_id) VALUES (10, 2)"); err == nil {
			t.Errorf("%d 回目：同じ recipe_id の 2 行目が入った", round)
		}
		e.exec(t, "DELETE FROM revenge_links")
		e.store.Close()
	}
}

// ---------------------------------------------------------------------------
// RV33：アクセスログの道の名前
// ---------------------------------------------------------------------------

// RV33：/api/me/stories の route 名。ほかの形（末尾の / ・大文字）は routeUnmatch。「ある」の対：届いたことの名前は今までどおり
func TestRevenge_RV33_RouteOfName(t *testing.T) {
	cases := []struct{ path, want string }{
		{"/api/me/stories", "/api/me/stories"},
		{"/api/me/received", "/api/me/received"},
		{"/api/me/stories/", routeUnmatch},
		{"/api/me/stories/x", routeUnmatch},
		{"/api/me/Stories", routeUnmatch},
		{"/api/me/story", routeUnmatch},
	}
	for _, c := range cases {
		if got := routeOf(c.path); got != c.want {
			t.Errorf("routeOf(%q) = %q、期待 %q", c.path, got, c.want)
		}
	}
	if routeOf("/api/me/stories") == routeOf("/api/me/received") {
		t.Errorf("stories と received が同じ名前になっている")
	}
}

// RV33（HTTP 越し）：アクセスログの route が /api/me/stories（?before= つきも・405 のときも）。unmatched にならない
func TestRevenge_RV33_RouteInAccessLog(t *testing.T) {
	buf := lgCapture(t) // NewHandler が差しかえ後のログを取るよう、環境より先に
	e := newRvEnv(t)
	cases := []struct {
		method, target, token string
		status                int
		route                 string
	}{
		{"GET", "/api/me/stories", e.a.access, 200, "/api/me/stories"},
		{"GET", "/api/me/stories?before=5", e.a.access, 200, "/api/me/stories"},
		{"GET", "/api/me/stories?before=abc", e.a.access, 400, "/api/me/stories"},
		{"GET", "/api/me/stories", "", 401, "/api/me/stories"},
		{"POST", "/api/me/stories", e.a.access, 405, "/api/me/stories"},
		{"GET", "/api/me/stories/", e.a.access, 404, routeUnmatch},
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
// RV34：速さ（計画）
// ---------------------------------------------------------------------------

// planDriver は、本物の driver を包み、SQL に revenge_links を含む問い合わせが流れるたびに、同じ文の EXPLAIN QUERY PLAN を取って控える
// （本番のコードの名前は使わない。HTTP の道を通ったときの本物の SQL の計画を見る）
type planDriver struct {
	inner driver.Driver
	mu    *sync.Mutex
	plans *[]string
	match string // この文字を含む SQL の計画だけ控える（空なら "revenge_links"。3-3 の mine_misc_test.go は cooks・staples・wants で使う）
}

func (d planDriver) Open(name string) (driver.Conn, error) {
	c, err := d.inner.Open(name)
	if err != nil {
		return nil, err
	}
	return &planConn{inner: c, d: d}, nil
}

type planConn struct {
	inner driver.Conn
	d     planDriver
}

func (c *planConn) record(q string, plan string) {
	c.d.mu.Lock()
	defer c.d.mu.Unlock()
	*c.d.plans = append(*c.d.plans, plan)
}

// explain は、q の EXPLAIN QUERY PLAN を、同じ接続で流して 1 つの文字（行を " / " でつなぐ）にする
func (c *planConn) explain(ctx context.Context, q string, args []driver.NamedValue) {
	needle := c.d.match
	if needle == "" {
		needle = "revenge_links"
	}
	if !strings.Contains(q, needle) || strings.HasPrefix(strings.TrimSpace(q), "EXPLAIN") {
		return
	}
	x, ok := c.inner.(driver.QueryerContext)
	if !ok {
		return
	}
	rows, err := x.QueryContext(ctx, "EXPLAIN QUERY PLAN "+q, args)
	if err != nil {
		return
	}
	defer rows.Close()
	var lines []string
	dest := make([]driver.Value, len(rows.Columns()))
	for rows.Next(dest) == nil {
		switch v := dest[len(dest)-1].(type) {
		case string:
			lines = append(lines, v)
		case []byte:
			lines = append(lines, string(v))
		}
	}
	c.record(q, strings.Join(lines, " / "))
}

func (c *planConn) Prepare(q string) (driver.Stmt, error) { return c.inner.Prepare(q) }
func (c *planConn) PrepareContext(ctx context.Context, q string) (driver.Stmt, error) {
	if p, ok := c.inner.(driver.ConnPrepareContext); ok {
		return p.PrepareContext(ctx, q)
	}
	return c.inner.Prepare(q)
}
func (c *planConn) Close() error { return c.inner.Close() }
func (c *planConn) Begin() (driver.Tx, error) { return c.inner.Begin() } //nolint:staticcheck // driver.Conn が要求する古い形
func (c *planConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if b, ok := c.inner.(driver.ConnBeginTx); ok {
		return b.BeginTx(ctx, opts)
	}
	return c.inner.Begin() //nolint:staticcheck
}
func (c *planConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	if x, ok := c.inner.(driver.ExecerContext); ok {
		return x.ExecContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}
func (c *planConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	x, ok := c.inner.(driver.QueryerContext)
	if !ok {
		return nil, driver.ErrSkip
	}
	c.explain(ctx, q, args)
	return x.QueryContext(ctx, q, args)
}
func (c *planConn) Ping(ctx context.Context) error {
	if p, ok := c.inner.(driver.Pinger); ok {
		return p.Ping(ctx)
	}
	return nil
}
func (c *planConn) ResetSession(ctx context.Context) error {
	if r, ok := c.inner.(driver.SessionResetter); ok {
		return r.ResetSession(ctx)
	}
	return nil
}
func (c *planConn) IsValid() bool {
	if v, ok := c.inner.(driver.Validator); ok {
		return v.IsValid()
	}
	return true
}
func (c *planConn) CheckNamedValue(nv *driver.NamedValue) error {
	if v, ok := c.inner.(driver.NamedValueChecker); ok {
		return v.CheckNamedValue(nv)
	}
	return driver.ErrSkip
}

var planDriverSeq int64

// newPlanEnv は、newCountingEnv（arrange_helpers_test.go）と同じ作りで、計画を控える DB の環境を作る
func newPlanEnv(t *testing.T) (*rvEnv, *[]string, *sync.Mutex) {
	t.Helper()
	return newPlanEnvMatching(t, "")
}

// newPlanEnvMatching は、match を含む SQL の計画を控える環境（match が空なら revenge_links）
func newPlanEnvMatching(t *testing.T, match string) (*rvEnv, *[]string, *sync.Mutex) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "plan.db")
	base, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	if err := base.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	tmp, err := sql.Open("sqlite", "")
	if err != nil {
		t.Fatal(err)
	}
	inner := tmp.Driver()
	_ = tmp.Close()
	var plans []string
	var mu sync.Mutex
	name := fmt.Sprintf("sqlite-plan-%d", atomic.AddInt64(&planDriverSeq, 1))
	sql.Register(name, planDriver{inner: inner, mu: &mu, plans: &plans, match: match})
	db, err := sql.Open(name, fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	store := &Store{db: db}
	clock := newFakeClock()
	te := &testEnv{store: store, clock: clock, h: NewHandler(store, clock, testJWTSecret)}
	o := te.signup(t, 1)
	r := asInt(te.mustRecipe(t, o.access, validRecipe())["id"])
	ck := &ckEnv{testEnv: te, o: o, r: r}
	return &rvEnv{ckEnv: ck, a: te.signup(t, 2), b: te.signup(t, 3)}, &plans, &mu
}

// planHasFullScan は、計画の 1 行が、表（または索引）を全部読む形（SCAN <名前>）か。
// 定数の行（SCAN CONSTANT ROW）・副問い合わせの読み出し（SCAN SUBQUERY）は、表を読まないので数えない
func planHasFullScan(line string) bool {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "SCAN ") {
		return false
	}
	rest := strings.TrimPrefix(line, "SCAN ")
	return !strings.HasPrefix(rest, "CONSTANT") && !strings.HasPrefix(rest, "SUBQUERY")
}

// 見分ける道具の確かめ（「ある」の対：全部読む形は true・引く形は false）
func TestRevenge_RV34_PlanPredicate(t *testing.T) {
	for line, want := range map[string]bool{
		"SCAN cooks":                                             true,
		"SCAN c USING COVERING INDEX cooks_recipe_good_id":       true,
		"SCAN revenge_links":                                     true,
		"SEARCH c USING INDEX cooks_user_id (user_id=?)":         false,
		"SEARCH l USING INDEX revenge_links_cook_id (cook_id=?)": false,
		"SEARCH r USING INTEGER PRIMARY KEY (rowid=?)":           false,
		"SCAN CONSTANT ROW":                                      false,
		"USE TEMP B-TREE FOR ORDER BY":                           false,
	} {
		if got := planHasFullScan(line); got != want {
			t.Errorf("planHasFullScan(%q) = %v、期待 %v", line, got, want)
		}
	}
}

// 一覧の kind（2026-11-22 にユーザーが「一覧の 1 件にも入れる」と決定）：並び 3 つの一覧の SQL が revenge_links を使い、
// その表を全部読まず、行ごとに主キー（recipe_id）で引く。revenge_links 10 万行（ほかの人の分）を入れて、統計なしで見る。
// 見分け方：revenge_links（または一覧の SQL での別名 rl）を SCAN する行がない・SEARCH する行がある
func TestRevenge_ListKindPlanUsesPrimaryKey(t *testing.T) {
	e, plans, mu := newPlanEnv(t)
	noRates(t)
	c1 := e.failCook(t, e.a.access, e.r)
	e.mustRevenge(t, e.a.access, e.r, c1)
	e.exec(t, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
		INSERT INTO revenge_links (recipe_id, cook_id) SELECT 5000000 + i, i FROM n`)
	isLinks := func(line string) bool {
		return strings.Contains(line, "revenge_links") || strings.Contains(line, " rl ") || strings.HasSuffix(line, " rl")
	}
	for _, sort := range []string{"", "sort=updated", "sort=arranged", "sort=created&before=999999"} {
		mu.Lock()
		*plans = nil
		mu.Unlock()
		e.listItems(t, sort)
		mu.Lock()
		got := append([]string{}, *plans...)
		mu.Unlock()
		if len(got) == 0 {
			t.Fatalf("%q：一覧の SQL が revenge_links を使っていない（kind を引いていない）", sort)
		}
		searched := false
		for _, p := range got {
			for _, line := range strings.Split(p, " / ") {
				line = strings.TrimSpace(line)
				if !isLinks(line) {
					continue
				}
				if strings.HasPrefix(line, "SCAN") {
					t.Errorf("%q：revenge_links を全部読む計画（%s）: %s", sort, line, p)
				}
				if strings.HasPrefix(line, "SEARCH") {
					searched = true
				}
			}
		}
		if !searched {
			t.Errorf("%q：revenge_links を主キーで引く計画（SEARCH）がない: %v", sort, got)
		}
	}
}

// RV34：A の fail の記録 10 万件・revenge_links 3 千行（A の分）・ほかの人の記録と revenge_links 各 10 万行・本物の物語 1 件のとき、
// stories の SQL の計画に全部読む形（SCAN）がなく、revenge_links を cook_id で引いている（自分の fail の記録から引く）。
// 統計（ANALYZE）はとらない（本番と同じ）。読み進め（before つき）の計画も同じ
func TestRevenge_RV34_StoriesPlanHasNoFullScan(t *testing.T) {
	e, plans, mu := newPlanEnv(t)
	noRates(t)
	s := e.scene(t) // 本物の物語 1 件（あとから足す大量の行より先に作るので、番号が小さい）
	const big = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
		INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at)
		SELECT ?, ?, 'x', 'fail', 'taste', '', '2026-11-01T00:00:00Z' FROM n`
	e.exec(t, big, e.a.id, e.r)
	e.exec(t, big, e.b.id, e.r)
	e.exec(t, `INSERT INTO revenge_links (recipe_id, cook_id)
		SELECT 1000000 + id, id FROM cooks WHERE user_id = ? AND result = 'fail' AND id > ? LIMIT 3000`, e.a.id, s.failID)
	e.exec(t, `INSERT INTO revenge_links (recipe_id, cook_id)
		SELECT 5000000 + id, id FROM cooks WHERE user_id = ? AND result = 'fail'`, e.b.id)
	if n := e.links(t); n < 100000 {
		t.Fatalf("（準備の失敗）revenge_links が %d 行", n)
	}
	for _, query := range []string{"", fmt.Sprintf("?before=%d", s.goodID+1)} {
		mu.Lock()
		*plans = nil
		mu.Unlock()
		items := storyItems(t, e.stories(e.a.access, query))
		if len(items) != 1 || asInt(dig(items[0], "goodCook", "id")) != s.goodID {
			t.Fatalf("query=%q：物語 = %v、期待 本物の 1 件（goodCook.id=%d）", query, items, s.goodID)
		}
		mu.Lock()
		got := append([]string{}, *plans...)
		mu.Unlock()
		if len(got) == 0 {
			t.Fatalf("query=%q：revenge_links を使う SQL の計画が 1 つも取れていない（stories は revenge_links を引くはず）", query)
		}
		searched := false
		for _, p := range got {
			for _, line := range strings.Split(p, " / ") {
				if planHasFullScan(line) {
					t.Errorf("query=%q：表を全部読む計画（%s）: %s", query, line, p)
				}
				if strings.HasPrefix(strings.TrimSpace(line), "SEARCH") && strings.Contains(line, "cook_id=") {
					searched = true
				}
			}
		}
		if !searched {
			t.Errorf("query=%q：revenge_links を cook_id で引く計画（SEARCH … (cook_id=?)）がない: %v", query, got)
		}
	}
}
