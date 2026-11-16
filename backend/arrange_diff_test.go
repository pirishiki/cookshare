package main

// 差分 API（GET /api/recipes/{id}/diff）の落ちるテスト。場面は docs/scenarios-arrange.md の DF1〜DF19。
// 決まりは docs/api-design-arrange.md 5 節（材料の比べ方 5.1・rows の並び 5.2・手順の比べ方 5.3）。

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

type dfEnv struct {
	e *testEnv
	a session // 親の作者
	b session // アレンジする人
}

func newDF(t *testing.T) dfEnv {
	t.Helper()
	e := newTestEnv(t)
	return dfEnv{e: e, a: e.signup(t, 1), b: e.signup(t, 2)}
}

var defaultSteps = []string{"切る", "煮る"}

// pair は、親（材料・手順）と、そのアレンジ（材料・手順）を作り、子の番号を返す。
func (d dfEnv) pair(t *testing.T, pIngs []map[string]any, pSteps []string, cIngs []map[string]any, cSteps []string) (parentID, childID int64) {
	t.Helper()
	p := d.e.recipeWith(t, d.a.access, pIngs, pSteps)
	pid := asInt(p["id"])
	c := d.e.arrangeFrom(t, d.b.access, pid, map[string]any{"ingredients": cIngs, "steps": cSteps})
	return pid, asInt(c["id"])
}

func one(name, amount string) []map[string]any { return []map[string]any{ing(name, amount)} }

// DF1：材料・手順を変えずにアレンジ
func TestArrange_DF1_NoChange(t *testing.T) {
	d := newDF(t)
	pIngs := []map[string]any{ing("鶏もも肉", "300g"), ing("玉ねぎ", "1個")}
	_, cid := d.pair(t, pIngs, defaultSteps, pIngs, defaultSteps)
	df := d.e.mustDiff(t, cid)
	assertRows(t, df, "same|鶏もも肉/300g|鶏もも肉/300g", "same|玉ねぎ/1個|玉ねぎ/1個")
	assertCounts(t, df, 0, 0, 0)
	bodies, _, removed, reordered := stepsDiff(t, df)
	if len(bodies) != 0 || removed != 0 || reordered {
		t.Errorf("steps = added %v removedCount %d reordered %v、期待 空・0・false", bodies, removed, reordered)
	}
	if df["same"] != true {
		t.Errorf("same = %v、期待 true", df["same"])
	}
	// 形：parent は {id, title, deleted}
	pa, _ := df["parent"].(map[string]any)
	if pa == nil || pa["deleted"] != false || pa["title"] == nil {
		t.Errorf("diff.parent = %v、期待 deleted false・title あり", df["parent"])
	}
}

// DF2：足した・減らした・量を変えた
func TestArrange_DF2_AddRemoveChange(t *testing.T) {
	d := newDF(t)
	_, cid := d.pair(t,
		[]map[string]any{ing("鶏もも肉", "300g"), ing("醤油", "大さじ3"), ing("砂糖", "大さじ2")}, defaultSteps,
		[]map[string]any{ing("鶏もも肉", "300g"), ing("砂糖", "大さじ1"), ing("カレー粉", "小さじ2")}, defaultSteps)
	df := d.e.mustDiff(t, cid)
	assertRows(t, df,
		"same|鶏もも肉/300g|鶏もも肉/300g",
		"removed|醤油/大さじ3|-",
		"changed|砂糖/大さじ2|砂糖/大さじ1",
		"added|-|カレー粉/小さじ2")
	assertCounts(t, df, 1, 1, 1)
	if df["same"] != false {
		t.Errorf("same = %v、期待 false", df["same"])
	}
}

