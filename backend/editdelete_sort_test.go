package main

// 一覧の並びかえ（GET /api/recipes?sort=created|updated）の API テスト。場面 S1〜S7。
// 決まりは docs/api-design-minimum.md の 2 節・3 節と docs/scenarios-edit-delete.md の 3.1b 節。

import (
	"fmt"
	"regexp"
	"sort"
	"testing"
	"time"
)

// sortRec は、テストの側で覚えておく「レシピ 1 件の更新日時と version」。
type sortRec struct {
	id  int64
	upd time.Time
	ver int
}

// editAt は、いまの時計の時刻でレシピを 1 回編集して、覚えている更新日時と version を進める。
func (e *testEnv) editAt(t *testing.T, token string, m *sortRec) {
	t.Helper()
	e.mustPut(t, token, m.id, editBody(m.ver, map[string]any{"title": fmt.Sprintf("編集%d-%d", m.id, m.ver)}))
	m.ver++
	m.upd = e.clock.Now()
}

// seedModel は、n 件を 1 秒ずつ進めながら投稿する（作成日時＝更新日時）。
func (e *testEnv) seedModel(t *testing.T, token string, n int) []*sortRec {
	t.Helper()
	var out []*sortRec
	for _, id := range e.seedRecipes(t, token, n, "並び") {
		// seedRecipes は 1 件ごとに 1 秒進めるので、作成時刻は「いま」から数えて逆算する
		created := e.clock.Now().Add(-time.Duration(n-len(out)) * time.Second)
		out = append(out, &sortRec{id: id, upd: created, ver: 1})
	}
	return out
}

// expectedUpdatedOrder は、更新順（更新の秒が新しい順、同じ秒は id の大きい順）の id の並び。
func expectedUpdatedOrder(model []*sortRec) []int64 {
	c := append([]*sortRec(nil), model...)
	sort.SliceStable(c, func(i, j int) bool {
		if c[i].upd.Unix() != c[j].upd.Unix() {
			return c[i].upd.Unix() > c[j].upd.Unix()
		}
		return c[i].id > c[j].id
	})
	out := make([]int64, len(c))
	for i, r := range c {
		out[i] = r.id
	}
	return out
}

var cursorRe = regexp.MustCompile(`^\d+-\d+$`)

// checkUpdatedPaging は、更新順を最後まで読み進めて、設計書どおりかをまとめて確かめる。
//   - 20 件ずつ（最後は残り）。続きの目印は「最後の件の更新の秒-id」。最後のページは null（ちょうど 20 件のときも）
//   - 全部つなげると、あるべき並びとちょうど同じ（飛ばしも重複もない）
func checkUpdatedPaging(t *testing.T, e *testEnv, model []*sortRec) {
	t.Helper()
	want := expectedUpdatedOrder(model)
	byID := map[int64]*sortRec{}
	for _, r := range model {
		byID[r.id] = r
	}
	var got []int64
	query := "sort=updated"
	for page := 1; ; page++ {
		if page > len(model)/20+2 {
			t.Fatalf("ページが終わらない")
		}
		items, next, _ := e.listItems(t, query)
		wantLen := 20
		if remain := len(model) - len(got); remain < 20 {
			wantLen = remain
		}
		if len(items) != wantLen {
			t.Fatalf("%d ページ目 = %d 件、期待 %d", page, len(items), wantLen)
		}
		for _, it := range items {
			id := asInt(it["id"])
			got = append(got, id)
			if r := byID[id]; r != nil {
				if wantUpd := r.upd.UTC().Format(time.RFC3339); it["updatedAt"] != wantUpd {
					t.Errorf("id %d の updatedAt = %v、期待 %s", id, it["updatedAt"], wantUpd)
				}
			}
		}
		if len(got) == len(model) {
			if next != nil {
				t.Errorf("最後のページ（全部で %d 件）の nextBefore = %v、期待 null", len(model), next)
			}
			break
		}
		s, ok := next.(string)
		if !ok || !cursorRe.MatchString(s) {
			t.Fatalf("%d ページ目の nextBefore = %#v、期待 「秒-id」の文字", page, next)
		}
		last := byID[asInt(items[len(items)-1]["id"])]
		if last != nil {
			if wantNext := fmt.Sprintf("%d-%d", last.upd.Unix(), last.id); s != wantNext {
				t.Errorf("%d ページ目の nextBefore = %s、期待 %s（最後の件の更新の秒-id）", page, s, wantNext)
			}
		}
		query = "sort=updated&before=" + s
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("更新順の並び（全ページをつなげた）がちがう:\n実際: %v\n期待: %v", got, want)
	}
}

