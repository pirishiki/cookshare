package main

// アレンジ（フォーク）・差分・家系図（第 2 段階 2-1〜2-3）の「落ちるテスト」が共通で使う道具。
// 決まりは docs/api-design-arrange.md と docs/scenarios-arrange.md（場面の番号 AR・DT・DF・FM・PE・MG・ST）。
// 本番のコードは使わず、HTTP 越し（NewHandler）と store.DB() の SQL だけで確かめる。
// 例外：問い合わせの回数を数える FM11 だけ、Store の中の DB を数える部品に差しかえる（countingEnv）。

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

// ---------------------------------------------------------------------------
// 文言（api-design-arrange.md 3.2 節）
// ---------------------------------------------------------------------------

const (
	msgParentBadID      = "元のレシピの指定が正しくありません"
	msgParentBadVersion = "元のレシピの版が分かりません。画面を読み込み直してください"
	msgParentNoID       = "元のレシピが指定されていません"
	msgParentBadCopy    = "元のレシピの写しが正しくありません。画面を読み込み直してください"
	msgParentNotFound   = "元のレシピが見つかりませんでした"
	msgParentTooDeep    = "これ以上アレンジを重ねられません（10 世代までです）"
	msgParentConflict   = "元のレシピが先に更新されました"
)

// ---------------------------------------------------------------------------
// 要求の組み立て
// ---------------------------------------------------------------------------

var arrangeKeySeq int64

// nextKey は、テストの中でぶつからない番号札（Idempotency-Key）を作る。
func nextKey() string { return fmt.Sprintf("arr-key-%d", atomic.AddInt64(&arrangeKeySeq, 1)) }

// recipeOf は、成功の返事から recipe の中身を取り出す。
func recipeOf(t *testing.T, m map[string]any) map[string]any {
	t.Helper()
	r, ok := m["recipe"].(map[string]any)
	if !ok {
		t.Fatalf("返事に recipe がない: %v", m)
	}
	return r
}

// arrOf は、詳細の recipe から arrange 欄を取り出す（なければテストを止める）。
func arrOf(t *testing.T, r map[string]any) map[string]any {
	t.Helper()
	a, ok := r["arrange"].(map[string]any)
	if !ok {
		t.Fatalf("recipe に arrange 欄がない（オブジェクトでない）: %v", r["arrange"])
	}
	return a
}

// parentCopyOf は、親の詳細の ingredients・steps をそのまま写した parentCopy（画面がいつも送る形）。
func parentCopyOf(r map[string]any) map[string]any {
	return map[string]any{"ingredients": r["ingredients"], "steps": r["steps"]}
}

// arrangeBody は、画面と同じ形のアレンジの投稿：親の詳細を読んで、中身を入れ、parentVersion・parentCopy を付ける。
// over で一部を差しかえる（omit{} で欄ごと消す）。
func arrangeBody(parent map[string]any, over map[string]any) map[string]any {
	body := validRecipe()
	body["title"] = parent["title"]
	body["ingredients"] = parent["ingredients"]
	body["steps"] = parent["steps"]
	body["parentRecipeId"] = parent["id"]
	body["parentVersion"] = parent["version"]
	body["parentCopy"] = parentCopyOf(parent)
	return withOver(body, over)
}

// rawWith は、body を JSON にして、最後に「"key": 生の JSON」を足した文字を返す。
// 1e3・桁あふれの数・対でないサロゲートなど、Go の値では作れない形を送るため。同じキーが body にあれば先に消す。
func rawWith(t *testing.T, body map[string]any, key, raw string) string {
	t.Helper()
	buf, err := json.Marshal(withOver(body, map[string]any{key: omit{}}))
	if err != nil {
		t.Fatal(err)
	}
	s := string(buf)
	if !strings.HasSuffix(s, "}") {
		t.Fatalf("JSON のオブジェクトでない: %s", s)
	}
	return s[:len(s)-1] + `,"` + key + `":` + raw + "}"
}