// DF3・DF19：名前の書き方のちがい（名前のキーは同じ。元の文字がちがえば changed）
func TestArrange_DF3_DF19_NameKeys(t *testing.T) {
	d := newDF(t)
	halfwidthGa := "ｶﾞ" // 半角カナ＋濁点（0xFF76 0xFF9E）
	decomposedGa := "カ" + string(rune(0x3099))
	cases := []struct {
		name, parent, child, kind string
	}{
		{"玉ねぎ と 玉ねぎ", "玉ねぎ", "玉ねぎ", "same"},
		{"漢字は読みに直さない：玉ねぎ と タマネギ は同じにならない（D1 の制限）", "玉ねぎ", "タマネギ", "removed+added"},
		{"たまねぎ と タマネギ", "たまねぎ", "タマネギ", "changed"},
		{"たまねぎ（みじん切り） と たまねぎ（括弧を外す）", "たまねぎ（みじん切り）", "たまねぎ", "changed"},
		{"半角カナ ﾀﾏﾈｷﾞ と タマネギ（NFKC）", "ﾀﾏﾈｷﾞ", "タマネギ", "changed"},
		{"全角英字 ＴＯＭＡＴＯ と tomato（NFKC・小文字）", "ＴＯＭＡＴＯ", "tomato", "changed"},
		{"大文字 Tomato と tomato", "Tomato", "tomato", "changed"},
		{"全角の括弧と半角の括弧 トマト（大） と トマト(大)", "トマト（大）", "トマト(大)", "changed"},
		{"連続する空白 オリーブ  オイル と オリーブ オイル", "オリーブ  オイル", "オリーブ オイル", "changed"},
		{"全角の空白 オリーブ　オイル と オリーブ オイル", "オリーブ　オイル", "オリーブ オイル", "changed"},
		{"DF19 半角カナの濁点 ｶﾞ と ガ", halfwidthGa + "ーリック", "ガーリック", "changed"},
		// 名前の元の文字は NFC にそろえて比べる（見た目が同じ NFC/NFD のちがいは same。半角カナは NFC では畳まれないので上の行は changed）
		{"DF19 分解した濁点 カ+U+3099 と ガ（NFC で同じ字）", decomposedGa + "ーリック", "ガーリック", "same"},
		{"DF19 ヴ と ゔ（U+30F4 は U+3094 に）", "ヴァイオリン", "ゔぁいおりん", "changed"},
		{"DF19 長音 ー は変えない：ラーメン と らーめん は同じキー", "ラーメン", "らーめん", "changed"},
		{"DF19 長音 ー は消さない：ラーメン と ラメン はちがう", "ラーメン", "ラメン", "removed+added"},
		{"言い換え 鶏肉 と とり肉 は同じにならない", "鶏肉", "とり肉", "removed+added"},
		{"名前の途中の括弧は外さない 玉ねぎ（中）メモ と 玉ねぎ", "玉ねぎ（中）メモ", "玉ねぎ", "removed+added"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, cid := d.pair(t, one(c.parent, "1個"), defaultSteps, one(c.child, "1個"), defaultSteps)
			df := d.e.mustDiff(t, cid)
			switch c.kind {
			case "same", "changed":
				assertRows(t, df, fmt.Sprintf("%s|%s/1個|%s/1個", c.kind, c.parent, c.child))
			case "removed+added":
				assertRows(t, df, fmt.Sprintf("removed|%s/1個|-", c.parent), fmt.Sprintf("added|-|%s/1個", c.child))
			}
		})
	}
}

// DF4：量のキー（小文字にしない・数として読まない）
func TestArrange_DF4_AmountKeys(t *testing.T) {
	d := newDF(t)
	same := []struct{ name, p, c string }{
		{"同じ量", "大さじ1", "大さじ1"},
		{"全角の数 大さじ1 と 大さじ１", "大さじ1", "大さじ１"},
		{"全角の英字 100ｇ と 100g", "100ｇ", "100g"},
	}
	for _, c := range same {
		t.Run("same："+c.name, func(t *testing.T) {
			_, cid := d.pair(t, one("醤油", c.p), defaultSteps, one("醤油", c.c), defaultSteps)
			assertRows(t, d.e.mustDiff(t, cid), fmt.Sprintf("same|醤油/%s|醤油/%s", c.p, c.c))
		})
	}
	changed := []struct{ name, p, c string }{
		{"大さじ1 と 15ml（数としては読まない）", "大さじ1", "15ml"},
		{"Ml と ml（量は小文字にしない）", "100Ml", "100ml"},
	}
	for _, c := range changed {
		t.Run("changed："+c.name, func(t *testing.T) {
			_, cid := d.pair(t, one("水", c.p), defaultSteps, one("水", c.c), defaultSteps)
			assertRows(t, d.e.mustDiff(t, cid), fmt.Sprintf("changed|水/%s|水/%s", c.p, c.c))
		})
	}
	// 量のキーは、空白を途中も含めて全部取る（5.1 節。設計書を直して解決済み）ので、「大さじ1」と「大さじ 1」は同じ
	t.Run("same：大さじ1 と 大さじ 1（途中の空白も取る）", func(t *testing.T) {
		_, cid := d.pair(t, one("醤油", "大さじ1"), defaultSteps, one("醤油", "大さじ 1"), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "same|醤油/大さじ1|醤油/大さじ 1")
	})
}