// ---------------------------------------------------------------------------
// S1: sort なし → 作成順
// ---------------------------------------------------------------------------

func TestS01_Sort_DefaultIsCreatedOrder(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.seedRecipes(t, a.access, 25, "作成順")
	// 編集しても、既定の並びは作成順（id の大きい順）のまま
	e.clock.Advance(time.Hour)
	a = e.loginSession(t, a) // 札の期限（15 分）をこえたので、取り直す
	e.mustPut(t, a.access, ids[0], editBody(1, map[string]any{"title": "古いのを編集"}))

	want := make([]int64, len(ids))
	for i, id := range ids {
		want[len(ids)-1-i] = id
	}
	def, nextDef, _ := e.listItems(t, "")
	explicit, nextExp, _ := e.listItems(t, "sort=created")
	if fmt.Sprint(itemIDs(def)) != fmt.Sprint(want[:20]) {
		t.Errorf("sort なし = %v、期待 %v", itemIDs(def), want[:20])
	}
	if fmt.Sprint(itemIDs(explicit)) != fmt.Sprint(itemIDs(def)) || fmt.Sprint(nextExp) != fmt.Sprint(nextDef) {
		t.Errorf("sort なしと sort=created がちがう")
	}
	// 作成順の目印は今までどおり数字（id）。続きも同じ
	if asInt(nextDef) != want[19] {
		t.Errorf("nextBefore = %#v、期待 数字 %d", nextDef, want[19])
	}
	p2, next2, _ := e.listItems(t, fmt.Sprintf("sort=created&before=%d", want[19]))
	if fmt.Sprint(itemIDs(p2)) != fmt.Sprint(want[20:]) || next2 != nil {
		t.Errorf("2 ページ目 = %v（next %v）、期待 %v（null）", itemIDs(p2), next2, want[20:])
	}
}

// ---------------------------------------------------------------------------
// S2: sort=updated で、編集したレシピが先頭
// ---------------------------------------------------------------------------

func TestS02_Sort_EditedRecipeGoesToTop(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	m := e.seedModel(t, a.access, 4)
	created, _, _ := e.listItems(t, "")
	createdBefore := itemIDs(created)

	e.clock.Advance(time.Minute)
	e.editAt(t, a.access, m[1])
	e.clock.Advance(time.Minute)
	e.editAt(t, a.access, m[0])

	upd, _, _ := e.listItems(t, "sort=updated")
	if want := []int64{m[0].id, m[1].id, m[3].id, m[2].id}; fmt.Sprint(itemIDs(upd)) != fmt.Sprint(want) {
		t.Errorf("更新順 = %v、期待 %v", itemIDs(upd), want)
	}
	after, _, _ := e.listItems(t, "sort=created")
	if fmt.Sprint(itemIDs(after)) != fmt.Sprint(createdBefore) {
		t.Errorf("作成順が変わった: %v → %v", createdBefore, itemIDs(after))
	}
	checkUpdatedPaging(t, e, m)
}

// ---------------------------------------------------------------------------
// S3: 更新日時が同じ秒のレシピが複数 → id の大きい順で安定。続きで飛ばし・重複なし
// ---------------------------------------------------------------------------