// arrangeFrom は、親を読んでアレンジを 1 件作る（201 でなければテストを止める）。新しい番号札を使う。
func (e *testEnv) arrangeFrom(t *testing.T, token string, parentID int64, over map[string]any) map[string]any {
	t.Helper()
	parent := e.getRecipe(t, parentID)
	return recipeOf(t, okMap(t, e.postRecipe(token, arrangeBody(parent, over), nextKey()), 201))
}

// recipeWith は、材料と手順を決めて元のレシピを 1 件作る。
func (e *testEnv) recipeWith(t *testing.T, token string, ings []map[string]any, steps []string) map[string]any {
	t.Helper()
	return e.mustRecipe(t, token, withOver(validRecipe(), map[string]any{"ingredients": ings, "steps": steps}))
}

// chain は、元のレシピから n 世代ぶんの子を 1 本の鎖で作り、番号を世代 0 から n の順で返す。
func (e *testEnv) chain(t *testing.T, token string, n int) []int64 {
	t.Helper()
	root := e.mustRecipe(t, token, validRecipe())
	ids := []int64{asInt(root["id"])}
	for i := 1; i <= n; i++ {
		r := e.arrangeFrom(t, token, ids[i-1], nil)
		ids = append(ids, asInt(r["id"]))
	}
	return ids
}

// arrSetup は、作者 a・アレンジする人 b・a の親レシピ（詳細）を用意する。
func arrSetup(t *testing.T) (e *testEnv, a, b session, parent map[string]any) {
	t.Helper()
	e = newTestEnv(t)
	a = e.signup(t, 1)
	b = e.signup(t, 2)
	created := e.mustRecipe(t, a.access, validRecipe())
	parent = e.getRecipe(t, asInt(created["id"]))
	return
}

// ---------------------------------------------------------------------------
// DB を調べる
// ---------------------------------------------------------------------------

// arrCols は、レシピの「親の番号:元の番号:世代」を文字にする（NULL は NULL と書く）。
func (e *testEnv) arrCols(t *testing.T, id int64) string {
	t.Helper()
	return e.queryString(t, `SELECT IFNULL(CAST(parent_recipe_id AS TEXT), 'NULL') || ':' || IFNULL(CAST(root_recipe_id AS TEXT), 'NULL') || ':' || CAST(generation AS TEXT)
		FROM recipes WHERE id = ?`, id)
}

func wantCols(parent, root int64, gen int) string { return fmt.Sprintf("%d:%d:%d", parent, root, gen) }

// counts は、アレンジの投稿が「何も残さない」ことを確かめるための、件数のまとめ。
func (e *testEnv) counts(t *testing.T) string {
	t.Helper()
	return fmt.Sprintf("recipes=%d ingredients=%d steps=%d idempotency_keys=%d",
		e.count(t, "SELECT COUNT(*) FROM recipes"),
		e.count(t, "SELECT COUNT(*) FROM recipe_ingredients"),
		e.count(t, "SELECT COUNT(*) FROM recipe_steps"),
		e.count(t, "SELECT COUNT(*) FROM idempotency_keys"))
}

type snapJSON struct {
	Ingredients []map[string]string `json:"ingredients"`
	Steps       []string            `json:"steps"`
}

// snapshotOf は、DB の base_snapshot を読む。NULL・読めない JSON・null の配列ならテストを止める。
func (e *testEnv) snapshotOf(t *testing.T, id int64) snapJSON {
	t.Helper()
	raw := e.queryString(t, "SELECT IFNULL(base_snapshot, 'NULL') FROM recipes WHERE id = ?", id)
	if raw == "NULL" {
		t.Fatalf("レシピ %d の base_snapshot が NULL", id)
	}
	if !strings.Contains(raw, `"ingredients":[`) || !strings.Contains(raw, `"steps":[`) {
		t.Fatalf("base_snapshot の形が {\"ingredients\":[…],\"steps\":[…]} でない（null や欠けがある）: %s", raw)
	}
	var s snapJSON
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		t.Fatalf("base_snapshot が JSON として読めない: %v: %s", err, raw)
	}
	return s
}