// DF5：同じ名前の行が複数。上から順に 1 つずつ結ぶ
func TestArrange_DF5_DuplicateNames(t *testing.T) {
	d := newDF(t)
	t.Run("親に 2 行・子に 1 行：上の 1 行が結ばれ、親の下の行が removed", func(t *testing.T) {
		_, cid := d.pair(t, []map[string]any{ing("しょうゆ", "大さじ1"), ing("しょうゆ", "大さじ2")}, defaultSteps, one("しょうゆ", "大さじ1"), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "same|しょうゆ/大さじ1|しょうゆ/大さじ1", "removed|しょうゆ/大さじ2|-")
	})
	t.Run("親に 1 行・子に 2 行：子の下の行が added", func(t *testing.T) {
		_, cid := d.pair(t, one("しょうゆ", "大さじ1"), defaultSteps, []map[string]any{ing("しょうゆ", "大さじ1"), ing("しょうゆ", "大さじ2")}, defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "same|しょうゆ/大さじ1|しょうゆ/大さじ1", "added|-|しょうゆ/大さじ2")
	})
	t.Run("親の上の行が、子の 1 行と結ばれる（量がちがえば changed）", func(t *testing.T) {
		_, cid := d.pair(t, []map[string]any{ing("しょうゆ", "大さじ1"), ing("しょうゆ", "大さじ2")}, defaultSteps, one("しょうゆ", "大さじ2"), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "changed|しょうゆ/大さじ1|しょうゆ/大さじ2", "removed|しょうゆ/大さじ2|-")
	})
}

// DF6：rows の並び（5.2 節）
func TestArrange_DF6_RowOrder(t *testing.T) {
	d := newDF(t)
	n := func(names ...string) []map[string]any {
		out := make([]map[string]any, len(names))
		for i, s := range names {
			out[i] = ing(s, "1個")
		}
		return out
	}
	row := func(kind, name string) string {
		switch kind {
		case "removed":
			return fmt.Sprintf("removed|%s/1個|-", name)
		case "added":
			return fmt.Sprintf("added|-|%s/1個", name)
		}
		return fmt.Sprintf("%s|%s/1個|%s/1個", kind, name, name)
	}
	cases := []struct {
		name          string
		parent, child []string
		want          []string
	}{
		{"親 [塩,砂糖,酒]・子 [塩,味噌,酒]：塩 → 砂糖(removed) → 味噌(added) → 酒", []string{"塩", "砂糖", "酒"}, []string{"塩", "味噌", "酒"},
			[]string{row("same", "塩"), row("removed", "砂糖"), row("added", "味噌"), row("same", "酒")}},
		{"子の先頭に足した", []string{"塩", "砂糖"}, []string{"味噌", "塩", "砂糖"},
			[]string{row("added", "味噌"), row("same", "塩"), row("same", "砂糖")}},
		{"親の先頭だけ消した：removed がいちばん上", []string{"塩", "砂糖", "酒"}, []string{"砂糖", "酒"},
			[]string{row("removed", "塩"), row("same", "砂糖"), row("same", "酒")}},
		{"同じ場所に removed が何行もある：親の順", []string{"塩", "砂糖", "酢", "酒"}, []string{"塩", "味噌", "酒"},
			[]string{row("same", "塩"), row("removed", "砂糖"), row("removed", "酢"), row("added", "味噌"), row("same", "酒")}},
		{"順番だけの入れかえは全部 same（子の順）", []string{"塩", "砂糖", "酒"}, []string{"酒", "塩", "砂糖"},
			[]string{row("same", "酒"), row("same", "塩"), row("same", "砂糖")}},
		{"末尾が消えた：直前の結ばれた行の後ろ", []string{"塩", "砂糖", "酒"}, []string{"塩", "砂糖"},
			[]string{row("same", "塩"), row("same", "砂糖"), row("removed", "酒")}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, cid := d.pair(t, n(c.parent...), defaultSteps, n(c.child...), defaultSteps)
			df := d.e.mustDiff(t, cid)
			assertRows(t, df, c.want...)
		})
	}
	t.Run("順番だけの入れかえは、差分なし（same: true・counts 0）", func(t *testing.T) {
		_, cid := d.pair(t, n("塩", "砂糖", "酒"), defaultSteps, n("酒", "塩", "砂糖"), defaultSteps)
		df := d.e.mustDiff(t, cid)
		assertCounts(t, df, 0, 0, 0)
		if df["same"] != true {
			t.Errorf("same = %v、期待 true", df["same"])
		}
	})
}

