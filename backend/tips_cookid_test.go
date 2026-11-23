package main

// 第 3 段階 3-2 の PR ③（画面）の落ちるテスト（サーバー側の 1 点）：コツの一覧の 1 行の cookId。
// 決まりの本体は docs/api-design-stage3.md の 4 節「一覧」の箇条：**`mine` が真の行にだけ `cookId`**（そのコツの記録の番号。画面が
// `DELETE /api/cooks/{cookId}/tip` で自分のコツを消すのに使う。2026-11-22 にユーザーが A で決定）。**他人の行には `cookId` のキーを出さない**。
// 確かめるのは backend/tips.go の listTips（tipItemJSON の cookId）。
//
// 見る人 × 行の持ち主 の全マス（出来事は「一覧を読む」だけ。状態は持たない読み取りなので、マスは見る人と行の持ち主の 2 軸）：
//   見る人：コツの書き手 A・コツの書き手 B・コツを書いていない作者 O・ログインなし
//   行の持ち主：A・B
//   → A が見る A 行（cookId あり＝A の記録）・A が見る B 行（なし）・B が見る B 行（あり）・B が見る A 行（なし）・
//     O が見る 2 行（どちらもなし）・ログインなしが見る 2 行（どちらもなし）＝ 8 マス。tipsCookIDCells がこの表。

import (
	"fmt"
	"testing"
)

// cookIDOf は、行からコツの記録の番号を取り出す（キーがなければ ok=false）。数でないものは失敗
func cookIDOf(t *testing.T, row map[string]any) (id int64, ok bool) {
	t.Helper()
	v, has := row["cookId"]
	if !has {
		return 0, false
	}
	f, isNum := v.(float64)
	if !isNum || f != float64(int64(f)) || f < 1 {
		t.Fatalf("cookId が 1 以上の整数でない: %v（行 %v）", v, row)
	}
	return int64(f), true
}

// 8 マスの表：見る人（viewer）× 行の持ち主（rowOwner）。want＝その行に cookId があるか
func TestTips_CookID_Cells(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	cookA, tipA := e.newTip(t, a.access, "A のコツ")
	cookB, tipB := e.newTip(t, b.access, "B のコツ")
	assertStatus(t, e.thank(b.access, tipA), 204) // なるほどが付いていても同じ（付け外しで cookId の出方が変わらない）
	owners := map[string]struct{ tip, cook int64 }{"A": {tipA, cookA}, "B": {tipB, cookB}}
	cells := []struct {
		viewer, owner string
		token         string
		want          bool
	}{
		{"A", "A", a.access, true},
		{"A", "B", a.access, false},
		{"B", "B", b.access, true},
		{"B", "A", b.access, false},
		{"O（コツを書いていない作者）", "A", e.o.access, false},
		{"O（コツを書いていない作者）", "B", e.o.access, false},
		{"ログインなし", "A", "", false},
		{"ログインなし", "B", "", false},
	}
	if len(cells) != 8 {
		t.Fatalf("表のマスが %d 個、期待 8（見る人 4 × 行の持ち主 2）", len(cells))
	}
	sawWith, sawWithout := 0, 0
	for _, c := range cells {
		items, _ := tipListOf(t, e.listTips(c.token, ""))
		var row map[string]any
		for _, it := range items {
			if asInt(it["id"]) == owners[c.owner].tip {
				row = it
			}
		}
		if row == nil {
			t.Fatalf("%s が見る一覧に %s のコツがない: %v", c.viewer, c.owner, rowIDs(items))
		}
		id, has := cookIDOf(t, row)
		if has != c.want {
			t.Errorf("%s が見る %s の行：cookId の有無 = %v、期待 %v（行 %v）", c.viewer, c.owner, has, c.want, row)
			continue
		}
		if c.want {
			sawWith++
			if row["mine"] != true {
				t.Errorf("cookId がある行は mine が真のはず: %v", row)
			}
			if id != owners[c.owner].cook {
				t.Errorf("%s の行の cookId = %d、期待 %d（そのコツの記録の番号）", c.owner, id, owners[c.owner].cook)
			}
		} else {
			sawWithout++
			if _, present := row["cookId"]; present {
				t.Errorf("他人の行に cookId のキーがある（値が null でも、キーを出さない）: %v", row)
			}
		}
	}
	// 「ある」の対：cookId が付くマスも付かないマスも、実際に確かめた（どちらかが 0 だと空振り）
	if sawWith != 2 || sawWithout != 6 {
		t.Errorf("確かめたマス：cookId あり %d・なし %d、期待 2・6", sawWith, sawWithout)
	}
}