func ingsOf(t *testing.T, v any) []map[string]string {
	t.Helper()
	arr, ok := v.([]any)
	if !ok {
		t.Fatalf("ingredients が配列でない: %v", v)
	}
	out := make([]map[string]string, 0, len(arr))
	for _, x := range arr {
		o, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("材料の 1 行がオブジェクトでない: %v", x)
		}
		name, _ := o["name"].(string)
		amount, _ := o["amount"].(string)
		out = append(out, map[string]string{"name": name, "amount": amount})
	}
	return out
}

func arrStepsOf(t *testing.T, v any) []string {
	t.Helper()
	arr, ok := v.([]any)
	if !ok {
		t.Fatalf("steps が配列でない: %v", v)
	}
	out := make([]string, 0, len(arr))
	for _, x := range arr {
		s, ok := x.(string)
		if !ok {
			t.Fatalf("手順の 1 個が文字でない: %v", x)
		}
		out = append(out, s)
	}
	return out
}

// assertSnapshot は、子の base_snapshot が、材料・手順（詳細の返事の形）と同じ順・同じ文字であることを確かめる。
func (e *testEnv) assertSnapshot(t *testing.T, childID int64, ings, steps any) {
	t.Helper()
	s := e.snapshotOf(t, childID)
	if want := ingsOf(t, ings); !reflect.DeepEqual(s.Ingredients, want) {
		t.Errorf("レシピ %d の写しの材料 = %v、期待 %v", childID, s.Ingredients, want)
	}
	if want := arrStepsOf(t, steps); !reflect.DeepEqual(s.Steps, want) {
		t.Errorf("レシピ %d の写しの手順 = %v、期待 %v", childID, s.Steps, want)
	}
}

// assertSnapshotOf は、子の写しが、親の詳細（いま読んだ内容）と同じであることを確かめる。
func (e *testEnv) assertSnapshotOf(t *testing.T, childID int64, parent map[string]any) {
	t.Helper()
	e.assertSnapshot(t, childID, parent["ingredients"], parent["steps"])
}

// deletedRecord は、削除の記録（deleted_recipes）の「元の番号:世代」。なければ "" を返す。
func (e *testEnv) deletedRecord(t *testing.T, id int64) string {
	t.Helper()
	if e.count(t, "SELECT COUNT(*) FROM deleted_recipes WHERE id = ?", id) == 0 {
		return ""
	}
	return e.queryString(t, "SELECT CAST(root_recipe_id AS TEXT) || ':' || CAST(generation AS TEXT) FROM deleted_recipes WHERE id = ?", id)
}

// ---------------------------------------------------------------------------
// 差分・家系図
// ---------------------------------------------------------------------------

func (e *testEnv) diffRec(id int64) *httptest.ResponseRecorder {
	return e.call("GET", rid(id)+"/diff", nil, "")
}

func (e *testEnv) familyRec(id int64) *httptest.ResponseRecorder {
	return e.call("GET", rid(id)+"/family", nil, "")
}

// mustDiff は、差分が 200 で返ることを確かめて、diff の中身を返す。
func (e *testEnv) mustDiff(t *testing.T, id int64) map[string]any {
	t.Helper()
	m := okMap(t, e.diffRec(id), 200)
	d, ok := m["diff"].(map[string]any)
	if !ok {
		t.Fatalf("返事に diff がない: %v", m)
	}
	return d
}

// mustFamily は、家系図が 200 で返ることを確かめて、family の中身を返す。
func (e *testEnv) mustFamily(t *testing.T, id int64) map[string]any {
	t.Helper()
	m := okMap(t, e.familyRec(id), 200)
	f, ok := m["family"].(map[string]any)
	if !ok {
		t.Fatalf("返事に family がない: %v", m)
	}
	return f
}

