package main

// 第 3 段階 3-3 の ①（サーバー）の「落ちるテスト」：定番（staples）・作りたい（wants）の付ける・外す・一覧・上限・同時・詳細の myStaple／myWant。
// 場面は docs/scenarios-stage3.md の 3.1 節 MR5〜MR7・MR11〜MR19・MR23・MR24。決まりの本体は docs/api-design-stage3.md の 5 節
// 「定番・作りたいの決まり」・2 節の表・8 節（上限の数と文言）・9 節（細部はそこのとおり。ここに書き写さない）。
// 定番と作りたいは決まりが同じなので、同じ検査を 2 つの種類（mrKinds）に流す。
// 本番のコードは使わず、HTTP 越し（NewHandler）と SQL だけで確かめる（まだ無い Go の名前は 1 つも使わない。表 wants・staples は SQL の文字で触る）。
// 実装が作るもの：
//   - 表 wants・staples（主キー (user_id, recipe_id)・created_at。user_id は users、recipe_id は recipes への ON DELETE CASCADE）
//   - GET /api/me/staples・/api/me/wants、PUT／DELETE /api/recipes/{id}/staple・/want、詳細の最上段の myWant・myStaple
//   - トランザクションの前の差しこみ口（runBeforeTxHook）の名前：PUT 定番＝"staple"、PUT 作りたい＝"want"
//     （MR12・MR13 が使う。数えて入れる 1 つのトランザクションの前で呼ぶ。DELETE には要らない）。レシピの削除の "delete" は今の名前のまま
// 「状態を持つ」か：いいえ（理由は scenarios-stage3.md の 3.1 節の冒頭。同時処理は MR12・MR13）。