// DF7：括弧だけの名前・入れ子の括弧
func TestArrange_DF7_Parentheses(t *testing.T) {
	d := newDF(t)
	t.Run("括弧だけの名前は外さない（外すと空のキーで、ちがう材料が結ばれてしまう）", func(t *testing.T) {
		_, cid := d.pair(t, one("（少々）", ""), defaultSteps, one("（適量）", ""), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "removed|（少々）/|-", "added|-|（適量）/")
	})
	t.Run("括弧だけの名前でも、同じなら same", func(t *testing.T) {
		_, cid := d.pair(t, one("（少々）", ""), defaultSteps, one("（少々）", ""), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "same|（少々）/|（少々）/")
	})
	t.Run("入れ子の括弧は、末尾の 1 組（外側）を外す", func(t *testing.T) {
		_, cid := d.pair(t, one("玉ねぎ（粗（大））", "1個"), defaultSteps, one("玉ねぎ", "1個"), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "changed|玉ねぎ（粗（大））/1個|玉ねぎ/1個")
	})
	t.Run("末尾の 1 組だけを外す（2 組あれば内側は残る）", func(t *testing.T) {
		// 親「玉ねぎ（大）（粗）」のキーは「玉ねぎ(大)」（内側は残る）。子「玉ねぎ（大）」も末尾の 1 組を外すのでキーは「玉ねぎ」。
		// キーがちがうので結ばれない（5.1 節の⑤どおり。2 組とも外していたら「玉ねぎ」どうしで結ばれて changed になる）
		_, cid := d.pair(t, one("玉ねぎ（大）（粗）", "1個"), defaultSteps, one("玉ねぎ（大）", "1個"), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "removed|玉ねぎ（大）（粗）/1個|-", "added|-|玉ねぎ（大）/1個")
	})
	t.Run("末尾の 1 組だけを外す：キーが同じ「玉ねぎ(大)」になる名前どうしは結ばれる", func(t *testing.T) {
		_, cid := d.pair(t, one("玉ねぎ（大）（粗）", "1個"), defaultSteps, one("玉ねぎ（大）（細）", "1個"), defaultSteps)
		assertRows(t, d.e.mustDiff(t, cid), "changed|玉ねぎ（大）（粗）/1個|玉ねぎ（大）（細）/1個")
	})
}