func famNodes(t *testing.T, f map[string]any) []map[string]any {
	t.Helper()
	arr, ok := f["nodes"].([]any)
	if !ok {
		t.Fatalf("family.nodes が配列でない: %v", f["nodes"])
	}
	out := make([]map[string]any, 0, len(arr))
	for _, x := range arr {
		o, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("nodes の 1 件がオブジェクトでない: %v", x)
		}
		out = append(out, o)
	}
	return out
}

func nodeIDsOf(nodes []map[string]any) []int64 {
	out := make([]int64, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, asInt(n["id"]))
	}
	return out
}

// nodeByID は、nodes の中から id が合うものを返す（なければ nil）。
func nodeByID(nodes []map[string]any, id int64) map[string]any {
	for _, n := range nodes {
		if asInt(n["id"]) == id {
			return n
		}
	}
	return nil
}

func indexOfID(nodes []map[string]any, id int64) int {
	for i, n := range nodes {
		if asInt(n["id"]) == id {
			return i
		}
	}
	return -1
}

func diffSide(v any) string {
	o, ok := v.(map[string]any)
	if !ok {
		return "-"
	}
	return fmt.Sprint(o["name"]) + "/" + fmt.Sprint(o["amount"])
}

// rowSigs は、差分の rows を「kind|親の 名前/量|子の 名前/量」の文字の並びにする（ない側は -）。
func rowSigs(t *testing.T, d map[string]any) []string {
	t.Helper()
	arr, ok := d["rows"].([]any)
	if !ok {
		t.Fatalf("diff.rows が配列でない（null かもしれない）: %v", d["rows"])
	}
	out := make([]string, 0, len(arr))
	for _, x := range arr {
		o, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("rows の 1 件がオブジェクトでない: %v", x)
		}
		out = append(out, fmt.Sprintf("%v|%s|%s", o["kind"], diffSide(o["parent"]), diffSide(o["child"])))
	}
	return out
}

func assertRows(t *testing.T, d map[string]any, want ...string) {
	t.Helper()
	got := rowSigs(t, d)
	if !reflect.DeepEqual(got, want) && !(len(got) == 0 && len(want) == 0) {
		t.Errorf("diff.rows =\n  %v\n期待\n  %v", got, want)
	}
}

func assertCounts(t *testing.T, d map[string]any, added, removed, changed int) {
	t.Helper()
	c, ok := d["counts"].(map[string]any)
	if !ok {
		t.Fatalf("diff.counts がオブジェクトでない: %v", d["counts"])
	}
	if asInt(c["added"]) != int64(added) || asInt(c["removed"]) != int64(removed) || asInt(c["changed"]) != int64(changed) {
		t.Errorf("diff.counts = %v、期待 added=%d removed=%d changed=%d", c, added, removed, changed)
	}
}

// stepsDiff は、diff.steps を、足した手順の本文の並び・番号の並び・removedCount・reordered に分けて返す。
func stepsDiff(t *testing.T, d map[string]any) (bodies []string, numbers []int64, removed int64, reordered bool) {
	t.Helper()
	s, ok := d["steps"].(map[string]any)
	if !ok {
		t.Fatalf("diff.steps がオブジェクトでない: %v", d["steps"])
	}
	added, ok := s["added"].([]any)
	if !ok {
		t.Fatalf("diff.steps.added が配列でない（空でも [] のはず）: %v", s["added"])
	}
	for _, x := range added {
		o, _ := x.(map[string]any)
		bodies = append(bodies, fmt.Sprint(o["body"]))
		numbers = append(numbers, asInt(o["number"]))
	}
	removed = asInt(s["removedCount"])
	reordered, _ = s["reordered"].(bool)
	return
}

// ---------------------------------------------------------------------------
// ログ
// ---------------------------------------------------------------------------