// 20 件を超えて読み進めても、どのページの自分の行にも、その行の記録の番号が付く（SQL の記録の番号と 1 件ずつ突き合わせる）。他人の行にはどのページでも付かない
func TestTips_CookID_AcrossPages(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	for i := 0; i < 15; i++ {
		e.newTip(t, a.access, fmt.Sprintf("A のコツ%d", i))
		e.newTip(t, b.access, fmt.Sprintf("B のコツ%d", i))
	} // 計 30 件＝2 ページ
	seenMine, seenOther, pages := 0, 0, 0
	query := ""
	for {
		items, next := tipListOf(t, e.listTips(a.access, query))
		pages++
		for _, row := range items {
			id, has := cookIDOf(t, row)
			if row["mine"] == true {
				seenMine++
				want := int64(e.count(t, "SELECT cook_id FROM tips WHERE id = ?", asInt(row["id"])))
				if !has || id != want {
					t.Errorf("自分の行 %v：cookId = %d（あり=%v）、期待 %d", row["id"], id, has, want)
				}
			} else {
				seenOther++
				if has {
					t.Errorf("他人の行に cookId がある: %v", row)
				}
			}
		}
		if next == nil {
			break
		}
		query = "?before=" + next.(string)
		if pages > 5 {
			t.Fatal("ページが終わらない")
		}
	}
	if pages != 2 || seenMine != 15 || seenOther != 15 {
		t.Errorf("ページ %d・自分の行 %d・他人の行 %d、期待 2・15・15", pages, seenMine, seenOther)
	}
}

// cookId は、画面が自分のコツを消すのにそのまま使える：行の cookId で DELETE /api/cooks/{cookId}/tip → 204、一覧から消える。
// 置きかえ（PUT /api/cooks/{id}/tip）では、同じコツの行の cookId は変わらない。消して付け直すと、新しい番号のコツになるが cookId は同じ記録のまま
func TestTips_CookID_UsableForDeleteAndStableOnReplace(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	cookA, tipA := e.newTip(t, a.access, "A のコツ")
	e.newTip(t, b.access, "B のコツ")
	rowOf := func(items []map[string]any, tip int64) map[string]any {
		for _, it := range items {
			if asInt(it["id"]) == tip {
				return it
			}
		}
		return nil
	}
	items, _ := tipListOf(t, e.listTips(a.access, ""))
	row := rowOf(items, tipA)
	if id, has := cookIDOf(t, row); !has || id != cookA {
		t.Fatalf("置きかえの前：cookId = %d（あり=%v）、期待 %d", id, has, cookA)
	}
	assertStatus(t, e.call("PUT", fmt.Sprintf("/api/cooks/%d/tip", cookA), map[string]any{"body": "直したコツ"}, a.access), 204)
	items, _ = tipListOf(t, e.listTips(a.access, ""))
	row = rowOf(items, tipA)
	if row == nil || row["body"] != "直したコツ" {
		t.Fatalf("置きかえのあと、同じコツの行が文だけ変わるはず: %v", row)
	}
	if id, has := cookIDOf(t, row); !has || id != cookA {
		t.Errorf("置きかえのあと：cookId = %d（あり=%v）、期待 %d（変わらない）", id, has, cookA)
	}
	// 行の cookId で消す
	id, _ := cookIDOf(t, row)
	assertStatus(t, e.delTip(a.access, id), 204)
	items, _ = tipListOf(t, e.listTips(a.access, ""))
	if rowOf(items, tipA) != nil {
		t.Errorf("消したコツが一覧に残っている: %v", rowIDs(items))
	}
	// 他人（B）が、A の行の記録の番号を知っていても消せない（他人の記録は 404。あることを教えない）。A の cookId は B には見えない（上の表）が、番号そのものは推測できる
	cookA2, tipA2 := e.newTip(t, a.access, "A の 2 つ目のコツ")
	assertStatus(t, e.delTip(b.access, cookA2), 404)
	items, _ = tipListOf(t, e.listTips(a.access, ""))
	if rowOf(items, tipA2) == nil {
		t.Errorf("他人の DELETE で A のコツが消えた")
	}
}

// 同じ人が 1 つのレシピに何回作っても、コツのある記録の番号が付く（コツのない記録の番号は付かない）：A が 2 回成功し、2 回目にだけコツを付ける
func TestTips_CookID_IsTheTipsRecordNotTheLatest(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	first := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "1 回目のコツ"}, nextKey()), 201)
	cookWithTip := asInt(dig(first, "cook", "id"))
	second := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, nextKey()), 201) // コツなしの新しい記録
	cookNoTip := asInt(dig(second, "cook", "id"))
	if cookNoTip <= cookWithTip {
		t.Fatalf("前提：2 回目の記録の番号が大きいはず: %d・%d", cookWithTip, cookNoTip)
	}
	items, _ := tipListOf(t, e.listTips(a.access, ""))
	if len(items) != 1 {
		t.Fatalf("一覧が %d 件、期待 1", len(items))
	}
	if id, has := cookIDOf(t, items[0]); !has || id != cookWithTip {
		t.Errorf("cookId = %d（あり=%v）、期待 %d（コツを付けた記録。いちばん新しい記録 %d ではない）", id, has, cookWithTip, cookNoTip)
	}
}