// DF8：手順の比べ方
func TestArrange_DF8_Steps(t *testing.T) {
	d := newDF(t)
	ings := one("塩", "少々")
	parentSteps := []string{"切る", "煮る", "盛る"}
	cases := []struct {
		name      string
		child     []string
		bodies    []string
		numbers   []int64
		removed   int64
		reordered bool
		same      bool
	}{
		{"手順を足した（子の番号つき）", []string{"切る", "煮る", "盛る", "味見する"}, []string{"味見する"}, []int64{4}, 0, false, false},
		{"手順を減らした", []string{"切る", "煮る"}, nil, nil, 1, false, false},
		{"言い直した：added 1 と removedCount 1", []string{"切る", "煮る", "よそう"}, []string{"よそう"}, []int64{3}, 1, false, false},
		{"順番だけ入れかえた：reordered", []string{"煮る", "切る", "盛る"}, nil, nil, 0, true, false},
		{"足しながら入れかえた：足し引きがあるとき順番は見ない", []string{"煮る", "切る", "盛る", "味見する"}, []string{"味見する"}, []int64{4}, 0, false, false},
		{"同じ", []string{"切る", "煮る", "盛る"}, nil, nil, 0, false, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, cid := d.pair(t, ings, parentSteps, ings, c.child)
			df := d.e.mustDiff(t, cid)
			bodies, numbers, removed, reordered := stepsDiff(t, df)
			if strings.Join(bodies, "|") != strings.Join(c.bodies, "|") {
				t.Errorf("steps.added の本文 = %v、期待 %v", bodies, c.bodies)
			}
			if fmt.Sprint(numbers) != fmt.Sprint(c.numbers) && !(len(numbers) == 0 && len(c.numbers) == 0) {
				t.Errorf("steps.added の番号 = %v、期待 %v", numbers, c.numbers)
			}
			if removed != c.removed || reordered != c.reordered {
				t.Errorf("removedCount=%d reordered=%v、期待 %d・%v", removed, reordered, c.removed, c.reordered)
			}
			if df["same"] != c.same {
				t.Errorf("same = %v、期待 %v", df["same"], c.same)
			}
		})
	}
	t.Run("同じ手順が複数：上から順に 1 つずつ結ぶ", func(t *testing.T) {
		_, cid := d.pair(t, ings, []string{"混ぜる", "焼く", "混ぜる"}, ings, []string{"混ぜる", "焼く"})
		_, _, removed, _ := stepsDiff(t, d.e.mustDiff(t, cid))
		if removed != 1 {
			t.Errorf("removedCount = %d、期待 1（親の 2 つ目の「混ぜる」が結ばれない）", removed)
		}
	})
}

// DF9：手順の空白・全角英数のちがいだけは、同じ手順として結ぶ（ひらがな・カタカナはそのまま）
func TestArrange_DF9_StepKeys(t *testing.T) {
	d := newDF(t)
	ings := one("塩", "少々")
	t.Run("全角英数・連続する空白のちがいは同じ手順", func(t *testing.T) {
		_, cid := d.pair(t, ings, []string{"ＡＢ を  切る", "煮る"}, ings, []string{"AB を 切る", "煮る"})
		df := d.e.mustDiff(t, cid)
		bodies, _, removed, reordered := stepsDiff(t, df)
		if len(bodies) != 0 || removed != 0 || reordered || df["same"] != true {
			t.Errorf("steps = added %v removed %d reordered %v same %v、期待 差分なし", bodies, removed, reordered, df["same"])
		}
	})
	t.Run("ひらがなとカタカナはちがう手順", func(t *testing.T) {
		_, cid := d.pair(t, ings, []string{"きる", "煮る"}, ings, []string{"キル", "煮る"})
		bodies, _, removed, _ := stepsDiff(t, d.e.mustDiff(t, cid))
		if len(bodies) != 1 || removed != 1 {
			t.Errorf("added %v removed %d、期待 1 と 1", bodies, removed)
		}
	})
}