func TestS03_Sort_SameSecondIsStable(t *testing.T) {
	t.Run("25 件が全部同じ秒", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		var m []*sortRec
		for i := 0; i < 25; i++ { // 時計を進めない
			id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
			m = append(m, &sortRec{id: id, upd: e.clock.Now(), ver: 1})
		}
		checkUpdatedPaging(t, e, m)
		items, _, _ := e.listItems(t, "sort=updated")
		if got := itemIDs(items); got[0] != m[24].id || got[1] != m[23].id {
			t.Errorf("同じ秒は id の大きい順のはず: %v", got[:3])
		}
	})
	t.Run("編集で 25 件が同じ秒にそろい、その途中でページが切れる", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		m := e.seedModel(t, a.access, 30) // 1 秒ずつちがう
		e.clock.Advance(time.Hour)        // ここから時計を止めたまま、25 件を編集する（全部同じ秒）
		a = e.loginSession(t, a)          // 札の期限（15 分）をこえたので、取り直す
		for i := 0; i < 25; i++ {
			e.editAt(t, a.access, m[i])
		}
		checkUpdatedPaging(t, e, m)
	})
	t.Run("同じ秒の中で、同じレシピを 2 回編集しても 1 件は 1 回だけ出る", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		m := e.seedModel(t, a.access, 22)
		e.clock.Advance(time.Hour)
		a = e.loginSession(t, a) // 札の期限（15 分）をこえたので、取り直す
		for round := 0; round < 2; round++ {
			for _, r := range m[:10] {
				e.editAt(t, a.access, r)
			}
		}
		checkUpdatedPaging(t, e, m)
	})
}

// ---------------------------------------------------------------------------
// S4: 21 件以上、2 ページ目へ
// ---------------------------------------------------------------------------

func TestS04_Sort_UpdatedPaging(t *testing.T) {
	noPostRateLimit(t) // 最大 45 件で続きを確かめる（投稿の速さの上限の話ではない）
	for _, total := range []int{20, 21, 40, 41, 45} {
		t.Run(fmt.Sprintf("全部で %d 件", total), func(t *testing.T) {
			e := newTestEnv(t)
			a := e.signup(t, 1)
			m := e.seedModel(t, a.access, total)
			// 作成順と更新順がちがうように、いくつか編集する（秒をずらしながら）
			for _, i := range []int{3, 0, total - 1, 10, 5} {
				e.clock.Advance(time.Minute)
				e.editAt(t, a.access, m[i])
			}
			checkUpdatedPaging(t, e, m)
		})
	}
	t.Run("21 件：1 ページ目の目印は「秒-id」、2 ページ目は 1 件で null", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		m := e.seedModel(t, a.access, 21)
		items, next, _ := e.listItems(t, "sort=updated")
		if len(items) != 20 {
			t.Fatalf("1 ページ目 = %d 件", len(items))
		}

		s, ok := next.(string)
		if !ok || !cursorRe.MatchString(s) {
			t.Fatalf("nextBefore = %#v、期待 「秒-id」の文字", next)
		}
		p2, next2, _ := e.listItems(t, "sort=updated&before="+s)
		if len(p2) != 1 || asInt(p2[0]["id"]) != m[0].id || next2 != nil {
			t.Errorf("2 ページ目 = %v（next %v）、期待 [%d]・null", itemIDs(p2), next2, m[0].id)
		}
	})
	t.Run("続きが空のときの before でも 200（空の一覧、null）", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		e.seedModel(t, a.access, 3)
		items, next, _ := e.listItems(t, "sort=updated&before=1-1")
		if len(items) != 0 || next != nil {
			t.Errorf("items=%v next=%v、期待 空・null", itemIDs(items), next)
		}
	})
}

// ---------------------------------------------------------------------------
// S5: sort の値のまちがい・before の形のちがい → 400
// ---------------------------------------------------------------------------