import (
	"fmt"
	"net/http/httptest"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// 設計書 8 節の表（種類ごとの上限の数と、collection_limit の detail。文言の本体は設計書。コードとの突き合わせは mine_misc_test.go）
const (
	mrLimit     = 200
	mrMsgWant   = "作りたいに入れられるレシピは 200 件までです。いらないものを外してから、もう一度入れてください"
	mrMsgStaple = "定番にできるレシピは 200 件までです。いらないものを外してから、もう一度入れてください"
)

// mrKind は、定番・作りたいの違い（道の名前・一覧の道・表の名前・上限の文言）
type mrKind struct {
	label string // 画面の言葉
	one   string // PUT／DELETE /api/recipes/{id}/<one>。差しこみ口の名前も同じ
	many  string // GET /api/me/<many>。表の名前も同じ
	msg   string // 上限に当たったときの detail
}

var mrKinds = []mrKind{
	{label: "定番", one: "staple", many: "staples", msg: mrMsgStaple},
	{label: "作りたい", one: "want", many: "wants", msg: mrMsgWant},
}

// mrListKinds は、一覧の形・並び・目印・同時の削除・失敗の扱いが定番・作りたいと同じもの（3-4 でお気に入りを足した。FV7）。
// 上限の数がちがうので、上限の場面（MR11・MR12）は mrKinds のまま（お気に入りの上限は social_matrix_test.go が確かめる）
var mrListKinds = append(append([]mrKind{}, mrKinds...), mrKind{label: "お気に入り", one: "favorite", many: "favorites", msg: textFavoriteLimit})

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

func (e *rvEnv) mrMark(k mrKind, method, token string, recipe int64) *httptest.ResponseRecorder {
	return e.call(method, fmt.Sprintf("/api/recipes/%d/%s", recipe, k.one), nil, token)
}

func (e *rvEnv) mrList(k mrKind, token, query string) *httptest.ResponseRecorder {
	return e.call("GET", "/api/me/"+k.many+query, nil, token)
}

// mrRows は、uid が k に持つ行の数（SQL で直接数える）
func (e *rvEnv) mrRows(t *testing.T, k mrKind, uid int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM "+k.many+" WHERE user_id = ?", uid)
}

// mrRowsOfRecipe は、どの人のものでも、recipe に付いている k の行の数
func (e *rvEnv) mrRowsOfRecipe(t *testing.T, k mrKind, recipe int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM "+k.many+" WHERE recipe_id = ?", recipe)
}

func (e *rvEnv) mrCreatedAt(t *testing.T, k mrKind, uid, recipe int64) string {
	t.Helper()
	return e.queryString(t, "SELECT created_at FROM "+k.many+" WHERE user_id = ? AND recipe_id = ?", uid, recipe)
}

// mrNoBody は、204 で本文が空であることを確かめる
func mrNoBody(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
}

// mrFiller は、O のレシピを n 件、SQL で直接足して、その id を古い順で返す（上限の確かめに、本物の投稿の上限〔200 件〕を使わない）
func mrFiller(t *testing.T, e *rvEnv, n int) []int64 {
	t.Helper()
	e.fillRecipes(t, e.o.id, n)
	rows, err := e.store.DB().Query("SELECT id FROM recipes WHERE user_id = ? AND title LIKE 'filler%' ORDER BY id", e.o.id)
	if err != nil {
		t.Fatalf("filler の id を読めない: %v", err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if len(ids) != n {
		t.Fatalf("（準備の失敗）filler が %d 件、期待 %d", len(ids), n)
	}
	return ids
}

// mrSeedRows は、uid の k の行を、ids の分だけ SQL で直接足す（付けた日時は at）
func (e *rvEnv) mrSeedRows(t *testing.T, k mrKind, uid int64, ids []int64, at time.Time) {
	t.Helper()
	ts := formatTS(at)
	for _, id := range ids {
		e.exec(t, "INSERT INTO "+k.many+" (user_id, recipe_id, created_at) VALUES (?, ?, ?)", uid, id, ts)
	}
}

// newMrHookEnv は、トランザクションの前の差しこみ口（beforeTxHook）を使える rvEnv（O・A・B がいる。速さの上限は外してある）
func newMrHookEnv(t *testing.T) (*rvEnv, *App) {
	t.Helper()
	base, app := newCkHookEnv(t)
	noRates(t)
	return &rvEnv{ckEnv: base, a: base.signup(t, 2), b: base.signup(t, 3)}, app
}

// mrReadAll は、k の一覧を、nextBefore をそのまま ?before= に使って最後まで読む（ページごとの件数・行・目印も返す）
func (e *rvEnv) mrReadAll(t *testing.T, k mrKind, token string) (ids []int64, sizes []int, rows []map[string]any, cursors []string) {
	t.Helper()
	query := ""
	for page := 0; page < 12; page++ {
		items, next := storyPage(t, e.mrList(k, token, query))
		sizes = append(sizes, len(items))
		for _, it := range items {
			ids = append(ids, asInt(it["id"]))
			rows = append(rows, it)
		}
		if next == nil {
			return ids, sizes, rows, cursors
		}
		s, ok := next.(string)
		if !ok {
			t.Fatalf("nextBefore が文字でない（`<付けた秒>-<レシピ番号>` の文字のはず）: %#v", next)
		}
		cursors = append(cursors, s)
		query = "?before=" + s
	}
	t.Fatalf("12 ページ読んでも終わらない")
	return nil, nil, nil, nil
}

func int64s(ids []int64) string { return fmt.Sprint(ids) }

// ---------------------------------------------------------------------------
// MR5：付ける・外す・自分のものだけ
// ---------------------------------------------------------------------------

// MR5：PUT を 2 回ずつ（2 回目は 204・行は 1 行のまま・付けた日時も変わらない）、別の人も付ける。me/staples・me/wants は自分のものだけ。
// 付いていない DELETE も、2 回目の DELETE も 204 で何も起きない。DELETE は自分の行だけを外す
func TestMine_MR5_PutDeleteIdempotentAndPerPerson(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
			mrNoBody(t, e.mrMark(k, "DELETE", e.a.access, e.r)) // 付いていない DELETE：何も起きない
			if e.mrRows(t, k, e.a.id) != 0 {
				t.Fatalf("付いていない DELETE で行ができた")
			}
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
			first := e.mrCreatedAt(t, k, e.a.id, e.r)
			e.clock.Advance(10 * time.Minute)
			e.a = e.loginSession(t, e.a)
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r)) // 付いている PUT：何も起きない
			if e.mrRows(t, k, e.a.id) != 1 {
				t.Errorf("2 回 PUT した A の行 = %d、期待 1", e.mrRows(t, k, e.a.id))
			}
			if got := e.mrCreatedAt(t, k, e.a.id, e.r); got != first {
				t.Errorf("2 回目の PUT で付けた日時が %q → %q に変わった（何も起きないはず。変わると一覧の順が動く）", first, got)
			}
			// B も R に付ける（同じレシピに 2 人）。さらに r2 にも
			mrNoBody(t, e.mrMark(k, "PUT", e.b.access, e.r))
			e.clock.Advance(time.Second)
			mrNoBody(t, e.mrMark(k, "PUT", e.b.access, r2))
			if got := e.count(t, "SELECT COUNT(*) FROM "+k.many); got != 3 {
				t.Errorf("行の合計 = %d、期待 3（A の R・B の R・B の r2）", got)
			}
			if ids, _, _, _ := e.mrReadAll(t, k, e.a.access); !idsEqual(ids, []int64{e.r}) {
				t.Errorf("A の一覧 = %v、期待 [%d]（A のものだけ。B の r2 は出ない）", ids, e.r)
			}
			if ids, _, _, _ := e.mrReadAll(t, k, e.b.access); !idsEqual(ids, []int64{r2, e.r}) {
				t.Errorf("B の一覧 = %v、期待 [%d %d]（B のものだけ。新しく付けた順）", ids, r2, e.r)
			}
			// 外す：A の行だけが消える。2 回目は 204 で何も起きない
			mrNoBody(t, e.mrMark(k, "DELETE", e.a.access, e.r))
			if e.mrRows(t, k, e.a.id) != 0 || e.mrRows(t, k, e.b.id) != 2 {
				t.Errorf("A が外したあとの行：A=%d B=%d、期待 0・2（B の分は残る）", e.mrRows(t, k, e.a.id), e.mrRows(t, k, e.b.id))
			}
			mrNoBody(t, e.mrMark(k, "DELETE", e.a.access, e.r))
			if e.mrRows(t, k, e.a.id) != 0 || e.mrRows(t, k, e.b.id) != 2 {
				t.Errorf("2 回目の DELETE で行が変わった")
			}
			// 書き足す道ではない：write_log に足さない
			if n := e.count(t, "SELECT COUNT(*) FROM write_log WHERE kind NOT IN ('cook', 'tip')"); n != 0 {
				t.Errorf("write_log に cook・tip 以外の行がある（付ける・外すは速さの上限の対象でない）")
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR6：レシピが削除されたとき
// ---------------------------------------------------------------------------

// MR6：付けたレシピを O が削除 → 行も消える（A の分も B の分も）。一覧にはもう出ない。詳細は 404。別のレシピの行は残る（巻き込まない）
func TestMine_MR6_DeleteRecipeRemovesRows(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			keep := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
			for _, s := range []session{e.a, e.b} {
				mrNoBody(t, e.mrMark(k, "PUT", s.access, e.r))
				mrNoBody(t, e.mrMark(k, "PUT", s.access, keep))
			}
			if got := e.count(t, "SELECT COUNT(*) FROM "+k.many); got != 4 {
				t.Fatalf("前提：行の合計 = %d、期待 4", got)
			}
			assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
			if e.mrRowsOfRecipe(t, k, e.r) != 0 {
				t.Errorf("レシピを消したのに、%s の行が %d 行残った（行き先のない行）", k.label, e.mrRowsOfRecipe(t, k, e.r))
			}
			if got := e.count(t, "SELECT COUNT(*) FROM "+k.many); got != 2 {
				t.Errorf("行の合計 = %d、期待 2（別のレシピの行は残る）", got)
			}
			for _, s := range []session{e.a, e.b} {
				if ids, _, _, _ := e.mrReadAll(t, k, s.access); !idsEqual(ids, []int64{keep}) {
					t.Errorf("消したあとの一覧 = %v、期待 [%d]", ids, keep)
				}
			}
			assertErr(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", e.r), nil, e.a.access), 404, "not_found")
		})
	}
}

// ---------------------------------------------------------------------------
// MR7：読み進め・並び
// ---------------------------------------------------------------------------

// MR7：45 件（3 件ずつ同じ秒。同じ秒の中は、わざとレシピの番号の順でなく付けた順がばらばら）→ 20・20・5 件。
// 付けた日時の新しい順、同じ秒はレシピの番号の大きい順。目印は「<秒>-<レシピ番号>」で、続きを読むと重複も抜けもない（ページの境目が同じ秒の中にある）。
// 外してまた付けると日時が新しくなり、先頭に移る
func TestMine_MR7_PagingAndOrder(t *testing.T) {
	isCursor := regexp.MustCompile(`^[0-9]+-[0-9]+$`)
	for _, k := range mrListKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			ids := e.seedRecipes(t, e.o.access, 45, "並び")
			type put struct{ id, secs int64 }
			var puts []put
			for g := 0; g < 15; g++ {
				// 同じ秒の 3 件を、番号の順とちがう順（大・小・中）で付ける
				for _, i := range []int{3*g + 2, 3 * g, 3*g + 1} {
					mrNoBody(t, e.mrMark(k, "PUT", e.a.access, ids[i]))
					puts = append(puts, put{ids[i], e.clock.Now().Unix()})
				}
				e.clock.Advance(time.Second)
			}
			sort.Slice(puts, func(i, j int) bool {
				if puts[i].secs != puts[j].secs {
					return puts[i].secs > puts[j].secs
				}
				return puts[i].id > puts[j].id
			})
			want := make([]int64, len(puts))
			for i, p := range puts {
				want[i] = p.id
			}
			got, sizes, rows, cursors := e.mrReadAll(t, k, e.a.access)
			if fmt.Sprint(sizes) != "[20 20 5]" {
				t.Errorf("ページの件数 = %v、期待 [20 20 5]", sizes)
			}
			if !idsEqual(got, want) {
				t.Errorf("一覧の並び\n 得た %s\n 期待 %s（付けた秒の新しい順・同じ秒はレシピの番号の大きい順）", int64s(got), int64s(want))
			}
			if len(cursors) != 2 {
				t.Fatalf("目印（nextBefore）が %d 個、期待 2（1・2 ページ目）: %v", len(cursors), cursors)
			}
			for i, c := range cursors {
				if !isCursor.MatchString(c) {
					t.Errorf("%d ページ目の nextBefore = %q、期待 半角数字 2 つを - でつないだ形", i+1, c)
				}
				lastID := want[20*(i+1)-1]
				if !strings.HasSuffix(c, fmt.Sprintf("-%d", lastID)) {
					t.Errorf("%d ページ目の nextBefore = %q、期待 最後の行のレシピ番号 %d で終わる形", i+1, c, lastID)
				}
			}
			for i, r := range rows {
				assertISOUTC(t, r["addedAt"], fmt.Sprintf("%d 件目の addedAt", i+1))
			}
			// 外してまた付ける：日時が新しくなり、先頭に移る
			oldest := ids[0]
			mrNoBody(t, e.mrMark(k, "DELETE", e.a.access, oldest))
			e.clock.Advance(time.Minute)
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, oldest))
			first, _, _, _ := e.mrReadAll(t, k, e.a.access)
			if len(first) != 45 || first[0] != oldest {
				t.Errorf("付け直したあとの一覧 = %v（%d 件）、期待 45 件で %d が先頭", first, len(first), oldest)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR11：上限
// ---------------------------------------------------------------------------

// MR11：200 件持つ A がさらに別のレシピへ PUT → 429 collection_limit（detail に何の上限か）。すでに付いているレシピへの PUT は 204（行は 1 行のまま）。
// DELETE は通り、外したあとは付けられる（199 → 200 は通り、また 429）。ほかの種類・ほかの人は数えない
func TestMine_MR11_Limit(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			ids := mrFiller(t, e, mrLimit+1)
			e.mrSeedRows(t, k, e.a.id, ids[:mrLimit], e.clock.Now())
			if e.mrRows(t, k, e.a.id) != mrLimit {
				t.Fatalf("（準備の失敗）行が %d", e.mrRows(t, k, e.a.id))
			}
			// 新しく付ける：429
			assertLimit(t, e.mrMark(k, "PUT", e.a.access, ids[mrLimit]), "collection_limit", k.msg, retryNone)
			if e.mrRows(t, k, e.a.id) != mrLimit || e.mrRowsOfRecipe(t, k, ids[mrLimit]) != 0 {
				t.Errorf("429 なのに行が増えた（%d 行）", e.mrRows(t, k, e.a.id))
			}
			// すでに付いている：204（帯が出ない）・行は 1 行のまま
			before := e.mrCreatedAt(t, k, e.a.id, ids[0])
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, ids[0]))
			if e.mrRows(t, k, e.a.id) != mrLimit || e.mrCreatedAt(t, k, e.a.id, ids[0]) != before {
				t.Errorf("上限ちょうどでの付け済みの PUT で行が変わった")
			}
			// ほかの種類・ほかの人は数えない
			other := mrKinds[0]
			if k.one == "staple" {
				other = mrKinds[1]
			}
			mrNoBody(t, e.mrMark(other, "PUT", e.a.access, ids[mrLimit]))
			mrNoBody(t, e.mrMark(k, "PUT", e.b.access, ids[mrLimit]))
			// DELETE は通る。外せば付けられる（199 → 200）。また 200 件なので次は 429
			mrNoBody(t, e.mrMark(k, "DELETE", e.a.access, ids[5]))
			if e.mrRows(t, k, e.a.id) != mrLimit-1 {
				t.Fatalf("外したあとの行 = %d、期待 %d", e.mrRows(t, k, e.a.id), mrLimit-1)
			}
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, ids[mrLimit]))
			if e.mrRows(t, k, e.a.id) != mrLimit {
				t.Errorf("200 件目の行 = %d、期待 %d（200 件目までは付けられる）", e.mrRows(t, k, e.a.id), mrLimit)
			}
			assertLimit(t, e.mrMark(k, "PUT", e.a.access, e.r), "collection_limit", k.msg, retryNone)
			if e.mrRows(t, k, e.a.id) != mrLimit {
				t.Errorf("201 件目が入った（%d 行）", e.mrRows(t, k, e.a.id))
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR12・MR13：同時
// ---------------------------------------------------------------------------

// MR12：199 件持つ A が、別々のレシピへ同時に 2 本 PUT（2 本が、数えて入れるトランザクションの前にそろってから先へ進む）
// → 1 本が 204・もう 1 本が 429。200 件を超えない
func TestMine_MR12_ConcurrentPutAtLimit(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e, app := newMrHookEnv(t)
			ids := mrFiller(t, e, mrLimit+1)
			e.mrSeedRows(t, k, e.a.id, ids[:mrLimit-1], e.clock.Now())
			targets := []int64{ids[mrLimit-1], ids[mrLimit]}
			ov := newLimOverlap(2)
			app.beforeTxHook = func(op string) {
				if op == k.one {
					ov.arrive()
				}
			}
			recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder { return e.mrMark(k, "PUT", e.a.access, targets[i]) })
			if ov.arrived() != 2 {
				t.Fatalf("PUT が runBeforeTxHook(%q) を呼んでいない／2 本がそろわない（着いた本数 %d）", k.one, ov.arrived())
			}
			if c := statusCounts(recs); c[204] != 1 || c[429] != 1 {
				t.Fatalf("状態番号 %v、期待 204 が 1・429 が 1", c)
			}
			assertLimit(t, pickStatus(t, recs, 429), "collection_limit", k.msg, retryNone)
			if got := e.mrRows(t, k, e.a.id); got != mrLimit {
				t.Errorf("A の行 = %d、期待 %d（200 件を超えない・1 本は入る）", got, mrLimit)
			}
		})
	}
}