// DF10・DF11・DF12・DF13：親を編集・削除しても子の差分は変わらない。子を編集すると変わる。タイトルなどは出ない
func TestArrange_DF10_DF11_DF12_DF13_ParentAndChildChanges(t *testing.T) {
	d := newDF(t)
	pIngs := []map[string]any{ing("牛肉", "200g"), ing("玉ねぎ", "1個")}
	cIngs := []map[string]any{ing("鶏肉", "200g"), ing("玉ねぎ", "1個")}
	pid, cid := d.pair(t, pIngs, defaultSteps, cIngs, defaultSteps)
	before := d.e.diffRec(cid)
	assertStatus(t, before, 200)
	wantRows := []string{"removed|牛肉/200g|-", "added|-|鶏肉/200g", "same|玉ねぎ/1個|玉ねぎ/1個"}
	assertRows(t, d.e.mustDiff(t, cid), wantRows...)

	t.Run("DF10 親の材料・手順を編集しても、子の差分は変わらない（親のタイトルだけ新しくなる）", func(t *testing.T) {
		d.e.mustPut(t, d.a.access, pid, editBody(1, map[string]any{
			"title": "親の新しいタイトル", "ingredients": []map[string]any{ing("豚肉", "1kg")}, "steps": []string{"全部ちがう"},
		}))
		df := d.e.mustDiff(t, cid)
		assertRows(t, df, wantRows...)
		pa, _ := df["parent"].(map[string]any)
		if pa == nil || pa["title"] != "親の新しいタイトル" || pa["deleted"] != false || asInt(pa["id"]) != pid {
			t.Errorf("diff.parent = %v、期待 いまの親のタイトル・deleted false", df["parent"])
		}
	})
	t.Run("DF11 親を削除しても 200。parent.deleted が真・title が null。左側の材料は写しから出る", func(t *testing.T) {
		d.e.mustDelete(t, d.a.access, pid)
		df := d.e.mustDiff(t, cid)
		pa, _ := df["parent"].(map[string]any)
		if pa == nil || pa["deleted"] != true {
			t.Fatalf("diff.parent = %v、期待 deleted true", df["parent"])
		}
		if v, has := pa["title"]; !has || v != nil {
			t.Errorf("削除済みの親の title = %v（キーあり=%v）、期待 null", v, has)
		}
		assertRows(t, df, "removed|牛肉/200g|-", "added|-|鶏肉/200g", "same|玉ねぎ/1個|玉ねぎ/1個")
	})
	t.Run("DF12 子を編集（材料を直す）：差分がその分だけ変わる（写しは固定）", func(t *testing.T) {
		d.e.mustPut(t, d.b.access, cid, editBody(1, map[string]any{
			"ingredients": []map[string]any{ing("牛肉", "200g"), ing("玉ねぎ", "2個")}, "steps": defaultSteps,
		}))
		assertRows(t, d.e.mustDiff(t, cid), "same|牛肉/200g|牛肉/200g", "changed|玉ねぎ/1個|玉ねぎ/2個")
	})
	t.Run("DF13 タイトル・説明・調理時間・人数分だけの変更は出ない（same: true）", func(t *testing.T) {
		p2 := d.e.recipeWith(t, d.a.access, pIngs, defaultSteps)
		c2 := d.e.arrangeFrom(t, d.b.access, asInt(p2["id"]), map[string]any{
			"title": "まったくちがうタイトル", "description": "ちがう説明", "cookingMinutes": 99, "servings": 7,
		})
		df := d.e.mustDiff(t, asInt(c2["id"]))
		if df["same"] != true {
			t.Errorf("same = %v、期待 true", df["same"])
		}
		assertCounts(t, df, 0, 0, 0)
	})
}

// DF14・DF15・DF18：元のレシピ・存在しない id・番号でない id は 404。GET 以外は 405。札なしでも読める
func TestArrange_DF14_DF15_DF18_NotFoundAndMethods(t *testing.T) {
	d := newDF(t)
	pid, cid := d.pair(t, one("塩", "少々"), defaultSteps, one("塩", "少々"), defaultSteps)
	t.Run("DF18・DF1 との対：子の差分は札なしで 200", func(t *testing.T) {
		d.e.mustDiff(t, cid)
	})
	for name, target := range map[string]string{
		"DF14 元のレシピ（親なし）":  rid(pid) + "/diff",
		"DF14 存在しない id":     "/api/recipes/99999/diff",
		"DF14 abc":           "/api/recipes/abc/diff",
		"DF14 桁あふれ":          "/api/recipes/99999999999999999999/diff",
		"DF14 0":             "/api/recipes/0/diff",
		"DF14 -1":            "/api/recipes/-1/diff",
		"DF15 5/extra は 404": "/api/recipes/5/extra",
	} {
		t.Run(name, func(t *testing.T) {
			assertErr(t, d.e.call("GET", target, nil, ""), 404, "not_found")
		})
	}
	for _, m := range []string{"POST", "PUT", "DELETE", "PATCH"} {
		t.Run("DF15 "+m+" は 405（Allow: GET）", func(t *testing.T) {
			rec := d.e.call(m, rid(cid)+"/diff", map[string]any{}, d.b.access)
			assertErr(t, rec, 405, "method_not_allowed")
			if got := rec.Header().Get("Allow"); got != "GET" {
				t.Errorf("Allow = %q、期待 GET", got)
			}
		})
	}
}