func TestS05_Sort_BadValuesAre400(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.seedRecipes(t, a.access, 3, "並び")
	for _, q := range []string{"sort=foo", "sort=", "sort=Updated", "sort=UPDATED", "sort=Created", "sort=updated2", "sort=%E6%9B%B4%E6%96%B0"} {
		t.Run(q, func(t *testing.T) {
			assertFieldErr(t, e.listRaw(q), "sort", "")
		})
	}
	// before の形が sort と合わない
	for _, q := range []string{
		"sort=created&before=1794209590-42", // 作成順に「秒-id」
		"before=1794209590-42",              // sort なし（作成順）に「秒-id」
		"sort=updated&before=42",            // 更新順に数字だけ
		"sort=updated&before=abc",
		"sort=updated&before=",
		"sort=updated&before=1794209590-",
		"sort=updated&before=-42",
		"sort=updated&before=1794209590-42-1",
		"sort=updated&before=1794209590_42",
		"sort=updated&before=1794209590-abc",
		"sort=updated&before=abc-42",
		"sort=updated&before=253402300800-1",                  // 9999 年より後の秒（表せる最後の秒 + 1）
		"sort=updated&before=99999999999999999999-1",          // 桁あふれ
		"sort=updated&before=9223372036854775807-1",           // int64 の最大
		"sort=updated&before=1794209590-99999999999999999999", // id の桁あふれ
		"sort=updated&before=%FF",
		"sort=created&before=abc",
		"sort=created&before=0",
		"sort=created&before=-5",
		// 符号つき（%2B は「+」）：ほかの目印と同じく数字だけを通す（2026-12-01、4-1 のサーバーの小さい F10）
		"sort=created&before=%2B5",
		"before=%2B5",
	} {
		t.Run(q, func(t *testing.T) {
			assertErr(t, e.listRaw(q), 400, "invalid")
		})
	}
	// 大きすぎる秒は、桁あふれと同じく 400（fields.before）にそろう（目印なし扱いで 200 にしない）
	for _, q := range []string{
		"sort=updated&before=253402300800-1",
		"sort=updated&before=99999999999999999999-1",
	} {
		assertFieldErr(t, e.listRaw(q), "before", "")
	}
	// 正しい形は通る
	okMap(t, e.listRaw("sort=updated&before=1794209590-42"), 200)
	okMap(t, e.listRaw("sort=updated&before=253402300799-1"), 200) // 表せる最後の秒ちょうどは通る
	okMap(t, e.listRaw("sort=created&before=42"), 200)
	okMap(t, e.listRaw("sort=created"), 200)
	okMap(t, e.listRaw("sort=updated"), 200)
}

// ---------------------------------------------------------------------------
// S6: 読み進める途中で別の人が編集した → 500 にならない
// ---------------------------------------------------------------------------

func TestS06_Sort_EditDuringPagingDoesNotBreak(t *testing.T) {
	for _, sortName := range []string{"updated", "created"} {
		t.Run("sort="+sortName, func(t *testing.T) {
			e := newTestEnv(t)
			a := e.signup(t, 1)
			m := e.seedModel(t, a.access, 25)
			p1, next, _ := e.listItems(t, "sort="+sortName)
			if len(p1) != 20 || next == nil {
				t.Fatalf("1 ページ目 = %d 件・next=%v", len(p1), next)
			}
			// 間に編集が入る：1 ページ目にいたもの(m[10])と、2 ページ目にいるもの(m[2])が先頭へ動く
			e.clock.Advance(time.Minute)
			e.editAt(t, a.access, m[10])
			e.clock.Advance(time.Minute)
			e.editAt(t, a.access, m[2])

			seen := map[int64]int{}
			for _, id := range itemIDs(p1) {
				seen[id]++
			}
			query := "sort=" + sortName + "&before=" + beforeParam(t, next)
			for page := 2; query != ""; page++ {
				if page > 5 {
					t.Fatalf("ページが終わらない")
				}
				items, n, _ := e.listItems(t, query) // 200（500 にならない）
				inPage := map[int64]bool{}
				for _, id := range itemIDs(items) {
					if inPage[id] {
						t.Errorf("同じページに id %d が 2 回ある", id)
					}
					inPage[id] = true
					seen[id]++
				}
				query = ""
				if n != nil {
					query = "sort=" + sortName + "&before=" + beforeParam(t, n)
				}
			}
			for _, r := range m {
				if sortName == "created" {
					// 作成順は id だけで続きが決まるので、編集の影響を受けない：全部ちょうど 1 回
					if seen[r.id] != 1 {
						t.Errorf("作成順：id %d が %d 回出た、期待 ちょうど 1 回", r.id, seen[r.id])
					}
					continue
				}
				// 更新順（決定済み・案 A）：まだ読んでいない 2 ページ目のレシピ(m[2])が編集されて先頭へ動くと、
				// 続きの読み込みでは出ない（飛ばしてよい）。その代わり、読み直した先頭には必ずいる（下で確かめる）。
				// それ以外は、必ずどこかで出る
				if r.id == m[2].id {
					continue
				}
				if seen[r.id] == 0 {
					t.Errorf("id %d が 1 回も出なかった（途中の編集で飛ばされた）", r.id)
				}
			}
			if sortName == "updated" {
				// 飛ばされたレシピは、先頭から読み直せば 1 番上にいる（黙って見えなくならない）
				top, _, _ := e.listItems(t, "sort=updated")
				if len(top) == 0 || asInt(top[0]["id"]) != m[2].id {
					t.Errorf("読み直した先頭が id %d でない（期待 編集した m[2] = %d）", asInt(top[0]["id"]), m[2].id)
				}
			}
		})
	}
}