// MR13：付ける間にレシピが削除される（両方の順）。削除が先（確認と保存の間）なら 404（500 にしない・行は残らない）。
// 付けるが先なら 204 で、削除のあと行も消える。行だけが残って詳細のない形にならない
func TestMine_MR13_PutVersusRecipeDelete(t *testing.T) {
	for _, k := range mrListKinds {
		t.Run(k.label+"：削除が先", func(t *testing.T) {
			e, app := newMrHookEnv(t)
			fired := false
			var once sync.Once
			app.beforeTxHook = func(op string) {
				if op == k.one {
					once.Do(func() { fired = true; assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204) })
				}
			}
			rec := e.mrMark(k, "PUT", e.a.access, e.r)
			if !fired {
				t.Fatalf("PUT が runBeforeTxHook(%q) を呼んでいない", k.one)
			}
			assertErr(t, rec, 404, "not_found") // 外部キーの失敗を 500 にしない
			if n := e.count(t, "SELECT COUNT(*) FROM "+k.many); n != 0 {
				t.Errorf("レシピが消えたのに行が %d 行できた", n)
			}
		})
		t.Run(k.label+"：付けるが先", func(t *testing.T) {
			e, app := newMrHookEnv(t)
			var once sync.Once
			var inner *httptest.ResponseRecorder
			app.beforeTxHook = func(op string) {
				if op == "delete" {
					once.Do(func() { inner = e.mrMark(k, "PUT", e.a.access, e.r) })
				}
			}
			assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
			if inner == nil {
				t.Fatalf("レシピの削除が runBeforeTxHook(\"delete\") を呼んでいない")
			}
			mrNoBody(t, inner)
			if n := e.count(t, "SELECT COUNT(*) FROM "+k.many); n != 0 {
				t.Errorf("レシピを消したあとに行が %d 行残った（ON DELETE CASCADE）", n)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR14：道の形
// ---------------------------------------------------------------------------

// MR14：存在しない・読めない・削除された id へ PUT／DELETE は 404。札なし・正しくない札は 401（番号の形より先）。
// メソッドちがいは 405（Allow は DELETE,PUT）。別の道は 404。何も増えない
func TestMine_MR14_MarkRoutes(t *testing.T) {
	for _, k := range mrListKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			gone := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
			assertStatus(t, e.deleteRecipe(e.o.access, gone), 204)
			for _, m := range []string{"PUT", "DELETE"} {
				assertErr(t, e.mrMark(k, m, e.a.access, 999999), 404, "not_found")
				assertErr(t, e.mrMark(k, m, e.a.access, gone), 404, "not_found")
				for _, id := range []string{"abc", "0", "-1", "99999999999999999999", "1.5", "+1", "%00", "%FF"} {
					assertErr(t, e.call(m, "/api/recipes/"+id+"/"+k.one, nil, e.a.access), 404, "not_found")
					// 札が番号の形より先（札なし・正しくない札は、読めない番号でも 401）
					assertErr(t, e.call(m, "/api/recipes/"+id+"/"+k.one, nil, ""), 401, "unauthorized")
					assertErr(t, e.call(m, "/api/recipes/"+id+"/"+k.one, nil, "garbage"), 401, "unauthorized")
				}
				assertErr(t, e.mrMark(k, m, "", e.r), 401, "unauthorized")
				assertErr(t, e.mrMark(k, m, "garbage", e.r), 401, "unauthorized")
				assertErr(t, e.mrMark(k, m, "", 999999), 401, "unauthorized") // 札の確認が、ないことの確認より先
			}
			for _, m := range []string{"GET", "POST", "PATCH"} {
				rec := e.mrMark(k, m, e.a.access, e.r)
				assertErr(t, rec, 405, "method_not_allowed")
				if got := allowSet(rec); got != "DELETE,PUT" {
					t.Errorf("%s の Allow = %q、期待 DELETE と PUT", m, got)
				}
			}
			for _, p := range []string{"/api/recipes/%d/" + k.one + "/", "/api/recipes/%d/" + k.many, "/api/recipes/%d/" + strings.ToUpper(k.one[:1]) + k.one[1:], "/api/recipes/%d/" + k.one + "/x"} {
				for _, m := range []string{"GET", "PUT", "DELETE"} {
					assertErr(t, e.call(m, fmt.Sprintf(p, e.r), nil, e.a.access), 404, "not_found")
				}
			}
			if n := e.count(t, "SELECT COUNT(*) FROM "+k.many); n != 0 {
				t.Errorf("断った要求で行が %d 行できた", n)
			}
			// ある の対
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
		})
	}
}

// MR14（レビュー N4）：番号として読めない id は、PUT・DELETE 以外のメソッドでも 404（405 に分けない）。コツ・なるほどの道と同じ。
// PUT・DELETE は札（401）が先のまま。読める番号で PUT・DELETE 以外のときは今までどおり 405・Allow つき（「ある」の対）
func TestMine_MR14_UnreadableIdAnyMethodIs404(t *testing.T) {
	e := newRvEnv(t)
	paths := []string{"/api/recipes/%s/staple", "/api/recipes/%s/want", "/api/cooks/%s/dismiss"}
	for _, p := range paths {
		for _, id := range []string{"abc", "0", "-1", "99999999999999999999", "1.5", "+1", "%00", "%FF"} {
			for _, m := range []string{"GET", "POST", "PATCH", "HEAD"} {
				for _, tok := range []string{e.a.access, ""} {
					rec := e.call(m, fmt.Sprintf(p, id), nil, tok)
					if rec.Code != 404 {
						t.Errorf("%s %s（札 %q）= %d、期待 404（読めない番号は、メソッドによらず 404）", m, fmt.Sprintf(p, id), tok, rec.Code)
					}
				}
			}
			// PUT・DELETE は札が先
			for _, m := range []string{"PUT", "DELETE"} {
				assertErr(t, e.call(m, fmt.Sprintf(p, id), nil, ""), 401, "unauthorized")
				assertErr(t, e.call(m, fmt.Sprintf(p, id), nil, e.a.access), 404, "not_found")
			}
		}
		// ある の対：読める番号なら GET は 405 で、Allow は DELETE と PUT
		rec := e.call("GET", fmt.Sprintf(p, "1"), nil, e.a.access)
		assertErr(t, rec, 405, "method_not_allowed")
		if got := allowSet(rec); got != "DELETE,PUT" {
			t.Errorf("%s の Allow = %q、期待 DELETE と PUT", p, got)
		}
	}
}

// ---------------------------------------------------------------------------
// MR15：詳細の myWant・myStaple
// ---------------------------------------------------------------------------

// MR15：詳細（最上段）の myStaple・myWant：付けた人だけ true・別の人は false（キーはある）・未ログインはキーを出さない。ほかの人の付けたことは返らない
func TestMine_MR15_DetailFlags(t *testing.T) {
	e := newRvEnv(t)
	type want struct {
		name           string
		token          string
		staple, wantIt bool
		anon           bool
	}
	check := func(step string, ws ...want) {
		t.Helper()
		for _, w := range ws {
			m := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", e.r), nil, w.token), 200)
			sv, sHas := m["myStaple"]
			wv, wHas := m["myWant"]
			if w.anon {
				if sHas || wHas {
					t.Errorf("%s／%s：未ログインの詳細に myStaple・myWant のキーがある（キーを出さない）: %v", step, w.name, m)
				}
				continue
			}
			if !sHas || !wHas {
				t.Errorf("%s／%s：myStaple・myWant のキーがない（ログイン中は false でも書く）: %v", step, w.name, m)
				continue
			}
			if sv != w.staple || wv != w.wantIt {
				t.Errorf("%s／%s：myStaple=%v myWant=%v、期待 %v・%v", step, w.name, sv, wv, w.staple, w.wantIt)
			}
		}
	}
	check("付ける前",
		want{name: "A", token: e.a.access}, want{name: "B", token: e.b.access}, want{name: "O", token: e.o.access}, want{name: "未ログイン", anon: true})
	mrNoBody(t, e.mrMark(mrKinds[0], "PUT", e.a.access, e.r))
	check("A が定番だけ",
		want{name: "A", token: e.a.access, staple: true}, want{name: "B", token: e.b.access}, want{name: "O", token: e.o.access}, want{name: "未ログイン", anon: true})
	mrNoBody(t, e.mrMark(mrKinds[1], "PUT", e.a.access, e.r))
	mrNoBody(t, e.mrMark(mrKinds[0], "PUT", e.b.access, e.r))
	check("A が両方・B が定番",
		want{name: "A", token: e.a.access, staple: true, wantIt: true}, want{name: "B", token: e.b.access, staple: true}, want{name: "O", token: e.o.access}, want{name: "未ログイン", anon: true})
	mrNoBody(t, e.mrMark(mrKinds[0], "DELETE", e.a.access, e.r))
	check("A が定番を外した",
		want{name: "A", token: e.a.access, wantIt: true}, want{name: "B", token: e.b.access, staple: true}, want{name: "O", token: e.o.access}, want{name: "未ログイン", anon: true})
	// 正しくない札は 401（未ログインの 200 にしない）
	assertErr(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", e.r), nil, "garbage"), 401, "unauthorized")
}

// ---------------------------------------------------------------------------
// MR17：before の形（定番・作りたい）
// ---------------------------------------------------------------------------

// MR17：before は「<付けた秒>-<レシピ番号>」の形だけ。ほかの形は 400（形は fields.before、URL として読めない値は fields なし）。札が先（401）。
// 「ある」の対：本物の nextBefore を使うと続きが出る（25 件を同じ秒に付けて、2 ページ目の 5 件）。2 つ付いたら最初の値
func TestMine_MR17_MarkListBeforeShapes(t *testing.T) {
	for _, k := range mrListKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			ids := mrFiller(t, e, 25)
			e.mrSeedRows(t, k, e.a.id, ids, e.clock.Now()) // 全部同じ秒：並びはレシピの番号の大きい順
			for _, bad := range []string{
				"", "0", "-1", "+5", "1.5", "5", "abc", "1-", "-2", "1-2-3", "1--2", "+1-2", "1-+2", "1.5-2", "1-2.5", "1e3-2", "1-1e3",
				"99999999999999999999-1", "1-99999999999999999999", "%201-2", "1-2%20", "%00", "1-2%00", "abc&before=1-2",
			} {
				assertFieldErr(t, e.mrList(k, e.a.access, "?before="+bad), "before", "")
			}
			for _, bad := range []string{"%", "%zz", "%FF", "%ED%A0%80", "%C0%AF"} {
				if fields := assertErr(t, e.mrList(k, e.a.access, "?before="+bad), 400, "invalid"); len(fields) != 0 {
					t.Errorf("before=%s：fields = %v、期待 なし（URL として読めない値）", bad, fields)
				}
			}
			assertErr(t, e.mrList(k, "", "?before=abc"), 401, "unauthorized") // 形より札が先
			items, next := storyPage(t, e.mrList(k, e.a.access, ""))
			if len(items) != 20 || next == nil {
				t.Fatalf("1 ページ目 = %d 件・nextBefore = %v、期待 20 件と目印", len(items), next)
			}
			cursor, _ := next.(string)
			page2 := storyItems(t, e.mrList(k, e.a.access, "?before="+cursor))
			if len(page2) != 5 {
				t.Errorf("本物の目印で続きを読んだ = %d 件、期待 5", len(page2))
			}
			if got := storyItems(t, e.mrList(k, e.a.access, "?before="+cursor+"&before=abc")); len(got) != 5 {
				t.Errorf("before が 2 つ付いたとき（最初が正しい）= %d 件、期待 5", len(got))
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR18：1 件の欄
// ---------------------------------------------------------------------------

// MR18：一覧の 1 件は、レシピの一覧のカードと同じ欄に addedAt を足したもの（欄の名前ちょうど）。作者名は今の表示名。
// addedAt は付けた日時。メール・ほかの人の行・ほかの人の note は返らない
func TestMine_MR18_RowFields(t *testing.T) {
	for _, k := range mrListKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			e.failCook(t, e.b.access, e.r, map[string]any{"note": "Bのひみつのメモ"})
			cardItems, _, _ := e.listItems(t, "")
			if len(cardItems) == 0 {
				t.Fatalf("（準備の失敗）一覧のカードが 0 件")
			}
			wantKeys := append(sortedKeys(cardItems[0]), "addedAt")
			sort.Strings(wantKeys)
			addedAt := e.clock.Now().UTC().Format("2006-01-02T15:04:05Z")
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
			mrNoBody(t, e.mrMark(k, "PUT", e.b.access, e.r))
			e.exec(t, "UPDATE users SET display_name = '新しい名前' WHERE id = ?", e.o.id)
			rec := e.mrList(k, e.a.access, "")
			items := storyItems(t, rec)
			if len(items) != 1 {
				t.Fatalf("一覧 = %d 件、期待 1（A のもの 1 件。B の行は出ない）: %s", len(items), rec.Body.String())
			}
			if got := strings.Join(sortedKeys(items[0]), ","); got != strings.Join(wantKeys, ",") {
				t.Errorf("1 件の欄 = %s、期待 %s（カードと同じ欄＋addedAt）", got, strings.Join(wantKeys, ","))
			}
			if asInt(items[0]["id"]) != e.r || items[0]["title"] != rvTitle || items[0]["addedAt"] != addedAt {
				t.Errorf("1 件 = %v、期待 id=%d title=%q addedAt=%s", items[0], e.r, rvTitle, addedAt)
			}
			if items[0]["authorDisplayName"] != "新しい名前" {
				t.Errorf("authorDisplayName = %v、期待 今の表示名「新しい名前」", items[0]["authorDisplayName"])
			}
			for _, leak := range []string{"Bのひみつ", "@example.com", e.a.username, e.b.username, e.o.username, "password", "user_id", "userId"} {
				if strings.Contains(rec.Body.String(), leak) {
					t.Errorf("返事に %q が出た: %s", leak, rec.Body.String())
				}
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR19：作者が編集したあと
// ---------------------------------------------------------------------------

// MR19：付けたレシピを作者が編集 → 一覧に今の題が出る（保存した写しを出さない）
func TestMine_MR19_ListShowsCurrentTitle(t *testing.T) {
	for _, k := range mrListKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
			e.mustPut(t, e.o.access, e.r, editBody(1, map[string]any{"title": "新しい題"}))
			items := storyItems(t, e.mrList(k, e.a.access, ""))
			if len(items) != 1 || items[0]["title"] != "新しい題" {
				t.Errorf("編集のあとの一覧 = %v、期待 title が「新しい題」の 1 件", items)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR23：途中で DB が失敗
// ---------------------------------------------------------------------------

// MR23：付ける書き込みが失敗 → 500（JSON）。行が残らない。外す書き込みが失敗しても、行は残ったまま。「ある」の対：失敗の元を外すと 204
func TestMine_MR23_WriteFailureLeavesNothing(t *testing.T) {
	for _, k := range mrListKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			e.exec(t, "CREATE TRIGGER mr23_ins BEFORE INSERT ON "+k.many+" BEGIN SELECT RAISE(ABORT, 'mr23'); END")
			assertErr(t, e.mrMark(k, "PUT", e.a.access, e.r), 500, "server_error")
			if n := e.count(t, "SELECT COUNT(*) FROM "+k.many); n != 0 {
				t.Errorf("付ける書き込みが失敗したのに行が %d 行ある", n)
			}
			e.exec(t, "DROP TRIGGER mr23_ins")
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
			e.exec(t, "CREATE TRIGGER mr23_del BEFORE DELETE ON "+k.many+" BEGIN SELECT RAISE(ABORT, 'mr23'); END")
			assertErr(t, e.mrMark(k, "DELETE", e.a.access, e.r), 500, "server_error")
			if n := e.mrRows(t, k, e.a.id); n != 1 {
				t.Errorf("外す書き込みが失敗したのに行が %d 行（期待 1：残ったまま）", n)
			}
			e.exec(t, "DROP TRIGGER mr23_del")
			mrNoBody(t, e.mrMark(k, "DELETE", e.a.access, e.r))
			if n := e.mrRows(t, k, e.a.id); n != 0 {
				t.Errorf("失敗の元を外したのに DELETE が効かない（%d 行）", n)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// MR24：満杯（L1）のとき
// ---------------------------------------------------------------------------

// MR24：DB が満杯でも、付ける・外す・読むは断らない（行は 1 人 200 件までの上限の中でしか増えない）。
// 「ある」の対：同じ満杯で、記録の書き足しは 429 storage_full
func TestMine_MR24_FullStorageDoesNotBlockMarks(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			newFakeStorage(t, 100, 100)
			assertLimit(t, e.cook(e.a.access, e.r, map[string]any{"result": "good"}, nextKey()), "storage_full", limMsgStorageFull, retryNone)
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
			if ids, _, _, _ := e.mrReadAll(t, k, e.a.access); !idsEqual(ids, []int64{e.r}) {
				t.Errorf("満杯のとき、付けたものを読めない（%v）", ids)
			}
			del := e.mrMark(k, "DELETE", e.a.access, e.r)
			if del.Code == 429 { // 画面の表の「外すの 429 は返らない」の確かめ（mine-remove-matrix.test.ts）。満杯でも上限で断らない
				t.Errorf("満杯のとき、外すが 429 になった")
			}
			mrNoBody(t, del)
			if e.mrRows(t, k, e.a.id) != 0 {
				t.Errorf("満杯のとき、外せない")
			}
		})
	}
}