// DF16：DB を直接直して base_snapshot を壊す。差分は 500、詳細・家系図は 200。ログに ERROR（レシピの番号）
func TestArrange_DF16_BrokenSnapshot(t *testing.T) {
	cases := map[string]string{
		"読めない JSON":              `{"ingredients":`,
		"ingredients がない":         `{"steps":["切る"]}`,
		"steps がない":               `{"ingredients":[{"name":"塩","amount":""}]}`,
		"配列でなくオブジェクトでもない":       `[]`,
		"ingredients が null":      `{"ingredients":null,"steps":["切る"]}`,
		"空の文字":                    ``,
	}
	for name, snap := range cases {
		t.Run(name, func(t *testing.T) {
			e, buf := lgEnv(t)
			a := e.signup(t, 1)
			b := e.signup(t, 2)
			pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
			cid := asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])
			e.exec(t, "UPDATE recipes SET base_snapshot = ? WHERE id = ?", snap, cid)
			e.mustDiff(t, asInt(e.arrangeFrom(t, b.access, pid, nil)["id"])) // 対：壊れていない子の差分は 200
			buf.Reset()
			rec := e.diffRec(cid)
			assertErr(t, rec, 500, "server_error")
			reqID := rec.Header().Get("X-Request-Id")
			found := false
			for _, l := range lgLinesWithLevel(lgLines(t, buf), "ERROR") {
				if l["request_id"] == reqID && lgMentions(l, cid) {
					found = true
				}
			}
			if !found {
				t.Errorf("レシピの番号 %d をふくむ ERROR の行（request_id %s）がない。出力: %s", cid, reqID, buf.String())
			}
			e.getRecipe(t, cid) // 詳細は 200
			e.mustFamily(t, cid)
		})
	}
	t.Run("親番号があるのに写しが NULL", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		pid := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
		cid := asInt(e.arrangeFrom(t, a.access, pid, nil)["id"])
		e.exec(t, "UPDATE recipes SET base_snapshot = NULL WHERE id = ?", cid)
		assertErr(t, e.diffRec(cid), 500, "server_error")
		e.getRecipe(t, cid)
		e.mustFamily(t, cid)
	})
}

// DF17：材料 30 行・手順 20 個が全部ちがう。200。すばやく返る
func TestArrange_DF17_BiggestInput(t *testing.T) {
	d := newDF(t)
	mk := func(prefix string) ([]map[string]any, []string) {
		ings := make([]map[string]any, 30)
		for i := range ings {
			ings[i] = ing(fmt.Sprintf("%s材料%02d", prefix, i), fmt.Sprintf("%s量%02d", prefix, i))
		}
		steps := make([]string, 20)
		for i := range steps {
			steps[i] = fmt.Sprintf("%s手順%02d", prefix, i)
		}
		return ings, steps
	}
	pi, ps := mk("親")
	ci, cs := mk("子")
	_, cid := d.pair(t, pi, ps, ci, cs)
	start := time.Now()
	df := d.e.mustDiff(t, cid)
	if el := time.Since(start); el > 3*time.Second {
		t.Errorf("差分に %v かかった（数秒かからないはず）", el)
	}
	assertCounts(t, df, 30, 30, 0)
	bodies, _, removed, _ := stepsDiff(t, df)
	if len(bodies) != 20 || removed != 20 {
		t.Errorf("steps.added=%d removedCount=%d、期待 20 と 20", len(bodies), removed)
	}
	if rows := rowSigs(t, df); len(rows) != 60 {
		t.Errorf("rows = %d 行、期待 60（removed 30＋added 30）", len(rows))
	}
}
