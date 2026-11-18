package main

// 一覧の並び「アレンジが多い順」（2-7）のうち、件数が多い DB を使う 2 つのテスト（先に落ちるテストとして書き、実装して緑にした）。
//   SR18：件ごとの問い合わせが増えない（データを読む SELECT が 1 回。小さい DB でも大きい DB でも同じ）
//   SR21：速さのために形を変えても並びがずれない（約 20,000 件。遅い相関サブクエリ版と全ページの並びが同じ）
// 決まりは docs/scenarios-arrange.md 4.7 節・docs/api-design-arrange.md 9・9.1 節。
// 共通の道具（srItemCount など）は arrange_sort_test.go。

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"math/rand"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// ---------------------------------------------------------------------------
// SELECT の回数と、Go が読んだ行の数を数える DB の部品（テストの中だけの道具）
// ---------------------------------------------------------------------------

type srRecorder struct {
	mu      sync.Mutex
	queries []string
	rows    int
}

func (r *srRecorder) reset() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.queries = nil
	r.rows = 0
}

func (r *srRecorder) addQuery(q string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.queries = append(r.queries, q)
}

func (r *srRecorder) addRow() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.rows++
}

// snapshot は、流れた問い合わせのうち SELECT（WITH で始まるものも含む）と、読んだ行の数を返す。
func (r *srRecorder) snapshot() (selects []string, rows int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, q := range r.queries {
		u := strings.ToUpper(strings.TrimSpace(q))
		if strings.HasPrefix(u, "SELECT") || strings.HasPrefix(u, "WITH") {
			selects = append(selects, q)
		}
	}
	return selects, r.rows
}

type srDriver struct {
	inner driver.Driver
	rec   *srRecorder
}

func (d srDriver) Open(name string) (driver.Conn, error) {
	c, err := d.inner.Open(name)
	if err != nil {
		return nil, err
	}
	return &srConn{inner: c, rec: d.rec}, nil
}

type srConn struct {
	inner driver.Conn
	rec   *srRecorder
}

func (c *srConn) Prepare(q string) (driver.Stmt, error) {
	c.rec.addQuery(q)
	return c.inner.Prepare(q)
}

func (c *srConn) PrepareContext(ctx context.Context, q string) (driver.Stmt, error) {
	c.rec.addQuery(q)
	if p, ok := c.inner.(driver.ConnPrepareContext); ok {
		return p.PrepareContext(ctx, q)
	}
	return c.inner.Prepare(q)
}

func (c *srConn) Close() error { return c.inner.Close() }

func (c *srConn) Begin() (driver.Tx, error) { return c.inner.Begin() } //nolint:staticcheck // driver.Conn が要求する古い形

func (c *srConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if b, ok := c.inner.(driver.ConnBeginTx); ok {
		return b.BeginTx(ctx, opts)
	}
	return c.inner.Begin() //nolint:staticcheck
}