// lgLinesWithLevel は、アクセスログ以外で、level が合う行を返す。
func lgLinesWithLevel(lines []map[string]any, level string) []map[string]any {
	var out []map[string]any
	for _, o := range lgOthers(lines) {
		if o["level"] == level {
			out = append(out, o)
		}
	}
	return out
}

// lgMentions は、行の JSON 全体に、番号（そのままの数字）が入っているか。
func lgMentions(line map[string]any, id int64) bool {
	b, _ := json.Marshal(line)
	return strings.Contains(string(b), strconv.FormatInt(id, 10))
}

// ---------------------------------------------------------------------------
// 問い合わせの回数を数える環境（FM11）
// ---------------------------------------------------------------------------

type countingDriver struct {
	inner driver.Driver
	n     *int64
}

func (d countingDriver) Open(name string) (driver.Conn, error) {
	c, err := d.inner.Open(name)
	if err != nil {
		return nil, err
	}
	return &countingConn{inner: c, n: d.n}, nil
}

// countingConn は、本物の接続を包み、SQL を 1 つ流すたびに数を 1 増やす（Prepare・Exec・Query のどれも）。
type countingConn struct {
	inner driver.Conn
	n     *int64
}

func (c *countingConn) Prepare(q string) (driver.Stmt, error) {
	atomic.AddInt64(c.n, 1)
	return c.inner.Prepare(q)
}

func (c *countingConn) PrepareContext(ctx context.Context, q string) (driver.Stmt, error) {
	atomic.AddInt64(c.n, 1)
	if p, ok := c.inner.(driver.ConnPrepareContext); ok {
		return p.PrepareContext(ctx, q)
	}
	return c.inner.Prepare(q)
}

func (c *countingConn) Close() error { return c.inner.Close() }

func (c *countingConn) Begin() (driver.Tx, error) { return c.inner.Begin() } //nolint:staticcheck // driver.Conn が要求する古い形

func (c *countingConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if b, ok := c.inner.(driver.ConnBeginTx); ok {
		return b.BeginTx(ctx, opts)
	}
	return c.inner.Begin() //nolint:staticcheck
}

func (c *countingConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	if x, ok := c.inner.(driver.ExecerContext); ok {
		atomic.AddInt64(c.n, 1)
		return x.ExecContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *countingConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	if x, ok := c.inner.(driver.QueryerContext); ok {
		atomic.AddInt64(c.n, 1)
		return x.QueryContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *countingConn) Ping(ctx context.Context) error {
	if p, ok := c.inner.(driver.Pinger); ok {
		return p.Ping(ctx)
	}
	return nil
}

func (c *countingConn) ResetSession(ctx context.Context) error {
	if r, ok := c.inner.(driver.SessionResetter); ok {
		return r.ResetSession(ctx)
	}
	return nil
}

func (c *countingConn) IsValid() bool {
	if v, ok := c.inner.(driver.Validator); ok {
		return v.IsValid()
	}
	return true
}

func (c *countingConn) CheckNamedValue(nv *driver.NamedValue) error {
	if v, ok := c.inner.(driver.NamedValueChecker); ok {
		return v.CheckNamedValue(nv)
	}
	return driver.ErrSkip
}

var countingDriverSeq int64

// newCountingEnv は、newTestEnv と同じものを、SQL の数を数える DB で作る。
// OpenStore で表を作ってから閉じ、同じファイルを「数える driver」で開き直して Store に入れる。
func newCountingEnv(t *testing.T) (*testEnv, *int64) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "count.db")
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
	var n int64
	name := fmt.Sprintf("sqlite-counting-%d", atomic.AddInt64(&countingDriverSeq, 1))
	sql.Register(name, countingDriver{inner: inner, n: &n})
	db, err := sql.Open(name, fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	store := &Store{db: db}
	clock := newFakeClock()
	return &testEnv{store: store, clock: clock, h: NewHandler(store, clock, testJWTSecret)}, &n
}