// ---------------------------------------------------------------------------
// S7: 一覧の 1 件に updatedAt が入る（作成順でも）
// ---------------------------------------------------------------------------

// S8: OS の時計が戻っても、updatedAt は前の値・作成日時より前にならない
func TestS08_UpdatedAtNeverGoesBack(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	r := e.mustRecipe(t, a.access, validRecipe())
	id := asInt(r["id"])
	created := e.getRecipe(t, id)["createdAt"].(string)

	// 時計が 1 時間戻った状態で編集 → 作成日時より前にならない
	e.clock.Advance(-time.Hour)
	e.mustPut(t, a.access, id, editBody(1, nil))
	if got := e.getRecipe(t, id)["updatedAt"].(string); got < created {
		t.Errorf("updatedAt = %s が createdAt = %s より前になった", got, created)
	}

	// 進めて編集 → 戻して編集。2 回目の updatedAt は 1 回目より前にならない
	e.clock.Advance(2 * time.Hour)
	a = e.loginSession(t, a) // 札の期限（15 分）をこえたので、取り直す
	e.mustPut(t, a.access, id, editBody(2, nil))
	first := e.getRecipe(t, id)["updatedAt"].(string)
	e.clock.Advance(-30 * time.Minute)
	e.mustPut(t, a.access, id, editBody(3, nil))
	if got := e.getRecipe(t, id)["updatedAt"].(string); got < first {
		t.Errorf("時計が戻ったあとの updatedAt = %s が、前の %s より前になった", got, first)
	}
}

func TestS07_ListItemHasUpdatedAt(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	m := e.seedModel(t, a.access, 3)
	e.clock.Advance(time.Hour)
	a = e.loginSession(t, a) // 札の期限（15 分）をこえたので、取り直す
	e.editAt(t, a.access, m[0])

	for _, q := range []string{"", "sort=created", "sort=updated"} {
		t.Run("query="+q, func(t *testing.T) {
			items, _, _ := e.listItems(t, q)
			if len(items) != 3 {
				t.Fatalf("items = %d 件", len(items))
			}
			for _, it := range items {
				assertISOUTC(t, it["updatedAt"], "updatedAt")
				assertISOUTC(t, it["createdAt"], "createdAt")
				if _, has := it["version"]; has {
					t.Errorf("一覧の 1 件に version は入れない: %v", it)
				}
				if _, has := it["steps"]; has {
					t.Errorf("一覧の 1 件に手順の全文は入れない: %v", it)
				}
				id := asInt(it["id"])
				wantUpd := m[0].upd
				if id != m[0].id {
					wantUpd = e.getRecipeTime(t, id)
				}
				if it["updatedAt"] != wantUpd.UTC().Format(time.RFC3339) {
					t.Errorf("id %d の updatedAt = %v、期待 %s", id, it["updatedAt"], wantUpd.UTC().Format(time.RFC3339))
				}
				// 編集していないものは updatedAt = createdAt。編集したものはちがう
				if (id == m[0].id) == (it["updatedAt"] == it["createdAt"]) {
					t.Errorf("id %d: updatedAt=%v createdAt=%v（編集したものだけ、ちがうはず）", id, it["updatedAt"], it["createdAt"])
				}
			}
		})
	}
}

// getRecipeTime は、詳細の createdAt を時刻として返す（編集していないレシピの updatedAt の期待値）。
func (e *testEnv) getRecipeTime(t *testing.T, id int64) time.Time {
	t.Helper()
	s, _ := e.getRecipe(t, id)["createdAt"].(string)
	tm, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatalf("createdAt が読めない: %q", s)
	}
	return tm
}