func (c *srConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	if x, ok := c.inner.(driver.ExecerContext); ok {
		c.rec.addQuery(q)
		return x.ExecContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *srConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	x, ok := c.inner.(driver.QueryerContext)
	if !ok {
		return nil, driver.ErrSkip
	}
	c.rec.addQuery(q)
	rows, err := x.QueryContext(ctx, q, args)
	if err != nil {
		return nil, err
	}
	return &srRows{Rows: rows, rec: c.rec}, nil
}

func (c *srConn) Ping(ctx context.Context) error {
	if p, ok := c.inner.(driver.Pinger); ok {
		return p.Ping(ctx)
	}
	return nil
}

func (c *srConn) ResetSession(ctx context.Context) error {
	if r, ok := c.inner.(driver.SessionResetter); ok {
		return r.ResetSession(ctx)
	}
	return nil
}

func (c *srConn) IsValid() bool {
	if v, ok := c.inner.(driver.Validator); ok {
		return v.IsValid()
	}
	return true
}

func (c *srConn) CheckNamedValue(nv *driver.NamedValue) error {
	if v, ok := c.inner.(driver.NamedValueChecker); ok {
		return v.CheckNamedValue(nv)
	}
	return driver.ErrSkip
}

// srRows は、Go が 1 行読むたびに数える。
type srRows struct {
	driver.Rows
	rec *srRecorder
}

func (r *srRows) Next(dest []driver.Value) error {
	err := r.Rows.Next(dest)
	if err == nil {
		r.rec.addRow()
	}
	return err
}

var srDriverSeq int64

// newSREnv は、newTestEnv と同じものを、SELECT と読んだ行を数える DB で作る。
func newSREnv(t *testing.T) (*testEnv, *srRecorder) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sr.db")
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
	rec := &srRecorder{}
	name := fmt.Sprintf("sqlite-sr-%d", atomic.AddInt64(&srDriverSeq, 1))
	sql.Register(name, srDriver{inner: inner, rec: rec})
	db, err := sql.Open(name, fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	store := &Store{db: db}
	clock := newFakeClock()
	return &testEnv{store: store, clock: clock, h: NewHandler(store, clock, testJWTSecret)}, rec
}

// ---------------------------------------------------------------------------
// 件数の多い DB を直接作る道具
// ---------------------------------------------------------------------------

// srRow は、直接入れる 1 行。parent・root・snap は nil で NULL。
type srRow struct {
	id     int64
	parent any
	root   any
	gen    int
	snap   any
}

// srInsertAll は、1 つのトランザクションで、行をまとめて入れる（番号は行ごとに決めて入れる）。
func (e *testEnv) srInsertAll(t *testing.T, userID int64, rows []srRow) {
	t.Helper()
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO recipes (id, user_id, title, created_at, updated_at, version, parent_recipe_id, root_recipe_id, generation, base_snapshot)
		VALUES (?, ?, ?, '2026-11-06T06:07:31Z', '2026-11-06T06:07:31Z', 1, ?, ?, ?, ?)`)
	if err != nil {
		_ = tx.Rollback()
		t.Fatalf("Prepare: %v", err)
	}
	for _, r := range rows {
		if _, err := stmt.Exec(r.id, userID, fmt.Sprintf("直接入れたレシピ%d", r.id), r.parent, r.root, r.gen, r.snap); err != nil {
			_ = tx.Rollback()
			t.Fatalf("行 %d の追加に失敗: %v", r.id, err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}
}

// srCounts は、全レシピの「直接の子の数」（輪の行自身は数えない）を 1 回で集める。
func (e *testEnv) srCounts(t *testing.T) map[int64]int64 {
	t.Helper()
	rows, err := e.store.DB().Query(`SELECT r.id, (SELECT COUNT(*) FROM recipes k WHERE k.parent_recipe_id = r.id AND k.id <> r.id) FROM recipes r`)
	if err != nil {
		t.Fatalf("DB の取得に失敗: %v", err)
	}
	defer rows.Close()
	out := map[int64]int64{}
	for rows.Next() {
		var id, c int64
		if err := rows.Scan(&id, &c); err != nil {
			t.Fatalf("行の読み取りに失敗: %v", err)
		}
		out[id] = c
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("行の読み取りに失敗: %v", err)
	}
	return out
}

// ---------------------------------------------------------------------------
// SR18：件ごとの問い合わせが増えない
// ---------------------------------------------------------------------------

// srBuildTriples は、「子がいるレシピ n 件（各 1 件の子）＋子なしの元のレシピ n 件」を、番号を交ぜて直接作る。
// 子 0 件は合わせて 2n 件。
func srBuildTriples(t *testing.T, e *testEnv, userID int64, n int) {
	t.Helper()
	var rows []srRow
	id := int64(0)
	for i := 0; i < n; i++ {
		id++
		parent := id
		rows = append(rows, srRow{id: parent})
		id++
		rows = append(rows, srRow{id: id, parent: parent, root: parent, gen: 1, snap: srSnapEmpty})
		id++
		rows = append(rows, srRow{id: id})
	}
	e.srInsertAll(t, userID, rows)
}

// SR18：小さい DB（30＋30）と大きい DB（300＋300）で、3 通りの読みのそれぞれ SELECT が 1 回・読む行は 20＋1 件
func TestSR18_ListSelectCountDoesNotGrow(t *testing.T) {
	for _, n := range []int{30, 300} {
		name := fmt.Sprintf("n=%d", n)
		e, rec := newSREnv(t)
		a := e.signup(t, 1)
		srBuildTriples(t, e, a.id, n)

		read := func(label, query string) (items []map[string]any, next any) {
			t.Helper()
			rec.reset()
			items, next, _ = e.listItems(t, query)
			selects, rows := rec.snapshot()
			if len(selects) != 1 {
				t.Errorf("%s・%s：一覧を読む SELECT が %d 回、期待 1 回。流れた SELECT: %q", name, label, len(selects), selects)
			}
			if rows != 21 {
				t.Errorf("%s・%s：Go が読んだ行 %d 件、期待 21 件（20 件＋続きがあるかの 1 件）", name, label, rows)
			}
			if len(items) != 20 || next == nil {
				t.Errorf("%s・%s：返した件数 %d・nextBefore %#v、期待 20 件・null でない", name, label, len(items), next)
			}
			return items, next
		}

		// ① 先頭のページ（目印なし）
		_, next1 := read("①先頭", "sort=arranged")
		// ② 目印つき・子ありの途中（①の最後の件の <子の数>-<id>）
		if s, ok := next1.(string); !ok || !strings.HasPrefix(s, "1-") {
			t.Fatalf("%s：①の nextBefore = %#v、期待 1-<id>（子ありの途中）", name, next1)
		}
		read("②子ありの途中", "sort=arranged&before="+beforeParam(t, next1))
		// ③ 目印つき・子 0 件側：それより id が小さい子 0 件が 21 件以上ある 0-<id>（子 0 件のうち id が小さいほうから 22 番目）
		x := e.count(t, `SELECT r.id FROM recipes r
			WHERE NOT EXISTS (SELECT 1 FROM recipes k WHERE k.parent_recipe_id = r.id AND k.id <> r.id)
			ORDER BY r.id LIMIT 1 OFFSET 21`)
		read("③子 0 件側", fmt.Sprintf("sort=arranged&before=0-%d", x))
	}
}

// ---------------------------------------------------------------------------
// SR21：遅い書き方と同じ並びを返す
// ---------------------------------------------------------------------------

// SR21：約 20,000 件・全ページの id の並びが、相関サブクエリ版と完全に同じ。childCount・isArrangement も DB の行と同じ
func TestSR21_SameOrderAsSlowQuery(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	// シードを固定した乱数：同じ DB を何度でも作れる
	rng := rand.New(rand.NewSource(20261119))

	var rows []srRow
	next := int64(0)
	newID := func() int64 { next++; return next }
	var originals []int64
	addOriginal := func() int64 {
		id := newID()
		rows = append(rows, srRow{id: id})
		originals = append(originals, id)
		return id
	}
	addChild := func(parent int64) int64 {
		id := newID()
		rows = append(rows, srRow{id: id, parent: parent, root: parent, gen: 1, snap: srSnapEmpty})
		return id
	}
	// 乱数で作る：2 割がアレンジ版。子は「人気の 1 割」に半分が集まる（偏り）
	randomRows := func(n int) {
		for i := 0; i < n; i++ {
			if len(originals) > 50 && rng.Intn(10) < 2 {
				var p int64
				if rng.Intn(2) == 0 {
					p = originals[rng.Intn(len(originals)/10+1)]
				} else {
					p = originals[rng.Intn(len(originals))]
				}
				addChild(p)
			} else {
				addOriginal()
			}
		}
	}

	randomRows(8000)
	// ①〜⑤＋⑥：乱数に頼らず、固定の行として必ず入れる（ここは番号が乱数の行の間に入る）
	var loops []int64
	for i := 0; i < 3; i++ { // ① 輪の行（親が自分の番号）
		id := newID()
		loops = append(loops, id)
		rows = append(rows, srRow{id: id, parent: id, root: id, gen: 0, snap: srSnapEmpty})
	}
	for i := 0; i < 3; i++ { // ⑥ 輪の行に、実際の子がいる
		addChild(loops[0])
	}
	for i := int64(0); i < 5; i++ { // ② 親が削除された子（親の行がない）
		dead := 5_000_000 + i
		rows = append(rows, srRow{id: newID(), parent: dead, root: dead, gen: 1, snap: srSnapEmpty})
	}
	for i := 0; i < 30; i++ { // ④⑤ 同じ子の数（2 件）で子ありのレシピが 21 件以上
		p := addOriginal()
		addChild(p)
		addChild(p)
	}
	randomRows(20000 - len(rows))
	e.srInsertAll(t, a.id, rows)

	// ⑧ 子がいるレシピの件数が 20 の倍数になるまで、「子 1 件の親 1 件＋その子 1 件」の組を足す（シード固定の乱数で作ったあと）
	hist := map[int64]int{}
	for _, c := range e.srCounts(t) {
		hist[c]++
	}
	withChildren := 0
	for c, n := range hist {
		if c > 0 {
			withChildren += n
		}
	}
	var pad []srRow
	for k := (20 - withChildren%20) % 20; k > 0; k-- {
		p := newID()
		pad = append(pad, srRow{id: p})
		pad = append(pad, srRow{id: newID(), parent: p, root: p, gen: 1, snap: `{"ingredients":[{"name":"塩","amount":"少々"}],"steps":["混ぜる"]}`})
	}
	if len(pad) > 0 {
		e.srInsertAll(t, a.id, pad)
	}

	// 準備の確かめ（ここが外れたら、テストの作りのまちがい）
	counts := e.srCounts(t)
	hist = map[int64]int{}
	withChildren = 0
	for _, c := range counts {
		hist[c]++
		if c > 0 {
			withChildren++
		}
	}
	if withChildren < 40 || withChildren%20 != 0 {
		t.Fatalf("準備：子がいるレシピ %d 件、期待 40 以上の 20 の倍数（⑧）", withChildren)
	}
	if hist[0] < 21 {
		t.Fatalf("準備：子 0 件が %d 件、期待 21 件以上（③）", hist[0])
	}
	sameCount := false
	for c, n := range hist {
		if c > 0 && n >= 21 {
			sameCount = true
		}
	}
	if !sameCount {
		t.Fatalf("準備：同じ子の数のレシピが 21 件以上ある子の数がない（④）")
	}
	if len(counts) < 20000 || len(counts) > 20038 {
		t.Fatalf("準備：レシピ %d 件、期待 20,000〜20,038 件", len(counts))
	}

	// 輪でない親ありの行（isArrangement が真になる行）
	isArr := map[int64]bool{}
	for _, id := range e.srInts(t, "SELECT id FROM recipes WHERE parent_recipe_id IS NOT NULL AND parent_recipe_id <> id") {
		isArr[id] = true
	}

	// 遅い書き方（相関サブクエリで全件を数えて並べる）の並び
	slow := e.srOracle(t)
	if len(slow) != len(counts) {
		t.Fatalf("遅い書き方の件数 %d、レシピ %d 件", len(slow), len(counts))
	}

	// 全ページを先頭から読み進める
	items := e.srReadAll(t, "sort=arranged", "")
	got := itemIDs(items)
	assertIDList(t, "先頭から全ページ", got, slow)
	for _, it := range items {
		id := asInt(it["id"])
		if c := srItemCount(t, it); c != counts[id] {
			t.Errorf("レシピ %d の childCount = %d、期待 %d", id, c, counts[id])
			break
		}
		if v := srItemArr(t, it); v != isArr[id] {
			t.Errorf("レシピ %d の isArrangement = %v、期待 %v", id, v, isArr[id])
			break
		}
	}
	// ⑧ 子がいるレシピの最後の件の次が、子 0 件のレシピから始まる（1 ページの最後が子ありの最後）。
	// slow は遅い書き方の結果なので、実装の返事（got）の側で確かめる。
	// （withChildren は 20 の倍数なので、そのページの nextBefore は「子の数 1 以上」の最後の件の目印になる）
	if len(got) > withChildren {
		if counts[got[withChildren-1]] == 0 || counts[got[withChildren]] != 0 {
			t.Errorf("子ありの最後（%d 番目）の次が、子 0 件から始まっていない", withChildren)
		}
	}

	// ⑦ 0-<id> を目印に、子 0 件の途中から読み始める
	var zeros []int64
	for _, id := range slow {
		if counts[id] == 0 {
			zeros = append(zeros, id)
		}
	}
	x := zeros[len(zeros)/3]
	pos := -1
	for i, id := range slow {
		if id == x {
			pos = i
			break
		}
	}
	tail := e.srReadAll(t, "sort=arranged", fmt.Sprintf("0-%d", x))
	assertIDList(t, fmt.Sprintf("0-%d から読み始めた分", x), itemIDs(tail), slow[pos+1:])
}
