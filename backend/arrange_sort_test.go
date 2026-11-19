package main

// 一覧の並び「アレンジが多い順」（2-7。GET /api/recipes?sort=arranged）のテスト。場面 SR1〜SR17・SR19・SR20。
// （SR18・SR21＝件数が多い DB の 2 つは arrange_sort_big_test.go）
// 決まりは docs/api-design-arrange.md 9 節・2.5 節と、docs/scenarios-arrange.md 4.7 節。
// 本番のコードは使わず、HTTP 越し（NewHandler）と store.DB() の SQL だけで確かめる。
// 先に落ちるテストとして書き、そのあと実装して緑にした。いまは設計書の決まりを固定する。レスポンスは map で読む（欄の有無でコンパイルが変わらないように）。

import (
	"fmt"
	"path/filepath"
	"sort"
	"testing"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

const srSnapEmpty = `{"ingredients":[],"steps":[]}`

// srItemCount は、一覧の 1 件の childCount を読む（欄がない・数でないなら、その場で止める）。
func srItemCount(t *testing.T, it map[string]any) int64 {
	t.Helper()
	v, ok := it["childCount"].(float64)
	if !ok {
		t.Fatalf("一覧の 1 件に childCount（数）がない: %v", it)
	}
	return int64(v)
}

// srItemArr は、一覧の 1 件の isArrangement を読む（欄がない・真偽でないなら、その場で止める）。
func srItemArr(t *testing.T, it map[string]any) bool {
	t.Helper()
	v, ok := it["isArrangement"].(bool)
	if !ok {
		t.Fatalf("一覧の 1 件に isArrangement（真偽）がない: %v", it)
	}
	return v
}

func srSetup(t *testing.T) (e *testEnv, a, b session) {
	t.Helper()
	e = newTestEnv(t)
	a = e.signup(t, 1)
	b = e.signup(t, 2)
	return
}

// srOrig は、元のレシピを 1 件作って番号を返す。
func (e *testEnv) srOrig(t *testing.T, tok string) int64 {
	t.Helper()
	return asInt(e.mustRecipe(t, tok, validRecipe())["id"])
}

// srKid は、親のアレンジ版（子）を 1 件作って番号を返す。
func (e *testEnv) srKid(t *testing.T, tok string, parent int64) int64 {
	t.Helper()
	return asInt(e.arrangeFrom(t, tok, parent, nil)["id"])
}

// srKids は、親に n 件の子を足して、子の番号を返す。
func (e *testEnv) srKids(t *testing.T, tok string, parent int64, n int) []int64 {
	t.Helper()
	var out []int64
	for i := 0; i < n; i++ {
		out = append(out, e.srKid(t, tok, parent))
	}
	return out
}

// srDesc は、番号を大きい順に並べた新しい配列を返す。
func srDesc(ids ...int64) []int64 {
	out := append([]int64(nil), ids...)
	sort.Slice(out, func(i, j int) bool { return out[i] > out[j] })
	return out
}

// assertIDList は、番号の並びが同じことを確かめる（食いちがう最初の位置を知らせる）。
func assertIDList(t *testing.T, label string, got, want []int64) {
	t.Helper()
	n := len(got)
	if len(want) < n {
		n = len(want)
	}
	for i := 0; i < n; i++ {
		if got[i] != want[i] {
			t.Errorf("%s：%d 番目が %d、期待 %d（件数 %d、期待 %d）", label, i+1, got[i], want[i], len(got), len(want))
			return
		}
	}
	if len(got) != len(want) {
		t.Errorf("%s：件数 %d、期待 %d（先頭 %d 件までは一致）", label, len(got), len(want), n)
	}
}

// srInts は、1 列（整数）の問い合わせを、番号の並びで返す。
func (e *testEnv) srInts(t *testing.T, query string, args ...any) []int64 {
	t.Helper()
	rows, err := e.store.DB().Query(query, args...)
	if err != nil {
		t.Fatalf("DB の取得に失敗: %v（%s）", err, query)
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var n int64
		if err := rows.Scan(&n); err != nil {
			t.Fatalf("行の読み取りに失敗: %v", err)
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("行の読み取りに失敗: %v", err)
	}
	return out
}

// srOracle は、「全件に相関サブクエリで数えて並べる」遅い書き方の並び（テストの中だけ。9.1 節の A）。
// 輪を数えない決まり（k.id <> r.id）をそろえてある。
func (e *testEnv) srOracle(t *testing.T) []int64 {
	t.Helper()
	return e.srInts(t, `SELECT r.id FROM recipes r
		ORDER BY (SELECT COUNT(*) FROM recipes k WHERE k.parent_recipe_id = r.id AND k.id <> r.id) DESC, r.id DESC`)
}

// srZeros は、子が 0 件のレシピの番号を、大きい順で返す（遅い書き方）。
func (e *testEnv) srZeros(t *testing.T) []int64 {
	t.Helper()
	return e.srInts(t, `SELECT r.id FROM recipes r
		WHERE NOT EXISTS (SELECT 1 FROM recipes k WHERE k.parent_recipe_id = r.id AND k.id <> r.id)
		ORDER BY r.id DESC`)
}

// srCountDB は、DB の行から数えた、直接の子の数（輪の行自身は数えない）。
func (e *testEnv) srCountDB(t *testing.T, id int64) int64 {
	t.Helper()
	return int64(e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ? AND id <> ?", id, id))
}

// srReadAll は、先頭（start が空のとき）または start の目印から、最後のページまで読み進めて、全部の件を返す。
// どのページも 200 で、items は配列・nextBefore のキーがあることを確かめる（listItems）。止まらないときは失敗にする。
func (e *testEnv) srReadAll(t *testing.T, base, start string) []map[string]any {
	t.Helper()
	query := base
	if start != "" {
		query += "&before=" + start
	}
	var all []map[string]any
	for page := 0; page < 3000; page++ {
		items, next, _ := e.listItems(t, query)
		all = append(all, items...)
		if next == nil {
			return all
		}
		query = base + "&before=" + beforeParam(t, next)
	}
	t.Fatalf("3000 ページ読んでも nextBefore が null にならない")
	return nil
}

// srContinue は、いまの nextBefore から最後まで読み進めて、出てきた番号を返す（飛ばし・重複を認める場面用）。
func (e *testEnv) srContinue(t *testing.T, base string, next any) []int64 {
	t.Helper()
	var ids []int64
	for page := 0; next != nil && page < 200; page++ {
		items, n, _ := e.listItems(t, base+"&before="+beforeParam(t, next))
		ids = append(ids, itemIDs(items)...)
		next = n
	}
	if next != nil {
		t.Fatalf("200 ページ読んでも nextBefore が null にならない")
	}
	return ids
}

// srInsertOne は、レシピの行を DB に直接 1 件足して番号を返す（壊れた行を作るため）。parent・root・snap は nil で NULL。
func (e *testEnv) srInsertOne(t *testing.T, userID int64, parent, root any, gen int, snap any) int64 {
	t.Helper()
	res, err := e.store.DB().Exec(`INSERT INTO recipes (user_id, title, created_at, updated_at, version, parent_recipe_id, root_recipe_id, generation, base_snapshot)
		VALUES (?, '直接足した行', '2026-11-06T06:07:31Z', '2026-11-06T06:07:31Z', 1, ?, ?, ?, ?)`, userID, parent, root, gen, snap)
	if err != nil {
		t.Fatalf("行の追加に失敗: %v", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// ---------------------------------------------------------------------------
// SR1〜SR3：並びの基本
// ---------------------------------------------------------------------------

// SR1：子が 3・1・0・0 件のレシピ 4 つ。3 件 → 1 件 → 0 件（新しい順）
func TestSR1_Arranged_OrderByChildCountThenNewest(t *testing.T) {
	e, a, b := srSetup(t)
	z1 := e.srOrig(t, a.access)
	p3 := e.srOrig(t, a.access)
	p1 := e.srOrig(t, a.access)
	z2 := e.srOrig(t, a.access)
	k3 := e.srKids(t, b.access, p3, 3)
	k1 := e.srKids(t, b.access, p1, 1)

	items, next, _ := e.listItems(t, "sort=arranged")
	// 子 0 件のものは、元の 2 つも子（アレンジ版）も全部、新しい順でいちばん後ろ
	zeros := []int64{z1, z2}
	zeros = append(zeros, k3...)
	zeros = append(zeros, k1...)
	want := append([]int64{p3, p1}, srDesc(zeros...)...)
	assertIDList(t, "sort=arranged", itemIDs(items), want)
	if next != nil {
		t.Errorf("nextBefore = %v、期待 null（9 件しかない）", next)
	}
	counts := map[int64]int64{p3: 3, p1: 1}
	for _, it := range items {
		id := asInt(it["id"])
		if got := srItemCount(t, it); got != counts[id] {
			t.Errorf("レシピ %d の childCount = %d、期待 %d", id, got, counts[id])
		}
	}
	// 対：z1 と z2 は子 0 件の中で、id の大きい z2 が先
	if indexOfID(items, z2) > indexOfID(items, z1) {
		t.Errorf("子 0 件の 2 つが新しい順になっていない（z2=%d が z1=%d より後ろ）", z2, z1)
	}
}

// SR2：子が同数（2 件）のレシピが複数。同数の中は id の大きい順
func TestSR2_Arranged_SameCountNewestFirst(t *testing.T) {
	e, a, b := srSetup(t)
	pb := e.srOrig(t, a.access)
	pa := e.srOrig(t, a.access)
	pc := e.srOrig(t, a.access)
	pd := e.srOrig(t, a.access) // 子 1 件（同数の仲間ではない）
	for _, p := range []int64{pa, pb, pc} {
		e.srKids(t, b.access, p, 2)
	}
	e.srKids(t, b.access, pd, 1)

	items, _, _ := e.listItems(t, "sort=arranged")
	ids := itemIDs(items)
	wantHead := append(srDesc(pa, pb, pc), pd)
	assertIDList(t, "先頭の 4 件", ids[:4], wantHead)
	for i := 0; i < 3; i++ {
		if got := srItemCount(t, items[i]); got != 2 {
			t.Errorf("%d 番目の childCount = %d、期待 2", i+1, got)
		}
	}
	if got := srItemCount(t, items[3]); got != 1 {
		t.Errorf("4 番目の childCount = %d、期待 1", got)
	}
}

// SR3：子が 0 件のレシピだけ。新しい順で出る（空の配列にならない）
func TestSR3_Arranged_AllZeroIsNewestFirst(t *testing.T) {
	e, a, _ := srSetup(t)
	ids := e.seedRecipes(t, a.access, 5, "R")
	items, next, _ := e.listItems(t, "sort=arranged")
	if len(items) != 5 {
		t.Fatalf("件数 = %d、期待 5（空の配列にならない）", len(items))
	}
	assertIDList(t, "子 0 件だけ", itemIDs(items), srDesc(ids...))
	for _, it := range items {
		if srItemCount(t, it) != 0 || srItemArr(t, it) {
			t.Errorf("元のレシピの childCount・isArrangement が 0・偽でない: %v", it)
		}
	}
	if next != nil {
		t.Errorf("nextBefore = %v、期待 null", next)
	}
}

// ---------------------------------------------------------------------------
// SR4〜SR7：数え方
// ---------------------------------------------------------------------------

// SR4：祖父 → 親 → 孫。祖父の childCount は 1（孫は数えない）
func TestSR4_ChildCount_DirectChildrenOnly(t *testing.T) {
	e, a, b := srSetup(t)
	g := e.srOrig(t, a.access)
	p := e.srKid(t, b.access, g)
	k := e.srKid(t, a.access, p)
	items, _, _ := e.listItems(t, "sort=arranged")
	// 祖父と親はどちらも 1 件：id の大きい親が先、孫（0 件）が最後
	assertIDList(t, "祖父・親・孫", itemIDs(items), []int64{p, g, k})
	want := map[int64]int64{g: 1, p: 1, k: 0}
	wantArr := map[int64]bool{g: false, p: true, k: true}
	for _, it := range items {
		id := asInt(it["id"])
		if got := srItemCount(t, it); got != want[id] {
			t.Errorf("レシピ %d の childCount = %d、期待 %d", id, got, want[id])
		}
		if got := srItemArr(t, it); got != wantArr[id] {
			t.Errorf("レシピ %d の isArrangement = %v、期待 %v", id, got, wantArr[id])
		}
	}
}

// SR5：子を削除すると数えられず順位が下がる。削除・再アレンジを繰り返しても、実際の行数と同じ
func TestSR5_ChildCount_FollowsRealRows(t *testing.T) {
	e, a, b := srSetup(t)
	p := e.srOrig(t, a.access)
	q := e.srOrig(t, a.access)
	kp := e.srKids(t, b.access, p, 3)
	e.srKids(t, b.access, q, 2)

	check := func(label string, wantFirst int64) {
		t.Helper()
		items, _, _ := e.listItems(t, "sort=arranged")
		if got := asInt(items[0]["id"]); got != wantFirst {
			t.Errorf("%s：先頭 = %d、期待 %d", label, got, wantFirst)
		}
		for _, it := range items {
			id := asInt(it["id"])
			if got, want := srItemCount(t, it), e.srCountDB(t, id); got != want {
				t.Errorf("%s：レシピ %d の childCount = %d、DB の実際の子の数 %d", label, id, got, want)
			}
		}
	}
	check("最初（p=3・q=2）", p)

	e.mustDelete(t, b.access, kp[0])
	e.mustDelete(t, b.access, kp[1])
	check("p の子を 2 件削除（p=1・q=2）", q)
	items, _, _ := e.listItems(t, "sort=arranged")
	for _, it := range items {
		if id := asInt(it["id"]); id == kp[0] || id == kp[1] {
			t.Errorf("削除した子 %d が一覧に出ている", id)
		}
	}

	// 削除と再アレンジの繰り返しでも、ずれない
	for round := 0; round < 3; round++ {
		e.srKids(t, b.access, p, 2)
		check(fmt.Sprintf("%d 回目の再アレンジのあと（p=3）", round+1), p)
		// 足した子のうち新しい 2 件を削除
		ids := e.srInts(t, "SELECT id FROM recipes WHERE parent_recipe_id = ? ORDER BY id DESC LIMIT 2", p)
		for _, id := range ids {
			e.mustDelete(t, b.access, id)
		}
		check(fmt.Sprintf("%d 回目の削除のあと（p=1）", round+1), q)
	}
}

// SR6：親が削除されたアレンジ版。一覧に残り、isArrangement は真。DB の parent_recipe_id も残る
func TestSR6_ParentDeleted_ChildStaysInList(t *testing.T) {
	e, a, b := srSetup(t)
	p := e.srOrig(t, a.access)
	c := e.srKid(t, b.access, p)
	gc := e.srKid(t, a.access, c)
	e.mustDelete(t, a.access, p)

	if got := e.count(t, "SELECT parent_recipe_id FROM recipes WHERE id = ?", c); int64(got) != p {
		t.Errorf("親を削除したあとの子の parent_recipe_id = %d、期待 %d のまま（外部キーなし）", got, p)
	}
	items, _, _ := e.listItems(t, "sort=arranged")
	assertIDList(t, "親の削除後", itemIDs(items), []int64{c, gc})
	if !srItemArr(t, items[0]) || srItemCount(t, items[0]) != 1 {
		t.Errorf("親が削除された子の isArrangement・childCount = %v・%v、期待 真・1（自分の子はそのまま数える）", items[0]["isArrangement"], items[0]["childCount"])
	}
	if !srItemArr(t, items[1]) || srItemCount(t, items[1]) != 0 {
		t.Errorf("孫の isArrangement・childCount = %v・%v、期待 真・0", items[1]["isArrangement"], items[1]["childCount"])
	}
}

// SR7：自分のレシピに自分でアレンジを足した分も数える。詳細の arrange.childCount と一覧の childCount が同じ
func TestSR7_ChildCount_AuthorMayArrangeOwn_SameAsDetail(t *testing.T) {
	e, a, b := srSetup(t)
	p := e.srOrig(t, a.access)
	plain := e.srOrig(t, a.access)
	e.srKid(t, a.access, p) // 作者本人
	e.srKid(t, b.access, p)

	items, _, _ := e.listItems(t, "sort=arranged")
	if got := asInt(items[0]["id"]); got != p {
		t.Fatalf("先頭 = %d、期待 %d（子 2 件）", got, p)
	}
	if got := srItemCount(t, items[0]); got != 2 {
		t.Errorf("自分への子を含めた childCount = %d、期待 2", got)
	}
	for _, it := range items {
		id := asInt(it["id"])
		detail := asInt(arrOf(t, e.getRecipe(t, id))["childCount"])
		if got := srItemCount(t, it); got != detail {
			t.Errorf("レシピ %d：一覧の childCount = %d、詳細の arrange.childCount = %d", id, got, detail)
		}
	}
	// 対：子のないレシピは 0
	for _, it := range items {
		if asInt(it["id"]) == plain && srItemCount(t, it) != 0 {
			t.Errorf("子のないレシピの childCount が 0 でない")
		}
	}
}

// ---------------------------------------------------------------------------
// SR8〜SR11：続きの目印・ページ
// ---------------------------------------------------------------------------

// srBuild25 は、25 件（元 18＋子ありの親 3〔子の数 2・1・1〕＋子 4）を作る。
func srBuild25(t *testing.T, e *testEnv, a, b session) {
	t.Helper()
	e.seedRecipes(t, a.access, 9, "元")
	pa := e.srOrig(t, a.access)
	e.seedRecipes(t, a.access, 9, "元")
	pb := e.srOrig(t, a.access)
	pc := e.srOrig(t, a.access)
	e.srKids(t, b.access, pa, 2)
	e.srKids(t, b.access, pb, 1)
	e.srKids(t, b.access, pc, 1)
}

// SR8：21 件以上で 2 ページ目へ。nextBefore は <子の数>-<id>（その回の最後の件）。最後は null
func TestSR8_Paging_CursorIsCountDashID(t *testing.T) {
	e, a, b := srSetup(t)
	srBuild25(t, e, a, b)
	order := e.srOracle(t)
	if len(order) != 25 {
		t.Fatalf("準備の件数 = %d、期待 25", len(order))
	}
	items, next, _ := e.listItems(t, "sort=arranged")
	assertIDList(t, "1 ページ目", itemIDs(items), order[:20])
	last := order[19]
	wantNext := fmt.Sprintf("%d-%d", e.srCountDB(t, last), last)
	if next != wantNext {
		t.Errorf("nextBefore = %#v、期待 %q（その回の最後の件の <子の数>-<id>）", next, wantNext)
	}
	items2, next2, _ := e.listItems(t, "sort=arranged&before="+beforeParam(t, next))
	assertIDList(t, "2 ページ目", itemIDs(items2), order[20:])
	if next2 != nil {
		t.Errorf("最後のページの nextBefore = %#v、期待 null", next2)
	}
}

// SR8（ちょうど 20 件で終わる場合の対）：20 件ちょうどなら 1 ページで null、21 件なら 2 ページ目がある
func TestSR8_Paging_ExactlyTwentyEndsWithNull(t *testing.T) {
	e20, a20, _ := srSetup(t)
	e20.seedRecipes(t, a20.access, 20, "R")
	items, next, _ := e20.listItems(t, "sort=arranged")
	if len(items) != 20 || next != nil {
		t.Errorf("20 件ちょうど：件数 %d・nextBefore %#v、期待 20 件・null", len(items), next)
	}
	e21, a21, _ := srSetup(t)
	e21.seedRecipes(t, a21.access, 21, "R")
	items, next, _ = e21.listItems(t, "sort=arranged")
	if len(items) != 20 || next == nil {
		t.Errorf("21 件：件数 %d・nextBefore %#v、期待 20 件・null でない", len(items), next)
	}
}

// SR9：同じ子の数（1 件）が 2 ページにまたがる。書き込みがなければ、飛ばし・重複なしで 1 件ずつ出る
func TestSR9_Paging_SameCountAcrossPages(t *testing.T) {
	e, a, b := srSetup(t)
	for i := 0; i < 25; i++ {
		e.srKid(t, b.access, e.srOrig(t, a.access))
	}
	order := e.srOracle(t)
	items := e.srReadAll(t, "sort=arranged", "")
	assertIDList(t, "全ページ", itemIDs(items), order)
	seen := map[int64]bool{}
	for _, id := range itemIDs(items) {
		if seen[id] {
			t.Errorf("レシピ %d が 2 回出た", id)
		}
		seen[id] = true
	}
	// 子 1 件の 25 件が、1 ページ目の終わりと 2 ページ目の始めにまたがっている
	if got := srItemCount(t, items[19]); got != 1 {
		t.Errorf("20 番目の childCount = %d、期待 1", got)
	}
	if got := srItemCount(t, items[20]); got != 1 {
		t.Errorf("21 番目の childCount = %d、期待 1（同数が 2 ページにまたがる）", got)
	}
}

// SR10：目印の件が、子 N 件のレシピの最後の件（子の数が切りかわる境目）
func TestSR10_Paging_CountChangesAtPageBoundary(t *testing.T) {
	noPostRateLimit(t) // ページの境目を作るために多く作る（投稿の速さの上限の話ではない）
	e, a, b := srSetup(t)
	u1 := e.srOrig(t, a.access)
	u2 := e.srOrig(t, a.access)
	t3 := e.srOrig(t, a.access)
	var twos []int64
	for i := 0; i < 19; i++ {
		twos = append(twos, e.srOrig(t, a.access))
	}
	e.srKids(t, b.access, t3, 3)
	for _, p := range twos {
		e.srKids(t, b.access, p, 2)
	}
	e.srKids(t, b.access, u1, 1)
	e.srKids(t, b.access, u2, 1)

	order := e.srOracle(t)
	// 準備の確かめ：20 番目が子 2 件の最後の件、21 番目は子 2 件より少ない
	if e.srCountDB(t, order[19]) != 2 || e.srCountDB(t, order[20]) >= 2 {
		t.Fatalf("準備がまちがっている：20 番目の子の数 %d、21 番目 %d", e.srCountDB(t, order[19]), e.srCountDB(t, order[20]))
	}
	items, next, _ := e.listItems(t, "sort=arranged")
	assertIDList(t, "1 ページ目", itemIDs(items), order[:20])
	if want := fmt.Sprintf("2-%d", order[19]); next != want {
		t.Errorf("nextBefore = %#v、期待 %q", next, want)
	}
	items2, _, _ := e.listItems(t, "sort=arranged&before="+beforeParam(t, next))
	assertIDList(t, "2 ページ目", itemIDs(items2), order[20:40])
	// 子 2 件のレシピが再び出ない・子 1 件のレシピが落ちない
	got2 := map[int64]bool{}
	for _, id := range itemIDs(items2) {
		got2[id] = true
	}
	for _, p := range twos {
		if got2[p] {
			t.Errorf("子 2 件のレシピ %d が 2 ページ目にも出た", p)
		}
	}
	if !got2[u1] || !got2[u2] {
		t.Errorf("子 1 件のレシピ（%d・%d）が 2 ページ目に出ない（落ちた）", u1, u2)
	}
}

// SR10b：目印の件が子ありの最後の件（次のページが子 0 件から始まる）
func TestSR10b_Paging_CursorAtLastWithChildren(t *testing.T) {
	e, a, b := srSetup(t)
	for i := 0; i < 10; i++ {
		e.srOrig(t, a.access)
	}
	pa := e.srOrig(t, a.access) // 子 2 件
	pb := e.srOrig(t, a.access) // 子 1 件（id の小さいほう＝子ありの最後）
	pc := e.srOrig(t, a.access) // 子 1 件
	e.srKids(t, b.access, pa, 2)
	e.srKids(t, b.access, pb, 1)
	e.srKids(t, b.access, pc, 1)
	for i := 0; i < 11; i++ {
		e.srOrig(t, a.access)
	}
	zeros := e.srZeros(t)
	if len(zeros) != 25 {
		t.Fatalf("準備：子 0 件が %d 件、期待 25", len(zeros))
	}
	if zeros[0] < pc || zeros[len(zeros)-1] > pa {
		t.Fatalf("準備：子 0 件の id に、親より大きいもの・小さいものが混ざっていない")
	}

	// 目印は、子 1 件の 2 件のうち id の小さいほう（pb）
	items, next, _ := e.listItems(t, fmt.Sprintf("sort=arranged&before=1-%d", pb))
	assertIDList(t, "目印 1-pb の次のページ", itemIDs(items), zeros[:20])
	if want := fmt.Sprintf("0-%d", zeros[19]); next != want {
		t.Errorf("nextBefore = %#v、期待 %q", next, want)
	}
	for _, it := range items {
		if srItemCount(t, it) != 0 {
			t.Errorf("子ありのレシピ %v が、目印より後ろに出た", it["id"])
		}
	}
	items2, next2, _ := e.listItems(t, "sort=arranged&before="+beforeParam(t, next))
	assertIDList(t, "残りの 5 件", itemIDs(items2), zeros[20:])
	if next2 != nil {
		t.Errorf("最後の nextBefore = %#v、期待 null", next2)
	}
	// 先頭から全部読んでも、同じ並び
	assertIDList(t, "全ページ", itemIDs(e.srReadAll(t, "sort=arranged", "")), e.srOracle(t))
}

// SR11：before=0-N（子 0 件の目印）は通り、id が N より小さい子 0 件が続く
func TestSR11_Cursor_ZeroCountMarkerIsValid(t *testing.T) {
	e, a, b := srSetup(t)
	ids := e.seedRecipes(t, a.access, 8, "元")
	e.srKid(t, b.access, e.srOrig(t, a.access)) // 子ありの親と子も混ぜる
	items, next, _ := e.listItems(t, fmt.Sprintf("sort=arranged&before=0-%d", ids[4]))
	assertIDList(t, "0-<5 番目> の続き", itemIDs(items), []int64{ids[3], ids[2], ids[1], ids[0]})
	if next != nil {
		t.Errorf("nextBefore = %#v、期待 null", next)
	}
	// 対：子の数 0 でも 1 以上でも通る
	okMap(t, e.listRaw("sort=arranged&before=1-1"), 200)
}

// ---------------------------------------------------------------------------
// SR12〜SR13：400 になる入力
// ---------------------------------------------------------------------------

// SR12：before の形がまちがい → 400（fields.before）。500 にならない。正しい形は通る（対）
func TestSR12_BadBeforeIs400(t *testing.T) {
	e, a, _ := srSetup(t)
	e.seedRecipes(t, a.access, 3, "R")
	bad := []string{
		"42", "", "3-", "-4", "%2B3-4", "-3-4", "%203-4", "3-4-5", "3-0",
		"99999999999999999999-1",
		"%EF%BC%93-%EF%BC%94", // 全角の数字
		"3-%EF%BC%94",
		"3%20-4",
		"3-4%20",
		"0x3-4",
		"1e3-4",
		"3-99999999999999999999",
	}
	for _, v := range bad {
		rec := e.listRaw("sort=arranged&before=" + v)
		if rec.Code >= 500 {
			t.Errorf("before=%q：状態番号 %d（500 になってはいけない）", v, rec.Code)
			continue
		}
		assertFieldErr(t, rec, "before", "")
	}
	// 壊れたバイト・対でないサロゲート・壊れた %（B3）。arranged でも 500 にならず 400 になる
	for _, v := range []string{"%FF", "%ED%A0%80", "%zz", "3-%FF"} {
		rec := e.listRaw("sort=arranged&before=" + v)
		if rec.Code != 400 {
			t.Errorf("before=%q：状態番号 %d、期待 400", v, rec.Code)
		}
	}
	// 対：正しい形は 200（子の数 0 も、64 ビットの大きい数も）
	for _, v := range []string{"0-5", "3-4", "1-1", "0-1", "9223372036854775807-1", "1-9223372036854775807"} {
		okMap(t, e.listRaw("sort=arranged&before="+v), 200)
	}
}

// SR13：sort の値は 3 つだけ。2 つ付いたときは最初の値が使われる
func TestSR13_SortValuesAndDuplicates(t *testing.T) {
	e, a, b := srSetup(t)
	p := e.srOrig(t, a.access) // 1 件の子がある。作成順では最後、アレンジ順では先頭
	k := e.srKid(t, b.access, p)
	q := e.srOrig(t, a.access)

	for _, v := range []string{"sort=Arranged", "sort=ARRANGED", "sort=arrange", "sort=", "sort=foo", "sort=arranged2", "sort=%20arranged"} {
		assertFieldErr(t, e.listRaw(v), "sort", "")
	}
	created := []int64{q, k, p}
	arranged := []int64{p, q, k}
	ids := func(query string) []int64 {
		items, _, _ := e.listItems(t, query)
		return itemIDs(items)
	}
	assertIDList(t, "sort=arranged", ids("sort=arranged"), arranged)
	assertIDList(t, "sort=created", ids("sort=created"), created)
	assertIDList(t, "sort=created&sort=arranged（最初の値＝新しい順）", ids("sort=created&sort=arranged"), created)
	assertIDList(t, "sort=arranged&sort=created（最初の値＝アレンジが多い順）", ids("sort=arranged&sort=created"), arranged)
	// 先頭の値が空・不正なら 400（最初の値だけを見る）
	assertFieldErr(t, e.listRaw("sort=&sort=created"), "sort", "")
	assertFieldErr(t, e.listRaw("sort=foo&sort=created"), "sort", "")
}

// ---------------------------------------------------------------------------
// SR14〜SR15：読み進める途中の変化
// ---------------------------------------------------------------------------

// SR14：途中で、まだ読んでいないレシピにアレンジが足された。500 にならず、先頭から読み直せば最新の並び
func TestSR14_AddedWhilePaging(t *testing.T) {
	e, a, b := srSetup(t)
	plains := e.seedRecipes(t, a.access, 30, "R")
	before := e.srReadAll(t, "sort=arranged", "")
	if got := asInt(before[0]["id"]); got == plains[0] {
		t.Fatalf("準備：最初から先頭が %d（アレンジ前なのに）", got)
	}
	items, next, _ := e.listItems(t, "sort=arranged")
	if next == nil || len(items) != 20 {
		t.Fatalf("1 ページ目 = %d 件・nextBefore %#v", len(items), next)
	}
	// まだ読んでいない、いちばん古いレシピに、別の人がアレンジを足す
	e.srKid(t, b.access, plains[0])
	rest := e.srContinue(t, "sort=arranged", next) // どのページも 200（listItems が確かめる）
	existing := map[int64]bool{}
	for _, id := range e.srInts(t, "SELECT id FROM recipes") {
		existing[id] = true
	}
	for _, id := range rest {
		if !existing[id] {
			t.Errorf("続きに、存在しないレシピ %d が出た", id)
		}
	}
	// 先頭から読み直すと、最新の並びが 1 回で正しく出る
	again := e.srReadAll(t, "sort=arranged", "")
	assertIDList(t, "読み直し", itemIDs(again), e.srOracle(t))
	if got := asInt(again[0]["id"]); got != plains[0] || srItemCount(t, again[0]) != 1 {
		t.Errorf("読み直しの先頭 = %d（childCount %v）、期待 %d（子 1 件）", got, again[0]["childCount"], plains[0])
	}
}

// SR15：途中で、読み終えた分のレシピの子が削除された。500 にならず、先頭から読み直せば正しい
func TestSR15_ChildDeletedWhilePaging(t *testing.T) {
	e, a, b := srSetup(t)
	p1 := e.srOrig(t, a.access)
	p2 := e.srOrig(t, a.access)
	k1 := e.srKids(t, b.access, p1, 3)
	e.srKids(t, b.access, p2, 2)
	e.seedRecipes(t, a.access, 25, "R")

	items, next, _ := e.listItems(t, "sort=arranged")
	if next == nil || len(items) != 20 || asInt(items[0]["id"]) != p1 {
		t.Fatalf("準備：1 ページ目の先頭 = %v・nextBefore %#v", items[0]["id"], next)
	}
	// 読み終えた p1 の子を全部削除する（p1 は子 0 件の側へ動く）
	for _, k := range k1 {
		e.mustDelete(t, b.access, k)
	}
	rest := e.srContinue(t, "sort=arranged", next)
	deleted := map[int64]bool{}
	for _, k := range k1 {
		deleted[k] = true
	}
	for _, id := range rest {
		if deleted[id] {
			t.Errorf("削除した子 %d が続きに出た", id)
		}
	}
	// 先頭から読み直せば正しい。p1 はもう先頭ではない
	again := e.srReadAll(t, "sort=arranged", "")
	assertIDList(t, "読み直し", itemIDs(again), e.srOracle(t))
	if got := asInt(again[0]["id"]); got != p2 {
		t.Errorf("読み直しの先頭 = %d、期待 %d（子 2 件）", got, p2)
	}
}

// ---------------------------------------------------------------------------
// SR16〜SR17：ほかの並び・取りちがえた目印
// ---------------------------------------------------------------------------

// SR16：sort=created・updated の 1 件にも childCount・isArrangement が入る。並び・目印・400 は今までどおり
func TestSR16_OtherSortsHaveNewFields(t *testing.T) {
	e, a, b := srSetup(t)
	p := e.srOrig(t, a.access)
	k := e.srKid(t, b.access, p)
	q := e.srOrig(t, a.access)
	wantIDs := []int64{q, k, p}
	wantCount := map[int64]int64{p: 1, k: 0, q: 0}
	wantArr := map[int64]bool{p: false, k: true, q: false}
	for _, query := range []string{"", "sort=created", "sort=updated"} {
		items, _, _ := e.listItems(t, query)
		assertIDList(t, "query="+query, itemIDs(items), wantIDs)
		for _, it := range items {
			id := asInt(it["id"])
			if got := srItemCount(t, it); got != wantCount[id] {
				t.Errorf("query=%q：レシピ %d の childCount = %d、期待 %d", query, id, got, wantCount[id])
			}
			if got := srItemArr(t, it); got != wantArr[id] {
				t.Errorf("query=%q：レシピ %d の isArrangement = %v、期待 %v", query, id, got, wantArr[id])
			}
		}
	}
	// 400 の決まりは今までどおり（対：形が合えば 200）
	assertFieldErr(t, e.listRaw("sort=created&before=3-42"), "before", "")
	assertFieldErr(t, e.listRaw("sort=updated&before=42"), "before", "")
	okMap(t, e.listRaw("sort=created&before=42"), 200)
	okMap(t, e.listRaw("sort=updated&before=1794209590-42"), 200)
}

// SR17：取りちがえた目印。形が合えば 500 にならず位置がずれるだけ。作成順の目印（数字だけ）は arranged でも 400
func TestSR17_MixedUpCursors(t *testing.T) {
	e, a, b := srSetup(t)
	p := e.srOrig(t, a.access)
	e.srKids(t, b.access, p, 1)
	e.seedRecipes(t, a.access, 3, "R")

	// arranged に更新順の目印（子の数として読むと、とても大きい）：全部が目印より前なので、先頭と同じ
	top, _, _ := e.listItems(t, "sort=arranged")
	mixed, _, _ := e.listItems(t, "sort=arranged&before=1794209590-42")
	assertIDList(t, "arranged＋更新順の目印", itemIDs(mixed), itemIDs(top))
	// updated に子の数の目印：形が合うので 500 にならない
	okMap(t, e.listRaw("sort=updated&before=3-42"), 200)
	// 作成順の目印（数字だけ）は arranged でも 400
	assertFieldErr(t, e.listRaw("sort=arranged&before=42"), "before", "")
	assertFieldErr(t, e.listRaw("sort=arranged&before=1"), "before", "")
}

// ---------------------------------------------------------------------------
// SR19〜SR20：古い DB・壊れた行
// ---------------------------------------------------------------------------

// SR19：古い版の DB を移行したあと（子が 1 件もない）。全部 childCount 0・isArrangement 偽
func TestSR19_MigratedOldDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES
		(1, 1, '一', '2026-11-01T00:00:01Z'), (2, 1, '二', '2026-11-01T00:00:02Z'), (3, 1, '三', '2026-11-01T00:00:03Z')`)
	e := openTestEnvAt(t, path)
	for _, query := range []string{"sort=arranged", "sort=created", "sort=updated", ""} {
		items, _, _ := e.listItems(t, query)
		assertIDList(t, "query="+query, itemIDs(items), []int64{3, 2, 1})
		for _, it := range items {
			if srItemCount(t, it) != 0 || srItemArr(t, it) {
				t.Errorf("query=%q：移行した元のレシピ %v の childCount・isArrangement が 0・偽でない", query, it["id"])
			}
		}
	}
}

// SR20：壊れた行（2.5 節）。一覧は 500 にならず、ERROR ログを出さない
func TestSR20_BrokenRows_ListIsStable(t *testing.T) {
	queries := []string{"sort=arranged", "sort=created", "sort=updated", ""}
	noError := func(t *testing.T, buf *lgBuf) {
		t.Helper()
		if errs := lgLinesWithLevel(lgLines(t, buf), "ERROR"); len(errs) != 0 {
			t.Errorf("一覧が ERROR ログを出した（詳細・差分・家系図だけが出す決まり）: %s", buf.String())
		}
	}

	t.Run("①親が自分の番号（輪）：isArrangement は偽、自分を数えない", func(t *testing.T) {
		e, buf := lgEnv(t)
		a := e.signup(t, 1)
		loop := e.srOrig(t, a.access)
		loopKid := e.srOrig(t, a.access) // 実際の子を 1 件持つ輪の行
		plain := e.srOrig(t, a.access)
		for _, id := range []int64{loop, loopKid} {
			e.exec(t, "UPDATE recipes SET parent_recipe_id = ?, root_recipe_id = ?, base_snapshot = ? WHERE id = ?", id, id, srSnapEmpty, id)
		}
		kid := e.srInsertOne(t, a.id, loopKid, loopKid, 1, srSnapEmpty)
		buf.Reset()
		wantCount := map[int64]int64{loop: 0, loopKid: 1, plain: 0, kid: 0}
		wantArr := map[int64]bool{loop: false, loopKid: false, plain: false, kid: true}
		for _, query := range queries {
			items, _, _ := e.listItems(t, query)
			if len(items) != 4 {
				t.Fatalf("query=%q：件数 %d、期待 4", query, len(items))
			}
			for _, it := range items {
				id := asInt(it["id"])
				if got := srItemCount(t, it); got != wantCount[id] {
					t.Errorf("query=%q：レシピ %d の childCount = %d、期待 %d（輪の行自身は数えない）", query, id, got, wantCount[id])
				}
				if got := srItemArr(t, it); got != wantArr[id] {
					t.Errorf("query=%q：レシピ %d の isArrangement = %v、期待 %v（輪は元のレシピ扱い）", query, id, got, wantArr[id])
				}
			}
		}
		// sort=arranged の並び：子 1 件の輪の行が先頭
		items, _, _ := e.listItems(t, "sort=arranged")
		assertIDList(t, "輪を含む arranged の並び", itemIDs(items), []int64{loopKid, kid, plain, loop})
		noError(t, buf)
		// 詳細の arrange.childCount と同じ数（詳細は ERROR を出してよいので、一覧の確認のあと）
		for _, id := range []int64{loop, loopKid} {
			if got, want := asInt(arrOf(t, e.getRecipe(t, id))["childCount"]), wantCount[id]; got != want {
				t.Errorf("レシピ %d の詳細の arrange.childCount = %d、期待 %d（一覧と同じ）", id, got, want)
			}
		}
	})

	t.Run("②親があるのに base_snapshot が NULL：isArrangement は真", func(t *testing.T) {
		e, buf := lgEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		p := e.srOrig(t, a.access)
		c := e.srKid(t, b.access, p)
		e.exec(t, "UPDATE recipes SET base_snapshot = NULL WHERE id = ?", c)
		buf.Reset()
		for _, query := range queries {
			items, _, _ := e.listItems(t, query)
			it := items[indexOfID(items, c)]
			if !srItemArr(t, it) {
				t.Errorf("query=%q：base_snapshot が NULL の子の isArrangement が真でない", query)
			}
		}
		noError(t, buf)
	})

	t.Run("③root_recipe_id が NULL で親だけある：isArrangement は真", func(t *testing.T) {
		e, buf := lgEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		p := e.srOrig(t, a.access)
		c := e.srKid(t, b.access, p)
		e.exec(t, "UPDATE recipes SET root_recipe_id = NULL WHERE id = ?", c)
		buf.Reset()
		for _, query := range queries {
			items, _, _ := e.listItems(t, query)
			it := items[indexOfID(items, c)]
			if !srItemArr(t, it) {
				t.Errorf("query=%q：root_recipe_id が NULL の子の isArrangement が真でない", query)
			}
			if got := srItemCount(t, items[indexOfID(items, p)]); got != 1 {
				t.Errorf("query=%q：親の childCount = %d、期待 1", query, got)
			}
		}
		noError(t, buf)
	})
}
